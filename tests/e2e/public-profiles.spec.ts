import { expect, test, type APIRequestContext, type Browser } from '@playwright/test'
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, type Event, type EventTemplate } from 'nostr-tools'
import WebSocket from 'ws'
import { FAST, newClient, relayEvents, resetRelay, showGlobalFeed, type Client } from './helpers'

const RELAY_WS = 'ws://127.0.0.1:7777'
const DATING_QUERY = `${FAST}&datingReportCooldownMs=0&datingRefreshMs=200`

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

async function publishExternalIdentity(opts: {
  name: string
  displayName: string
  nip05?: string
  lud16?: string
  website?: string
  about?: string
}): Promise<{ sk: Uint8Array; pk: string }> {
  const sk = generateSecretKey()
  const pk = getPublicKey(sk)
  await publishToRelay(
    signed(sk, {
      kind: 0,
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content: JSON.stringify({
        name: opts.name,
        display_name: opts.displayName,
        about: opts.about ?? '',
        website: opts.website ?? '',
        nip05: opts.nip05 ?? '',
        lud16: opts.lud16 ?? '',
      }),
    }),
  )
  return { sk, pk }
}

async function publishForeignNote(
  sk: Uint8Array,
  content: string,
  opts: { tags?: string[][]; createdAt?: number } = {},
): Promise<Event> {
  const event = signed(sk, {
    kind: 1,
    created_at: opts.createdAt ?? Math.floor(Date.now() / 1000),
    tags: opts.tags ?? [],
    content,
  })
  await publishToRelay(event)
  return event
}

async function pubkey(client: Client): Promise<string> {
  return await client.page.evaluate(() => window.NostrPub.identity.getPublicKey())
}

async function configureRoots(client: Client, roots: string[]): Promise<void> {
  await client.page.evaluate((list) => {
    window.NostrPub.dating.configureGovernanceRoots(list)
  }, roots)
}

async function saveProfile(
  client: Client,
  input: {
    displayName: string
    dateOfBirth: string
    bio?: string
    locationLabel?: string
    occupation?: string
    personalInfo?: string
    languages?: string[]
    interests?: string[]
    visibility?: 'discoverable' | 'hidden' | 'matches' | 'unavailable' | 'inactive'
  },
): Promise<void> {
  await client.page.evaluate(async (profile) => {
    await window.NostrPub.dating.saveProfile(profile)
  }, input)
}

async function relayKind4From(request: APIRequestContext, author: string): Promise<number> {
  return (await relayEvents(request, 4)).filter((ev) => ev.pubkey === author).length
}

test.describe('Public user profiles', () => {
  test('route metadata, mentions/replies navigation, browser history, actions, DMs and invalid handling', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)

    const dana = await publishExternalIdentity({
      name: 'dana',
      displayName: 'Dana Creator',
      about: 'Public profile metadata from kind 0 with mentions.',
      website: 'https://dana.example/',
      nip05: 'dana@example.com',
      lud16: 'dana@wallet.example',
    })
    const eliSk = generateSecretKey()
    const eliPk = getPublicKey(eliSk)
    const eliNpub = nip19.npubEncode(eliPk)
    const danaNpub = nip19.npubEncode(dana.pk)
    const danaNote = await publishForeignNote(
      dana.sk,
      `Hello from Dana — mention nostr:${eliNpub} for profile navigation.`,
      { tags: [['t', 'nostr-pub']] },
    )
    await publishForeignNote(eliSk, 'Reply from an identity with no kind-0 metadata yet', {
      tags: [
        ['e', danaNote.id, '', 'root'],
        ['p', dana.pk],
        ['t', 'nostr-pub'],
      ],
    })

    const viewer = await newClient(browser, FAST, '#/social')
    const viewerPk = await pubkey(viewer)
    const page = viewer.page
    await publishToRelay(
      signed(dana.sk, {
        kind: 3,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', viewerPk], ['t', 'nostr-pub']],
        content: '',
      }),
    )
    await viewer.context.route('https://example.com/.well-known/nostr.json*', async (route) => {
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
        body: JSON.stringify({ names: { dana: dana.pk } }),
      })
    })

    await showGlobalFeed(page)
    const danaPost = page.locator(`.social-post[data-event-id="${danaNote.id}"]`)
    await expect(danaPost).toBeVisible({ timeout: 25_000 })
    await expect(danaPost).toContainText('Dana Creator')

    // Search result post author navigates to the public profile route.
    await page.locator('[data-testid="social-search-input"]').fill('Hello from Dana')
    await page.locator('[data-testid="social-search-btn"]').click()
    await expect(page.locator('[data-testid="social-search-results"]')).toBeVisible()
    const searchPost = page.locator('[data-testid="social-search-post"]', { hasText: 'Hello from Dana' }).first()
    await expect(searchPost).toBeVisible({ timeout: 20_000 })
    await searchPost.locator('.search-author-link').click()
    await expect(page).toHaveURL(new RegExp(`#/profile/${danaNpub}`))
    const profile = page.locator('[data-testid="public-profile-page"]')
    await expect(profile).toHaveAttribute('data-profile-pubkey', dana.pk)
    await expect(profile.locator('[data-testid="profile-nip05-verified"]')).toContainText('dana@example.com', { timeout: 15_000 })
    await expect(profile.locator('[data-testid="profile-about"]')).toContainText('Public profile metadata from kind 0')
    await expect(profile.locator('.profile-links a')).toContainText('https://dana.example/')
    await expect(profile.locator('.profile-links')).toContainText('dana@wallet.example')
    await expect(profile.locator('.profile-post', { hasText: 'Hello from Dana' })).toBeVisible()
    await expect(profile.locator('[data-testid="profile-message-btn"]')).toHaveAttribute('href', new RegExp(`#/messenger\\?peer=`))
    await expect(profile.locator('[data-testid="profile-copy-npub-btn"]')).toBeVisible()
    await expect(profile.locator('[data-testid="profile-share-btn"]')).toBeVisible()

    // Following list row navigates to another profile (viewer appears in Dana's kind-3 list).
    await profile.locator('[data-testid="profile-tab-following"]').click()
    await expect(profile.locator('[data-testid="profile-following-row"]')).toHaveCount(1, { timeout: 15_000 })
    await profile.locator('[data-testid="profile-following-profile-link"]').first().click()
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', viewerPk)
    await page.goBack()
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', dana.pk)
    await expect(page.locator('[data-testid="profile-tab-following"]')).toHaveAttribute('aria-current', 'page')
    await page.locator('[data-testid="profile-tab-posts"]').click()
    await expect(page.locator('[data-testid="profile-post"]', { hasText: 'Hello from Dana' })).toBeVisible()

    // Mention link opens another public profile without a full page load.
    await profile.locator('[data-testid="nostr-mention-link"]').first().click()
    await expect(page).toHaveURL(new RegExp(`#/profile/${eliNpub}`))
    const eliProfile = page.locator('[data-testid="public-profile-page"]')
    await expect(eliProfile).toHaveAttribute('data-profile-pubkey', eliPk)
    await expect(eliProfile).toContainText('Metadata unavailable')
    await expect(eliProfile.locator('[data-testid="profile-npub"]')).toContainText(eliNpub)

    // Browser back/forward works between profile pages; reload keeps the direct route.
    await page.goBack()
    await expect(page).toHaveURL(new RegExp(`#/profile/${danaNpub}`))
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', dana.pk)
    await page.goForward()
    await expect(page).toHaveURL(new RegExp(`#/profile/${eliNpub}`))
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', eliPk)
    await page.reload()
    await page.waitForSelector('.topbar')
    await expect(page).toHaveURL(new RegExp(`#/profile/${eliNpub}`))
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', eliPk)

    // Direct hex profile URL works after a full load.
    await page.goto(`/${FAST}#/profile/${dana.pk}`)
    await page.waitForSelector('.topbar')
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', dana.pk)
    const directProfile = page.locator('[data-testid="public-profile-page"]')
    await expect(directProfile.locator('[data-testid="profile-nip05-verified"]')).toContainText('dana@example.com', { timeout: 15_000 })

    // Invalid identifier shows a safe error state.
    await page.goto(`/${FAST}#/profile/not-a-valid-npub`)
    await expect(page.locator('[data-testid="profile-invalid"]')).toBeVisible()
    await expect(page.locator('[data-testid="profile-invalid"]')).toContainText('Invalid profile identifier')

    // Profile actions: follow/unfollow, block/unblock confirmation, report modal.
    await page.goto(`/${FAST}#/profile/${danaNpub}`)
    const actionProfile = page.locator('[data-testid="public-profile-page"]')
    await expect(actionProfile).toHaveAttribute('data-profile-pubkey', dana.pk)
    await actionProfile.locator('[data-testid="profile-follow-btn"]').click()
    await expect(actionProfile.locator('[data-testid="profile-follow-btn"]')).toContainText('Unfollow')
    await expect
      .poll(async () =>
        (await relayEvents(request, 3)).some(
          (ev) => ev.pubkey === viewerPk && ev.tags.some((tag) => tag[0] === 'p' && tag[1] === dana.pk),
        ),
      )
      .toBe(true)
    await actionProfile.locator('[data-testid="profile-follow-btn"]').click()
    await expect(actionProfile.locator('[data-testid="profile-follow-btn"]')).toContainText('Follow')

    await actionProfile.locator('[data-testid="profile-report-btn"]').click()
    const reportModal = page.locator('.modal')
    await expect(reportModal).toBeVisible()
    await expect(reportModal).toContainText(/Dana Creator|profile/i)
    await reportModal.getByLabel('Close dialog').click()
    await expect(reportModal).toHaveCount(0)

    await actionProfile.locator('[data-testid="profile-block-btn"]').click()
    await expect(actionProfile.locator('[data-testid="profile-block-btn"]')).toContainText('Confirm block')
    await actionProfile.locator('[data-testid="profile-block-btn"]').click()
    await expect(actionProfile.locator('[data-testid="profile-block-btn"]')).toContainText('Unblock')
    expect(await page.evaluate(() => window.NostrPub.dating.status().blocked)).toContain(dana.pk)
    await actionProfile.locator('[data-testid="profile-block-btn"]').click()
    await expect(actionProfile.locator('[data-testid="profile-block-btn"]')).toContainText('Block')
    expect(await page.evaluate(() => window.NostrPub.dating.status().blocked)).not.toContain(dana.pk)

    // DM thread peer header links to the same public profile.
    await page.evaluate((peer) => {
      location.hash = `#/messenger?peer=${peer}`
    }, dana.pk)
    const peerLink = page.locator('.peer-profile-link')
    await expect(peerLink).toBeVisible({ timeout: 15_000 })
    await expect(peerLink).toHaveAttribute('href', new RegExp(`#/profile/${danaNpub}`))
    await peerLink.click()
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', dana.pk)

    // Own profile link in the top bar and edit action opens settings.
    await page.locator('[data-testid="topbar-my-profile"]').click()
    const ownProfile = page.locator('[data-testid="public-profile-page"]')
    await expect(ownProfile).toHaveAttribute('data-profile-pubkey', viewerPk)
    await expect(ownProfile.locator('[data-testid="profile-edit-btn"]')).toBeVisible()
    await ownProfile.locator('[data-testid="profile-edit-btn"]').click()
    await expect(page.locator('.modal')).toBeVisible()
    await page.locator('.modal').getByLabel('Close dialog').click()

    // A reaction notification exposes a profile link that opens the actor's public profile.
    const ownPost = await page.evaluate(async () =>
      await window.NostrPub.social.publish({ body: 'Viewer note for profile notification navigation' }),
    )
    await publishToRelay(
      signed(dana.sk, {
        kind: 7,
        created_at: Math.floor(Date.now() / 1000) + 5,
        tags: [
          ['e', ownPost.eventId],
          ['p', viewerPk],
          ['k', '1'],
        ],
        content: '+',
      }),
    )
    await expect(page.locator('[data-testid="notifications-btn"] .notif-badge')).toBeVisible({ timeout: 20_000 })
    await page.locator('[data-testid="notifications-btn"]').click()
    const notificationsModal = page.locator('.modal').filter({ hasText: 'Notifications' })
    await expect(notificationsModal).toBeVisible()
    const actorProfileLink = notificationsModal.locator('[data-testid="notification-profile-link"]').first()
    await expect(actorProfileLink).toHaveAttribute('href', new RegExp(`#/profile/${danaNpub}`))
    await actorProfileLink.click()
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', dana.pk)

    // Comment/reply author in a focused thread also opens the shared public profile route.
    await page.evaluate((id) => {
      location.hash = `#/social?post=${id}`
    }, danaNote.id)
    const danaPostAgain = page.locator(`.social-post[data-event-id="${danaNote.id}"]`)
    await expect(danaPostAgain).toBeVisible({ timeout: 25_000 })
    const reply = danaPostAgain.locator('.social-reply', { hasText: 'Reply from an identity with no kind-0 metadata yet' }).first()
    await expect(reply).toBeVisible({ timeout: 20_000 })
    await reply.locator('.post-author').click()
    await expect(page).toHaveURL(new RegExp(`#/profile/${eliNpub}`))
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', eliPk)

    // Mobile layout has no page-level horizontal overflow on the public profile.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/${FAST}#/profile/${danaNpub}`)
    await expect(page.locator('[data-testid="public-profile-page"]')).toBeVisible({ timeout: 15_000 })
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))
    expect(overflow.doc).toBeLessThanOrEqual(overflow.viewport + 2)

    await viewer.context.close()
  })

  test('profile Love lifecycle, unlike tombstones, match preservation, My Loves and Received Loves privacy', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000)
    await resetRelay(request)

    const alice = await newClient(browser, DATING_QUERY, '#/dating')
    const alicePk = await pubkey(alice)
    const bob = await newClient(browser, DATING_QUERY, '#/dating')
    const bobPk = await pubkey(bob)
    const carol = await newClient(browser, DATING_QUERY, '#/dating')
    const carolPk = await pubkey(carol)
    const dave = await newClient(browser, DATING_QUERY, '#/dating')
    const davePk = await pubkey(dave)
    for (const client of [alice, bob, carol, dave]) await configureRoots(client, [alicePk])

    await saveProfile(alice, {
      displayName: 'Alice Lover',
      dateOfBirth: '1990-04-02',
      bio: 'Alice original bio',
      locationLabel: 'Berlin',
      interests: ['music', 'hiking'],
    })
    await saveProfile(bob, {
      displayName: 'Bob Heart',
      dateOfBirth: '1988-05-05',
      bio: 'Bob loves music',
      locationLabel: 'Berlin',
      occupation: 'Engineer',
      personalInfo: 'Bob secret private note',
      interests: ['music', 'hiking'],
    })
    await saveProfile(carol, {
      displayName: 'Carol Hidden',
      dateOfBirth: '1995-02-02',
      bio: 'Carol hidden bio must stay hidden',
      visibility: 'hidden',
    })
    await saveProfile(dave, {
      displayName: 'Dave Discovery',
      dateOfBirth: '1992-03-03',
      bio: 'Dave likes chess and tea',
      locationLabel: 'Lisbon',
      interests: ['chess'],
    })

    const aliceNpub = nip19.npubEncode(alicePk)
    const bobNpub = nip19.npubEncode(bobPk)
    const carolNpub = nip19.npubEncode(carolPk)
    const daveNpub = nip19.npubEncode(davePk)

    // Own public profile embeds the reusable Dating editor and publishes updates to discovery.
    await alice.page.locator('[data-testid="topbar-my-profile"]').click()
    const ownProfile = alice.page.locator('[data-testid="public-profile-page"]')
    await expect(ownProfile).toHaveAttribute('data-profile-pubkey', alicePk)
    await expect(alice.page.locator('[data-testid="profile-dating-section"] [data-testid="dating-profile-editor"]')).toBeVisible()
    await expect(alice.page.locator('[data-testid="dating-display-name"]')).toHaveValue('Alice Lover')
    await alice.page.locator('[data-testid="dating-bio"]').fill('Alice updated bio for discovery')
    await alice.page.locator('[data-testid="dating-profile-save"]').click()
    await expect
      .poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.profile()?.bio ?? ''), { timeout: 25_000 })
      .toBe('Alice updated bio for discovery')
    await expect
      .poll(
        async () =>
          await dave.page.evaluate(async (pk) => {
            const card = await window.NostrPub.dating.fetchCard(pk)
            return card?.bio ?? ''
          }, alicePk),
        { timeout: 25_000 },
      )
      .toBe('Alice updated bio for discovery')

    // Bob's public profile shows only privacy-permitted Dating card data.
    await alice.page.evaluate((npub) => {
      location.hash = `#/profile/${npub}`
    }, bobNpub)
    const bobProfile = alice.page.locator('[data-testid="public-profile-page"]')
    await expect(bobProfile).toHaveAttribute('data-profile-pubkey', bobPk)
    const bobCard = bobProfile.locator('[data-testid="profile-dating-card"]')
    await expect(bobCard).toBeVisible({ timeout: 20_000 })
    await expect(bobCard).toContainText('Bob loves music')
    await expect(bobCard).toContainText('Engineer')
    await expect(bobCard).not.toContainText('1988-05-05')
    await expect(bobCard).not.toContainText('Bob secret private note')
    await expect(bobCard).not.toContainText('music, hiking') // raw field text not leaked; tags rendered individually

    // Hidden Dating profile is not exposed on its public profile.
    await alice.page.evaluate((npub) => {
      location.hash = `#/profile/${npub}`
    }, carolNpub)
    const carolProfile = alice.page.locator('[data-testid="public-profile-page"]')
    await expect(carolProfile).toHaveAttribute('data-profile-pubkey', carolPk)
    await expect(carolProfile.locator('[data-testid="profile-dating-section"]')).toContainText('No public Dating profile', { timeout: 15_000 })
    await expect(carolProfile).not.toContainText('Carol hidden bio must stay hidden')
    await expect(carolProfile.locator('[data-testid="profile-dating-card"]')).toHaveCount(0)

    // Return to Bob's profile; failure to publish rolls back optimistically, then retry succeeds.
    await alice.page.evaluate((npub) => {
      location.hash = `#/profile/${npub}`
    }, bobNpub)
    await expect(bobProfile).toHaveAttribute('data-profile-pubkey', bobPk)
    await expect(bobProfile.locator('[data-testid="profile-love-btn"]')).toBeVisible({ timeout: 20_000 })
    await request.post('http://127.0.0.1:7777/control', { data: { rejectPublishes: true } })
    await bobProfile.locator('[data-testid="profile-love-btn"]').click()
    await expect(bobProfile.locator('[data-testid="profile-love-error"]')).toBeVisible({ timeout: 20_000 })
    await expect(bobProfile.locator('[data-testid="profile-love-btn"]')).toHaveAttribute('data-love-state', 'none')
    expect(await alice.page.evaluate((pk) => window.NostrPub.dating.loveState(pk).loved, bobPk)).toBe(false)
    expect(await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length)).toBe(0)
    await request.post('http://127.0.0.1:7777/control', { data: { rejectPublishes: false } })
    await bobProfile.locator('[data-testid="profile-love-btn"]').click()
    await expect(bobProfile.locator('[data-testid="profile-love-state"]')).toHaveText(/Loved/)
    await expect(bobProfile.locator('[data-testid="profile-remove-love-btn"]')).toBeVisible()
    await expect
      .poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length), { timeout: 20_000 })
      .toBe(1)
    const aliceLove = await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves()[0])
    expect(aliceLove.peerPubkey).toBe(bobPk)
    expect(aliceLove.likeId).toMatch(/^dlike/)

    // Bob receives the encrypted Love privately.
    await expect
      .poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length), { timeout: 25_000 })
      .toBe(1)
    const bobReceived = await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves()[0])
    expect(bobReceived.fromPubkey).toBe(alicePk)
    expect(bobReceived.likeId).toBe(aliceLove.likeId)
    expect(await relayKind4From(request, alicePk)).toBe(1)
    const rawKind4 = (await relayEvents(request, 4)).filter((ev) => ev.pubkey === alicePk)
    expect(JSON.stringify(rawKind4)).not.toContain('dating-envelope')
    expect(JSON.stringify(rawKind4)).not.toContain('Alice')
    expect(JSON.stringify(rawKind4)).not.toContain('like')

    // Duplicate like calls are idempotent and do not publish duplicate Love letters.
    const duplicateLikeResult = await alice.page.evaluate(async (pk) => {
      const first = await window.NostrPub.dating.like(pk)
      const second = await window.NostrPub.dating.like(pk)
      const parallel = await Promise.all([window.NostrPub.dating.like(pk), window.NostrPub.dating.like(pk)])
      return { first, second, parallel }
    }, bobPk)
    expect(duplicateLikeResult.first.likeId).toBe(aliceLove.likeId)
    expect(duplicateLikeResult.second.likeId).toBe(aliceLove.likeId)
    expect(duplicateLikeResult.parallel.map((r: { likeId: string }) => r.likeId)).toEqual([aliceLove.likeId, aliceLove.likeId])
    expect(await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length)).toBe(1)
    expect(await relayKind4From(request, alicePk)).toBe(1)
    await bob.page.waitForTimeout(400)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length)).toBe(1)

    // Received Loves privacy modes: hidden, count-only, then visible.
    await bob.page.evaluate(async () => {
      await window.NostrPub.dating.updateSettings({ showIncomingLikes: 'hidden' })
    })
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length)).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLovesCount())).toBe(0)
    await bob.page.evaluate(() => {
      location.hash = '#/dating?tab=likes'
    })
    await expect(bob.page.locator('[data-testid="dating-likes"]')).toContainText('Incoming Loves are hidden')
    await bob.page.evaluate(async () => {
      await window.NostrPub.dating.updateSettings({ showIncomingLikes: 'count-only' })
    })
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length)).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLovesCount())).toBe(1)
    await expect(bob.page.locator('[data-testid="dating-likes"]')).toContainText('1 received Love')
    await expect(bob.page.locator('[data-testid="dating-likes"] [data-testid="dating-discover-card"]')).toHaveCount(0)
    await bob.page.evaluate(async () => {
      await window.NostrPub.dating.updateSettings({ showIncomingLikes: 'visible' })
    })
    const aliceIncomingCard = bob.page.locator('[data-testid="dating-likes"] [data-testid="dating-discover-card"]', { hasText: 'Alice Lover' }).first()
    await expect(aliceIncomingCard).toBeVisible({ timeout: 20_000 })

    // Bob sends Love back -> mutual match on both sides and no duplicate match.
    await aliceIncomingCard.locator('[data-testid="dating-like-back"]').click()
    await expect.poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.matches().length), { timeout: 25_000 }).toBe(1)
    await expect.poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.matches().length), { timeout: 25_000 }).toBe(1)
    const bobMatch = (await bob.page.evaluate(() => window.NostrPub.dating.matches()))[0]
    const aliceMatch = (await alice.page.evaluate(() => window.NostrPub.dating.matches()))[0]
    expect(bobMatch.match.matchId).toBe(aliceMatch.match.matchId)
    expect(bobMatch.match.status).toBe('active')
    const matchId = bobMatch.match.matchId
    await expect(bobProfile.locator('[data-testid="profile-love-matched"]')).toBeVisible({ timeout: 20_000 })
    await bob.page.evaluate((pk) => window.NostrPub.dating.like(pk), alicePk)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(1)

    // Existing conversation before unlike.
    await alice.page.evaluate((id) => window.NostrPub.dating.sendMessage(id, 'keep this conversation after unlike'), matchId)
    await expect
      .poll(
        async () =>
          await bob.page.evaluate(
            (id) => window.NostrPub.dating.messages(id).some((m: { text: string }) => m.text === 'keep this conversation after unlike'),
            matchId,
          ),
        { timeout: 20_000 },
      )
      .toBe(true)

    // Remove Love from the profile: Love -> Loved -> Remove Love, unlike syncs both sides, Match/conversation survives.
    await bobProfile.locator('[data-testid="profile-remove-love-btn"]').click()
    await expect(bobProfile.locator('[data-testid="profile-love-btn"]')).toBeVisible()
    await expect.poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length), { timeout: 20_000 }).toBe(0)
    await expect.poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length), { timeout: 20_000 }).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.incomingLikes().length)).toBe(0)
    expect(await bob.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.status, matchId)).toBe('active')
    expect(await alice.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.status, matchId)).toBe('active')
    expect(await alice.page.evaluate((id) => window.NostrPub.dating.messages(id).length, matchId)).toBeGreaterThan(0)
    expect(await bob.page.evaluate((id) => window.NostrPub.dating.messages(id).length, matchId)).toBeGreaterThan(0)
    await alice.page.evaluate((id) => window.NostrPub.dating.sendMessage(id, 'message after unlike still works'), matchId)
    await expect
      .poll(
        async () =>
          await bob.page.evaluate(
            (id) => window.NostrPub.dating.messages(id).some((m: { text: string }) => m.text === 'message after unlike still works'),
            matchId,
          ),
        { timeout: 20_000 },
      )
      .toBe(true)
    const kind4AfterUnlike = await relayKind4From(request, alicePk)
    // like + match-profile + message + unlike + post-unlike message = 5 encrypted kind-4 events from Alice.
    expect(kind4AfterUnlike).toBe(5)
    const secondUnlike = await alice.page.evaluate((pk) => window.NostrPub.dating.unlike(pk), bobPk)
    expect(secondUnlike.withdrawn).toBe(false)
    await alice.page.waitForTimeout(250)
    expect(await relayKind4From(request, alicePk)).toBe(5)

    // Replaying the old like letter (same likeId, delayed delivery) cannot restore withdrawn Love.
    const aliceNsec = await alice.page.evaluate(() => window.NostrPub.identity.exportNsec())
    const aliceSk = (nip19.decode(aliceNsec) as { data: Uint8Array }).data
    const conversationKey = nip44.getConversationKey(aliceSk, bobPk)
    const delayedLikeLetter = {
      v: 1,
      type: 'dating-envelope',
      kind: 'like',
      likeId: aliceLove.likeId,
      fromPubkey: alicePk,
      toPubkey: bobPk,
      createdAt: aliceLove.sentAt,
      profileUpdatedAt: Date.now(),
    }
    await publishToRelay(
      signed(aliceSk, {
        kind: 4,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ['p', bobPk],
          ['t', 'nostr-pub'],
          ['t', 'nostr-dm'],
          ['client', 'nostr-webrtc-vue/1.0.0'],
        ],
        content: nip44.encrypt(JSON.stringify(delayedLikeLetter), conversationKey),
      }),
    )
    // Unknown/future letter kinds are ignored gracefully.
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
          JSON.stringify({ v: 1, type: 'dating-envelope', kind: 'future-letter-kind', fromPubkey: alicePk, toPubkey: bobPk, createdAt: Date.now() }),
          conversationKey,
        ),
      }),
    )
    await bob.page.waitForTimeout(900)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length)).toBe(0)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.incomingLikes().length)).toBe(0)
    expect(await bob.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.status, matchId)).toBe('active')

    // A fresh Love with a new likeId is accepted again, and Bob's existing Match is reused (not duplicated).
    await bobProfile.locator('[data-testid="profile-love-btn"]').click()
    await expect(bobProfile.locator('[data-testid="profile-love-state"]')).toHaveText(/Loved/)
    await expect.poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length), { timeout: 20_000 }).toBe(1)
    const newLove = await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves()[0])
    expect(newLove.likeId).not.toBe(aliceLove.likeId)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.matches().length)).toBe(1)
    expect(await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves()[0].matched)).toBe(true)

    // Alice also loves Dave (unmatched) via API to exercise My Loves search/sort/filter.
    await alice.page.evaluate((pk) => window.NostrPub.dating.like(pk), davePk)
    await expect.poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length), { timeout: 20_000 }).toBe(2)
    await expect.poll(async () => await dave.page.evaluate(() => window.NostrPub.dating.receivedLoves().length), { timeout: 25_000 }).toBe(1)

    // Dave's Received Loves UI supports Send Love back, block and report controls; blocking hides the sender.
    await dave.page.locator('[data-testid="dating-tab-likes"]').click()
    const daveReceivedSection = dave.page.locator('[data-testid="dating-likes"]')
    const daveReceivedCard = daveReceivedSection.locator('[data-testid="dating-discover-card"]', { hasText: 'Alice Lover' }).first()
    await expect(daveReceivedCard).toBeVisible({ timeout: 15_000 })
    await expect(daveReceivedCard.locator('[data-testid="dating-like-back"]')).toBeVisible()
    await expect(daveReceivedCard.locator('[data-testid="dating-received-report"]')).toBeVisible()
    await daveReceivedCard.locator('[data-testid="dating-received-block"]').click()
    await expect.poll(async () => await dave.page.evaluate(() => window.NostrPub.dating.status().blocked), { timeout: 15_000 }).toContain(alicePk)
    await expect(daveReceivedSection.locator('[data-testid="dating-discover-card"]', { hasText: 'Alice Lover' })).toHaveCount(0)

    // Dating discovery card photo opens the shared public profile route.
    await alice.page.evaluate(() => {
      location.hash = '#/dating?tab=discover'
    })
    const bobDiscoverCard = alice.page.locator('[data-testid="dating-discover-card"]', { hasText: 'Bob Heart' }).first()
    await expect(bobDiscoverCard).toBeVisible({ timeout: 15_000 })
    await bobDiscoverCard.locator('.card-photo-btn').click()
    await expect(alice.page).toHaveURL(/#\/profile\//)
    await expect(alice.page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', bobPk)
    await alice.page.goBack()
    await expect(alice.page.locator('[data-testid="dating-discover"]')).toBeVisible({ timeout: 15_000 })

    // My Loves tab: search, sort, match-status filter, profile/dating/profile navigation, confirmation remove.
    await alice.page.evaluate(() => {
      location.hash = '#/dating?tab=loves'
    })
    const lovesSection = alice.page.locator('[data-testid="dating-loves"]')
    await expect(lovesSection).toBeVisible({ timeout: 15_000 })
    const loveRows = lovesSection.locator('.love-row')
    await expect(loveRows).toHaveCount(2)
    await expect(lovesSection.locator('[data-testid="dating-loves-count"]')).toContainText('2 active Loves')
    const rowFor = (pk: string) => lovesSection.locator(`.love-row[data-pubkey="${pk}"]`)
    await expect(rowFor(bobPk)).toContainText('Bob Heart')
    await expect(rowFor(davePk)).toContainText('Dave Discovery')

    await lovesSection.locator('[data-testid="dating-loves-search"]').fill('Dave')
    await expect(loveRows).toHaveCount(1)
    await expect(rowFor(davePk)).toBeVisible()
    await lovesSection.locator('[data-testid="dating-loves-search"]').fill('')
    await expect(loveRows).toHaveCount(2)

    await lovesSection.locator('[data-testid="dating-loves-filter"]').selectOption('matched')
    await expect(loveRows).toHaveCount(1)
    await expect(rowFor(bobPk)).toBeVisible()
    await lovesSection.locator('[data-testid="dating-loves-filter"]').selectOption('unmatched')
    await expect(loveRows).toHaveCount(1)
    await expect(rowFor(davePk)).toBeVisible()
    await lovesSection.locator('[data-testid="dating-loves-filter"]').selectOption('all')
    await expect(loveRows).toHaveCount(2)

    await lovesSection.locator('[data-testid="dating-loves-sort"]').selectOption('oldest')
    await expect(loveRows.first()).toHaveAttribute('data-pubkey', bobPk)
    await lovesSection.locator('[data-testid="dating-loves-sort"]').selectOption('recent')
    await expect(loveRows.first()).toHaveAttribute('data-pubkey', davePk)

    // Open Dave's public profile from My Loves, then return to My Loves.
    await rowFor(davePk).locator('[data-testid="dating-love-public-profile"]').click()
    await expect(alice.page).toHaveURL(/#\/profile\//)
    await expect(alice.page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', davePk)
    await alice.page.goBack()
    await expect(lovesSection).toBeVisible({ timeout: 15_000 })
    await expect(rowFor(davePk)).toBeVisible()

    // Open Dating details modal from My Loves.
    await rowFor(davePk).locator('[data-testid="dating-love-dating-profile"]').click()
    const datingDetailModal = alice.page.locator('.modal')
    await expect(datingDetailModal).toBeVisible()
    await expect(datingDetailModal).toContainText('Dave likes chess and tea')
    await datingDetailModal.getByRole('button', { name: 'Close dialog' }).click()
    await expect(datingDetailModal).toHaveCount(0)

    // Remove Dave's Love with confirmation (first click arms, second removes); Bob's Match remains.
    await rowFor(davePk).locator('[data-testid="dating-love-remove"]').click()
    await expect(rowFor(davePk).locator('[data-testid="dating-love-remove"]')).toContainText('Confirm Remove Love')
    await expect(loveRows).toHaveCount(2)
    await rowFor(davePk).locator('[data-testid="dating-love-remove"]').click()
    await expect(loveRows).toHaveCount(1)
    await expect(rowFor(davePk)).toHaveCount(0)
    await expect.poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().length), { timeout: 20_000 }).toBe(1)
    await expect.poll(async () => await dave.page.evaluate(() => window.NostrPub.dating.receivedLoves().length), { timeout: 20_000 }).toBe(0)
    await dave.page.evaluate((pk) => window.NostrPub.dating.unblock(pk), alicePk)
    await dave.page.waitForTimeout(300)
    // Unlike is still processed while the receiver has blocked the sender, so unblocking never restores old Love.
    expect(await dave.page.evaluate(() => window.NostrPub.dating.receivedLoves().length)).toBe(0)
    expect(await alice.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.status, matchId)).toBe('active')

    // Open Bob's match chat from My Loves.
    await rowFor(bobPk).locator('[data-testid="dating-love-open-chat"]').click()
    await expect(alice.page.locator('[data-testid="dating-chat-input"]')).toBeVisible({ timeout: 15_000 })

    // Received Loves management UI for Bob: matched state, open chat, profile/detail, report; no duplicate Send Love back.
    await bob.page.locator('[data-testid="dating-tab-likes"]').click()
    const receivedSection = bob.page.locator('[data-testid="dating-likes"]')
    await expect(receivedSection).toBeVisible()
    const bobReceivedCard = receivedSection.locator('[data-testid="dating-discover-card"]', { hasText: 'Alice Lover' }).first()
    await expect(bobReceivedCard).toBeVisible({ timeout: 15_000 })
    await expect(bobReceivedCard).toContainText('Matched')
    await expect(bobReceivedCard.locator('[data-testid="dating-like-back"]')).toHaveCount(0)
    await expect(bobReceivedCard.locator('[data-testid="dating-received-open-chat"]')).toBeVisible()
    await expect(bobReceivedCard.locator('[data-testid="dating-received-block"]')).toBeVisible()
    await bobReceivedCard.locator('[data-testid="dating-received-report"]').click()
    await expect(bob.page.locator('.modal')).toBeVisible()
    await bob.page.locator('.modal').getByRole('button', { name: 'Close dialog' }).click()
    await expect(bob.page.locator('.modal')).toHaveCount(0)
    await bobReceivedCard.locator('[data-testid="dating-received-public-profile"]').click()
    await expect(bob.page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', alicePk)
    await bob.page.goBack()
    await expect(receivedSection).toBeVisible()
    await bobReceivedCard.locator('[data-testid="dating-received-detail"]').click()
    await expect(bob.page.locator('.modal')).toContainText('Alice updated bio for discovery')
    await bob.page.locator('.modal').getByRole('button', { name: 'Close dialog' }).click()
    await bobReceivedCard.locator('[data-testid="dating-dismiss-love"]').click()
    await expect.poll(async () => await bob.page.evaluate(() => window.NostrPub.dating.receivedLoves().length), { timeout: 15_000 }).toBe(0)
    expect(await bob.page.evaluate((id) => window.NostrPub.dating.match(id)?.match.status, matchId)).toBe('active')

    // Blocked users cannot interact even via a direct public profile URL.
    await alice.page.evaluate((pk) => window.NostrPub.dating.block(pk), davePk)
    await alice.page.evaluate((npub) => {
      location.hash = `#/profile/${npub}`
    }, daveNpub)
    const blockedDaveProfile = alice.page.locator('[data-testid="public-profile-page"]')
    await expect(blockedDaveProfile).toHaveAttribute('data-profile-pubkey', davePk)
    await expect(blockedDaveProfile.locator('[data-testid="profile-love-btn"]')).toBeDisabled()
    await expect(blockedDaveProfile.locator('[data-testid="profile-love-btn"]')).toHaveAttribute('title', /Unblock/)
    const blockedDirectLike = await alice.page.evaluate(async (pk) => {
      try {
        await window.NostrPub.dating.like(pk)
        return 'ok'
      } catch (err) {
        return (err as Error).message
      }
    }, davePk)
    expect(blockedDirectLike).toContain('Unblock')
    await alice.page.evaluate((pk) => window.NostrPub.dating.unblock(pk), davePk)

    // Private Love lists/state are never in public events and remain encrypted.
    const privateEvents = await relayEvents(request, 30091)
    expect(JSON.stringify(privateEvents)).not.toContain('Bob Heart')
    expect(JSON.stringify(privateEvents)).not.toContain('Dave Discovery')
    expect(JSON.stringify(privateEvents)).not.toContain('Alice Lover')
    const publicProfiles = await relayEvents(request, 30090)
    expect(JSON.stringify(publicProfiles)).not.toContain('Bob secret private note')
    expect(JSON.stringify(publicProfiles)).not.toContain('1988-05-05')
    expect(JSON.stringify(publicProfiles)).not.toContain('Carol hidden bio')

    // Reload persistence: Alice still has exactly one active outgoing Love (Bob) in My Loves.
    await alice.page.reload()
    await alice.page.waitForSelector('.topbar')
    await expect
      .poll(async () => await alice.page.evaluate(() => window.NostrPub.dating.outgoingLoves().map((l: { peerPubkey: string }) => l.peerPubkey)), { timeout: 25_000 })
      .toEqual([bobPk])

    const relevantErrors = (client: Client) => client.errors.filter((e) => !/coingecko|ERR_FAILED|CORS|Access to fetch|127\.0\.0\.1:1|WebSocket/.test(e))
    expect(relevantErrors(alice)).toEqual([])
    expect(relevantErrors(bob)).toEqual([])
    expect(relevantErrors(carol)).toEqual([])
    expect(relevantErrors(dave)).toEqual([])
    for (const client of [alice, bob, carol, dave]) await client.context.close()
  })
})
