import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip19 } from 'nostr-tools'
import {
  MESSENGER_MARKERS,
  STRONG_PASSWORD_DEFAULT_LENGTH,
  buildCallSignal,
  buildContactListTemplate,
  buildDmTemplate,
  buildLiveLocationShare,
  buildRoomInvite,
  cleanContactName,
  dmPeerForEvent,
  generateStrongPassword,
  isCallSignalStatus,
  normalizeCallSignal,
  normalizeContactInputs,
  normalizeLiveLocationShare,
  normalizePubkeyInput,
  normalizeRoomInvite,
  parseContactListEvent,
  parseDmContent,
  serializeCallSignal,
  serializeLiveLocationShare,
  serializeRoomInvite,
} from '../../src/lib/messengerProtocol'
import { ProtocolError } from '../../src/lib/protocol'

const aliceSk = generateSecretKey()
const alicePk = getPublicKey(aliceSk)
const bobSk = generateSecretKey()
const bobPk = getPublicKey(bobSk)

describe('strong password generator', () => {
  it('generates long random passwords with mixed character classes', () => {
    const a = generateStrongPassword()
    const b = generateStrongPassword()
    expect(a).toHaveLength(STRONG_PASSWORD_DEFAULT_LENGTH)
    expect(a).not.toBe(b)
    expect(a).toMatch(/^[A-HJ-NP-Za-km-z2-9_-]+$/)
    expect(a).toMatch(/[A-Z]/)
    expect(a).toMatch(/[a-z]/)
    expect(a).toMatch(/[2-9]/)
    expect(generateStrongPassword(32)).toHaveLength(32)
    expect(generateStrongPassword(3)).toHaveLength(12)
    expect(generateStrongPassword(999)).toHaveLength(128)
    for (let i = 0; i < 200; i++) {
      const password = generateStrongPassword()
      expect(password).toHaveLength(STRONG_PASSWORD_DEFAULT_LENGTH)
      expect(password).toMatch(/[A-Z]/)
      expect(password).toMatch(/[a-z]/)
      expect(password).toMatch(/[2-9]/)
    }
  })
})

describe('contacts protocol (kind 3)', () => {
  it('builds and parses contact lists with petnames', () => {
    const template = buildContactListTemplate(
      [
        { pubkey: bobPk, name: 'Bob' },
        { pubkey: alicePk, name: '' },
      ],
      { hashtag: 'nostr-webrtc', createdAt: 1766000000 },
    )
    expect(template.kind).toBe(3)
    expect(template.created_at).toBe(1766000000)
    expect(template.content).toBe('')
    expect(template.tags).toContainEqual(['t', 'nostr-webrtc'])
    expect(template.tags).toContainEqual(['p', bobPk, '', 'Bob'])
    expect(template.tags).toContainEqual(['p', alicePk])
    const event = finalizeEvent(template, aliceSk)
    expect(parseContactListEvent(event)).toEqual([
      { pubkey: bobPk, name: 'Bob' },
      { pubkey: alicePk, name: '' },
    ])
  })

  it('normalizes inputs and rejects invalid public keys', () => {
    expect(normalizePubkeyInput(bobPk.toUpperCase())).toBe(bobPk)
    expect(normalizePubkeyInput(nip19.npubEncode(bobPk))).toBe(bobPk)
    expect(normalizePubkeyInput('not-a-key')).toBeNull()
    expect(normalizePubkeyInput('npub1invalid')).toBeNull()
    expect(normalizePubkeyInput('')).toBeNull()
    expect(cleanContactName('  Bob\u0000  the   Builder  ')).toBe('Bob the Builder')
    expect(normalizeContactInputs([
      { pubkey: bobPk, name: 'Bob' },
      { pubkey: bobPk.toUpperCase(), name: 'Duplicate' },
      { pubkey: 'bad', name: 'Nope' },
    ])).toEqual([{ pubkey: bobPk, name: 'Bob' }])
    const event = finalizeEvent(buildContactListTemplate([], { hashtag: 'x' }), aliceSk)
    expect(() => parseContactListEvent({ ...event, kind: 1 })).toThrow('contact list')
  })
})

describe('direct messages (kind 4 / NIP-04)', () => {
  it('builds encrypted DM templates with recipient and hashtag tags', () => {
    const ciphertext = nip04.encrypt(aliceSk, bobPk, 'hello bob')
    const template = buildDmTemplate(ciphertext, { recipient: bobPk, hashtag: 'Nostr-WebRTC', createdAt: 1766000100 })
    expect(template.kind).toBe(4)
    expect(template.created_at).toBe(1766000100)
    expect(template.tags).toContainEqual(['p', bobPk])
    expect(template.tags).toContainEqual(['t', 'nostr-webrtc'])
    expect(template.tags).toContainEqual(['t', MESSENGER_MARKERS.DM])
    expect(template.content).not.toContain('hello bob')
  })

  it('resolves the remote peer for incoming and outgoing events', () => {
    const event = finalizeEvent(buildDmTemplate('cipher', { recipient: bobPk, hashtag: 'nostr-webrtc' }), aliceSk)
    expect(dmPeerForEvent(event, alicePk)).toBe(bobPk)
    expect(dmPeerForEvent(event, bobPk)).toBe(alicePk)
    expect(dmPeerForEvent(event, getPublicKey(generateSecretKey()))).toBeNull()
    expect(dmPeerForEvent({ ...event, kind: 1 }, bobPk)).toBeNull()
    expect(dmPeerForEvent({ ...event, tags: [['t', 'nostr-webrtc']] }, bobPk)).toBeNull()
  })

  it('round-trips NIP-04 DMs between two identities', () => {
    const plaintext = 'Meet at the café — bring the USB-C hub'
    const encrypted = nip04.encrypt(aliceSk, bobPk, plaintext)
    expect(encrypted).not.toContain('café')
    expect(nip04.decrypt(bobSk, alicePk, encrypted)).toBe(plaintext)
    expect(nip04.decrypt(aliceSk, bobPk, encrypted)).toBe(plaintext)
    expect(() => nip04.decrypt(generateSecretKey(), alicePk, encrypted)).toThrow()
  })
})

describe('room invitations inside DMs', () => {
  it('builds, normalizes, serializes and parses invitations', () => {
    const password = generateStrongPassword(24)
    const invite = buildRoomInvite({
      roomId: 'a1b2c3d4',
      hostPubkey: alicePk,
      hostName: 'Alice',
      title: 'Buyer handoff',
      password,
      createdAt: 1766000200000,
    })
    expect(invite.roomKey).toBe(`${alicePk}:a1b2c3d4:private`)
    expect(invite.password).toBe(password)
    expect(normalizeRoomInvite({ ...invite })).toEqual(invite)
    expect(normalizeRoomInvite({ ...invite, roomKey: undefined })).toEqual(invite)

    const serialized = serializeRoomInvite(invite)
    expect(serialized).not.toBe('')
    expect(parseDmContent(serialized)).toEqual({ kind: 'invite', invite })

    // Plain text is preserved; ordinary JSON-looking text stays text.
    expect(parseDmContent('  hello there  ')).toEqual({ kind: 'text', text: '  hello there  ' })
    expect(parseDmContent('{"hello":1}')).toEqual({ kind: 'text', text: '{"hello":1}' })
    expect(parseDmContent(JSON.stringify({ ...invite, roomKey: `${bobPk}:a1b2c3d4:private` })).kind).toBe('text')
  })

  it('validates invitation fields', () => {
    const base = {
      v: 1,
      type: 'room-invite',
      roomId: 'room1234',
      hostPubkey: alicePk,
      hostName: 'Alice',
      title: 'Handoff',
      password: 'a-strong-password-123',
      createdAt: Date.now(),
    }
    expect(() => normalizeRoomInvite({ ...base, hostPubkey: 'bad' })).toThrow(ProtocolError)
    expect(() => normalizeRoomInvite({ ...base, roomId: 'x' })).toThrow(ProtocolError)
    expect(() => normalizeRoomInvite({ ...base, password: 'short' })).toThrow(ProtocolError)
    expect(() => normalizeRoomInvite({ ...base, v: 2 })).toThrow(ProtocolError)
    expect(normalizeRoomInvite({ ...base, title: '  ', hostName: '' })).toMatchObject({
      title: 'Private room',
      hostName: 'Host',
    })
  })

  it('marks call invitations with purpose/media and preserves them through serialization', () => {
    const base = buildRoomInvite({
      roomId: 'call1234',
      hostPubkey: alicePk,
      hostName: 'Alice',
      title: 'Nostr call',
      password: generateStrongPassword(24),
      purpose: 'call',
      media: 'audio',
    })
    expect(base.purpose).toBe('call')
    expect(base.media).toBe('audio')
    expect(parseDmContent(serializeRoomInvite(base))).toEqual({ kind: 'invite', invite: base })

    // Call purpose without media defaults to video.
    const video = normalizeRoomInvite({ ...base, media: undefined })
    expect(video.purpose).toBe('call')
    expect(video.media).toBe('video')
    expect(buildRoomInvite({ ...base, media: 'video' }).media).toBe('video')

    // Regular room invites omit the optional call fields (unchanged wire shape).
    const regular = buildRoomInvite({
      roomId: 'room1234',
      hostPubkey: alicePk,
      hostName: 'Alice',
      title: 'Room',
      password: generateStrongPassword(24),
    })
    expect('purpose' in regular).toBe(false)
    expect('media' in regular).toBe(false)
    // Unknown purpose values are ignored rather than turning a room into a call.
    expect('purpose' in normalizeRoomInvite({ ...regular, purpose: 'other' })).toBe(false)
  })

  it('builds, validates and parses encrypted call control signals', () => {
    const signal = buildCallSignal({
      callId: 'call1234',
      roomId: 'call1234',
      status: 'declined',
      createdAt: 1766000500000,
    })
    expect(signal).toEqual({
      v: 1,
      type: 'call-signal',
      callId: 'call1234',
      roomId: 'call1234',
      status: 'declined',
      createdAt: 1766000500000,
    })
    expect(isCallSignalStatus('busy')).toBe(true)
    expect(isCallSignalStatus('missed')).toBe(false)
    expect(normalizeCallSignal(signal)).toEqual(signal)
    expect(parseDmContent(serializeCallSignal(signal))).toEqual({ kind: 'call-signal', signal })

    for (const status of ['busy', 'cancelled', 'ended'] as const) {
      expect(buildCallSignal({ callId: 'room9999', roomId: 'room9999', status }).status).toBe(status)
    }
    expect(() => normalizeCallSignal({ ...signal, status: 'ringing' })).toThrow(ProtocolError)
    expect(() => normalizeCallSignal({ ...signal, callId: 'x' })).toThrow(ProtocolError)
    expect(() => normalizeCallSignal({ ...signal, roomId: '' })).toThrow(ProtocolError)
    expect(() => normalizeCallSignal({ ...signal, v: 2 })).toThrow(ProtocolError)

    // Call signals travel NIP-04 encrypted like other DM payloads.
    const encrypted = nip04.encrypt(aliceSk, bobPk, serializeCallSignal(signal))
    expect(encrypted).not.toContain('call1234')
    expect(encrypted).not.toContain('declined')
    expect(parseDmContent(nip04.decrypt(bobSk, alicePk, encrypted))).toEqual({ kind: 'call-signal', signal })
  })

  it('travels encrypted inside NIP-04 DM content', () => {
    const invite = buildRoomInvite({
      roomId: 'room9999',
      hostPubkey: alicePk,
      hostName: 'Alice',
      title: 'Secret handoff',
      password: generateStrongPassword(24),
    })
    const plaintext = serializeRoomInvite(invite)
    const encrypted = nip04.encrypt(aliceSk, bobPk, plaintext)
    expect(encrypted).not.toContain('room9999')
    expect(encrypted).not.toContain('Secret handoff')
    expect(encrypted).not.toContain(invite.password)
    const decrypted = nip04.decrypt(bobSk, alicePk, encrypted)
    expect(parseDmContent(decrypted)).toEqual({ kind: 'invite', invite })
  })
})

describe('live location updates inside DMs', () => {
  it('builds, normalizes, serializes and parses real-time location shares', () => {
    const share = buildLiveLocationShare({
      sessionId: 'loc-abc12345',
      lat: 52.5200084,
      lng: 13.4049541,
      accuracy: 12.6,
      label: '  Berlin   Mitte ',
      updatedAt: 1_766_000_000_000,
    })
    expect(share).toEqual({
      v: 1,
      type: 'live-location',
      sessionId: 'loc-abc12345',
      lat: 52.520008,
      lng: 13.404954,
      accuracy: 13,
      label: 'Berlin Mitte',
      active: true,
      updatedAt: 1_766_000_000_000,
    })
    const serialized = serializeLiveLocationShare(share)
    expect(serialized).toContain('"type":"live-location"')
    expect(parseDmContent(serialized)).toEqual({ kind: 'location', location: share })

    const stopped = buildLiveLocationShare({
      sessionId: 'loc-abc12345',
      lat: 52.520008,
      lng: 13.404954,
      active: false,
      updatedAt: 1_766_000_010_000,
    })
    expect(stopped.active).toBe(false)
    expect(serializeLiveLocationShare(stopped)).not.toContain('accuracy')
    expect(parseDmContent(serializeLiveLocationShare(stopped))).toEqual({ kind: 'location', location: stopped })
  })

  it('rejects malformed location shares and falls back to plain text', () => {
    expect(() => normalizeLiveLocationShare({ v: 1, type: 'live-location' })).toThrow('session id')
    expect(() =>
      normalizeLiveLocationShare({ v: 1, type: 'live-location', sessionId: 'loc-abc123', lat: 95, lng: 0, active: true }),
    ).toThrow('coordinates')
    expect(() =>
      normalizeLiveLocationShare({ v: 1, type: 'live-location', sessionId: 'loc-abc123', lat: 10, lng: 20 }),
    ).toThrow('active flag')
    expect(parseDmContent('{"v":1,"type":"live-location","lat":10}')).toEqual({
      kind: 'text',
      text: '{"v":1,"type":"live-location","lat":10}',
    })
  })
})
