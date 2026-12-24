/**
 * Self-custodial Bitcoin escrow service (marketplace 2-of-3 + legacy 2-of-2).
 *
 * Marketplace escrow (v2): buyer, seller and an independently selected
 * arbitrator each control their own Bitcoin key. The escrow output is a
 * native SegWit P2WSH 2-of-3 multisig; any two participants can sign a spend,
 * no single participant (and no platform operator) can move funds alone.
 *
 * Contracts are co-signed Nostr kind-30073 events; actions are kind-1074
 * events. Escrow state is a pure fold over co-signed terms + validated actions.
 * Bitcoin transaction verification and confirmation tracking are performed by
 * paymentTracker/bitcoinProvider against the blockchain, never by trusting a
 * Nostr action claim.
 */
import { ref, watch } from 'vue'
import type { Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag, nowSec } from './protocol'
import { describeError } from './ui'
import { minorToFiat, satsAmount } from './fx'
import { storeService, type OrderRecord } from './storeService'
import { storeAddress, type StoreProduct } from './storeProtocol'
import { messengerService, type EscrowRequestRecord } from './messengerService'
import { orderService, effectiveEscrowConfig } from './orderService'
import {
  ESCROW_DEFAULT_FEE_SATS,
  broadcastEscrowTx,
  computeEscrowAddress,
  computeEscrowAddress2of3,
  coSignAndFinalizeEscrowPsbt,
  createEscrowSpendPsbt,
  deriveEscrowKey,
  deriveIdentityEscrowKeyPair,
  deriveIdentityEscrowWallet,
  fetchEscrowUtxos,
  getConfiguredEscrowNetwork,
  inspectEscrowSpendPsbt,
  isEscrowNetwork,
  isValidBitcoinAddress,
  isValidBitcoinPubkey,
  verifyEscrowPsbtSignatures,
  type ChainRequestOptions,
  type EscrowNetwork,
  type EscrowSpendParams,
  type EscrowUtxo,
  type EscrowWallet,
} from './escrowBitcoin'
import { createDefaultChainClient, addressToScriptHex } from './bitcoinProvider'
import { paymentTracker } from './paymentTracker'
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
import { productCategoryIds } from './storeProtocol'
import { platformModerationService } from './platformModerationService'

export interface EscrowActionRecord extends EscrowActionRecordLike {
  event: Event
  eventCreatedAt: number
}

export interface EscrowContractRecord {
  orderId: string
  contract: EscrowContractPayload | null
  sellerSigned: boolean
  buyerSigned: boolean
  arbitratorSigned: boolean
  matched: boolean
  sellerContractEventId: string | null
  buyerContractEventId: string | null
  arbitratorContractEventId: string | null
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
  arbitratorPubkey?: string
  arbitratorBtcPubkey?: string
  arbitratorPayoutAddress?: string
  arbitratorFeeSats?: number
  confirmationTarget?: number
}

export interface AcceptEscrowOptions {
  payoutAddress?: string
}

export interface AcceptOrderOptions {
  payoutAddress?: string
}

export interface DepositVerification {
  found: boolean
  confirmed: boolean
  confirmations: number
  requiredConfirmations: number
  txid: string | null
  vout: number | null
  valueSats: number | null
  meetsAmount: boolean
  consistent: boolean
  sources: string[]
}

export class EscrowService {
  readonly records = ref<EscrowContractRecord[]>([])
  readonly loading = ref(true)

  private readonly nostr: NostrService
  private recordMap = new Map<string, EscrowContractRecord>()
  private sellerContracts = new Map<string, ContractEntry>()
  private buyerContracts = new Map<string, ContractEntry>()
  private arbitratorContracts = new Map<string, ContractEntry>()
  private actions = new Map<string, Map<string, EscrowActionRecord>>()
  private releasedSync = new Set<string>()
  private linkedOrders = new Set<string>()
  private autoFunding = new Set<string>()
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private stopOrdersWatch: (() => void) | null = null
  private stopTrackerWatch: (() => void) | null = null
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
    this.stopTrackerWatch = watch(
      () => paymentTracker.records.value.map((r) => `${r.orderId}:${r.state}`).join(','),
      () => this.maybeAutoConfirmFunding(),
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
    this.stopTrackerWatch?.()
  }

  refresh(): void {
    this.resubscribe()
  }

  private reset(): void {
    this.recordMap.clear()
    this.sellerContracts.clear()
    this.buyerContracts.clear()
    this.arbitratorContracts.clear()
    this.actions.clear()
    this.releasedSync.clear()
    this.linkedOrders.clear()
    this.autoFunding.clear()
    this.records.value = []
    this.loading.value = true
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.reset()
    if (!this.started) return
    const hashtag = this.hashtag
    this.nostr.log('info', 'escrow', `Subscribing to #${hashtag} escrow contracts and actions`)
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
    const map =
      parsed.role === 'seller'
        ? this.sellerContracts
        : parsed.role === 'buyer'
          ? this.buyerContracts
          : this.arbitratorContracts
    const existing = map.get(orderId)
    if (existing) {
      if (existing.event.id === event.id) return
      if (!this.isNewerContractEvent(event, existing.event)) return
    }
    map.set(orderId, { event, payload: parsed.payload })
    orderService.addOrderTimeline(orderId, {
      id: `escrow-contract-${event.id}`,
      at: event.created_at * 1000,
      kind: 'nostr',
      title: parsed.role === 'arbitrator' ? 'Arbitrator co-signed escrow contract' : `Escrow contract signed by ${parsed.role}`,
      detail: `2-of-${parsed.payload.v === 2 ? '3' : '2'} P2WSH · ${parsed.payload.escrowAddress}`,
      actorPubkey: event.pubkey.toLowerCase(),
    })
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
    const kind =
      payload.action === 'funded' || payload.action === 'released' || payload.action === 'refunded'
        ? 'bitcoin_transaction'
        : payload.action === 'disputed' || payload.action === 'arbitration-accepted' || payload.action === 'arbitration-decision'
          ? payload.action === 'arbitration-decision'
            ? 'arbitrator_decision'
            : 'dispute'
          : 'nostr'
    orderService.addOrderTimeline(orderId, {
      id: `escrow-action-${event.id}`,
      at: payload.createdAt,
      kind,
      title: actionTitle(payload.action, payload.data),
      detail: payload.data.reason || payload.data.decision || (payload.data.txid ? `tx ${payload.data.txid.slice(0, 16)}…` : undefined),
      ...(payload.data.txid ? { txid: payload.data.txid } : {}),
      actorPubkey: event.pubkey.toLowerCase(),
    })
    this.recomputeRecord(orderId)
    this.applyActionCoordination(orderId, payload, event.id)
  }

  private applyActionCoordination(orderId: string, payload: EscrowActionPayload, eventId: string): void {
    const at = payload.createdAt
    const tracked = paymentTracker.get(orderId)
    if (!tracked) return
    switch (payload.action) {
      case 'delivered':
        paymentTracker.applyCoordination(orderId, {
          state: 'AWAITING_BUYER_CONFIRMATION',
          at,
          id: eventId,
          detail: 'Seller marked the order delivered',
        })
        break
      case 'disputed':
        paymentTracker.applyCoordination(orderId, {
          state: 'DISPUTE_OPENED',
          at,
          id: eventId,
          detail: payload.data.reason || 'Dispute opened',
        })
        break
      case 'arbitration-accepted':
        paymentTracker.applyCoordination(orderId, {
          state: 'UNDER_ARBITRATION',
          at,
          id: eventId,
          detail: 'Arbitrator accepted the dispute',
        })
        break
      case 'arbitration-decision':
        paymentTracker.applyCoordination(orderId, {
          state: 'DISPUTE_RESOLVED',
          at,
          id: eventId,
          detail: `Arbitrator decision: ${payload.data.decision}${payload.data.reason ? ` · ${payload.data.reason}` : ''}`,
        })
        break
      case 'release-psbt':
        paymentTracker.applyCoordination(orderId, {
          state: 'AWAITING_SIGNATURES',
          at,
          id: eventId,
          detail: 'Release PSBT signed — waiting for a second participant co-signature',
        })
        break
      case 'released':
        if (payload.data.txid) paymentTracker.setReleaseTxid(orderId, payload.data.txid)
        paymentTracker.applyCoordination(orderId, {
          state: 'RELEASE_TRANSACTION_BROADCAST',
          at,
          id: eventId,
          detail: 'Release transaction broadcast — awaiting blockchain confirmation',
          ...(payload.data.txid ? { txid: payload.data.txid } : {}),
        })
        void paymentTracker.refreshOrder(orderId).catch(() => undefined)
        break
      case 'refund-psbt':
        paymentTracker.applyCoordination(orderId, {
          state: 'REFUND_REQUESTED',
          at,
          id: eventId,
          detail: 'Refund PSBT signed — waiting for a second participant co-signature',
        })
        break
      case 'refunded':
        if (payload.data.txid) paymentTracker.setRefundTxid(orderId, payload.data.txid)
        paymentTracker.applyCoordination(orderId, {
          state: 'REFUND_TRANSACTION_BROADCAST',
          at,
          id: eventId,
          detail: 'Refund transaction broadcast — awaiting blockchain confirmation',
          ...(payload.data.txid ? { txid: payload.data.txid } : {}),
        })
        void paymentTracker.refreshOrder(orderId).catch(() => undefined)
        break
      default:
        break
    }
  }

  private recomputeRecord(orderId: string): void {
    const seller = this.sellerContracts.get(orderId)
    const buyer = this.buyerContracts.get(orderId)
    const arbitrator = this.arbitratorContracts.get(orderId)
    const contract = seller?.payload ?? buyer?.payload ?? arbitrator?.payload ?? null
    const sellerSigned = !!seller
    const buyerSigned =
      !!buyer &&
      (!seller || escrowContractTermsEqual(seller.payload, buyer.payload))
    const arbitratorSigned =
      !contract || contract.v !== 2
        ? contract?.v !== 2
        : !!arbitrator &&
          (!seller || escrowContractTermsEqual(seller.payload, arbitrator.payload)) &&
          (!buyer || escrowContractTermsEqual(buyer.payload, arbitrator.payload))
    const matched =
      !!contract &&
      sellerSigned &&
      buyerSigned &&
      (contract.v !== 2 || arbitratorSigned)
    const rawActions = [...(this.actions.get(orderId)?.values() ?? [])]
    rawActions.sort(
      (a, b) =>
        a.payload.createdAt - b.payload.createdAt ||
        a.eventCreatedAt - b.eventCreatedAt ||
        a.id.localeCompare(b.id),
    )
    const state = deriveEscrowState(
      contract,
      { buyerSigned, sellerSigned, arbitratorSigned, matched },
      rawActions,
    )
    if (!contract && rawActions.length === 0) {
      this.recordMap.delete(orderId)
    } else {
      const record: EscrowContractRecord = {
        orderId,
        contract,
        sellerSigned,
        buyerSigned,
        arbitratorSigned,
        matched,
        sellerContractEventId: seller?.event.id ?? null,
        buyerContractEventId: buyer?.event.id ?? null,
        arbitratorContractEventId: arbitrator?.event.id ?? null,
        actions: rawActions,
        state,
        updatedAt: Date.now(),
      }
      this.recordMap.set(orderId, record)
    }
    this.publishRecords()
    if (matched && contract) {
      this.linkContractToOrderAndTracker(contract)
      if (contract.v === 1 && state.released) this.maybeMarkOrderPaid(contract)
    }
  }

  private linkContractToOrderAndTracker(contract: EscrowContractPayload): void {
    const orderId = contract.orderId
    if (contract.v === 2 && !this.linkedOrders.has(orderId)) {
      this.linkedOrders.add(orderId)
      orderService.attachEscrowAddress(orderId, {
        escrowAddress: contract.escrowAddress,
        witnessScript: contract.witnessScript,
        sellerBtcPubkey: contract.sellerBtcPubkey,
        sellerPayoutAddress: contract.sellerPayoutAddress,
        buyerRefundAddress: contract.buyerRefundAddress,
        ...(contract.arbitratorBtcPubkey ? { arbitratorBtcPubkey: contract.arbitratorBtcPubkey } : {}),
      })
    }
    if (paymentTracker.get(orderId)) {
      paymentTracker.setExpectedAddresses(orderId, {
        releaseAddress: contract.sellerPayoutAddress,
        refundAddress: contract.buyerRefundAddress,
      })
      return
    }
    const order = orderService.get(orderId)
    const expiresAt = order?.snapshot.expiresAt ?? Date.now() + 48 * 60 * 60 * 1000
    try {
      paymentTracker.register({
        orderId,
        escrowAddress: contract.escrowAddress,
        network: contract.network,
        expectedAmountSats: contract.amountSats,
        confirmationTarget: contract.confirmationTarget ?? (contract.v === 2 ? 1 : 1),
        expiresAt,
        ...(contract.recoveryLockTime ? { recoveryAfter: expiresAt + 30 * 24 * 60 * 60 * 1000 } : {}),
      })
      paymentTracker.setExpectedAddresses(orderId, {
        releaseAddress: contract.sellerPayoutAddress,
        refundAddress: contract.buyerRefundAddress,
      })
    } catch (err) {
      this.nostr.log('warn', 'escrow', `Could not register payment tracking: ${describeError(err)}`)
      return
    }
    void paymentTracker.refreshOrder(orderId).catch(() => undefined)
    this.maybeAutoConfirmFunding()
  }

  private maybeAutoConfirmFunding(): void {
    const me = this.nostr.pubkey.value
    if (!me) return
    for (const tracked of paymentTracker.records.value) {
      if (tracked.state !== 'ESCROW_FUNDED') continue
      const record = this.recordMap.get(tracked.orderId)
      const contract = record?.contract
      if (!record || !record.matched || !contract || contract.v !== 2) continue
      if (contract.buyerPubkey !== me) continue
      if (record.state.funding) continue
      if (this.autoFunding.has(tracked.orderId)) continue
      this.autoFunding.add(tracked.orderId)
      void this.confirmEscrowFunding(tracked.orderId)
        .catch((err) => this.nostr.log('warn', 'escrow', `Automatic funding confirmation failed: ${describeError(err)}`))
        .finally(() => this.autoFunding.delete(tracked.orderId))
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
    if (contract.v !== 1) return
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
        this.nostr.log('info', 'escrow', `Order ${contract.orderId} marked paid after legacy escrow release`)
      })
      .catch((err) => {
        this.releasedSync.delete(contract.orderId)
        this.nostr.log('warn', 'escrow', `Could not mark order paid after release: ${describeError(err)}`)
      })
  }

  private syncReleasedOrders(): void {
    for (const record of this.recordMap.values()) {
      if (record.state.released && record.contract?.v === 1) this.maybeMarkOrderPaid(record.contract)
    }
  }

  private roleFor(contract: EscrowContractPayload, me: string): 'buyer' | 'seller' | 'arbitrator' | null {
    if (me === contract.buyerPubkey) return 'buyer'
    if (me === contract.sellerPubkey) return 'seller'
    if (contract.v === 2 && contract.arbitratorPubkey && me === contract.arbitratorPubkey) return 'arbitrator'
    return null
  }

  private keyForContract(contract: EscrowContractPayload, me: string): { privateKey: Uint8Array; publicKey: string } {
    const secret = this.nostr.getSecretKeyHex()
    const role = this.roleFor(contract, me)
    if (!role) throw new Error('Only escrow participants can sign for this escrow')
    if (role === 'arbitrator') {
      const pair = deriveIdentityEscrowKeyPair(secret, me)
      if (pair.publicKey.toLowerCase() !== (contract.arbitratorBtcPubkey ?? '').toLowerCase()) {
        throw new Error('This arbitrator profile Bitcoin key does not match the contract')
      }
      return pair
    }
    const expected = role === 'buyer' ? contract.buyerBtcPubkey : contract.sellerBtcPubkey
    const pair = deriveEscrowKey(secret, contract.orderId)
    if (pair.publicKey.toLowerCase() !== expected.toLowerCase()) {
      throw new Error(`${role === 'buyer' ? 'Buyer' : 'Seller'} Bitcoin escrow key does not match the contract`)
    }
    return pair
  }

  private neverUsesClientKeys(): void {
    // Documentation anchor: private keys are derived locally and never sent to relays or servers.
  }

  private spendParams(
    contract: EscrowContractPayload,
    utxo: EscrowUtxo,
    destinationAddress: string,
    includeArbitratorFee: boolean,
  ): EscrowSpendParams {
    const arbitratorFeeSats =
      contract.v === 2 && includeArbitratorFee ? contract.arbitratorFeeSats ?? 0 : 0
    return {
      buyerBtcPubkey: contract.buyerBtcPubkey,
      sellerBtcPubkey: contract.sellerBtcPubkey,
      ...(contract.v === 2 && contract.arbitratorBtcPubkey
        ? { arbitratorBtcPubkey: contract.arbitratorBtcPubkey }
        : {}),
      escrowUtxo: utxo,
      destinationAddress,
      feeSats: contract.feeSats,
      network: contract.network,
      ...(arbitratorFeeSats > 0
        ? {
            arbitratorFeeSats,
            arbitratorFeeAddress: contract.arbitratorPayoutAddress,
          }
        : {}),
    }
  }

  private fundingUtxo(record: EscrowContractRecord): EscrowUtxo {
    const funding = record.state.funding
    if (funding?.payload.data.txid && funding.payload.data.vout !== undefined && funding.payload.data.valueSats) {
      return {
        txid: funding.payload.data.txid,
        vout: funding.payload.data.vout,
        valueSats: funding.payload.data.valueSats,
      }
    }
    // Fallback to independently verified chain data (e.g. buyer disappeared before publishing
    // the funded coordination action). Never trusts a Nostr claim.
    const tracked = paymentTracker.get(record.orderId)
    if (
      tracked?.depositTxid &&
      tracked.depositVout !== null &&
      tracked.depositValueSats &&
      (tracked.state === 'ESCROW_FUNDED' ||
        tracked.state === 'AWAITING_SELLER_FULFILMENT' ||
        tracked.state === 'PRODUCT_SHIPPED' ||
        tracked.state === 'AWAITING_BUYER_CONFIRMATION' ||
        tracked.state === 'RELEASE_REQUESTED' ||
        tracked.state === 'AWAITING_SIGNATURES' ||
        tracked.state === 'DISPUTE_OPENED' ||
        tracked.state === 'UNDER_ARBITRATION' ||
        tracked.state === 'DISPUTE_RESOLVED')
    ) {
      return {
        txid: tracked.depositTxid,
        vout: tracked.depositVout,
        valueSats: tracked.depositValueSats,
      }
    }
    throw new Error('Escrow has not been funded yet')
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
      ...(contract.v === 2 && contract.arbitratorPubkey ? { arbitratorPubkey: contract.arbitratorPubkey } : {}),
    })
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(event, `escrow ${action} ${contract.orderId}`)
    if (ok === 0) throw new Error(`No relay accepted the escrow ${action} action — check Settings → Relays`)
    this.indexAction(event)
    const updated = this.recordMap.get(contract.orderId)
    if (!updated) throw new Error('Escrow record missing after publishing action')
    return updated
  }

  private nextContractSec(orderId: string, role: 'buyer' | 'seller' | 'arbitrator'): number {
    const map =
      role === 'seller'
        ? this.sellerContracts
        : role === 'buyer'
          ? this.buyerContracts
          : this.arbitratorContracts
    const existing = map.get(orderId)
    return Math.max(nowSec(), existing ? existing.event.created_at + 1 : 0)
  }

  private matchedRecord(orderId: string): EscrowContractRecord {
    const record = this.recordMap.get(orderId)
    const contract = record?.contract
    if (!record || !contract || !record.matched) {
      throw new Error('No co-signed escrow contract exists for this order yet')
    }
    return record
  }

  // -------------------------------------------------------------------------
  // Marketplace 2-of-3 flow (immutable order snapshot -> co-signed contract)
  // -------------------------------------------------------------------------

  /**
   * Seller creates the 2-of-3 escrow contract for an immutable order snapshot.
   * The seller contributes their Bitcoin payout key/address; buyer and
   * arbitrator keys were agreed in the order snapshot.
   */
  async acceptOrder(orderId: string, options: AcceptOrderOptions = {}): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const order = orderService.get(orderId)
    if (!order) throw new Error('Order snapshot not found — wait for the encrypted order DM from the buyer')
    const snapshot = order.snapshot
    if (snapshot.sellerPubkey !== me) throw new Error('Only the seller can accept this order')
    const existing = this.recordMap.get(orderId)
    if (existing?.matched) throw new Error('This escrow contract is already co-signed and active')
    if (!snapshot.arbitrator.pubkey || !snapshot.escrow.arbitratorBtcPubkey) {
      throw new Error('Order is missing its independent arbitrator configuration')
    }
    if (!isValidBitcoinPubkey(snapshot.escrow.buyerBtcPubkey)) {
      throw new Error('Order has an invalid buyer Bitcoin escrow key')
    }
    if (!isValidBitcoinPubkey(snapshot.escrow.arbitratorBtcPubkey)) {
      throw new Error('Order has an invalid arbitrator Bitcoin escrow key')
    }
    const network = snapshot.escrow.network
    if (!isEscrowNetwork(network)) throw new Error('Order has an invalid Bitcoin network')
    const secret = this.nostr.getSecretKeyHex()
    const sellerKey = deriveEscrowKey(secret, orderId)
    let payoutAddress = (options.payoutAddress ?? snapshot.escrow.sellerPayoutAddress ?? '').trim()
    if (!payoutAddress) {
      const store = storeService.storeByAddress(storeAddress(me, snapshot.storeId))
      const payload = store ? storeService.payloadFor(store) : null
      if (payload?.payment.method === 'btc' && isValidBitcoinAddress(payload.payment.value, network)) {
        payoutAddress = payload.payment.value.trim()
      } else {
        payoutAddress = deriveIdentityEscrowWallet(secret, me, network).address
      }
    }
    if (!isValidBitcoinAddress(payoutAddress, network)) {
      throw new Error(`Enter a valid ${network} Bitcoin payout address`)
    }
    if (!isValidBitcoinAddress(snapshot.escrow.buyerRefundAddress, network)) {
      throw new Error('Order has an invalid buyer refund address')
    }
    if (!isValidBitcoinAddress(snapshot.arbitrator.payoutAddress ?? '', network)) {
      throw new Error('Selected arbitrator profile has an invalid payout address')
    }
    const escrow = computeEscrowAddress2of3(
      snapshot.escrow.buyerBtcPubkey,
      sellerKey.publicKey,
      snapshot.escrow.arbitratorBtcPubkey,
      network,
    )
    const firstItem = snapshot.items[0]
    const productName = snapshot.items
      .slice(0, 3)
      .map((item) => item.name)
      .join(', ')
      .slice(0, 100)
    const contract = normalizeEscrowContractPayload({
      v: 2,
      type: 'escrow-contract',
      contractId: orderId,
      orderId,
      storeId: snapshot.storeId,
      storePubkey: snapshot.sellerPubkey,
      storeName: snapshot.storeName,
      productId: firstItem.productId && /^[A-Za-z0-9_-]{3,64}$/.test(firstItem.productId) ? firstItem.productId : orderId,
      productName: productName || 'Marketplace order',
      buyerPubkey: snapshot.buyerPubkey,
      sellerPubkey: me,
      arbitratorPubkey: snapshot.arbitrator.pubkey,
      arbitratorBtcPubkey: snapshot.arbitrator.btcPubkey,
      arbitratorPayoutAddress: snapshot.arbitrator.payoutAddress,
      buyerBtcPubkey: snapshot.escrow.buyerBtcPubkey,
      sellerBtcPubkey: sellerKey.publicKey,
      buyerRefundAddress: snapshot.escrow.buyerRefundAddress,
      sellerPayoutAddress: payoutAddress,
      escrowAddress: escrow.escrowAddress,
      witnessScript: escrow.witnessScript,
      network,
      amountFiat: minorToFiat(snapshot.totalMinor),
      currency: snapshot.currency,
      amountSats: snapshot.escrowAmountSats,
      feeSats: snapshot.escrow.minerFeeSats,
      arbitratorFeeSats: snapshot.arbitrator.feeSats,
      confirmationTarget: snapshot.escrow.confirmationTarget,
      orderTermsHash: snapshot.termsHash,
      ...(snapshot.escrow.recoveryLockTime ? { recoveryLockTime: snapshot.escrow.recoveryLockTime } : {}),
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
    this.nostr.log('ok', 'escrow', `2-of-3 self-custodial escrow contract proposed for order ${orderId} · ${escrow.escrowAddress}`)
    const updated = this.recordMap.get(orderId)
    if (!updated) throw new Error('Escrow record missing after proposing contract')
    return updated
  }

  /**
   * Buyer starts escrow for a legacy locked cart order (v1 2-of-2) or, for a
   * marketplace order snapshot, sends the encrypted v2 escrow request.
   */
  async requestEscrow(orderId: string, options: RequestEscrowOptions = {}): Promise<EscrowRequestRecord> {
    const me = this.requireMe()
    if (this.recordMap.has(orderId)) {
      throw new Error('An escrow contract already exists for this order')
    }
    const marketOrder = orderService.get(orderId)
    if (marketOrder) {
      if (marketOrder.snapshot.buyerPubkey !== me) throw new Error('Only the buyer can start this escrow')
      const snapshot = marketOrder.snapshot
      const network = snapshot.escrow.network
      if (!isValidBitcoinPubkey(snapshot.escrow.buyerBtcPubkey)) {
        throw new Error('Order has an invalid buyer Bitcoin escrow key')
      }
      const buyerKey = deriveEscrowKey(this.nostr.getSecretKeyHex(), orderId)
      if (buyerKey.publicKey !== snapshot.escrow.buyerBtcPubkey) {
        throw new Error('Buyer Bitcoin escrow key does not match the order snapshot')
      }
      const request = normalizeEscrowRequestPayload({
        v: 2,
        type: 'escrow-request',
        orderId,
        storeId: snapshot.storeId,
        storePubkey: snapshot.sellerPubkey,
        storeName: snapshot.storeName,
        productId: snapshot.items[0].productId,
        productName: snapshot.items[0].name,
        buyerPubkey: me,
        buyerBtcPubkey: snapshot.escrow.buyerBtcPubkey,
        buyerRefundAddress: snapshot.escrow.buyerRefundAddress,
        network,
        amountFiat: minorToFiat(snapshot.totalMinor),
        currency: snapshot.currency,
        amountSats: snapshot.escrowAmountSats,
        feeSats: snapshot.escrow.minerFeeSats,
        arbitratorPubkey: snapshot.arbitrator.pubkey,
        arbitratorBtcPubkey: snapshot.arbitrator.btcPubkey,
        arbitratorPayoutAddress: snapshot.arbitrator.payoutAddress,
        arbitratorFeeSats: snapshot.arbitrator.feeSats,
        confirmationTarget: snapshot.escrow.confirmationTarget,
        itemCount: snapshot.items.length,
        orderTermsHash: snapshot.termsHash,
        createdAt: Date.now(),
      })
      const record = await messengerService.sendEscrowRequest(snapshot.sellerPubkey, request)
      this.nostr.log(
        'ok',
        'escrow',
        `2-of-3 escrow requested for order ${orderId} (${snapshot.escrowAmountSats} sats) · encrypted request sent`,
      )
      return record
    }
    // Legacy v1 flow (2-of-2) for pre-refactor kind-30072 cart orders.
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
   * Seller accepts the buyer's latest escrow request. v2 requests create a
   * 2-of-3 contract with the selected arbitrator; v1 legacy requests keep the
   * old 2-of-2 contract for backwards compatibility.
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
      if (storePayload?.payment.method === 'btc' && isValidBitcoinAddress(storePayload.payment.value, network)) {
        payoutAddress = storePayload.payment.value.trim()
      } else {
        payoutAddress = deriveIdentityEscrowWallet(this.nostr.getSecretKeyHex(), me, network).address
      }
    }
    if (!isValidBitcoinAddress(payoutAddress, network)) {
      throw new Error(`Enter a valid ${network} Bitcoin payout address`)
    }
    const sellerKey = deriveEscrowKey(this.nostr.getSecretKeyHex(), orderId)
    if (request.v === 2) {
      if (!request.arbitratorPubkey || !request.arbitratorBtcPubkey || !request.arbitratorPayoutAddress) {
        throw new Error('Escrow request is missing arbitrator configuration')
      }
      if (!isValidBitcoinAddress(request.arbitratorPayoutAddress, network)) {
        throw new Error('Escrow request has an invalid arbitrator payout address')
      }
      const escrow = computeEscrowAddress2of3(
        request.buyerBtcPubkey,
        sellerKey.publicKey,
        request.arbitratorBtcPubkey,
        network,
      )
      const contract = normalizeEscrowContractPayload({
        v: 2,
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
        arbitratorPubkey: request.arbitratorPubkey,
        arbitratorBtcPubkey: request.arbitratorBtcPubkey,
        arbitratorPayoutAddress: request.arbitratorPayoutAddress,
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
        arbitratorFeeSats: request.arbitratorFeeSats ?? 0,
        confirmationTarget: request.confirmationTarget ?? 1,
        ...(request.orderTermsHash ? { orderTermsHash: request.orderTermsHash } : {}),
        ...(request.recoveryLockTime ? { recoveryLockTime: request.recoveryLockTime } : {}),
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
      this.nostr.log('ok', 'escrow', `2-of-3 escrow contract proposed for order ${orderId} · ${escrow.escrowAddress}`)
      const updated = this.recordMap.get(orderId)
      if (!updated) throw new Error('Escrow record missing after proposing contract')
      return updated
    }
    // Legacy v1 2-of-2 contract.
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
    this.nostr.log('ok', 'escrow', `Self-escrow contract proposed for order ${orderId} · 2-of-2 address ${escrow.escrowAddress}`)
    const updated = this.recordMap.get(orderId)
    if (!updated) throw new Error('Escrow record missing after proposing contract')
    return updated
  }

  /** Any not-yet-signed participant (buyer, seller or arbitrator) co-signs the contract. */
  async signEscrowContract(orderId: string): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.recordMap.get(orderId)
    if (!record || !record.contract) {
      throw new Error('No escrow contract is available to sign')
    }
    if (record.matched) return record
    const contract = normalizeEscrowContractPayload(record.contract)
    const role = this.roleFor(contract, me)
    if (!role) throw new Error('Only escrow participants can sign this contract')
    if (role === 'buyer' && record.buyerSigned) return record
    if (role === 'seller' && record.sellerSigned) return record
    if (role === 'arbitrator' && record.arbitratorSigned) return record
    if (role === 'buyer' && !record.sellerSigned) {
      throw new Error('No seller-proposed escrow contract is available to sign')
    }
    const key = this.keyForContract(contract, me)
    if (role === 'buyer' && key.publicKey !== contract.buyerBtcPubkey) {
      throw new Error('Contract buyer Bitcoin escrow key does not match this identity')
    }
    if (role === 'seller' && key.publicKey !== contract.sellerBtcPubkey) {
      throw new Error('Contract seller Bitcoin escrow key does not match this identity')
    }
    const template = buildEscrowContractTemplate(contract, {
      hashtag: this.hashtag || normalizeHashtag(this.nostr.hashtag.value),
      createdAt: this.nextContractSec(orderId, role),
    })
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(event, `escrow counter-sign ${orderId}`)
    if (ok === 0) throw new Error('No relay accepted the escrow signature — check Settings → Relays')
    this.indexContract(event)
    this.nostr.log('ok', 'escrow', `Co-signed escrow contract for order ${orderId} (${role})`)
    return this.recordMap.get(orderId) ?? record
  }

  async cancelEscrow(orderId: string, reason = ''): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    const role = this.roleFor(contract, me)
    if (role !== 'buyer' && role !== 'seller') throw new Error('Only buyer or seller can cancel an unfunded escrow')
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
    const role = this.roleFor(contract, me)
    if (role !== 'buyer' && role !== 'seller') throw new Error('Only escrow buyer or seller can open a dispute')
    if (!record.state.funded) {
      const tracked = paymentTracker.get(orderId)
      if (!tracked || tracked.state !== 'ESCROW_FUNDED') throw new Error('Escrow is not funded yet')
    }
    if (record.state.released || record.state.refunded || record.state.cancelled) {
      throw new Error('Escrow is already finalized')
    }
    return this.publishAction(contract, 'disputed', reason ? { reason } : {})
  }

  async acceptArbitration(orderId: string): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    if (contract.v !== 2 || contract.arbitratorPubkey !== me) {
      throw new Error('Only the selected arbitrator can accept this dispute')
    }
    if (!record.state.disputed) throw new Error('No dispute is open for this escrow')
    return this.publishAction(contract, 'arbitration-accepted', {})
  }

  async decideArbitration(
    orderId: string,
    decision: 'release' | 'refund',
    reason = '',
  ): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    if (contract.v !== 2 || contract.arbitratorPubkey !== me) {
      throw new Error('Only the selected arbitrator can decide this dispute')
    }
    if (!record.state.disputed) throw new Error('No dispute is open for this escrow')
    if (record.state.arbitrationDecision) throw new Error('Arbitrator decision already recorded')
    if (decision !== 'release' && decision !== 'refund') throw new Error('Invalid arbitration decision')
    platformModerationService.assertDisputeDecisionAllowed(orderId, decision, 'dispute')
    return this.publishAction(contract, 'arbitration-decision', {
      decision,
      ...(reason ? { reason } : {}),
    })
  }

  /**
   * Read-only blockchain check for an escrow deposit, usable by either party.
   * Updates the payment tracker with fresh chain data.
   */
  async verifyEscrowDeposit(orderId: string, options: ChainRequestOptions = {}): Promise<DepositVerification> {
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    if (contract.v !== 2) {
      const utxos = await fetchEscrowUtxos(contract.escrowAddress, options)
      const usable = utxos.filter((u) => u.valueSats >= contract.amountSats).sort((a, b) => b.valueSats - a.valueSats)[0]
      return {
        found: !!usable,
        confirmed: !!usable,
        confirmations: usable ? 1 : 0,
        requiredConfirmations: 1,
        txid: usable?.txid ?? null,
        vout: usable?.vout ?? null,
        valueSats: usable?.valueSats ?? null,
        meetsAmount: !!usable,
        consistent: true,
        sources: ['esplora'],
      }
    }
    const client = createDefaultChainClient(options.apiBase, options)
    const required = contract.confirmationTarget ?? 1
    const scriptHex = addressToScriptHex(contract.escrowAddress, contract.network)
    let txids: string[] = []
    try {
      txids = await client.getAddressTxs(contract.escrowAddress, contract.network)
    } catch (err) {
      // Fallback: UTXO list can still reveal a funding txid, then verify full tx data.
      const utxos = await client.getUtxos(contract.escrowAddress, contract.network)
      txids = utxos.map((u) => u.txid)
      if (!txids.length) {
        return {
          found: false,
          confirmed: false,
          confirmations: 0,
          requiredConfirmations: required,
          txid: null,
          vout: null,
          valueSats: null,
          meetsAmount: false,
          consistent: true,
          sources: [],
        }
      }
      void err
    }
    let best: DepositVerification | null = null
    for (const txid of [...new Set(txids)].slice(0, 16)) {
      try {
        const tx = await client.getTx(txid, contract.network)
        const matching = tx.outputs.filter((out) => out.scriptHex === scriptHex)
        const total = matching.reduce((sum, out) => sum + out.valueSats, 0)
        const chosen = matching.sort((a, b) => b.valueSats - a.valueSats)[0]
        const candidate: DepositVerification = {
          found: total >= contract.amountSats,
          confirmed: tx.status.confirmed && tx.status.confirmations >= required,
          confirmations: tx.status.confirmations,
          requiredConfirmations: required,
          txid,
          vout: chosen?.vout ?? null,
          valueSats: total || null,
          meetsAmount: total >= contract.amountSats,
          consistent: tx.consistent !== false,
          sources: tx.sources,
        }
        if (!candidate.found) continue
        if (!best || Number(candidate.confirmed) > Number(best.confirmed) || candidate.confirmations > best.confirmations) {
          best = candidate
        }
        if (best.confirmed) break
      } catch {
        /* skip unavailable tx */
      }
    }
    if (best) {
      // Update tracker with fresh chain status immediately.
      await paymentTracker.refreshOrder(orderId).catch(() => undefined)
    }
    return (
      best ?? {
        found: false,
        confirmed: false,
        confirmations: 0,
        requiredConfirmations: required,
        txid: null,
        vout: null,
        valueSats: null,
        meetsAmount: false,
        consistent: true,
        sources: [],
      }
    )
  }

  /**
   * Buyer verifies the confirmed escrow deposit on-chain and publishes the
   * funded action. Never trusts an unverified UTXO/Nostr claim for v2 escrow.
   */
  async confirmEscrowFunding(orderId: string, options: ChainRequestOptions = {}): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    if (contract.v === 1 && contract.buyerPubkey !== me) {
      throw new Error('Only the buyer can confirm funding for a legacy 2-of-2 escrow')
    }
    if (contract.v === 2 && !this.roleFor(contract, me)) {
      throw new Error('Only escrow participants can confirm funding')
    }
    if (record.state.released || record.state.refunded || record.state.cancelled) {
      throw new Error('Escrow is already finalized')
    }
    if (record.state.funded) return record
    if (contract.v === 2) {
      const verified = await this.verifyEscrowDeposit(orderId, options)
      if (!verified.found || !verified.txid || verified.vout === null || verified.valueSats === null) {
        throw new Error(
          `No escrow deposit found at ${contract.escrowAddress} yet. Send at least ${contract.amountSats} sats, then verify again.`,
        )
      }
      if (!verified.meetsAmount) {
        throw new Error(`Escrow deposit is below the agreed ${contract.amountSats} sats`)
      }
      if (!verified.consistent) {
        throw new Error('Blockchain providers disagree about this transaction — refusing to mark escrow funded')
      }
      if (!verified.confirmed) {
        throw new Error(
          `Deposit detected (${verified.confirmations}/${verified.requiredConfirmations} confirmations) — wait for ${verified.requiredConfirmations} confirmation(s) before escrow is funded`,
        )
      }
      const updated = await this.publishAction(contract, 'funded', {
        txid: verified.txid,
        vout: verified.vout,
        valueSats: verified.valueSats,
      })
      this.nostr.log(
        'ok',
        'escrow',
        `Escrow funded for order ${orderId} · ${verified.valueSats} sats at ${verified.txid.slice(0, 10)}… (${verified.confirmations} conf.)`,
      )
      return updated
    }
    const utxos = await fetchEscrowUtxos(contract.escrowAddress, options)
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
    if (contract.sellerPubkey !== me) throw new Error('Only the seller can mark the order delivered')
    const tracked = paymentTracker.get(orderId)
    const chainFunded = tracked?.state === 'ESCROW_FUNDED' || tracked?.state === 'AWAITING_SELLER_FULFILMENT' || tracked?.state === 'PRODUCT_SHIPPED'
    if (!record.state.funded && !chainFunded) throw new Error('Escrow must be funded before marking delivered')
    if (record.state.delivered) throw new Error('Order is already marked delivered')
    if (record.state.released || record.state.refunded || record.state.cancelled) {
      throw new Error('Escrow is already finalized')
    }
    return this.publishAction(contract, 'delivered', {})
  }

  /** Buyer (or arbitrator after a release decision) signs a release PSBT paying the seller. */
  async createReleasePsbt(orderId: string): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    const role = this.roleFor(contract, me)
    if (!role) throw new Error('Only escrow participants can release funds')
    if (record.state.released) throw new Error('Escrow is already released')
    if (record.state.refunded || record.state.cancelled) throw new Error('Escrow is already finalized')
    if (record.state.refundPsbt) throw new Error('A refund is pending for this escrow')
    if (record.state.releasePsbt) throw new Error('Release transaction is already waiting for co-signature')
    const decision = record.state.arbitrationDecision
    if (contract.v === 2) {
      if (decision === 'refund' && record.state.disputed) throw new Error('Arbitrator decided a refund for this dispute')
      if (role === 'arbitrator') {
        if (!record.state.disputed || decision !== 'release') throw new Error('Arbitrator can only initiate release after a release decision')
      } else if (!record.state.delivered && !record.state.disputed) {
        throw new Error('Seller must mark the order delivered before escrow release')
      }
    } else if (role !== 'buyer') {
      throw new Error('Only the buyer can create the legacy 2-of-2 release PSBT')
    } else if (!record.state.delivered) {
      throw new Error('Seller must mark the order delivered before escrow release')
    }
    const utxo = this.fundingUtxo(record)
    const key = this.keyForContract(contract, me)
    const params = this.spendParams(contract, utxo, contract.sellerPayoutAddress, true)
    const psbt = createEscrowSpendPsbt(params, key.privateKey)
    inspectEscrowSpendPsbt(psbt, params)
    const updated = await this.publishAction(contract, 'release-psbt', {
      psbt,
      feeSats: contract.feeSats,
    })
    this.nostr.log('ok', 'escrow', `${role} signed release PSBT for order ${orderId} — waiting for co-signature`)
    return updated
  }

  /** A second participant verifies, co-signs, finalizes and broadcasts the release PSBT. */
  async finalizeRelease(orderId: string, options: ChainRequestOptions = {}): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    const role = this.roleFor(contract, me)
    if (!role) throw new Error('Only escrow participants can finalize a release')
    if (record.state.released) return record
    if (record.state.refunded || record.state.cancelled) throw new Error('Escrow is already finalized')
    const releaseAction = record.state.releasePsbt
    if (!releaseAction) throw new Error('No release PSBT is waiting for co-signature')
    if (releaseAction.actorPubkey.toLowerCase() === me) {
      throw new Error('A different participant must co-sign and broadcast this release PSBT')
    }
    if (!releaseAction.payload.data.psbt) throw new Error('Release PSBT is missing')
    if (
      releaseAction.payload.data.feeSats !== undefined &&
      releaseAction.payload.data.feeSats !== contract.feeSats
    ) {
      throw new Error('Release PSBT fee does not match the escrow contract fee')
    }
    const utxo = this.fundingUtxo(record)
    const params = this.spendParams(contract, utxo, contract.sellerPayoutAddress, true)
    inspectEscrowSpendPsbt(releaseAction.payload.data.psbt, params)
    const sigCheck = verifyEscrowPsbtSignatures(releaseAction.payload.data.psbt, params)
    if (!sigCheck.valid) throw new Error('Release PSBT contains a signature from a key outside this escrow')
    const key = this.keyForContract(contract, me)
    if (key.publicKey.toLowerCase() === releaseAction.actorPubkey.toLowerCase()) {
      throw new Error('A different participant must co-sign this release PSBT')
    }
    const finalized = coSignAndFinalizeEscrowPsbt(releaseAction.payload.data.psbt, key.privateKey)
    let txid: string
    if (contract.v === 2) {
      const client = createDefaultChainClient(options.apiBase, options)
      const broadcast = await client.broadcast(finalized.txHex, contract.network, { expectedTxid: finalized.txid })
      txid = broadcast.txid
    } else {
      txid = await broadcastEscrowTx(finalized.txHex, options)
    }
    const updated = await this.publishAction(contract, 'released', {
      txid,
      txHex: finalized.txHex,
      psbtEventId: releaseAction.id,
    })
    this.nostr.log('ok', 'escrow', `Escrow released for order ${orderId} · broadcast tx ${txid.slice(0, 12)}…`)
    return updated
  }

  /** Buyer, seller (or arbitrator after a refund decision) starts a refund PSBT. */
  async requestRefund(orderId: string): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    const role = this.roleFor(contract, me)
    if (!role) throw new Error('Only escrow participants can request a refund')
    if (record.state.released) throw new Error('Escrow is already released')
    if (record.state.refunded) throw new Error('Escrow is already refunded')
    if (record.state.cancelled) throw new Error('Escrow was cancelled before funding')
    const tracked = paymentTracker.get(orderId)
    if (!record.state.funded && tracked?.state !== 'ESCROW_FUNDED') {
      throw new Error('Escrow must be funded before requesting a refund')
    }
    if (record.state.releasePsbt) throw new Error('A release transaction is already pending')
    if (record.state.refundPsbt) throw new Error('A refund transaction is already pending')
    if (contract.v === 2) {
      if (role === 'arbitrator' && (!record.state.disputed || record.state.arbitrationDecision !== 'refund')) {
        throw new Error('Arbitrator can only initiate a refund after a refund decision')
      }
      if (role !== 'arbitrator' && record.state.disputed && record.state.arbitrationDecision === 'release') {
        throw new Error('Arbitrator decided a release for this dispute')
      }
    }
    const utxo = this.fundingUtxo(record)
    const key = this.keyForContract(contract, me)
    const params = this.spendParams(contract, utxo, contract.buyerRefundAddress, true)
    const psbt = createEscrowSpendPsbt(params, key.privateKey)
    inspectEscrowSpendPsbt(psbt, params)
    const updated = await this.publishAction(contract, 'refund-psbt', {
      psbt,
      feeSats: contract.feeSats,
    })
    this.nostr.log('ok', 'escrow', `Refund PSBT signed for order ${orderId} — waiting for co-signature`)
    return updated
  }

  /** Another participant co-signs, finalizes and broadcasts a pending refund PSBT. */
  async finalizeRefund(orderId: string, options: ChainRequestOptions = {}): Promise<EscrowContractRecord> {
    const me = this.requireMe()
    const record = this.matchedRecord(orderId)
    const contract = record.contract as EscrowContractPayload
    const role = this.roleFor(contract, me)
    if (!role) throw new Error('Only escrow participants can finalize a refund')
    if (record.state.refunded) return record
    if (record.state.released) throw new Error('Escrow is already released')
    const refundAction = record.state.refundPsbt
    if (!refundAction) throw new Error('No refund PSBT is pending for this escrow')
    if (refundAction.actorPubkey.toLowerCase() === me) {
      throw new Error('A different participant must co-sign and broadcast this refund PSBT')
    }
    if (!refundAction.payload.data.psbt) throw new Error('Refund PSBT is missing')
    if (
      refundAction.payload.data.feeSats !== undefined &&
      refundAction.payload.data.feeSats !== contract.feeSats
    ) {
      throw new Error('Refund PSBT fee does not match the escrow contract fee')
    }
    const utxo = this.fundingUtxo(record)
    const params = this.spendParams(contract, utxo, contract.buyerRefundAddress, true)
    inspectEscrowSpendPsbt(refundAction.payload.data.psbt, params)
    const sigCheck = verifyEscrowPsbtSignatures(refundAction.payload.data.psbt, params)
    if (!sigCheck.valid) throw new Error('Refund PSBT contains a signature from a key outside this escrow')
    const key = this.keyForContract(contract, me)
    const finalized = coSignAndFinalizeEscrowPsbt(refundAction.payload.data.psbt, key.privateKey)
    let txid: string
    if (contract.v === 2) {
      const client = createDefaultChainClient(options.apiBase, options)
      const broadcast = await client.broadcast(finalized.txHex, contract.network, { expectedTxid: finalized.txid })
      txid = broadcast.txid
    } else {
      txid = await broadcastEscrowTx(finalized.txHex, options)
    }
    const updated = await this.publishAction(contract, 'refunded', {
      txid,
      txHex: finalized.txHex,
      psbtEventId: refundAction.id,
    })
    this.nostr.log('ok', 'escrow', `Escrow refunded for order ${orderId} · broadcast tx ${txid.slice(0, 12)}…`)
    return updated
  }
}

function actionTitle(action: EscrowActionType, data: EscrowActionData): string {
  switch (action) {
    case 'funded':
      return 'Escrow funding action published'
    case 'delivered':
      return 'Seller marked order delivered'
    case 'disputed':
      return 'Dispute opened on escrow'
    case 'arbitration-accepted':
      return 'Arbitrator accepted the dispute'
    case 'arbitration-decision':
      return `Arbitrator decided: ${data.decision ?? 'unknown'}`
    case 'release-psbt':
      return 'Release PSBT signed'
    case 'released':
      return 'Release transaction broadcast'
    case 'refund-psbt':
      return 'Refund PSBT signed'
    case 'refunded':
      return 'Refund transaction broadcast'
    case 'cancelled':
      return 'Escrow cancelled before funding'
    default:
      return `Escrow action: ${action}`
  }
}

export const escrowService = new EscrowService(defaultNostr)
export { ESCROW_DEFAULT_FEE_SATS }
export type {
  EscrowNetwork,
  EscrowWallet,
  EscrowRequestPayload,
  EscrowContractPayload,
  EscrowActionPayload,
  EscrowState,
  StoreProduct,
  OrderRecord,
}
void productCategoryIds
void effectiveEscrowConfig
void isValidBitcoinAddress
