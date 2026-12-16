import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import {
  STORE_MARKERS,
  buildStoreImageTemplate,
  buildStoreOrderTemplate,
  buildStoreTemplate,
  isOrderStatus,
  isPaymentMethod,
  isStoreId,
  normalizeStoreImagePayload,
  normalizeStoreOrderPayload,
  normalizeStorePayload,
  normalizeProduct,
  parseAddress,
  parseStoreEvent,
  parseStoreImageEvent,
  parseStoreOrderEvent,
  storeAddress,
  storeEventIsPrivate,
  storeIdForPubkey,
  storeImageAddress,
  storeOrderAddress,
  type StoreImagePayload,
  type StoreOrderPayload,
  type StorePayload,
} from '../../src/lib/storeProtocol'
import { buildOfferTemplate, normalizeOfferPayload, offerEventIsPrivate, type OfferPayload } from '../../src/lib/protocol'
import { WrongPasswordError, isEnvelopeString } from '../../src/lib/crypto'
import {
  FALLBACK_RATES,
  btcAmount,
  formatBtc,
  formatFiat,
  formatSats,
  paymentUri,
  satsAmount,
} from '../../src/lib/fx'
import { loadCartMeta, removeCartMeta, saveCartMeta } from '../../src/lib/storeService'

const sellerSk = generateSecretKey()
const sellerPk = getPublicKey(sellerSk)
const buyerSk = generateSecretKey()
const buyerPk = getPublicKey(buyerSk)

function makeStorePayload(overrides: Partial<StorePayload> = {}): StorePayload {
  return {
    v: 1,
    type: 'store',
    storeId: storeIdForPubkey(sellerPk),
    name: 'Alice Gadgets',
    description: 'Small electronics paid in BTC.',
    payment: { method: 'lnurl', value: 'alice@wallet.example' },
    defaultCurrency: 'EUR',
    products: [
      {
        id: 'prd-1',
        name: 'USB-C hub',
        description: 'Seven ports',
        category: 'Electronics',
        price: 49.9,
        currency: 'EUR',
        images: [{ id: 'img-1', alt: 'front' }],
        createdAt: 1_766_000_000_000,
      },
      {
        id: 'prd-2',
        name: 'Mechanical keyboard',
        description: 'Hot-swap switches',
        category: 'Electronics',
        price: 120,
        currency: 'USD',
        images: [],
        createdAt: 1_766_000_000_000,
      },
    ],
    createdAt: 1_766_000_000_000,
    updatedAt: 1_766_000_000_000,
    ...overrides,
  }
}

function makeOrderPayload(overrides: Partial<StoreOrderPayload> = {}): StoreOrderPayload {
  return {
    v: 1,
    type: 'store-order',
    orderId: 'ord-abc123',
    storeId: storeIdForPubkey(sellerPk),
    storePubkey: sellerPk,
    productId: 'prd-1',
    status: 'locked',
    buyerName: 'Bob',
    createdAt: 1_766_000_100_000,
    updatedAt: 1_766_000_100_000,
    ...overrides,
  }
}

describe('fx conversion helpers', () => {
  it('converts fiat prices to BTC and sats using the rates table', () => {
    expect(btcAmount(100_000, 'USD')).toBeCloseTo(1, 8)
    expect(btcAmount(FALLBACK_RATES.EUR, 'EUR')).toBeCloseTo(1, 8)
    expect(satsAmount(100_000, 'USD')).toBe(100_000_000)
    expect(formatSats(FALLBACK_RATES.GBP, 'GBP')).toContain('100,000,000 sats')
    expect(formatFiat(49.9, 'EUR')).toContain('49.9')
    expect(formatBtc(FALLBACK_RATES.CHF, 'CHF')).toBe('1 BTC')
    expect(formatBtc(10, 'EUR')).toMatch(/BTC$/)
  })

  it('builds BTC / lightning payment URIs', () => {
    expect(paymentUri({ method: 'lnurl', value: 'alice@wallet.example' }, 100, 'USD')).toBe(
      'lightning:alice@wallet.example',
    )
    expect(paymentUri({ method: 'btc', value: 'bc1qexample' }, 100_000, 'USD')).toBe(
      'bitcoin:bc1qexample?amount=1.00000000',
    )
  })
})

describe('store protocol payloads', () => {
  it('derives one store id per identity and builds addresses', () => {
    expect(storeIdForPubkey(sellerPk)).toBe(`store-${sellerPk.slice(0, 16)}`)
    expect(isStoreId(storeIdForPubkey(sellerPk))).toBe(true)
    expect(isStoreId('x')).toBe(false)
    expect(isPaymentMethod('lnurl')).toBe(true)
    expect(isPaymentMethod('btc')).toBe(true)
    expect(isPaymentMethod('cash')).toBe(false)
    expect(isOrderStatus('locked')).toBe(true)
    expect(isOrderStatus('paid')).toBe(true)
    expect(isOrderStatus('shipped')).toBe(false)
    const addr = storeAddress(sellerPk, 'store-x')
    expect(addr).toBe(`30070:${sellerPk}:store-x`)
    expect(parseAddress(addr)).toEqual({ kind: 30070, pubkey: sellerPk, d: 'store-x' })
    expect(parseAddress(storeImageAddress(sellerPk, 'img-1'))?.kind).toBe(30071)
    expect(parseAddress(storeOrderAddress(buyerPk, 'ord-1'))).toEqual({
      kind: 30072,
      pubkey: buyerPk,
      d: 'ord-1',
    })
    expect(parseAddress('garbage')).toBeNull()
  })

  it('normalizes store payloads, products and currencies', () => {
    const payload = normalizeStorePayload({
      ...makeStorePayload(),
      name: '  Alice   Gadgets  ',
      defaultCurrency: 'GBP',
      location: { lat: 52.520008, lng: 13.404954, label: '  Berlin, Germany  ' },
      products: [
        {
          id: 'prd-1',
          name: '  Hub  ',
          category: 'electronics',
          price: 49.999,
          currency: 'CHF',
          images: [{ id: 'img-1', alt: 'x' }],
          createdAt: 1_700_000_000_000,
        },
        { id: 'bad', name: '', price: 10 },
        { id: 'prd-2', name: 'No currency', category: '  custom   category ', price: 12, currency: 'JPY' },
      ],
    })
    expect(payload.name).toBe('Alice Gadgets')
    expect(payload.products).toHaveLength(2)
    expect(payload.products[0]).toMatchObject({
      name: 'Hub',
      category: 'Electronics',
      price: 50,
      currency: 'CHF',
      createdAt: 1_700_000_000_000,
    })
    // Unknown product currencies fall back to the store default; legacy products get defaults.
    expect(payload.products[1]).toMatchObject({ currency: 'GBP', category: 'Custom Category', createdAt: 0 })
    expect(payload.location).toEqual({ lat: 52.520008, lng: 13.404954, label: 'Berlin, Germany' })
    // Invalid coordinates are ignored rather than rejecting the store.
    expect(normalizeStorePayload({ ...makeStorePayload(), location: { lat: 200, lng: 0 } }).location).toBeUndefined()
    expect(normalizeProduct({ id: 'p', name: 'x', price: -5 }, 'EUR')).toBeNull()
    expect(() => normalizeStorePayload({ ...makeStorePayload(), type: 'nope' })).toThrow()
    expect(() => normalizeStorePayload({ ...makeStorePayload(), payment: { method: 'cash', value: 'x' } })).toThrow()
  })
})

describe('store events (kind 30070)', () => {
  it('publishes and parses a public store in plaintext with store tags', async () => {
    const payload = makeStorePayload()
    const template = await buildStoreTemplate(payload, { isPrivate: false, hashtag: 'nostr-webrtc', createdAt: 1766000000 })
    expect(template.kind).toBe(30070)
    expect(template.tags).toContainEqual(['d', payload.storeId])
    expect(template.tags).toContainEqual(['t', 'nostr-webrtc'])
    expect(template.tags).toContainEqual(['t', STORE_MARKERS.STORE])
    expect(template.tags).toContainEqual(['t', STORE_MARKERS.PUBLIC])
    expect(template.tags).toContainEqual(['subject', 'Alice Gadgets'])
    expect(isEnvelopeString(template.content)).toBe(false)

    const event = finalizeEvent(template, sellerSk)
    const parsed = await parseStoreEvent(event)
    expect(parsed.isPrivate).toBe(false)
    expect(parsed.payload).toEqual(payload)
    expect(storeEventIsPrivate(event)).toBe(false)

    // Wrong d tag is rejected.
    await expect(
      parseStoreEvent({ ...event, tags: event.tags.map((t) => (t[0] === 'd' ? ['d', 'other-store'] : t)) }),
    ).rejects.toThrow('does not match')
    // Unmarked store events are rejected.
    await expect(
      parseStoreEvent({ ...event, tags: event.tags.filter((t) => !(t[0] === 't' && t[1] === STORE_MARKERS.STORE)) }),
    ).rejects.toThrow('marked as a store')
  })

  it('encrypts private stores and hides all metadata, rejecting wrong passwords', async () => {
    const payload = makeStorePayload({ name: 'Secret Shop', description: 'Hidden catalog' })
    const template = await buildStoreTemplate(payload, {
      isPrivate: true,
      password: 'store-secret-pw',
      hashtag: 'nostr-webrtc',
      createdAt: 1766000000,
    })
    expect(isEnvelopeString(template.content)).toBe(true)
    expect(template.content).not.toContain('Secret Shop')
    expect(template.content).not.toContain('USB-C hub')
    expect(template.content).not.toContain('alice@wallet.example')
    expect(template.tags).toContainEqual(['t', STORE_MARKERS.PRIVATE])
    expect(template.tags.some((t) => t[0] === 'subject')).toBe(false)
    expect(template.tags.some((t) => t[0] === 't' && t[1] === STORE_MARKERS.PUBLIC)).toBe(false)

    const event = finalizeEvent(template, sellerSk)
    expect(storeEventIsPrivate(event)).toBe(true)
    await expect(parseStoreEvent(event)).rejects.toThrow('password is required')
    await expect(parseStoreEvent(event, { password: 'wrong-password' })).rejects.toBeInstanceOf(WrongPasswordError)
    const parsed = await parseStoreEvent(event, { password: 'store-secret-pw' })
    expect(parsed.isPrivate).toBe(true)
    expect(parsed.payload).toEqual(payload)
  })
})

describe('store image events (kind 30071)', () => {
  const imagePayload: StoreImagePayload = {
    v: 1,
    type: 'store-image',
    imageId: 'img-1',
    mime: 'image/png',
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
  }

  it('publishes plaintext or encrypted image events and parses them', async () => {
    const publicTemplate = await buildStoreImageTemplate(imagePayload, {
      isPrivate: false,
      hashtag: 'nostr-webrtc',
      createdAt: 1766000010,
    })
    expect(publicTemplate.kind).toBe(30071)
    expect(publicTemplate.tags).toContainEqual(['d', 'img-1'])
    expect(publicTemplate.tags).toContainEqual(['t', STORE_MARKERS.IMAGE])
    expect(JSON.parse(publicTemplate.content)).toEqual(imagePayload)
    const publicEvent = finalizeEvent(publicTemplate, sellerSk)
    expect((await parseStoreImageEvent(publicEvent)).payload).toEqual(imagePayload)

    const privateTemplate = await buildStoreImageTemplate(imagePayload, {
      isPrivate: true,
      password: 'store-secret-pw',
      hashtag: 'nostr-webrtc',
      createdAt: 1766000011,
    })
    expect(isEnvelopeString(privateTemplate.content)).toBe(true)
    expect(privateTemplate.content).not.toContain('data:image/png')
    const privateEvent = finalizeEvent(privateTemplate, sellerSk)
    await expect(parseStoreImageEvent(privateEvent)).rejects.toThrow('password is required')
    await expect(parseStoreImageEvent(privateEvent, { password: 'nope' })).rejects.toBeInstanceOf(WrongPasswordError)
    expect((await parseStoreImageEvent(privateEvent, { password: 'store-secret-pw' })).isPrivate).toBe(true)
  })

  it('rejects invalid image payloads', () => {
    expect(() => normalizeStoreImagePayload({ ...imagePayload, dataUrl: 'javascript:alert(1)' })).toThrow()
    expect(() =>
      normalizeStoreImagePayload({ ...imagePayload, dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }),
    ).toThrow()
    expect(() => normalizeStoreImagePayload({ ...imagePayload, imageId: 'x' })).toThrow()
    expect(normalizeStoreImagePayload(imagePayload)).toEqual(imagePayload)
  })
})

describe('store order events (kind 30072)', () => {
  it('publishes locks and paid updates with p and a tags', () => {
    const payload = makeOrderPayload()
    const template = buildStoreOrderTemplate(payload, { hashtag: 'nostr-webrtc', createdAt: 1766000100 })
    expect(template.kind).toBe(30072)
    expect(template.tags).toContainEqual(['d', payload.orderId])
    expect(template.tags).toContainEqual(['p', sellerPk])
    expect(template.tags).toContainEqual(['a', storeAddress(sellerPk, payload.storeId)])
    expect(template.tags).toContainEqual(['t', STORE_MARKERS.ORDER])
    const event = finalizeEvent(template, buyerSk)
    expect(parseStoreOrderEvent(event)).toEqual(payload)

    const paidTemplate = buildStoreOrderTemplate({ ...payload, status: 'paid', updatedAt: payload.updatedAt + 1000 }, {
      hashtag: 'nostr-webrtc',
      createdAt: 1766000101,
    })
    const paidEvent = finalizeEvent(paidTemplate, buyerSk)
    expect(parseStoreOrderEvent(paidEvent).status).toBe('paid')
  })

  it('rejects malformed or mismatched orders', () => {
    const payload = makeOrderPayload()
    const template = buildStoreOrderTemplate(payload, { hashtag: 'nostr-webrtc' })
    const event = finalizeEvent(template, buyerSk)
    expect(() =>
      parseStoreOrderEvent({
        ...event,
        tags: event.tags.map((t) => (t[0] === 'p' ? ['p', buyerPk] : t)),
      }),
    ).toThrow('p-tag')
    expect(() =>
      parseStoreOrderEvent({
        ...event,
        tags: event.tags.map((t) => (t[0] === 'd' ? ['d', 'other'] : t)),
      }),
    ).toThrow('does not match')
    expect(() => normalizeStoreOrderPayload({ ...payload, status: 'refunded' as never })).toThrow()
    expect(() => normalizeStoreOrderPayload({ ...payload, storePubkey: 'not-hex' })).toThrow()
  })
})

describe('offer store association (public seller rooms)', () => {
  it('tags public store rooms with store-room and store id but hides it in private offers', async () => {
    const payload: OfferPayload = {
      v: 1,
      type: 'offer',
      offerId: 'room-s1',
      roomId: 'room',
      title: 'Alice Gadgets · Public room',
      mode: 'duplex',
      hashtag: 'nostr-webrtc',
      hostName: 'Alice Gadgets',
      caps: { audio: true, video: true, data: true },
      storeId: storeIdForPubkey(sellerPk),
      guestSlots: ['mic', 'cam', 'screen'],
      sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' },
      createdAt: 1766000200000,
    }
    expect(normalizeOfferPayload(payload)).toEqual(payload)

    const publicTemplate = await buildOfferTemplate(payload, {
      isPrivate: false,
      expirationSec: 1766000300,
      createdAt: 1766000200,
    })
    expect(publicTemplate.tags).toContainEqual(['t', 'store-room'])
    expect(publicTemplate.tags).toContainEqual(['store', payload.storeId])
    expect(JSON.parse(publicTemplate.content).storeId).toBe(payload.storeId)

    const privateTemplate = await buildOfferTemplate(payload, {
      isPrivate: true,
      password: 'secret-pass',
      expirationSec: 1766000300,
      createdAt: 1766000201,
    })
    expect(offerEventIsPrivate(finalizeEvent(privateTemplate, sellerSk))).toBe(true)
    expect(privateTemplate.tags.some((t) => t[0] === 'store' || (t[0] === 't' && t[1] === 'store-room'))).toBe(false)
    expect(() => normalizeOfferPayload({ ...payload, storeId: 'bad id!' })).toThrow('storeId')
  })
})

describe('cart metadata cache', () => {
  it('persists, loads and removes per-order cart snapshots', () => {
    const memory = new Map<string, string>()
    const fakeStorage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
    }
    const prev = (globalThis as { localStorage?: unknown }).localStorage
    ;(globalThis as { localStorage: unknown }).localStorage = fakeStorage
    try {
      const meta = {
        productName: 'USB-C hub',
        productDescription: 'Seven ports',
        price: 49.9,
        currency: 'EUR' as const,
        storeName: 'Alice Gadgets',
        payment: { method: 'lnurl' as const, value: 'alice@wallet.example' },
        imageId: 'img-1',
      }
      saveCartMeta(buyerPk, 'ord-1', meta)
      expect(loadCartMeta(buyerPk)['ord-1']).toEqual(meta)
      saveCartMeta(buyerPk, 'ord-2', { ...meta, productName: 'Keyboard' })
      expect(Object.keys(loadCartMeta(buyerPk)).sort()).toEqual(['ord-1', 'ord-2'])
      removeCartMeta(buyerPk, 'ord-1')
      expect(loadCartMeta(buyerPk)).toEqual({ 'ord-2': { ...meta, productName: 'Keyboard' } })
    } finally {
      if (prev === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
      else (globalThis as { localStorage?: unknown }).localStorage = prev
    }
  })
})
