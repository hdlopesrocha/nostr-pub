/**
 * Immutable marketplace order snapshots and payment/order state definitions.
 *
 * Order snapshots capture product names, descriptions, quantities, unit
 * prices, Bitcoin amounts, shipping details, arbitrator and escrow terms at
 * checkout time. Later seller price changes can never mutate an existing order.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from './crypto'
import { isFiatCurrency, type FiatCurrency } from './fx'
import { isEscrowNetwork, type EscrowNetwork } from './escrowBitcoin'

export const ORDER_SCHEMA_VERSION = 2
export const ORDER_ID_RE = /^ord_[A-Za-z0-9_-]{6,64}$/

/** Distinct payment / escrow states used across the marketplace UI and tracker. */
export const PAYMENT_STATES = [
  'AWAITING_PAYMENT',
  'TRANSACTION_DETECTED',
  'AWAITING_CONFIRMATIONS',
  'DEPOSIT_CONFIRMED',
  'ESCROW_FUNDED',
  'AWAITING_SELLER_FULFILMENT',
  'PRODUCT_SHIPPED',
  'AWAITING_BUYER_CONFIRMATION',
  'RELEASE_REQUESTED',
  'AWAITING_SIGNATURES',
  'RELEASE_TRANSACTION_BROADCAST',
  'PAYMENT_RELEASED',
  'REFUND_REQUESTED',
  'REFUND_TRANSACTION_BROADCAST',
  'REFUNDED',
  'DISPUTE_OPENED',
  'UNDER_ARBITRATION',
  'DISPUTE_RESOLVED',
  'ESCROW_EXPIRED',
  'RECOVERY_REQUIRED',
] as const

export type PaymentState = (typeof PAYMENT_STATES)[number]

export const PAYMENT_STATE_LABELS: Record<PaymentState, string> = {
  AWAITING_PAYMENT: 'Awaiting Payment',
  TRANSACTION_DETECTED: 'Transaction Detected',
  AWAITING_CONFIRMATIONS: 'Awaiting Confirmations',
  DEPOSIT_CONFIRMED: 'Deposit Confirmed',
  ESCROW_FUNDED: 'Escrow Funded',
  AWAITING_SELLER_FULFILMENT: 'Awaiting Seller Fulfilment',
  PRODUCT_SHIPPED: 'Product Shipped',
  AWAITING_BUYER_CONFIRMATION: 'Awaiting Buyer Confirmation',
  RELEASE_REQUESTED: 'Release Requested',
  AWAITING_SIGNATURES: 'Awaiting Signatures',
  RELEASE_TRANSACTION_BROADCAST: 'Release Transaction Broadcast',
  PAYMENT_RELEASED: 'Payment Released',
  REFUND_REQUESTED: 'Refund Requested',
  REFUND_TRANSACTION_BROADCAST: 'Refund Transaction Broadcast',
  REFUNDED: 'Refunded',
  DISPUTE_OPENED: 'Dispute Opened',
  UNDER_ARBITRATION: 'Under Arbitration',
  DISPUTE_RESOLVED: 'Dispute Resolved',
  ESCROW_EXPIRED: 'Escrow Expired',
  RECOVERY_REQUIRED: 'Recovery Required',
}

export const ORDER_STATES = [...PAYMENT_STATES, 'CANCELLED'] as const
export type OrderState = (typeof ORDER_STATES)[number]

export function isPaymentState(value: unknown): value is PaymentState {
  return typeof value === 'string' && (PAYMENT_STATES as readonly string[]).includes(value)
}

export function paymentStateLabel(state: OrderState | PaymentState | string): string {
  if (isPaymentState(state)) return PAYMENT_STATE_LABELS[state]
  if (state === 'CANCELLED') return 'Cancelled'
  return state
}

export interface OrderItemSnapshot {
  productId: string
  name: string
  description: string
  category: string
  categoryIds: string[]
  variantId?: string
  variantName?: string
  quantity: number
  /** Integer minor units (cents) at checkout time. */
  unitPriceMinor: number
  currency: FiatCurrency
  lineSubtotalMinor: number
  /** Integer satoshis at checkout time using the rate table at that moment. */
  lineSats: number
  imageId?: string
}

export interface OrderShippingSnapshot {
  name: string
  addressLine1: string
  addressLine2?: string
  city: string
  postalCode: string
  country: string
  notes?: string
}

export interface OrderArbitratorSnapshot {
  pubkey: string
  btcPubkey: string
  name: string
  /** Arbitrator fee in integer satoshis, disclosed before the buyer funds escrow. */
  feeSats: number
  payoutAddress?: string
}

export interface OrderEscrowConfigSnapshot {
  network: EscrowNetwork
  /** Required confirmations before the deposit is considered confirmed. */
  confirmationTarget: number
  buyerBtcPubkey: string
  sellerBtcPubkey: string
  arbitratorBtcPubkey: string
  buyerRefundAddress: string
  sellerPayoutAddress: string
  escrowAddress: string
  witnessScript: string
  /** Optional CLTV recovery height (0/undefined = no timelock branch). */
  recoveryLockTime?: number
  /** Network fee budget in satoshis for the escrow spend transaction. */
  minerFeeSats: number
}

export interface OrderSnapshot {
  v: 2
  schemaVersion: 2
  type: 'marketplace-order'
  orderId: string
  buyerPubkey: string
  buyerName: string
  sellerPubkey: string
  storeId: string
  storeAddress: string
  storeName: string
  items: OrderItemSnapshot[]
  currency: FiatCurrency
  subtotalMinor: number
  shippingMinor: number
  totalMinor: number
  /** Total in integer satoshis (items + shipping converted at checkout). */
  totalSats: number
  /** Escrow deposit amount in sats (total + disclosed arbitrator fee, if configured). */
  escrowAmountSats: number
  shipping: OrderShippingSnapshot | null
  arbitrator: OrderArbitratorSnapshot
  escrow: OrderEscrowConfigSnapshot
  createdAt: number
  expiresAt: number
  expirationPolicy: string
  /** SHA-256 of the canonical order terms excluding mutable coordination fields. */
  termsHash: string
}

export interface OrderRecordV2 {
  snapshot: OrderSnapshot
  role: 'buyer' | 'seller'
  state: OrderState
  timeline: OrderTimelineEvent[]
  /** Local metadata (not part of the agreed terms). */
  createdAt: number
  updatedAt: number
  lastSyncedAt?: number
  /** Timestamp (ms) of the newest accepted coordination update (replay protection). */
  coordinationUpdatedAt?: number
  /**
   * Negotiated 2-of-3 escrow configuration (seller key/address/escrow address)
   * agreed after the immutable order snapshot. Never changes termsHash.
   */
  negotiatedEscrow?: OrderEscrowConfigSnapshot
}

export type OrderTimelineKind =
  | 'application'
  | 'nostr'
  | 'bitcoin_transaction'
  | 'blockchain_confirmation'
  | 'user_action'
  | 'arbitrator_decision'
  | 'dispute'
  | 'payment'

export interface OrderTimelineEvent {
  id: string
  at: number
  kind: OrderTimelineKind
  title: string
  detail?: string
  txid?: string
  confirmations?: number
  actorPubkey?: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function cleanString(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
}

function reqHex64(v: unknown, label: string): string {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (!/^[0-9a-f]{64}$/.test(s)) throw new Error(`Invalid ${label}`)
  return s
}

function reqId(v: unknown, label: string): string {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!/^[A-Za-z0-9._:-]{2,96}$/.test(s)) throw new Error(`Invalid ${label}`)
  return s
}

function reqInt(v: unknown, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw new Error(`Invalid ${label}`)
  return v
}

export function newOrderId(now = Date.now()): string {
  const random = new Uint8Array(8)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(random)
  else for (let i = 0; i < random.length; i++) random[i] = Math.floor(Math.random() * 256)
  return `ord_${now.toString(36)}_${bytesToHex(random)}`
}

/** Canonical JSON with sorted object keys, used for stable order term hashing. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
    .filter((key) => rec[key] !== undefined)
    .sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(rec[key])}`).join(',')}}`
}

export function hashOrderTerms(snapshot: Omit<OrderSnapshot, 'termsHash'> | OrderSnapshot): string {
  const { termsHash: _ignored, ...rest } = snapshot as OrderSnapshot
  void _ignored
  return bytesToHex(sha256(new TextEncoder().encode(canonicalJson(rest))))
}

export function normalizeOrderSnapshot(input: unknown): OrderSnapshot {
  if (!isRecord(input)) throw new Error('Invalid order snapshot')
  if (input.v !== 2 || input.schemaVersion !== 2 || input.type !== 'marketplace-order') {
    throw new Error('Unsupported order snapshot schema version')
  }
  const orderId = typeof input.orderId === 'string' && ORDER_ID_RE.test(input.orderId) ? input.orderId : null
  if (!orderId) throw new Error('Invalid order id')
  const currency = isFiatCurrency(input.currency) ? input.currency : null
  if (!currency) throw new Error('Invalid order currency')
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 200) {
    throw new Error('Order must contain at least one item')
  }
  const items: OrderItemSnapshot[] = input.items.map((raw: unknown, index: number) => {
    if (!isRecord(raw)) throw new Error(`Invalid order item ${index + 1}`)
    const itemCurrency = isFiatCurrency(raw.currency) ? raw.currency : null
    if (!itemCurrency) throw new Error(`Invalid item currency for item ${index + 1}`)
    const quantity = reqInt(raw.quantity, 'item quantity', 1, 999)
    const unitPriceMinor = reqInt(raw.unitPriceMinor, 'unit price', 1, 1_000_000_000_000)
    const lineSubtotalMinor = reqInt(raw.lineSubtotalMinor, 'line subtotal', 1, 1_000_000_000_000)
    if (unitPriceMinor * quantity !== lineSubtotalMinor) throw new Error('Order item subtotal mismatch')
    const categoryIds = Array.isArray(raw.categoryIds)
      ? raw.categoryIds.filter((id): id is string => typeof id === 'string' && !!id).slice(0, 8)
      : []
    return {
      productId: reqId(raw.productId, 'item product id'),
      name: cleanString(raw.name, 120) || 'Product',
      description: cleanString(raw.description, 600),
      category: cleanString(raw.category, 80) || 'Other',
      categoryIds: categoryIds.length ? categoryIds : ['other'],
      ...(typeof raw.variantId === 'string' && raw.variantId
        ? { variantId: reqId(raw.variantId, 'variant id') }
        : {}),
      ...(typeof raw.variantName === 'string' && raw.variantName
        ? { variantName: cleanString(raw.variantName, 80) }
        : {}),
      quantity,
      unitPriceMinor,
      currency: itemCurrency,
      lineSubtotalMinor,
      lineSats: reqInt(raw.lineSats, 'item sats', 0, 21_000_000 * 100_000_000),
      ...(typeof raw.imageId === 'string' && raw.imageId ? { imageId: raw.imageId.slice(0, 80) } : {}),
    }
  })
  const shippingRaw = input.shipping
  let shipping: OrderShippingSnapshot | null = null
  if (shippingRaw !== null && shippingRaw !== undefined) {
    if (!isRecord(shippingRaw)) throw new Error('Invalid shipping details')
    shipping = {
      name: cleanString(shippingRaw.name, 100),
      addressLine1: cleanString(shippingRaw.addressLine1, 160),
      ...(cleanString(shippingRaw.addressLine2, 160) ? { addressLine2: cleanString(shippingRaw.addressLine2, 160) } : {}),
      city: cleanString(shippingRaw.city, 100),
      postalCode: cleanString(shippingRaw.postalCode, 40),
      country: cleanString(shippingRaw.country, 80),
      ...(cleanString(shippingRaw.notes, 400) ? { notes: cleanString(shippingRaw.notes, 400) } : {}),
    }
  }
  const arbRaw = input.arbitrator
  if (!isRecord(arbRaw)) throw new Error('Order is missing its arbitrator')
  const arbitrator: OrderArbitratorSnapshot = {
    pubkey: reqHex64(arbRaw.pubkey, 'arbitrator pubkey'),
    btcPubkey: typeof arbRaw.btcPubkey === 'string' ? arbRaw.btcPubkey.toLowerCase() : '',
    name: cleanString(arbRaw.name, 80) || 'Arbitrator',
    feeSats: reqInt(arbRaw.feeSats, 'arbitrator fee', 0, 21_000_000),
    ...(typeof arbRaw.payoutAddress === 'string' && arbRaw.payoutAddress
      ? { payoutAddress: cleanString(arbRaw.payoutAddress, 120) }
      : {}),
  }
  const escrowRaw = input.escrow
  if (!isRecord(escrowRaw)) throw new Error('Order is missing escrow configuration')
  const network = isEscrowNetwork(escrowRaw.network) ? escrowRaw.network : null
  if (!network) throw new Error('Invalid escrow network')
  const escrow: OrderEscrowConfigSnapshot = {
    network,
    confirmationTarget: reqInt(escrowRaw.confirmationTarget, 'confirmation target', 1, 100),
    buyerBtcPubkey: typeof escrowRaw.buyerBtcPubkey === 'string' ? escrowRaw.buyerBtcPubkey.toLowerCase() : '',
    sellerBtcPubkey: typeof escrowRaw.sellerBtcPubkey === 'string' ? escrowRaw.sellerBtcPubkey.toLowerCase() : '',
    arbitratorBtcPubkey: typeof escrowRaw.arbitratorBtcPubkey === 'string' ? escrowRaw.arbitratorBtcPubkey.toLowerCase() : '',
    buyerRefundAddress: cleanString(escrowRaw.buyerRefundAddress, 120),
    sellerPayoutAddress: cleanString(escrowRaw.sellerPayoutAddress, 120),
    escrowAddress: cleanString(escrowRaw.escrowAddress, 120),
    witnessScript: typeof escrowRaw.witnessScript === 'string' ? escrowRaw.witnessScript.toLowerCase() : '',
    ...(typeof escrowRaw.recoveryLockTime === 'number' && Number.isInteger(escrowRaw.recoveryLockTime)
      ? { recoveryLockTime: escrowRaw.recoveryLockTime }
      : {}),
    minerFeeSats: reqInt(escrowRaw.minerFeeSats, 'miner fee', 1, 21_000_000),
  }
  const subtotalMinor = reqInt(input.subtotalMinor, 'subtotal', 1, 1_000_000_000_000)
  const shippingMinor = reqInt(input.shippingMinor ?? 0, 'shipping', 0, 1_000_000_000_000)
  const totalMinor = reqInt(input.totalMinor, 'total', 1, 1_000_000_000_000)
  if (subtotalMinor + shippingMinor !== totalMinor) throw new Error('Order total does not match subtotal + shipping')
  const totalSats = reqInt(input.totalSats, 'total sats', 1, 21_000_000 * 100_000_000)
  const escrowAmountSats = reqInt(input.escrowAmountSats, 'escrow amount', 1, 21_000_000 * 100_000_000)
  const buyerPubkey = reqHex64(input.buyerPubkey, 'buyer pubkey')
  const sellerPubkey = reqHex64(input.sellerPubkey, 'seller pubkey')
  if (buyerPubkey === sellerPubkey) throw new Error('Buyer and seller must differ')
  const snapshot: OrderSnapshot = {
    v: 2,
    schemaVersion: 2,
    type: 'marketplace-order',
    orderId,
    buyerPubkey,
    buyerName: cleanString(input.buyerName, 64) || 'Buyer',
    sellerPubkey,
    storeId: reqId(input.storeId, 'store id'),
    storeAddress: cleanString(input.storeAddress, 160),
    storeName: cleanString(input.storeName, 100) || 'Store',
    items,
    currency,
    subtotalMinor,
    shippingMinor,
    totalMinor,
    totalSats,
    escrowAmountSats,
    shipping,
    arbitrator,
    escrow,
    createdAt: reqInt(input.createdAt, 'createdAt', 1),
    expiresAt: reqInt(input.expiresAt, 'expiresAt', 1),
    expirationPolicy: cleanString(input.expirationPolicy, 200) || 'Unfunded escrow expires after 48 hours',
    termsHash: typeof input.termsHash === 'string' ? input.termsHash.toLowerCase() : '',
  }
  if (snapshot.expiresAt <= snapshot.createdAt) throw new Error('Order expiration must be after creation')
  const computed = hashOrderTerms(snapshot)
  if (snapshot.termsHash && snapshot.termsHash !== computed) throw new Error('Order terms hash mismatch')
  snapshot.termsHash = computed
  return snapshot
}

/** Build a verified snapshot and compute its term hash. */
export function buildOrderSnapshot(input: Omit<OrderSnapshot, 'v' | 'schemaVersion' | 'type' | 'termsHash'>): OrderSnapshot {
  const base = { ...input, v: 2 as const, schemaVersion: 2 as const, type: 'marketplace-order' as const }
  const computed = hashOrderTerms(base)
  return normalizeOrderSnapshot({ ...base, termsHash: computed })
}

export function orderTermsEqual(a: OrderSnapshot, b: OrderSnapshot): boolean {
  return a.termsHash === b.termsHash
}

export function normalizeOrderTimelineEvent(input: unknown): OrderTimelineEvent | null {
  if (!isRecord(input)) return null
  const kinds: OrderTimelineKind[] = [
    'application',
    'nostr',
    'bitcoin_transaction',
    'blockchain_confirmation',
    'user_action',
    'arbitrator_decision',
    'dispute',
    'payment',
  ]
  if (typeof input.id !== 'string' || !input.id) return null
  if (typeof input.at !== 'number' || !Number.isFinite(input.at)) return null
  if (typeof input.kind !== 'string' || !(kinds as string[]).includes(input.kind)) return null
  const title = cleanString(input.title, 160)
  if (!title) return null
  const event: OrderTimelineEvent = {
    id: input.id,
    at: Math.floor(input.at),
    kind: input.kind as OrderTimelineKind,
    title,
  }
  if (typeof input.detail === 'string' && input.detail.trim()) event.detail = cleanString(input.detail, 600)
  if (typeof input.txid === 'string' && /^[0-9a-f]{64}$/i.test(input.txid)) event.txid = input.txid.toLowerCase()
  if (typeof input.confirmations === 'number' && Number.isInteger(input.confirmations)) {
    event.confirmations = Math.max(0, input.confirmations)
  }
  if (typeof input.actorPubkey === 'string' && /^[0-9a-f]{64}$/i.test(input.actorPubkey)) {
    event.actorPubkey = input.actorPubkey.toLowerCase()
  }
  return event
}
