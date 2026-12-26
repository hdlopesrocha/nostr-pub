import { expect, test, type Page } from '@playwright/test'
import { FAST, newClient, resetRelay, showGlobalFeed } from './helpers'

const AUDIO_QUERY = `${FAST}&audioHeartbeatMs=1000&audioPresenceTtlMs=6000&audioMaintenanceMs=500&audioConnectTimeoutMs=5000`

async function latestPostCard(page: Page, title: string) {
  await expect(page.locator('.social-post', { hasText: title }).first()).toBeVisible({ timeout: 25_000 })
  return page.locator('.social-post', { hasText: title }).first()
}

test.describe('Post conversation camera & screen sharing', () => {
  test('shares encrypted camera and screen frames between peers, renders live tiles, supports recording and stops on revoke', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const host = await newClient(browser, AUDIO_QUERY, '#/social')
    await showGlobalFeed(host.page)
    const guest = await newClient(browser, AUDIO_QUERY, '#/social')
    await showGlobalFeed(guest.page)
    const hostPk = (await host.page.evaluate(() => window.NostrPub.identity.getPublicKey())).toLowerCase()
    const guestPk = (await guest.page.evaluate(() => window.NostrPub.identity.getPublicKey())).toLowerCase()

    // Host starts open-policy post conversation; guest joins as listener.
    await host.page.locator('[data-testid="social-post-title"]').fill('Pub video table')
    await host.page.locator('[data-testid="social-post-body"]').fill('Camera and screen sharing in a post conversation.')
    await host.page.locator('[data-testid="social-publish-post-btn"]').click()
    const hostCard = await latestPostCard(host.page, 'Pub video table')
    await hostCard.locator('[data-testid="audio-start-card"]').waitFor({ state: 'visible' })
    await hostCard.locator('[data-testid="audio-start-title"]').fill('Video table')
    await hostCard.locator('[data-testid="audio-start-policy"]').selectOption('open')
    await hostCard.locator('[data-testid="audio-start-btn"]').click()
    await expect.poll(async () => (await host.page.evaluate(() => window.NostrPub.audio.current()?.status)) ?? '').toBe('live')
    await expect(hostCard.locator('[data-testid="audio-video-controls"]')).toBeVisible()

    const guestCard = await latestPostCard(guest.page, 'Pub video table')
    await expect(guestCard.locator('[data-testid="audio-join-listener-btn"]')).toBeVisible({ timeout: 25_000 })
    await guestCard.locator('[data-testid="audio-join-listener-btn"]').click()
    await expect.poll(async () => (await guest.page.evaluate(() => window.NostrPub.audio.current()?.status)) ?? '').toBe('live')
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.mediaKeyReady)).toBe(true)
    await expect.poll(async () => host.page.evaluate(() => window.NostrPub.audio.current()?.topology.connections ?? 0), { timeout: 30_000 }).toBe(1)

    // Listeners cannot start camera/screen sharing before speaking permission.
    await expect(guestCard.locator('[data-testid="audio-toggle-camera"]')).toBeDisabled()
    await expect(guestCard.locator('[data-testid="audio-toggle-screen"]')).toBeDisabled()
    const deniedCamera = await guest.page.evaluate(async () => {
      try {
        await window.NostrPub.audio.enableCamera()
        return ''
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(deniedCamera).toContain('Speaking permission is required')

    // Host enables camera: local preview + encrypted frames reach the guest.
    await hostCard.locator('[data-testid="audio-toggle-camera"]').click()
    await expect.poll(async () => host.page.evaluate(() => window.NostrPub.audio.current()?.cameraEnabled)).toBe(true)
    await expect(hostCard.locator('[data-testid="audio-toggle-camera"]')).toContainText('Stop camera')
    const hostSelfTile = hostCard.locator(`[data-testid="conversation-video-tile"][data-pubkey="${hostPk}"][data-kind="camera"]`)
    await expect(hostSelfTile).toBeVisible({ timeout: 20_000 })
    await expect(hostSelfTile).toHaveAttribute('data-self', 'true')
    await expect
      .poll(async () =>
        hostSelfTile.locator('video').evaluate((v) => {
          const el = v as HTMLVideoElement
          return el.readyState >= 2 && el.videoWidth > 0
        }),
      )
      .toBe(true)

    const guestViewOfHostCamera = guestCard.locator(
      `[data-testid="conversation-video-tile"][data-pubkey="${hostPk}"][data-kind="camera"]`,
    )
    await expect(guestViewOfHostCamera).toBeVisible({ timeout: 25_000 })
    await expect(guestViewOfHostCamera).toHaveAttribute('data-self', 'false')
    await expect(guestViewOfHostCamera).toContainText('Host')
    await expect
      .poll(async () =>
        guestViewOfHostCamera.locator('img').evaluate((img) => {
          const el = img as HTMLImageElement
          return el.complete && el.naturalWidth > 0 && el.naturalHeight > 0
        }),
      )
      .toBe(true)
    await expect(guestViewOfHostCamera.locator('img')).toHaveAttribute('src', /^blob:/)
    await expect(hostCard.locator(`.audio-participant[data-pubkey="${hostPk}"]`)).toHaveAttribute('data-camera', 'true')
    await expect(guestCard.locator(`.audio-participant[data-pubkey="${hostPk}"]`)).toHaveAttribute('data-camera', 'true')
    await expect(guestCard.locator(`.audio-participant[data-pubkey="${hostPk}"]`)).toContainText('Camera')
    const guestSnapshot = await guest.page.evaluate(() => {
      const host = window.NostrPub.audio.current()?.participants.find((p) => p.cameraEnabled)
      return host ? { cameraEnabled: host.cameraEnabled, screenSharing: host.screenSharing } : null
    })
    expect(guestSnapshot).toMatchObject({ cameraEnabled: true, screenSharing: false })

    // Guest gets speaking permission and also enables camera; both camera tiles are visible on host.
    await guest.page.evaluate(() => window.NostrPub.audio.requestToSpeak())
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.canSpeak), { timeout: 20_000 }).toBe(true)
    await expect(guestCard.locator('[data-testid="audio-toggle-camera"]')).toBeEnabled({ timeout: 10_000 })
    await guestCard.locator('[data-testid="audio-toggle-camera"]').click()
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.cameraEnabled)).toBe(true)
    const hostViewOfGuestCamera = hostCard.locator(
      `[data-testid="conversation-video-tile"][data-pubkey="${guestPk}"][data-kind="camera"]`,
    )
    await expect(hostViewOfGuestCamera).toBeVisible({ timeout: 25_000 })
    await expect
      .poll(async () =>
        hostViewOfGuestCamera.locator('img').evaluate((img) => {
          const el = img as HTMLImageElement
          return el.complete && el.naturalWidth > 0
        }),
      )
      .toBe(true)
    await expect(hostCard.locator(`.audio-participant[data-pubkey="${guestPk}"]`)).toHaveAttribute('data-camera', 'true')
    await expect(hostCard.locator('[data-testid="conversation-video-tile"][data-kind="camera"]')).toHaveCount(2)

    // Host shares screen: guest receives encrypted screen-share frames and the stream updates.
    await hostCard.locator('[data-testid="audio-toggle-screen"]').click()
    await expect.poll(async () => host.page.evaluate(() => window.NostrPub.audio.current()?.screenSharing), { timeout: 20_000 }).toBe(true)
    await expect(hostCard.locator('[data-testid="audio-toggle-screen"]')).toContainText('Stop screen share')
    const hostScreenSelf = hostCard.locator(
      `[data-testid="conversation-video-tile"][data-pubkey="${hostPk}"][data-kind="screen"]`,
    )
    await expect(hostScreenSelf).toBeVisible({ timeout: 20_000 })
    await expect(hostScreenSelf.locator('video')).toBeVisible()
    const guestViewOfHostScreen = guestCard.locator(
      `[data-testid="conversation-video-tile"][data-pubkey="${hostPk}"][data-kind="screen"]`,
    )
    await expect(guestViewOfHostScreen).toBeVisible({ timeout: 25_000 })
    await expect(guestViewOfHostScreen).toContainText('Screen share')
    await expect
      .poll(async () =>
        guestViewOfHostScreen.locator('img').evaluate((img) => {
          const el = img as HTMLImageElement
          return el.complete && el.naturalWidth > 0 && el.naturalHeight > 0
        }),
      )
      .toBe(true)
    const firstScreenSrc = await guestViewOfHostScreen.locator('img').getAttribute('src')
    await expect
      .poll(async () => guestViewOfHostScreen.locator('img').getAttribute('src'), { timeout: 15_000 })
      .not.toBe(firstScreenSrc)
    await expect(guestCard.locator(`.audio-participant[data-pubkey="${hostPk}"]`)).toHaveAttribute('data-screen', 'true')
    await expect(guestCard.locator(`.audio-participant[data-pubkey="${hostPk}"]`)).toContainText('Screen')
    const guestVideoSnapshot = await guest.page.evaluate(() => {
      const host = window.NostrPub.audio.current()?.participants.find((p) => p.screenSharing)
      return host ? { cameraEnabled: host.cameraEnabled, screenSharing: host.screenSharing } : null
    })
    expect(guestVideoSnapshot).toMatchObject({ cameraEnabled: true, screenSharing: true })

    // Recording while camera + screen are active exercises the video composition without errors.
    await hostCard.locator('[data-testid="audio-record-btn"]').click()
    await expect(hostCard.locator('[data-testid="audio-recording"]')).toHaveAttribute('data-recording-status', 'recording', { timeout: 20_000 })
    await host.page.waitForTimeout(1800)
    await hostCard.locator('[data-testid="audio-record-stop-btn"]').click()
    await expect(hostCard.locator('[data-testid="audio-recording-result"]')).toBeVisible({ timeout: 30_000 })
    await expect(hostCard.locator('[data-testid="audio-recording-error"]')).toHaveCount(0)

    // Stopping camera removes only the camera tiles; screen share continues until stopped.
    await hostCard.locator('[data-testid="audio-toggle-camera"]').click()
    await expect.poll(async () => host.page.evaluate(() => window.NostrPub.audio.current()?.cameraEnabled)).toBe(false)
    await expect(guestViewOfHostCamera).toHaveCount(0, { timeout: 20_000 })
    await expect(guestCard.locator(`.audio-participant[data-pubkey="${hostPk}"]`)).toHaveAttribute('data-camera', 'false')
    await expect(guestViewOfHostScreen).toBeVisible()

    await hostCard.locator('[data-testid="audio-toggle-screen"]').click()
    await expect.poll(async () => host.page.evaluate(() => window.NostrPub.audio.current()?.screenSharing)).toBe(false)
    await expect(guestViewOfHostScreen).toHaveCount(0, { timeout: 20_000 })
    await expect(guestCard.locator(`.audio-participant[data-pubkey="${hostPk}"]`)).toHaveAttribute('data-screen', 'false')

    // Revoking the guest stops their camera and removes their tile remotely.
    await expect(hostViewOfGuestCamera).toBeVisible()
    await hostCard.locator(`.audio-participant[data-pubkey="${guestPk}"] button`, { hasText: 'Revoke' }).click()
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.canSpeak), { timeout: 20_000 }).toBe(false)
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.cameraEnabled)).toBe(false)
    await expect(hostViewOfGuestCamera).toHaveCount(0, { timeout: 20_000 })
    await expect(guestCard.locator('[data-testid="audio-toggle-camera"]')).toBeDisabled()

    await host.context.close()
    await guest.context.close()
  })
})
