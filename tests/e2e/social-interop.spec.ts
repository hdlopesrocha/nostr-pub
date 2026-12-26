import { expect, test, type APIRequestContext, type Browser } from '@playwright/test'
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type EventTemplate } from 'nostr-tools'
import WebSocket from 'ws'
import { FAST, newClient, relayEvents, resetRelay } from './helpers'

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

async function pollLatestKind3(
  request: APIRequestContext,
  actorPubkey: string,
  predicate: (event: Awaited<ReturnType<typeof relayEvents>>[number]) => boolean,
): Promise<void> {
  await expect
    .poll(async () => {
      const events = (await relayEvents(request, 3)).filter((event) => event.pubkey === actorPubkey)
      return events.length > 0 && predicate(events[0])
    })
    .toBe(true)
}

test.describe('Interoperable Nostr social client', () => {
  test('reads foreign kind-1 notes without app hashtags, switches Global/Following, follows/unfollows and uses standard interactions', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)

    const alice = await publishExternalIdentity({
      name: 'alice',
      displayName: 'Alice Foreign',
      about: 'Writes notes from another Nostr client.',
      website: 'https://alice.example/',
      nip05: 'alice@example.com',
      lud16: 'alice@wallet.example',
    })
    const carol = await publishExternalIdentity({ name: 'carol', displayName: 'Carol Untagged' })

    const aliceNote = await publishForeignNote(alice.sk, 'Foreign client note about interoperable relays', {
      tags: [['t', 'interop']],
    })
    const carolNote = await publishForeignNote(carol.sk, 'Completely untagged note from another client')

    const viewer = await newClient(browser, FAST, '#/social')
    const page = viewer.page

    // NIP-05 domain verification for the foreign profile.
    await viewer.context.route('https://example.com/.well-known/nostr.json*', async (route) => {
      await route.fulfill({
        status: 200,
        headers: {
          'content-type': 'application/json',
          'access-control-allow-origin': '*',
        },
        body: JSON.stringify({ names: { alice: alice.pk } }),
      })
    })

    // NIP-57 LNURL-pay endpoints for the Zap dialog.
    const invoice = `lnbc1${'q'.repeat(120)}`
    await viewer.context.route('https://wallet.example/**', async (route) => {
      const req = route.request()
      if (req.method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-methods': 'GET, OPTIONS',
            'access-control-allow-headers': '*',
          },
        })
        return
      }
      const url = req.url()
      if (url.includes('/.well-known/lnurlp/alice')) {
        await route.fulfill({
          status: 200,
          headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
          body: JSON.stringify({
            callback: 'https://wallet.example/callback',
            minSendable: 1000,
            maxSendable: 1_000_000_000,
            allowsNostr: true,
            nostrPubkey: carol.pk,
            metadata: '[["text/plain","Alice Foreign"]]',
          }),
        })
        return
      }
      if (url.startsWith('https://wallet.example/callback')) {
        await route.fulfill({
          status: 200,
          headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
          body: JSON.stringify({ pr: invoice }),
        })
        return
      }
      await route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '{}' })
    })

    // Default feed is Subscriptions (followed accounts): global notes are NOT shown until the Global tab is opened.
    await expect(page.locator('.social-view')).toBeVisible()
    await expect(page.locator('[data-testid="social-feed-tab-following"]')).toHaveClass(/active/)
    await expect(page.locator('[data-testid="social-feed-tab-following"]')).toContainText('Subscriptions')
    await expect(page.locator('[data-testid="social-following-empty"]')).toBeVisible({ timeout: 25_000 })
    await expect(page.locator(`.social-post[data-event-id="${aliceNote.id}"]`)).toHaveCount(0)
    await expect(page.locator(`.social-post[data-event-id="${carolNote.id}"]`)).toHaveCount(0)

    // Global tab explicitly shows ordinary foreign notes with zero app hashtags.
    await page.locator('[data-testid="social-feed-tab-global"]').click()
    await expect(page.locator('[data-testid="social-feed-tab-global"]')).toHaveClass(/active/)
    await expect(page.locator('[data-testid="social-feed"]')).toHaveAttribute('data-active-feed', 'global')
    const aliceCard = page.locator(`.social-post[data-event-id="${aliceNote.id}"]`)
    const carolCard = page.locator(`.social-post[data-event-id="${carolNote.id}"]`)
    await expect(aliceCard).toBeVisible({ timeout: 25_000 })
    await expect(carolCard).toBeVisible({ timeout: 25_000 })
    await expect(aliceCard.locator('.post-body')).toContainText('Foreign client note about interoperable relays')
    await expect(carolCard.locator('.post-body')).toContainText('Completely untagged note from another client')
    // Foreign profile metadata is resolved and rendered.
    await expect(aliceCard).toContainText('Alice Foreign')

    // Local cached search plus hashtag search fallback.
    await page.locator('[data-testid="social-search-input"]').fill('interoperable relays')
    await page.locator('[data-testid="social-search-btn"]').click()
    await expect(page.locator('[data-testid="social-search-results"]')).toBeVisible()
    await expect(page.locator('[data-testid="social-search-post"]', { hasText: 'Foreign client note' })).toBeVisible()
    await page.locator('[data-testid="social-search-results"]').getByLabel('Close search').click()
    await page.locator('[data-testid="social-search-input"]').fill('#interop')
    await page.locator('[data-testid="social-search-btn"]').click()
    await expect(page.locator('[data-testid="social-search-post"]', { hasText: 'Foreign client note' })).toBeVisible()
    await page.locator('[data-testid="social-search-results"]').getByLabel('Close search').click()

    // Public profile route: metadata, NIP-05 verification, notes, follow/unfollow.
    await aliceCard.locator('.post-author').click()
    await expect(page).toHaveURL(/#\/profile\//)
    const profilePage = page.locator('[data-testid="public-profile-page"]')
    await expect(profilePage).toBeVisible()
    await expect(profilePage.locator('[data-testid="profile-nip05-verified"]')).toContainText('alice@example.com', {
      timeout: 15_000,
    })
    await expect(profilePage.locator('.profile-links a')).toContainText('https://alice.example/')
    await expect(profilePage.locator('.profile-links')).toContainText('alice@wallet.example')
    await expect(profilePage.locator('.profile-post', { hasText: 'Foreign client note about interoperable relays' })).toBeVisible()
    await profilePage.locator('[data-testid="profile-follow-btn"]').click()
    await expect(profilePage.locator('[data-testid="profile-follow-btn"]')).toContainText('Unfollow')
    const viewerPk = await page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    await pollLatestKind3(request, viewerPk, (event) =>
      event.tags.some((tag) => tag[0] === 'p' && tag[1] === alice.pk) &&
      event.tags.some((tag) => tag[0] === 't' && tag[1] === 'nostr-pub'),
    )
    const viewerNpub = await page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    expect((await page.evaluate(() => window.NostrWebRTC.messenger.contacts())).some((c) => c.pubkey === alice.pk)).toBe(true)
    await page.locator('[data-testid="profile-back-social-btn"]').click()
    await expect(page.locator('.social-view')).toBeVisible()

    // Following feed displays only followed authors' notes (also without needing any app hashtag).
    await expect(page.locator('[data-testid="social-feed-tab-following"] .count-pill')).toHaveText('1')
    await page.locator('[data-testid="social-feed-tab-following"]').click()
    await expect(page.locator('[data-testid="social-feed"]')).toHaveAttribute('data-active-feed', 'following')
    await expect(page.locator(`[data-testid="social-feed"] .social-post[data-event-id="${aliceNote.id}"]`)).toBeVisible({
      timeout: 25_000,
    })
    await expect(page.locator(`[data-testid="social-feed"] .social-post[data-event-id="${carolNote.id}"]`)).toHaveCount(0)

    // Unfollow from the public profile route; Following feed empties and kind-3 is republished without the follow.
    await page.locator(`[data-testid="social-feed"] .social-post[data-event-id="${aliceNote.id}"] .post-author`).click()
    await expect(page).toHaveURL(/#\/profile\//)
    const unfollowPage = page.locator('[data-testid="public-profile-page"]')
    await expect(unfollowPage.locator('[data-testid="profile-follow-btn"]')).toContainText('Unfollow')
    await unfollowPage.locator('[data-testid="profile-follow-btn"]').click()
    await expect(unfollowPage.locator('[data-testid="profile-follow-btn"]')).toContainText('Follow')
    await pollLatestKind3(request, viewerPk, (event) => !event.tags.some((tag) => tag[0] === 'p' && tag[1] === alice.pk))
    await page.locator('[data-testid="profile-back-social-btn"]').click()
    await expect(page.locator('.social-view')).toBeVisible()
    await expect(page.locator('[data-testid="social-following-empty"]')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-testid="social-feed-tab-following"] .count-pill')).toHaveText('0')
    await page.locator('[data-testid="social-feed-tab-global"]').click()
    await expect(page.locator('[data-testid="social-feed"]')).toHaveAttribute('data-active-feed', 'global')
    await expect(aliceCard).toBeVisible({ timeout: 20_000 })

    // NIP-25 reactions: like, change to fire (replaces the author's previous reaction), and persisted per-user summary.
    await aliceCard.locator('[data-testid="social-like-btn"]').click()
    await expect(aliceCard.locator('[data-testid="social-like-btn"]')).toContainText('1')
    await expect
      .poll(async () =>
        (await relayEvents(request, 7)).some(
          (event) =>
            event.pubkey === viewerPk &&
            event.content === '+' &&
            event.tags.some((tag) => tag[0] === 'e' && tag[1] === aliceNote.id) &&
            event.tags.some((tag) => tag[0] === 'p' && tag[1] === alice.pk),
        ),
      )
      .toBe(true)
    await aliceCard.locator('[data-testid="social-fire-btn"]').click()
    await expect(aliceCard.locator('[data-testid="social-fire-btn"]')).toContainText('1')
    await expect(aliceCard.locator('[data-testid="social-like-btn"]')).toContainText('0')
    const reactionSummary = await page.evaluate(
      (id) => window.NostrWebRTC.social.reactionSummary(id),
      aliceNote.id,
    )
    expect(reactionSummary.total).toBe(1)
    expect(reactionSummary.counts['🔥']).toBe(1)
    expect(reactionSummary.myReaction).toBe('🔥')

    // NIP-10 threaded reply.
    await aliceCard.locator('[data-testid="social-reply-btn"]').click()
    await aliceCard.locator('[data-testid="social-reply-body"]').fill('Reply from Nostr Pub')
    await aliceCard.locator('[data-testid="social-reply-submit"]').click()
    await expect(aliceCard.locator('.social-reply', { hasText: 'Reply from Nostr Pub' })).toBeVisible({ timeout: 15_000 })
    await expect
      .poll(async () =>
        (await relayEvents(request, 1)).some(
          (event) =>
            event.pubkey === viewerPk &&
            event.content === 'Reply from Nostr Pub' &&
            event.tags.some((tag) => tag[0] === 'e' && tag[1] === aliceNote.id && tag[3] === 'root') &&
            event.tags.some((tag) => tag[0] === 'p' && tag[1] === alice.pk),
        ),
      )
      .toBe(true)

    // NIP-18 repost + unrepost.
    await aliceCard.locator('[data-testid="social-repost-btn"]').click()
    await expect(aliceCard.locator('[data-testid="social-repost-btn"]')).toContainText('1')
    await expect
      .poll(async () =>
        (await relayEvents(request, 6)).some(
          (event) =>
            event.pubkey === viewerPk &&
            event.tags.some((tag) => tag[0] === 'e' && tag[1] === aliceNote.id) &&
            event.tags.some((tag) => tag[0] === 'p' && tag[1] === alice.pk),
        ),
      )
      .toBe(true)
    await aliceCard.locator('[data-testid="social-repost-btn"]').click()
    await expect(aliceCard.locator('[data-testid="social-repost-btn"]')).toContainText('0')
    await expect
      .poll(async () => (await relayEvents(request, 5)).some((event) => event.pubkey === viewerPk))
      .toBe(true)

    // NIP-51 bookmark list (kind 10003) keeps the event id; UI reflects state and API exposes it.
    await aliceCard.locator('[data-testid="social-bookmark-btn"]').click()
    await expect
      .poll(async () =>
        (await relayEvents(request, 10003)).some(
          (event) =>
            event.pubkey === viewerPk &&
            event.tags.some((tag) => tag[0] === 'e' && tag[1] === aliceNote.id),
        ),
      )
      .toBe(true)
    await expect
      .poll(async () => await page.evaluate((id) => window.NostrWebRTC.lists.isBookmarked(id), aliceNote.id))
      .toBe(true)

    // NIP-57 zap dialog requests a Lightning invoice from the recipient's LNURL-pay endpoint.
    await aliceCard.locator('[data-testid="social-zap-btn"]').click()
    const zapDialog = page.locator('.modal [data-testid="zap-dialog"]')
    await expect(zapDialog).toBeVisible()
    await zapDialog.locator('[data-testid="zap-amount-input"]').fill('21')
    await zapDialog.locator('[data-testid="zap-comment-input"]').fill('Interop zap')
    await zapDialog.locator('[data-testid="zap-create-invoice-btn"]').click()
    await expect(zapDialog.locator('[data-testid="zap-invoice"]')).toHaveText(invoice, { timeout: 15_000 })
    await expect(zapDialog).toContainText('kind-9734 zap request signed')
    await page.locator('.modal').getByLabel('Close dialog').last().click()
    await expect(zapDialog).toHaveCount(0)

    // NIP-51 mute hides the author's post; unmuting restores it.
    await carolCard.locator('[data-testid="social-mute-author-btn"]').click()
    await expect(carolCard).toHaveCount(0, { timeout: 15_000 })
    await expect
      .poll(async () =>
        (await relayEvents(request, 10000)).some(
          (event) =>
            event.pubkey === viewerPk &&
            event.tags.some((tag) => tag[0] === 'p' && tag[1] === carol.pk),
        ),
      )
      .toBe(true)
    await page.evaluate((pk) => window.NostrWebRTC.lists.unmutePubkey(pk), carol.pk)
    await expect(carolCard).toBeVisible({ timeout: 15_000 })

    // Publish a standard note from the UI, pin it (NIP-51 kind 10001) and delete it (NIP-09 kind 5).
    await page.locator('[data-testid="social-post-title"]').fill('Viewer note')
    await page.locator('[data-testid="social-post-body"]').fill('Published from the Nostr Pub composer')
    await page.locator('[data-testid="social-publish-post-btn"]').click()
    const ownCard = page.locator('.social-post', { hasText: 'Viewer note' }).first()
    await expect(ownCard).toBeVisible({ timeout: 20_000 })
    const ownEventId = (await ownCard.getAttribute('data-event-id'))!
    expect(ownEventId).toMatch(/^[0-9a-f]{64}$/)
    const ownEvent = (await relayEvents(request, 1)).find((event) => event.id === ownEventId)!
    expect(ownEvent.pubkey).toBe(viewerPk)
    expect(ownEvent.tags.some((tag) => tag[0] === 't' && tag[1] === 'nostr-pub')).toBe(true)
    await ownCard.locator('[data-testid="social-pin-btn"]').click()
    await expect
      .poll(async () =>
        (await relayEvents(request, 10001)).some(
          (event) =>
            event.pubkey === viewerPk &&
            event.tags.some((tag) => tag[0] === 'e' && tag[1] === ownEventId),
        ),
      )
      .toBe(true)
    await ownCard.locator('[data-testid="social-delete-post-btn"]').click()
    await expect(ownCard).toHaveCount(0, { timeout: 15_000 })
    await expect
      .poll(async () =>
        (await relayEvents(request, 5)).some(
          (event) =>
            event.pubkey === viewerPk &&
            event.tags.some((tag) => tag[0] === 'e' && tag[1] === ownEventId),
        ),
      )
      .toBe(true)

    // NIP-23 article publication is available through the API and persists as kind 30023.
    const article = await page.evaluate(async () => {
      return await window.NostrWebRTC.articles.publish({
        title: 'Interop article',
        summary: 'Long-form from the API',
        content: 'Article body for interoperability testing.',
        hashtags: ['nostr'],
      })
    })
    expect(article.event.kind).toBe(30023)
    expect(article.eventId).toMatch(/^[0-9a-f]{64}$/)
    expect(article.identifier).toMatch(/^article-/)
    await expect
      .poll(async () =>
        (await relayEvents(request, 30023)).some(
          (event) =>
            event.pubkey === viewerPk &&
            event.tags.some((tag) => tag[0] === 'd' && tag[1] === article.identifier),
        ),
      )
      .toBe(true)

    // Social notifications: another Nostr identity reacts to the viewer's note; the bell badge and modal merge it.
    const reactionEvent = signed(alice.sk, {
      kind: 7,
      created_at: Math.floor(Date.now() / 1000) + 5,
      tags: [
        ['e', ownEventId],
        ['p', viewerPk],
        ['k', '1'],
      ],
      content: '+',
    })
    await publishToRelay(reactionEvent)
    await expect(page.locator('[data-testid="notifications-btn"] .notif-badge')).toBeVisible({ timeout: 20_000 })
    await page.locator('[data-testid="notifications-btn"]').click()
    const notificationsModal = page.locator('.modal').filter({ hasText: 'Notifications' })
    await expect(notificationsModal).toBeVisible()
    const reactionNotification = notificationsModal.locator('[data-notification-type="reaction"]')
    await expect(reactionNotification).toHaveCount(1)
    await expect(reactionNotification).toContainText('reacted')
    await expect(reactionNotification).toContainText('Alice Foreign')
    await notificationsModal.getByLabel('Close dialog').click()
    expect(viewer.errors.filter((e) => !/coingecko|ERR_FAILED|CORS|Access to fetch|Failed to load resource/i.test(e))).toEqual([])

    await viewer.context.close()
  })

  test('mobile viewport keeps Global/Following tabs, composer and interactions usable', async ({ browser, request }) => {
    test.setTimeout(120_000)
    await resetRelay(request)
    const author = await publishExternalIdentity({ name: 'mobile', displayName: 'Mobile Author' })
    const note = await publishForeignNote(author.sk, 'Mobile foreign note without hashtags')

    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    await context.addInitScript(() => {
      try {
        localStorage.setItem('nw.v1.relays', JSON.stringify(['ws://127.0.0.1:7777']))
        localStorage.setItem('nw.v1.iceServers', JSON.stringify([]))
      } catch {
        /* ignore */
      }
    })
    const page = await context.newPage()
    await page.goto(`/${FAST}#/social`)
    await page.waitForSelector('.topbar')
    await expect(page.locator('[data-testid="social-feed-tab-global"]')).toBeVisible()
    await expect(page.locator('[data-testid="social-feed-tab-following"]')).toBeVisible()
    // Subscriptions is the default: a foreign global note is hidden until Global is selected.
    await expect(page.locator('[data-testid="social-feed-tab-following"]')).toHaveClass(/active/)
    await expect(page.locator(`.social-post[data-event-id="${note.id}"]`)).toHaveCount(0)
    await page.locator('[data-testid="social-feed-tab-global"]').click()
    const card = page.locator(`.social-post[data-event-id="${note.id}"]`)
    await expect(card).toBeVisible({ timeout: 25_000 })

    // Follow via API and verify Subscriptions (following) tab works on mobile.
    await page.evaluate((pk) => window.NostrWebRTC.profile.follow(pk, 'Mobile Author'), author.pk)
    await page.locator('[data-testid="social-feed-tab-following"]').click()
    await expect(page.locator('[data-testid="social-feed"]')).toHaveAttribute('data-active-feed', 'following')
    await expect(page.locator(`[data-testid="social-feed"] .social-post[data-event-id="${note.id}"]`)).toBeVisible({
      timeout: 20_000,
    })

    // Global tab and mobile composer/publish still work.
    await page.locator('[data-testid="social-feed-tab-global"]').click()
    await expect(page.locator('[data-testid="social-feed"]')).toHaveAttribute('data-active-feed', 'global')
    await page.locator('[data-testid="social-post-body"]').fill('Mobile published note')
    await page.locator('[data-testid="social-publish-post-btn"]').click()
    const ownCard = page.locator('.social-post', { hasText: 'Mobile published note' }).first()
    await expect(ownCard).toBeVisible({ timeout: 20_000 })
    await expect(ownCard.locator('[data-testid="social-bookmark-btn"]')).toBeVisible()
    await ownCard.locator('[data-testid="social-bookmark-btn"]').click()
    const ownId = (await ownCard.getAttribute('data-event-id'))!
    await expect
      .poll(async () => await page.evaluate((id) => window.NostrWebRTC.lists.isBookmarked(id), ownId))
      .toBe(true)

    await context.close()
  })
})
