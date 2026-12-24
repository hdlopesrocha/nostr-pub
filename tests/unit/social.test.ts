import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools'
import { ref } from 'vue'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  SOCIAL_MARKERS,
  buildDiscussionAnnouncementTemplate,
  buildRadioAnnouncementTemplate,
  buildSocialMediaChunkTemplate,
  buildSocialMediaChunks,
  buildSocialPostTemplate,
  parseDiscussionAnnouncementEvent,
  parseRadioAnnouncementEvent,
  parseSocialMediaChunkEvent,
  parseSocialPostEvent,
  type SocialDiscussionInfo,
  type SocialRadioInfo,
} from '../../src/lib/socialProtocol'
import { SocialService } from '../../src/lib/socialService'
import {
  parseDmContent,
  buildRoomInvite,
  normalizeRoomInvite,
  normalizeOrderUpdateMessage,
} from '../../src/lib/messengerProtocol'
import type { NostrService } from '../../src/lib/nostr'

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function makeFakeLocalStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
  }
}

let prevStorage: unknown
beforeEach(() => {
  prevStorage = (globalThis as { localStorage?: unknown }).localStorage
  ;(globalThis as { localStorage: unknown }).localStorage = makeFakeLocalStorage()
})
afterEach(() => {
  if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = prevStorage
})

function makeFakeNostr() {
  const secret = generateSecretKey()
  const pubkey = getPublicKey(secret)
  const published: Event[] = []
  const storedMedia: Event[] = []
  let handler: ((event: Event) => void) | null = null
  const svc: any = {
    relays: ref(['wss://relay.example']),
    hashtag: ref('nostr-webrtc'),
    pubkey: ref(pubkey),
    npub: ref('npub1fake'),
    identityVersion: ref(0),
    logs: ref([]),
    sign: (template: any) => finalizeEvent(template, secret),
    publishSigned: async (event: Event) => {
      if (!verifyEvent(event)) throw new Error('bad signature')
      published.push(event)
      if (event.kind === 30077) storedMedia.push(event)
      return { ok: 1, total: 1 }
    },
    fetchEvents: async (filter: any) => {
      if (filter?.kinds?.includes(30077)) {
        const ds: string[] = filter?.['#d'] ?? []
        return storedMedia.filter((event) => ds.includes(event.tags.find((t) => t[0] === 'd')?.[1] ?? ''))
      }
      return []
    },
    subscribe: (_filters: any, handlers: any) => {
      handler = handlers.onevent
      return () => {
        handler = null
      }
    },
    log: () => {},
    getSecretKeyHex: () => bytesToHex(secret),
  }
  return {
    service: svc as unknown as NostrService,
    raw: svc,
    secret,
    pubkey,
    published,
    storedMedia,
    emit: (event: Event) => handler?.(event),
  }
}

describe('Nostr social protocol: posts, replies, media, discussion and radio', () => {
  it('builds standard kind-1 posts and threaded replies with NIP-10 tags and media metadata', () => {
    const sk = generateSecretKey()
    const pk = getPublicKey(sk)
    const chunks = buildSocialMediaChunks({ dataUrl: PNG_DATA_URL, name: 'pixel.png', mime: 'image/png', size: 70, type: 'image', alt: 'Pixel' })
    expect(chunks.ref.type).toBe('image')
    expect(chunks.ref.chunks).toBe(1)
    expect(chunks.ref.sha256).toMatch(/^[0-9a-f]{64}$/)
    const postTemplate = buildSocialPostTemplate(
      {
        authorPubkey: pk,
        title: 'Hello Nostr',
        body: 'First post body',
        hashtags: ['nostr', 'art'],
        media: [chunks.ref],
      },
      { hashtag: 'nostr-webrtc', createdAt: 1_766_000_000 },
    )
    expect(postTemplate.kind).toBe(1)
    expect(postTemplate.tags).toContainEqual(['t', 'nostr-webrtc'])
    expect(postTemplate.tags).toContainEqual(['t', SOCIAL_MARKERS.POST])
    expect(postTemplate.tags).toContainEqual(['title', 'Hello Nostr'])
    expect(postTemplate.content).toBe('First post body')
    const event = finalizeEvent(postTemplate, sk)
    expect(verifyEvent(event)).toBe(true)
    const parsed = parseSocialPostEvent(event)
    expect(parsed).toMatchObject({
      authorPubkey: pk,
      title: 'Hello Nostr',
      body: 'First post body',
      replyTo: null,
    })
    expect(parsed.hashtags).toEqual(expect.arrayContaining(['nostr', 'art']))
    expect(parsed.media[0]).toEqual(chunks.ref)

    const replyTemplate = buildSocialPostTemplate(
      {
        authorPubkey: getPublicKey(generateSecretKey()),
        body: 'A reply',
        replyTo: { eventId: event.id, authorPubkey: pk, rootId: event.id },
        parentAuthorPubkey: pk,
      },
      { hashtag: 'nostr-webrtc', createdAt: 1_766_000_010 },
    )
    expect(replyTemplate.tags.some((t) => t[0] === 'e' && t[1] === event.id)).toBe(true)
    expect(replyTemplate.tags.some((t) => t[0] === 'p' && t[1] === pk)).toBe(true)
    const replyEvent = finalizeEvent(replyTemplate, generateSecretKey())
    const parsedReply = parseSocialPostEvent(replyEvent)
    expect(parsedReply.replyTo).toMatchObject({ eventId: event.id, authorPubkey: pk, rootId: event.id })
  })

  it('splits large media into verifiable chunks and rejects unsupported MIME/SVG or oversized payloads', () => {
    const bigDataUrl = `data:audio/mpeg;base64,${'A'.repeat(120_000)}`
    const chunks = buildSocialMediaChunks({ dataUrl: bigDataUrl, name: 'episode.mp3', mime: 'audio/mpeg', size: 90_000 })
    expect(chunks.ref.type).toBe('audio')
    expect(chunks.ref.chunks).toBeGreaterThan(1)
    expect(chunks.chunks.map((c) => c.part).join('')).toBe(bigDataUrl)
    expect(() => buildSocialMediaChunks({ dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=', name: 'x.svg', mime: 'image/svg+xml', size: 10 })).toThrow()
    expect(() => buildSocialMediaChunks({ dataUrl: 'data:text/html;base64,PGgxPg==', name: 'x.html', mime: 'text/html', size: 10 })).toThrow()
    expect(() => buildSocialMediaChunks({ dataUrl: 'data:image/png;base64,!!!', name: 'bad.png', mime: 'image/png', size: 10 })).toThrow()
    const chunkEvent = finalizeEvent(
      buildSocialMediaChunkTemplate(chunks.chunks[0], { hashtag: 'nostr-webrtc' }),
      generateSecretKey(),
    )
    expect(chunkEvent.kind).toBe(30077)
    expect(parseSocialMediaChunkEvent(chunkEvent).part).toBe(chunks.chunks[0].part)
  })

  it('publishes encrypted-password P2P discussion announcements and radio announcements', () => {
    const hostSk = generateSecretKey()
    const hostPk = getPublicKey(hostSk)
    const postId = 'a'.repeat(64)
    const discussion: SocialDiscussionInfo = {
      roomKey: `${hostPk}:room-abc:private`,
      roomId: 'room-abc',
      hostPubkey: hostPk,
      hostName: 'Host',
      title: 'Post discussion',
      password: 'random-password-123456',
      isPrivate: true,
      createdAt: 100,
    }
    const discussionEvent = finalizeEvent(
      buildDiscussionAnnouncementTemplate(postId, discussion, { hashtag: 'nostr-webrtc' }),
      hostSk,
    )
    expect(discussionEvent.kind).toBe(1)
    const parsed = parseDiscussionAnnouncementEvent(discussionEvent)
    expect(parsed?.kind).toBe('discussion')
    expect((parsed?.info as SocialDiscussionInfo).password).toBe('random-password-123456')
    expect((parsed?.info as SocialDiscussionInfo).roomKey).toBe(`${hostPk}:room-abc:private`)
    // Only the host pubkey can author the announcement; a forged host pubkey is rejected.
    const forged = buildDiscussionAnnouncementTemplate(postId, { ...discussion, hostPubkey: 'b'.repeat(64) }, { hashtag: 'nostr-webrtc' })
    expect(parseDiscussionAnnouncementEvent(finalizeEvent(forged, hostSk))).toBeNull()
    const invite = buildRoomInvite({ roomId: discussion.roomId, hostPubkey: discussion.hostPubkey, hostName: discussion.hostName, title: discussion.title, password: discussion.password })
    expect(normalizeRoomInvite(invite).roomKey).toBe(discussion.roomKey)

    const radio: SocialRadioInfo = {
      roomKey: `${hostPk}:radio1:public`,
      roomId: 'radio1',
      hostPubkey: hostPk,
      hostName: 'Host',
      title: 'Live podcast',
      description: 'Episode 1',
      isPrivate: false,
      live: true,
      createdAt: 200,
    }
    const radioEvent = finalizeEvent(buildRadioAnnouncementTemplate(radio, { hashtag: 'nostr-webrtc' }), hostSk)
    const parsedRadio = parseRadioAnnouncementEvent(radioEvent)
    expect(parsedRadio?.kind).toBe('radio')
    expect((parsedRadio?.info as SocialRadioInfo).live).toBe(true)
    const endedEvent = finalizeEvent(buildRadioAnnouncementTemplate({ ...radio, live: false }, { hashtag: 'nostr-webrtc' }), hostSk)
    expect((parseRadioAnnouncementEvent(endedEvent)?.info as SocialRadioInfo).live).toBe(false)
  })
})

describe('SocialService end-to-end with relays (mock Nostr)', () => {
  it('publishes posts, replies, media chunks, reconstructs media and rejects tampered or unsigned events', async () => {
    const fake = makeFakeNostr()
    const service = new SocialService(fake.service)
    service.start()
    const post = await service.publishPost({
      title: 'With image',
      body: 'Hello world',
      hashtags: ['test'],
      images: [{ dataUrl: PNG_DATA_URL, name: 'pixel.png', mime: 'image/png', size: 70 }],
    })
    expect(fake.published.some((e) => e.kind === 1)).toBe(true)
    expect(fake.published.some((e) => e.kind === 30077 && e.tags.some((t) => t[0] === 't' && t[1] === SOCIAL_MARKERS.MEDIA))).toBe(true)
    expect(post.payload.media).toHaveLength(1)
    expect(service.rootPosts()).toHaveLength(1)
    const mediaRef = post.payload.media[0]
    const dataUrl = await service.fetchMedia(post, mediaRef)
    expect(dataUrl).toBe(PNG_DATA_URL)
    expect(service.cachedMedia(post, mediaRef)).toBe(PNG_DATA_URL)

    // Tampered chunk on relay fails hash verification.
    const tamperedId = 'tampered1'
    const tamperedChunks = buildSocialMediaChunks({ dataUrl: PNG_DATA_URL, name: 't.png', mime: 'image/png', size: 70 })
    fake.storedMedia.push(
      finalizeEvent(
        buildSocialMediaChunkTemplate({ ...tamperedChunks.chunks[0], part: `${PNG_DATA_URL.slice(0, -4)}AAAA` }, { hashtag: 'nostr-webrtc' }),
        fake.secret,
      ),
    )
    const tamperedPost = {
      ...post,
      payload: {
        ...post.payload,
        media: [{ ...tamperedChunks.ref, id: tamperedChunks.mediaId }],
      },
    }
    await expect(service.fetchMedia(tamperedPost as any, tamperedChunks.ref)).rejects.toThrow(/hash mismatch|incomplete/)

    // Reply thread
    const reply = await service.publishReply(post, { body: 'Reply text' })
    expect(service.repliesFor(post.eventId)).toHaveLength(1)
    expect(reply.payload.replyTo?.eventId).toBe(post.eventId)

    // Discussion and radio announcements
    const discussion = await service.publishDiscussion(post.eventId, {
      roomKey: `${fake.pubkey}:room1:private`,
      roomId: 'room1',
      hostPubkey: fake.pubkey,
      hostName: 'Host',
      title: 'Thread room',
      password: 'secret-password-1',
      isPrivate: true,
      createdAt: Date.now(),
    })
    expect(discussion.kind).toBe('discussion')
    expect(service.discussionFor(post.eventId)?.roomId).toBe('room1')
    const radio = await service.publishRadio({
      roomKey: `${fake.pubkey}:radio1:public`,
      roomId: 'radio1',
      hostPubkey: fake.pubkey,
      hostName: 'Host',
      title: 'My radio',
      isPrivate: false,
      live: true,
      createdAt: Date.now(),
    })
    expect(radio.kind).toBe('radio')
    expect(service.radioStations().map((s) => s.title)).toContain('My radio')

    // Unsigned / tampered event is ignored by the subscription handler.
    const forged = { ...post.event, content: 'tampered content' }
    fake.emit(forged as Event)
    expect(service.posts.value.some((p) => p.payload.body === 'tampered content')).toBe(false)
    service.stop()
  })

  it('parses structured order/update DMs correctly and rejects tampered snapshots', () => {
    const content = parseDmContent(JSON.stringify({ v: 1, type: 'order-update', orderId: 'ord_abc12345', status: 'PRODUCT_SHIPPED', actorPubkey: 'a'.repeat(64), at: 100 }))
    expect(content.kind).toBe('order-update')
    expect(() =>
      normalizeOrderUpdateMessage({ v: 1, type: 'order-update', orderId: 'bad', status: 'PRODUCT_SHIPPED', actorPubkey: 'a'.repeat(64), at: 100 }),
    ).toThrow()
    expect(() =>
      normalizeOrderUpdateMessage({ v: 1, type: 'order-update', orderId: 'ord_abc12345', status: 'AWAITING_PAYMENT', actorPubkey: 'bad', at: 100 }),
    ).toThrow()
  })
})
