/**
 * Application-level encrypted JPEG video frames for post conversations.
 *
 * Camera and screen-share frames travel through the same P2P relay tree as
 * encrypted audio, inside the existing `npub-audio` WebRTC data channel:
 *
 *   - Each JPEG frame is split into small chunks (<= 6 KB plaintext) so every
 *     packet stays safely below WebRTC data-channel message limits.
 *   - Every chunk is independently AES-256-GCM encrypted with the conversation
 *     media key. Relay peers only parse the 68-byte routing header, decrement
 *     the mutable TTL and forward ciphertext, so intermediate peers cannot see
 *     camera or screen content.
 *   - Packet version is 2 (distinct from PCM audio version 1); older clients
 *     ignore these binary messages and audio continues to work.
 *
 * Header layout (68 bytes):
 *   0..1   magic "NP"
 *   2      version (2)
 *   3      ttl (mutable by relays, not authenticated)
 *   4..35  streamId (32 bytes, speaker Nostr pubkey)
 *   36..39 sequence (uint32 BE, per sender media counter)
 *   40..43 timestamp low bits (uint32 BE)
 *   44     kind (1 = camera, 2 = screen)
 *   45..47 reserved (0)
 *   48..59 IV (12 bytes)
 *   60..61 chunkIndex (uint16 BE)
 *   62..63 chunkCount (uint16 BE)
 *   64..67 reserved (0)
 * followed by AES-GCM ciphertext + 16-byte tag of the JPEG chunk bytes.
 * AAD = bytes 0..2 + 4..67 (all immutable header fields including chunk info).
 */
import { bytesToHex, hexToBytes } from './crypto'

export type VideoKind = 'camera' | 'screen'

export const VIDEO_PACKET_VERSION = 2
export const VIDEO_PACKET_HEADER_BYTES = 68
export const VIDEO_PACKET_TAG_BYTES = 16
export const VIDEO_PACKET_MAGIC_0 = 0x4e
export const VIDEO_PACKET_MAGIC_1 = 0x50
export const VIDEO_CHUNK_BYTES = 6000
export const VIDEO_MAX_CHUNKS = 64
export const VIDEO_MAX_FRAME_BYTES = VIDEO_CHUNK_BYTES * VIDEO_MAX_CHUNKS
export const VIDEO_MAX_PACKET_BYTES = VIDEO_PACKET_HEADER_BYTES + VIDEO_CHUNK_BYTES + VIDEO_PACKET_TAG_BYTES

export const VIDEO_KIND_CAMERA = 1
export const VIDEO_KIND_SCREEN = 2

const HEX64_RE = /^[0-9a-f]{64}$/

export interface VideoPacketHeader {
  version: number
  ttl: number
  streamId: string
  seq: number
  timestampMs: number
  kind: VideoKind
  iv: Uint8Array
  chunkIndex: number
  chunkCount: number
  ciphertext: Uint8Array
  aad: Uint8Array
}

export interface VideoFrameSnapshot {
  streamId: string
  kind: VideoKind
  seq: number
  timestampMs: number
  blob: Blob
  url: string
  width: number
  height: number
  image: HTMLImageElement
  loaded: boolean
}

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle
  if (!s) throw new Error('WebCrypto is unavailable — encrypted video requires HTTPS or localhost')
  return s
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(out)
  else for (let i = 0; i < length; i++) out[i] = Math.floor(Math.random() * 256)
  return out
}

export function encodeVideoKind(kind: VideoKind): number {
  return kind === 'screen' ? VIDEO_KIND_SCREEN : VIDEO_KIND_CAMERA
}

export function decodeVideoKind(code: number): VideoKind | null {
  if (code === VIDEO_KIND_CAMERA) return 'camera'
  if (code === VIDEO_KIND_SCREEN) return 'screen'
  return null
}

export function buildVideoPacketAad(header: Uint8Array): Uint8Array {
  if (header.length < VIDEO_PACKET_HEADER_BYTES) throw new Error('Video packet header is too short')
  // immutable bytes: 0..2, 4..67 => exclude mutable TTL at index 3
  const aad = new Uint8Array(3 + (VIDEO_PACKET_HEADER_BYTES - 4))
  aad.set(header.subarray(0, 3), 0)
  aad.set(header.subarray(4, VIDEO_PACKET_HEADER_BYTES), 3)
  return aad
}

export function parseVideoPacketHeader(bytes: Uint8Array): VideoPacketHeader | null {
  if (!(bytes instanceof Uint8Array)) return null
  if (bytes.length < VIDEO_PACKET_HEADER_BYTES + VIDEO_PACKET_TAG_BYTES + 1) return null
  if (bytes.length > VIDEO_MAX_PACKET_BYTES) return null
  if (bytes[0] !== VIDEO_PACKET_MAGIC_0 || bytes[1] !== VIDEO_PACKET_MAGIC_1) return null
  if (bytes[2] !== VIDEO_PACKET_VERSION) return null
  const ttl = bytes[3]
  if (ttl < 1) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const streamId = bytesToHex(bytes.subarray(4, 36))
  if (!HEX64_RE.test(streamId)) return null
  const seq = view.getUint32(36, false)
  const timestampMs = view.getUint32(40, false)
  const kind = decodeVideoKind(bytes[44])
  if (!kind) return null
  const iv = bytes.slice(48, 60)
  const chunkIndex = view.getUint16(60, false)
  const chunkCount = view.getUint16(62, false)
  if (chunkCount < 1 || chunkCount > VIDEO_MAX_CHUNKS) return null
  if (chunkIndex >= chunkCount) return null
  const ciphertext = bytes.slice(VIDEO_PACKET_HEADER_BYTES)
  if (ciphertext.length <= VIDEO_PACKET_TAG_BYTES) return null
  if (ciphertext.length > VIDEO_CHUNK_BYTES + VIDEO_PACKET_TAG_BYTES) return null
  return {
    version: VIDEO_PACKET_VERSION,
    ttl,
    streamId,
    seq,
    timestampMs,
    kind,
    iv,
    chunkIndex,
    chunkCount,
    ciphertext,
    aad: buildVideoPacketAad(bytes.subarray(0, VIDEO_PACKET_HEADER_BYTES)),
  }
}

export interface PackVideoChunkInput {
  streamId: string
  kind: VideoKind
  seq: number
  timestampMs: number
  chunkIndex: number
  chunkCount: number
  chunk: Uint8Array
  ttl?: number
  key: CryptoKey
  iv?: Uint8Array
}

export async function packVideoChunk(input: PackVideoChunkInput): Promise<Uint8Array> {
  const streamId = input.streamId.toLowerCase()
  if (!HEX64_RE.test(streamId)) throw new Error('Invalid video stream id')
  if (!Number.isInteger(input.seq) || input.seq < 0 || input.seq > 0xffffffff) throw new Error('Invalid video sequence')
  if (!Number.isInteger(input.chunkCount) || input.chunkCount < 1 || input.chunkCount > VIDEO_MAX_CHUNKS) {
    throw new Error('Invalid video chunk count')
  }
  if (!Number.isInteger(input.chunkIndex) || input.chunkIndex < 0 || input.chunkIndex >= input.chunkCount) {
    throw new Error('Invalid video chunk index')
  }
  if (!(input.chunk instanceof Uint8Array) || input.chunk.length < 1 || input.chunk.length > VIDEO_CHUNK_BYTES) {
    throw new Error('Invalid video chunk size')
  }
  const iv = input.iv ?? randomBytes(12)
  if (iv.length !== 12) throw new Error('Video IV must be 12 bytes')
  const header = new Uint8Array(VIDEO_PACKET_HEADER_BYTES)
  const view = new DataView(header.buffer)
  header[0] = VIDEO_PACKET_MAGIC_0
  header[1] = VIDEO_PACKET_MAGIC_1
  header[2] = VIDEO_PACKET_VERSION
  const ttlRaw = Math.floor(input.ttl ?? 8)
  header[3] = Math.max(1, Math.min(255, Number.isFinite(ttlRaw) ? ttlRaw : 8))
  header.set(hexToBytes(streamId), 4)
  view.setUint32(36, input.seq >>> 0, false)
  view.setUint32(40, (input.timestampMs >>> 0) || 0, false)
  header[44] = encodeVideoKind(input.kind)
  header.set(iv, 48)
  view.setUint16(60, input.chunkIndex, false)
  view.setUint16(62, input.chunkCount, false)
  const aad = buildVideoPacketAad(header)
  const encrypted = await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: 128 },
    input.key,
    input.chunk as BufferSource,
  )
  const out = new Uint8Array(VIDEO_PACKET_HEADER_BYTES + encrypted.byteLength)
  out.set(header, 0)
  out.set(new Uint8Array(encrypted), VIDEO_PACKET_HEADER_BYTES)
  return out
}

export interface OpenedVideoChunk {
  header: VideoPacketHeader
  chunk: Uint8Array
}

export async function openVideoChunk(bytes: Uint8Array, key: CryptoKey): Promise<OpenedVideoChunk | null> {
  const header = parseVideoPacketHeader(bytes)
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
    if (plain.byteLength < 1 || plain.byteLength > VIDEO_CHUNK_BYTES) return null
    return { header, chunk: new Uint8Array(plain) }
  } catch {
    return null
  }
}

/** Relay operation: decrement mutable TTL and return a forwardable ciphertext copy. */
export function forwardVideoPacket(bytes: Uint8Array): Uint8Array | null {
  const header = parseVideoPacketHeader(bytes)
  if (!header || header.ttl <= 1) return null
  const copy = bytes.slice()
  copy[3] = header.ttl - 1
  return copy
}

export function splitVideoFrame(frameBytes: Uint8Array): Uint8Array[] {
  if (!(frameBytes instanceof Uint8Array) || frameBytes.length < 1) throw new Error('Video frame is empty')
  if (frameBytes.length > VIDEO_MAX_FRAME_BYTES) throw new Error('Video frame is too large')
  const chunks: Uint8Array[] = []
  for (let offset = 0; offset < frameBytes.length; offset += VIDEO_CHUNK_BYTES) {
    chunks.push(frameBytes.slice(offset, Math.min(frameBytes.length, offset + VIDEO_CHUNK_BYTES)))
  }
  return chunks
}

export function concatVideoChunks(chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

export function isVideoPacket(bytes: Uint8Array): boolean {
  return (
    bytes instanceof Uint8Array &&
    bytes.length >= VIDEO_PACKET_HEADER_BYTES + VIDEO_PACKET_TAG_BYTES &&
    bytes[0] === VIDEO_PACKET_MAGIC_0 &&
    bytes[1] === VIDEO_PACKET_MAGIC_1 &&
    bytes[2] === VIDEO_PACKET_VERSION
  )
}

/** Sliding-window duplicate/loop detector keyed by stream + kind + frame + chunk. */
export class VideoPacketDeduper {
  private readonly frames = new Map<string, { set: Set<number>; order: number[] }>()
  private readonly maxFrames: number
  private readonly maxPerFrame: number

  constructor(maxFrames = 512, maxPerFrame = VIDEO_MAX_CHUNKS) {
    this.maxFrames = maxFrames
    this.maxPerFrame = maxPerFrame
  }

  accept(streamId: string, kind: VideoKind, seq: number, chunkIndex: number): boolean {
    const key = `${streamId.toLowerCase()}:${kind}:${seq}`
    let entry = this.frames.get(key)
    if (!entry) {
      entry = { set: new Set(), order: [] }
      this.frames.set(key, entry)
      if (this.frames.size > this.maxFrames) {
        const oldest = this.frames.keys().next().value
        if (oldest !== undefined && oldest !== key) this.frames.delete(oldest)
      }
    }
    if (entry.set.has(chunkIndex)) return false
    entry.set.add(chunkIndex)
    entry.order.push(chunkIndex)
    if (entry.order.length > this.maxPerFrame) {
      const evicted = entry.order.shift()
      if (evicted !== undefined) entry.set.delete(evicted)
    }
    return true
  }

  has(streamId: string, kind: VideoKind, seq: number, chunkIndex: number): boolean {
    return this.frames.get(`${streamId.toLowerCase()}:${kind}:${seq}`)?.set.has(chunkIndex) ?? false
  }

  clear(): void {
    this.frames.clear()
  }
}
