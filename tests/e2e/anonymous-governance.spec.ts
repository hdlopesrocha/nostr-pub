import { expect, test } from '@playwright/test'
import { FAST, newClient, relayEvents, resetRelay } from './helpers'

const MOD_QUERY = `${FAST}&datingReportCooldownMs=0`
const GOV_KIND = 1077

async function pubkey(client: { page: import('@playwright/test').Page }): Promise<string> {
  return await client.page.evaluate(() => window.NostrPub.identity.getPublicKey())
}

test.describe('Anonymous moderator governance (private consensus, no election)', () => {
  test('rootless bootstrap, private majority admission, automatic removal, revocation and no public roster metadata', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const a = await newClient(browser, MOD_QUERY, '#/moderation')
    const b = await newClient(browser, MOD_QUERY, '#/moderation')
    const aPk = await pubkey(a)
    const bPk = await pubkey(b)
    await a.page.evaluate(() => window.NostrPub.moderation.configureGovernanceRoots([]))
    await b.page.evaluate(() => window.NostrPub.moderation.configureGovernanceRoots([]))

    // First claimant open bootstrap (trust-on-first-use, documented limitation).
    await a.page.evaluate(async () => await window.NostrPub.governance.bootstrap())
    await expect
      .poll(async () => await a.page.evaluate(() => window.NostrPub.governance.isModerator()), { timeout: 30_000 })
      .toBe(true)
    expect(await b.page.evaluate(() => window.NostrPub.governance.status().isModerator)).toBe(false)
    expect(await b.page.evaluate(() => window.NostrPub.governance.status().activeModeratorCount)).toBeUndefined()

    // Candidate B creates an activation token proving nsec control (bound to B npub).
    const bToken = await b.page.evaluate(() => window.NostrPub.governance.createActivationToken())
    expect(bToken.npubHex).toBe(bPk)

    // A proposes admission of B privately. N=1 -> threshold 1, automatic activation.
    const admit = await a.page.evaluate(
      async ({ pk, token }) => await window.NostrPub.governance.proposeAdmission(pk, token),
      { pk: bPk, token: bToken },
    )
    expect(admit.decisionId).toMatch(/^[0-9a-f]{64}$/)
    await expect
      .poll(async () => await b.page.evaluate(() => window.NostrPub.governance.isModerator()), { timeout: 45_000 })
      .toBe(true)
    // Newly admitted member receives no historical decisions/targets.
    expect(await b.page.evaluate(() => window.NostrPub.governance.outcomes())).toEqual([])
    expect(await b.page.evaluate(() => window.NostrPub.governance.pendingDecisions())).toEqual([])
    // Roster introspection is refused.
    const rosterError = await b.page.evaluate(() => {
      try {
        window.NostrPub.governance.roster()
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(rosterError).toMatch(/private|not exposed/i)

    // Discreet moderator-only governance UI exists; no legacy public roster list.
    await expect(b.page.locator('[data-testid="moderation-tab-governance"]')).toBeVisible({ timeout: 30_000 })
    await b.page.locator('[data-testid="moderation-tab-governance"]').click()
    await expect(b.page.locator('[data-testid="private-governance-panel"]')).toContainText('Private moderator governance')
    await expect(b.page.locator('[data-testid="private-governance-panel"]')).toContainText('Strict majority')
    await expect(b.page.locator('[data-testid="moderation-governance"]')).not.toContainText(aPk)
    await expect(b.page.locator('[data-testid="moderation-governance"]')).not.toContainText(bPk)

    // B proposes removal of A. With 2 active moderators, eligible N=1 (A excluded) -> threshold 1.
    await b.page.evaluate(async (pk) => await window.NostrPub.governance.proposeRemoval(pk), aPk)
    await expect
      .poll(async () => await a.page.evaluate(() => window.NostrPub.governance.isModerator()), { timeout: 45_000 })
      .toBe(false)
    await expect
      .poll(async () => await a.page.evaluate(() => window.NostrPub.governance.isRevoked()), { timeout: 20_000 })
      .toBe(true)
    const revokedAction = await a.page.evaluate(async () => {
      try {
        await window.NostrPub.governance.proposeRemoval(window.NostrPub.identity.getPublicKey())
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(revokedAction).toMatch(/Only active anonymous moderators|revoked/)
    // Remaining moderator remains active and can see the removal outcome locally (no voter identities).
    expect(await b.page.evaluate(() => window.NostrPub.governance.isModerator())).toBe(true)
    const outcomes = await b.page.evaluate(() => window.NostrPub.governance.outcomes())
    expect(outcomes.some((o: { action: string; outcome: string }) => o.action === 'remove' && o.outcome === 'approved')).toBe(true)

    // Relay privacy: no later kind-1077 envelope exposes npubs, choices, actions, nullifiers or proofs.
    const events = await relayEvents(request, GOV_KIND)
    expect(events.length).toBeGreaterThanOrEqual(3)
    // The open-rootless genesis reveals only the first claimant's activation record; subsequent events are opaque.
    const nonGenesis = events.filter((event) => !event.content.includes('"type":"gov-genesis"'))
    expect(nonGenesis.length).toBeGreaterThanOrEqual(2)
    for (const event of nonGenesis) {
      expect(event.content).not.toContain(aPk)
      expect(event.content).not.toContain(bPk)
      expect(event.content).not.toContain('"approve"')
      expect(event.content).not.toContain('"reject"')
      expect(event.content).not.toContain('"admit"')
      expect(event.content).not.toContain('"remove"')
      expect(event.content).not.toContain('"nullifier"')
      expect(event.content).not.toContain('"points"')
      expect(event.tags.some((t) => t[0] === 'p' || t[0] === 'e' || t[0] === 'd')).toBe(false)
      expect(event.pubkey).not.toBe(aPk)
      expect(event.pubkey).not.toBe(bPk)
    }
    // No legacy public governance snapshot (kind 30095) was emitted by the private flow.
    expect(await relayEvents(request, 30095)).toEqual([])

    const relevantErrors = (client: typeof a) =>
      client.errors.filter((e) => !/coingecko|ERR_FAILED|CORS|Access to fetch|Failed to load resource|net::ERR/.test(e))
    for (const client of [a, b]) expect(relevantErrors(client)).toEqual([])
    for (const client of [a, b]) await client.context.close()
  })
})
