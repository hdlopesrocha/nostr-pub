import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeEvent, type Event, type EventTemplate } from 'nostr-tools'
import {
  SocialGraphService,
  chooseLatestContactList,
  isNewerContactListEvent,
  parseKind3Contacts,
} from '../../src/lib/socialGraphService'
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

function makeKind3(
  client: ReturnType<typeof createFakeNostrClient>,
  tags: string[][],
  opts: { createdAt?: number; content?: string } = {},
): Event {
  const template: EventTemplate = {
    kind: 3,
    created_at: opts.createdAt ?? Math.floor(Date.now() / 1000),
    tags,
    content: opts.content ?? '',
  }
  return finalizeEvent(template, client.sk)
}

function latestKind3(events: Event[], author: string): Event | undefined {
  return events
    .filter((e) => e.kind === 3 && e.pubkey === author)
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0]
}

describe('Kind 3 replaceable contact list resolution', () => {
  it('chooses the latest valid event across duplicates, tie-breaks by lowest id, and rejects forged events', () => {
    const hub = new FakeRelayHub()
    const carol = createFakeNostrClient(hub)
    const dave = createFakeNostrClient(hub)
    const erin = createFakeNostrClient(hub)
    const base = 1_700_000_000
    const older = makeKind3(carol, [['p', dave.pk]], { createdAt: base })
    const newerA = makeKind3(carol, [['p', dave.pk], ['p', erin.pk]], { createdAt: base + 10 })
    const newerB = makeKind3(carol, [['p', erin.pk]], { createdAt: base + 10 })
    const wrongAuthor = makeKind3(dave, [['p', dave.pk]], { createdAt: base + 100 })
    const forged = { ...newerA, created_at: base + 200, content: 'forged' }
    const chosen = chooseLatestContactList([older, newerA, newerB, wrongAuthor, forged, newerA], carol.pk)
    const expectedTie = newerA.id < newerB.id ? newerA : newerB
    expect(chosen?.id).toBe(expectedTie.id)
    expect(isNewerContactListEvent(older, newerA)).toBe(false)
    expect(isNewerContactListEvent(newerA, older)).toBe(true)
    expect(isNewerContactListEvent(newerA, newerA)).toBe(false)
    expect(isNewerContactListEvent(newerA, null)).toBe(true)
  })

  it('parses contacts without duplicates and drops malformed p tags while preserving valid petnames', () => {
    const hub = new FakeRelayHub()
    const alice = createFakeNostrClient(hub)
    const bob = createFakeNostrClient(hub)
    const event = makeKind3(alice, [
      ['p', bob.pk, 'wss://relay.example', '  Bobby   Builder '],
      ['p', bob.pk, '', 'Duplicate'],
      ['p', 'not-a-key', '', 'Bad'],
      ['p', bob.pk.toUpperCase(), '', 'Duplicate uppercase'],
      ['relay', 'wss://relay.example'],
      ['status', 'active'],
    ])
    const contacts = parseKind3Contacts(event)
    expect(contacts).toHaveLength(1)
    expect(contacts[0]).toMatchObject({ pubkey: bob.pk, name: 'Bobby Builder' })
    expect(contacts[0].npub.startsWith('npub1')).toBe(true)
  })
})

describe('Kind 3 follow/unfollow mutations and metadata preservation', () => {
  it('preserves unrelated contacts, relay hints, petnames, relay tags, unknown tags and content on follow/unfollow', async () => {
    const hub = new FakeRelayHub()
    const bob = createFakeNostrClient(hub)
    const alice = createFakeNostrClient(hub)
    const carol = createFakeNostrClient(hub)
    const dave = createFakeNostrClient(hub)
    const originalContent = JSON.stringify({ 'wss://relay.example': { read: true, write: true } })
    const base = 1_700_100_000
    const original = makeKind3(
      bob,
      [
        ['p', dave.pk, 'wss://relay.example', 'Dave Petname', 'extra-col'],
        ['relay', 'wss://relay.example'],
        ['t', 'nostr-pub'],
        ['client', 'foreign-client'],
        ['x-custom', 'keep-me'],
      ],
      { createdAt: base, content: originalContent },
    )
    hub.publish(original)
    const graph = new SocialGraphService(bob.nostr)
    graph.start()
    await flush(40)
    expect(graph.following.value.map((c) => c.pubkey)).toEqual([dave.pk])

    await graph.follow(alice.pk, 'Alice Pet')
    expect(graph.isFollowing(alice.pk)).toBe(true)
    expect(graph.following.value.map((c) => c.pubkey)).toEqual([dave.pk, alice.pk])
    let published = latestKind3(bob.published, bob.pk)!
    expect(published.tags).toContainEqual(['p', dave.pk, 'wss://relay.example', 'Dave Petname', 'extra-col'])
    expect(published.tags).toContainEqual(['p', alice.pk, '', 'Alice Pet'])
    expect(published.tags).toContainEqual(['relay', 'wss://relay.example'])
    expect(published.tags).toContainEqual(['x-custom', 'keep-me'])
    expect(published.content).toBe(originalContent)
    expect(published.created_at).toBeGreaterThan(base)

    // Repeated follow is idempotent and does not publish a duplicate contact/event.
    const countBeforeDuplicate = bob.published.filter((e) => e.kind === 3).length
    await graph.follow(alice.pk, 'Alice Pet')
    expect(bob.published.filter((e) => e.kind === 3)).toHaveLength(countBeforeDuplicate)
    expect(graph.following.value.filter((c) => c.pubkey === alice.pk)).toHaveLength(1)

    await graph.unfollow(alice.pk)
    expect(graph.isFollowing(alice.pk)).toBe(false)
    published = latestKind3(bob.published, bob.pk)!
    expect(published.tags.some((t) => t[0] === 'p' && t[1] === alice.pk)).toBe(false)
    expect(published.tags).toContainEqual(['p', dave.pk, 'wss://relay.example', 'Dave Petname', 'extra-col'])
    expect(published.tags).toContainEqual(['relay', 'wss://relay.example'])
    expect(published.tags).toContainEqual(['x-custom', 'keep-me'])
    expect(published.content).toBe(originalContent)

    // Unfollow is idempotent; invalid keys are rejected; self-follow is rejected.
    const countAfterUnfollow = bob.published.filter((e) => e.kind === 3).length
    await graph.unfollow(alice.pk)
    expect(bob.published.filter((e) => e.kind === 3)).toHaveLength(countAfterUnfollow)
    await expect(graph.follow('not-a-key')).rejects.toThrow(/valid npub/i)
    await expect(graph.unfollow('not-a-key')).rejects.toThrow(/valid npub/i)
    await expect(graph.follow(bob.pk)).rejects.toThrow(/own identity/i)
    graph.stop()
  })

  it('retrieves the latest remote Kind 3 before mutating so stale local state cannot drop newer contacts', async () => {
    const hub = new FakeRelayHub()
    const bob = createFakeNostrClient(hub)
    const alice = createFakeNostrClient(hub)
    const carol = createFakeNostrClient(hub)
    const dave = createFakeNostrClient(hub)
    // Simulate a device that has not received live subscription updates yet.
    ;(bob.nostr as unknown as { subscribe: () => () => void }).subscribe = () => () => {}
    const base = 1_700_200_000
    hub.publish(makeKind3(bob, [['p', dave.pk, '', 'Dave Remote']], { createdAt: base }))
    const graph = new SocialGraphService(bob.nostr)
    graph.start()
    await flush(20)
    expect(graph.following.value).toEqual([])

    await graph.follow(alice.pk)
    expect(graph.following.value.map((c) => c.pubkey)).toEqual([dave.pk, alice.pk])
    const published = latestKind3(bob.published, bob.pk)!
    expect(published.tags).toContainEqual(['p', dave.pk, '', 'Dave Remote'])
    expect(published.tags).toContainEqual(['p', alice.pk])

    // Follow again via a newer remote list that already added Carol.
    const newer = makeKind3(bob, [['p', dave.pk, '', 'Dave Remote'], ['p', carol.pk]], { createdAt: published.created_at + 5 })
    hub.publish(newer)
    await graph.follow(alice.pk, 'Alice')
    const after = latestKind3(bob.published, bob.pk)!
    expect(after.id).not.toBe(published.id)
    expect(after.tags.some((t) => t[0] === 'p' && t[1] === carol.pk)).toBe(true)
    expect(after.tags.some((t) => t[0] === 'p' && t[1] === alice.pk)).toBe(true)
    graph.stop()
  })

  it('serializes concurrent Follow/Unfollow mutations without overwriting newer contact-list changes', async () => {
    const hub = new FakeRelayHub()
    const bob = createFakeNostrClient(hub)
    const alice = createFakeNostrClient(hub)
    const carol = createFakeNostrClient(hub)
    const dave = createFakeNostrClient(hub)
    const originalPublish = bob.nostr.publishSigned.bind(bob.nostr)
    let publishCalls = 0
    ;(bob.nostr as unknown as { publishSigned: typeof bob.nostr.publishSigned }).publishSigned = async (event, label) => {
      publishCalls++
      await new Promise((resolve) => setTimeout(resolve, 8))
      return await originalPublish(event, label)
    }
    const graph = new SocialGraphService(bob.nostr)
    graph.start()
    await flush(20)
    await Promise.all([graph.follow(alice.pk), graph.follow(carol.pk), graph.follow(dave.pk)])
    expect(new Set(graph.following.value.map((c) => c.pubkey))).toEqual(new Set([alice.pk, carol.pk, dave.pk]))
    const latest = latestKind3(bob.published, bob.pk)!
    const pTags = latest.tags.filter((t) => t[0] === 'p').map((t) => t[1])
    expect(new Set(pTags)).toEqual(new Set([alice.pk, carol.pk, dave.pk]))
    expect(publishCalls).toBe(3)

    await Promise.all([graph.unfollow(alice.pk), graph.unfollow(carol.pk)])
    expect(graph.following.value.map((c) => c.pubkey)).toEqual([dave.pk])
    const finalEvent = latestKind3(bob.published, bob.pk)!
    expect(finalEvent.tags.filter((t) => t[0] === 'p').map((t) => t[1])).toEqual([dave.pk])
    graph.stop()
  })

  it('rolls back shared state and reports a clear error when signing or publishing Kind 3 fails', async () => {
    const hub = new FakeRelayHub()
    const bob = createFakeNostrClient(hub)
    const alice = createFakeNostrClient(hub)
    const graph = new SocialGraphService(bob.nostr)
    graph.start()
    await flush(20)

    const originalPublish = bob.nostr.publishSigned.bind(bob.nostr)
    ;(bob.nostr as unknown as { publishSigned: typeof bob.nostr.publishSigned }).publishSigned = async () => ({ ok: 0, total: 1 })
    await expect(graph.follow(alice.pk)).rejects.toThrow(/No relay accepted/)
    expect(graph.isFollowing(alice.pk)).toBe(false)
    expect(graph.following.value).toEqual([])
    expect(graph.lastPublishError.value).toContain('No relay accepted')
    expect(latestKind3(bob.published, bob.pk)).toBeUndefined()

    // Signer returning a valid event for the wrong identity is rejected before publish.
    const originalSign = bob.nostr.signTemplateAsync!.bind(bob.nostr)
    ;(bob.nostr as unknown as { signTemplateAsync: typeof bob.nostr.signTemplateAsync }).signTemplateAsync = async (template) =>
      makeKind3(alice, template.tags, { createdAt: template.created_at, content: template.content })
    ;(bob.nostr as unknown as { publishSigned: typeof bob.nostr.publishSigned }).publishSigned = originalPublish
    await expect(graph.follow(alice.pk)).rejects.toThrow(/active identity/)
    expect(graph.isFollowing(alice.pk)).toBe(false)
    expect(latestKind3(bob.published, bob.pk)).toBeUndefined()

    // Retry succeeds after fixing the signer/publisher.
    ;(bob.nostr as unknown as { signTemplateAsync: typeof bob.nostr.signTemplateAsync }).signTemplateAsync = originalSign
    await graph.follow(alice.pk)
    expect(graph.isFollowing(alice.pk)).toBe(true)
    expect(graph.lastPublishError.value).toBe('')
    graph.stop()
  })
})

describe('Profile Kind 3 loading, live updates, errors and stale data', () => {
  it('loads another user\'s Following list without following them, dedupes contacts, and shows empty lists', async () => {
    const hub = new FakeRelayHub()
    const bob = createFakeNostrClient(hub)
    const carol = createFakeNostrClient(hub)
    const dave = createFakeNostrClient(hub)
    const erin = createFakeNostrClient(hub)
    hub.publish(
      makeKind3(carol, [
        ['p', dave.pk, '', 'Dave'],
        ['p', dave.pk, '', 'Dave duplicate'],
        ['p', erin.pk],
      ]),
    )
    const graph = new SocialGraphService(bob.nostr)
    graph.start()
    await flush(30)
    expect(graph.isFollowing(carol.pk)).toBe(false)
    const counts = await graph.loadProfileGraph(carol.pk, { force: true })
    expect(counts.following).toBe(2)
    expect(graph.followingListFor(carol.pk).map((c) => c.pubkey)).toEqual([dave.pk, erin.pk])
    const state = graph.profileGraphStateFor(carol.pk)
    expect(state).toMatchObject({ loaded: true, loading: false, hasEvent: true, error: '' })
    expect(state.following).toHaveLength(2)

    // Published empty Kind 3 list is a valid empty state, distinct from an unavailable list.
    const emptyUser = createFakeNostrClient(hub)
    hub.publish(makeKind3(emptyUser, []))
    await graph.loadProfileGraph(emptyUser.pk, { force: true })
    expect(graph.followingListFor(emptyUser.pk)).toEqual([])
    expect(graph.profileGraphStateFor(emptyUser.pk)).toMatchObject({ loaded: true, hasEvent: true, error: '' })

    // Missing Kind 3 event is also loaded, with hasEvent false rather than an error.
    const missing = createFakeNostrClient(hub)
    await graph.loadProfileGraph(missing.pk, { force: true })
    expect(graph.followingListFor(missing.pk)).toEqual([])
    expect(graph.profileGraphStateFor(missing.pk)).toMatchObject({ loaded: true, hasEvent: false, error: '' })
    graph.stop()
  })

  it('refreshes a viewed profile on newer live Kind 3 events and ignores delayed older events', async () => {
    const hub = new FakeRelayHub()
    const bob = createFakeNostrClient(hub)
    const carol = createFakeNostrClient(hub)
    const dave = createFakeNostrClient(hub)
    const erin = createFakeNostrClient(hub)
    const base = 1_700_300_000
    const first = makeKind3(carol, [['p', dave.pk]], { createdAt: base })
    hub.publish(first)
    const graph = new SocialGraphService(bob.nostr)
    graph.start()
    await flush(30)
    await graph.loadProfileGraph(carol.pk, { force: true })
    expect(graph.followingListFor(carol.pk).map((c) => c.pubkey)).toEqual([dave.pk])

    const stop = graph.watchProfile(carol.pk)
    const newer = makeKind3(carol, [['p', dave.pk], ['p', erin.pk]], { createdAt: base + 10 })
    hub.publish(newer)
    await flush(30)
    expect(graph.followingListFor(carol.pk).map((c) => c.pubkey)).toEqual([dave.pk, erin.pk])
    expect(graph.countsFor(carol.pk)?.following).toBe(2)
    // Cached counts/list were updated by the live event, so a non-forced load returns the fresh data.
    expect((await graph.loadProfileGraph(carol.pk)).following).toBe(2)
    expect(graph.followingListFor(carol.pk).map((c) => c.pubkey)).toEqual([dave.pk, erin.pk])

    // Delayed/older event (and a duplicate newer copy) cannot replace the latest list.
    const older = makeKind3(carol, [['p', dave.pk]], { createdAt: base + 5 })
    hub.publish(older)
    for (const sub of hub.subscribers) {
      const filters = sub.filters
      if (filters.some((f) => Array.isArray(f.authors) && f.authors.includes(carol.pk))) {
        sub.handlers.onevent(newer)
      }
    }
    await flush(30)
    expect(graph.followingListFor(carol.pk).map((c) => c.pubkey)).toEqual([dave.pk, erin.pk])
    expect(graph.countsFor(carol.pk)?.following).toBe(2)
    stop()
    graph.stop()
  })

  it('reports unavailable/error state on relay failure or disconnect and recovers on retry', async () => {
    const hub = new FakeRelayHub()
    const bob = createFakeNostrClient(hub)
    const carol = createFakeNostrClient(hub)
    const dave = createFakeNostrClient(hub)
    hub.publish(makeKind3(carol, [['p', dave.pk]]))
    const originalFetch = bob.nostr.fetchEvents.bind(bob.nostr)
    let fail = true
    ;(bob.nostr as unknown as { fetchEvents: typeof bob.nostr.fetchEvents }).fetchEvents = async (filter, opts) => {
      if (fail) throw new Error('relay disconnected')
      return await originalFetch(filter, opts)
    }
    const graph = new SocialGraphService(bob.nostr)
    graph.start()
    await flush(30)
    await graph.loadProfileGraph(carol.pk, { force: true })
    expect(graph.followingListFor(carol.pk)).toEqual([])
    expect(graph.profileGraphStateFor(carol.pk)).toMatchObject({ loaded: false, error: expect.stringMatching(/Could not retrieve/) })

    // Explicit disconnect detection when fetchEvents swallows transport errors and returns [].
    ;(bob.nostr as unknown as { fetchEvents: typeof bob.nostr.fetchEvents }).fetchEvents = async () => []
    const relayState = (bob.nostr.relayStates as Record<string, { connected: boolean; status: string }>)['wss://mock-relay']
    relayState.connected = false
    relayState.status = 'error'
    await graph.loadProfileGraph(carol.pk, { force: true })
    expect(graph.profileGraphStateFor(carol.pk).error).toMatch(/unavailable/i)

    // Reconnect + retry clears the error and loads the list.
    relayState.connected = true
    relayState.status = 'connected'
    fail = false
    ;(bob.nostr as unknown as { fetchEvents: typeof bob.nostr.fetchEvents }).fetchEvents = originalFetch
    await graph.loadProfileGraph(carol.pk, { force: true })
    expect(graph.followingListFor(carol.pk).map((c) => c.pubkey)).toEqual([dave.pk])
    expect(graph.profileGraphStateFor(carol.pk)).toMatchObject({ loaded: true, error: '' })
    graph.stop()
  })

  it('updates own Following state, follower index and counts on newer kind 3 events', async () => {
    const hub = new FakeRelayHub()
    const bob = createFakeNostrClient(hub)
    const alice = createFakeNostrClient(hub)
    const carol = createFakeNostrClient(hub)
    const graph = new SocialGraphService(bob.nostr)
    graph.start()
    await flush(30)
    await graph.follow(alice.pk, 'Alice')
    expect(graph.followingPubkeys.value).toEqual([alice.pk])
    expect(graph.isFollowing(alice.pk)).toBe(true)
    expect(graph.isFollowing(carol.pk)).toBe(false)
    expect(graph.countsFor(bob.pk)?.following).toBe(1)

    // Newer event from another device replaces the old state; delayed older event is ignored.
    const latest = latestKind3(bob.published, bob.pk)!
    const newer = makeKind3(bob, [['p', carol.pk, '', 'Carol']], {
      createdAt: latest.created_at + 10,
      content: '{"wss://relay.example":{"read":true}}',
    })
    hub.publish(newer)
    await flush(30)
    expect(graph.followingPubkeys.value).toEqual([carol.pk])
    expect(graph.isFollowing(alice.pk)).toBe(false)
    expect(graph.isFollowing(carol.pk)).toBe(true)
    expect(graph.countsFor(bob.pk)?.following).toBe(1)
    const delayed = makeKind3(bob, [['p', alice.pk]], { createdAt: latest.created_at + 1 })
    hub.publish(delayed)
    await flush(20)
    expect(graph.followingPubkeys.value).toEqual([carol.pk])

    // Follower event indexing deduplicates by replaceable-event ordering.
    hub.publish(makeKind3(alice, [['p', bob.pk]], { createdAt: 1_700_400_000 }))
    await flush(20)
    expect(graph.followers.value.map((f) => f.pubkey)).toEqual([alice.pk])
    hub.publish(makeKind3(alice, [['p', bob.pk, '', 'Alice Again']], { createdAt: 1_700_400_010 }))
    await flush(20)
    expect(graph.followers.value.filter((f) => f.pubkey === alice.pk)).toHaveLength(1)
    graph.stop()
  })
})
