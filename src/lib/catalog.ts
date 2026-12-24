/**
 * Cross-store product catalog helpers: categories, search, recent sorting and
 * distance sorting when stores publish a GPS location.
 */
import { haversineKm, type GeoPoint } from './geo'
import {
  isProductDeprecated,
  isProductListed,
  productCategoryIds,
  productVersionOf,
  type StorePayload,
  type StoreProduct,
} from './storeProtocol'
import { categoryRegistry } from './categories'

export const CATEGORY_SUGGESTIONS = [
  'Electronics',
  'Clothing & Apparel',
  'Home & Garden',
  'Collectibles & Art',
  'Books & Media',
  'Food & Drink',
  'Services',
  'Other',
] as const

export const DEFAULT_PRODUCT_CATEGORY = 'Other'

export function normalizeCategory(input: unknown): string {
  if (typeof input !== 'string') return DEFAULT_PRODUCT_CATEGORY
  const clean = input
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
  if (!clean) return DEFAULT_PRODUCT_CATEGORY
  const known = CATEGORY_SUGGESTIONS.find((c) => c.toLowerCase() === clean.toLowerCase())
  if (known) return known
  return clean
    .split(' ')
    .map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(' ')
}

export interface CatalogStoreLike {
  address: string
  storeId: string
  pubkey: string
  npub: string
  isMine: boolean
  isPrivate: boolean
  updatedAt: number
  name: string
}

export interface CatalogProduct {
  key: string
  storeAddress: string
  storeId: string
  storePubkey: string
  storeNpub: string
  storeName: string
  isMine: boolean
  isPrivate: boolean
  product: StoreProduct
  category: string
  /** Stable category ids (primary first), including categories from other clients. */
  categoryIds: string[]
  /** Display labels for all product categories. */
  categoryLabels: string[]
  /** Product creation time when present, otherwise the store update time. */
  addedAt: number
  storeLocation: GeoPoint | null
  distanceKm: number | null
  image: string | null
  /** Product version metadata (legacy products default to version 1). */
  productVersion: number
  deprecated: boolean
}

export interface CatalogSearchOptions {
  query?: string
  category?: string
}

export type CatalogSort = 'recent' | 'distance'

/** Build the searchable product list from every store whose payload is available (public or unlocked). */
export function buildCatalogProducts(
  stores: CatalogStoreLike[],
  payloadFor: (store: CatalogStoreLike) => StorePayload | null,
  imageFor: (storePubkey: string, imageId: string) => string | undefined,
  near: GeoPoint | null = null,
): CatalogProduct[] {
  const out: CatalogProduct[] = []
  for (const store of stores) {
    const payload = payloadFor(store)
    if (!payload) continue
    const location = payload.location ?? null
    for (const product of payload.products) {
      // Deprecated product versions are filtered out of the catalogue and search.
      if (isProductDeprecated(product) || !isProductListed(product)) continue
      const category = normalizeCategory(product.category)
      const categoryIds = productCategoryIds(product)
      const categoryLabels = categoryIds.map((id) => categoryRegistry.displayName(id))
      if (!categoryLabels.includes(category)) categoryLabels.unshift(category)
      const addedAt = product.createdAt > 0 ? product.createdAt : store.updatedAt
      const image = product.images[0] ? imageFor(store.pubkey, product.images[0].id) ?? null : null
      out.push({
        key: `${store.address}:${product.id}`,
        storeAddress: store.address,
        storeId: store.storeId,
        storePubkey: store.pubkey,
        storeNpub: store.npub,
        storeName: payload.name || store.name,
        isMine: store.isMine,
        isPrivate: store.isPrivate,
        product,
        category,
        categoryIds,
        categoryLabels,
        addedAt,
        storeLocation: location,
        distanceKm: near && location ? haversineKm(near, location) : null,
        image,
        productVersion: productVersionOf(product),
        deprecated: false,
      })
    }
  }
  return out
}

function matchingCategoryIds(category: string): Set<string> | null {
  const raw = category.trim()
  if (!raw || raw.toLowerCase() === 'all') return null
  const resolved =
    categoryRegistry.resolve(raw)?.id ??
    categoryRegistry.resolveAlias(raw) ??
    (categoryRegistry.resolve(categoryRegistry.stableIdForUnknown(raw))?.id)
  if (!resolved) return null
  const ids = new Set<string>([resolved, ...categoryRegistry.descendants(resolved)])
  // Also accept legacy alias ids for backwards compatibility.
  const aliasId = categoryRegistry.resolveAlias(raw)
  if (aliasId) {
    ids.add(aliasId)
    for (const child of categoryRegistry.descendants(aliasId)) ids.add(child)
  }
  return ids
}

export function filterCatalogProducts(list: CatalogProduct[], opts: CatalogSearchOptions = {}): CatalogProduct[] {
  const q = (opts.query ?? '').trim().toLowerCase()
  const cat = (opts.category ?? '').trim().toLowerCase()
  if (!q && (!cat || cat === 'all')) return list
  const allowedIds = matchingCategoryIds(opts.category ?? '')
  const known = /* resolved display name for legacy label matching */ (() => {
    const raw = (opts.category ?? '').trim()
    if (!raw || raw.toLowerCase() === 'all') return ''
    return categoryRegistry.resolve(raw)?.name.toLowerCase() ?? raw.toLowerCase()
  })()
  return list.filter((entry) => {
    if (entry.deprecated || isProductDeprecated(entry.product)) return false
    if (cat && cat !== 'all') {
      const entryLabels = [entry.category, ...entry.categoryLabels].map((label) => label.toLowerCase())
      const idsMatch = allowedIds ? entry.categoryIds.some((id) => allowedIds.has(id)) : false
      const labelsMatch = entryLabels.includes(cat) || (!!known && entryLabels.includes(known))
      if (!idsMatch && !labelsMatch) return false
    }
    if (!q) return true
    const haystack = [
      entry.product.name,
      entry.product.description,
      entry.category,
      entry.categoryLabels.join(' '),
      entry.categoryIds.join(' '),
      categoryRegistry.search(q).map((c) => c.name).join(' '),
      entry.storeName,
      entry.storeNpub,
      entry.storeLocation?.label ?? '',
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(q)
  })
}

export function sortCatalogProducts(list: CatalogProduct[], sort: CatalogSort): CatalogProduct[] {
  const sorted = [...list]
  if (sort === 'distance') {
    sorted.sort((a, b) => {
      if (a.distanceKm !== null && b.distanceKm !== null) {
        return a.distanceKm - b.distanceKm || b.addedAt - a.addedAt || a.key.localeCompare(b.key)
      }
      if (a.distanceKm !== null) return -1
      if (b.distanceKm !== null) return 1
      return b.addedAt - a.addedAt || a.key.localeCompare(b.key)
    })
    return sorted
  }
  sorted.sort((a, b) => b.addedAt - a.addedAt || b.product.name.localeCompare(a.product.name) || a.key.localeCompare(b.key))
  return sorted
}

export interface CatalogCategoryFacet {
  id: string
  name: string
  parentId: string | null
  count: number
  directCount: number
}

/** Hierarchical category facets for category browsing (counts include descendants). */
export function catalogCategoryFacets(list: CatalogProduct[]): CatalogCategoryFacet[] {
  const direct = new Map<string, number>()
  for (const entry of list) {
    for (const id of entry.categoryIds) direct.set(id, (direct.get(id) ?? 0) + 1)
  }
  const out: CatalogCategoryFacet[] = []
  for (const node of categoryRegistry.flat()) {
    const ids = [node.id, ...categoryRegistry.descendants(node.id)]
    const count = list.filter((entry) => entry.categoryIds.some((id) => ids.includes(id))).length
    // Keep category tree nodes even with zero count for navigation consistency.
    out.push({
      id: node.id,
      name: node.name,
      parentId: node.parentId,
      count,
      directCount: direct.get(node.id) ?? 0,
    })
  }
  // Unknown categories from other clients appear as extra facets.
  for (const entry of list) {
    for (const id of entry.categoryIds) {
      if (out.some((facet) => facet.id === id)) continue
      out.push({
        id,
        name: entry.categoryLabels[entry.categoryIds.indexOf(id)] ?? id,
        parentId: null,
        count: 1,
        directCount: 1,
      })
    }
  }
  return out
}

export function catalogCategories(list: CatalogProduct[]): { category: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const entry of list) counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1)
  const knownOrder = new Map<string, number>(CATEGORY_SUGGESTIONS.map((c, i) => [c, i]))
  return [...counts.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => {
      const ai = knownOrder.get(a.category)
      const bi = knownOrder.get(b.category)
      if (ai !== undefined && bi !== undefined) return ai - bi
      if (ai !== undefined) return -1
      if (bi !== undefined) return 1
      return a.category.localeCompare(b.category)
    })
}
