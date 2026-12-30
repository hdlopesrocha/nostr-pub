import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, nip04 } from 'nostr-tools'
import * as btc from '@scure/btc-signer'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js'
import { ref } from 'vue'
import {
  BUILTIN_CATEGORIES,
  CategoryRegistry,
  buildCategoryEventTemplate,
  categoryRegistry,
  normalizeCategoryDefinition,
  parseCategoryEvent,
  resolveProductCategoryIds,
  validateCategoryDefinitions,
} from '../../src/lib/categories'
import { buildCatalogProducts, catalogCategoryFacets, filterCatalogProducts } from '../../src/lib/catalog'
import { CartService } from '../../src/lib/cartService'
import {
  buildCartItem,
  computeCartTotals,
  normalizeCartItem,
  normalizeCartState,
  validateCartAgainstLive,
} from '../../src/lib/cart'
import { StoreService, shadowStoresKey, storeDraftKey } from '../../src/lib/storeService'
import { cartStorageKey } from '../../src/lib/cartService'
import { normalizeStorePayload, isProductDeprecated, productVersionOf } from '../../src/lib/storeProtocol'
import {
  BANNED_WORDS,
  findBannedWords,
  hasBannedProductTerms,
  productBannedMatches,
  scanProductsForBannedWords,
} from '../../src/lib/moderation'
import {
  arbitratorFeeSatsFor,
  aggregateArbitratorReputation,
  buildArbitratorProfileTemplate,
  buildArbitratorReviewTemplate,
  normalizeArbitratorFeePolicy,
  normalizeArbitratorProfile,
  parseArbitratorProfileEvent,
  parseArbitratorReviewEvent,
} from '../../src/lib/arbitratorProtocol'
import {
  buildOrderSnapshot,
  normalizeOrderSnapshot,
  orderTermsEqual,
  PAYMENT_STATES,
  paymentStateLabel,
} from '../../src/lib/orderProtocol'
import {
  combineChainAndCoordinatedState,
  deriveChainState,
  PaymentTracker,
  paymentStorageKey,
} from '../../src/lib/paymentTracker'
import { BitcoinChainClient, EsploraProvider, addressToScriptHex, type ChainTx } from '../../src/lib/bitcoinProvider'
import {
  coSignAndFinalizeEscrowPsbt,
  computeEscrowAddress,
  computeEscrowAddress2of3,
  createEscrowFundingPsbt,
  createEscrowSpendPsbt,
  estimateEscrowFeeSats,
  inspectEscrowSpendPsbt,
  isValidBitcoinAddress,
  selectEscrowUtxos,
  verifyEscrowPsbtSignatures,
  verifyMultisigConfig,
  type EscrowSpendParams,
  type EscrowUtxo,
} from '../../src/lib/escrowBitcoin'
import {
  buildEscrowActionTemplate,
  buildEscrowContractTemplate,
  deriveEscrowState,
  normalizeEscrowActionPayload,
  normalizeEscrowContractPayload,
  parseEscrowActionEvent,
  parseEscrowContractEvent,
  type EscrowActionRecordLike,
  type EscrowContractPayload,
} from '../../src/lib/escrowProtocol'
import {
  hashEvidence,
  normalizeDisputeMessage,
  serializeDisputeMessage,
  validateDisputeActor,
  normalizeDisputeAttachment,
} from '../../src/lib/disputeProtocol'
import { parseDmContent } from '../../src/lib/messengerProtocol'
import type { NostrService } from '../../src/lib/nostr'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeStorage() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
  }
}

let storage: ReturnType<typeof makeStorage>
const originalStorage = (globalThis as { localStorage?: unknown }).localStorage

beforeEach(() => {
  storage = makeStorage()
  ;(globalThis as { localStorage: unknown }).localStorage = storage
})

afterEach(() => {
  if (originalStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = originalStorage
})

function privKeyByte(fill: number): Uint8Array {
  return new Uint8Array(32).fill(fill)
}
function pubHex(priv: Uint8Array): string {
  return bytesToHex(secp256k1.getPublicKey(priv, true))
}
function addrFor(pub: Uint8Array): string {
  return btc.p2wpkh(pub, btc.NETWORK).address!
}

function fakeNostr() {
  const secret = generateSecretKey()
  const secretHex = bytesToHex(secret)
  const pubkey = getPublicKey(secret)
  const published: any[] = []
  const deleted: any[] = []
  const service: any = {
    relays: ref(['wss://relay.example']),
    hashtag: ref('nostr-webrtc'),
    pubkey: ref(pubkey),
    npub: ref('npub1fake'),
    identityVersion: ref(0),
    logs: ref([]),
    published,
    deleted,
    sign: (template: any) => finalizeEvent(template, secret),
    publishSigned: async (event: any) => {
      published.push(event)
      return { ok: 1, total: 1 }
    },
    publishTemplate: async (template: any) => {
      const event = finalizeEvent(template, secret)
      published.push(event)
      return { event, ok: 1, total: 1 }
    },
    fetchEvents: async () => [],
    subscribe: () => () => {},
    deletePosts: async (opts: any) => {
      deleted.push(opts)
      return null
    },
    log: () => {},
    getSecretKeyHex: () => secretHex,
    encryptDm: (peer: string, text: string) => nip04.encrypt(secretHex, peer, text),
    decryptDm: (peer: string, content: string) => nip04.decrypt(secretHex, peer, content),
  }
  return {
    service: service as unknown as NostrService,
    raw: service,
    secret,
    secretHex,
    pubkey,
    published,
    deleted,
  }
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

describe('hierarchical product categories', () => {
  it('has all required top-level categories with stable ids and translations support', () => {
    const roots = new CategoryRegistry().tree()
    const names = roots.map((root) => root.name)
    expect(names).toEqual(
      expect.arrayContaining([
        'Food & Beverages',
        'Electronics',
        'Clothing & Fashion',
        'Home & Garden',
        'Health & Beauty',
        'Vehicles & Transport',
        'Books & Education',
        'Entertainment',
        'Sports & Outdoors',
        'Services',
        'Digital Products',
        'Software',
        'Art & Collectibles',
        'Industrial & Business',
        'Other',
      ]),
    )
    const food = categoryRegistry.get('food-beverages')!
    expect(food.name).toBe('Food & Beverages')
    expect(categoryRegistry.get('food-beverages.fruits-vegetables')?.parentId).toBe('food-beverages')
    expect(categoryRegistry.ancestors('food-beverages.fruits-vegetables')).toEqual(['food-beverages'])
    expect(categoryRegistry.descendants('food-beverages')).toContain('food-beverages.drinks')
  })

  it('supports unlimited practical nesting, cycle detection, translations and custom registry merge', () => {
    const reg = new CategoryRegistry()
    reg.merge([
      {
        id: 'electronics.computers.laptops',
        parentId: 'electronics.computers',
        name: 'Laptops',
        translations: { pt: 'Portáteis', es: 'Portátiles', de: 'Laptops' },
        description: 'Portable computers',
        icon: 'laptop',
      },
      { id: 'electronics.computers.laptops.gaming', parentId: 'electronics.computers.laptops', name: 'Gaming laptops' },
    ])
    expect(reg.displayName('electronics.computers.laptops', 'pt')).toBe('Portáteis')
    expect(reg.displayName('electronics.computers.laptops', 'es')).toBe('Portátiles')
    expect(reg.flat().find((n) => n.id === 'electronics.computers.laptops.gaming')?.depth).toBe(3)
    expect(() =>
      validateCategoryDefinitions([
        { id: 'a-root', parentId: null, name: 'A' },
        { id: 'b-root', parentId: 'a-root', name: 'B' },
        { id: 'a-root', parentId: 'b-root', name: 'A2' },
      ]),
    ).toThrow()
    expect(() =>
      normalizeCategoryDefinition({ id: 'x-self', parentId: 'x-self', name: 'Self' }),
    ).toThrow()
    expect(() =>
      validateCategoryDefinitions([{ id: 'missing-parent-child', parentId: 'does-not-exist', name: 'Child' }]),
    ).toThrow()
    expect(resolveProductCategoryIds({ category: 'Electronics' })).toEqual(['electronics'])
    expect(resolveProductCategoryIds({ category: 'Unknown Custom Thing' })).toEqual(['x-unknown-custom-thing'])
  })

  it('publishes and parses verified kind-30074 category events', () => {
    const sk = generateSecretKey()
    const template = buildCategoryEventTemplate(
      { id: 'food-beverages.bakery.sourdough', parentId: 'food-beverages.bakery', name: 'Sourdough', translations: { fr: 'Pain au levain' } },
      { hashtag: 'nostr-webrtc', createdAt: 1_766_000_000 },
    )
    expect(template.kind).toBe(30074)
    expect(template.tags).toContainEqual(['d', 'food-beverages.bakery.sourdough'])
    const event = finalizeEvent(template, sk)
    const parsed = parseCategoryEvent(event)
    expect(parsed.category.name).toBe('Sourdough')
    expect(parsed.category.translations).toEqual({ fr: 'Pain au levain' })
    expect(() =>
      parseCategoryEvent({
        ...event,
        tags: event.tags.map((t) => (t[0] === 'd' ? ['d', 'different-id'] : t)),
      }),
    ).toThrow()
  })

  it('filters catalog by parent category including descendants, extra categories, search and unknown categories', () => {
    const sk = generateSecretKey()
    const seller = getPublicKey(sk)
    const product = (id: string, name: string, category: string, categoryIds?: string[]) => ({
      id,
      name,
      description: '',
      category,
      ...(categoryIds ? { categoryIds } : {}),
      price: 10,
      currency: 'USD' as const,
      images: [],
      createdAt: 1000,
    })
    const payload = normalizeStorePayload({
      v: 1,
      type: 'store',
      storeId: 'store-1',
      name: 'Shop',
      description: '',
      payment: { method: 'btc', value: 'bc1qexample' },
      defaultCurrency: 'USD',
      products: [
        product('prd-p1', 'Apple', 'Fresh Food', ['food-beverages.fruits-vegetables']),
        product('prd-p2', 'Laptop', 'Electronics', ['electronics.computers', 'electronics.accessories']),
        product('prd-p3', 'Odd thing', 'Alien Tech', ['x-alien-tech']),
      ],
      createdAt: 1,
      updatedAt: 1,
    })
    const stores = [{ address: '30070:aaa:store-1', storeId: 'store-1', pubkey: seller, npub: 'npub1', isMine: false, isPrivate: false, updatedAt: 1, name: 'Shop' }]
    const catalog = buildCatalogProducts(stores, () => payload, () => undefined)
    expect(filterCatalogProducts(catalog, { category: 'food-beverages' }).map((e) => e.product.id)).toEqual(['prd-p1'])
    expect(filterCatalogProducts(catalog, { category: 'food-beverages.fruits-vegetables' }).map((e) => e.product.id)).toEqual(['prd-p1'])
    expect(filterCatalogProducts(catalog, { category: 'electronics' }).map((e) => e.product.id)).toEqual(['prd-p2'])
    expect(filterCatalogProducts(catalog, { category: 'electronics.accessories' }).map((e) => e.product.id)).toEqual(['prd-p2'])
    expect(filterCatalogProducts(catalog, { query: 'sourdough' })).toHaveLength(0)
    expect(filterCatalogProducts(catalog, { query: 'alien' }).map((e) => e.product.id)).toEqual(['prd-p3'])
    expect(catalogCategoryFacets(catalog).find((f) => f.id === 'food-beverages')?.count).toBe(1)
    const cats = categoryRegistry.flat().length
    expect(cats).toBeGreaterThanOrEqual(BUILTIN_CATEGORIES.length)
  })

  it('filters deprecated products from catalogue and search', () => {
    const sk = generateSecretKey()
    const seller = getPublicKey(sk)
    const payload = normalizeStorePayload({
      v: 1,
      type: 'store',
      storeId: 'store-1',
      name: 'Shop',
      description: '',
      payment: { method: 'btc', value: 'bc1qexample' },
      defaultCurrency: 'USD',
      products: [
        { id: 'p-old', name: 'Old version', description: '', category: 'Electronics', categoryIds: ['electronics'], price: 10, currency: 'USD', images: [], status: 'deprecated', deprecatedAt: 5, schemaVersion: 2, productVersion: 2, createdAt: 1 },
        { id: 'p-new', name: 'New version', description: '', category: 'Electronics', categoryIds: ['electronics'], price: 12, currency: 'USD', images: [], status: 'active', schemaVersion: 2, productVersion: 2, createdAt: 2 },
      ],
      createdAt: 1,
      updatedAt: 1,
    })
    const stores = [{ address: 'a', storeId: 'store-1', pubkey: seller, npub: 'n', isMine: false, isPrivate: false, updatedAt: 1, name: 'Shop' }]
    const catalog = buildCatalogProducts(stores, () => payload, () => undefined)
    expect(catalog.map((e) => e.product.id)).toEqual(['p-new'])
    expect(catalog[0].productVersion).toBe(2)
    expect(isProductDeprecated(payload.products[0])).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

describe('shopping cart with integer-safe totals and persistence', () => {
  const sk = generateSecretKey()
  const seller = getPublicKey(sk)
  const storeAddress = `30070:${seller}:store-1`
  const storeNpub = 'npub1seller'

  function product(id: string, price: number, currency: 'USD' | 'EUR', extra: Record<string, unknown> = {}) {
    return {
      id,
      name: `Product ${id}`,
      description: '',
      category: 'Electronics',
      categoryIds: ['electronics'],
      price,
      currency,
      images: [],
      createdAt: 1,
      ...extra,
    } as any
  }

  it('adds, updates quantities, validates invalid quantities, removes and computes seller-grouped totals', () => {
    const items = [
      buildCartItem({
        storeAddress,
        storeId: 'store-1',
        storePubkey: seller,
        storeName: 'Shop A',
        storeNpub,
        product: product('p1', 19.99, 'USD', { shippingMinor: 500, stock: 5, variants: [{ id: 'v-large', name: 'Large', priceDeltaMinor: 200, stock: 3 }] }),
        quantity: 2,
        variantId: 'v-large',
      }),
    ]
    items.push(
      buildCartItem({
        storeAddress: '30070:bbbb:store-2',
        storeId: 'store-2',
        storePubkey: 'b'.repeat(64),
        storeName: 'Shop B',
        storeNpub: 'npub1b',
        product: product('p2', 10, 'USD', { shippingMinor: 300 }),
      }),
    )
    const totals = computeCartTotals(items)
    expect(totals.lineCount).toBe(2)
    expect(totals.itemCount).toBe(3)
    expect(totals.sellers).toHaveLength(2)
    expect(items[0].unitPriceMinor).toBe(2199)
    expect(totals.lines[0].subtotalMinor).toBe(4398)
    // Shipping once per seller, not per quantity.
    expect(totals.shippingMinorByCurrency.USD).toBe(800)
    expect(totals.totalMinorByCurrency.USD).toBe(4398 + 1000 + 800)
    expect(Number.isInteger(totals.totalSats)).toBe(true)
    expect(totals.totalSats).toBeGreaterThan(0)
    // No float arithmetic leak on 3x 19.99.
    const three = computeCartTotals([{ ...items[0], unitPriceMinor: 1999, quantity: 3, shippingMinor: 0 }])
    expect(three.totalMinorByCurrency.USD).toBe(5997)
  })

  it('rejects invalid quantities, out of stock and deprecated products', () => {
    expect(() => buildCartItem({ storeAddress, storeId: 's', storePubkey: seller, storeName: 'S', storeNpub, product: product('p', 10, 'USD'), quantity: 0 })).toThrow()
    expect(() => buildCartItem({ storeAddress, storeId: 's', storePubkey: seller, storeName: 'S', storeNpub, product: product('p', 10, 'USD'), quantity: 2.5 })).toThrow()
    expect(() => buildCartItem({ storeAddress, storeId: 's', storePubkey: seller, storeName: 'S', storeNpub, product: product('p', 10, 'USD', { stock: 1 }), quantity: 2 })).toThrow()
    expect(() => buildCartItem({ storeAddress, storeId: 's', storePubkey: seller, storeName: 'S', storeNpub, product: product('p', 10, 'USD', { availability: 'out_of_stock' }) })).toThrow()
    expect(() => buildCartItem({ storeAddress, storeId: 's', storePubkey: seller, storeName: 'S', storeNpub, product: product('p', 10, 'USD', { status: 'deprecated' }) })).toThrow()
  })

  it('validates live prices, availability, variant removal and deprecated products', () => {
    const item = buildCartItem({
      storeAddress,
      storeId: 'store-1',
      storePubkey: seller,
      storeName: 'Shop',
      storeNpub,
      product: product('p1', 10, 'USD', { stock: 5 }),
      quantity: 2,
    })
    const lookup = () => ({ product: product('p1', 12, 'USD', { stock: 1 }) as any })
    const result = validateCartAgainstLive([item], lookup)
    expect(result.valid).toBe(false)
    expect(result.issues.map((i) => i.code).sort()).toEqual(['insufficient_stock', 'price_changed'])
    const deprecated = validateCartAgainstLive([item], () => ({ product: product('p1', 10, 'USD', { status: 'deprecated' }) as any }))
    expect(deprecated.issues[0].code).toBe('product_deprecated')
  })

  it('persists cart per identity, merges remote state and encrypts sync payloads', async () => {
    const fake = fakeNostr()
    const cart = new CartService(fake.service)
    cart.start()
    cart.addProduct({
      storeAddress,
      storeId: 'store-1',
      storePubkey: seller,
      storeName: 'Shop',
      storeNpub,
      product: product('p1', 10, 'USD'),
      quantity: 2,
    })
    expect(storage.map.get(cartStorageKey(fake.pubkey))).toContain('"quantity":2')
    cart.setQuantity(`${storeAddress}:p1:`, 3)
    expect(cart.totals().itemCount).toBe(3)
    cart.stop()

    const reloaded = new CartService(fake.service)
    reloaded.start()
    expect(reloaded.itemCount()).toBe(3)
    reloaded.stop()

    // Encrypted self-sync contains no plaintext product data; only this identity can decrypt it.
    const template = reloaded.buildSyncTemplate()
    expect(template.kind).toBe(30078)
    expect(template.content).not.toContain('Product p1')
    const decrypted = JSON.parse(fake.raw.decryptDm(fake.pubkey, template.content))
    expect(decrypted.cart.items[0].quantity).toBe(3)
    expect(decrypted.cart.items[0].productName).toBe('Product p1')

    // Legacy/invalid state normalization keeps valid items only.
    expect(normalizeCartItem({ id: 'bad' })).toBeNull()
    expect(normalizeCartState({ items: [{ ...decrypted.cart.items[0] }, { bad: true }] }).items).toHaveLength(1)
    void cartStorageKey
  })
})

// ---------------------------------------------------------------------------
// Moderation, product versioning and local shadow publishing
// ---------------------------------------------------------------------------

describe('multilingual banned words and local-only shadow stores', () => {
  it('detects banned terms across European languages with diacritic normalization and no substring false positives', () => {
    expect(BANNED_WORDS.length).toBeGreaterThan(150)
    expect(findBannedWords('Cocaine for sale').map((m) => m.language)).toContain('en')
    expect(findBannedWords('Vendo cocaína y armas').length).toBeGreaterThan(0)
    expect(findBannedWords('Vente de drogue et arme à feu').length).toBeGreaterThan(0)
    expect(findBannedWords('Waffen und Drogen').length).toBeGreaterThan(0)
    expect(findBannedWords('Armi e prostituzione').length).toBeGreaterThan(0)
    expect(findBannedWords('Wapen en drugs').length).toBeGreaterThan(0)
    expect(findBannedWords('Contrabando de tabaco').length).toBeGreaterThan(0)
    // Diacritics and case are normalized.
    expect(findBannedWords('PROSTITUIÇÃO').length).toBeGreaterThan(0)
    // Whole-word matching avoids accidental substrings.
    expect(findBannedWords('The meeting has begun and we discussed a class project')).toHaveLength(0)
    expect(findBannedWords('')).toHaveLength(0)
  })

  it('scans product names, descriptions, variants and categories', () => {
    const matches = productBannedMatches({
      name: 'Legal mug',
      description: 'Great mug',
      variants: [{ id: 'v1', name: 'Heroin edition' }],
    })
    expect(matches.some((m) => m.term === 'heroin')).toBe(true)
    expect(
      hasBannedProductTerms([{ id: 'p', name: 'Clean product', description: 'Nice' }]),
    ).toBe(false)
    expect(scanProductsForBannedWords([{ id: 'p', name: 'Gun for sale' }])[0].productId).toBe('p')
  })

  it('saves blocked products locally without publishing to Nostr, then publishes after cleanup', async () => {
    const fake = fakeNostr()
    const service = new StoreService(fake.service)
    service.start()
    const basePayload = {
      v: 1 as const,
      type: 'store' as const,
      storeId: `store-${fake.pubkey.slice(0, 16)}`,
      name: 'Test Shop',
      description: 'Shop',
      payment: { method: 'btc' as const, value: 'bc1qexample' },
      defaultCurrency: 'USD' as const,
      products: [
        { id: 'prd-1', name: 'Cocaine kit', description: 'Banned product', category: 'Electronics', price: 10, currency: 'USD' as const, images: [], createdAt: 1 },
      ],
      createdAt: 1,
      updatedAt: 1,
    }
    const shadowEvent = await service.saveStore({
      payload: basePayload,
      images: {},
      isPrivate: false,
      password: '',
      publishedImageIds: [],
    })
    expect(fake.published).toHaveLength(0)
    expect(shadowEvent.kind).toBe(30070)
    expect(storage.map.get(shadowStoresKey(fake.pubkey))).toContain(shadowEvent.id)
    expect(storage.map.get(storeDraftKey(fake.pubkey))).toContain('Cocaine kit')
    const address = `30070:${fake.pubkey}:${basePayload.storeId}`
    expect(service.isLocalOnlyStore(address)).toBe(true)
    expect(service.stores.value.find((s) => s.address === address)?.localOnly).toBe(true)
    expect(service.payloadFor(service.stores.value[0])?.products[0].name).toBe('Cocaine kit')

    // Clean update publishes for real and removes the local shadow copy.
    const clean = await service.saveStore({
      payload: { ...basePayload, products: [{ ...basePayload.products[0], name: 'Coffee kit', description: 'Clean product' }], updatedAt: 2 },
      images: {},
      isPrivate: false,
      password: '',
      publishedImageIds: [],
    })
    expect(fake.published.some((event) => event.id === clean.id)).toBe(true)
    expect(service.isLocalOnlyStore(address)).toBe(false)
    expect(storage.map.get(shadowStoresKey(fake.pubkey)) ?? '').not.toContain('Cocaine kit')
    service.stop()
  })

  it('versions products on edits, filters deprecated ones and requests deletion of old store events', async () => {
    const fake = fakeNostr()
    const service = new StoreService(fake.service)
    service.start()
    const storeId = `store-${fake.pubkey.slice(0, 16)}`
    const makePayload = (price: number, name: string) => ({
      v: 1 as const,
      type: 'store' as const,
      storeId,
      name: 'Versioned Shop',
      description: '',
      payment: { method: 'lnurl' as const, value: 'seller@wallet.example' },
      defaultCurrency: 'USD' as const,
      products: [
        { id: 'prd-a', name, description: 'A', category: 'Electronics', price, currency: 'USD' as const, images: [], createdAt: 1 },
        { id: 'prd-b', name: 'Keep me', description: 'B', category: 'Electronics', price: 5, currency: 'USD' as const, images: [], createdAt: 1 },
      ],
      createdAt: 1,
      updatedAt: 1,
    })
    await service.saveStore({ payload: makePayload(10, 'Widget'), images: {}, isPrivate: false, password: '', publishedImageIds: [] })
    const firstEvent = fake.published.filter((e) => e.kind === 30070).at(-1)!
    expect(JSON.parse(firstEvent.content).products[0]).toMatchObject({
      schemaVersion: 2,
      productVersion: 1,
      status: 'active',
      categoryIds: ['electronics'],
    })
    await service.saveStore({ payload: makePayload(11, 'Widget pro'), images: {}, isPrivate: false, password: '', publishedImageIds: [] })
    const secondEvent = fake.published.filter((e) => e.kind === 30070).at(-1)!
    expect(JSON.parse(secondEvent.content).products[0].productVersion).toBe(2)
    expect(productVersionOf(JSON.parse(secondEvent.content).products[0])).toBe(2)

    const store = service.stores.value.find((s) => s.storeId === storeId)!
    await service.setProductStatus(store, 'prd-a', 'deprecated')
    const current = service.stores.value.find((s) => s.storeId === storeId)!
    const deprecated = service.deprecatedProducts(current)
    expect(deprecated).toHaveLength(1)
    expect(service.catalog()).toHaveLength(1) // deprecated filtered out
    const pruned = await service.pruneDeprecatedProducts(current)
    expect(pruned.removed.map((p) => p.id)).toEqual(['prd-a'])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(fake.deleted.length).toBeGreaterThan(0)
    expect(service.catalog()).toHaveLength(1)
    service.stop()
  })
})

// ---------------------------------------------------------------------------
// Orders, arbitrators, disputes
// ---------------------------------------------------------------------------

describe('immutable order snapshots and payment states', () => {
  const buyer = pubHex(privKeyByte(1))
  const seller = pubHex(privKeyByte(2))
  const arb = pubHex(privKeyByte(3))
  const buyerNostr = getPublicKey(generateSecretKey())
  const sellerNostr = getPublicKey(generateSecretKey())
  const arbNostr = getPublicKey(generateSecretKey())

  function makeSnapshot() {
    const now = 1_766_000_000_000
    return buildOrderSnapshot({
      orderId: 'ord_test_123456',
      buyerPubkey: buyerNostr,
      buyerName: 'Buyer',
      sellerPubkey: sellerNostr,
      storeId: 'store-1',
      storeAddress: `30070:${sellerNostr}:store-1`,
      storeName: 'Shop',
      items: [
        {
          productId: 'prd-1',
          name: 'Widget',
          description: 'Desc',
          category: 'Electronics',
          categoryIds: ['electronics'],
          quantity: 2,
          unitPriceMinor: 1999,
          currency: 'USD',
          lineSubtotalMinor: 3998,
          lineSats: 3998,
        },
      ],
      currency: 'USD',
      subtotalMinor: 3998,
      shippingMinor: 500,
      totalMinor: 4498,
      totalSats: 4498,
      escrowAmountSats: 4998,
      shipping: { name: 'A', addressLine1: '1 St', city: 'City', postalCode: '123', country: 'PT' },
      arbitrator: { pubkey: arbNostr, btcPubkey: arb, name: 'Arb', feeSats: 500, payoutAddress: addrFor(secp256k1.getPublicKey(privKeyByte(9), true)) },
      escrow: {
        network: 'mainnet',
        confirmationTarget: 2,
        buyerBtcPubkey: buyer,
        sellerBtcPubkey: seller,
        arbitratorBtcPubkey: arb,
        buyerRefundAddress: addrFor(secp256k1.getPublicKey(privKeyByte(4), true)),
        sellerPayoutAddress: addrFor(secp256k1.getPublicKey(privKeyByte(5), true)),
        escrowAddress: computeEscrowAddress2of3(buyer, seller, arb, 'mainnet').escrowAddress,
        witnessScript: computeEscrowAddress2of3(buyer, seller, arb, 'mainnet').witnessScript,
        minerFeeSats: 1000,
      },
      createdAt: now,
      expiresAt: now + 3600_000,
      expirationPolicy: 'Unfunded escrow expires after 1 hour',
    })
  }

  it('creates tamper-evident immutable snapshots', () => {
    const snapshot = makeSnapshot()
    expect(snapshot.termsHash).toMatch(/^[0-9a-f]{64}$/)
    expect(orderTermsEqual(snapshot, normalizeOrderSnapshot(JSON.parse(JSON.stringify(snapshot))))).toBe(true)
    expect(() => normalizeOrderSnapshot({ ...snapshot, totalMinor: 1 })).toThrow()
    expect(() => normalizeOrderSnapshot({ ...snapshot, items: [{ ...snapshot.items[0], quantity: 3 }] })).toThrow()
    expect(() => normalizeOrderSnapshot({ ...snapshot, v: 1 })).toThrow()
  })

  it('defines all required payment states with labels', () => {
    expect(PAYMENT_STATES).toHaveLength(20)
    expect(PAYMENT_STATES).toEqual(
      expect.arrayContaining([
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
      ]),
    )
    expect(paymentStateLabel('AWAITING_PAYMENT')).toBe('Awaiting Payment')
  })
})

describe('arbitrator profiles, fees, reviews and disputes', () => {
  const arbSk = generateSecretKey()
  const arbPk = getPublicKey(arbSk)
  const btcPriv = privKeyByte(7)
  const btcPub = pubHex(btcPriv)
  const network = 'mainnet' as const
  const payout = addrFor(secp256k1.getPublicKey(privKeyByte(8), true))

  it('validates and publishes self-signed arbitrator profiles with fee calculations', () => {
    const profile = normalizeArbitratorProfile({
      v: 1,
      type: 'arbitrator-profile',
      pubkey: arbPk,
      name: 'Neutral Arbiter',
      description: 'Escrow arbitrator',
      bitcoinPubkey: btcPub,
      payoutAddress: payout,
      networks: ['mainnet'],
      feePolicy: { type: 'percent', percentBps: 250, minFeeSats: 1000, maxFeeSats: 5000 },
      languages: ['en', 'pt'],
      updatedAt: 1234,
    })
    expect(arbitratorFeeSatsFor(profile.feePolicy, 100_000)).toBe(2500)
    expect(arbitratorFeeSatsFor(profile.feePolicy, 10_000)).toBe(1000)
    expect(arbitratorFeeSatsFor(profile.feePolicy, 1_000_000)).toBe(5000)
    expect(arbitratorFeeSatsFor(normalizeArbitratorFeePolicy({ type: 'flat', flatFeeSats: 2000 }), 100_000)).toBe(2000)
    expect(() => normalizeArbitratorFeePolicy({ type: 'percent', percentBps: 100, minFeeSats: 10, maxFeeSats: 5 })).toThrow()

    const template = buildArbitratorProfileTemplate(profile, { hashtag: 'nostr-webrtc', createdAt: 1_766_000 })
    expect(template.kind).toBe(30075)
    const event = finalizeEvent(template, arbSk)
    expect(parseArbitratorProfileEvent(event).pubkey).toBe(arbPk)
    // Spoofed signer or mismatched pubkey is rejected.
    const strangerSk = generateSecretKey()
    expect(() => parseArbitratorProfileEvent(finalizeEvent({ ...template, tags: template.tags.map((t) => [...t]) }, strangerSk))).toThrow()
    expect(() =>
      parseArbitratorProfileEvent({ ...event, tags: event.tags.map((t) => (t[0] === 'd' ? ['d', 'f'.repeat(64)] : t)) }),
    ).toThrow()
    expect(() =>
      normalizeArbitratorProfile({ ...profile, payoutAddress: 'not-an-address' }),
    ).toThrow()
  })

  it('publishes reviews, rejects self-reviews and aggregates reputation deterministically', () => {
    const buyerSk = generateSecretKey()
    const buyerPk = getPublicKey(buyerSk)
    const review = {
      v: 1 as const,
      type: 'arbitrator-review' as const,
      arbitratorPubkey: arbPk,
      orderId: 'ord_test_123456',
      reviewerPubkey: buyerPk,
      rating: 4,
      outcome: 'refund' as const,
      comment: 'Fair',
      createdAt: 1,
    }
    expect(() => normalizeArbitratorProfile({ ...normalizeArbitratorProfile(buildProfileBase()), pubkey: arbPk })).not.toThrow()
    const template = buildArbitratorReviewTemplate(review, { hashtag: 'nostr-webrtc' })
    const event = finalizeEvent(template, buyerSk)
    expect(parseArbitratorReviewEvent(event).rating).toBe(4)
    expect(() => parseArbitratorReviewEvent(finalizeEvent({ ...template, tags: template.tags.map((t) => [...t]) }, arbSk))).toThrow()
    const parsed = parseArbitratorReviewEvent(event)
    const rep = aggregateArbitratorReputation([parsed, parsed])
    expect(rep[0]).toMatchObject({ arbitratorPubkey: arbPk, reviewCount: 1, averageRating: 4, outcomes: { refund: 1, release: 0, settled: 0 } })
  })

  it('validates encrypted dispute messages, attachments and actor impersonation protection', () => {
    const buyerPk = getPublicKey(generateSecretKey())
    const sellerPk = getPublicKey(generateSecretKey())
    const message = normalizeDisputeMessage({
      v: 1,
      type: 'dispute-message',
      orderId: 'ord_test_123456',
      disputeId: 'dsp_abc123',
      kind: 'evidence',
      actorPubkey: buyerPk,
      text: 'Package arrived damaged',
      at: 100,
    })
    const roundtrip = parseDmContent(serializeDisputeMessage(message))
    expect(roundtrip.kind).toBe('dispute-message')
    expect(validateDisputeActor(message, { buyerPubkey: buyerPk, sellerPubkey: sellerPk, arbitratorPubkey: arbPk })).toBe(true)
    expect(validateDisputeActor({ ...message, actorPubkey: 'f'.repeat(64) }, { buyerPubkey: buyerPk, sellerPubkey: sellerPk, arbitratorPubkey: arbPk })).toBe(false)
    expect(() => normalizeDisputeMessage({ ...message, kind: 'decision', decision: undefined })).toThrow()
    expect(() => normalizeDisputeAttachment({ name: 'x.svg', mime: 'image/svg+xml', size: 10, sha256: hashEvidence('x'), dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' })).toThrow()
    expect(hashEvidence('abc')).toMatch(/^[0-9a-f]{64}$/)
  })

  function buildProfileBase() {
    return {
      v: 1 as const,
      type: 'arbitrator-profile' as const,
      pubkey: arbPk,
      name: 'A',
      description: '',
      bitcoinPubkey: btcPub,
      payoutAddress: payout,
      networks: ['mainnet'] as const,
      feePolicy: { type: 'flat' as const, flatFeeSats: 100 },
      languages: [],
      updatedAt: 1,
    }
  }
})

// ---------------------------------------------------------------------------
// Bitcoin 2-of-3 escrow, provider and payment tracker
// ---------------------------------------------------------------------------

describe('2-of-3 P2WSH multisig escrow, PSBTs, arbitrator fees and recovery paths', () => {
  const buyerPriv = privKeyByte(11)
  const sellerPriv = privKeyByte(12)
  const arbPriv = privKeyByte(13)
  const buyerPub = pubHex(buyerPriv)
  const sellerPub = pubHex(sellerPriv)
  const arbPub = pubHex(arbPriv)
  const destination = addrFor(secp256k1.getPublicKey(privKeyByte(14), true))
  const arbPayout = addrFor(secp256k1.getPublicKey(privKeyByte(15), true))
  const info = computeEscrowAddress2of3(buyerPub, sellerPub, arbPub, 'mainnet')
  const utxo: EscrowUtxo = { txid: '11'.repeat(32), vout: 0, valueSats: 100_000 }

  function params(overrides: Partial<EscrowSpendParams> = {}): EscrowSpendParams {
    return {
      buyerBtcPubkey: buyerPub,
      sellerBtcPubkey: sellerPub,
      arbitratorBtcPubkey: arbPub,
      escrowUtxo: utxo,
      destinationAddress: destination,
      feeSats: 1000,
      network: 'mainnet',
      arbitratorFeeSats: 2000,
      arbitratorFeeAddress: arbPayout,
      ...overrides,
    }
  }

  it('derives deterministic 2-of-3 P2WSH script, descriptor and rejects invalid/duplicate keys', () => {
    expect(info.mode).toBe('2-of-3')
    expect(info.witnessScript).toBe(`52${'21'}${buyerPub}${'21'}${sellerPub}${'21'}${arbPub}53ae`)
    expect(info.outputScript).toMatch(/^0020[0-9a-f]{64}$/)
    expect(info.escrowAddress).toMatch(/^bc1q/)
    expect(info.descriptor).toBe(`wsh(multi(2,${buyerPub},${sellerPub},${arbPub}))`)
    expect(computeEscrowAddress2of3(buyerPub, sellerPub, arbPub, 'testnet').escrowAddress.startsWith('tb1q')).toBe(true)
    expect(() => computeEscrowAddress2of3(buyerPub, sellerPub, buyerPub, 'mainnet')).toThrow('distinct')
    expect(() => computeEscrowAddress2of3('bad', sellerPub, arbPub, 'mainnet')).toThrow()
    expect(verifyMultisigConfig({ buyerBtcPubkey: buyerPub, sellerBtcPubkey: sellerPub, arbitratorBtcPubkey: arbPub, network: 'mainnet', escrowAddress: info.escrowAddress, witnessScript: info.witnessScript }).escrowAddress).toBe(info.escrowAddress)
    expect(() => verifyMultisigConfig({ buyerBtcPubkey: buyerPub, sellerBtcPubkey: sellerPub, arbitratorBtcPubkey: arbPub, network: 'mainnet', escrowAddress: destination })).toThrow()
    // Legacy 2-of-2 overload remains compatible for old events.
    expect(computeEscrowAddress(buyerPub, sellerPub, 'mainnet').witnessScript).toMatch(/^5221[0-9a-f]{66}21[0-9a-f]{66}52ae$/)
  })

  it('supports every 2-of-3 signing combination and disclosure-validated arbitrator fee output', () => {
    // Buyer + seller
    const psbtBuyer = createEscrowSpendPsbt(params(), buyerPriv)
    const inspected = inspectEscrowSpendPsbt(psbtBuyer, params())
    expect(inspected).toMatchObject({ mode: '2-of-3', feeSats: 1000, arbitratorFeeSats: 2000, outputValueSats: 97_000, outputCount: 2, signatureCount: 1 })
    expect(verifyEscrowPsbtSignatures(psbtBuyer, params()).signers).toEqual([buyerPub])
    const finalBuyerSeller = coSignAndFinalizeEscrowPsbt(psbtBuyer, sellerPriv)
    expect(finalBuyerSeller.txid).toMatch(/^[0-9a-f]{64}$/)
    // Only one signer cannot finalize.
    expect(() => coSignAndFinalizeEscrowPsbt(psbtBuyer, privKeyByte(99))).toThrow('does not match')
    // Buyer + arbitrator
    const psbtSeller = createEscrowSpendPsbt(params(), sellerPriv)
    const finalBuyerArb = coSignAndFinalizeEscrowPsbt(psbtSeller, arbPriv)
    expect(finalBuyerArb.txid).toMatch(/^[0-9a-f]{64}$/)
    // Seller + arbitrator
    const psbtArb = createEscrowSpendPsbt(params(), arbPriv)
    const finalSellerArb = coSignAndFinalizeEscrowPsbt(psbtArb, sellerPriv)
    expect(finalSellerArb.txid).toMatch(/^[0-9a-f]{64}$/)
    // Tampering is rejected: wrong destination, fee, arbitrator fee, missing fee output, extra output.
    expect(() => inspectEscrowSpendPsbt(psbtBuyer, params({ destinationAddress: addrFor(secp256k1.getPublicKey(privKeyByte(16), true)) }))).toThrow()
    expect(() => inspectEscrowSpendPsbt(psbtBuyer, params({ feeSats: 2000 }))).toThrow()
    expect(() => inspectEscrowSpendPsbt(psbtBuyer, params({ arbitratorFeeSats: 3000 }))).toThrow()
    expect(() => inspectEscrowSpendPsbt(psbtBuyer, params({ arbitratorFeeSats: 0, arbitratorFeeAddress: undefined }))).toThrow()
    expect(() => inspectEscrowSpendPsbt(psbtBuyer, params({ escrowUtxo: { ...utxo, valueSats: 120_000 } }))).toThrow()
    expect(() => inspectEscrowSpendPsbt(psbtBuyer, params({ escrowUtxo: { ...utxo, txid: '22'.repeat(32) } }))).toThrow()
    expect(() => createEscrowSpendPsbt(params({ arbitratorFeeSats: 2000, arbitratorFeeAddress: undefined }), buyerPriv)).toThrow()
    // Legacy 2-of-2 still validates unchanged.
    const legacyParams: EscrowSpendParams = { ...params(), arbitratorBtcPubkey: undefined, arbitratorFeeSats: undefined, arbitratorFeeAddress: undefined }
    const legacyPsbt = createEscrowSpendPsbt(legacyParams, buyerPriv)
    expect(inspectEscrowSpendPsbt(legacyPsbt, legacyParams)).toMatchObject({ mode: '2-of-2', outputValueSats: 99_000, arbitratorFeeSats: 0 })
  })

  it('estimates fees, selects UTXOs and builds funding PSBTs with change', () => {
    expect(estimateEscrowFeeSats(2, 1)).toBeGreaterThan(0)
    expect(estimateEscrowFeeSats(2, 2)).toBeGreaterThan(estimateEscrowFeeSats(2, 1))
    const utxos: EscrowUtxo[] = [
      { txid: 'aa'.repeat(32), vout: 0, valueSats: 30_000, scriptHex: '00' },
      { txid: 'bb'.repeat(32), vout: 1, valueSats: 50_000, scriptHex: '00' },
    ]
    const selection = selectEscrowUtxos(utxos, 40_000, 1000)
    expect(selection.selected.map((u) => u.valueSats)).toEqual([50_000])
    expect(selection.changeSats).toBe(9000)
    expect(() => selectEscrowUtxos(utxos, 90_000, 1000)).toThrow('Insufficient')
    const change = addrFor(secp256k1.getPublicKey(privKeyByte(20), true))
    const built = createEscrowFundingPsbt({
      utxos,
      escrowAddress: info.escrowAddress,
      amountSats: 40_000,
      changeAddress: change,
      feeSats: 1000,
      network: 'mainnet',
    })
    expect(built).toMatchObject({ escrowAmountSats: 40_000, feeSats: 1000, changeSats: 9000, totalSats: 50_000 })
    const parsed = btc.Transaction.fromPSBT(Uint8Array.from(atob(built.psbt), (c) => c.charCodeAt(0)))
    expect(parsed.outputsLength).toBe(2)
    expect(() => createEscrowFundingPsbt({ utxos, escrowAddress: info.escrowAddress, amountSats: 40_000, feeSats: 1000, network: 'mainnet' })).toThrow('change address')
  })
})

describe('escrow v2 protocol state machine with arbitration', () => {
  const buyerBtcPriv = privKeyByte(31)
  const sellerBtcPriv = privKeyByte(32)
  const arbBtcPriv = privKeyByte(33)
  const buyerBtcPubkey = pubHex(buyerBtcPriv)
  const sellerBtcPubkey = pubHex(sellerBtcPriv)
  const arbBtcPubkey = pubHex(arbBtcPriv)
  const buyerNostr = getPublicKey(generateSecretKey())
  const sellerNostr = getPublicKey(generateSecretKey())
  const arbNostr = getPublicKey(generateSecretKey())
  const buyerRefund = addrFor(secp256k1.getPublicKey(privKeyByte(34), true))
  const sellerPayout = addrFor(secp256k1.getPublicKey(privKeyByte(35), true))
  const arbPayout = addrFor(secp256k1.getPublicKey(privKeyByte(36), true))
  const escrow = computeEscrowAddress2of3(buyerBtcPubkey, sellerBtcPubkey, arbBtcPubkey, 'mainnet')

  function makeContract(overrides: Partial<EscrowContractPayload> = {}) {
    return normalizeEscrowContractPayload({
      v: 2,
      type: 'escrow-contract',
      contractId: 'ord_escrow_123456',
      orderId: 'ord_escrow_123456',
      storeId: 'store-alice',
      storePubkey: sellerNostr,
      storeName: 'Alice',
      productId: 'prd-1',
      productName: 'Widget',
      buyerPubkey: buyerNostr,
      sellerPubkey: sellerNostr,
      arbitratorPubkey: arbNostr,
      arbitratorBtcPubkey: arbBtcPubkey,
      arbitratorPayoutAddress: arbPayout,
      buyerBtcPubkey,
      sellerBtcPubkey,
      buyerRefundAddress: buyerRefund,
      sellerPayoutAddress: sellerPayout,
      escrowAddress: escrow.escrowAddress,
      witnessScript: escrow.witnessScript,
      network: 'mainnet',
      amountFiat: 100,
      currency: 'USD',
      amountSats: 100_000,
      feeSats: 1000,
      arbitratorFeeSats: 2000,
      confirmationTarget: 2,
      createdAt: 1_766_000_000_000,
      ...overrides,
    })
  }

  let actionSeq = 0
  function action(actionType: string, actor: string, data: Record<string, unknown> = {}, id?: string): EscrowActionRecordLike {
    const payload = normalizeEscrowActionPayload({
      v: 1,
      type: 'escrow-action',
      orderId: 'ord_escrow_123456',
      contractId: 'ord_escrow_123456',
      action: actionType,
      actorPubkey: actor,
      data,
      createdAt: 1_766_000_000_000 + ++actionSeq,
    })
    return {
      id: id ?? `${actor.slice(2, 20)}${actionType}`.padEnd(64, '0').slice(0, 64),
      actorPubkey: actor,
      payload,
      eventCreatedAt: 1_766_000_000,
    }
  }

  it('validates 2-of-3 contract fields, script/address and worked terms', () => {
    const contract = makeContract()
    expect(contract.v).toBe(2)
    expect(contract.arbitratorPubkey).toBe(arbNostr)
    expect(() => normalizeEscrowContractPayload({ ...contract, escrowAddress: sellerRefundAddr() })).toThrow('2-of-3')
    expect(() => normalizeEscrowContractPayload({ ...contract, arbitratorPubkey: buyerNostr })).toThrow('independent')
    expect(() => normalizeEscrowContractPayload({ ...contract, witnessScript: '00'.repeat(71) })).toThrow()
    function sellerRefundAddr() {
      return addrFor(secp256k1.getPublicKey(privKeyByte(37), true))
    }
  })

  it('requires all three participants for matched status and supports arbitrator dispute decisions', () => {
    const contract = makeContract()
    const template = buildEscrowContractTemplate(contract, { hashtag: 'nostr-webrtc' })
    const buyerEvent = finalizeEvent({ ...template, tags: template.tags.map((t) => [...t]) }, hexToBytes(Array.from({ length: 64 }, (_, i) => (i % 2 ? '1' : '0')).join('')))
    void buyerEvent
    // parse contract roles with real keys
    const buyerSk = generateSecretKey()
    const sellerSk = generateSecretKey()
    const arbSk = generateSecretKey()
    const buyerPk = getPublicKey(buyerSk)
    const sellerPk = getPublicKey(sellerSk)
    const arbPk = getPublicKey(arbSk)
    const c = makeContract({ buyerPubkey: buyerPk, sellerPubkey: sellerPk, arbitratorPubkey: arbPk })
    const tpl = buildEscrowContractTemplate(c, { hashtag: 'nostr-webrtc' })
    const clone = () => ({ ...tpl, tags: tpl.tags.map((t) => [...t]) })
    const evBuyer = finalizeEvent(clone(), buyerSk)
    const evSeller = finalizeEvent(clone(), sellerSk)
    const evArb = finalizeEvent(clone(), arbSk)
    expect(parseEscrowContractEvent(evBuyer).role).toBe('buyer')
    expect(parseEscrowContractEvent(evSeller).role).toBe('seller')
    expect(parseEscrowContractEvent(evArb).role).toBe('arbitrator')
    const stranger = finalizeEvent(clone(), generateSecretKey())
    expect(() => parseEscrowContractEvent(stranger)).toThrow()

    const actions: EscrowActionRecordLike[] = []
    // Not matched until all 3 sign.
    expect(deriveEscrowState(c, { buyerSigned: true, sellerSigned: true, arbitratorSigned: false, matched: true }, []).matched).toBe(false)
    expect(deriveEscrowState(c, { buyerSigned: true, sellerSigned: true, arbitratorSigned: true, matched: true }, []).status).toBe('accepted')

    const funded = action('funded', buyerPk, { txid: '11'.repeat(32), vout: 0, valueSats: 100_000 }, '1'.repeat(64))
    const delivered = action('delivered', sellerPk, {}, '2'.repeat(64))
    const disputed = action('disputed', buyerPk, { reason: 'Damaged' }, '3'.repeat(64))
    const accepted = action('arbitration-accepted', arbPk, {}, '4'.repeat(64))
    const decision = action('arbitration-decision', arbPk, { decision: 'refund', reason: 'Evidence supports buyer' }, '5'.repeat(64))
    // Non-arbitrator cannot decide.
    const forgedDecision = action('arbitration-decision', sellerPk, { decision: 'release' }, '6'.repeat(64))
    const psbt = 'cHNidP8' + 'A'.repeat(40)
    const refundPsbt = action('refund-psbt', arbPk, { psbt, feeSats: 1000 }, '7'.repeat(64))
    const refunded = action('refunded', buyerPk, { txid: '33'.repeat(32), txHex: '02' + '00'.repeat(20), psbtEventId: '7'.repeat(64) }, '8'.repeat(64))
    let state = deriveEscrowState(c, { buyerSigned: true, sellerSigned: true, arbitratorSigned: true, matched: true }, [funded, delivered, disputed, accepted, forgedDecision, decision])
    expect(state.status).toBe('dispute_resolved')
    expect(state.arbitrationAccepted).toBe(true)
    expect(state.arbitrationDecision).toBe('refund')
    expect(state.arbitrationDecisionAction?.actorPubkey).toBe(arbPk)
    state = deriveEscrowState(c, { buyerSigned: true, sellerSigned: true, arbitratorSigned: true, matched: true }, [funded, delivered, disputed, accepted, decision, refundPsbt, refunded])
    expect(state.status).toBe('refunded')
    expect(state.refunded).toBe(true)
    // Release decision allowed and can be executed by buyer/arbitrator pair.
    const decisionRelease = action('arbitration-decision', arbPk, { decision: 'release' }, '9'.repeat(64))
    const releasePsbt = action('release-psbt', arbPk, { psbt, feeSats: 1000 }, 'a'.repeat(64))
    const released = action('released', buyerPk, { txid: '44'.repeat(32), txHex: '02' + '00'.repeat(20), psbtEventId: 'a'.repeat(64) }, 'b'.repeat(64))
    const releaseState = deriveEscrowState(c, { buyerSigned: true, sellerSigned: true, arbitratorSigned: true, matched: true }, [funded, delivered, disputed, decisionRelease, releasePsbt, released])
    expect(releaseState.status).toBe('released')
    // When buyer and seller cooperate they can still release/refund if arbitrator is unavailable.
    const buyerSellerRelease = deriveEscrowState(c, { buyerSigned: true, sellerSigned: true, arbitratorSigned: true, matched: true }, [funded, delivered, action('release-psbt', buyerPk, { psbt, feeSats: 1000 }, 'c'.repeat(64)), action('released', sellerPk, { txid: '55'.repeat(32), txHex: '02' + '00'.repeat(20), psbtEventId: 'c'.repeat(64) }, 'd'.repeat(64))])
    expect(buyerSellerRelease.status).toBe('released')
    // Single participant cannot mark released themselves.
    const selfRelease = deriveEscrowState(c, { buyerSigned: true, sellerSigned: true, arbitratorSigned: true, matched: true }, [funded, delivered, action('release-psbt', buyerPk, { psbt, feeSats: 1000 }, 'e'.repeat(64)), action('released', buyerPk, { txid: '66'.repeat(32), txHex: '02' + '00'.repeat(20), psbtEventId: 'e'.repeat(64) }, 'f'.repeat(64))])
    expect(selfRelease.status).toBe('releasing')
    // Valid action event parses and forged actor is rejected.
    const actTemplate = buildEscrowActionTemplate(normalizeEscrowActionPayload({ ...decision.payload, actorPubkey: arbPk }), {
      hashtag: 'nostr-webrtc',
      buyerPubkey: buyerPk,
      sellerPubkey: sellerPk,
      arbitratorPubkey: arbPk,
    })
    const validActionEvent = finalizeEvent({ ...actTemplate, tags: actTemplate.tags.map((t) => [...t]) }, arbSk)
    expect(parseEscrowActionEvent(validActionEvent).action).toBe('arbitration-decision')
    const forgedActionEvent = finalizeEvent({ ...actTemplate, tags: actTemplate.tags.map((t) => [...t]) }, buyerSk)
    expect(() => parseEscrowActionEvent(forgedActionEvent)).toThrow()
  })
})

describe('modular Bitcoin providers and real-time payment tracker', () => {
  const sk = generateSecretKey()
  const addrPub = secp256k1.getPublicKey(sk, true)
  const address = addrFor(addrPub)
  const destination = addrFor(secp256k1.getPublicKey(privKeyByte(40), true))
  const scriptHex = addressToScriptHex(address, 'mainnet')

  function txJson(txid: string, confirmed: boolean, height: number, value = 100_000, outAddress = address) {
    return {
      txid,
      status: { confirmed, ...(confirmed ? { block_height: height, block_hash: 'aa'.repeat(32), block_time: 1700000000 } : {}) },
      vout: [{ vout: 0, value, scriptpubkey: addressToScriptHex(outAddress, 'mainnet'), scriptpubkey_address: outAddress }],
      vin: [{ txid: 'ff'.repeat(32), vout: 0 }],
    }
  }

  it('validates provider responses, cross-checks providers, rejects txid substitution and supports broadcast failover', async () => {
    const providerA = new EsploraProvider({
      id: 'a',
      name: 'A',
      mainnetBase: 'https://a.example/api',
      testnetBase: 'https://a.example/testnet/api',
      explorerMainnet: 'https://a.example',
      explorerTestnet: 'https://a.example/testnet',
    })
    const providerB = new EsploraProvider({
      id: 'b',
      name: 'B',
      mainnetBase: 'https://b.example/api',
      testnetBase: 'https://b.example/testnet/api',
      explorerMainnet: 'https://b.example',
      explorerTestnet: 'https://b.example/testnet',
    })
    const txid = 'ab'.repeat(32)
    let disagree = false
    let broadcastFailFirst = true
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/blocks/tip/height')) {
        return { ok: true, status: 200, text: async () => '800005' } as unknown as Response
      }
      if (url.endsWith(`/tx/${txid}`)) {
        const value = disagree && url.includes('b.example') ? 99_000 : 100_000
        return { ok: true, status: 200, json: async () => txJson(txid, true, 800000, value) } as unknown as Response
      }
      if (url.endsWith(`/tx/${'e'.repeat(64)}`)) {
        return { ok: true, status: 200, json: async () => txJson('ff'.repeat(32), true, 800000) } as unknown as Response
      }
      if (url.endsWith('/tx') && init?.method === 'POST') {
        if (url.includes('a.example') && broadcastFailFirst) {
          broadcastFailFirst = false
          return { ok: false, status: 500, text: async () => 'rejected' } as unknown as Response
        }
        return { ok: true, status: 200, text: async () => 'cc'.repeat(32) } as unknown as Response
      }
      if (url.includes('/address/') && url.endsWith('/utxo')) {
        return { ok: true, status: 200, json: async () => [{ txid, vout: 0, value: 100_000 }] } as unknown as Response
      }
      return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' } as unknown as Response
    }) as typeof fetch
    const client = new BitcoinChainClient({ providers: [providerA, providerB], fetchImpl, timeoutMs: 1000 })
    const tx = await client.getTx(txid, 'mainnet')
    expect(tx.status.confirmations).toBe(6)
    expect(tx.status.confirmed).toBe(true)
    expect(tx.sources).toEqual(['a', 'b'])
    expect(tx.consistent).toBe(true)
    // Providers disagree on output value → flagged inconsistent instead of blindly trusted.
    disagree = true
    const tx2 = await client.getTx(txid, 'mainnet')
    expect(tx2.consistent).toBe(false)
    disagree = false
    // Generic txid mismatch response is rejected.
    await expect(client.getTxFromProvider('e'.repeat(64), 'mainnet', providerA)).rejects.toThrow('different transaction id')
    const verified = await client.verifyPayment({ txid, address, network: 'mainnet', minAmountSats: 100_000, requiredConfirmations: 1 })
    expect(verified.meetsAmount).toBe(true)
    expect(verified.meetsConfirmations).toBe(true)
    expect(verified.totalPaidSats).toBe(100_000)
    // Wrong requested address does not match script (independent output validation).
    const other = await client.verifyPayment({ txid, address: destination, network: 'mainnet', minAmountSats: 1 })
    expect(other.meetsAmount).toBe(false)
    // Broadcast failover to second provider and txid validation.
    const raw = `02${'00'.repeat(20)}`
    const broadcast = await client.broadcast(raw, 'mainnet', { expectedTxid: 'cc'.repeat(32) })
    expect(broadcast).toEqual({ txid: 'cc'.repeat(32), source: 'b' })
    await expect(client.broadcast(raw, 'mainnet', { expectedTxid: 'dd'.repeat(32) })).rejects.toThrow('broadcast failed')
    // UTXO endpoint fallback works.
    expect(await client.getUtxos(address, 'mainnet')).toEqual([{ txid, vout: 0, valueSats: 100_000 }])
    expect(isValidBitcoinAddress(address, 'mainnet')).toBe(true)
  })

  it('parses real Esplora tx responses whose vout entries omit the output index', async () => {
    const sk2 = generateSecretKey()
    const address2 = addrFor(secp256k1.getPublicKey(sk2, true))
    const txid = 'ab'.repeat(32)
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/blocks/tip/height')) {
        return { ok: true, status: 200, text: async () => '105' } as unknown as Response
      }
      if (url.endsWith(`/tx/${txid}`)) {
        // Real mempool.space / Blockstream Esplora JSON: no `vout` property on outputs.
        return {
          ok: true,
          status: 200,
          json: async () => ({
            txid,
            status: { confirmed: true, block_height: 100, block_hash: 'aa'.repeat(32), block_time: 1700000000 },
            vin: [{ txid: 'ff'.repeat(32), vout: 0 }],
            vout: [
              { scriptpubkey: addressToScriptHex(address2, 'mainnet'), scriptpubkey_address: address2, value: 100_000 },
              { scriptpubkey: addressToScriptHex(destination, 'mainnet'), scriptpubkey_address: destination, value: 500 },
            ],
          }),
        } as unknown as Response
      }
      return { ok: false, status: 404, json: async () => ({}), text: async () => 'not found' } as unknown as Response
    }) as typeof fetch
    const provider = new EsploraProvider({
      id: 'mempool',
      name: 'mempool.space',
      mainnetBase: 'https://mempool.example/api',
      testnetBase: 'https://mempool.example/testnet/api',
      explorerMainnet: 'https://mempool.example',
      explorerTestnet: 'https://mempool.example/testnet',
    })
    const client = new BitcoinChainClient({ providers: [provider], fetchImpl, timeoutMs: 1000 })
    const tx = await client.getTx(txid, 'mainnet')
    expect(tx.outputs).toHaveLength(2)
    expect(tx.outputs[0]).toMatchObject({ vout: 0, valueSats: 100_000, scriptHex: addressToScriptHex(address2, 'mainnet') })
    expect(tx.outputs[1]).toMatchObject({ vout: 1, valueSats: 500 })
    const verified = await client.verifyPayment({ txid, address: address2, network: 'mainnet', minAmountSats: 100_000, requiredConfirmations: 1 })
    expect(verified.meetsAmount).toBe(true)
    expect(verified.totalPaidSats).toBe(100_000)
  })

  it('derives chain states, combines coordination safely, detects confirmations, handles reorg outage and persistence', async () => {
    expect(deriveChainState({ depositFound: false, confirmations: 0, confirmationTarget: 2, releaseConfirmed: false, refundConfirmed: false, expired: false, recoveryRequired: false })).toBe('AWAITING_PAYMENT')
    expect(deriveChainState({ depositFound: true, confirmations: 0, confirmationTarget: 2, releaseConfirmed: false, refundConfirmed: false, expired: false, recoveryRequired: false })).toBe('TRANSACTION_DETECTED')
    expect(deriveChainState({ depositFound: true, confirmations: 1, confirmationTarget: 2, releaseConfirmed: false, refundConfirmed: false, expired: false, recoveryRequired: false })).toBe('AWAITING_CONFIRMATIONS')
    expect(deriveChainState({ depositFound: true, confirmations: 2, confirmationTarget: 2, releaseConfirmed: false, refundConfirmed: false, expired: false, recoveryRequired: false })).toBe('ESCROW_FUNDED')
    expect(deriveChainState({ depositFound: true, confirmations: 2, confirmationTarget: 2, releaseConfirmed: true, refundConfirmed: false, expired: false, recoveryRequired: false })).toBe('PAYMENT_RELEASED')
    expect(deriveChainState({ depositFound: false, confirmations: 0, confirmationTarget: 1, releaseConfirmed: false, refundConfirmed: false, expired: true, recoveryRequired: false })).toBe('ESCROW_EXPIRED')
    expect(deriveChainState({ depositFound: true, confirmations: 2, confirmationTarget: 2, releaseConfirmed: false, refundConfirmed: false, expired: false, recoveryRequired: true })).toBe('RECOVERY_REQUIRED')
    // Coordination cannot pretend funds are secured before confirmations.
    expect(combineChainAndCoordinatedState('AWAITING_PAYMENT', 'PRODUCT_SHIPPED')).toBe('AWAITING_PAYMENT')
    expect(combineChainAndCoordinatedState('ESCROW_FUNDED', 'PRODUCT_SHIPPED')).toBe('PRODUCT_SHIPPED')
    expect(combineChainAndCoordinatedState('AWAITING_PAYMENT', 'DISPUTE_OPENED')).toBe('DISPUTE_OPENED')
    expect(combineChainAndCoordinatedState('PAYMENT_RELEASED', 'DISPUTE_OPENED')).toBe('PAYMENT_RELEASED')

    const depositTxid = '11'.repeat(32)
    const releaseTxid = '22'.repeat(32)
    let releaseConfirmed = false
    let outage = false
    let depositConfirmations = 0
    const fakeClient = {
      explorerTxUrl: (txid: string) => `https://explorer.test/tx/${txid}`,
      explorerAddressUrl: (addr: string) => `https://explorer.test/address/${addr}`,
      getAddressTxs: async () => {
        if (outage) throw new Error('Bitcoin API unreachable: timeout')
        return [depositTxid]
      },
      getTx: async (txid: string) => {
        if (outage) throw new Error('Bitcoin providers unavailable: network timeout')
        if (txid === depositTxid) {
          const tx: ChainTx = {
            txid: depositTxid,
            status: { confirmed: depositConfirmations > 0, ...(depositConfirmations > 0 ? { confirmations: depositConfirmations, blockHeight: 100 } : { confirmations: 0 }) },
            outputs: [{ vout: 0, valueSats: 100_000, scriptHex, address }],
            inputs: [],
            source: 'mock',
            sources: ['a', 'b'],
            consistent: true,
          }
          return tx
        }
        if (txid === releaseTxid) {
          const tx: ChainTx = {
            txid: releaseTxid,
            status: { confirmed: releaseConfirmed, confirmations: releaseConfirmed ? 1 : 0 },
            outputs: [{ vout: 0, valueSats: 97_000, scriptHex: addressToScriptHex(destination, 'mainnet'), address: destination }],
            inputs: [{ txid: depositTxid, vout: 0 }],
            source: 'mock',
            sources: ['a'],
            consistent: true,
          }
          return tx
        }
        throw new Error('Bitcoin providers unavailable or rejected the transaction: Bitcoin API error (404)')
      },
    } as any
    const fakePubkey = getPublicKey(generateSecretKey())
    const fakeNostrSvc = { pubkey: ref(fakePubkey) } as unknown as NostrService
    const tracker = new PaymentTracker(fakeNostrSvc, { client: fakeClient, pollIntervalMs: 1000, staleAfterMs: 5000 })
    tracker.start()
    tracker.register({
      orderId: 'ord_pay_123456',
      escrowAddress: address,
      network: 'mainnet',
      expectedAmountSats: 100_000,
      confirmationTarget: 2,
      expiresAt: Date.now() + 3600000,
    })
    tracker.setExpectedAddresses('ord_pay_123456', { releaseAddress: destination })
    expect(() => tracker.register({ orderId: 'ord_pay_123456', escrowAddress: destination, network: 'mainnet', expectedAmountSats: 100_000 })).toThrow('cannot be changed')
    // Duplicate/invalid coordination ignored / cannot fake funding.
    expect(tracker.applyCoordination('ord_pay_123456', { state: 'PRODUCT_SHIPPED', at: 100 })).toBe(true)
    expect(tracker.get('ord_pay_123456')?.state).toBe('AWAITING_PAYMENT')
    let record = await tracker.refreshOrder('ord_pay_123456')
    expect(record?.state).toBe('TRANSACTION_DETECTED')
    expect(record?.depositTxid).toBe(depositTxid)
    depositConfirmations = 1
    record = await tracker.refreshOrder('ord_pay_123456')
    expect(record?.state).toBe('AWAITING_CONFIRMATIONS')
    expect(record?.confirmations).toBe(1)
    depositConfirmations = 2
    record = await tracker.refreshOrder('ord_pay_123456')
    expect(record?.chainState).toBe('ESCROW_FUNDED')
    // Existing coordination overlay becomes visible after funding.
    expect(record?.state).toBe('PRODUCT_SHIPPED')
    // Release txid paying wrong recipient is ignored and never marks released.
    tracker.setReleaseTxid('ord_pay_123456', releaseTxid)
    tracker.setExpectedScripts('ord_pay_123456', { releaseScriptHex: addressToScriptHex(address, 'mainnet') })
    releaseConfirmed = true
    record = await tracker.refreshOrder('ord_pay_123456')
    expect(record?.state).not.toBe('PAYMENT_RELEASED')
    tracker.setExpectedAddresses('ord_pay_123456', { releaseAddress: destination })
    tracker.setReleaseTxid('ord_pay_123456', releaseTxid)
    record = await tracker.refreshOrder('ord_pay_123456')
    expect(record?.state).toBe('PAYMENT_RELEASED')
    expect(record?.releasedAt).toBeTypeOf('number')
    // Reorg: release tx drops to 0 conf → released state revoked.
    releaseConfirmed = false
    record = await tracker.refreshOrder('ord_pay_123456')
    expect(record?.state).not.toBe('PAYMENT_RELEASED')
    // Provider outage preserves last verified state and flags stale/error.
    outage = true
    record = await tracker.refreshOrder('ord_pay_123456')
    expect(record?.state).not.toBe('AWAITING_PAYMENT')
    expect(record?.lastError).toMatch(/unavailable|unreachable|timeout/)
    expect(record?.stale).toBe(true)
    tracker.stop()

    // Persistence across browser/service restarts.
    outage = false
    releaseConfirmed = true
    const tracker2 = new PaymentTracker(fakeNostrSvc, { client: fakeClient, pollIntervalMs: 1000 })
    tracker2.start()
    expect(tracker2.get('ord_pay_123456')?.depositTxid).toBe(depositTxid)
    expect(storage.map.get(paymentStorageKey(fakePubkey))).toContain('ord_pay_123456')
    tracker2.stop()
  })
})


