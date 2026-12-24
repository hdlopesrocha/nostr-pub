/**
 * Nostr social protocol: posts/replies (kind 1), chunked image/music media
 * (kind 30077), post-linked private P2P discussion groups and radio/podcast
 * announcements.
 *
 * Posts are standard NIP-01 text notes so other Nostr clients can read the
 * text; app-specific metadata (media refs, title, linked room) lives in extra
 * tags ignored by other clients. Replies use NIP-10 `e`/`p` tags.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import type { Event, EventTemplate } from 'nostr-tools'
import { bytesToHex } from './crypto'
import { CLIENT_TAG, KINDS, ProtocolError, cleanText, normalizeHashtag, nowSec, tagValues } from './protocol'
import { isValidBitcoinAddress, type EscrowNetwork } from './escrowBitcoin'

export const SOCIAL_MARKERS = {
  POST: 'nostr-post',
  MEDIA: 'nostr-social-media',
  DISCUSSION: 'nostr-post-discussion',
  RADIO: 'nostr-post-radio',
} as const

export const MAX_POST_BODY = 8000
export const MAX_POST_TITLE = 120
export const MAX_POST_MEDIA = 6
export const MEDIA_CHUNK_CHARS = 100_000

export interface SocialMediaRef {
  id: string
  type: 'image' | 'audio'
  mime: string
  name: string
  size: number
  chunks: number
  sha256: string
  alt?: string
  durationSec?: number
}

export interface SocialMusicInfo {
  title: string
  artist?: string
  mediaId: string
  durationSec?: number
}

export interface SocialDiscussionInfo {
  roomKey: string
  roomId: string
  hostPubkey: string
  hostName: string
  title: string
  /** Random password embedded only in the post/discussion event. */
  password: string
  isPrivate: boolean
  createdAt: number
}

export interface SocialRadioInfo {
  roomKey: string
  roomId: string
  hostPubkey: string
  hostName: string
  title: string
  description?: string
  isPrivate: boolean
  password?: string
  live: boolean
  createdAt: number
}

export interface SocialPostDonationInfo {
  address: string
  network: EscrowNetwork
}

export interface SocialReplyRef {
  eventId: string
  authorPubkey?: string
  rootId?: string
}

export interface SocialPostPayload {
  v: 1
  type: 'social-post'
  postId: string
  authorPubkey: string
  title: string
  body: string
  replyTo: SocialReplyRef | null
  hashtags: string[]
  media: SocialMediaRef[]
  music?: SocialMusicInfo
  discussion?: SocialDiscussionInfo
  donation?: SocialPostDonationInfo
  createdAt: number
}

export interface SocialPostRecord {
  id: string
  eventId: string
  event: Event
  payload: SocialPostPayload
}

export interface SocialMediaChunkPayload {
  v: 1
  type: 'social-media-chunk'
  mediaId: string
  index: number
  total: number
  mime: string
  name: string
  size: number
  sha256: string
  part: string
}

export interface SocialAnnouncementRecord {
  id: string
  eventId: string
  postId: string
  kind: 'discussion' | 'radio'
  authorPubkey: string
  info: SocialDiscussionInfo | SocialRadioInfo
  text: string
  createdAt: number
}

const HEX64_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{3,64}$/
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const AUDIO_MIMES = new Set(['audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/mp4', 'audio/webm', 'audio/aac', 'audio/flac'])

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function cleanLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanBody(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max)
}

export function newSocialId(prefix = 'post'): string {
  const random = new Uint8Array(8)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(random)
  else for (let i = 0; i < random.length; i++) random[i] = Math.floor(Math.random() * 256)
  return `${prefix}_${Date.now().toString(36)}_${bytesToHex(random)}`
}

export function isAllowedSocialMime(mime: string, type: 'image' | 'audio'): boolean {
  return type === 'image' ? IMAGE_MIMES.has(mime) : AUDIO_MIMES.has(mime)
}

export function socialMediaMimeType(mime: string): 'image' | 'audio' | null {
  if (IMAGE_MIMES.has(mime)) return 'image'
  if (AUDIO_MIMES.has(mime)) return 'audio'
  return null
}

export function hashSocialMedia(dataUrl: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(dataUrl)))
}

export interface SplitMediaResult {
  mediaId: string
  ref: SocialMediaRef
  chunks: SocialMediaChunkPayload[]
}

/** Validate and split a data URL into chunk payloads ready for kind-30077 events. */
export function buildSocialMediaChunks(input: {
  mediaId?: string
  dataUrl: string
  name: string
  mime: string
  size: number
  type?: 'image' | 'audio'
  alt?: string
  durationSec?: number
}): SplitMediaResult {
  const mime = (input.mime || '').toLowerCase()
  const type = input.type ?? socialMediaMimeType(mime)
  if (!type || !isAllowedSocialMime(mime, type)) {
    throw new ProtocolError('Unsupported media type — images (PNG/JPEG/WebP/GIF) or audio (MP3/OGG/WAV/MP4/AAC/FLAC) only')
  }
  const dataUrl = input.dataUrl.trim()
  const expectedPrefix = `data:${mime};base64,`
  if (!dataUrl.startsWith(expectedPrefix) || !/^[A-Za-z0-9+/=]+$/.test(dataUrl.slice(expectedPrefix.length))) {
    throw new ProtocolError('Invalid media data URL')
  }
  const mediaId = input.mediaId ?? newSocialId(type === 'image' ? 'img' : 'aud')
  if (!ID_RE.test(mediaId)) throw new ProtocolError('Invalid media id')
  const size = Number.isFinite(input.size) && input.size > 0 ? Math.floor(input.size) : Math.max(1, Math.floor((dataUrl.length * 3) / 4))
  const sha256Hex = hashSocialMedia(dataUrl)
  const total = Math.max(1, Math.ceil(dataUrl.length / MEDIA_CHUNK_CHARS))
  if (total > 80) throw new ProtocolError('Media is too large (max ~8 MB data URL)')
  const chunks: SocialMediaChunkPayload[] = []
  for (let i = 0; i < total; i++) {
    chunks.push({
      v: 1,
      type: 'social-media-chunk',
      mediaId,
      index: i,
      total,
      mime,
      name: cleanLine(input.name, 120) || `${type}-${mediaId}`,
      size,
      sha256: sha256Hex,
      part: dataUrl.slice(i * MEDIA_CHUNK_CHARS, (i + 1) * MEDIA_CHUNK_CHARS),
    })
  }
  const ref: SocialMediaRef = {
    id: mediaId,
    type,
    mime,
    name: cleanLine(input.name, 120) || `${type}-${mediaId}`,
    size,
    chunks: total,
    sha256: sha256Hex,
    ...(input.alt ? { alt: cleanLine(input.alt, 160) } : {}),
    ...(input.durationSec && Number.isFinite(input.durationSec)
      ? { durationSec: Math.max(0, Math.round(input.durationSec)) }
      : {}),
  }
  return { mediaId, ref, chunks }
}

export function normalizeSocialMediaRef(input: unknown): SocialMediaRef {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid social media reference')
  if (typeof rec.id !== 'string' || !ID_RE.test(rec.id)) throw new ProtocolError('Invalid media id')
  if (rec.type !== 'image' && rec.type !== 'audio') throw new ProtocolError('Invalid media type')
  const mime = typeof rec.mime === 'string' ? rec.mime.toLowerCase() : ''
  if (!isAllowedSocialMime(mime, rec.type)) throw new ProtocolError('Unsupported media mime type')
  if (typeof rec.sha256 !== 'string' || !HEX64_RE.test(rec.sha256.toLowerCase())) throw new ProtocolError('Invalid media sha256')
  const size = typeof rec.size === 'number' && Number.isInteger(rec.size) && rec.size >= 0 ? rec.size : null
  const chunks = typeof rec.chunks === 'number' && Number.isInteger(rec.chunks) && rec.chunks >= 1 && rec.chunks <= 80 ? rec.chunks : null
  if (size === null || chunks === null) throw new ProtocolError('Invalid media size/chunks')
  return {
    id: rec.id,
    type: rec.type,
    mime,
    name: cleanLine(rec.name, 120) || `${rec.type}-${rec.id}`,
    size,
    chunks,
    sha256: rec.sha256.toLowerCase(),
    ...(typeof rec.alt === 'string' && rec.alt.trim() ? { alt: cleanLine(rec.alt, 160) } : {}),
    ...(typeof rec.durationSec === 'number' && Number.isFinite(rec.durationSec) && rec.durationSec >= 0
      ? { durationSec: Math.round(rec.durationSec) }
      : {}),
  }
}

export function normalizeSocialMediaChunk(input: unknown): SocialMediaChunkPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid social media chunk')
  if (rec.v !== 1 || rec.type !== 'social-media-chunk') throw new ProtocolError('Not a v1 social-media-chunk')
  if (typeof rec.mediaId !== 'string' || !ID_RE.test(rec.mediaId)) throw new ProtocolError('Invalid media id')
  if (typeof rec.index !== 'number' || !Number.isInteger(rec.index) || rec.index < 0) throw new ProtocolError('Invalid chunk index')
  if (typeof rec.total !== 'number' || !Number.isInteger(rec.total) || rec.total < 1 || rec.total > 80) throw new ProtocolError('Invalid chunk total')
  if (rec.index >= rec.total) throw new ProtocolError('Chunk index out of range')
  if (typeof rec.part !== 'string' || !rec.part || rec.part.length > MEDIA_CHUNK_CHARS + 1000) {
    throw new ProtocolError('Invalid chunk data')
  }
  if (typeof rec.sha256 !== 'string' || !HEX64_RE.test(rec.sha256.toLowerCase())) throw new ProtocolError('Invalid chunk sha256')
  const mime = typeof rec.mime === 'string' ? rec.mime.toLowerCase() : ''
  if (!socialMediaMimeType(mime)) throw new ProtocolError('Unsupported media mime type')
  return {
    v: 1,
    type: 'social-media-chunk',
    mediaId: rec.mediaId,
    index: rec.index,
    total: rec.total,
    mime,
    name: cleanLine(rec.name, 120) || rec.mediaId,
    size: typeof rec.size === 'number' && Number.isInteger(rec.size) && rec.size >= 0 ? rec.size : 0,
    sha256: rec.sha256.toLowerCase(),
    part: rec.part,
  }
}

export function buildSocialMediaChunkTemplate(
  payload: SocialMediaChunkPayload,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const normalized = normalizeSocialMediaChunk(payload)
  const hashtag = normalizeHashtag(opts.hashtag)
  return {
    kind: KINDS.SOCIAL_MEDIA,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', `${normalized.mediaId}-p${normalized.index}`],
      ['t', hashtag],
      ['t', SOCIAL_MARKERS.MEDIA],
      ['media', normalized.mediaId],
      ['part', String(normalized.index)],
      ['total', String(normalized.total)],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(normalized),
  }
}

export function parseSocialMediaChunkEvent(event: Event): SocialMediaChunkPayload {
  if (event.kind !== KINDS.SOCIAL_MEDIA) throw new ProtocolError('Not a social media event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === SOCIAL_MARKERS.MEDIA)) {
    throw new ProtocolError('Event is not marked as social media')
  }
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    throw new ProtocolError('Malformed social media JSON')
  }
  const payload = normalizeSocialMediaChunk(raw)
  if (d !== `${payload.mediaId}-p${payload.index}`) throw new ProtocolError('Social media d tag mismatch')
  return payload
}

function normalizeDiscussionInfo(input: unknown): SocialDiscussionInfo {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid discussion group info')
  const roomKey = cleanLine(rec.roomKey, 200)
  const roomId = cleanLine(rec.roomId, 80)
  const hostPubkey = typeof rec.hostPubkey === 'string' ? rec.hostPubkey.toLowerCase() : ''
  const password = typeof rec.password === 'string' ? rec.password : ''
  if (!roomKey || !roomId || !HEX64_RE.test(hostPubkey)) throw new ProtocolError('Invalid discussion room info')
  if (password.length < 8 || password.length > 128) throw new ProtocolError('Discussion room password is missing or too short')
  return {
    roomKey,
    roomId,
    hostPubkey,
    hostName: cleanLine(rec.hostName, 60) || 'Host',
    title: cleanLine(rec.title, 120) || 'Post discussion group',
    password,
    isPrivate: rec.isPrivate !== false,
    createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : Date.now(),
  }
}

export function normalizeRadioInfo(input: unknown): SocialRadioInfo {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid radio info')
  const roomKey = cleanLine(rec.roomKey, 200)
  const roomId = cleanLine(rec.roomId, 80)
  const hostPubkey = typeof rec.hostPubkey === 'string' ? rec.hostPubkey.toLowerCase() : ''
  if (!roomKey || !roomId || !HEX64_RE.test(hostPubkey)) throw new ProtocolError('Invalid radio room info')
  const isPrivate = rec.isPrivate === true
  const password = typeof rec.password === 'string' && rec.password ? rec.password : undefined
  if (isPrivate && (!password || password.length < 8)) throw new ProtocolError('Private radio requires a password')
  return {
    roomKey,
    roomId,
    hostPubkey,
    hostName: cleanLine(rec.hostName, 60) || 'Host',
    title: cleanLine(rec.title, 120) || 'Radio station',
    ...(cleanLine(rec.description, 400) ? { description: cleanLine(rec.description, 400) } : {}),
    isPrivate,
    ...(password ? { password } : {}),
    live: rec.live !== false,
    createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : Date.now(),
  }
}

export interface BuildSocialPostInput {
  postId?: string
  authorPubkey: string
  title?: string
  body: string
  replyTo?: SocialReplyRef | null
  parentAuthorPubkey?: string
  hashtags?: string[]
  media?: SocialMediaRef[]
  music?: SocialMusicInfo
  discussion?: SocialDiscussionInfo
  donation?: SocialPostDonationInfo
  createdAt?: number
}

export function normalizeSocialPostPayload(input: unknown): SocialPostPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid social post payload')
  if (rec.v !== 1 || rec.type !== 'social-post') throw new ProtocolError('Not a v1 social-post payload')
  const postId = typeof rec.postId === 'string' && ID_RE.test(rec.postId) ? rec.postId : null
  if (!postId) throw new ProtocolError('Invalid post id')
  const authorPubkey = typeof rec.authorPubkey === 'string' ? rec.authorPubkey.toLowerCase() : ''
  if (!HEX64_RE.test(authorPubkey)) throw new ProtocolError('Invalid post author pubkey')
  const title = cleanLine(rec.title, MAX_POST_TITLE)
  const body = cleanBody(rec.body, MAX_POST_BODY)
  const media: SocialMediaRef[] = []
  if (Array.isArray(rec.media)) for (const raw of rec.media.slice(0, MAX_POST_MEDIA)) media.push(normalizeSocialMediaRef(raw))
  if (!body && !media.length) throw new ProtocolError('Post needs text or media')
  const replyRaw = asRecord(rec.replyTo)
  const replyTo: SocialReplyRef | null = replyRaw
    ? {
        eventId: typeof replyRaw.eventId === 'string' && HEX64_RE.test(replyRaw.eventId) ? replyRaw.eventId : (() => { throw new ProtocolError('Invalid reply target') })(),
        ...(typeof replyRaw.authorPubkey === 'string' && HEX64_RE.test(replyRaw.authorPubkey)
          ? { authorPubkey: replyRaw.authorPubkey.toLowerCase() }
          : {}),
        ...(typeof replyRaw.rootId === 'string' && HEX64_RE.test(replyRaw.rootId) ? { rootId: replyRaw.rootId } : {}),
      }
    : null
  const hashtags = Array.isArray(rec.hashtags)
    ? [...new Set(rec.hashtags.map((tag) => cleanLine(tag, 32).toLowerCase().replace(/^#/, '')).filter((tag) => /^[a-z0-9_-]{1,32}$/.test(tag)))].slice(0, 10)
    : []
  let music: SocialMusicInfo | undefined
  if (rec.music && asRecord(rec.music)) {
    const m = rec.music as Record<string, unknown>
    const title = cleanLine(m.title, 120)
    const mediaId = typeof m.mediaId === 'string' && ID_RE.test(m.mediaId) ? m.mediaId : ''
    if (title && mediaId) {
      music = {
        title,
        ...(cleanLine(m.artist, 120) ? { artist: cleanLine(m.artist, 120) } : {}),
        mediaId,
        ...(typeof m.durationSec === 'number' && Number.isFinite(m.durationSec) ? { durationSec: Math.max(0, Math.round(m.durationSec)) } : {}),
      }
    }
  }
  let discussion: SocialDiscussionInfo | undefined
  if (rec.discussion) discussion = normalizeDiscussionInfo(rec.discussion)
  let donation: SocialPostDonationInfo | undefined
  if (rec.donation && asRecord(rec.donation)) {
    const d = rec.donation as Record<string, unknown>
    const network = d.network === 'testnet' ? 'testnet' : d.network === 'mainnet' ? 'mainnet' : null
    const address = typeof d.address === 'string' ? d.address.trim() : ''
    if (network && address && isValidBitcoinAddress(address, network)) {
      donation = { address, network }
    } else if (network && address) {
      throw new ProtocolError('Invalid post donation Bitcoin address')
    }
  }
  return {
    v: 1,
    type: 'social-post',
    postId,
    authorPubkey,
    title,
    body,
    replyTo,
    hashtags,
    media,
    ...(music ? { music } : {}),
    ...(discussion ? { discussion } : {}),
    ...(donation ? { donation } : {}),
    createdAt:
      typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) && rec.createdAt > 0
        ? Math.floor(rec.createdAt)
        : Date.now(),
  }
}

export function buildSocialPostTemplate(
  input: BuildSocialPostInput,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const postId = input.postId ?? newSocialId('post')
  const payload = normalizeSocialPostPayload({
    v: 1,
    type: 'social-post',
    postId,
    authorPubkey: input.authorPubkey,
    title: input.title ?? '',
    body: input.body,
    replyTo: input.replyTo ?? null,
    hashtags: input.hashtags ?? [],
    media: input.media ?? [],
    ...(input.music ? { music: input.music } : {}),
    ...(input.discussion ? { discussion: input.discussion } : {}),
    ...(input.donation ? { donation: input.donation } : {}),
    createdAt: input.createdAt ?? Date.now(),
  })
  const hashtag = normalizeHashtag(opts.hashtag)
  const tags: string[][] = [
    ['t', hashtag],
    ['t', SOCIAL_MARKERS.POST],
    ['id', payload.postId],
    ['client', CLIENT_TAG],
  ]
  for (const tag of payload.hashtags) {
    if (tag !== hashtag) tags.push(['t', tag])
  }
  if (payload.title) tags.push(['title', payload.title])
  for (const media of payload.media) tags.push(['media', JSON.stringify(media)])
  if (payload.music) tags.push(['music', JSON.stringify(payload.music)])
  if (payload.discussion) tags.push(['room', JSON.stringify(payload.discussion)])
  if (payload.donation) tags.push(['donation', JSON.stringify(payload.donation)])
  if (payload.replyTo) {
    const rootId = payload.replyTo.rootId ?? payload.replyTo.eventId
    tags.push(['e', rootId, '', 'root'])
    if (rootId !== payload.replyTo.eventId) tags.push(['e', payload.replyTo.eventId, '', 'reply'])
    else tags.push(['e', rootId, '', 'reply'])
    if (payload.replyTo.authorPubkey) tags.push(['p', payload.replyTo.authorPubkey])
    if (input.parentAuthorPubkey && input.parentAuthorPubkey !== payload.replyTo.authorPubkey) {
      tags.push(['p', input.parentAuthorPubkey])
    }
  }
  return {
    kind: KINDS.NOTE,
    created_at: opts.createdAt ?? nowSec(),
    tags,
    content: payload.body,
  }
}

export function parseSocialPostEvent(event: Event): SocialPostPayload {
  if (event.kind !== KINDS.NOTE) throw new ProtocolError('Not a kind-1 note')
  const authorPubkey = event.pubkey.toLowerCase()
  const idTag = event.tags.find((t) => t[0] === 'id')?.[1]
  const postId = idTag && ID_RE.test(idTag) ? idTag : `note_${event.id.slice(0, 24)}`
  const title = cleanLine(event.tags.find((t) => t[0] === 'title')?.[1], MAX_POST_TITLE)
  const media: SocialMediaRef[] = []
  for (const tag of event.tags) {
    if (tag[0] !== 'media' || !tag[1]) continue
    try {
      media.push(normalizeSocialMediaRef(JSON.parse(tag[1])))
    } catch {
      /* ignore malformed attachment */
    }
  }
  let music: SocialMusicInfo | undefined
  const musicTag = event.tags.find((t) => t[0] === 'music')?.[1]
  if (musicTag) {
    try {
      const m = asRecord(JSON.parse(musicTag))
      if (m && typeof m.title === 'string' && typeof m.mediaId === 'string' && ID_RE.test(m.mediaId)) {
        music = {
          title: cleanLine(m.title, 120),
          mediaId: m.mediaId,
          ...(typeof m.artist === 'string' ? { artist: cleanLine(m.artist, 120) } : {}),
          ...(typeof m.durationSec === 'number' ? { durationSec: m.durationSec } : {}),
        }
      }
    } catch {
      /* ignore */
    }
  }
  let discussion: SocialDiscussionInfo | undefined
  const roomTag = event.tags.find((t) => t[0] === 'room')?.[1]
  if (roomTag) {
    try {
      const rec = asRecord(JSON.parse(roomTag))
      if (rec && typeof rec.password === 'string') discussion = normalizeDiscussionInfo(rec)
    } catch {
      /* ignore invalid room info */
    }
  }
  let donation: SocialPostDonationInfo | undefined
  const donationTag = event.tags.find((t) => t[0] === 'donation')?.[1]
  if (donationTag) {
    try {
      const rec = asRecord(JSON.parse(donationTag))
      const network = rec?.network === 'testnet' ? 'testnet' : rec?.network === 'mainnet' ? 'mainnet' : null
      const address = typeof rec?.address === 'string' ? rec.address.trim() : ''
      if (network && address && isValidBitcoinAddress(address, network)) donation = { address, network }
    } catch {
      /* ignore invalid donation info */
    }
  }
  const eTags = event.tags.filter((t) => t[0] === 'e' && typeof t[1] === 'string' && HEX64_RE.test(t[1]))
  const rootTag = eTags.find((t) => t[3] === 'root') ?? eTags[0]
  const replyTag = eTags.find((t) => t[3] === 'reply') ?? rootTag
  const pTags = tagValues(event, 'p').map((p) => p.toLowerCase()).filter((p) => HEX64_RE.test(p))
  const replyTo: SocialReplyRef | null =
    !event.tags.some((t) => t[0] === 't' && t[1] === SOCIAL_MARKERS.POST) && eTags.length === 0
      ? null
      : rootTag
        ? {
            eventId: replyTag?.[1] ?? rootTag[1],
            ...(pTags[0] ? { authorPubkey: pTags[0] } : {}),
            ...(rootTag[1] ? { rootId: rootTag[1] } : {}),
          }
        : null
  const reservedMarkers = new Set<string>([
    SOCIAL_MARKERS.POST,
    SOCIAL_MARKERS.MEDIA,
    SOCIAL_MARKERS.DISCUSSION,
    SOCIAL_MARKERS.RADIO,
  ])
  const hashtags = tagValues(event, 't')
    .map((t) => t.toLowerCase())
    .filter((t) => !!t && !reservedMarkers.has(t) && t.length <= 32)
  const body = cleanBody(event.content, MAX_POST_BODY)
  if (!body && !media.length) throw new ProtocolError('Empty post')
  return normalizeSocialPostPayload({
    v: 1,
    type: 'social-post',
    postId,
    authorPubkey,
    title,
    body,
    replyTo,
    hashtags: [...new Set(hashtags)],
    media,
    ...(music ? { music } : {}),
    ...(discussion ? { discussion } : {}),
    ...(donation ? { donation } : {}),
    createdAt: event.created_at * 1000,
  })
}

export function buildDiscussionAnnouncementTemplate(
  postId: string,
  info: SocialDiscussionInfo,
  opts: { hashtag: string; text?: string; createdAt?: number },
): EventTemplate {
  const normalized = normalizeDiscussionInfo(info)
  return {
    kind: KINDS.NOTE,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', SOCIAL_MARKERS.DISCUSSION],
      ['e', postId, '', 'discussion'],
      ['room', JSON.stringify(normalized)],
      ['p', normalized.hostPubkey],
      ['client', CLIENT_TAG],
    ],
    content: cleanBody(opts.text ?? `P2P discussion group: ${normalized.title}`, 1000),
  }
}

export function parseDiscussionAnnouncementEvent(event: Event): SocialAnnouncementRecord | null {
  if (event.kind !== KINDS.NOTE) return null
  if (!event.tags.some((t) => t[0] === 't' && t[1] === SOCIAL_MARKERS.DISCUSSION)) return null
  const postId = event.tags.find((t) => t[0] === 'e')?.[1]
  if (!postId || !HEX64_RE.test(postId)) return null
  const roomRaw = event.tags.find((t) => t[0] === 'room')?.[1]
  if (!roomRaw) return null
  try {
    const info = normalizeDiscussionInfo(JSON.parse(roomRaw))
    if (event.pubkey.toLowerCase() !== info.hostPubkey) return null
    return {
      id: event.id,
      eventId: event.id,
      postId,
      kind: 'discussion',
      authorPubkey: event.pubkey.toLowerCase(),
      info,
      text: cleanBody(event.content, 1000),
      createdAt: event.created_at * 1000,
    }
  } catch {
    return null
  }
}

export function buildRadioAnnouncementTemplate(
  info: SocialRadioInfo,
  opts: { hashtag: string; text?: string; createdAt?: number },
): EventTemplate {
  const normalized = normalizeRadioInfo(info)
  return {
    kind: KINDS.NOTE,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', SOCIAL_MARKERS.RADIO],
      ...(normalized.live ? [['status', 'live']] : [['status', 'ended']]),
      ['room', JSON.stringify(normalized)],
      ['p', normalized.hostPubkey],
      ['client', CLIENT_TAG],
    ],
    content: cleanBody(opts.text ?? `${normalized.title}${normalized.description ? ` — ${normalized.description}` : ''}`, 1000),
  }
}

export function parseRadioAnnouncementEvent(event: Event): SocialAnnouncementRecord | null {
  if (event.kind !== KINDS.NOTE) return null
  if (!event.tags.some((t) => t[0] === 't' && t[1] === SOCIAL_MARKERS.RADIO)) return null
  const roomRaw = event.tags.find((t) => t[0] === 'room')?.[1]
  if (!roomRaw) return null
  try {
    const info = normalizeRadioInfo(JSON.parse(roomRaw))
    if (event.pubkey.toLowerCase() !== info.hostPubkey) return null
    info.live = event.tags.find((t) => t[0] === 'status')?.[1] !== 'ended' && info.live
    return {
      id: event.id,
      eventId: event.id,
      postId: event.id,
      kind: 'radio',
      authorPubkey: event.pubkey.toLowerCase(),
      info,
      text: cleanBody(event.content, 1000),
      createdAt: event.created_at * 1000,
    }
  } catch {
    return null
  }
}
