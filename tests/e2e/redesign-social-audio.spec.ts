import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import * as btc from '@scure/btc-signer'
import { bytesToHex } from '@noble/hashes/utils.js'
import { FAST, newClient, relayEvents, resetRelay, showGlobalFeed } from './helpers'

const MOCK_API = 'http://mock.btc/api'
const BTC_QUERY = `${FAST}&btcApi=${encodeURIComponent(MOCK_API)}`
const AUDIO_QUERY = `${FAST}&audioHeartbeatMs=1000&audioPresenceTtlMs=6000&audioMaintenanceMs=500&audioConnectTimeoutMs=5000`
const FAILOVER_QUERY = `${FAST}&audioHeartbeatMs=1000&audioPresenceTtlMs=6000&audioMaintenanceMs=500&audioConnectTimeoutMs=5000`

function addressScriptHex(address: string): string {
  const decoded = btc.Address(btc.NETWORK).decode(address.trim())
  return bytesToHex(btc.OutScript.encode(decoded))
}

interface ChainMock {
  payments: Map<string, { address: string; amountSats: number; confirmed?: boolean }>
  requests: string[]
}

async function installDonationChainMock(context: BrowserContext): Promise<ChainMock> {
  const state: ChainMock = { payments: new Map(), requests: [] }
  await context.route('http://mock.btc/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    state.requests.push(url.pathname)
    if (req.method() === 'GET' && url.pathname.endsWith('/blocks/tip/height')) {
      await route.fulfill({ status: 200, contentType: 'text/plain', body: '120' })
      return
    }
    if (req.method() === 'GET' && /\/tx\/([0-9a-f]{64})$/.test(url.pathname)) {
      const txid = url.pathname.split('/').pop()!
      const payment = state.payments.get(txid)
      if (!payment) {
        await route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"not found"}' })
        return
      }
      const confirmed = payment.confirmed !== false
      const tx = {
        txid,
        version: 2,
        locktime: 0,
        vin: [{ txid: '0'.repeat(64), vout: 0 }],
        vout: [
          {
            vout: 0,
            value: payment.amountSats,
            scriptpubkey: addressScriptHex(payment.address),
            scriptpubkey_address: payment.address,
          },
        ],
        status: confirmed
          ? { confirmed: true, block_height: 119, block_hash: '1'.repeat(64), block_time: 1_700_000_000 }
          : { confirmed: false },
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(tx) })
      return
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
  })
  return state
}

async function latestPostCard(page: Page, title: string) {
  await expect(page.locator('.social-post', { hasText: title }).first()).toBeVisible({ timeout: 25_000 })
  return page.locator('.social-post', { hasText: title }).first()
}

test.describe('Post discussions, Bitcoin donations and integrated audio conversations', () => {
  test('Bitcoin donations appear in the post discussion only after on-chain verification and can be filtered', async ({
    browser,
    request,
  }) => {
    test.setTimeout(120_000)
    await resetRelay(request)
    const seller = await newClient(browser, BTC_QUERY, '#/social')
    await showGlobalFeed(seller.page)
    const buyer = await newClient(browser, BTC_QUERY, '#/social')
    await showGlobalFeed(buyer.page)
    const sellerChain = await installDonationChainMock(seller.context)
    const buyerChain = await installDonationChainMock(buyer.context)
    void sellerChain

    // Seller creates a post with Bitcoin donations enabled; the address is prefilled from their identity wallet.
    await seller.page.locator('[data-testid="social-post-title"]').fill('Support the Pub')
    await seller.page.locator('[data-testid="social-post-body"]').fill('Enjoying the conversation? Send a tip in sats.')
    await seller.page.locator('[data-testid="composer-enable-donations"]').check()
    await expect(seller.page.locator('[data-testid="composer-donation-address"]')).toHaveValue(/^bc1q/)
    await seller.page.locator('[data-testid="social-publish-post-btn"]').click()

    const sellerCard = await latestPostCard(seller.page, 'Support the Pub')
    await expect(sellerCard.locator('[data-testid="post-donation-summary"]')).toContainText('0 sats confirmed')
    await expect.poll(async () => (await relayEvents(request, 1)).length).toBeGreaterThanOrEqual(1)
    const postEventId = await sellerCard.getAttribute('data-event-id')
    expect(postEventId).toMatch(/^[0-9a-f]{64}$/)

    const buyerCard = await latestPostCard(buyer.page, 'Support the Pub')
    await expect(buyerCard.locator('[data-testid="post-donation-summary"]')).toContainText('0 sats confirmed')

    // A reply is part of the discussion and remains visible alongside donation events.
    await buyerCard.locator('[data-testid="social-reply-btn"]').click()
    await buyerCard.locator('[data-testid="social-reply-body"]').fill('Great post — happy to support!')
    await buyerCard.locator('[data-testid="social-reply-submit"]').click()
    await expect(buyerCard.locator('.social-reply')).toContainText('Great post — happy to support!')

    // Create a pending donation request. It must not count as confirmed.
    await buyerCard.locator('[data-testid="post-donate-btn"]').click()
    await buyerCard.locator('[data-testid="donation-amount-input"]').fill('21000')
    await buyerCard.locator('[data-testid="donation-name-input"]').fill('BitcoinFan')
    await buyerCard.locator('[data-testid="donation-create-btn"]').click()
    const donationEvent = buyerCard.locator('[data-testid="donation-event"]').first()
    await expect(donationEvent).toBeVisible({ timeout: 20_000 })
    await expect(donationEvent.locator('[data-testid="donation-status"]')).toContainText('Awaiting payment')
    await expect(donationEvent).toContainText('BitcoinFan donated 21,000 sats')
    await expect(buyerCard.locator('[data-testid="post-donation-summary"]')).toContainText('0 sats confirmed')
    const address = (await donationEvent.locator('.donation-address').innerText()).trim()
    expect(address).toMatch(/^bc1q/)
    const pending = await buyer.page.evaluate((pid) => window.NostrPub.donations.forPost(pid)[0], postEventId!)
    expect(pending.status).toBe('pending')
    expect(pending.payload).toMatchObject({ amountSats: 21000, donorName: 'BitcoinFan', address, network: 'mainnet' })
    const summaryPending = await buyer.page.evaluate((pid) => window.NostrPub.donations.summary(pid), postEventId!)
    expect(summaryPending).toMatchObject({ totalSats: 0, count: 0, pendingCount: 1 })

    // Attach an on-chain payment txid; verification uses the configured Esplora-compatible provider.
    const txid = 'a1'.repeat(32)
    buyerChain.payments.set(txid, { address, amountSats: 21000, confirmed: true })
    sellerChain.payments.set(txid, { address, amountSats: 21000, confirmed: true })
    await donationEvent.locator('[data-testid="donation-txid-input"]').fill(txid)
    await donationEvent.locator('[data-testid="donation-verify-btn"]').click()
    await expect(donationEvent).toHaveAttribute('data-donation-status', 'confirmed', { timeout: 20_000 })
    await expect(donationEvent.locator('[data-testid="donation-status"]')).toContainText('Confirmed')
    await expect(buyerCard.locator('[data-testid="post-donation-summary"]')).toContainText('21,000 sats confirmed')
    await expect(buyerCard.locator('[data-testid="post-donation-summary"]')).toContainText('1 confirmed donation')

    const confirmed = await buyer.page.evaluate((pid) => window.NostrPub.donations.summary(pid), postEventId!)
    expect(confirmed).toMatchObject({ totalSats: 21000, count: 1, pendingCount: 0 })
    await expect
      .poll(async () => seller.page.evaluate((pid) => window.NostrPub.donations.summary(pid).totalSats, postEventId!))
      .toBe(21000)

    // Donation-only filter hides ordinary replies but keeps the confirmed donation system event.
    await buyerCard.locator('[data-testid="discussion-filter-donations"]').click()
    await expect(buyerCard.locator('.social-reply')).toHaveCount(0)
    await expect(buyerCard.locator('[data-testid="donation-event"]')).toBeVisible()
    await buyerCard.locator('[data-testid="discussion-filter-donations"]').click()
    await expect(buyerCard.locator('.social-reply')).toContainText('Great post — happy to support!')

    // Relay events carry public payment proof data but never any private key material.
    const donationEvents = await relayEvents(request, 30080)
    expect(donationEvents.length).toBeGreaterThanOrEqual(1)
    expect(donationEvents.some((e) => e.content.includes(txid))).toBe(true)
    expect(donationEvents.every((e) => !e.content.includes('storePassword'))).toBe(true)

    await seller.context.close()
    await buyer.context.close()
  })

  test('post audio conversation: listeners join with mic off, password-protected request-to-speak, PTT, revocation and multi-peer P2P tree', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const host = await newClient(browser, AUDIO_QUERY, '#/social')
    await showGlobalFeed(host.page)
    const buyer = await newClient(browser, AUDIO_QUERY, '#/social')
    await showGlobalFeed(buyer.page)
    const carol = await newClient(browser, AUDIO_QUERY, '#/social')
    await showGlobalFeed(carol.page)

    const hostPk = await host.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const buyerPk = await buyer.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const carolPk = await carol.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())

    // Host publishes a post, then starts its live audio table with password + moderator approval policy.
    await host.page.locator('[data-testid="social-post-title"]').fill('Friday pub talk')
    await host.page.locator('[data-testid="social-post-body"]').fill('Pull up a chair and join the live audio conversation.')
    await host.page.locator('[data-testid="social-publish-post-btn"]').click()
    const hostCard = await latestPostCard(host.page, 'Friday pub talk')
    const postEventId = (await hostCard.getAttribute('data-event-id'))!

    await hostCard.locator('[data-testid="audio-start-card"]').waitFor({ state: 'visible' })
    await hostCard.locator('[data-testid="audio-start-title"]').fill('Friday pub talk · live')
    await hostCard.locator('[data-testid="audio-start-policy"]').selectOption('password+moderator')
    await hostCard.locator('[data-testid="audio-start-password"]').fill('speak-secret-42')
    await hostCard.locator('[data-testid="audio-start-btn"]').click()

    await expect.poll(async () => (await host.page.evaluate(() => window.NostrWebRTC.audio.current()?.status)) ?? '').toBe('live')
    const conversationId = (await host.page.evaluate(() => window.NostrWebRTC.audio.current()!.conversationId))!
    expect(conversationId).toMatch(/^conv_/)

    // Metadata is published without plaintext password material.
    await expect.poll(async () => (await relayEvents(request, 30079)).length).toBe(1)
    const roomEvent = (await relayEvents(request, 30079))[0]
    expect(roomEvent.content).not.toContain('speak-secret-42')
    const roomPayload = JSON.parse(roomEvent.content)
    expect(roomPayload.policy).toBe('password+moderator')
    expect(roomPayload.password.publicKey).toMatch(/^0[23][0-9a-f]{64}$/)
    expect(roomPayload.password).not.toHaveProperty('password')
    expect(roomPayload).not.toHaveProperty('speakingPassword')

    // Two listeners open the same post and join as listeners without any password.
    const buyerCard = await latestPostCard(buyer.page, 'Friday pub talk')
    const carolCard = await latestPostCard(carol.page, 'Friday pub talk')
    await expect(buyerCard.locator('[data-testid="audio-join-listener-btn"]')).toBeVisible({ timeout: 25_000 })
    await expect(carolCard.locator('[data-testid="audio-join-listener-btn"]')).toBeVisible({ timeout: 25_000 })
    await buyerCard.locator('[data-testid="audio-join-listener-btn"]').click()
    await carolCard.locator('[data-testid="audio-join-listener-btn"]').click()

    await expect.poll(async () => (await buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.status)) ?? '').toBe('live')
    await expect.poll(async () => (await carol.page.evaluate(() => window.NostrWebRTC.audio.current()?.status)) ?? '').toBe('live')
    const buyerInitial = await buyer.page.evaluate(() => window.NostrWebRTC.audio.current()!)
    expect(buyerInitial).toMatchObject({
      myRole: 'listener',
      canSpeak: false,
      micEnabled: false,
      transmitting: false,
      pttHeld: false,
      policy: 'password+moderator',
    })
    await expect(buyerCard.locator('[data-testid="audio-mic-status"]')).toContainText('Speaking permission unavailable')
    await expect(buyerCard.locator('[data-testid="audio-enable-mic"]')).toBeDisabled()

    // Listeners receive the encrypted end-to-end media key via encrypted Nostr signal.
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.mediaKeyReady)).toBe(true)
    await expect.poll(async () => carol.page.evaluate(() => window.NostrWebRTC.audio.current()?.mediaKeyReady)).toBe(true)

    // P2P tree forms with limited connections (not a full mesh): host connects to both listeners, listeners only upstream.
    await expect.poll(async () => host.page.evaluate(() => window.NostrWebRTC.audio.current()?.topology.connections ?? 0), { timeout: 30_000 }).toBe(2)
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.topology.connections ?? 0), { timeout: 30_000 }).toBe(1)
    await expect.poll(async () => carol.page.evaluate(() => window.NostrWebRTC.audio.current()?.topology.connections ?? 0), { timeout: 30_000 }).toBe(1)
    const buyerTopology = await buyer.page.evaluate(() => window.NostrWebRTC.audio.current()!.topology)
    const carolTopology = await carol.page.evaluate(() => window.NostrWebRTC.audio.current()!.topology)
    expect(buyerTopology.rootId).toBe(hostPk)
    expect(carolTopology.rootId).toBe(hostPk)
    expect(buyerTopology.parentId).toBe(hostPk)
    expect(carolTopology.parentId).toBe(hostPk)
    expect(buyerTopology.neighborIds).not.toContain(carolPk)
    await expect(hostCard.locator('[data-testid="audio-participants"] .audio-participant')).toHaveCount(3)

    // Request-to-speak is rejected with the wrong password before publishing any request.
    await buyerCard.locator('[data-testid="audio-request-password"]').fill('wrong-password')
    await buyerCard.locator('[data-testid="audio-request-speak-btn"]').click()
    await expect(buyerCard.locator('[data-testid="audio-request-message"]')).toContainText('Wrong speaking password')
    await expect(hostCard.locator('[data-testid="audio-moderation"] .request-item')).toHaveCount(0)

    // Correct password sends a signed proof; host sees the pending request and approves it.
    await buyerCard.locator('[data-testid="audio-request-password"]').fill('speak-secret-42')
    await buyerCard.locator('[data-testid="audio-request-speak-btn"]').click()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.request?.status)).toBe('pending')
    const requestId = (await buyer.page.evaluate(() => window.NostrWebRTC.audio.current()!.request!.requestId))!
    await expect(hostCard.locator(`[data-testid="audio-moderation"] .request-item[data-request-id="${requestId}"]`)).toBeVisible({ timeout: 20_000 })

    // An unauthorized listener cannot self-approve.
    const unauthorized = await carol.page.evaluate(async (id) => {
      try {
        await window.NostrWebRTC.audio.approveSpeak(id)
        return ''
      } catch (err) {
        return (err as Error).message
      }
    }, requestId)
    expect(unauthorized).toContain('Only the creator or a moderator')

    await hostCard.locator(`[data-testid="audio-moderation"] .request-item[data-request-id="${requestId}"] [data-testid="audio-approve-request-btn"]`).click()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.myRole)).toBe('speaker')
    const approved = await buyer.page.evaluate(() => window.NostrWebRTC.audio.current()!)
    expect(approved.canSpeak).toBe(true)
    expect(approved.micEnabled).toBe(false)

    // No password or private proof material appears in public control events; only signatures/proofs.
    const controlEvents = await relayEvents(request, 1075)
    expect(controlEvents.length).toBeGreaterThanOrEqual(2)
    for (const event of controlEvents) {
      expect(event.content).not.toContain('speak-secret-42')
    }

    // Explicit microphone enable captures locally but does not transmit until push-to-talk.
    await buyerCard.locator('[data-testid="audio-enable-mic"]').click()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.micEnabled)).toBe(true)
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.transmitting)).toBe(false)
    await expect(buyerCard.locator('[data-testid="audio-mic-status"]')).toContainText('Microphone locally active')

    // Push-to-talk transmits only while held and stops immediately on release.
    const ptt = buyerCard.locator('[data-testid="audio-ptt-btn"]')
    await ptt.hover()
    await buyer.page.mouse.down()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.transmitting), { timeout: 10_000 }).toBe(true)
    // Wait for encrypted audio frames to traverse the multi-hop path host -> Carol.
    await expect
      .poll(async () => hostCard.locator(`.audio-participant[data-pubkey="${buyerPk}"][data-speaking="true"]`).count(), { timeout: 15_000 })
      .toBe(1)
    await expect
      .poll(async () => carolCard.locator(`.audio-participant[data-pubkey="${buyerPk}"][data-speaking="true"]`).count(), { timeout: 15_000 })
      .toBe(1)
    await buyer.page.mouse.up()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.transmitting), { timeout: 10_000 }).toBe(false)

    // Automatic voice detection can be enabled/disabled explicitly and stops transmission when disabled.
    await buyerCard.locator('[data-testid="audio-mode-vad"]').click()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.vadEnabled)).toBe(true)
    const vadSnapshot = await buyer.page.evaluate(() => window.NostrWebRTC.audio.current()!)
    expect(vadSnapshot.audioMode).toBe('vad')
    expect(vadSnapshot.micEnabled).toBe(true)
    await buyerCard.locator('[data-testid="audio-mode-vad"]').click()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.vadEnabled)).toBe(false)
    await buyerCard.locator('[data-testid="audio-mode-ptt"]').click()

    // Revoking a speaker stops their transmission and removes speaking permission immediately.
    await hostCard.locator(`.audio-participant[data-pubkey="${buyerPk}"] button`, { hasText: 'Revoke' }).click()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.canSpeak), { timeout: 20_000 }).toBe(false)
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.micEnabled)).toBe(false)
    const revoked = await buyer.page.evaluate(() => window.NostrWebRTC.audio.current()!)
    expect(revoked.transmitting).toBe(false)
    expect(revoked.myRole).toBe('listener')
    const blockedMic = await buyer.page.evaluate(async () => {
      try {
        await window.NostrWebRTC.audio.enableMicrophone()
        return ''
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(blockedMic).toContain('Speaking permission')

    // Host can change the policy and remove password protection; authVersion rotates and resets grants.
    await hostCard.locator('[data-testid="audio-policy-select"]').selectOption('moderator')
    await hostCard.locator('[data-testid="audio-update-policy-btn"]').click()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.policy), { timeout: 20_000 }).toBe('moderator')
    const updatedRoom = await buyer.page.evaluate((id) => window.NostrWebRTC.audio.room(id), conversationId)
    expect(updatedRoom?.policy).toBe('moderator')
    expect(updatedRoom?.password).toBeUndefined()
    expect(updatedRoom?.authVersion).toBeGreaterThan(1)

    // Listeners leave cleanly and the creator can end the conversation.
    await buyerCard.locator('[data-testid="audio-leave-btn"]').click()
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current())).toBeNull()
    await hostCard.locator('[data-testid="audio-end-btn"]').click()
    await expect.poll(async () => host.page.evaluate(() => window.NostrWebRTC.audio.current())).toBeNull()
    const endedRoom = await host.page.evaluate((id) => window.NostrWebRTC.audio.room(id), conversationId)
    expect(endedRoom?.live).toBe(false)

    await host.context.close()
    await buyer.context.close()
    await carol.context.close()
  })
  test('audio relay tree automatically fails over when a relay parent disappears and resumes encrypted audio forwarding', async ({
    browser,
    request,
  }) => {
    test.setTimeout(150_000)
    await resetRelay(request)
    const host = await newClient(browser, FAILOVER_QUERY, '#/social')
    await showGlobalFeed(host.page)
    const buyer = await newClient(browser, FAILOVER_QUERY, '#/social')
    await showGlobalFeed(buyer.page)
    const carol = await newClient(browser, FAILOVER_QUERY, '#/social')
    await showGlobalFeed(carol.page)
    const hostPk = await host.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const buyerPk = await buyer.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const carolPk = await carol.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())

    // Host opens an audio conversation through the public API and all three peers join the relay tree.
    const { conversationId, postEventId } = await host.page.evaluate(async () => {
      const nw = window.NostrWebRTC
      const post = await nw.social.publish({ body: 'Audio failover test post' })
      const room = await nw.audio.createRoom({ postEventId: post.eventId, policy: 'open', title: 'Failover table' })
      await nw.audio.join(room.conversationId, { name: 'Host' })
      return { conversationId: room.conversationId, postEventId: post.eventId }
    })
    await expect.poll(async () => buyer.page.evaluate((id) => !!window.NostrWebRTC.audio.room(id), conversationId)).toBe(true)
    await expect.poll(async () => carol.page.evaluate((id) => !!window.NostrWebRTC.audio.room(id), conversationId)).toBe(true)
    await buyer.page.evaluate((id) => window.NostrWebRTC.audio.join(id, { name: 'Buyer' }), conversationId)
    await carol.page.evaluate((id) => window.NostrWebRTC.audio.join(id, { name: 'Carol' }), conversationId)
    // Both remaining peers must hold the media key before the host disappears;
    // otherwise no one left in the tree can decrypt the resumed audio stream.
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.mediaKeyReady), { timeout: 20_000 }).toBe(true)
    await expect.poll(async () => carol.page.evaluate(() => window.NostrWebRTC.audio.current()?.mediaKeyReady), { timeout: 20_000 }).toBe(true)
    await expect.poll(async () => host.page.evaluate(() => window.NostrWebRTC.audio.current()?.topology.connections ?? 0), { timeout: 30_000 }).toBe(2)
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.topology.connections ?? 0), { timeout: 30_000 }).toBe(1)
    await expect.poll(async () => carol.page.evaluate(() => window.NostrWebRTC.audio.current()?.topology.connections ?? 0), { timeout: 30_000 }).toBe(1)

    // Buyer gets speaking permission (open policy auto-grant by the online creator) before host disappears.
    await buyer.page.evaluate(() => window.NostrWebRTC.audio.requestToSpeak())
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.canSpeak), { timeout: 20_000 }).toBe(true)
    // Every peer must observe the host's speaking grant before the host leaves.
    await expect
      .poll(
        async () =>
          carol.page.evaluate(
            (pk) => window.NostrWebRTC.audio.current()?.participants.find((p) => p.pubkey === pk)?.role,
            buyerPk,
          ),
        { timeout: 20_000 },
      )
      .toBe('speaker')
    await buyer.page.evaluate(() => window.NostrWebRTC.audio.enableMicrophone())
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.micEnabled)).toBe(true)

    // Abruptly close the host/root tab: presence expires, listeners detect the failure and re-form a new tree.
    await host.context.close()
    await expect
      .poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.topology.rootId), { timeout: 25_000 })
      .not.toBe(hostPk)
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.topology.connections ?? 0), { timeout: 25_000 }).toBe(1)
    await expect.poll(async () => carol.page.evaluate(() => window.NostrWebRTC.audio.current()?.topology.connections ?? 0), { timeout: 25_000 }).toBe(1)
    const buyerTopology = await buyer.page.evaluate(() => window.NostrWebRTC.audio.current()!.topology)
    const carolTopology = await carol.page.evaluate(() => window.NostrWebRTC.audio.current()!.topology)
    expect([buyerPk, carolPk]).toContain(buyerTopology.rootId)
    expect(buyerTopology.rootId).toBe(carolTopology.rootId)
    expect(buyerTopology.neighborIds).toContain(carolPk)
    expect(carolTopology.neighborIds).toContain(buyerPk)

    // Encrypted audio resumes over the new path without rejoining.
    await buyer.page.evaluate(() => window.NostrWebRTC.audio.pushToTalkStart())
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.transmitting), { timeout: 10_000 }).toBe(true)
    await expect
      .poll(async () => carol.page.evaluate((pk) => window.NostrWebRTC.audio.current()?.participants.find((p) => p.pubkey === pk)?.speaking ?? false, buyerPk), { timeout: 20_000 })
      .toBe(true)
    await buyer.page.evaluate(() => window.NostrWebRTC.audio.pushToTalkStop())
    await expect.poll(async () => buyer.page.evaluate(() => window.NostrWebRTC.audio.current()?.transmitting)).toBe(false)

    await buyer.context.close()
    await carol.context.close()
    void postEventId
  })

})
