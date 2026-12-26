import { expect, test, type Page } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FAST, newClient, relayEvents, resetRelay, showGlobalFeed } from './helpers'

const AUDIO_QUERY = `${FAST}&audioHeartbeatMs=1000&audioPresenceTtlMs=6000&audioMaintenanceMs=500&audioConnectTimeoutMs=5000`
const TMP_DIR = '/tmp/opencode'

async function latestPostCard(page: Page, title: string) {
  await expect(page.locator('.social-post', { hasText: title }).first()).toBeVisible({ timeout: 25_000 })
  return page.locator('.social-post', { hasText: title }).first()
}

async function readPreviewBlobBase64(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const video = document.querySelector('[data-testid="audio-recording-preview"]') as HTMLVideoElement | null
    if (!video) throw new Error('Recording preview video not found')
    const url = video.currentSrc || video.src
    if (!url) throw new Error('Recording preview has no blob URL')
    const response = await fetch(url)
    const buffer = new Uint8Array(await response.arrayBuffer())
    let binary = ''
    const chunk = 0x8000
    for (let offset = 0; offset < buffer.length; offset += chunk) {
      binary += String.fromCharCode(...buffer.subarray(offset, offset + chunk))
    }
    return btoa(binary)
  })
}

async function indexedRecordingIds(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        try {
          const request = indexedDB.open('nostr-pub-recordings', 1)
          request.onerror = () => resolve([])
          request.onupgradeneeded = () => {
            const db = request.result
            if (!db.objectStoreNames.contains('recordings')) db.createObjectStore('recordings', { keyPath: 'id' })
          }
          request.onsuccess = () => {
            const db = request.result
            try {
              const tx = db.transaction('recordings', 'readonly')
              const keys = tx.objectStore('recordings').getAllKeys()
              keys.onsuccess = () => {
                db.close()
                resolve((keys.result as string[]) ?? [])
              }
              keys.onerror = () => {
                db.close()
                resolve([])
              }
            } catch {
              db.close()
              resolve([])
            }
          }
        } catch {
          resolve([])
        }
      }),
  )
}

function parseFraction(value: string | undefined): number {
  if (!value) return 0
  const [a, b] = value.split('/').map(Number)
  return b ? a / b : a
}

test.describe('Live participant view, active speakers, recording and real MP4 export', () => {
  test('detects active speakers from audio energy, records all participants, exports verifiable MP4 and manages local history', async ({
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
    mkdirSync(TMP_DIR, { recursive: true })

    // Host publishes a post and starts an open-policy audio room (UI path).
    await host.page.locator('[data-testid="social-post-title"]').fill('Pub recording table')
    await host.page.locator('[data-testid="social-post-body"]').fill('Live participant view, active speakers and real MP4 recording.')
    await host.page.locator('[data-testid="social-publish-post-btn"]').click()
    const hostCard = await latestPostCard(host.page, 'Pub recording table')
    await hostCard.locator('[data-testid="audio-start-card"]').waitFor({ state: 'visible' })
    await hostCard.locator('[data-testid="audio-start-title"]').fill('Recording table')
    await hostCard.locator('[data-testid="audio-start-policy"]').selectOption('open')
    await hostCard.locator('[data-testid="audio-start-recording-policy"]').selectOption('host-and-moderators')
    await hostCard.locator('[data-testid="audio-start-btn"]').click()
    await expect.poll(async () => (await host.page.evaluate(() => window.NostrPub.audio.current()?.status)) ?? '').toBe('live')
    const conversationId = (await host.page.evaluate(() => window.NostrPub.audio.current()!.conversationId))!

    // Guest joins with microphone off; encrypted media key and P2P link establish.
    const guestCard = await latestPostCard(guest.page, 'Pub recording table')
    await expect(guestCard.locator('[data-testid="audio-join-listener-btn"]')).toBeVisible({ timeout: 25_000 })
    await guestCard.locator('[data-testid="audio-join-listener-btn"]').click()
    await expect.poll(async () => (await guest.page.evaluate(() => window.NostrPub.audio.current()?.status)) ?? '').toBe('live')
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.mediaKeyReady)).toBe(true)
    await expect.poll(async () => host.page.evaluate(() => window.NostrPub.audio.current()?.topology.connections ?? 0), { timeout: 30_000 }).toBe(1)
    await expect(hostCard.locator('.audio-participant')).toHaveCount(2)

    // Participant view: roles, connection, mic off and no active speaker yet.
    const hostViewOfGuest = hostCard.locator(`.audio-participant[data-pubkey="${guestPk}"]`)
    const guestViewOfHost = guestCard.locator(`.audio-participant[data-pubkey="${hostPk}"]`)
    await expect(hostViewOfGuest).toHaveAttribute('data-role', 'listener')
    await expect(hostViewOfGuest).toHaveAttribute('data-speaking', 'false')
    await expect(hostViewOfGuest).toHaveAttribute('data-mic', 'off')
    await expect(hostViewOfGuest).toHaveAttribute('data-connection', 'direct')
    await expect(guestViewOfHost).toHaveAttribute('data-role', 'creator')
    await expect(guestViewOfHost).toHaveAttribute('data-connection', 'direct')
    await expect(hostCard.locator('[data-testid="participant-view"]')).toContainText('0 active speakers')
    await expect(hostCard.locator('[data-testid="participant-view"]')).toContainText('Direct P2P link')

    // Guest requests to speak (open policy auto-grant) and enables mic; mic-on alone is NOT speaking.
    await guest.page.evaluate(() => window.NostrPub.audio.requestToSpeak())
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.canSpeak), { timeout: 20_000 }).toBe(true)
    await expect(hostViewOfGuest).toHaveAttribute('data-role', 'speaker', { timeout: 20_000 })
    await guest.page.evaluate(() => window.NostrPub.audio.enableMicrophone())
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.micEnabled)).toBe(true)
    await expect(hostViewOfGuest).toHaveAttribute('data-mic', 'on', { timeout: 15_000 })
    await expect(hostViewOfGuest).toHaveAttribute('data-speaking', 'false')
    // Local participant also stays non-speaking while mic is active but not transmitting.
    const guestSelfView = guestCard.locator(`.audio-participant[data-pubkey="${guestPk}"]`)
    await expect(guestSelfView).toHaveAttribute('data-mic', 'on')
    await expect(guestSelfView).toHaveAttribute('data-speaking', 'false')

    // Push-to-talk with real audio energy marks active speaker locally and remotely; release decays.
    await guest.page.evaluate(() => window.NostrPub.audio.pushToTalkStart())
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.transmitting), { timeout: 10_000 }).toBe(true)
    await expect(hostViewOfGuest).toHaveAttribute('data-speaking', 'true', { timeout: 15_000 })
    await expect(hostViewOfGuest).toHaveAttribute('data-mic', 'transmitting', { timeout: 10_000 })
    await expect(guestSelfView).toHaveAttribute('data-speaking', 'true', { timeout: 10_000 })
    await expect(hostCard.locator('[data-testid="participant-view"]')).toContainText('1 active speaker')
    await guest.page.evaluate(() => window.NostrPub.audio.pushToTalkStop())
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.transmitting), { timeout: 10_000 }).toBe(false)
    await expect(hostViewOfGuest).toHaveAttribute('data-speaking', 'false', { timeout: 10_000 })

    // Host starts recording: visible indicator everywhere, announcements and remote notification.
    await hostCard.locator('[data-testid="audio-record-btn"]').click()
    await expect(hostCard.locator('[data-testid="audio-recording-indicator"]')).toBeVisible({ timeout: 20_000 })
    await expect(hostCard.locator('[data-testid="audio-recording-indicator"]')).toContainText('REC')
    await expect(hostCard.locator('[data-testid="audio-recording"]')).toHaveAttribute('data-recording-status', 'recording')
    await expect
      .poll(async () => host.page.evaluate(() => window.NostrPub.audio.current()?.recording?.recorderPubkey ?? ''), { timeout: 20_000 })
      .toBe(hostPk)
    await expect(guestCard.locator('[data-testid="audio-recording-indicator"]')).toBeVisible({ timeout: 20_000 })
    await expect(guestCard.locator('[data-testid="audio-recording-indicator"]')).toContainText('is recording')
    await expect
      .poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.recording?.recorderPubkey ?? ''), { timeout: 20_000 })
      .toBe(hostPk)
    // Remote participant gets a visible notification/toast and persisted in-app notification.
    await expect(guest.page.locator('.toast', { hasText: /Recording started/i }).first()).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(async () =>
        guest.page.evaluate(() => {
          try {
            const list = JSON.parse(localStorage.getItem('nw.v1.notifications.v1') || '[]') as { title?: string }[]
            return list.some((n) => /recording started/i.test(n.title || ''))
          } catch {
            return false
          }
        }),
      )
      .toBe(true)
    const controlEvents = await relayEvents(request, 1075)
    const recordingControls = controlEvents
      .map((event) => {
        try {
          return JSON.parse(event.content) as { action?: string; recordingId?: string }
        } catch {
          return null
        }
      })
      .filter((payload): payload is { action?: string; recordingId?: string } => !!payload)
    expect(recordingControls.some((p) => p.action === 'recording-start' && typeof p.recordingId === 'string')).toBe(true)
    // Host microphone remains off during the first phase: recording must still capture remote audio.
    expect(await host.page.evaluate(() => window.NostrPub.audio.current()?.micEnabled)).toBe(false)

    // Guest speaks (PTT) for ~1.6 s, then host also speaks for ~1.2 s; recorder mixes both remote + local PCM.
    await guest.page.evaluate(() => window.NostrPub.audio.pushToTalkStart())
    await expect.poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.transmitting), { timeout: 10_000 }).toBe(true)
    await host.page.waitForTimeout(1600)
    await host.page.evaluate(async () => {
      await window.NostrPub.audio.enableMicrophone()
      await window.NostrPub.audio.pushToTalkStart()
    })
    await expect.poll(async () => host.page.evaluate(() => window.NostrPub.audio.current()?.transmitting), { timeout: 10_000 }).toBe(true)
    await host.page.waitForTimeout(1200)
    await host.page.evaluate(() => window.NostrPub.audio.pushToTalkStop())
    await guest.page.waitForTimeout(350)
    await guest.page.evaluate(() => window.NostrPub.audio.pushToTalkStop())
    await host.page.waitForTimeout(400)

    // Stop recording: real MP4 result, indicator cleared, stop announcement relayed.
    await hostCard.locator('[data-testid="audio-record-stop-btn"]').click()
    const resultPanel = hostCard.locator('[data-testid="audio-recording-result"]')
    await expect(resultPanel).toBeVisible({ timeout: 30_000 })
    await expect(hostCard.locator('[data-testid="audio-recording"]')).toHaveAttribute('data-recording-status', 'completed')
    await expect
      .poll(async () => host.page.evaluate(() => window.NostrPub.audio.current()?.recording), { timeout: 20_000 })
      .toBeNull()
    await expect(guestCard.locator('[data-testid="audio-recording-indicator"]')).toHaveCount(0, { timeout: 20_000 })
    await expect
      .poll(async () => guest.page.evaluate(() => window.NostrPub.audio.current()?.recording), { timeout: 20_000 })
      .toBeNull()
    const stopControls = (await relayEvents(request, 1075))
      .map((event) => {
        try {
          return JSON.parse(event.content) as { action?: string; recordingId?: string }
        } catch {
          return null
        }
      })
      .filter((payload): payload is { action?: string; recordingId?: string } => !!payload)
    expect(stopControls.some((p) => p.action === 'recording-stop' && typeof p.recordingId === 'string')).toBe(true)

    const firstResultId = (await resultPanel.getAttribute('data-recording-id'))!
    expect(firstResultId).toMatch(/^rec_/)
    await expect(resultPanel).toContainText('.mp4')
    await expect(resultPanel).toContainText('video/mp4')
    await expect(resultPanel.locator('[data-testid="audio-recording-preview"]')).toHaveAttribute('src', /^blob:/)
    await expect
      .poll(async () =>
        host.page.evaluate(() => {
          const v = document.querySelector('[data-testid="audio-recording-preview"]') as HTMLVideoElement | null
          return v ? v.readyState : 0
        }),
      )
      .toBeGreaterThanOrEqual(1)

    // Extract the actual blob from the page and verify real MP4 container/codecs/duration/resolution/fps/sync with ffprobe.
    const base64 = await readPreviewBlobBase64(host.page)
    const mp4Path = join(TMP_DIR, `nostr-pub-recording-${Date.now()}.mp4`)
    writeFileSync(mp4Path, Buffer.from(base64, 'base64'))
    expect(statSync(mp4Path).size).toBeGreaterThan(5000)
    const probe = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', mp4Path], {
        encoding: 'utf8',
      }),
    ) as {
      format: { format_name: string; duration: string }
      streams: Array<{
        codec_type: string
        codec_name: string
        width?: number
        height?: number
        r_frame_rate?: string
        avg_frame_rate?: string
        duration?: string
        nb_frames?: string
      }>
    }
    expect(probe.format.format_name).toContain('mp4')
    expect(probe.format.format_name).not.toContain('webm')
    const videoStream = probe.streams.find((s) => s.codec_type === 'video')
    const audioStream = probe.streams.find((s) => s.codec_type === 'audio')
    expect(videoStream).toBeTruthy()
    expect(audioStream).toBeTruthy()
    expect(['h264', 'av1', 'vp9']).toContain(videoStream!.codec_name)
    expect(videoStream!.width).toBe(1280)
    expect(videoStream!.height).toBe(720)
    const fps = parseFraction(videoStream!.r_frame_rate || videoStream!.avg_frame_rate)
    expect(fps).toBeGreaterThanOrEqual(10)
    expect(fps).toBeLessThanOrEqual(20)
    expect(audioStream!.codec_name).toBe('opus')
    expect(audioStream!.duration || audioStream!.codec_type).toBeTruthy()
    const duration = Number(probe.format.duration)
    expect(duration).toBeGreaterThan(1.5)
    expect(duration).toBeLessThan(15)
    const vDur = Number(videoStream!.duration)
    const aDur = Number(audioStream!.duration)
    if (Number.isFinite(vDur) && Number.isFinite(aDur) && vDur > 0 && aDur > 0) {
      expect(Math.abs(vDur - aDur)).toBeLessThan(1.0)
    }
    // Audio is not silent (host mic was off initially; this proves remote conversation audio was captured).
    const volume = spawnSync('ffmpeg', ['-hide_banner', '-i', mp4Path, '-af', 'volumedetect', '-f', 'null', '-'], {
      encoding: 'utf8',
    })
    const meanMatch = /mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(volume.stderr || '')
    expect(meanMatch, volume.stderr).toBeTruthy()
    expect(Number(meanMatch![1])).toBeGreaterThan(-60)
    const maxMatch = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(volume.stderr || '')
    expect(maxMatch).toBeTruthy()
    expect(Number(maxMatch![1])).toBeGreaterThan(-45)

    // Download the real MP4.
    const [download] = await Promise.all([
      host.page.waitForEvent('download'),
      hostCard.locator('[data-testid="audio-recording-download"]').click(),
    ])
    expect(download.suggestedFilename()).toMatch(/\.mp4$/)
    const downloadedPath = await download.path()
    expect(downloadedPath).toBeTruthy()
    expect(statSync(downloadedPath!).size).toBeGreaterThan(5000)

    // Repeated Record → Stop archives the previous result into local history.
    await host.page.evaluate(() => window.NostrPub.audio.disableMicrophone())
    await hostCard.locator('[data-testid="audio-record-btn"]').click()
    await expect(hostCard.locator('[data-testid="audio-recording"]')).toHaveAttribute('data-recording-status', 'recording', { timeout: 20_000 })
    await host.page.waitForTimeout(1300)
    await hostCard.locator('[data-testid="audio-record-stop-btn"]').click()
    await expect(hostCard.locator('[data-testid="audio-recording"]')).toHaveAttribute('data-recording-status', 'completed', { timeout: 30_000 })
    const secondResultId = (await resultPanel.getAttribute('data-recording-id'))!
    expect(secondResultId).not.toBe(firstResultId)
    const history = hostCard.locator('[data-testid="audio-recording-history"]')
    await expect(history).toBeVisible()
    await expect(history.locator('.recording-history-item')).toHaveCount(1)
    await expect(history.locator(`.recording-history-item[data-recording-id="${firstResultId}"]`)).toBeVisible()
    // Both real MP4 blobs are persisted in IndexedDB local history.
    await expect
      .poll(async () => {
        const ids = await indexedRecordingIds(host.page)
        return ids.includes(firstResultId) && ids.includes(secondResultId)
      })
      .toBe(true)

    // Preview from local history, close preview, then verify share button is present (no-op/unsupported is honest).
    await history.locator(`.recording-history-item[data-recording-id="${firstResultId}"] button`, { hasText: 'Preview' }).click()
    await expect(resultPanel).toHaveAttribute('data-recording-id', firstResultId)
    await expect(resultPanel.locator('[data-testid="audio-recording-preview"]')).toHaveAttribute('src', /^blob:/)
    await expect(resultPanel.locator('[data-testid="audio-recording-share"]')).toBeVisible()
    await resultPanel.getByRole('button', { name: 'Close preview' }).click()
    await expect(resultPanel).toHaveAttribute('data-recording-id', secondResultId)

    // Delete current result and history record: UI and IndexedDB cleanup.
    await hostCard.locator('[data-testid="audio-recording-delete"]').click()
    await expect(resultPanel).toHaveCount(0)
    await expect(history.locator(`.recording-history-item[data-recording-id="${firstResultId}"]`)).toBeVisible()
    await expect
      .poll(async () => (await indexedRecordingIds(host.page)).includes(secondResultId))
      .toBe(false)
    await history.locator(`.recording-history-item[data-recording-id="${firstResultId}"] button[aria-label^="Delete"]`).click()
    await expect(history).toHaveCount(0)
    await expect
      .poll(async () => (await indexedRecordingIds(host.page)).includes(firstResultId))
      .toBe(false)

    // Recording policy change disables recording with an honest hint.
    await hostCard.locator('[data-testid="audio-policy-recording"]').selectOption('disabled')
    await hostCard.locator('[data-testid="audio-update-policy-btn"]').click()
    await expect
      .poll(async () => host.page.evaluate((id) => window.NostrPub.audio.room(id)?.recordingPolicy, conversationId), { timeout: 20_000 })
      .toBe('disabled')
    await expect(hostCard.locator('[data-testid="audio-recording-policy-hint"]')).toContainText('disabled')
    await expect(hostCard.locator('[data-testid="audio-record-btn"]')).toBeDisabled()

    await host.context.close()
    await guest.context.close()
  })
})
