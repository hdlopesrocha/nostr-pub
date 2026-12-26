import { expect, test } from '@playwright/test'
import { expectGuestConnected, newClient, relayEvents, resetRelay } from './helpers'

test.describe('Marketplace, messenger & invite JavaScript API', () => {
  test('fx, stores, cart and encrypted store unlock work through window.NostrWebRTC', async ({ browser, request }) => {
    await resetRelay(request)
    const seller = await newClient(browser)
    const buyer = await newClient(browser)
    const sellerPk = await seller.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const buyerPk = await buyer.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())

    const saved = await seller.page.evaluate(async () => {
      const nw = window.NostrWebRTC
      const fx = nw.fx.get()
      const conv = nw.fx.convert(100, 'USD')
      const pubkey = nw.identity.getPublicKey()
      const storeId = `store-${pubkey.slice(0, 16)}`
      const payload = {
        v: 1 as const,
        type: 'store' as const,
        storeId,
        name: 'API Store',
        description: 'Created through the JS API',
        payment: { method: 'btc' as const, value: 'bc1qapistore' },
        defaultCurrency: 'USD' as const,
        products: [
          {
            id: 'prd-api',
            name: 'API Widget',
            description: 'Widget description',
            category: 'Electronics',
            price: 100,
            currency: 'USD' as const,
            images: [],
            createdAt: Date.now(),
          },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      const res = await nw.stores.save({ payload, images: {}, isPrivate: false, password: '', publishedImageIds: [] })
      const listed = nw.stores.list()
      const payloadRead = nw.stores.payload(res.address)
      return { fx, conv, res, listed, payloadRead }
    })
    expect(saved.fx.currencies).toEqual(['EUR', 'USD', 'GBP', 'CHF'])
    expect(saved.fx.rates.EUR).toBeGreaterThan(0)
    expect(saved.conv.btc).toBeCloseTo(100 / saved.fx.rates.USD, 8)
    expect(saved.conv.sats).toBe(Math.round(saved.conv.btc * 1e8))
    expect(saved.conv.btcLabel).toMatch(/BTC$/)
    expect(saved.res.store?.name).toBe('API Store')
    expect(saved.res.address).toBe(`30070:${sellerPk}:store-${sellerPk.slice(0, 16)}`)
    expect(saved.listed).toHaveLength(1)
    expect(saved.listed[0]).toMatchObject({ name: 'API Store', isMine: true, productCount: 1, unlocked: true })
    expect(saved.payloadRead?.products[0].name).toBe('API Widget')
    await expect.poll(async () => (await relayEvents(request, 30070)).length).toBe(1)

    // Buyer waits for the store, then locks, pays, and removes via the API.
    await expect
      .poll(async () =>
        buyer.page.evaluate((address) => {
          const store = window.NostrWebRTC.stores.list().find((s) => s.address === address)
          return store ? { name: store.name, unlocked: store.unlocked } : null
        }, saved.res.address),
      )
      .toEqual({ name: 'API Store', unlocked: true })
    const cartFlow = await buyer.page.evaluate(async (address) => {
      const nw = window.NostrWebRTC
      const order = await nw.stores.lock(address, 'prd-api', 'API Buyer')
      const lockedCart = nw.stores.cart()
      const paid = await nw.stores.setOrderStatus(order.orderId, 'paid')
      const paidCart = nw.stores.cart()
      let duplicateLockError = ''
      try {
        await nw.stores.lock(address, 'prd-api', 'Another Buyer')
      } catch (err) {
        duplicateLockError = (err as Error).message
      }
      await nw.stores.removeOrder(order.orderId)
      return { order, lockedCart, paid, paidCart, duplicateLockError, emptyCart: nw.stores.cart() }
    }, saved.res.address)
    expect(cartFlow.order.status).toBe('locked')
    expect(cartFlow.lockedCart).toHaveLength(1)
    expect(cartFlow.lockedCart[0]).toMatchObject({
      productName: 'API Widget',
      storeName: 'API Store',
      price: 100,
      currency: 'USD',
      payloadUnlocked: true,
    })
    expect(cartFlow.lockedCart[0].payment).toEqual({ method: 'btc', value: 'bc1qapistore' })
    expect(cartFlow.paid.status).toBe('paid')
    expect(cartFlow.paidCart[0].order.status).toBe('paid')
    expect(cartFlow.duplicateLockError).toContain('already')
    expect(cartFlow.emptyCart).toEqual([])
    await expect.poll(async () => (await relayEvents(request, 30072)).length, { timeout: 15_000 }).toBe(0)

    // Replace with a password-encrypted store; buyer unlocks it via the API (wrong password rejects).
    const privatePk = await seller.page.evaluate(async (address) => {
      const nw = window.NostrWebRTC
      const payload = nw.stores.payload(address)!
      const encrypted = await nw.stores.save({
        payload: { ...payload, name: 'API Secret Store' },
        images: {},
        isPrivate: true,
        password: 'api-secret-1',
        publishedImageIds: [],
        // intentionally reuse payload fields
      })
      return encrypted.address
    }, saved.res.address)
    expect(privatePk).toBe(saved.res.address)
    const storeEvent = (await relayEvents(request, 30070))[0]
    expect(JSON.parse(storeEvent.content)).toMatchObject({ v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA-256' })
    expect(storeEvent.content).not.toContain('API Secret Store')
    expect(storeEvent.tags).toContainEqual(['t', 'nostr-store-private'])

    await expect
      .poll(async () =>
        buyer.page.evaluate(async (address) => {
          const nw = window.NostrWebRTC
          const store = nw.stores.list().find((s) => s.address === address)
          return store ? { isPrivate: store.isPrivate, unlocked: store.unlocked, payload: nw.stores.payload(address) } : null
        }, saved.res.address),
      )
      .toMatchObject({ isPrivate: true, unlocked: false, payload: null })

    const buyerUnlock = await buyer.page.evaluate(async (address) => {
      const nw = window.NostrWebRTC
      let wrongError: string | null = null
      try {
        await nw.stores.unlock(address, 'wrong-password')
      } catch (err) {
        wrongError = (err as Error).name
      }
      const payload = await nw.stores.unlock(address, 'api-secret-1')
      const store = nw.stores.list().find((s) => s.address === address)
      return { wrongError, payloadName: payload.name, storeName: store?.name, unlocked: store?.unlocked }
    }, saved.res.address)
    expect(buyerUnlock.wrongError).toBe('WrongPasswordError')
    expect(buyerUnlock.payloadName).toBe('API Secret Store')
    expect(buyerUnlock.storeName).toBe('API Secret Store')
    expect(buyerUnlock.unlocked).toBe(true)

    // Remove the store via API.
    await seller.page.evaluate(async (address) => {
      await window.NostrWebRTC.stores.remove(address)
    }, saved.res.address)
    await expect.poll(async () => (await relayEvents(request, 30070)).length, { timeout: 15_000 }).toBe(0)
    expect(await seller.page.evaluate(() => window.NostrWebRTC.stores.list())).toEqual([])

    await seller.context.close()
    await buyer.context.close()
  })

  test('messenger API: contacts, DMs and inviteToRoom/acceptInvite with a generated strong password', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const seller = await newClient(browser)
    const buyer = await newClient(browser)
    const sellerPk = await seller.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const buyerNpub = await buyer.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    const passwords = await seller.page.evaluate(() => ({
      a: window.NostrWebRTC.messenger.generatePassword(),
      b: window.NostrWebRTC.messenger.generatePassword(),
      custom: window.NostrWebRTC.messenger.generatePassword(32),
    }))
    expect(passwords.a).toHaveLength(24)
    expect(passwords.b).toHaveLength(24)
    expect(passwords.a).not.toBe(passwords.b)
    expect(passwords.custom).toHaveLength(32)

    const sent = await seller.page.evaluate(async (npub) => {
      const nw = window.NostrWebRTC
      const contact = await nw.messenger.addContact(npub, 'API Buyer')
      const msg = await nw.messenger.sendMessage(npub, 'api hello buyer')
      const invite = await nw.messenger.inviteToRoom(npub, { title: 'API invite room', poolSize: 1 })
      return { contact, msg, invite }
    }, buyerNpub)
    expect(sent.contact.name).toBe('API Buyer')
    expect(sent.msg).toMatchObject({ kind: 'text', text: 'api hello buyer', status: 'sent', fromMe: true })
    expect(sent.invite.reusedRoom).toBe(false)
    expect(sent.invite.invite.password).toHaveLength(24)
    expect(sent.invite.invite.roomKey).toMatch(new RegExp(`^${sellerPk}:`))
    expect(sent.invite.invite.password).not.toContain(' ')
    await expect.poll(async () => (await relayEvents(request, 3)).length).toBe(1)
    await expect.poll(async () => (await relayEvents(request, 1059)).length).toBe(2)
    await expect.poll(async () => (await relayEvents(request, 4)).length).toBe(1)
    await expect.poll(async () => (await relayEvents(request, 30069)).length).toBe(1)

    const buyerState = await buyer.page.evaluate(async (sellerPubkey) => {
      const nw = window.NostrWebRTC
      // Wait for the relay subscription to deliver both DMs.
      const deadline = Date.now() + 15_000
      let messages = nw.messenger.messages(sellerPubkey)
      while (messages.length < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100))
        messages = nw.messenger.messages(sellerPubkey)
      }
      return { messages, conversations: nw.messenger.conversations() }
    }, sellerPk)
    expect(buyerState.messages).toHaveLength(2)
    const textMsg = buyerState.messages.find((m) => m.kind === 'text')
    const inviteMsg = buyerState.messages.find((m) => m.kind === 'invite')
    expect(textMsg).toMatchObject({ kind: 'text', text: 'api hello buyer', fromMe: false })
    expect(inviteMsg).toBeDefined()
    expect(inviteMsg?.invite?.title).toBe('API invite room')
    expect(inviteMsg?.invite?.password).toBe(sent.invite.invite.password)
    expect(buyerState.conversations[0].unread).toBe(2)

    // Buyer accepts the invitation from the API and connects; host closes, guest leaves.
    await buyer.page.evaluate(async (invite) => {
      await window.NostrWebRTC.messenger.acceptInvite(invite, { name: 'API Guest' })
    }, sent.invite.invite)
    await expectGuestConnected(buyer.page)
    await expect(seller.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })
    const buyerInvite = await buyer.page.evaluate((invite) => invite, sent.invite.invite)
    expect(buyerInvite.password).toBe(sent.invite.invite.password)

    await buyer.page.locator('[data-testid="guest-leave"]').click()
    await seller.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)

    await seller.context.close()
    await buyer.context.close()
  })
})
