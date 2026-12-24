/**
 * Persistent shopping cart service.
 *
 * - Persists locally per Nostr identity (survives reloads, restarts and tabs).
 * - Optionally synchronises across devices via a NIP-78 kind-30078 app-data
 *   event whose content is NIP-04 encrypted to the user's own public key.
 *   Relays only ever see ciphertext; cart contents are never public.
 */
import { ref, watch } from 'vue'
import type { Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { CLIENT_TAG, KINDS, normalizeHashtag, nowSec } from './protocol'
import {
  CART_MAX_QUANTITY,
  buildCartItem,
  cartLineId,
  computeCartTotals,
  mergeCartStates,
  normalizeCartState,
  normalizeQuantity,
  validateCartAgainstLive,
  type AddToCartInput,
  type CartItem,
  type CartState,
  type CartTotals,
  type CartValidationResult,
} from './cart'
import type { StorePayload } from './storeProtocol'

const CART_SYNC_D_TAG = 'nostr-hall-cart-v2'
const CART_SYNC_MARKER = 'nostr-hall-cart-sync'

export function cartStorageKey(pubkey: string): string {
  return `nw.v1.cart.v2.${pubkey || 'guest'}`
}

function storageGet(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function storageSet(key: string, value: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export interface CartSyncPayload {
  v: 1
  type: 'cart-sync'
  cart: CartState
  updatedAt: number
}

export function normalizeCartSyncPayload(input: unknown): CartSyncPayload {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid cart sync payload')
  const rec = input as Record<string, unknown>
  if (rec.v !== 1 || rec.type !== 'cart-sync') throw new Error('Not a v1 cart-sync payload')
  const cart = normalizeCartState(rec.cart)
  return {
    v: 1,
    type: 'cart-sync',
    cart,
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : cart.updatedAt,
  }
}

export class CartService {
  readonly items = ref<CartItem[]>([])
  readonly updatedAt = ref(0)
  readonly syncing = ref(false)
  readonly syncEnabled = ref(true)
  readonly lastSyncAt = ref(0)
  readonly syncError = ref('')

  private readonly nostr: NostrService
  private loadedFor = ''
  private stopIdentityWatch: (() => void) | null = null
  private syncTimer: ReturnType<typeof setTimeout> | null = null
  private unsub: (() => void) | null = null
  private started = false

  constructor(nostr: NostrService) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.load()
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', this.onStorage)
    }
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.load()
        this.resubscribeSync()
      },
    )
    this.resubscribeSync()
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopIdentityWatch?.()
    if (typeof window !== 'undefined') window.removeEventListener('storage', this.onStorage)
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = null
  }

  private onStorage = (event: StorageEvent): void => {
    const me = this.nostr.pubkey.value
    if (event.key !== cartStorageKey(me)) return
    this.load()
  }

  private currentKey(): string {
    return this.nostr.pubkey.value || 'guest'
  }

  load(): void {
    this.loadedFor = this.currentKey()
    const raw = storageGet(cartStorageKey(this.loadedFor))
    if (!raw) {
      this.items.value = []
      this.updatedAt.value = 0
      return
    }
    try {
      const state = normalizeCartState(JSON.parse(raw))
      this.items.value = state.items
      this.updatedAt.value = state.updatedAt
    } catch {
      this.items.value = []
      this.updatedAt.value = 0
    }
  }

  private state(): CartState {
    return { v: 2, items: this.items.value.map((item) => ({ ...item })), updatedAt: this.updatedAt.value }
  }

  private persist(touch = true): void {
    if (this.loadedFor !== this.currentKey()) this.load()
    if (touch) this.updatedAt.value = Date.now()
    storageSet(cartStorageKey(this.loadedFor), JSON.stringify(this.state()))
    this.scheduleSync()
  }

  private replaceState(next: CartState): void {
    this.items.value = next.items
    this.updatedAt.value = next.updatedAt
  }

  /** Add a product (or increment quantity if the same line already exists). */
  addProduct(input: AddToCartInput): CartItem {
    const item = buildCartItem(input)
    const existing = this.items.value.find((entry) => entry.id === item.id)
    if (existing) {
      const nextQty = existing.quantity + item.quantity
      if (nextQty > CART_MAX_QUANTITY) {
        throw new Error(`Quantity cannot exceed ${CART_MAX_QUANTITY}`)
      }
      if (typeof existing.stock === 'number' && nextQty > existing.stock) {
        throw new Error(`Only ${existing.stock} unit${existing.stock === 1 ? '' : 's'} available`)
      }
      if (!this.setQuantity(existing.id, nextQty)) {
        throw new Error('Could not update cart quantity')
      }
      return this.items.value.find((entry) => entry.id === item.id) as CartItem
    }
    this.items.value = [...this.items.value, item]
    this.persist()
    return item
  }

  setQuantity(itemId: string, quantityInput: unknown): boolean {
    const quantity = normalizeQuantity(quantityInput)
    if (quantity === null) {
      if (typeof quantityInput === 'number' && quantityInput <= 0) {
        this.removeItem(itemId)
        return true
      }
      throw new Error(`Quantity must be a whole number between 1 and ${CART_MAX_QUANTITY}`)
    }
    const existing = this.items.value.find((entry) => entry.id === itemId)
    if (!existing) return false
    if (typeof existing.stock === 'number' && quantity > existing.stock) {
      throw new Error(`Only ${existing.stock} unit${existing.stock === 1 ? '' : 's'} available`)
    }
    this.items.value = this.items.value.map((entry) =>
      entry.id === itemId ? { ...entry, quantity, updatedAt: Date.now() } : entry,
    )
    this.persist()
    return true
  }

  removeItem(itemId: string): boolean {
    const before = this.items.value.length
    this.items.value = this.items.value.filter((entry) => entry.id !== itemId)
    if (this.items.value.length === before) return false
    this.persist()
    return true
  }

  clear(): void {
    if (!this.items.value.length) return
    this.items.value = []
    this.persist()
  }

  /** Replace a stale line with current product price/availability after user acceptance. */
  refreshItemFromProduct(itemId: string, product: AddToCartInput['product'], variantId?: string): boolean {
    const existing = this.items.value.find((entry) => entry.id === itemId)
    if (!existing) return false
    const rebuilt = buildCartItem({
      storeAddress: existing.storeAddress,
      storeId: existing.storeId,
      storePubkey: existing.storePubkey,
      storeName: existing.storeName,
      storeNpub: existing.storeNpub,
      product,
      quantity: existing.quantity,
      ...(variantId ?? existing.variantId ? { variantId: variantId ?? existing.variantId } : {}),
    })
    this.items.value = this.items.value.map((entry) =>
      entry.id === itemId
        ? { ...rebuilt, addedAt: existing.addedAt, updatedAt: Date.now() }
        : entry,
    )
    this.persist()
    return true
  }

  totals(): CartTotals {
    return computeCartTotals(this.items.value)
  }

  itemCount(): number {
    return this.items.value.reduce((sum, item) => sum + item.quantity, 0)
  }

  lineCount(): number {
    return this.items.value.length
  }

  /** Validate quantities/prices/availability against live store payloads before checkout. */
  validate(lookup: (item: CartItem) => { product: AddToCartInput['product'] | null; storeLocked?: boolean }): CartValidationResult {
    return validateCartAgainstLive(this.items.value, lookup)
  }

  // -------------------------------------------------------------------------
  // Encrypted Nostr synchronisation (NIP-78 kind 30078, self-encrypted)
  // -------------------------------------------------------------------------

  private resubscribeSync(): void {
    this.unsub?.()
    this.unsub = null
    if (!this.started || !this.syncEnabled.value) return
    const me = this.nostr.pubkey.value
    if (!me) return
    const hashtag = this.nostr.hashtag.value
    if (typeof this.nostr.subscribe !== 'function') return
    this.unsub = this.nostr.subscribe(
      [{ kinds: [KINDS.APP_DATA], authors: [me], '#d': [CART_SYNC_D_TAG], '#t': [normalizeHashtag(hashtag)] }],
      {
        onevent: (event) => this.onSyncEvent(event),
      },
    )
  }

  private onSyncEvent(event: Event): void {
    const me = this.nostr.pubkey.value
    if (!me || event.pubkey !== me || event.kind !== KINDS.APP_DATA) return
    if (event.tags.some((t) => t[0] === 't' && t[1] === CART_SYNC_MARKER) === false) return
    const d = event.tags.find((t) => t[0] === 'd')?.[1]
    if (d !== CART_SYNC_D_TAG) return
    try {
      const plaintext = this.nostr.decryptDm(me, event.content)
      const payload = normalizeCartSyncPayload(JSON.parse(plaintext))
      this.applyRemote(payload)
    } catch (err) {
      this.syncError.value = `Ignored undecryptable cart sync: ${(err as Error)?.message ?? String(err)}`
    }
  }

  private applyRemote(payload: CartSyncPayload): void {
    const local = this.state()
    if (payload.cart.updatedAt <= local.updatedAt) return
    const merged = mergeCartStates({ ...local, updatedAt: local.updatedAt }, payload.cart)
    // Preserve remote changes; bump local timestamp only if remote was newer.
    merged.updatedAt = Math.max(merged.updatedAt, payload.updatedAt)
    this.replaceState(merged)
    storageSet(cartStorageKey(this.loadedFor), JSON.stringify(this.state()))
    this.lastSyncAt.value = Date.now()
  }

  private scheduleSync(): void {
    if (!this.started || !this.syncEnabled.value) return
    const me = this.nostr.pubkey.value
    if (!me) return
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null
      void this.syncNow().catch(() => undefined)
    }, 1200)
  }

  buildSyncTemplate(): { kind: number; created_at: number; tags: string[][]; content: string } {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const payload: CartSyncPayload = {
      v: 1,
      type: 'cart-sync',
      cart: this.state(),
      updatedAt: this.updatedAt.value,
    }
    // NIP-04 encrypted to self: only this identity can decrypt it.
    const ciphertext = this.nostr.encryptDm(me, JSON.stringify(payload))
    return {
      kind: KINDS.APP_DATA,
      created_at: nowSec(),
      tags: [
        ['d', CART_SYNC_D_TAG],
        ['t', normalizeHashtag(this.nostr.hashtag.value)],
        ['t', CART_SYNC_MARKER],
        ['client', CLIENT_TAG],
      ],
      content: ciphertext,
    }
  }

  /** Publish the encrypted cart snapshot to relays (no cart contents leak). */
  async syncNow(): Promise<boolean> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    this.syncing.value = true
    this.syncError.value = ''
    try {
      const template = this.buildSyncTemplate()
      const event = this.nostr.sign(template)
      const res = await this.nostr.publishSigned(event, 'encrypted cart sync')
      if (res.ok === 0) throw new Error('No relay accepted the encrypted cart sync')
      this.lastSyncAt.value = Date.now()
      return true
    } catch (err) {
      this.syncError.value = (err as Error)?.message ?? String(err)
      throw err
    } finally {
      this.syncing.value = false
    }
  }

  /** Fetch the latest encrypted cart snapshot from relays and merge it locally. */
  async loadRemote(): Promise<boolean> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const events = await this.nostr.fetchEvents(
      {
        kinds: [KINDS.APP_DATA],
        authors: [me],
        '#d': [CART_SYNC_D_TAG],
        '#t': [normalizeHashtag(this.nostr.hashtag.value)],
      },
      { timeoutMs: 5000 },
    )
    events.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
    for (const event of events) {
      try {
        const payload = normalizeCartSyncPayload(JSON.parse(this.nostr.decryptDm(me, event.content)))
        this.applyRemote(payload)
        return true
      } catch {
        /* skip invalid snapshot */
      }
    }
    return false
  }

  /** Build a lookup helper for validating cart lines against storeService. */
  static lookupFromStores(
    payloadByAddress: (address: string) => { payload: StorePayload | null; locked?: boolean },
  ): (item: CartItem) => { product: AddToCartInput['product'] | null; storeLocked?: boolean } {
    return (item) => {
      const store = payloadByAddress(item.storeAddress)
      if (!store.payload) return { product: null, storeLocked: !!store.locked }
      const product = store.payload.products.find((entry) => entry.id === item.productId) ?? null
      return { product }
    }
  }
}

export const cartService = new CartService(defaultNostr)
export { cartLineId }
