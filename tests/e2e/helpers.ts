import { expect, type APIRequestContext, type Browser, type Page } from '@playwright/test'

export const RELAY_HTTP = 'http://127.0.0.1:7777'

/** Query string that keeps ICE gathering fast (no external STUN) and tests snappy. */
export const FAST = '?iceMs=700&renegMs=7000&renewMs=30000&offerTtl=120&answerTtl=60&answerWaitMs=20000'

export interface Client {
  context: import('@playwright/test').BrowserContext
  page: Page
  errors: string[]
}

export async function resetRelay(request: APIRequestContext): Promise<void> {
  await request.post(`${RELAY_HTTP}/reset`)
}

export interface StoredEvent {
  id: string
  pubkey: string
  created_at: number
  kind: number
  tags: string[][]
  content: string
}

/** The Social tab defaults to Subscriptions; tests that exercise public notes switch to Global explicitly. */
export async function showGlobalFeed(page: Page): Promise<void> {
  const tab = page.locator('[data-testid="social-feed-tab-global"]')
  await expect(tab).toBeVisible()
  await tab.click()
  await expect(tab).toHaveClass(/active/)
}

export async function relayEvents(request: APIRequestContext, kind?: number): Promise<StoredEvent[]> {
  const res = await request.get(`${RELAY_HTTP}/events${kind !== undefined ? `?kind=${kind}` : ''}`)
  return (await res.json()) as StoredEvent[]
}

export async function relayStats(request: APIRequestContext): Promise<{ events: number; byKind: Record<string, number> }> {
  const res = await request.get(`${RELAY_HTTP}/stats`)
  return (await res.json()) as { events: number; byKind: Record<string, number> }
}

export async function newClient(browser: Browser, query: string = FAST, hash: string = '#/p2p'): Promise<Client> {
  const context = await browser.newContext()
  await context.addInitScript(() => {
    try {
      localStorage.setItem('nw.v1.relays', JSON.stringify(['ws://127.0.0.1:7777']))
      localStorage.setItem('nw.v1.iceServers', JSON.stringify([]))
    } catch {
      /* ignore */
    }
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`)
  })
  await page.goto(`/${query}${hash}`)
  await page.waitForSelector('.topbar')
  return { context, page, errors }
}

export interface CreateRoomUiOptions {
  title: string
  modeTitle?: 'Send & receive' | 'Send only' | 'Receive & redistribute'
  slots?: number
  isPrivate?: boolean
  password?: string
  video?: boolean
  audio?: boolean
  hostName?: string
}

export async function createRoom(page: Page, opts: CreateRoomUiOptions): Promise<void> {
  await page.getByRole('button', { name: /Open a Pub/i }).first().click()
  const modal = page.locator('.modal')
  await expect(modal).toBeVisible()
  await modal.locator('input[placeholder="Friday demo"]').fill(opts.title)
  if (opts.hostName) await modal.locator('input[placeholder="Pub Host"]').fill(opts.hostName)
  if (opts.modeTitle) await modal.locator('.mode-card', { hasText: opts.modeTitle }).click()
  if (opts.slots) await modal.locator('.slot-btn').nth(opts.slots - 1).click()
  if (opts.video === false) await modal.locator('.check-chip', { hasText: 'Video' }).click()
  if (opts.audio === false) await modal.locator('.check-chip', { hasText: 'Audio' }).click()
  if (opts.isPrivate) {
    await modal.locator('.switch').click()
    await modal.locator('input[placeholder="Pub password"]').fill(opts.password ?? 'secret-pass')
  }
  await modal.getByRole('button', { name: /Open the Pub/i }).click()
  await expect(page.locator('.ws-title')).toHaveText(opts.title, { timeout: 25_000 })
}

export interface JoinUiOptions {
  password?: string
  name?: string
  mic?: boolean
  cam?: boolean
  screen?: boolean
  expectError?: boolean | RegExp
}

export async function openJoinAndSubmit(page: Page, cardText: string, opts: JoinUiOptions = {}): Promise<void> {
  const card = page.locator('.offer-card', { hasText: cardText }).first()
  await expect(card).toBeVisible({ timeout: 25_000 })
  await card.locator('.join-btn').click()
  const modal = page.locator('.modal')
  await expect(modal).toBeVisible()
  if (opts.password !== undefined) await modal.locator('#join-password').fill(opts.password)
  if (opts.name) await modal.locator('input[placeholder="Guest"]').fill(opts.name)
  if (opts.mic === false) await modal.locator('.check-chip', { hasText: 'Microphone' }).click()
  if (opts.cam === false) await modal.locator('.check-chip', { hasText: 'Camera' }).click()
  if (opts.screen === true) await modal.locator('.check-chip', { hasText: 'Screen' }).click()
  await modal.getByRole('button', { name: /Enter the Pub/i }).click()
}

export async function expectGuestConnected(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="guest-status"]')).toContainText('Connected', { timeout: 30_000 })
}

/** Returns video element stats for every tile that currently has video content. */
export async function videoStats(page: Page): Promise<{ tiles: number; playing: number; widths: number[] }> {
  return await page.evaluate(() => {
    const videos = [...document.querySelectorAll('.tile video')] as HTMLVideoElement[]
    const widths: number[] = []
    let playing = 0
    let tiles = 0
    for (const v of videos) {
      const tile = v.closest('.tile') as HTMLElement | null
      if (tile?.classList.contains('tile--audio')) continue
      tiles++
      widths.push(v.videoWidth)
      if (v.videoWidth > 0 && v.readyState >= 2) playing++
    }
    return { tiles, playing, widths }
  })
}

export async function sendChat(page: Page, text: string): Promise<void> {
  const input = page.locator('.chat-input')
  await expect(input).toBeEnabled()
  await input.fill(text)
  await input.press('Enter')
}

export async function expectChat(page: Page, text: string): Promise<void> {
  await expect(page.locator('.chat-bubble', { hasText: text }).first()).toBeVisible({ timeout: 15_000 })
}
