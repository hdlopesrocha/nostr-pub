import { expect, test, type BrowserContext } from '@playwright/test'
import { FAST, newClient, relayEvents, resetRelay } from './helpers'

const MOCK_API = 'http://mock.btc/api'

interface MockChainState {
  utxos: Record<string, { txid: string; vout: number; value: number }[]>
  utxoRequests: string[]
  broadcasts: string[]
  txid: string
}

async function installChainMock(context: BrowserContext): Promise<MockChainState> {
  const state: MockChainState = {
    utxos: {},
    utxoRequests: [],
    broadcasts: [],
    txid: 'f'.repeat(64),
  }
  await context.route('http://mock.btc/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() === 'GET' && url.pathname.endsWith('/utxo')) {
      const parts = url.pathname.split('/').filter(Boolean)
      const address = decodeURIComponent(parts[parts.length - 2] ?? '')
      state.utxoRequests.push(address)
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(state.utxos[address] ?? []),
      })
      return
    }
    if (req.method() === 'POST' && url.pathname.endsWith('/tx')) {
      const body = req.postData() ?? ''
      state.broadcasts.push(body)
      await route.fulfill({ status: 200, contentType: 'text/plain', body: state.txid })
      return
    }
    await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
  })
  return state
}

const escrowQuery = `${FAST}&btcApi=${encodeURIComponent(MOCK_API)}`

async function publishTestStore(
  page: import('@playwright/test').Page,
  opts: { name: string; paymentMethod: 'btc' | 'lnurl'; paymentValue: string },
): Promise<{ address: string; storeId: string }> {
  return await page.evaluate(async (input) => {
    const nw = window.NostrWebRTC
    const pubkey = nw.identity.getPublicKey()
    const storeId = `store-${pubkey.slice(0, 16)}`
    const payload = {
      v: 1 as const,
      type: 'store' as const,
      storeId,
      name: input.name,
      description: 'Self-escrow test store',
      payment: { method: input.paymentMethod, value: input.paymentValue },
      defaultCurrency: 'USD' as const,
      products: [
        {
          id: 'prd-escrow',
          name: 'Escrow Widget',
          description: 'Protected by 2-of-2 self escrow',
          category: 'Electronics',
          price: 100,
          currency: 'USD' as const,
          images: [],
          createdAt: Date.now(),
        },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    const res = await nw.stores.save({ payload, images: {}, isPrivate: false, password: '', publishedImageIds: [] })
    return { address: res.address, storeId }
  }, opts)
}

test.describe('Self-escrow payment system', () => {
  test('full store escrow flow: request → proposed contract → buyer co-sign → fund → delivered → release PSBT co-sign/broadcast → paid cart', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const seller = await newClient(browser, escrowQuery)
    const buyer = await newClient(browser, escrowQuery)
    const chain = await installChainMock(seller.context)
    // Share chain state between both browser contexts by installing the same handlers into buyer.
    await buyer.context.route('http://mock.btc/**', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (req.method() === 'GET' && url.pathname.endsWith('/utxo')) {
        const parts = url.pathname.split('/').filter(Boolean)
        const address = decodeURIComponent(parts[parts.length - 2] ?? '')
        chain.utxoRequests.push(address)
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(chain.utxos[address] ?? []),
        })
        return
      }
      if (req.method() === 'POST' && url.pathname.endsWith('/tx')) {
        const body = req.postData() ?? ''
        chain.broadcasts.push(body)
        await route.fulfill({ status: 200, contentType: 'text/plain', body: chain.txid })
        return
      }
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
    })

    const sellerWallet = await seller.page.evaluate(() => window.NostrWebRTC.escrow.wallet())
    const buyerWallet = await buyer.page.evaluate(() => window.NostrWebRTC.escrow.wallet())
    expect(sellerWallet.address).toMatch(/^bc1q/)
    expect(buyerWallet.address).toMatch(/^bc1q/)
    const saved = await publishTestStore(seller.page, {
      name: 'Alice Escrow Store',
      paymentMethod: 'btc',
      paymentValue: sellerWallet.address,
    })
    const sellerPk = await seller.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const buyerPk = await buyer.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())

    // Buyer finds the store, locks the product (order stays locked) and opens Cart.
    await buyer.page.locator('.nav-tab', { hasText: 'Stores' }).click()
    const card = buyer.page.locator('.store-card', { hasText: 'Alice Escrow Store' }).first()
    await expect(card).toBeVisible({ timeout: 25_000 })
    await card.locator('.view-store-btn').click()
    const productCard = buyer.page.locator('.product-card', { hasText: 'Escrow Widget' })
    await expect(productCard).toBeVisible({ timeout: 20_000 })
    await productCard.locator('.lock-btn').click()
    await expect(productCard).toContainText('In your cart · Locked')
    const orderId = await buyer.page.evaluate(() => window.NostrWebRTC.stores.cart()[0].order.orderId)
    expect(orderId).toMatch(/^ord-/)

    await buyer.page.locator('.nav-tab', { hasText: 'Cart' }).click()
    await expect(buyer.page.locator('.cart-view')).toBeVisible()
    const lockedItem = buyer.page.locator('.cart-section[data-section="locked"] .cart-item').first()
    await expect(lockedItem.locator('[data-testid="escrow-start-btn"]')).toBeVisible()
    await expect(lockedItem).toContainText('Self escrow')

    // Buyer starts escrow: modal shows 2-of-2 self escrow + derived refund address; request is encrypted DM.
    await lockedItem.locator('[data-testid="escrow-start-btn"]').click()
    let modal = buyer.page.locator('.modal')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.modal-title')).toHaveText('Pay with self escrow')
    await expect(modal.locator('.escrow-modal-summary')).toContainText('2-of-2 P2WSH multisig')
    const refundInput = modal.locator('input.mono')
    await expect(refundInput).toHaveValue(/^bc1q/)
    await refundInput.fill(buyerWallet.address)
    await modal.locator('[data-testid="escrow-request-submit"]').click()
    await expect(buyer.page.locator('.modal')).toHaveCount(0, { timeout: 20_000 })
    const buyerEscrowPanel = buyer.page.locator('.cart-section[data-section="locked"] [data-testid="escrow-panel"]').first()
    await expect(buyerEscrowPanel).toHaveAttribute('data-escrow-status', 'requested')
    await expect(buyerEscrowPanel).toContainText('Escrow requested')
    await expect.poll(async () => (await relayEvents(request, 4)).length).toBe(1)
    const requestDm = (await relayEvents(request, 4))[0]
    expect(requestDm.content).toContain('?iv=')
    expect(requestDm.content).not.toContain('escrow-request')
    expect(requestDm.content).not.toContain('ord-')

    // Seller opens the store order, sees the incoming escrow request and proposes the 2-of-2 contract.
    await seller.page.locator('.nav-tab', { hasText: 'Stores' }).click()
    const sellerCard = seller.page.locator('.store-card', { hasText: 'Alice Escrow Store' }).first()
    await expect(sellerCard).toBeVisible({ timeout: 20_000 })
    await sellerCard.locator('.view-store-btn').click()
    const orderRow = seller.page.locator('.store-orders .order-row').first()
    await expect(orderRow).toBeVisible({ timeout: 20_000 })
    const sellerEscrowPanel = seller.page.locator('.store-orders [data-testid="escrow-panel"]').first()
    await expect(sellerEscrowPanel.locator('[data-testid="escrow-accept-btn"]')).toBeVisible({ timeout: 20_000 })
    await expect(sellerEscrowPanel.locator('[data-testid="escrow-request-info"]')).toContainText('$100')
    await sellerEscrowPanel.locator('[data-testid="escrow-accept-btn"]').click()
    modal = seller.page.locator('.modal')
    await expect(modal).toBeVisible()
    await expect(modal.locator('.modal-title')).toHaveText('Accept self escrow')
    const payoutInput = modal.locator('input.mono')
    await expect(payoutInput).toHaveValue(sellerWallet.address)
    await modal.locator('[data-testid="escrow-accept-submit"]').click()
    await expect(seller.page.locator('.modal')).toHaveCount(0, { timeout: 20_000 })
    await expect(sellerEscrowPanel).toHaveAttribute('data-escrow-status', 'proposed', { timeout: 20_000 })
    await expect(sellerEscrowPanel).toContainText('Proposed')
    await expect.poll(async () => (await relayEvents(request, 30073)).length).toBe(1)
    const sellerContractEvent = (await relayEvents(request, 30073))[0]
    expect(sellerContractEvent.pubkey).toBe(sellerPk)
    expect(sellerContractEvent.tags).toContainEqual(['d', orderId])
    expect(sellerContractEvent.tags).toContainEqual(['t', 'nostr-escrow-contract'])
    const sellerContract = JSON.parse(sellerContractEvent.content)
    expect(sellerContract).toMatchObject({
      type: 'escrow-contract',
      buyerPubkey: buyerPk,
      sellerPubkey: sellerPk,
      sellerPayoutAddress: sellerWallet.address,
      buyerRefundAddress: buyerWallet.address,
      currency: 'USD',
      amountFiat: 100,
    })
    expect(sellerContract.escrowAddress).toMatch(/^bc1q/)
    expect(sellerContract.witnessScript).toMatch(/^5221/)

    // Buyer co-signs the identical contract terms.
    await expect(buyerEscrowPanel.locator('[data-testid="escrow-sign-btn"]')).toBeVisible({ timeout: 20_000 })
    await buyerEscrowPanel.locator('[data-testid="escrow-sign-btn"]').click()
    await expect(buyerEscrowPanel).toHaveAttribute('data-escrow-status', 'accepted', { timeout: 20_000 })
    await expect.poll(async () => (await relayEvents(request, 30073)).length).toBe(2)
    const contracts = await relayEvents(request, 30073)
    expect(contracts.map((e) => e.pubkey).sort()).toEqual([buyerPk, sellerPk].sort())
    expect(contracts[0].content).toBe(contracts[1].content)
    const escrowSnapshot = await buyer.page.evaluate((id) => window.NostrWebRTC.escrow.get(id), orderId)
    expect(escrowSnapshot).toMatchObject({ matched: true, status: 'accepted', buyerSigned: true, sellerSigned: true })
    expect(escrowSnapshot?.contract?.amountSats).toBeGreaterThan(1100)
    await expect(buyerEscrowPanel.locator('[data-testid="escrow-address"]')).toHaveText(sellerContract.escrowAddress)
    await expect(sellerEscrowPanel).toHaveAttribute('data-escrow-status', 'accepted', { timeout: 20_000 })

    // Mock BTC deposit at the 2-of-2 address; buyer verifies funding.
    chain.utxos[sellerContract.escrowAddress] = [
      { txid: '11'.repeat(32), vout: 0, value: escrowSnapshot!.contract!.amountSats },
    ]
    await buyerEscrowPanel.locator('[data-testid="escrow-verify-funding-btn"]').click()
    await expect(buyerEscrowPanel).toHaveAttribute('data-escrow-status', 'funded', { timeout: 20_000 })
    await expect(buyerEscrowPanel).toContainText('Funded in self escrow')
    expect(chain.utxoRequests).toContain(sellerContract.escrowAddress)
    expect(await buyer.page.evaluate((id) => window.NostrWebRTC.escrow.get(id)?.status, orderId)).toBe('funded')

    // Seller marks delivered.
    await expect(sellerEscrowPanel.locator('[data-testid="escrow-mark-delivered-btn"]')).toBeVisible({ timeout: 20_000 })
    await sellerEscrowPanel.locator('[data-testid="escrow-mark-delivered-btn"]').click()
    await expect(sellerEscrowPanel).toHaveAttribute('data-escrow-status', 'delivered', { timeout: 20_000 })
    await expect(buyerEscrowPanel).toHaveAttribute('data-escrow-status', 'delivered', { timeout: 20_000 })
    await expect(buyerEscrowPanel.locator('[data-testid="escrow-release-btn"]')).toBeVisible()

    // Buyer signs release PSBT; seller co-signs/finalizes/broadcasts.
    await buyerEscrowPanel.locator('[data-testid="escrow-release-btn"]').click()
    await expect(buyerEscrowPanel).toHaveAttribute('data-escrow-status', 'releasing', { timeout: 20_000 })
    await expect(sellerEscrowPanel.locator('[data-testid="escrow-release-finalize-btn"]')).toBeVisible({ timeout: 20_000 })
    const releasePsbtSnapshot = await seller.page.evaluate((id) => window.NostrWebRTC.escrow.get(id), orderId)
    expect(releasePsbtSnapshot?.state.releasePsbt?.data.psbt).toMatch(/^[A-Za-z0-9+/=]{20,}$/)
    await sellerEscrowPanel.locator('[data-testid="escrow-release-finalize-btn"]').click()
    await expect(sellerEscrowPanel).toHaveAttribute('data-escrow-status', 'released', { timeout: 25_000 })
    await expect(sellerEscrowPanel.locator('[data-testid="escrow-released"]')).toBeVisible()
    await expect(sellerEscrowPanel.locator('[data-testid="escrow-txid"]')).toHaveText(chain.txid)
    expect(chain.broadcasts).toHaveLength(1)
    expect(chain.broadcasts[0]).toMatch(/^[0-9a-f]+$/)
    expect(chain.broadcasts[0].length).toBeGreaterThan(200)

    // Buyer sees the release too and the order automatically moves into Cart's Paid section.
    const paidItem = buyer.page.locator('.cart-section[data-section="paid"] .cart-item').first()
    await expect(paidItem).toBeVisible({ timeout: 20_000 })
    await expect(paidItem).toContainText('Escrow Widget')
    await expect(paidItem).toContainText('Paid')
    await expect(paidItem.locator('[data-testid="escrow-panel"]')).toHaveAttribute('data-escrow-status', 'released', {
      timeout: 20_000,
    })
    await expect(paidItem.locator('[data-testid="escrow-txid"]')).toHaveText(chain.txid)
    expect(await buyer.page.evaluate((id) => window.NostrWebRTC.escrow.get(id)?.status, orderId)).toBe('released')
    expect(await buyer.page.evaluate(() => window.NostrWebRTC.stores.cart()[0]?.order.status)).toBe('paid')

    // Relay: two identical contract events + actions funded, delivered, release-psbt, released.
    await expect.poll(async () => (await relayEvents(request, 1074)).length).toBe(4)
    const actions = (await relayEvents(request, 1074)).map((e) => ({
      pubkey: e.pubkey,
      content: JSON.parse(e.content),
    }))
    const actionNames = actions.map((a) => a.content.action).sort()
    expect(actionNames).toEqual(['delivered', 'funded', 'release-psbt', 'released'])
    expect(actions.find((a) => a.content.action === 'funded')?.pubkey).toBe(buyerPk)
    expect(actions.find((a) => a.content.action === 'delivered')?.pubkey).toBe(sellerPk)
    expect(actions.find((a) => a.content.action === 'release-psbt')?.pubkey).toBe(buyerPk)
    const releasedAction = actions.find((a) => a.content.action === 'released')
    expect(releasedAction?.pubkey).toBe(sellerPk)
    expect(releasedAction?.content.data.txid).toBe(chain.txid)
    expect(releasedAction?.content.data.txHex).toBe(chain.broadcasts[0])
    // Released escrow is a real PSBT spend: the release PSBT action references it.
    const psbtAction = actions.find((a) => a.content.action === 'release-psbt')
    expect(releasedAction?.content.data.psbtEventId).toBeTruthy()
    expect(psbtAction?.content.data.psbt.length).toBeGreaterThan(100)

    // Seller's order row reflects paid status.
    await expect(seller.page.locator('.store-orders .order-row').first()).toContainText('Paid', { timeout: 15_000 })
    await expect(sellerEscrowPanel).toContainText('Escrow released')

    await seller.context.close()
    await buyer.context.close()
  })

  test('refund path via escrow API returns escrowed BTC to the buyer after both co-sign', async ({ browser, request }) => {
    await resetRelay(request)
    const seller = await newClient(browser, escrowQuery)
    const buyer = await newClient(browser, escrowQuery)
    const sellerChain = await installChainMock(seller.context)
    await buyer.context.route('http://mock.btc/**', async (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (req.method() === 'GET' && url.pathname.endsWith('/utxo')) {
        const parts = url.pathname.split('/').filter(Boolean)
        const address = decodeURIComponent(parts[parts.length - 2] ?? '')
        sellerChain.utxoRequests.push(address)
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(sellerChain.utxos[address] ?? []),
        })
        return
      }
      if (req.method() === 'POST' && url.pathname.endsWith('/tx')) {
        sellerChain.broadcasts.push(req.postData() ?? '')
        await route.fulfill({ status: 200, contentType: 'text/plain', body: sellerChain.txid })
        return
      }
      await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
    })

    const sellerWallet = await seller.page.evaluate(() => window.NostrWebRTC.escrow.wallet())
    const buyerWallet = await buyer.page.evaluate(() => window.NostrWebRTC.escrow.wallet())
    const saved = await publishTestStore(seller.page, {
      name: 'Refund Store',
      paymentMethod: 'btc',
      paymentValue: sellerWallet.address,
    })
    expect(saved.address).toMatch(/^30070:/)

    // Buyer locks via API, waits for store feed, starts escrow through API methods.
    await expect
      .poll(async () => buyer.page.evaluate((addr) => window.NostrWebRTC.stores.list().some((s) => s.address === addr), saved.address))
      .toBe(true)
    const order = await buyer.page.evaluate(async (addr) => {
      return await window.NostrWebRTC.stores.lock(addr, 'prd-escrow', 'API Buyer')
    }, saved.address)
    const orderId = order.orderId
    await buyer.page.evaluate(async (id) => {
      await window.NostrWebRTC.escrow.request(id, { refundAddress: window.NostrWebRTC.escrow.wallet().address })
    }, orderId)
    await expect
      .poll(async () =>
        seller.page.evaluate((id) => window.NostrWebRTC.escrow.requests().filter((r) => r.request.orderId === id && !r.fromMe).length, orderId),
      )
      .toBe(1)
    const accepted = await seller.page.evaluate(async (id) => {
      return await window.NostrWebRTC.escrow.accept(id, { payoutAddress: window.NostrWebRTC.escrow.wallet().address })
    }, orderId)
    expect(accepted.status).toBe('proposed')
    await expect
      .poll(async () => buyer.page.evaluate((id) => window.NostrWebRTC.escrow.get(id)?.sellerSigned ?? false, orderId))
      .toBe(true)
    const signed = await buyer.page.evaluate(async (id) => await window.NostrWebRTC.escrow.sign(id), orderId)
    expect(signed).toMatchObject({ status: 'accepted', matched: true })
    const escrowAddress = signed.contract!.escrowAddress
    const amountSats = signed.contract!.amountSats
    expect(signed.contract?.buyerRefundAddress).toBe(buyerWallet.address)
    expect(signed.contract?.sellerPayoutAddress).toBe(sellerWallet.address)
    sellerChain.utxos[escrowAddress] = [{ txid: 'aa'.repeat(32), vout: 1, value: amountSats }]
    const funded = await buyer.page.evaluate(async (id) => await window.NostrWebRTC.escrow.confirmFunding(id), orderId)
    expect(funded.status).toBe('funded')
    expect(funded.state.funding?.data.valueSats).toBe(amountSats)

    // Refund: buyer signs refund PSBT; seller co-signs, broadcasts and publishes refunded.
    const refundPending = await buyer.page.evaluate(async (id) => await window.NostrWebRTC.escrow.requestRefund(id), orderId)
    expect(refundPending.status).toBe('refund_pending')
    await expect
      .poll(async () => seller.page.evaluate((id) => window.NostrWebRTC.escrow.get(id)?.status, orderId))
      .toBe('refund_pending')
    // Same actor cannot self-finalize.
    const selfFinalizeError = await buyer.page.evaluate(async (id) => {
      try {
        await window.NostrWebRTC.escrow.finalizeRefund(id)
        return ''
      } catch (err) {
        return (err as Error).message
      }
    }, orderId)
    expect(selfFinalizeError).toContain('other party')
    const refunded = await seller.page.evaluate(async (id) => await window.NostrWebRTC.escrow.finalizeRefund(id), orderId)
    expect(refunded.status).toBe('refunded')
    expect(refunded.state.refunded).toBe(true)
    expect(refunded.state.refundedAction?.data.txid).toBe(sellerChain.txid)
    expect(sellerChain.broadcasts).toHaveLength(1)
    await expect
      .poll(async () => buyer.page.evaluate((id) => window.NostrWebRTC.escrow.get(id)?.status, orderId))
      .toBe('refunded')
    const buyerView = await buyer.page.evaluate((id) => window.NostrWebRTC.escrow.get(id), orderId)
    expect(buyerView?.state.refunded).toBe(true)
    expect(buyerView?.state.refundPsbt?.actorPubkey).toBe(
      await buyer.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey()),
    )
    // UI reflects refunded escrow in Cart.
    await buyer.page.locator('.nav-tab', { hasText: 'Cart' }).click()
    const panel = buyer.page.locator('[data-testid="escrow-panel"]').first()
    await expect(panel).toHaveAttribute('data-escrow-status', 'refunded', { timeout: 15_000 })
    await expect(panel.locator('[data-testid="escrow-refunded"]')).toBeVisible()

    await seller.context.close()
    await buyer.context.close()
  })
})
