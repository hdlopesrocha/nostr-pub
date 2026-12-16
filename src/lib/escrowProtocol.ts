/**
 * Nostr self-escrow protocol: 2-of-2 self-custodial Bitcoin escrow contracts and
 * state-transition actions, plus encrypted DM escrow requests.
 *
 * Event kinds
 *   30073  Escrow contract — parameterized replaceable, d = orderId. Both buyer
 *          and seller publish an event with the SAME contract content (each
 *          under their own pubkey); the contract is active only when both
 *          signatures exist and normalized terms match exactly.
 *   1074  Escrow action — regular immutable event signed by buyer or seller
 *          (funded, delivered, release-psbt, released, refund-psbt, refunded,
 *          cancelled, disputed). Escrow state is a pure fold over the
 *          co-signed contract + validated actions.
 *   4      Escrow request DMs (escrow-request JSON inside NIP-04 plaintext).
 */
import type { Event, EventTemplate } from 'nostr-tools'
import { CLIENT_TAG, KINDS, ProtocolError, cleanText, normalizeHashtag, nowSec } from './protocol'
import { isFiatCurrency, type FiatCurrency } from './fx'
import {
  ESCROW_DEFAULT_FEE_SATS,
  computeEscrowAddress,
  isEscrowNetwork,
  isValidBitcoinAddress,
  isValidBitcoinPubkey,
  type EscrowNetwork,
} from './escrowBitcoin'

export const ESCROW_MARKERS = {
  CONTRACT: 'nostr-escrow-contract',
  ACTION: 'nostr-escrow-action',
  BASE: 'nostr-escrow',
} as const

const ID_RE = /^[A-Za-z0-9_-]{3,64}$/
const HEX64_RE = /^[0-9a-f]{64}$/
const HEX_RE = /^[0-9a-fA-F]+$/

export interface EscrowContractPayload {
  v: 1
  type: 'escrow-contract'
  contractId: string
  orderId: string
  storeId: string
  storePubkey: string
  storeName: string
  productId: string
  productName: string
  buyerPubkey: string
  sellerPubkey: string
  buyerBtcPubkey: string
  sellerBtcPubkey: string
  buyerRefundAddress: string
  sellerPayoutAddress: string
  escrowAddress: string
  witnessScript: string
  network: EscrowNetwork
  amountFiat: number
  currency: FiatCurrency
  amountSats: number
  feeSats: number
  createdAt: number
}

export type EscrowActionType =
  | 'funded'
  | 'delivered'
  | 'release-psbt'
  | 'released'
  | 'refund-psbt'
  | 'refunded'
  | 'cancelled'
  | 'disputed'

export interface EscrowActionData {
  /** funded: escrow deposit UTXO */
  txid?: string
  vout?: number
  valueSats?: number
  /** release-psbt / refund-psbt: partially signed PSBT base64 + agreed fee */
  psbt?: string
  feeSats?: number
  /** released / refunded: final raw tx hex, txid and the PSBT action event id that was finalized */
  txHex?: string
  psbtEventId?: string
  /** cancelled / disputed: optional note */
  reason?: string
}

export interface EscrowActionPayload {
  v: 1
  type: 'escrow-action'
  orderId: string
  contractId: string
  action: EscrowActionType
  actorPubkey: string
  data: EscrowActionData
  createdAt: number
}

export interface EscrowRequestPayload {
  v: 1
  type: 'escrow-request'
  orderId: string
  storeId: string
  storePubkey: string
  storeName: string
  productId: string
  productName: string
  buyerPubkey: string
  buyerBtcPubkey: string
  buyerRefundAddress: string
  network: EscrowNetwork
  amountFiat: number
  currency: FiatCurrency
  amountSats: number
  feeSats: number
  createdAt: number
}

export const ESCROW_ACTIONS: readonly EscrowActionType[] = [
  'funded',
  'delivered',
  'release-psbt',
  'released',
  'refund-psbt',
  'refunded',
  'cancelled',
  'disputed',
]

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function requireId(v: unknown, label: string): string {
  if (typeof v !== 'string' || !ID_RE.test(v)) throw new ProtocolError(`Invalid ${label}`)
  return v
}

function requirePubkey(v: unknown, label: string): string {
  if (typeof v !== 'string' || !HEX64_RE.test(v.toLowerCase())) throw new ProtocolError(`Invalid ${label}`)
  return v.toLowerCase()
}

function requireBtcPubkey(v: unknown, label: string): string {
  if (typeof v !== 'string' || !isValidBitcoinPubkey(v.toLowerCase())) throw new ProtocolError(`Invalid ${label}`)
  return v.toLowerCase()
}

function requireAddress(v: unknown, network: EscrowNetwork, label: string): string {
  if (typeof v !== 'string') throw new ProtocolError(`Invalid ${label}`)
  const address = v.trim()
  if (!isValidBitcoinAddress(address, network)) throw new ProtocolError(`Invalid ${label}`)
  return address
}

function requirePositiveInt(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v) || v <= 0) {
    throw new ProtocolError(`Invalid ${label}`)
  }
  return v
}

function requireTimestamp(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new ProtocolError('Invalid createdAt timestamp')
  return Math.floor(v)
}

function cleanReason(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const cleaned = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
  return cleaned || undefined
}

export function normalizeEscrowContractPayload(input: unknown): EscrowContractPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid escrow contract payload')
  if (rec.v !== 1 || rec.type !== 'escrow-contract') throw new ProtocolError('Not a v1 escrow-contract payload')
  const orderId = requireId(rec.orderId, 'escrow orderId')
  const contractId = requireId(rec.contractId, 'escrow contractId')
  if (contractId !== orderId) throw new ProtocolError('Escrow contractId must equal orderId')
  const network = isEscrowNetwork(rec.network) ? rec.network : null
  if (!network) throw new ProtocolError('Invalid escrow Bitcoin network')
  const buyerPubkey = requirePubkey(rec.buyerPubkey, 'buyer pubkey')
  const sellerPubkey = requirePubkey(rec.sellerPubkey, 'seller pubkey')
  if (buyerPubkey === sellerPubkey) throw new ProtocolError('Buyer and seller escrow pubkeys must differ')
  const buyerBtcPubkey = requireBtcPubkey(rec.buyerBtcPubkey, 'buyer Bitcoin escrow pubkey')
  const sellerBtcPubkey = requireBtcPubkey(rec.sellerBtcPubkey, 'seller Bitcoin escrow pubkey')
  const buyerRefundAddress = requireAddress(rec.buyerRefundAddress, network, 'buyer refund address')
  const sellerPayoutAddress = requireAddress(rec.sellerPayoutAddress, network, 'seller payout address')
  const amountSats = requirePositiveInt(rec.amountSats, 'escrow amountSats')
  const feeSats = requirePositiveInt(rec.feeSats, 'escrow feeSats')
  if (feeSats >= amountSats) throw new ProtocolError('Escrow feeSats must be smaller than amountSats')
  let computed
  try {
    computed = computeEscrowAddress(buyerBtcPubkey, sellerBtcPubkey, network)
  } catch {
    throw new ProtocolError('Could not derive escrow address from Bitcoin keys')
  }
  const escrowAddress = typeof rec.escrowAddress === 'string' ? rec.escrowAddress.trim() : ''
  const witnessScript = typeof rec.witnessScript === 'string' ? rec.witnessScript.toLowerCase() : ''
  if (escrowAddress !== computed.escrowAddress) throw new ProtocolError('Escrow address does not match 2-of-2 multisig script')
  if (witnessScript !== computed.witnessScript) throw new ProtocolError('Escrow witness script does not match party keys')
  const currency = isFiatCurrency(rec.currency) ? rec.currency : null
  if (!currency) throw new ProtocolError('Invalid escrow fiat currency')
  if (typeof rec.amountFiat !== 'number' || !Number.isFinite(rec.amountFiat) || rec.amountFiat <= 0) {
    throw new ProtocolError('Invalid escrow amountFiat')
  }
  return {
    v: 1,
    type: 'escrow-contract',
    contractId,
    orderId,
    storeId: requireId(rec.storeId, 'storeId'),
    storePubkey: requirePubkey(rec.storePubkey, 'store pubkey'),
    storeName: cleanText(rec.storeName, 60) || 'Store',
    productId: requireId(rec.productId, 'productId'),
    productName: cleanText(rec.productName, 100) || 'Product',
    buyerPubkey,
    sellerPubkey,
    buyerBtcPubkey,
    sellerBtcPubkey,
    buyerRefundAddress,
    sellerPayoutAddress,
    escrowAddress,
    witnessScript,
    network,
    amountFiat: Math.round(rec.amountFiat * 100) / 100,
    currency,
    amountSats,
    feeSats,
    createdAt: requireTimestamp(rec.createdAt),
  }
}

export function escrowContractTermsEqual(a: EscrowContractPayload, b: EscrowContractPayload): boolean {
  return JSON.stringify(normalizeEscrowContractPayload(a)) === JSON.stringify(normalizeEscrowContractPayload(b))
}

export function normalizeEscrowRequestPayload(input: unknown): EscrowRequestPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid escrow request payload')
  if (rec.v !== 1 || rec.type !== 'escrow-request') throw new ProtocolError('Not a v1 escrow-request payload')
  const orderId = requireId(rec.orderId, 'escrow request orderId')
  const network = isEscrowNetwork(rec.network) ? rec.network : null
  if (!network) throw new ProtocolError('Invalid escrow request Bitcoin network')
  const buyerPubkey = requirePubkey(rec.buyerPubkey, 'buyer pubkey')
  const storePubkey = requirePubkey(rec.storePubkey, 'store pubkey')
  if (buyerPubkey === storePubkey) throw new ProtocolError('Buyer and seller pubkeys must differ')
  const buyerBtcPubkey = requireBtcPubkey(rec.buyerBtcPubkey, 'buyer Bitcoin escrow pubkey')
  const buyerRefundAddress = requireAddress(rec.buyerRefundAddress, network, 'buyer refund address')
  const amountSats = requirePositiveInt(rec.amountSats, 'escrow request amountSats')
  const feeSats = requirePositiveInt(rec.feeSats, 'escrow request feeSats')
  if (feeSats >= amountSats) throw new ProtocolError('Escrow feeSats must be smaller than amountSats')
  const currency = isFiatCurrency(rec.currency) ? rec.currency : null
  if (!currency) throw new ProtocolError('Invalid escrow request fiat currency')
  if (typeof rec.amountFiat !== 'number' || !Number.isFinite(rec.amountFiat) || rec.amountFiat <= 0) {
    throw new ProtocolError('Invalid escrow request amountFiat')
  }
  return {
    v: 1,
    type: 'escrow-request',
    orderId,
    storeId: requireId(rec.storeId, 'storeId'),
    storePubkey,
    storeName: cleanText(rec.storeName, 60) || 'Store',
    productId: requireId(rec.productId, 'productId'),
    productName: cleanText(rec.productName, 100) || 'Product',
    buyerPubkey,
    buyerBtcPubkey,
    buyerRefundAddress,
    network,
    amountFiat: Math.round(rec.amountFiat * 100) / 100,
    currency,
    amountSats,
    feeSats,
    createdAt: requireTimestamp(rec.createdAt),
  }
}

export function serializeEscrowRequest(request: EscrowRequestPayload): string {
  return JSON.stringify(normalizeEscrowRequestPayload(request))
}

export function normalizeEscrowActionPayload(input: unknown): EscrowActionPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid escrow action payload')
  if (rec.v !== 1 || rec.type !== 'escrow-action') throw new ProtocolError('Not a v1 escrow-action payload')
  const orderId = requireId(rec.orderId, 'escrow action orderId')
  const contractId = requireId(rec.contractId, 'escrow action contractId')
  if (orderId !== contractId) throw new ProtocolError('Escrow action contractId must equal orderId')
  if (typeof rec.action !== 'string' || !(ESCROW_ACTIONS as readonly string[]).includes(rec.action)) {
    throw new ProtocolError('Invalid escrow action type')
  }
  const action = rec.action as EscrowActionType
  const actorPubkey = requirePubkey(rec.actorPubkey, 'escrow action actorPubkey')
  const rawData = asRecord(rec.data) ?? {}
  const data: EscrowActionData = {}
  if (action === 'funded') {
    if (typeof rawData.txid !== 'string' || !HEX64_RE.test(rawData.txid.toLowerCase())) {
      throw new ProtocolError('Funded action requires a valid txid')
    }
    data.txid = rawData.txid.toLowerCase()
    if (typeof rawData.vout !== 'number' || !Number.isInteger(rawData.vout) || rawData.vout < 0) {
      throw new ProtocolError('Funded action requires a valid vout')
    }
    data.vout = rawData.vout
    data.valueSats = requirePositiveInt(rawData.valueSats, 'funded valueSats')
  } else if (action === 'release-psbt' || action === 'refund-psbt') {
    if (typeof rawData.psbt !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(rawData.psbt) || rawData.psbt.length < 20 || rawData.psbt.length > 20000) {
      throw new ProtocolError('PSBT action requires a valid base64 psbt')
    }
    data.psbt = rawData.psbt
    data.feeSats = requirePositiveInt(rawData.feeSats, 'PSBT feeSats')
  } else if (action === 'released' || action === 'refunded') {
    if (typeof rawData.txid !== 'string' || !HEX64_RE.test(rawData.txid.toLowerCase())) {
      throw new ProtocolError(`${action} action requires a valid txid`)
    }
    if (typeof rawData.txHex !== 'string' || !HEX_RE.test(rawData.txHex) || rawData.txHex.length < 20) {
      throw new ProtocolError(`${action} action requires valid raw txHex`)
    }
    data.txid = rawData.txid.toLowerCase()
    data.txHex = rawData.txHex.toLowerCase()
    if (rawData.psbtEventId !== undefined) {
      if (typeof rawData.psbtEventId !== 'string' || !HEX64_RE.test(rawData.psbtEventId.toLowerCase())) {
        throw new ProtocolError(`${action} action has an invalid psbtEventId`)
      }
      data.psbtEventId = rawData.psbtEventId.toLowerCase()
    }
  } else if (action === 'cancelled' || action === 'disputed') {
    const reason = cleanReason(rawData.reason)
    if (reason) data.reason = reason
  }
  return {
    v: 1,
    type: 'escrow-action',
    orderId,
    contractId,
    action,
    actorPubkey,
    data,
    createdAt: requireTimestamp(rec.createdAt),
  }
}

export interface BuildEscrowContractOptions {
  hashtag: string
  createdAt?: number
}

export function buildEscrowContractTemplate(payload: EscrowContractPayload, opts: BuildEscrowContractOptions): EventTemplate {
  const normalized = normalizeEscrowContractPayload(payload)
  const hashtag = normalizeHashtag(opts.hashtag)
  return {
    kind: KINDS.ESCROW_CONTRACT,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', normalized.orderId],
      ['t', hashtag],
      ['t', ESCROW_MARKERS.BASE],
      ['t', ESCROW_MARKERS.CONTRACT],
      ['p', normalized.buyerPubkey],
      ['p', normalized.sellerPubkey],
      ['a', `${KINDS.STORE_ORDER}:${normalized.buyerPubkey}:${normalized.orderId}`],
      ['store', normalized.storeId],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(normalized),
  }
}

export function parseEscrowContractEvent(event: Event): { payload: EscrowContractPayload; role: 'buyer' | 'seller' } {
  if (event.kind !== KINDS.ESCROW_CONTRACT) throw new ProtocolError('Not an escrow contract event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === ESCROW_MARKERS.CONTRACT)) {
    throw new ProtocolError('Event is not marked as an escrow contract')
  }
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (!d) throw new ProtocolError('Escrow contract is missing its d tag')
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    throw new ProtocolError('Malformed escrow contract JSON')
  }
  const payload = normalizeEscrowContractPayload(raw)
  if (payload.orderId !== d) throw new ProtocolError('Escrow contract orderId does not match its d tag')
  if (event.pubkey !== payload.buyerPubkey && event.pubkey !== payload.sellerPubkey) {
    throw new ProtocolError('Escrow contract signer is neither buyer nor seller')
  }
  return { payload, role: event.pubkey === payload.buyerPubkey ? 'buyer' : 'seller' }
}

export interface BuildEscrowActionOptions {
  hashtag: string
  buyerPubkey: string
  sellerPubkey: string
  createdAt?: number
}

export function buildEscrowActionTemplate(payload: EscrowActionPayload, opts: BuildEscrowActionOptions): EventTemplate {
  const normalized = normalizeEscrowActionPayload(payload)
  const hashtag = normalizeHashtag(opts.hashtag)
  const buyer = requirePubkey(opts.buyerPubkey, 'buyer pubkey')
  const seller = requirePubkey(opts.sellerPubkey, 'seller pubkey')
  return {
    kind: KINDS.ESCROW_ACTION,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['t', hashtag],
      ['t', ESCROW_MARKERS.BASE],
      ['t', ESCROW_MARKERS.ACTION],
      ['order', normalized.orderId],
      ['a', `${KINDS.STORE_ORDER}:${buyer}:${normalized.orderId}`],
      ['p', buyer],
      ['p', seller],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(normalized),
  }
}

export function parseEscrowActionEvent(event: Event): EscrowActionPayload {
  if (event.kind !== KINDS.ESCROW_ACTION) throw new ProtocolError('Not an escrow action event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === ESCROW_MARKERS.ACTION)) {
    throw new ProtocolError('Event is not marked as an escrow action')
  }
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    throw new ProtocolError('Malformed escrow action JSON')
  }
  const payload = normalizeEscrowActionPayload(raw)
  if (payload.actorPubkey !== event.pubkey.toLowerCase()) {
    throw new ProtocolError('Escrow action actorPubkey does not match event signer')
  }
  const orderTag = event.tags.find((t) => t[0] === 'order')?.[1]
  if (orderTag && orderTag !== payload.orderId) throw new ProtocolError('Escrow action order tag mismatch')
  return payload
}

export type EscrowStatus =
  | 'proposed'
  | 'accepted'
  | 'funded'
  | 'delivered'
  | 'releasing'
  | 'released'
  | 'refund_pending'
  | 'refunded'
  | 'cancelled'
  | 'disputed'

export interface EscrowActionRecordLike {
  id: string
  actorPubkey: string
  payload: EscrowActionPayload
  eventCreatedAt?: number
}

export interface EscrowState {
  status: EscrowStatus
  matched: boolean
  buyerSigned: boolean
  sellerSigned: boolean
  funded: boolean
  delivered: boolean
  disputed: boolean
  released: boolean
  refunded: boolean
  cancelled: boolean
  funding: EscrowActionRecordLike | null
  delivery: EscrowActionRecordLike | null
  releasePsbt: EscrowActionRecordLike | null
  releasedAction: EscrowActionRecordLike | null
  refundPsbt: EscrowActionRecordLike | null
  refundedAction: EscrowActionRecordLike | null
  cancelledAction: EscrowActionRecordLike | null
  disputedAction: EscrowActionRecordLike | null
  validActions: EscrowActionRecordLike[]
}

/**
 * Pure deterministic escrow state machine over the co-signed contract and all
 * action events for its order. Only transitions satisfying actor roles and
 * previous state are accepted; invalid/malicious actions are ignored.
 */
export function deriveEscrowState(
  contract: EscrowContractPayload | null,
  opts: { buyerSigned: boolean; sellerSigned: boolean; matched: boolean },
  actions: EscrowActionRecordLike[],
): EscrowState {
  const matched = !!contract && opts.matched && opts.buyerSigned && opts.sellerSigned
  const base: EscrowState = {
    status: 'proposed',
    matched,
    buyerSigned: opts.buyerSigned,
    sellerSigned: opts.sellerSigned,
    funded: false,
    delivered: false,
    disputed: false,
    released: false,
    refunded: false,
    cancelled: false,
    funding: null,
    delivery: null,
    releasePsbt: null,
    releasedAction: null,
    refundPsbt: null,
    refundedAction: null,
    cancelledAction: null,
    disputedAction: null,
    validActions: [],
  }
  if (!matched || !contract) return base

  const ordered = [...actions].sort(
    (a, b) =>
      (a.payload.createdAt || 0) - (b.payload.createdAt || 0) ||
      (a.eventCreatedAt ?? 0) - (b.eventCreatedAt ?? 0) ||
      a.id.localeCompare(b.id),
  )
  const valid: EscrowActionRecordLike[] = []
  let funding: EscrowActionRecordLike | null = null
  let delivery: EscrowActionRecordLike | null = null
  let releasePsbt: EscrowActionRecordLike | null = null
  let releasedAction: EscrowActionRecordLike | null = null
  let refundPsbt: EscrowActionRecordLike | null = null
  let refundedAction: EscrowActionRecordLike | null = null
  let cancelledAction: EscrowActionRecordLike | null = null
  let disputedAction: EscrowActionRecordLike | null = null

  for (const rec of ordered) {
    const actor = rec.actorPubkey.toLowerCase()
    const isBuyer = actor === contract.buyerPubkey
    const isSeller = actor === contract.sellerPubkey
    if (!isBuyer && !isSeller) continue
    const action = rec.payload.action
    if (rec.payload.orderId !== contract.orderId) continue
    const terminal = !!releasedAction || !!refundedAction || !!cancelledAction
    switch (action) {
      case 'funded':
        if (funding || terminal || !isBuyer) continue
        funding = rec
        break
      case 'delivered':
        if (!funding || delivery || terminal || !isSeller) continue
        delivery = rec
        break
      case 'disputed':
        if (!funding || terminal || disputedAction) continue
        disputedAction = rec
        break
      case 'release-psbt':
        if (!funding || !delivery || terminal || releasePsbt || refundPsbt || !isBuyer) continue
        releasePsbt = rec
        break
      case 'released':
        if (!releasePsbt || releasedAction || refundedAction || cancelledAction || !isSeller) continue
        if (rec.payload.data.psbtEventId && rec.payload.data.psbtEventId.toLowerCase() !== releasePsbt.id.toLowerCase()) {
          continue
        }
        releasedAction = rec
        break
      case 'refund-psbt':
        if (!funding || releasedAction || refundedAction || cancelledAction || releasePsbt || refundPsbt) continue
        refundPsbt = rec
        break
      case 'refunded':
        if (!refundPsbt || refundedAction || releasedAction || cancelledAction) continue
        if (rec.payload.data.psbtEventId && rec.payload.data.psbtEventId.toLowerCase() !== refundPsbt.id.toLowerCase()) {
          continue
        }
        if (refundPsbt.actorPubkey.toLowerCase() === actor) continue
        refundedAction = rec
        break
      case 'cancelled':
        if (funding || delivery || terminal) continue
        cancelledAction = rec
        break
      default:
        continue
    }
    valid.push(rec)
  }

  let status: EscrowStatus = 'accepted'
  if (releasedAction) status = 'released'
  else if (refundedAction) status = 'refunded'
  else if (cancelledAction) status = 'cancelled'
  else if (releasePsbt) status = 'releasing'
  else if (refundPsbt) status = 'refund_pending'
  else if (disputedAction) status = 'disputed'
  else if (delivery) status = 'delivered'
  else if (funding) status = 'funded'

  return {
    status,
    matched: true,
    buyerSigned: true,
    sellerSigned: true,
    funded: !!funding,
    delivered: !!delivery,
    disputed: !!disputedAction,
    released: !!releasedAction,
    refunded: !!refundedAction,
    cancelled: !!cancelledAction,
    funding,
    delivery,
    releasePsbt,
    releasedAction,
    refundPsbt,
    refundedAction,
    cancelledAction,
    disputedAction,
    validActions: valid,
  }
}

export function defaultEscrowFeeSats(): number {
  return ESCROW_DEFAULT_FEE_SATS
}

export { isValidBitcoinAddress, isValidBitcoinPubkey, isEscrowNetwork }
