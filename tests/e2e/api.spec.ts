import { expect, test } from '@playwright/test'
import { FAST, newClient, relayEvents, resetRelay } from './helpers'

test.describe('API & protocol page + window.NostrWebRTC', () => {
  test('docs page renders the protocol, keeps #/api while navigating sections, and console calls the real API', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const client = await newClient(browser)
    const page = client.page

    await page.goto(`/${FAST}#/api`)
    await page.waitForSelector('.docs-hero')
    await expect(page.locator('.docs-hero h1')).toContainText('Nostr Pub protocol')
    await expect(page.locator('.docs-hero')).toContainText('window.NostrWebRTC')

    // All documented sections exist and mention the real event kinds.
    for (const id of [
      'overview',
      'quickstart',
      'api',
      'console',
      'kinds',
      'filters',
      'offer-event',
      'answer-event',
      'signal-event',
      'delete-event',
      'store-event',
      'catalog',
      'reports',
      'store-order-event',
      'escrow',
      'messenger-events',
      'live-location',
      'dating',
      'games',
      'invites',
      'calls',
      'pricing',
      'payloads',
      'encryption',
      'flow',
      'modes',
      'media',
      'android',
      'releases',
      'interop',
    ]) {
      await expect(page.locator(`#${id}`)).toHaveCount(1)
    }
    await expect(page.locator('#kinds')).toContainText('30069')
    await expect(page.locator('#kinds')).toContainText('1069')
    await expect(page.locator('#kinds')).toContainText('20069')
    await expect(page.locator('#kinds')).toContainText('30070')
    await expect(page.locator('#kinds')).toContainText('30071')
    await expect(page.locator('#kinds')).toContainText('30072')
    await expect(page.locator('#kinds')).toContainText('30073')
    await expect(page.locator('#kinds')).toContainText('1074')
    await expect(page.locator('#kinds')).toContainText('1984')
    await expect(page.locator('#kinds')).toContainText('NIP-02')
    await expect(page.locator('#kinds')).toContainText('NIP-04')
    await expect(page.locator('#store-event')).toContainText('30070')
    await expect(page.locator('#store-event')).toContainText('30071')
    await expect(page.locator('#store-event')).toContainText('AES-256-GCM')
    await expect(page.locator('#store-event')).toContainText('location')
    await expect(page.locator('#store-event')).toContainText('category')
    await expect(page.locator('#store-event')).toContainText('Edit product')
    await expect(page.locator('#store-event')).toContainText('creator only')
    await expect(page.locator('#catalog')).toContainText('OpenStreetMap')
    await expect(page.locator('#catalog')).toContainText('stores.products')
    await expect(page.locator('#catalog')).toContainText('Haversine')
    await expect(page.locator('#store-event')).toContainText('Edit product')
    await expect(page.locator('#reports')).toContainText('kind 1984')
    await expect(page.locator('#reports')).toContainText('NIP-56')
    await expect(page.locator('#reports')).toContainText('seller_inactive')
    await expect(page.locator('#reports')).toContainText('reportThreshold')
    await expect(page.locator('#reports')).toContainText('staleDays')
    await expect(page.locator('#reports')).toContainText('Report store')
    await expect(page.locator('#store-order-event')).toContainText('30072')
    await expect(page.locator('#store-order-event')).toContainText('Add to cart')
    await expect(page.locator('#store-order-event')).toContainText('self escrow')
    await expect(page.locator('#escrow')).toContainText('2-of-2')
    await expect(page.locator('#escrow')).toContainText('P2WSH')
    await expect(page.locator('#escrow')).toContainText('OP_CHECKMULTISIG')
    await expect(page.locator('#escrow')).toContainText('kind 30073')
    await expect(page.locator('#escrow')).toContainText('escrow-request')
    await expect(page.locator('#escrow')).toContainText('PSBT')
    await expect(page.locator('#escrow')).toContainText('no arbitrator')
    await expect(page.locator('#messenger-events')).toContainText('NIP-04')
    await expect(page.locator('#messenger-events')).toContainText('escrow-request')
    await expect(page.locator('#messenger-events')).toContainText('live-location')
    await expect(page.locator('#live-location')).toContainText('live-location')
    await expect(page.locator('#live-location')).toContainText('both')
    await expect(page.locator('#live-location')).toContainText('watchPosition')
    await expect(page.locator('#live-location')).toContainText('sessionId')
    await expect(page.locator('#live-location')).toContainText('chat-location')
    await expect(page.locator('#live-location')).toContainText('sendLocation')
    await expect(page.locator('#payloads')).toContainText('live-location')
    await expect(page.locator('#payloads')).toContainText('category')
    await expect(page.locator('#payloads')).toContainText('location?')
    await expect(page.locator('#payloads')).toContainText('MarketReportEvent')
    await expect(page.locator('#payloads')).toContainText('seller_inactive')
    await expect(page.locator('#messenger-events')).toContainText('kind 3')
    await expect(page.locator('#invites')).toContainText('room-invite')
    await expect(page.locator('#invites')).toContainText('store-room')
    await expect(page.locator('#invites')).toContainText('generated strong password')
    await expect(page.locator('#invites')).toContainText('hidden from Pubs Open Now')
    await expect(page.locator('#offer-event')).toContainText('never shown in Pubs Open Now')
    await expect(page.locator('#pricing')).toContainText('EUR')
    await expect(page.locator('#pricing')).toContainText('CHF')
    await expect(page.locator('#pricing')).toContainText('BTC')
    await expect(page.locator('#invites')).toContainText('Call-mode invitations')
    await expect(page.locator('#calls')).toContainText('Call mode')
    await expect(page.locator('#calls')).toContainText('incoming call screen')
    await expect(page.locator('#calls')).toContainText('call-signal')
    await expect(page.locator('#calls')).toContainText('calls.start')
    await expect(page.locator('#api')).toContainText('messenger.inviteToRoom')
    await expect(page.locator('#api')).toContainText('stores.publishPublicRoom')
    await expect(page.locator('#api')).toContainText('calls.start')
    await expect(page.locator('#api')).toContainText('escrow.request')
    await expect(page.locator('#api')).toContainText('escrow.finalizeRelease')
    await expect(page.locator('#api')).toContainText('2-of-2 P2WSH')
    await expect(page.locator('#api')).toContainText('stores.products')
    await expect(page.locator('#api')).toContainText('stores.categories')
    await expect(page.locator('#api')).toContainText('messenger.sendLocation')
    await expect(page.locator('#api')).toContainText('location.start')
    await expect(page.locator('#api')).toContainText('sendLocation(location)')
    await expect(page.locator('#api')).toContainText('window.NostrPub')
    await expect(page.locator('#api')).toContainText('reports.submit')
    await expect(page.locator('#api')).toContainText('reports.isStoreHidden')
    await expect(page.locator('#api')).toContainText('reports.hiddenStores')
    await expect(page.locator('#overview')).toContainText('Products')
    await expect(page.locator('#overview')).toContainText('live-location')
    await expect(page.locator('#encryption')).toContainText('AES-256-GCM')
    await expect(page.locator('#encryption')).toContainText('PBKDF2')
    await expect(page.locator('#encryption')).toContainText('NIP-44')
    await expect(page.locator('#dating')).toContainText('self-attested')
    await expect(page.locator('#dating')).toContainText('kind-30095')
    await expect(page.locator('#dating')).toContainText('docs/DATING.md')
    await expect(page.locator('#kinds')).toContainText('30100')
    await expect(page.locator('#kinds')).toContainText('1080')
    await expect(page.locator('#kinds')).toContainText('1081')
    await expect(page.locator('#kinds')).toContainText('1082')
    await expect(page.locator('#games')).toContainText('nostr-pub-games/1')
    await expect(page.locator('#games')).toContainText('Portuguese Damas')
    await expect(page.locator('#games')).toContainText('Moedinha')
    await expect(page.locator('#games')).toContainText('Merkle')
    await expect(page.locator('#games')).toContainText('display-only')
    await expect(page.locator('#games')).toContainText('docs/GAMES.md')
    await expect(page.locator('#games')).toContainText('moedinha-guess')
    await expect(page.locator('#games')).toContainText('first-to-3-wins')
    await expect(page.locator('#api')).toContainText('games.createGame')
    await expect(page.locator('#api')).toContainText('games.submitChessMove')
    await expect(page.locator('#api')).toContainText('games.coinGuessAvailability')
    await expect(page.locator('#api')).toContainText('shareResult(gameId)')
    await expect(page.locator('#filters')).toContainText('nostr-pub-game-action')
    await expect(page.locator('#encryption')).toContainText('Game privacy encryption')
    await expect(page.locator('#kinds')).toContainText('30090')
    await expect(page.locator('#kinds')).toContainText('30095')
    await expect(page.locator('#kinds')).toContainText('1076')
    await expect(page.locator('#api')).toContainText('dating.status()')
    await expect(page.locator('#api')).toContainText('dating.moderation')
    await expect(page.locator('#media')).toContainText('File sharing: list first, transfer on request')
    await expect(page.locator('#media')).toContainText('file-request')
    await expect(page.locator('#media')).toContainText('chat-location')
    const appVersion = await page.evaluate(() => window.NostrHall.version)
    const versionedApk = `NostrHall-v${appVersion}.apk`
    await expect(page.locator('#android')).toContainText(versionedApk)
    await expect(page.locator('#android')).toContainText('GitHub Releases')
    await expect(page.locator('#android')).toContainText('never from GitHub Pages')
    await expect(page.locator('#android')).toContainText('Nostr Pub emblem')
    await expect(page.locator('#android')).toContainText('Bitcoin coin (marketplace + self-custodial escrow)')
    await expect(page.locator('#android')).toContainText('broadcast arcs')
    await expect(page.locator('#android')).toContainText('foamy beer mug')
    const aliases = await page.evaluate(() => ({
      pub: window.NostrPub,
      hall: window.NostrHall,
      webrtc: window.NostrWebRTC,
    }))
    expect(aliases.pub).toBe(aliases.hall)
    expect(aliases.pub).toBe(aliases.webrtc)
    await expect(page.locator('#android a', { hasText: versionedApk })).toHaveAttribute(
      'href',
      `https://github.com/hdlopesrocha/nostr-pub/releases/download/v${appVersion}/${versionedApk}`,
    )
    await expect(page.locator('#android')).toContainText('release/NostrHall-android.apk')
    await expect(page.locator('#android')).toContainText('NostrHallAndroid')
    await expect(page.locator('#android')).toContainText('minSdk 26')
    await expect(page.locator('#android')).toContainText('Download Android APK')
    await expect(page.locator('#android')).toContainText('showIncomingCall')
    await expect(page.locator('#android')).toContainText('fullScreenIntent')
    await expect(page.locator('#android')).toContainText('Accept')
    await expect(page.locator('#android')).toContainText('CallListenerService')
    await expect(page.locator('#android')).toContainText('callListener=1')
    await expect(page.locator('#android')).toContainText('BOOT_COMPLETED')
    await expect(page.locator('#releases')).toContainText('Semantic Versioning')
    await expect(page.locator('#releases')).toContainText('vX.Y.Z')
    await expect(page.locator('#releases')).toContainText('versionCode')
    await expect(page.locator('#releases')).toContainText('workflow_dispatch')
    await expect(page.locator('#releases')).toContainText('SHA256SUMS.txt')
    await expect(page.locator('#releases')).toContainText('docs/RELEASE_PROTOCOL.md')
    await expect(page.locator('#releases')).toContainText('releases')
    await expect(page.locator('#releases')).toContainText('release/NostrHall-android.apk')
    await expect(page.locator('#releases')).toContainText('releases/download/vX.Y.Z/NostrHall-vX.Y.Z.apk')
    await expect(page.locator('#releases')).toContainText('APKs are downloaded only from these GitHub Release assets')
    await expect(page.locator('#releases')).toContainText('GitHub Pages hosts only the web app and no APK file')
    await expect(page.locator('#calls')).toContainText('Android incoming calls')
    await expect(page.locator('#calls')).toContainText('CallListenerService')
    await expect(page.locator('#offer-event')).toContainText('kind 30069')
    await expect(page.locator('#answer-event')).toContainText('kind 1069')
    await expect(page.locator('#signal-event')).toContainText('kind 20069')

    // In-page TOC navigation scrolls without leaving the docs route.
    const urlBefore = page.url()
    expect(urlBefore).toContain('#/api')
    await page.locator('.toc-link', { hasText: 'Encryption' }).click()
    await page.waitForTimeout(500)
    expect(page.url()).toContain('#/api')
    await expect(page.locator('.docs-hero h1')).toBeVisible()

    // Live console: queries execute against the running app.
    const out = page.locator('.console-out')
    await page.locator('.console-btn', { hasText: 'identity' }).click()
    const identity = JSON.parse(await out.innerText())
    expect(identity.npub).toMatch(/^npub1/)
    expect(identity.publicKey).toMatch(/^[0-9a-f]{64}$/)

    await page.locator('.console-btn', { hasText: 'config.get()' }).click()
    const config = JSON.parse(await out.innerText())
    expect(config.relays).toEqual(['ws://127.0.0.1:7777'])
    expect(config.hashtag).toBe('nostr-pub')
    expect(Array.isArray(config.iceServers)).toBe(true)

    await page.locator('.console-btn', { hasText: 'offers.list()' }).click()
    expect(JSON.parse(await out.innerText())).toEqual([])

    await page.locator('.console-btn', { hasText: 'kinds + protocol' }).click()
    const kinds = JSON.parse(await out.innerText())
    expect(kinds.protocol).toBe('nostr-webrtc/1')
    expect(kinds.kinds).toEqual({
      OFFER: 30069,
      ANSWER: 1069,
      SIGNAL: 20069,
      DELETE: 5,
      STORE: 30070,
      STORE_IMAGE: 30071,
      STORE_ORDER: 30072,
      NOTE: 1,
      CONTACTS: 3,
      DM: 4,
      DELETE_REQUEST: 5,
      REPOST: 6,
      REACTION: 7,
      SEAL: 13,
      PRIVATE_DM: 14,
      FILE_DM: 15,
      GENERIC_REPOST: 16,
      GIFT_WRAP: 1059,
      MUTE_LIST: 10000,
      PINNED_NOTES: 10001,
      RELAY_LIST: 10002,
      BOOKMARKS: 10003,
      DM_RELAYS: 10050,
      CUSTOM_LIST: 30000,
      ARTICLE: 30023,
      AUTH: 22242,
      HTTP_AUTH: 27235,
      ZAP_REQUEST: 9734,
      ZAP_RECEIPT: 9735,
      SOCIAL_MEDIA: 30077,
      ESCROW_CONTRACT: 30073,
      ESCROW_ACTION: 1074,
      CATEGORY: 30074,
      ARBITRATOR: 30075,
      ARBITRATOR_REVIEW: 30076,
      APP_DATA: 30078,
      AUDIO_ROOM: 30079,
      AUDIO_CONTROL: 1075,
      AUDIO_PRESENCE: 20070,
      DONATION: 30080,
      REPORT: 1984,
      DATING_PROFILE: 30090,
      DATING_PRIVATE: 30091,
      DATING_PHOTO_CHUNK: 30092,
      DATING_REPORT: 30094,
      DATING_GOVERNANCE: 30095,
      DATING_MODERATION_NOTE: 30097,
      DATING_EVIDENCE_CHUNK: 30098,
      DATING_APPEAL: 30099,
      DATING_MODERATION_ACTION: 1076,
      ANONYMOUS_GOVERNANCE: 1077,
      GAME_ACTION: 1080,
      GAME_INVITE_RUMOR: 1081,
      GAME_PRIVATE_RUMOR: 1082,
      GAME_LOBBY: 30100,
    })

    await page.locator('.console-btn', { hasText: 'room.current()' }).click()
    expect(await out.innerText()).toContain('No active hosted room')

    await page.locator('.console-btn', { hasText: 'filesystem' }).click()
    expect(await out.innerText()).toContain('No active hosted room')

    await page.locator('.console-btn', { hasText: 'stores.list()' }).click()
    expect(JSON.parse(await out.innerText())).toEqual([])

    await page.locator('.console-btn', { hasText: 'stores.cart()' }).click()
    expect(JSON.parse(await out.innerText())).toEqual([])

    await page.locator('.console-btn', { hasText: 'fx.get()' }).click()
    const fx = JSON.parse(await out.innerText())
    expect(fx.currencies).toEqual(['EUR', 'USD', 'GBP', 'CHF'])
    expect(fx.rates.EUR).toBeGreaterThan(0)
    expect(fx.rates.USD).toBeGreaterThan(0)

    await page.locator('.console-btn', { hasText: 'messenger' }).click()
    const messenger = JSON.parse(await out.innerText())
    expect(messenger.contacts).toEqual([])
    expect(messenger.conversations).toEqual([])

    await page.locator('.console-btn', { hasText: 'calls.current()' }).click()
    expect(await out.innerText()).toContain('No active call')

    await page.locator('.console-btn', { hasText: 'escrow.records()' }).click()
    expect(JSON.parse(await out.innerText())).toEqual([])

    await page.locator('.console-btn', { hasText: 'location.sharing()' }).click()
    expect(JSON.parse(await out.innerText())).toEqual({ sharing: [] })

    await page.locator('.console-btn', { hasText: 'stores.products()' }).click()
    expect(JSON.parse(await out.innerText())).toEqual({ categories: [], products: [] })

    await page.locator('.console-btn', { hasText: 'reports.list()' }).click()
    const reportsConsole = JSON.parse(await out.innerText())
    expect(reportsConsole).toMatchObject({ hiddenStores: [], reports: [] })
    expect(reportsConsole.config).toEqual({ reportThreshold: 2, staleDays: 30 })

    // Creating a room through the API while on the docs page updates the console.
    const created = await page.evaluate(async () => {
      const room = await window.NostrWebRTC.room.create({
        title: 'Docs demo',
        mode: 'relay',
        caps: { audio: true, video: true },
        isPrivate: false,
        poolSize: 2,
        hostName: 'Alice',
      })
      ;(window as unknown as { __room: typeof room }).__room = room
      return room.snapshot()
    })
    expect(created.openOffers).toBe(2)
    expect(created.title).toBe('Docs demo')
    await expect(page.locator('.live-pill')).toContainText('Pub Host', { timeout: 10_000 })

    await page.locator('.console-btn', { hasText: 'offers.list()' }).click()
    await expect.poll(() => out.innerText()).toContain('Docs demo')
    const offers = JSON.parse(await out.innerText())
    expect(offers.length).toBe(2)

    await page.locator('.console-btn', { hasText: 'room.current()' }).click()
    const roomSnap = JSON.parse(await out.innerText())
    expect(roomSnap.mode).toBe('relay')
    expect(roomSnap.openOffers).toBe(2)
    expect(roomSnap.filesystem.limitBytes).toBe(2 * 1024 * 1024)

    await page.locator('.console-btn', { hasText: 'filesystem' }).click()
    const fsSnap = JSON.parse(await out.innerText())
    expect(fsSnap).toHaveProperty('nodes')
    expect(fsSnap).toHaveProperty('sharedNodes')
    expect(fsSnap.limitBytes).toBe(2 * 1024 * 1024)

    // Activity log shows relay traffic.
    await expect(page.locator('.log-list')).toContainText('Subscribing to #nostr-pub')

    await page.evaluate(async () => {
      await (window as unknown as { __room: { close(): Promise<void> } }).__room.close()
    })
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await client.context.close()
  })

  test('window.NostrWebRTC drives a full session: create, join, share, chat, cleanup, persistence, import and hashtag isolation', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const host = await newClient(browser)
    const guest = await newClient(browser)
    const observer = await newClient(browser)

    const hostNpub = await host.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const guestNpub = await guest.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const guestNsec = await guest.page.evaluate(() => window.NostrWebRTC.identity.exportNsec())
    expect(hostNpub).toMatch(/^npub1/)
    expect(guestNpub).not.toBe(hostNpub)
    expect(guestNsec).toMatch(/^nsec1/)

    // Host creates a room via the API.
    const created = await host.page.evaluate(async () => {
      const nw = window.NostrWebRTC
      const room = await nw.room.create({
        title: 'API room',
        mode: 'duplex',
        caps: { audio: true, video: true },
        isPrivate: false,
        poolSize: 2,
        hostName: 'Alice',
      })
      ;(window as unknown as { __room: typeof room }).__room = room
      return {
        snapshot: room.snapshot(),
        mine: nw.offers.list().filter((o) => o.isMine && o.title === 'API room').length,
        currentRoomId: nw.room.current()?.roomId,
      }
    })
    expect(created.mine).toBe(2)
    expect(created.snapshot.openOffers).toBe(2)
    expect(created.currentRoomId).toBe(created.snapshot.roomId)
    await expect(host.page.locator('.ws-title')).toHaveText('API room', { timeout: 15_000 })

    // Guest waits for the offer to appear in the live feed and joins via the API.
    await expect
      .poll(
        async () =>
          await guest.page.evaluate(
            () => window.NostrWebRTC.offers.list().filter((o) => o.title === 'API room').length,
          ),
        { timeout: 25_000 },
      )
      .toBe(2)
    const joined = await guest.page.evaluate(async () => {
      const nw = window.NostrWebRTC
      const offer = nw.offers.list().find((o) => o.title === 'API room')
      if (!offer) throw new Error('offer vanished')
      const session = await nw.join(offer.offerId, {
        name: 'Bob',
        tracks: { mic: false, cam: false, screen: false },
      })
      const w = window as unknown as {
        __session: typeof session
        __events: string[]
      }
      w.__session = session
      w.__events = []
      session.on('connected', () => w.__events.push('connected'))
      session.on('chat', (m: { from: string; text: string; self: boolean }) =>
        w.__events.push(`chat:${m.from}:${m.text}:${m.self ? 'self' : 'other'}`),
      )
      return { offerId: offer.offerId, snapshot: session.snapshot(), current: nw.session.current()?.offerId }
    })
    expect(joined.current).toBe(joined.offerId)
    expect(joined.snapshot.title).toBe('API room')
    expect(joined.snapshot.canSend).toBe(true)
    await expect
      .poll(async () => await guest.page.evaluate(() => window.NostrWebRTC.session.current()?.snapshot().status), {
        timeout: 25_000,
      })
      .toBe('connected')
    expect(await guest.page.evaluate(() => (window as unknown as { __events: string[] }).__events)).toContain(
      'connected',
    )
    // A replacement offer was issued and the consumed offer + answer were deleted.
    await expect
      .poll(
        async () =>
          await host.page.evaluate(
            () => (window as unknown as { __room: { snapshot(): { openOffers: number } } }).__room.snapshot().openOffers,
          ),
        { timeout: 20_000 },
      )
      .toBe(2)
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(2)
    await expect.poll(async () => (await relayEvents(request, 1069)).length, { timeout: 15_000 }).toBe(0)

    // Host shares its camera via the API; the guest receives the remote track via renegotiation.
    await host.page.evaluate(async () => {
      await (window as unknown as { __room: { share(slot: string): Promise<void> } }).__room.share('cam')
    })
    await expect
      .poll(
        async () =>
          await guest.page.evaluate(
            () =>
              window.NostrWebRTC.session
                .current()
                ?.snapshot()
                .remoteTracks.some((t) => t.label === 'Alice · Camera' && t.kind === 'video') ?? false,
          ),
        { timeout: 25_000 },
      )
      .toBe(true)

    // Guest enables its camera via the API; the host sees it as a sending peer.
    const guestCamOn = await guest.page.evaluate(async () => {
      const s = window.NostrWebRTC.session.current()
      await s?.setTrack('cam', true)
      return s?.snapshot().localTracks.cam.active
    })
    expect(guestCamOn).toBe(true)
    await expect
      .poll(
        async () =>
          await host.page.evaluate(
            () =>
              (window as unknown as { __room: { snapshot(): { peers: { name: string; sending: { cam: boolean } }[] } } })
                .__room.snapshot()
                .peers.some((p) => p.name === 'Bob' && p.sending.cam) ?? false,
          ),
        { timeout: 25_000 },
      )
      .toBe(true)

    // Chat both ways.
    const hostSent = await host.page.evaluate(() => window.NostrWebRTC.room.current()!.sendChat('from api host'))
    expect(hostSent).toBe(true)
    await expect
      .poll(async () => await guest.page.evaluate(() => (window as unknown as { __events: string[] }).__events), {
        timeout: 15_000,
      })
      .toContain('chat:Alice:from api host:other')
    await expect
      .poll(async () => await guest.page.evaluate(() => window.NostrWebRTC.session.current()!.sendChat('from api guest')), {
        timeout: 15_000,
      })
      .toBe(true)
    await expect
      .poll(
        async () =>
          await host.page.evaluate(
            () =>
              (window as unknown as { __room: { snapshot(): { messages: { from: string; text: string; self: boolean }[] } } })
                .__room.snapshot()
                .messages.some((m) => m.from === 'Bob' && m.text === 'from api guest' && !m.self),
          ),
        { timeout: 15_000 },
      )
      .toBe(true)
    expect(await guest.page.evaluate(() => (window as unknown as { __events: string[] }).__events)).toContain(
      'chat:Bob:from api guest:self',
    )

    // Identity, hashtag and relays are locked while a session is active.
    const lockHashtag = await guest.page.evaluate(() => {
      try {
        window.NostrWebRTC.config.set({ hashtag: 'nope' })
        return 'no error'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(lockHashtag).toContain('Leave the Pub or session')
    const lockImport = await host.page.evaluate((nsec) => {
      try {
        window.NostrWebRTC.identity.importKey(nsec)
        return 'no error'
      } catch (err) {
        return (err as Error).message
      }
    }, guestNsec)
    expect(lockImport).toContain('Leave the Pub or session')
    // ICE servers can still be changed mid-session.
    const iceChanged = await host.page.evaluate(() => window.NostrWebRTC.config.set({ iceServers: [] }))
    expect(iceChanged.iceServers).toEqual([])

    // Signals are ephemeral: nothing stored, answers deleted.
    expect((await relayEvents(request, 20069)).length).toBe(0)
    expect((await relayEvents(request, 1069)).length).toBe(0)

    // Host closes via API: offers deleted, guest session ends.
    await host.page.evaluate(async () => {
      await (window as unknown as { __room: { close(): Promise<void> } }).__room.close()
    })
    await expect.poll(async () => await host.page.evaluate(() => window.NostrWebRTC.room.current())).toBeNull()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await expect
      .poll(
        async () =>
          await guest.page.evaluate(
            () => window.NostrWebRTC.offers.list().filter((o) => o.title === 'API room').length,
          ),
        { timeout: 20_000 },
      )
      .toBe(0)
    await expect
      .poll(async () => await guest.page.evaluate(() => window.NostrWebRTC.session.current()?.snapshot().status), {
        timeout: 30_000,
      })
      .not.toBe('connected')
    await guest.page.evaluate(() => window.NostrWebRTC.session.current()?.leave())
    await expect.poll(async () => await guest.page.evaluate(() => window.NostrWebRTC.session.current())).toBeNull()
    expect(await guest.page.locator('.topbar').isVisible()).toBe(true)

    // Identity is stored in localStorage and reused after a reload.
    const stored = await host.page.evaluate(() => ({
      sk: localStorage.getItem('nw.v1.secretKey'),
      relays: JSON.parse(localStorage.getItem('nw.v1.relays') || '[]'),
      hashtag: localStorage.getItem('nw.v1.hashtag'),
    }))
    expect(stored.sk).toMatch(/^[0-9a-f]{64}$/)
    expect(stored.relays).toEqual(['ws://127.0.0.1:7777'])
    await host.page.reload()
    await host.page.waitForSelector('.topbar')
    expect(await host.page.evaluate(() => window.NostrWebRTC.identity.getNpub())).toBe(hostNpub)

    // Importing an existing nsec switches identity and persists across reloads.
    const importedNpub = await observer.page.evaluate(
      (nsec) => window.NostrWebRTC.identity.importKey(nsec),
      guestNsec,
    )
    expect(importedNpub).toBe(guestNpub)
    await observer.page.reload()
    await observer.page.waitForSelector('.topbar')
    expect(await observer.page.evaluate(() => window.NostrWebRTC.identity.getNpub())).toBe(guestNpub)

    // Bad keys are rejected with a clear error.
    const badImport = await observer.page.evaluate(() => {
      try {
        window.NostrWebRTC.identity.importKey('not-a-key')
        return 'no error'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(badImport).toContain('valid nsec1')

    // Hashtag change isolates the signaling namespace.
    const newTag = await host.page.evaluate(() => {
      const cfg = window.NostrWebRTC.config.set({ hashtag: '#Iso Room!' })
      return cfg.hashtag
    })
    expect(newTag).toBe('iso-room')
    await host.page.evaluate(async () => {
      const room = await window.NostrWebRTC.room.create({
        title: 'Iso room',
        mode: 'duplex',
        caps: { audio: true, video: true },
        isPrivate: false,
        poolSize: 1,
        hostName: 'Alice',
      })
      ;(window as unknown as { __room2: typeof room }).__room2 = room
    })
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(1)
    const isoEvents = await relayEvents(request, 30069)
    expect(isoEvents[0].tags.some((t) => t[0] === 't' && t[1] === 'iso-room')).toBe(true)

    // An observer still on the default hashtag does not see it.
    await host.page.waitForTimeout(600)
    const observerOffers = await observer.page.evaluate(() => window.NostrWebRTC.offers.list().length)
    expect(observerOffers).toBe(0)

    // Switching the observer to the same hashtag surfaces the offer.
    await observer.page.evaluate(() => window.NostrWebRTC.config.set({ hashtag: 'iso-room' }))
    await expect
      .poll(
        async () =>
          await observer.page.evaluate(
            () => window.NostrWebRTC.offers.list().filter((o) => o.title === 'Iso room').length,
          ),
        { timeout: 25_000 },
      )
      .toBe(1)

    await host.page.evaluate(async () => {
      await (window as unknown as { __room2: { close(): Promise<void> } }).__room2.close()
    })
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)

    await host.context.close()
    await guest.context.close()
    await observer.context.close()
  })
})
