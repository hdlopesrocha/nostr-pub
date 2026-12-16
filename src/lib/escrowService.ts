/**
 * Self-custodial Bitcoin escrow service for the Nostr store.
 *
 * Coordinates 2-of-2 P2WSH multisig escrow contracts over Nostr:
 *  - buyer sends an encrypted escrow-request DM (buyer Bitcoin key + refund address),
 *  - seller publishes a kind-30073 EscrowContract with both Bitcoin keys, escrow
 *    address/script, payout/refund addresses and fiat/BTC amount,
 *  - buyer co-signs the identical kind-30073 contract (both events must exist),
 *  - buyer deposits BTC to the escrow address and publishes a kind-1074
 *    `funded` action after chain API verification,
 *  - seller marks `delivered`, buyer signs and publishes a release PSBT
 *    (`release-psbt`), seller co-signs, finalizes, broadcasts and publishes
 *    `released`; refund works symmetrically (`refund-psbt` -> `refunded`).
 * Escrow state is a pure fold over the co-signed contract + validated actions.
 */
import { ref, watch } from 'vue'
import type { Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag, nowSec } from './protocol'
import { describeError } from './ui'
import { satsAmount } from './fx'
import { storeService, type OrderRecord } from './storeService'
import { storeAddress, type StoreProduct } from './storeProtocol'
import { messengerService, type EscrowRequestRecord } from './messengerService'
import {
  ESCROW_DEFAULT_FEE_SATS,
  broadcastEscrowTx,
  computeEscrowAddress,
  coSignAndFinalizeEscrowPsbt,
  createEscrowSpendPsbt,
  deriveEscrowKey,
  deriveIdentityEscrowWallet,
  fetchEscrowUtxos,
  getConfiguredEscrowNetwork,
  inspectEscrowSpendPsbt,
  isEscrowNetwork,
  isValidBitcoinAddress,
  isValidBitcoinPubkey,
  type ChainRequestOptions,
  type EscrowNetwork,
  type EscrowSpendParams,
  type EscrowUtxo,
  type EscrowWallet,
} from './escrowBitcoin'
import {
  buildEscrowActionTemplate,
  buildEscrowContractTemplate,
  defaultEscrowFeeSats,
  deriveEscrowState,
  escrowContractTermsEqual,
  normalizeEscrowActionPayload,
  normalizeEscrowContractPayload,
  normalizeEscrowRequestPayload,
  parseEscrowActionEvent,
  parseEscrowContractEvent,
  type EscrowActionData,
  type EscrowActionPayload,
  type EscrowActionRecordLike,
  type EscrowActionType,
  type EscrowContractPayload,
  type EscrowRequestPayload,
  type EscrowState,
} from './escrowProtocol'

export interface EscrowActionRecord extends EscrowActionRecordLike {
  event: Event
  eventCreatedAt: number
}

export interface EscrowContractRecord {
  orderId: string
  contract: EscrowContractPayload | null
  sellerSigned: boolean
  buyerSigned: boolean
  matched: boolean
  sellerContractEventId: string | null
  buyerContractEventId: string | null
  actions: EscrowActionRecord[]
  state: EscrowState
  updatedAt: number
}

interface ContractEntry {
  event: Event
  payload: EscrowContractPayload
}

export interface RequestEscrowOptions {
  refundAddress?: string
  feeSats?: number
  network?: EscrowNetwork
}

export interface AcceptEscrowOptions {
  payoutAddress?: string
}

export class EscrowService {
  readonly records = ref<EscrowContractRecord[]>([])
  readonly loading = ref(true)

  private readonly nostr: NostrService
  private recordMap = new Map<string, EscrowContractRecord>()
  private sellerContracts = new Map<string, ContractEntry>()
  private buyerContracts = new Map<string, ContractEntry>()
  private actions = new Map<string, Map<string, EscrowActionRecord>>()
  private releasedSync = new Set<string>()
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private stopOrdersWatch: (() => void) | null = null
  private started = false
  private hashtag = ''

  constructor(nostr: NostrService) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.hashtag = this.nostr.hashtag.value
    this.resubscribe()
    this.stopWatch = watch(
      () => `${this.nostr.hashtag.value}|${this.nostr.relays.value.join(',')}`,
      () => {
        this.hashtag = this.nostr.hashtag.value
        this.resubscribe()
      },
    )
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => this.syncReleasedOrders(),
    )
    this.stopOrdersWatch = watch(
      () => storeService.orders.value.map((o) => `${o.orderId}:${o.status}:${o.isMine}`).join(','),
      () => this.syncReleasedOrders(),
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopWatch?.()
    this.stopIdentityWatch?.()
    this.stopOrdersWatch?.()
  }

  refresh(): void {
    this.resubscribe()
  }

  private reset(): void {
    this.recordMap.clear()
    this.sellerContracts.clear()
    this.buyerContracts.clear()
    this.actions.clear()
    this.releasedSync.clear()
    this.records.value = []
    this.loading.value = true
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.reset()
    if (!this.started) return
    const hashtag = this.hashtag
    this.nostr.log('info', 'escrow', `Subscribing to #${hashtag} self-escrow contracts and actions`)
    this.unsub = this.nostr.subscribe(
      [{ kinds: [KINDS.ESCROW_CONTRACT, KINDS.ESCROW_ACTION], '#t': [hashtag] }],
      {
        onevent: (event) => this.onEvent(event),
        oneose: () => {
          this.loading.value = false
        },
        onclose: (reasons) => {
          this.loading.value = false
          if (reasons.length) this.nostr.log('warn', 'escrow', `Escrow subscription closed on ${reasons.length} relay(s)`)
        },
      },
    )
  }

  private onEvent(event: Event): void {
    try {
      if (event.kind === KINDS.ESCROW_CONTRACT) this.indexContract(event)
      else if (event.kind === KINDS.ESCROW_ACTION) this.indexAction(event)
    } catch (err) {
      this.nostr.log('warn', 'escrow', `Ignored malformed escrow event: ${describeError(err)}`)
    }
  }

  private isNewerContractEvent(next: Event, existing: Event): boolean {
    if (next.created_at !== existing.created_at) return next.created_at > existing.created_at
    return next.id < existing.id
  }

  private indexContract(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    let parsed: ReturnType<typeof parseEscrowContractEvent>
    try {
      parsed = parseEscrowContractEvent(event)
    } catch (err) {
      this.nostr.log('warn', 'escrow', `Ignored invalid escrow contract: ${describeError(err)}`)
      return
    }
    const orderId = parsed.payload.orderId
    const map = parsed.role === 'seller' ? this.sellerContracts : this.buyerContracts
    const existing = map.get(orderId)
    if (existing) {
      if (existing.event.id === event.id) return
      if (!this.isNewerContractEvent(event, existing.event)) return
    }
    map.set(orderId, { event, payload: parsed.payload })
    this.recomputeRecord(orderId)
  }

  private indexAction(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    let payload: EscrowActionPayload
    try {
      payload = parseEscrowActionEvent(event)
    } catch (err) {
      this.nostr.log('warn', 'escrow', `Ignored invalid escrow action: ${describeError(err)}`)
      return
    }
    const orderId = payload.orderId
    let map = this.actions.get(orderId)
    if (!map) {
      map = new Map()
      this.actions.set(orderId, map)
    }
    if (map.has(event.id)) return
    map.set(event.id, {
      id: event.id,
      actorPubkey: event.pubkey.toLowerCase(),
      payload,
      eventCreatedAt: event.created_at,
      event,
    })
    this.recomputeRecord(orderId)
  }

  private recomputeRecord(orderId: string): void {
    const seller = this.sellerContracts.get(orderId)
    const buyer = this.buyerContracts.get(orderId)
    const contract = seller?.payload ?? buyer?.payload ?? null
    const sellerSigned = !!seller
    const buyerSigned = !!seller && !!buyer && escrowContractTermsEqual(seller.payload, buyer.payload)
    const matched = sellerSigned && buyerSigned
    const rawActions = [...(this.actions.get(orderId)?.values() ?? [])]
    rawActions.sort(
      (a, b) =>
        a.payload.createdAt - b.payload.createdAt ||
        a.eventCreatedAt - b.eventCreatedAt ||
        a.id.localeCompare(b.id),
    )
    const state = deriveEscrowState(contract, { buyerSigned, sellerSigned, matched }, rawActions)
    if (!contract && rawActions.length === 0) {
      this.recordMap.delete(orderId)
    } else {
      const record: EscrowContractRecord = {
        orderId,
        contract,
        sellerSigned,
        buyerSigned,
        matched,
        sellerContractEventId: seller?.event.id ?? null,
        buyerContractEventId: buyer?.event.id ?? null,
        actions: rawActions,
        state,
        updatedAt: Date.now(),
      }
      this.recordMap.set(orderId, record)
    }
    this.publishRecords()
    if (matched && contract && state.released) {
      this.maybeMarkOrderPaid(contract)
    }
  }

  private publishRecords(): void {
    this.records.value = [...this.recordMap.values()].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.orderId.localeCompare(b.orderId),
    )
  }

  /** Reactive lookup for UI/API: escrow record for an order id (if any). */
  recordFor(orderId: string): EscrowContractRecord | undefined {
    return this.records.value.find((r) => r.orderId === orderId)
  }

  /** Escrow request DM records for an order (buyer outgoing or seller incoming). */
  requestsForOrder(orderId: string): EscrowRequestRecord[] {
    return messengerService.escrowRequests.value
      .filter((r) => r.request.orderId === orderId)
      .sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))
  }

  currentWallet(network: EscrowNetwork = getConfiguredEscrowNetwork()): EscrowWallet {
    const me = this.nostr.pubkey.value
    const secret = this.nostr.getSecretKeyHex()
    return deriveIdentityEscrowWallet(secret, me, network)
  }

  private requireMe(): string {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    return me
  }

  private maybeMarkOrderPaid(contract: EscrowContractPayload): void {
    if (contract.buyerPubkey !== this.nostr.pubkey.value) return
    if (this.releasedSync.has(contract.orderId)) return
    const order = storeService.orders.value.find((o) => o.orderId === contract.orderId && o.isMine)
    if (!order) return
    if (order.status === 'paid') {
      this.releasedSync.add(contract.orderId)
      return
    }
    this.releasedSync.add(contract.orderId)
    void storeService
      .setOrderStatus(order, 'paid')
      .then(() => {
        this.nostr.log('info', 'escrow', `Order ${contract.orderId} marked paid after escrow release`)
      })
      .catch((err) => {
        this.releasedSync.delete(contract.orderId)
        this.nostr.log('warn', 'escrow', `Could not mark order paid after release: ${describeError(err)}`)
      })
  }

  private syncReleasedOrders(): void {
    for (const record of this.recordMap.values()) {
      if (record.state.released && record.contract) this.maybeMarkOrderPaid(record.contract)
    }
  }

  private validateContractSignatureMatch(contract: EscrowContractPayload, role: 'buyer' | 'seller'): void {
    const me = this.requireMe()
    const expected = role === 'buyer' ? contract.buyerPubkey : contract.sellerPubkey
    if (expected !== me) throw new Error(`Only the ${role} can perform this escrow step`)
  }

  private contractSpendParams(
    contract: EscrowContractPayload,
    utxo: EscrowUtxo,
    destinationAddress: string,
    feeSats = contract.feeSats,
  ): EscrowSpendParams {
    return {
      buyerBtcPubkey: contract.buyerBtcPubkey,
      sellerBtcPubkey: contract.sellerBtcPubkey,
      escrowUtxo: utxo,
      destinationAddress,
      feeSats,
      network: contract.network,
    }
  }

  private fundingUtxo(record: EscrowContractRecord): EscrowUtxo {
    const funding = record.state.funding
    if (!funding || !funding.payload.data.txid || funding.payload.data.vout === undefined || !funding.payload.data.valueSats) {
      throw new Error('Escrow has not been funded yet')
    }
    return {
      txid: funding.payload.data.txid,
      vout: funding.payload.data.vout,
      valueSats: funding.payload.data.valueSats,
    }
  }

  private async publishAction(
    contract: EscrowContractPayload,
    action: EscrowActionType,
    data: EscrowActionData,
  ): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const existing = this.recordMap.get(contract.orderId)
    const maxCreatedAt = existing
      ? existing.actions.reduce((max, rec) => Math.max(max, rec.payload.createdAt), 0)
      : 0
    const createdAt = Math.max(Date.now(), maxCreatedAt + 1)
    const payload = normalizeEscrowActionPayload({
      v: 1,
      type: 'escrow-action',
      orderId: contract.orderId,
      contractId: contract.orderId,
      action,
      actorPubkey: me,
      data,
      createdAt,
    })
    const template = buildEscrowActionTemplate(payload, {
      hashtag: this.hashtag || normalizeHashtag(this.nostr.hashtag.value),
      buyerPubkey: contract.buyerPubkey,
      sellerPubkey: contract.sellerPubkey,
    })
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(event, `escrow ${action} ${contract.orderId}`)
    if (ok === 0) throw new Error(`No relay accepted the escrow ${action} action — check Settings → Relays`)
    this.indexAction(event)
    const updated = this.recordMap.get(contract.orderId)
    if (!updated) throw new Error('Escrow record missing after publishing action')
    return updated
  }

  private nextContractSec(orderId: string, role: 'buyer' | 'seller'): number {
    const map = role === 'seller' ? this.sellerContracts : this.buyerContracts
    const existing = map.get(orderId)
    return Math.max(nowSec(), existing ? existing.event.created_at + 1 : 0)
  }

  private matchedRecord(orderId: string): EscrowContractRecord {
    const record = this.recordMap.get(orderId)
    const contract = record?.contract
    if (!record || !contract || !record.matched) {
      throw new Error('No co-signed self-escrow contract exists for this order yet')
    }
    return record
  }

  /**
   * Buyer starts escrow: create an encrypted escrow-request DM with this
   * identity's per-order Bitcoin escrow public key and refund address.
   */
  async requestEscrow(orderId: string, options: RequestEscrowOptions = {}): Promise<EscrowRequestRecord> {
    const me = this.requireMe()
    if (this.recordMap.has(orderId)) {
      throw new Error('An escrow contract already exists for this order')
    }
    const order = storeService.orders.value.find((o) => o.orderId === orderId && o.isMine)
    if (!order) throw new Error('Order not found among your own orders')
    if (order.status !== 'locked') throw new Error('Only locked orders can start self-escrow')
    if (order.storePubkey === me) throw new Error('You cannot open escrow on your own store')
    const store = storeService.storeByAddress(storeAddress(order.storePubkey, order.storeId))
    const payload = store ? storeService.payloadFor(store) : null
    if (!store || !payload) throw new Error('Store details are unavailable — unlock the store before starting escrow')
    const product = payload.products.find((p) => p.id === order.productId)
    if (!product) throw new Error('Product not found in the store')
    const network = options.network && isEscrowNetwork(options.network) ? options.network : getConfiguredEscrowNetwork()
    const feeSats =
      options.feeSats && Number.isInteger(options.feeSats) && options.feeSats > 0
        ? options.feeSats
        : defaultEscrowFeeSats()
    const amountSats = satsAmount(product.price, product.currency)
    if (!Number.isFinite(amountSats) || amountSats <= feeSats + 546) {
      throw new Error('Product amount is too small to cover the self-escrow fee and dust limit')
    }
    const defaultRefund = deriveIdentityEscrowWallet(this.nostr.getSecretKeyHex(), me, network).address
    const refundAddress = (options.refundAddress ?? '').trim() || defaultRefund
    if (!isValidBitcoinAddress(refundAddress, network)) {
      throw new Error(`Enter a valid ${network} Bitcoin refund address`)
    }
    const buyerKey = deriveEscrowKey(this.nostr.getSecretKeyHex(), orderId)
    const request = normalizeEscrowRequestPayload({
      v: 1,
      type: 'escrow-request',
      orderId,
      storeId: order.storeId,
      storePubkey: order.storePubkey,
      storeName: payload.name,
      productId: product.id,
      productName: product.name,
      buyerPubkey: me,
      buyerBtcPubkey: buyerKey.publicKey,
      buyerRefundAddress: refundAddress,
      network,
      amountFiat: product.price,
      currency: product.currency,
      amountSats,
      feeSats,
      createdAt: Date.now(),
    })
    const record = await messengerService.sendEscrowRequest(order.storePubkey, request)
    this.nostr.log(
      'ok',
      'escrow',
      `Escrow requested for “${product.name}” (${amountSats} sats) · encrypted request sent via Nostr`,
    )
    return record
  }

  /**
   * Seller accepts the buyer's latest escrow request by publishing the
   * kind-30073 2-of-2 multisig contract (buyer then co-signs identical terms).
   */
  async acceptEscrowRequest(orderId: string, options: AcceptEscrowOptions = {}): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.recordMap.get(orderId)
    if (record?.matched) throw new Error('This escrow contract is already co-signed and active')
    const requests = this.requestsForOrder(orderId).filter(
      (r) => !r.fromMe && r.request.storePubkey === me && r.request.buyerPubkey !== me,
    )
    const requestRecord = requests[requests.length - 1]
    if (!requestRecord) throw new Error('No incoming escrow request found for this order')
    const request = normalizeEscrowRequestPayload(requestRecord.request)
    const network = request.network
    const existingStore = storeService.storeByAddress(storeAddress(me, request.storeId))
    const storePayload = existingStore ? storeService.payloadFor(existingStore) : null
    let payoutAddress = (options.payoutAddress ?? '').trim()
    if (!payoutAddress) {
      if (
        storePayload?.payment.method === 'btc' &&
        isValidBitcoinAddress(storePayload.payment.value, network)
      ) {
        payoutAddress = storePayload.payment.value.trim()
      } else {
        payoutAddress = deriveIdentityEscrowWallet(this.nostr.getSecretKeyHex(), me, network).address
      }
    }
    if (!isValidBitcoinAddress(payoutAddress, network)) {
      throw new Error(`Enter a valid ${network} Bitcoin payout address`)
    }
    const sellerKey = deriveEscrowKey(this.nostr.getSecretKeyHex(), orderId)
    const escrow = computeEscrowAddress(request.buyerBtcPubkey, sellerKey.publicKey, network)
    const contract = normalizeEscrowContractPayload({
      v: 1,
      type: 'escrow-contract',
      contractId: orderId,
      orderId,
      storeId: request.storeId,
      storePubkey: request.storePubkey,
      storeName: request.storeName,
      productId: request.productId,
      productName: request.productName,
      buyerPubkey: request.buyerPubkey,
      sellerPubkey: me,
      buyerBtcPubkey: request.buyerBtcPubkey,
      sellerBtcPubkey: sellerKey.publicKey,
      buyerRefundAddress: request.buyerRefundAddress,
      sellerPayoutAddress: payoutAddress,
      escrowAddress: escrow.escrowAddress,
      witnessScript: escrow.witnessScript,
      network,
      amountFiat: request.amountFiat,
      currency: request.currency,
      amountSats: request.amountSats,
      feeSats: request.feeSats,
      createdAt: Date.now(),
    })
    const template = buildEscrowContractTemplate(contract, {
      hashtag: this.hashtag || normalizeHashtag(this.nostr.hashtag.value),
      createdAt: this.nextContractSec(orderId, 'seller'),
    })
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(event, `escrow contract ${orderId}`)
    if (ok === 0) throw new Error('No relay accepted the escrow contract — check Settings → Relays')
    this.indexContract(event)
    this.nostr.log(
      'ok',
      'escrow',
      `Self-escrow contract proposed for order ${orderId} · 2-of-2 address ${escrow.escrowAddress}`,
    )
    const updated = this.recordMap.get(orderId)
    if (!updated) throw new Error('Escrow record missing after proposing contract')
    return updated
  }

  /** Buyer co-signs the seller's proposed contract with identical terms. */
  async signEscrowContract(orderId: string): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.recordMap.get(orderId)
    if (!record || !record.sellerSigned || !record.contract) {
      throw new Error('No seller-proposed escrow contract is available to sign')
    }
    if (record.matched) return record
    const contract = normalizeEscrowContractPayload(record.contract)
    this.validateContractSignatureMatch(contract, 'buyer')
    const buyerKey = deriveEscrowKey(this.nostr.getSecretKeyHex(), orderId)
    if (buyerKey.publicKey !== contract.buyerBtcPubkey) {
      throw new Error('Contract buyer Bitcoin escrow key does not match this identity')
    }
    const template = buildEscrowContractTemplate(contract, {
      hashtag: this.hashtag || normalizeHashtag(this.nostr.hashtag.value),
      createdAt: this.nextContractSec(orderId, 'buyer'),
    })
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(event, `escrow counter-sign ${orderId}`)
    if (ok === 0) throw new Error('No relay accepted the escrow signature — check Settings → Relays')
    this.indexContract(event)
    this.nostr.log('ok', 'escrow', `Co-signed self-escrow contract for order ${orderId}`)
    return this.recordMap.get(orderId) ?? record
  }

  async cancelEscrow(orderId: string, reason = ''): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    if (contract.buyerPubkey !== me && contract.sellerPubkey !== me) {
      throw new Error('Only escrow participants can cancel')
    }
    if (record.state.funded) throw new Error('Escrow is funded — use the refund flow instead')
    if (record.state.released || record.state.refunded || record.state.cancelled) {
      throw new Error('Escrow is already finalized')
    }
    return this.publishAction(contract, 'cancelled', reason ? { reason } : {})
  }

  async disputeEscrow(orderId: string, reason = ''): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    if (contract.buyerPubkey !== me && contract.sellerPubkey !== me) {
      throw new Error('Only escrow participants can open a dispute')
    }
    if (!record.state.funded) throw new Error('Escrow is not funded yet')
    if (record.state.released || record.state.refunded || record.state.cancelled) {
      throw new Error('Escrow is already finalized')
    }
    return this.publishAction(contract, 'disputed', reason ? { reason } : {})
  }

  /**
   * Buyer checks the escrow address via the Bitcoin API and publishes the
   * funded action once a deposit UTXO covering the amount is visible.
   */
  async confirmEscrowFunding(orderId: string, options: ChainRequestOptions = {}): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    this.validateContractSignatureMatch(contract, 'buyer')
    if (record.state.released || record.state.refunded || record.state.cancelled) {
      throw new Error('Escrow is already finalized')
    }
    if (record.state.funded) return record
    const apiBase = options.apiBase ?? undefined
    const utxos = await fetchEscrowUtxos(contract.escrowAddress, {
      ...(apiBase ? { apiBase } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    })
    const usable = utxos
      .filter((u) => u.valueSats >= contract.amountSats)
      .sort((a, b) => b.valueSats - a.valueSats)[0]
    if (!usable) {
      throw new Error(
        `No escrow deposit found at ${contract.escrowAddress} yet. Send at least ${contract.amountSats} sats to the escrow address, then verify again.`,
      )
    }
    const updated = await this.publishAction(contract, 'funded', {
      txid: usable.txid,
      vout: usable.vout,
      valueSats: usable.valueSats,
    })
    this.nostr.log('ok', 'escrow', `Escrow funded for order ${orderId} · ${usable.valueSats} sats at ${usable.txid.slice(0, 10)}…`)
    return updated
  }

  /** Seller marks the escrowed order delivered. */
  async markDelivered(orderId: string): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    this.validateContractSignatureMatch(contract, 'seller')
    if (!record.state.funded) throw new Error('Escrow must be funded before marking delivered')
    if (record.state.delivered) throw new Error('Order is already marked delivered')
    if (record.state.released || record.state.refunded || record.state.cancelled) {
      throw new Error('Escrow is already finalized')
    }
    return this.publishAction(contract, 'delivered', {})
  }

  /** Buyer confirms delivery and publishes a buyer-signed release PSBT paying the seller. */
  async createReleasePsbt(orderId: string): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    this.validateContractSignatureMatch(contract, 'buyer')
    if (record.state.released) throw new Error('Escrow is already released')
    if (record.state.refunded || record.state.cancelled) throw new Error('Escrow is already finalized')
    if (record.state.refundPsbt) throw new Error('A refund is pending for this escrow')
    if (!record.state.delivered) throw new Error('Seller must mark the order delivered before escrow release')
    if (record.state.releasePsbt) throw new Error('Release transaction is already waiting for seller co-signature')
    const utxo = this.fundingUtxo(record)
    const buyerKey = deriveEscrowKey(this.nostr.getSecretKeyHex(), orderId)
    if (buyerKey.publicKey !== contract.buyerBtcPubkey) {
      throw new Error('Buyer Bitcoin escrow key does not match the contract')
    }
    const params = this.contractSpendParams(contract, utxo, contract.sellerPayoutAddress)
    const psbt = createEscrowSpendPsbt(params, buyerKey.privateKey)
    inspectEscrowSpendPsbt(psbt, params)
    const updated = await this.publishAction(contract, 'release-psbt', {
      psbt,
      feeSats: contract.feeSats,
    })
    this.nostr.log('ok', 'escrow', `Buyer signed release PSBT for order ${orderId} — waiting for seller co-signature`)
    return updated
  }

  /** Seller verifies, co-signs, finalizes and broadcasts the buyer's release PSBT. */
  async finalizeRelease(orderId: string, options: ChainRequestOptions = {}): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    this.validateContractSignatureMatch(contract, 'seller')
    if (record.state.released) return record
    if (record.state.refunded || record.state.cancelled) throw new Error('Escrow is already finalized')
    const releaseAction = record.state.releasePsbt
    if (!releaseAction) throw new Error('Buyer has not signed a release PSBT yet')
    if (!releaseAction.payload.data.psbt) throw new Error('Release PSBT is missing')
    const utxo = this.fundingUtxo(record)
    if (
      releaseAction.payload.data.feeSats !== undefined &&
      releaseAction.payload.data.feeSats !== contract.feeSats
    ) {
      throw new Error('Release PSBT fee does not match the escrow contract fee')
    }
    const params = this.contractSpendParams(contract, utxo, contract.sellerPayoutAddress, contract.feeSats)
    inspectEscrowSpendPsbt(releaseAction.payload.data.psbt, params)
    const sellerKey = deriveEscrowKey(this.nostr.getSecretKeyHex(), orderId)
    if (sellerKey.publicKey !== contract.sellerBtcPubkey) {
      throw new Error('Seller Bitcoin escrow key does not match the contract')
    }
    const finalized = coSignAndFinalizeEscrowPsbt(releaseAction.payload.data.psbt, sellerKey.privateKey)
    const txid = await broadcastEscrowTx(finalized.txHex, {
      ...(options.apiBase ? { apiBase: options.apiBase } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    })
    const updated = await this.publishAction(contract, 'released', {
      txid,
      txHex: finalized.txHex,
      psbtEventId: releaseAction.id,
    })
    this.nostr.log('ok', 'escrow', `Escrow released for order ${orderId} · broadcast tx ${txid.slice(0, 12)}…`)
    return updated
  }

  /** Buyer or seller starts a refund PSBT returning escrowed BTC to the buyer's refund address. */
  async requestRefund(orderId: string): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    const isBuyer = contract.buyerPubkey === me
    const isSeller = contract.sellerPubkey === me
    if (!isBuyer && !isSeller) throw new Error('Only escrow participants can request a refund')
    if (record.state.released) throw new Error('Escrow is already released')
    if (record.state.refunded) throw new Error('Escrow is already refunded')
    if (record.state.cancelled) throw new Error('Escrow was cancelled before funding')
    if (!record.state.funded) throw new Error('Escrow must be funded before requesting a refund')
    if (record.state.releasePsbt) throw new Error('A release transaction is already pending')
    if (record.state.refundPsbt) throw new Error('A refund transaction is already pending')
    const utxo = this.fundingUtxo(record)
    const key = deriveEscrowKey(this.nostr.getSecretKeyHex(), orderId)
    const expectedPubkey = isBuyer ? contract.buyerBtcPubkey : contract.sellerBtcPubkey
    if (key.publicKey !== expectedPubkey) throw new Error('Escrow Bitcoin key does not match the contract')
    const params = this.contractSpendParams(contract, utxo, contract.buyerRefundAddress, contract.feeSats)
    const psbt = createEscrowSpendPsbt(params, key.privateKey)
    inspectEscrowSpendPsbt(psbt, params)
    const updated = await this.publishAction(contract, 'refund-psbt', {
      psbt,
      feeSats: contract.feeSats,
    })
    this.nostr.log('ok', 'escrow', `Refund PSBT signed for order ${orderId} — waiting for counterparty co-signature`)
    return updated
  }

  /** Counterparty co-signs, finalizes and broadcasts a pending refund PSBT. */
  async finalizeRefund(orderId: string, options: ChainRequestOptions = {}): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    if (contract.buyerPubkey !== me && contract.sellerPubkey !== me) {
      throw new Error('Only escrow participants can finalize a refund')
    }
    if (record.state.refunded) return record
    if (record.state.released) throw new Error('Escrow is already released')
    const refundAction = record.state.refundPsbt
    if (!refundAction) throw new Error('No refund PSBT is pending for this escrow')
    if (refundAction.actorPubkey.toLowerCase() === me) {
      throw new Error('The other party must co-sign and broadcast this refund PSBT')
    }
    if (!refundAction.payload.data.psbt) throw new Error('Refund PSBT is missing')
    if (
      refundAction.payload.data.feeSats !== undefined &&
      refundAction.payload.data.feeSats !== contract.feeSats
    ) {
      throw new Error('Refund PSBT fee does not match the escrow contract fee')
    }
    const utxo = this.fundingUtxo(record)
    const params = this.contractSpendParams(contract, utxo, contract.buyerRefundAddress, contract.feeSats)
    inspectEscrowSpendPsbt(refundAction.payload.data.psbt, params)
    const roleKeyPubkey = contract.buyerPubkey === me ? contract.buyerBtcPubkey : contract.sellerBtcPubkey
    const key = deriveEscrowKey(this.nostr.getSecretKeyHex(), orderId)
    if (key.publicKey !== roleKeyPubkey) throw new Error('Escrow Bitcoin key does not match the contract')
    const finalized = coSignAndFinalizeEscrowPsbt(refundAction.payload.data.psbt, key.privateKey)
    const txid = await broadcastEscrowTx(finalized.txHex, {
      ...(options.apiBase ? { apiBase: options.apiBase } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    })
    const updated = await this.publishAction(contract, 'refunded', {
      txid,
      txHex: finalized.txHex,
      psbtEventId: refundAction.id,
    })
    this.nostr.log('ok', 'escrow', `Escrow refunded for order ${orderId} · broadcast tx ${txid.slice(0, 12)}…`)
    return updated
  }
}

export const escrowService = new EscrowService(defaultNostr)
export { ESCROW_DEFAULT_FEE_SATS }
export type { EscrowNetwork, EscrowWallet, EscrowRequestPayload, EscrowContractPayload, EscrowActionPayload, EscrowState, StoreProduct }
