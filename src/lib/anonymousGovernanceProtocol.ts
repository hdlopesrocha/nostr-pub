/**
 * Anonymous moderator governance protocol primitives.
 *
 * No public moderator roster is stored on relays. Governance envelopes are
 * kind-1077 Nostr events with ephemeral signers; payloads are encrypted with a
 * per-membership-epoch key and membership decisions are proved with the
 * audited Semaphore v4 Groth16 circuit (BN254/Poseidon/Baby Jubjub/LeanIMT).
 */
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, verifyEvent } from 'nostr-tools'
import type { Event, EventTemplate } from 'nostr-tools'
import { Identity } from '@semaphore-protocol/identity'
import { Group } from '@semaphore-protocol/group'
import { generateProof, verifyProof, type SemaphoreProof } from '@semaphore-protocol/proof'
import { sha256 } from '@noble/hashes/sha2.js'
import { hkdf } from '@noble/hashes/hkdf.js'
import { x25519 } from '@noble/curves/ed25519.js'
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js'
import { CLIENT_TAG, KINDS, hasHashtag, normalizeHashtag, nowSec, verifySignedEvent } from './protocol'
import { b64ToBytes, bytesToB64, bytesToHex, hexToBytes } from './crypto'

export const GOV_PROTOCOL_VERSION = 1
export const GOV_MARKER = 'nostr-anonymous-governance-v1'
export const GOV_ACTIVATION_KIND = 1079
export const GOV_ENVELOPE_KIND = KINDS.ANONYMOUS_GOVERNANCE
export const GOV_MERKLE_TREE_DEPTH = 10
export const GOV_MAX_LEAVES = 1 << GOV_MERKLE_TREE_DEPTH
export const GOV_DECISION_TTL_MS = 7 * 24 * 60 * 60 * 1000

export const GOV_DOMAINS = {
  semaphore: 'nostr-pub/governance/semaphore/v1',
  x25519: 'nostr-pub/governance/x25519/v1',
  activation: 'nostr-pub/governance/activation/v1',
  lookupId: 'nostr-pub/governance/lookup-id/v1',
  lookupKey: 'nostr-pub/governance/lookup-key/v1',
  grantTag: 'nostr-pub/governance/grant-tag/v1',
  wrap: 'nostr-pub/governance/wrap/v1',
  body: 'nostr-pub/governance/body/v1',
  checkpoint: 'nostr-pub/governance/checkpoint/v1',
  scope: 'nostr-pub/governance/scope/v1',
  message: 'nostr-pub/governance/vote/v1',
  lookupAad: 'nostr-pub/governance/lookup-aad/v1',
} as const

/** BN254 scalar field modulus (snarkjs / Semaphore circuit field). */
const BN254_SCALAR_FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n
const HEX64_RE = /^[0-9a-f]{64}$/
const HEX128_RE = /^[0-9a-f]{128}$/
const DECIMAL_RE = /^(0|[1-9][0-9]{0,77})$/
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/

export interface GovSealedBox {
  alg: 'xchacha20poly1305'
  nonce: string
  ct: string
}

export interface GovActivationBindingEvent {
  id: string
  pubkey: string
  created_at: number
  kind: number
  tags: string[][]
  content: string
  sig: string
}

export interface GovActivationRecord {
  v: 1
  type: 'gov-activation'
  npubHex: string
  salt: string
  commitment: string
  encPubKey: string
  createdAt: number
  bindingEvent: GovActivationBindingEvent
}

export interface GovGrant {
  tag: string
  box: {
    epk: string
    nonce: string
    ct: string
  }
}

export interface GovTransition {
  decisionId: string
  newEpoch: number
  checkpointHash: string
  grants: GovGrant[]
  checkpoint: GovSealedBox
}

export interface GovEnvelopeContent {
  v: 1
  type: 'gov-envelope'
  epoch: number
  body: GovSealedBox
  transition?: GovTransition
}

export interface GovGenesisContent {
  v: 1
  type: 'gov-genesis'
  mode: 'root' | 'open'
  epoch: 1
  grants: GovGrant[]
  checkpoint: GovSealedBox
  /** Public only for open rootless bootstrap verification; absent in root mode. */
  genesisActivation?: GovActivationRecord
}

export interface GovProofShape extends SemaphoreProof {}

export interface GovVotePayload {
  v: 1
  type: 'gov-vote'
  epoch: number
  decisionId: string
  action: 'admit' | 'remove'
  targetPubkey: string
  targetLookupId: string
  choice: 'approve' | 'reject'
  snapshotRoot: string
  snapshotEpoch: number
  snapshotN: number
  requiredApprovals: number
  round: number
  createdAt: number
  expiresAt: number
  activation?: GovActivationRecord
  targetCommitment?: string
  proof: GovProofShape
}

export interface GovMemberDescriptor {
  leafIndex: number
  commitment: string
  encPubKey: string
  lookupId: string
  lookupBox: GovSealedBox
  scopes: string[]
  addedEpoch: number
}

export interface GovPendingDecision {
  decisionId: string
  epoch: number
  action: 'admit' | 'remove'
  targetPubkey: string
  targetLookupId: string
  snapshotRoot: string
  snapshotN: number
  requiredApprovals: number
  round: number
  createdAt: number
  expiresAt: number
  approvalCount: number
  rejectionCount: number
  nullifiers: string[]
  activation?: GovActivationRecord
  targetCommitment?: string
  targetEncPubKey?: string
  targetLeafIndex?: number
}

export interface GovState {
  v: 1
  type: 'gov-state'
  epoch: number
  leaves: string[]
  members: GovMemberDescriptor[]
  pending: Record<string, GovPendingDecision>
  targetRounds: Record<string, number>
  closedDecisions: string[]
  revokedLookupIds: string[]
  /** Lookup-id hash -> removal timestamp (hashed identities only; no npubs). */
  revokedAt?: Record<string, number>
  createdAt: number
  updatedAt: number
}

export interface GovCredentialMaterial {
  salt: string
  commitment: string
  encPubKey: string
  encPrivKeyHex: string
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  crypto.getRandomValues(out)
  return out
}

export function sha256Hex(input: string | Uint8Array): string {
  return bytesToHex(sha256(typeof input === 'string' ? utf8(input) : input))
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`
}

export function hashToField(input: string | Uint8Array): bigint {
  const digest = sha256(typeof input === 'string' ? utf8(input) : input)
  let n = BigInt(`0x${bytesToHex(digest)}`) % BN254_SCALAR_FIELD
  if (n === 0n) n = 1n
  return n
}

export function requiredApprovalsFor(eligibleCount: number): number {
  const n = Math.max(0, Math.floor(Number(eligibleCount) || 0))
  return Math.floor(n / 2) + 1
}

export function normalizePubkeyHex(input: string): string {
  const pk = (input || '').trim().toLowerCase()
  if (!HEX64_RE.test(pk)) throw new Error('Enter a valid 64-hex Nostr public key or npub')
  return pk
}

export function isHex64(value: unknown): value is string {
  return typeof value === 'string' && HEX64_RE.test(value)
}

export function lookupIdForPubkey(pubkeyHex: string): string {
  return sha256Hex(`${GOV_DOMAINS.lookupId}|${pubkeyHex.toLowerCase()}`)
}

export function decisionIdFor(
  epoch: number,
  action: 'admit' | 'remove',
  targetLookupId: string,
  round: number,
): string {
  return sha256Hex(`${GOV_DOMAINS.scope}|decision|${epoch}|${action}|${targetLookupId}|${round}`)
}

export function scopeFieldForDecision(decisionId: string): bigint {
  return hashToField(`${GOV_DOMAINS.scope}|${decisionId}`)
}

export function messageFieldForVote(vote: Omit<GovVotePayload, 'proof'>): bigint {
  const { ...unsigned } = vote
  return hashToField(`${GOV_DOMAINS.message}|${stableStringify(unsigned)}`)
}

export function decisionTargetKey(action: 'admit' | 'remove', targetLookupId: string): string {
  return `${action}|${targetLookupId}`
}

// ---------------------------------------------------------------------------
// AEAD + key wrapping
// ---------------------------------------------------------------------------

export function sealBox(key: Uint8Array, value: unknown, aad: string, nonce?: Uint8Array): GovSealedBox {
  if (key.length !== 32) throw new Error('Governance AEAD key must be 32 bytes')
  const iv = nonce ?? randomBytes(24)
  if (iv.length !== 24) throw new Error('Governance AEAD nonce must be 24 bytes')
  const cipher = xchacha20poly1305(key, iv, utf8(aad))
  const ct = cipher.encrypt(utf8(stableStringify(value)))
  return { alg: 'xchacha20poly1305', nonce: bytesToB64(iv), ct: bytesToB64(ct) }
}

export function openBox<T = unknown>(key: Uint8Array, box: GovSealedBox, aad: string): T {
  if (!isSealedBox(box)) throw new Error('Malformed governance ciphertext box')
  if (key.length !== 32) throw new Error('Governance AEAD key must be 32 bytes')
  const nonce = b64ToBytes(box.nonce)
  if (nonce.length !== 24) throw new Error('Malformed governance nonce')
  const cipher = xchacha20poly1305(key, nonce, utf8(aad))
  const plain = cipher.decrypt(b64ToBytes(box.ct))
  return JSON.parse(text(plain)) as T
}

export function isSealedBox(value: unknown): value is GovSealedBox {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  return (
    rec.alg === 'xchacha20poly1305' &&
    typeof rec.nonce === 'string' &&
    typeof rec.ct === 'string' &&
    rec.nonce.length <= 64 &&
    rec.ct.length <= 200_000 &&
    B64_RE.test(rec.nonce) &&
    B64_RE.test(rec.ct)
  )
}

export function bodyAad(epoch: number): string {
  return `${GOV_DOMAINS.body}|${epoch}|gov-envelope`
}

export function checkpointAad(epoch: number): string {
  return `${GOV_DOMAINS.checkpoint}|${epoch}`
}

export function sealBody(epoch: number, key: Uint8Array, vote: GovVotePayload): GovSealedBox {
  return sealBox(key, vote, bodyAad(epoch))
}

export function openBody(epoch: number, key: Uint8Array, box: GovSealedBox): GovVotePayload {
  return openBox<GovVotePayload>(key, box, bodyAad(epoch))
}

export function sealCheckpoint(epoch: number, key: Uint8Array, state: GovState): GovSealedBox {
  return sealBox(key, state, checkpointAad(epoch))
}

export function openCheckpoint(epoch: number, key: Uint8Array, box: GovSealedBox): GovState {
  return openBox<GovState>(key, box, checkpointAad(epoch))
}

export function checkpointHash(state: GovState): string {
  return sha256Hex(stableStringify(state))
}

export function grantTagFor(epoch: number, encPubKey: string): string {
  return sha256Hex(`${GOV_DOMAINS.grantTag}|${epoch}|${encPubKey.toLowerCase()}`)
}

function wrapKeyFor(epoch: number, tag: string, shared: Uint8Array): Uint8Array {
  return hkdf(sha256, shared, utf8(`nostr-pub-gov-wrap-salt-v1|${epoch}|${tag}`), utf8(GOV_DOMAINS.wrap), 32)
}

export function wrapEpochKeyFor(epoch: number, recipientEncPubKey: string, epochKey: Uint8Array): GovGrant {
  const pk = hexToBytes(recipientEncPubKey.toLowerCase())
  if (pk.length !== 32) throw new Error('Invalid recipient encryption public key')
  const tag = grantTagFor(epoch, recipientEncPubKey)
  const ephSk = x25519.utils.randomSecretKey()
  const epk = x25519.getPublicKey(ephSk)
  const shared = x25519.getSharedSecret(ephSk, pk)
  const wrapKey = wrapKeyFor(epoch, tag, shared)
  const nonce = randomBytes(24)
  const aad = utf8(`${GOV_DOMAINS.wrap}|${epoch}|${tag}`)
  const ct = xchacha20poly1305(wrapKey, nonce, aad).encrypt(epochKey)
  return {
    tag,
    box: { epk: bytesToHex(epk), nonce: bytesToB64(nonce), ct: bytesToB64(ct) },
  }
}

export function unwrapEpochKeyGrant(epoch: number, recipientEncPrivKeyHex: string, grant: GovGrant): Uint8Array | null {
  try {
    if (!isGrantShape(grant)) return null
    const priv = hexToBytes(recipientEncPrivKeyHex)
    if (priv.length !== 32) return null
    const epk = hexToBytes(grant.box.epk)
    if (epk.length !== 32) return null
    const shared = x25519.getSharedSecret(priv, epk)
    const wrapKey = wrapKeyFor(epoch, grant.tag, shared)
    const nonce = b64ToBytes(grant.box.nonce)
    if (nonce.length !== 24) return null
    const plain = xchacha20poly1305(wrapKey, nonce, utf8(`${GOV_DOMAINS.wrap}|${epoch}|${grant.tag}`)).decrypt(
      b64ToBytes(grant.box.ct),
    )
    return plain.length === 32 ? plain : null
  } catch {
    return null
  }
}

export function isGrantShape(value: unknown): value is GovGrant {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  const box = rec.box as Record<string, unknown> | undefined
  if (!box || typeof box !== 'object') return false
  return (
    typeof rec.tag === 'string' &&
    HEX64_RE.test(rec.tag) &&
    typeof box.epk === 'string' &&
    HEX64_RE.test(box.epk) &&
    typeof box.nonce === 'string' &&
    B64_RE.test(box.nonce) &&
    typeof box.ct === 'string' &&
    B64_RE.test(box.ct) &&
    box.ct.length <= 512
  )
}

/** Power-of-two grant bucket sizes hide the exact membership count from relays. */
export function grantBucketSize(recipientCount: number): number {
  let size = 4
  while (size < recipientCount) size *= 2
  return size
}

function dummyGrant(): GovGrant {
  const epk = x25519.getPublicKey(x25519.utils.randomSecretKey())
  return {
    tag: bytesToHex(randomBytes(32)),
    box: {
      epk: bytesToHex(epk),
      nonce: bytesToB64(randomBytes(24)),
      ct: bytesToB64(randomBytes(48)),
    },
  }
}

export function buildPaddedGrants(epoch: number, recipients: string[], epochKey: Uint8Array): GovGrant[] {
  const unique = [...new Set(recipients.map((r) => r.toLowerCase()))]
  for (const recipient of unique) {
    if (!HEX64_RE.test(recipient)) throw new Error('Invalid recipient encryption public key')
  }
  const grants = unique.map((recipient) => wrapEpochKeyFor(epoch, recipient, epochKey))
  const bucket = grantBucketSize(unique.length)
  while (grants.length < bucket) grants.push(dummyGrant())
  return grants
}

export function verifyGrantRecipientSet(input: {
  grants: unknown
  epoch: number
  expectedRecipients: string[]
  forbiddenRecipients?: string[]
}): { valid: boolean; error: string } {
  if (!Array.isArray(input.grants)) return { valid: false, error: 'Missing key grants' }
  if (input.grants.length === 0 || input.grants.length > 2048) return { valid: false, error: 'Invalid key grant count' }
  const grants = input.grants as GovGrant[]
  if (!grants.every(isGrantShape)) return { valid: false, error: 'Malformed key grant' }
  const expected = [...new Set(input.expectedRecipients.map((r) => r.toLowerCase()))]
  const bucket = grantBucketSize(expected.length)
  if (grants.length !== bucket) return { valid: false, error: 'Unexpected key grant bucket size' }
  const tags = new Set<string>()
  for (const grant of grants) {
    if (tags.has(grant.tag)) return { valid: false, error: 'Duplicate key grant tag' }
    tags.add(grant.tag)
  }
  for (const recipient of expected) {
    const tag = grantTagFor(input.epoch, recipient)
    if (!tags.has(tag)) return { valid: false, error: 'Missing key grant for an eligible member' }
  }
  for (const forbidden of input.forbiddenRecipients ?? []) {
    if (expected.includes(forbidden.toLowerCase())) continue
    if (tags.has(grantTagFor(input.epoch, forbidden))) {
      return { valid: false, error: 'Key grant includes an excluded moderator' }
    }
  }
  return { valid: true, error: '' }
}

export function findGrantForRecipient(epoch: number, encPubKey: string, grants: unknown): GovGrant | null {
  if (!Array.isArray(grants)) return null
  const tag = grantTagFor(epoch, encPubKey)
  for (const grant of grants) {
    if (isGrantShape(grant) && grant.tag === tag) return grant
  }
  return null
}

// ---------------------------------------------------------------------------
// Credentials, activation, lookup
// ---------------------------------------------------------------------------

export function deriveCredentialMaterial(nsecHex: string, salt: string): GovCredentialMaterial {
  const nsec = nsecHex.toLowerCase()
  if (!HEX64_RE.test(nsec)) throw new Error('Invalid Nostr secret key')
  if (!/^[0-9a-f]{32}$/.test(salt)) throw new Error('Invalid activation salt')
  const semaphorePrivateKey = sha256(utf8(`${GOV_DOMAINS.semaphore}|${nsec}|${salt}`))
  const identity = new Identity(semaphorePrivateKey)
  const encPriv = sha256(utf8(`${GOV_DOMAINS.x25519}|${nsec}|${salt}`))
  const encPub = x25519.getPublicKey(encPriv)
  return {
    salt,
    commitment: identity.commitment.toString(),
    encPubKey: bytesToHex(encPub),
    encPrivKeyHex: bytesToHex(encPriv),
  }
}

export function semaphoreIdentityFromCredential(nsecHex: string, salt: string): Identity {
  const semaphorePrivateKey = sha256(utf8(`${GOV_DOMAINS.semaphore}|${nsecHex.toLowerCase()}|${salt}`))
  return new Identity(semaphorePrivateKey)
}

export function activationMessage(input: {
  npubHex: string
  salt: string
  commitment: string
  encPubKey: string
  createdAt: number
}): string {
  return `${GOV_DOMAINS.activation}|${input.npubHex.toLowerCase()}|${input.salt}|${input.commitment}|${input.encPubKey.toLowerCase()}|${Math.floor(input.createdAt)}`
}

export function createActivationRecord(
  nsecHex: string,
  opts: { salt?: string; createdAt?: number } = {},
): GovActivationRecord {
  const nsec = nsecHex.toLowerCase()
  if (!HEX64_RE.test(nsec)) throw new Error('Invalid Nostr secret key')
  const pubkey = getPublicKey(hexToBytes(nsec))
  const salt = opts.salt ?? bytesToHex(randomBytes(16))
  const createdAt = Math.floor(opts.createdAt ?? Date.now())
  const cred = deriveCredentialMaterial(nsec, salt)
  const content = activationMessage({
    npubHex: pubkey,
    salt,
    commitment: cred.commitment,
    encPubKey: cred.encPubKey,
    createdAt,
  })
  const template: EventTemplate = {
    kind: GOV_ACTIVATION_KIND,
    created_at: Math.floor(createdAt / 1000),
    tags: [
      ['t', 'nostr-governance-activation-v1'],
      ['d', cred.commitment],
      ['x', cred.encPubKey],
      ['salt', salt],
    ],
    content,
  }
  const event = finalizeEvent(template, hexToBytes(nsec)) as Event
  return {
    v: 1,
    type: 'gov-activation',
    npubHex: pubkey,
    salt,
    commitment: cred.commitment,
    encPubKey: cred.encPubKey,
    createdAt,
    bindingEvent: {
      id: event.id,
      pubkey: event.pubkey,
      created_at: event.created_at,
      kind: event.kind,
      tags: event.tags,
      content: event.content,
      sig: event.sig,
    },
  }
}

export function verifyActivationRecord(
  input: unknown,
  opts: { expectedPubkey?: string } = {},
): { valid: boolean; error: string } {
  try {
    if (!input || typeof input !== 'object') return { valid: false, error: 'Invalid activation record' }
    const rec = input as Partial<GovActivationRecord>
    if (rec.v !== 1 || rec.type !== 'gov-activation') return { valid: false, error: 'Invalid activation record type' }
    if (typeof rec.npubHex !== 'string' || !HEX64_RE.test(rec.npubHex)) return { valid: false, error: 'Invalid activation npub' }
    if (opts.expectedPubkey && rec.npubHex !== opts.expectedPubkey.toLowerCase()) {
      return { valid: false, error: 'Activation proof is for a different Nostr public key' }
    }
    if (typeof rec.salt !== 'string' || !/^[0-9a-f]{32}$/.test(rec.salt)) {
      return { valid: false, error: 'Invalid activation salt' }
    }
    if (typeof rec.commitment !== 'string' || !DECIMAL_RE.test(rec.commitment) || rec.commitment === '0') {
      return { valid: false, error: 'Invalid credential commitment' }
    }
    if (typeof rec.encPubKey !== 'string' || !HEX64_RE.test(rec.encPubKey)) {
      return { valid: false, error: 'Invalid credential encryption key' }
    }
    if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt) || rec.createdAt <= 0) {
      return { valid: false, error: 'Invalid activation timestamp' }
    }
    const createdAt = Math.floor(rec.createdAt)
    const ev = rec.bindingEvent as Partial<GovActivationBindingEvent> | undefined
    if (!ev || typeof ev !== 'object') return { valid: false, error: 'Missing activation signature' }
    if (
      ev.kind !== GOV_ACTIVATION_KIND ||
      ev.pubkey !== rec.npubHex ||
      ev.created_at !== Math.floor(createdAt / 1000) ||
      !isHex64(ev.id) ||
      typeof ev.sig !== 'string' ||
      !HEX128_RE.test(ev.sig) ||
      !Array.isArray(ev.tags) ||
      typeof ev.content !== 'string'
    ) {
      return { valid: false, error: 'Malformed activation binding event' }
    }
    const expectedContent = activationMessage({
      npubHex: rec.npubHex,
      salt: rec.salt,
      commitment: rec.commitment,
      encPubKey: rec.encPubKey,
      createdAt,
    })
    if (ev.content !== expectedContent) return { valid: false, error: 'Activation binding content mismatch' }
    const tags = ev.tags as string[][]
    if (!tags.some((t) => t[0] === 't' && t[1] === 'nostr-governance-activation-v1')) {
      return { valid: false, error: 'Missing activation marker' }
    }
    if (!tags.some((t) => t[0] === 'd' && t[1] === rec.commitment)) return { valid: false, error: 'Activation commitment tag mismatch' }
    if (!tags.some((t) => t[0] === 'x' && t[1] === rec.encPubKey)) return { valid: false, error: 'Activation key tag mismatch' }
    if (!tags.some((t) => t[0] === 'salt' && t[1] === rec.salt)) return { valid: false, error: 'Activation salt tag mismatch' }
    const fullEvent: Event = {
      id: ev.id,
      pubkey: ev.pubkey,
      created_at: ev.created_at,
      kind: ev.kind,
      tags: ev.tags as string[][],
      content: ev.content,
      sig: ev.sig,
    }
    if (!verifySignedEvent(fullEvent) && !verifyEvent(fullEvent)) {
      return { valid: false, error: 'Activation binding signature is invalid' }
    }
    const derived = deriveCredentialMaterialForPubkeyCheck(rec.salt, rec.commitment, rec.encPubKey)
    if (!derived) return { valid: false, error: 'Invalid credential material' }
    return { valid: true, error: '' }
  } catch {
    return { valid: false, error: 'Malformed activation record' }
  }
}

function deriveCredentialMaterialForPubkeyCheck(salt: string, commitment: string, encPubKey: string): boolean {
  // Material consistency is verified structurally; deterministic derivation from
  // nsec is checked by the local candidate when creating/importing the token.
  return (
    /^[0-9a-f]{32}$/.test(salt) &&
    DECIMAL_RE.test(commitment) &&
    commitment !== '0' &&
    HEX64_RE.test(encPubKey)
  )
}

export function lookupKeyForPubkey(pubkeyHex: string): Uint8Array {
  return sha256(utf8(`${GOV_DOMAINS.lookupKey}|${pubkeyHex.toLowerCase()}`))
}

export function encryptLookupBox(pubkeyHex: string, activation: GovActivationRecord): GovSealedBox {
  const lookupId = lookupIdForPubkey(pubkeyHex)
  // Deterministic nonce per activation binding gives every reducer the same
  // checkpoint hash while the unique activation salt/nonce pair never repeats.
  const nonce = sha256(utf8(`${GOV_DOMAINS.lookupAad}|nonce|${activation.bindingEvent.id}`)).slice(0, 24)
  return sealBox(
    lookupKeyForPubkey(pubkeyHex),
    { lookupId, activation },
    `${GOV_DOMAINS.lookupAad}|${lookupId}`,
    nonce,
  )
}

export function decryptLookupBox(pubkeyHex: string, lookupId: string, box: GovSealedBox): GovActivationRecord | null {
  try {
    if (lookupIdForPubkey(pubkeyHex) !== lookupId) return null
    const opened = openBox<{ lookupId: string; activation: GovActivationRecord }>(
      lookupKeyForPubkey(pubkeyHex),
      box,
      `${GOV_DOMAINS.lookupAad}|${lookupId}`,
    )
    if (!opened || opened.lookupId !== lookupId) return null
    const verified = verifyActivationRecord(opened.activation, { expectedPubkey: pubkeyHex })
    return verified.valid ? opened.activation : null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Semaphore group + proofs
// ---------------------------------------------------------------------------

export function buildGroup(leaves: string[]): Group {
  if (!Array.isArray(leaves) || leaves.length > GOV_MAX_LEAVES) {
    throw new Error(`Credential group exceeds depth-${GOV_MERKLE_TREE_DEPTH} capacity`)
  }
  for (const leaf of leaves) {
    if (typeof leaf !== 'string' || !DECIMAL_RE.test(leaf)) throw new Error('Malformed credential tree leaf')
  }
  return new Group(leaves.map((leaf) => BigInt(leaf)))
}

export function groupRootForLeaves(leaves: string[]): string {
  return buildGroup(leaves).root.toString()
}

export function removalSnapshotLeaves(leaves: string[], memberLeafIndex: number): string[] {
  if (memberLeafIndex < 0 || memberLeafIndex >= leaves.length) throw new Error('Invalid target leaf index')
  const copy = [...leaves]
  copy[memberLeafIndex] = '0'
  return copy
}

function semaphoreArtifacts(): { wasm: string; zkey: string } {
  const isNode = typeof process !== 'undefined' && !!process.versions?.node && typeof window === 'undefined'
  if (isNode) {
    const base = `${process.cwd()}/public/semaphore`
    return {
      wasm: `${base}/semaphore-${GOV_MERKLE_TREE_DEPTH}.wasm`,
      zkey: `${base}/semaphore-${GOV_MERKLE_TREE_DEPTH}.zkey`,
    }
  }
  const baseUrl = new URL(import.meta.env.BASE_URL || '/', window.location.origin + '/')
  return {
    wasm: new URL(`semaphore/semaphore-${GOV_MERKLE_TREE_DEPTH}.wasm`, baseUrl).href,
    zkey: new URL(`semaphore/semaphore-${GOV_MERKLE_TREE_DEPTH}.zkey`, baseUrl).href,
  }
}

export async function generateVoteProof(input: {
  nsecHex: string
  salt: string
  leaves: string[]
  snapshotRoot: string
  voteUnsigned: Omit<GovVotePayload, 'proof'>
}): Promise<GovProofShape> {
  const group = buildGroup(input.leaves)
  if (group.root.toString() !== input.snapshotRoot) {
    throw new Error('Local group state does not match the decision snapshot root')
  }
  const identity = semaphoreIdentityFromCredential(input.nsecHex, input.salt)
  const index = group.indexOf(identity.commitment)
  if (index < 0) throw new Error('This credential is not eligible for the decision snapshot')
  const message = messageFieldForVote(input.voteUnsigned)
  const scope = scopeFieldForDecision(input.voteUnsigned.decisionId)
  const artifacts = semaphoreArtifacts()
  const proof = await generateProof(
    identity,
    group,
    message,
    scope,
    GOV_MERKLE_TREE_DEPTH,
    artifacts,
  )
  return proof as GovProofShape
}

export async function verifyVoteProof(input: {
  vote: GovVotePayload
  expectedRoot: string
  expectedScope: string
}): Promise<{ valid: boolean; error: string }> {
  try {
    const proof = input.vote.proof
    if (!isProofShape(proof)) return { valid: false, error: 'Malformed zero-knowledge proof' }
    if (proof.merkleTreeDepth !== GOV_MERKLE_TREE_DEPTH) return { valid: false, error: 'Unexpected proof tree depth' }
    if (proof.merkleTreeRoot !== input.expectedRoot) return { valid: false, error: 'Proof root does not match snapshot root' }
    if (BigInt(proof.scope) !== BigInt(input.expectedScope)) return { valid: false, error: 'Proof scope mismatch' }
    const { proof: _omit, ...unsigned } = input.vote
    void _omit
    const expectedMessage = messageFieldForVote(unsigned)
    if (BigInt(proof.message) !== expectedMessage) return { valid: false, error: 'Proof message binding mismatch' }
    const ok = await verifyProof(proof)
    if (!ok) return { valid: false, error: 'Invalid zero-knowledge membership proof' }
    return { valid: true, error: '' }
  } catch {
    return { valid: false, error: 'Invalid zero-knowledge membership proof' }
  }
}

export function isProofShape(value: unknown): value is GovProofShape {
  if (!value || typeof value !== 'object') return false
  const rec = value as Record<string, unknown>
  if (typeof rec.merkleTreeDepth !== 'number' || !Number.isInteger(rec.merkleTreeDepth)) return false
  if (typeof rec.merkleTreeRoot !== 'string' || !DECIMAL_RE.test(rec.merkleTreeRoot)) return false
  if (typeof rec.nullifier !== 'string' || !DECIMAL_RE.test(rec.nullifier) || rec.nullifier === '0') return false
  if (typeof rec.message !== 'string' || !DECIMAL_RE.test(rec.message)) return false
  if (typeof rec.scope !== 'string' || !DECIMAL_RE.test(rec.scope)) return false
  if (!Array.isArray(rec.points) || rec.points.length !== 8) return false
  if (!rec.points.every((p) => typeof p === 'string' && DECIMAL_RE.test(p))) return false
  return true
}

// ---------------------------------------------------------------------------
// Envelope validation + Nostr templates
// ---------------------------------------------------------------------------

export function isGovEnvelopeContent(input: unknown): input is GovEnvelopeContent {
  if (!input || typeof input !== 'object') return false
  const rec = input as Partial<GovEnvelopeContent>
  if (rec.v !== 1 || rec.type !== 'gov-envelope') return false
  if (typeof rec.epoch !== 'number' || !Number.isInteger(rec.epoch) || rec.epoch < 1) return false
  if (!isSealedBox(rec.body)) return false
  if (rec.transition !== undefined && !isTransitionShape(rec.transition)) return false
  return true
}

export function isTransitionShape(input: unknown): input is GovTransition {
  if (!input || typeof input !== 'object') return false
  const rec = input as Partial<GovTransition>
  if (typeof rec.decisionId !== 'string' || !HEX64_RE.test(rec.decisionId)) return false
  if (typeof rec.newEpoch !== 'number' || !Number.isInteger(rec.newEpoch) || rec.newEpoch < 2) return false
  if (typeof rec.checkpointHash !== 'string' || !HEX64_RE.test(rec.checkpointHash)) return false
  if (!Array.isArray(rec.grants)) return false
  if (!isSealedBox(rec.checkpoint)) return false
  return true
}

export function isGovGenesisContent(input: unknown): input is GovGenesisContent {
  if (!input || typeof input !== 'object') return false
  const rec = input as Partial<GovGenesisContent>
  if (rec.v !== 1 || rec.type !== 'gov-genesis') return false
  if (rec.mode !== 'root' && rec.mode !== 'open') return false
  if (rec.epoch !== 1) return false
  if (!Array.isArray(rec.grants)) return false
  if (!isSealedBox(rec.checkpoint)) return false
  if (rec.mode === 'open') {
    if (!rec.genesisActivation) return false
    if (!verifyActivationRecord(rec.genesisActivation).valid) return false
  }
  return true
}

export function buildGovEnvelopeEventContent(input: GovEnvelopeContent | GovGenesisContent): string {
  return JSON.stringify(input)
}

export function buildGovEnvelopeTemplate(
  content: GovEnvelopeContent | GovGenesisContent,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  return {
    kind: GOV_ENVELOPE_KIND,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', GOV_MARKER],
      ['client', CLIENT_TAG],
    ],
    content: buildGovEnvelopeEventContent(content),
  }
}

export function buildEphemeralGovEnvelopeEvent(
  content: GovEnvelopeContent,
  opts: { hashtag: string; createdAt?: number },
): Event {
  const template = buildGovEnvelopeTemplate(content, opts)
  const ephemeralSecret = bytesToHex(generateSecretKey())
  return finalizeEvent(template, hexToBytes(ephemeralSecret)) as Event
}

export function parseGovEnvelopeEvent(event: Event): {
  kind: 'genesis' | 'envelope'
  content: GovGenesisContent | GovEnvelopeContent
  eventId: string
  signerPubkey: string
  eventCreatedAtSec: number
} | null {
  try {
    if (event.kind !== GOV_ENVELOPE_KIND) return null
    if (!event.tags.some((t) => t[0] === 't' && t[1] === GOV_MARKER)) return null
    if (!verifySignedEvent(event)) return null
    const parsed = JSON.parse(event.content) as unknown
    if (isGovGenesisContent(parsed)) {
      if (parsed.mode === 'open') {
        if (!parsed.genesisActivation || parsed.genesisActivation.npubHex !== event.pubkey.toLowerCase()) return null
        if (!findGrantForRecipient(1, parsed.genesisActivation.encPubKey, parsed.grants)) return null
      }
      return {
        kind: 'genesis',
        content: parsed,
        eventId: event.id,
        signerPubkey: event.pubkey.toLowerCase(),
        eventCreatedAtSec: event.created_at,
      }
    }
    if (isGovEnvelopeContent(parsed)) {
      return {
        kind: 'envelope',
        content: parsed,
        eventId: event.id,
        signerPubkey: event.pubkey.toLowerCase(),
        eventCreatedAtSec: event.created_at,
      }
    }
    return null
  } catch {
    return null
  }
}

export function hasGovHashtag(event: Event, hashtag: string): boolean {
  return event.kind === GOV_ENVELOPE_KIND && hasHashtag(event, hashtag)
}

export function validateVotePayloadShape(input: unknown): { valid: boolean; value?: Omit<GovVotePayload, 'proof'>; error: string } {
  if (!input || typeof input !== 'object') return { valid: false, error: 'Invalid vote payload' }
  const rec = input as Partial<GovVotePayload>
  if (rec.v !== 1 || rec.type !== 'gov-vote') return { valid: false, error: 'Invalid vote payload type' }
  if (rec.action !== 'admit' && rec.action !== 'remove') return { valid: false, error: 'Invalid governance action' }
  if (rec.choice !== 'approve' && rec.choice !== 'reject') return { valid: false, error: 'Invalid governance choice' }
  if (typeof rec.epoch !== 'number' || !Number.isInteger(rec.epoch) || rec.epoch < 1) return { valid: false, error: 'Invalid epoch' }
  if (rec.snapshotEpoch !== rec.epoch) return { valid: false, error: 'Snapshot epoch mismatch' }
  if (typeof rec.decisionId !== 'string' || !HEX64_RE.test(rec.decisionId)) return { valid: false, error: 'Invalid decision id' }
  if (typeof rec.targetPubkey !== 'string' || !HEX64_RE.test(rec.targetPubkey)) return { valid: false, error: 'Invalid target public key' }
  if (rec.targetPubkey !== rec.targetPubkey.toLowerCase()) return { valid: false, error: 'Target public key must be lowercase' }
  if (typeof rec.targetLookupId !== 'string' || !HEX64_RE.test(rec.targetLookupId)) return { valid: false, error: 'Invalid target lookup id' }
  if (rec.targetLookupId !== lookupIdForPubkey(rec.targetPubkey)) return { valid: false, error: 'Target lookup binding mismatch' }
  if (typeof rec.snapshotRoot !== 'string' || !DECIMAL_RE.test(rec.snapshotRoot)) return { valid: false, error: 'Invalid snapshot root' }
  if (typeof rec.snapshotN !== 'number' || !Number.isInteger(rec.snapshotN) || rec.snapshotN < 1) {
    return { valid: false, error: 'Invalid eligible moderator count' }
  }
  if (rec.requiredApprovals !== requiredApprovalsFor(rec.snapshotN)) {
    return { valid: false, error: 'Majority threshold does not match snapshot N' }
  }
  if (typeof rec.round !== 'number' || !Number.isInteger(rec.round) || rec.round < 0) return { valid: false, error: 'Invalid round' }
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt) || rec.createdAt <= 0) {
    return { valid: false, error: 'Invalid vote timestamp' }
  }
  if (
    typeof rec.expiresAt !== 'number' ||
    !Number.isFinite(rec.expiresAt) ||
    rec.expiresAt <= rec.createdAt ||
    rec.expiresAt - rec.createdAt > GOV_DECISION_TTL_MS
  ) {
    return { valid: false, error: 'Invalid decision expiry' }
  }
  if (rec.action === 'admit' && rec.activation) {
    const check = verifyActivationRecord(rec.activation, { expectedPubkey: rec.targetPubkey })
    if (!check.valid) return { valid: false, error: check.error }
  }
  if (rec.targetCommitment !== undefined && (typeof rec.targetCommitment !== 'string' || !DECIMAL_RE.test(rec.targetCommitment))) {
    return { valid: false, error: 'Invalid target commitment' }
  }
  if (!isProofShape(rec.proof)) return { valid: false, error: 'Missing zero-knowledge proof' }
  const full = rec as GovVotePayload
  const { proof: _proof, ...unsigned } = full
  void _proof
  return { valid: true, value: unsigned, error: '' }
}

export function isNostrEvent(value: unknown): value is Event {
  if (!value || typeof value !== 'object') return false
  const rec = value as Partial<Event>
  return (
    typeof rec.id === 'string' &&
    typeof rec.pubkey === 'string' &&
    typeof rec.created_at === 'number' &&
    typeof rec.kind === 'number' &&
    Array.isArray(rec.tags) &&
    typeof rec.content === 'string' &&
    typeof rec.sig === 'string'
  )
}

export function npubToHex(input: string): string {
  const raw = (input || '').trim()
  if (!raw) throw new Error('Enter an npub or 64-hex public key')
  if (HEX64_RE.test(raw.toLowerCase())) return raw.toLowerCase()
  if (raw.startsWith('npub1')) {
    // Lazy import avoids a hard dependency cycle with UI utilities.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return decodeNpub(raw)
  }
  throw new Error('Enter a valid npub1… or 64-hex public key')
}

function decodeNpub(raw: string): string {
  try {
    const decoded = nip19.decode(raw)
    if (decoded.type !== 'npub') throw new Error('Wrong entity')
    return (decoded.data as string).toLowerCase()
  } catch {
    throw new Error('Invalid npub key (checksum mismatch)')
  }
}
