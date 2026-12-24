import { expect, test } from '@playwright/test'
import {
  createRoom,
  expectChat,
  expectGuestConnected,
  newClient,
  openJoinAndSubmit,
  relayEvents,
  resetRelay,
  sendChat,
  videoStats,
} from './helpers'

test.describe('rooms', () => {
  test('duplex: multiple guests share through host redistribution, toggles and chat forwarding work', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const host = await newClient(browser)
    const bob = await newClient(browser)
    const carol = await newClient(browser)

    await createRoom(host.page, { title: 'Duplex hub', slots: 3, hostName: 'Alice' })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('3/3', { timeout: 25_000 })
    await host.page.locator('[data-testid="host-cam"]').click()
    await expect(host.page.locator('.tile--local', { hasText: 'Camera' })).toBeVisible({ timeout: 15_000 })

    // Bob joins with camera only.
    await openJoinAndSubmit(bob.page, 'Duplex hub', { name: 'Bob', mic: false, cam: true })
    await expectGuestConnected(bob.page)
    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })
    await expect(host.page.locator('.tile', { hasText: 'Bob · Camera' })).toBeVisible({ timeout: 20_000 })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('3/3', { timeout: 25_000 })
    // Bob never enabled mic/screen -> no empty tiles for those slots.
    await expect(host.page.locator('.tile')).toHaveCount(2)

    // Carol joins with camera only. She should receive Alice + Bob.
    await openJoinAndSubmit(carol.page, 'Duplex hub', { name: 'Carol', mic: false, cam: true })
    await expectGuestConnected(carol.page)
    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('2', { timeout: 20_000 })
    await expect(host.page.locator('.tile')).toHaveCount(3, { timeout: 20_000 }) // Host cam + Bob cam + Carol cam
    await expect(carol.page.locator('.tile')).toHaveCount(3, { timeout: 25_000 }) // own + Host + Bob
    await expect(carol.page.locator('.tile', { hasText: 'Bob · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect(carol.page.locator('.tile', { hasText: 'Alice · Camera' })).toBeVisible({ timeout: 20_000 })
    await expect(bob.page.locator('.tile', { hasText: 'Carol · Camera' })).toBeVisible({ timeout: 25_000 })

    // Bob's camera arrived at Carol through the host (redistribution) and decodes.
    await expect
      .poll(
        async () => {
          const tile = carol.page.locator('.tile', { hasText: 'Bob · Camera' })
          return await tile.evaluate((el) => {
            const v = el.querySelector('video') as HTMLVideoElement | null
            return v && v.videoWidth > 0 && v.readyState >= 2 ? v.videoWidth : 0
          })
        },
        { timeout: 25_000 },
      )
      .toBeGreaterThan(0)
    await expect.poll(async () => (await videoStats(carol.page)).playing, { timeout: 25_000 }).toBeGreaterThanOrEqual(3)

    // Chat: Bob -> host + Carol, Carol -> host + Bob, Host -> both.
    await sendChat(bob.page, 'hello from bob')
    await expectChat(host.page, 'hello from bob')
    await expectChat(carol.page, 'hello from bob')
    await sendChat(carol.page, 'hi from carol')
    await expectChat(host.page, 'hi from carol')
    await expectChat(bob.page, 'hi from carol')
    await sendChat(host.page, 'host announcement')
    await expectChat(bob.page, 'host announcement')
    await expectChat(carol.page, 'host announcement')

    // Bob turns his camera off: tile and relay disappear on host and Carol.
    await bob.page.locator('[data-testid="guest-cam"]').click()
    await expect(host.page.locator('.tile', { hasText: 'Bob · Camera' })).toHaveCount(0, { timeout: 20_000 })
    await expect(carol.page.locator('.tile', { hasText: 'Bob · Camera' })).toHaveCount(0, { timeout: 20_000 })
    await expect(host.page.locator('.tile')).toHaveCount(2, { timeout: 15_000 })
    await expect(bob.page.locator('.tile')).toHaveCount(2, { timeout: 15_000 }) // own preview gone, sees Host + Carol

    // Bob turns his camera back on: relay re-appears for Carol.
    await bob.page.locator('[data-testid="guest-cam"]').click()
    await expect(host.page.locator('.tile', { hasText: 'Bob · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect(carol.page.locator('.tile', { hasText: 'Bob · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect
      .poll(
        async () => {
          const tile = carol.page.locator('.tile', { hasText: 'Bob · Camera' })
          return await tile.evaluate((el) => {
            const v = el.querySelector('video') as HTMLVideoElement | null
            return v && v.videoWidth > 0 && v.readyState >= 2 ? v.videoWidth : 0
          })
        },
        { timeout: 25_000 },
      )
      .toBeGreaterThan(0)

    // Carol leaves: host and Bob drop her tracks, Bob keeps seeing Alice.
    await carol.page.locator('[data-testid="guest-leave"]').click()
    await expect(carol.page.getByRole('button', { name: /Open a Pub/i }).first()).toBeVisible({ timeout: 15_000 })
    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })
    await expect(host.page.locator('.tile', { hasText: 'Carol · Camera' })).toHaveCount(0, { timeout: 20_000 })
    await expect(bob.page.locator('.tile', { hasText: 'Carol · Camera' })).toHaveCount(0, { timeout: 20_000 })
    await expect(bob.page.locator('.tile')).toHaveCount(2, { timeout: 15_000 })
    await expect(host.page.locator('.chat-system', { hasText: /Carol (left the room|lost connection)/ })).toBeVisible({
      timeout: 15_000,
    })
    await expect(bob.page.locator('.chat-system', { hasText: /Carol (left the room|lost connection)/ })).toBeVisible({
      timeout: 15_000,
    })

    // Offer slots never leaked: still 3 open offers, no answers stored.
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(3)
    await expect.poll(async () => (await relayEvents(request, 1069)).length, { timeout: 15_000 }).toBe(0)

    await host.context.close()
    await bob.context.close()
    await carol.context.close()
  })

  test('private room: hidden from WebRTC rooms, encrypted offers/answers, wrong password rejected, no plaintext leaks', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const host = await newClient(browser)
    const guest = await newClient(browser)

    await createRoom(host.page, {
      title: 'Secret board',
      slots: 2,
      hostName: 'Alice',
      isPrivate: true,
      password: 's3cret-pass!',
    })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('2/2', { timeout: 25_000 })
    await host.page.locator('[data-testid="host-cam"]').click()
    await expect(host.page.locator('.tile--local', { hasText: 'Camera' })).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => (await relayEvents(request, 30069)).length).toBe(2)

    // Private rooms are invite-only and NEVER listed in WebRTC rooms / offers APIs.
    await guest.page.waitForTimeout(600)
    await expect(guest.page.locator('.offer-card')).toHaveCount(0)
    await expect(guest.page.locator('.offer-card', { hasText: 'Private Pub' })).toHaveCount(0)
    await expect(guest.page.locator('.offer-card', { hasText: 'Secret board' })).toHaveCount(0)
    await expect(guest.page.locator('.empty-card h3')).toContainText("It's quiet in here. Why not open the first Pub?")
    await expect(guest.page.locator('.filter-note')).toContainText('Only public P2P Pubs appear in WebRTC rooms')
    expect(await guest.page.evaluate(() => window.NostrWebRTC.offers.list())).toEqual([])
    expect(await guest.page.evaluate(() => window.NostrWebRTC.offers.rooms())).toEqual([])

    // Only someone who knows the private room key (e.g. from an invitation) can join.
    const { roomId, hostPubkey } = await host.page.evaluate(() => ({
      roomId: window.NostrWebRTC.room.current()!.roomId,
      hostPubkey: window.NostrWebRTC.identity.getPublicKey(),
    }))
    const privateRoomKey = `${hostPubkey}:${roomId}:private`

    // Wrong password -> rejected before anything is published.
    const wrong = await guest.page.evaluate(
      async (key) => {
        try {
          await window.NostrWebRTC.joinRoom(key, {
            name: 'Bob',
            password: 'wrong-password',
            tracks: { mic: false, cam: true, screen: false },
          })
          return { ok: true, name: '', message: '' }
        } catch (err) {
          return { ok: false, name: (err as Error).name, message: (err as Error).message }
        }
      },
      privateRoomKey,
    )
    expect(wrong.ok).toBe(false)
    expect(wrong.name).toBe('WrongPasswordError')
    await expect.poll(async () => (await relayEvents(request, 1069)).length).toBe(0)
    await expect.poll(async () => (await relayEvents(request, 30069)).length).toBe(2)
    expect(await guest.page.evaluate(() => window.NostrWebRTC.session.current())).toBeNull()

    // Correct password joins the hidden room; title is revealed after local decryption.
    await guest.page.evaluate(
      async (key) => {
        await window.NostrWebRTC.joinRoom(key, {
          name: 'Bob',
          password: 's3cret-pass!',
          tracks: { mic: false, cam: true, screen: false },
        })
      },
      privateRoomKey,
    )
    await expectGuestConnected(guest.page)
    await expect(guest.page.locator('[data-testid="guest-title"]')).toHaveText('Secret board')
    await expect(guest.page.locator('.offer-card')).toHaveCount(0) // still never listed

    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })
    await expect(guest.page.locator('.tile', { hasText: 'Alice · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect(host.page.locator('.tile', { hasText: 'Bob · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('2/2', { timeout: 25_000 })

    await sendChat(guest.page, 'encrypted hello')
    await expectChat(host.page, 'encrypted hello')
    await sendChat(host.page, 'encrypted reply')
    await expectChat(guest.page, 'encrypted reply')

    // Relay contains only ciphertext envelopes for offers; answers consumed and deleted.
    const offers = await relayEvents(request, 30069)
    expect(offers.length).toBe(2)
    for (const ev of offers) {
      const envelope = JSON.parse(ev.content)
      expect(envelope.alg).toBe('AES-256-GCM')
      expect(envelope.kdf).toBe('PBKDF2-SHA-256')
      expect(envelope.iter).toBe(210000)
      expect(typeof envelope.ct).toBe('string')
      expect(ev.content).not.toContain('v=0')
      expect(ev.content).not.toContain('Secret board')
      expect(ev.content).not.toContain('Alice')
      const tagNames = ev.tags.map((t) => t[0])
      expect(tagNames).toContain('d')
      expect(ev.tags.some((t) => t[0] === 't' && t[1] === 'webrtc-private')).toBe(true)
      expect(ev.tags.some((t) => t[0] === 'subject')).toBe(false)
      expect(ev.tags.some((t) => t[0] === 't' && String(t[1]).startsWith('mode-'))).toBe(false)
    }
    await expect.poll(async () => (await relayEvents(request, 1069)).length, { timeout: 15_000 }).toBe(0)
    expect((await relayEvents(request, 20069)).length).toBe(0)

    await host.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await host.context.close()
    await guest.context.close()
  })

  test('broadcast: only the host sends media and chat, guests are receive-only', async ({ browser, request }) => {
    await resetRelay(request)
    const host = await newClient(browser)
    const guest = await newClient(browser)

    await createRoom(host.page, { title: 'Town hall', slots: 1, modeTitle: 'Send only', hostName: 'Alice' })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })
    await host.page.locator('[data-testid="host-cam"]').click()
    await expect(host.page.locator('.tile--local', { hasText: 'Camera' })).toBeVisible({ timeout: 15_000 })

    const card = guest.page.locator('.offer-card', { hasText: 'Town hall' })
    await expect(card).toBeVisible({ timeout: 25_000 })
    await expect(card).toContainText('Send only')

    // Join dialog: no media checkboxes, shows the send-only note.
    await card.locator('.join-btn').click()
    const modal = guest.page.locator('.modal')
    await expect(modal.locator('.banner-info')).toContainText('Send-only Pub')
    await expect(modal.locator('.check-chip')).toHaveCount(0)
    await modal.locator('input[placeholder="Guest"]').fill('Bob')
    await modal.getByRole('button', { name: /Enter the Pub/i }).click()
    await expectGuestConnected(guest.page)

    // Guest has no send controls and cannot send chat.
    await expect(guest.page.locator('[data-testid="guest-cam"]')).toHaveCount(0)
    await expect(guest.page.locator('[data-testid="guest-mic"]')).toHaveCount(0)
    await expect(guest.page.locator('.chat-input')).toBeDisabled()
    await expect(guest.page.locator('.chat-note')).toContainText('Send-only Pub')
    const guestSendResult = await guest.page.evaluate(() => window.NostrWebRTC.session.current()?.sendChat('nope'))
    expect(guestSendResult).toBe(false)
    const guestTrackResult = await guest.page.evaluate(async () => {
      const s = window.NostrWebRTC.session.current()
      await s?.setTrack('cam', true)
      return s?.snapshot().localTracks.cam.active
    })
    expect(guestTrackResult).toBeFalsy()

    // Guest receives the host camera.
    await expect(guest.page.locator('.tile', { hasText: 'Alice · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect(guest.page.locator('.tile')).toHaveCount(1, { timeout: 20_000 })
    await expect
      .poll(async () => (await videoStats(guest.page)).playing, { timeout: 25_000 })
      .toBeGreaterThanOrEqual(1)

    // Host sees the guest connected but no guest media tiles.
    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })
    await expect(host.page.locator('.tile')).toHaveCount(1, { timeout: 15_000 })

    // Host chat reaches the guest.
    await sendChat(host.page, 'welcome to the town hall')
    await expectChat(guest.page, 'welcome to the town hall')

    // Host stops camera -> guest tile removed, receive-only guest UI still alive.
    await host.page.locator('[data-testid="host-cam"]').click()
    await expect(guest.page.locator('.tile')).toHaveCount(0, { timeout: 20_000 })
    await expect(guest.page.locator('.stage-empty')).toBeVisible()

    await host.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await host.context.close()
    await guest.context.close()
  })

  test('relay mode: host receives guest media and redistributes it; can also share its own later', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const host = await newClient(browser)
    const bob = await newClient(browser)
    const carol = await newClient(browser)

    await createRoom(host.page, {
      title: 'Relay hub',
      slots: 2,
      modeTitle: 'Receive & redistribute',
      hostName: 'Alice',
    })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('2/2', { timeout: 25_000 })
    // Relay host starts without sharing anything.
    await expect(host.page.locator('.stage-empty')).toBeVisible()

    await openJoinAndSubmit(bob.page, 'Relay hub', { name: 'Bob', mic: false, cam: true })
    await expectGuestConnected(bob.page)
    await expect(host.page.locator('.tile', { hasText: 'Bob · Camera' })).toBeVisible({ timeout: 25_000 })

    await openJoinAndSubmit(carol.page, 'Relay hub', { name: 'Carol', mic: false, cam: true })
    await expectGuestConnected(carol.page)
    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('2', { timeout: 20_000 })
    await expect(host.page.locator('.tile')).toHaveCount(2, { timeout: 20_000 })
    await expect(carol.page.locator('.tile', { hasText: 'Bob · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect(bob.page.locator('.tile', { hasText: 'Carol · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect.poll(async () => (await videoStats(carol.page)).playing, { timeout: 25_000 }).toBeGreaterThanOrEqual(2)

    // Host adds its own camera later: both guests receive it.
    await host.page.locator('[data-testid="host-cam"]').click()
    await expect(bob.page.locator('.tile', { hasText: 'Alice · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect(carol.page.locator('.tile', { hasText: 'Alice · Camera' })).toBeVisible({ timeout: 25_000 })
    await expect(host.page.locator('.tile')).toHaveCount(3, { timeout: 15_000 })

    await sendChat(bob.page, 'relay chat works')
    await expectChat(carol.page, 'relay chat works')
    await expectChat(host.page, 'relay chat works')

    await host.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await host.context.close()
    await bob.context.close()
    await carol.context.close()
  })

  test('audio-only and data-only rooms expose only the enabled capabilities', async ({ browser, request }) => {
    await resetRelay(request)
    const host = await newClient(browser)
    const guest = await newClient(browser)

    // ---------- Audio only ----------
    await createRoom(host.page, { title: 'Voice room', slots: 1, audio: true, video: false, hostName: 'Alice' })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })
    await expect(host.page.locator('[data-testid="host-cam"]')).toHaveCount(0)
    await expect(host.page.locator('[data-testid="host-screen"]')).toHaveCount(0)
    await expect(host.page.locator('[data-testid="host-mic"]')).toBeVisible()

    const voiceCard = guest.page.locator('.offer-card', { hasText: 'Voice room' })
    await expect(voiceCard).toBeVisible({ timeout: 25_000 })
    await expect(voiceCard).toContainText('Audio')
    await expect(voiceCard).not.toContainText('Video')
    await voiceCard.locator('.join-btn').click()
    let modal = guest.page.locator('.modal')
    await expect(modal.locator('.check-chip')).toHaveCount(1)
    await expect(modal.locator('.check-chip', { hasText: 'Microphone' })).toBeVisible()
    await modal.locator('input[placeholder="Guest"]').fill('Bob')
    await modal.getByRole('button', { name: /Enter the Pub/i }).click()
    await expectGuestConnected(guest.page)

    await host.page.locator('[data-testid="host-mic"]').click()
    await expect(guest.page.locator('.tile', { hasText: 'Alice · Microphone' })).toBeVisible({ timeout: 25_000 })
    await expect(host.page.locator('.tile', { hasText: 'Bob · Microphone' })).toBeVisible({ timeout: 25_000 })
    await expect(host.page.locator('.tile')).toHaveCount(1)
    await expect(guest.page.locator('.tile')).toHaveCount(1)
    await expect(guest.page.locator('[data-testid="guest-cam"]')).toHaveCount(0)
    await expect(guest.page.locator('[data-testid="guest-mic"]')).toBeVisible()
    await sendChat(guest.page, 'voice chat works')
    await expectChat(host.page, 'voice chat works')

    await host.page.locator('[data-testid="host-close"]').click()
    await expect(host.page.getByRole('button', { name: /Open a Pub/i }).first()).toBeVisible({ timeout: 15_000 })
    await guest.page.locator('[data-testid="guest-leave"]').click()
    await expect(guest.page.getByRole('button', { name: /Open a Pub/i }).first()).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)

    // ---------- Data only ----------
    await createRoom(host.page, { title: 'Data room', slots: 1, audio: false, video: false, hostName: 'Alice' })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })
    await expect(host.page.locator('[data-testid="host-mic"]')).toHaveCount(0)
    await expect(host.page.locator('[data-testid="host-cam"]')).toHaveCount(0)
    await expect(host.page.locator('.controls')).toContainText('Data-only Pub')

    const dataCard = guest.page.locator('.offer-card', { hasText: 'Data room' })
    await expect(dataCard).toBeVisible({ timeout: 25_000 })
    await expect(dataCard).toContainText('Data only')
    await dataCard.locator('.join-btn').click()
    modal = guest.page.locator('.modal')
    await expect(modal.locator('.check-chip')).toHaveCount(0)
    await expect(modal.locator('.banner-info')).toContainText('Data-only Pub')
    await modal.locator('input[placeholder="Guest"]').fill('Bob')
    await modal.getByRole('button', { name: /Enter the Pub/i }).click()
    await expectGuestConnected(guest.page)
    await expect(guest.page.locator('.controls')).toContainText('Data-only Pub — Pub Chat & files only')
    await expect(guest.page.locator('[data-testid="guest-cam"]')).toHaveCount(0)
    await expect(guest.page.locator('[data-testid="guest-mic"]')).toHaveCount(0)
    await expect(host.page.locator('.tile')).toHaveCount(0)

    await sendChat(host.page, 'data only hello')
    await expectChat(guest.page, 'data only hello')
    await sendChat(guest.page, 'data only reply')
    await expectChat(host.page, 'data only reply')

    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(1)
    await expect.poll(async () => (await relayEvents(request, 1069)).length, { timeout: 15_000 }).toBe(0)

    await host.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await host.context.close()
    await guest.context.close()
  })

  test('capability combos: all-off is rejected; media-only rooms disable chat and files while media still flows', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const host = await newClient(browser)
    const guest = await newClient(browser)

    // Create form validation: at least one capability is required.
    await host.page.getByRole('button', { name: /Open a Pub/i }).first().click()
    let modal = host.page.locator('.modal')
    await modal.locator('input[placeholder="Friday demo"]').fill('No caps')
    await modal.locator('.slot-btn').nth(0).click()
    await modal.locator('.check-chip', { hasText: 'Video' }).click()
    await modal.locator('.check-chip', { hasText: 'Audio' }).click()
    await modal.locator('.check-chip', { hasText: 'Data' }).click()
    await modal.getByRole('button', { name: /Open the Pub/i }).click()
    await expect(modal.locator('.banner-error')).toContainText('Enable at least one capability')
    expect((await relayEvents(request, 30069)).length).toBe(0)

    // Enable video + audio only (data stays off) -> media-only room.
    await modal.locator('.check-chip', { hasText: 'Video' }).click()
    await modal.locator('.check-chip', { hasText: 'Audio' }).click()
    await modal.locator('input[placeholder="Friday demo"]').fill('Media only')
    await modal.getByRole('button', { name: /Open the Pub/i }).click()
    await expect(host.page.locator('.ws-title')).toHaveText('Media only', { timeout: 25_000 })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })
    await expect(host.page.locator('.files-summary')).toHaveCount(0)
    await expect(host.page.locator('.chat-input')).toHaveCount(0)
    await expect(host.page.locator('.data-off')).toContainText('Data (Pub Chat + files) is disabled')

    // Data APIs are inert for this room.
    const apiNoData = await host.page.evaluate(async () => {
      const room = window.NostrWebRTC.room.current()!
      const before = room.snapshot().filesystem.nodes.length
      const res = await room.addFiles([new File(['x'], 'x.txt', { type: 'text/plain' })])
      const folder = room.createFolder(null, 'Nope')
      return {
        accepted: res.accepted.length,
        folder,
        addedNodes: room.snapshot().filesystem.nodes.length - before,
        chat: room.sendChat('nope'),
        caps: room.snapshot().caps,
      }
    })
    expect(apiNoData).toEqual({
      accepted: 0,
      folder: null,
      addedNodes: 0,
      chat: false,
      caps: { audio: true, video: true, data: false },
    })

    // Feed card advertises video + audio, no data.
    const card = guest.page.locator('.offer-card', { hasText: 'Media only' })
    await expect(card).toBeVisible({ timeout: 25_000 })
    await expect(card).toContainText('Video')
    await expect(card).toContainText('Audio')
    await expect(card).not.toContainText('Data')

    // Join dialog explains that data is disabled; guest joins without media.
    await card.locator('.join-btn').click()
    modal = guest.page.locator('.modal')
    await expect(modal.locator('.send-box .field-hint')).toContainText(
      'Media-only Pub — Pub Chat and file sharing are disabled.',
    )
    await modal.locator('input[placeholder="Guest"]').fill('Bob')
    await modal.locator('.check-chip', { hasText: 'Microphone' }).click()
    await modal.locator('.check-chip', { hasText: 'Camera' }).click()
    await modal.getByRole('button', { name: /Enter the Pub/i }).click()
    await expectGuestConnected(guest.page)
    await expect(guest.page.locator('.files-box')).toHaveCount(0)
    await expect(guest.page.locator('.chat-input')).toHaveCount(0)
    await expect(guest.page.locator('.data-off')).toContainText('Data (Pub Chat + files) is disabled')
    expect(await guest.page.evaluate(() => window.NostrWebRTC.session.current()!.sendChat('nope'))).toBe(false)
    expect(await guest.page.evaluate(() => window.NostrWebRTC.session.current()!.requestFile('abc123'))).toBe(false)

    // Media still flows normally in a media-only room.
    await host.page.locator('[data-testid="host-cam"]').click()
    await expect(guest.page.locator('.tile', { hasText: 'Camera' })).toBeVisible({ timeout: 25_000 })
    await expect.poll(async () => (await videoStats(guest.page)).playing, { timeout: 25_000 }).toBeGreaterThanOrEqual(1)

    await host.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await host.context.close()
    await guest.context.close()
  })


  test('feed groups slots into one card per room; two guests joining the same card both connect even when they pick the same slot', async ({
    browser,
    request,
  }) => {
    test.setTimeout(120_000)
    await resetRelay(request)
    const host = await newClient(browser)
    const bob = await newClient(browser)
    const carol = await newClient(browser)

    await createRoom(host.page, { title: 'Solo room', slots: 1, hostName: 'Alice' })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })

    // Both guests see exactly ONE room card (not one card per slot), advertising its open slot.
    for (const guest of [bob, carol]) {
      const card = guest.page.locator('.offer-card', { hasText: 'Solo room' })
      await expect(card).toHaveCount(1, { timeout: 25_000 })
      await expect(card).toContainText('1 open slot')
      await expect(card).toHaveAttribute('data-slots', '1')
    }
    // Grouped API matches the UI: one room entry for the single open slot.
    const grouped = await bob.page.evaluate(() => window.NostrWebRTC.offers.rooms())
    expect(grouped.filter((r) => r.title === 'Solo room')).toHaveLength(1)
    expect(grouped.find((r) => r.title === 'Solo room')).toMatchObject({ openSlots: 1, isMine: false })
    expect(grouped.find((r) => r.title === 'Solo room')!.offers).toHaveLength(1)
    const rawOffers = await bob.page.evaluate(() => window.NostrWebRTC.offers.list())
    expect(rawOffers.filter((o) => o.title === 'Solo room')).toHaveLength(1)
    expect(rawOffers.find((o) => o.title === 'Solo room')!.roomId).toBeTruthy()

    // Both guests open the join dialog from the same room card before either submits.
    for (const [guest, name] of [
      [bob, 'Bob'],
      [carol, 'Carol'],
    ] as const) {
      await guest.page.locator('.offer-card', { hasText: 'Solo room' }).locator('.join-btn').click()
      const modal = guest.page.locator('.modal')
      await modal.locator('input[placeholder="Guest"]').fill(name)
      await modal.locator('.check-chip', { hasText: 'Microphone' }).click()
      await modal.locator('.check-chip', { hasText: 'Camera' }).click()
    }

    // Submit both nearly simultaneously: both target the single open slot.
    await Promise.all([
      bob.page.locator('.modal').getByRole('button', { name: /Enter the Pub/i }).click(),
      carol.page.locator('.modal').getByRole('button', { name: /Enter the Pub/i }).click(),
    ])

    // The host consumes the slot for the first answer, rejects the second via an
    // ephemeral answer-rejected signal, and that guest retries the replacement slot.
    await expectGuestConnected(bob.page)
    await expectGuestConnected(carol.page)
    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('2', { timeout: 25_000 })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })

    await expect
      .poll(
        async () => {
          const logs = await Promise.all([
            bob.page.evaluate(() => window.NostrWebRTC.logs.list().map((l) => l.text)),
            carol.page.evaluate(() => window.NostrWebRTC.logs.list().map((l) => l.text)),
          ])
          return logs.flat().filter((text) => text.includes('Retrying with another open slot')).length
        },
        { timeout: 15_000 },
      )
      .toBeGreaterThanOrEqual(1)

    const hostLogs = await host.page.evaluate(() => window.NostrWebRTC.logs.list().map((l) => l.text))
    expect(hostLogs.some((text) => text.includes('is no longer open; rejecting answer'))).toBe(true)

    // No stale answers or leaked slots: 1 open offer, 0 stored answers, both guests connected.
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(1)
    await expect.poll(async () => (await relayEvents(request, 1069)).length, { timeout: 15_000 }).toBe(0)
    await expect.poll(async () => (await relayEvents(request, 20069)).length).toBe(0)
    const names = await host.page.evaluate(() =>
      window.NostrWebRTC.room
        .current()!
        .snapshot()
        .peers.map((p) => p.name)
        .sort(),
    )
    expect(names).toEqual(['Bob', 'Carol'])

    await host.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await host.context.close()
    await bob.context.close()
    await carol.context.close()
  })

})
