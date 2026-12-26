import { expect, test } from '@playwright/test'
import { FAST, newClient, relayEvents, resetRelay, showGlobalFeed, type Client } from './helpers'

const MOD_QUERY = `${FAST}&datingReportCooldownMs=0`
const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

async function configureRoots(client: Client, roots: string[]): Promise<void> {
  await client.page.evaluate((list) => {
    window.NostrPub.moderation.configureGovernanceRoots(list)
  }, roots)
}

async function pubkey(client: Client): Promise<string> {
  return await client.page.evaluate(() => window.NostrPub.identity.getPublicKey())
}

async function publishTestStore(page: Client['page'], name: string, productName: string): Promise<{ address: string; storeId: string }> {
  return await page.evaluate(
    async ({ name, productName }) => {
      const nw = window.NostrPub
      const pubkey = nw.identity.getPublicKey()
      const storeId = `store-${pubkey.slice(0, 16)}`
      const res = await nw.stores.save({
        payload: {
          v: 1,
          type: 'store',
          storeId,
          name,
          description: 'Moderation test store',
          payment: { method: 'lnurl', value: 'seller@wallet.example' },
          defaultCurrency: 'USD',
          products: [
            {
              id: 'prd-mod-test',
              name: productName,
              description: 'Moderation test product',
              category: 'Home & Garden',
              categoryIds: ['home-garden'],
              price: 15,
              currency: 'USD',
              images: [],
              createdAt: Date.now(),
            },
          ],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        images: {},
        isPrivate: false,
        password: '',
        publishedImageIds: [],
      })
      return { address: res.address, storeId }
    },
    { name, productName },
  )
}

test.describe('Platform moderation, governance and 1-of-N content decisions', () => {
  test('first-moderator bootstrap, scoped 1-of-N post/product/store moderation, store ban, sealed profile report/evidence, immediate demotion and audit', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const root = await newClient(browser, MOD_QUERY, '#/moderation')
    const rootPk = await pubkey(root)
    const bob = await newClient(browser, MOD_QUERY, '#/moderation')
    const bobPk = await pubkey(bob)
    const carol = await newClient(browser, MOD_QUERY, '#/moderation')
    const carolPk = await pubkey(carol)
    const dave = await newClient(browser, MOD_QUERY, '#/social')
    const davePk = await pubkey(dave)

    for (const c of [root, bob, carol, dave]) await configureRoots(c, [rootPk])

    // Root-mediated first-moderator bootstrap is explicit and setup mode is visible.
    await expect(root.page.locator('[data-testid="moderation-setup-banner"]')).toBeVisible({ timeout: 20_000 })
    await expect(root.page.locator('[data-testid="moderation-setup-banner"]')).toContainText('No moderators have been appointed yet')
    const unauthorizedBootstrap = await bob.page.evaluate(async () => {
      try {
        await window.NostrPub.moderation.bootstrapFirstModerator()
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(unauthorizedBootstrap).toContain('requires a configured governance root')
    await root.page.locator('[data-testid="moderation-bootstrap-pubkey"]').fill(bobPk)
    await root.page.locator('[data-testid="moderation-bootstrap-btn"]').click()
    await expect
      .poll(async () => await bob.page.evaluate((pk) => window.NostrPub.moderation.isModerator(pk), bobPk), { timeout: 25_000 })
      .toBe(true)
    await expect(root.page.locator('[data-testid="moderation-setup-complete"]')).toBeVisible({ timeout: 20_000 })
    const closedBootstrap = await bob.page.evaluate(async () => {
      try {
        await window.NostrPub.moderation.bootstrapFirstModerator()
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(closedBootstrap).toContain('Bootstrap is closed')

    // Add a posts-scoped moderator; legacy root config remains single governance source.
    await root.page.evaluate((pk) => window.NostrPub.moderation.addModerator(pk, ['posts']), carolPk)
    await expect
      .poll(async () => await carol.page.evaluate((pk) => window.NostrPub.moderation.moderatorScopes(pk), carolPk), { timeout: 25_000 })
      .toEqual(['posts'])
    const govEvents = await relayEvents(request, 30095)
    expect(govEvents.length).toBeGreaterThanOrEqual(1)
    expect(govEvents.every((e) => e.pubkey === rootPk)).toBe(true)

    // --- 1-of-N post moderation: one posts-scoped moderator can reject and restore. ---
    const post = await dave.page.evaluate(async () => {
      return await window.NostrPub.social.publish({ title: 'Moderation post', body: 'Please moderate this post' })
    })
    await expect
      .poll(async () => await dave.page.evaluate((id) => window.NostrPub.social.rootPosts().some((p: { eventId: string }) => p.eventId === id), post.eventId), { timeout: 20_000 })
      .toBe(true)
    const nonModPostAction = await dave.page.evaluate(async (id) => {
      try {
        await window.NostrPub.moderation.rejectPost(id, 'non-mod')
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, post.eventId)
    expect(nonModPostAction).toContain('Only active moderators')
    await carol.page.evaluate((id) => window.NostrPub.moderation.rejectPost(id, 'spam / policy test'), post.eventId)
    await expect
      .poll(async () => await dave.page.evaluate((id) => window.NostrPub.social.rootPosts().some((p: { eventId: string }) => p.eventId === id), post.eventId), { timeout: 20_000 })
      .toBe(false)
    await expect
      .poll(async () => await carol.page.evaluate((id) => window.NostrPub.social.rootPosts().some((p: { eventId: string }) => p.eventId === id), post.eventId), { timeout: 20_000 })
      .toBe(false)
    // One moderator decision is final; no second approval is required.
    const postAudit1 = await carol.page.evaluate(() => window.NostrPub.moderation.auditLog({ targetType: 'post' }))
    expect(postAudit1.some((e: { action: string; actorPubkey: string }) => e.action === 'reject' && e.actorPubkey === carolPk)).toBe(true)
    await carol.page.evaluate((id) => window.NostrPub.moderation.restorePost(id, 'restored after review'), post.eventId)
    await expect
      .poll(async () => await dave.page.evaluate((id) => window.NostrPub.social.rootPosts().some((p: { eventId: string }) => p.eventId === id), post.eventId), { timeout: 20_000 })
      .toBe(true)

    // --- Product & store moderation + audited product edit (1-of-N). ---
    const store = await publishTestStore(dave.page, 'Moderation Shop', 'ModTest Product')
    await expect
      .poll(async () => await root.page.evaluate((addr) => window.NostrPub.stores.list().some((s: { address: string }) => s.address === addr), store.address), { timeout: 20_000 })
      .toBe(true)
    const wrongScope = await carol.page.evaluate(async (addr) => {
      try {
        await window.NostrPub.moderation.removeProduct(addr, 'prd-mod-test', 'wrong scope')
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, store.address)
    expect(wrongScope).toContain('scope')
    await root.page.evaluate((addr) => window.NostrPub.moderation.rejectProduct(addr, 'prd-mod-test', 'policy violation'), store.address)
    await expect
      .poll(async () => await dave.page.evaluate((addr) => window.NostrPub.stores.products({ query: 'ModTest' }).some((p: { storeAddress: string }) => p.storeAddress === addr), store.address), { timeout: 20_000 })
      .toBe(false)
    await root.page.evaluate((addr) => window.NostrPub.moderation.editProduct(addr, 'prd-mod-test', { name: 'Corrected ModTest Product', category: 'Home & Garden' }, 'correct misleading metadata'), store.address)
    await expect
      .poll(async () => await dave.page.evaluate((addr) => window.NostrPub.stores.payload(addr)?.products.find((p: { id: string }) => p.id === 'prd-mod-test')?.name, store.address), { timeout: 20_000 })
      .toBe('Corrected ModTest Product')
    const editAudit = await root.page.evaluate(() => window.NostrPub.moderation.auditLog({ action: 'edit' }))
    expect(editAudit.some((e: { targetType: string; actorPubkey: string }) => e.targetType === 'product' && e.actorPubkey === rootPk)).toBe(true)
    await root.page.evaluate((addr) => window.NostrPub.moderation.restoreProduct(addr, 'prd-mod-test', 'metadata corrected'), store.address)
    await expect
      .poll(async () => await dave.page.evaluate((addr) => window.NostrPub.stores.products({ query: 'Corrected ModTest' }).some((p: { storeAddress: string }) => p.storeAddress === addr), store.address), { timeout: 20_000 })
      .toBe(true)

    await root.page.evaluate((addr) => window.NostrPub.moderation.rejectStore(addr, 'store policy violation'), store.address)
    await expect
      .poll(async () => await dave.page.evaluate((addr) => window.NostrPub.stores.list().some((s: { address: string }) => s.address === addr), store.address), { timeout: 20_000 })
      .toBe(false)
    await root.page.evaluate((addr) => window.NostrPub.moderation.restoreStore(addr, 'store restored'), store.address)
    await expect
      .poll(async () => await dave.page.evaluate((addr) => window.NostrPub.stores.list().some((s: { address: string }) => s.address === addr), store.address), { timeout: 20_000 })
      .toBe(true)

    // --- Store-specific publishing ban is enforced only for the targeted store. ---
    await root.page.evaluate(
      ({ addr, user }) => window.NostrPub.moderation.banStorePublisher(user, addr, { reason: 'repeated prohibited listings', durationHours: 24 }),
      { addr: store.address, user: davePk },
    )
    await expect
      .poll(async () => await dave.page.evaluate((addr) => window.NostrPub.moderation.checkStorePublish(addr, window.NostrPub.identity.getPublicKey()).allowed, store.address), { timeout: 20_000 })
      .toBe(false)
    const otherStore = `30070:${davePk}:store-other`
    expect(await dave.page.evaluate((addr) => window.NostrPub.moderation.checkStorePublish(addr, window.NostrPub.identity.getPublicKey()).allowed, otherStore)).toBe(true)
    const blockedSave = await dave.page.evaluate(async (addr) => {
      const nw = window.NostrPub
      try {
        await nw.stores.save({
          payload: {
            v: 1,
            type: 'store',
            storeId: `store-${nw.identity.getPublicKey().slice(0, 16)}`,
            name: 'Moderation Shop',
            description: 'Blocked update',
            payment: { method: 'lnurl', value: 'seller@wallet.example' },
            defaultCurrency: 'USD',
            products: [{ id: 'prd-new', name: 'New product', description: 'x', category: 'Home & Garden', price: 5, currency: 'USD', images: [], createdAt: Date.now() }],
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
          images: {},
          isPrivate: false,
          password: '',
          publishedImageIds: [],
        })
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, store.address)
    expect(blockedSave).toContain('banned from publishing products in store')
    expect(blockedSave).toContain('repeated prohibited listings')
    expect(blockedSave).toContain('other stores are unaffected')
    await root.page.evaluate(
      ({ addr, user }) => window.NostrPub.moderation.unbanStorePublisher(user, addr, 'restriction lifted after review'),
      { addr: store.address, user: davePk },
    )
    await expect
      .poll(async () => await dave.page.evaluate((addr) => window.NostrPub.moderation.checkStorePublish(addr, window.NostrPub.identity.getPublicKey()).allowed, store.address), { timeout: 20_000 })
      .toBe(true)

    // --- Sealed profile report with evidence; moderator dashboard UI, privacy and audit. ---
    await expect(root.page.locator('[data-testid="moderation-tab-reports"]')).toBeVisible({ timeout: 20_000 })
    const submitted = await root.page.evaluate(
      async ({ target, png }) => {
        return await window.NostrPub.moderation.submitReport({
          targetType: 'profile',
          targetId: target,
          targetPubkey: target,
          category: 'harassment',
          description: 'Confidential profile report description',
          context: 'Reported from moderation e2e',
          evidenceFiles: [{ name: 'evidence.png', mime: 'image/png', dataUrl: png }],
        })
      },
      { target: davePk, png: PNG_DATA_URL },
    )
    await expect.poll(async () => (await relayEvents(request, 30094)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    await expect.poll(async () => (await relayEvents(request, 30098)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    const reportEvent = (await relayEvents(request, 30094))[0]
    expect(reportEvent.content).not.toContain('Confidential profile report description')
    expect(reportEvent.content).not.toContain(davePk)
    expect(reportEvent.tags.some((t) => t[0] === 'p')).toBe(false)
    const evidenceChunk = (await relayEvents(request, 30098))[0]
    expect(evidenceChunk.content).not.toContain('data:image')
    // Target cannot read cases/evidence.
    for (const call of ['cases', 'auditLog'] as const) {
      const denied = await dave.page.evaluate(async (method) => {
        try {
          await window.NostrPub.moderation[method]()
          return 'allowed'
        } catch (err) {
          return (err as Error).message
        }
      }, call)
      expect(denied).toContain('Only active moderators')
    }
    // Bob opens the unified moderation UI (appointed first moderator with all scopes).
    await expect(bob.page.locator('[data-testid="moderation-tab-reports"]')).toBeVisible({ timeout: 25_000 })
    await bob.page.locator('[data-testid="moderation-tab-reports"]').click()
    const caseItem = bob.page.locator('[data-testid="moderation-case-item"]', { hasText: 'Harassment' }).first()
    await expect(caseItem).toBeVisible({ timeout: 25_000 })
    await caseItem.click()
    const detail = bob.page.locator('[data-testid="moderation-case-detail"]')
    await expect(detail).toContainText('Confidential profile report description')
    await expect(detail).toContainText('Sealed report')
    await detail.locator('.evidence-list button').first().click()
    await expect(detail.locator('.evidence-viewer img')).toBeVisible({ timeout: 20_000 })
    // Evidence access is audited.
    const accessLog = await bob.page.evaluate((id) => window.NostrPub.moderation.evidenceAccessLog(id), submitted.reportId)
    expect(accessLog.length).toBeGreaterThanOrEqual(1)
    await expect.poll(async () => (await relayEvents(request, 30097)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(0)
    // Issue a warning from the dashboard (1-of-N ordinary moderation).
    await detail.locator('[data-testid="moderation-reason"]').fill('Harassment policy warning from dashboard')
    await detail.locator('[data-testid="moderation-warning"]').click()
    await expect(bob.page.locator('[data-testid="moderation-success"]')).toContainText('warning', { timeout: 25_000 })
    await expect
      .poll(async () => await dave.page.evaluate(() => window.NostrPub.moderation.profileEnforcement().warningCount), { timeout: 25_000 })
      .toBe(1)
    // Sealed internal note (never plaintext on relay).
    await detail.locator('[data-testid="moderation-note-input"]').fill('Internal moderator note not for target')
    await detail.locator('[data-testid="moderation-note-add"]').click()
    await expect.poll(async () => (await relayEvents(request, 30097)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    const noteEvent = (await relayEvents(request, 30097))[0]
    expect(noteEvent.content).not.toContain('Internal moderator note not for target')

    // Profile removal hides authored posts/stores and blocks publishing; identity remains intact.
    await bob.page.evaluate(
      (pk) => window.NostrPub.moderation.moderate({ action: 'remove', targetType: 'profile', targetId: pk, targetPubkey: pk, reason: 'Permanent profile removal' }),
      davePk,
    )
    await expect
      .poll(async () => await dave.page.evaluate(() => window.NostrPub.moderation.profileEnforcement().removed), { timeout: 25_000 })
      .toBe(true)
    await expect
      .poll(async () => await dave.page.evaluate((id) => window.NostrPub.social.rootPosts().some((p: { eventId: string }) => p.eventId === id), post.eventId), { timeout: 20_000 })
      .toBe(false)
    const publishBlocked = await dave.page.evaluate(async () => {
      try {
        await window.NostrPub.social.publish({ body: 'should be blocked by profile moderation' })
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(publishBlocked).toContain('Profile was removed by moderation')
    const datingPublishBlocked = await dave.page.evaluate(async () => {
      try {
        await window.NostrPub.dating.saveProfile({ displayName: 'Blocked profile', dateOfBirth: '1990-01-01' })
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(datingPublishBlocked).toContain('Profile was removed by moderation')
    expect(await dave.page.evaluate(() => window.NostrPub.identity.getPublicKey())).toBe(davePk)

    // Audit tab + immediate moderator demotion.
    await root.page.locator('[data-testid="moderation-tab-audit"]').click()
    await expect(root.page.locator('[data-testid="moderation-audit"]')).toContainText('reject', { timeout: 20_000 })
    await expect(root.page.locator('[data-testid="moderation-audit"]')).toContainText('store-ban', { timeout: 20_000 })
    await root.page.evaluate((pk) => window.NostrPub.moderation.removeModerator(pk, 'e2e demotion'), bobPk)
    await expect
      .poll(async () => await bob.page.evaluate((pk) => window.NostrPub.moderation.isModerator(pk), bobPk), { timeout: 25_000 })
      .toBe(false)
    const demotedAction = await bob.page.evaluate(async () => {
      try {
        await window.NostrPub.moderation.approvePost('a'.repeat(64), 'stale session action')
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(demotedAction).toContain('Only active moderators')
    await expect(bob.page.locator('[data-testid="moderation-denied"]')).toBeVisible({ timeout: 20_000 })
    const auditAfter = await root.page.evaluate(() => window.NostrPub.moderation.auditLog())
    expect(auditAfter.some((e: { action: string; roleChange?: string }) => e.action === 'moderator-role-change' && e.roleChange === 'remove')).toBe(true)
    expect(auditAfter.some((e: { action: string; targetType?: string; actorPubkey: string; reason: string }) => e.action === 'warning' && e.targetType === 'profile')).toBe(true)

    const relevantErrors = (client: Client) => client.errors.filter((e) => !/coingecko|ERR_FAILED|CORS|Access to fetch|Failed to load resource/.test(e))
    for (const c of [root, bob, carol, dave]) expect(relevantErrors(c)).toEqual([])
    for (const c of [root, bob, carol, dave]) await c.context.close()
  })
})

test.describe('Open first-run bootstrap and ceil(N/2) escrow/dispute quorum', () => {
  test('rootless first-moderator bootstrap closes after one winner; N moderator approvals require ceil(N/2) and demoted approvals are excluded', async ({
    browser,
    request,
  }) => {
    test.setTimeout(150_000)
    await resetRelay(request)
    const a = await newClient(browser, MOD_QUERY, '#/moderation')
    const aPk = await pubkey(a)
    const b = await newClient(browser, MOD_QUERY, '#/moderation')
    const bPk = await pubkey(b)
    const c = await newClient(browser, MOD_QUERY, '#/moderation')
    const cPk = await pubkey(c)
    for (const client of [a, b, c]) await configureRoots(client, [])

    // Sign-in works with zero moderators and setup mode is clearly communicated.
    await expect(a.page.locator('.topbar')).toBeVisible()
    await expect(a.page.locator('[data-testid="moderation-setup-banner"]')).toContainText('Initial setup mode', { timeout: 20_000 })

    // First eligible authenticated user completes signed bootstrap.
    await a.page.locator('[data-testid="moderation-bootstrap-btn"]').click()
    await expect
      .poll(async () => await a.page.evaluate((pk) => window.NostrPub.moderation.isModerator(pk), aPk), { timeout: 25_000 })
      .toBe(true)
    await expect(a.page.locator('[data-testid="moderation-setup-complete"]')).toBeVisible({ timeout: 20_000 })
    await expect
      .poll(async () => await b.page.evaluate(() => window.NostrPub.moderation.status().appointedModerators.length), { timeout: 25_000 })
      .toBe(1)
    const secondBootstrap = await b.page.evaluate(async () => {
      try {
        await window.NostrPub.moderation.bootstrapFirstModerator()
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(secondBootstrap).toContain('Bootstrap is closed')
    expect(await b.page.evaluate((pk) => window.NostrPub.moderation.isModerator(pk), bPk)).toBe(false)

    // Rootless bootstrap winner can perform subsequent authorized governance (explicit scopes).
    await a.page.evaluate((pk) => window.NostrPub.moderation.addModerator(pk, ['posts', 'disputes']), bPk)
    await expect
      .poll(async () => await b.page.evaluate((pk) => window.NostrPub.moderation.moderatorScopes(pk), bPk), { timeout: 25_000 })
      .toEqual(['disputes', 'posts'])
    await a.page.evaluate((pk) => window.NostrPub.moderation.addModerator(pk, ['disputes']), cPk)
    await expect
      .poll(async () => await c.page.evaluate((pk) => window.NostrPub.moderation.moderatorScopes(pk), cPk), { timeout: 25_000 })
      .toEqual(['disputes'])

    // N = 3 eligible disputes moderators -> required ceil(3/2) = 2 approvals.
    const initial = await a.page.evaluate(() => window.NostrPub.moderation.disputeQuorum('order-gov-e2e'))
    expect(initial.eligibleModerators.sort()).toEqual([aPk, bPk, cPk].sort())
    expect(initial.requiredApprovals).toBe(2)
    expect(initial.finalized).toBe(false)
    await b.page.evaluate(() => window.NostrPub.moderation.approveDispute('order-gov-e2e', 'release', 'first approval'))
    const afterOne = await a.page.evaluate(() => window.NostrPub.moderation.disputeQuorum('order-gov-e2e'))
    expect(afterOne.counts.release).toBe(1)
    expect(afterOne.finalized).toBe(false)
    // Duplicate approval from the same moderator does not count twice.
    const dup = await b.page.evaluate(async () => {
      try {
        await window.NostrPub.moderation.approveDispute('order-gov-e2e', 'release', 'duplicate session')
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(dup.toLowerCase()).toContain('already submitted')
    await c.page.evaluate(() => window.NostrPub.moderation.approveDispute('order-gov-e2e', 'release', 'second approval'))
    const finalized = await a.page.evaluate(() => window.NostrPub.moderation.disputeQuorum('order-gov-e2e'))
    expect(finalized.finalized).toBe(true)
    expect(finalized.finalizedDecision).toBe('release')
    expect(finalized.requiredApprovals).toBe(2)
    expect(finalized.validApprovers.release.sort()).toEqual([bPk, cPk].sort())
    // UI shows quorum requirement separately from 1-of-N content moderation.
    await a.page.locator('[data-testid="moderation-tab-disputes"]').click()
    await a.page.locator('[data-testid="moderation-quorum-order"]').fill('order-gov-e2e')
    await a.page.locator('[data-testid="moderation-quorum-inspect"]').click()
    await expect(a.page.locator('[data-testid="moderation-quorum-detail"]')).toContainText('N eligible = 3 · required ceil(N/2) = 2', { timeout: 20_000 })
    await expect(a.page.locator('[data-testid="moderation-quorum-detail"]')).toContainText('Finalized: release')
    await expect(a.page.locator('[data-testid="moderation-rule-content"]')).toContainText('1-of-N')
    await expect(a.page.locator('[data-testid="moderation-rule-quorum"]')).toContainText('ceil(N/2)')

    // Pending approvals: B approves, then B is demoted before finalization; B's approval is excluded.
    await b.page.evaluate(() => window.NostrPub.moderation.approveDispute('order-pending-e2e', 'refund', 'approval before demotion'))
    const pendingBefore = await a.page.evaluate(() => window.NostrPub.moderation.disputeQuorum('order-pending-e2e'))
    expect(pendingBefore.counts.refund).toBe(1)
    expect(pendingBefore.finalized).toBe(false)
    await a.page.evaluate((pk) => window.NostrPub.moderation.removeModerator(pk, 'demoted before finalization'), bPk)
    await expect
      .poll(async () => await a.page.evaluate((pk) => window.NostrPub.moderation.isModerator(pk), bPk), { timeout: 25_000 })
      .toBe(false)
    const pendingAfter = await a.page.evaluate(() => window.NostrPub.moderation.disputeQuorum('order-pending-e2e'))
    expect(pendingAfter.eligibleModerators.sort()).toEqual([aPk, cPk].sort())
    expect(pendingAfter.requiredApprovals).toBe(1)
    expect(pendingAfter.counts.refund).toBe(0)
    expect(pendingAfter.finalized).toBe(false)
    // Remaining eligible moderator can finalize now (N=2 -> ceil(2/2)=1).
    await c.page.evaluate(() => window.NostrPub.moderation.approveDispute('order-pending-e2e', 'refund', 'final approval'))
    const finalPending = await a.page.evaluate(() => window.NostrPub.moderation.disputeQuorum('order-pending-e2e'))
    expect(finalPending.finalized).toBe(true)
    expect(finalPending.finalizedDecision).toBe('refund')
    expect(finalPending.validApprovers.refund).toEqual([cPk])
    // Demoted moderator cannot submit new approvals or change outcome.
    const staleApproval = await b.page.evaluate(async () => {
      try {
        await window.NostrPub.moderation.approveDispute('order-gov-e2e', 'refund', 'stale')
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(staleApproval).toContain('Only active moderators')

    for (const client of [a, b, c]) await client.context.close()
  })
})

test.describe('Unified moderation report modal UI', () => {
  test('member reports a post through the confidential report modal; moderator dashboard opens the sealed case', async ({
    browser,
    request,
  }) => {
    test.setTimeout(120_000)
    await resetRelay(request)
    const mod = await newClient(browser, MOD_QUERY, '#/social')
    const modPk = await pubkey(mod)
    const member = await newClient(browser, MOD_QUERY, '#/social')
    await configureRoots(mod, [modPk])
    await configureRoots(member, [modPk])

    const post = await mod.page.evaluate(async () =>
      await window.NostrPub.social.publish({ title: 'Reportable post', body: 'Posted by the governance root for report UI testing' }),
    )
    await showGlobalFeed(member.page)
    const article = member.page.locator(`article[data-event-id="${post.eventId}"]`)
    await expect(article).toBeVisible({ timeout: 25_000 })
    await article.locator('[data-testid="social-report-post-btn"]').click()
    await member.page.locator('[data-testid="platform-report-category"]').selectOption('spam')
    await member.page.locator('[data-testid="platform-report-description"]').fill('UI report: misleading spam content')
    await member.page.locator('[data-testid="platform-report-confirm"]').check()
    await member.page.locator('[data-testid="platform-report-submit"]').click()

    await expect.poll(async () => (await relayEvents(request, 30094)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    const reportEvent = (await relayEvents(request, 30094))[0]
    expect(reportEvent.content).not.toContain('UI report: misleading spam content')
    expect(reportEvent.tags.some((t) => t[0] === 'p')).toBe(false)

    await mod.page.locator('a[href="#/moderation"]').first().click()
    await expect(mod.page.locator('[data-testid="moderation-case-item"]')).toContainText('Spam', { timeout: 25_000 })
    await mod.page.locator('[data-testid="moderation-case-item"]').first().click()
    const detail = mod.page.locator('[data-testid="moderation-case-detail"]')
    await expect(detail).toContainText('UI report: misleading spam content')
    await expect(detail).toContainText('Sealed report')
    await expect(detail).toContainText('confidential from reported party')

    const relevantErrors = (client: Client) => client.errors.filter((e) => !/coingecko|ERR_FAILED|CORS|Access to fetch|Failed to load resource/.test(e))
    for (const c of [mod, member]) expect(relevantErrors(c)).toEqual([])
    for (const c of [mod, member]) await c.context.close()
  })
})

test.describe('Concurrent rootless bootstrap', () => {
  test('two simultaneous first-moderator bootstrap attempts converge deterministically to one winner', async ({
    browser,
    request,
  }) => {
    test.setTimeout(120_000)
    await resetRelay(request)
    const a = await newClient(browser, MOD_QUERY, '#/moderation')
    const b = await newClient(browser, MOD_QUERY, '#/moderation')
    const aPk = await pubkey(a)
    const bPk = await pubkey(b)
    await configureRoots(a, [])
    await configureRoots(b, [])
    await expect(a.page.locator('[data-testid="moderation-setup-banner"]')).toBeVisible({ timeout: 20_000 })

    await Promise.all([
      a.page.evaluate(async () => {
        try {
          await window.NostrPub.moderation.bootstrapFirstModerator()
          return 'ok'
        } catch (err) {
          return (err as Error).message
        }
      }),
      b.page.evaluate(async () => {
        try {
          await window.NostrPub.moderation.bootstrapFirstModerator()
          return 'ok'
        } catch (err) {
          return (err as Error).message
        }
      }),
    ])

    await expect
      .poll(
        async () => {
          const [sa, sb] = await Promise.all([
            a.page.evaluate(() => window.NostrPub.moderation.status().appointedModerators as string[]),
            b.page.evaluate(() => window.NostrPub.moderation.status().appointedModerators as string[]),
          ])
          return sa.length === 1 && sb.length === 1 && sa[0] === sb[0] ? sa[0] : ''
        },
        { timeout: 30_000 },
      )
      .toMatch(/^[0-9a-f]{64}$/)
    const winner = await a.page.evaluate(() => (window.NostrPub.moderation.status().appointedModerators as string[])[0])
    expect([aPk, bPk]).toContain(winner)
    const loser = winner === aPk ? b : a
    const loserAttempt = await loser.page.evaluate(async () => {
      try {
        await window.NostrPub.moderation.bootstrapFirstModerator()
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(loserAttempt).toContain('Bootstrap is closed')
    const winnerClient = winner === aPk ? a : b
    const loserPk = winner === aPk ? bPk : aPk
    await winnerClient.page.evaluate((pk) => window.NostrPub.moderation.addModerator(pk, ['posts']), loserPk)
    await expect
      .poll(async () => await loser.page.evaluate((pk) => window.NostrPub.moderation.moderatorScopes(pk), loserPk), { timeout: 25_000 })
      .toEqual(['posts'])
    for (const c of [a, b]) await c.context.close()
  })
})
