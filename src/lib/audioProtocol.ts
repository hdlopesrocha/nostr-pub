/**
 * Post-linked audio conversation protocol.
 *
 * Nostr coordinates presence, speaking permissions, moderation and WebRTC
 * signaling. Live audio is never carried by Nostr:
 *   - 30079 AUDIO_ROOM     replaceable metadata (post link, policy, KDF public key)
 *   - 1075  AUDIO_CONTROL  signed speak requests/grants/rejections/revocations/moderation
 *   - 20070 AUDIO_PRESENCE ephemeral presence + lightweight relay capacity metrics
 *   - 20069 SIGNAL         existing ephemeral WebRTC signal kind, encrypted audio-network signaling
 *
 * Speaking passwords are never published or stored in plaintext. The creator
 * derives a compressed secp256k1 public key from PBKDF2-SHA-256(password, salt)
 * with unique random salts and publishes only the salt, iteration count and
 * public key. A listener proves knowledge by signing the canonical request text
 * with the derived key; every client can verify with the public key, while the
 * raw password/private key never leaves the listener's browser.
 */
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import type { Event, EventTemplate } from 'nostr-tools'
import { b64ToBytes, bytesToB64, bytesToHex, hexToBytes } from './crypto'
import {
  CLIENT_TAG,
  KINDS,
  ProtocolError,
  cleanText,
  normalizeHashtag,
  nowSec,
  tagValues,
} from './protocol'
import { isValidBitcoinAddress, type EscrowNetwork } from './escrowBitcoin'

export const AUDIO_MARKERS = {
  ROOM: 'nostr-audio-room',
  CONTROL: 'nostr-audio-control',
  PRESENCE: 'nostr-audio-presence',
  SIGNAL: 'nostr-audio-signal',
} as const

export const AUDIO_PBKDF2_ITERATIONS = 210_000
export const AUDIO_CONTROL_KIND = KINDS.AUDIO_CONTROL
export const AUDIO_PRESENCE_KIND = KINDS.AUDIO_PRESENCE
export const AUDIO_MAX_TTL = 8
export const AUDIO_MAX_MODERATORS = 32
export const AUDIO_MAX_TITLE = 120

export const SPEAKING_POLICIES = ['open', 'password', 'moderator', 'password+moderator'] as const
export type SpeakingPolicy = (typeof SPEAKING_POLICIES)[number]

export const SPEAKING_POLICY_LABELS: Record<SpeakingPolicy, string> = {
  open: 'Open — request to speak is granted automatically',
  password: 'Password protected',
  moderator: 'Moderator approval',
  'password+moderator': 'Password + moderator approval',
}

export const RECORDING_POLICIES = ['host-and-moderators', 'host-only', 'disabled'] as const
export type RecordingPolicy = (typeof RECORDING_POLICIES)[number]

export const RECORDING_POLICY_LABELS: Record<RecordingPolicy, string> = {
  'host-and-moderators': 'Host and moderators',
  'host-only': 'Host only',
  disabled: 'Recording disabled',
}

export const SPEAK_REQUEST_STATUSES = ['none', 'pending', 'approved', 'rejected', 'cancelled', 'revoked'] as const
export type SpeakRequestStatus = (typeof SPEAK_REQUEST_STATUSES)[number]
export type AudioRole = 'creator' | 'moderator' | 'speaker' | 'listener'

export interface SpeakingPasswordConfig {
  v: 1
  /** PBKDF2-SHA-256 salt (base64, unique per password change). */
  salt: string
  iterations: number
  /** Compressed secp256k1 public key derived from the password. */
  publicKey: string
}

export interface AudioRoomMetadata {
  v: 1
  type: 'audio-room'
  conversationId: string
  postEventId: string
  postAuthorPubkey: string
  hostPubkey: string
  hostName: string
  title: string
  policy: SpeakingPolicy
  password?: SpeakingPasswordConfig
  authVersion: number
  moderators: string[]
  /** Room-level recording restriction; optional in legacy v1 rooms (defaults to host-and-moderators). */
  recordingPolicy: RecordingPolicy
  donationAddress?: string
  donationNetwork?: EscrowNetwork
  live: boolean
  createdAt: number
  updatedAt: number
  expiresAt: number | null
}

export type AudioControlAction =
  | 'speak-request'
  | 'speak-cancel'
  | 'speak-grant'
  | 'speak-reject'
  | 'speak-revoke'
  | 'moderator-add'
  | 'moderator-remove'
  | 'participant-remove'
  | 'recording-start'
  | 'recording-stop'

export interface AudioControlPayload {
  v: 1
  type: 'audio-control'
  action: AudioControlAction
  conversationId: string
  actorPubkey: string
  targetPubkey?: string
  requestId?: string
  grantId?: string
  recordingId?: string
  proof?: string
  reason?: string
  issuedAt: number
  authVersion: number
}

export interface AudioPresencePayload {
  v: 1
  type: 'audio-presence'
  conversationId: string
  pubkey: string
  name: string
  online: boolean
  ts: number
  seq: number
  maxChildren: number
  load: number
  health: number
  parentId: string | null
  depth: number
  /** Optional v1 presence extensions (old clients ignore unknown fields). */
  micEnabled?: boolean
  transmitting?: boolean
  cameraEnabled?: boolean
  screenSharing?: boolean
}

export type AudioSignalKind = 'offer' | 'answer' | 'key-request' | 'key-offer'

export interface AudioSignalPayload {
  v: 1
  type: 'audio-signal'
  conversationId: string
  kind: AudioSignalKind
  senderPubkey: string
  recipientPubkey: string
  sdp?: { type: 'offer' | 'answer'; sdp: string }
  mediaKey?: string
  at: number
  nonce: string
}

export interface AudioSpeakRequest {
  requestId: string
  requesterPubkey: string
  proof: string | null
  requestedAt: number
  status: SpeakRequestStatus
  authVersion: number
  decidedAt: number | null
  decidedBy: string | null
  grantId: string | null
  reason: string
}

export interface AudioSpeakerGrant {
  grantId: string
  pubkey: string
  issuedBy: string
  issuedAt: number
  authVersion: number
  revokedAt: number | null
  revokedBy: string | null
  reason: string
}

export interface AudioRecordingState {
  recordingId: string
  recorderPubkey: string
  startedAt: number
  stoppedAt: number | null
  stoppedBy: string | null
  reason: string
  updatedAt: number
}

export interface AudioControlState {
  requests: Record<string, AudioSpeakRequest>
  grants: Record<string, AudioSpeakerGrant>
  moderators: string[]
  removed: Record<string, number>
  recording: AudioRecordingState | null
  seenEventIds: Record<string, true>
  version: number
}

export interface AudioControlEventRecord {
  eventId: string
  eventCreatedAt: number
  payload: AudioControlPayload
}

const HEX64_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{3,80}$/
const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const PROOF_DOMAIN = 'nostr-pub/audio-speak-proof/v1'

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function hex64(v: unknown): string {
  if (typeof v !== 'string' || !HEX64_RE.test(v.toLowerCase())) throw new ProtocolError('Invalid public key')
  return v.toLowerCase()
}

function optionalHex64(v: unknown, label: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || !HEX64_RE.test(v.toLowerCase())) throw new ProtocolError(`Invalid ${label}`)
  return v.toLowerCase()
}

function normalizePolicy(v: unknown): SpeakingPolicy {
  if (typeof v !== 'string' || !(SPEAKING_POLICIES as readonly string[]).includes(v)) {
    throw new ProtocolError('Invalid speaking policy')
  }
  return v as SpeakingPolicy
}

function normalizeRecordingPolicy(v: unknown): RecordingPolicy {
  if (v === undefined || v === null) return 'host-and-moderators'
  if (typeof v !== 'string' || !(RECORDING_POLICIES as readonly string[]).includes(v)) {
    throw new ProtocolError('Invalid recording policy')
  }
  return v as RecordingPolicy
}

function policyUsesPassword(policy: SpeakingPolicy): boolean {
  return policy === 'password' || policy === 'password+moderator'
}

function policyNeedsModeratorApproval(policy: SpeakingPolicy): boolean {
  return policy === 'moderator' || policy === 'password+moderator'
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(out)
  else for (let i = 0; i < length; i++) out[i] = Math.floor(Math.random() * 256)
  return out
}

export function newAudioConversationId(): string {
  return `conv_${Date.now().toString(36)}_${bytesToHex(randomBytes(8))}`
}

export function newAudioRequestId(): string {
  return `req_${Date.now().toString(36)}_${bytesToHex(randomBytes(8))}`
}

export function newAudioGrantId(): string {
  return `grant_${Date.now().toString(36)}_${bytesToHex(randomBytes(8))}`
}

export function normalizeSpeakingPasswordConfig(input: unknown): SpeakingPasswordConfig {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid speaking password configuration')
  if (rec.v !== 1) throw new ProtocolError('Unsupported speaking password configuration version')
  if (typeof rec.salt !== 'string' || !rec.salt || rec.salt.length > 96) throw new ProtocolError('Invalid speaking password salt')
  try {
    const salt = b64ToBytes(rec.salt)
    if (salt.length < 16 || salt.length > 64) throw new Error('small salt')
  } catch {
    throw new ProtocolError('Invalid speaking password salt')
  }
  const iterations = typeof rec.iterations === 'number' ? rec.iterations : NaN
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 2_000_000) {
    throw new ProtocolError('Invalid speaking password KDF iterations')
  }
  const publicKey = typeof rec.publicKey === 'string' ? rec.publicKey.toLowerCase() : ''
  if (!/^0[23][0-9a-f]{64}$/.test(publicKey)) throw new ProtocolError('Invalid speaking password public key')
  try {
    secp256k1.Point.fromHex(publicKey)
  } catch {
    throw new ProtocolError('Invalid speaking password public key')
  }
  return { v: 1, salt: rec.salt, iterations, publicKey }
}

function scalarFromSeed(seed: Uint8Array): Uint8Array {
  const value = (BigInt(`0x${bytesToHex(seed)}`) % (SECP256K1_ORDER - 1n)) + 1n
  return hexToBytes(value.toString(16).padStart(64, '0'))
}

async function deriveSpeakingPrivateKeyRaw(password: string, salt: string, iterations: number): Promise<Uint8Array> {
  if (!password) throw new Error('Enter the speaking password')
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('WebCrypto is unavailable — speaking passwords require HTTPS or localhost')
  const material = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: b64ToBytes(salt) as BufferSource, iterations, hash: 'SHA-256' },
    material,
    256,
  )
  const seed = sha256(new Uint8Array(bits))
  return scalarFromSeed(seed)
}

async function deriveSpeakingPrivateKey(password: string, configInput: SpeakingPasswordConfig): Promise<Uint8Array> {
  const config = normalizeSpeakingPasswordConfig(configInput)
  return deriveSpeakingPrivateKeyRaw(password, config.salt, config.iterations)
}

/** Create a password verifier config using a fresh random salt. Never returns the password. */
export async function createSpeakingPasswordConfig(
  password: string,
  iterations = AUDIO_PBKDF2_ITERATIONS,
): Promise<SpeakingPasswordConfig> {
  if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
    throw new Error('Speaking password must be at least 8 characters (and at most 128)')
  }
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 2_000_000) {
    throw new Error('Speaking password KDF iterations must be between 10,000 and 2,000,000')
  }
  const salt = randomBytes(16)
  const saltB64 = bytesToB64(salt)
  const priv = await deriveSpeakingPrivateKeyRaw(password, saltB64, iterations)
  return {
    v: 1,
    salt: saltB64,
    iterations,
    publicKey: bytesToHex(secp256k1.getPublicKey(priv, true)),
  }
}

export function speakingProofMessage(input: {
  conversationId: string
  requestId: string
  requesterPubkey: string
  issuedAt: number
}): string {
  return `${PROOF_DOMAIN}|${input.conversationId}|${input.requestId}|${input.requesterPubkey.toLowerCase()}|${Math.floor(input.issuedAt)}`
}

/** Locally verify a password against the published config (wrong password rejected before publishing). */
export async function verifySpeakingPassword(password: string, configInput: SpeakingPasswordConfig): Promise<boolean> {
  try {
    const config = normalizeSpeakingPasswordConfig(configInput)
    const priv = await deriveSpeakingPrivateKey(password, config)
    return bytesToHex(secp256k1.getPublicKey(priv, true)) === config.publicKey
  } catch {
    return false
  }
}

/** Sign a canonical request proof with the password-derived key. Password is never returned or stored. */
export async function signSpeakingProof(
  password: string,
  configInput: SpeakingPasswordConfig,
  message: string,
): Promise<string> {
  const config = normalizeSpeakingPasswordConfig(configInput)
  const priv = await deriveSpeakingPrivateKey(password, config)
  const pubkey = bytesToHex(secp256k1.getPublicKey(priv, true))
  if (pubkey !== config.publicKey) throw new Error('Wrong speaking password')
  const digest = sha256(new TextEncoder().encode(message))
  return bytesToHex(secp256k1.sign(digest, priv))
}

/** Verify a request proof using only public information from the room metadata. */
export function verifySpeakingProof(configInput: SpeakingPasswordConfig, message: string, proofHex: string): boolean {
  try {
    const config = normalizeSpeakingPasswordConfig(configInput)
    if (typeof proofHex !== 'string' || !/^[0-9a-f]{128}$/i.test(proofHex)) return false
    const digest = sha256(new TextEncoder().encode(message))
    return secp256k1.verify(hexToBytes(proofHex), digest, hexToBytes(config.publicKey))
  } catch {
    return false
  }
}

export function normalizeAudioRoomMetadata(input: unknown): AudioRoomMetadata {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid audio room metadata')
  if (rec.v !== 1 || rec.type !== 'audio-room') throw new ProtocolError('Not a v1 audio-room payload')
  const conversationId = typeof rec.conversationId === 'string' && ID_RE.test(rec.conversationId) ? rec.conversationId : null
  if (!conversationId) throw new ProtocolError('Invalid audio conversation id')
  const postEventId = hex64(rec.postEventId)
  const postAuthorPubkey = hex64(rec.postAuthorPubkey)
  const hostPubkey = hex64(rec.hostPubkey)
  const policy = normalizePolicy(rec.policy)
  const recordingPolicy = normalizeRecordingPolicy(rec.recordingPolicy)
  let password: SpeakingPasswordConfig | undefined
  if (policyUsesPassword(policy)) {
    if (!rec.password) throw new ProtocolError('Password policy requires a password verifier config')
    password = normalizeSpeakingPasswordConfig(rec.password)
  }
  const authVersion = typeof rec.authVersion === 'number' && Number.isInteger(rec.authVersion) && rec.authVersion >= 1 ? rec.authVersion : 1
  const moderators: string[] = []
  if (Array.isArray(rec.moderators)) {
    for (const raw of rec.moderators.slice(0, AUDIO_MAX_MODERATORS)) {
      if (typeof raw !== 'string' || !HEX64_RE.test(raw.toLowerCase())) continue
      const pk = raw.toLowerCase()
      if (pk !== hostPubkey && !moderators.includes(pk)) moderators.push(pk)
    }
  }
  let donationAddress: string | undefined
  let donationNetwork: EscrowNetwork | undefined
  if (typeof rec.donationAddress === 'string' && (rec.donationNetwork === 'mainnet' || rec.donationNetwork === 'testnet')) {
    const address = rec.donationAddress.trim()
    if (isValidBitcoinAddress(address, rec.donationNetwork)) {
      donationAddress = address
      donationNetwork = rec.donationNetwork
    } else {
      throw new ProtocolError('Invalid audio room donation address')
    }
  }
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) && rec.createdAt > 0 ? Math.floor(rec.createdAt) : Date.now()
  const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt >= createdAt ? Math.floor(rec.updatedAt) : createdAt
  const expiresAt = typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt) && rec.expiresAt > createdAt ? Math.floor(rec.expiresAt) : null
  return {
    v: 1,
    type: 'audio-room',
    conversationId,
    postEventId,
    postAuthorPubkey,
    hostPubkey,
    hostName: cleanText(rec.hostName, 60) || 'Pub Host',
    title: cleanText(rec.title, AUDIO_MAX_TITLE) || 'Post audio conversation',
    policy,
    ...(password ? { password } : {}),
    recordingPolicy,
    authVersion,
    moderators,
    ...(donationAddress && donationNetwork ? { donationAddress, donationNetwork } : {}),
    live: rec.live !== false,
    createdAt,
    updatedAt,
    expiresAt,
  }
}

export function buildAudioRoomTemplate(
  input: Omit<AudioRoomMetadata, 'v' | 'type'>,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const metadata = normalizeAudioRoomMetadata({ v: 1, type: 'audio-room', ...input })
  return {
    kind: KINDS.AUDIO_ROOM,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', metadata.conversationId],
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', AUDIO_MARKERS.ROOM],
      ['e', metadata.postEventId],
      ['p', metadata.postAuthorPubkey],
      ['p', metadata.hostPubkey],
      ['status', metadata.live ? 'live' : 'ended'],
      ...(metadata.expiresAt ? [['expiration', String(Math.floor(metadata.expiresAt / 1000))]] : []),
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(metadata),
  }
}

export function parseAudioRoomEvent(event: Event): AudioRoomMetadata | null {
  if (event.kind !== KINDS.AUDIO_ROOM) return null
  if (!event.tags.some((t) => t[0] === 't' && t[1] === AUDIO_MARKERS.ROOM)) return null
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (!d) return null
  try {
    const metadata = normalizeAudioRoomMetadata(JSON.parse(event.content))
    if (metadata.conversationId !== d) return null
    if (metadata.hostPubkey !== event.pubkey.toLowerCase()) return null
    const eTag = tagValues(event, 'e')[0]?.toLowerCase()
    if (eTag && eTag !== metadata.postEventId) return null
    const status = event.tags.find((t) => t[0] === 'status')?.[1]
    if (status === 'ended') metadata.live = false
    return metadata
  } catch {
    return null
  }
}

export function normalizeAudioControlPayload(input: unknown): AudioControlPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid audio control payload')
  if (rec.v !== 1 || rec.type !== 'audio-control') throw new ProtocolError('Not a v1 audio-control payload')
  const action = rec.action
  if (typeof action !== 'string' || !['speak-request', 'speak-cancel', 'speak-grant', 'speak-reject', 'speak-revoke', 'moderator-add', 'moderator-remove', 'participant-remove', 'recording-start', 'recording-stop'].includes(action)) {
    throw new ProtocolError('Unsupported audio control action')
  }
  const conversationId = typeof rec.conversationId === 'string' && ID_RE.test(rec.conversationId) ? rec.conversationId : null
  if (!conversationId) throw new ProtocolError('Invalid control conversation id')
  const actorPubkey = hex64(rec.actorPubkey)
  const targetPubkey = optionalHex64(rec.targetPubkey, 'control target pubkey')
  const requestId = typeof rec.requestId === 'string' && rec.requestId ? (ID_RE.test(rec.requestId) ? rec.requestId : null) : undefined
  if (rec.requestId !== undefined && rec.requestId !== '' && !requestId) throw new ProtocolError('Invalid speak request id')
  const grantId = typeof rec.grantId === 'string' && rec.grantId ? (ID_RE.test(rec.grantId) ? rec.grantId : null) : undefined
  if (rec.grantId !== undefined && rec.grantId !== '' && !grantId) throw new ProtocolError('Invalid speaker grant id')
  const recordingId = typeof rec.recordingId === 'string' && rec.recordingId ? (ID_RE.test(rec.recordingId) ? rec.recordingId : null) : undefined
  if (rec.recordingId !== undefined && rec.recordingId !== '' && !recordingId) throw new ProtocolError('Invalid audio recording id')
  const proof = typeof rec.proof === 'string' && /^[0-9a-f]{128}$/i.test(rec.proof) ? rec.proof.toLowerCase() : undefined
  if (rec.proof !== undefined && rec.proof !== '' && !proof) throw new ProtocolError('Invalid speaking proof')
  const issuedAt = typeof rec.issuedAt === 'number' && Number.isFinite(rec.issuedAt) && rec.issuedAt > 0 ? Math.floor(rec.issuedAt) : 0
  if (!issuedAt) throw new ProtocolError('Invalid control timestamp')
  const authVersion = typeof rec.authVersion === 'number' && Number.isInteger(rec.authVersion) && rec.authVersion >= 1 ? rec.authVersion : 0
  if (!authVersion) throw new ProtocolError('Invalid control auth version')
  const reason = cleanText(rec.reason, 240)
  const p: AudioControlPayload = {
    v: 1,
    type: 'audio-control',
    action: action as AudioControlAction,
    conversationId,
    actorPubkey,
    ...(targetPubkey ? { targetPubkey } : {}),
    ...(requestId ? { requestId } : {}),
    ...(grantId ? { grantId } : {}),
    ...(recordingId ? { recordingId } : {}),
    ...(proof ? { proof } : {}),
    ...(reason ? { reason } : {}),
    issuedAt,
    authVersion,
  }
  if (p.action === 'speak-request') {
    if (!p.requestId) throw new ProtocolError('Speak request is missing request id')
    if (!p.targetPubkey) p.targetPubkey = actorPubkey
    if (p.targetPubkey !== actorPubkey) throw new ProtocolError('Speak request target must equal its author')
  } else if (p.action === 'speak-cancel') {
    if (!p.requestId) throw new ProtocolError('Speak cancel is missing request id')
  } else if (p.action === 'speak-grant') {
    if (!p.requestId || !p.grantId || !p.targetPubkey) throw new ProtocolError('Speak grant is missing target/request/grant id')
  } else if (p.action === 'speak-reject') {
    if (!p.requestId || !p.targetPubkey) throw new ProtocolError('Speak rejection is missing target/request id')
  } else if (p.action === 'speak-revoke') {
    if (!p.targetPubkey) throw new ProtocolError('Speak revocation is missing target public key')
  } else if (p.action === 'moderator-add' || p.action === 'moderator-remove' || p.action === 'participant-remove') {
    if (!p.targetPubkey) throw new ProtocolError('Moderation action is missing target public key')
  } else if (p.action === 'recording-start') {
    if (!p.recordingId) throw new ProtocolError('Recording start is missing recording id')
  } else if (p.action === 'recording-stop') {
    if (!p.recordingId) throw new ProtocolError('Recording stop is missing recording id')
  }
  return p
}

export function buildAudioControlTemplate(
  input: Omit<AudioControlPayload, 'v' | 'type'>,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const payload = normalizeAudioControlPayload({ v: 1, type: 'audio-control', ...input })
  const target = payload.targetPubkey ?? payload.actorPubkey
  return {
    kind: KINDS.AUDIO_CONTROL,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', AUDIO_MARKERS.CONTROL],
      ['conv', payload.conversationId],
      ['p', target],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(payload),
  }
}

export function parseAudioControlEvent(event: Event): AudioControlEventRecord | null {
  if (event.kind !== KINDS.AUDIO_CONTROL) return null
  if (!event.tags.some((t) => t[0] === 't' && t[1] === AUDIO_MARKERS.CONTROL)) return null
  const convTag = event.tags.find((t) => t[0] === 'conv')?.[1]
  if (!convTag) return null
  try {
    const payload = normalizeAudioControlPayload(JSON.parse(event.content))
    if (payload.conversationId !== convTag) return null
    if (payload.actorPubkey !== event.pubkey.toLowerCase()) return null
    return { eventId: event.id, eventCreatedAt: event.created_at * 1000, payload }
  } catch {
    return null
  }
}

export function normalizeAudioPresencePayload(input: unknown): AudioPresencePayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid audio presence payload')
  if (rec.v !== 1 || rec.type !== 'audio-presence') throw new ProtocolError('Not a v1 audio-presence payload')
  const conversationId = typeof rec.conversationId === 'string' && ID_RE.test(rec.conversationId) ? rec.conversationId : null
  if (!conversationId) throw new ProtocolError('Invalid presence conversation id')
  const pubkey = hex64(rec.pubkey)
  const seq = typeof rec.seq === 'number' && Number.isInteger(rec.seq) && rec.seq >= 0 ? rec.seq : 0
  const ts = typeof rec.ts === 'number' && Number.isFinite(rec.ts) && rec.ts > 0 ? Math.floor(rec.ts) : Date.now()
  const maxChildren = typeof rec.maxChildren === 'number' && Number.isFinite(rec.maxChildren) ? Math.max(0, Math.min(12, Math.floor(rec.maxChildren))) : 4
  const load = typeof rec.load === 'number' && Number.isFinite(rec.load) ? Math.max(0, Math.min(32, rec.load)) : 0
  const health = typeof rec.health === 'number' && Number.isFinite(rec.health) ? Math.max(0, Math.min(1, rec.health)) : 1
  const parentId = rec.parentId === null || rec.parentId === undefined ? null : hex64(rec.parentId)
  const depth = typeof rec.depth === 'number' && Number.isFinite(rec.depth) ? Math.max(0, Math.min(32, Math.floor(rec.depth))) : 0
  return {
    v: 1,
    type: 'audio-presence',
    conversationId,
    pubkey,
    name: cleanText(rec.name, 60) || 'Listener',
    online: rec.online !== false,
    ts,
    seq,
    maxChildren,
    load,
    health,
    parentId,
    depth,
    micEnabled: rec.micEnabled === true,
    transmitting: rec.transmitting === true,
    cameraEnabled: rec.cameraEnabled === true,
    screenSharing: rec.screenSharing === true,
  }
}

export function buildAudioPresenceTemplate(
  input: Omit<AudioPresencePayload, 'v' | 'type'>,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const payload = normalizeAudioPresencePayload({ v: 1, type: 'audio-presence', ...input })
  return {
    kind: KINDS.AUDIO_PRESENCE,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', AUDIO_MARKERS.PRESENCE],
      ['conv', payload.conversationId],
      ['p', payload.pubkey],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(payload),
  }
}

export function parseAudioPresenceEvent(event: Event): AudioPresencePayload | null {
  if (event.kind !== KINDS.AUDIO_PRESENCE) return null
  if (!event.tags.some((t) => t[0] === 't' && t[1] === AUDIO_MARKERS.PRESENCE)) return null
  const convTag = event.tags.find((t) => t[0] === 'conv')?.[1]
  if (!convTag) return null
  try {
    const payload = normalizeAudioPresencePayload(JSON.parse(event.content))
    if (payload.conversationId !== convTag) return null
    if (payload.pubkey !== event.pubkey.toLowerCase()) return null
    payload.ts = event.created_at * 1000
    return payload
  } catch {
    return null
  }
}

export function normalizeAudioSignalPayload(input: unknown): AudioSignalPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid audio signal')
  if (rec.v !== 1 || rec.type !== 'audio-signal') throw new ProtocolError('Not a v1 audio-signal')
  const conversationId = typeof rec.conversationId === 'string' && ID_RE.test(rec.conversationId) ? rec.conversationId : null
  if (!conversationId) throw new ProtocolError('Invalid audio signal conversation id')
  const kind = rec.kind
  if (kind !== 'offer' && kind !== 'answer' && kind !== 'key-request' && kind !== 'key-offer') {
    throw new ProtocolError('Unsupported audio signal kind')
  }
  const senderPubkey = hex64(rec.senderPubkey)
  const recipientPubkey = hex64(rec.recipientPubkey)
  const nonce = typeof rec.nonce === 'string' && ID_RE.test(rec.nonce) ? rec.nonce : null
  if (!nonce) throw new ProtocolError('Invalid audio signal nonce')
  const at = typeof rec.at === 'number' && Number.isFinite(rec.at) && rec.at > 0 ? Math.floor(rec.at) : 0
  if (!at) throw new ProtocolError('Invalid audio signal timestamp')
  let sdp: AudioSignalPayload['sdp']
  if (kind === 'offer' || kind === 'answer') {
    const raw = asRecord(rec.sdp)
    if (!raw || raw.type !== kind || typeof raw.sdp !== 'string' || !/^v=0\r?\n/.test(raw.sdp) || raw.sdp.length > 120_000) {
      throw new ProtocolError('Invalid audio signal SDP')
    }
    sdp = { type: kind, sdp: raw.sdp }
  }
  let mediaKey: string | undefined
  if (kind === 'key-offer') {
    if (typeof rec.mediaKey !== 'string' || !HEX64_RE.test(rec.mediaKey.toLowerCase())) {
      throw new ProtocolError('Invalid audio media key')
    }
    mediaKey = rec.mediaKey.toLowerCase()
  }
  return {
    v: 1,
    type: 'audio-signal',
    conversationId,
    kind,
    senderPubkey,
    recipientPubkey,
    ...(sdp ? { sdp } : {}),
    ...(mediaKey ? { mediaKey } : {}),
    at,
    nonce,
  }
}

export function buildAudioSignalTemplate(
  ciphertext: string,
  opts: { recipient: string; hashtag: string; conversationId: string; createdAt?: number },
): EventTemplate {
  if (!HEX64_RE.test(opts.recipient.toLowerCase())) throw new ProtocolError('Invalid audio signal recipient')
  if (!ciphertext) throw new ProtocolError('Audio signal ciphertext is empty')
  return {
    kind: KINDS.SIGNAL,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', AUDIO_MARKERS.SIGNAL],
      ['conv', opts.conversationId],
      ['p', opts.recipient.toLowerCase()],
      ['client', CLIENT_TAG],
    ],
    content: ciphertext,
  }
}

export function parseAudioSignalEvent(event: Event): { recipient: string; ciphertext: string } | null {
  if (event.kind !== KINDS.SIGNAL) return null
  if (!event.tags.some((t) => t[0] === 't' && t[1] === AUDIO_MARKERS.SIGNAL)) return null
  const recipient = event.tags.find((t) => t[0] === 'p')?.[1]?.toLowerCase()
  if (!recipient || !HEX64_RE.test(recipient) || !event.content) return null
  return { recipient, ciphertext: event.content }
}

export function createAudioControlState(meta: AudioRoomMetadata): AudioControlState {
  return {
    requests: {},
    grants: {},
    moderators: [...meta.moderators],
    removed: {},
    recording: null,
    seenEventIds: {},
    version: 0,
  }
}

function isModerator(state: AudioControlState, meta: AudioRoomMetadata, pubkey: string): boolean {
  const pk = pubkey.toLowerCase()
  return pk === meta.hostPubkey || state.moderators.includes(pk)
}

function safeProofMessage(request: AudioSpeakRequest, conversationId: string): string {
  return speakingProofMessage({
    conversationId,
    requestId: request.requestId,
    requesterPubkey: request.requesterPubkey,
    issuedAt: request.requestedAt,
  })
}

export function requestProofIsValid(request: AudioSpeakRequest, meta: AudioRoomMetadata): boolean {
  if (!policyUsesPassword(meta.policy)) return true
  if (!meta.password || !request.proof) return false
  return verifySpeakingProof(meta.password, safeProofMessage(request, meta.conversationId), request.proof)
}

function revokeGrantsFor(
  state: AudioControlState,
  target: string,
  actor: string,
  at: number,
  reason: string,
): boolean {
  let changed = false
  for (const grant of Object.values(state.grants)) {
    if (grant.pubkey === target && !grant.revokedAt) {
      grant.revokedAt = at
      grant.revokedBy = actor
      grant.reason = reason
      changed = true
    }
  }
  for (const request of Object.values(state.requests)) {
    if (request.requesterPubkey !== target) continue
    if (request.status === 'approved' || request.status === 'pending') {
      request.status = request.status === 'pending' ? 'cancelled' : 'revoked'
      request.decidedAt = at
      request.decidedBy = actor
      request.reason = reason
      changed = true
    }
  }
  return changed
}

/** Apply a signed control event; returns false when it is invalid, replayed or unauthorized. */
export function applyAudioControlEvent(
  state: AudioControlState,
  input: AudioControlEventRecord,
  meta: AudioRoomMetadata,
): boolean {
  const { eventId, payload } = input
  if (state.seenEventIds[eventId]) return false
  if (payload.conversationId !== meta.conversationId) return false
  if (payload.authVersion !== meta.authVersion) return false
  const actor = payload.actorPubkey.toLowerCase()
  const ownRecordingStop =
    payload.action === 'recording-stop' &&
    !!state.recording &&
    state.recording.stoppedAt === null &&
    state.recording.recorderPubkey === actor
  if (
    meta.hostPubkey !== actor &&
    !isModerator(state, meta, actor) &&
    payload.action !== 'speak-request' &&
    payload.action !== 'speak-cancel' &&
    !ownRecordingStop
  ) {
    return false
  }
  state.seenEventIds[eventId] = true
  const target = payload.targetPubkey?.toLowerCase() ?? ''
  const at = payload.issuedAt
  const reason = payload.reason ?? ''

  switch (payload.action) {
    case 'speak-request': {
      if (!payload.requestId) return false
      if (state.removed[actor] !== undefined) return false
      if (actor === meta.hostPubkey || state.moderators.includes(actor)) return false
      const existing = state.requests[payload.requestId]
      if (existing) return false
      if (Object.values(state.requests).some((r) => r.requesterPubkey === actor && r.status === 'pending')) return false
      if (Object.values(state.grants).some((g) => g.pubkey === actor && !g.revokedAt && g.authVersion === meta.authVersion)) return false
      state.requests[payload.requestId] = {
        requestId: payload.requestId,
        requesterPubkey: actor,
        proof: payload.proof ?? null,
        requestedAt: at,
        status: 'pending',
        authVersion: meta.authVersion,
        decidedAt: null,
        decidedBy: null,
        grantId: null,
        reason: '',
      }
      state.version++
      return true
    }
    case 'speak-cancel': {
      if (!payload.requestId) return false
      const req = state.requests[payload.requestId]
      if (!req || req.requesterPubkey !== actor || req.status !== 'pending') return false
      req.status = 'cancelled'
      req.decidedAt = at
      req.decidedBy = actor
      state.version++
      return true
    }
    case 'speak-grant': {
      if (!isModerator(state, meta, actor)) return false
      if (!payload.requestId || !payload.grantId || !target) return false
      if (state.removed[target] !== undefined) return false
      const req = state.requests[payload.requestId]
      if (!req || req.requesterPubkey !== target || req.status !== 'pending') return false
      if (req.authVersion !== meta.authVersion) return false
      if (policyUsesPassword(meta.policy) && !requestProofIsValid(req, meta)) return false
      if (state.grants[payload.grantId]) return false
      req.status = 'approved'
      req.decidedAt = at
      req.decidedBy = actor
      req.grantId = payload.grantId
      state.grants[payload.grantId] = {
        grantId: payload.grantId,
        pubkey: target,
        issuedBy: actor,
        issuedAt: at,
        authVersion: meta.authVersion,
        revokedAt: null,
        revokedBy: null,
        reason: '',
      }
      state.version++
      return true
    }
    case 'speak-reject': {
      if (!isModerator(state, meta, actor)) return false
      if (!payload.requestId || !target) return false
      const req = state.requests[payload.requestId]
      if (!req || req.requesterPubkey !== target || req.status !== 'pending') return false
      req.status = 'rejected'
      req.decidedAt = at
      req.decidedBy = actor
      req.reason = reason
      state.version++
      return true
    }
    case 'speak-revoke': {
      if (!isModerator(state, meta, actor)) return false
      if (!target || target === meta.hostPubkey) return false
      const changed = revokeGrantsFor(state, target, actor, at, reason || 'Speaking permission revoked')
      if (changed) state.version++
      return changed
    }
    case 'moderator-add': {
      if (actor !== meta.hostPubkey) return false
      if (!target || target === meta.hostPubkey) return false
      if (!state.moderators.includes(target)) {
        state.moderators.push(target)
        state.version++
      }
      return true
    }
    case 'moderator-remove': {
      if (actor !== meta.hostPubkey) return false
      if (!target || target === meta.hostPubkey) return false
      const idx = state.moderators.indexOf(target)
      if (idx < 0) return false
      state.moderators.splice(idx, 1)
      revokeGrantsFor(state, target, actor, at, 'Moderator role removed')
      state.version++
      return true
    }
    case 'participant-remove': {
      if (!isModerator(state, meta, actor)) return false
      if (!target || target === meta.hostPubkey || target === actor) return false
      state.removed[target] = Math.max(state.removed[target] ?? 0, at)
      revokeGrantsFor(state, target, actor, at, reason || 'Removed from audio conversation')
      state.version++
      return true
    }
    case 'recording-start': {
      if (!payload.recordingId) return false
      if (!canRecordAudioRoom(meta, state, actor)) return false
      if (state.recording) {
        // Only one active recording per conversation; allow a new one after an explicit stop
        // and reject replayed/older start events.
        if (state.recording.stoppedAt === null) return false
        if (at <= state.recording.updatedAt) return false
      }
      state.recording = {
        recordingId: payload.recordingId,
        recorderPubkey: actor,
        startedAt: at,
        stoppedAt: null,
        stoppedBy: null,
        reason: '',
        updatedAt: at,
      }
      state.version++
      return true
    }
    case 'recording-stop': {
      if (!payload.recordingId) return false
      const rec = state.recording
      if (!rec || rec.stoppedAt !== null || rec.recordingId !== payload.recordingId) return false
      if (actor !== rec.recorderPubkey && !isModerator(state, meta, actor)) return false
      if (at < rec.startedAt) return false
      rec.stoppedAt = at
      rec.stoppedBy = actor
      rec.reason = reason
      rec.updatedAt = at
      state.version++
      return true
    }
    default:
      return false
  }
}

export function isParticipantRemoved(state: AudioControlState, pubkey: string): boolean {
  return state.removed[pubkey.toLowerCase()] !== undefined
}

/** Whether a participant is allowed to start a local recording under the room policy. */
export function canRecordAudioRoom(
  meta: AudioRoomMetadata,
  state: AudioControlState,
  pubkey: string,
): boolean {
  const pk = pubkey.toLowerCase()
  if (isParticipantRemoved(state, pk)) return false
  if (meta.recordingPolicy === 'disabled') return false
  if (pk === meta.hostPubkey) return true
  if (meta.recordingPolicy === 'host-only') return false
  return state.moderators.includes(pk)
}

export function activeAudioRecording(state: AudioControlState): AudioRecordingState | null {
  return state.recording && state.recording.stoppedAt === null ? state.recording : null
}

export function activeGrantFor(
  state: AudioControlState,
  meta: AudioRoomMetadata,
  pubkey: string,
  now = Date.now(),
): AudioSpeakerGrant | null {
  const pk = pubkey.toLowerCase()
  let latest: AudioSpeakerGrant | null = null
  for (const grant of Object.values(state.grants)) {
    if (grant.pubkey !== pk) continue
    if (grant.revokedAt) continue
    if (grant.authVersion !== meta.authVersion) continue
    if (grant.issuedAt > now + 5 * 60 * 1000) continue
    if (!latest || grant.issuedAt > latest.issuedAt) latest = grant
  }
  return latest
}

export function canTransmitAudio(
  state: AudioControlState,
  meta: AudioRoomMetadata,
  pubkey: string,
  now = Date.now(),
): boolean {
  const pk = pubkey.toLowerCase()
  if (isParticipantRemoved(state, pk)) return false
  if (pk === meta.hostPubkey || state.moderators.includes(pk)) return true
  return !!activeGrantFor(state, meta, pk, now)
}

export function roleForAudioPubkey(
  state: AudioControlState,
  meta: AudioRoomMetadata,
  pubkey: string,
  now = Date.now(),
): AudioRole {
  const pk = pubkey.toLowerCase()
  if (pk === meta.hostPubkey) return 'creator'
  if (state.moderators.includes(pk)) return 'moderator'
  if (canTransmitAudio(state, meta, pk, now)) return 'speaker'
  return 'listener'
}

export function requestStatusForPubkey(
  state: AudioControlState,
  pubkey: string,
): AudioSpeakRequest | null {
  const pk = pubkey.toLowerCase()
  const list = Object.values(state.requests)
    .filter((req) => req.requesterPubkey === pk)
    .sort((a, b) => b.requestedAt - a.requestedAt || b.requestId.localeCompare(a.requestId))
  return list[0] ?? null
}

export function pendingRequestsFor(
  state: AudioControlState,
  meta: AudioRoomMetadata,
): AudioSpeakRequest[] {
  return Object.values(state.requests)
    .filter((req) => req.status === 'pending' && req.authVersion === meta.authVersion)
    .sort((a, b) => a.requestedAt - b.requestedAt)
}

export function policyRequiresPassword(policy: SpeakingPolicy): boolean {
  return policyUsesPassword(policy)
}

export function policyRequiresModerator(policy: SpeakingPolicy): boolean {
  return policyNeedsModeratorApproval(policy)
}

export function isAudioPolicyAutoGrant(policy: SpeakingPolicy): boolean {
  return policy === 'open' || policy === 'password'
}
