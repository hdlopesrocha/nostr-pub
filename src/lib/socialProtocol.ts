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
  rootAuthorPubkey?: string
  legacy?: boolean
}

/** Standard cross-client media from NIP-92 `imeta` tags or safe URLs in note content. */
export interface StandardMediaAttachment {
  url: string
  type: 'image' | 'video' | 'audio'
  mime?: string
  alt?: string
  width?: number
  height?: number
  durationSec?: number
  sha256?: string
  blurhash?: string
  source: 'imeta' | 'content'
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
  /** Standard NIP-92 / content media readable across Nostr clients. */
  attachments?: StandardMediaAttachment[]
  /** Mentioned pubkeys from p tags (excluding reply parent). */
  mentions?: string[]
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

const SAFE_MEDIA_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/mp4',
  'audio/webm',
  'audio/aac',
  'audio/flac',
])

/** Validate an external media URL: only http(s), no credentials, bounded length, no javascript/data. */
export function safeStandardMediaUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const raw = input.trim()
  if (!raw || raw.length > 1200) return null
  if (/^data:/i.test(raw) || /^javascript:/i.test(raw) || /^vbscript:/i.test(raw)) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (url.username || url.password) return null
    if (url.hostname === 'localhost' && url.protocol !== 'http:') return null
    return url.toString()
  } catch {
    return null
  }
}

export function mediaKindForMime(mime: string | null | undefined): 'image' | 'video' | 'audio' | null {
  const m = (mime ?? '').toLowerCase().split(';')[0].trim()
  if (m.startsWith('image/') && SAFE_MEDIA_MIMES.has(m)) return 'image'
  if (m.startsWith('video/') && SAFE_MEDIA_MIMES.has(m)) return 'video'
  if (m.startsWith('audio/') && SAFE_MEDIA_MIMES.has(m)) return 'audio'
  return null
}

function kindFromUrl(url: string): 'image' | 'video' | 'audio' | null {
  try {
    const path = new URL(url).pathname.toLowerCase()
    if (/\.(png|jpe?g|webp|gif|avif)$/.test(path)) return 'image'
    if (/\.(mp4|webm|mov|m4v|ogv)$/.test(path)) return 'video'
    if (/\.(mp3|ogg|oga|wav|m4a|aac|flac|opus)$/.test(path)) return 'audio'
  } catch {
    /* ignore */
  }
  return null
}

function normalizeStandardAttachment(input: Partial<StandardMediaAttachment>, source: 'imeta' | 'content'): StandardMediaAttachment | null {
  const url = safeStandardMediaUrl(input.url)
  if (!url) return null
  const mime = typeof input.mime === 'string' && SAFE_MEDIA_MIMES.has(input.mime.toLowerCase().split(';')[0].trim())
    ? input.mime.toLowerCase().split(';')[0].trim()
    : undefined
  const type = mediaKindForMime(mime) ?? input.type ?? kindFromUrl(url)
  if (!type) return null
  const out: StandardMediaAttachment = {
    url,
    type,
    source,
    ...(mime ? { mime } : {}),
    ...(typeof input.alt === 'string' && input.alt.trim() ? { alt: cleanLine(input.alt, 300) } : {}),
    ...(typeof input.width === 'number' && Number.isFinite(input.width) && input.width > 0
      ? { width: Math.round(Math.min(input.width, 100_000)) }
      : {}),
    ...(typeof input.height === 'number' && Number.isFinite(input.height) && input.height > 0
      ? { height: Math.round(Math.min(input.height, 100_000)) }
      : {}),
    ...(typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec >= 0
      ? { durationSec: Math.round(input.durationSec) }
      : {}),
    ...(typeof input.sha256 === 'string' && HEX64_RE.test(input.sha256.toLowerCase()) ? { sha256: input.sha256.toLowerCase() } : {}),
    ...(typeof input.blurhash === 'string' ? { blurhash: cleanLine(input.blurhash, 120) } : {}),
  }
  return out
}

/** Parse NIP-92 `imeta` tags into validated media attachments. */
export function parseImetaTags(event: Pick<Event, 'tags'>): StandardMediaAttachment[] {
  const out: StandardMediaAttachment[] = []
  const seen = new Set<string>()
  for (const tag of event.tags ?? []) {
    if (!Array.isArray(tag) || tag[0] !== 'imeta') continue
    const fields: Record<string, string> = {}
    for (const part of tag.slice(1)) {
      if (typeof part !== 'string') continue
      const idx = part.indexOf(' ')
      if (idx <= 0) continue
      const key = part.slice(0, idx).trim().toLowerCase()
      const value = part.slice(idx + 1).trim()
      if (key && value) fields[key] = value
    }
    if (!fields.url) continue
    let mime: string | undefined = fields.m?.toLowerCase().split(';')[0].trim()
    let width: number | undefined
    let height: number | undefined
    if (fields.dim) {
      const dim = /^(\d+)x(\d+)$/i.exec(fields.dim)
      if (dim) {
        width = Number(dim[1])
        height = Number(dim[2])
      }
    }
    if (!mime) {
      const urlType = kindFromUrl(fields.url)
      mime = urlType === 'image' ? 'image/jpeg' : urlType === 'video' ? 'video/mp4' : urlType === 'audio' ? 'audio/mpeg' : undefined
    }
    const type = mediaKindForMime(mime) ?? kindFromUrl(fields.url) ?? undefined
    if (!type) continue
    const meta = normalizeStandardAttachment(
      {
        url: fields.url,
        type,
        ...(mime ? { mime } : {}),
        ...(fields.alt ? { alt: fields.alt } : {}),
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        ...(fields.duration ? { durationSec: Number(fields.duration) } : {}),
        ...(fields.x ? { sha256: fields.x } : {}),
        ...(fields.blurhash ? { blurhash: fields.blurhash } : {}),
      },
      'imeta',
    )
    if (meta && !seen.has(meta.url)) {
      seen.add(meta.url)
      out.push(meta)
    }
  }
  return out
}

/** Extract safe standard media URLs present in ordinary note text. */
export function extractContentMediaAttachments(content: string): StandardMediaAttachment[] {
  const out: StandardMediaAttachment[] = []
  const seen = new Set<string>()
  const text = typeof content === 'string' ? content : ''
  const re = /https?:\/\/[^\s<>"'`]+/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(text))) {
    const raw = match[0].replace(/[),.;:!?]+$/g, '')
    const url = safeStandardMediaUrl(raw)
    if (!url || seen.has(url)) continue
    const type = kindFromUrl(url)
    if (!type) continue
    const meta = normalizeStandardAttachment({ url, type }, 'content')
    if (meta) {
      seen.add(url)
      out.push(meta)
    }
  }
  return out.slice(0, 12)
}

/** NIP-10 thread pointer parser supporting marked and legacy positional e tags. */
export function parseNip10Reply(tags: string[][]): {
  rootId?: string
  replyId?: string
  legacy: boolean
  pTags: string[]
  rootAuthorPubkey?: string
  parentAuthorPubkey?: string
} {
  const eTags = tags.filter((t) => t[0] === 'e' && typeof t[1] === 'string' && HEX64_RE.test(t[1].toLowerCase()))
  const pTags = tags
    .filter((t) => t[0] === 'p' && typeof t[1] === 'string' && HEX64_RE.test(t[1].toLowerCase()))
    .map((t) => t[1].toLowerCase())
  const pTagged = tags.filter((t) => t[0] === 'p' && typeof t[1] === 'string')
  const rootAuthorPubkey = pTagged.find((t) => t[3] === 'root' || t[4] === 'root')?.[1]?.toLowerCase()
  const parentAuthorPubkey =
    pTagged.find((t) => t[3] === 'reply' || t[4] === 'reply')?.[1]?.toLowerCase() ?? pTags[0]
  if (!eTags.length) return { legacy: false, pTags, rootAuthorPubkey, parentAuthorPubkey }
  const markedRoot = eTags.find((t) => t[3] === 'root')
  const markedReply = eTags.find((t) => t[3] === 'reply')
  if (markedRoot || markedReply) {
    const rootId = (markedRoot ?? markedReply)?.[1]?.toLowerCase()
    const replyId = (markedReply ?? markedRoot)?.[1]?.toLowerCase()
    return {
      rootId,
      replyId,
      legacy: false,
      pTags,
      rootAuthorPubkey,
      parentAuthorPubkey,
    }
  }
  // Legacy NIP-10: first e tag is the thread root; last e tag is the direct parent.
  const rootId = eTags[0][1].toLowerCase()
  const replyId = eTags[eTags.length - 1][1].toLowerCase()
  return { rootId, replyId, legacy: true, pTags, rootAuthorPubkey, parentAuthorPubkey }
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
  attachments?: StandardMediaAttachment[]
  mentions?: string[]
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
        ...(typeof replyRaw.rootAuthorPubkey === 'string' && HEX64_RE.test(replyRaw.rootAuthorPubkey)
          ? { rootAuthorPubkey: replyRaw.rootAuthorPubkey.toLowerCase() }
          : {}),
        ...(replyRaw.legacy === true ? { legacy: true } : {}),
      }
    : null
  const hashtags = Array.isArray(rec.hashtags)
    ? [...new Set(rec.hashtags.map((tag) => cleanLine(tag, 32).toLowerCase().replace(/^#/, '')).filter((tag) => /^[a-z0-9_-]{1,32}$/.test(tag)))].slice(0, 10)
    : []
  const attachments: StandardMediaAttachment[] = []
  if (Array.isArray(rec.attachments)) {
    const seen = new Set<string>()
    for (const raw of rec.attachments.slice(0, 12)) {
      const r = asRecord(raw)
      if (!r) continue
      const att = normalizeStandardAttachment(
        {
          url: r.url as string,
          ...(typeof r.type === 'string' ? { type: r.type as StandardMediaAttachment['type'] } : {}),
          ...(typeof r.mime === 'string' ? { mime: r.mime } : {}),
          ...(typeof r.alt === 'string' ? { alt: r.alt } : {}),
          ...(typeof r.width === 'number' ? { width: r.width } : {}),
          ...(typeof r.height === 'number' ? { height: r.height } : {}),
          ...(typeof r.durationSec === 'number' ? { durationSec: r.durationSec } : {}),
          ...(typeof r.sha256 === 'string' ? { sha256: r.sha256 } : {}),
          ...(typeof r.blurhash === 'string' ? { blurhash: r.blurhash } : {}),
        },
        r.source === 'imeta' ? 'imeta' : 'content',
      )
      if (att && !seen.has(att.url)) {
        seen.add(att.url)
        attachments.push(att)
      }
    }
  }
  const mentions = Array.isArray(rec.mentions)
    ? [...new Set(rec.mentions.map((p) => String(p).toLowerCase()).filter((p) => HEX64_RE.test(p)))].slice(0, 64)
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
    ...(attachments.length ? { attachments } : {}),
    ...(mentions.length ? { mentions } : {}),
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
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    ...(input.mentions?.length ? { mentions: input.mentions } : {}),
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
  for (const att of payload.attachments ?? []) {
    const parts = ['imeta', `url ${att.url}`]
    if (att.mime) parts.push(`m ${att.mime}`)
    if (att.alt) parts.push(`alt ${att.alt}`)
    if (att.width && att.height) parts.push(`dim ${att.width}x${att.height}`)
    if (att.durationSec !== undefined) parts.push(`duration ${att.durationSec}`)
    if (att.sha256) parts.push(`x ${att.sha256}`)
    if (att.blurhash) parts.push(`blurhash ${att.blurhash}`)
    tags.push(parts)
  }
  if (payload.music) tags.push(['music', JSON.stringify(payload.music)])
  if (payload.discussion) tags.push(['room', JSON.stringify(payload.discussion)])
  if (payload.donation) tags.push(['donation', JSON.stringify(payload.donation)])
  for (const mention of payload.mentions ?? []) tags.push(['p', mention])
  if (payload.replyTo) {
    const rootId = payload.replyTo.rootId ?? payload.replyTo.eventId
    tags.push(['e', rootId, '', 'root'])
    if (rootId !== payload.replyTo.eventId) tags.push(['e', payload.replyTo.eventId, '', 'reply'])
    if (payload.replyTo.authorPubkey) tags.push(['p', payload.replyTo.authorPubkey])
    if (input.parentAuthorPubkey && input.parentAuthorPubkey !== payload.replyTo.authorPubkey) {
      tags.push(['p', input.parentAuthorPubkey])
    }
    if (payload.replyTo.rootAuthorPubkey && payload.replyTo.rootAuthorPubkey !== payload.replyTo.authorPubkey) {
      tags.push(['p', payload.replyTo.rootAuthorPubkey])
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
  const nip10 = parseNip10Reply(event.tags)
  const replyTo: SocialReplyRef | null = nip10.rootId
    ? {
        eventId: nip10.replyId ?? nip10.rootId,
        ...(nip10.parentAuthorPubkey ? { authorPubkey: nip10.parentAuthorPubkey } : {}),
        ...(nip10.rootId ? { rootId: nip10.rootId } : {}),
        ...(nip10.rootAuthorPubkey ? { rootAuthorPubkey: nip10.rootAuthorPubkey } : {}),
        ...(nip10.legacy ? { legacy: true } : {}),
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
  const imeta = parseImetaTags(event)
  const contentMedia = extractContentMediaAttachments(body)
  const attachments: StandardMediaAttachment[] = []
  const seenUrls = new Set<string>()
  for (const att of [...imeta, ...contentMedia]) {
    if (seenUrls.has(att.url)) continue
    seenUrls.add(att.url)
    attachments.push(att)
  }
  const mentions = nip10.pTags.filter((p) => p !== nip10.parentAuthorPubkey && p !== nip10.rootAuthorPubkey)
  if (!body && !media.length && !attachments.length) throw new ProtocolError('Empty post')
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
    ...(attachments.length ? { attachments } : {}),
    ...(mentions.length ? { mentions } : {}),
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
