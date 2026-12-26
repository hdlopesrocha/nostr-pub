import { expect, test, type APIRequestContext } from '@playwright/test'
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, type Event, type EventTemplate } from 'nostr-tools'
import WebSocket from 'ws'
import { FAST, newClient, relayEvents, resetRelay, type Client } from './helpers'

const RELAY_WS = 'ws://127.0.0.1:7777'

async function publishToRelay(event: Event): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(RELAY_WS)
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error('Timed out publishing event'))
    }, 8000)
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

async function pubkey(client: Client): Promise<string> {
  return await client.page.evaluate(() => window.NostrPub.identity.getPublicKey())
}

async function notificationsRaw(client: Client): Promise<string> {
  return await client.page.evaluate(() => localStorage.getItem('nw.v1.notifications.v1') ?? '')
}

async function kind4CountFrom(request: APIRequestContext, author: string): Promise<number> {
  return (await relayEvents(request, 4)).filter((ev) => ev.pubkey === author).length
}

test.describe('Privacy-first Dating and mutual matching', () => {
  test('users without Dating profiles can Love and match; unilateral Loves stay undiscoverable; lifecycle is private', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000)
    await resetRelay(request)

    // No Dating profiles and no kind-0 metadata: missing normal profile fields must not prevent participation.
    const alice = await newClient(browser, FAST, '#/social')
    const alicePk = await pubkey(alice)
    const bob = await newClient(browser, FAST, '#/social')
    const bobPk = await pubkey(bob)
    const carol = await newClient(browser, FAST, '#/social')
    const carolPk = await pubkey(carol)
    const aliceNpub = nip19.npubEncode(alicePk)
    const bobNpub = nip19.npubEncode(bobPk)
    const carolNpub = nip19.npubEncode(carolPk)

    // Ordinary public profile with no Dating profile: Love is available, no empty Dating section or warning.
    await alice.page.evaluate((npub) => {
      location.hash = `#/profile/${npub}`
    }, bobNpub)
    const bobProfileForAlice = alice.page.locator('[data-testid="public-profile-page"]')
    await expect(bobProfileForAlice).toHaveAttribute('data-profile-pubkey', bobPk)
    await expect(bobProfileForAlice.locator('[data-testid="profile-love-btn"]')).toBeEnabled({ timeout: 20_000 })
    await expect(bobProfileForAlice.locator('[data-testid="profile-dating-section"]')).toHaveCount(0)
    await expect(bobProfileForAlice).not.toContainText('Create your Dating profile')

    // --- Scenario A: Alice Loves Bob; Bob does not Love Alice yet ---
    const kind4BeforeAliceLove = await kind4CountFrom(request, alicePk)
    await bobProfileForAlice.locator('[data-testid="profile-love-btn"]').click()
    await expect(bobProfileForAlice.locator('[data-testid="profile-love-state"]')).toHaveText(/Loved/)
    await expect.poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length), { timeout: 20_000 }).toBe(1)

    // Bob must not discover Alice's Love through API, UI, notifications or relay data.
    await bob.page.waitForTimeout(900)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.incomingLikes().length)).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length)).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLovesCount())).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(0)
    expect(await bob.page.evaluate((pk) => window.NostrPub.dating.loveState(pk).loved, alicePk)).toBe(false)
    expect(await notificationsRaw(bob)).not.toMatch(/liked you|incoming like|Love withdrawn|Alice/i)
    await bob.page.evaluate(() => {
      location.hash = '#/dating'
    })
    await expect(bob.page.locator('.dating-view')).toBeVisible()
    await expect(bob.page.locator('[data-testid="dating-tab-likes"]')).toHaveCount(0)
    await expect(bob.page.locator('.dating-view')).not.toContainText('Received Loves')
    await expect(bob.page.locator('.dating-view')).not.toContainText('incoming like')

    // No public event/legacy kind-4 letter reveals the unilateral Love; only anonymous gift wraps.
    expect(await kind4CountFrom(request, alicePk)).toBe(kind4BeforeAliceLove)
    expect((await relayEvents(request, 30090)).length).toBe(0)
    const allEventsAfterLove = await relayEvents(request)
    expect(
      allEventsAfterLove.some((ev) => ev.pubkey === alicePk && ev.tags.some((t) => t[0] === 'p' && t[1] === bobPk)),
    ).toBe(false)
    expect(JSON.stringify(await relayEvents(request, 30091))).not.toContain('dating-private-state')
    const requestWraps = (await relayEvents(request, 1059)).filter((ev) => ev.tags.some((t) => t[0] === 'p' && t[1] === bobPk))
    expect(requestWraps.length).toBeGreaterThanOrEqual(1)
    for (const wrap of requestWraps) {
      expect(wrap.pubkey).not.toBe(alicePk)
      expect(wrap.content).not.toContain('dating-psi')
      expect(wrap.content).not.toContain('blinded')
      expect(wrap.content).not.toContain('replyPubkey')
      expect(wrap.content).not.toContain(alicePk)
    }

    // A replayed/injected legacy kind-4 like letter is rejected and reveals nothing.
    const aliceSk = (nip19.decode(await alice.page.evaluate(() => window.NostrPub.identity.exportNsec())) as { data: Uint8Array }).data
    const convKey = nip44.getConversationKey(aliceSk, bobPk)
    await publishToRelay(
      signed(aliceSk, {
        kind: 4,
        created_at: Math.floor(Date.now() / 1000) + 1,
        tags: [
          ['p', bobPk],
          ['t', 'nostr-pub'],
          ['t', 'nostr-dm'],
          ['client', 'nostr-webrtc-vue/1.0.0'],
        ],
        content: nip44.encrypt(
          JSON.stringify({
            v: 1,
            type: 'dating-envelope',
            kind: 'like',
            likeId: 'dlike_legacy_forged',
            fromPubkey: alicePk,
            toPubkey: bobPk,
            createdAt: Date.now(),
            profileUpdatedAt: Date.now(),
          }),
          convKey,
        ),
      }),
    )
    await bob.page.waitForTimeout(700)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length)).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(0)

    // --- Scenario B: Bob independently Loves Alice -> mutual match revealed only to both ---
    await bob.page.evaluate((npub) => {
      location.hash = `#/profile/${npub}`
    }, aliceNpub)
    const aliceProfileForBob = bob.page.locator('[data-testid="public-profile-page"]')
    await expect(aliceProfileForBob).toHaveAttribute('data-profile-pubkey', alicePk)
    await expect(aliceProfileForBob.locator('[data-testid="profile-love-btn"]')).toBeEnabled({ timeout: 20_000 })
    await aliceProfileForBob.locator('[data-testid="profile-love-btn"]').click()
    await expect.poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.matches().length), { timeout: 30_000 }).toBe(1)
    await expect.poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.matches().length), { timeout: 30_000 }).toBe(1)
    const aliceMatch = (await alice.page.evaluate(() => window.NostrPub.dating.matches()))[0]
    const bobMatch = (await bob.page.evaluate(() => window.NostrPub.dating.matches()))[0]
    expect(aliceMatch.match.matchId).toBe(bobMatch.match.matchId)
    const matchId = aliceMatch.match.matchId
    expect(await carol.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(0)
    expect(await carol.page.evaluate((id) => window.NostrPub.dating.match(id), matchId)).toBeNull()
    expect(await notificationsRaw(alice)).toContain('New mutual match')
    expect(await notificationsRaw(bob)).toContain('New mutual match')
    expect(await notificationsRaw(alice)).not.toMatch(/liked you|Love withdrawn/i)
    expect(await notificationsRaw(bob)).not.toMatch(/liked you|Love withdrawn/i)
    // No public match/status event is emitted.
    const relayAfterMatch = await relayEvents(request)
    expect(relayAfterMatch.some((ev) => ev.content.includes(matchId))).toBe(false)
    expect((await relayEvents(request, 30090)).length).toBe(0)

    // Messaging works without any optional Dating profile.
    await alice.page.evaluate((id) => window.NostrPub.dating.sendMessage(id, 'hello with only a normal Nostr identity'), matchId)
    await expect
      .poll(
        async () =>
          await bob.page.evaluate(
            (id) =>
              window.NostrPub.dating
                .messages(id)
                .some((m: { text: string }) => m.text === 'hello with only a normal Nostr identity'),
            matchId,
          ),
        { timeout: 20_000 },
      )
      .toBe(true)

    // Optional Dating information can be added, disabled/deleted without affecting normal profile or matches.
    await bob.page.evaluate(async () => {
      await window.NostrPub.dating.saveProfile({
        displayName: 'Bob Optional',
        dateOfBirth: '1988-05-05',
        bio: 'Optional extra info only',
        visibility: 'discoverable',
      })
    })
    await expect.poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.profile()?.displayName ?? ''), { timeout: 25_000 }).toBe('Bob Optional')
    await bob.page.evaluate(() => window.NostrPub.dating.setVisibility('inactive'))
    await expect.poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.profile()?.visibility ?? ''), { timeout: 20_000 }).toBe('inactive')
    await bob.page.evaluate(() => window.NostrPub.dating.deleteProfile())
    await expect.poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.profile()), { timeout: 20_000 }).toBeNull()
    expect(await bob.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(1)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length)).toBe(1)
    // Normal Nostr profile lookup still works (fallback/identity remains intact).
    expect(await bob.page.evaluate(() => window.NostrPub.profile.displayName(window.NostrPub.identity.getPublicKey()))).toBeTruthy()

    // Scenario C1: Alice Loves Carol unilaterally, then withdraws; Carol learns nothing and no withdrawal is sent.
    const carolNotifBefore = await notificationsRaw(carol)
    await alice.page.evaluate((pk) => window.NostrPub.dating.like(pk), carolPk)
    await expect.poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length), { timeout: 20_000 }).toBe(2)
    await carol.page.waitForTimeout(800)
    expect(await carol.page.evaluate(() => window.NostrPub.dating.receivedLoves().length)).toBe(0)
    expect(await carol.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(0)
    expect(await carol.page.evaluate((pk) => window.NostrPub.dating.loveState(pk).loved, alicePk)).toBe(false)
    expect(await notificationsRaw(carol)).not.toMatch(/liked you|incoming like|Love withdrawn/i)
    const kind4BeforeUnilateralWithdraw = await kind4CountFrom(request, alicePk)
    await alice.page.evaluate((pk) => window.NostrPub.dating.unlike(pk), carolPk)
    await expect.poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length), { timeout: 20_000 }).toBe(1)
    await carol.page.waitForTimeout(400)
    expect(await kind4CountFrom(request, alicePk)).toBe(kind4BeforeUnilateralWithdraw)
    expect(await notificationsRaw(carol)).toBe(carolNotifBefore)
    expect(await carol.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(0)

    // Scenario C2: withdrawing Love from an active match ends the match consistently on both sides.
    await alice.page.evaluate((pk) => window.NostrPub.dating.unlike(pk), bobPk)
    await expect.poll(async () => await alice.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.status, matchId), { timeout: 20_000 }).toBe('unmatched')
    await expect.poll(async () => await bob.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.status, matchId), { timeout: 20_000 }).toBe('unmatched')
    expect(await notificationsRaw(bob)).not.toMatch(/Love withdrawn|loved you|incoming like/i)
    const sendAfterWithdraw = await bob.page.evaluate(async (id) => {
      try {
        await window.NostrPub.dating.sendMessage(id, 'should not send')
        return 'sent'
      } catch (err) {
        return (err as Error).message
      }
    }, matchId)
    expect(sendAfterWithdraw).toContain('no longer active')

    // Blocking prevents future matching/communication and never reveals a previous unilateral Love.
    await bob.page.evaluate((pk) => window.NostrPub.dating.block(pk), alicePk)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.status().blocked)).toContain(alicePk)
    const blockedLikeMsg = await bob.page.evaluate(async (pk) => {
      try {
        await window.NostrPub.dating.like(pk)
        return 'ok'
      } catch (err) {
        return (err as Error).message
      }
    }, alicePk)
    expect(blockedLikeMsg).toContain('Unblock')
    await bob.page.evaluate((pk) => window.NostrPub.dating.unblock(pk), alicePk)
    expect(await notificationsRaw(carol)).not.toMatch(/liked you|Love withdrawn/i)

    const relevantErrors = (client: Client) => client.errors.filter((e) => !/coingecko|ERR_FAILED|CORS|Access to fetch/.test(e))
    expect(relevantErrors(alice)).toEqual([])
    expect(relevantErrors(bob)).toEqual([])
    expect(relevantErrors(carol)).toEqual([])
    for (const client of [alice, bob, carol]) await client.context.close()
  })
})
