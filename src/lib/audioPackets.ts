/**
 * Application-level encrypted audio packets for the multi-hop P2P audio tree.
 *
 * Standard WebRTC audio tracks are decrypted/decoded between peer connections,
 * so an intermediate WebRTC peer that forwards a track would be able to listen.
 * For relay hops we therefore send small 16 kHz mono PCM frames inside WebRTC
 * data channels, encrypted end-to-end with AES-256-GCM using a conversation
 * media key. Relay peers parse only the routing header (stream id, sequence,
 * timestamp, TTL) and forward the ciphertext untouched; they cannot decrypt it.
 *
 * Header layout (60 bytes):
 *   0..1   magic "NP"
 *   2      version (1)
 *   3      ttl (mutable by relays, not authenticated)
 *   4..35  streamId (32 bytes, speaker Nostr pubkey)
 *   36..39 sequence (uint32 BE)
 *   40..43 timestamp low bits (uint32 BE)
 *   44..47 reserved (0)
 *   48..59 IV (12 bytes)
 * followed by AES-GCM ciphertext + 16-byte auth tag of little-endian Int16 PCM.
 * AAD = bytes 0..2 + 4..59 (all immutable header fields including IV).
 */
import { bytesToHex, hexToBytes } from './crypto'

export const AUDIO_PACKET_VERSION = 1
export const AUDIO_PACKET_HEADER_BYTES = 60
export const AUDIO_PACKET_TAG_BYTES = 16
export const AUDIO_PACKET_MAGIC_0 = 0x4e
export const AUDIO_PACKET_MAGIC_1 = 0x50
export const AUDIO_MAX_TTL = 8
export const AUDIO_SAMPLE_RATE = 16_000

export interface AudioPacketHeader {
  version: number
  ttl: number
  streamId: string
  seq: number
  timestampMs: number
  iv: Uint8Array
  ciphertext: Uint8Array
  aad: Uint8Array
}

export interface AudioMediaKey {
  raw: Uint8Array
  cryptoKey: CryptoKey
}

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle
  if (!s) throw new Error('WebCrypto is unavailable — encrypted audio requires HTTPS or localhost')
  return s
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(out)
  else for (let i = 0; i < length; i++) out[i] = Math.floor(Math.random() * 256)
  return out
}

export async function importAudioMediaKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 32) throw new Error('Audio media key must be 32 bytes')
  return subtle().importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function generateAudioMediaKey(): Promise<AudioMediaKey> {
  const raw = randomBytes(32)
  return { raw, cryptoKey: await importAudioMediaKey(raw) }
}

export async function importAudioMediaKeyHex(hex: string): Promise<AudioMediaKey> {
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('Invalid audio media key')
  const raw = hexToBytes(hex.toLowerCase())
  return { raw, cryptoKey: await importAudioMediaKey(raw) }
}

export function buildAudioPacketAad(header: Uint8Array): Uint8Array {
  // immutable bytes: 0..2, 4..47, 48..59 (IV) => exclude ttl byte at index 3
  const aad = new Uint8Array(3 + 44 + 12)
  aad.set(header.subarray(0, 3), 0)
  aad.set(header.subarray(4, 60), 3)
  return aad
}

export function parseAudioPacketHeader(bytes: Uint8Array): AudioPacketHeader | null {
  if (!(bytes instanceof Uint8Array)) return null
  if (bytes.length < AUDIO_PACKET_HEADER_BYTES + AUDIO_PACKET_TAG_BYTES) return null
  if (bytes[0] !== AUDIO_PACKET_MAGIC_0 || bytes[1] !== AUDIO_PACKET_MAGIC_1) return null
  const version = bytes[2]
  if (version !== AUDIO_PACKET_VERSION) return null
  const ttl = bytes[3]
  if (ttl < 1) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const streamId = bytesToHex(bytes.subarray(4, 36))
  if (!/^[0-9a-f]{64}$/.test(streamId)) return null
  const seq = view.getUint32(36, false)
  const timestampMs = view.getUint32(40, false)
  const iv = bytes.slice(48, 60)
  const ciphertext = bytes.slice(AUDIO_PACKET_HEADER_BYTES)
  if (ciphertext.length < AUDIO_PACKET_TAG_BYTES) return null
  return {
    version,
    ttl,
    streamId,
    seq,
    timestampMs,
    iv,
    ciphertext,
    aad: buildAudioPacketAad(bytes.subarray(0, AUDIO_PACKET_HEADER_BYTES)),
  }
}

export interface PackAudioPacketInput {
  streamId: string
  seq: number
  timestampMs?: number
  ttl?: number
  pcm: Int16Array
  key: CryptoKey
  iv?: Uint8Array
}

export async function packAudioPacket(input: PackAudioPacketInput): Promise<Uint8Array> {
  if (!/^[0-9a-f]{64}$/i.test(input.streamId)) throw new Error('Invalid audio stream id')
  if (!Number.isInteger(input.seq) || input.seq < 0 || input.seq > 0xffffffff) throw new Error('Invalid audio sequence')
  if (!(input.pcm instanceof Int16Array) || input.pcm.length === 0) throw new Error('Audio frame is empty')
  const iv = input.iv ?? randomBytes(12)
  if (iv.length !== 12) throw new Error('Audio IV must be 12 bytes')
  const header = new Uint8Array(AUDIO_PACKET_HEADER_BYTES)
  const view = new DataView(header.buffer)
  header[0] = AUDIO_PACKET_MAGIC_0
  header[1] = AUDIO_PACKET_MAGIC_1
  header[2] = AUDIO_PACKET_VERSION
  header[3] = Math.max(1, Math.min(255, Math.floor(input.ttl ?? AUDIO_MAX_TTL)))
  header.set(hexToBytes(input.streamId.toLowerCase()), 4)
  view.setUint32(36, input.seq >>> 0, false)
  const ts = ((input.timestampMs ?? Date.now()) >>> 0)
  view.setUint32(40, ts, false)
  view.setUint32(44, 0, false)
  header.set(iv, 48)
  const aad = buildAudioPacketAad(header)
  const plain = new Uint8Array(input.pcm.length * 2)
  const plainView = new DataView(plain.buffer)
  for (let i = 0; i < input.pcm.length; i++) plainView.setInt16(i * 2, input.pcm[i], true)
  const encrypted = await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: 128 },
    input.key,
    plain as BufferSource,
  )
  const out = new Uint8Array(AUDIO_PACKET_HEADER_BYTES + encrypted.byteLength)
  out.set(header, 0)
  out.set(new Uint8Array(encrypted), AUDIO_PACKET_HEADER_BYTES)
  return out
}

export interface OpenedAudioPacket {
  streamId: string
  seq: number
  timestampMs: number
  ttl: number
  pcm: Int16Array
}

export async function openAudioPacket(bytes: Uint8Array, key: CryptoKey): Promise<OpenedAudioPacket | null> {
  const header = parseAudioPacketHeader(bytes)
  if (!header) return null
  try {
    const plain = await subtle().decrypt(
      {
        name: 'AES-GCM',
        iv: header.iv as BufferSource,
        additionalData: header.aad as BufferSource,
        tagLength: 128,
      },
      key,
      header.ciphertext as BufferSource,
    )
    if (plain.byteLength === 0 || plain.byteLength % 2 !== 0) return null
    const view = new DataView(plain)
    const pcm = new Int16Array(plain.byteLength / 2)
    for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(i * 2, true)
    return {
      streamId: header.streamId,
      seq: header.seq,
      timestampMs: header.timestampMs,
      ttl: header.ttl,
      pcm,
    }
  } catch {
    return null
  }
}

/** Relay operation: decrement TTL and return a forwardable copy without decrypting. */
export function forwardAudioPacket(bytes: Uint8Array): Uint8Array | null {
  const header = parseAudioPacketHeader(bytes)
  if (!header || header.ttl <= 1) return null
  const copy = bytes.slice()
  copy[3] = header.ttl - 1
  return copy
}

/** Sliding-window duplicate/loop detector keyed by stream id + sequence number. */
export class AudioPacketDeduper {
  private readonly seen = new Map<string, { set: Set<number>; order: number[] }>()
  private readonly maxPerStream: number
  private readonly maxStreams: number

  constructor(maxPerStream = 2048, maxStreams = 64) {
    this.maxPerStream = maxPerStream
    this.maxStreams = maxStreams
  }

  /** Returns true for a new packet and records it; false for duplicates/replays. */
  accept(streamId: string, seq: number): boolean {
    const key = streamId.toLowerCase()
    let entry = this.seen.get(key)
    if (!entry) {
      entry = { set: new Set(), order: [] }
      this.seen.set(key, entry)
      if (this.seen.size > this.maxStreams) {
        const oldest = this.seen.keys().next().value
        if (oldest !== undefined && oldest !== key) this.seen.delete(oldest)
      }
    }
    if (entry.set.has(seq)) return false
    entry.set.add(seq)
    entry.order.push(seq)
    if (entry.order.length > this.maxPerStream) {
      const evicted = entry.order.shift()
      if (evicted !== undefined) entry.set.delete(evicted)
    }
    return true
  }

  has(streamId: string, seq: number): boolean {
    return this.seen.get(streamId.toLowerCase())?.set.has(seq) ?? false
  }

  clear(): void {
    this.seen.clear()
  }
}

export function pcm16BytesToArray(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(pcm.length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < pcm.length; i++) view.setInt16(i * 2, pcm[i], true)
  return out
}
