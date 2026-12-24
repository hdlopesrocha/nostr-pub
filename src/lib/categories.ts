/**
 * Hierarchical, extensible product categories.
 *
 * Categories have stable identifiers independent of their display names, a
 * parent/child tree of unlimited depth (bounded by MAX_CATEGORY_DEPTH),
 * translatable names, descriptions and optional icons. Built-in categories
 * can be extended or replaced with Nostr kind-30074 category events so
 * category management never requires application code changes.
 */
import type { Event, EventTemplate } from 'nostr-tools'
import { CLIENT_TAG, KINDS, ProtocolError, cleanText, normalizeHashtag, nowSec, tagValues } from './protocol'

export const MAX_CATEGORY_DEPTH = 8
export const MAX_CATEGORY_ID_LENGTH = 64
export const CATEGORY_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/

export const CATEGORY_MARKERS = {
  CATEGORY: 'nostr-market-category',
} as const

export interface CategoryDefinition {
  /** Stable identifier, never derived from the current display name. */
  id: string
  parentId: string | null
  /** Default (English) display name. */
  name: string
  /** Optional locale -> display name translations (BCP-47-ish keys). */
  translations?: Record<string, string>
  description?: string
  /** Optional emoji or icon key understood by the UI. */
  icon?: string
  order?: number
}

export interface CategoryNode extends CategoryDefinition {
  children: CategoryNode[]
  /** Ancestor ids from root to direct parent. */
  ancestors: string[]
}

export interface CategoryNodeFlat extends CategoryDefinition {
  depth: number
  ancestors: string[]
  path: string[]
  childrenIds: string[]
}

function slugFromLabel(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_CATEGORY_ID_LENGTH - 1)
}

/** Built-in initial category tree. IDs are permanent; labels can be translated. */
export const BUILTIN_CATEGORIES: readonly CategoryDefinition[] = [
  {
    id: 'food-beverages',
    parentId: null,
    name: 'Food & Beverages',
    icon: 'utensils',
    order: 10,
    description: 'Food, drinks and prepared meals.',
  },
  { id: 'food-beverages.fresh-food', parentId: 'food-beverages', name: 'Fresh Food', order: 1 },
  { id: 'food-beverages.meat-fish', parentId: 'food-beverages', name: 'Meat & Fish', order: 2 },
  { id: 'food-beverages.fruits-vegetables', parentId: 'food-beverages', name: 'Fruits & Vegetables', order: 3 },
  { id: 'food-beverages.dairy', parentId: 'food-beverages', name: 'Dairy', order: 4 },
  { id: 'food-beverages.bakery', parentId: 'food-beverages', name: 'Bakery', order: 5 },
  { id: 'food-beverages.drinks', parentId: 'food-beverages', name: 'Drinks', order: 6 },
  { id: 'food-beverages.prepared-meals', parentId: 'food-beverages', name: 'Prepared Meals', order: 7 },

  { id: 'electronics', parentId: null, name: 'Electronics', icon: 'cpu', order: 20, description: 'Consumer and professional electronics.' },
  { id: 'electronics.computers', parentId: 'electronics', name: 'Computers', order: 1 },
  { id: 'electronics.smartphones', parentId: 'electronics', name: 'Smartphones', order: 2 },
  { id: 'electronics.audio-video', parentId: 'electronics', name: 'Audio & Video', order: 3 },
  { id: 'electronics.components', parentId: 'electronics', name: 'Components', order: 4 },
  { id: 'electronics.accessories', parentId: 'electronics', name: 'Accessories', order: 5 },
  { id: 'electronics.networking', parentId: 'electronics', name: 'Networking', order: 6 },

  { id: 'clothing-fashion', parentId: null, name: 'Clothing & Fashion', icon: 'shirt', order: 30 },
  { id: 'clothing-fashion.clothing', parentId: 'clothing-fashion', name: 'Clothing', order: 1 },
  { id: 'clothing-fashion.footwear', parentId: 'clothing-fashion', name: 'Footwear', order: 2 },
  { id: 'clothing-fashion.accessories', parentId: 'clothing-fashion', name: 'Accessories', order: 3 },

  { id: 'home-garden', parentId: null, name: 'Home & Garden', icon: 'home', order: 40 },
  { id: 'home-garden.furniture', parentId: 'home-garden', name: 'Furniture', order: 1 },
  { id: 'home-garden.kitchen', parentId: 'home-garden', name: 'Kitchen', order: 2 },
  { id: 'home-garden.garden', parentId: 'home-garden', name: 'Garden', order: 3 },
  { id: 'home-garden.decor', parentId: 'home-garden', name: 'Decor', order: 4 },

  { id: 'health-beauty', parentId: null, name: 'Health & Beauty', icon: 'heart', order: 50 },
  { id: 'health-beauty.health', parentId: 'health-beauty', name: 'Health', order: 1 },
  { id: 'health-beauty.beauty', parentId: 'health-beauty', name: 'Beauty', order: 2 },
  { id: 'health-beauty.personal-care', parentId: 'health-beauty', name: 'Personal Care', order: 3 },

  { id: 'vehicles-transport', parentId: null, name: 'Vehicles & Transport', icon: 'car', order: 60 },
  { id: 'vehicles-transport.vehicles', parentId: 'vehicles-transport', name: 'Vehicles', order: 1 },
  { id: 'vehicles-transport.parts', parentId: 'vehicles-transport', name: 'Parts & Accessories', order: 2 },

  { id: 'books-education', parentId: null, name: 'Books & Education', icon: 'book', order: 70 },
  { id: 'books-education.books', parentId: 'books-education', name: 'Books', order: 1 },
  { id: 'books-education.courses', parentId: 'books-education', name: 'Courses & Tutoring', order: 2 },

  { id: 'entertainment', parentId: null, name: 'Entertainment', icon: 'music', order: 80 },
  { id: 'entertainment.music', parentId: 'entertainment', name: 'Music', order: 1 },
  { id: 'entertainment.games', parentId: 'entertainment', name: 'Games', order: 2 },
  { id: 'entertainment.tickets', parentId: 'entertainment', name: 'Tickets & Events', order: 3 },

  { id: 'sports-outdoors', parentId: null, name: 'Sports & Outdoors', icon: 'activity', order: 90 },
  { id: 'sports-outdoors.fitness', parentId: 'sports-outdoors', name: 'Fitness', order: 1 },
  { id: 'sports-outdoors.outdoor', parentId: 'sports-outdoors', name: 'Outdoor Gear', order: 2 },

  { id: 'services', parentId: null, name: 'Services', icon: 'wrench', order: 100 },
  { id: 'services.professional-services', parentId: 'services', name: 'Professional Services', order: 1 },
  { id: 'services.repair-maintenance', parentId: 'services', name: 'Repair & Maintenance', order: 2 },
  { id: 'services.consulting', parentId: 'services', name: 'Consulting', order: 3 },
  { id: 'services.development', parentId: 'services', name: 'Development', order: 4 },
  { id: 'services.design', parentId: 'services', name: 'Design', order: 5 },
  { id: 'services.education', parentId: 'services', name: 'Education', order: 6 },

  { id: 'digital-products', parentId: null, name: 'Digital Products', icon: 'download', order: 110 },
  { id: 'digital-products.ebooks', parentId: 'digital-products', name: 'E-books', order: 1 },
  { id: 'digital-products.templates', parentId: 'digital-products', name: 'Templates', order: 2 },
  { id: 'digital-products.media', parentId: 'digital-products', name: 'Digital Media', order: 3 },

  { id: 'software', parentId: null, name: 'Software', icon: 'code', order: 120 },
  { id: 'software.applications', parentId: 'software', name: 'Applications', order: 1 },
  { id: 'software.licenses', parentId: 'software', name: 'Licenses', order: 2 },

  { id: 'art-collectibles', parentId: null, name: 'Art & Collectibles', icon: 'palette', order: 130 },
  { id: 'art-collectibles.art', parentId: 'art-collectibles', name: 'Art', order: 1 },
  { id: 'art-collectibles.collectibles', parentId: 'art-collectibles', name: 'Collectibles', order: 2 },

  { id: 'industrial-business', parentId: null, name: 'Industrial & Business', icon: 'factory', order: 140 },
  { id: 'industrial-business.machinery', parentId: 'industrial-business', name: 'Machinery', order: 1 },
  { id: 'industrial-business.office', parentId: 'industrial-business', name: 'Office Supplies', order: 2 },

  { id: 'other', parentId: null, name: 'Other', icon: 'tag', order: 999, description: 'Anything that does not fit another category.' },
] as const

export function isCategoryId(value: unknown): value is string {
  return typeof value === 'string' && CATEGORY_ID_RE.test(value)
}

function cleanTranslationMap(input: unknown): Record<string, string> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const out: Record<string, string> = {}
  for (const [locale, value] of Object.entries(input as Record<string, unknown>)) {
    if (!/^[a-zA-Z]{2,3}([_-][a-zA-Z0-9]{2,8})?$/.test(locale)) continue
    const text = cleanText(value, 80)
    if (text) out[locale] = text
  }
  return Object.keys(out).length ? out : undefined
}

export function normalizeCategoryDefinition(input: unknown): CategoryDefinition {
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null
  if (!rec) throw new ProtocolError('Invalid category definition')
  if (!isCategoryId(rec.id)) throw new ProtocolError('Invalid category identifier')
  const name = cleanText(rec.name, 80)
  if (!name) throw new ProtocolError('Category name is required')
  const parentId = rec.parentId === null || rec.parentId === undefined || rec.parentId === '' ? null : String(rec.parentId)
  if (parentId !== null && !isCategoryId(parentId)) throw new ProtocolError('Invalid parent category identifier')
  if (parentId === rec.id) throw new ProtocolError('A category cannot be its own parent')
  const description = cleanText(rec.description, 400)
  const icon = cleanText(rec.icon, 32)
  const translations = cleanTranslationMap(rec.translations)
  const order =
    typeof rec.order === 'number' && Number.isFinite(rec.order) ? Math.trunc(rec.order) : undefined
  return {
    id: rec.id,
    parentId,
    name,
    ...(translations ? { translations } : {}),
    ...(description ? { description } : {}),
    ...(icon ? { icon } : {}),
    ...(order !== undefined ? { order } : {}),
  }
}

export function validateCategoryDefinitions(defs: CategoryDefinition[]): void {
  const seen = new Set<string>()
  const byId = new Map<string, CategoryDefinition>()
  for (const def of defs) {
    if (seen.has(def.id)) throw new ProtocolError(`Duplicate category id: ${def.id}`)
    seen.add(def.id)
    byId.set(def.id, def)
  }
  for (const def of defs) {
    const chain = new Set<string>([def.id])
    let current: CategoryDefinition | undefined = def
    let depth = 0
    while (current?.parentId) {
      depth++
      if (depth > MAX_CATEGORY_DEPTH) throw new ProtocolError(`Category hierarchy exceeds ${MAX_CATEGORY_DEPTH} levels`)
      if (chain.has(current.parentId)) throw new ProtocolError('Category hierarchy contains a cycle')
      chain.add(current.parentId)
      const parent = byId.get(current.parentId)
      if (!parent) throw new ProtocolError(`Category ${def.id} references unknown parent ${current.parentId}`)
      current = parent
    }
  }
}

export class CategoryRegistry {
  private defs = new Map<string, CategoryDefinition>()

  constructor(initial: readonly CategoryDefinition[] = BUILTIN_CATEGORIES) {
    for (const def of initial) this.defs.set(def.id, { ...def })
  }

  /** Merge custom categories (for example from kind-30074 events), validating hierarchy. */
  merge(input: readonly CategoryDefinition[]): void {
    const candidate = new Map(this.defs)
    for (const raw of input) {
      const def = normalizeCategoryDefinition(raw)
      candidate.set(def.id, def)
    }
    const list = [...candidate.values()]
    validateCategoryDefinitions(list)
    this.defs = candidate
  }

  replace(input: readonly CategoryDefinition[]): void {
    const list = input.map(normalizeCategoryDefinition)
    validateCategoryDefinitions(list)
    this.defs = new Map(list.map((d) => [d.id, d]))
  }

  reset(): void {
    this.defs = new Map(BUILTIN_CATEGORIES.map((d) => [d.id, { ...d }]))
  }

  all(): CategoryDefinition[] {
    return [...this.defs.values()]
  }

  get(id: string): CategoryDefinition | null {
    return this.defs.get(id) ?? null
  }

  /** Find a category by stable id first, then by case-insensitive label (all locales). */
  resolve(input: unknown): CategoryDefinition | null {
    if (typeof input !== 'string') return null
    const raw = input.trim()
    if (!raw) return null
    if (this.defs.has(raw)) return this.defs.get(raw) ?? null
    const lower = raw.toLowerCase()
    if (this.defs.has(lower)) return this.defs.get(lower) ?? null
    for (const def of this.defs.values()) {
      if (def.name.toLowerCase() === lower) return def
      if (def.translations && Object.values(def.translations).some((n) => n.toLowerCase() === lower)) return def
    }
    return null
  }

  /** Resolve an alias from other Nostr clients / legacy category names to a stable id. */
  resolveAlias(input: string): string | null {
    const legacy: Record<string, string> = {
      'clothing & apparel': 'clothing-fashion',
      'clothing & fashion': 'clothing-fashion',
      'collectibles & art': 'art-collectibles',
      'art & collectibles': 'art-collectibles',
      'books & media': 'books-education',
      'books & education': 'books-education',
      'food & drink': 'food-beverages',
      'food & beverages': 'food-beverages',
    }
    const key = input.trim().toLowerCase()
    if (legacy[key]) return legacy[key]
    return this.resolve(input)?.id ?? null
  }

  /** Safe conversion for unknown categories published by other clients: keeps a stable slug-like fallback. */
  stableIdForUnknown(label: string): string {
    const slug = slugFromLabel(label) || 'unknown'
    const prefixed = slug.startsWith('x-') ? slug : `x-${slug}`
    return prefixed.slice(0, MAX_CATEGORY_ID_LENGTH)
  }

  flat(): CategoryNodeFlat[] {
    const list = this.all()
    const childrenMap = new Map<string, string[]>()
    for (const def of list) {
      if (def.parentId) {
        const arr = childrenMap.get(def.parentId) ?? []
        arr.push(def.id)
        childrenMap.set(def.parentId, arr)
      }
    }
    const out: CategoryNodeFlat[] = []
    const walk = (def: CategoryDefinition, ancestors: string[], depth: number): void => {
      out.push({
        ...def,
        depth,
        ancestors,
        path: [...ancestors, def.id],
        childrenIds: childrenMap.get(def.id) ?? [],
      })
      for (const childId of childrenMap.get(def.id) ?? []) {
        const child = this.defs.get(childId)
        if (child) walk(child, [...ancestors, def.id], depth + 1)
      }
    }
    const roots = list
      .filter((d) => !d.parentId)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name))
    for (const root of roots) walk(root, [], 0)
    return out
  }

  tree(): CategoryNode[] {
    const flat = this.flat()
    const nodes = new Map<string, CategoryNode>()
    for (const item of flat) {
      nodes.set(item.id, {
        id: item.id,
        parentId: item.parentId,
        name: item.name,
        ...(item.translations ? { translations: item.translations } : {}),
        ...(item.description ? { description: item.description } : {}),
        ...(item.icon ? { icon: item.icon } : {}),
        ...(item.order !== undefined ? { order: item.order } : {}),
        children: [],
        ancestors: item.ancestors,
      })
    }
    const roots: CategoryNode[] = []
    for (const node of nodes.values()) {
      if (node.parentId && nodes.has(node.parentId)) nodes.get(node.parentId)!.children.push(node)
      else if (!node.parentId) roots.push(node)
    }
    return roots
  }

  ancestors(id: string): string[] {
    const out: string[] = []
    let current = this.defs.get(id)
    const guard = new Set<string>()
    while (current?.parentId && !guard.has(current.parentId)) {
      guard.add(current.parentId)
      out.unshift(current.parentId)
      current = this.defs.get(current.parentId)
    }
    return out
  }

  descendants(id: string): string[] {
    const out: string[] = []
    const walk = (parent: string): void => {
      for (const def of this.defs.values()) {
        if (def.parentId === parent) {
          out.push(def.id)
          walk(def.id)
        }
      }
    }
    walk(id)
    return out
  }

  displayName(idOrLabel: string, locale = 'en'): string {
    const def = this.resolve(idOrLabel)
    if (!def) return idOrLabel.startsWith('x-') ? titleCase(idOrLabel.slice(2).replace(/[-_.]+/g, ' ')) : titleCase(idOrLabel.replace(/[-_.]+/g, ' '))
    const lang = locale.toLowerCase().split(/[-_]/)[0]
    return def.translations?.[locale] ?? def.translations?.[lang] ?? def.name
  }

  search(query: string): CategoryDefinition[] {
    const q = query.trim().toLowerCase()
    if (!q) return this.flat()
    return this.flat().filter((def) => {
      const names = [def.id, def.name, ...Object.values(def.translations ?? {})].join(' ').toLowerCase()
      return names.includes(q) || (def.description ?? '').toLowerCase().includes(q)
    })
  }
}

function titleCase(value: string): string {
  return value
    .split(' ')
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ')
}

export const defaultCategories = new CategoryRegistry()

/** Registry used by the application; category events merge into it. */
export const categoryRegistry = new CategoryRegistry()

// ---------------------------------------------------------------------------
// Nostr category events (kind 30074, parameterized replaceable, d = categoryId)
// ---------------------------------------------------------------------------

export interface CategoryEventPayload {
  v: 1
  type: 'market-category'
  category: CategoryDefinition
  updatedAt: number
}

export function normalizeCategoryEventPayload(input: unknown): CategoryEventPayload {
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null
  if (!rec) throw new ProtocolError('Invalid category event payload')
  if (rec.v !== 1 || rec.type !== 'market-category') throw new ProtocolError('Not a v1 market-category payload')
  return {
    v: 1,
    type: 'market-category',
    category: normalizeCategoryDefinition(rec.category),
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? Math.floor(rec.updatedAt) : Date.now(),
  }
}

export function buildCategoryEventTemplate(
  category: CategoryDefinition,
  opts: { hashtag: string; createdAt?: number; deleted?: boolean },
): EventTemplate {
  const def = normalizeCategoryDefinition(category)
  const hashtag = normalizeHashtag(opts.hashtag)
  const payload: CategoryEventPayload = {
    v: 1,
    type: 'market-category',
    category: def,
    updatedAt: Date.now(),
  }
  return {
    kind: KINDS.CATEGORY,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', def.id],
      ['t', hashtag],
      ['t', CATEGORY_MARKERS.CATEGORY],
      ...(def.parentId ? [['parent', def.parentId]] : []),
      ['name', def.name],
      ...(opts.deleted ? [['deleted', '1']] : []),
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(payload),
  }
}

export function parseCategoryEvent(event: Event): { category: CategoryDefinition; deleted: boolean; updatedAt: number } {
  if (event.kind !== KINDS.CATEGORY) throw new ProtocolError('Not a category event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === CATEGORY_MARKERS.CATEGORY)) {
    throw new ProtocolError('Event is not marked as a market category')
  }
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (!d || !isCategoryId(d)) throw new ProtocolError('Category event has an invalid d tag')
  const deleted = event.tags.some((t) => t[0] === 'deleted' && t[1] === '1')
  let raw: unknown = null
  if (!deleted) {
    try {
      raw = JSON.parse(event.content)
    } catch {
      throw new ProtocolError('Malformed category payload')
    }
  }
  if (deleted) {
    return {
      category: { id: d, parentId: null, name: d },
      deleted: true,
      updatedAt: event.created_at * 1000,
    }
  }
  const payload = normalizeCategoryEventPayload(raw)
  if (payload.category.id !== d) throw new ProtocolError('Category id does not match its d tag')
  const nameTag = event.tags.find((t) => t[0] === 'name')?.[1]
  if (nameTag && cleanText(nameTag, 80) !== payload.category.name) {
    throw new ProtocolError('Category name tag does not match payload')
  }
  void tagValues
  return { category: payload.category, deleted: false, updatedAt: payload.updatedAt }
}

export function categoryLabel(id: string, locale = 'en'): string {
  return categoryRegistry.displayName(id, locale)
}

export function resolveProductCategoryIds(input: {
  categoryIds?: unknown
  category?: unknown
  legacyCategory?: unknown
}): string[] {
  const out: string[] = []
  const push = (value: unknown): void => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (!trimmed) return
    const resolved = categoryRegistry.resolve(trimmed)?.id ?? categoryRegistry.resolveAlias(trimmed)
    const id = resolved ?? categoryRegistry.stableIdForUnknown(trimmed)
    if (!out.includes(id)) out.push(id)
  }
  if (Array.isArray(input.categoryIds)) for (const value of input.categoryIds) push(value)
  if (typeof input.category === 'string') push(input.category)
  if (typeof input.legacyCategory === 'string') push(input.legacyCategory)
  if (!out.length) out.push('other')
  return out.slice(0, 8)
}
