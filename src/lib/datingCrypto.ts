/**
 * Dating cryptography helpers.
 *
 * - AES-256-GCM with random 12-byte IVs for encrypted blobs/photos/evidence and
 *   match-key encrypted message payloads.
 * - NIP-44 (secp256k1 ECDH + HKDF + ChaCha20/HMAC) for private letters and
 *   self-encrypted private Dating state.
 * - Digest-based directory key for discoverable encrypted profile cards. Note:
 *   discoverable cards are intentionally readable by any Dating client; this
 *   layer only keeps them opaque to generic relay clients, not to someone who
 *   extracts the shipped discovery key. Fully private data uses NIP-44 / match
 *   keys never available to relays, administrators or moderators.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { concatBytes } from '@noble/hashes/utils.js'
import type { NostrService } from './nostr'
import { DEFAULT_HASHTAG } from './protocol'
import { b64ToBytes, bytesToB64, bytesToHex, hexToBytes } from './crypto'

export const DATING_DIRECTORY_DOMAIN = 'nostr-pub/dating-discovery-v1'
export const DATING_MATCH_KEY_DOMAIN = 'nostr-pub/dating-match-key-v1'
export const DATING_BLOB_CHUNK_CHARS = 45_000

export interface EncryptedBlobRef {
  v: 1
  blobId: string
  ownerPubkey: string
  chunkIds: string[]
  chunkCount: number
  mime: string
  ciphertextSize: number
  sha256: string
  iv: string
}

export interface EncryptedJsonBox {
  iv: string
  ct: string
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  crypto.getRandomValues(out)
  return out
}

export function newDatingId(prefix: string): string {
  const random = new Uint8Array(8)
  crypto.getRandomValues(random)
  return `${prefix}_${Date.now().toString(36)}_${bytesToHex(random)}`
}

export function utf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

export function utf8Text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

export function sha256Hex(input: string | Uint8Array): string {
  return bytesToHex(sha256(typeof input === 'string' ? utf8Bytes(input) : input))
}

export async function generateDatingKey(): Promise<{ keyB64: string; raw: Uint8Array }> {
  const raw = randomBytes(32)
  return { keyB64: bytesToB64(raw), raw }
}

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle
  if (!s) throw new Error('WebCrypto is unavailable — use HTTPS or localhost')
  return s
}

export async function importDatingKey(keyB64: string): Promise<CryptoKey> {
  const raw = b64ToBytes(keyB64)
  if (raw.length !== 32) throw new Error('Invalid Dating encryption key')
  return subtle().importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function encryptDatingBytes(
  keyB64: string,
  bytes: Uint8Array,
  aad?: string,
): Promise<{ ivB64: string; ciphertext: Uint8Array }> {
  const key = await importDatingKey(keyB64)
  const iv = randomBytes(12)
  const params: AesGcmParams = { name: 'AES-GCM', iv: iv as BufferSource, tagLength: 128 }
  if (aad) params.additionalData = utf8Bytes(aad) as BufferSource
  const encrypted = await subtle().encrypt(params, key, bytes as BufferSource)
  return { ivB64: bytesToB64(iv), ciphertext: new Uint8Array(encrypted) }
}

export async function decryptDatingBytes(
  keyB64: string,
  ivB64: string,
  ciphertext: Uint8Array,
  aad?: string,
): Promise<Uint8Array> {
  const key = await importDatingKey(keyB64)
  const iv = b64ToBytes(ivB64)
  if (iv.length !== 12) throw new Error('Invalid Dating ciphertext IV')
  const params: AesGcmParams = { name: 'AES-GCM', iv: iv as BufferSource, tagLength: 128 }
  if (aad) params.additionalData = utf8Bytes(aad) as BufferSource
  const plain = await subtle().decrypt(params, key, ciphertext as BufferSource)
  return new Uint8Array(plain)
}

export async function encryptDatingJson(
  keyB64: string,
  value: unknown,
  aad?: string,
): Promise<EncryptedJsonBox> {
  const { ivB64, ciphertext } = await encryptDatingBytes(keyB64, utf8Bytes(JSON.stringify(value)), aad)
  return { iv: ivB64, ct: bytesToB64(ciphertext) }
}

export async function decryptDatingJson<T = unknown>(
  keyB64: string,
  box: EncryptedJsonBox,
  aad?: string,
): Promise<T> {
  const bytes = await decryptDatingBytes(keyB64, box.iv, b64ToBytes(box.ct), aad)
  return JSON.parse(utf8Text(bytes)) as T
}

/** Encrypt a JSON blob and split base64 ciphertext into relay-sized chunks. */
export async function encryptDatingBlob(
  keyB64: string,
  value: unknown,
  aad?: string,
): Promise<{ iv: string; parts: string[]; ciphertextSize: number; sha256: string }> {
  const { ivB64, ciphertext } = await encryptDatingBytes(keyB64, utf8Bytes(JSON.stringify(value)), aad)
  const b64 = bytesToB64(ciphertext)
  const parts: string[] = []
  for (let offset = 0; offset < b64.length; offset += DATING_BLOB_CHUNK_CHARS) {
    parts.push(b64.slice(offset, offset + DATING_BLOB_CHUNK_CHARS))
  }
  if (!parts.length) parts.push('')
  return { iv: ivB64, parts, ciphertextSize: ciphertext.length, sha256: sha256Hex(ciphertext) }
}

/** Reassemble blob ciphertext parts, verify sha256, then decrypt+parse JSON. */
export async function decryptDatingBlob<T = unknown>(
  keyB64: string,
  ref: Pick<EncryptedBlobRef, 'iv' | 'sha256' | 'ciphertextSize'>,
  parts: string[],
  aad?: string,
): Promise<T> {
  if (!Array.isArray(parts) || !parts.length) throw new Error('Encrypted blob has no chunks')
  const b64 = parts.join('')
  const ciphertext = b64ToBytes(b64)
  if (ciphertext.length !== ref.ciphertextSize) throw new Error('Encrypted blob size mismatch')
  if (sha256Hex(ciphertext) !== ref.sha256.toLowerCase()) throw new Error('Encrypted blob integrity check failed')
  const bytes = await decryptDatingBytes(keyB64, ref.iv, ciphertext, aad)
  return JSON.parse(utf8Text(bytes)) as T
}

const directoryKeyCache = new Map<string, Promise<CryptoKey>>()

/** Directory key for discoverable cards, derived from the deployment hashtag. */
export function deriveDatingDirectoryKey(hashtag: string): Promise<CryptoKey> {
  const normalized = (hashtag || DEFAULT_HASHTAG).toLowerCase()
  const cached = directoryKeyCache.get(normalized)
  if (cached) return cached
  const promise = (async () => {
    const digest = sha256(utf8Bytes(`${DATING_DIRECTORY_DOMAIN}|${normalized}`))
    return subtle().importKey('raw', digest as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  })()
  directoryKeyCache.set(normalized, promise)
  return promise
}

export async function encryptDirectoryJson(hashtag: string, value: unknown): Promise<string> {
  const key = await deriveDatingDirectoryKey(hashtag)
  const iv = randomBytes(12)
  const aad = utf8Bytes(`${DATING_DIRECTORY_DOMAIN}|${hashtag.toLowerCase()}`)
  const encrypted = await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: 128 },
    key,
    utf8Bytes(JSON.stringify(value)) as BufferSource,
  )
  return JSON.stringify({
    v: 1,
    type: 'dating-directory-envelope',
    alg: 'AES-256-GCM',
    iv: bytesToB64(iv),
    ct: bytesToB64(new Uint8Array(encrypted)),
  })
}

export async function decryptDirectoryJson<T = unknown>(hashtag: string, content: string): Promise<T> {
  let parsed: { v?: unknown; type?: unknown; iv?: unknown; ct?: unknown }
  try {
    parsed = JSON.parse(content) as { v?: unknown; type?: unknown; iv?: unknown; ct?: unknown }
  } catch {
    throw new Error('Malformed Dating directory envelope')
  }
  if (
    !parsed ||
    parsed.v !== 1 ||
    parsed.type !== 'dating-directory-envelope' ||
    typeof parsed.iv !== 'string' ||
    typeof parsed.ct !== 'string'
  ) {
    throw new Error('Not a Dating directory envelope')
  }
  const key = await deriveDatingDirectoryKey(hashtag)
  const aad = utf8Bytes(`${DATING_DIRECTORY_DOMAIN}|${hashtag.toLowerCase()}`)
  const plain = await subtle().decrypt(
    {
      name: 'AES-GCM',
      iv: b64ToBytes(parsed.iv) as BufferSource,
      additionalData: aad as BufferSource,
      tagLength: 128,
    },
    key,
    b64ToBytes(parsed.ct) as BufferSource,
  )
  return JSON.parse(utf8Text(new Uint8Array(plain))) as T
}

/** Encrypt owner-private Dating state with NIP-44 to the owner's own pubkey. */
export function encryptSelfJson(nostr: NostrService, value: unknown): string {
  const me = nostr.pubkey.value.toLowerCase()
  if (!me) throw new Error('No Nostr identity available')
  return JSON.stringify({ v: 1, type: 'dating-self', ciphertext: nostr.encryptDm44(me, JSON.stringify(value)) })
}

export function decryptSelfJson<T = unknown>(nostr: NostrService, content: string): T {
  const me = nostr.pubkey.value.toLowerCase()
  if (!me) throw new Error('No Nostr identity available')
  const wrapped = JSON.parse(content) as { v?: unknown; type?: unknown; ciphertext?: unknown }
  if (!wrapped || wrapped.v !== 1 || wrapped.type !== 'dating-self' || typeof wrapped.ciphertext !== 'string') {
    throw new Error('Not a Dating self-encrypted state')
  }
  return JSON.parse(nostr.decryptDm44(me, wrapped.ciphertext)) as T
}

/** Derive the isolated AES-256 match key from NIP-44 conversation key + match id. */
export function deriveMatchKeyB64(conversationKey: Uint8Array, matchId: string, epoch = 1): string {
  const digest = sha256(
    concatBytes(conversationKey, utf8Bytes(`${DATING_MATCH_KEY_DOMAIN}|${matchId.toLowerCase()}|epoch:${Math.floor(epoch)}`)),
  )
  return bytesToB64(digest)
}

export function deriveMatchId(pubkeyA: string, pubkeyB: string): string {
  const pair = [pubkeyA.toLowerCase(), pubkeyB.toLowerCase()].sort().join('|')
  return `match_${sha256Hex(`nostr-pub/dating-match-id-v1|${pair}`).slice(0, 48)}`
}

export function encryptMatchBox(
  conversationKey: Uint8Array,
  matchId: string,
  epoch: number,
  value: unknown,
): Promise<EncryptedJsonBox> {
  const keyB64 = deriveMatchKeyB64(conversationKey, matchId, epoch)
  return encryptDatingJson(keyB64, value, `dating-match|${matchId}|${epoch}`)
}

export function decryptMatchBox<T = unknown>(
  conversationKey: Uint8Array,
  matchId: string,
  epoch: number,
  box: EncryptedJsonBox,
): Promise<T> {
  const keyB64 = deriveMatchKeyB64(conversationKey, matchId, epoch)
  return decryptDatingJson<T>(keyB64, box, `dating-match|${matchId}|${epoch}`)
}

export function bytesFromHex(hex: string): Uint8Array {
  return hexToBytes(hex)
}
