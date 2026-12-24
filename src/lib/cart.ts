/**
 * Shopping cart domain logic (pure, integer-safe financial calculations).
 *
 * Money is represented in integer minor units (cents for fiat) and integer
 * satoshis; no floating-point arithmetic is used for subtotals or totals.
 */
import { fiatToMinor, isFiatCurrency, satsFromMinor, type FiatCurrency } from './fx'
import {
  isProductDeprecated,
  isProductListed,
  productCategoryIds,
  type ProductAvailability,
  type ProductVariant,
  type StoreProduct,
} from './storeProtocol'

export const CART_MAX_QUANTITY = 999
export const CART_SCHEMA_VERSION = 2

export interface CartItem {
  /** Stable line key: store + product + variant. */
  id: string
  storeAddress: string
  storeId: string
  storePubkey: string
  storeName: string
  storeNpub: string
  productId: string
  productName: string
  productDescription: string
  category: string
  categoryIds: string[]
  imageId?: string
  /** Unit price in integer minor units (base price + variant delta). */
  unitPriceMinor: number
  currency: FiatCurrency
  quantity: number
  variantId?: string
  variantName?: string
  availability?: ProductAvailability
  stock?: number
  /** Product version at the time the item was added to the cart. */
  productVersion?: number
  /** Flat shipping per seller order in integer minor units. */
  shippingMinor: number
  addedAt: number
  updatedAt: number
}

export interface CartState {
  v: typeof CART_SCHEMA_VERSION
  items: CartItem[]
  updatedAt: number
}

export function emptyCartState(): CartState {
  return { v: CART_SCHEMA_VERSION, items: [], updatedAt: 0 }
}

export interface AddToCartInput {
  storeAddress: string
  storeId: string
  storePubkey: string
  storeName: string
  storeNpub: string
  product: StoreProduct
  quantity?: number
  variantId?: string
  now?: number
}

export function findVariant(product: StoreProduct, variantId?: string): ProductVariant | null {
  if (!variantId) return null
  return product.variants?.find((variant) => variant.id === variantId) ?? null
}

export function productUnitPriceMinor(product: StoreProduct, variant?: ProductVariant | null): number {
  const base = fiatToMinor(product.price)
  const delta = typeof variant?.priceDeltaMinor === 'number' && Number.isInteger(variant.priceDeltaMinor) ? variant.priceDeltaMinor : 0
  return base + delta
}

export function cartLineId(storeAddress: string, productId: string, variantId?: string): string {
  return `${storeAddress}:${productId}:${variantId ?? ''}`
}

export function normalizeQuantity(input: unknown, fallback = 1): number | null {
  const value = typeof input === 'number' ? input : typeof input === 'string' && input.trim() ? Number(input) : NaN
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null
  if (value < 1 || value > CART_MAX_QUANTITY) return null
  void fallback
  return value
}

export function isProductAvailable(product: Pick<StoreProduct, 'availability' | 'stock' | 'variants'>, variantId?: string): boolean {
  const variant = 'variants' in product ? product.variants?.find((item) => item.id === variantId) : undefined
  const availability = variant?.availability ?? product.availability
  if (availability === 'out_of_stock') return false
  const stock = variant?.stock ?? product.stock
  if (typeof stock === 'number' && stock <= 0) return false
  return true
}

export function availableStock(product: Pick<StoreProduct, 'stock' | 'variants'>, variantId?: string): number | undefined {
  const variant = product.variants?.find((item) => item.id === variantId)
  const stock = variant?.stock ?? product.stock
  return typeof stock === 'number' ? stock : undefined
}

export function buildCartItem(input: AddToCartInput): CartItem {
  const product = input.product
  const variant = findVariant(product, input.variantId) ?? null
  if (input.variantId && !variant) throw new Error('Selected product variant does not exist')
  const quantity = normalizeQuantity(input.quantity ?? 1)
  if (quantity === null) throw new Error(`Quantity must be a whole number between 1 and ${CART_MAX_QUANTITY}`)
  if (isProductDeprecated(product) || !isProductListed(product)) throw new Error('This product has been deprecated and is unavailable')
  if (!isProductAvailable(product, variant?.id)) throw new Error('This product is not available')
  const stock = availableStock(product, variant?.id)
  if (stock !== undefined && quantity > stock) {
    throw new Error(`Only ${stock} unit${stock === 1 ? '' : 's'} available`)
  }
  const unitPriceMinor = productUnitPriceMinor(product, variant)
  if (!Number.isSafeInteger(unitPriceMinor) || unitPriceMinor <= 0) {
    throw new Error('Product price is invalid')
  }
  const now = input.now ?? Date.now()
  return {
    id: cartLineId(input.storeAddress, product.id, variant?.id),
    storeAddress: input.storeAddress,
    storeId: input.storeId,
    storePubkey: input.storePubkey,
    storeName: input.storeName,
    storeNpub: input.storeNpub,
    productId: product.id,
    productName: product.name,
    productDescription: product.description,
    category: product.category,
    categoryIds: productCategoryIds(product),
    ...(product.images[0] ? { imageId: product.images[0].id } : {}),
    unitPriceMinor,
    currency: product.currency,
    quantity,
    ...(variant ? { variantId: variant.id, variantName: variant.name } : {}),
    ...(variant?.availability ?? product.availability
      ? { availability: variant?.availability ?? product.availability }
      : {}),
    ...(stock !== undefined ? { stock } : {}),
    productVersion:
      typeof product.productVersion === 'number' && Number.isInteger(product.productVersion) && product.productVersion >= 1
        ? product.productVersion
        : 1,
    shippingMinor: Number.isInteger(product.shippingMinor) && (product.shippingMinor ?? 0) >= 0 ? product.shippingMinor ?? 0 : 0,
    addedAt: now,
    updatedAt: now,
  }
}

export function normalizeCartItem(raw: unknown): CartItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const reqString = (key: string, max = 200): string | null => {
    const value = rec[key]
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null
  }
  const storeAddress = reqString('storeAddress')
  const storeId = reqString('storeId', 80)
  const storePubkey = reqString('storePubkey', 64)
  const storeName = reqString('storeName', 100) ?? 'Store'
  const storeNpub = reqString('storeNpub', 100) ?? ''
  const productId = reqString('productId', 80)
  const productName = reqString('productName', 120)
  if (!storeAddress || !storeId || !storePubkey || !productId || !productName) return null
  if (!/^[0-9a-f]{64}$/i.test(storePubkey)) return null
  const currency = isFiatCurrency(rec.currency) ? rec.currency : null
  if (!currency) return null
  const unitPriceMinor = rec.unitPriceMinor
  if (typeof unitPriceMinor !== 'number' || !Number.isSafeInteger(unitPriceMinor) || unitPriceMinor <= 0) return null
  const quantity = normalizeQuantity(rec.quantity)
  if (quantity === null) return null
  const shippingMinor =
    typeof rec.shippingMinor === 'number' && Number.isSafeInteger(rec.shippingMinor) && rec.shippingMinor >= 0
      ? rec.shippingMinor
      : 0
  const stock =
    typeof rec.stock === 'number' && Number.isInteger(rec.stock) && rec.stock >= 0 ? rec.stock : undefined
  const now = Date.now()
  const categoryIds = Array.isArray(rec.categoryIds)
    ? rec.categoryIds.filter((id): id is string => typeof id === 'string' && !!id).slice(0, 8)
    : []
  return {
    id: cartLineId(storeAddress, productId, typeof rec.variantId === 'string' ? rec.variantId : undefined),
    storeAddress,
    storeId,
    storePubkey: storePubkey.toLowerCase(),
    storeName,
    storeNpub,
    productId,
    productName,
    productDescription: typeof rec.productDescription === 'string' ? rec.productDescription.slice(0, 600) : '',
    category: typeof rec.category === 'string' ? rec.category.slice(0, 80) : 'Other',
    categoryIds: categoryIds.length ? categoryIds : ['other'],
    ...(typeof rec.imageId === 'string' && rec.imageId ? { imageId: rec.imageId.slice(0, 80) } : {}),
    unitPriceMinor,
    currency,
    quantity,
    ...(typeof rec.variantId === 'string' && rec.variantId
      ? { variantId: rec.variantId.slice(0, 64) }
      : {}),
    ...(typeof rec.variantName === 'string' && rec.variantName
      ? { variantName: rec.variantName.slice(0, 80) }
      : {}),
    ...(typeof rec.availability === 'string' ? { availability: rec.availability as ProductAvailability } : {}),
    ...(stock !== undefined ? { stock } : {}),
    ...(typeof rec.productVersion === 'number' && Number.isInteger(rec.productVersion) && rec.productVersion >= 1
      ? { productVersion: rec.productVersion }
      : {}),
    shippingMinor,
    addedAt: typeof rec.addedAt === 'number' && Number.isFinite(rec.addedAt) && rec.addedAt > 0 ? rec.addedAt : now,
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0 ? rec.updatedAt : now,
  }
}

export function normalizeCartState(input: unknown): CartState {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return emptyCartState()
  const rec = input as Record<string, unknown>
  const items: CartItem[] = []
  if (Array.isArray(rec.items)) {
    for (const raw of rec.items) {
      const item = normalizeCartItem(raw)
      if (!item) continue
      const existing = items.find((entry) => entry.id === item.id)
      if (existing) {
        existing.quantity = Math.min(CART_MAX_QUANTITY, existing.quantity + item.quantity)
      } else if (items.length < 200) {
        items.push(item)
      }
    }
  }
  return {
    v: CART_SCHEMA_VERSION,
    items,
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0,
  }
}

/** Merge two carts (for cross-device sync): newest item version wins, quantities combine per line. */
export function mergeCartStates(local: CartState, remote: CartState): CartState {
  const byId = new Map<string, CartItem>()
  for (const item of local.items) byId.set(item.id, { ...item })
  for (const item of remote.items) {
    const existing = byId.get(item.id)
    if (!existing) byId.set(item.id, { ...item })
    else if (item.updatedAt > existing.updatedAt) byId.set(item.id, { ...item, addedAt: Math.min(existing.addedAt, item.addedAt) })
  }
  return {
    v: CART_SCHEMA_VERSION,
    items: [...byId.values()],
    updatedAt: Math.max(local.updatedAt, remote.updatedAt),
  }
}

// ---------------------------------------------------------------------------
// Totals / grouping
// ---------------------------------------------------------------------------

export interface CartLineTotals {
  item: CartItem
  /** unitPriceMinor * quantity */
  subtotalMinor: number
  /** Subtotal converted to integer satoshis using the current rate table. */
  subtotalSats: number
}

export interface SellerCartGroup {
  sellerKey: string
  storeId: string
  storePubkey: string
  storeAddress: string
  storeName: string
  storeNpub: string
  items: CartLineTotals[]
  itemCount: number
  subtotalMinorByCurrency: Record<string, number>
  shippingMinorByCurrency: Record<string, number>
  totalMinorByCurrency: Record<string, number>
  totalSats: number
}

export interface CartTotals {
  lineCount: number
  itemCount: number
  lines: CartLineTotals[]
  sellers: SellerCartGroup[]
  subtotalMinorByCurrency: Record<string, number>
  shippingMinorByCurrency: Record<string, number>
  totalMinorByCurrency: Record<string, number>
  totalSats: number
}

function addMinor(map: Record<string, number>, currency: string, minor: number): void {
  map[currency] = (map[currency] ?? 0) + minor
}

export function computeCartTotals(items: CartItem[]): CartTotals {
  const lines: CartLineTotals[] = items.map((item) => {
    const subtotalMinor = item.unitPriceMinor * item.quantity
    if (!Number.isSafeInteger(subtotalMinor)) throw new Error('Cart subtotal overflow')
    return { item, subtotalMinor, subtotalSats: satsFromMinor(subtotalMinor, item.currency) }
  })
  const groups = new Map<string, SellerCartGroup>()
  for (const line of lines) {
    const item = line.item
    const key = `${item.storePubkey}:${item.storeId}`
    let group = groups.get(key)
    if (!group) {
      group = {
        sellerKey: key,
        storeId: item.storeId,
        storePubkey: item.storePubkey,
        storeAddress: item.storeAddress,
        storeName: item.storeName,
        storeNpub: item.storeNpub,
        items: [],
        itemCount: 0,
        subtotalMinorByCurrency: {},
        shippingMinorByCurrency: {},
        totalMinorByCurrency: {},
        totalSats: 0,
      }
      groups.set(key, group)
    }
    group.items.push(line)
    group.itemCount += item.quantity
    addMinor(group.subtotalMinorByCurrency, item.currency, line.subtotalMinor)
    // Flat shipping is charged once per seller order in the currency of the highest shipping item.
    const shipping = item.shippingMinor
    if (shipping > 0) {
      const current = group.shippingMinorByCurrency[item.currency] ?? 0
      if (shipping > current) group.shippingMinorByCurrency[item.currency] = shipping
    }
  }
  const sellers = [...groups.values()]
  const subtotalMinorByCurrency: Record<string, number> = {}
  const shippingMinorByCurrency: Record<string, number> = {}
  const totalMinorByCurrency: Record<string, number> = {}
  let totalSats = 0
  for (const group of sellers) {
    let groupSats = 0
    for (const line of group.items) groupSats += line.subtotalSats
    for (const [currency, minor] of Object.entries(group.subtotalMinorByCurrency)) {
      addMinor(subtotalMinorByCurrency, currency, minor)
      addMinor(group.totalMinorByCurrency, currency, minor)
    }
    for (const [currency, minor] of Object.entries(group.shippingMinorByCurrency)) {
      addMinor(shippingMinorByCurrency, currency, minor)
      addMinor(group.totalMinorByCurrency, currency, minor)
      groupSats += satsFromMinor(minor, currency as FiatCurrency)
    }
    group.totalSats = groupSats
    totalSats += groupSats
  }
  for (const [currency, minor] of Object.entries(subtotalMinorByCurrency)) addMinor(totalMinorByCurrency, currency, minor)
  for (const [currency, minor] of Object.entries(shippingMinorByCurrency)) addMinor(totalMinorByCurrency, currency, minor)
  return {
    lineCount: lines.length,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    lines,
    sellers,
    subtotalMinorByCurrency,
    shippingMinorByCurrency,
    totalMinorByCurrency,
    totalSats,
  }
}

// ---------------------------------------------------------------------------
// Validation against live catalog prices / availability
// ---------------------------------------------------------------------------

export interface CartValidationIssue {
  itemId: string
  code:
    | 'product_missing'
    | 'product_deprecated'
    | 'store_locked'
    | 'price_changed'
    | 'currency_changed'
    | 'out_of_stock'
    | 'insufficient_stock'
    | 'variant_missing'
  message: string
  expected?: string | number
  actual?: string | number
}

export interface CartValidationResult {
  valid: boolean
  issues: CartValidationIssue[]
  /** Resolved live items with refreshed names/prices/availability. */
  resolved: { item: CartItem; product: StoreProduct | null; currentUnitPriceMinor: number | null }[]
}

export function validateCartAgainstLive(
  items: CartItem[],
  lookup: (item: CartItem) => { product: StoreProduct | null; storeLocked?: boolean },
): CartValidationResult {
  const issues: CartValidationIssue[] = []
  const resolved: CartValidationResult['resolved'] = []
  for (const item of items) {
    const found = lookup(item)
    const product = found.product
    if (!product) {
      issues.push({
        itemId: item.id,
        code: found.storeLocked ? 'store_locked' : 'product_missing',
        message: found.storeLocked
          ? `Unlock the private store “${item.storeName}” to validate this item`
          : `“${item.productName}” is no longer available`,
      })
      resolved.push({ item, product: null, currentUnitPriceMinor: null })
      continue
    }
    if (isProductDeprecated(product) || !isProductListed(product)) {
      issues.push({
        itemId: item.id,
        code: 'product_deprecated',
        message: `“${item.productName}” has been deprecated by the seller and is no longer available`,
      })
      resolved.push({ item, product: null, currentUnitPriceMinor: null })
      continue
    }
    const variant = findVariant(product, item.variantId)
    if (item.variantId && !variant) {
      issues.push({ itemId: item.id, code: 'variant_missing', message: `Variant for “${item.productName}” is no longer available` })
    }
    const currentUnitPriceMinor = productUnitPriceMinor(product, variant)
    if (currentUnitPriceMinor !== item.unitPriceMinor) {
      issues.push({
        itemId: item.id,
        code: 'price_changed',
        message: `Price of “${item.productName}” changed from ${(item.unitPriceMinor / 100).toFixed(2)} to ${(currentUnitPriceMinor / 100).toFixed(2)} ${product.currency}`,
        expected: item.unitPriceMinor,
        actual: currentUnitPriceMinor,
      })
    }
    if (product.currency !== item.currency) {
      issues.push({
        itemId: item.id,
        code: 'currency_changed',
        message: `Currency of “${item.productName}” changed from ${item.currency} to ${product.currency}`,
        expected: item.currency,
        actual: product.currency,
      })
    }
    if (!isProductAvailable(product, variant?.id)) {
      issues.push({ itemId: item.id, code: 'out_of_stock', message: `“${item.productName}” is out of stock` })
    }
    const stock = availableStock(product, variant?.id)
    if (stock !== undefined && item.quantity > stock) {
      issues.push({
        itemId: item.id,
        code: 'insufficient_stock',
        message: `Only ${stock} unit${stock === 1 ? '' : 's'} of “${item.productName}” available`,
        expected: item.quantity,
        actual: stock,
      })
    }
    resolved.push({ item, product, currentUnitPriceMinor })
  }
  return { valid: issues.length === 0, issues, resolved }
}
