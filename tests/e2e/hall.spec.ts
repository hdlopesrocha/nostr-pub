import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { FAST, createRoom, expectGuestConnected, newClient, openJoinAndSubmit, relayEvents, resetRelay } from './helpers'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const TILE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlZ8AAAAASUVORK5CYII=',
  'base64',
)

async function mockTiles(context: BrowserContext): Promise<void> {
  await context.route('https://tile.openstreetmap.org/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: TILE_PNG }),
  )
}

interface TestProduct {
  id: string
  name: string
  description: string
  category: string
  price: number
  currency: 'EUR' | 'USD' | 'GBP' | 'CHF'
  createdAt: number
}

async function publishStore(
  page: Page,
  input: {
    name: string
    description?: string
    location?: { lat: number; lng: number; label?: string }
    products: TestProduct[]
  },
): Promise<string> {
  const address = await page.evaluate(async (data) => {
    const nw = window.NostrWebRTC
    const pubkey = nw.identity.getPublicKey()
    const payload = {
      v: 1 as const,
      type: 'store' as const,
      storeId: `store-${pubkey.slice(0, 16)}`,
      name: data.name,
      description: data.description ?? 'Catalog test store',
      payment: { method: 'btc' as const, value: 'bc1qteststore' },
      defaultCurrency: 'USD' as const,
      ...(data.location ? { location: data.location } : {}),
      products: data.products.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        category: p.category,
        price: p.price,
        currency: p.currency,
        images: [],
        createdAt: p.createdAt,
      })),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    const saved = await nw.stores.save({
      payload,
      images: {},
      isPrivate: false,
      password: '',
      publishedImageIds: [],
    })
    return saved.address
  }, input)
  return address
}

test.describe('Nostr Pub main page, OSM store location & product catalog', () => {
  test('main page links every tab, app is branded Nostr Pub / P2P, and store map picker sets GPS location', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const seller = await newClient(browser, FAST, '#/')
    await mockTiles(seller.context)
    const page = seller.page

    await expect(page.locator('.brand-text strong')).toHaveText('Nostr Pub 🍻')
    await expect(page).toHaveTitle(/Nostr Pub/)
    // Shared descriptive emblem: top-bar brand mark + web favicon (foamy beer mug, broadcast arcs, conversation dots, Bitcoin coin).
    await expect(page.locator('.brand-mark svg')).toHaveCount(1)
    await expect(page.locator('.brand-mark svg path[d="M40 24 Q54 16 68 24"]')).toHaveCount(1)
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /\/favicon\.svg$/)
    const faviconResponse = await request.get('/favicon.svg')
    expect(faviconResponse.ok()).toBe(true)
    const faviconSvg = await faviconResponse.text()
    expect(faviconSvg).toContain('M40 24 Q54 16 68 24')
    expect(faviconSvg).toContain('M75.8 71.2 v11.6')
    expect(faviconSvg).toContain('M72 54 h4 a8 8 0 0 1 0 16 h-4')
    await expect(page.locator('.home-view')).toBeVisible()
    await expect(page.locator('.home-view .hero-title')).toContainText('Welcome to Nostr Pub 🍻')
    await expect(page.locator('.home-view .hero-tagline')).toContainText('Your place to meet, hang out and talk. Powered by Nostr.')
    const navLabels = await page.locator('.nav-tab').allInnerTexts()
    expect(navLabels.join(' | ')).toContain('P2P')
    expect(navLabels.join(' | ')).not.toMatch(/\bOffers\b/)

    // Download Android APK buttons (main page hero, top bar, footer) must point to the
    // version-pinned GitHub Release APK asset — never a Pages/local copy.
    const apkBtn = page.locator('[data-testid="download-apk-btn"]')
    await expect(apkBtn).toContainText('Download Android APK')
    await expect(apkBtn).toContainText(/v\d+\.\d+\.\d+/)
    const apkLabelVersion = /v(\d+\.\d+\.\d+)/.exec(await apkBtn.innerText())?.[1]
    expect(apkLabelVersion).toBeTruthy()
    const expectedApkUrl = `https://github.com/hdlopesrocha/nostr-pub/releases/download/v${apkLabelVersion}/NostrHall-v${apkLabelVersion}.apk`
    const heroApkLink = apkBtn
    expect(await heroApkLink.getAttribute('href')).toBe(expectedApkUrl)
    expect(await heroApkLink.getAttribute('download')).toBeNull()
    await expect(heroApkLink).toHaveAttribute('target', '_blank')
    const topbarApkLink = page.locator('[data-testid="topbar-apk-btn"]')
    expect(await topbarApkLink.getAttribute('href')).toBe(expectedApkUrl)
    await expect(topbarApkLink).toHaveAttribute('target', '_blank')
    const footerApkLink = page.locator('.foot-right a', { hasText: 'Android APK' })
    expect(await footerApkLink.getAttribute('href')).toBe(expectedApkUrl)
    await expect(footerApkLink).toHaveAttribute('target', '_blank')
    expect(existsSync(path.join(ROOT, 'public', 'NostrHall-android.apk'))).toBe(false)
    expect(existsSync(path.join(ROOT, 'release', 'NostrHall-android.apk'))).toBe(true)

    // Main page exposes cards linking to all tabs.
    const cards = page.locator('[data-testid="home-tab-card"]')
    await expect(cards).toHaveCount(6)
    for (const [tab, href] of [
      ['p2p', '#/p2p'],
      ['stores', '#/stores'],
      ['products', '#/products'],
      ['messenger', '#/messenger'],
      ['cart', '#/cart'],
      ['api', '#/api'],
    ]) {
      await expect(page.locator(`[data-testid="home-tab-card"][data-tab="${tab}"]`)).toHaveAttribute('href', href)
    }

    for (const [tab, selector] of [
      ['p2p', '.offers-view'],
      ['stores', '.stores-view'],
      ['products', '.products-view'],
      ['messenger', '.messenger-view'],
      ['cart', '.cart-view'],
      ['api', '.docs-hero'],
    ]) {
      await page.locator(`[data-testid="home-tab-card"][data-tab="${tab}"]`).click()
      await expect(page.locator(selector)).toBeVisible({ timeout: 15_000 })
      await page.locator('.nav-tab', { hasText: 'Home' }).click()
      await expect(page.locator('.home-view')).toBeVisible()
    }

    // P2P feed is the renamed Offers feed.
    await page.locator('.nav-tab', { hasText: 'P2P' }).click()
    await expect(page.locator('.offers-view')).toBeVisible()
    await expect(page.locator('.offers-view .feed-title')).toHaveText('Pubs Open Now')
    await expect(page.locator('.offers-view .filter-chip', { hasText: 'All P2P' })).toBeVisible()

    // Publish a store through the editor and pick its location on the OpenStreetMap map.
    await page.locator('.nav-tab', { hasText: 'Stores' }).click()
    await page.locator('.publish-store-btn').click()
    const modal = page.locator('.modal')
    await expect(modal).toBeVisible()
    await modal.locator('input[placeholder="Alice\'s electronics"]').fill('Map Store')
    await modal.locator('.payment-box input').fill('alice@wallet.example')
    const product = modal.locator('.product-editor').first()
    await product.locator('input[placeholder="Product name"]').fill('Map Widget')
    await product.locator('[data-testid="product-category-input"]').fill('electronics')
    await product.locator('.product-price').fill('42')
    await product.locator('textarea[placeholder="Describe the product…"]').fill('Located via OSM picker')

    const map = modal.locator('[data-testid="osm-map"]')
    await expect(map).toBeVisible()
    const leaflet = map.locator('.leaflet-container')
    await expect(leaflet).toBeVisible({ timeout: 15_000 })
    await leaflet.scrollIntoViewIfNeeded()
    const box = await leaflet.boundingBox()
    expect(box).toBeTruthy()
    await leaflet.click({ position: { x: box!.width / 2, y: box!.height / 2 } })
    const latInput = modal.locator('[data-testid="store-location-lat"]')
    const lngInput = modal.locator('[data-testid="store-location-lng"]')
    await expect.poll(async () => Number(await latInput.inputValue())).toBeGreaterThan(20)
    await expect.poll(async () => Number(await lngInput.inputValue())).toBeGreaterThan(5)

    await latInput.fill('52.52')
    await lngInput.fill('13.405')
    await modal.locator('[data-testid="store-location-label"]').fill('Berlin HQ')
    await expect(modal.locator('.location-picked')).toContainText('52.52000, 13.40500')
    await expect(modal.locator('.location-picked')).toContainText('Berlin HQ')

    await modal.getByRole('button', { name: /Publish store/i }).click()
    await expect(page.locator('.modal')).toHaveCount(0, { timeout: 25_000 })
    await expect(page.locator('.store-detail')).toBeVisible()
    await expect(page.locator('[data-testid="store-location-panel"]')).toContainText('Berlin HQ')
    await expect(page.locator('[data-testid="store-location-panel"] .leaflet-container')).toBeVisible()

    await expect.poll(async () => (await relayEvents(request, 30070)).length).toBe(1)
    const storeEvent = (await relayEvents(request, 30070))[0]
    const storePayload = JSON.parse(storeEvent.content)
    expect(storePayload.location).toEqual({ lat: 52.52, lng: 13.405, label: 'Berlin HQ' })
    expect(storePayload.products[0]).toMatchObject({ name: 'Map Widget', category: 'Electronics', createdAt: expect.any(Number) })
    const summary = await page.evaluate(() => window.NostrWebRTC.stores.list()[0])
    expect(summary.location).toEqual({ lat: 52.52, lng: 13.405, label: 'Berlin HQ' })
    expect(summary.payload?.products[0].category).toBe('Electronics')
    const hallApi = await page.evaluate(() => ({
      alias: typeof window.NostrHall === 'object' && window.NostrHall === window.NostrWebRTC && window.NostrPub === window.NostrWebRTC,
      products: typeof window.NostrHall.stores.products,
      sendLocation: typeof window.NostrHall.messenger.sendLocation,
      locationStart: typeof window.NostrHall.location.start,
    }))
    expect(hallApi).toEqual({ alias: true, products: 'function', sendLocation: 'function', locationStart: 'function' })
    await seller.context.close()
  })

  test('product catalog searches all stores, filters categories, and sorts by recent or distance', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const nearSeller = await newClient(browser, FAST, '#/products')
    const farSeller = await newClient(browser, FAST, '#/products')
    const onlineSeller = await newClient(browser, FAST, '#/products')
    const buyer = await newClient(browser, FAST, '#/products')
    const base = Date.now()
    const nearAddress = await publishStore(nearSeller.page, {
      name: 'Berlin Bikes',
      location: { lat: 52.52, lng: 13.405, label: 'Berlin' },
      products: [
        { id: 'bike-1', name: 'City Bike', description: 'Commuter bicycle', category: 'Sports', price: 400, currency: 'EUR', createdAt: base - 1_000_000 },
        { id: 'bike-2', name: 'Bike Helmet', description: 'Lightweight helmet', category: 'Sports', price: 50, currency: 'EUR', createdAt: base - 500_000 },
      ],
    })
    const farAddress = await publishStore(farSeller.page, {
      name: 'Paris Electronics',
      location: { lat: 48.8566, lng: 2.3522, label: 'Paris' },
      products: [
        { id: 'elec-1', name: 'Wireless Speaker', description: 'Portable Bluetooth audio', category: 'Electronics', price: 80, currency: 'USD', createdAt: base - 1_000 },
        { id: 'elec-2', name: 'Travel Adapter', description: 'Universal plug adapter', category: 'Electronics', price: 20, currency: 'USD', createdAt: base - 200_000 },
      ],
    })
    const onlineAddress = await publishStore(onlineSeller.page, {
      name: 'Online Books',
      products: [
        { id: 'book-1', name: 'Nostr Handbook', description: 'Guide to decentralized social', category: 'Books & Media', price: 15, currency: 'USD', createdAt: base - 300_000 },
      ],
    })

    // Buyer sees all three stores and five products through the API.
    await expect
      .poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.stores.products().length), { timeout: 25_000 })
      .toBe(5)
    const apiBikeSearch = await buyer.page.evaluate(() =>
      window.NostrWebRTC.stores.products({
        query: 'bike',
        category: 'Sports',
        sort: 'distance',
        lat: 52.52,
        lng: 13.405,
      }),
    )
    expect(apiBikeSearch).toHaveLength(2)
    expect(apiBikeSearch.every((p) => p.category === 'Sports')).toBe(true)
    expect(apiBikeSearch[0].distanceKm).toBeLessThan(0.1)
    expect(apiBikeSearch[0].storeLocation).toEqual({ lat: 52.52, lng: 13.405, label: 'Berlin' })
    expect(await buyer.page.evaluate(() => window.NostrWebRTC.stores.categories())).toEqual([
      { category: 'Electronics', count: 2 },
      { category: 'Books & Media', count: 1 },
      { category: 'Sports', count: 2 },
    ])

    const page = buyer.page
    const cards = page.locator('[data-testid="product-overview-card"]')
    await expect(cards).toHaveCount(5)
    const namesInOrder = async () => cards.locator('.product-name').allInnerTexts()
    expect(await namesInOrder()).toEqual([
      'Wireless Speaker',
      'Travel Adapter',
      'Nostr Handbook',
      'Bike Helmet',
      'City Bike',
    ])
    await expect(page.locator('[data-testid="sort-recent-btn"]')).toHaveClass(/active/)
    await expect(cards.first()).toContainText('Paris Electronics')
    await expect(cards.first()).toContainText('Paris')
    await expect(cards.nth(2)).toContainText('Nostr Handbook')
    await expect(cards.nth(2)).toContainText('No store location set')

    // Category chips + search across name, description, category and store.
    await page.locator('[data-testid="category-chip"][data-category="Sports"]').click()
    await expect(cards).toHaveCount(2)
    await expect(page.locator('[data-testid="category-chip"][data-category="Sports"]')).toHaveClass(/active/)
    await page.locator('[data-testid="category-chip"][data-category="All"]').click()
    await page.locator('[data-testid="catalog-search-input"]').fill('portable bluetooth')
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText('Wireless Speaker')
    await page.locator('[data-testid="catalog-search-input"]').fill('handbook')
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText('Books & Media')
    await page.locator('[data-testid="catalog-search-input"]').fill('berlin')
    await expect(cards).toHaveCount(2)
    await page.locator('[data-testid="catalog-search-input"]').fill('')
    await expect(cards).toHaveCount(5)

    // Distance sorting from the buyer in Berlin puts local store products first and unknown locations last.
    await page.locator('[data-testid="catalog-lat-input"]').fill('52.52')
    await page.locator('[data-testid="catalog-lng-input"]').fill('13.405')
    await page.locator('[data-testid="catalog-apply-location-btn"]').click()
    await expect(page.locator('[data-testid="sort-distance-btn"]')).toHaveClass(/active/)
    await expect(page.locator('.near-status')).toContainText('52.52000, 13.40500')
    const berlinOrder = await namesInOrder()
    expect(berlinOrder.slice(0, 2).sort()).toEqual(['Bike Helmet', 'City Bike'])
    expect(berlinOrder.slice(2, 4).sort()).toEqual(['Travel Adapter', 'Wireless Speaker'])
    expect(berlinOrder[4]).toBe('Nostr Handbook')
    const berlinDistances = await cards.evaluateAll((els) =>
      els.map((el) => Number(el.getAttribute('data-distance-km') || 'NaN')),
    )
    expect(berlinDistances[0]).toBeLessThan(0.1)
    expect(berlinDistances[1]).toBeLessThan(0.1)
    expect(berlinDistances[2]).toBeGreaterThan(800)
    expect(berlinDistances[3]).toBeGreaterThan(800)
    expect(Number.isNaN(berlinDistances[4])).toBe(true)
    await expect(cards.nth(2)).toContainText(/km/)

    // Move the reference to Paris: Paris store products become nearest.
    await page.locator('[data-testid="catalog-lat-input"]').fill('48.8566')
    await page.locator('[data-testid="catalog-lng-input"]').fill('2.3522')
    await page.locator('[data-testid="catalog-apply-location-btn"]').click()
    const parisOrder = await namesInOrder()
    expect(parisOrder.slice(0, 2).sort()).toEqual(['Travel Adapter', 'Wireless Speaker'])
    expect(parisOrder.slice(2, 4).sort()).toEqual(['Bike Helmet', 'City Bike'])
    expect(parisOrder[4]).toBe('Nostr Handbook')
    const parisDistances = await cards.evaluateAll((els) =>
      els.map((el) => Number(el.getAttribute('data-distance-km') || 'NaN')),
    )
    expect(parisDistances[0]).toBeLessThan(0.1)
    expect(parisDistances[1]).toBeLessThan(0.1)
    expect(parisDistances[2]).toBeGreaterThan(800)

    // Reload-persisted reference location + view-store navigation opens the store detail via hash query.
    await page.reload()
    await page.waitForSelector('.products-view')
    await expect(page.locator('[data-testid="catalog-lat-input"]')).toHaveValue('48.8566')
    await page.locator('[data-testid="sort-distance-btn"]').click()
    await expect(page.locator('[data-testid="sort-distance-btn"]')).toHaveClass(/active/)
    await page.locator('[data-testid="catalog-search-input"]').fill('speaker')
    await expect(cards).toHaveCount(1)
    await cards.first().locator('.view-store-product-btn').click()
    await expect(page.locator('.store-detail')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.detail-title')).toHaveText('Paris Electronics')
    await expect(page.locator('[data-testid="store-location-panel"]')).toContainText('Paris')
    expect(nearAddress).not.toBe(farAddress)
    expect(onlineAddress).not.toBe(farAddress)

    await Promise.all([
      nearSeller.context.close(),
      farSeller.context.close(),
      onlineSeller.context.close(),
      buyer.context.close(),
    ])
  })
})

test.describe('Live location sharing in encrypted chat', () => {
  test('both peers share and update their live location in real time via encrypted NIP-04 location DMs', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const fastLoc = `${FAST}&locMs=700`
    const alice = await newClient(browser, fastLoc)
    const bob = await newClient(browser, fastLoc)
    await mockTiles(alice.context)
    await mockTiles(bob.context)
    const alicePk = await alice.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const bobPk = await bob.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const aliceNpub = await alice.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const bobNpub = await bob.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    const origin = new URL(alice.page.url()).origin
    await alice.context.grantPermissions(['geolocation'], { origin })
    await bob.context.grantPermissions(['geolocation'], { origin })
    await alice.context.setGeolocation({ latitude: 52.52, longitude: 13.405, accuracy: 12 })
    await bob.context.setGeolocation({ latitude: 48.8566, longitude: 2.3522, accuracy: 20 })

    await alice.page.evaluate(async (npub) => {
      await window.NostrWebRTC.messenger.addContact(npub, 'Bob')
    }, bobNpub)
    await bob.page.evaluate(async (npub) => {
      await window.NostrWebRTC.messenger.addContact(npub, 'Alice')
    }, aliceNpub)
    await alice.page.locator('.nav-tab', { hasText: 'Messenger' }).click()
    await bob.page.locator('.nav-tab', { hasText: 'Messenger' }).click()
    await alice.page.locator('.contact-item', { hasText: 'Bob' }).click()
    await bob.page.locator('.contact-item', { hasText: 'Alice' }).click()
    await expect(alice.page.locator('.thread-head .peer-name')).toHaveText('Bob')
    await expect(bob.page.locator('.thread-head .peer-name')).toHaveText('Alice')

    // Alice starts live location sharing from the chat.
    await alice.page.locator('[data-testid="share-location-btn"]').click()
    await expect(alice.page.locator('[data-testid="share-location-btn"]')).toContainText('Stop Sharing Location', {
      timeout: 20_000,
    })
    await expect.poll(async () => (await relayEvents(request, 4)).length).toBeGreaterThanOrEqual(1)
    const dmsAfterStart = await relayEvents(request, 4)
    for (const ev of dmsAfterStart) {
      expect(ev.content).toContain('?iv=')
      expect(ev.content).not.toContain('live-location')
      expect(ev.content).not.toContain('52.52')
      expect(ev.content).not.toContain('Berlin')
    }

    // Bob receives a live location card with an OSM map and real-time coordinates.
    const bobReceived = bob.page.locator('.msg-row:not(.self) .location-card')
    await expect(bobReceived).toHaveCount(1, { timeout: 20_000 })
    await expect(bobReceived).toHaveAttribute('data-active', 'true')
    await expect(bobReceived).toContainText('Alice is sharing live location')
    await expect(bobReceived).toContainText('52.52000, 13.40500')
    await expect(bobReceived.locator('.leaflet-container')).toBeVisible({ timeout: 15_000 })
    expect(Number(await bobReceived.getAttribute('data-lat'))).toBeCloseTo(52.52, 4)
    expect(Number(await bobReceived.getAttribute('data-lng'))).toBeCloseTo(13.405, 4)
    const bobApiMsg = await bob.page.evaluate(
      (pk) => window.NostrWebRTC.messenger.messages(pk).find((m) => m.kind === 'location'),
      alicePk,
    )
    expect(bobApiMsg?.location).toMatchObject({ lat: 52.52, lng: 13.405, active: true })
    expect(bobApiMsg?.location?.accuracy).toBeGreaterThanOrEqual(10)
    await expect(bob.page.locator('.conversation-item').first()).toContainText('Live location')

    // Alice moves: Bob's card updates in real time over a new encrypted DM.
    await alice.context.setGeolocation({ latitude: 52.53, longitude: 13.42, accuracy: 15 })
    await expect
      .poll(async () => Number(await bobReceived.getAttribute('data-lat')), { timeout: 15_000 })
      .toBeCloseTo(52.53, 4)
    await expect(bobReceived).toContainText('52.53000, 13.42000')

    // Bob shares his own location back while Alice is still sharing: both peers share simultaneously.
    await bob.page.locator('[data-testid="share-location-btn"]').click()
    await expect(bob.page.locator('[data-testid="share-location-btn"]')).toContainText('Stop Sharing Location', {
      timeout: 20_000,
    })
    const aliceReceived = alice.page.locator('.msg-row:not(.self) .location-card')
    await expect(aliceReceived).toHaveCount(1, { timeout: 20_000 })
    await expect(aliceReceived).toHaveAttribute('data-active', 'true')
    await expect(aliceReceived).toContainText('Bob is sharing live location')
    await expect(aliceReceived).toContainText('48.85660, 2.35220')
    await expect(alice.page.locator('.msg-row.self .location-card')).toHaveAttribute('data-active', 'true')
    await expect(alice.page.locator('.msg-row.self .location-card')).toContainText('You are sharing live location')
    await expect(bob.page.locator('.msg-row.self .location-card')).toContainText('You are sharing live location')
    expect(new Set([alicePk, bobPk]).size).toBe(2)
    expect(
      await alice.page.evaluate(() => window.NostrWebRTC.location.sharing().length),
    ).toBe(1)
    expect(
      await bob.page.evaluate(() => window.NostrWebRTC.location.sharing().length),
    ).toBe(1)

    // Bob stops: his card on both sides becomes ended while Alice's share stays live.
    await bob.page.locator('[data-testid="share-location-btn"]').click()
    await expect(bob.page.locator('.msg-row.self .location-card')).toHaveAttribute('data-active', 'false', {
      timeout: 20_000,
    })
    await expect(bob.page.locator('.msg-row.self .location-card')).toContainText('Live location ended')
    await expect(aliceReceived).toHaveAttribute('data-active', 'false', { timeout: 20_000 })
    await expect(aliceReceived).toContainText('Live location ended')
    await expect(alice.page.locator('.msg-row.self .location-card')).toHaveAttribute('data-active', 'true')
    await expect
      .poll(async () => bob.page.evaluate(() => window.NostrWebRTC.location.sharing().length))
      .toBe(0)

    // Alice stops: both cards ended, no active shares remain.
    await alice.page.locator('[data-testid="share-location-btn"]').click()
    await expect(alice.page.locator('.msg-row.self .location-card')).toHaveAttribute('data-active', 'false', {
      timeout: 20_000,
    })
    await expect(bobReceived).toHaveAttribute('data-active', 'false', { timeout: 20_000 })
    await expect
      .poll(async () => alice.page.evaluate(() => window.NostrWebRTC.location.sharing().length))
      .toBe(0)

    // Manual API updates also work and render as live cards until stopLocation is called.
    const apiShare = await bob.page.evaluate(async (pk) => {
      return await window.NostrWebRTC.messenger.sendLocation(pk, {
        sessionId: 'loc-api-1234',
        lat: 40.7128,
        lng: -74.006,
        accuracy: 25,
        label: 'New York',
      })
    }, alicePk)
    expect(apiShare.kind).toBe('location')
    expect(apiShare.location).toMatchObject({ sessionId: 'loc-api-1234', lat: 40.7128, lng: -74.006, label: 'New York' })
    await expect(alice.page.locator('.location-card', { hasText: 'New York' })).toContainText('40.71280, -74.00600')
    const apiStop = await bob.page.evaluate(
      (pk) => window.NostrWebRTC.messenger.stopLocation(pk, 'loc-api-1234'),
      alicePk,
    )
    expect(apiStop.location?.active).toBe(false)
    await expect(alice.page.locator('.location-card', { hasText: 'New York' })).toHaveAttribute('data-active', 'false')

    const finalDms = await relayEvents(request, 4)
    expect(finalDms.length).toBeGreaterThan(4)
    expect(finalDms.filter((ev) => ev.pubkey === alicePk).length).toBeGreaterThan(0)
    expect(finalDms.filter((ev) => ev.pubkey === bobPk).length).toBeGreaterThan(0)
    for (const ev of finalDms) {
      expect(ev.content).toContain('?iv=')
      expect(ev.content).not.toContain('live-location')
      expect(ev.content).not.toContain('48.8566')
      expect(ev.content).not.toContain('New York')
    }

    await alice.context.close()
    await bob.context.close()
  })
})

test.describe('Live location sharing in P2P room chat', () => {
  test('host and guest both share and update their location in real time in the room Chat panel', async ({
    browser,
    request,
  }) => {
    test.setTimeout(150_000)
    await resetRelay(request)
    const fastLoc = `${FAST}&locMs=700`
    const host = await newClient(browser, fastLoc)
    const guest = await newClient(browser, fastLoc)
    await mockTiles(host.context)
    await mockTiles(guest.context)
    const origin = new URL(host.page.url()).origin
    await host.context.grantPermissions(['geolocation'], { origin })
    await guest.context.grantPermissions(['geolocation'], { origin })
    await host.context.setGeolocation({ latitude: 52.52, longitude: 13.405, accuracy: 10 })
    await guest.context.setGeolocation({ latitude: 48.8566, longitude: 2.3522, accuracy: 18 })

    await createRoom(host.page, { title: 'Live map room', slots: 1, hostName: 'Alice' })
    await openJoinAndSubmit(guest.page, 'Live map room', { name: 'Bob' })
    await expectGuestConnected(guest.page)
    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })

    // Host shares live location in room chat; guest receives an updating map card over the data channel.
    await host.page.locator('[data-testid="room-share-location-btn"]').click()
    const guestSeesHost = guest.page.locator('[data-testid="room-location-card"][data-from="Alice"]')
    await expect(guestSeesHost).toHaveAttribute('data-active', 'true', { timeout: 20_000 })
    await expect(guestSeesHost).toContainText('52.52000, 13.40500')
    await expect(guestSeesHost.locator('.leaflet-container')).toBeVisible({ timeout: 15_000 })
    await expect(host.page.locator('[data-testid="room-location-card"][data-from="Alice"]')).toHaveAttribute(
      'data-active',
      'true',
    )

    await host.context.setGeolocation({ latitude: 52.53, longitude: 13.42, accuracy: 12 })
    await expect
      .poll(async () => Number(await guestSeesHost.getAttribute('data-lat')), { timeout: 15_000 })
      .toBeCloseTo(52.53, 4)
    await expect(guestSeesHost).toContainText('52.53000, 13.42000')

    // Guest shares back simultaneously; both peers can share independently.
    await guest.page.locator('[data-testid="room-share-location-btn"]').click()
    const hostSeesGuest = host.page.locator('[data-testid="room-location-card"][data-from="Bob"]')
    await expect(hostSeesGuest).toHaveAttribute('data-active', 'true', { timeout: 20_000 })
    await expect(hostSeesGuest).toContainText('48.85660, 2.35220')
    await expect(guest.page.locator('[data-testid="room-location-card"][data-from="Bob"]')).toHaveAttribute(
      'data-active',
      'true',
    )
    await expect(guest.page.locator('[data-testid="room-location-card"][data-from="Alice"]')).toHaveAttribute(
      'data-active',
      'true',
    )

    // Guest stops: their card ends for both peers while the host card stays live.
    await guest.page.locator('[data-testid="room-share-location-btn"]').click()
    await expect(hostSeesGuest).toHaveAttribute('data-active', 'false', { timeout: 15_000 })
    await expect(hostSeesGuest).toContainText('Location ended')
    await expect(guest.page.locator('[data-testid="room-location-card"][data-from="Bob"]')).toHaveAttribute(
      'data-active',
      'false',
    )
    await expect(guest.page.locator('[data-testid="room-location-card"][data-from="Alice"]')).toHaveAttribute(
      'data-active',
      'true',
    )

    // Host stops too; room location uses the WebRTC data channel, not Nostr DMs.
    await host.page.locator('[data-testid="room-share-location-btn"]').click()
    await expect(guestSeesHost).toHaveAttribute('data-active', 'false', { timeout: 15_000 })
    await expect(host.page.locator('[data-testid="room-location-card"][data-from="Alice"]')).toHaveAttribute(
      'data-active',
      'false',
    )
    expect((await relayEvents(request, 4)).length).toBe(0)

    await guest.page.locator('[data-testid="guest-leave"]').click()
    await host.page.locator('[data-testid="host-close"]').click()
    await host.context.close()
    await guest.context.close()
  })
})
