/**
 * Privacy-first Dating Love matching using pairwise DH tags + RFC 9497 OPRF.
 *
 * Unilateral Loves are never sent to their target. Each active outgoing Love is
 * represented locally as a symmetric pair tag:
 *
 *   pairTag(A,B) = HMAC-SHA256(NIP-44 conversationKey(A,B),
 *                             "nostr-pub/dating/love-pair-v2|<sorted A|B>")
 *
 * Only Alice (with a) or Bob (with b) can compute pairTag(A,B); neither can
 * compute tags for other people's pairs. A match exists only if both sides
 * independently hold pairTag(A,B).
 *
 * Matching uses the audited RFC 9497 ristretto255-SHA512 OPRF implementation
 * from @noble/curves (no custom primitives). Alice sends an anonymous NIP-59
 * gift-wrapped OPRF query for pairTag(A,B) to Bob; Bob returns one OPRF
 * evaluation plus a fixed-size, padded, shuffled list of OPRF tokens for all
 * his active Loves. Alice can test ONLY her own pair tag against that list:
 *
 * - Bob learns nothing about Alice's input, identity, or whether she matched.
 * - Alice learns only whether Bob's active Love set contains her own pair tag.
 * - Bob's token list is padded to DATING_PSI_BUCKET_SIZE so his Love count is
 *   not disclosed; non-matching tokens are pseudorandom and unusable for
 *   probing third-party pairs (computing pairTag(B,C) requires b or c).
 * - A match becomes active only after Alice sends an authenticated match
 *   confirmation containing the OPRF token, Bob verifies it against his own
 *   active Love, and Bob returns an authenticated match acknowledgment.
 *
 * See docs/DATING.md for the threat model, malicious-client limitations and
 * metadata leakage analysis.
 */
import { ristretto255_oprf } from '@noble/curves/ed25519.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { ProtocolError, verifySignedEvent } from './protocol'
import type { Event } from 'nostr-tools'
import { b64ToBytes, bytesToB64, bytesToHex, hexToBytes } from './crypto'

export const DATING_PSI_PROTOCOL = 'nostr-pub/dating-psi-v2'
export const DATING_PSI_VERSION = 1 as const
export const DATING_PSI_BUCKET_SIZE = 128
export const DATING_PSI_TOKEN_BYTES = 64
export const DATING_PSI_MAX_LOVES = DATING_PSI_BUCKET_SIZE
export const DATING_PSI_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const DATING_PSI_MIN_INTERVAL_MS = 0
export const DATING_PSI_RATE_LIMIT_PER_MINUTE = 24
export const DATING_PSI_MAX_PENDING = 128
export const DATING_PSI_RUMOR_KIND = 4

const HEX64_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{3,96}$/
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  crypto.getRandomValues(out)
  return out
}

function randomIndex(max: number): number {
  if (max <= 1) return 0
  const limit = Math.floor(0x1_0000_0000 / max) * max
  const buf = new Uint8Array(4)
  for (let i = 0; i < 16; i++) {
    crypto.getRandomValues(buf)
    const value = ((buf[0] << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3]) >>> 0
    if (value < limit) return value % max
  }
  return 0
}

function decodeBase64Exact(value: unknown, expectedBytes: number): Uint8Array | null {
  if (typeof value !== 'string' || value.length > 512 || !BASE64_RE.test(value)) return null
  try {
    const bytes = b64ToBytes(value)
    return bytes.length === expectedBytes ? bytes : null
  } catch {
    return null
  }
}

function requireHex64(value: unknown, label: string): string {
  if (typeof value !== 'string' || !HEX64_RE.test(value.toLowerCase())) throw new ProtocolError(`Invalid ${label}`)
  return value.toLowerCase()
}

function requireId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !ID_RE.test(value)) throw new ProtocolError(`Invalid ${label}`)
  return value
}

function requireTimestamp(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 8_640_000_000_000_000) {
    throw new ProtocolError(`Invalid ${label}`)
  }
  return Math.floor(value)
}

/** Symmetric pair tag computable only by holders of A's or B's private key. */
export function deriveLovePairTag(conversationKey: Uint8Array, pubkeyA: string, pubkeyB: string): Uint8Array {
  if (!(conversationKey instanceof Uint8Array) || conversationKey.length !== 32) {
    throw new Error('Invalid NIP-44 conversation key for Love pair tag')
  }
  const a = pubkeyA.toLowerCase()
  const b = pubkeyB.toLowerCase()
  if (!HEX64_RE.test(a) || !HEX64_RE.test(b)) throw new Error('Invalid public key for Love pair tag')
  const [low, high] = a < b ? [a, b] : [b, a]
  return hmac(sha256, conversationKey, utf8(`nostr-pub/dating/love-pair-v2|${low}|${high}`))
}

/** Deterministically derive the per-identity RFC 9497 OPRF key pair from the Nostr secret key. */
export function deriveLoveOprfKeys(secretKeyHex: string): { secretKey: Uint8Array; publicKey: Uint8Array } {
  if (!HEX64_RE.test(secretKeyHex.toLowerCase())) throw new Error('Invalid local Nostr secret key for Dating matching')
  const seed = hmac(sha256, hexToBytes(secretKeyHex.toLowerCase()), utf8('nostr-pub/dating/oprf-key-seed-v2'))
  const keyInfo = utf8('nostr-pub/dating-oprf-v2')
  const keys = ristretto255_oprf.oprf.deriveKeyPair(seed, keyInfo)
  return { secretKey: keys.secretKey, publicKey: keys.publicKey }
}

export function blindLovePairTag(input: Uint8Array): { blind: Uint8Array; blinded: Uint8Array } {
  if (!(input instanceof Uint8Array) || input.length !== 32) throw new Error('Invalid Love pair tag')
  const res = ristretto255_oprf.oprf.blind(input)
  return { blind: res.blind, blinded: res.blinded }
}

export function blindEvaluateLoveToken(secretKey: Uint8Array, blinded: Uint8Array): Uint8Array {
  if (!(secretKey instanceof Uint8Array) || secretKey.length !== 32) throw new Error('Invalid OPRF secret key')
  if (!(blinded instanceof Uint8Array) || blinded.length !== 32) throw new ProtocolError('Invalid blinded Love query')
  return ristretto255_oprf.oprf.blindEvaluate(secretKey, blinded)
}

export function finalizeLoveToken(input: Uint8Array, blind: Uint8Array, evaluated: Uint8Array): Uint8Array {
  if (!(input instanceof Uint8Array) || input.length !== 32) throw new Error('Invalid Love pair tag')
  if (!(blind instanceof Uint8Array) || blind.length !== 32) throw new Error('Invalid Love query blind')
  if (!(evaluated instanceof Uint8Array) || evaluated.length !== 32) throw new ProtocolError('Invalid OPRF evaluation')
  return ristretto255_oprf.oprf.finalize(input, blind, evaluated)
}

export function evaluateLoveToken(secretKey: Uint8Array, input: Uint8Array): Uint8Array {
  if (!(secretKey instanceof Uint8Array) || secretKey.length !== 32) throw new Error('Invalid OPRF secret key')
  if (!(input instanceof Uint8Array) || input.length !== 32) throw new Error('Invalid Love pair tag')
  // Non-interactive evaluation using the standard RFC 9497 public API (blind → evaluate → finalize).
  const { blind, blinded } = blindLovePairTag(input)
  return finalizeLoveToken(input, blind, blindEvaluateLoveToken(secretKey, blinded))
}

/**
 * Build a fixed-size padded OPRF token bucket for a user's active Loves.
 * Real tokens are indistinguishable from random decoys in the random-oracle
 * model; entries are shuffled with CSPRNG randomness.
 */
export function buildLoveTokenBucket(secretKey: Uint8Array, pairTags: Uint8Array[]): string[] {
  if (!(secretKey instanceof Uint8Array) || secretKey.length !== 32) throw new Error('Invalid OPRF secret key')
  if (!Array.isArray(pairTags)) throw new Error('Invalid Love pair tags')
  const unique = new Map<string, Uint8Array>()
  for (const tag of pairTags) {
    if (!(tag instanceof Uint8Array) || tag.length !== 32) throw new Error('Invalid Love pair tag')
    unique.set(bytesToHex(tag), tag)
  }
  if (unique.size > DATING_PSI_BUCKET_SIZE) throw new Error('Too many active Loves for the private matching bucket')
  const tokens: Uint8Array[] = []
  for (const tag of unique.values()) tokens.push(evaluateLoveToken(secretKey, tag))
  while (tokens.length < DATING_PSI_BUCKET_SIZE) tokens.push(randomBytes(DATING_PSI_TOKEN_BYTES))
  for (let i = tokens.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1)
    const tmp = tokens[i]
    tokens[i] = tokens[j]
    tokens[j] = tmp
  }
  return tokens.map((token) => bytesToB64(token))
}

/** Constant-time membership test for the client's single OPRF token against a padded bucket. */
export function loveTokenInBucket(token: Uint8Array, bucket: string[]): boolean {
  if (!(token instanceof Uint8Array)) return false
  let found = 0
  for (const entry of bucket) {
    const candidate = decodeBase64Exact(entry, DATING_PSI_TOKEN_BYTES)
    if (!candidate) continue
    let diff = token.length ^ candidate.length
    const length = Math.max(token.length, candidate.length)
    for (let i = 0; i < length; i++) diff |= (token[i] ?? 0) ^ (candidate[i] ?? 0)
    if (diff === 0) found = 1
  }
  return found === 1
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  return diff === 0
}

export interface DatingPsiRequest {
  v: 1
  protocol: string
  type: 'dating-psi-request'
  sessionId: string
  blinded: string
  replyPubkey: string
  createdAt: number
}

export interface DatingPsiResponse {
  v: 1
  protocol: string
  type: 'dating-psi-response'
  sessionId: string
  requestHash: string
  evaluated: string
  tokens: string[]
  createdAt: number
}

export interface DatingPsiMatchConfirm {
  v: 1
  protocol: string
  type: 'dating-match-confirm'
  matchId: string
  sessionId: string
  token: string
  fromPubkey: string
  toPubkey: string
  createdAt: number
}

export interface DatingPsiMatchAck {
  v: 1
  protocol: string
  type: 'dating-match-ack'
  matchId: string
  sessionId: string
  fromPubkey: string
  toPubkey: string
  createdAt: number
}

function baseHeaders(rec: Record<string, unknown>, expectedType: string): void {
  if (rec.v !== 1 || rec.protocol !== DATING_PSI_PROTOCOL || rec.type !== expectedType) {
    throw new ProtocolError('Unsupported Dating private matching message')
  }
}

export function normalizeDatingPsiRequest(input: unknown): DatingPsiRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProtocolError('Invalid Love query')
  const rec = input as Record<string, unknown>
  baseHeaders(rec, 'dating-psi-request')
  const sessionId = requireId(rec.sessionId, 'Love query session')
  const blindedBytes = decodeBase64Exact(rec.blinded, 32)
  if (!blindedBytes) throw new ProtocolError('Invalid blinded Love query')
  const replyPubkey = requireHex64(rec.replyPubkey, 'reply public key')
  const createdAt = requireTimestamp(rec.createdAt, 'Love query timestamp')
  return {
    v: 1,
    protocol: DATING_PSI_PROTOCOL,
    type: 'dating-psi-request',
    sessionId,
    blinded: bytesToB64(blindedBytes),
    replyPubkey,
    createdAt,
  }
}

export function normalizeDatingPsiResponse(input: unknown): DatingPsiResponse {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProtocolError('Invalid Love response')
  const rec = input as Record<string, unknown>
  baseHeaders(rec, 'dating-psi-response')
  const sessionId = requireId(rec.sessionId, 'Love response session')
  if (typeof rec.requestHash !== 'string' || !HEX64_RE.test(rec.requestHash.toLowerCase())) {
    throw new ProtocolError('Invalid Love response request hash')
  }
  const evaluatedBytes = decodeBase64Exact(rec.evaluated, 32)
  if (!evaluatedBytes) throw new ProtocolError('Invalid Love response evaluation')
  if (!Array.isArray(rec.tokens) || rec.tokens.length !== DATING_PSI_BUCKET_SIZE) {
    throw new ProtocolError('Invalid Love response bucket size')
  }
  const tokens: string[] = []
  for (const raw of rec.tokens) {
    const token = decodeBase64Exact(raw, DATING_PSI_TOKEN_BYTES)
    if (!token) throw new ProtocolError('Invalid Love response token')
    tokens.push(bytesToB64(token))
  }
  const createdAt = requireTimestamp(rec.createdAt, 'Love response timestamp')
  return {
    v: 1,
    protocol: DATING_PSI_PROTOCOL,
    type: 'dating-psi-response',
    sessionId,
    requestHash: rec.requestHash.toLowerCase(),
    evaluated: bytesToB64(evaluatedBytes),
    tokens,
    createdAt,
  }
}

export function normalizeDatingPsiMatchConfirm(input: unknown): DatingPsiMatchConfirm {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProtocolError('Invalid match confirmation')
  const rec = input as Record<string, unknown>
  baseHeaders(rec, 'dating-match-confirm')
  const matchId = requireId(rec.matchId, 'match id')
  const sessionId = requireId(rec.sessionId, 'match session')
  const tokenBytes = decodeBase64Exact(rec.token, DATING_PSI_TOKEN_BYTES)
  if (!tokenBytes) throw new ProtocolError('Invalid match confirmation token')
  const fromPubkey = requireHex64(rec.fromPubkey, 'match sender')
  const toPubkey = requireHex64(rec.toPubkey, 'match recipient')
  const createdAt = requireTimestamp(rec.createdAt, 'match confirmation timestamp')
  return {
    v: 1,
    protocol: DATING_PSI_PROTOCOL,
    type: 'dating-match-confirm',
    matchId,
    sessionId,
    token: bytesToB64(tokenBytes),
    fromPubkey,
    toPubkey,
    createdAt,
  }
}

export function normalizeDatingPsiMatchAck(input: unknown): DatingPsiMatchAck {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProtocolError('Invalid match acknowledgment')
  const rec = input as Record<string, unknown>
  baseHeaders(rec, 'dating-match-ack')
  const matchId = requireId(rec.matchId, 'match id')
  const sessionId = requireId(rec.sessionId, 'match session')
  const fromPubkey = requireHex64(rec.fromPubkey, 'match acknowledgment sender')
  const toPubkey = requireHex64(rec.toPubkey, 'match acknowledgment recipient')
  const createdAt = requireTimestamp(rec.createdAt, 'match acknowledgment timestamp')
  return {
    v: 1,
    protocol: DATING_PSI_PROTOCOL,
    type: 'dating-match-ack',
    matchId,
    sessionId,
    fromPubkey,
    toPubkey,
    createdAt,
  }
}

export function psiRequestHash(request: Pick<DatingPsiRequest, 'sessionId' | 'blinded' | 'replyPubkey' | 'createdAt'>): string {
  const canonical = `${DATING_PSI_PROTOCOL}|request|${request.sessionId}|${request.blinded}|${request.replyPubkey}|${request.createdAt}`
  return bytesToHex(sha256(utf8(canonical)))
}

export function psiRequestExpired(createdAt: number, now = Date.now()): boolean {
  return !Number.isFinite(createdAt) || createdAt <= 0 || now - createdAt > DATING_PSI_TTL_MS || createdAt - now > 5 * 60_000
}

export interface UnwrappedPsiRumor {
  wrapId: string
  rumorId: string
  senderPubkey: string
  createdAt: number
  payload: Record<string, unknown>
}

/** Validate an unsigned wrapped rumor after nip59.unwrapEvent has verified the seal signature. */
export function validateWrappedPsiRumor(
  wrap: Event,
  rumor: unknown,
  recomputeId: (event: { kind: number; created_at: number; tags: string[][]; content: string; pubkey: string }) => string,
): UnwrappedPsiRumor | null {
  try {
    if (!wrap || wrap.kind !== 1059 || !verifySignedEvent(wrap)) return null
    if (!rumor || typeof rumor !== 'object') return null
    const r = rumor as Record<string, unknown>
    if (typeof r.id !== 'string' || !HEX64_RE.test(r.id.toLowerCase())) return null
    if (typeof r.pubkey !== 'string' || !HEX64_RE.test(r.pubkey.toLowerCase())) return null
    if (r.kind !== DATING_PSI_RUMOR_KIND) return null
    if (typeof r.created_at !== 'number' || !Number.isFinite(r.created_at)) return null
    if (typeof r.content !== 'string' || r.content.length > 64_000) return null
    if (!Array.isArray(r.tags) || r.tags.length > 8) return null
    const tags = r.tags.filter((t): t is string[] => Array.isArray(t) && t.every((x) => typeof x === 'string'))
    if (tags.length !== r.tags.length) return null
    const recomputed = recomputeId({
      kind: r.kind,
      created_at: Math.floor(r.created_at),
      tags,
      content: r.content,
      pubkey: r.pubkey.toLowerCase(),
    })
    if (recomputed.toLowerCase() !== r.id.toLowerCase()) return null
    const payload = JSON.parse(r.content) as unknown
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
    return {
      wrapId: wrap.id,
      rumorId: r.id.toLowerCase(),
      senderPubkey: r.pubkey.toLowerCase(),
      createdAt: Math.floor(r.created_at) * 1000,
      payload: payload as Record<string, unknown>,
    }
  } catch {
    return null
  }
}

export function isHex64(value: unknown): value is string {
  return typeof value === 'string' && HEX64_RE.test(value.toLowerCase())
}
