import { expect, test } from '@playwright/test'
import {
  expectChat,
  expectGuestConnected,
  newClient,
  relayEvents,
  resetRelay,
  sendChat,
} from './helpers'

test.describe('Messenger, private room invitations and seller public rooms', () => {
  test('contacts, NIP-17 gift-wrapped DMs both ways, legacy NIP-04 compatibility and private WebRTC room invitation with generated strong password', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const seller = await newClient(browser)
    const buyer = await newClient(browser)
    const sellerPk = await seller.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const buyerPk = await buyer.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const sellerNpub = await seller.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const buyerNpub = await buyer.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    // Seller adds buyer contact and opens the thread.
    await seller.page.locator('.nav-tab', { hasText: 'Messenger' }).click()
    await expect(seller.page.locator('.messenger-view')).toBeVisible()
    await seller.page.locator('#contact-key-input').fill(buyerNpub)
    await seller.page.locator('#contact-name-input').fill('Bob Buyer')
    await seller.page.locator('.add-contact-btn').click()
    await expect(seller.page.locator('.contact-item', { hasText: 'Bob Buyer' })).toBeVisible()
    await seller.page.locator('.contact-item', { hasText: 'Bob Buyer' }).click()
    await expect(seller.page.locator('.thread-head .peer-name')).toHaveText('Bob Buyer')

    // Contact list is published as kind 3 with a petname.
    await expect.poll(async () => (await relayEvents(request, 3)).length).toBe(1)
    const contactEvent = (await relayEvents(request, 3))[0]
    expect(contactEvent.pubkey).toBe(sellerPk)
    expect(contactEvent.tags).toContainEqual(['p', buyerPk, '', 'Bob Buyer'])
    expect(contactEvent.tags).toContainEqual(['t', 'nostr-pub'])

    // Seller sends a NIP-17 DM by default: recipient copy + sender copy as kind-1059 gift wraps.
    await seller.page.locator('.messenger-input').fill('Hi Bob — your order is ready for BTC payment.')
    await seller.page.locator('.send-message-btn').click()
    await expect(seller.page.locator('.msg-bubble', { hasText: 'ready for BTC payment' })).toBeVisible({
      timeout: 15_000,
    })
    await expect.poll(async () => (await relayEvents(request, 1059)).length).toBe(2)
    const wraps1 = await relayEvents(request, 1059)
    expect(wraps1.some((wrap) => wrap.tags.some((tag) => tag[0] === 'p' && tag[1] === buyerPk))).toBe(true)
    expect(wraps1.some((wrap) => wrap.tags.some((tag) => tag[0] === 'p' && tag[1] === sellerPk))).toBe(true)
    for (const wrap of wraps1) {
      expect(wrap.kind).toBe(1059)
      expect(wrap.pubkey).not.toBe(sellerPk)
      expect(wrap.content).not.toContain('ready for BTC payment')
      expect(wrap.tags.some((tag) => tag[0] === 'p')).toBe(true)
    }
    expect(await relayEvents(request, 4)).toHaveLength(0)

    // Buyer (still on the Offers tab) sees an unread badge on the Messenger tab.
    await expect(buyer.page.locator('.nav-tab', { hasText: 'Messenger' }).locator('.nav-badge')).toHaveText('1', {
      timeout: 20_000,
    })
    await buyer.page.locator('.nav-tab', { hasText: 'Messenger' }).click()
    await expect(buyer.page.locator('.messenger-view')).toBeVisible()
    await expect(buyer.page.locator('.nav-tab', { hasText: 'Messenger' }).locator('.nav-badge')).toHaveText('1')
    await buyer.page.locator('.conversation-item').first().click()
    await expect(buyer.page.locator('.msg-bubble', { hasText: 'ready for BTC payment' })).toBeVisible()
    await expect(buyer.page.locator('.nav-tab', { hasText: 'Messenger' }).locator('.nav-badge')).toHaveCount(0)

    // Buyer adds seller to contacts (published as a second kind-3 contact list) and replies.
    await buyer.page.locator('#contact-key-input').fill(sellerNpub)
    await buyer.page.locator('#contact-name-input').fill('Alice Seller')
    await buyer.page.locator('.add-contact-btn').click()
    await expect(buyer.page.locator('.contact-item', { hasText: 'Alice Seller' })).toBeVisible()
    await expect(buyer.page.locator('.thread-head .peer-name')).toHaveText('Alice Seller')
    await expect.poll(async () => (await relayEvents(request, 3)).length).toBe(2)
    await buyer.page.locator('.messenger-input').fill('Sounds good — paying now.')
    await buyer.page.locator('.send-message-btn').click()
    await expect(seller.page.locator('.msg-bubble', { hasText: 'Sounds good — paying now.' })).toBeVisible({
      timeout: 20_000,
    })
    await expect.poll(async () => (await relayEvents(request, 1059)).length).toBe(4)

    // Seller opens the invite modal: a strong password is generated automatically.
    await seller.page.locator('.invite-btn').click()
    const inviteModal = seller.page.locator('.modal')
    await expect(inviteModal).toBeVisible()
    const invitePassword = await inviteModal.locator('#invite-password').inputValue()
    expect(invitePassword.length).toBeGreaterThanOrEqual(24)
    expect(invitePassword).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(invitePassword).toMatch(/[A-Z]/)
    expect(invitePassword).toMatch(/[a-z]/)
    expect(invitePassword).toMatch(/[0-9]/)
    await inviteModal.locator('.invite-title-input').fill('Order handoff')
    await inviteModal.locator('.send-invite-btn').click()
    await expect(seller.page.locator('.modal')).toHaveCount(0, { timeout: 30_000 })
    await expect(seller.page.locator('.invite-card', { hasText: 'Order handoff' })).toBeVisible()
    await expect(seller.page.locator('.invite-card')).toContainText('Invitation sent')

    // Private WebRTC room offers + encrypted DM invitation published; no plaintext password/title on relay.
    await expect.poll(async () => (await relayEvents(request, 30069)).length).toBe(2)
    const offers = await relayEvents(request, 30069)
    for (const ev of offers) {
      const envelope = JSON.parse(ev.content)
      expect(envelope).toMatchObject({ v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA-256', iter: 210000 })
      expect(ev.content).not.toContain(invitePassword)
      expect(ev.content).not.toContain('Order handoff')
      expect(ev.tags).toContainEqual(['t', 'webrtc-private'])
    }
    await expect.poll(async () => (await relayEvents(request, 4)).length).toBe(1)
    // The private invite room must never appear in the public WebRTC rooms feed/API.
    await buyer.page.waitForTimeout(500)
    expect(await buyer.page.evaluate(() => window.NostrWebRTC.offers.list())).toEqual([])
    expect(await buyer.page.evaluate(() => window.NostrWebRTC.offers.rooms())).toEqual([])
    const inviteDm = (await relayEvents(request, 4))[0]
    expect(inviteDm.content).toContain('?iv=')
    expect(inviteDm.content).not.toContain(invitePassword)
    expect(inviteDm.content).not.toContain('Order handoff')
    const allWraps = await relayEvents(request, 1059)
    for (const wrap of allWraps) {
      expect(wrap.content).not.toContain(invitePassword)
      expect(wrap.content).not.toContain('Order handoff')
      expect(wrap.content).not.toContain('ready for BTC payment')
      expect(wrap.content).not.toContain('Sounds good')
    }

    // Buyer receives the invite in the thread; password matches what the seller generated.
    await expect(buyer.page.locator('.invite-card', { hasText: 'Order handoff' })).toBeVisible({ timeout: 20_000 })
    const receivedInvite = await buyer.page.evaluate((peer) => {
      const messages = window.NostrWebRTC.messenger.messages(peer)
      const invite = messages.find((m) => m.kind === 'invite')?.invite
      return invite ?? null
    }, sellerPk)
    expect(receivedInvite).not.toBeNull()
    expect(receivedInvite?.password).toBe(invitePassword)
    expect(receivedInvite?.title).toBe('Order handoff')

    // Buyer joins the private room from the invitation.
    await buyer.page.locator('.invite-join-btn').click()
    await expectGuestConnected(buyer.page)
    await expect(buyer.page.locator('[data-testid="guest-title"]')).toContainText('Order handoff')
    expect(buyer.page.url()).toContain('#/')

    // Seller returns to the hosted room via the live pill; chat works both ways.
    await expect(seller.page.locator('.live-pill')).toContainText('Pub Host', { timeout: 20_000 })
    await seller.page.locator('.live-pill').click()
    await expect(seller.page.locator('.ws-title')).toContainText('Order handoff')
    await expect(seller.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })
    await sendChat(seller.page, 'welcome from host')
    await expectChat(buyer.page, 'welcome from host')
    await sendChat(buyer.page, 'thanks seller')
    await expectChat(seller.page, 'thanks seller')

    // Cleanup: leave + close deletes open offers.
    await buyer.page.locator('[data-testid="guest-leave"]').click()
    await expect(buyer.page.locator('.hero-title')).toBeVisible({ timeout: 15_000 })
    await seller.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await seller.context.close()
    await buyer.context.close()
  })

  test('seller publishes a public room under the store name and viewers join it from the store', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const seller = await newClient(browser)
    const buyer = await newClient(browser)

    // Publish a public store via the JS API (UI publishing is covered in store.spec.ts).
    const saved = await seller.page.evaluate(async () => {
      const nw = window.NostrWebRTC
      const pubkey = nw.identity.getPublicKey()
      const storeId = `store-${pubkey.slice(0, 16)}`
      const payload = {
        v: 1 as const,
        type: 'store' as const,
        storeId,
        name: 'Alice Store',
        description: 'Public seller room test',
        payment: { method: 'btc' as const, value: 'bc1qpublicstore' },
        defaultCurrency: 'EUR' as const,
        products: [
          {
            id: 'prd-public',
            name: 'Widget',
            description: 'A widget',
            category: 'Home & Garden',
            price: 25,
            currency: 'EUR' as const,
            images: [],
            createdAt: Date.now(),
          },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      return await nw.stores.save({
        payload,
        images: {},
        isPrivate: false,
        password: '',
        publishedImageIds: [],
      })
    })
    const sellerPk = await seller.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    expect(saved.address).toBe(`30070:${sellerPk}:store-${sellerPk.slice(0, 16)}`)

    // Seller opens their store and publishes a public room from it.
    await seller.page.locator('.nav-tab', { hasText: 'Stores' }).click()
    const ownCard = seller.page.locator('.store-card', { hasText: 'Alice Store' }).first()
    await expect(ownCard).toBeVisible({ timeout: 20_000 })
    await ownCard.locator('.view-store-btn').click()
    await expect(seller.page.locator('.store-detail')).toBeVisible()
    await seller.page.locator('.publish-room-btn').click()
    const modal = seller.page.locator('.modal')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.host-locked')).toContainText('Alice Store')
    await modal.locator('.publish-public-submit').click()

    await expect(seller.page.locator('.ws-title')).toContainText('Alice Store · Public Pub', { timeout: 25_000 })
    await expect(seller.page.locator('[data-testid="host-open-offers"]')).toContainText('3/3', { timeout: 25_000 })

    // Public offers carry the store id + store name in plaintext and are grouped in the feed.
    await expect.poll(async () => (await relayEvents(request, 30069)).length).toBe(3)
    const offers = await relayEvents(request, 30069)
    const storeId = saved.store?.storeId
    for (const ev of offers) {
      expect(ev.tags).toContainEqual(['t', 'store-room'])
      expect(ev.tags).toContainEqual(['store', storeId])
      const payload = JSON.parse(ev.content)
      expect(payload.hostName).toBe('Alice Store')
      expect(payload.storeId).toBe(storeId)
      expect(payload.title).toContain('Alice Store')
    }
    const rooms = await seller.page.evaluate(() => window.NostrWebRTC.offers.rooms())
    expect(rooms.some((room) => room.storeId === storeId && room.hostName === 'Alice Store')).toBe(true)

    // Buyer sees the public room live on the store card and joins it from the store page.
    await buyer.page.locator('.nav-tab', { hasText: 'Stores' }).click()
    const card = buyer.page.locator('.store-card', { hasText: 'Alice Store' }).first()
    await expect(card).toBeVisible({ timeout: 25_000 })
    await expect(card.locator('.public-live-badge')).toBeVisible({ timeout: 25_000 })
    await card.locator('.view-store-btn').click()
    const roomPanel = buyer.page.locator('.public-room-panel.live')
    await expect(roomPanel).toBeVisible({ timeout: 20_000 })
    await expect(roomPanel).toContainText('Alice Store · Public Pub')
    await expect(roomPanel).toContainText('Pub Host Alice Store')
    await roomPanel.locator('.join-public-btn').click()
    const joinModal = buyer.page.locator('.modal')
    await expect(joinModal).toBeVisible()
    await joinModal.locator('input[placeholder="Guest"]').fill('Viewer')
    await joinModal.getByRole('button', { name: /Enter the Pub/i }).click()
    await expectGuestConnected(buyer.page)
    await expect(buyer.page.locator('[data-testid="guest-title"]')).toContainText('Alice Store · Public Pub')
    expect(buyer.page.url()).toContain('#/')
    await expect(seller.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })

    // Cleanup.
    await buyer.page.locator('[data-testid="guest-leave"]').click()
    await expect(buyer.page.locator('.hero-title')).toBeVisible({ timeout: 15_000 })
    await seller.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await seller.context.close()
    await buyer.context.close()
  })

  test('legacy NIP-04 kind-4 messages remain readable alongside NIP-17 default transport', async ({ browser, request }) => {
    await resetRelay(request)
    const alice = await newClient(browser, undefined, '#/p2p')
    const bob = await newClient(browser, undefined, '#/p2p')
    const alicePk = await alice.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const bobPk = await bob.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const bobNpub = await bob.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    const sentLegacy = await alice.page.evaluate(async (npub) => {
      const nw = window.NostrWebRTC
      await nw.messenger.addContact(npub, 'Bob Legacy')
      return await nw.messenger.sendMessage(npub, 'Legacy NIP-04 hello', { transport: 'nip4' })
    }, bobNpub)
    expect(sentLegacy).toMatchObject({ transport: 'nip4', kind: 'text', text: 'Legacy NIP-04 hello', fromMe: true })

    await expect.poll(async () => (await relayEvents(request, 4)).length).toBe(1)
    const legacyEvent = (await relayEvents(request, 4))[0]
    expect(legacyEvent.pubkey).toBe(alicePk)
    expect(legacyEvent.content).toContain('?iv=')
    expect(legacyEvent.content).not.toContain('Legacy NIP-04 hello')
    expect(legacyEvent.tags).toContainEqual(['p', bobPk])
    expect(legacyEvent.tags).toContainEqual(['t', 'nostr-pub'])
    expect(legacyEvent.tags).toContainEqual(['t', 'nostr-dm'])

    await bob.page.locator('.nav-tab', { hasText: 'Messenger' }).click()
    await expect(bob.page.locator('.conversation-item').first()).toBeVisible({ timeout: 20_000 })
    await bob.page.locator('.conversation-item').first().click()
    await expect(bob.page.locator('.msg-bubble', { hasText: 'Legacy NIP-04 hello' })).toBeVisible()
    await expect(bob.page.locator('.msg-transport', { hasText: 'NIP4' })).toBeVisible()

    // A reply defaults to NIP-17 gift wrapping and is delivered to the legacy sender.
    const sentNip17 = await bob.page.evaluate(async (npub) => {
      return await window.NostrWebRTC.messenger.sendMessage(npub, 'NIP-17 reply')
    }, await alice.page.evaluate(() => window.NostrWebRTC.identity.getNpub()))
    expect(sentNip17).toMatchObject({ transport: 'nip17', kind: 'text', text: 'NIP-17 reply' })
    await expect.poll(async () => (await relayEvents(request, 1059)).length).toBe(2)
    const receivedReply = await alice.page.evaluate(async (peer) => {
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        const match = window.NostrWebRTC.messenger.messages(peer).find((m) => m.text === 'NIP-17 reply')
        if (match) return match
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return null
    }, bobPk)
    expect(receivedReply).toMatchObject({ fromMe: false, transport: 'nip17', status: 'sent' })
    expect(await relayEvents(request, 4)).toHaveLength(1)
    const relevantErrors = (errors: string[]) =>
      errors.filter((error) => !/coingecko|ERR_FAILED|CORS|Access to fetch|Failed to load resource/i.test(error))
    expect(relevantErrors(alice.errors)).toEqual([])
    expect(relevantErrors(bob.errors)).toEqual([])
    await alice.context.close()
    await bob.context.close()
  })
})
