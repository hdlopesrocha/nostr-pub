import { describe, expect, it } from 'vitest'
import {
  buildCatalogProducts,
  catalogCategories,
  filterCatalogProducts,
  normalizeCategory,
  sortCatalogProducts,
  type CatalogStoreLike,
} from '../../src/lib/catalog'
import {
  formatCoords,
  formatDistanceKm,
  haversineKm,
  locationShareText,
  normalizeGeoPoint,
  normalizeLocationShareData,
  type GeoPoint,
} from '../../src/lib/geo'
import type { StorePayload } from '../../src/lib/storeProtocol'

const berlin: GeoPoint = { lat: 52.52, lng: 13.405, label: 'Berlin' }
const paris: GeoPoint = { lat: 48.8566, lng: 2.3522, label: 'Paris' }

function store(overrides: Partial<CatalogStoreLike> & { address: string; name: string }): CatalogStoreLike {
  return {
    storeId: 'store-1',
    pubkey: 'a'.repeat(64),
    npub: 'npub1store',
    isMine: false,
    isPrivate: false,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  }
}

function payload(name: string, location: GeoPoint | undefined, products: StorePayload['products']): StorePayload {
  return {
    v: 1,
    type: 'store',
    storeId: 'store-1',
    name,
    description: '',
    payment: { method: 'btc', value: 'bc1qexample' },
    defaultCurrency: 'EUR',
    ...(location ? { location } : {}),
    products,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  }
}

const products = [
  {
    id: 'prd-1',
    name: 'Vintage camera',
    description: 'Film camera in good condition',
    category: 'Collectibles & Art',
    price: 120,
    currency: 'EUR' as const,
    images: [{ id: 'img-1', alt: 'camera' }],
    createdAt: 1000,
  },
  {
    id: 'prd-2',
    name: 'USB-C charger',
    description: '65W GaN charger',
    category: 'Electronics',
    price: 30,
    currency: 'EUR' as const,
    images: [],
    createdAt: 3000,
  },
  {
    id: 'prd-3',
    name: 'Desk lamp',
    description: 'Warm light',
    category: 'Home & Garden',
    price: 45,
    currency: 'EUR' as const,
    images: [],
    createdAt: 2000,
  },
]

describe('geographic helpers', () => {
  it('normalizes arbitrary coordinates and labels', () => {
    expect(normalizeGeoPoint({ lat: 52.5200084, lng: 13.4049541, label: '  Berlin   Mitte ' })).toEqual({
      lat: 52.520008,
      lng: 13.404954,
      label: 'Berlin Mitte',
    })
    expect(normalizeGeoPoint({ lat: -90, lng: 180 })).toEqual({ lat: -90, lng: 180 })
    expect(normalizeGeoPoint({ lat: 91, lng: 0 })).toBeNull()
    expect(normalizeGeoPoint({ lat: 0, lng: -181 })).toBeNull()
    expect(normalizeGeoPoint({ lat: '52', lng: 13 })).toBeNull()
    expect(normalizeGeoPoint(null)).toBeNull()
  })

  it('normalizes room chat location updates and formats them', () => {
    expect(
      normalizeLocationShareData({
        sessionId: 'loc-abc12345',
        lat: 52.5200084,
        lng: 13.4049541,
        accuracy: 12.6,
        label: '  Berlin ',
        active: true,
        updatedAt: 1_766_000_000_000,
      }),
    ).toEqual({
      sessionId: 'loc-abc12345',
      lat: 52.520008,
      lng: 13.404954,
      accuracy: 13,
      label: 'Berlin',
      active: true,
      updatedAt: 1_766_000_000_000,
    })
    expect(normalizeLocationShareData({ sessionId: 'bad', lat: 0, lng: 0, active: true })).toBeNull()
    expect(normalizeLocationShareData({ sessionId: 'loc-abc123', lat: 95, lng: 0, active: true })).toBeNull()
    expect(normalizeLocationShareData({ sessionId: 'loc-abc123', lat: 0, lng: 0 })).toBeNull()
    expect(locationShareText({ active: true, lat: 52.52, lng: 13.405, label: 'Berlin' })).toBe(
      'Live location · Berlin · 52.52000, 13.40500',
    )
    expect(locationShareText({ active: false, lat: 52.52, lng: 13.405 })).toBe('Live location ended')
  })

  it('computes great-circle distances and formats them', () => {
    const km = haversineKm(berlin, paris)
    expect(km).toBeGreaterThan(870)
    expect(km).toBeLessThan(890)
    expect(haversineKm(berlin, berlin)).toBe(0)
    expect(formatDistanceKm(0)).toBe('1 m')
    expect(formatDistanceKm(0.42)).toBe('420 m')
    expect(formatDistanceKm(2.34)).toBe('2.3 km')
    expect(formatDistanceKm(123.6)).toBe('124 km')
    expect(formatCoords({ lat: 52.52, lng: 13.406 }, 2)).toBe('52.52, 13.41')
  })
})

describe('product categories and cross-store catalog', () => {
  it('normalizes category suggestions and custom categories', () => {
    expect(normalizeCategory('electronics')).toBe('Electronics')
    expect(normalizeCategory('  home & garden ')).toBe('Home & Garden')
    expect(normalizeCategory('3d   printing')).toBe('3d Printing')
    expect(normalizeCategory('')).toBe('Other')
    expect(normalizeCategory(undefined)).toBe('Other')
    expect(normalizeCategory('x'.repeat(100))).toHaveLength(40)
  })

  it('builds catalog entries with location, distance, image and timestamps', () => {
    const stores = [
      store({ address: '30070:aaa:store-1', name: 'Fallback', updatedAt: 5000 }),
      store({ address: '30070:bbb:store-2', name: 'No Payload', pubkey: 'b'.repeat(64) }),
    ]
    const payloads: Record<string, StorePayload> = {
      '30070:aaa:store-1': payload('Camera Store', berlin, products),
      '30070:bbb:store-2': payload('Unused', paris, []),
    }
    const catalog = buildCatalogProducts(
      stores,
      (s) => payloads[s.address] ?? null,
      (_pubkey, id) => (id === 'img-1' ? 'data:image/png;base64,abc' : undefined),
      paris,
    )
    expect(catalog).toHaveLength(3)
    expect(catalog[0]).toMatchObject({
      key: '30070:aaa:store-1:prd-1',
      storeName: 'Camera Store',
      category: 'Collectibles & Art',
      addedAt: 1000,
      image: 'data:image/png;base64,abc',
      storeLocation: berlin,
    })
    expect(catalog[0].distanceKm).toBeGreaterThan(870)
    expect(catalog[1].image).toBeNull()
    expect(catalog.every((e) => e.storeName === 'Camera Store')).toBe(true)
  })

  it('searches, filters categories, sorts recent and sorts by distance with unknown locations last', () => {
    const stores = [
      store({ address: 'near', name: 'Near', updatedAt: 1000 }),
      store({ address: 'far', name: 'Far', updatedAt: 2000 }),
      store({ address: 'noloc', name: 'No Location', updatedAt: 9000 }),
    ]
    const payloads: Record<string, StorePayload> = {
      near: payload('Berlin Shop', berlin, [products[0]]),
      far: payload('Paris Shop', paris, [products[1]]),
      noloc: payload('Online Shop', undefined, [products[2]]),
    }
    const catalog = buildCatalogProducts(stores, (s) => payloads[s.address], () => undefined, berlin)
    expect(sortCatalogProducts(catalog, 'recent').map((e) => e.product.id)).toEqual(['prd-2', 'prd-3', 'prd-1'])
    const byDistance = sortCatalogProducts(catalog, 'distance')
    expect(byDistance.map((e) => e.product.id)).toEqual(['prd-1', 'prd-2', 'prd-3'])
    expect(byDistance[0].distanceKm).toBe(0)
    expect(byDistance[1].distanceKm).toBeGreaterThan(800)
    expect(byDistance[2].distanceKm).toBeNull()

    expect(filterCatalogProducts(catalog, { query: 'gan' }).map((e) => e.product.id)).toEqual(['prd-2'])
    expect(filterCatalogProducts(catalog, { query: 'berlin' }).map((e) => e.product.id)).toEqual(['prd-1'])
    expect(filterCatalogProducts(catalog, { category: 'electronics' }).map((e) => e.product.id)).toEqual(['prd-2'])
    expect(filterCatalogProducts(catalog, { query: 'desk', category: 'Electronics' })).toEqual([])

    expect(catalogCategories(catalog)).toEqual([
      { category: 'Electronics', count: 1 },
      { category: 'Home & Garden', count: 1 },
      { category: 'Collectibles & Art', count: 1 },
    ])
  })
})
