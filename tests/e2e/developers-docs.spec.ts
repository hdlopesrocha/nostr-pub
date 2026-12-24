import { expect, test } from '@playwright/test'
import { FAST, newClient } from './helpers'

const REQUIRED_SECTIONS = [
  'overview',
  'versioning',
  'events',
  'identity',
  'rooms',
  'presence',
  'signaling',
  'topology',
  'audio',
  'video',
  'mixing',
  'vad',
  'permissions',
  'security',
  'recording',
  'mp4',
  'api',
  'payloads',
  'implementation',
  'examples',
  'conformance',
  'troubleshooting',
  'future',
  'related',
]

test.describe('Developer Documentation and Developer Protocol Manual', () => {
  test('serves a searchable, navigable manual with diagrams, highlighted copyable code and app links', async ({ browser }) => {
    test.setTimeout(120_000)
    const { context, page } = await newClient(browser, FAST, '#/developers')

    // Dedicated route with active nav/footer entries and all manual sections present.
    await expect(page.locator('[data-testid="developers-page"]')).toBeVisible()
    await expect(page.locator('h1')).toContainText('Developer Protocol Manual')
    await expect(page.locator('[data-testid="nav-developers"]')).toHaveClass(/active/)
    await expect(page.locator('.site-foot a[href="#/developers"]')).toHaveCount(1)
    await expect(page.locator('[data-testid="developers-toc"]')).toBeVisible()
    for (const id of REQUIRED_SECTIONS) {
      await expect(page.locator(`#${id}`)).toHaveCount(1)
      await expect(page.locator(`[data-testid="developers-toc"] [data-toc-id="${id}"]`)).toHaveCount(1)
    }

    // Sidebar TOC navigation scrolls without changing the top-level hash route.
    await page.locator('[data-testid="developers-toc"] [data-toc-id="events"]').click()
    await expect(page.locator('[data-testid="developers-toc"] [data-toc-id="events"]')).toHaveClass(/active/)
    expect(new URL(page.url()).hash).toBe('#/developers')
    await expect(page.locator('#events')).toBeInViewport()

    // Implemented vs optional vs proposed status is explicit.
    await expect(page.locator('.doc-section .status-implemented').first()).toBeVisible()
    await expect(page.locator('#recording .status-optional')).toContainText('Optional client capability')
    await expect(page.locator('#future .status-proposed')).toContainText('Not part of v1')
    await expect(page.locator('#future')).toContainText('Server-side or cloud recording')

    // Search returns matching sections and jumps to them.
    const search = page.locator('[data-testid="developers-search"]')
    await search.fill('recording mp4')
    const results = page.locator('[data-testid="developers-search-results"] .dev-search-result')
    await expect(results.first()).toBeVisible()
    await expect(page.locator('[data-testid="developers-search-results"]')).toContainText('Conversation recording')
    await expect(page.locator('[data-testid="developers-search-results"]')).toContainText('MP4 export')
    await results.first().click()
    await expect(search).toHaveValue('')
    expect(new URL(page.url()).hash).toBe('#/developers')
    await search.fill('surely-not-a-real-section-term')
    await expect(page.locator('[data-testid="developers-search-results"]')).toContainText('No sections match')

    // Diagrams render as accessible SVG with titles.
    const diagrams = page.locator('[data-testid^="developer-diagram-"]')
    await expect(diagrams).toHaveCount(3)
    expect(await diagrams.locator('svg[role="img"] title').count()).toBe(3)
    await expect(page.locator('[data-testid="developer-diagram-architecture"]')).toContainText('Nostr relays')
    await expect(page.locator('[data-testid="developer-diagram-topology"]')).toContainText('Relay peer')
    await expect(page.locator('[data-testid="developer-diagram-recording"]')).toContainText('IndexedDB history')

    // Code samples have syntax highlighting and a copy button.
    const codeBlocks = page.locator('.code-block')
    expect(await codeBlocks.count()).toBeGreaterThanOrEqual(8)
    expect(await page.locator('.code-body .tok-keyword').count()).toBeGreaterThan(0)
    expect(await page.locator('.code-body .tok-string').count()).toBeGreaterThan(0)
    const copy = page.locator('.code-copy').first()
    await copy.click()
    await expect(copy).toContainText('Copied')
    await expect(copy).toHaveAttribute('aria-label', 'Copied')

    // Related links include API reference and source documentation.
    await expect(page.locator('.related-card[href="#/api"]')).toBeVisible()
    await expect(page.locator('.related-card[href*="DEVELOPER_PROTOCOL_MANUAL.md"]')).toBeVisible()
    await expect(page.locator('.related-card[href*="AUDIO_NETWORK.md"]')).toBeVisible()
    await expect(page.locator('.related-card[href="#/social"]')).toBeVisible()

    // Settings/About exposes an unobtrusive Developer Documentation link that navigates here.
    await page.locator('.identity-btn').click()
    const settingsLink = page.locator('[data-testid="settings-developers-link"]')
    await expect(settingsLink).toBeVisible()
    await expect(settingsLink).toHaveText('Developer Documentation')
    await settingsLink.click()
    await expect(page.locator('[data-testid="developers-page"]')).toBeVisible()
    expect(new URL(page.url()).hash).toBe('#/developers')
    await expect(page.locator('.modal')).toHaveCount(0)

    // Top nav entry navigates from another tab.
    await page.locator('a.nav-tab[href="#/social"]').click()
    await expect(page.locator('[data-testid="developers-page"]')).toHaveCount(0)
    await page.locator('[data-testid="nav-developers"]').click()
    await expect(page.locator('[data-testid="developers-page"]')).toBeVisible()

    // Mobile layout: no page-level horizontal overflow, section picker toggle works, diagrams stay readable.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(150)
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      body: document.body.scrollWidth,
    }))
    expect(overflow.doc).toBeLessThanOrEqual(overflow.viewport + 2)
    expect(overflow.body).toBeLessThanOrEqual(overflow.viewport + 2)
    await expect(page.locator('.dev-toc-toggle')).toBeVisible()
    await expect(page.locator('[data-testid="developers-toc"]')).toBeHidden()
    await page.locator('.dev-toc-toggle').click()
    await expect(page.locator('[data-testid="developers-toc"]')).toBeVisible()
    await page.locator('[data-testid="developers-toc"] [data-toc-id="api"]').click()
    await expect(page.locator('[data-testid="developers-toc"]')).toBeHidden()

    await context.close()
  })
})
