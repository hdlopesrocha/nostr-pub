/**
 * Marketplace order service: multi-seller checkout, immutable order snapshots,
 * encrypted buyer/seller coordination over NIP-04 DMs and order timelines.
 *
 * Public relay events never contain shipping addresses, prices or evidence.
 * Order snapshots/updates are exchanged as encrypted DMs. Bitcoin payment
 * states are only updated from verified chain data via paymentTracker.
 */
import { ref, watch } from 'vue'
import type { Event } from 'nostr-tools'
import { nip19 } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { CLIENT_TAG, KINDS, hasHashtag, normalizeHashtag } from './protocol'
import {
  ORDER_STATES,
  buildOrderSnapshot,
  hashOrderTerms,
  isPaymentState,
  newOrderId,
  normalizeOrderSnapshot,
  normalizeOrderTimelineEvent,
  paymentStateLabel,
  type OrderRecordV2,
  type OrderShippingSnapshot,
  type OrderSnapshot,
  type OrderState,
  type OrderTimelineEvent,
  type PaymentState,
} from './orderProtocol'
import {
  buildDmTemplate,
  dmPeerForEvent,
  normalizeOrderSnapshotMessage,
  normalizeOrderUpdateMessage,
  serializeOrderSnapshotMessage,
  serializeOrderUpdateMessage,
  type OrderSnapshotMessage,
  type OrderUpdateMessage,
} from './messengerProtocol'
import { CartService, cartService } from './cartService'
import type { CartItem } from './cart'
import { storeService } from './storeService'
import { storeAddress, type StorePayload } from './storeProtocol'
import { paymentTracker, type PaymentTracker, type PaymentSnapshot } from './paymentTracker'
import {
  arbitratorFeeSatsFor,
  type ArbitratorProfile,
} from './arbitratorProtocol'
import {
  deriveEscrowKey,
  deriveIdentityEscrowWallet,
  isEscrowNetwork,
  isValidBitcoinAddress,
  type EscrowNetwork,
} from './escrowBitcoin'
import { satsFromMinor } from './fx'
import { cartService as defaultCartService } from './cartService'

export interface CheckoutParams {
  buyerName: string
  shipping: OrderShippingSnapshot | null
  arbitrator: ArbitratorProfile
  network: EscrowNetwork
  confirmationTarget?: number
  minerFeeSats: number
  buyerRefundAddress?: string
  expiresInMs?: number
  recoveryWindowMs?: number
  notes?: string
  now?: number
}

export interface CreatedOrdersResult {
  orders: OrderRecordV2[]
  totalSats: number
}

const COORDINATION_ONLY_REMOTE_STATES = new Set<OrderState>([
  'AWAITING_SELLER_FULFILMENT',
  'PRODUCT_SHIPPED',
  'AWAITING_BUYER_CONFIRMATION',
  'RELEASE_REQUESTED',
  'AWAITING_SIGNATURES',
  'REFUND_REQUESTED',
  'DISPUTE_OPENED',
  'UNDER_ARBITRATION',
  'DISPUTE_RESOLVED',
  'ESCROW_EXPIRED',
  'RECOVERY_REQUIRED',
  'CANCELLED',
])

const CHAIN_AUTHORITATIVE_STATES = new Set<OrderState>([
  'AWAITING_PAYMENT',
  'TRANSACTION_DETECTED',
  'AWAITING_CONFIRMATIONS',
  'DEPOSIT_CONFIRMED',
  'ESCROW_FUNDED',
  'RELEASE_TRANSACTION_BROADCAST',
  'PAYMENT_RELEASED',
  'REFUND_TRANSACTION_BROADCAST',
  'REFUNDED',
])

export function orderStorageKey(pubkey: string): string {
  return `nw.v1.orders.v2.${pubkey || 'guest'}`
}

function normalizeOrderRecord(input: unknown, me: string): OrderRecordV2 | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const rec = input as Record<string, unknown>
  try {
    const snapshot = normalizeOrderSnapshot(rec.snapshot)
    if (snapshot.buyerPubkey !== me && snapshot.sellerPubkey !== me) return null
    const role: OrderRecordV2['role'] = snapshot.buyerPubkey === me ? 'buyer' : 'seller'
    const state =
      typeof rec.state === 'string' && (ORDER_STATES as readonly string[]).includes(rec.state)
        ? (rec.state as OrderState)
        : 'AWAITING_PAYMENT'
    const timeline: OrderTimelineEvent[] = []
    if (Array.isArray(rec.timeline)) {
      for (const raw of rec.timeline.slice(-500)) {
        const event = normalizeOrderTimelineEvent(raw)
        if (event) timeline.push(event)
      }
    }
    timeline.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    let negotiatedEscrow: OrderRecordV2['negotiatedEscrow']
    if (rec.negotiatedEscrow && typeof rec.negotiatedEscrow === 'object') {
      // Negotiated escrow details mirror the immutable escrow config with seller fields filled in.
      const rawEscrow = rec.negotiatedEscrow as Record<string, unknown>
      const network = isEscrowNetwork(rawEscrow.network) ? rawEscrow.network : snapshot.escrow.network
      const escalationAddress = typeof rawEscrow.escrowAddress === 'string' ? rawEscrow.escrowAddress : ''
      if (escalationAddress && isValidBitcoinAddress(escalationAddress, network)) {
        negotiatedEscrow = {
          ...snapshot.escrow,
          ...(rawEscrow as Partial<OrderSnapshot['escrow']>),
          network,
        }
      }
    }
    return {
      snapshot,
      role,
      state,
      timeline,
      createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : snapshot.createdAt,
      updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : snapshot.createdAt,
      ...(typeof rec.lastSyncedAt === 'number' ? { lastSyncedAt: rec.lastSyncedAt } : {}),
      ...(typeof rec.coordinationUpdatedAt === 'number' ? { coordinationUpdatedAt: rec.coordinationUpdatedAt } : {}),
      ...(negotiatedEscrow ? { negotiatedEscrow } : {}),
    }
  } catch {
    return null
  }
}

export function effectiveEscrowConfig(record: OrderRecordV2): OrderSnapshot['escrow'] {
  return record.negotiatedEscrow ?? record.snapshot.escrow
}

export class OrderService {
  readonly orders = ref<OrderRecordV2[]>([])
  readonly loading = ref(false)
  readonly error = ref('')

  private readonly nostr: NostrService
  private readonly tracker: PaymentTracker
  private readonly cart: CartService
  private map = new Map<string, OrderRecordV2>()
  private seenEvents = new Set<string>()
  private unsub: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private stopFeedWatch: (() => void) | null = null
  private started = false
  private loadedFor = ''
  private hashtag = ''

  constructor(nostr: NostrService = defaultNostr, tracker: PaymentTracker = paymentTracker, cart: CartService = defaultCartService) {
    this.nostr = nostr
    this.tracker = tracker
    this.cart = cart
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.load()
    this.resubscribe()
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.load()
        this.resubscribe()
      },
    )
    this.stopFeedWatch = watch(
      () => `${this.nostr.hashtag.value}|${this.nostr.relays.value.join(',')}`,
      () => {
        this.hashtag = this.nostr.hashtag.value
        this.resubscribe()
      },
    )
    this.tracker.setNotifier((orderId, snapshot) => this.onPaymentSnapshot(orderId, snapshot))
    for (const orderId of this.map.keys()) this.attachTrackerIfPossible(orderId)
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopIdentityWatch?.()
    this.stopFeedWatch?.()
  }

  private storageKey(): string {
    return orderStorageKey(this.nostr.pubkey.value)
  }

  load(): void {
    this.loadedFor = this.nostr.pubkey.value
    this.map.clear()
    const me = this.nostr.pubkey.value
    let raw: string | null = null
    try {
      if (typeof localStorage !== 'undefined' && me) raw = localStorage.getItem(this.storageKey())
    } catch {
      raw = null
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const record = normalizeOrderRecord(item, me)
            if (record) this.map.set(record.snapshot.orderId, record)
          }
        }
      } catch {
        /* ignore corrupt storage */
      }
    }
    this.publish()
  }

  private persist(): void {
    if (!this.nostr.pubkey.value) return
    if (this.loadedFor !== this.nostr.pubkey.value) this.load()
    try {
      if (typeof localStorage === 'undefined') return
      localStorage.setItem(this.storageKey(), JSON.stringify([...this.map.values()]))
    } catch {
      /* storage may be unavailable */
    }
  }

  private publish(): void {
    this.orders.value = [...this.map.values()].sort(
      (a, b) => b.snapshot.createdAt - a.snapshot.createdAt || a.snapshot.orderId.localeCompare(b.snapshot.orderId),
    )
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    const me = this.nostr.pubkey.value
    if (!this.started || !me) return
    this.hashtag = this.nostr.hashtag.value
    const hashtag = this.hashtag
    this.unsub = this.nostr.subscribe(
      [
        { kinds: [KINDS.DM], '#p': [me], '#t': [hashtag] },
        { kinds: [KINDS.DM], authors: [me], '#t': [hashtag] },
      ],
      {
        onevent: (event) => this.onEvent(event),
        oneose: () => {
          this.loading.value = false
        },
      },
    )
  }

  private onEvent(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    const me = this.nostr.pubkey.value
    if (!me) return
    if (this.seenEvents.has(event.id)) return
    const peer = dmPeerForEvent(event, me)
    if (!peer) return
    let plaintext: string
    try {
      plaintext = this.nostr.decryptDm(peer, event.content)
    } catch {
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(plaintext)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object') return
    const type = (parsed as Record<string, unknown>).type
    try {
      if (type === 'order-snapshot') {
        const message = normalizeOrderSnapshotMessage(parsed)
        this.seenEvents.add(event.id)
        this.receiveOrderSnapshot(message, peer, event)
      } else if (type === 'order-update') {
        const message = normalizeOrderUpdateMessage(parsed)
        this.seenEvents.add(event.id)
        this.receiveOrderUpdate(message, peer, event)
      }
    } catch (err) {
      this.nostr.log('warn', 'orders', `Ignored malformed order DM: ${(err as Error)?.message ?? String(err)}`)
    }
  }

  private receiveOrderSnapshot(message: OrderSnapshotMessage, peer: string, event: Event): void {
    const me = this.nostr.pubkey.value
    const snapshot = message.order
    if (snapshot.buyerPubkey !== me && snapshot.sellerPubkey !== me) return
    if (peer !== snapshot.buyerPubkey && peer !== snapshot.sellerPubkey) return
    const existing = this.map.get(snapshot.orderId)
    if (existing) {
      if (existing.snapshot.termsHash !== snapshot.termsHash) {
        this.nostr.log('warn', 'orders', `Rejected conflicting snapshot for order ${snapshot.orderId}`)
        return
      }
      // Duplicate/replayed snapshot: dedupe and ensure counterpart received it.
      return
    }
    const now = Date.now()
    const role: OrderRecordV2['role'] = snapshot.buyerPubkey === me ? 'buyer' : 'seller'
    const record: OrderRecordV2 = {
      snapshot,
      role,
      state: 'AWAITING_PAYMENT',
      timeline: [
        {
          id: `snap-${snapshot.termsHash.slice(0, 16)}`,
          at: message.at || now,
          kind: 'nostr',
          title: role === 'seller' ? 'Order snapshot received (encrypted Nostr DM)' : 'Order snapshot confirmed',
          detail: `Order ${snapshot.orderId} · ${snapshot.items.length} item type(s) · ${snapshot.totalSats.toLocaleString('en-US')} sats`,
          actorPubkey: peer,
        },
      ],
      createdAt: now,
      updatedAt: now,
    }
    this.map.set(snapshot.orderId, record)
    this.persist()
    this.publish()
    this.attachTrackerIfPossible(snapshot.orderId)
    this.nostr.log('info', 'orders', `Received encrypted order snapshot ${snapshot.orderId} from ${peer.slice(0, 8)}…`)
  }

  private receiveOrderUpdate(message: OrderUpdateMessage, peer: string, event: Event): void {
    const record = this.map.get(message.orderId)
    if (!record) return
    if (message.actorPubkey !== peer.toLowerCase()) {
      this.nostr.log('warn', 'orders', `Rejected order update with actor/signer mismatch for ${message.orderId}`)
      return
    }
    const snapshot = record.snapshot
    const allowedActor =
      peer === snapshot.buyerPubkey ||
      peer === snapshot.sellerPubkey ||
      (peer === snapshot.arbitrator.pubkey && (message.status === 'UNDER_ARBITRATION' || message.status === 'DISPUTE_RESOLVED'))
    if (!allowedActor) return
    if (!COORDINATION_ONLY_REMOTE_STATES.has(message.status)) {
      this.nostr.log('warn', 'orders', `Ignored non-coordination state ${message.status} from Nostr for ${message.orderId}`)
      return
    }
    if (record.coordinationUpdatedAt && message.at <= record.coordinationUpdatedAt) {
      return
    }
    this.applyCoordinationUpdate(record, message.status, peer, message.at, message.note, message.shipping, event.id)
  }

  private addTimeline(record: OrderRecordV2, event: Omit<OrderTimelineEvent, 'id'> & { id?: string }): void {
    const id = event.id ?? `${event.kind}:${event.at}:${event.title}`.slice(0, 120)
    if (record.timeline.some((entry) => entry.id === id)) {
      // Same event id: never duplicate.
      if (event.kind !== 'blockchain_confirmation' && event.kind !== 'payment') return
    }
    const normalized = normalizeOrderTimelineEvent({ ...event, id })
    if (normalized) {
      record.timeline.push(normalized)
      record.timeline.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
      if (record.timeline.length > 500) record.timeline = record.timeline.slice(-500)
    }
  }

  /** Append a timeline event to an order (used by escrow/dispute/blockchain services). */
  addOrderTimeline(orderId: string, event: Omit<OrderTimelineEvent, 'id'> & { id?: string }): void {
    const record = this.map.get(orderId)
    if (!record) return
    this.addTimeline(record, event)
    record.updatedAt = Date.now()
    this.persist()
    this.publish()
  }

  private applyCoordinationUpdate(
    record: OrderRecordV2,
    status: OrderState,
    actorPubkey: string,
    at: number,
    note?: string,
    shipping?: OrderUpdateMessage['shipping'],
    sourceEventId?: string,
  ): void {
    record.coordinationUpdatedAt = Math.max(record.coordinationUpdatedAt ?? 0, at)
    const detail = note || shipping?.trackingNumber ? `${note ?? ''}${note && shipping?.trackingNumber ? ' · ' : ''}${shipping?.trackingNumber ? `tracking ${shipping.trackingNumber}` : ''}` : ''
    this.addTimeline(record, {
      id: sourceEventId ? `dm-${sourceEventId}` : undefined,
      at,
      kind: status === 'DISPUTE_OPENED' || status === 'UNDER_ARBITRATION' || status === 'DISPUTE_RESOLVED' ? 'dispute' : 'nostr',
      title: paymentStateLabel(status),
      ...(detail ? { detail } : {}),
      actorPubkey,
    })
    // Update state only if chain/tracker not currently overriding with a more advanced state.
    const tracked = this.tracker.get(record.snapshot.orderId)
    if (tracked) {
      this.tracker.applyCoordination(record.snapshot.orderId, {
        state: status as PaymentState,
        at,
        ...(sourceEventId ? { id: sourceEventId } : {}),
        ...(detail ? { detail } : {}),
      })
      record.state = tracked.state
    } else if (!CHAIN_AUTHORITATIVE_STATES.has(record.state) || !isPaymentState(status)) {
      record.state = status
    } else if (COORDINATION_ONLY_REMOTE_STATES.has(status)) {
      record.state = status
    }
    record.updatedAt = Date.now()
    this.persist()
    this.publish()
  }

  private onPaymentSnapshot(orderId: string, snapshot: PaymentSnapshot): void {
    const record = this.map.get(orderId)
    if (!record) return
    const prevState = record.state
    record.state = snapshot.state
    if (prevState !== snapshot.state) {
      const kind: OrderTimelineEvent['kind'] =
        snapshot.state === 'TRANSACTION_DETECTED' ||
        snapshot.state === 'AWAITING_CONFIRMATIONS' ||
        snapshot.state === 'RELEASE_TRANSACTION_BROADCAST' ||
        snapshot.state === 'REFUND_TRANSACTION_BROADCAST' ||
        snapshot.state === 'PAYMENT_RELEASED' ||
        snapshot.state === 'REFUNDED' ||
        snapshot.state === 'ESCROW_FUNDED' ||
        snapshot.state === 'DEPOSIT_CONFIRMED'
          ? snapshot.state.includes('RELEASED') || snapshot.state.includes('REFUNDED') || snapshot.state.includes('BROADCAST')
            ? 'bitcoin_transaction'
            : 'bitcoin_transaction'
          : 'payment'
      this.addTimeline(record, {
        id: `chain-${snapshot.state}-${snapshot.depositTxid ?? snapshot.releaseTxid ?? snapshot.refundTxid ?? ''}`,
        at: Date.now(),
        kind,
        title: snapshot.stateLabel,
        detail: `confirmations ${snapshot.confirmations}/${snapshot.requiredConfirmations}${snapshot.depositTxid ? ` · tx ${snapshot.depositTxid.slice(0, 12)}…` : ''}`,
        ...(snapshot.depositTxid ? { txid: snapshot.depositTxid } : {}),
        ...(snapshot.releaseTxid ? { txid: snapshot.releaseTxid } : {}),
        ...(snapshot.refundTxid ? { txid: snapshot.refundTxid } : {}),
        confirmations: snapshot.confirmations,
      })
    }
    // Sync any blockchain confirmation timeline entries not yet reflected.
    for (const history of snapshot.history) {
      if (/confirm/i.test(history.detail) || /reorg/i.test(history.detail)) {
        this.addTimeline(record, {
          id: `chain-h-${history.at}-${history.state}-${history.confirmations ?? ''}`,
          at: history.at,
          kind: /confirm/i.test(history.detail) && !/reorg/i.test(history.detail) ? 'blockchain_confirmation' : 'payment',
          title: history.state === 'ESCROW_FUNDED' && /confirm/i.test(history.detail) ? 'Blockchain confirmation' : history.state === 'PAYMENT_RELEASED' ? 'Payment released' : history.state === 'REFUNDED' ? 'Refund confirmed' : history.detail,
          detail: history.detail,
          ...(history.txid ? { txid: history.txid } : {}),
          ...(history.confirmations !== undefined ? { confirmations: history.confirmations } : {}),
        })
      }
    }
    if (snapshot.lastError && prevState === snapshot.state) {
      // Surface provider/stale errors in timeline only once per detail.
      this.addTimeline(record, {
        id: `chain-err-${snapshot.lastError.slice(0, 40)}`,
        at: Date.now(),
        kind: 'application',
        title: 'Blockchain provider warning',
        detail: snapshot.lastError,
      })
    }
    record.updatedAt = Date.now()
    this.persist()
    this.publish()
  }

  private attachTrackerIfPossible(orderId: string): void {
    const record = this.map.get(orderId)
    if (!record) return
    const snapshot = record.snapshot
    const escrow = effectiveEscrowConfig(record)
    if (!escrow.escrowAddress) return
    if (!isValidBitcoinAddress(escrow.escrowAddress, escrow.network)) return
    const existing = this.tracker.get(orderId)
    if (!existing) {
      try {
        this.tracker.register({
          orderId,
          escrowAddress: escrow.escrowAddress,
          network: escrow.network,
          expectedAmountSats: snapshot.escrowAmountSats,
          confirmationTarget: escrow.confirmationTarget,
          expiresAt: snapshot.expiresAt,
          ...(escrow.recoveryLockTime
            ? { recoveryAfter: snapshot.expiresAt + 30 * 24 * 60 * 60 * 1000 }
            : {}),
        })
      } catch {
        return
      }
    }
    if (escrow.sellerPayoutAddress) {
      this.tracker.setExpectedAddresses(orderId, { releaseAddress: escrow.sellerPayoutAddress })
    }
    if (escrow.buyerRefundAddress) {
      this.tracker.setExpectedAddresses(orderId, { refundAddress: escrow.buyerRefundAddress })
    }
    if (record.coordinationUpdatedAt && record.state && COORDINATION_ONLY_REMOTE_STATES.has(record.state)) {
      this.tracker.applyCoordination(orderId, {
        state: record.state as PaymentState,
        at: record.coordinationUpdatedAt,
        detail: `Order state ${paymentStateLabel(record.state)}`,
      })
    }
    void this.tracker.refreshOrder(orderId).catch(() => undefined)
  }



  // -------------------------------------------------------------------------
  // Encrypted DM sending
  // -------------------------------------------------------------------------

  private async sendEncryptedDm(peerPubkey: string, plaintext: string, label: string): Promise<Event> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const ciphertext = this.nostr.encryptDm(peerPubkey, plaintext)
    const template = buildDmTemplate(ciphertext, {
      recipient: peerPubkey,
      hashtag: normalizeHashtag(this.nostr.hashtag.value),
    })
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, label)
    if (res.ok === 0) throw new Error('No relay accepted the encrypted order message — check Settings → Relays')
    this.seenEvents.add(event.id)
    return event
  }

  // -------------------------------------------------------------------------
  // Checkout
  // -------------------------------------------------------------------------

  /**
   * Create one immutable order snapshot per seller (and currency) from the cart,
   * validate live prices/availability, send encrypted snapshots to sellers and
   * clear the cart on success.
   */
  async checkout(params: CheckoutParams): Promise<CreatedOrdersResult> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const secret = this.nostr.getSecretKeyHex()
    if (!isEscrowNetwork(params.network)) throw new Error('Invalid Bitcoin network')
    const items = this.cart.items.value
    if (!items.length) throw new Error('Your cart is empty')
    if (!params.arbitrator || !params.arbitrator.pubkey || !params.arbitrator.bitcoinPubkey) {
      throw new Error('Select a verified arbitrator before checkout')
    }
    if (!params.arbitrator.networks.includes(params.network)) {
      throw new Error(`The selected arbitrator does not support ${params.network}`)
    }
    if (!Number.isSafeInteger(params.minerFeeSats) || params.minerFeeSats <= 0) {
      throw new Error('Invalid miner fee budget')
    }
    if (params.arbitrator.pubkey === me) throw new Error('You cannot act as arbitrator on your own order')
    const now = params.now ?? Date.now()
    const confirmationTarget =
      typeof params.confirmationTarget === 'number' && Number.isInteger(params.confirmationTarget) && params.confirmationTarget >= 1
        ? Math.min(params.confirmationTarget, 100)
        : 1

    // Validate against live stores before creating any order.
    const lookup = CartService.lookupFromStores((address) => {
      const store = storeService.storeByAddress(address)
      if (!store) return { payload: null, locked: false }
      const payload = storeService.payloadFor(store)
      return { payload, locked: store.isPrivate && !payload }
    })
    const validation = this.cart.validate(lookup)
    if (!validation.valid) {
      const issue = validation.issues[0]
      throw new Error(issue ? issue.message : 'Cart contains invalid items — refresh your cart before checkout')
    }

    const totals = this.cart.totals()
    const buyerWallet =
      params.buyerRefundAddress?.trim() ||
      deriveIdentityEscrowWallet(secret, me, params.network).address
    if (!isValidBitcoinAddress(buyerWallet, params.network)) {
      throw new Error(`Enter a valid ${params.network} buyer refund address`)
    }
    const expiresInMs =
      typeof params.expiresInMs === 'number' && params.expiresInMs >= 60_000
        ? params.expiresInMs
        : 48 * 60 * 60 * 1000
    const created: OrderRecordV2[] = []
    let totalSats = 0

    // Prepare all snapshots first so we fail before publishing partially.
    const prepared: { record: OrderRecordV2; sellerPubkey: string }[] = []
    for (const sellerGroup of totals.sellers) {
      if (sellerGroup.storePubkey === me) {
        throw new Error('You cannot buy products from your own store')
      }
      const store = storeService.storeByAddress(sellerGroup.storeAddress)
      const payload = store ? storeService.payloadFor(store) : null
      const storeName = payload?.name ?? sellerGroup.storeName
      const sellerPayoutAddress =
        payload?.payment.method === 'btc' && isValidBitcoinAddress(payload.payment.value, params.network)
          ? payload.payment.value.trim()
          : ''
      for (const currency of Object.keys(sellerGroup.subtotalMinorByCurrency)) {
        const currencyLines = sellerGroup.items.filter((line) => line.item.currency === currency)
        if (!currencyLines.length) continue
        const orderId = newOrderId(now)
        const buyerBtc = deriveEscrowKey(secret, orderId)
        const subtotalMinor = currencyLines.reduce((sum, line) => sum + line.subtotalMinor, 0)
        const itemSats = currencyLines.reduce((sum, line) => sum + line.subtotalSats, 0)
        const shippingMinor =
          currency === Object.keys(sellerGroup.shippingMinorByCurrency)[0]
            ? sellerGroup.shippingMinorByCurrency[currency] ?? 0
            : 0
        const shippingSats = shippingMinor > 0 ? satsFromMinor(shippingMinor, currency as OrderSnapshot['currency']) : 0
        const orderTotalSats = currencyLines.reduce((sum, line) => sum + line.subtotalSats, 0) + shippingSats
        if (!Number.isSafeInteger(orderTotalSats) || orderTotalSats <= 0) {
          throw new Error('Order total is invalid')
        }
        const arbitratorFeeSats = arbitratorFeeSatsFor(params.arbitrator.feePolicy, orderTotalSats)
        if (arbitratorFeeSats + params.minerFeeSats >= orderTotalSats) {
          throw new Error('Order total is too small to cover arbitrator and miner fees')
        }
        const escrowAmountSats = orderTotalSats + arbitratorFeeSats
        const snapshot = buildOrderSnapshot({
          orderId,
          buyerPubkey: me,
          buyerName: (params.buyerName || '').trim().slice(0, 64) || 'Buyer',
          sellerPubkey: sellerGroup.storePubkey,
          storeId: sellerGroup.storeId,
          storeAddress: storeAddress(sellerGroup.storePubkey, sellerGroup.storeId),
          storeName: storeName.slice(0, 100) || 'Store',
          items: currencyLines.map((line) => ({
            productId: line.item.productId,
            name: line.item.productName,
            description: line.item.productDescription,
            category: line.item.category,
            categoryIds: line.item.categoryIds,
            ...(line.item.variantId ? { variantId: line.item.variantId } : {}),
            ...(line.item.variantName ? { variantName: line.item.variantName } : {}),
            quantity: line.item.quantity,
            unitPriceMinor: line.item.unitPriceMinor,
            currency: line.item.currency,
            lineSubtotalMinor: line.subtotalMinor,
            lineSats: line.subtotalSats,
            ...(line.item.imageId ? { imageId: line.item.imageId } : {}),
          })),
          currency: currency as OrderSnapshot['currency'],
          subtotalMinor,
          shippingMinor,
          totalMinor: subtotalMinor + shippingMinor,
          totalSats: orderTotalSats,
          escrowAmountSats,
          shipping: params.shipping ? { ...params.shipping } : null,
          arbitrator: {
            pubkey: params.arbitrator.pubkey,
            btcPubkey: params.arbitrator.bitcoinPubkey,
            name: params.arbitrator.name,
            feeSats: arbitratorFeeSats,
            payoutAddress: params.arbitrator.payoutAddress,
          },
          escrow: {
            network: params.network,
            confirmationTarget,
            buyerBtcPubkey: buyerBtc.publicKey,
            sellerBtcPubkey: '',
            arbitratorBtcPubkey: params.arbitrator.bitcoinPubkey,
            buyerRefundAddress: buyerWallet,
            sellerPayoutAddress,
            escrowAddress: '',
            witnessScript: '',
            minerFeeSats: params.minerFeeSats,
          },
          createdAt: now,
          expiresAt: now + expiresInMs,
          expirationPolicy: `Unfunded escrow expires after ${Math.round(expiresInMs / 3_600_000)} hours; funded 2-of-3 escrow never expires unilaterally.`,
        })
        const record: OrderRecordV2 = {
          snapshot,
          role: 'buyer',
          state: 'AWAITING_PAYMENT',
          timeline: [
            {
              id: `created-${snapshot.termsHash.slice(0, 16)}`,
              at: now,
              kind: 'application',
              title: 'Immutable order snapshot created',
              detail: `${snapshot.items.reduce((sum, item) => sum + item.quantity, 0)} item(s) · ${snapshot.totalSats.toLocaleString('en-US')} sats + ${snapshot.arbitrator.feeSats.toLocaleString('en-US')} sats arbitrator fee`,
              actorPubkey: me,
            },
            {
              id: `arbitrator-${snapshot.orderId}`,
              at: now,
              kind: 'application',
              title: `Arbitrator selected: ${snapshot.arbitrator.name}`,
              detail: `Arbitrator pubkey ${snapshot.arbitrator.pubkey.slice(0, 16)}… · fee ${snapshot.arbitrator.feeSats} sats disclosed before funding`,
            },
          ],
          createdAt: now,
          updatedAt: now,
        }
        prepared.push({ record, sellerPubkey: sellerGroup.storePubkey })
        totalSats += orderTotalSats
      }
    }
    if (!prepared.length) throw new Error('No purchasable items in your cart')

    // Publish encrypted order snapshots to each seller; rollback local state if publishing fails.
    const publishedEvents: Event[] = []
    try {
      for (const entry of prepared) {
        const message: OrderSnapshotMessage = {
          v: 1,
          type: 'order-snapshot',
          order: entry.record.snapshot,
          at: now,
        }
        const event = await this.sendEncryptedDm(
          entry.sellerPubkey,
          serializeOrderSnapshotMessage(message),
          `order ${entry.record.snapshot.orderId} → seller ${entry.sellerPubkey.slice(0, 8)}…`,
        )
        publishedEvents.push(event)
        if (entry.record.timeline[0]) {
          entry.record.timeline.push({
            id: `nostr-sent-${event.id}`,
            at: Date.now(),
            kind: 'nostr',
            title: 'Encrypted order snapshot sent',
            detail: 'Order details shared privately with the seller via NIP-04 DM',
          })
        }
      }
    } catch (err) {
      throw new Error(`Checkout could not publish encrypted order snapshot: ${(err as Error)?.message ?? String(err)}`)
    }

    for (const entry of prepared) {
      this.map.set(entry.record.snapshot.orderId, entry.record)
      this.addTimeline(entry.record, {
        id: `created-${entry.record.snapshot.termsHash.slice(0, 16)}`,
        at: now,
        kind: 'application',
        title: 'Immutable order snapshot created',
      })
      created.push(entry.record)
    }
    this.cart.clear()
    this.persist()
    this.publish()
    this.nostr.log(
      'ok',
      'orders',
      `Checkout created ${created.length} seller-specific order(s) · ${totalSats.toLocaleString('en-US')} sats total`,
    )
    return { orders: created, totalSats }
  }

  /** Seller confirms order terms are accepted (escrow contract creation happens via escrowService). */
  async publishOrderUpdate(
    orderId: string,
    status: OrderState,
    options: { note?: string; shipping?: OrderUpdateMessage['shipping']; txid?: string } = {},
  ): Promise<OrderRecordV2> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const record = this.map.get(orderId)
    if (!record) throw new Error('Order not found')
    if (record.snapshot.buyerPubkey !== me && record.snapshot.sellerPubkey !== me) {
      throw new Error('Only the buyer or seller can update this order')
    }
    const at = Math.max(Date.now(), (record.coordinationUpdatedAt ?? 0) + 1)
    const peer = record.role === 'buyer' ? record.snapshot.sellerPubkey : record.snapshot.buyerPubkey
    const message: OrderUpdateMessage = {
      v: 1,
      type: 'order-update',
      orderId,
      status,
      actorPubkey: me,
      at,
      ...(options.note ? { note: options.note.slice(0, 400) } : {}),
      ...(options.shipping ? { shipping: options.shipping } : {}),
      ...(options.txid ? { txid: options.txid } : {}),
    }
    const event = await this.sendEncryptedDm(peer, serializeOrderUpdateMessage(message), `order update ${orderId} → ${status}`)
    const previous = record.state
    this.applyCoordinationUpdate(record, status, me, at, options.note, options.shipping, event.id)
    this.nostr.log('ok', 'orders', `Order ${orderId}: ${paymentStateLabel(previous)} → ${paymentStateLabel(status)}`)
    return record
  }

  /** Seller marks a funded order as shipped / ready (coordination only; payment stays chain-verified). */
  async markShipped(
    orderId: string,
    shipping: { carrier?: string; trackingNumber?: string },
  ): Promise<OrderRecordV2> {
    const me = this.nostr.pubkey.value
    const record = this.map.get(orderId)
    if (!record) throw new Error('Order not found')
    if (record.snapshot.sellerPubkey !== me) throw new Error('Only the seller can mark an order shipped')
    return this.publishOrderUpdate(orderId, 'PRODUCT_SHIPPED', {
      note: 'Seller marked the order shipped',
      shipping: { ...shipping, shippedAt: Date.now() },
    })
  }

  /** Seller accepts the order and starts escrow contract negotiation. */
  async markAwaitingFulfilment(orderId: string): Promise<OrderRecordV2> {
    const me = this.nostr.pubkey.value
    const record = this.map.get(orderId)
    if (!record) throw new Error('Order not found')
    if (record.snapshot.sellerPubkey !== me) throw new Error('Only the seller can accept this order')
    return this.publishOrderUpdate(orderId, 'AWAITING_SELLER_FULFILMENT', { note: 'Order accepted by seller' })
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------

  get(orderId: string): OrderRecordV2 | undefined {
    return this.map.get(orderId)
  }

  list(): OrderRecordV2[] {
    return this.orders.value
  }

  buyerOrders(): OrderRecordV2[] {
    return this.orders.value.filter((order) => order.role === 'buyer')
  }

  sellerOrders(): OrderRecordV2[] {
    return this.orders.value.filter((order) => order.role === 'seller')
  }

  forEscrowAddress(address: string): OrderRecordV2 | undefined {
    return this.orders.value.find((order) => order.snapshot.escrow.escrowAddress === address)
  }

  /** Record that an escrow contract was co-signed and its address is now known. */
  attachEscrowAddress(
    orderId: string,
    escrow: {
      escrowAddress: string
      witnessScript: string
      sellerBtcPubkey: string
      sellerPayoutAddress: string
      buyerRefundAddress?: string
      arbitratorBtcPubkey?: string
    },
  ): OrderRecordV2 | null {
    const record = this.map.get(orderId)
    if (!record) return null
    if (!isValidBitcoinAddress(escrow.escrowAddress, record.snapshot.escrow.network)) return null
    record.negotiatedEscrow = {
      ...record.snapshot.escrow,
      escrowAddress: escrow.escrowAddress,
      witnessScript: escrow.witnessScript,
      sellerBtcPubkey: escrow.sellerBtcPubkey,
      sellerPayoutAddress: escrow.sellerPayoutAddress,
      ...(escrow.buyerRefundAddress ? { buyerRefundAddress: escrow.buyerRefundAddress } : {}),
      ...(escrow.arbitratorBtcPubkey ? { arbitratorBtcPubkey: escrow.arbitratorBtcPubkey } : {}),
    }
    record.updatedAt = Date.now()
    this.addTimeline(record, {
      id: `escrow-contract-${orderId}`,
      at: Date.now(),
      kind: 'application',
      title: '2-of-3 multisig escrow contract configured',
      detail: `Deposit address ${escrow.escrowAddress} · buyer, seller and arbitrator keys verified`,
    })
    this.persist()
    this.publish()
    this.attachTrackerIfPossible(orderId)
    return record
  }
}

export const orderService = new OrderService(defaultNostr, paymentTracker, cartService)
void nip19
void CLIENT_TAG
void hashOrderTerms
