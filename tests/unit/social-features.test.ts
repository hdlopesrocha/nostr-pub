import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeEvent, nip19, type Event, type EventTemplate } from 'nostr-tools'
import { FeedService } from '../../src/lib/feedService'
import { SocialGraphService } from '../../src/lib/socialGraphService'
import { SocialListService } from '../../src/lib/listService'
import { SocialInteractionService, buildNip56ReportTemplate } from '../../src/lib/socialInteractionService'
import { ArticleService, parseArticleEvent, articleAddress } from '../../src/lib/articleService'
import { SearchService } from '../../src/lib/searchService'
import { ZapService } from '../../src/lib/zapService'
import { BlossomService, buildNip98AuthHeader } from '../../src/lib/blossomService'
import { RelayListService, parseNip65Tags, parseDmRelayTags } from '../../src/lib/relayListService'
import { profileService } from '../../src/lib/profileService'
import { parseSocialPostEvent, buildSocialPostTemplate, parseNip10Reply, safeStandardMediaUrl, parseImetaTags, extractContentMediaAttachments } from '../../src/lib/socialProtocol'
import { FakeRelayHub, createFakeNostrClient, flush, makeMemoryStorage } from './socialTestUtils'

let prevStorage: unknown
beforeEach(() => {
  prevStorage = (globalThis as { localStorage?: unknown }).localStorage
  ;(globalThis as { localStorage?: unknown }).localStorage = makeMemoryStorage()
})
afterEach(() => {
  if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = prevStorage
})

function setupSocialServices(client: ReturnType<typeof createFakeNostrClient>) {
  const lists = new SocialListService(client.nostr)
  const graph = new SocialGraphService(client.nostr)
  const feed = new FeedService(client.nostr, { lists, graph, profiles: false })
  const interactions = new SocialInteractionService(client.nostr, lists)
  lists.start()
  graph.start()
  feed.start()
  interactions.start()
  return { lists, graph, feed, interactions }
}

describe('NIP-25 reactions, NIP-18 reposts, NIP-10 threads and NIP-56 reports', () => {
  it('publishes, deduplicates, changes and removes NIP-25 reactions with per-user totals', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const aliceSvc = setupSocialServices(alice)
    const bobSvc = setupSocialServices(bob)
    try {
      const note = alice.signTemplate({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content: 'React to me' })
      hub.publish(note)
      await flush(30)
      await bobSvc.interactions.react(note.id, '+', { targetAuthor: alice.pk, targetKind: 1 })
      await flush(40)
      const reactionEvent = hub.events.find((e) => e.kind === 7)!
      expect(reactionEvent.pubkey).toBe(bob.pk)
      expect(reactionEvent.content).toBe('+')
      expect(reactionEvent.tags).toContainEqual(['e', note.id])
      expect(reactionEvent.tags).toContainEqual(['p', alice.pk])
      expect(reactionEvent.tags).toContainEqual(['k', '1'])
      expect(aliceSvc.interactions.reactionSummaryFor(note.id)).toMatchObject({ total: 1, myReaction: null })
      expect(aliceSvc.interactions.reactionSummaryFor(note.id).counts['+']).toBe(1)
      // Duplicate delivery deduplicated.
      for (const sub of hub.subscribers) sub.handlers.onevent(reactionEvent)
      expect(aliceSvc.interactions.reactionSummaryFor(note.id).total).toBe(1)
      // Bob changes reaction: old reaction replaced for same author, not double-counted.
      await bobSvc.interactions.react(note.id, '🔥', { targetAuthor: alice.pk, targetKind: 1 })
      await flush(40)
      let summary = aliceSvc.interactions.reactionSummaryFor(note.id)
      expect(summary.total).toBe(1)
      expect(summary.counts['🔥']).toBe(1)
      expect(summary.counts['+']).toBeUndefined()
      expect(bobSvc.interactions.reactionSummaryFor(note.id).myReaction).toBe('🔥')
      // Alice reacts too: total 2, current user's reaction tracked.
      await aliceSvc.interactions.react(note.id, '+', { targetAuthor: alice.pk, targetKind: 1 })
      await flush(40)
      summary = aliceSvc.interactions.reactionSummaryFor(note.id)
      expect(summary.total).toBe(2)
      expect(summary.myReaction).toBe('+')
      // Toggling own reaction removes it and publishes a NIP-09 deletion for the reaction.
      await bobSvc.interactions.react(note.id, '🔥', { targetAuthor: alice.pk, targetKind: 1 })
      await flush(30)
      expect(hub.events.some((e) => e.kind === 5 && e.tags.some((t) => t[0] === 'k' && t[1] === '7'))).toBe(true)
      expect(bobSvc.interactions.reactionSummaryFor(note.id).myReaction).toBeNull()
    } finally {
      aliceSvc.interactions.stop(); aliceSvc.feed.stop(); aliceSvc.graph.stop(); aliceSvc.lists.stop()
      bobSvc.interactions.stop(); bobSvc.feed.stop(); bobSvc.graph.stop(); bobSvc.lists.stop()
    }
  })

  it('publishes NIP-18 reposts, prevents duplicate local reposts, supports unrepost and NIP-56 reports', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const aliceSvc = setupSocialServices(alice)
    const bobSvc = setupSocialServices(bob)
    try {
      const note = alice.signTemplate({ kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [], content: 'Repost me' })
      hub.publish(note)
      await flush(30)
      const repost = await bobSvc.interactions.repost({ eventId: note.id, authorPubkey: alice.pk, kind: 1 })
      await flush(40)
      const ev = hub.events.find((e) => e.kind === 6)!
      expect(ev.tags).toContainEqual(['e', note.id])
      expect(ev.tags).toContainEqual(['p', alice.pk])
      expect(ev.tags).toContainEqual(['k', '1'])
      expect(aliceSvc.interactions.repostSummaryFor(note.id).count).toBe(1)
      expect(bobSvc.interactions.repostSummaryFor(note.id).myRepostEventId).toBe(repost.id)
      await expect(bobSvc.interactions.repost({ eventId: note.id, authorPubkey: alice.pk })).rejects.toThrow(/already reposted/)
      expect(hub.events.filter((e) => e.kind === 6)).toHaveLength(1)
      // Generic repost uses kind 16 for non-kind-1 events.
      const genericTarget = 'c'.repeat(64)
      const generic = await bobSvc.interactions.repost({ eventId: genericTarget, kind: 30023 })
      expect(generic.targetKind).toBe(30023)
      expect(hub.events.some((e) => e.kind === 16 && e.tags.some((t) => t[1] === genericTarget))).toBe(true)
      await bobSvc.interactions.unrepost(note.id)
      expect(bobSvc.interactions.repostSummaryFor(note.id).myRepostEventId).toBeNull()
      expect(aliceSvc.interactions.repostSummaryFor(note.id).count).toBe(0)
      // Standard NIP-56 report structure remains distinct from platform moderation.
      const reportTemplate = buildNip56ReportTemplate({ targetPubkey: alice.pk, eventId: note.id, report: 'spam', note: 'unsolicited' })
      expect(reportTemplate.kind).toBe(1984)
      expect(reportTemplate.tags).toContainEqual(['p', alice.pk])
      expect(reportTemplate.tags).toContainEqual(['e', note.id])
      expect(reportTemplate.tags).toContainEqual(['report', 'spam'])
      const report = await bobSvc.interactions.publishNip56Report({ targetPubkey: alice.pk, eventId: note.id, report: 'spam' })
      expect(report.kind).toBe(1984)
    } finally {
      aliceSvc.interactions.stop(); aliceSvc.feed.stop(); aliceSvc.graph.stop(); aliceSvc.lists.stop()
      bobSvc.interactions.stop(); bobSvc.feed.stop(); bobSvc.graph.stop(); bobSvc.lists.stop()
    }
  })

  it('parses NIP-10 marked and legacy replies and parses/buids NIP-92 imeta and safe content media', () => {
    const marked = parseNip10Reply([
      ['e', 'a'.repeat(64), '', 'root'],
      ['e', 'b'.repeat(64), '', 'reply'],
      ['p', 'c'.repeat(64), '', 'root'],
      ['p', 'd'.repeat(64), '', 'reply'],
    ])
    expect(marked).toMatchObject({ rootId: 'a'.repeat(64), replyId: 'b'.repeat(64), legacy: false, rootAuthorPubkey: 'c'.repeat(64), parentAuthorPubkey: 'd'.repeat(64) })
    const legacy = parseNip10Reply([
      ['e', 'a'.repeat(64)],
      ['e', 'b'.repeat(64)],
      ['p', 'c'.repeat(64)],
    ])
    expect(legacy).toMatchObject({ rootId: 'a'.repeat(64), replyId: 'b'.repeat(64), legacy: true })
    const sk = createFakeNostrClient(new FakeRelayHub()).sk
    const event = finalizeEvent(
      {
        kind: 1,
        created_at: 1700000000,
        tags: [
          ['imeta', 'url https://cdn.example/pic.jpg', 'm image/jpeg', 'dim 1200x800', 'alt A photo', 'x ' + 'e'.repeat(64)],
          ['imeta', 'url javascript:alert(1)', 'm image/png'],
        ],
        content: 'Look https://cdn.example/clip.mp4 and https://example.com/article',
      },
      sk,
    )
    const parsed = parseSocialPostEvent(event)
    expect(parsed.attachments?.some((a) => a.url === 'https://cdn.example/pic.jpg' && a.type === 'image' && a.width === 1200)).toBe(true)
    expect(parsed.attachments?.some((a) => a.url === 'https://cdn.example/clip.mp4' && a.type === 'video')).toBe(true)
    expect(parsed.attachments?.some((a) => a.url.includes('javascript'))).toBe(false)
    expect(safeStandardMediaUrl('javascript:alert(1)')).toBeNull()
    expect(safeStandardMediaUrl('data:image/png;base64,AAAA')).toBeNull()
    expect(extractContentMediaAttachments('hi https://x.example/a.png').length).toBe(1)
    expect(parseImetaTags({ tags: [['imeta', 'url javascript:x', 'm image/png']] } as Event)).toEqual([])
    const template = buildSocialPostTemplate(
      {
        authorPubkey: 'a'.repeat(64),
        body: 'hello',
        attachments: [{ url: 'https://cdn.example/a.webp', type: 'image', mime: 'image/webp', source: 'imeta' }],
      },
      { hashtag: 'ignored' },
    )
    expect(template.tags.some((t) => t[0] === 'imeta' && t[1] === 'url https://cdn.example/a.webp')).toBe(true)
  })
})

describe('NIP-51 lists (bookmarks, pins, mutes, custom lists) and deletion ownership', () => {
  it('publishes bookmark/pin/mute updates preserving unknown tags and private entry semantics', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const lists = new SocialListService(alice.nostr)
    lists.start()
    try {
      // Seed a kind-10003 bookmark list with an unknown tag that must be preserved.
      hub.publish(
        finalizeEvent(
          { kind: 10003, created_at: 100, tags: [['e', '1'.repeat(64)], ['x-unknown', 'keep-me']], content: '' },
          alice.sk,
        ),
      )
      await flush(30)
      expect(lists.isBookmarked('1'.repeat(64))).toBe(true)
      await lists.bookmarkEvent('2'.repeat(64))
      const bookmarkEvent = hub.events.filter((e) => e.kind === 10003).sort((a, b) => b.created_at - a.created_at)[0]
      expect(bookmarkEvent.tags).toContainEqual(['e', '1'.repeat(64)])
      expect(bookmarkEvent.tags).toContainEqual(['e', '2'.repeat(64)])
      expect(bookmarkEvent.tags).toContainEqual(['x-unknown', 'keep-me'])
      expect(lists.isBookmarked('2'.repeat(64))).toBe(true)
      await lists.unbookmarkEvent('1'.repeat(64))
      expect(lists.isBookmarked('1'.repeat(64))).toBe(false)
      expect(lists.isBookmarked('2'.repeat(64))).toBe(true)

      // Pins only own notes.
      await expect(lists.pinEvent('3'.repeat(64), bob.pk)).rejects.toThrow(/own notes/)
      await lists.pinEvent('4'.repeat(64), alice.pk)
      expect(lists.isPinned('4'.repeat(64))).toBe(true)
      const pinEvent = hub.events.filter((e) => e.kind === 10001).sort((a, b) => b.created_at - a.created_at)[0]
      expect(pinEvent.tags).toContainEqual(['e', '4'.repeat(64)])
      await lists.unpinEvent('4'.repeat(64))
      expect(lists.isPinned('4'.repeat(64))).toBe(false)

      // Mute list public and private entries; private content is NIP-44 encrypted.
      await lists.mutePubkey(bob.pk)
      await lists.muteHashtag('spam')
      await lists.muteWord('badword')
      expect(lists.isPubkeyMuted(bob.pk)).toBe(true)
      expect(lists.isHashtagMuted('spam')).toBe(true)
      expect(lists.isWordMuted('this is BADWORD here')).toBe(true)
      expect(lists.isContentMuted({ authorPubkey: bob.pk, hashtags: ['x'], text: 'ok' })).toBe(true)
      await lists.unmutePubkey(bob.pk)
      expect(lists.isPubkeyMuted(bob.pk)).toBe(false)
      await lists.mutePubkey('9'.repeat(64), { private: true })
      const privateMuteEvent = hub.events.filter((e) => e.kind === 10000).sort((a, b) => b.created_at - a.created_at)[0]
      expect(privateMuteEvent.content.length).toBeGreaterThan(40)
      expect(privateMuteEvent.content).not.toContain('9'.repeat(64))
      expect(privateMuteEvent.tags.some((t) => t[0] === 'p' && t[1] === '9'.repeat(64))).toBe(false)
      expect(lists.isPubkeyMuted('9'.repeat(64))).toBe(true)
      await lists.unmutePubkey('9'.repeat(64))
      expect(lists.isPubkeyMuted('9'.repeat(64))).toBe(false)

      // Custom lists with private entries and replacement/update/delete.
      const list = await lists.createCustomList({
        name: 'Devs',
        description: 'Nostr developers',
        pubkeys: [bob.pk],
        hashtags: ['dev'],
        private: true,
      })
      expect(list.name).toBe('Devs')
      expect(list.pubkeys).toContain(bob.pk)
      const kind30000 = hub.events.filter((e) => e.kind === 30000).sort((a, b) => b.created_at - a.created_at)[0]
      expect(kind30000.content).not.toContain(bob.pk)
      await lists.updateCustomList(list.identifier, { name: 'Nostr Devs' })
      expect(lists.customLists.value.find((l) => l.identifier === list.identifier)?.name).toBe('Nostr Devs')
      await lists.deleteCustomList(list.identifier)
      expect(lists.customLists.value.some((l) => l.identifier === list.identifier)).toBe(false)
      expect(hub.events.some((e) => e.kind === 5 && e.tags.some((t) => t[0] === 'a' && t[1].startsWith('30000:')))).toBe(true)

      // NIP-09 ownership: cannot delete someone else's event.
      await expect(lists.deleteOwnEvent('a'.repeat(64), bob.pk)).rejects.toThrow(/own content/)
      await lists.deleteOwnEvent('a'.repeat(64), alice.pk)
      expect(lists.isDeleted('a'.repeat(64), alice.pk)).toBe(true)
      expect(lists.isDeleted('a'.repeat(64), bob.pk)).toBe(false)
    } finally {
      lists.stop()
    }
  })
})

describe('NIP-23 articles, search/NIP-50 fallback and NIP-57 zaps', () => {
  it('publishes, edits, resolves and deletes NIP-23 kind-30023 articles', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const service = new ArticleService(alice.nostr)
    const created = await service.publishArticle({
      title: 'Nostr interoperability',
      summary: 'A guide',
      image: 'https://cdn.example/cover.jpg',
      content: 'Long form body content',
      hashtags: ['nostr', 'guide'],
    })
    expect(created.identifier).toBe('article-nostr-interoperability')
    expect(created.title).toBe('Nostr interoperability')
    const event = hub.events.find((e) => e.kind === 30023)!
    expect(event.tags).toContainEqual(['d', 'article-nostr-interoperability'])
    expect(event.tags).toContainEqual(['title', 'Nostr interoperability'])
    expect(event.tags).toContainEqual(['published_at', event.tags.find((t) => t[0] === 'published_at')![1]])
    expect(articleAddress(alice.pk, created.identifier)).toBe(`30023:${alice.pk}:article-nostr-interoperability`)
    const edited = await service.publishArticle({
      identifier: created.identifier,
      title: 'Nostr interoperability (edited)',
      content: 'Updated body',
    })
    expect(edited.title).toBe('Nostr interoperability (edited)')
    const fetched = await service.fetchArticle(alice.pk, created.identifier)
    expect(fetched?.title).toBe('Nostr interoperability (edited)')
    expect(parseArticleEvent(edited.event)?.content).toBe('Updated body')
    await service.deleteArticle(created.identifier)
    expect(hub.events.some((e) => e.kind === 5 && e.tags.some((t) => t[0] === 'a' && t[1] === `30023:${alice.pk}:article-nostr-interoperability`))).toBe(true)
  })

  it('searches local cache, NIP-19/NIP-05 entities, hashtags and NIP-50 relays with fallback', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const lists = new SocialListService(bob.nostr)
    const graph = new SocialGraphService(bob.nostr)
    const feed = new FeedService(bob.nostr, { lists, graph, profiles: false })
    lists.start(); graph.start(); feed.start()
    const search = new SearchService(bob.nostr, { feed, lists })
    try {
      const note = alice.signTemplate({
        kind: 1,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['t', 'interop']],
        content: 'Interoperable Nostr note from another client',
      })
      hub.publish(note)
      const profileEvent = alice.signTemplate({
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify({ name: 'alice', display_name: 'Alice Interop', nip05: 'alice@example.com' }),
      })
      hub.publish(profileEvent)
      profileService.ingestEvent(profileEvent)
      await flush(40)
      const local = await search.search('Interoperable')
      expect(local.sources.local).toBe(true)
      expect(local.posts.some((p) => p.eventId === note.id)).toBe(true)
      // Fake relay advertises NIP-50; search filter is used.
      const nip50 = await search.search('elsewhere')
      expect(nip50.sources.nip50).toBe(true)
      const hashtag = await search.search('#interop')
      expect(hashtag.posts.some((p) => p.eventId === note.id)).toBe(true)
      const npubEntity = await search.search(nip19.npubEncode(alice.pk))
      expect(npubEntity.users.some((u) => u.pubkey === alice.pk)).toBe(true)
      // Falling back when relay has no NIP-50 still works via local hashtag/content search.
      ;(bob.nostr as any).relayStates['wss://mock-relay'].info = { supported_nips: [1, 2] }
      const fallback = await search.search('#interop')
      expect(fallback.warnings.some((w) => /NIP-50/i.test(w))).toBe(true)
      expect(fallback.posts.some((p) => p.eventId === note.id)).toBe(true)
      const secret = await search.search('nsec1' + 'a'.repeat(58))
      expect(secret.empty).toBe(true)
      expect(secret.warnings[0]).toMatch(/Secret keys/i)
    } finally {
      search.clear()
      feed.stop(); lists.stop(); graph.stop()
    }
  })

  it('creates NIP-57 zap invoices via LNURL and validates signed kind-9735 receipts', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const zapper = createFakeNostrClient(hub)
    const zap = new ZapService(bob.nostr)
    const originalFetch = globalThis.fetch
    const fakeInvoice = `lnbc1${'q'.repeat(80)}`
    let callback400 = false
    try {
      globalThis.fetch = (async (url: string | URL | Request) => {
        const u = String(url)
        if (u.startsWith('https://wallet.example/.well-known/lnurlp/alice')) {
          return new Response(
            JSON.stringify({
              callback: 'https://wallet.example/callback',
              minSendable: 1000,
              maxSendable: 1_000_000_000,
              allowsNostr: true,
              nostrPubkey: zapper.pk,
              metadata: '[[\"text/plain\",\"Alice\"]]',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (u.startsWith('https://wallet.example/callback')) {
          if (callback400) return new Response(JSON.stringify({ status: 'ERROR', reason: 'Invoice expired' }), { status: 200 })
          return new Response(JSON.stringify({ pr: fakeInvoice }), { status: 200 })
        }
        throw new Error('offline')
      }) as typeof fetch
      const profileEvent = finalizeEvent(
        { kind: 0, created_at: Math.floor(Date.now() / 1000), tags: [], content: JSON.stringify({ name: 'alice', lud16: 'alice@wallet.example' }) },
        alice.sk,
      )
      hub.publish(profileEvent)
      await flush(20)
      const invoice = await zap.createZapInvoice({ recipientPubkey: alice.pk, amountSats: 21, comment: 'Nice post', eventId: 'a'.repeat(64) })
      expect(invoice.invoice).toBe(fakeInvoice)
      expect(invoice.amountSats).toBe(21)
      expect(invoice.zapRequest.kind).toBe(9734)
      expect(invoice.zapRequest.tags).toContainEqual(['p', alice.pk])
      expect(invoice.zapRequest.tags).toContainEqual(['amount', '21000'])
      expect(invoice.zapRequest.tags.some((t) => t[0] === 'relays')).toBe(true)
      expect(invoice.zapRequest.tags.some((t) => t[0] === 'lnurl')).toBe(true)
      expect(invoice.zapRequest.content).toBe('Nice post')

      callback400 = true
      await expect(zap.createZapInvoice({ recipientPubkey: alice.pk, amountSats: 21 })).rejects.toThrow(/expired|ERROR/i)
      callback400 = false
      await expect(zap.createZapInvoice({ recipientPubkey: alice.pk, amountSats: 999999999 })).rejects.toThrow(/between/i)

      // Valid receipt signed by the LNURL provider nostrPubkey.
      const validReceipt = finalizeEvent(
        {
          kind: 9735,
          created_at: Math.floor(Date.now() / 1000) + 1,
          tags: [
            ['p', alice.pk],
            ['P', bob.pk],
            ['e', 'a'.repeat(64)],
            ['bolt11', fakeInvoice],
            ['description', JSON.stringify(invoice.zapRequest)],
          ],
          content: '',
        },
        zapper.sk,
      )
      zap.start()
      hub.publish(validReceipt)
      await flush(60)
      expect(zap.summaryForEvent('a'.repeat(64)).totalSats).toBe(21)
      const receipts = await zap.fetchReceiptsForEvent('a'.repeat(64))
      expect(receipts).toHaveLength(1)
      expect(await zap.verifyReceiptWithEndpoint(receipts[0], alice.pk)).toMatchObject({ valid: true })

      // Forged receipt signed by a different key than the LNURL nostrPubkey is rejected.
      const forged2 = finalizeEvent(
        { kind: 9735, created_at: Math.floor(Date.now() / 1000) + 2, tags: validReceipt.tags, content: '' },
        createFakeNostrClient(hub).sk,
      )
      hub.publish(forged2)
      await flush(40)
      expect(zap.receipts['a'.repeat(64)]?.some((r) => r.id === forged2.id)).toBe(false)
      // Valid receipt with mismatched embedded target is rejected before endpoint validation.
      const mismatch = finalizeEvent(
        {
          kind: 9735,
          created_at: Math.floor(Date.now() / 1000) + 3,
          tags: [['p', alice.pk], ['e', 'b'.repeat(64)], ['bolt11', fakeInvoice], ['description', JSON.stringify(invoice.zapRequest)]],
          content: '',
        },
        zapper.sk,
      )
      hub.publish(mismatch)
      await flush(30)
      expect(zap.receipts['a'.repeat(64)]?.some((r) => r.id === mismatch.id)).toBe(false)
    } finally {
      zap.stop()
      globalThis.fetch = originalFetch
    }
  })
})

describe('Blossom (NIP-B7/NIP-98) and NIP-65/NIP-17 relay lists', () => {
  it('uploads to configured Blossom servers with NIP-98 auth and rejects mismatched hashes', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const blossom = new BlossomService(alice.nostr)
    expect(() => blossom.addServer('http://evil.example')).toThrow(/HTTPS/)
    expect(blossom.addServer('https://blossom.example')).toBe('https://blossom.example')
    expect(() => blossom.addServer('https://blossom.example')).toThrow(/already/)
    const originalFetch = globalThis.fetch
    let capturedAuth = ''
    let capturedUrl = ''
    let capturedMethod = ''
    try {
      const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
      globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url)
        capturedMethod = String(init?.method ?? '')
        capturedAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '')
        const body = init?.body as Uint8Array
        const digest = await buildNip98AuthHeader(alice.nostr, { url: String(url), method: 'PUT', body }).then((h) => {
          const event = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(h.slice('Nostr '.length)), (c) => c.charCodeAt(0)))) as Event
          return event.tags.find((t) => t[0] === 'payload')?.[1] ?? ''
        })
        return new Response(JSON.stringify({ url: 'https://blossom.example/' + digest, sha256: digest, size: body.length }), { status: 200 })
      }) as typeof fetch
      const attachment = await blossom.uploadDataUrl(dataUrl, { alt: 'Pixel' })
      expect(capturedUrl).toBe('https://blossom.example/upload')
      expect(capturedMethod).toBe('PUT')
      expect(capturedAuth.startsWith('Nostr ')).toBe(true)
      expect(attachment.url).toMatch(/^https:\/\/blossom\.example\/[0-9a-f]{64}$/)
      expect(attachment.type).toBe('image')
      expect(attachment.mime).toBe('image/png')
      // Decode NIP-98 event and check method/url/payload tags.
      const header = await buildNip98AuthHeader(alice.nostr, { url: 'https://blossom.example/upload', method: 'PUT', body: new Uint8Array([1, 2, 3]) })
      const event = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(header.slice(6)), (c) => c.charCodeAt(0)))) as Event
      expect(event.kind).toBe(27235)
      expect(event.tags).toContainEqual(['u', 'https://blossom.example/upload'])
      expect(event.tags).toContainEqual(['method', 'PUT'])
      expect(event.tags.some((t) => t[0] === 'payload')).toBe(true)
      // Server returning a conflicting hash fails the upload.
      globalThis.fetch = (async () => new Response(JSON.stringify({ url: 'https://blossom.example/x', sha256: 'f'.repeat(64) }), { status: 200 })) as typeof fetch
      await expect(blossom.uploadDataUrl(dataUrl)).rejects.toThrow(/conflicting SHA-256/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('parses/publishes NIP-65 read/write relay lists and NIP-17 DM relay lists with fallback', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const service = new RelayListService(alice.nostr)
    expect(parseNip65Tags([['r', 'wss://both.example'], ['r', 'wss://read.example', 'read'], ['r', 'wss://write.example', 'write']])).toEqual([
      { url: 'wss://both.example', read: true, write: true },
      { url: 'wss://read.example', read: true, write: false },
      { url: 'wss://write.example', read: false, write: true },
    ])
    expect(parseDmRelayTags([['relay', 'wss://inbox.example'], ['relay', 'wss://inbox2.example']])).toEqual(['wss://inbox.example', 'wss://inbox2.example'])
    // Another user's kind-10002 is discovered for routing.
    hub.publish(
      finalizeEvent(
        { kind: 10002, created_at: 1000, tags: [['r', 'wss://bob-read.example', 'read'], ['r', 'wss://bob-write.example', 'write']], content: '' },
        bob.sk,
      ),
    )
    const bobList = await service.getUserRelayList(bob.pk, { force: true })
    expect(bobList?.relays).toEqual([
      { url: 'wss://bob-read.example', read: true, write: false },
      { url: 'wss://bob-write.example', read: false, write: true },
    ])
    // Publish current user's NIP-65 list preserving unknown tags.
    hub.publish(finalizeEvent({ kind: 10002, created_at: 900, tags: [['x-custom', 'keep']], content: '' }, alice.sk))
    hub.publish(
      finalizeEvent(
        { kind: 10002, created_at: 950, tags: [['x-custom', 'keep'], ['r', 'wss://old.example', 'read']], content: '' },
        alice.sk,
      ),
    )
    await flush(10)
    // Nip65 publish takes current nostr relayConfigs (mock-relay) and retains unknown tags.
    ;(alice.nostr as any).relayConfigs.value = [
      { url: 'wss://mock-relay', read: true, write: true, enabled: true },
      { url: 'wss://read-only.example', read: true, write: false, enabled: true },
      { url: 'wss://disabled.example', read: true, write: true, enabled: false },
    ]
    const published = await service.publishCurrentRelayList()
    expect(published.kind).toBe(10002)
    const rTags = published.tags.filter((t) => t[0] === 'r')
    expect(rTags).toContainEqual(['r', 'wss://mock-relay'])
    expect(rTags).toContainEqual(['r', 'wss://read-only.example', 'read'])
    expect(rTags.some((t) => t[1] === 'wss://disabled.example')).toBe(false)
    expect(published.tags).toContainEqual(['x-custom', 'keep'])
    // DM relay list kind 10050 routing and fallback.
    hub.publish(finalizeEvent({ kind: 10050, created_at: 1000, tags: [['relay', 'wss://inbox.example']], content: '' }, bob.sk))
    expect(await service.getDmRelays(bob.pk, { force: true })).toEqual(['wss://inbox.example'])
    const dmEvent = await service.publishDmRelayList(['wss://my-inbox.example'])
    expect(dmEvent.kind).toBe(10050)
    expect(dmEvent.tags).toContainEqual(['relay', 'wss://my-inbox.example'])
    ;(alice.nostr as any).relayStates['wss://mock-relay'].info = { name: 'Mock' }
    const delivery = await service.dmDeliveryRelays(bob.pk)
    expect(delivery).toContain('wss://inbox.example')
  })
})
