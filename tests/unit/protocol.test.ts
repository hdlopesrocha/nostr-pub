import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import {
  CLIENT_TAG,
  DEFAULT_HASHTAG,
  KINDS,
  MARKERS,
  PasswordRequiredError,
  ProtocolError,
  answerOfferIdFromTags,
  answerFilter,
  buildAnswerTemplate,
  buildDeleteTemplate,
  buildOfferTemplate,
  buildSignalTemplate,
  deletionFeedFilter,
  firstTag,
  hasTag,
  normalizeHashtag,
  offerAddress,
  offerFeedFilter,
  offerEventIsPrivate,
  parseAnswerEvent,
  parseOfferAddress,
  parseOfferEvent,
  parseOfferSummaryFields,
  parseSignalEvent,
  randomId,
  signalFilter,
  tagValues,
  type AnswerPayload,
  type OfferPayload,
  type RenegAnswerPayload,
  type RenegOfferPayload,
} from '../../src/lib/protocol'
import { WrongPasswordError } from '../../src/lib/crypto'

const hostSk = generateSecretKey()
const guestSk = generateSecretKey()
const hostPk = getPublicKey(hostSk)
const guestPk = getPublicKey(guestSk)

function makeOfferPayload(overrides: Partial<OfferPayload> = {}): OfferPayload {
  return {
    v: 1,
    type: 'offer',
    offerId: 'room1-s1',
    roomId: 'room1',
    title: 'Design review',
    mode: 'duplex',
    hashtag: 'nostr-webrtc',
    hostName: 'Alice',
    caps: { audio: true, video: true, data: true },
    guestSlots: ['mic', 'cam', 'screen'],
    sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' },
    createdAt: 1766000000000,
    ...overrides,
  }
}

describe('tags and addresses', () => {
  it('normalizes hashtags', () => {
    expect(DEFAULT_HASHTAG).toBe('nostr-pub')
    expect(normalizeHashtag('  #Nostr WebRTC!! ')).toBe('nostr-webrtc')
    expect(normalizeHashtag('')).toBe(DEFAULT_HASHTAG)
    expect(normalizeHashtag('---')).toBe(DEFAULT_HASHTAG)
    expect(normalizeHashtag('My_Room-2')).toBe('my_room-2')
    expect(normalizeHashtag('a'.repeat(80))).toHaveLength(48)
  })

  it('builds and parses offer addresses', () => {
    const address = offerAddress(hostPk, 'room1-s1')
    expect(address).toBe(`30069:${hostPk}:room1-s1`)
    expect(parseOfferAddress(address)).toEqual({ pubkey: hostPk, offerId: 'room1-s1' })
    expect(parseOfferAddress(`30069:${hostPk}:room:with:colons`)).toEqual({ pubkey: hostPk, offerId: 'room:with:colons' })
    expect(parseOfferAddress('1069:abc:def')).toBeNull()
    expect(parseOfferAddress('garbage')).toBeNull()
  })

  it('builds standard filters around the hashtag', () => {
    expect(offerFeedFilter('Nostr-WebRTC')).toEqual({ kinds: [30069], '#t': ['nostr-webrtc'] })
    expect(deletionFeedFilter('x')).toEqual({ kinds: [5], '#t': ['x'] })
    expect(answerFilter('x', hostPk)).toEqual({ kinds: [1069], '#t': ['x'], '#p': [hostPk] })
    expect(signalFilter('x', guestPk)).toEqual({ kinds: [20069], '#t': ['x'], '#p': [guestPk] })
    expect(randomId(8)).toMatch(/^[0-9a-f]{16}$/)
    expect(randomId(8)).not.toBe(randomId(8))
  })

  it('keeps kind ranges standards-compliant', () => {
    // Addressable (parameterized replaceable) range 30000-39999
    expect(KINDS.OFFER).toBeGreaterThanOrEqual(30000)
    expect(KINDS.OFFER).toBeLessThan(40000)
    // Ephemeral range 20000-29999
    expect(KINDS.SIGNAL).toBeGreaterThanOrEqual(20000)
    expect(KINDS.SIGNAL).toBeLessThan(30000)
    // Regular range 1000-9999 and universal deletion kind 5
    expect(KINDS.ANSWER).toBeGreaterThanOrEqual(1000)
    expect(KINDS.ANSWER).toBeLessThan(10000)
    expect(KINDS.DELETE).toBe(5)
  })
})

describe('offer events (kind 30069)', () => {
  it('builds a public offer with addressable tags', async () => {
    const payload = makeOfferPayload()
    const expirationSec = 1766000150
    const template = await buildOfferTemplate(payload, { isPrivate: false, expirationSec, createdAt: 1766000000 })
    expect(template.kind).toBe(30069)
    expect(template.created_at).toBe(1766000000)
    expect(firstTag(template, 'd')).toBe('room1-s1')
    expect(tagValues(template, 't')).toEqual(
      expect.arrayContaining(['nostr-webrtc', 'webrtc-offer', 'webrtc-public', 'mode-duplex']),
    )
    expect(firstTag(template, 'subject')).toBe('Design review')
    expect(firstTag(template, 'expiration')).toBe(String(expirationSec))
    expect(firstTag(template, 'client')).toBe(CLIENT_TAG)
    expect(JSON.parse(template.content)).toEqual(payload)

    const event = finalizeEvent(template, hostSk)
    const parsed = await parseOfferEvent(event)
    expect(parsed.isPrivate).toBe(false)
    expect(parsed.expirationSec).toBe(expirationSec)
    expect(parsed.payload).toEqual(payload)
    expect(offerEventIsPrivate(event)).toBe(false)
    expect(parseOfferSummaryFields(event)).toEqual({
      offerId: 'room1-s1',
      isPrivate: false,
      expirationSec,
    })
  })

  it('renewal keeps the d tag but yields a new event id and later timestamps', async () => {
    const payload = makeOfferPayload()
    const first = finalizeEvent(
      await buildOfferTemplate(payload, { isPrivate: false, expirationSec: 1766000300, createdAt: 1766000200 }),
      hostSk,
    )
    const renewed = finalizeEvent(
      await buildOfferTemplate(payload, { isPrivate: false, expirationSec: 1766000450, createdAt: 1766000250 }),
      hostSk,
    )
    expect(firstTag(renewed, 'd')).toBe(firstTag(first, 'd'))
    expect(renewed.id).not.toBe(first.id)
    expect(renewed.created_at).toBeGreaterThan(first.created_at)
    expect(renewed.content).toBe(first.content)
    expect(Number(firstTag(renewed, 'expiration'))).toBeGreaterThan(Number(firstTag(first, 'expiration')))
  })

  it('encrypts private offers and hides title, mode, caps and host name', async () => {
    const payload = makeOfferPayload({ mode: 'broadcast', title: 'Top secret', hostName: 'Alice' })
    const template = await buildOfferTemplate(payload, {
      isPrivate: true,
      password: 's3cret-pass',
      expirationSec: 1766000150,
      createdAt: 1766000000,
    })
    expect(template.content).not.toContain('Top secret')
    expect(template.content).not.toContain('Alice')
    expect(template.content).not.toContain('v=0')
    expect(hasTag(template, 't', 'webrtc-private')).toBe(true)
    expect(hasTag(template, 't', 'mode-broadcast')).toBe(false)
    expect(tagValues(template, 't').filter((t) => t.startsWith('mode-'))).toEqual([])
    expect(firstTag(template, 'subject')).toBeUndefined()
    const tags = template.tags.map((t) => t[0]).sort()
    expect(tags).toEqual(['client', 'd', 'expiration', 't', 't', 't'])

    const event = finalizeEvent(template, hostSk)
    expect(offerEventIsPrivate(event)).toBe(true)
    expect(parseOfferSummaryFields(event).isPrivate).toBe(true)

    await expect(parseOfferEvent(event)).rejects.toBeInstanceOf(PasswordRequiredError)
    await expect(parseOfferEvent(event, { password: 'wrong' })).rejects.toBeInstanceOf(WrongPasswordError)
    const parsed = await parseOfferEvent(event, { password: 's3cret-pass' })
    expect(parsed.isPrivate).toBe(true)
    expect(parsed.payload).toEqual(payload)
  })

  it('rejects malformed or mismatched offers', async () => {
    const payload = makeOfferPayload()
    const template = await buildOfferTemplate(payload, { isPrivate: false, expirationSec: 1766000150 })
    const event = finalizeEvent(template, hostSk)

    await expect(parseOfferEvent({ ...event, kind: 1 })).rejects.toBeInstanceOf(ProtocolError)
    await expect(parseOfferEvent({ ...event, tags: event.tags.filter((t) => t[0] !== 'd') })).rejects.toBeInstanceOf(
      ProtocolError,
    )
    await expect(
      parseOfferEvent({ ...event, tags: event.tags.map((t) => (t[0] === 'd' ? ['d', 'other-slot'] : t)) }),
    ).rejects.toBeInstanceOf(ProtocolError)
    await expect(parseOfferEvent({ ...event, content: 'not json' })).rejects.toBeInstanceOf(ProtocolError)
    await expect(
      parseOfferEvent({ ...event, tags: event.tags.filter((t) => t[1] !== 'webrtc-offer') }),
    ).rejects.toBeInstanceOf(ProtocolError)
  })

  it('normalizes untrusted payload fields', async () => {
    const dirty = {
      v: 1,
      type: 'offer',
      offerId: 'x-s1',
      roomId: 'x',
      title: '  Bad\u0000 title  ',
      mode: 'duplex',
      hashtag: '#My Tag',
      hostName: '',
      caps: { audio: 1, video: 0, data: true },
      guestSlots: ['mic', 'bogus', 'mic', 'cam'],
      sdp: { type: 'offer', sdp: 'v=0\r\nx' },
      createdAt: 123,
    }
    const template = await buildOfferTemplate(makeOfferPayload({ offerId: 'x-s1', roomId: 'x' }), {
      isPrivate: false,
      expirationSec: 1766000200,
    })
    const event = finalizeEvent({ ...template, content: JSON.stringify(dirty) }, hostSk)
    const parsed = await parseOfferEvent(event)
    expect(parsed.payload.title).toBe('Bad title')
    expect(parsed.payload.hostName).toBe('Host')
    expect(parsed.payload.hashtag).toBe('my-tag')
    expect(parsed.payload.caps).toEqual({ audio: true, video: false, data: true })
    expect(parsed.payload.guestSlots).toEqual(['mic', 'cam'])
  })
})

describe('answer events (kind 1069)', () => {
  const answer: AnswerPayload = {
    v: 1,
    type: 'answer',
    offerId: 'room1-s1',
    roomId: 'room1',
    hashtag: 'nostr-webrtc',
    name: 'Bob',
    sdp: { type: 'answer', sdp: 'v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n' },
    createdAt: 1766000005000,
  }

  it('builds public answers referencing the offer address, event id and host', async () => {
    const offerEventId = 'a'.repeat(64)
    const template = await buildAnswerTemplate(answer, {
      isPrivate: false,
      hostPubkey: hostPk,
      offerEventId,
      hashtag: 'nostr-webrtc',
      expirationSec: 1766000120,
      createdAt: 1766000005,
    })
    expect(template.kind).toBe(1069)
    expect(template.created_at).toBe(1766000005)
    expect(tagValues(template, 't')).toEqual(
      expect.arrayContaining(['nostr-webrtc', 'webrtc-answer', 'webrtc-public']),
    )
    expect(tagValues(template, 'p')).toEqual([hostPk])
    expect(tagValues(template, 'a')).toEqual([`30069:${hostPk}:room1-s1`])
    expect(tagValues(template, 'e')).toEqual([offerEventId])
    expect(firstTag(template, 'expiration')).toBe('1766000120')
    expect(hasTag(template, 't', MARKERS.ANSWER)).toBe(true)

    const event = finalizeEvent(template, guestSk)
    expect(answerOfferIdFromTags(event)).toBe('room1-s1')
    const parsed = await parseAnswerEvent(event, { fromPubkey: hostPk })
    expect(parsed.isPrivate).toBe(false)
    expect(parsed.payload).toEqual(answer)
    await expect(parseAnswerEvent(event, { fromPubkey: guestPk })).rejects.toThrow('not addressed to this host')
  })

  it('encrypts private answers while keeping routing tags readable', async () => {
    const template = await buildAnswerTemplate(answer, {
      isPrivate: true,
      password: 'pw-private',
      hostPubkey: hostPk,
      offerEventId: 'b'.repeat(64),
      hashtag: 'nostr-webrtc',
      expirationSec: 1766000120,
    })
    expect(hasTag(template, 't', 'webrtc-private')).toBe(true)
    expect(template.content).not.toContain('Bob')
    expect(template.content).not.toContain('v=0')
    const event = finalizeEvent(template, guestSk)
    expect(answerOfferIdFromTags(event)).toBe('room1-s1')
    await expect(parseAnswerEvent(event)).rejects.toBeInstanceOf(PasswordRequiredError)
    await expect(parseAnswerEvent(event, { password: 'nope' })).rejects.toBeInstanceOf(WrongPasswordError)
    const parsed = await parseAnswerEvent(event, { password: 'pw-private', fromPubkey: hostPk })
    expect(parsed.payload).toEqual(answer)
    expect(parsed.isPrivate).toBe(true)
  })

  it('rejects mismatched offer ids', async () => {
    const template = await buildAnswerTemplate(answer, {
      isPrivate: false,
      hostPubkey: hostPk,
      hashtag: 'nostr-webrtc',
      expirationSec: 5,
    })
    // a tag still points at room1-s1, but the payload claims another offer id.
    const event = finalizeEvent({ ...template, content: JSON.stringify({ ...answer, offerId: 'other-s9' }) }, guestSk)
    await expect(parseAnswerEvent(event)).rejects.toThrow('does not match its a tag')
  })
})

describe('signal events (kind 20069, ephemeral)', () => {
  const renegOffer: RenegOfferPayload = {
    v: 1,
    type: 'reneg-offer',
    sessionId: 'sess-1',
    renegId: 'reneg-1',
    sdp: { type: 'offer', sdp: 'v=0\r\no=- 3 2 IN IP4 127.0.0.1\r\n' },
    tracks: [
      {
        key: 'local:cam',
        mid: '4',
        kind: 'video',
        label: 'Alice · Camera',
        owner: 'Alice',
        slot: 'cam',
        source: 'local',
      },
    ],
  }
  const renegAnswer: RenegAnswerPayload = {
    v: 1,
    type: 'reneg-answer',
    sessionId: 'sess-1',
    renegId: 'reneg-1',
    sdp: { type: 'answer', sdp: 'v=0\r\no=- 4 2 IN IP4 127.0.0.1\r\n' },
  }

  it('publishes public signals as p-tagged ephemeral events', async () => {
    const template = await buildSignalTemplate(renegOffer, {
      isPrivate: false,
      recipient: guestPk,
      hashtag: 'nostr-webrtc',
      createdAt: 1766000010,
    })
    expect(template.kind).toBe(20069)
    expect(template.kind).toBeGreaterThanOrEqual(20000)
    expect(template.kind).toBeLessThan(30000)
    expect(tagValues(template, 't')).toEqual(['nostr-webrtc', 'webrtc-signal'])
    expect(tagValues(template, 'p')).toEqual([guestPk])
    expect(hasTag(template, 't', 'webrtc-private')).toBe(false)
    const event = finalizeEvent(template, hostSk)
    const parsed = await parseSignalEvent(event)
    expect(parsed).toEqual(renegOffer)

    const answerTemplate = await buildSignalTemplate(renegAnswer, {
      isPrivate: false,
      recipient: hostPk,
      hashtag: 'nostr-webrtc',
    })
    const parsedAnswer = await parseSignalEvent(finalizeEvent(answerTemplate, guestSk))
    expect(parsedAnswer).toEqual(renegAnswer)
  })

  it('encrypts private signals and still requires the password', async () => {
    const template = await buildSignalTemplate(renegOffer, {
      isPrivate: true,
      password: 'signal-pw',
      recipient: guestPk,
      hashtag: 'nostr-webrtc',
    })
    expect(template.content).not.toContain('local:cam')
    expect(template.content).not.toContain('v=0')
    const event = finalizeEvent(template, hostSk)
    await expect(parseSignalEvent(event, { isPrivate: true })).rejects.toBeInstanceOf(PasswordRequiredError)
    await expect(parseSignalEvent(event, { isPrivate: true, password: 'bad' })).rejects.toBeInstanceOf(
      WrongPasswordError,
    )
    const parsed = await parseSignalEvent(event, { isPrivate: true, password: 'signal-pw' })
    expect(parsed).toEqual(renegOffer)
  })

  it('builds and parses answer-rejected notices (public and private)', async () => {
    const rejected = { v: 1 as const, type: 'answer-rejected' as const, offerId: 'room1-s1', reason: 'taken' as const }
    const pubTemplate = await buildSignalTemplate(rejected, {
      isPrivate: false,
      recipient: guestPk,
      hashtag: 'nostr-webrtc',
      createdAt: 1766000020,
    })
    expect(pubTemplate.kind).toBe(20069)
    expect(tagValues(pubTemplate, 'p')).toEqual([guestPk])
    const pubEvent = finalizeEvent(pubTemplate, hostSk)
    expect(await parseSignalEvent(pubEvent)).toEqual(rejected)

    const privTemplate = await buildSignalTemplate(rejected, {
      isPrivate: true,
      password: 'pw',
      recipient: guestPk,
      hashtag: 'nostr-webrtc',
    })
    expect(privTemplate.content).not.toContain('room1-s1')
    const privEvent = finalizeEvent(privTemplate, hostSk)
    await expect(parseSignalEvent(privEvent, { isPrivate: true, password: 'bad' })).rejects.toBeInstanceOf(
      WrongPasswordError,
    )
    expect(await parseSignalEvent(privEvent, { isPrivate: true, password: 'pw' })).toEqual(rejected)

    // Unknown reasons normalize to 'taken'; missing offerId is rejected.
    const fallback = finalizeEvent(
      {
        kind: 20069,
        created_at: 1,
        tags: [['t', 'nostr-webrtc'], ['t', 'webrtc-signal'], ['p', guestPk]],
        content: JSON.stringify({ v: 1, type: 'answer-rejected', offerId: 'x-s1', reason: 'bogus' }),
      },
      hostSk,
    )
    expect(await parseSignalEvent(fallback)).toEqual({
      v: 1,
      type: 'answer-rejected',
      offerId: 'x-s1',
      reason: 'taken',
    })
    const missing = finalizeEvent(
      {
        kind: 20069,
        created_at: 1,
        tags: [['t', 'nostr-webrtc'], ['t', 'webrtc-signal'], ['p', guestPk]],
        content: JSON.stringify({ v: 1, type: 'answer-rejected' }),
      },
      hostSk,
    )
    await expect(parseSignalEvent(missing)).rejects.toBeInstanceOf(ProtocolError)
  })

  it('rejects malformed signals and bad SDP types', async () => {
    const template = await buildSignalTemplate({ ...renegAnswer, sdp: { type: 'offer', sdp: 'v=0\r\nx' } } as any, {
      isPrivate: false,
      recipient: hostPk,
      hashtag: 'nostr-webrtc',
    })
    await expect(parseSignalEvent(finalizeEvent(template, guestSk))).rejects.toBeInstanceOf(ProtocolError)

    const unknown = finalizeEvent(
      {
        kind: 20069,
        created_at: 1,
        tags: [['t', 'nostr-webrtc'], ['t', 'webrtc-signal'], ['p', hostPk]],
        content: JSON.stringify({ v: 1, type: 'something-else' }),
      },
      guestSk,
    )
    await expect(parseSignalEvent(unknown)).rejects.toBeInstanceOf(ProtocolError)
  })
})

describe('deletion requests (kind 5)', () => {
  it('references event ids, addresses, kinds and the hashtag', () => {
    const template = buildDeleteTemplate({
      eventIds: ['a'.repeat(64), 'b'.repeat(64), 'a'.repeat(64), ''],
      addresses: [`30069:${hostPk}:room1-s1`, `30069:${hostPk}:room1-s1`],
      kinds: [30069, 30069],
      hashtag: '#Nostr-WebRTC',
      reason: 'Offer consumed',
      createdAt: 1766000020,
    })
    expect(template.kind).toBe(5)
    expect(template.created_at).toBe(1766000020)
    expect(template.content).toBe('Offer consumed')
    expect(template.tags).toEqual([
      ['e', 'a'.repeat(64)],
      ['e', 'b'.repeat(64)],
      ['a', `30069:${hostPk}:room1-s1`],
      ['k', '30069'],
      ['t', 'nostr-webrtc'],
    ])
    // Parsing a deletion does not require encryption; hashtag helpers find it.
    const event = finalizeEvent(template, hostSk)
    expect(hasTag(event, 't', 'nostr-webrtc')).toBe(true)
    expect(tagValues(event, 'k')).toEqual(['30069'])
  })
})
