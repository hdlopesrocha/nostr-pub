import { expect, test } from '@playwright/test'
import { FAST, newClient, relayEvents, resetRelay } from './helpers'

test.describe('Call mode', () => {
  test('calling a Nostr contact sends a protected password via DM, opens the online contact call screen, connects media and cleans up on hangup', async ({
    browser,
    request,
  }) => {
    test.setTimeout(150_000)
    await resetRelay(request)
    const caller = await newClient(browser)
    const callee = await newClient(browser)
    const callerPk = await caller.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const callerNpub = await caller.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const calleeNpub = await callee.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    // Caller adds Bob as contact and opens the Messenger thread.
    await caller.page.locator('.nav-tab', { hasText: 'Messenger' }).click()
    await expect(caller.page.locator('.messenger-view')).toBeVisible()
    await caller.page.locator('#contact-key-input').fill(calleeNpub)
    await caller.page.locator('#contact-name-input').fill('Bob')
    await caller.page.locator('.add-contact-btn').click()
    await expect(caller.page.locator('.contact-item', { hasText: 'Bob' })).toBeVisible()
    await caller.page.locator('.contact-item', { hasText: 'Bob' }).click()
    await expect(caller.page.locator('.thread-head .peer-name')).toHaveText('Bob')

    // Callee adds Alice as contact but stays on the Offers tab (online anywhere shows the call screen).
    await callee.page.evaluate(async (npub) => {
      await window.NostrWebRTC.messenger.addContact(npub, 'Alice')
    }, callerNpub)
    await expect(callee.page.locator('.nav-tab', { hasText: 'P2P' })).toHaveClass(/active/)

    // Caller starts a video call from the thread header.
    await caller.page.locator('.call-video-btn').click()
    const callerCall = caller.page.locator('[data-testid="call-view"]')
    await expect(callerCall).toBeVisible({ timeout: 20_000 })
    await expect(callerCall).toHaveAttribute('data-call-phase', 'outgoing')
    await expect(callerCall).toHaveAttribute('data-call-direction', 'outgoing')
    await expect(caller.page.locator('[data-testid="outgoing-call-screen"]')).toContainText('Bob')

    // Relay: one encrypted private call offer (kind 30069) + one encrypted call invite DM (kind 4).
    await expect.poll(async () => (await relayEvents(request, 30069)).length).toBe(1)
    await expect.poll(async () => (await relayEvents(request, 4)).length).toBe(1)
    const offerEvent = (await relayEvents(request, 30069))[0]
    const offerEnvelope = JSON.parse(offerEvent.content)
    expect(offerEnvelope).toMatchObject({ v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA-256', iter: 210000 })
    expect(offerEvent.content).not.toContain('Nostr call')
    expect(offerEvent.tags).toContainEqual(['t', 'webrtc-private'])
    const inviteDm = (await relayEvents(request, 4))[0]
    expect(inviteDm.content).toContain('?iv=')
    expect(inviteDm.content).not.toContain('call-invite')
    expect(inviteDm.content).not.toContain('room-invite')

    // Received invite on callee: purpose call, video media, strong generated password, hidden room.
    const received = await callee.page.evaluate(async (peer) => {
      const nw = window.NostrWebRTC
      const deadline = Date.now() + 15_000
      let messages: ReturnType<typeof nw.messenger.messages> = []
      while (Date.now() < deadline) {
        messages = nw.messenger.messages(peer)
        if (messages.some((m) => m.kind === 'invite')) break
        await new Promise((r) => setTimeout(r, 100))
      }
      return {
        invite: messages.find((m) => m.kind === 'invite')?.invite ?? null,
        offers: nw.offers.list(),
        rooms: nw.offers.rooms(),
      }
    }, callerPk)
    expect(received.invite).not.toBeNull()
    expect(received.invite).toMatchObject({ purpose: 'call', media: 'video', title: 'Nostr call', hostPubkey: callerPk })
    expect(received.invite?.password).toMatch(/^[A-Za-z0-9_-]{24}$/)
    expect(received.invite?.password).toMatch(/[A-Z]/)
    expect(received.invite?.password).toMatch(/[a-z]/)
    expect(received.invite?.password).toMatch(/[0-9]/)
    // The private call room is never shown in WebRTC rooms.
    expect(received.offers).toEqual([])
    expect(received.rooms).toEqual([])

    // Callee is online on another tab -> incoming call screen appears automatically.
    const calleeCall = callee.page.locator('[data-testid="call-view"]')
    await expect(calleeCall).toBeVisible({ timeout: 20_000 })
    await expect(calleeCall).toHaveAttribute('data-call-phase', 'incoming')
    await expect(calleeCall).toHaveAttribute('data-call-direction', 'incoming')
    const incomingScreen = callee.page.locator('[data-testid="incoming-call-screen"]')
    await expect(incomingScreen).toContainText('Alice')
    await expect(incomingScreen).toContainText('Video call')
    await expect(callee.page.locator('[data-testid="accept-call-btn"]')).toBeVisible()
    await expect(callee.page.locator('[data-testid="decline-call-btn"]')).toBeVisible()

    // Callee accepts -> both call screens connect over private WebRTC with media.
    await callee.page.locator('[data-testid="accept-call-btn"]').click()
    await expect(calleeCall).toHaveAttribute('data-call-phase', 'connected', { timeout: 30_000 })
    await expect(callerCall).toHaveAttribute('data-call-phase', 'connected', { timeout: 30_000 })
    expect(await callee.page.evaluate(() => window.NostrWebRTC.calls.current()?.phase)).toBe('connected')
    expect(await caller.page.evaluate(() => window.NostrWebRTC.calls.current()?.phase)).toBe('connected')
    // Local camera preview + remote video/audio tiles appear on the call screens.
    await expect(caller.page.locator('[data-testid="call-view"] .tile--local').first()).toBeVisible({
      timeout: 20_000,
    })
    await expect(callee.page.locator('[data-testid="call-view"] .tile--local').first()).toBeVisible({
      timeout: 20_000,
    })
    const callerRemoteVideo = caller.page
      .locator('[data-testid="call-view"] .tile:not(.tile--local):not(.tile--audio) video')
      .first()
    const calleeRemoteVideo = callee.page
      .locator('[data-testid="call-view"] .tile:not(.tile--local):not(.tile--audio) video')
      .first()
    await expect(callerRemoteVideo).toBeVisible({ timeout: 25_000 })
    await expect(calleeRemoteVideo).toBeVisible({ timeout: 25_000 })
    await expect
      .poll(async () => await callerRemoteVideo.evaluate((v) => (v as HTMLVideoElement).videoWidth), { timeout: 25_000 })
      .toBeGreaterThan(0)
    await expect
      .poll(async () => await calleeRemoteVideo.evaluate((v) => (v as HTMLVideoElement).videoWidth), { timeout: 25_000 })
      .toBeGreaterThan(0)
    await expect(caller.page.locator('[data-testid="call-view"] .badge', { hasText: 'Connected' })).toBeVisible()

    // Callee hangs up -> both call screens close, host room deletes offers, ended signal is encrypted.
    await callee.page.locator('[data-testid="hangup-call-btn"]').click()
    await expect(callee.page.locator('[data-testid="call-view"]')).toHaveCount(0, { timeout: 15_000 })
    await expect(caller.page.locator('[data-testid="call-view"]')).toHaveCount(0, { timeout: 15_000 })
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    expect(await callee.page.evaluate(() => window.NostrWebRTC.session.current())).toBeNull()
    expect(await caller.page.evaluate(() => window.NostrWebRTC.room.current())).toBeNull()
    // Callee returns to the Offers tab it was on; caller returns to Messenger.
    await expect(callee.page.locator('.hero-title')).toBeVisible({ timeout: 10_000 })
    await expect(caller.page.locator('.messenger-view')).toBeVisible({ timeout: 10_000 })

    // Call control signal (ended) was sent as an encrypted DM, not plaintext.
    await expect.poll(async () => (await relayEvents(request, 4)).length).toBe(2)
    const allDms = await relayEvents(request, 4)
    for (const ev of allDms) {
      expect(ev.content).toContain('?iv=')
      expect(ev.content).not.toContain('call-signal')
      expect(ev.content).not.toContain('ended')
    }

    await caller.context.close()
    await callee.context.close()
  })

  test('declining an audio call returns the online contact to their view, tells the caller it was declined and closes the room', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const caller = await newClient(browser)
    const callee = await newClient(browser)
    const callerNpub = await caller.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const calleeNpub = await callee.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    await caller.page.evaluate(async (npub) => {
      await window.NostrWebRTC.messenger.addContact(npub, 'Bob')
    }, calleeNpub)
    await callee.page.evaluate(async (npub) => {
      await window.NostrWebRTC.messenger.addContact(npub, 'Alice')
    }, callerNpub)
    await caller.page.locator('.nav-tab', { hasText: 'Messenger' }).click()
    await caller.page.locator('.contact-item', { hasText: 'Bob' }).click()

    await caller.page.locator('.call-audio-btn').click()
    const callerCall = caller.page.locator('[data-testid="call-view"]')
    await expect(callerCall).toHaveAttribute('data-call-phase', 'outgoing', { timeout: 20_000 })
    await expect(callerCall).toHaveAttribute('data-call-media', 'audio')
    await expect(caller.page.locator('[data-testid="outgoing-call-screen"]')).toContainText('Bob')

    // Online callee receives the incoming audio call screen automatically on Offers.
    const calleeCall = callee.page.locator('[data-testid="call-view"]')
    await expect(calleeCall).toHaveAttribute('data-call-phase', 'incoming', { timeout: 20_000 })
    await expect(calleeCall).toHaveAttribute('data-call-media', 'audio')
    await expect(callee.page.locator('[data-testid="incoming-call-screen"]')).toContainText('Alice')
    await expect(callee.page.locator('[data-testid="incoming-call-screen"]')).toContainText('Audio call')

    // Decline: callee returns immediately; caller sees an ended screen with the reason.
    await callee.page.locator('[data-testid="decline-call-btn"]').click()
    await expect(callee.page.locator('[data-testid="call-view"]')).toHaveCount(0, { timeout: 15_000 })
    await expect(callee.page.locator('.hero-title')).toBeVisible({ timeout: 10_000 })

    await expect(callerCall).toHaveAttribute('data-call-phase', 'ended', { timeout: 20_000 })
    await expect(caller.page.locator('[data-testid="call-ended-screen"]')).toContainText('Call declined')
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await caller.page.locator('[data-testid="close-call-btn"]').click()
    await expect(caller.page.locator('[data-testid="call-view"]')).toHaveCount(0)
    await expect(caller.page.locator('.messenger-view')).toBeVisible({ timeout: 10_000 })
    expect(await caller.page.evaluate(() => window.NostrWebRTC.calls.current())).toBeNull()
    expect(await caller.page.evaluate(() => window.NostrWebRTC.room.current())).toBeNull()

    // Declined signal DM is encrypted on relay.
    const dms = await relayEvents(request, 4)
    expect(dms.length).toBeGreaterThanOrEqual(2)
    for (const ev of dms) {
      expect(ev.content).toContain('?iv=')
      expect(ev.content).not.toContain('declined')
      expect(ev.content).not.toContain('call-signal')
    }

    await caller.context.close()
    await callee.context.close()
  })

  test('calls API starts a call, the online contact accepts via calls.accept, and calls.hangup cleans up', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const caller = await newClient(browser)
    const callee = await newClient(browser)
    const calleeNpub = await callee.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    const started = await caller.page.evaluate(async (npub) => {
      return await window.NostrWebRTC.calls.start(npub, { media: 'audio', title: 'API call' })
    }, calleeNpub)
    expect(started).toMatchObject({ direction: 'outgoing', phase: 'outgoing', media: 'audio', title: 'API call' })
    expect(started.invite).toMatchObject({ purpose: 'call', media: 'audio', title: 'API call' })
    expect(started.invite?.password).toMatch(/^[A-Za-z0-9_-]{24}$/)
    expect(await caller.page.evaluate(() => window.NostrWebRTC.calls.current()?.phase)).toBe('outgoing')

    // Online callee automatically gets the incoming screen; accepting via the API connects the call.
    await expect(callee.page.locator('[data-testid="call-view"]')).toHaveAttribute('data-call-phase', 'incoming', {
      timeout: 20_000,
    })
    const accepted = await callee.page.evaluate(async () => {
      const handle = await window.NostrWebRTC.calls.accept({ name: 'Bob' })
      return { hasSession: !!handle, phase: window.NostrWebRTC.calls.current()?.phase }
    })
    expect(accepted.hasSession).toBe(true)
    await expect(caller.page.locator('[data-testid="call-view"]')).toHaveAttribute('data-call-phase', 'connected', {
      timeout: 30_000,
    })
    await expect(callee.page.locator('[data-testid="call-view"]')).toHaveAttribute('data-call-phase', 'connected', {
      timeout: 30_000,
    })
    expect(await caller.page.evaluate(() => window.NostrWebRTC.calls.current()?.connectedAt)).toBeGreaterThan(0)

    await caller.page.evaluate(async () => {
      await window.NostrWebRTC.calls.hangup()
    })
    await expect(caller.page.locator('[data-testid="call-view"]')).toHaveCount(0, { timeout: 15_000 })
    await expect(callee.page.locator('[data-testid="call-view"]')).toHaveCount(0, { timeout: 15_000 })
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    expect(await caller.page.evaluate(() => window.NostrWebRTC.calls.current())).toBeNull()
    expect(await callee.page.evaluate(() => window.NostrWebRTC.session.current())).toBeNull()

    await caller.context.close()
    await callee.context.close()
  })

  test('Android native bridge rings for incoming calls and notification Accept/Decline actions control the call', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const caller = await newClient(browser)
    const callee = await newClient(browser)
    const calleeNpub = await callee.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const callerNpub = await caller.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    // Simulate the Android native shell bridge on the callee device.
    await callee.page.evaluate(() => {
      const calls: Array<{ type: string; callId: string; callerName?: string; media?: string }> = []
      ;(window as unknown as { __nativeCalls: typeof calls }).__nativeCalls = calls
      window.NostrHallAndroid = {
        beginDownload: () => false,
        appendDownloadChunk: () => false,
        finishDownload: () => '{}',
        abortDownload: () => {},
        getDeviceInfo: () => '{"platform":"android"}',
        showIncomingCall: (callId, callerName, media) => {
          calls.push({ type: 'show', callId, callerName, media })
        },
        cancelIncomingCall: (callId) => {
          calls.push({ type: 'cancel', callId })
        },
      }
    })

    // Caller starts an audio call: callee's native bridge must show/ring the incoming call notification.
    await caller.page.evaluate(
      async (npub) => {
        await window.NostrWebRTC.calls.start(npub, { media: 'audio', title: 'Native ring', hostName: 'Alice' })
      },
      calleeNpub,
    )
    const calleeCall = callee.page.locator('[data-testid="call-view"]')
    await expect(calleeCall).toHaveAttribute('data-call-phase', 'incoming', { timeout: 20_000 })
    const callId = await callee.page.evaluate(() => window.NostrWebRTC.calls.current()?.id)
    await expect
      .poll(async () =>
        callee.page.evaluate(
          () => (window as unknown as { __nativeCalls: Array<{ type: string }> }).__nativeCalls.length,
        ),
      )
      .toBe(1)
    const shown = await callee.page.evaluate(
      () =>
        (window as unknown as { __nativeCalls: Array<{ type: string; callId: string; callerName?: string; media?: string }> })
          .__nativeCalls[0],
    )
    expect(shown).toMatchObject({ type: 'show', callId, callerName: 'Alice', media: 'audio' })

    // Native notification action with the wrong call id is ignored.
    expect(
      await callee.page.evaluate(() => window.__nostrHallNativeCallAction?.('accept', 'wrong-call-id')),
    ).toBe(false)

    // Native notification Accept action is delivered into the web call flow and connects both peers.
    expect(await callee.page.evaluate((id) => window.__nostrHallNativeCallAction?.('accept', id), callId)).toBe(true)
    await expect(callee.page.locator('[data-testid="call-view"]')).toHaveAttribute('data-call-phase', 'connected', {
      timeout: 30_000,
    })
    await expect(caller.page.locator('[data-testid="call-view"]')).toHaveAttribute('data-call-phase', 'connected', {
      timeout: 30_000,
    })
    await expect
      .poll(async () =>
        callee.page.evaluate(
          (id) =>
            (window as unknown as { __nativeCalls: Array<{ type: string; callId: string }> }).__nativeCalls.filter(
              (c) => c.type === 'cancel' && c.callId === id,
            ).length,
          callId,
        ),
      )
      .toBeGreaterThanOrEqual(1)
    const cancelsAfterAccept = await callee.page.evaluate(
      () => (window as unknown as { __nativeCalls: Array<{ type: string; callId: string }> }).__nativeCalls,
    )
    expect(cancelsAfterAccept.some((c) => c.type === 'cancel' && c.callId === callId)).toBe(true)

    await caller.page.evaluate(async () => {
      await window.NostrWebRTC.calls.hangup()
    })
    await expect(caller.page.locator('[data-testid="call-view"]')).toHaveCount(0, { timeout: 15_000 })
    await expect(callee.page.locator('[data-testid="call-view"]')).toHaveCount(0, { timeout: 15_000 })

    // Second call: native Decline action ends the incoming call and notifies the caller.
    await caller.page.evaluate(
      async (npub) => {
        await window.NostrWebRTC.calls.start(npub, { media: 'video', title: 'Decline from notification', hostName: 'Alice' })
      },
      calleeNpub,
    )
    await expect(callee.page.locator('[data-testid="call-view"]')).toHaveAttribute('data-call-phase', 'incoming', {
      timeout: 20_000,
    })
    const callId2 = await callee.page.evaluate(() => window.NostrWebRTC.calls.current()?.id)
    expect(callId2).not.toBe(callId)
    const shown2 = await callee.page.evaluate(
      () =>
        (window as unknown as { __nativeCalls: Array<{ type: string; callId: string; callerName?: string; media?: string }> })
          .__nativeCalls
          .filter((c) => c.type === 'show')
          .slice(-1)[0],
    )
    expect(shown2).toMatchObject({ type: 'show', callId: callId2, callerName: 'Alice', media: 'video' })
    expect(await callee.page.evaluate((id) => window.__nostrHallNativeCallAction?.('decline', id), callId2)).toBe(true)
    await expect(callee.page.locator('[data-testid="call-view"]')).toHaveCount(0, { timeout: 15_000 })
    await expect(caller.page.locator('[data-testid="call-view"]')).toHaveAttribute('data-call-phase', 'ended', {
      timeout: 20_000,
    })
    await expect(caller.page.locator('[data-testid="call-ended-screen"]')).toContainText('Call declined')
    const nativeCalls = await callee.page.evaluate(
      () => (window as unknown as { __nativeCalls: Array<{ type: string; callId: string }> }).__nativeCalls,
    )
    expect(nativeCalls.filter((c) => c.type === 'cancel' && c.callId === callId2).length).toBeGreaterThanOrEqual(1)
    await caller.page.locator('[data-testid="close-call-btn"]').click()
    await expect(caller.page.locator('[data-testid="call-view"]')).toHaveCount(0)
    expect(await caller.page.evaluate(() => window.NostrWebRTC.calls.current())).toBeNull()
    expect(await callee.page.evaluate(() => window.NostrWebRTC.session.current())).toBeNull()
    expect(callerNpub).toMatch(/^npub1/)
    expect((await relayEvents(request, 30069)).length).toBe(0)

    await caller.context.close()
    await callee.context.close()
  })

  test('background call listener mode rings for incoming calls and cancels on hangup; normal app starts the service', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const caller = await newClient(browser)
    const callee = await newClient(browser)
    const calleeNpub = await callee.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    // Headless background listener page (same origin/storage/identity as the app).
    const listenerPage = await callee.context.newPage()
    await listenerPage.addInitScript(() => {
      const calls: Array<{ type: string; callId?: string; callerName?: string; media?: string }> = []
      ;(window as unknown as { __listenerNativeCalls: typeof calls }).__listenerNativeCalls = calls
      window.NostrHallAndroid = {
        beginDownload: () => false,
        appendDownloadChunk: () => false,
        finishDownload: () => '{}',
        abortDownload: () => {},
        getDeviceInfo: () => '{"platform":"android","callListener":true}',
        showIncomingCall: (callId, callerName, media) => {
          calls.push({ type: 'show', callId, callerName, media })
        },
        cancelIncomingCall: (callId) => {
          calls.push({ type: 'cancel', callId })
        },
        startCallListenerService: () => {
          calls.push({ type: 'service-start' })
        },
      }
    })
    await listenerPage.goto(`/${FAST}&callListener=1`)
    await listenerPage.waitForFunction(() => window.__nostrHallBackgroundListener === true)
    await expect(listenerPage.locator('.topbar')).toHaveCount(0)

    await caller.page.evaluate(
      async (npub) => {
        await window.NostrWebRTC.calls.start(npub, { media: 'audio', title: 'Background call', hostName: 'Alice' })
      },
      calleeNpub,
    )
    await expect
      .poll(
        async () =>
          listenerPage.evaluate(
            () =>
              (window as unknown as { __listenerNativeCalls: Array<{ type: string }> }).__listenerNativeCalls.filter(
                (c) => c.type === 'show',
              ).length,
          ),
        { timeout: 20_000 },
      )
      .toBe(1)
    const shown = await listenerPage.evaluate(
      () =>
        (window as unknown as { __listenerNativeCalls: Array<{ type: string; callId?: string; callerName?: string; media?: string }> })
          .__listenerNativeCalls.find((c) => c.type === 'show'),
    )
    expect(shown).toMatchObject({ type: 'show', callerName: 'Alice', media: 'audio' })
    expect(shown?.callId).toBeTruthy()

    // Caller cancels: listener receives the encrypted call-signal cancellation and clears the native alert.
    await caller.page.evaluate(async () => {
      await window.NostrWebRTC.calls.hangup()
    })
    await expect
      .poll(
        async () =>
          listenerPage.evaluate(
            (id) =>
              (window as unknown as { __listenerNativeCalls: Array<{ type: string; callId?: string }> })
                .__listenerNativeCalls.filter((c) => c.type === 'cancel' && c.callId === id).length,
            shown!.callId,
          ),
        { timeout: 20_000 },
      )
      .toBeGreaterThanOrEqual(1)
    const listenerCalls = await listenerPage.evaluate(
      () =>
        (window as unknown as { __listenerNativeCalls: Array<{ type: string }> }).__listenerNativeCalls,
    )
    expect(listenerCalls.filter((c) => c.type === 'service-start')).toHaveLength(0)

    // Opening the normal app with the Android bridge asks the native shell to start the foreground service.
    const appPage = await callee.context.newPage()
    await appPage.addInitScript(() => {
      ;(window as unknown as { __serviceStarts: number }).__serviceStarts = 0
      window.NostrHallAndroid = {
        beginDownload: () => false,
        appendDownloadChunk: () => false,
        finishDownload: () => '{}',
        abortDownload: () => {},
        getDeviceInfo: () => '{"platform":"android"}',
        startCallListenerService: () => {
          ;(window as unknown as { __serviceStarts: number }).__serviceStarts += 1
        },
      }
    })
    await appPage.goto(`/${FAST}#/`)
    await appPage.waitForSelector('.topbar')
    expect(await appPage.evaluate(() => (window as unknown as { __serviceStarts: number }).__serviceStarts)).toBe(1)

    await appPage.close()
    await listenerPage.close()
    await caller.context.close()
    await callee.context.close()
  })
})
