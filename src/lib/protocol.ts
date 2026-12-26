/**
 * Nostr WebRTC wire protocol (protocol version 1).
 *
 * Event kinds
 *   30069  Offer   — parameterized replaceable (addressable) event, d = offerId.
 *                   One open offer = one single-use WebRTC SDP offer slot.
 *   1069  Answer  — regular event published by a guest, references an offer by
 *                   `a` (address) and `e` (offer event id) tags and p-tags the host.
 *   20069  Signal  — ephemeral event (NIP-16 range) for renegotiation offers and
 *                   answers. Relays forward it to live subscribers and do not store it.
 *   5     Delete  — NIP-09 deletion request, signed by the author of the event.
 *
 * Every event carries ["t", hashtag] so all traffic can be filtered by the app's
 * hashtag, plus a marker tag ("webrtc-offer" / "webrtc-answer" / "webrtc-signal").
 * Private rooms encrypt the event `content` (AES-256-GCM, password-derived key)
 * and tag the event with "webrtc-private". No room metadata leaks for private offers.
 */
import { getEventHash, verifyEvent, type Event, type EventTemplate } from 'nostr-tools'
import { decryptJSON, encryptJSON, isEnvelopeString } from './crypto'
import { isRoomMode, isSlotName, type Caps, type RoomMode, type SlotName } from './types'

export const PROTOCOL_VERSION = 1
export const PROTOCOL_ID = 'nostr-webrtc/1'
export const CLIENT_TAG = 'nostr-webrtc-vue/1.0.0'
export const DEFAULT_HASHTAG = 'nostr-pub'

export const KINDS = {
  OFFER: 30069,
  ANSWER: 1069,
  SIGNAL: 20069,
  DELETE: 5,
  /** Nostr marketplace (see storeProtocol.ts) */
  STORE: 30070,
  STORE_IMAGE: 30071,
  STORE_ORDER: 30072,
  /** NIP-01 text note: social posts, replies, discussion/radio announcements */
  NOTE: 1,
  /** Nostr marketplace (see storeProtocol.ts) */
  /** NIP-02 replaceable contact list (messenger contacts) */
  CONTACTS: 3,
  /** NIP-04 encrypted direct message (legacy compatibility) */
  DM: 4,
  /** NIP-09 deletion request */
  DELETE_REQUEST: 5,
  /** NIP-18 repost of a kind-1 note */
  REPOST: 6,
  /** NIP-25 reaction */
  REACTION:7,
  /** NIP-59 seal */
  SEAL: 13,
  /** NIP-17 private direct message (inside gift wrap) */
  PRIVATE_DM: 14,
  /** NIP-17 private file message */
  FILE_DM: 15,
  /** NIP-18 generic repost */
  GENERIC_REPOST: 16,
  /** NIP-17/NIP-59 gift wrap */
  GIFT_WRAP: 1059,
  /** NIP-51 mute list */
  MUTE_LIST: 10000,
  /** NIP-51 pinned notes */
  PINNED_NOTES: 10001,
  /** NIP-65 relay list metadata */
  RELAY_LIST: 10002,
  /** NIP-51 bookmarks */
  BOOKMARKS: 10003,
  /** NIP-17 DM relay list */
  DM_RELAYS: 10050,
  /** NIP-51 custom lists */
  CUSTOM_LIST: 30000,
  /** NIP-23 long-form article */
  ARTICLE: 30023,
  /** NIP-42 relay authentication */
  AUTH: 22242,
  /** NIP-98 HTTP authentication */
  HTTP_AUTH: 27235,
  /** NIP-57 zap request */
  ZAP_REQUEST: 9734,
  /** NIP-57 zap receipt */
  ZAP_RECEIPT: 9735,
  /** Social media chunks (images / music), parameterized replaceable d = mediaId-part-N */
  SOCIAL_MEDIA: 30077,
  /** Self-custodial 2-of-3 Bitcoin escrow (see escrowProtocol.ts; legacy 2-of-2 v1 also read) */
  ESCROW_CONTRACT: 30073,
  ESCROW_ACTION: 1074,
  /** Hierarchical product category definitions (parameterized replaceable, d = categoryId) */
  CATEGORY: 30074,
  /** Independent arbitrator profile / fee schedule (parameterized replaceable, d = arbitrator pubkey) */
  ARBITRATOR: 30075,
  /** Arbitrator reputation reviews (regular immutable event) */
  ARBITRATOR_REVIEW: 30076,
  /** NIP-78 application data (self-encrypted cart sync) */
  APP_DATA: 30078,
  /** Live audio conversation metadata (parameterized replaceable, d = conversationId) */
  AUDIO_ROOM: 30079,
  /** Signed audio conversation control events (speak requests, grants, revocations, moderation) */
  AUDIO_CONTROL: 1075,
  /** Ephemeral audio conversation presence + lightweight relay metrics (no live audio) */
  AUDIO_PRESENCE: 20070,
  /** Post-linked Bitcoin donation request/config records (parameterized replaceable, d = donationId) */
  DONATION: 30080,
  /** NIP-56 marketplace reports for spam / unavailable products / stale sellers */
  REPORT: 1984,
  /** Nostr Dating (privacy-first platform): discoverable encrypted card, owner-private state, encrypted blobs,
   * reports/appeals/governance/moderation audit/evidence. */
  DATING_PROFILE: 30090,
  DATING_PRIVATE: 30091,
  DATING_PHOTO_CHUNK: 30092,
  DATING_REPORT: 30094,
  DATING_GOVERNANCE: 30095,
  DATING_MODERATION_NOTE: 30097,
  DATING_EVIDENCE_CHUNK: 30098,
  DATING_APPEAL: 30099,
  DATING_MODERATION_ACTION: 1076,
  /** Anonymous moderator governance envelopes (encrypted, ephemeral-signed, no roster/target tags) */
  ANONYMOUS_GOVERNANCE: 1077,
  /** Nostr-native games platform (see gamesProtocol.ts): immutable signed game actions */
  GAME_ACTION: 1080,
  /** Private game invitation / response rumor (inside NIP-59 seal + kind-1059 gift wrap) */
  GAME_INVITE_RUMOR: 1081,
  /** Private game hidden information rumor (Sueca hands, inside NIP-59 seal + kind-1059 gift wrap) */
  GAME_PRIVATE_RUMOR: 1082,
  /** Addressable game lobby / ruleset metadata (d = gameId) */
  GAME_LOBBY: 30100,
} as const

export const MARKERS = {
  OFFER: 'webrtc-offer',
  ANSWER: 'webrtc-answer',
  SIGNAL: 'webrtc-signal',
  PRIVATE: 'webrtc-private',
  PUBLIC: 'webrtc-public',
} as const

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProtocolError'
  }
}

export class PasswordRequiredError extends Error {
  constructor(message = 'This offer is private. A password is required.') {
    super(message)
    this.name = 'PasswordRequiredError'
  }
}

export interface SdpData {
  type: 'offer' | 'answer'
  sdp: string
}

export interface OfferPayload {
  v: 1
  type: 'offer'
  offerId: string
  roomId: string
  title: string
  mode: RoomMode
  hashtag: string
  hostName: string
  caps: Caps
  /** Optional store id when this public room is published under a seller's store. */
  storeId?: string
  /** Ordered guest-send slots. The answerer zips these with its audio/video transceivers. */
  guestSlots: SlotName[]
  sdp: SdpData & { type: 'offer' }
  createdAt: number
}

export interface AnswerPayload {
  v: 1
  type: 'answer'
  offerId: string
  roomId: string
  hashtag: string
  name: string
  sdp: SdpData & { type: 'answer' }
  createdAt: number
}

export interface TrackInfo {
  key: string
  mid: string
  kind: 'audio' | 'video'
  label: string
  owner: string
  slot: string
  source: 'local' | 'relay'
}

export interface RenegOfferPayload {
  v: 1
  type: 'reneg-offer'
  sessionId: string
  renegId: string
  sdp: SdpData & { type: 'offer' }
  tracks: TrackInfo[]
}

export interface RenegAnswerPayload {
  v: 1
  type: 'reneg-answer'
  sessionId: string
  renegId: string
  sdp: SdpData & { type: 'answer' }
}

/**
 * Sent by the host when a valid answer targets an offer slot that is no longer
 * open (e.g. another guest consumed the same single-use slot first). The guest
 * can then retry with another open slot of the same room.
 */
export interface AnswerRejectedPayload {
  v: 1
  type: 'answer-rejected'
  offerId: string
  reason: 'taken' | 'unavailable'
}

export type SignalPayload = RenegOfferPayload | RenegAnswerPayload | AnswerRejectedPayload
export type AnyPayload = OfferPayload | AnswerPayload | SignalPayload

export function nowSec(): number {
  return Math.floor(Date.now() / 1000)
}

/**
 * Full Nostr event validation: verify the event id is exactly the hash of the
 * serialized event fields AND the secp256k1 signature commits to that id.
 * (nostr-tools verifyEvent alone does not re-hash the event fields.)
 */
export function verifySignedEvent(event: Event): boolean {
  try {
    if (!event || typeof event !== 'object') return false
    if (typeof event.id !== 'string' || !/^[0-9a-f]{64}$/i.test(event.id)) return false
    if (getEventHash(event).toLowerCase() !== event.id.toLowerCase()) return false
    return verifyEvent(event)
  } catch {
    return false
  }
}

/** Normalize a hashtag: strip leading '#', lowercase, keep [a-z0-9_-]. */
export function normalizeHashtag(raw: string): string {
  const cleaned = (raw || '')
    .trim()
    .replace(/^#+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || DEFAULT_HASHTAG
}

// ---------------------------------------------------------------------------
// Tag helpers
// ---------------------------------------------------------------------------

export function tagValues(event: { tags: string[][] }, name: string): string[] {
  const out: string[] = []
  for (const tag of event.tags) {
    if (tag[0] === name && typeof tag[1] === 'string') out.push(tag[1])
  }
  return out
}

export function firstTag(event: { tags: string[][] }, name: string): string | undefined {
  for (const tag of event.tags) {
    if (tag[0] === name && typeof tag[1] === 'string') return tag[1]
  }
  return undefined
}

export function hasTag(event: { tags: string[][] }, name: string, value: string): boolean {
  return event.tags.some((tag) => tag[0] === name && tag[1] === value)
}

export function hasHashtag(event: { tags: string[][] }, hashtag: string): boolean {
  return hasTag(event, 't', hashtag)
}

export function offerAddress(pubkey: string, offerId: string): string {
  return `${KINDS.OFFER}:${pubkey}:${offerId}`
}

export function parseOfferAddress(value: string): { pubkey: string; offerId: string } | null {
  const parts = value.split(':')
  if (parts.length < 3) return null
  const [kind, pubkey, ...rest] = parts
  if (Number(kind) !== KINDS.OFFER || !pubkey) return null
  const offerId = rest.join(':')
  if (!offerId) return null
  return { pubkey, offerId }
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function normalizeSdp(value: unknown, expectedType: 'offer' | 'answer'): SdpData {
  const rec = asRecord(value)
  if (!rec || typeof rec.sdp !== 'string' || typeof rec.type !== 'string') {
    throw new ProtocolError('Missing or malformed SDP')
  }
  if (rec.type !== expectedType) throw new ProtocolError(`Expected SDP type "${expectedType}"`)
  if (!/^v=0\r?\n/.test(rec.sdp)) throw new ProtocolError('Malformed SDP body')
  return { type: expectedType, sdp: rec.sdp }
}

function cleanName(value: unknown, fallback: string, max = 32): string {
  if (typeof value !== 'string') return fallback
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max)
  return cleaned || fallback
}

function cleanTitle(value: unknown): string {
  if (typeof value !== 'string') return 'Untitled room'
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80)
  return cleaned || 'Untitled room'
}

/** Collapse control characters/whitespace and trim to a maximum length. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function cleanHashtag(value: unknown): string {
  return normalizeHashtag(typeof value === 'string' ? value : DEFAULT_HASHTAG)
}

export function normalizeOfferPayload(p: unknown): OfferPayload {
  const rec = asRecord(p)
  if (!rec) throw new ProtocolError('Invalid offer payload')
  if (rec.v !== 1 || rec.type !== 'offer') throw new ProtocolError('Not a v1 offer payload')
  if (typeof rec.offerId !== 'string' || !rec.offerId) throw new ProtocolError('Offer is missing offerId')
  if (typeof rec.roomId !== 'string' || !rec.roomId) throw new ProtocolError('Offer is missing roomId')
  if (!isRoomMode(rec.mode)) throw new ProtocolError('Offer has an invalid room mode')
  const capsRec = asRecord(rec.caps)
  if (!capsRec) throw new ProtocolError('Offer is missing capabilities')
  const caps: Caps = { audio: !!capsRec.audio, video: !!capsRec.video, data: capsRec.data !== false }
  const slots: SlotName[] = []
  if (Array.isArray(rec.guestSlots)) {
    for (const s of rec.guestSlots) {
      if (isSlotName(s) && !slots.includes(s)) slots.push(s)
    }
  }
  let storeId: string | undefined
  if (rec.storeId !== undefined && rec.storeId !== null) {
    if (typeof rec.storeId !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(rec.storeId)) {
      throw new ProtocolError('Offer has an invalid storeId')
    }
    storeId = rec.storeId
  }
  return {
    v: 1,
    type: 'offer',
    offerId: rec.offerId,
    roomId: rec.roomId,
    title: cleanTitle(rec.title),
    mode: rec.mode,
    hashtag: cleanHashtag(rec.hashtag),
    hostName: cleanName(rec.hostName, 'Host'),
    caps,
    ...(storeId ? { storeId } : {}),
    guestSlots: slots,
    sdp: normalizeSdp(rec.sdp, 'offer') as OfferPayload['sdp'],
    createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now(),
  }
}

export function normalizeAnswerPayload(p: unknown): AnswerPayload {
  const rec = asRecord(p)
  if (!rec) throw new ProtocolError('Invalid answer payload')
  if (rec.v !== 1 || rec.type !== 'answer') throw new ProtocolError('Not a v1 answer payload')
  if (typeof rec.offerId !== 'string' || !rec.offerId) throw new ProtocolError('Answer is missing offerId')
  if (typeof rec.roomId !== 'string') throw new ProtocolError('Answer is missing roomId')
  return {
    v: 1,
    type: 'answer',
    offerId: rec.offerId,
    roomId: rec.roomId,
    hashtag: cleanHashtag(rec.hashtag),
    name: cleanName(rec.name, 'Guest'),
    sdp: normalizeSdp(rec.sdp, 'answer') as AnswerPayload['sdp'],
    createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now(),
  }
}

function normalizeTrackInfo(value: unknown): TrackInfo | null {
  const rec = asRecord(value)
  if (!rec) return null
  if (typeof rec.key !== 'string' || typeof rec.mid !== 'string' || typeof rec.label !== 'string') return null
  if (rec.kind !== 'audio' && rec.kind !== 'video') return null
  return {
    key: rec.key,
    mid: rec.mid,
    kind: rec.kind,
    label: rec.label.slice(0, 120),
    owner: cleanName(rec.owner, 'Peer'),
    slot: typeof rec.slot === 'string' ? rec.slot.slice(0, 16) : rec.kind,
    source: rec.source === 'local' ? 'local' : 'relay',
  }
}

export function normalizeSignalPayload(p: unknown): SignalPayload {
  const rec = asRecord(p)
  if (!rec) throw new ProtocolError('Invalid signal payload')
  if (rec.v !== 1) throw new ProtocolError('Unsupported signal payload version')
  if (rec.type === 'reneg-offer') {
    if (typeof rec.sessionId !== 'string' || !rec.sessionId) throw new ProtocolError('Signal missing sessionId')
    if (typeof rec.renegId !== 'string' || !rec.renegId) throw new ProtocolError('Signal missing renegId')
    const tracks: TrackInfo[] = []
    if (Array.isArray(rec.tracks)) {
      for (const t of rec.tracks) {
        const info = normalizeTrackInfo(t)
        if (info) tracks.push(info)
      }
    }
    return {
      v: 1,
      type: 'reneg-offer',
      sessionId: rec.sessionId,
      renegId: rec.renegId,
      sdp: normalizeSdp(rec.sdp, 'offer') as RenegOfferPayload['sdp'],
      tracks,
    }
  }
  if (rec.type === 'reneg-answer') {
    if (typeof rec.sessionId !== 'string' || !rec.sessionId) throw new ProtocolError('Signal missing sessionId')
    if (typeof rec.renegId !== 'string' || !rec.renegId) throw new ProtocolError('Signal missing renegId')
    return {
      v: 1,
      type: 'reneg-answer',
      sessionId: rec.sessionId,
      renegId: rec.renegId,
      sdp: normalizeSdp(rec.sdp, 'answer') as RenegAnswerPayload['sdp'],
    }
  }
  if (rec.type === 'answer-rejected') {
    if (typeof rec.offerId !== 'string' || !rec.offerId) {
      throw new ProtocolError('Answer rejection is missing offerId')
    }
    return {
      v: 1,
      type: 'answer-rejected',
      offerId: rec.offerId,
      reason: rec.reason === 'unavailable' ? 'unavailable' : 'taken',
    }
  }
  throw new ProtocolError('Unsupported signal type')
}

// ---------------------------------------------------------------------------
// Event template builders
// ---------------------------------------------------------------------------

export interface BuildOfferOptions {
  isPrivate: boolean
  password?: string
  /** Unix seconds (NIP-40). */
  expirationSec: number
  createdAt?: number
}

export async function buildOfferTemplate(payload: OfferPayload, opts: BuildOfferOptions): Promise<EventTemplate> {
  if (opts.isPrivate && !opts.password) throw new ProtocolError('Private offers require a password')
  const hashtag = normalizeHashtag(payload.hashtag)
  const tags: string[][] = [
    ['d', payload.offerId],
    ['t', hashtag],
    ['t', MARKERS.OFFER],
    ['t', opts.isPrivate ? MARKERS.PRIVATE : MARKERS.PUBLIC],
  ]
  if (!opts.isPrivate) {
    tags.push(['t', `mode-${payload.mode}`])
    tags.push(['subject', payload.title])
    if (payload.storeId) {
      tags.push(['t', 'store-room'])
      tags.push(['store', payload.storeId])
    }
  }
  tags.push(['expiration', String(Math.floor(opts.expirationSec))])
  tags.push(['client', CLIENT_TAG])
  const content = opts.isPrivate
    ? await encryptJSON(payload, opts.password as string)
    : JSON.stringify(payload)
  return {
    kind: KINDS.OFFER,
    created_at: opts.createdAt ?? nowSec(),
    tags,
    content,
  }
}

export function parseOfferSummaryFields(event: Event): {
  offerId: string
  isPrivate: boolean
  expirationSec: number | null
} {
  if (event.kind !== KINDS.OFFER) throw new ProtocolError('Not an offer event')
  if (!hasTag(event, 't', MARKERS.OFFER)) throw new ProtocolError('Event is not marked as a WebRTC offer')
  const offerId = firstTag(event, 'd')
  if (!offerId) throw new ProtocolError('Offer event is missing its d tag')
  const expirationRaw = firstTag(event, 'expiration')
  const expirationSec = expirationRaw && /^\d+$/.test(expirationRaw) ? Number(expirationRaw) : null
  return {
    offerId,
    isPrivate: hasTag(event, 't', MARKERS.PRIVATE) || isEnvelopeString(event.content),
    expirationSec,
  }
}

export interface ParseOptions {
  password?: string
}

export function offerEventIsPrivate(event: { tags: string[][]; content: string }): boolean {
  return hasTag(event, 't', MARKERS.PRIVATE) || isEnvelopeString(event.content)
}

async function decodePayload<T>(
  event: { tags: string[][]; content: string },
  isPrivate: boolean,
  password: string | undefined,
  what: string,
): Promise<T> {
  if (isPrivate) {
    if (!password) throw new PasswordRequiredError(`Password required to decrypt this ${what}.`)
    const payload = await decryptJSON<T>(event.content, password)
    return payload
  }
  try {
    return JSON.parse(event.content) as T
  } catch {
    throw new ProtocolError(`Malformed ${what} payload`)
  }
}

export async function parseOfferEvent(
  event: Event,
  opts: ParseOptions = {},
): Promise<{ payload: OfferPayload; isPrivate: boolean; expirationSec: number | null }> {
  const fields = parseOfferSummaryFields(event)
  const isPrivate = fields.isPrivate
  const raw = await decodePayload<unknown>(event, isPrivate, opts.password, 'offer')
  const payload = normalizeOfferPayload(raw)
  if (payload.offerId !== fields.offerId) throw new ProtocolError('Offer id does not match its d tag')
  return { payload, isPrivate, expirationSec: fields.expirationSec }
}

export interface BuildAnswerOptions {
  isPrivate: boolean
  password?: string
  hostPubkey: string
  offerEventId?: string
  hashtag: string
  expirationSec: number
  createdAt?: number
}

export async function buildAnswerTemplate(payload: AnswerPayload, opts: BuildAnswerOptions): Promise<EventTemplate> {
  if (opts.isPrivate && !opts.password) throw new ProtocolError('Private answers require a password')
  const hashtag = normalizeHashtag(opts.hashtag)
  const tags: string[][] = [
    ['t', hashtag],
    ['t', MARKERS.ANSWER],
    ['t', opts.isPrivate ? MARKERS.PRIVATE : MARKERS.PUBLIC],
    ['p', opts.hostPubkey],
    ['a', offerAddress(opts.hostPubkey, payload.offerId)],
  ]
  if (opts.offerEventId) tags.push(['e', opts.offerEventId])
  tags.push(['expiration', String(Math.floor(opts.expirationSec))])
  tags.push(['client', CLIENT_TAG])
  const content = opts.isPrivate ? await encryptJSON(payload, opts.password as string) : JSON.stringify(payload)
  return { kind: KINDS.ANSWER, created_at: opts.createdAt ?? nowSec(), tags, content }
}

/** Extract the target offer id from a kind-1069 answer without decrypting it. */
export function answerOfferIdFromTags(event: { tags: string[][] }): string | null {
  for (const tag of event.tags) {
    if (tag[0] === 'a') {
      const parsed = parseOfferAddress(tag[1] || '')
      if (parsed) return parsed.offerId
    }
  }
  return null
}

export async function parseAnswerEvent(
  event: Event,
  opts: ParseOptions & { fromPubkey?: string } = {},
): Promise<{ payload: AnswerPayload; isPrivate: boolean }> {
  if (event.kind !== KINDS.ANSWER) throw new ProtocolError('Not an answer event')
  if (!hasTag(event, 't', MARKERS.ANSWER)) throw new ProtocolError('Event is not marked as a WebRTC answer')
  const isPrivate = hasTag(event, 't', MARKERS.PRIVATE) || isEnvelopeString(event.content)
  const raw = await decodePayload<unknown>(event, isPrivate, opts.password, 'answer')
  const payload = normalizeAnswerPayload(raw)
  const taggedOfferId = answerOfferIdFromTags(event)
  if (taggedOfferId && payload.offerId !== taggedOfferId) {
    throw new ProtocolError('Answer offerId does not match its a tag')
  }
  if (opts.fromPubkey) {
    const targets = tagValues(event, 'p')
    if (targets.length && !targets.includes(opts.fromPubkey)) {
      throw new ProtocolError('Answer is not addressed to this host')
    }
  }
  return { payload, isPrivate }
}

export interface BuildSignalOptions {
  isPrivate: boolean
  password?: string
  recipient: string
  hashtag: string
  createdAt?: number
}

export async function buildSignalTemplate(payload: SignalPayload, opts: BuildSignalOptions): Promise<EventTemplate> {
  if (opts.isPrivate && !opts.password) throw new ProtocolError('Private signals require a password')
  const hashtag = normalizeHashtag(opts.hashtag)
  const tags: string[][] = [
    ['t', hashtag],
    ['t', MARKERS.SIGNAL],
    ['p', opts.recipient],
    ['client', CLIENT_TAG],
  ]
  const content = opts.isPrivate ? await encryptJSON(payload, opts.password as string) : JSON.stringify(payload)
  return { kind: KINDS.SIGNAL, created_at: opts.createdAt ?? nowSec(), tags, content }
}

export async function parseSignalEvent(
  event: Event,
  opts: ParseOptions & { isPrivate?: boolean } = {},
): Promise<SignalPayload> {
  if (event.kind !== KINDS.SIGNAL) throw new ProtocolError('Not a signal event')
  if (!hasTag(event, 't', MARKERS.SIGNAL)) throw new ProtocolError('Event is not marked as a WebRTC signal')
  const isPrivate = opts.isPrivate ?? isEnvelopeString(event.content)
  const raw = await decodePayload<unknown>(event, isPrivate, opts.password, 'signal')
  return normalizeSignalPayload(raw)
}

export interface DeleteOptions {
  eventIds?: string[]
  addresses?: string[]
  kinds?: number[]
  hashtag: string
  reason: string
  createdAt?: number
}

export function buildDeleteTemplate(opts: DeleteOptions): EventTemplate {
  const tags: string[][] = []
  for (const id of new Set(opts.eventIds ?? [])) {
    if (id) tags.push(['e', id])
  }
  for (const address of new Set(opts.addresses ?? [])) {
    if (address) tags.push(['a', address])
  }
  for (const kind of new Set(opts.kinds ?? [])) {
    tags.push(['k', String(kind)])
  }
  tags.push(['t', normalizeHashtag(opts.hashtag)])
  return {
    kind: KINDS.DELETE,
    created_at: opts.createdAt ?? nowSec(),
    tags,
    content: opts.reason.slice(0, 200),
  }
}

/** Filter fragments used by the app. */
export function offerFeedFilter(hashtag: string) {
  return { kinds: [KINDS.OFFER], '#t': [normalizeHashtag(hashtag)] }
}

export function deletionFeedFilter(hashtag: string) {
  return { kinds: [KINDS.DELETE], '#t': [normalizeHashtag(hashtag)] }
}

export function answerFilter(hashtag: string, hostPubkey: string) {
  return { kinds: [KINDS.ANSWER], '#t': [normalizeHashtag(hashtag)], '#p': [hostPubkey] }
}

export function signalFilter(hashtag: string, recipientPubkey: string) {
  return { kinds: [KINDS.SIGNAL], '#t': [normalizeHashtag(hashtag)], '#p': [recipientPubkey] }
}

export function shortNpub(npub: string, head = 10, tail = 4): string {
  if (npub.length <= head + tail + 1) return npub
  return `${npub.slice(0, head)}…${npub.slice(-tail)}`
}

export function randomId(bytes = 8): string {
  const buf = new Uint8Array(bytes)
  crypto.getRandomValues(buf)
  let out = ''
  for (const b of buf) out += b.toString(16).padStart(2, '0')
  return out
}
