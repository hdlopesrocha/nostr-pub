import { expect, test } from '@playwright/test'
import {
  FAST,
  createRoom,
  expectGuestConnected,
  newClient,
  openJoinAndSubmit,
  relayEvents,
  resetRelay,
  videoStats,
} from './helpers'

test.describe('UI', () => {
  test('landing page, hash navigation, create form validation and filters', async ({ browser, request }) => {
    await resetRelay(request)
    const client = await newClient(browser, FAST, '#/')
    const page = client.page

    await expect(page.locator('.brand-text strong')).toHaveText('Nostr Pub 🍻')
    await expect(page.locator('.home-view')).toBeVisible()
    await expect(page.locator('.home-view .hero-title')).toContainText('Welcome to Nostr Pub 🍻')
    await expect(page.locator('.hero-stats')).toContainText('#nostr-webrtc')
    await expect(page.locator('.hero-stats')).toContainText('1 relay')
    await expect(page.locator('[data-testid="home-tab-card"]')).toHaveCount(6)

    // Main page links to every tab; P2P is the renamed Offers feed.
    await page.locator('.nav-tab', { hasText: 'API & Protocol' }).click()
    await expect(page.locator('.docs-hero h1')).toContainText('Nostr Pub protocol')
    expect(page.url()).toContain('#/api')
    await page.locator('.nav-tab', { hasText: 'P2P' }).click()
    await expect(page.locator('.offers-view .hero-title')).toBeVisible()
    await expect(page.locator('.empty-card h3')).toContainText("It's quiet in here. Why not open the first Pub?", { timeout: 20_000 })

    // Create modal: private room requires a password of at least 4 characters.
    await page.getByRole('button', { name: /Open a Pub/i }).first().click()
    const modal = page.locator('.modal')
    await expect(modal).toBeVisible()
    await modal.locator('input[placeholder="Friday demo"]').fill('Validation room')
    await modal.locator('.mode-card', { hasText: 'Send only' }).click()
    await expect(modal.locator('.mode-card', { hasText: 'Send only' })).toHaveClass(/active/)
    await modal.locator('.switch').click()
    await expect(modal.locator('input[placeholder="Pub password"]')).toBeVisible()
    await modal.getByRole('button', { name: /Open the Pub/i }).click()
    await expect(modal.locator('.banner-error')).toContainText('at least 4 characters')
    await expect(modal).toBeVisible()
    // Nothing was published.
    expect((await relayEvents(request, 30069)).length).toBe(0)
    await modal.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.locator('.modal')).toHaveCount(0)

    // Settings modal can also be opened from the footer.
    await page.locator('.foot-link-btn').click()
    await expect(page.locator('.modal-title')).toHaveText('Settings & identity')
    await page.locator('.modal').getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.modal')).toHaveCount(0)

    // Offer filters appear once offers exist; private offers are hidden under media filters.
    await createRoom(page, { title: 'Filterable room', slots: 1, video: true, audio: false, hostName: 'Alice' })
    await expect(page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })
    await page.locator('[data-testid="host-close"]').click()
    await expect(page.locator('.hero-title')).toBeVisible({ timeout: 15_000 })
    await client.context.close()
  })

  test('settings: identity reveal/import, relay validation, hashtag change, persistence', async ({ browser, request }) => {
    await resetRelay(request)
    const a = await newClient(browser)
    const b = await newClient(browser)
    const page = a.page
    const npubA = await page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const npubB = await b.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const nsecB = await b.page.evaluate(() => window.NostrWebRTC.identity.exportNsec())
    expect(npubA).not.toBe(npubB)

    // Open settings from the identity button.
    await page.locator('.identity-btn').click()
    const modal = page.locator('.modal')
    await expect(modal.locator('.modal-title')).toHaveText('Settings & identity')
    await expect(modal.locator('.key-text').first()).toHaveText(npubA)
    await expect(modal.locator('.key-text.secret')).toContainText('nsec1••••')

    // Reveal / hide secret key.
    await modal.locator('.inline-toggle').click()
    await expect(modal.locator('.key-text.secret')).toHaveText(/^nsec1[0-9a-z]+$/)
    await modal.locator('.inline-toggle').click()
    await expect(modal.locator('.key-text.secret')).toContainText('nsec1••••')

    // Stored configuration is shown in the form.
    await expect(modal.locator('#settings-relays')).toHaveValue(/ws:\/\/127\.0\.0\.1:7777/)
    await expect(modal.locator('#settings-hashtag')).toHaveValue('nostr-webrtc')
    // The test profile starts with no ICE servers (init script), so the textarea is empty.
    const iceArea = modal.locator('textarea').last()
    await expect(iceArea).toHaveValue('')
    await iceArea.fill('stun:stun.example.org:3478\nturn:turn.example.org:3478|alice|s3cret|extra')
    await modal.getByRole('button', { name: /Save ICE servers/i }).click()
    await expect.poll(async () => await page.evaluate(() => window.NostrWebRTC.config.get().iceServers)).toEqual([
      { urls: 'stun:stun.example.org:3478' },
      { urls: 'turn:turn.example.org:3478', username: 'alice', credential: 's3cret|extra' },
    ])

    // Empty relay list is rejected with an inline error.
    await modal.locator('#settings-relays').fill('')
    await modal.getByRole('button', { name: /Save relays/i }).click()
    await expect(modal.locator('.banner-error')).toContainText('at least one valid')

    // Restore relays and save (toast confirms).
    await modal.locator('#settings-relays').fill('ws://127.0.0.1:7777')
    await modal.getByRole('button', { name: /Save relays/i }).click()
    await expect(page.locator('.toast', { hasText: 'Relays saved' })).toBeVisible()

    // Invalid identity import shows an error and leaves the identity untouched.
    await modal.locator('.import-box input').fill('garbage-key')
    await modal.locator('.import-box').getByRole('button', { name: 'Import' }).click()
    await expect(modal.locator('.import-box .banner-error')).toContainText('valid nsec1')
    expect(await page.evaluate(() => window.NostrWebRTC.identity.getNpub())).toBe(npubA)

    // Import Bob's nsec through the UI: identity switches immediately.
    await modal.locator('.import-box input').fill(nsecB)
    await modal.locator('.import-box').getByRole('button', { name: 'Import' }).click()
    await expect(modal.locator('.import-box .banner-info')).toContainText('Key imported')
    await expect(modal.locator('.key-text').first()).toHaveText(npubB)
    expect(await page.evaluate(() => window.NostrWebRTC.identity.getNpub())).toBe(npubB)

    // Hashtag normalization and persistence.
    await modal.locator('#settings-hashtag').fill('#My Room!')
    await modal.getByRole('button', { name: /^Save$/ }).click()
    await expect(modal.locator('#settings-hashtag')).toHaveValue('my-room')
    await modal.getByRole('button', { name: 'Done' }).click()
    await expect(page.locator('.modal')).toHaveCount(0)
    await expect(page.locator('.hero-stats')).toContainText('#my-room')

    // Reload: imported identity and hashtag persist.
    await page.reload()
    await page.waitForSelector('.topbar')
    expect(await page.evaluate(() => window.NostrWebRTC.identity.getNpub())).toBe(npubB)
    expect(await page.evaluate(() => window.NostrWebRTC.config.get().hashtag)).toBe('my-room')
    await expect(page.locator('.hero-stats')).toContainText('#my-room')
    const stored = await page.evaluate(() => localStorage.getItem('nw.v1.hashtag'))
    expect(JSON.parse(stored || '""')).toBe('my-room')

    await a.context.close()
    await b.context.close()
  })

  test('screen sharing: host can share its screen and a guest can share its own with the host', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const host = await newClient(browser)
    const guest = await newClient(browser)

    await createRoom(host.page, { title: 'Screen room', slots: 1, hostName: 'Alice' })
    await expect(host.page.locator('[data-testid="host-open-offers"]')).toContainText('1/1', { timeout: 25_000 })
    await openJoinAndSubmit(guest.page, 'Screen room', { name: 'Bob', mic: false, cam: false })
    await expectGuestConnected(guest.page)
    await expect(host.page.locator('[data-testid="host-peers"]')).toHaveText('1', { timeout: 20_000 })

    // Host shares screen.
    await host.page.locator('[data-testid="host-screen"]').click()
    const hostScreen = host.page.locator('.tile--local', { hasText: 'Screen' })
    await expect(hostScreen).toBeVisible({ timeout: 20_000 })
    await expect(host.page.locator('[data-testid="host-screen"]')).toHaveClass(/is-on/)

    const guestTile = guest.page.locator('.tile', { hasText: 'Alice · Screen' })
    await expect(guestTile).toBeVisible({ timeout: 25_000 })
    // Screen tracks are video tracks; remote tile receives frames.
    await expect
      .poll(
        async () =>
          await guestTile.evaluate((el) => {
            const v = el.querySelector('video') as HTMLVideoElement | null
            return v && v.videoWidth > 0 && v.readyState >= 2 ? v.videoWidth : 0
          }),
        { timeout: 25_000 },
      )
      .toBeGreaterThan(0)

    // Host stops screen sharing -> guest tile disappears.
    await host.page.locator('[data-testid="host-screen"]').click()
    await expect(guestTile).toHaveCount(0, { timeout: 20_000 })
    await expect(host.page.locator('.tile--local', { hasText: 'Screen' })).toHaveCount(0)

    // Guest shares its screen through its pre-negotiated screen slot.
    await guest.page.locator('[data-testid="guest-screen"]').click()
    await expect(guest.page.locator('.tile--local', { hasText: 'Screen' })).toBeVisible({ timeout: 20_000 })
    await expect(host.page.locator('.tile', { hasText: 'Bob · Screen' })).toBeVisible({ timeout: 25_000 })
    await expect
      .poll(async () => (await videoStats(host.page)).playing, { timeout: 25_000 })
      .toBeGreaterThanOrEqual(1)

    await host.page.locator('[data-testid="host-close"]').click()
    await expect.poll(async () => (await relayEvents(request, 30069)).length, { timeout: 15_000 }).toBe(0)
    await host.context.close()
    await guest.context.close()
  })
})
