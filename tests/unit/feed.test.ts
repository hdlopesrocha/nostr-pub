import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type EventTemplate } from 'nostr-tools'
import { OfferFeed } from '../../src/lib/feed'
import type { NostrService, SubscribeHandlers } from '../../src/lib/nostr'
import { buildDeleteTemplate, buildOfferTemplate, type OfferPayload } from '../../src/lib/protocol'

const hostSk = generateSecretKey()
const guestSk = generateSecretKey()
const hostPk = getPublicKey(hostSk)
const guestPk = getPublicKey(guestSk)

class FakeNostr {
  relays = ref(['ws://relay.test'])
  hashtag = ref('nostr-webrtc')
  pubkey = ref(hostPk)
  logs = ref<unknown[]>([])
  subs: { filters: Record<string, unknown>[]; handlers: SubscribeHandlers }[] = []
  closedCount = 0

  subscribe(filters: Record<string, unknown>[], handlers: SubscribeHandlers): () => void {
    const entry = { filters, handlers }
    this.subs.push(entry)
    return () => {
      this.closedCount++
      this.subs = this.subs.filter((s) => s !== entry)
    }
  }

  log(): void {}

  emit(event: Event): void {
    for (const sub of [...this.subs]) sub.handlers.onevent(event)
  }

  eose(): void {
    for (const sub of [...this.subs]) sub.handlers.oneose?.()
  }
}

let base = 0
let fake: FakeNostr
let feed: OfferFeed

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  base = Math.floor(Date.now() / 1000)
  ;(globalThis as unknown as { window: typeof globalThis }).window = globalThis
  fake = new FakeNostr()
  feed = new OfferFeed(fake as unknown as NostrService)
})

afterEach(() => {
  feed.stop()
  vi.useRealTimers()
})

function payload(overrides: Partial<OfferPayload> = {}): OfferPayload {
  const offerId = overrides.offerId ?? 'room1-s1'
  return {
    v: 1,
    type: 'offer',
    offerId,
    roomId: 'room1',
    title: 'Room one',
    mode: 'duplex',
    hashtag: 'nostr-webrtc',
    hostName: 'Alice',
    caps: { audio: true, video: true, data: true },
    guestSlots: ['mic', 'cam', 'screen'],
    sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n' },
    createdAt: Date.now(),
    ...overrides,
  }
}

async function offerEvent(opts: {
  slot?: string
  createdAt: number
  expirationSec?: number
  sk?: Uint8Array
  isPrivate?: boolean
  password?: string
  title?: string
  mode?: OfferPayload['mode']
  hashtag?: string
  caps?: OfferPayload['caps']
}): Promise<Event> {
  const offerId = `room1-${opts.slot ?? 's1'}`
  const template = await buildOfferTemplate(
    payload({
      offerId,
      title: opts.title ?? 'Room one',
      mode: opts.mode ?? 'duplex',
      hashtag: opts.hashtag ?? 'nostr-webrtc',
      caps: opts.caps ?? { audio: true, video: true, data: true },
    }),
    {
      isPrivate: !!opts.isPrivate,
      password: opts.password,
      expirationSec: opts.expirationSec ?? base + 300,
      createdAt: opts.createdAt,
    },
  )
  return finalizeEvent(template, opts.sk ?? hostSk) as Event
}

function deleteEvent(opts: {
  createdAt: number
  sk?: Uint8Array
  eventIds?: string[]
  addresses?: string[]
  hashtag?: string
}): Event {
  const template: EventTemplate = buildDeleteTemplate({
    eventIds: opts.eventIds,
    addresses: opts.addresses,
    kinds: [30069],
    hashtag: opts.hashtag ?? 'nostr-webrtc',
    reason: 'test',
    createdAt: opts.createdAt,
  })
  return finalizeEvent(template, opts.sk ?? hostSk) as Event
}

describe('OfferFeed', () => {
  it('subscribes to offers and deletions for the configured hashtag', () => {
    feed.start()
    expect(fake.subs.length).toBe(1)
    expect(fake.subs[0].filters).toEqual([
      { kinds: [30069], '#t': ['nostr-webrtc'] },
      { kinds: [5], '#t': ['nostr-webrtc'] },
    ])
    expect(feed.loading.value).toBe(true)
    fake.eose()
    expect(feed.loading.value).toBe(false)
    expect(feed.eoseSeen.value).toBe(true)
  })

  it('lists public offers only, hides private rooms behind invitation keys, keeps newest per (kind, pubkey, d), and tracks ownership', async () => {
    feed.start()
    const first = await offerEvent({ createdAt: base })
    fake.emit(first)
    expect(feed.offers.value).toHaveLength(1)
    const listed = feed.offers.value[0]
    expect(listed.title).toBe('Room one')
    expect(listed.hostName).toBe('Alice')
    expect(listed.mode).toBe('duplex')
    expect(listed.caps).toEqual({ audio: true, video: true, data: true })
    expect(listed.isMine).toBe(true)
    expect(listed.isPrivate).toBe(false)
    expect(listed.createdAt).toBe(base * 1000)
    expect(listed.expiresAt).toBe((base + 300) * 1000)
    expect(listed.address).toBe(`30069:${hostPk}:room1-s1`)
    expect(listed.npub).toMatch(/^npub1/)

    // Renewal: newer created_at wins even though title/event id changed.
    const renewed = await offerEvent({ createdAt: base + 45, title: 'Room one v2' })
    fake.emit(renewed)
    expect(feed.offers.value).toHaveLength(1)
    expect(feed.offers.value[0].eventId).toBe(renewed.id)
    expect(feed.offers.value[0].title).toBe('Room one v2')
    expect(feed.offers.value[0].createdAt).toBe((base + 45) * 1000)

    // Stale events from slow relays are ignored.
    fake.emit(first)
    expect(feed.offers.value).toHaveLength(1)
    expect(feed.offers.value[0].eventId).toBe(renewed.id)
    fake.emit(await offerEvent({ createdAt: base + 10, title: 'Old relay copy' }))
    expect(feed.offers.value[0].title).toBe('Room one v2')

    // A second slot from the same host is a separate offer.
    const second = await offerEvent({ slot: 's2', createdAt: base + 5 })
    fake.emit(second)
    expect(feed.offers.value).toHaveLength(2)

    // Private offers are never exposed in the public WebRTC rooms feed/API.
    const secret = await offerEvent({
      slot: 's3',
      createdAt: base + 6,
      isPrivate: true,
      password: 'pw',
      title: 'Secret title',
      mode: 'relay',
    })
    fake.emit(secret)
    expect(feed.offers.value).toHaveLength(2)
    expect(feed.offers.value.every((o) => !o.isPrivate)).toBe(true)
    expect(feed.findByOfferId('room1-s3')).toBeUndefined()
    // ...but invitation acceptance / direct key joins can still resolve the hidden room.
    const privateKey = `${hostPk}:room1:private`
    const privateGroup = feed.roomGroup(privateKey)
    expect(privateGroup).not.toBeNull()
    expect(privateGroup?.isPrivate).toBe(true)
    expect(privateGroup?.offers).toHaveLength(1)
    expect(privateGroup?.openSlots).toBe(1)
    const privateOffer = privateGroup?.offers[0]
    expect(privateOffer?.offerId).toBe('room1-s3')
    expect(privateOffer?.isPrivate).toBe(true)
    expect(privateOffer?.title).toBe('Private room')
    expect(privateOffer?.mode).toBeNull()
    expect(privateOffer?.caps).toBeNull()
    expect(privateOffer?.hostName).toBeNull()
    expect(privateOffer?.isMine).toBe(true)
    expect(feed.offersForRoom(privateKey)).toHaveLength(1)
    expect(secret.tags.some((t) => t[1] === 'Secret title')).toBe(false)
    // Public room keys resolve through the same helper.
    expect(feed.roomGroup(`${hostPk}:room1:public`)?.offers.map((o) => o.offerId).sort()).toEqual([
      'room1-s1',
      'room1-s2',
    ])

    // Unrelated events and events for another hashtag are ignored.
    fake.emit(await offerEvent({ slot: 's4', createdAt: base + 7, hashtag: 'other-tag' }))
    fake.emit(deleteEvent({ createdAt: base + 8, hashtag: 'other-tag', eventIds: [second.id] }))
    expect(feed.offers.value).toHaveLength(2)
    expect(feed.findByEventId(renewed.id)?.offerId).toBe('room1-s1')

    // Ownership follows the active identity (public feed and hidden private rooms).
    fake.pubkey.value = guestPk
    await nextTick()
    expect(feed.offers.value.every((o) => !o.isMine)).toBe(true)
    expect(feed.roomGroup(privateKey)?.isMine).toBe(false)
    fake.pubkey.value = hostPk
    await nextTick()
    expect(feed.offers.value.every((o) => o.isMine)).toBe(true)
    expect(feed.roomGroup(privateKey)?.isMine).toBe(true)
  })

  it('applies author-checked NIP-09 deletions (e and a tags) and ignores forgeries', async () => {
    feed.start()
    const s1 = await offerEvent({ slot: 's1', createdAt: base })
    const s2 = await offerEvent({ slot: 's2', createdAt: base + 1 })
    fake.emit(s1)
    fake.emit(s2)
    expect(feed.offers.value).toHaveLength(2)

    // Forged deletion by another author is ignored.
    fake.emit(deleteEvent({ createdAt: base + 2, sk: guestSk, eventIds: [s1.id] }))
    fake.emit(deleteEvent({ createdAt: base + 2, sk: guestSk, addresses: [`30069:${hostPk}:room1-s2`] }))
    expect(feed.offers.value).toHaveLength(2)

    // Author deletion by event id removes the current version.
    fake.emit(deleteEvent({ createdAt: base + 3, eventIds: [s1.id] }))
    expect(feed.offers.value.map((o) => o.offerId)).toEqual(['room1-s2'])

    // A lagging relay re-serving the deleted event cannot resurrect it.
    fake.emit(s1)
    expect(feed.offers.value.map((o) => o.offerId)).toEqual(['room1-s2'])

    // Author deletion by address removes versions up to its created_at.
    const s2NewerBeforeDelete = await offerEvent({ slot: 's2', createdAt: base + 4 })
    fake.emit(s2NewerBeforeDelete)
    expect(feed.offers.value[0].eventId).toBe(s2NewerBeforeDelete.id)
    fake.emit(deleteEvent({ createdAt: base + 50, addresses: [`30069:${hostPk}:room1-s2`] }))
    expect(feed.offers.value).toHaveLength(0)

    // Versions created at or before the deletion stay suppressed...
    fake.emit(await offerEvent({ slot: 's2', createdAt: base + 20 }))
    expect(feed.offers.value).toHaveLength(0)
    // ...but NIP-09 allows a newer version after the deletion timestamp.
    const s2New = await offerEvent({ slot: 's2', createdAt: base + 60 })
    fake.emit(s2New)
    expect(feed.offers.value.map((o) => o.eventId)).toEqual([s2New.id])
  })

  it('breaks created_at ties by keeping the event with the lowest id (NIP-01)', async () => {
    feed.start()
    const a = await offerEvent({ slot: 's7', createdAt: base + 100, title: 'Version A' })
    const b = await offerEvent({ slot: 's7', createdAt: base + 100, title: 'Version B' })
    expect(a.id).not.toBe(b.id)
    const [low, high] = a.id < b.id ? [a, b] : [b, a]

    // Higher id first, then lower id: lower replaces it.
    fake.emit(high)
    fake.emit(low)
    expect(feed.offers.value).toHaveLength(1)
    expect(feed.offers.value[0].eventId).toBe(low.id)

    // Fresh feed: lower id first, then higher id: lower is retained.
    feed.refresh()
    fake.emit(low)
    fake.emit(high)
    expect(feed.offers.value).toHaveLength(1)
    expect(feed.offers.value[0].eventId).toBe(low.id)
  })

  it('ignores already expired offers and prunes offers as time passes', async () => {
    feed.start()
    // Already expired at listing time.
    fake.emit(await offerEvent({ slot: 's9', createdAt: base - 100, expirationSec: base - 1 }))
    expect(feed.offers.value).toHaveLength(0)

    // Expires in 10 seconds.
    const expiring = await offerEvent({ slot: 's5', createdAt: base, expirationSec: base + 10 })
    fake.emit(expiring)
    expect(feed.offers.value).toHaveLength(1)

    // No expiration tag -> listed without an expiry and never pruned locally.
    const noExpiry = { ...(await offerEvent({ slot: 's6', createdAt: base + 1 })) }
    noExpiry.tags = noExpiry.tags.filter((t) => t[0] !== 'expiration')
    // Keep the signature valid by re-signing the template without the tag.
    const resigned = finalizeEvent(
      {
        kind: noExpiry.kind,
        created_at: noExpiry.created_at,
        tags: noExpiry.tags,
        content: noExpiry.content,
      } as EventTemplate,
      hostSk,
    ) as Event
    fake.emit(resigned)
    expect(feed.findByOfferId('room1-s6')?.expiresAt).toBeNull()

    vi.advanceTimersByTime(5_000)
    vi.setSystemTime(Date.now() + 6_000)
    vi.advanceTimersByTime(1_100)
    expect(feed.findByOfferId('room1-s5')).toBeUndefined()
    // Offer without expiration is still listed.
    expect(feed.findByOfferId('room1-s6')).toBeDefined()
  })

  it('clears the cache and re-subscribes when the hashtag changes', async () => {
    feed.start()
    const firstSub = fake.subs[0]
    fake.emit(await offerEvent({ slot: 's1', createdAt: base }))
    expect(feed.offers.value).toHaveLength(1)

    fake.hashtag.value = 'my-room'
    await nextTick()
    expect(fake.closedCount).toBe(1)
    expect(fake.subs).toHaveLength(1)
    expect(fake.subs[0]).not.toBe(firstSub)
    expect(fake.subs[0].filters[0]).toEqual({ kinds: [30069], '#t': ['my-room'] })
    // Old-hashtag traffic arriving on the old handler is gone; new tag accepted.
    fake.emit(await offerEvent({ slot: 's1', createdAt: base + 1, hashtag: 'nostr-webrtc' }))
    expect(feed.offers.value).toHaveLength(0)
    fake.emit(await offerEvent({ slot: 's2', createdAt: base + 2, hashtag: 'my-room' }))
    expect(feed.offers.value).toHaveLength(1)
    expect(feed.offers.value[0].offerId).toBe('room1-s2')

    // Refresh clears and re-queries.
    feed.refresh()
    expect(feed.offers.value).toHaveLength(0)
    expect(fake.subs).toHaveLength(1)
  })

  it('ignores malformed events without throwing', async () => {
    feed.start()
    fake.emit({
      id: 'x'.repeat(64),
      pubkey: hostPk,
      created_at: base,
      kind: 30069,
      tags: [['t', 'nostr-webrtc']],
      content: 'garbage',
      sig: '0'.repeat(128),
    })
    fake.emit({
      id: 'y'.repeat(64),
      pubkey: hostPk,
      created_at: base,
      kind: 30069,
      tags: [['t', 'nostr-webrtc'], ['t', 'webrtc-offer'], ['d', 'bad']],
      content: '{"not":"an offer"}',
      sig: '0'.repeat(128),
    } as Event)
    expect(feed.offers.value).toHaveLength(0)
    // Still works afterwards.
    fake.emit(await offerEvent({ slot: 's1', createdAt: base + 1 }))
    expect(feed.offers.value).toHaveLength(1)
  })
})
