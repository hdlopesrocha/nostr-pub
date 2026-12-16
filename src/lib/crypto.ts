/**
 * Password-based encryption for private offers, answers and signals.
 *
 * Envelope (JSON):
 *   { v: 1, alg: "AES-256-GCM", kdf: "PBKDF2-SHA-256", iter, salt, iv, ct }
 * All binary values are standard base64. A fresh random 16-byte salt and
 * 12-byte IV are generated for every encrypted payload.
 */

export const PBKDF2_ITERATIONS = 210_000

export interface EncryptedEnvelope {
  v: 1
  alg: 'AES-256-GCM'
  kdf: 'PBKDF2-SHA-256'
  iter: number
  salt: string
  iv: string
  ct: string
}

export class WrongPasswordError extends Error {
  constructor(message = 'Wrong password or corrupted data') {
    super(message)
    this.name = 'WrongPasswordError'
  }
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0')
  return out
}

export function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error('Invalid hex string')
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
    if (Number.isNaN(byte)) throw new Error('Invalid hex string')
    out[i] = byte
  }
  return out
}

export function bytesToB64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function b64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle
  if (!s) {
    throw new Error('WebCrypto is unavailable. Use HTTPS or localhost to enable encrypted rooms.')
  }
  return s
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  globalThis.crypto.getRandomValues(out)
  return out
}

const keyCache = new Map<string, Promise<CryptoKey>>()
const KEY_CACHE_LIMIT = 64

function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  // Cache by a digest-free composite key; the password never leaves memory.
  const cacheId = `${iterations}:${bytesToB64(salt)}:${password}`
  const cached = keyCache.get(cacheId)
  if (cached) return cached
  const promise = (async () => {
    const material = await subtle().importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
      'deriveKey',
    ])
    return subtle().deriveKey(
      { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  })()
  keyCache.set(cacheId, promise)
  if (keyCache.size > KEY_CACHE_LIMIT) {
    const first = keyCache.keys().next().value
    if (first !== undefined) keyCache.delete(first)
  }
  promise.catch(() => keyCache.delete(cacheId))
  return promise
}

export async function encryptJSON(value: unknown, password: string): Promise<string> {
  if (!password) throw new Error('A password is required for encryption')
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = await deriveKey(password, salt, PBKDF2_ITERATIONS)
  const plaintext = new TextEncoder().encode(JSON.stringify(value))
  const ciphertext = await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, plaintext)
  const envelope: EncryptedEnvelope = {
    v: 1,
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA-256',
    iter: PBKDF2_ITERATIONS,
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    ct: bytesToB64(new Uint8Array(ciphertext)),
  }
  return JSON.stringify(envelope)
}

export function isEnvelopeString(content: string): boolean {
  try {
    const parsed = JSON.parse(content) as Partial<EncryptedEnvelope>
    return (
      !!parsed &&
      parsed.v === 1 &&
      parsed.alg === 'AES-256-GCM' &&
      parsed.kdf === 'PBKDF2-SHA-256' &&
      typeof parsed.salt === 'string' &&
      typeof parsed.iv === 'string' &&
      typeof parsed.ct === 'string' &&
      typeof parsed.iter === 'number'
    )
  } catch {
    return false
  }
}

export async function decryptJSON<T = unknown>(content: string, password: string): Promise<T> {
  if (!password) throw new WrongPasswordError('A password is required to decrypt this payload')
  let envelope: EncryptedEnvelope
  try {
    envelope = JSON.parse(content) as EncryptedEnvelope
  } catch {
    throw new WrongPasswordError('Encrypted payload is malformed')
  }
  if (
    !envelope ||
    envelope.v !== 1 ||
    envelope.alg !== 'AES-256-GCM' ||
    envelope.kdf !== 'PBKDF2-SHA-256' ||
    !Number.isFinite(envelope.iter) ||
    envelope.iter < 10_000 ||
    envelope.iter > 2_000_000 ||
    typeof envelope.salt !== 'string' ||
    typeof envelope.iv !== 'string' ||
    typeof envelope.ct !== 'string'
  ) {
    throw new WrongPasswordError('Unsupported or malformed encryption envelope')
  }
  try {
    const salt = b64ToBytes(envelope.salt)
    const iv = b64ToBytes(envelope.iv)
    const key = await deriveKey(password, salt, envelope.iter)
    const plaintext = await subtle().decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      b64ToBytes(envelope.ct) as BufferSource,
    )
    return JSON.parse(new TextDecoder().decode(plaintext)) as T
  } catch (err) {
    if (err instanceof WrongPasswordError) throw err
    throw new WrongPasswordError()
  }
}
