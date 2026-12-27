import { expect, test } from '@playwright/test'
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type EventTemplate } from 'nostr-tools'
import WebSocket from 'ws'
import { FAST, newClient, resetRelay } from './helpers'

const RELAY_WS = 'ws://127.0.0.1:7777'

async function publishToRelay(event: Event): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(RELAY_WS)
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error('Timed out publishing event to dev relay'))
    }, 8_000)
    ws.on('open', () => ws.send(JSON.stringify(['EVENT', event])))
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as unknown[]
        if (msg[0] === 'OK' && msg[1] === event.id) {
          clearTimeout(timer)
          ws.close()
          if (msg[2]) resolve()
          else reject(new Error(String(msg[3] || 'Relay rejected event')))
        }
      } catch {
        /* ignore */
      }
    })
    ws.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

function signed(sk: Uint8Array, template: EventTemplate): Event {
  return finalizeEvent(template, sk) as Event
}

test.describe('Navigation and Subscriptions-first feed regressions', () => {
  test('topbar navigation switches every tab and browser back/forward still works', async ({ browser, request }) => {
    await resetRelay(request)
    const { context, page } = await newClient(browser, FAST, '#/')

    const tabs: Array<{ href: string; main: string }> = [
      { href: '#/p2p', main: '.offers-view' },
      { href: '#/social', main: '.social-view' },
      { href: '#/games', main: '.games-view' },
      { href: '#/dating', main: '.dating-view' },
      { href: '#/stores', main: '.stores-view' },
      { href: '#/products', main: '.products-view' },
      { href: '#/messenger', main: '.messenger-view' },
      { href: '#/cart', main: '.cart-view' },
      { href: '#/orders', main: '.orders-view' },
      { href: '#/disputes', main: '.disputes-view' },
      { href: '#/moderation', main: '.moderation-view' },
      { href: '#/developers', main: '[data-testid="developers-page"]' },
      { href: '#/api', main: '.docs-hero' },
      { href: '#/', main: '.home-view' },
    ]

    for (const tab of tabs) {
      const link = page.locator(`a.nav-tab[href="${tab.href}"]`)
      await expect(link).toBeVisible()
      await link.click()
      await expect(link).toHaveClass(/active/)
      expect(new URL(page.url()).hash).toBe(tab.href)
      await expect(page.locator(tab.main).first()).toBeVisible({ timeout: 25_000 })
    }

    // Brand and footer links use the same resilient hash router.
    await page.locator('a.brand').click()
    await expect(page.locator('.home-view')).toBeVisible()
    await page.locator('.site-foot a[href="#/social"]').click()
    await expect(page.locator('.social-view')).toBeVisible()
    expect(new URL(page.url()).hash).toBe('#/social')

    await page.goBack()
    await expect(page.locator('.home-view')).toBeVisible()
    await page.goForward()
    await expect(page.locator('.social-view')).toBeVisible()

    await context.close()
  })

  test('Home and default Social never show or fetch Global spam; legacy Global preference resets to Subscriptions', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const authorSk = generateSecretKey()
    const authorPk = getPublicKey(authorSk)
    const spamText = 'Unfollowed global relay spam that must stay hidden'
    await publishToRelay(
      signed(authorSk, {
        kind: 1,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: spamText,
      }),
    )

    const { context, page } = await newClient(browser, FAST, '#/')
    // Simulate an upgraded v1.2 browser whose old preference was Global.
    await page.evaluate(() => {
      localStorage.setItem('nw.v1.social.feed.active.v1', JSON.stringify('global'))
      localStorage.removeItem('nw.v1.social.feed.active.v2')
    })
    await page.reload()
    await page.waitForSelector('.topbar')

    // Home only previews Subscriptions and never fetches/surfaces Global notes.
    await expect(page.locator('.home-view')).toBeVisible()
    await expect(page.locator('[data-testid="home-following-empty"]')).toBeVisible()
    await expect(page.locator('.home-view')).not.toContainText(spamText)
    expect(await page.evaluate(() => window.NostrPub.social.globalFeed().length)).toBe(0)

    await page.locator('a.nav-tab[href="#/social"]').click()
    await expect(page.locator('.social-view')).toBeVisible()
    await expect(page.locator('[data-testid="social-feed-tab-following"]')).toHaveClass(/active/)
    await expect(page.locator('[data-testid="social-feed-tab-global"]')).not.toHaveClass(/active/)
    await expect(page.locator('.social-view')).not.toContainText(spamText)
    expect(await page.evaluate(() => window.NostrPub.social.globalFeed().length)).toBe(0)
    expect(await page.evaluate(() => window.NostrPub.social.activeFeed())).toBe('following')

    // The note becomes visible once the author is actually followed (including Home).
    await page.evaluate((pk) => window.NostrPub.profile.follow(pk, 'Author'), authorPk)
    await page.locator('a.nav-tab[href="#/"]').click()
    await expect(page.locator('.home-view')).toBeVisible()
    await expect(page.locator('.home-view')).toContainText(spamText, { timeout: 25_000 })
    await page.locator('a.nav-tab[href="#/social"]').click()
    await expect(page.locator('[data-testid="social-feed"]')).toHaveAttribute('data-active-feed', 'following')
    await expect(page.locator('[data-testid="social-feed"]')).toContainText(spamText, { timeout: 25_000 })

    // Global is still available only when explicitly selected.
    await page.locator('[data-testid="social-feed-tab-global"]').click()
    await expect(page.locator('[data-testid="social-feed-tab-global"]')).toHaveClass(/active/)
    await expect(page.locator('[data-testid="social-feed"]')).toHaveAttribute('data-active-feed', 'global')
    await expect(page.locator('[data-testid="social-feed"]')).toContainText(spamText, { timeout: 25_000 })
    expect(
      await page.evaluate(() => JSON.parse(localStorage.getItem('nw.v1.social.feed.active.v2') || 'null')),
    ).toBe('global')

    await context.close()
  })
})
