import { expect, test } from '@playwright/test'
import { FAST, newClient, relayEvents, resetRelay, showGlobalFeed } from './helpers'

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

test.describe('Marketplace v2: moderation, cart, immutable 2-of-3 escrow orders', () => {
  test('banned products stay local-only; multi-seller cart checkout creates encrypted order and 2-of-3 contract', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const seller = await newClient(browser, FAST, '#/stores')
    const buyer = await newClient(browser, FAST, '#/products')
    const arbitrator = await newClient(browser, FAST, '#/disputes')

    // Seller publishes a banned product: nothing is published to relays, only local shadow storage.
    const banned = await seller.page.evaluate(async () => {
      const nw = window.NostrWebRTC
      const pubkey = nw.identity.getPublicKey()
      const storeId = `store-${pubkey.slice(0, 16)}`
      const payload = {
        v: 1 as const,
        type: 'store' as const,
        storeId,
        name: 'Moderated Shop',
        description: 'Shop',
        payment: { method: 'btc' as const, value: 'tb1qexample' },
        defaultCurrency: 'USD' as const,
        products: [
          {
            id: 'prd-banned',
            name: 'Cocaine delivery',
            description: 'banned product',
            category: 'Electronics',
            categoryIds: ['electronics'],
            price: 10,
            currency: 'USD' as const,
            images: [],
            createdAt: Date.now(),
          },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      const res = await nw.stores.save({ payload, images: {}, isPrivate: false, password: '', publishedImageIds: [] })
      return { res, list: nw.stores.list(), localOnly: nw.stores.isLocalOnly(res.address) }
    })
    expect(banned.res.store?.name).toBe('Moderated Shop')
    expect(banned.list[0]?.productCount).toBe(1)
    expect(banned.localOnly).toBe(true)
    await expect.poll(async () => (await relayEvents(request, 30070)).length).toBe(0)
    const shadowKey = await seller.page.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('nw.v1.stores.shadow.')) ?? '')
    expect(shadowKey).toContain('nw.v1.stores.shadow.')
    expect(await seller.page.evaluate((key) => localStorage.getItem(key) ?? '', shadowKey)).toContain('Cocaine delivery')

    // Clean product publishes normally with version/category metadata.
    const saved = await seller.page.evaluate(async () => {
      const nw = window.NostrWebRTC
      const pubkey = nw.identity.getPublicKey()
      const storeId = `store-${pubkey.slice(0, 16)}`
      const payload = {
        v: 1 as const,
        type: 'store' as const,
        storeId,
        name: 'Coffee Shop',
        description: 'Clean shop',
        payment: { method: 'lnurl' as const, value: 'seller@wallet.example' },
        defaultCurrency: 'USD' as const,
        products: [
          {
            id: 'prd-coffee',
            name: 'Coffee beans',
            description: 'Fresh roast',
            category: 'Food & Beverages',
            categoryIds: ['food-beverages'],
            price: 20,
            currency: 'USD' as const,
            images: [],
            createdAt: Date.now(),
          },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      const res = await nw.stores.save({ payload, images: {}, isPrivate: false, password: '', publishedImageIds: [] })
      return { res, localOnly: nw.stores.isLocalOnly(res.address), payload: nw.stores.payload(res.address) }
    })
    expect(saved.localOnly).toBe(false)
    expect(saved.payload?.products[0]).toMatchObject({
      name: 'Coffee beans',
      categoryIds: ['food-beverages'],
      schemaVersion: 2,
      productVersion: 1,
      status: 'active',
    })
    await expect.poll(async () => (await relayEvents(request, 30070)).length).toBe(1)
    const storeEvent = (await relayEvents(request, 30070))[0]
    expect(JSON.parse(storeEvent.content).products[0].name).toBe('Coffee beans')
    expect(storeEvent.tags).toContainEqual(['category', 'food-beverages'])

    // Arbitrator publishes a verified profile on testnet with a disclosed flat fee.
    const arbProfile = await arbitrator.page.evaluate(async () => {
      const nw = window.NostrWebRTC
      return await nw.arbitrators.publishProfile({
        name: 'Independent Arbiter',
        description: 'Neutral dispute resolution',
        payoutAddress: nw.escrow.wallet('testnet').address,
        feePolicy: { type: 'flat', flatFeeSats: 2000 },
        networks: ['testnet'],
      })
    })
    expect(arbProfile.pubkey).toBe(await arbitrator.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey()))
    await expect.poll(async () => (await relayEvents(request, 30075)).length).toBe(1)

    // Buyer waits for store, adds 2 items to persistent cart and checks totals.
    await expect
      .poll(async () =>
        buyer.page.evaluate((address) => {
          const store = window.NostrWebRTC.stores.list().find((s) => s.address === address)
          return store ? { name: store.name } : null
        }, saved.res.address),
      )
      .toEqual({ name: 'Coffee Shop' })
    const cartFlow = await buyer.page.evaluate(async (address) => {
      const nw = window.NostrWebRTC
      nw.cart.add({ storeAddress: address, productId: 'prd-coffee', quantity: 2 })
      const totals = nw.cart.totals()
      const items = nw.cart.items()
      return { totals, items, count: nw.cart.count() }
    }, saved.res.address)
    expect(cartFlow.count).toBe(2)
    expect(cartFlow.items[0].unitPriceMinor).toBe(2000)
    expect(cartFlow.totals.totalMinorByCurrency.USD).toBe(4000)
    expect(cartFlow.totals.totalSats).toBeGreaterThan(0)
    // Reload page: cart persists.
    await buyer.page.reload()
    await buyer.page.waitForSelector('.topbar')
    expect(await buyer.page.evaluate(() => window.NostrWebRTC.cart.count())).toBe(2)

    // Buyer selects arbitrator and checks out to testnet.
    const checkout = await buyer.page.evaluate(async (arb) => {
      const nw = window.NostrWebRTC
      return await nw.orders.checkout({
        buyerName: 'Buyer Bob',
        shipping: { name: 'Bob', addressLine1: '1 Main St', city: 'Lisbon', postalCode: '1000', country: 'PT' },
        arbitrator: arb,
        network: 'testnet',
        confirmationTarget: 1,
        minerFeeSats: 1000,
      })
    }, arbProfile)
    expect(checkout.orders).toHaveLength(1)
    expect(checkout.orders[0].snapshot.escrowAmountSats).toBe(checkout.orders[0].snapshot.totalSats + 2000)
    expect(checkout.orders[0].snapshot.termsHash).toMatch(/^[0-9a-f]{64}$/)
    expect(await buyer.page.evaluate(() => window.NostrWebRTC.cart.count())).toBe(0)
    // Order snapshot DM encrypted, shipping not public.
    await expect.poll(async () => (await relayEvents(request, 4)).length).toBeGreaterThan(0)
    const orderDm = (await relayEvents(request, 4)).find((event) => event.kind === 4)!
    expect(orderDm.content).not.toContain('Coffee beans')
    expect(orderDm.content).not.toContain('1 Main St')
    const orderId = checkout.orders[0].orderId
    expect(orderId).toMatch(/^ord_/)

    // Seller receives encrypted order snapshot.
    await expect
      .poll(async () => seller.page.evaluate(() => window.NostrWebRTC.orders.seller().length), { timeout: 25_000 })
      .toBe(1)
    const sellerOrder = await seller.page.evaluate(() => window.NostrWebRTC.orders.seller()[0])
    expect(sellerOrder.orderId).toBe(orderId)
    expect(sellerOrder.snapshot.items[0].name).toBe('Coffee beans')
    expect(sellerOrder.snapshot.shipping.addressLine1).toBe('1 Main St')

    // Seller accepts order -> proposes 2-of-3 contract; buyer + arbitrator co-sign.
    const contractRecord = await seller.page.evaluate(async (id) => {
      return await window.NostrWebRTC.escrow.acceptOrder(id)
    }, orderId)
    expect(contractRecord.contract?.v).toBe(2)
    expect(contractRecord.contract?.witnessScript).toMatch(/^5221[0-9a-f]{66}21[0-9a-f]{66}21[0-9a-f]{66}53ae$/)
    await expect.poll(async () => (await relayEvents(request, 30073)).length).toBe(1)
    await buyer.page.evaluate(async (id) => window.NostrWebRTC.escrow.sign(id), orderId)
    const arbSigned = await arbitrator.page.evaluate(async (id) => window.NostrWebRTC.escrow.sign(id), orderId)
    expect(arbSigned.matched).toBe(true)
    expect(arbSigned.status).toBe('accepted')
    await expect.poll(async () => (await relayEvents(request, 30073)).length).toBe(3)
    const finalEscrow = await buyer.page.evaluate((id) => window.NostrWebRTC.escrow.get(id), orderId)
    expect(finalEscrow?.matched).toBe(true)
    expect(finalEscrow?.contract?.escrowAddress).toMatch(/^tb1q/)
    expect(finalEscrow?.contract?.arbitratorFeeSats).toBe(2000)
    const buyerOrder = await buyer.page.evaluate((id) => window.NostrWebRTC.orders.get(id), orderId)
    expect(buyerOrder?.negotiatedEscrow?.escrowAddress).toBe(finalEscrow?.contract?.escrowAddress)

    await seller.context.close()
    await buyer.context.close()
    await arbitrator.context.close()
  })
})

test.describe('Social posts, media, replies and radio announcements', () => {
  test('publish post with image, reply, discussion announcement and radio announcement via API and UI', async ({
    browser,
    request,
  }) => {
    test.setTimeout(120_000)
    await resetRelay(request)
    const author = await newClient(browser, FAST, '#/social')

    const result = await author.page.evaluate(async (png) => {
      const nw = window.NostrWebRTC
      const post = await nw.social.publish({
        title: 'First post',
        body: 'Hello from Nostr social',
        hashtags: ['hello'],
        images: [{ dataUrl: png, name: 'pixel.png', mime: 'image/png', size: 70 }],
      })
      const reply = await nw.social.reply(post.eventId, { body: 'First reply' })
      const media = await nw.social.fetchMedia(post.eventId, post.post.media[0].id)
      const discussion = await nw.social.publishDiscussion(post.id, {
        roomKey: `${nw.identity.getPublicKey()}:room-post:private`,
        roomId: 'room-post',
        hostPubkey: nw.identity.getPublicKey(),
        hostName: 'Author',
        title: 'Post discussion',
        password: 'random-password-123456',
        isPrivate: true,
        createdAt: Date.now(),
      })
      const radio = await nw.social.publishRadio({
        roomKey: `${nw.identity.getPublicKey()}:radio-post:public`,
        roomId: 'radio-post',
        hostPubkey: nw.identity.getPublicKey(),
        hostName: 'Author',
        title: 'Live podcast test',
        isPrivate: false,
        live: true,
        createdAt: Date.now(),
      })
      return {
        post,
        reply,
        mediaMatches: media === png,
        discussion,
        radio,
        stations: nw.social.radioStations(),
        discussionFor: nw.social.discussionFor(post.id),
      }
    }, PNG_DATA_URL)
    expect(result.mediaMatches).toBe(true)
    expect(result.post.event.kind).toBe(1)
    expect(result.reply.post.replyTo?.eventId).toBe(result.post.eventId)
    expect(result.mediaMatches).toBe(true)
    expect(result.discussion.kind).toBe('discussion')
    expect(result.discussionFor?.roomId).toBe('room-post')
    expect(result.stations.map((s: { title: string }) => s.title)).toContain('Live podcast test')

    await expect.poll(async () => (await relayEvents(request, 1)).length).toBeGreaterThanOrEqual(3)
    await expect.poll(async () => (await relayEvents(request, 30077)).length).toBe(1)
    // Discussion password only lives in post-linked event, not a public store/order event.
    const notes = await relayEvents(request, 1)
    expect(notes.some((event) => event.content.includes('First post') || event.content.includes('Hello from Nostr social'))).toBe(true)

    // UI displays feed post, media and published radio station.
    await author.page.locator('.nav-tab', { hasText: 'Social' }).click()
    await expect(author.page.locator('.social-view')).toBeVisible()
    await showGlobalFeed(author.page)
    const firstPostCard = author.page.locator('.social-post', { hasText: 'First post' }).first()
    await expect(firstPostCard).toBeVisible({ timeout: 20_000 })
    await expect(firstPostCard.locator('.sm-image')).toBeVisible({ timeout: 20_000 })
    await expect(author.page.locator('[data-testid="radio-panel"]')).toContainText('Live podcast test')

    // Composer publishes a text post from the UI.
    await author.page.locator('[data-testid="social-post-title"]').fill('UI Post')
    await author.page.locator('[data-testid="social-post-body"]').fill('Published from the composer')
    await author.page.locator('[data-testid="social-publish-post-btn"]').click()
    await expect(author.page.locator('.social-post', { hasText: 'UI Post' })).toBeVisible({ timeout: 20_000 })

    await author.context.close()
  })
})
