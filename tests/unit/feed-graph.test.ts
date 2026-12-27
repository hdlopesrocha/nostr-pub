import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeEvent, type Event, type EventTemplate } from 'nostr-tools'
import { FeedService } from '../../src/lib/feedService'
import { SocialGraphService } from '../../src/lib/socialGraphService'
import { SocialListService } from '../../src/lib/listService'
import { ProfileService, parseProfileMetadata } from '../../src/lib/profileService'
import { Nip05Service, parseNip05Identifier } from '../../src/lib/nip05Service'
import { parseNostrEntity, profileShareUri, eventShareUri, looksLikeSecret } from '../../src/lib/nostrEntities'
import { FakeRelayHub, createFakeNostrClient, flush, makeMemoryStorage } from './socialTestUtils'

let prevStorage: unknown
let prevLocation: unknown
beforeEach(() => {
  prevStorage = (globalThis as { localStorage?: unknown }).localStorage
  ;(globalThis as { localStorage?: unknown }).localStorage = makeMemoryStorage()
})
afterEach(() => {
  if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = prevStorage
  if (prevLocation === undefined) delete (globalThis as { location?: unknown }).location
  else (globalThis as { location?: unknown }).location = prevLocation
})

function makeNote(client: ReturnType<typeof createFakeNostrClient>, content: string, opts: { tags?: string[][]; createdAt?: number } = {}): Event {
  const template: EventTemplate = {
    kind: 1,
    created_at: opts.createdAt ?? Math.floor(Date.now() / 1000),
    tags: opts.tags ?? [],
    content,
  }
  return finalizeEvent(template, client.sk)
}

function setupFeed(bob: ReturnType<typeof createFakeNostrClient>, opts: { pageLimit?: number } = {}) {
  const lists = new SocialListService(bob.nostr)
  const graph = new SocialGraphService(bob.nostr)
  lists.start()
  graph.start()
  const feed = new FeedService(bob.nostr, {
    lists,
    graph,
    profiles: false,
    ...(opts.pageLimit ? { pageSize: opts.pageLimit } : {}),
  })
  feed.start()
  return { lists, graph, feed }
}

describe('Global and Following feeds without application hashtags', () => {
  it('loads ordinary kind-1 notes from other identities without any app hashtag, realtime, dedupe and invalid signatures', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const { lists, graph, feed } = setupFeed(bob)
    try {
      // Global is opt-in: no global subscription or notes on startup.
      await flush(30)
      expect(feed.activeFeed.value).toBe('following')
      expect(feed.globalPosts.value).toEqual([])
      expect(
        [...hub.subscribers].some((sub) => sub.filters.some((f) => f.kinds?.includes(1) && !('authors' in f))),
      ).toBe(false)
      feed.setActiveFeed('global')
      await flush(20)
      expect(JSON.parse(localStorage.getItem('nw.v1.social.feed.active.v2') || '"following"')).toBe('global')

      const note = makeNote(alice, 'Hello from another Nostr client', { tags: [['t', 'nostr']] })
      hub.publish(note)
      await flush(40)
      expect(feed.globalPosts.value.some((p) => p.eventId === note.id && p.payload.authorPubkey === alice.pk)).toBe(true)

      // A note with no tags at all is also accepted.
      const plain = makeNote(alice, 'No tags at all')
      hub.publish(plain)
      await flush(30)
      expect(feed.globalPosts.value.some((p) => p.eventId === plain.id)).toBe(true)

      // Duplicate delivery from another relay path is deduplicated.
      for (const sub of hub.subscribers) sub.handlers.onevent(note)
      await flush(20)
      expect(feed.globalPosts.value.filter((p) => p.eventId === note.id)).toHaveLength(1)

      // Forged signature is rejected.
      const forged = { ...makeNote(alice, 'Original'), content: 'Forged content' }
      for (const sub of hub.subscribers) sub.handlers.onevent(forged)
      await flush(20)
      expect(feed.globalPosts.value.some((p) => p.payload.body === 'Forged content')).toBe(false)

      // Realtime update arrives automatically.
      const live = makeNote(alice, 'Live note arriving later')
      hub.publish(live)
      await flush(30)
      expect(feed.globalPosts.value.some((p) => p.eventId === live.id)).toBe(true)
      expect(feed.globalPosts.value[0].payload.createdAt).toBeGreaterThanOrEqual(
        feed.globalPosts.value[feed.globalPosts.value.length - 1].payload.createdAt,
      )

      // NIP-09 deletion only hides if deletion author matches target author.
      const bogusDelete = finalizeEvent(
        { kind: 5, created_at: Math.floor(Date.now() / 1000) + 2, tags: [['e', note.id]], content: '' },
        bob.sk,
      )
      hub.publish(bogusDelete)
      await flush(30)
      expect(feed.globalPosts.value.some((p) => p.eventId === note.id)).toBe(true)
      const deleteEvent = finalizeEvent(
        { kind: 5, created_at: Math.floor(Date.now() / 1000) + 3, tags: [['e', note.id]], content: '' },
        alice.sk,
      )
      hub.publish(deleteEvent)
      await flush(40)
      expect(feed.globalPosts.value.some((p) => p.eventId === note.id)).toBe(false)
      expect(lists.isDeleted(note.id, alice.pk)).toBe(true)
      void graph
    } finally {
      feed.stop()
      lists.stop()
      graph.stop()
    }
  })

  it('paginates older global notes using until and preserves cached posts across feed switching', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const base = 1_700_000_000
    for (let i = 0; i < 9; i++) {
      hub.publish(makeNote(alice, `Note ${i}`, { createdAt: base + i * 10 }))
    }
    // Legacy v1 preference pointing at Global must be ignored on upgrade.
    localStorage.setItem('nw.v1.social.feed.active.v1', JSON.stringify('global'))
    const { lists, graph, feed } = setupFeed(bob, { pageLimit: 4 })
    try {
      // Default feed is Subscriptions (following), not Global.
      expect(feed.activeFeed.value).toBe('following')
      await flush(40)
      expect(feed.globalPosts.value).toEqual([])
      feed.setActiveFeed('global')
      await flush(50)
      expect(feed.globalPosts.value).toHaveLength(4)
      expect(feed.globalPosts.value[0].payload.body).toBe('Note 8')
      expect(feed.hasMoreGlobal.value).toBe(true)
      await feed.loadOlder('global')
      await flush(20)
      expect(feed.globalPosts.value.length).toBe(8)
      await feed.loadOlder('global')
      await flush(20)
      expect(feed.globalPosts.value.length).toBe(9)
      expect(feed.globalPosts.value.some((p) => p.payload.body === 'Note 0')).toBe(true)
      expect(feed.globalPosts.value[0].payload.body).toBe('Note 8')
      feed.setActiveFeed('following')
      expect(feed.activeFeed.value).toBe('following')
      expect(JSON.parse(localStorage.getItem('nw.v1.social.feed.active.v2') || '"global"')).toBe('following')
      expect(feed.globalPosts.value.length).toBeGreaterThanOrEqual(4)
      expect(
        [...hub.subscribers].some((sub) => sub.filters.some((f) => f.kinds?.includes(1) && !('authors' in f))),
      ).toBe(false)
      feed.setActiveFeed('global')
      await flush(50)
      expect(feed.globalPosts.value.some((p) => p.payload.body === 'Note 8')).toBe(true)
    } finally {
      feed.stop()
      lists.stop()
      graph.stop()
    }
  })

  it('builds the Following feed from canonical kind-3 events and updates on follow/unfollow', async () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const carol = createFakeNostrClient(hub)
    const dave = createFakeNostrClient(hub)
    const { lists, graph, feed } = setupFeed(bob)
    try {
      // Carol's kind-3 list has no app hashtag and references Dave only -> interoperable parse.
      hub.publish(
        finalizeEvent(
          { kind: 3, created_at: Math.floor(Date.now() / 1000), tags: [['p', dave.pk, '', 'Dave']], content: '' },
          carol.sk,
        ),
      )
      const carolGraph = new SocialGraphService(carol.nostr)
      carolGraph.start()
      await flush(30)
      expect(carolGraph.followingPubkeys.value).toEqual([dave.pk])
      // Profile graph counts load kind-3 events authored by others.
      await graph.loadProfileGraph(carol.pk, { force: true })
      expect(graph.countsFor(carol.pk)?.following).toBe(1)
      carolGraph.stop()

      // Bob follows Alice; graph publishes canonical kind-3 with p tag and updates immediately.
      await graph.follow(alice.pk, 'Alice')
      expect(graph.isFollowing(alice.pk)).toBe(true)
      const kind3 = hub.events.find((e) => e.kind === 3 && e.pubkey === bob.pk)!
      expect(kind3).toBeTruthy()
      expect(kind3.tags).toContainEqual(['p', alice.pk, '', 'Alice'])
      await flush(60)
      const aliceNote = makeNote(alice, 'Alice followed note')
      const daveNote = makeNote(dave, 'Dave unfollowed note')
      hub.publish(aliceNote)
      hub.publish(daveNote)
      await flush(60)
      expect(feed.followingPosts.value.some((p) => p.eventId === aliceNote.id)).toBe(true)
      expect(feed.followingPosts.value.some((p) => p.eventId === daveNote.id)).toBe(false)
      // The un-followed author's note was never fetched into the default feed.
      expect(feed.globalPosts.value.some((p) => p.eventId === daveNote.id)).toBe(false)
      // Global remains available only as an explicit opt-in.
      feed.setActiveFeed('global')
      await flush(50)
      expect(feed.globalPosts.value.some((p) => p.eventId === daveNote.id)).toBe(true)
      feed.setActiveFeed('following')
      await flush(20)

      // Live new post from followed author arrives in Following feed.
      const live = makeNote(alice, 'Live followed post')
      hub.publish(live)
      await flush(50)
      expect(feed.followingPosts.value.some((p) => p.eventId === live.id)).toBe(true)

      // Unfollow updates the feed and preserves the previous follow list only where intended.
      await graph.unfollow(alice.pk)
      expect(graph.isFollowing(alice.pk)).toBe(false)
      await flush(80)
      expect(feed.followingPosts.value.some((p) => p.eventId === live.id)).toBe(false)
      const afterUnfollow = hub.events.filter((e) => e.kind === 3 && e.pubkey === bob.pk).sort((a, b) => b.created_at - a.created_at)[0]
      expect(afterUnfollow.tags.some((t) => t[0] === 'p' && t[1] === alice.pk)).toBe(false)
    } finally {
      feed.stop()
      lists.stop()
      graph.stop()
    }
  })

  it('does not crash on relay errors and reports empty/unavailable state', async () => {
    const hub = new FakeRelayHub()
    const bob = createFakeNostrClient(hub)
    ;(bob.nostr as any).subscribe = () => () => {}
    ;(bob.nostr as any).fetchEvents = async () => {
      throw new Error('relay unavailable')
    }
    const lists = new SocialListService(bob.nostr)
    const graph = new SocialGraphService(bob.nostr)
    const feed = new FeedService(bob.nostr, { lists, graph, profiles: false })
    feed.start()
    await flush(30)
    expect(feed.globalPosts.value).toEqual([])
    feed.stop()
  })
})

describe('Profile metadata, NIP-05 and entity resolution', () => {
  it('parses sanitized kind-0 metadata including website and lud16, and ingests newer versions only', () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const event = finalizeEvent(
      {
        kind: 0,
        created_at: 100,
        tags: [],
        content: JSON.stringify({
          name: 'alice',
          display_name: 'Alice',
          about: 'hello',
          picture: 'javascript:alert(1)',
          banner: 'https://example.com/banner.png',
          website: 'https://alice.example',
          nip05: 'alice@example.com',
          lud16: 'alice@wallet.example',
        }),
      },
      alice.sk,
    )
    const parsed = parseProfileMetadata(event)!
    expect(parsed).toMatchObject({
      name: 'alice',
      displayName: 'Alice',
      picture: '',
      banner: 'https://example.com/banner.png',
      website: 'https://alice.example/',
      nip05: 'alice@example.com',
      lud16: 'alice@wallet.example',
    })
    const service = new ProfileService(alice.nostr)
    service.ingestEvent(event)
    expect(service.get(alice.pk)?.website).toBe('https://alice.example/')
    const older = finalizeEvent({ kind: 0, created_at: 90, tags: [], content: '{"name":"old"}' }, alice.sk)
    service.ingestEvent(older)
    expect(service.get(alice.pk)?.name).toBe('alice')
  })

  it('verifies NIP-05 only with a valid mapping, caches results and handles failures', async () => {
    expect(parseNip05Identifier('alice@example.com')).toEqual({ name: 'alice', domain: 'example.com' })
    expect(parseNip05Identifier('not-an-id')).toBeNull()
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const service = new Nip05Service()
    const originalFetch = globalThis.fetch
    try {
      globalThis.fetch = (async (url: string | URL | Request) => {
        const u = String(url)
        if (u.includes('example.com')) {
          return new Response(JSON.stringify({ names: { alice: alice.pk } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        }
        if (u.includes('mismatch.com')) {
          return new Response(JSON.stringify({ names: { alice: 'b'.repeat(64) } }), { status: 200 })
        }
        throw new Error('CORS unavailable')
      }) as typeof fetch
      const ok = await service.verify('alice@example.com', alice.pk)
      expect(ok.status).toBe('verified')
      expect(service.isVerified('alice@example.com', alice.pk)).toBe(true)
      const cached = await service.verify('alice@example.com', alice.pk)
      expect(cached.checkedAt).toBe(ok.checkedAt)
      const mismatch = await service.verify('alice@mismatch.com', alice.pk)
      expect(mismatch.status).toBe('failed')
      expect(service.isVerified('alice@mismatch.com', alice.pk)).toBe(false)
      const failed = await service.verify('alice@offline.example', alice.pk)
      expect(failed.status).toBe('failed')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('validates standard NIP-19/NIP-21 entities, profile/event share URIs and rejects secret nsec inputs', () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const npubUri = profileShareUri(alice.pk)
    expect(parseNostrEntity(npubUri)).toMatchObject({ type: 'npub', pubkey: alice.pk })
    const nevent = eventShareUri('a'.repeat(64), { author: alice.pk, kind: 1, relays: ['wss://relay.example'] })
    expect(parseNostrEntity(nevent)).toMatchObject({ type: 'nevent', eventId: 'a'.repeat(64), author: alice.pk, kind: 1 })
    expect(parseNostrEntity('alice@example.com')).toMatchObject({ type: 'nip05', identifier: 'alice@example.com' })
    expect(parseNostrEntity('#nostr')).toMatchObject({ type: 'hashtag', tag: 'nostr' })
    expect(parseNostrEntity(alice.pk)).toMatchObject({ type: 'hex', pubkey: alice.pk })
    expect(looksLikeSecret('nsec1abcdef')).toBe(true)
    expect(parseNostrEntity('nsec1abcdef')).toBeNull()
    expect(parseNostrEntity('ncryptsec1abcdef')).toBeNull()
  })
})
