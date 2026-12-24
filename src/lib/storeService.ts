/**
 * Nostr marketplace service: store feed, product image cache, store drafts
 * (localStorage), order/lock feed and publishing helpers for stores, images
 * and orders. Backed by kinds 30070 (store), 30071 (store image) and 30072
 * (order/lock) — see storeProtocol.ts.
 */
import { reactive, ref, watch } from 'vue'
import { nip19, type Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, firstTag, hasHashtag, hasTag, normalizeHashtag, nowSec, tagValues } from './protocol'
import {
  STORE_MARKERS,
  buildStoreImageTemplate,
  buildStoreOrderTemplate,
  buildStoreTemplate,
  isStoreId,
  isLegacyProduct,
  isProductDeprecated,
  normalizeStorePayload,
  PRODUCT_SCHEMA_VERSION,
  productCategoryIds,
  productVersionOf,
  parseAddress,
  parseStoreEvent,
  parseStoreImageEvent,
  parseStoreOrderEvent,
  storeAddress,
  storeEventIsPrivate,
  storeIdForPubkey,
  storeImageAddress,
  storeOrderAddress,
  type OrderStatus,
  type StoreImagePayload,
  type StoreOrderPayload,
  type StorePayload,
  type StorePayment,
  type StoreProduct,
} from './storeProtocol'
import { describeError } from './ui'
import type { FiatCurrency } from './fx'
import {
  buildCatalogProducts,
  catalogCategories,
  filterCatalogProducts,
  sortCatalogProducts,
  type CatalogProduct,
  type CatalogSort,
} from './catalog'
import type { GeoPoint } from './geo'
import { scanProductsForBannedWords } from './moderation'
import { platformModerationService } from './platformModerationService'
import { platformProductTargetId } from './platformModerationProtocol'

export interface StoreSummary {
  address: string
  storeId: string
  pubkey: string
  npub: string
  isMine: boolean
  isPrivate: boolean
  /** Public store name, or "Encrypted store" until unlocked. */
  name: string
  description: string
  productCount: number | null
  eventId: string
  createdAt: number
  updatedAt: number
  event: Event
  /** True when this store exists only in local storage and has not been published to Nostr relays. */
  localOnly?: boolean
}

export interface OrderRecord {
  address: string
  orderId: string
  storeId: string
  storePubkey: string
  productId: string
  status: OrderStatus
  buyerName: string
  buyerPubkey: string
  buyerNpub: string
  isMine: boolean
  eventId: string
  createdAt: number
  updatedAt: number
  event: Event
}

export interface StoreDraft {
  payload: StorePayload
  images: Record<string, { mime: string; dataUrl: string }>
  password: string
  isPrivate: boolean
  publishedImageIds: string[]
  lastCreatedAt: number
}

export interface SaveStoreInput {
  payload: StorePayload
  images: Record<string, { mime: string; dataUrl: string }>
  isPrivate: boolean
  password: string
  publishedImageIds: string[]
  lastCreatedAt?: number
}

/** Local snapshot of a locked product so the cart still renders if a private store locks on reload. */
export interface CartItemMeta {
  productName: string
  productDescription: string
  price: number
  currency: FiatCurrency
  storeName: string
  payment: StorePayment
  imageId?: string
}

export interface CartItem {
  order: OrderRecord
  store: StoreSummary | undefined
  storeName: string
  storeNpub: string
  productId: string
  productName: string
  productDescription: string
  price: number | null
  currency: FiatCurrency | null
  payment: StorePayment | null
  image: string | null
  payloadUnlocked: boolean
}

export function cartMetaKey(pubkey: string): string {
  return `nw.v1.cart.meta.${pubkey}`
}

export function loadCartMeta(pubkey: string): Record<string, CartItemMeta> {
  if (!pubkey) return {}
  try {
    const raw = localStorage.getItem(cartMetaKey(pubkey))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, CartItemMeta>
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeCartMeta(pubkey: string, meta: Record<string, CartItemMeta>): void {
  try {
    localStorage.setItem(cartMetaKey(pubkey), JSON.stringify(meta))
  } catch {
    /* localStorage may be unavailable / full */
  }
}

export function saveCartMeta(pubkey: string, orderId: string, meta: CartItemMeta): void {
  const all = loadCartMeta(pubkey)
  all[orderId] = meta
  writeCartMeta(pubkey, all)
}

export function removeCartMeta(pubkey: string, orderId: string): void {
  const all = loadCartMeta(pubkey)
  if (!(orderId in all)) return
  delete all[orderId]
  writeCartMeta(pubkey, all)
}

export function storeDraftKey(pubkey: string): string {
  return `nw.v1.store.draft.${pubkey}`
}

/** Local-only store shadow (products matching moderation rules are saved here, never published). */
export function shadowStoresKey(pubkey: string): string {
  return `nw.v1.stores.shadow.${pubkey || 'guest'}`
}

interface ShadowStoreEntry {
  event: Event
  images: Record<string, { mime: string; dataUrl: string }>
  isPrivate: boolean
  savedAt: number
}

type ShadowStoreMap = Record<string, ShadowStoreEntry>

function loadShadowStoreMap(pubkey: string): ShadowStoreMap {
  if (!pubkey) return {}
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(shadowStoresKey(pubkey))
    if (!raw) return {}
    const parsed = JSON.parse(raw) as ShadowStoreMap
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeShadowStoreMap(pubkey: string, map: ShadowStoreMap): void {
  if (!pubkey) return
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(shadowStoresKey(pubkey), JSON.stringify(map))
  } catch {
    /* storage may be unavailable */
  }
}

export function loadStoreDraft(pubkey: string): StoreDraft | null {
  if (!pubkey) return null
  try {
    const raw = localStorage.getItem(storeDraftKey(pubkey))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoreDraft>
    if (!parsed || typeof parsed !== 'object') return null
    const payload = normalizeStorePayload(parsed.payload)
    const imagesRec = parsed.images && typeof parsed.images === 'object' ? parsed.images : {}
    const images: StoreDraft['images'] = {}
    for (const [id, value] of Object.entries(imagesRec)) {
      const img = value as { mime?: unknown; dataUrl?: unknown }
      if (typeof img?.dataUrl === 'string' && img.dataUrl.startsWith('data:image/')) {
        images[id] = { mime: typeof img.mime === 'string' ? img.mime : 'image/jpeg', dataUrl: img.dataUrl }
      }
    }
    return {
      payload,
      images,
      password: typeof parsed.password === 'string' ? parsed.password : '',
      isPrivate: !!parsed.isPrivate,
      publishedImageIds: Array.isArray(parsed.publishedImageIds)
        ? parsed.publishedImageIds.filter((x): x is string => typeof x === 'string')
        : [],
      lastCreatedAt: typeof parsed.lastCreatedAt === 'number' && Number.isFinite(parsed.lastCreatedAt) ? parsed.lastCreatedAt : 0,
    }
  } catch {
    return null
  }
}

export function saveStoreDraft(pubkey: string, draft: StoreDraft): boolean {
  try {
    localStorage.setItem(storeDraftKey(pubkey), JSON.stringify(draft))
    return true
  } catch {
    return false
  }
}

export function clearStoreDraft(pubkey: string): void {
  try {
    localStorage.removeItem(storeDraftKey(pubkey))
  } catch {
    /* ignore */
  }
}

export class StoreService {
  readonly stores = ref<StoreSummary[]>([])
  readonly orders = ref<OrderRecord[]>([])
  readonly loading = ref(true)
  readonly eoseSeen = ref(false)
  /** Decrypted payloads of unlocked private stores, keyed by store address. */
  readonly unlocked = reactive<Record<string, StorePayload>>({})
  /** Image data URLs, keyed by `${pubkey}:${imageId}`. */
  readonly imageCache = reactive<Record<string, string>>({})

  private readonly nostr: NostrService
  private storeMap = new Map<string, StoreSummary>()
  private storeVersions = new Map<string, Set<string>>()
  private orderMap = new Map<string, OrderRecord>()
  private orderVersions = new Map<string, Set<string>>()
  private publicPayloads = new Map<string, StorePayload>()
  private unlockedPasswords = new Map<string, string>()
  private deletedIds = new Map<string, string>()
  private deletedAddresses = new Map<string, { pubkey: string; createdAt: number }>()
  private imagesInFlight = new Map<string, Promise<void>>()
  private autoTried = new Set<string>()
  private shadowAddresses = new Set<string>()
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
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
      () => this.refreshOwnership(),
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopWatch?.()
    this.stopIdentityWatch?.()
  }

  refresh(): void {
    this.resubscribe()
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    // Reset everything tied to the previous hashtag/relay set.
    this.storeMap.clear()
    this.storeVersions.clear()
    this.orderMap.clear()
    this.orderVersions.clear()
    this.publicPayloads.clear()
    this.unlockedPasswords.clear()
    this.deletedIds.clear()
    this.deletedAddresses.clear()
    this.imagesInFlight.clear()
    this.autoTried.clear()
    this.shadowAddresses.clear()
    for (const key of Object.keys(this.unlocked)) delete this.unlocked[key]
    for (const key of Object.keys(this.imageCache)) delete this.imageCache[key]
    this.stores.value = []
    this.orders.value = []
    this.loading.value = true
    this.eoseSeen.value = false
    this.loadShadowStores()
    if (!this.started) return
    const hashtag = this.hashtag
    this.nostr.log('info', 'stores', `Subscribing to #${hashtag} stores, orders and deletions`)
    this.unsub = this.nostr.subscribe(
      [
        { kinds: [KINDS.STORE], '#t': [hashtag] },
        { kinds: [KINDS.STORE_ORDER], '#t': [hashtag] },
        { kinds: [KINDS.DELETE], '#t': [hashtag] },
      ],
      {
        onevent: (event) => this.onEvent(event),
        oneose: () => {
          this.loading.value = false
          this.eoseSeen.value = true
        },
        onclose: (reasons) => {
          this.loading.value = false
          if (reasons.length) this.nostr.log('warn', 'stores', `Store feed closed on ${reasons.length} relay(s)`)
        },
      },
    )
  }

  private onEvent(event: Event): void {
    if (event.kind === KINDS.STORE) this.indexStore(event)
    else if (event.kind === KINDS.STORE_ORDER) this.indexOrder(event)
    else if (event.kind === KINDS.DELETE) this.handleDelete(event)
  }

  private indexStore(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    if (!hasTag(event, 't', STORE_MARKERS.STORE)) return
    const storeId = firstTag(event, 'd')
    if (!storeId || !isStoreId(storeId)) return
    const address = storeAddress(event.pubkey, storeId)

    let versions = this.storeVersions.get(address)
    if (!versions) {
      versions = new Set()
      this.storeVersions.set(address, versions)
    }
    versions.add(event.id)

    if (this.deletedIds.get(event.id) === event.pubkey) return
    const deleted = this.deletedAddresses.get(address)
    if (deleted && deleted.pubkey === event.pubkey && event.created_at <= deleted.createdAt) return

    const existing = this.storeMap.get(address)
    if (existing) {
      if (existing.event.created_at > event.created_at) return
      if (existing.event.created_at === event.created_at && existing.eventId <= event.id) return
    }

    const isPrivate = storeEventIsPrivate(event)
    let payload: StorePayload | null = null
    if (!isPrivate) {
      try {
        payload = normalizeStorePayload(JSON.parse(event.content))
      } catch (err) {
        this.nostr.log('warn', 'stores', `Ignored malformed store event: ${describeError(err)}`)
        return
      }
      if (payload.storeId !== storeId) {
        this.nostr.log('warn', 'stores', 'Ignored store whose payload id does not match its d tag')
        return
      }
    }

    const changedVersion = existing && existing.eventId !== event.id
    if (changedVersion) {
      delete this.unlocked[address]
      this.unlockedPasswords.delete(address)
      // A new event id allows one fresh auto-unlock attempt for the new version.
    }
    if (payload) this.publicPayloads.set(address, payload)
    else this.publicPayloads.delete(address)

    const now = Date.now()
    const summary: StoreSummary = {
      address,
      storeId,
      pubkey: event.pubkey,
      npub: nip19.npubEncode(event.pubkey),
      isMine: event.pubkey === this.nostr.pubkey.value,
      isPrivate,
      name: payload ? payload.name : 'Encrypted store',
      description: payload ? payload.description : '',
      productCount: payload ? payload.products.length : null,
      eventId: event.id,
      createdAt: event.created_at * 1000,
      updatedAt: payload ? payload.updatedAt : now,
      event,
      ...(this.shadowAddresses.has(address) ? { localOnly: true } : {}),
    }
    this.storeMap.set(address, summary)
    this.publishStores()
    if (isPrivate && summary.isMine) void this.tryAutoUnlockOwn(summary)
  }

  /** Load local-only shadow stores (moderation-blocked products) for the current identity. */
  private loadShadowStores(): void {
    const me = this.nostr.pubkey.value
    if (!me) return
    const map = loadShadowStoreMap(me)
    for (const [address, entry] of Object.entries(map)) {
      if (!entry?.event || entry.event.pubkey !== me || entry.event.kind !== KINDS.STORE) continue
      for (const [imageId, img] of Object.entries(entry.images ?? {})) {
        if (img && typeof img.dataUrl === 'string' && img.dataUrl.startsWith('data:image/')) {
          this.imageCache[this.imageKey(me, imageId)] = img.dataUrl
        }
      }
      this.shadowAddresses.add(address)
      try {
        this.indexStore(entry.event)
      } catch {
        /* ignore corrupt shadow event */
      }
    }
  }

  isLocalOnlyStore(address: string): boolean {
    return this.shadowAddresses.has(address) || this.storeMap.get(address)?.localOnly === true
  }

  private saveShadowStore(
    pubkey: string,
    address: string,
    event: Event,
    images: Record<string, { mime: string; dataUrl: string }>,
    isPrivate: boolean,
  ): void {
    const map = loadShadowStoreMap(pubkey)
    map[address] = { event, images, isPrivate, savedAt: Date.now() }
    writeShadowStoreMap(pubkey, map)
    this.shadowAddresses.add(address)
  }

  private removeShadowStore(pubkey: string, address: string): void {
    const map = loadShadowStoreMap(pubkey)
    if (address in map) {
      delete map[address]
      writeShadowStoreMap(pubkey, map)
    }
    this.shadowAddresses.delete(address)
    const existing = this.storeMap.get(address)
    if (existing?.localOnly) {
      const { localOnly: _localOnly, ...rest } = existing
      void _localOnly
      this.storeMap.set(address, rest)
      this.publishStores()
    }
  }

  private indexOrder(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    let payload: StoreOrderPayload
    try {
      payload = parseStoreOrderEvent(event)
    } catch (err) {
      this.nostr.log('warn', 'orders', `Ignored invalid order: ${describeError(err)}`)
      return
    }
    const address = storeOrderAddress(event.pubkey, payload.orderId)
    let versions = this.orderVersions.get(address)
    if (!versions) {
      versions = new Set()
      this.orderVersions.set(address, versions)
    }
    versions.add(event.id)

    if (this.deletedIds.get(event.id) === event.pubkey) return
    const deleted = this.deletedAddresses.get(address)
    if (deleted && deleted.pubkey === event.pubkey && event.created_at <= deleted.createdAt) return

    const existing = this.orderMap.get(address)
    if (existing) {
      if (existing.event.created_at > event.created_at) return
      if (existing.event.created_at === event.created_at && existing.eventId <= event.id) return
    }

    const record: OrderRecord = {
      address,
      orderId: payload.orderId,
      storeId: payload.storeId,
      storePubkey: payload.storePubkey,
      productId: payload.productId,
      status: payload.status,
      buyerName: payload.buyerName,
      buyerPubkey: event.pubkey,
      buyerNpub: nip19.npubEncode(event.pubkey),
      isMine: event.pubkey === this.nostr.pubkey.value,
      eventId: event.id,
      createdAt: payload.createdAt,
      updatedAt: payload.updatedAt,
      event,
    }
    this.orderMap.set(address, record)
    this.publishOrders()
  }

  private removeStoreRuntime(address: string): void {
    this.storeMap.delete(address)
    this.publicPayloads.delete(address)
    delete this.unlocked[address]
    this.unlockedPasswords.delete(address)
  }

  private handleDelete(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    let storesChanged = false
    let ordersChanged = false
    for (const id of tagValues(event, 'e')) {
      this.deletedIds.set(id, event.pubkey)
      for (const [address, store] of [...this.storeMap]) {
        if (store.eventId === id && store.pubkey === event.pubkey) {
          this.removeStoreRuntime(address)
          storesChanged = true
        }
      }
      for (const [address, order] of [...this.orderMap]) {
        if (order.eventId === id && order.buyerPubkey === event.pubkey) {
          this.orderMap.delete(address)
          ordersChanged = true
        }
      }
    }
    for (const raw of tagValues(event, 'a')) {
      const parsed = parseAddress(raw)
      if (!parsed || parsed.pubkey !== event.pubkey) continue
      if (parsed.kind !== KINDS.STORE && parsed.kind !== KINDS.STORE_ORDER) continue
      const prev = this.deletedAddresses.get(raw)
      if (!prev || event.created_at > prev.createdAt) {
        this.deletedAddresses.set(raw, { pubkey: event.pubkey, createdAt: event.created_at })
      }
      if (parsed.kind === KINDS.STORE) {
        const store = this.storeMap.get(raw)
        if (store && store.pubkey === event.pubkey && store.event.created_at <= event.created_at) {
          this.removeStoreRuntime(raw)
          storesChanged = true
        }
      } else {
        const order = this.orderMap.get(raw)
        if (order && order.buyerPubkey === event.pubkey && order.event.created_at <= event.created_at) {
          this.orderMap.delete(raw)
          ordersChanged = true
        }
      }
    }
    if (storesChanged) this.publishStores()
    if (ordersChanged) this.publishOrders()
  }

  private publishStores(): void {
    this.stores.value = [...this.storeMap.values()].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.address.localeCompare(b.address),
    )
  }

  private publishOrders(): void {
    this.orders.value = [...this.orderMap.values()].sort(
      (a, b) => b.event.created_at - a.event.created_at || a.address.localeCompare(b.address),
    )
  }

  private refreshOwnership(): void {
    const me = this.nostr.pubkey.value
    let storesChanged = false
    for (const store of this.storeMap.values()) {
      const mine = store.pubkey === me
      if (store.isMine !== mine) storesChanged = true
      const updated: StoreSummary = { ...store, isMine: mine }
      this.storeMap.set(store.address, updated)
    }
    void storesChanged
    this.publishStores()
    let ordersChanged = false
    for (const order of this.orderMap.values()) {
      const mine = order.buyerPubkey === me
      if (order.isMine !== mine) ordersChanged = true
      this.orderMap.set(order.address, { ...order, isMine: mine })
    }
    void ordersChanged
    this.publishOrders()
    for (const store of this.storeMap.values()) {
      if (store.isPrivate && store.isMine) void this.tryAutoUnlockOwn(store)
    }
    if (me) this.loadShadowStores()
  }

  // -------------------------------------------------------------------------
  // Lookups
  // -------------------------------------------------------------------------

  storeByAddress(address: string): StoreSummary | undefined {
    return this.stores.value.find((s) => s.address === address)
  }

  storeForOrder(order: OrderRecord): StoreSummary | undefined {
    return this.storeByAddress(storeAddress(order.storePubkey, order.storeId))
  }

  /** Decrypted payload for a store (public payload or unlocked private payload), with moderator product edits applied. */
  payloadFor(store: StoreSummary): StorePayload | null {
    const base = this.unlocked[store.address] ?? (store.isPrivate ? null : this.publicPayloads.get(store.address) ?? null)
    if (!base) return null
    let changed = false
    const products = base.products.map((product) => {
      const edits = platformModerationService.productEdits(store.address, product.id)
      if (!Object.keys(edits).length) return product
      changed = true
      return {
        ...product,
        ...(edits.name !== undefined ? { name: edits.name } : {}),
        ...(edits.description !== undefined ? { description: edits.description } : {}),
        ...(edits.category !== undefined ? { category: edits.category } : {}),
        ...(edits.price !== undefined ? { price: edits.price } : {}),
        ...(edits.currency !== undefined ? { currency: edits.currency as FiatCurrency } : {}),
      }
    })
    return changed ? { ...base, products } : base
  }

  ordersForStore(storePubkey: string, storeId: string): OrderRecord[] {
    return this.orders.value.filter((o) => o.storePubkey === storePubkey && o.storeId === storeId)
  }

  /** Cross-store product catalog with search, category filter, recency and optional distance sorting. */
  catalog(
    options: {
      query?: string
      category?: string
      sort?: CatalogSort
      near?: GeoPoint | null
    } = {},
  ): CatalogProduct[] {
    const base = buildCatalogProducts(
      this.stores.value,
      (store) => this.payloadFor(store as StoreSummary),
      (pubkey, imageId) => this.imageFor(pubkey, imageId),
      options.near ?? null,
    )
    const visibleBase = this.visibleCatalogEntries(base)
    const filtered = filterCatalogProducts(visibleBase, { query: options.query, category: options.category })
    return sortCatalogProducts(filtered, options.sort ?? 'recent')
  }

  private visibleCatalogEntries(base: CatalogProduct[]): CatalogProduct[] {
    return base.filter((entry) => {
      const store = this.storeByAddress(entry.storeAddress)
      if (!store) return true
      if (platformModerationService.isContentHidden('store', store.address)) return false
      if (platformModerationService.isProfileContentHidden(store.pubkey)) return false
      if (platformModerationService.storeBanFor(store.address, store.pubkey) && !store.isMine) return false
      if (platformModerationService.isContentHidden('product', platformProductTargetId(store.address, entry.product.id))) return false
      return true
    })
  }

  /** Category counts for the currently searchable catalog (optionally filtered by search query). */
  catalogCategories(query = ''): { category: string; count: number }[] {
    const base = buildCatalogProducts(
      this.stores.value,
      (store) => this.payloadFor(store as StoreSummary),
      (pubkey, imageId) => this.imageFor(pubkey, imageId),
      null,
    )
    return catalogCategories(filterCatalogProducts(this.visibleCatalogEntries(base), { query }))
  }

  /** Deprecated products of a store (filtered out of catalog/listings). */
  deprecatedProducts(store: StoreSummary): StoreProduct[] {
    const payload = this.payloadFor(store)
    if (!payload) return []
    return payload.products.filter((product) => isProductDeprecated(product))
  }

  /** Legacy products created before product schema v2 (candidates for cleanup/deletion). */
  legacyProducts(store: StoreSummary): StoreProduct[] {
    const payload = this.payloadFor(store)
    if (!payload) return []
    return payload.products.filter((product) => isLegacyProduct(product))
  }

  orderForProduct(storePubkey: string, storeId: string, productId: string): OrderRecord | undefined {
    // Only this identity's own cart order matters here — other buyers never lock or reserve a product.
    return this.orders.value.find(
      (o) => o.isMine && o.storePubkey === storePubkey && o.storeId === storeId && o.productId === productId,
    )
  }

  /** Own orders enriched with product/store/payment details for the Cart tab. */
  cartItems(): CartItem[] {
    const me = this.nostr.pubkey.value
    const meta = loadCartMeta(me)
    const out: CartItem[] = []
    for (const order of this.orders.value) {
      if (!order.isMine) continue
      const store = this.storeByAddress(storeAddress(order.storePubkey, order.storeId))
      const payload = store ? this.payloadFor(store) : null
      const product = payload?.products.find((p) => p.id === order.productId) ?? null
      const snap = meta[order.orderId]
      const payment = payload?.payment ?? snap?.payment ?? null
      const imageId = product?.images[0]?.id ?? snap?.imageId
      out.push({
        order,
        store,
        storeName: payload?.name ?? store?.name ?? snap?.storeName ?? 'Store',
        storeNpub: store?.npub ?? nip19.npubEncode(order.storePubkey),
        productId: order.productId,
        productName: product?.name ?? snap?.productName ?? 'Product',
        productDescription: product?.description ?? snap?.productDescription ?? '',
        price: product?.price ?? snap?.price ?? null,
        currency: product?.currency ?? snap?.currency ?? null,
        payment: payment ? { ...payment } : null,
        image: imageId ? this.imageFor(order.storePubkey, imageId) ?? null : null,
        payloadUnlocked: !!payload,
      })
    }
    return out
  }

  // -------------------------------------------------------------------------
  // Images
  // -------------------------------------------------------------------------

  private imageKey(pubkey: string, imageId: string): string {
    return `${pubkey}:${imageId}`
  }

  imageFor(pubkey: string, imageId: string): string | undefined {
    return this.imageCache[this.imageKey(pubkey, imageId)]
  }

  async ensureStoreImages(store: StoreSummary): Promise<void> {
    const payload = this.payloadFor(store)
    if (!payload) return
    const ids = [...new Set(payload.products.flatMap((p) => p.images.map((img) => img.id)))]
    if (!ids.length) return
    const password = store.isPrivate ? this.unlockedPasswords.get(store.address) : undefined
    await this.ensureImages(store.pubkey, ids, { isPrivate: store.isPrivate, password })
  }

  async ensureImages(
    pubkey: string,
    imageIds: string[],
    opts: { isPrivate: boolean; password?: string },
  ): Promise<void> {
    const missing = [...new Set(imageIds)].filter((id) => id && !(this.imageKey(pubkey, id) in this.imageCache))
    if (!missing.length) return
    if (opts.isPrivate && !opts.password) return
    const flightKey = `${pubkey}:${opts.isPrivate ? 'p:' + (opts.password ?? '') : 'o'}:${missing.sort().join(',')}`
    const existing = this.imagesInFlight.get(flightKey)
    if (existing) return existing
    const task = (async () => {
      try {
        const events = await this.nostr.fetchEvents(
          { kinds: [KINDS.STORE_IMAGE], authors: [pubkey], '#d': missing },
          { timeoutMs: 5000 },
        )
        events.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
        for (const ev of events) {
          if (ev.pubkey !== pubkey) continue
          const d = firstTag(ev, 'd')
          if (!d || !missing.includes(d)) continue
          if (this.imageKey(pubkey, d) in this.imageCache) continue
          try {
            const parsed = await parseStoreImageEvent(ev, {
              password: opts.isPrivate ? opts.password : undefined,
            })
            if (parsed.payload.imageId === d) this.imageCache[this.imageKey(pubkey, d)] = parsed.payload.dataUrl
          } catch {
            /* skip invalid/undecryptable image */
          }
        }
      } catch {
        /* ignore fetch failures */
      } finally {
        this.imagesInFlight.delete(flightKey)
      }
    })()
    this.imagesInFlight.set(flightKey, task)
    return task
  }

  // -------------------------------------------------------------------------
  // Private store unlocking
  // -------------------------------------------------------------------------

  async unlockStore(store: StoreSummary, password: string): Promise<StorePayload> {
    if (!password) throw new Error('Enter the store password')
    const current = this.storeMap.get(store.address) ?? store
    const { payload } = await parseStoreEvent(current.event, { password })
    this.unlocked[current.address] = payload
    this.unlockedPasswords.set(current.address, password)
    this.nostr.log('ok', 'stores', `Unlocked store “${payload.name}”`)
    void this.ensureStoreImages(current)
    return payload
  }

  private async tryAutoUnlockOwn(store: StoreSummary): Promise<void> {
    if (!store.isPrivate || !store.isMine) return
    if (this.unlocked[store.address]) return
    if (this.autoTried.has(store.eventId)) return
    this.autoTried.add(store.eventId)
    const draft = loadStoreDraft(store.pubkey)
    if (!draft || !draft.isPrivate || draft.payload.storeId !== store.storeId || !draft.password) return
    try {
      const { payload } = await parseStoreEvent(store.event, { password: draft.password })
      const current = this.storeMap.get(store.address)
      if (!current || current.eventId !== store.eventId) return
      this.unlocked[store.address] = payload
      this.unlockedPasswords.set(store.address, draft.password)
      void this.ensureStoreImages(current)
    } catch {
      /* draft password does not open this published version */
    }
  }

  passwordFor(address: string): string | undefined {
    return this.unlockedPasswords.get(address)
  }

  // -------------------------------------------------------------------------
  // Publishing: stores & images
  // -------------------------------------------------------------------------

  async saveStore(input: SaveStoreInput): Promise<Event> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const hashtag = this.hashtag || normalizeHashtag(this.nostr.hashtag.value)
    const password = input.password ?? ''
    if (input.isPrivate && password.length < 4) {
      throw new Error('Private stores need a password of at least 4 characters')
    }
    const existing = this.storeMap.get(storeAddress(me, storeIdForPubkey(me)))
    const existingPayload = existing ? this.payloadFor(existing) : null
    const nowMs = Date.now()
    const previousProducts = new Map((existingPayload?.products ?? []).map((product) => [product.id, product]))
    const payload = normalizeStorePayload({
      ...input.payload,
      storeId: storeIdForPubkey(me),
      updatedAt: nowMs,
      products: input.payload.products.map((raw) => {
        const prev = previousProducts.get(raw.id)
        const normalized = normalizeStorePayload({ ...input.payload, products: [raw] }).products[0]
        if (!normalized) return raw
        const incomingVersion =
          typeof raw.productVersion === 'number' && Number.isInteger(raw.productVersion) && raw.productVersion >= 1
            ? raw.productVersion
            : prev
              ? productVersionOf(prev)
              : 1
        const contentChanged =
          !!prev &&
          (prev.name !== normalized.name ||
            prev.description !== normalized.description ||
            prev.price !== normalized.price ||
            prev.currency !== normalized.currency ||
            prev.category !== normalized.category ||
            JSON.stringify(prev.categoryIds ?? []) !== JSON.stringify(normalized.categoryIds ?? []) ||
            JSON.stringify(prev.variants ?? []) !== JSON.stringify(normalized.variants ?? []) ||
            prev.availability !== normalized.availability ||
            prev.stock !== normalized.stock ||
            prev.shippingMinor !== normalized.shippingMinor ||
            JSON.stringify(prev.images) !== JSON.stringify(normalized.images))
        const status = normalized.status ?? prev?.status ?? 'active'
        return {
          ...normalized,
          schemaVersion: PRODUCT_SCHEMA_VERSION,
          categoryIds: normalized.categoryIds?.length
            ? normalized.categoryIds
            : prev?.categoryIds?.length
              ? prev.categoryIds
              : productCategoryIds(normalized),
          productVersion: prev && contentChanged ? Math.max(incomingVersion, productVersionOf(prev) + 1) : incomingVersion,
          status,
          ...(status === 'deprecated' ? { deprecatedAt: normalized.deprecatedAt ?? prev?.deprecatedAt ?? nowMs } : {}),
          ...(status === 'active' && prev?.status === 'active' && !prev.deprecatedAt ? {} : {}),
          updatedAt: contentChanged || !prev ? nowMs : normalized.updatedAt ?? prev?.updatedAt ?? normalized.createdAt,
        }
      }),
    })
    if (!payload.products.length) throw new Error('Add at least one product before publishing')

    const address = storeAddress(me, payload.storeId)
    // Server-side (shared client verification) guard for store-scoped publishing bans and profile restrictions.
    platformModerationService.assertStorePublishAllowed(me, address)
    const draft = loadStoreDraft(me)
    const lastCreated = Math.max(
      existing?.event.created_at ?? 0,
      input.lastCreatedAt ?? 0,
      draft?.lastCreatedAt ?? 0,
    )
    const createdAtSec = Math.max(nowSec(), lastCreated + 1)

    const referencedIds = [...new Set(payload.products.flatMap((p) => p.images.map((img) => img.id)))]
    const missing = referencedIds.filter((id) => !input.images[id])
    if (missing.length) throw new Error('Some product images are missing their data — re-upload them')

    const draftImages: StoreDraft['images'] = {}
    for (const id of referencedIds) draftImages[id] = { ...input.images[id] }

    // Moderation: banned terms in a product block publication entirely. The product/store is
    // signed and persisted only in local storage on this device, so the seller sees a normal
    // saved store while nothing reaches Nostr relays, other clients or the catalogue.
    if (scanProductsForBannedWords(payload.products).length > 0) {
      const template = await buildStoreTemplate(payload, {
        isPrivate: input.isPrivate,
        password,
        hashtag,
        createdAt: createdAtSec,
      })
      const localEvent = this.nostr.sign(template)
      this.saveShadowStore(me, address, localEvent, draftImages, input.isPrivate)
      saveStoreDraft(me, {
        payload,
        images: draftImages,
        password: input.isPrivate ? password : '',
        isPrivate: input.isPrivate,
        publishedImageIds: [],
        lastCreatedAt: createdAtSec,
      })
      for (const id of referencedIds) this.imageCache[this.imageKey(me, id)] = input.images[id].dataUrl
      this.indexStore(localEvent)
      if (input.isPrivate) {
        this.unlocked[address] = payload
        this.unlockedPasswords.set(address, password)
        this.autoTried.add(localEvent.id)
      }
      return localEvent
    }

    // 1. Publish product images first (each as its own addressable event).
    await Promise.all(
      referencedIds.map(async (id) => {
        const img = input.images[id]
        const imgPayload: StoreImagePayload = { v: 1, type: 'store-image', imageId: id, mime: img.mime, dataUrl: img.dataUrl }
        const template = await buildStoreImageTemplate(imgPayload, {
          isPrivate: input.isPrivate,
          password,
          hashtag,
          createdAt: createdAtSec,
        })
        const event = this.nostr.sign(template)
        const res = await this.nostr.publishSigned(event, `store image ${id}`)
        if (res.ok === 0) throw new Error('No relay accepted a store image — check Settings → Relays')
      }),
    )

    // 2. Publish the store event.
    const template = await buildStoreTemplate(payload, {
      isPrivate: input.isPrivate,
      password,
      hashtag,
      createdAt: createdAtSec,
    })
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(event, `store “${payload.name}”`)
    if (ok === 0) throw new Error('No relay accepted the store — check Settings → Relays')

    // 3. Delete images that are no longer referenced.
    const removed = input.publishedImageIds.filter((id) => !referencedIds.includes(id))
    if (removed.length) {
      void this.nostr
        .deletePosts(
          {
            addresses: removed.map((id) => storeImageAddress(me, id)),
            kinds: [KINDS.STORE_IMAGE],
            hashtag,
            reason: 'Image removed from store',
          },
          `delete ${removed.length} store image(s)`,
        )
        .catch(() => undefined)
      for (const id of removed) delete this.imageCache[this.imageKey(me, id)]
    }

    // 4. Persist the local draft and cache image data for immediate previews.
    saveStoreDraft(me, {
      payload,
      images: draftImages,
      password: input.isPrivate ? password : '',
      isPrivate: input.isPrivate,
      publishedImageIds: referencedIds,
      lastCreatedAt: createdAtSec,
    })
    for (const id of referencedIds) this.imageCache[this.imageKey(me, id)] = input.images[id].dataUrl
    // A successful real publication supersedes any local-only shadow copy.
    this.removeShadowStore(me, address)

    // 4b. Ask relays to delete superseded store event versions when products were removed,
    // deprecated or replaced by a newer product version (NIP-09, event-id specific so the new event stays).
    const previousEventIds = [...(this.storeVersions.get(address) ?? [])].filter((id) => id !== event.id)
    const removedIds = new Set(
      (existingPayload?.products ?? [])
        .filter((prev) => {
          const next = payload.products.find((product) => product.id === prev.id)
          if (!next) return true
          if (!isProductDeprecated(prev) && isProductDeprecated(next)) return true
          if (productVersionOf(next) > productVersionOf(prev)) return true
          return false
        })
        .map((prev) => prev.id),
    )
    if (previousEventIds.length && removedIds.size) {
      void this.nostr
        .deletePosts(
          {
            eventIds: previousEventIds,
            kinds: [KINDS.STORE],
            hashtag,
            reason: `Superseded/deprecated product versions: ${[...removedIds].join(', ')}`,
          },
          `delete ${previousEventIds.length} superseded store event(s)`,
        )
        .catch(() => undefined)
    }

    // 5. Index optimistically (public payload or unlocked private payload).
    this.autoTried.delete(event.id)
    this.indexStore(event)
    if (input.isPrivate) {
      this.unlocked[address] = payload
      this.unlockedPasswords.set(address, password)
      this.autoTried.add(event.id)
    }
    return event
  }

  /**
   * Remove deprecated (and optionally legacy) products from this identity's
   * store, republish the store and request NIP-09 deletion of the old product
   * event versions on relays. Safe: the seller's store address is fully replaced.
   */
  async pruneDeprecatedProducts(
    store: StoreSummary,
    opts: { includeLegacy?: boolean; productIds?: string[]; reason?: string } = {},
  ): Promise<{ removed: StoreProduct[]; remaining: number }> {
    const me = this.nostr.pubkey.value
    if (!me || store.pubkey !== me) throw new Error('Only the owner can prune this store')
    const payload = this.payloadFor(store) ?? loadStoreDraft(me)?.payload ?? null
    if (!payload) throw new Error('Unlock or load the store before pruning products')
    const idSet = opts.productIds ? new Set(opts.productIds) : null
    const removed = payload.products.filter((product) => {
      if (idSet) return idSet.has(product.id)
      if (isProductDeprecated(product)) return true
      return opts.includeLegacy ? isLegacyProduct(product) : false
    })
    if (!removed.length) return { removed: [], remaining: payload.products.length }
    const removedIds = new Set(removed.map((product) => product.id))
    const keeps = payload.products.filter((product) => !removedIds.has(product.id))
    if (!keeps.length) throw new Error('A store must keep at least one product — delete the whole store instead')
    const draft = loadStoreDraft(me)
    const images: Record<string, { mime: string; dataUrl: string }> = {}
    if (draft) for (const [id, img] of Object.entries(draft.images)) images[id] = { ...img }
    for (const product of keeps) {
      for (const ref of product.images) {
        if (images[ref.id]) continue
        const cached = this.imageFor(me, ref.id)
        if (cached) {
          const match = /^data:([^;,]+);/.exec(cached)
          images[ref.id] = { mime: match?.[1] || 'image/jpeg', dataUrl: cached }
        }
      }
    }
    const publishedImageIds = [...new Set(payload.products.flatMap((product) => product.images.map((img) => img.id)))]
    const nextPayload: StorePayload = {
      ...payload,
      products: keeps,
      updatedAt: Date.now(),
    }
    await this.saveStore({
      payload: nextPayload,
      images,
      isPrivate: store.isPrivate,
      password: store.isPrivate ? this.passwordFor(store.address) ?? draft?.password ?? '' : '',
      publishedImageIds,
      lastCreatedAt: store.event.created_at,
    })
    this.nostr.log(
      'info',
      'stores',
      `Removed ${removed.length} deprecated/legacy product(s) and requested relay deletion of old versions`,
    )
    return { removed, remaining: keeps.length }
  }

  /** Deprecate or restore one product (republishes store with bumped product version). */
  async setProductStatus(
    store: StoreSummary,
    productId: string,
    status: 'active' | 'deprecated',
    opts: { supersededBy?: string } = {},
  ): Promise<Event> {
    const me = this.nostr.pubkey.value
    if (!me || store.pubkey !== me) throw new Error('Only the owner can modify this store')
    const payload = this.payloadFor(store) ?? loadStoreDraft(me)?.payload ?? null
    if (!payload) throw new Error('Unlock or load the store before editing products')
    const products = payload.products.map((product) => {
      if (product.id !== productId) return product
      const now = Date.now()
      return {
        ...product,
        schemaVersion: PRODUCT_SCHEMA_VERSION,
        categoryIds: product.categoryIds?.length ? product.categoryIds : productCategoryIds(product),
        productVersion: productVersionOf(product) + 1,
        status,
        ...(status === 'deprecated'
          ? { deprecatedAt: now, ...(opts.supersededBy ? { supersededBy: opts.supersededBy } : {}) }
          : {}),
        updatedAt: now,
      }
    })
    const draft = loadStoreDraft(me)
    const images: Record<string, { mime: string; dataUrl: string }> = {}
    if (draft) for (const [id, img] of Object.entries(draft.images)) images[id] = { ...img }
    for (const product of products) {
      for (const ref of product.images) {
        if (images[ref.id]) continue
        const cached = this.imageFor(me, ref.id)
        if (cached) {
          const match = /^data:([^;,]+);/.exec(cached)
          images[ref.id] = { mime: match?.[1] || 'image/jpeg', dataUrl: cached }
        }
      }
    }
    return this.saveStore({
      payload: { ...payload, products },
      images,
      isPrivate: store.isPrivate,
      password: store.isPrivate ? this.passwordFor(store.address) ?? draft?.password ?? '' : '',
      publishedImageIds: [...new Set(payload.products.flatMap((product) => product.images.map((img) => img.id)))],
      lastCreatedAt: store.event.created_at,
    })
  }

  async deleteOwnStore(store: StoreSummary): Promise<void> {
    const me = this.nostr.pubkey.value
    if (store.pubkey !== me) throw new Error('Only the owner can delete a store')
    const draft = loadStoreDraft(me)
    const payload = this.payloadFor(store) ?? draft?.payload ?? null
    const ids = [...(this.storeVersions.get(store.address) ?? new Set([store.eventId]))]
    if (!ids.includes(store.eventId)) ids.push(store.eventId)
    const imageIds = new Set<string>(draft?.publishedImageIds ?? [])
    if (payload) for (const p of payload.products) for (const img of p.images) imageIds.add(img.id)
    const addresses = [store.address, ...[...imageIds].map((id) => storeImageAddress(me, id))]
    await this.nostr.deletePosts(
      { eventIds: ids, addresses, kinds: [KINDS.STORE, KINDS.STORE_IMAGE], hashtag: this.hashtag, reason: 'Store deleted' },
      `delete store ${store.storeId}`,
    )
    clearStoreDraft(me)
    this.removeShadowStore(me, store.address)
    for (const id of imageIds) delete this.imageCache[this.imageKey(me, id)]
    this.removeStoreRuntime(store.address)
    this.publishStores()
    this.nostr.log('info', 'stores', `Deleted store “${store.name}” and ${imageIds.size} image(s)`)
  }

  // -------------------------------------------------------------------------
  // Orders / locks
  // -------------------------------------------------------------------------

  async lockProduct(store: StoreSummary, product: StoreProduct, buyerName: string): Promise<OrderRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    if (store.pubkey === me) throw new Error('You cannot lock a product from your own store')
    const existing = this.orderForProduct(store.pubkey, store.storeId, product.id)
    if (existing) throw new Error('You already have this product in your cart')
    const now = Date.now()
    const orderId = `ord-${Math.random().toString(16).slice(2, 8)}${now.toString(16).slice(-3)}`
    const payload: StoreOrderPayload = {
      v: 1,
      type: 'store-order',
      orderId,
      storeId: store.storeId,
      storePubkey: store.pubkey,
      productId: product.id,
      status: 'locked',
      buyerName: (buyerName || '').trim().slice(0, 32) || 'Buyer',
      createdAt: now,
      updatedAt: now,
    }
    const template = buildStoreOrderTemplate(payload, { hashtag: this.hashtag })
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(event, `cart ${product.name.slice(0, 24)}`)
    if (ok === 0) throw new Error('No relay accepted the cart order — check Settings → Relays')
    const storePayload = this.payloadFor(store)
    saveCartMeta(me, orderId, {
      productName: product.name,
      productDescription: product.description,
      price: product.price,
      currency: product.currency,
      storeName: storePayload?.name ?? store.name,
      payment: storePayload?.payment
        ? { ...storePayload.payment }
        : { method: 'lnurl', value: '' },
      imageId: product.images[0]?.id,
    })
    this.indexOrder(event)
    return this.orderMap.get(storeOrderAddress(me, orderId)) ?? {
      address: storeOrderAddress(me, orderId),
      orderId,
      storeId: payload.storeId,
      storePubkey: payload.storePubkey,
      productId: payload.productId,
      status: payload.status,
      buyerName: payload.buyerName,
      buyerPubkey: me,
      buyerNpub: nip19.npubEncode(me),
      isMine: true,
      eventId: event.id,
      createdAt: payload.createdAt,
      updatedAt: payload.updatedAt,
      event,
    }
  }

  async setOrderStatus(order: OrderRecord, status: OrderStatus): Promise<OrderRecord> {
    const me = this.nostr.pubkey.value
    if (order.buyerPubkey !== me) throw new Error('Only the buyer can update this order')
    const current = this.orderMap.get(order.address) ?? order
    if (current.status === status) return current
    const previousEvent = current.event
    const payload: StoreOrderPayload = {
      v: 1,
      type: 'store-order',
      orderId: current.orderId,
      storeId: current.storeId,
      storePubkey: current.storePubkey,
      productId: current.productId,
      status,
      buyerName: current.buyerName,
      createdAt: current.createdAt,
      updatedAt: Date.now(),
    }
    const template = buildStoreOrderTemplate(payload, {
      hashtag: this.hashtag,
      createdAt: Math.max(nowSec(), previousEvent.created_at + 1),
    })
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(event, `order ${current.orderId} → ${status}`)
    if (ok === 0) throw new Error('No relay accepted the order update — check Settings → Relays')
    this.indexOrder(event)
    return this.orderMap.get(current.address) ?? current
  }

  async removeOrder(order: OrderRecord): Promise<void> {
    const me = this.nostr.pubkey.value
    if (order.buyerPubkey !== me) throw new Error('Only the buyer can remove this order')
    const versions = new Set(this.orderVersions.get(order.address) ?? [])
    versions.add(order.eventId)
    const current = this.orderMap.get(order.address)
    if (current) versions.add(current.eventId)
    await this.nostr.deletePosts(
      {
        eventIds: [...versions],
        addresses: [order.address],
        kinds: [KINDS.STORE_ORDER],
        hashtag: this.hashtag,
        reason: order.status === 'paid' ? 'Order completed / removed from cart' : 'Lock cancelled',
      },
      `delete order ${order.orderId}`,
    )
    this.orderMap.delete(order.address)
    removeCartMeta(me, order.orderId)
    this.publishOrders()
  }
}

export const storeService = new StoreService(defaultNostr)
