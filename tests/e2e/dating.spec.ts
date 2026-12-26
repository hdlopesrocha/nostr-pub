import { expect, test } from '@playwright/test'
import { deflateSync } from 'node:zlib'
import { FAST, newClient, relayEvents, resetRelay, type Client } from './helpers'

const DATING_QUERY = `${FAST}&datingReportCooldownMs=0&datingRefreshMs=200`

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

function makePng(width = 64, height = 64, rgba: [number, number, number, number] = [212, 164, 95, 255]): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1)
    raw[row] = 0
    for (let x = 0; x < width; x++) {
      const off = row + 1 + x * 4
      raw[off] = rgba[0]
      raw[off + 1] = rgba[1]
      raw[off + 2] = rgba[2]
      raw[off + 3] = rgba[3]
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

async function configureRoots(client: Client, roots: string[]): Promise<void> {
  await client.page.evaluate((list) => {
    window.NostrPub.dating.configureGovernanceRoots(list)
  }, roots)
}

async function pubkey(client: Client): Promise<string> {
  return await client.page.evaluate(() => window.NostrPub.identity.getPublicKey())
}

async function saveProfile(
  client: Client,
  input: {
    displayName: string
    dateOfBirth: string
    bio?: string
    locationLabel?: string
    approxLocation?: { lat: number; lng: number } | null
    languages?: string[]
    interests?: string[]
    hobbies?: string[]
    lifestyle?: string[]
    visibility?: 'discoverable' | 'hidden' | 'matches' | 'unavailable' | 'inactive'
  },
): Promise<void> {
  await client.page.evaluate(async (profile) => {
    await window.NostrPub.dating.saveProfile(profile)
  }, input)
}

test.describe('Dating: profiles, encrypted discovery, likes/matches, E2E messaging and privacy', () => {
  test('UI profile + photo creation, discovery, mutual likes, encrypted messages/attachments/key rotation, unmatch, block and privacy checks', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const alice = await newClient(browser, DATING_QUERY, '#/dating')
    const alicePk = await pubkey(alice)
    await configureRoots(alice, [alicePk])
    const bob = await newClient(browser, DATING_QUERY, '#/dating')
    const bobPk = await pubkey(bob)
    await configureRoots(bob, [alicePk])
    const carol = await newClient(browser, DATING_QUERY, '#/dating')
    const carolPk = await pubkey(carol)
    await configureRoots(carol, [alicePk])

    // --- Alice creates her profile through the UI (18+ ZK proof generated locally) ---
    await expect(alice.page.locator('[data-testid="dating-profile-editor"]')).toBeVisible()
    await alice.page.locator('[data-testid="dating-display-name"]').fill('Alice')
    await alice.page.locator('[data-testid="dating-dob"]').fill('1990-04-02')
    await alice.page.locator('[data-testid="dating-bio"]').fill('Loves music, hiking and encrypted chats')
    await alice.page.locator('[data-testid="dating-location-label"]').fill('Berlin, Germany')
    await alice.page.locator('[data-testid="dating-languages"]').fill('English, German')
    await alice.page.locator('[data-testid="dating-interests"]').fill('music, hiking')
    await alice.page.locator('[data-testid="dating-profile-save"]').click()
    await expect
      .poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.profile()?.displayName), { timeout: 25_000 })
      .toBe('Alice')

    // Encrypted profile card + self-encrypted private state; plaintext fields never hit the relay.
    await expect.poll(async () => (await relayEvents(request, 30090)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    await expect.poll(async () => (await relayEvents(request, 30091)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    const profileEvent = (await relayEvents(request, 30090)).find((ev) => ev.pubkey === alicePk)
    expect(profileEvent).toBeTruthy()
    expect(profileEvent!.tags).toContainEqual(['d', alicePk])
    expect(profileEvent!.tags).toContainEqual(['t', 'nostr-pub'])
    expect(profileEvent!.content).not.toContain('Alice')
    expect(profileEvent!.content).not.toContain('Berlin')
    expect(profileEvent!.content).not.toContain('music')
    const privateEvent = (await relayEvents(request, 30091)).find((ev) => ev.pubkey === alicePk)
    expect(privateEvent).toBeTruthy()
    expect(privateEvent!.content).not.toContain('1990-04-02')
    expect(privateEvent!.content).not.toContain('Alice')
    expect(privateEvent!.content).not.toContain('music')

    // --- Alice uploads a photo through the UI; re-encoded/encrypted chunks published ---
    await alice.page.locator('[data-testid="dating-tab-profile"]').click()
    await expect(alice.page.locator('[data-testid="dating-photo-input"]')).toBeAttached()
    await alice.page.locator('[data-testid="dating-photo-input"]').setInputFiles({
      name: 'alice.png',
      mimeType: 'image/png',
      buffer: makePng(96, 96, [220, 170, 100, 255]),
    })
    await expect
      .poll(
        async () => await alice.page.evaluate(() => window.NostrPub.dating.profile()?.photos.length ?? 0),
        { timeout: 25_000 },
      )
      .toBe(1)
    await expect(alice.page.locator('[data-testid="dating-photo-item"]')).toHaveCount(1)
    await expect.poll(async () => (await relayEvents(request, 30092)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    const photoChunk = (await relayEvents(request, 30092))[0]
    expect(photoChunk.tags).toContainEqual(['t', 'nostr-dating-photo'])
    expect(photoChunk.content).not.toContain('data:image')
    expect(photoChunk.content).not.toContain('previewDataUrl')
    const alicePhoto = await alice.page.evaluate(() => window.NostrPub.dating.profile()?.photos[0])
    expect(alicePhoto?.visibility).toBe('matches')

    // --- Bob and Carol profiles via API; Carol starts hidden then becomes discoverable ---
    await saveProfile(bob, {
      displayName: 'Bob',
      dateOfBirth: '1988-05-05',
      bio: 'Loves music, hiking and chess',
      locationLabel: 'Berlin, Germany',
      approxLocation: { lat: 52.5, lng: 13.4 },
      languages: ['English'],
      interests: ['music', 'hiking'],
      hobbies: ['chess'],
      lifestyle: ['active'],
    })
    await saveProfile(carol, {
      displayName: 'Carol',
      dateOfBirth: '1995-02-02',
      bio: 'Carol hidden card',
      locationLabel: 'Lisbon, Portugal',
      visibility: 'hidden',
    })
    await expect
      .poll(async () => await bob.page.evaluate((pk) => window.NostrPub.dating.discover({ limit: 50 }).items.some((i: { card: { pubkey: string } }) => i.card.pubkey === pk), alicePk), { timeout: 25_000 })
      .toBe(true)
    expect(await alice.page.evaluate((pk) => window.NostrPub.dating.fetchCard(pk), carolPk)).toBeNull()
    expect(await alice.page.evaluate((pk) => window.NostrPub.dating.discover({ limit: 50 }).items.some((i: { card: { pubkey: string } }) => i.card.pubkey === pk), carolPk)).toBe(false)
    await carol.page.evaluate(async () => {
      await window.NostrPub.dating.setVisibility('discoverable')
    })
    await expect
      .poll(
        async () =>
          await alice.page.evaluate(async (pk) => {
            const card = await window.NostrPub.dating.fetchCard(pk)
            return card ? card.displayName : null
          }, carolPk),
        { timeout: 25_000 },
      )
      .toBe('Carol')

    // Bob's card is decryptable by Dating clients and his public photo key resolves via encrypted blob fetch.
    const bobCard = await alice.page.evaluate((pk) => window.NostrPub.dating.card(pk), bobPk)
    expect(bobCard.displayName).toBe('Bob')
    expect(bobCard.age).toBeGreaterThanOrEqual(18)
    expect(bobCard.ageProof.type).toBe('dating-age-zkp')
    expect(bobCard.ageProof.bitProofs).toHaveLength(16)
    expect(JSON.stringify(bobCard)).not.toContain('1988-05-05')
    const rawBobEvent = (await relayEvents(request, 30090)).find((ev) => ev.pubkey === bobPk)
    expect(rawBobEvent?.content).not.toContain('Bob')
    expect(rawBobEvent?.content).not.toContain('chess')

    // --- Alice discovers Bob in the UI, opens detail modal, then likes via UI ---
    await alice.page.locator('[data-testid="dating-tab-discover"]').click()
    const bobCardEl = alice.page.locator('[data-testid="dating-discover-card"]', { hasText: 'Bob' }).first()
    await expect(bobCardEl).toBeVisible({ timeout: 25_000 })
    await expect(bobCardEl).toContainText('Loves music')
    await bobCardEl.getByRole('button', { name: 'View' }).click()
    const detailModal = alice.page.locator('.modal')
    await expect(detailModal).toBeVisible()
    await expect(detailModal).toContainText('Loves music, hiking and chess')
    await expect(detailModal).toContainText('Shared-trait compatibility')
    await detailModal.getByRole('button', { name: 'Close dialog' }).click()
    await expect(alice.page.locator('.modal')).toHaveCount(0)

    await bobCardEl.locator('[data-testid="dating-like-btn"]').click()
    // Scenario A: a unilateral Love never reaches Bob — no incoming list, count, notification or match.
    await bob.page.waitForTimeout(900)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.incomingLikes().length)).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length)).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(0)
    expect(await bob.page.evaluate(() => localStorage.getItem('nw.v1.notifications.v1') ?? '')).not.toMatch(/liked you|incoming like|Love withdrawn/i)
    // Only anonymous NIP-59 gift wraps carry the OPRF query/response; no legacy kind-4 Love letter.
    let dms = await relayEvents(request, 4)
    expect(dms.filter((dm) => dm.pubkey === alicePk)).toHaveLength(0)
    const loveWraps = (await relayEvents(request, 1059)).filter((ev) => ev.tags.some((tag) => tag[0] === 'p' && tag[1] === bobPk))
    expect(loveWraps.length).toBeGreaterThanOrEqual(1)
    for (const wrap of loveWraps) {
      expect(wrap.content).not.toContain('dating-envelope')
      expect(wrap.content).not.toContain('Alice')
      expect(wrap.content).not.toContain('music')
      expect(wrap.pubkey).not.toBe(alicePk)
    }

    // --- Bob independently Loves Alice via OPRF private matching -> deterministic mutual match ---
    await bob.page.evaluate((pk) => window.NostrPub.dating.like(pk), alicePk)
    await expect
      .poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.matches().length), { timeout: 30_000 })
      .toBe(1)
    await expect
      .poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.matches().length), { timeout: 30_000 })
      .toBe(1)
    const bobMatch = (await bob.page.evaluate(() => window.NostrPub.dating.matches()))[0]
    const aliceMatch = (await alice.page.evaluate(() => window.NostrPub.dating.matches()))[0]
    expect(bobMatch.match.matchId).toBe(aliceMatch.match.matchId)
    expect(bobMatch.match.peerPubkey).toBe(alicePk)
    expect(aliceMatch.match.peerPubkey).toBe(bobPk)
    const matchId = bobMatch.match.matchId
    expect(matchId).toMatch(/^match_[0-9a-f]{48}$/)
    // Matches-only photos are shared in the matches card (Bob's peerCard should include Alice's photo key).
    await expect
      .poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.match(window.NostrPub.dating.matches()[0].match.matchId)?.peerCard?.displayName ?? ''), { timeout: 25_000 })
      .toBe('Alice')
    const alicePhotoFromBob = await bob.page.evaluate(async (ownerPk) => {
      const card = await window.NostrPub.dating.fetchCard(ownerPk)
      return card ? card.photos.length : -1
    }, alicePk)
    // Public discovery card intentionally excludes matches-only photos.
    expect(alicePhotoFromBob).toBe(0)
    const bobMatchPhotoUrl = await bob.page.evaluate(async (match) => {
      const view = window.NostrPub.dating.match(match.matchId)
      const photo = view?.peerCard?.photos?.[0]
      if (!photo) return ''
      return await window.NostrPub.dating.photoUrl(match.peerPubkey, photo.id, 'thumb')
    }, bobMatch.match)
    expect(bobMatchPhotoUrl).toMatch(/^data:image\//)

    // --- Alice sends an encrypted text message through the UI ---
    await alice.page.locator('[data-testid="dating-tab-messages"]').click()
    await expect(alice.page.locator('[data-testid="dating-chat-input"]')).toBeVisible({ timeout: 20_000 })
    await alice.page.locator('[data-testid="dating-chat-input"]').fill('Hello Bob — secret encrypted hello')
    await alice.page.locator('[data-testid="dating-chat-send"]').click()
    await expect(alice.page.locator('.chat-message', { hasText: 'secret encrypted hello' })).toBeVisible({ timeout: 20_000 })
    await expect
      .poll(
        async () =>
          await bob.page.evaluate(
            (id) => window.NostrPub.dating.messages(id).some((m: { text: string }) => m.text.includes('secret encrypted hello')),
            matchId,
          ),
        { timeout: 25_000 },
      )
      .toBe(true)
    await bob.page.locator('[data-testid="dating-tab-messages"]').click()
    await expect(bob.page.locator('.chat-message', { hasText: 'secret encrypted hello' })).toBeVisible({ timeout: 20_000 })

    // --- Image attachment sent inside the match encryption ---
    const sentAttachment = await alice.page.evaluate(async (id) => {
      const canvas = document.createElement('canvas')
      canvas.width = 48
      canvas.height = 48
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#d4a45f'
      ctx.fillRect(0, 0, 48, 48)
      ctx.fillStyle = '#17120f'
      ctx.fillRect(12, 12, 24, 24)
      const dataUrl = canvas.toDataURL('image/webp', 0.7)
      return await window.NostrPub.dating.sendMessage(id, 'attachment hello', {
        name: 'pixel.webp',
        mime: 'image/webp',
        dataUrl,
        width: 48,
        height: 48,
      })
    }, matchId)
    expect(sentAttachment.attachment?.dataUrl).toMatch(/^data:image\/webp/)
    await expect
      .poll(
        async () =>
          await bob.page.evaluate(
            (id) =>
              window.NostrPub.dating
                .messages(id)
                .some((m: { attachment?: { name?: string } }) => m.attachment?.name === 'pixel.webp'),
            matchId,
          ),
        { timeout: 25_000 },
      )
      .toBe(true)
    await expect(bob.page.locator('.chat-attachment').first()).toBeVisible({ timeout: 20_000 })

    // Relay only sees double-encrypted NIP-44 ciphertext for messages and attachments.
    dms = await relayEvents(request, 4)
    for (const dm of dms) {
      expect(dm.content).not.toContain('secret encrypted hello')
      expect(dm.content).not.toContain('attachment hello')
      expect(dm.content).not.toContain('data:image')
      expect(dm.content).not.toContain('dating-message')
    }

    // --- Key rotation moves both peers to epoch 2 and new messages still decrypt ---
    const epoch = await alice.page.evaluate((id) => window.NostrPub.dating.rotateMatchKey(id), matchId)
    expect(epoch).toBe(2)
    await expect
      .poll(async () => await bob.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.keyEpoch, matchId), { timeout: 20_000 })
      .toBe(2)
    await alice.page.evaluate((id) => window.NostrPub.dating.sendMessage(id, 'message after rotation'), matchId)
    await expect
      .poll(
        async () =>
          await bob.page.evaluate(
            (id) => window.NostrPub.dating.messages(id).some((m: { text: string }) => m.text === 'message after rotation'),
            matchId,
          ),
        { timeout: 20_000 },
      )
      .toBe(true)

    // --- Non-participant Carol cannot see/decrypt the match or messages ---
    expect(await carol.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(0)
    expect(await carol.page.evaluate((id) => window.NostrPub.dating.messages(id).length, matchId)).toBe(0)

    // --- Unmatch disables future messages and both sides reflect it ---
    await bob.page.evaluate((id) => window.NostrPub.dating.unmatch(id), matchId)
    await expect
      .poll(async () => await alice.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.status, matchId), { timeout: 25_000 })
      .toBe('unmatched')
    await expect
      .poll(async () => await bob.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.status, matchId), { timeout: 20_000 })
      .toBe('unmatched')
    const sendAfterUnmatch = await bob.page.evaluate(async (id) => {
      try {
        await window.NostrPub.dating.sendMessage(id, 'should not send')
        return 'sent'
      } catch (err) {
        return (err as Error).message
      }
    }, matchId)
    expect(sendAfterUnmatch).toContain('no longer active')

    // --- Block removes Carol from discovery and prevents liking ---
    await alice.page.evaluate((pk) => window.NostrPub.dating.block(pk), carolPk)
    await expect
      .poll(
        async () => await alice.page.evaluate((pk) => window.NostrPub.dating.discover({ limit: 50 }).items.some((i: { card: { pubkey: string } }) => i.card.pubkey === pk), carolPk),
        { timeout: 15_000 },
      )
      .toBe(false)
    expect(await alice.page.evaluate(() => window.NostrPub.dating.status().blocked)).toContain(carolPk)
    const blockedLike = await alice.page.evaluate(async (pk) => {
      try {
        await window.NostrPub.dating.like(pk)
        return 'ok'
      } catch (err) {
        return (err as Error).message
      }
    }, carolPk)
    expect(blockedLike).toContain('Unblock')

    // --- Private state persists across reload (NIP-44 self state/cache) ---
    await alice.page.reload()
    await alice.page.waitForSelector('.topbar')
    await expect
      .poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.profile()?.displayName ?? ''), { timeout: 20_000 })
      .toBe('Alice')
    expect(await alice.page.evaluate(() => window.NostrPub.dating.status().blocked)).toContain(carolPk)
    expect(await alice.page.evaluate(() => window.NostrPub.dating.matches().map((m: { match: { status: string } }) => m.match.status))).toEqual(['unmatched'])

    // --- Carol deletes her profile: encrypted tombstone hides it from discovery ---
    await carol.page.evaluate(() => window.NostrPub.dating.deleteProfile())
    await expect.poll(async () => await carol.page.evaluate(() => window.NostrPub.dating.profile()), { timeout: 20_000 }).toBeNull()
    await expect
      .poll(
        async () =>
          await alice.page.evaluate(async (pk) => {
            const card = await window.NostrPub.dating.fetchCard(pk)
            return card ? card.displayName : null
          }, carolPk),
        { timeout: 20_000 },
      )
      .toBeNull()
    const carolTombstone = (await relayEvents(request, 30090))
      .filter((ev) => ev.pubkey === carolPk)
      .sort((a, b) => b.created_at - a.created_at)[0]
    expect(carolTombstone).toBeTruthy()
    expect(carolTombstone!.content).not.toContain('Carol')

    // --- Mobile responsive layout has no page-level horizontal overflow ---
    await alice.page.setViewportSize({ width: 390, height: 844 })
    await alice.page.locator('[data-testid="dating-tab-discover"]').click()
    await alice.page.waitForTimeout(150)
    const overflow = await alice.page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))
    expect(overflow.doc).toBeLessThanOrEqual(overflow.viewport + 2)

    const relevantErrors = (client: Client) =>
      client.errors.filter((e) => !/coingecko|ERR_FAILED|CORS|Access to fetch/.test(e))
    expect(relevantErrors(alice)).toEqual([])
    expect(relevantErrors(bob)).toEqual([])
    expect(relevantErrors(carol)).toEqual([])
    for (const c of [alice, bob, carol]) await c.context.close()
  })
})

test.describe('Dating: reports, evidence, moderation, appeals, demotion and enforcement', () => {
  test('sealed report with evidence, moderator dashboard/actions, appeal review, immediate demotion, repeat-offender restriction and audit trail', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const alice = await newClient(browser, DATING_QUERY, '#/dating')
    const alicePk = await pubkey(alice)
    await configureRoots(alice, [alicePk])
    const bob = await newClient(browser, DATING_QUERY, '#/dating')
    const bobPk = await pubkey(bob)
    await configureRoots(bob, [alicePk])
    const carol = await newClient(browser, DATING_QUERY, '#/dating')
    const carolPk = await pubkey(carol)
    await configureRoots(carol, [alicePk])

    await saveProfile(alice, { displayName: 'Alice Root', dateOfBirth: '1990-04-02', interests: ['music'], locationLabel: 'Berlin' })
    await saveProfile(bob, { displayName: 'Bob Mod', dateOfBirth: '1988-05-05', interests: ['music'], locationLabel: 'Berlin' })
    await saveProfile(carol, { displayName: 'Carol Target', dateOfBirth: '1995-02-02', interests: ['music'], locationLabel: 'Lisbon' })

    // Bob is not a moderator initially and is denied protected moderation APIs.
    expect(await bob.page.evaluate(() => window.NostrPub.dating.moderation.isModerator())).toBe(false)
    const deniedBefore = await bob.page.evaluate(async () => {
      try {
        await window.NostrPub.dating.moderation.cases()
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(deniedBefore).toContain('Only active Dating moderators')

    // Alice (governance root) grants Bob moderator role via signed governance.
    await alice.page.evaluate((pk) => window.NostrPub.dating.moderation.addModerator(pk), bobPk)
    await expect
      .poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.moderation.isModerator()), { timeout: 25_000 })
      .toBe(true)
    const governanceEvents = await relayEvents(request, 30095)
    expect(governanceEvents).toHaveLength(1)
    expect(governanceEvents[0].pubkey).toBe(alicePk)
    expect(governanceEvents[0].content).toContain(bobPk)
    const nonRootGovernance = await bob.page.evaluate(async () => {
      try {
        await window.NostrPub.dating.moderation.addModerator('e'.repeat(64))
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(nonRootGovernance).toContain('governance root')

    // Carol and Alice become a mutual match via private OPRF matching so Carol can send an abusive message.
    await carol.page.evaluate((pk) => window.NostrPub.dating.like(pk), alicePk)
    await alice.page.waitForTimeout(700)
    expect(await alice.page.evaluate(() => window.NostrPub.dating.incomingLikes().length)).toBe(0)
    expect(await alice.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(0)
    await alice.page.evaluate((pk) => window.NostrPub.dating.like(pk), carolPk)
    await expect
      .poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.matches().length), { timeout: 30_000 })
      .toBe(1)
    await expect
      .poll(async () => await carol.page.evaluate(() => window.NostrPub.dating.matches().length), { timeout: 30_000 })
      .toBe(1)
    const matchId = (await alice.page.evaluate(() => window.NostrPub.dating.matches()))[0].match.matchId
    await carol.page.evaluate((id) => window.NostrPub.dating.sendMessage(id, 'abusive threat message from carol'), matchId)
    await expect
      .poll(
        async () =>
          await alice.page.evaluate(
            (id) => window.NostrPub.dating.messages(id).some((m: { text: string }) => m.text.includes('abusive threat')),
            matchId,
          ),
        { timeout: 25_000 },
      )
      .toBe(true)

    // --- Alice reports from the UI chat with selected message + screenshot evidence ---
    await alice.page.locator('[data-testid="dating-tab-messages"]').click()
    await expect(alice.page.locator('.chat-message', { hasText: 'abusive threat' })).toBeVisible({ timeout: 20_000 })
    await alice.page.locator('.chat-head-actions button', { hasText: 'Report' }).click()
    const reportModal = alice.page.locator('.modal')
    await expect(reportModal).toBeVisible()
    await expect(reportModal).toContainText('Reports are sealed to active Dating moderators')
    await reportModal.locator('[data-testid="dating-report-category"]').selectOption('harassment')
    await reportModal.locator('[data-testid="dating-report-description"]').fill('Carol sent abusive threats in a match chat')
    await reportModal.locator('#dating-report-context').fill('In match conversation')
    await reportModal.locator('.report-message input').first().check()
    await reportModal.locator('input[type="file"]').setInputFiles({
      name: 'evidence.png',
      mimeType: 'image/png',
      buffer: makePng(80, 80, [220, 60, 60, 255]),
    })
    await expect(reportModal.locator('.evidence-preview img')).toHaveCount(1, { timeout: 20_000 })
    await reportModal.locator('[data-testid="dating-report-confirm"]').check()
    await reportModal.locator('[data-testid="dating-report-submit"]').click()
    await expect(alice.page.locator('.modal')).toHaveCount(0, { timeout: 25_000 })
    await expect
      .poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.myReports().length), { timeout: 20_000 })
      .toBe(1)
    const reportList = await alice.page.evaluate(() => window.NostrPub.dating.myReports())
    const reportId = reportList[0].reportId
    expect(reportList[0].status).toBe('pending')

    // Report is sealed: relay sees signed reporter event + sealed envelope, no target/description/messages/evidence.
    await expect.poll(async () => (await relayEvents(request, 30094)).length, { timeout: 20_000 }).toBe(1)
    const reportEvent = (await relayEvents(request, 30094))[0]
    expect(reportEvent.pubkey).toBe(alicePk)
    expect(reportEvent.tags).toContainEqual(['t', 'nostr-dating-report'])
    expect(reportEvent.tags.some((t) => t[0] === 'p')).toBe(false)
    expect(reportEvent.content).not.toContain('Carol sent abusive threats')
    expect(reportEvent.content).not.toContain('abusive threat')
    expect(reportEvent.content).not.toContain(carolPk)
    expect(reportEvent.content).not.toContain('data:image')
    expect(reportEvent.content).toContain(bobPk)
    await expect.poll(async () => (await relayEvents(request, 30098)).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1)
    const evidenceChunk = (await relayEvents(request, 30098))[0]
    expect(evidenceChunk.content).not.toContain('data:image')
    expect(evidenceChunk.tags).toContainEqual(['t', 'nostr-dating-evidence'])

    // Target Carol is denied every moderator API.
    for (const call of ['cases', 'appeals'] as const) {
      const msg = await carol.page.evaluate(async (method) => {
        try {
          await window.NostrPub.dating.moderation[method]()
          return 'allowed'
        } catch (err) {
          return (err as Error).message
        }
      }, call)
      expect(msg).toContain('Only active Dating moderators')
    }
    const carolEvidence = await carol.page.evaluate(async (id) => {
      try {
        await window.NostrPub.dating.moderation.evidence(id, 'devf_x')
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, reportId)
    expect(carolEvidence).toContain('Only active Dating moderators')

    // --- Bob opens the protected Moderation dashboard, reviews sealed case + evidence ---
    await bob.page.locator('[data-testid="dating-tab-moderation"]').click()
    await expect(bob.page.locator('[data-testid="dating-moderation-panel"]')).toBeVisible({ timeout: 20_000 })
    const caseItem = bob.page.locator('[data-testid="dating-moderation-case-item"]').first()
    await expect(caseItem).toBeVisible({ timeout: 25_000 })
    await caseItem.click()
    const caseDetail = bob.page.locator('[data-testid="dating-moderation-case-detail"]')
    await expect(caseDetail).toContainText('Carol sent abusive threats in a match chat')
    await expect(caseDetail).toContainText('abusive threat message from carol')
    await expect(caseDetail).toContainText('Carol Target')
    // Reporter identity is shown to mods only as shortened key, and never in the report payload for targets.
    await expect(caseDetail).toContainText(alicePk.slice(0, 8))
    await caseDetail.locator('.evidence-list button').first().click()
    await expect(caseDetail.locator('.evidence-viewer img')).toBeVisible({ timeout: 20_000 })
    const evidenceInfo = await bob.page.evaluate(async (id) => {
      const cases = await window.NostrPub.dating.moderation.cases()
      const c = cases.find((x: { reportId: string }) => x.reportId === id)
      const file = c?.files?.[0]
      if (!file) return null
      const res = await window.NostrPub.dating.moderation.evidence(id, file.id)
      return { name: res.name, mime: res.mime, prefix: res.dataUrl.slice(0, 22) }
    }, reportId)
    expect(evidenceInfo?.prefix).toMatch(/^data:image\/(png|jpeg|webp)/)

    // --- Internal note sealed; relay sees no plaintext note ---
    await bob.page.locator('[data-testid="dating-mod-note-input"]').fill('Internal note: verified screenshot evidence')
    await bob.page.locator('[data-testid="dating-mod-note-add"]').click()
    await expect(caseDetail).toContainText('verified screenshot evidence', { timeout: 20_000 })
    await expect.poll(async () => (await relayEvents(request, 30097)).length, { timeout: 20_000 }).toBe(1)
    const noteEvent = (await relayEvents(request, 30097))[0]
    expect(noteEvent.content).not.toContain('verified screenshot evidence')
    expect(noteEvent.tags).toContainEqual(['t', 'nostr-dating-moderation-note'])

    // --- Bob issues a temporary suspension from the dashboard ---
    await bob.page.locator('[data-testid="dating-moderation-reason"]').fill('Harassment policy violation — temporary suspension')
    await bob.page.locator('[data-testid="dating-mod-suspend"]').click()
    await expect(bob.page.locator('[data-testid="dating-moderation-success"]')).toContainText('suspend', { timeout: 25_000 })
    await expect
      .poll(async () => await carol.page.evaluate(() => window.NostrPub.dating.enforcement(window.NostrPub.identity.getPublicKey()).suspended), { timeout: 25_000 })
      .toBe(true)
    const carolEnf = await carol.page.evaluate(() => window.NostrPub.dating.enforcement(window.NostrPub.identity.getPublicKey()))
    expect(carolEnf.suspensionExpiresAt).toBeGreaterThan(Date.now() + 20 * 3_600_000)
    const carolDecision = (await carol.page.evaluate(() => window.NostrPub.dating.myDecisions()))[0]
    expect(carolDecision.action).toBe('suspend')
    const suspendActionEvent = (await relayEvents(request, 1076))[0]
    expect(suspendActionEvent.pubkey).toBe(bobPk)
    expect(suspendActionEvent.tags).toContainEqual(['action', 'suspend'])
    expect(JSON.parse(suspendActionEvent.content).expiresAt).toBe(carolEnf.suspensionExpiresAt)

    // Suspended profile cannot publish/edit or participate; UI shows enforcement banner.
    const suspendedSave = await carol.page.evaluate(async () => {
      try {
        await window.NostrPub.dating.saveProfile({ displayName: 'Carol Target', dateOfBirth: '1995-02-02' })
        return 'saved'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(suspendedSave).toContain('temporarily suspended')
    await expect(carol.page.locator('[data-testid="dating-enforcement-banner"]')).toBeVisible({ timeout: 20_000 })
    await expect(carol.page.locator('[data-testid="dating-enforcement-banner"]')).toContainText('temporarily suspended')

    // --- Carol appeals through Settings; appeal content is sealed ---
    await carol.page.locator('[data-testid="dating-tab-settings"]').click()
    const decisionEl = carol.page.locator('[data-testid="dating-my-decision"]').first()
    await expect(decisionEl).toBeVisible({ timeout: 20_000 })
    await decisionEl.locator('[data-testid="dating-start-appeal"]').click()
    await carol.page.locator('[data-testid="dating-appeal-explanation"]').fill('The message was taken out of context; please review.')
    await carol.page.locator('[data-testid="dating-submit-appeal"]').click()
    await expect(carol.page.locator('[data-testid="dating-appeal-success"]')).toContainText('Appeal', { timeout: 25_000 })
    await expect.poll(async () => (await relayEvents(request, 30099)).length, { timeout: 20_000 }).toBe(1)
    const appealEvent = (await relayEvents(request, 30099))[0]
    expect(appealEvent.pubkey).toBe(carolPk)
    expect(appealEvent.content).not.toContain('taken out of context')
    expect(appealEvent.tags.some((t) => t[0] === 'p')).toBe(false)
    expect(appealEvent.tags).toContainEqual(['t', 'nostr-dating-appeal'])

    // --- Alice (governance root, different moderator from Bob) reviews and overturns the appeal via UI ---
    await alice.page.locator('[data-testid="dating-tab-moderation"]').click()
    await expect(alice.page.locator('[data-testid="dating-moderation-panel"]')).toBeVisible({ timeout: 20_000 })
    await alice.page.locator('.mod-tab', { hasText: 'Appeals' }).click()
    const appealPanel = alice.page.locator('[data-testid="dating-moderation-appeal"]').first()
    await expect(appealPanel).toBeVisible({ timeout: 25_000 })
    await expect(appealPanel).toContainText('taken out of context')
    await appealPanel.locator('[data-testid="dating-appeal-claim"]').click()
    await expect(alice.page.locator('[data-testid="dating-appeal-decision"]')).toBeVisible({ timeout: 25_000 })
    await alice.page.locator('[data-testid="dating-appeal-decision"]').selectOption('overturned')
    await alice.page.locator('[data-testid="dating-appeal-reason"]').fill('Reviewed context — overturning the suspension')
    await alice.page.locator('[data-testid="dating-appeal-submit"]').click()
    await expect(alice.page.locator('[data-testid="dating-moderation-appeal"]').first()).toContainText('Outcome: overturned', { timeout: 25_000 })
    await expect
      .poll(async () => await carol.page.evaluate(() => window.NostrPub.dating.enforcement(window.NostrPub.identity.getPublicKey()).suspended), { timeout: 25_000 })
      .toBe(false)
    const carolDecisions = await carol.page.evaluate(() => window.NostrPub.dating.myDecisions())
    expect(carolDecisions[0].overturnedBy?.decision).toBe('overturned')
    const carolAppeals = await carol.page.evaluate(() => window.NostrPub.dating.myAppeals())
    expect(carolAppeals[0].outcome).toBe('overturned')
    // Original suspension action event is preserved on the relay (append-only audit).
    const actionsAfterAppeal = await relayEvents(request, 1076)
    expect(actionsAfterAppeal.some((ev) => ev.tags.some((t) => t[0] === 'action' && t[1] === 'suspend'))).toBe(true)
    expect(actionsAfterAppeal.some((ev) => ev.tags.some((t) => t[0] === 'action' && t[1] === 'appeal-decision'))).toBe(true)

    // --- Immediate moderator demotion ---
    await alice.page.evaluate((pk) => window.NostrPub.dating.moderation.removeModerator(pk), bobPk)
    await expect
      .poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.moderation.isModerator()), { timeout: 25_000 })
      .toBe(false)
    await expect(bob.page.locator('[data-testid="dating-moderation-denied"]')).toBeVisible({ timeout: 20_000 })
    const deniedAfter = await bob.page.evaluate(async () => {
      try {
        await window.NostrPub.dating.moderation.moderate({ action: 'warning', reportId: 'drep_x', targetPubkey: 'e'.repeat(64), reason: 'no longer allowed' })
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(deniedAfter).toContain('Only active Dating moderators')
    await expect
      .poll(
        async () => {
          const events = await relayEvents(request, 30095)
          const latest = events.sort((a, b) => b.created_at - a.created_at)[0]
          return latest ? JSON.parse(latest.content).sequence : 0
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThanOrEqual(2)
    const latestGov = (await relayEvents(request, 30095)).sort((a, b) => b.created_at - a.created_at)[0]
    expect(latestGov.pubkey).toBe(alicePk)
    const govPayload = JSON.parse(latestGov.content)
    const bobEntry = govPayload.moderators.find((m: { pubkey: string }) => m.pubkey === bobPk)
    expect(bobEntry.removedAt).toBeTruthy()

    // --- Root handles repeat-offender report: warning, restriction, permanent removal; audit trail ---
    const secondReport = await alice.page.evaluate(async (target) => {
      return await window.NostrPub.dating.submitReport({
        targetPubkey: target,
        category: 'spam',
        description: 'Repeated abusive messages after review',
      })
    }, carolPk)
    const secondReportId = secondReport.reportId
    await expect.poll(async () => (await relayEvents(request, 30094)).length, { timeout: 20_000 }).toBe(2)
    const secondEvent = (await relayEvents(request, 30094)).find((ev) => JSON.parse(ev.content).id === secondReportId)
    expect(secondEvent).toBeTruthy()
    // Demoted Bob is no longer a recipient of new sealed reports.
    expect(secondEvent!.content).not.toContain(bobPk)

    await alice.page.evaluate(
      (payload: any) => window.NostrPub.dating.moderation.moderate(payload),
      { action: 'warning', reportId: secondReportId, targetPubkey: carolPk, reason: 'Harassment policy warning' },
    )
    await expect
      .poll(async () => await carol.page.evaluate(() => window.NostrPub.dating.enforcement(window.NostrPub.identity.getPublicKey()).warningCount), { timeout: 25_000 })
      .toBe(1)
    await alice.page.evaluate(
      (payload: any) => window.NostrPub.dating.moderation.moderate(payload),
      { action: 'restrict', reportId: secondReportId, targetPubkey: carolPk, reason: 'Repeat offender publishing restriction', durationHours: 24 },
    )
    await expect
      .poll(async () => await carol.page.evaluate(() => window.NostrPub.dating.enforcement(window.NostrPub.identity.getPublicKey()).restricted), { timeout: 25_000 })
      .toBe(true)
    await alice.page.evaluate(
      (payload: any) => window.NostrPub.dating.moderation.moderate(payload),
      { action: 'remove', reportId: secondReportId, targetPubkey: carolPk, reason: 'Repeat offender permanent removal' },
    )
    await expect
      .poll(async () => await carol.page.evaluate(() => window.NostrPub.dating.enforcement(window.NostrPub.identity.getPublicKey()).removed), { timeout: 25_000 })
      .toBe(true)
    await expect(carol.page.locator('[data-testid="dating-enforcement-banner"]')).toContainText('removed', { timeout: 20_000 })
    const removedSave = await carol.page.evaluate(async () => {
      try {
        await window.NostrPub.dating.saveProfile({ displayName: 'Carol Target', dateOfBirth: '1995-02-02' })
        return 'saved'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(removedSave).toContain('removed')

    const auditLog = await alice.page.evaluate(() => window.NostrPub.dating.moderation.auditLog())
    const actions = auditLog.map((entry: { action: string }) => entry.action)
    expect(actions).toContain('suspend')
    expect(actions).toContain('appeal-decision')
    expect(actions).toContain('warning')
    expect(actions).toContain('restrict')
    expect(actions).toContain('remove')
    expect(auditLog.every((entry: { eventId: string }) => /^[0-9a-f]{64}$/.test(entry.eventId))).toBe(true)

    // Non-moderator cannot obtain sealed case data; public audit log only contains signed action metadata.
    const carolCaseDenied = await carol.page.evaluate(async () => {
      try {
        await window.NostrPub.dating.moderation.cases()
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    })
    expect(carolCaseDenied).toContain('Only active Dating moderators')

    const relevantErrors = (client: Client) =>
      client.errors.filter((e) => !/coingecko|ERR_FAILED|CORS|Access to fetch/.test(e))
    expect(relevantErrors(alice)).toEqual([])
    expect(relevantErrors(bob)).toEqual([])
    expect(relevantErrors(carol)).toEqual([])
    for (const c of [alice, bob, carol]) await c.context.close()
  })
})
