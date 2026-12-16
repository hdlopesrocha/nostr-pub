import { expect, test } from '@playwright/test'
import { newClient, relayEvents, resetRelay } from './helpers'

async function makePngBuffer(page: import('@playwright/test').Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 48
    canvas.height = 48
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('no 2d context')
    ctx.fillStyle = '#8b7cff'
    ctx.fillRect(0, 0, 48, 48)
    ctx.fillStyle = '#22d3ee'
    ctx.fillRect(10, 10, 28, 28)
    return canvas.toDataURL('image/png')
  })
  return Buffer.from(dataUrl.split(',')[1], 'base64')
}

test.describe('Nostr store & cart', () => {
  test('publishes a public store with images, locks products into the cart and settles status via paid / remove', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const seller = await newClient(browser)
    const buyer = await newClient(browser)
    const sellerPk = await seller.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const buyerPk = await buyer.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const png = await makePngBuffer(seller.page)

    // Seller opens the Stores tab and publishes a public store.
    await seller.page.locator('.nav-tab', { hasText: 'Stores' }).click()
    await expect(seller.page.locator('.stores-view')).toBeVisible()
    await expect(seller.page.locator('.page-title')).toContainText('Stores on Nostr')
    await seller.page.locator('.publish-store-btn').click()
    const modal = seller.page.locator('.modal')
    await expect(modal).toBeVisible()
    await modal.locator('input[placeholder="Alice\'s electronics"]').fill('Alice Gadgets')
    await modal.locator('textarea[placeholder^="What does your store sell"]').fill('Small electronics paid in BTC.')
    await modal.locator('.payment-box input').fill('alice@wallet.example')

    const firstProduct = modal.locator('.product-editor').first()
    await firstProduct.locator('input[placeholder="Product name"]').fill('Bitcoin sticker pack')
    await firstProduct.locator('.product-price').fill('19.99')
    await firstProduct.locator('.product-currency').selectOption('EUR')
    await firstProduct.locator('textarea[placeholder="Describe the product…"]').fill('Five die-cut stickers.')
    await firstProduct.locator('[data-testid="product-image-input"]').setInputFiles({
      name: 'stickers.png',
      mimeType: 'image/png',
      buffer: png,
    })
    await expect(firstProduct.locator('.image-thumb img')).toHaveCount(1)
    await expect(firstProduct.locator('.btc-preview')).toContainText('BTC')

    await modal.getByRole('button', { name: /Add product/i }).click()
    await expect(modal.locator('.product-editor')).toHaveCount(2)
    const secondProduct = modal.locator('.product-editor').nth(1)
    await secondProduct.locator('input[placeholder="Product name"]').fill('Nostr hoodie')
    await secondProduct.locator('.product-price').fill('59')
    await secondProduct.locator('.product-currency').selectOption('USD')
    await secondProduct.locator('textarea[placeholder="Describe the product…"]').fill('Heavyweight hoodie.')

    await modal.getByRole('button', { name: /Publish store/i }).click()
    await expect(seller.page.locator('.modal')).toHaveCount(0, { timeout: 25_000 })
    await expect(seller.page.locator('.store-detail')).toBeVisible()
    await expect(seller.page.locator('.detail-title')).toHaveText('Alice Gadgets')
    await expect(seller.page.locator('.product-card')).toHaveCount(2)
    await expect(seller.page.locator('.product-card').first().locator('img.product-image')).toBeVisible({
      timeout: 15_000,
    })
    await expect(seller.page.locator('.product-card').first().locator('.price-fiat')).toContainText('19.99')
    await expect(seller.page.locator('.product-card').first().locator('.price-btc')).toContainText('BTC')
    await expect(seller.page.locator('.product-card').nth(1).locator('.price-fiat')).toContainText('59')
    await expect(seller.page.locator('.payment-value')).toHaveText('alice@wallet.example')

    // Relay: kind 30070 store + kind 30071 image published in plaintext.
    await expect.poll(async () => (await relayEvents(request, 30070)).length).toBe(1)
    await expect.poll(async () => (await relayEvents(request, 30071)).length).toBe(1)
    const storeEvent = (await relayEvents(request, 30070))[0]
    expect(storeEvent.pubkey).toBe(sellerPk)
    expect(storeEvent.tags).toContainEqual(['t', 'nostr-store'])
    expect(storeEvent.tags).toContainEqual(['t', 'nostr-store-public'])
    expect(storeEvent.tags).toContainEqual(['subject', 'Alice Gadgets'])
    const storeContent = JSON.parse(storeEvent.content)
    expect(storeContent).toMatchObject({
      v: 1,
      type: 'store',
      name: 'Alice Gadgets',
      payment: { method: 'lnurl', value: 'alice@wallet.example' },
    })
    expect(storeContent.products).toHaveLength(2)
    const imageEvent = (await relayEvents(request, 30071))[0]
    const imageContent = JSON.parse(imageEvent.content)
    expect(imageContent.type).toBe('store-image')
    expect(imageContent.dataUrl).toMatch(/^data:image\/(png|jpeg|webp);base64,/)
    expect(imageEvent.tags).toContainEqual(['d', storeContent.products[0].images[0].id])

    // Buyer browses the store directory, views products/images and locks one product.
    await buyer.page.locator('.nav-tab', { hasText: 'Stores' }).click()
    const card = buyer.page.locator('.store-card', { hasText: 'Alice Gadgets' }).first()
    await expect(card).toBeVisible({ timeout: 25_000 })
    await expect(card).toContainText('Public')
    await expect(card).toContainText('2 products')
    await card.locator('.view-store-btn').click()
    await expect(buyer.page.locator('.store-detail')).toBeVisible()
    await expect(buyer.page.locator('.detail-title')).toHaveText('Alice Gadgets')
    await expect(buyer.page.locator('.product-card')).toHaveCount(2)
    await expect(buyer.page.locator('.product-image')).toHaveCount(1, { timeout: 15_000 })
    await expect(buyer.page.locator('.product-image')).toHaveAttribute('src', /^data:image\//)

    const stickerCard = buyer.page.locator('.product-card', { hasText: 'Bitcoin sticker pack' })
    await expect(stickerCard.locator('.lock-btn')).toContainText('Add to cart')
    await stickerCard.locator('.lock-btn').click()
    await expect(stickerCard).toContainText('In your cart · Locked')
    await expect(buyer.page.locator('.toast', { hasText: 'Locked' })).toBeVisible()
    await expect.poll(async () => (await relayEvents(request, 30072)).length).toBe(1)
    const orderEvent = (await relayEvents(request, 30072))[0]
    expect(orderEvent.pubkey).toBe(buyerPk)
    expect(orderEvent.tags).toContainEqual(['p', sellerPk])
    expect(orderEvent.tags).toContainEqual(['a', `30070:${sellerPk}:${storeContent.storeId}`])
    expect(orderEvent.tags).toContainEqual(['t', 'nostr-store-order'])
    expect(JSON.parse(orderEvent.content)).toMatchObject({ status: 'locked', productId: storeContent.products[0].id })

    // Seller sees the buyer order live on their store detail.
    await expect(seller.page.locator('.store-orders .order-row')).toHaveCount(1)
    await expect(seller.page.locator('.store-orders .order-row')).toContainText('Bitcoin sticker pack')
    await expect(seller.page.locator('.store-orders .order-row')).toContainText('Locked')

    // Cart: locked item shows price, BTC conversion and payment details.
    await buyer.page.locator('.nav-tab', { hasText: 'Cart' }).click()
    await expect(buyer.page.locator('.cart-view')).toBeVisible()
    const lockedSection = buyer.page.locator('.cart-section[data-section="locked"]')
    await expect(lockedSection.locator('.cart-item')).toHaveCount(1)
    const lockedItem = lockedSection.locator('.cart-item').first()
    await expect(lockedItem).toContainText('Bitcoin sticker pack')
    await expect(lockedItem).toContainText('Locked')
    await expect(lockedItem.locator('.cart-price')).toContainText('19.99')
    await expect(lockedItem).toContainText('BTC')
    await expect(lockedItem.locator('.payment-value')).toHaveText('alice@wallet.example')
    await expect(buyer.page.locator('.nav-tab', { hasText: 'Cart' }).locator('.nav-badge')).toHaveText('1')

    // Mark as paid: same order event address replaced with status paid, item moves to Paid.
    await lockedItem.locator('.mark-paid-btn').click()
    const paidSection = buyer.page.locator('.cart-section[data-section="paid"]')
    await expect(paidSection.locator('.cart-item')).toHaveCount(1, { timeout: 15_000 })
    const paidItem = paidSection.locator('.cart-item').first()
    await expect(paidItem).toHaveAttribute('data-status', 'paid')
    await expect(paidItem).toContainText('Paid')
    await expect(lockedSection.locator('.cart-item')).toHaveCount(0)
    await expect.poll(async () => (await relayEvents(request, 30072)).length).toBe(1)
    expect(JSON.parse((await relayEvents(request, 30072))[0].content).status).toBe('paid')
    await expect(seller.page.locator('.store-orders .order-row')).toContainText('Paid')

    // Message seller from the cart opens Messenger with a contact created for the store.
    await paidItem.locator('.message-seller-btn').click()
    await expect(buyer.page.locator('.messenger-view')).toBeVisible()
    await expect(buyer.page.locator('.thread-head .peer-name')).toHaveText('Alice Gadgets')
    await expect(buyer.page.locator('.contact-item', { hasText: 'Alice Gadgets' })).toBeVisible()

    // Remove paid item from cart -> order deletion request (NIP-09) clears relay storage.
    await buyer.page.locator('.nav-tab', { hasText: 'Cart' }).click()
    await buyer.page.locator('.cart-section[data-section="paid"] .remove-paid-btn').click()
    await expect(buyer.page.locator('.cart-item')).toHaveCount(0, { timeout: 15_000 })
    await expect(buyer.page.locator('.empty-card h3')).toContainText('Your cart is empty')
    await expect.poll(async () => (await relayEvents(request, 30072)).length, { timeout: 15_000 }).toBe(0)
    await expect(buyer.page.locator('.nav-tab', { hasText: 'Cart' }).locator('.nav-badge')).toHaveCount(0)

    await seller.context.close()
    await buyer.context.close()
  })

  test('password-encrypted store hides metadata, rejects wrong passwords and decrypts images after unlock', async ({
    browser,
    request,
  }) => {
    await resetRelay(request)
    const seller = await newClient(browser)
    const buyer = await newClient(browser)
    const png = await makePngBuffer(seller.page)

    await seller.page.locator('.nav-tab', { hasText: 'Stores' }).click()
    await seller.page.locator('.publish-store-btn').click()
    const modal = seller.page.locator('.modal')
    await expect(modal).toBeVisible()
    await modal.locator('input[placeholder="Alice\'s electronics"]').fill('Secret Shop')
    await modal.locator('textarea[placeholder^="What does your store sell"]').fill('Encrypted catalog only.')
    await modal.locator('.payment-box input').fill('bc1qsecretwalletaddress')
    await modal.locator('.payment-box select').selectOption('btc')
    const product = modal.locator('.product-editor').first()
    await product.locator('input[placeholder="Product name"]').fill('Private hardware wallet')
    await product.locator('.product-price').fill('120')
    await product.locator('.product-currency').selectOption('CHF')
    await product.locator('textarea[placeholder="Describe the product…"]').fill('Encrypted description')
    await product.locator('[data-testid="product-image-input"]').setInputFiles({
      name: 'wallet.png',
      mimeType: 'image/png',
      buffer: png,
    })
    await expect(product.locator('.image-thumb img')).toHaveCount(1)

    // Turn on store encryption and set password.
    await modal.locator('.private-box .switch').click()
    await modal.locator('input[placeholder="Store password"]').fill('store-secret-42')
    await modal.getByRole('button', { name: /Publish store/i }).click()
    await expect(seller.page.locator('.modal')).toHaveCount(0, { timeout: 30_000 })
    await expect(seller.page.locator('.detail-title')).toHaveText('Secret Shop')
    await expect(seller.page.locator('.payment-value')).toHaveText('bc1qsecretwalletaddress')
    await expect(seller.page.locator('.product-card')).toHaveCount(1)

    // Relay: encrypted store + image envelopes leak no title, product, payment or data URL.
    await expect.poll(async () => (await relayEvents(request, 30070)).length).toBe(1)
    await expect.poll(async () => (await relayEvents(request, 30071)).length).toBe(1)
    const storeEvent = (await relayEvents(request, 30070))[0]
    const storeEnvelope = JSON.parse(storeEvent.content)
    expect(storeEnvelope).toMatchObject({ v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA-256', iter: 210000 })
    expect(storeEvent.content).not.toContain('Secret Shop')
    expect(storeEvent.content).not.toContain('Private hardware wallet')
    expect(storeEvent.content).not.toContain('bc1qsecretwalletaddress')
    expect(storeEvent.content).not.toContain('store-secret-42')
    expect(storeEvent.tags).toContainEqual(['t', 'nostr-store-private'])
    expect(storeEvent.tags.some((t) => t[0] === 'subject')).toBe(false)
    const imageEvent = (await relayEvents(request, 30071))[0]
    expect(JSON.parse(imageEvent.content)).toMatchObject({ v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA-256' })
    expect(imageEvent.content).not.toContain('data:image')
    expect(imageEvent.tags).toContainEqual(['t', 'nostr-store-private'])

    // Buyer sees an encrypted store card with no plaintext metadata.
    await buyer.page.locator('.nav-tab', { hasText: 'Stores' }).click()
    const card = buyer.page.locator('.store-card', { hasText: 'Encrypted store' }).first()
    await expect(card).toBeVisible({ timeout: 25_000 })
    await expect(card).toContainText('Encrypted')
    await expect(card).not.toContainText('Secret Shop')
    await expect(card).not.toContainText('Private hardware wallet')
    await expect(buyer.page.locator('.store-card', { hasText: 'Secret Shop' })).toHaveCount(0)
    await card.locator('.view-store-btn').click()
    await expect(buyer.page.locator('.unlock-panel')).toBeVisible()
    await expect(buyer.page.locator('.product-card')).toHaveCount(0)

    // Wrong password -> inline error, still locked.
    await buyer.page.locator('#store-unlock-password').fill('wrong-password')
    await buyer.page.locator('.unlock-submit-btn').click()
    await expect(buyer.page.locator('.unlock-panel .banner-error')).toContainText('Wrong password', { timeout: 15_000 })
    await expect(buyer.page.locator('.product-card')).toHaveCount(0)

    // Correct password reveals the store, encrypted image, price and payment details.
    await buyer.page.locator('#store-unlock-password').fill('store-secret-42')
    await buyer.page.locator('.unlock-submit-btn').click()
    await expect(buyer.page.locator('.unlock-panel')).toHaveCount(0, { timeout: 15_000 })
    await expect(buyer.page.locator('.detail-title')).toHaveText('Secret Shop')
    await expect(buyer.page.locator('.product-card')).toHaveCount(1)
    await expect(buyer.page.locator('.product-card')).toContainText('Private hardware wallet')
    await expect(buyer.page.locator('.price-fiat')).toContainText('120')
    await expect(buyer.page.locator('.price-btc')).toContainText('BTC')
    await expect(buyer.page.locator('.payment-value')).toHaveText('bc1qsecretwalletaddress')
    await expect(buyer.page.locator('.product-image')).toHaveCount(1, { timeout: 15_000 })
    await expect(buyer.page.locator('.product-image')).toHaveAttribute('src', /^data:image\//)

    // Buyer can lock the decrypted product and see payment details in the cart.
    await buyer.page.locator('.product-card .lock-btn').click()
    await expect(buyer.page.locator('.product-card')).toContainText('In your cart · Locked')
    await buyer.page.locator('.nav-tab', { hasText: 'Cart' }).click()
    const cartItem = buyer.page.locator('.cart-item').first()
    await expect(cartItem).toContainText('Private hardware wallet')
    await expect(cartItem).toContainText('120')
    await expect(cartItem).toContainText('CHF')
    await expect(cartItem.locator('.payment-value')).toHaveText('bc1qsecretwalletaddress')
    await expect(cartItem.locator('.payment-text')).toContainText('Bitcoin wallet address')

    await seller.context.close()
    await buyer.context.close()
  })
})
