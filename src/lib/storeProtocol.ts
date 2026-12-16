/**
 * Nostr marketplace protocol (stores, product images, orders/locks).
 *
 * Kinds
 *   30070  Store        parameterized replaceable, d = storeId.
 *                        Content: plaintext JSON for public stores, or the
 *                        AES-256-GCM password envelope for private stores.
 *   30071  Store image  parameterized replaceable, d = imageId. Holds one
 *                        compressed image as JSON { v, type, imageId, mime, dataUrl }
 *                        (encrypted when the store is private).
 *   30072  Order / lock parameterized replaceable, d = orderId. Plaintext JSON
 *                        written by the buyer. Existence with status locked/paid
 *                        reserves the product; the buyer deletes it to free it.
 *   4      Direct message (NIP-04), used by the messenger & order conversations.
 */
import type { Event, EventTemplate } from 'nostr-tools'
import { decryptJSON, encryptJSON, isEnvelopeString } from './crypto'
import {
  CLIENT_TAG,
  KINDS,
  ProtocolError,
  firstTag,
  hasTag,
  normalizeHashtag,
  nowSec,
  tagValues,
} from './protocol'
import { FIAT_CURRENCIES, isFiatCurrency, type FiatCurrency } from './fx'
import { normalizeGeoPoint, type GeoPoint } from './geo'
import { normalizeCategory } from './catalog'

export const STORE_MARKERS = {
  STORE: 'nostr-store',
  IMAGE: 'nostr-store-image',
  ORDER: 'nostr-store-order',
  PRIVATE: 'nostr-store-private',
  PUBLIC: 'nostr-store-public',
} as const

export type PaymentMethod = 'lnurl' | 'btc'
export type OrderStatus = 'locked' | 'paid'

export interface StorePayment {
  method: PaymentMethod
  value: string
}

export interface StoreImageRef {
  id: string
  alt: string
}

export interface StoreProduct {
  id: string
  name: string
  description: string
  /** Product category used by the cross-store product catalog. */
  category: string
  price: number
  currency: FiatCurrency
  images: StoreImageRef[]
  /** Creation timestamp (ms); 0 for legacy events that predate product timestamps. */
  createdAt: number
}

export interface StorePayload {
  v: 1
  type: 'store'
  storeId: string
  name: string
  description: string
  payment: StorePayment
  defaultCurrency: FiatCurrency
  /** Optional arbitrary GPS location of the store/seller for distance sorting. */
  location?: GeoPoint
  products: StoreProduct[]
  createdAt: number
  updatedAt: number
}

export interface StoreImagePayload {
  v: 1
  type: 'store-image'
  imageId: string
  mime: string
  dataUrl: string
}

export interface StoreOrderPayload {
  v: 1
  type: 'store-order'
  orderId: string
  storeId: string
  storePubkey: string
  productId: string
  status: OrderStatus
  buyerName: string
  createdAt: number
  updatedAt: number
}

const ID_RE = /^[A-Za-z0-9_-]{3,64}$/
const HEX64_RE = /^[0-9a-f]{64}$/

export function isStoreId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v)
}

export function isPaymentMethod(v: unknown): v is PaymentMethod {
  return v === 'lnurl' || v === 'btc'
}

export function isOrderStatus(v: unknown): v is OrderStatus {
  return v === 'locked' || v === 'paid'
}

/** One store per Nostr identity, derived from its public key. */
export function storeIdForPubkey(pubkey: string): string {
  return `store-${pubkey.slice(0, 16)}`
}

export function storeAddress(pubkey: string, storeId: string): string {
  return `${KINDS.STORE}:${pubkey}:${storeId}`
}

export function storeImageAddress(pubkey: string, imageId: string): string {
  return `${KINDS.STORE_IMAGE}:${pubkey}:${imageId}`
}

export function storeOrderAddress(buyerPubkey: string, orderId: string): string {
  return `${KINDS.STORE_ORDER}:${buyerPubkey}:${orderId}`
}

export function parseAddress(value: string): { kind: number; pubkey: string; d: string } | null {
  const parts = value.split(':')
  if (parts.length < 3) return null
  const [kindRaw, pubkey, ...rest] = parts
  const kind = Number(kindRaw)
  const d = rest.join(':')
  if (!Number.isFinite(kind) || !HEX64_RE.test(pubkey) || !d) return null
  return { kind, pubkey, d }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanDescription(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max)
}

function validImageRef(v: unknown): StoreImageRef | null {
  const rec = asRecord(v)
  if (!rec) return null
  if (typeof rec.id !== 'string' || !ID_RE.test(rec.id)) return null
  return { id: rec.id, alt: cleanText(rec.alt, 80) }
}

export function normalizeProduct(v: unknown, fallbackCurrency: FiatCurrency): StoreProduct | null {
  const rec = asRecord(v)
  if (!rec) return null
  if (typeof rec.id !== 'string' || !ID_RE.test(rec.id)) return null
  const name = cleanText(rec.name, 100)
  if (!name) return null
  const price = typeof rec.price === 'number' && Number.isFinite(rec.price) ? rec.price : NaN
  if (!Number.isFinite(price) || price <= 0 || price > 1_000_000_000) return null
  const currency = isFiatCurrency(rec.currency) ? rec.currency : fallbackCurrency
  const images: StoreImageRef[] = []
  if (Array.isArray(rec.images)) {
    for (const raw of rec.images) {
      const ref = validImageRef(raw)
      if (ref && !images.some((i) => i.id === ref.id) && images.length < 6) images.push(ref)
    }
  }
  const createdAt =
    typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) && rec.createdAt > 0
      ? Math.floor(rec.createdAt)
      : 0
  return {
    id: rec.id,
    name,
    description: cleanDescription(rec.description, 600),
    category: normalizeCategory(rec.category),
    price: Math.round(price * 100) / 100,
    currency,
    images,
    createdAt,
  }
}

export function normalizeStorePayload(input: unknown): StorePayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid store payload')
  if (rec.v !== 1 || rec.type !== 'store') throw new ProtocolError('Not a v1 store payload')
  if (!isStoreId(rec.storeId)) throw new ProtocolError('Store id is invalid')
  const defaultCurrency: FiatCurrency = isFiatCurrency(rec.defaultCurrency) ? rec.defaultCurrency : 'EUR'
  const payRec = asRecord(rec.payment)
  if (!payRec || !isPaymentMethod(payRec.method)) throw new ProtocolError('Store payment method is invalid')
  const paymentValue = cleanText(payRec.value, 300)
  if (!paymentValue) throw new ProtocolError('Store payment details are missing')
  const products: StoreProduct[] = []
  if (Array.isArray(rec.products)) {
    for (const raw of rec.products) {
      if (products.length >= 120) break
      const product = normalizeProduct(raw, defaultCurrency)
      if (product && !products.some((p) => p.id === product.id)) products.push(product)
    }
  }
  const now = Date.now()
  const location = normalizeGeoPoint(rec.location)
  return {
    v: 1,
    type: 'store',
    storeId: rec.storeId,
    name: cleanText(rec.name, 60) || 'Untitled store',
    description: cleanDescription(rec.description, 800),
    payment: { method: payRec.method, value: paymentValue },
    defaultCurrency,
    ...(location ? { location } : {}),
    products,
    createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : now,
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : now,
  }
}

export function normalizeStoreImagePayload(input: unknown): StoreImagePayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid store image payload')
  if (rec.v !== 1 || rec.type !== 'store-image') throw new ProtocolError('Not a v1 store-image payload')
  if (typeof rec.imageId !== 'string' || !ID_RE.test(rec.imageId)) throw new ProtocolError('Invalid image id')
  if (typeof rec.dataUrl !== 'string' || !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(rec.dataUrl)) {
    throw new ProtocolError('Invalid image data URL')
  }
  if (rec.dataUrl.length > 140_000) throw new ProtocolError('Image payload is too large')
  const mime = rec.dataUrl.slice(5, rec.dataUrl.indexOf(';'))
  return { v: 1, type: 'store-image', imageId: rec.imageId, mime, dataUrl: rec.dataUrl }
}

export function normalizeStoreOrderPayload(input: unknown): StoreOrderPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid order payload')
  if (rec.v !== 1 || rec.type !== 'store-order') throw new ProtocolError('Not a v1 store-order payload')
  if (typeof rec.orderId !== 'string' || !ID_RE.test(rec.orderId)) throw new ProtocolError('Invalid order id')
  if (typeof rec.storeId !== 'string' || !ID_RE.test(rec.storeId)) throw new ProtocolError('Invalid store id')
  if (typeof rec.storePubkey !== 'string' || !HEX64_RE.test(rec.storePubkey)) throw new ProtocolError('Invalid store pubkey')
  if (typeof rec.productId !== 'string' || !ID_RE.test(rec.productId)) throw new ProtocolError('Invalid product id')
  if (!isOrderStatus(rec.status)) throw new ProtocolError('Invalid order status')
  const now = Date.now()
  return {
    v: 1,
    type: 'store-order',
    orderId: rec.orderId,
    storeId: rec.storeId,
    storePubkey: rec.storePubkey,
    productId: rec.productId,
    status: rec.status,
    buyerName: cleanText(rec.buyerName, 32) || 'Buyer',
    createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : now,
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : now,
  }
}

// ---------------------------------------------------------------------------
// Event templates
// ---------------------------------------------------------------------------

export interface BuildPrivateEventOptions {
  isPrivate: boolean
  password?: string
  hashtag: string
  createdAt?: number
}

export function storeEventIsPrivate(event: { tags: string[][]; content: string }): boolean {
  return hasTag(event, 't', STORE_MARKERS.PRIVATE) || isEnvelopeString(event.content)
}

export async function buildStoreTemplate(payload: StorePayload, opts: BuildPrivateEventOptions): Promise<EventTemplate> {
  if (opts.isPrivate && !opts.password) throw new ProtocolError('Private stores require a password')
  const hashtag = normalizeHashtag(opts.hashtag)
  const tags: string[][] = [
    ['d', payload.storeId],
    ['t', hashtag],
    ['t', STORE_MARKERS.STORE],
    ['t', opts.isPrivate ? STORE_MARKERS.PRIVATE : STORE_MARKERS.PUBLIC],
  ]
  if (!opts.isPrivate) tags.push(['subject', payload.name])
  tags.push(['client', CLIENT_TAG])
  const content = opts.isPrivate ? await encryptJSON(payload, opts.password as string) : JSON.stringify(payload)
  return { kind: KINDS.STORE, created_at: opts.createdAt ?? nowSec(), tags, content }
}

export async function parseStoreEvent(
  event: Event,
  opts: { password?: string } = {},
): Promise<{ payload: StorePayload; isPrivate: boolean }> {
  if (event.kind !== KINDS.STORE) throw new ProtocolError('Not a store event')
  if (!hasTag(event, 't', STORE_MARKERS.STORE)) throw new ProtocolError('Event is not marked as a store')
  const storeId = firstTag(event, 'd')
  if (!storeId) throw new ProtocolError('Store event is missing its d tag')
  const isPrivate = storeEventIsPrivate(event)
  if (isPrivate) {
    if (!opts.password) throw new ProtocolError('A password is required to decrypt this store')
    const payload = normalizeStorePayload(await decryptJSON(event.content, opts.password))
    if (payload.storeId !== storeId) throw new ProtocolError('Store id does not match its d tag')
    return { payload, isPrivate }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(event.content)
  } catch {
    throw new ProtocolError('Malformed store payload')
  }
  const payload = normalizeStorePayload(parsed)
  if (payload.storeId !== storeId) throw new ProtocolError('Store id does not match its d tag')
  return { payload, isPrivate }
}

export async function buildStoreImageTemplate(
  payload: StoreImagePayload,
  opts: BuildPrivateEventOptions,
): Promise<EventTemplate> {
  if (opts.isPrivate && !opts.password) throw new ProtocolError('Private store images require a password')
  const hashtag = normalizeHashtag(opts.hashtag)
  const tags: string[][] = [
    ['d', payload.imageId],
    ['t', hashtag],
    ['t', STORE_MARKERS.IMAGE],
    ['t', opts.isPrivate ? STORE_MARKERS.PRIVATE : STORE_MARKERS.PUBLIC],
    ['client', CLIENT_TAG],
  ]
  const content = opts.isPrivate ? await encryptJSON(payload, opts.password as string) : JSON.stringify(payload)
  return { kind: KINDS.STORE_IMAGE, created_at: opts.createdAt ?? nowSec(), tags, content }
}

export async function parseStoreImageEvent(
  event: Event,
  opts: { password?: string; isPrivate?: boolean } = {},
): Promise<{ payload: StoreImagePayload; isPrivate: boolean }> {
  if (event.kind !== KINDS.STORE_IMAGE) throw new ProtocolError('Not a store image event')
  if (!hasTag(event, 't', STORE_MARKERS.IMAGE)) throw new ProtocolError('Event is not marked as a store image')
  const imageId = firstTag(event, 'd')
  if (!imageId) throw new ProtocolError('Store image event is missing its d tag')
  const isPrivate = opts.isPrivate ?? (hasTag(event, 't', STORE_MARKERS.PRIVATE) || isEnvelopeString(event.content))
  let raw: unknown
  if (isPrivate) {
    if (!opts.password) throw new ProtocolError('A password is required to decrypt this store image')
    raw = await decryptJSON(event.content, opts.password)
  } else {
    try {
      raw = JSON.parse(event.content)
    } catch {
      throw new ProtocolError('Malformed store image payload')
    }
  }
  const payload = normalizeStoreImagePayload(raw)
  if (payload.imageId !== imageId) throw new ProtocolError('Image id does not match its d tag')
  return { payload, isPrivate }
}

export function buildStoreOrderTemplate(
  payload: StoreOrderPayload,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const hashtag = normalizeHashtag(opts.hashtag)
  return {
    kind: KINDS.STORE_ORDER,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', payload.orderId],
      ['t', hashtag],
      ['t', STORE_MARKERS.ORDER],
      ['p', payload.storePubkey],
      ['a', storeAddress(payload.storePubkey, payload.storeId)],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(payload),
  }
}

export function parseStoreOrderEvent(event: Event): StoreOrderPayload {
  if (event.kind !== KINDS.STORE_ORDER) throw new ProtocolError('Not an order event')
  if (!hasTag(event, 't', STORE_MARKERS.ORDER)) throw new ProtocolError('Event is not marked as a store order')
  const orderId = firstTag(event, 'd')
  if (!orderId) throw new ProtocolError('Order event is missing its d tag')
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    throw new ProtocolError('Malformed order payload')
  }
  const payload = normalizeStoreOrderPayload(raw)
  if (payload.orderId !== orderId) throw new ProtocolError('Order id does not match its d tag')
  const pTags = tagValues(event, 'p')
  if (!pTags.includes(payload.storePubkey)) throw new ProtocolError('Order does not p-tag its store')
  return payload
}

export const CURRENCY_OPTIONS = FIAT_CURRENCIES as readonly FiatCurrency[]
