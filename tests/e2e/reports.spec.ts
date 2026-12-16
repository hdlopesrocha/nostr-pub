import { expect, test, type Page } from '@playwright/test'
import { FAST, newClient, relayEvents, resetRelay } from './helpers'

async function publishStore(page: Page, name: string) {
  return await page.evaluate(async (storeName) => {
    const nw = window.NostrWebRTC
    const pub = nw.identity.getPublicKey()
    const storeId = `store-${pub.slice(0, 16)}`
    const now = Date.now()
    const saved = await nw.stores.save({
      payload: {
        v: 1,
        type: 'store',
        storeId,
        name: storeName,
        description: 'Moderation test store',
        payment: { method: 'btc', value: 'bc1qmoderationstore' },
        defaultCurrency: 'USD',
        location: { lat: 52.52, lng: 13.405, label: 'Berlin' },
        products: [
          {
            id: 'prd-spam',
            name: 'Spam Widget',
            description: 'Product that will be reported unavailable',
            category: 'Electronics',
            price: 25,
            currency: 'USD',
            images: [],
            createdAt: now - 2000,
          },
          {
            id: 'prd-good',
            name: 'Legit Widget',
            description: 'Product that should remain visible',
            category: 'Home & Garden',
            price: 40,
            currency: 'USD',
            images: [],
            createdAt: now - 1000,
          },
        ],
        createdAt: now,
        updatedAt: now,
      },
      images: {},
      isPrivate: false,
      password: '',
      publishedImageIds: [],
    })
    return { address: saved.address, storeId, eventId: saved.eventId }
  }, name)
}

test.describe('Marketplace reporting & moderation', () => {
  test('product and store reports publish kind-1984 events, hide locally immediately, and hide globally after two reporters', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const seller = await newClient(browser, FAST, '#/stores')
    const reporterA = await newClient(browser, FAST, '#/stores')
    const reporterB = await newClient(browser, FAST, '#/stores')
    const observer = await newClient(browser, FAST, '#/stores')
    const sellerPk = await seller.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const reporterAPk = await reporterA.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const reporterBPk = await reporterB.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())

    const saved = await publishStore(seller.page, 'Reported Store')
    expect(saved.address).toBe(`30070:${sellerPk}:${saved.storeId}`)
    await expect.poll(async () => (await relayEvents(request, 30070)).length).toBe(1)
    const storeEventId = (await relayEvents(request, 30070))[0].id

    await expect
      .poll(async () =>
        observer.page.evaluate(
          async (address) => {
            const nw = window.NostrWebRTC
            let store = nw.stores.list().find((s) => s.address === address)
            const deadline = Date.now() + 15_000
            while (!store && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 120))
              store = nw.stores.list().find((s) => s.address === address)
            }
            return !!store && nw.stores.products().some((p) => p.storeAddress === address)
          },
          saved.address,
        ),
      )
      .toBe(true)

    // Store owner sees edit controls, never report buttons.
    await seller.page.locator('.store-card', { hasText: 'Reported Store' }).first().locator('.view-store-btn').click()
    await expect(seller.page.locator('.detail-title')).toHaveText('Reported Store')
    await expect(seller.page.locator('[data-testid="edit-store-btn"]')).toBeVisible()
    await expect(seller.page.locator('.report-store-btn')).toHaveCount(0)
    await expect(seller.page.locator('.report-product-btn')).toHaveCount(0)

    // Reporter A opens the store and reports one product as unavailable through the modal UI.
    await reporterA.page.locator('.store-card', { hasText: 'Reported Store' }).first().locator('.view-store-btn').click()
    await expect(reporterA.page.locator('.detail-title')).toHaveText('Reported Store')
    await expect(reporterA.page.locator('.product-card')).toHaveCount(2)
    await expect(reporterA.page.locator('.report-store-btn')).toBeVisible()
    await reporterA.page.locator('.report-product-btn[data-report-product="prd-spam"]').click()
    let modal = reporterA.page.locator('.modal')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.modal-title')).toHaveText('Report product')
    await expect(modal.locator('.report-category-btn')).toHaveCount(4)
    await expect(modal.locator('.report-category-btn[data-category="spam"]')).toHaveClass(/active/)
    await modal.locator('.report-category-btn[data-category="unavailable"]').click()
    await expect(modal.locator('.report-category-btn[data-category="unavailable"]')).toHaveClass(/active/)
    await modal.locator('textarea').fill('Sold out for weeks')
    await modal.locator('[data-testid="submit-report-btn"]').click()
    await expect(reporterA.page.locator('.modal')).toHaveCount(0, { timeout: 20_000 })
    await expect(reporterA.page.locator('.toast', { hasText: 'Report published' })).toBeVisible()
    await expect(reporterA.page.locator('.product-card')).toHaveCount(1)
    await expect(reporterA.page.locator('.product-card')).toContainText('Legit Widget')
    expect(await reporterA.page.evaluate((a) => window.NostrWebRTC.reports.isProductHidden(a, 'prd-spam'), saved.address)).toBe(true)

    await expect.poll(async () => (await relayEvents(request, 1984)).length).toBe(1)
    const firstReport = (await relayEvents(request, 1984))[0]
    expect(firstReport.pubkey).toBe(reporterAPk)
    expect(firstReport.tags).toContainEqual(['t', 'nostr-webrtc'])
    expect(firstReport.tags).toContainEqual(['t', 'nostr-hall-report'])
    expect(firstReport.tags).toContainEqual(['p', sellerPk])
    expect(firstReport.tags).toContainEqual(['e', storeEventId])
    expect(firstReport.tags).toContainEqual(['a', saved.address])
    expect(firstReport.tags).toContainEqual(['report', 'other'])
    expect(firstReport.tags).toContainEqual(['category', 'unavailable'])
    expect(firstReport.tags).toContainEqual(['product', 'prd-spam'])
    expect(firstReport.content).toBe('Sold out for weeks')

    // Other clients still see the product after one report.
    expect(await observer.page.evaluate((a) => window.NostrWebRTC.reports.isProductHidden(a, 'prd-spam'), saved.address)).toBe(false)
    await observer.page.locator('.store-card', { hasText: 'Reported Store' }).first().locator('.view-store-btn').click()
    await expect(observer.page.locator('.detail-title')).toHaveText('Reported Store')
    await expect(observer.page.locator('.product-card')).toHaveCount(2)

    // Reporter B publishes a second independent product report via the JS API.
    const apiReport = await reporterB.page.evaluate(
      async ({ address }) =>
        await window.NostrWebRTC.reports.submit(address, {
          productId: 'prd-spam',
          category: 'unavailable',
          note: 'Also unavailable',
        }),
      { address: saved.address },
    )
    expect(apiReport).toMatchObject({
      category: 'unavailable',
      productId: 'prd-spam',
      storeAddress: saved.address,
      reporterPubkey: reporterBPk,
      note: 'Also unavailable',
    })
    await expect.poll(async () => (await relayEvents(request, 1984)).length).toBe(2)
    await expect
      .poll(async () => observer.page.evaluate((a) => window.NostrWebRTC.reports.isProductHidden(a, 'prd-spam'), saved.address))
      .toBe(true)
    await expect(observer.page.locator('.product-card')).toHaveCount(1)
    await expect(observer.page.locator('.product-card')).toContainText('Legit Widget')

    // Reporter B reports the store as spam; reporter B hides it immediately but observer still sees it (1 store report).
    await reporterB.page.evaluate(
      async ({ address }) =>
        await window.NostrWebRTC.reports.submit(address, { category: 'spam', note: 'Spam store' }),
      { address: saved.address },
    )
    await expect.poll(async () => (await relayEvents(request, 1984)).length).toBe(3)
    expect(await reporterB.page.evaluate((a) => window.NostrWebRTC.reports.isStoreHidden(a), saved.address)).toBe(true)
    expect(await observer.page.evaluate((a) => window.NostrWebRTC.reports.isStoreHidden(a), saved.address)).toBe(false)
    await expect(observer.page.locator('.detail-title')).toHaveText('Reported Store')

    // Reporter A adds the second independent store spam report through the modal UI.
    modal = reporterA.page.locator('.modal')
    await expect(reporterA.page.locator('.report-store-btn')).toBeVisible()
    await reporterA.page.locator('.report-store-btn').click()
    modal = reporterA.page.locator('.modal')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.modal-title')).toHaveText('Report store')
    await modal.locator('.report-category-btn[data-category="spam"]').click()
    await modal.locator('textarea').fill('Fake store with stolen photos')
    await modal.locator('[data-testid="submit-report-btn"]').click()
    await expect(reporterA.page.locator('.modal')).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(async () => (await relayEvents(request, 1984)).length).toBe(4)

    const storeReports = (await relayEvents(request, 1984)).filter((ev) =>
      ev.tags.some((t) => t[0] === 'category' && t[1] === 'spam'),
    )
    expect(storeReports).toHaveLength(2)
    expect(storeReports.map((ev) => ev.pubkey).sort()).toEqual([reporterAPk, reporterBPk].sort())
    for (const ev of storeReports) {
      expect(ev.tags.some((t) => t[0] === 'product')).toBe(false)
      expect(ev.tags).toContainEqual(['report', 'spam'])
      expect(ev.tags).toContainEqual(['a', saved.address])
    }
    expect(storeReports.map((ev) => ev.content).sort()).toEqual(['Fake store with stolen photos', 'Spam store'])

    // Observer now sees the store hidden everywhere: directory, catalog, API and moderation list.
    await expect
      .poll(async () => observer.page.evaluate((a) => window.NostrWebRTC.reports.isStoreHidden(a), saved.address))
      .toBe(true)
    const observerApi = await observer.page.evaluate(async (address) => {
      const nw = window.NostrWebRTC
      return {
        hiddenStores: nw.reports.hiddenStores().map((s) => s.address),
        hiddenCount: nw.reports.hiddenStores().length,
        storeHidden: nw.reports.isStoreHidden(address),
        products: nw.stores.products().filter((p) => p.storeAddress === address),
        reports: nw.reports.list({ storeAddress: address }).length,
        productReports: nw.reports.list({ storeAddress: address, productId: 'prd-spam' }).length,
        storeReports: nw.reports.list({ storeAddress: address, productId: null }).length,
        reportCountStore: nw.reports.reportCount(address),
        reportCountProduct: nw.reports.reportCount(address, 'prd-spam'),
        config: nw.reports.config(),
        categories: nw.reports.categories(),
      }
    }, saved.address)
    expect(observerApi.hiddenStores).toEqual([saved.address])
    expect(observerApi.hiddenCount).toBe(1)
    expect(observerApi.storeHidden).toBe(true)
    expect(observerApi.products).toEqual([])
    expect(observerApi.reports).toBe(4)
    expect(observerApi.productReports).toBe(2)
    expect(observerApi.storeReports).toBe(2)
    expect(observerApi.reportCountStore).toBe(2)
    expect(observerApi.reportCountProduct).toBe(2)
    expect(observerApi.config).toEqual({ reportThreshold: 2, staleDays: 30 })
    expect(observerApi.categories.map((c: { category: string }) => c.category)).toEqual([
      'spam',
      'unavailable',
      'seller_inactive',
      'other',
    ])

    // Observer UI: selected hidden store falls back to the directory and shows the moderation note.
    await expect(observer.page.locator('.store-detail')).toHaveCount(0)
    await expect(observer.page.locator('.store-card', { hasText: 'Reported Store' })).toHaveCount(0)
    await expect(observer.page.locator('[data-testid="hidden-stores-note"]')).toContainText(
      '1 reported store hidden by community reports',
    )
    await observer.page.locator('.nav-tab', { hasText: 'Products' }).click()
    await expect(observer.page.locator('.products-view')).toBeVisible()
    await expect(observer.page.locator('[data-testid="product-overview-card"]')).toHaveCount(0)
    await expect(observer.page.locator('[data-testid="hidden-catalog-note"]')).toContainText('2 reported products hidden')

    await Promise.all([
      seller.context.close(),
      reporterA.context.close(),
      reporterB.context.close(),
      observer.context.close(),
    ])
  })

  test('a stale store is hidden by a single seller-inactive report when stale days are exceeded', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const staleQuery = `${FAST}&staleDays=0`
    const seller = await newClient(browser, staleQuery, '#/stores')
    const reporter = await newClient(browser, staleQuery, '#/stores')
    const observer = await newClient(browser, staleQuery, '#/stores')
    const saved = await publishStore(seller.page, 'Stale Seller Store')

    await expect
      .poll(async () =>
        observer.page.evaluate(
          async (address) => {
            const deadline = Date.now() + 15_000
            while (Date.now() < deadline) {
              if (window.NostrWebRTC.stores.list().some((s) => s.address === address)) return true
              await new Promise((r) => setTimeout(r, 120))
            }
            return false
          },
          saved.address,
        ),
      )
      .toBe(true)
    expect(await observer.page.evaluate(() => window.NostrWebRTC.reports.config())).toEqual({
      reportThreshold: 2,
      staleDays: 0,
    })

    await reporter.page.locator('.store-card', { hasText: 'Stale Seller Store' }).first().locator('.view-store-btn').click()
    await reporter.page.locator('.report-store-btn').click()
    const modal = reporter.page.locator('.modal')
    await expect(modal).toBeVisible()
    await modal.locator('.report-category-btn[data-category="seller_inactive"]').click()
    await modal.locator('textarea').fill('Seller never updates or replies')
    await modal.locator('[data-testid="submit-report-btn"]').click()
    await expect(reporter.page.locator('.modal')).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(async () => (await relayEvents(request, 1984)).length).toBe(1)
    const report = (await relayEvents(request, 1984))[0]
    expect(report.tags).toContainEqual(['category', 'seller_inactive'])
    expect(report.tags).toContainEqual(['report', 'other'])
    expect(report.content).toBe('Seller never updates or replies')

    // Only one report, but staleDays=0 means the store is stale -> hidden for every client.
    await expect
      .poll(async () => observer.page.evaluate((a) => window.NostrWebRTC.reports.isStoreHidden(a), saved.address))
      .toBe(true)
    const api = await observer.page.evaluate((address) => ({
      hidden: window.NostrWebRTC.reports.hiddenStores().map((s) => s.address),
      count: window.NostrWebRTC.reports.reportCount(address),
      isHidden: window.NostrWebRTC.reports.isStoreHidden(address),
    }), saved.address)
    expect(api).toEqual({ hidden: [saved.address], count: 1, isHidden: true })
    await expect(observer.page.locator('.store-card', { hasText: 'Stale Seller Store' })).toHaveCount(0)
    await expect(observer.page.locator('[data-testid="hidden-stores-note"]')).toBeVisible()

    await Promise.all([seller.context.close(), reporter.context.close(), observer.context.close()])
  })
})
