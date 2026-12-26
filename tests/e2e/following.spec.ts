import { expect, test, type APIRequestContext } from '@playwright/test'
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, type Event, type EventTemplate } from 'nostr-tools'
import WebSocket from 'ws'
import { FAST, newClient, relayEvents, resetRelay, type Client } from './helpers'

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

async function publishExternalIdentity(opts: {
  name: string
  displayName: string
  nip05?: string
  about?: string
  picture?: string
}): Promise<{ sk: Uint8Array; pk: string; npub: string }> {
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
        picture: opts.picture ?? '',
        nip05: opts.nip05 ?? '',
      }),
    }),
  )
  return { sk, pk, npub: nip19.npubEncode(pk) }
}

async function publishKind3(
  sk: Uint8Array,
  tags: string[][],
  opts: { createdAt?: number; content?: string } = {},
): Promise<Event> {
  const event = signed(sk, {
    kind: 3,
    created_at: opts.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: opts.content ?? '',
  })
  await publishToRelay(event)
  return event
}

async function pubkey(client: Client): Promise<string> {
  return await client.page.evaluate(() => window.NostrPub.identity.getPublicKey())
}

async function viewerSecret(client: Client): Promise<Uint8Array> {
  const nsec = await client.page.evaluate(() => window.NostrPub.identity.exportNsec())
  return (nip19.decode(nsec) as { data: Uint8Array }).data
}

async function latestKind3For(request: APIRequestContext, author: string): Promise<Event | undefined> {
  const events = (await relayEvents(request, 3)).filter((ev) => ev.pubkey === author) as unknown as Event[]
  return events.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0]
}

test.describe('Universal profiles and native Kind 3 Following', () => {
  test('displays any user\'s Kind 3 Following list with metadata, NIP-05, live refresh, pagination and empty/unavailable states', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const base = Math.floor(Date.now() / 1000)

    const alice = await publishExternalIdentity({
      name: 'alice',
      displayName: 'Alice Author',
      about: 'Publishes a public contact list',
      nip05: 'alice@example.com',
    })
    const bob = await publishExternalIdentity({
      name: 'bob',
      displayName: 'Bob Builder',
      about: 'Verified contact',
      nip05: 'bob@example.com',
      picture:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2Z2sAAAAASUVORK5CYII=',
    })
    const carolSk = generateSecretKey()
    const carolPk = getPublicKey(carolSk)
    const dave = await publishExternalIdentity({ name: 'dave', displayName: 'Dave Discovered' })
    const emptyUser = await publishExternalIdentity({ name: 'empty', displayName: 'Empty Follower' })
    const missingUser = await publishExternalIdentity({ name: 'missing', displayName: 'No Contact List' })
    const errorUser = await publishExternalIdentity({ name: 'error', displayName: 'Unavailable Target' })

    const originalContent = JSON.stringify({ 'wss://relay.example': { read: true, write: true } })
    await publishKind3(
      alice.sk,
      [
        ['p', bob.pk, 'wss://relay.example', 'Bobby Original'],
        ['p', bob.pk, '', 'Duplicate Bob'],
        ['p', carolPk, '', 'Carol Petname'],
        ['relay', 'wss://relay.example'],
        ['x-extra', 'preserve'],
      ],
      { createdAt: base, content: originalContent },
    )
    await publishKind3(emptyUser.sk, [], { createdAt: base + 1 })
    await publishKind3(errorUser.sk, [['p', bob.pk], ['p', carolPk]], { createdAt: base + 2 })

    const viewer = await newClient(browser, FAST, '#/social')
    const page = viewer.page
    await viewer.context.route('https://example.com/.well-known/nostr.json*', async (route) => {
      const name = new URL(route.request().url()).searchParams.get('name') ?? ''
      const names: Record<string, string> = { alice: alice.pk, bob: bob.pk, dave: dave.pk }
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
        body: JSON.stringify({ names: name in names ? { [name]: names[name] } : {} }),
      })
    })

    // Open a profile that the viewer does not follow using its npub.
    await page.goto(`/${FAST}#/profile/${alice.npub}`)
    await page.waitForSelector('.topbar')
    const aliceProfile = page.locator('[data-testid="public-profile-page"]')
    await expect(aliceProfile).toHaveAttribute('data-profile-pubkey', alice.pk)
    await expect(aliceProfile.locator('[data-testid="profile-follow-btn"]')).toContainText('Follow')
    await aliceProfile.locator('[data-testid="profile-tab-following"]').click()
    const followingSection = aliceProfile.locator('[data-testid="profile-following-section"]')
    await expect(followingSection).toBeVisible()
    await expect(followingSection).toContainText('Following')
    await expect(followingSection.locator('[data-testid="profile-following-list-count"]')).toContainText('2 contacts')
    const rows = followingSection.locator('[data-testid="profile-following-row"]')
    await expect(rows).toHaveCount(2)

    const bobRow = rows.filter({ has: page.locator(`[data-pubkey="${bob.pk}"]`) }).first()
    const bobRowByText = rows.filter({ hasText: 'Bob Builder' })
    await expect(bobRowByText).toContainText('@bob')
    await expect(bobRowByText).toContainText('npub1')
    await expect(bobRowByText.locator('[data-testid="profile-row-nip05-verified"]')).toContainText('bob@example.com', { timeout: 15_000 })
    await expect(bobRowByText.locator('.profile-avatar img')).toBeVisible()
    void bobRow

    // Contact without Kind 0 metadata falls back to the Kind 3 petname + npub.
    const carolRow = rows.filter({ hasText: 'Carol Petname' })
    await expect(carolRow).toBeVisible()
    await expect(carolRow).toContainText('npub1')
    await expect(carolRow.locator('[data-testid="profile-row-nip05-verified"]')).toHaveCount(0)

    // Opening a contact profile and navigating back restores the Following tab context.
    await bobRowByText.locator('[data-testid="profile-following-profile-link"]').click()
    await expect(page).toHaveURL(new RegExp(`#/profile/${bob.npub}`))
    await expect(page.locator('[data-testid="public-profile-page"]')).toHaveAttribute('data-profile-pubkey', bob.pk)
    await page.goBack()
    await expect(aliceProfile).toHaveAttribute('data-profile-pubkey', alice.pk)
    await expect(aliceProfile.locator('[data-testid="profile-tab-following"]')).toHaveAttribute('aria-current', 'page')
    await expect(followingSection.locator('[data-testid="profile-following-row"]')).toHaveCount(2)

    // A newer Kind 3 event for the viewed profile refreshes the list live without reload.
    await publishKind3(
      alice.sk,
      [
        ['p', bob.pk, 'wss://relay.example', 'Bobby Original'],
        ['p', carolPk, '', 'Carol Petname'],
        ['p', dave.pk, '', 'Dave Pet'],
        ['relay', 'wss://relay.example'],
      ],
      { createdAt: base + 10, content: originalContent },
    )
    await expect(followingSection.locator('[data-testid="profile-following-row"]')).toHaveCount(3, { timeout: 15_000 })
    await expect(followingSection).toContainText('Dave Discovered')
    await expect(followingSection.locator('[data-testid="profile-following-list-count"]')).toContainText('3 contacts')

    // Large list is incrementally rendered and can be expanded.
    const generated = Array.from({ length: 23 }, () => {
      const pk = getPublicKey(generateSecretKey())
      return ['p', pk] as string[]
    })
    const manyTags = [
      ['p', bob.pk, 'wss://relay.example', 'Bobby Original'],
      ['p', carolPk, '', 'Carol Petname'],
      ['p', dave.pk, '', 'Dave Pet'],
      ...generated,
    ]
    await publishKind3(alice.sk, manyTags, { createdAt: base + 20, content: originalContent })
    await expect(followingSection.locator('[data-testid="profile-following-row"]')).toHaveCount(24, { timeout: 15_000 })
    await expect(followingSection.locator('[data-testid="profile-following-list-count"]')).toContainText('26 contacts')
    await followingSection.locator('[data-testid="profile-following-load-more"]').click()
    await expect(followingSection.locator('[data-testid="profile-following-row"]')).toHaveCount(26)
    await expect(followingSection.locator('[data-testid="profile-following-load-more"]')).toHaveCount(0)

    // The Following list is responsive on mobile without page-level horizontal overflow.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(150)
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))
    expect(overflow.doc).toBeLessThanOrEqual(overflow.viewport + 2)
    await page.setViewportSize({ width: 1280, height: 900 })

    // Published empty Kind 3 list and missing Kind 3 list have distinct empty states.
    await page.goto(`/${FAST}#/profile/${emptyUser.npub}`)
    await page.waitForSelector('.topbar')
    await page.locator('[data-testid="profile-tab-following"]').click()
    await expect(page.locator('[data-testid="profile-following-empty"]')).toContainText('published an empty Kind 3 contact list', { timeout: 15_000 })
    await expect(page.locator('[data-testid="profile-following-list-count"]')).toContainText('0 contacts')

    await page.goto(`/${FAST}#/profile/${missingUser.npub}`)
    await page.waitForSelector('.topbar')
    await page.locator('[data-testid="profile-tab-following"]').click()
    await expect(page.locator('[data-testid="profile-following-empty"]')).toContainText('No Kind 3 contact list was found', { timeout: 15_000 })

    // Unavailable relay read path shows an error state with Retry instead of a silent empty list.
    await page.evaluate(() => {
      window.NostrPub.relays.update('ws://127.0.0.1:7777', { read: false, write: false, enabled: false })
    })
    await page.goto(`/${FAST}#/profile/${errorUser.npub}`)
    await page.waitForSelector('.topbar')
    await page.locator('[data-testid="profile-tab-following"]').click()
    await expect(page.locator('[data-testid="profile-following-error"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('[data-testid="profile-following-empty"]')).toHaveCount(0)
    await page.evaluate(() => {
      window.NostrPub.relays.update('ws://127.0.0.1:7777', { read: true, write: true, enabled: true })
    })
    await page.waitForTimeout(300)
    const retry = page.locator('[data-testid="profile-following-retry"]')
    if (await retry.count()) await retry.click().catch(() => undefined)
    await expect(page.locator('[data-testid="profile-following-row"]')).toHaveCount(2, { timeout: 20_000 })
    await expect(page.locator('[data-testid="profile-following-error"]')).toHaveCount(0)

    await viewer.context.close()
  })

  test('Follow/Unfollow through Kind 3 updates own My Following list, metadata, search, feed and Messenger with failure rollback', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const base = Math.floor(Date.now() / 1000)
    const alice = await publishExternalIdentity({
      name: 'alice',
      displayName: 'Alice Author',
      nip05: 'alice@example.com',
      about: 'Followed through Kind 3',
    })
    const bob = await publishExternalIdentity({ name: 'bob', displayName: 'Bob Builder', about: 'Failure retry target' })
    const legacy = await publishExternalIdentity({ name: 'legacy', displayName: 'Legacy Pal' })
    await publishToRelay(
      signed(alice.sk, {
        kind: 1,
        created_at: base,
        tags: [],
        content: 'Alice follow-sync note',
      }),
    )

    const viewer = await newClient(browser, FAST, '#/social')
    const page = viewer.page
    const viewerPk = await pubkey(viewer)
    const viewerNpub = nip19.npubEncode(viewerPk)
    const viewerSk = await viewerSecret(viewer)
    await viewer.context.route('https://example.com/.well-known/nostr.json*', async (route) => {
      const name = new URL(route.request().url()).searchParams.get('name') ?? ''
      const names: Record<string, string> = { alice: alice.pk, bob: bob.pk, legacy: legacy.pk }
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
        body: JSON.stringify({ names: name in names ? { [name]: names[name] } : {} }),
      })
    })

    // Pre-existing Kind 3 with relay hint, petname, extra metadata, relay tag and content.
    const originalContent = JSON.stringify({ 'wss://relay.example': { read: true, write: true } })
    await publishKind3(
      viewerSk,
      [
        ['p', legacy.pk, 'wss://relay.example', 'Legacy Nickname', 'extra-value'],
        ['relay', 'wss://relay.example'],
        ['x-keep', 'yes'],
      ],
      { createdAt: base + 5, content: originalContent },
    )
    await expect
      .poll(async () => await page.evaluate(() => window.NostrPub.profile.following().length), { timeout: 20_000 })
      .toBe(1)

    // Own profile exposes the manageable My Following list.
    await page.locator('[data-testid="topbar-my-profile"]').click()
    const ownProfile = page.locator('[data-testid="public-profile-page"]')
    await expect(ownProfile).toHaveAttribute('data-profile-pubkey', viewerPk)
    await ownProfile.locator('[data-testid="profile-tab-following"]').click()
    const ownFollowing = ownProfile.locator('[data-testid="profile-following-section"]')
    await expect(ownFollowing).toContainText('My Following')
    await expect(ownFollowing.locator('[data-testid="profile-following-row"]')).toHaveCount(1)
    await expect(ownFollowing).toContainText('Legacy Pal')
    await expect(ownFollowing.locator('[data-testid="profile-following-status"]')).toContainText('Following')
    await expect(ownFollowing.locator('[data-testid="profile-following-unfollow"]')).toBeVisible()

    // Follow Alice from her profile (not in the contact list before).
    await page.goto(`/${FAST}#/profile/${alice.npub}`)
    await page.waitForSelector('.topbar')
    const aliceProfile = page.locator('[data-testid="public-profile-page"]')
    await expect(aliceProfile).toHaveAttribute('data-profile-pubkey', alice.pk)
    const followButton = aliceProfile.locator('[data-testid="profile-follow-btn"]')
    await expect(followButton).toContainText('Follow')
    await followButton.click()
    await expect(followButton).toContainText('Unfollow', { timeout: 20_000 })
    await expect.poll(async () => await page.evaluate((pk) => window.NostrPub.profile.isFollowing(pk), alice.pk), { timeout: 20_000 }).toBe(true)

    // Published Kind 3 preserves legacy contact metadata, relay tags and content while adding Alice.
    const afterFollow = await latestKind3For(request, viewerPk)
    expect(afterFollow).toBeTruthy()
    expect(afterFollow!.tags).toContainEqual(['p', legacy.pk, 'wss://relay.example', 'Legacy Nickname', 'extra-value'])
    expect(afterFollow!.tags).toContainEqual(['p', alice.pk, '', 'Alice Author'])
    expect(afterFollow!.tags).toContainEqual(['relay', 'wss://relay.example'])
    expect(afterFollow!.tags).toContainEqual(['x-keep', 'yes'])
    expect(afterFollow!.content).toBe(originalContent)

    // Search result, Social Subscriptions feed and Messenger contact list reflect the shared Kind 3 state.
    await page.evaluate(() => {
      location.hash = '#/social'
    })
    await page.waitForSelector('.social-view')
    await expect(page.locator('[data-testid="social-feed-tab-following"] .count-pill')).toHaveText('2')
    await page.locator('[data-testid="social-search-input"]').fill('Alice Author')
    await page.locator('[data-testid="social-search-btn"]').click()
    const searchResult = page.locator('[data-testid="social-search-user"]', { hasText: 'Alice Author' }).first()
    await expect(searchResult).toBeVisible({ timeout: 20_000 })
    await expect(searchResult.locator('[data-testid="social-search-following-badge"]')).toContainText('Following')
    await page.locator('[data-testid="social-search-results"]').getByLabel('Close search').click()
    await page.locator('[data-testid="social-feed-tab-following"]').click()
    await expect(page.locator('.social-post', { hasText: 'Alice follow-sync note' })).toBeVisible({ timeout: 25_000 })

    await page.locator('.nav-tab', { hasText: 'Messenger' }).click()
    await expect(page.locator('.messenger-view')).toBeVisible()
    await expect(page.locator('.contact-item', { hasText: 'Alice Author' })).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.contact-item', { hasText: 'Legacy Nickname' })).toBeVisible()

    // Own My Following list updates immediately and Unfollow synchronizes all interfaces.
    await page.locator('[data-testid="topbar-my-profile"]').click()
    await ownProfile.locator('[data-testid="profile-tab-following"]').click()
    const ownRows = ownFollowing.locator('[data-testid="profile-following-row"]')
    await expect(ownRows).toHaveCount(2, { timeout: 15_000 })
    const aliceOwnRow = ownRows.filter({ hasText: 'Alice Author' }).first()
    await expect(aliceOwnRow.locator('[data-testid="profile-following-unfollow"]')).toBeVisible()
    await aliceOwnRow.locator('[data-testid="profile-following-unfollow"]').click()
    await expect(ownRows).toHaveCount(1, { timeout: 20_000 })
    await expect(ownFollowing).not.toContainText('Alice Author')
    const afterUnfollow = await latestKind3For(request, viewerPk)
    expect(afterUnfollow!.tags.some((t) => t[0] === 'p' && t[1] === alice.pk)).toBe(false)
    expect(afterUnfollow!.tags).toContainEqual(['p', legacy.pk, 'wss://relay.example', 'Legacy Nickname', 'extra-value'])
    expect(afterUnfollow!.tags).toContainEqual(['relay', 'wss://relay.example'])
    expect(afterUnfollow!.content).toBe(originalContent)

    await page.evaluate(() => {
      location.hash = '#/social'
    })
    await page.waitForSelector('.social-view')
    await expect(page.locator('[data-testid="social-feed-tab-following"] .count-pill')).toHaveText('1')
    await page.locator('[data-testid="social-search-input"]').fill('Alice Author')
    await page.locator('[data-testid="social-search-btn"]').click()
    const searchResultAfter = page.locator('[data-testid="social-search-user"]', { hasText: 'Alice Author' }).first()
    await expect(searchResultAfter).toBeVisible({ timeout: 20_000 })
    await expect(searchResultAfter.locator('[data-testid="social-search-following-badge"]')).toHaveCount(0)
    await page.locator('[data-testid="social-search-results"]').getByLabel('Close search').click()
    await page.locator('.nav-tab', { hasText: 'Messenger' }).click()
    await expect(page.locator('.messenger-view')).toBeVisible()
    await expect(page.locator('.contact-item', { hasText: 'Alice Author' })).toHaveCount(0)
    await expect(page.locator('.contact-item', { hasText: 'Legacy Nickname' })).toBeVisible()

    // Publishing failure rolls back the Follow button/state and surfaces a clear error; retry succeeds.
    await page.evaluate((npub) => {
      location.hash = `#/profile/${npub}`
    }, bob.npub)
    const bobProfile = page.locator('[data-testid="public-profile-page"]')
    await expect(bobProfile).toHaveAttribute('data-profile-pubkey', bob.pk)
    const bobFollowButton = bobProfile.locator('[data-testid="profile-follow-btn"]')
    await request.post('http://127.0.0.1:7777/control', { data: { rejectPublishes: true } })
    await bobFollowButton.click()
    await expect(bobProfile.locator('[data-testid="profile-error"]')).toContainText(/No relay accepted/i, { timeout: 20_000 })
    await expect(bobFollowButton).toContainText('Follow')
    expect(await page.evaluate((pk) => window.NostrPub.profile.isFollowing(pk), bob.pk)).toBe(false)
    const afterFailure = await latestKind3For(request, viewerPk)
    expect(afterFailure!.tags.some((t) => t[0] === 'p' && t[1] === bob.pk)).toBe(false)
    await request.post('http://127.0.0.1:7777/control', { data: { rejectPublishes: false } })
    await bobFollowButton.click()
    await expect(bobFollowButton).toContainText('Unfollow', { timeout: 20_000 })
    expect(await page.evaluate((pk) => window.NostrPub.profile.isFollowing(pk), bob.pk)).toBe(true)

    // Petname update preserves relay hint, extra p-tag columns, other contacts and Kind 3 content/tags.
    await page.evaluate(async (pk) => {
      await window.NostrPub.profile.setPetname(pk, 'Legacy Updated')
    }, legacy.pk)
    const afterPetname = await latestKind3For(request, viewerPk)
    expect(afterPetname!.tags).toContainEqual(['p', legacy.pk, 'wss://relay.example', 'Legacy Updated', 'extra-value'])
    expect(afterPetname!.tags).toContainEqual(['p', bob.pk, '', 'Bob Builder'])
    expect(afterPetname!.tags).toContainEqual(['relay', 'wss://relay.example'])
    expect(afterPetname!.content).toBe(originalContent)

    // Unfollowing everyone shows the useful empty state and publishes an empty p-tag list.
    await page.locator('[data-testid="topbar-my-profile"]').click()
    await expect(ownProfile).toHaveAttribute('data-profile-pubkey', viewerPk)
    await ownProfile.locator('[data-testid="profile-tab-following"]').click()
    let remaining = await ownRows.count()
    while (remaining > 0) {
      await ownRows.first().locator('[data-testid="profile-following-unfollow"]').click()
      remaining--
      await expect(ownRows).toHaveCount(remaining, { timeout: 20_000 })
    }
    await expect(page.locator('[data-testid="profile-following-empty"]')).toContainText('You are not following anyone yet')
    const finalEmpty = await latestKind3For(request, viewerPk)
    expect(finalEmpty!.tags.some((t) => t[0] === 'p')).toBe(false)
    expect(finalEmpty!.tags).toContainEqual(['relay', 'wss://relay.example'])
    expect(finalEmpty!.content).toBe(originalContent)

    await viewer.context.close()
  })
})
