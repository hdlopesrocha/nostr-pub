import { expect, test } from '@playwright/test'
import { FAST, newClient } from './helpers'

const LNURL_HOST = 'https://walletofsatoshi.com/**'

test.describe('Buy me a beer donation page', () => {
  test('links from the app, explains the free projects, and uses the portfolio Lightning + Bitcoin donation flow', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const walletRequests: string[] = []
    const context = await browser.newContext()
    await context.route(LNURL_HOST, async (route) => {
      const url = route.request().url()
      walletRequests.push(url)
      if (url.includes('/.well-known/lnurlp/hdlrocha')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            tag: 'payRequest',
            callback: 'https://walletofsatoshi.com/lnurlp-callback',
            minSendable: 21_000,
            maxSendable: 100_000_000,
            commentAllowed: 120,
          }),
        })
        return
      }
      const parsed = new URL(url)
      const amount = Number(parsed.searchParams.get('amount')) / 1000
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ pr: `lnbc${amount}n1mockinvoice` }),
      })
    })
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.addInitScript(() => {
      try {
        localStorage.setItem('nw.v1.relays', JSON.stringify(['ws://127.0.0.1:7777']))
      } catch {
        /* ignore */
      }
    })
    await page.goto(`/${FAST}#/`)
    await page.waitForSelector('.topbar')

    // Buy me a beer button in the top bar, home hero and footer.
    const topbarBeer = page.locator('[data-testid="buy-me-beer-btn"]')
    await expect(topbarBeer).toBeVisible()
    await expect(topbarBeer).toHaveAttribute('href', '#/donate')
    await expect(page.locator('[data-testid="home-buy-me-beer-btn"]')).toBeVisible()
    await expect(page.locator('.site-foot a[href="#/donate"]')).toBeVisible()
    await topbarBeer.click()

    // Dedicated donation page content: passionate developer doing this for free, other projects, portfolio link.
    await expect(page.locator('[data-testid="donation-page"]')).toBeVisible()
    expect(new URL(page.url()).hash).toBe('#/donate')
    await expect(page.locator('h1')).toContainText('Buy me a beer')
    await expect(page.locator('[data-testid="donation-page"]')).toContainText('passionate developer')
    await expect(page.locator('[data-testid="donation-page"]')).toContainText('for free')
    await expect(page.locator('[data-testid="donation-page"]')).toContainText('no ads')
    await expect(page.locator('[data-testid="donation-page"]')).toContainText('Every donation is optional')
    const portfolioLinks = page.locator('a[href="https://hdlopesrocha.github.io/"]')
    expect(await portfolioLinks.count()).toBeGreaterThanOrEqual(2)
    const projectCards = page.locator('[data-testid="donation-project-card"]')
    expect(await projectCards.count()).toBeGreaterThanOrEqual(6)
    await expect(page.locator('[data-testid="donation-page"]')).toContainText('Vulkan Engine')
    // Hero jump button scrolls to the donation options while staying on the donation page.
    await page.locator('[data-testid="donation-jump-options"]').click()
    await expect(page.locator('[data-testid="donation-page"]')).toBeVisible()
    expect(new URL(page.url()).hash).toBe('#/donate#donate-options')
    await expect(page.locator('#donate-options')).toBeInViewport()
    // Legacy anchor-only URL also resolves to the donation page and options section.
    await page.goto(`/${FAST}#donate-options`)
    await expect(page.locator('[data-testid="donation-page"]')).toBeVisible()
    await expect(page.locator('#donate-options')).toBeInViewport()
    await expect(page.locator('[data-testid="donation-page"]')).toContainText('OpenSky VR')
    await expect(page.locator('[data-testid="donation-project-card"][href*="hdlopesrocha.github.io"]').first()).toBeVisible()

    // Same Lightning Address + Bitcoin Silent Payments address as hdlopesrocha.github.io.
    await expect(page.locator('[data-testid="donation-lightning-address"]')).toHaveText('hdlrocha@walletofsatoshi.com')
    await expect(page.locator('[data-testid="donation-bitcoin-address"]')).toContainText('sp1qqdtw0c2d78vcq5fa4vdsnenyv8gcez7vk8kgnpwgq3ppsdzmave5sq3yzl84p3plekwdd2c6a72qf87ljh0upvptlglaen37pqx6f2v8wvhssn3j')
    await expect(page.locator('[data-testid="donation-bitcoin-qr"]')).toHaveAttribute('src', /bitcoin-donation-qr\.svg$/)
    await expect
      .poll(async () =>
        page.locator('[data-testid="donation-bitcoin-qr"]').evaluate((img) => {
          const el = img as HTMLImageElement
          return el.complete && el.naturalWidth > 0
        }),
      )
      .toBe(true)
    await page.locator('[data-testid="donation-copy-lightning"]').click()
    await expect(page.locator('[data-testid="donation-copy-lightning"]')).toContainText('Copied')
    await page.locator('[data-testid="donation-copy-bitcoin"]').click()
    await expect(page.locator('[data-testid="donation-copy-bitcoin"]')).toContainText('Copied')

    // Preset / custom amount + comment generates a real LNURL-pay invoice request and QR.
    await page.locator('[data-testid="donation-preset-1000"]').click()
    await expect(page.locator('[data-testid="donation-generate-btn"]')).toContainText('1,000 sat invoice')
    await page.locator('[data-testid="donation-custom-sats"]').fill('420')
    await page.locator('[data-testid="donation-comment"]').fill('Beers for open source')
    await page.locator('[data-testid="donation-generate-btn"]').click()
    await expect(page.locator('[data-testid="donation-status"]')).toContainText('Invoice for 420 sats ready')
    await expect(page.locator('[data-testid="donation-invoice"]')).toBeVisible()
    await expect(page.locator('[data-testid="donation-bolt11"]')).toHaveText('lnbc420n1mockinvoice')
    await expect(page.locator('[data-testid="donation-open-wallet"]')).toHaveAttribute('href', 'lightning:lnbc420n1mockinvoice')
    await expect(page.locator('[data-testid="donation-invoice-qr"]')).toBeVisible()
    await expect
      .poll(async () =>
        page.locator('[data-testid="donation-invoice-qr"]').evaluate((canvas) => {
          const el = canvas as HTMLCanvasElement
          return el.width > 0 && el.height > 0 && el.toDataURL().length > 1000
        }),
      )
      .toBe(true)
    const expectMatchingSquareQr = async () => {
      const invoiceBox = await page.locator('[data-testid="donation-invoice-qr"]').boundingBox()
      const bitcoinBox = await page.locator('[data-testid="donation-bitcoin-qr"]').boundingBox()
      expect(invoiceBox).not.toBeNull()
      expect(bitcoinBox).not.toBeNull()
      expect(Math.abs(invoiceBox!.width - invoiceBox!.height)).toBeLessThanOrEqual(1)
      expect(Math.abs(bitcoinBox!.width - bitcoinBox!.height)).toBeLessThanOrEqual(1)
      expect(Math.abs(invoiceBox!.width - bitcoinBox!.width)).toBeLessThanOrEqual(1)
      expect(Math.abs(invoiceBox!.height - bitcoinBox!.height)).toBeLessThanOrEqual(1)
    }
    await expectMatchingSquareQr()
    expect(walletRequests[0]).toBe('https://walletofsatoshi.com/.well-known/lnurlp/hdlrocha')
    const callback = new URL(walletRequests[1])
    expect(callback.searchParams.get('amount')).toBe('420000')
    expect(callback.searchParams.get('comment')).toBe('Beers for open source')
    await page.locator('[data-testid="donation-invoice-copy"]').click()
    await expect(page.locator('[data-testid="donation-invoice-copy"]')).toContainText('Copied')

    // Deep links (?sats=&comment=) prefill and generate automatically (same behaviour as portfolio).
    walletRequests.length = 0
    await page.goto(`/${FAST}&sats=250&comment=From%20deep%20link#/donate`)
    await page.waitForSelector('[data-testid="donation-page"]')
    await expect(page.locator('[data-testid="donation-custom-sats"]')).toHaveValue('250')
    await expect(page.locator('[data-testid="donation-comment"]')).toHaveValue('From deep link')
    await expect(page.locator('[data-testid="donation-status"]')).toContainText('Invoice for 250 sats ready')
    expect(walletRequests.length).toBeGreaterThanOrEqual(2)

    // Mobile layout stays inside the viewport with the new topbar button.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(150)
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))
    expect(overflow.doc).toBeLessThanOrEqual(overflow.viewport + 2)
    await expectMatchingSquareQr()
    await expect(page.locator('[data-testid="buy-me-beer-btn"]')).toBeVisible()
    expect(errors).toEqual([])

    await context.close()
  })

  test('shows an honest message when the Lightning wallet is unreachable', async ({ browser }) => {
    test.setTimeout(60_000)
    const context = await browser.newContext()
    await context.route(LNURL_HOST, (route) => route.fulfill({ status: 503, body: 'unavailable' }))
    const page = await context.newPage()
    await page.goto(`/${FAST}#/donate`)
    await page.waitForSelector('[data-testid="donation-page"]')
    await page.locator('[data-testid="donation-generate-btn"]').click()
    await expect(page.locator('[data-testid="donation-status"]')).toContainText('Lightning wallet unreachable')
    await expect(page.locator('[data-testid="donation-status"]')).toHaveClass(/err/)
    await expect(page.locator('[data-testid="donation-invoice"]')).toHaveCount(0)
    await context.close()
  })
})
