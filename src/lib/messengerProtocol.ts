/**
 * Messenger wire protocol: NIP-04 encrypted direct messages (kind 4),
 * NIP-02 style contact lists (kind 3) and WebRTC room invitations carried as
 * structured JSON inside encrypted DM plaintext.
 */
import type { Event, EventTemplate } from 'nostr-tools'
import { nip19 } from 'nostr-tools'
import { CLIENT_TAG, KINDS, ProtocolError, cleanText, normalizeHashtag, nowSec, tagValues } from './protocol'
import { normalizeEscrowRequestPayload, type EscrowRequestPayload } from './escrowProtocol'
import { normalizeGeoPoint } from './geo'
import {
  normalizeOrderSnapshot,
  isPaymentState,
  type OrderSnapshot,
  type OrderState,
} from './orderProtocol'
import { normalizeDisputeMessage, type DisputeMessage } from './disputeProtocol'

export const MESSENGER_MARKERS = {
  DM: 'nostr-dm',
} as const

export const MESSENGER_LIMITS = {
  maxMessageLength: 4000,
  maxNameLength: 32,
} as const

const HEX64_RE = /^[0-9a-f]{64}$/
const ROOM_ID_RE = /^[A-Za-z0-9_-]{4,64}$/

export type CallMedia = 'audio' | 'video'
export type CallSignalStatus = 'declined' | 'busy' | 'cancelled' | 'ended'

/** Structured WebRTC room/call invitation sent inside a NIP-04 DM plaintext. */
export interface RoomInvite {
  v: 1
  type: 'room-invite'
  /** Room group key: `<hostPubkey>:<roomId>:private`. */
  roomKey: string
  roomId: string
  hostPubkey: string
  hostName: string
  title: string
  /** Generated strong password for the private WebRTC room. */
  password: string
  createdAt: number
  /** Present for 1:1 call-mode invitations (creates an incoming call screen). */
  purpose?: 'call'
  /** Call media mode; only present when purpose === 'call'. */
  media?: CallMedia
}

/** Encrypted call control signal delivered as JSON inside a NIP-04 DM. */
export interface CallSignal {
  v: 1
  type: 'call-signal'
  callId: string
  roomId: string
  status: CallSignalStatus
  createdAt: number
}

/** Real-time location update sent inside an encrypted NIP-04 DM while sharing in Messenger chat. */
export interface LiveLocationShare {
  v: 1
  type: 'live-location'
  /** Sharing session id; all updates/stops for one share reuse it. */
  sessionId: string
  lat: number
  lng: number
  /** Horizontal accuracy in metres, when provided by the browser geolocation API. */
  accuracy?: number
  label?: string
  active: boolean
  updatedAt: number
}

/** Encrypted immutable order snapshot sent from buyer to seller (and echoed for confirmation). */
export interface OrderSnapshotMessage {
  v: 1
  type: 'order-snapshot'
  order: OrderSnapshot
  at: number
}

/** Encrypted order lifecycle update (coordination only — chain state is authoritative for payments). */
export interface OrderUpdateMessage {
  v: 1
  type: 'order-update'
  orderId: string
  status: OrderState
  actorPubkey: string
  at: number
  note?: string
  shipping?: {
    carrier?: string
    trackingNumber?: string
    shippedAt?: number
  }
  txid?: string
}

export function normalizeOrderSnapshotMessage(input: unknown): OrderSnapshotMessage {
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null
  if (!rec) throw new ProtocolError('Invalid order snapshot message')
  if (rec.v !== 1 || rec.type !== 'order-snapshot') throw new ProtocolError('Not a v1 order-snapshot message')
  return {
    v: 1,
    type: 'order-snapshot',
    order: normalizeOrderSnapshot(rec.order),
    at: typeof rec.at === 'number' && Number.isFinite(rec.at) ? Math.floor(rec.at) : Date.now(),
  }
}

export function normalizeOrderUpdateMessage(input: unknown): OrderUpdateMessage {
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null
  if (!rec) throw new ProtocolError('Invalid order update message')
  if (rec.v !== 1 || rec.type !== 'order-update') throw new ProtocolError('Not a v1 order-update message')
  const orderId = typeof rec.orderId === 'string' && /^ord_[A-Za-z0-9_-]{6,64}$/.test(rec.orderId) ? rec.orderId : null
  if (!orderId) throw new ProtocolError('Invalid order update order id')
  if (!isPaymentState(rec.status) && rec.status !== 'CANCELLED') {
    throw new ProtocolError('Invalid order update state')
  }
  const actorPubkey = typeof rec.actorPubkey === 'string' ? rec.actorPubkey.toLowerCase() : ''
  if (!/^[0-9a-f]{64}$/.test(actorPubkey)) throw new ProtocolError('Invalid order update actor')
  const message: OrderUpdateMessage = {
    v: 1,
    type: 'order-update',
    orderId,
    status: rec.status as OrderState,
    actorPubkey,
    at: typeof rec.at === 'number' && Number.isFinite(rec.at) ? Math.floor(rec.at) : Date.now(),
  }
  if (typeof rec.note === 'string' && rec.note.trim()) message.note = rec.note.trim().slice(0, 400)
  if (typeof rec.txid === 'string' && /^[0-9a-f]{64}$/i.test(rec.txid)) message.txid = rec.txid.toLowerCase()
  if (rec.shipping && typeof rec.shipping === 'object' && !Array.isArray(rec.shipping)) {
    const s = rec.shipping as Record<string, unknown>
    const shipping: NonNullable<OrderUpdateMessage['shipping']> = {}
    if (typeof s.carrier === 'string' && s.carrier.trim()) shipping.carrier = s.carrier.trim().slice(0, 80)
    if (typeof s.trackingNumber === 'string' && s.trackingNumber.trim()) shipping.trackingNumber = s.trackingNumber.trim().slice(0, 120)
    if (typeof s.shippedAt === 'number' && Number.isFinite(s.shippedAt)) shipping.shippedAt = Math.floor(s.shippedAt)
    if (Object.keys(shipping).length) message.shipping = shipping
  }
  return message
}

export function serializeOrderSnapshotMessage(message: OrderSnapshotMessage): string {
  return JSON.stringify(normalizeOrderSnapshotMessage(message))
}

export function serializeOrderUpdateMessage(message: OrderUpdateMessage): string {
  return JSON.stringify(normalizeOrderUpdateMessage(message))
}

export type MessengerContent =
  | { kind: 'text'; text: string }
  | { kind: 'invite'; invite: RoomInvite }
  | { kind: 'call-signal'; signal: CallSignal }
  | { kind: 'escrow-request'; request: EscrowRequestPayload }
  | { kind: 'location'; location: LiveLocationShare }
  | { kind: 'order-snapshot'; message: OrderSnapshotMessage }
  | { kind: 'order-update'; message: OrderUpdateMessage }
  | { kind: 'dispute-message'; message: DisputeMessage }

export interface ContactInput {
  pubkey: string
  name: string
}

// ---------------------------------------------------------------------------
// Strong passwords (invites)
// ---------------------------------------------------------------------------

// 58 unambiguous letters/digits + dash/underscore avoids look-alikes (0/O, 1/l/I).
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_'
const PASSWORD_CLASSES = [
  'ABCDEFGHJKLMNPQRSTUVWXYZ',
  'abcdefghijkmnopqrstuvwxyz',
  '23456789',
] as const
export const STRONG_PASSWORD_DEFAULT_LENGTH = 24

function randomInt(max: number): number {
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % max)
  const buf = new Uint32Array(1)
  do {
    crypto.getRandomValues(buf)
  } while (buf[0] >= limit)
  return buf[0] % max
}

/** Cryptographically random password with guaranteed upper/lower/digit classes (unbiased sampling). */
export function generateStrongPassword(length: number = STRONG_PASSWORD_DEFAULT_LENGTH): string {
  const size = Math.max(12, Math.min(128, Math.floor(Number.isFinite(length) ? length : STRONG_PASSWORD_DEFAULT_LENGTH)))
  const out: string[] = []
  const max = 0x1_0000_0000 - (0x1_0000_0000 % PASSWORD_ALPHABET.length)
  const buf = new Uint32Array(64)
  while (out.length < size) {
    crypto.getRandomValues(buf)
    for (const value of buf) {
      if (value >= max) continue
      out.push(PASSWORD_ALPHABET[value % PASSWORD_ALPHABET.length])
      if (out.length === size) break
    }
  }
  // Guarantee every password contains at least one uppercase, lowercase and digit.
  for (const required of PASSWORD_CLASSES) {
    if (out.some((ch) => required.includes(ch))) continue
    let replaceAt = out.findIndex((ch) => {
      const owner = PASSWORD_CLASSES.find((group) => group.includes(ch))
      return !owner || out.filter((other) => owner.includes(other)).length > 1
    })
    if (replaceAt < 0) replaceAt = randomInt(size)
    out[replaceAt] = required[randomInt(required.length)]
  }
  return out.join('')
}

// ---------------------------------------------------------------------------
// Public keys / contacts
// ---------------------------------------------------------------------------

function toHexPubkey(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed) return null
  if (HEX64_RE.test(trimmed.toLowerCase())) return trimmed.toLowerCase()
  if (trimmed.toLowerCase().startsWith('npub1')) {
    try {
      const decoded = nip19.decode(trimmed)
      if (decoded.type === 'npub' && typeof decoded.data === 'string' && HEX64_RE.test(decoded.data)) {
        return decoded.data
      }
    } catch {
      return null
    }
  }
  return null
}

/** Parse an npub1… or 64-char hex public key into lowercase hex, or null when invalid. */
export function normalizePubkeyInput(input: string): string | null {
  return toHexPubkey(input)
}

export function contactNpub(pubkey: string): string {
  return nip19.npubEncode(pubkey)
}

export function cleanContactName(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MESSENGER_LIMITS.maxNameLength)
}

export function normalizeContactInputs(input: unknown): ContactInput[] {
  const out: ContactInput[] = []
  if (!Array.isArray(input)) return out
  for (const raw of input) {
    const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
    if (!rec) continue
    const pubkey = toHexPubkey(rec.pubkey)
    if (!pubkey || out.some((c) => c.pubkey === pubkey)) continue
    out.push({ pubkey, name: cleanContactName(rec.name) })
  }
  return out
}

/**
 * NIP-02 kind 3 contact list. `p` tags carry the contact pubkey; the optional
 * 4th element stores a petname. The app hashtag keeps feeds isolated.
 */
export function buildContactListTemplate(
  contacts: ContactInput[],
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const tags: string[][] = [['t', normalizeHashtag(opts.hashtag)]]
  for (const contact of normalizeContactInputs(contacts)) {
    tags.push(contact.name ? ['p', contact.pubkey, '', contact.name] : ['p', contact.pubkey])
  }
  tags.push(['client', CLIENT_TAG])
  return {
    kind: KINDS.CONTACTS,
    created_at: opts.createdAt ?? nowSec(),
    tags,
    content: '',
  }
}

export function parseContactListEvent(event: Event): ContactInput[] {
  if (event.kind !== KINDS.CONTACTS) throw new ProtocolError('Not a contact list event')
  const out: ContactInput[] = []
  for (const tag of event.tags ?? []) {
    if (!Array.isArray(tag) || tag[0] !== 'p' || typeof tag[1] !== 'string') continue
    const pubkey = toHexPubkey(tag[1])
    if (!pubkey || out.some((c) => c.pubkey === pubkey)) continue
    out.push({ pubkey, name: cleanContactName(tag[3]) })
  }
  return out
}

// ---------------------------------------------------------------------------
// Direct messages (kind 4, NIP-04 ciphertext is placed in `content`)
// ---------------------------------------------------------------------------

export interface BuildDmOptions {
  recipient: string
  hashtag: string
  createdAt?: number
}

export function buildDmTemplate(ciphertext: string, opts: BuildDmOptions): EventTemplate {
  const recipient = toHexPubkey(opts.recipient)
  if (!recipient) throw new ProtocolError('DM recipient is not a valid public key')
  if (typeof ciphertext !== 'string' || !ciphertext) throw new ProtocolError('DM content is empty')
  return {
    kind: KINDS.DM,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['p', recipient],
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', MESSENGER_MARKERS.DM],
      ['client', CLIENT_TAG],
    ],
    content: ciphertext,
  }
}

/** Resolve the remote peer of a kind-4 event from the perspective of `me`. */
export function dmPeerForEvent(event: Pick<Event, 'kind' | 'pubkey' | 'tags'>, me: string): string | null {
  if (event.kind !== KINDS.DM) return null
  const recipients = tagValues(event, 'p')
    .map((p) => toHexPubkey(p))
    .filter((p): p is string => !!p)
  if (!recipients.length) return null
  if (event.pubkey === me) {
    return recipients.find((p) => p !== me) ?? null
  }
  if (!recipients.includes(me)) return null
  return toHexPubkey(event.pubkey)
}

// ---------------------------------------------------------------------------
// Room invitations (sent as JSON plaintext inside a DM)
// ---------------------------------------------------------------------------

export function normalizeRoomInvite(input: unknown): RoomInvite {
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null
  if (!rec) throw new ProtocolError('Invalid room invitation')
  if (rec.v !== 1 || rec.type !== 'room-invite') throw new ProtocolError('Not a v1 room invitation')
  const hostPubkey = toHexPubkey(rec.hostPubkey)
  if (!hostPubkey) throw new ProtocolError('Room invitation has an invalid host public key')
  if (typeof rec.roomId !== 'string' || !ROOM_ID_RE.test(rec.roomId)) {
    throw new ProtocolError('Room invitation has an invalid room id')
  }
  const roomKey = `${hostPubkey}:${rec.roomId}:private`
  if (rec.roomKey !== undefined && rec.roomKey !== roomKey) {
    throw new ProtocolError('Room invitation room key mismatch')
  }
  const password = typeof rec.password === 'string' ? rec.password.trim() : ''
  if (password.length < 8 || password.length > 128) {
    throw new ProtocolError('Room invitation password is missing or too short')
  }
  const invite: RoomInvite = {
    v: 1,
    type: 'room-invite',
    roomKey,
    roomId: rec.roomId,
    hostPubkey,
    hostName: cleanText(rec.hostName, MESSENGER_LIMITS.maxNameLength) || 'Host',
    title: cleanText(rec.title, 80) || 'Private Pub',
    password,
    createdAt:
      typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now(),
  }
  if (rec.purpose === 'call') {
    invite.purpose = 'call'
    invite.media = rec.media === 'audio' ? 'audio' : 'video'
  }
  return invite
}

export interface BuildRoomInviteInput {
  roomId: string
  hostPubkey: string
  hostName?: string
  title?: string
  password: string
  createdAt?: number
  purpose?: 'call'
  media?: CallMedia
}

export function buildRoomInvite(input: BuildRoomInviteInput): RoomInvite {
  return normalizeRoomInvite({
    v: 1,
    type: 'room-invite',
    roomId: input.roomId,
    hostPubkey: input.hostPubkey,
    hostName: input.hostName ?? 'Host',
    title: input.title ?? 'Private Pub',
    password: input.password,
    createdAt: input.createdAt ?? Date.now(),
    ...(input.purpose === 'call' ? { purpose: 'call', media: input.media === 'audio' ? 'audio' : 'video' } : {}),
  })
}

/** Serialize an invite as the plaintext that will be NIP-04 encrypted into a DM. */
export function serializeRoomInvite(invite: RoomInvite): string {
  return JSON.stringify(normalizeRoomInvite(invite))
}

const CALL_SIGNAL_STATUSES: readonly CallSignalStatus[] = ['declined', 'busy', 'cancelled', 'ended']

export function isCallSignalStatus(value: unknown): value is CallSignalStatus {
  return typeof value === 'string' && (CALL_SIGNAL_STATUSES as readonly string[]).includes(value)
}

export function normalizeCallSignal(input: unknown): CallSignal {
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null
  if (!rec) throw new ProtocolError('Invalid call signal')
  if (rec.v !== 1 || rec.type !== 'call-signal') throw new ProtocolError('Not a v1 call signal')
  if (typeof rec.callId !== 'string' || !ROOM_ID_RE.test(rec.callId)) {
    throw new ProtocolError('Call signal has an invalid callId')
  }
  if (typeof rec.roomId !== 'string' || !ROOM_ID_RE.test(rec.roomId)) {
    throw new ProtocolError('Call signal has an invalid roomId')
  }
  if (!isCallSignalStatus(rec.status)) throw new ProtocolError('Call signal has an invalid status')
  return {
    v: 1,
    type: 'call-signal',
    callId: rec.callId,
    roomId: rec.roomId,
    status: rec.status,
    createdAt:
      typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now(),
  }
}

export interface BuildCallSignalInput {
  callId: string
  roomId: string
  status: CallSignalStatus
  createdAt?: number
}

export function buildCallSignal(input: BuildCallSignalInput): CallSignal {
  return normalizeCallSignal({
    v: 1,
    type: 'call-signal',
    callId: input.callId,
    roomId: input.roomId,
    status: input.status,
    createdAt: input.createdAt ?? Date.now(),
  })
}

export function serializeCallSignal(signal: CallSignal): string {
  return JSON.stringify(normalizeCallSignal(signal))
}

const LOCATION_SESSION_RE = /^[A-Za-z0-9_-]{6,64}$/

export function normalizeLiveLocationShare(input: unknown): LiveLocationShare {
  const rec = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : null
  if (!rec) throw new ProtocolError('Invalid live location share')
  if (rec.v !== 1 || rec.type !== 'live-location') throw new ProtocolError('Not a v1 live-location share')
  if (typeof rec.sessionId !== 'string' || !LOCATION_SESSION_RE.test(rec.sessionId)) {
    throw new ProtocolError('Live location share has an invalid session id')
  }
  const point = normalizeGeoPoint(rec)
  if (!point) throw new ProtocolError('Live location share has invalid coordinates')
  if (typeof rec.active !== 'boolean') throw new ProtocolError('Live location share needs an active flag')
  const share: LiveLocationShare = {
    v: 1,
    type: 'live-location',
    sessionId: rec.sessionId,
    lat: point.lat,
    lng: point.lng,
    active: rec.active,
    updatedAt:
      typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
        ? Math.floor(rec.updatedAt)
        : Date.now(),
  }
  if (typeof rec.accuracy === 'number' && Number.isFinite(rec.accuracy) && rec.accuracy >= 0) {
    share.accuracy = Math.round(Math.min(rec.accuracy, 1_000_000))
  }
  if (point.label) share.label = point.label.slice(0, 100)
  return share
}

export interface BuildLiveLocationInput {
  sessionId: string
  lat: number
  lng: number
  accuracy?: number
  label?: string
  active?: boolean
  updatedAt?: number
}

export function buildLiveLocationShare(input: BuildLiveLocationInput): LiveLocationShare {
  return normalizeLiveLocationShare({
    v: 1,
    type: 'live-location',
    sessionId: input.sessionId,
    lat: input.lat,
    lng: input.lng,
    ...(input.accuracy !== undefined ? { accuracy: input.accuracy } : {}),
    ...(input.label !== undefined ? { label: input.label } : {}),
    active: input.active !== false,
    updatedAt: input.updatedAt ?? Date.now(),
  })
}

export function serializeLiveLocationShare(share: LiveLocationShare): string {
  return JSON.stringify(normalizeLiveLocationShare(share))
}

/** Interpret decrypted DM plaintext: call signal, structured invite JSON or plain text. */
export function parseDmContent(plaintext: string): MessengerContent {
  const raw = typeof plaintext === 'string' ? plaintext : ''
  const trimmed = raw.trim()
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>
      if (parsed && parsed.v === 1 && parsed.type === 'room-invite') {
        return { kind: 'invite', invite: normalizeRoomInvite(parsed) }
      }
      if (parsed && parsed.v === 1 && parsed.type === 'call-signal') {
        return { kind: 'call-signal', signal: normalizeCallSignal(parsed) }
      }
      if (parsed && parsed.v === 1 && parsed.type === 'escrow-request') {
        return { kind: 'escrow-request', request: normalizeEscrowRequestPayload(parsed) }
      }
      if (parsed && parsed.v === 1 && parsed.type === 'live-location') {
        return { kind: 'location', location: normalizeLiveLocationShare(parsed) }
      }
      if (parsed && parsed.v === 1 && parsed.type === 'order-snapshot') {
        return { kind: 'order-snapshot', message: normalizeOrderSnapshotMessage(parsed) }
      }
      if (parsed && parsed.v === 1 && parsed.type === 'order-update') {
        return { kind: 'order-update', message: normalizeOrderUpdateMessage(parsed) }
      }
      if (parsed && parsed.v === 1 && parsed.type === 'dispute-message') {
        return { kind: 'dispute-message', message: normalizeDisputeMessage(parsed) }
      }
    } catch {
      /* ordinary text that starts with a brace */
    }
  }
  return { kind: 'text', text: raw.slice(0, MESSENGER_LIMITS.maxMessageLength) }
}
