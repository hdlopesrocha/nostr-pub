/**
 * File sharing helpers (pure functions): names, byte formatting, binary chunk
 * framing for RTCDataChannel, browser download trigger and shared-tree
 * normalization for guests.
 *
 * Data channel payloads
 *   text frames   JSON control messages (files tree, file-request, file-start,
 *                 file-end, file-cancel, file-error, chat, …)
 *   binary frames [u32 transferId][u32 seq][<= 16 KiB payload] (big-endian)
 */
import type { FsNode } from './types'

export const FILE_CHUNK_SIZE = 16 * 1024
/** Pause sending while the data channel already buffers more than this. */
export const FILE_BUFFER_HIGH = 512 * 1024
/** Hard validation guard for incoming transfer metadata (the host's localStorage budget is lower). */
export const MAX_TRANSFER_BYTES = 16 * 1024 * 1024
export const MAX_FS_NODES = 300
export const FS_NAME_MAX = 80

const HEADER_BYTES = 8

/** Sanitize a downloadable file name (no path separators or control characters). */
export function sanitizeFileName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : ''
  const cleaned = s
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]+/g, '_')
    .trim()
    .slice(0, 180)
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'file'
}

/** Sanitize a node name inside the virtual file system. Returns '' when invalid. */
export function sanitizeFsName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : ''
  const cleaned = s
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, FS_NAME_MAX)
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return ''
  return cleaned
}

export function sanitizeMime(raw: unknown): string {
  if (typeof raw !== 'string') return 'application/octet-stream'
  const mime = raw.trim().toLowerCase()
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mime) ? mime : 'application/octet-stream'
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.floor(bytes)} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`
}

export function percentOf(done: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)))
}

/** Random non-zero 32-bit transfer identifier. */
export function randomTransferId(): number {
  const arr = new Uint32Array(1)
  crypto.getRandomValues(arr)
  return (arr[0] || 1) >>> 0
}

/** Encode one binary chunk frame: transferId (u32 BE) + seq (u32 BE) + payload. */
export function encodeFileChunk(transferId: number, seq: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(HEADER_BYTES + payload.byteLength)
  const view = new DataView(frame.buffer)
  view.setUint32(0, transferId >>> 0, false)
  view.setUint32(4, seq >>> 0, false)
  frame.set(payload, HEADER_BYTES)
  return frame
}

export interface DecodedFileChunk {
  transferId: number
  seq: number
  payload: Uint8Array
}

/** Decode a binary chunk frame. Returns null for malformed frames. */
export function decodeFileChunk(data: ArrayBuffer | ArrayBufferView): DecodedFileChunk | null {
  let bytes: Uint8Array
  if (data instanceof ArrayBuffer) {
    bytes = new Uint8Array(data)
  } else if (ArrayBuffer.isView(data)) {
    bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  } else {
    return null
  }
  if (bytes.byteLength < HEADER_BYTES) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    transferId: view.getUint32(0, false),
    seq: view.getUint32(4, false),
    payload: bytes.subarray(HEADER_BYTES),
  }
}

/** Create a Blob from bytes with an explicit MIME type. */
export function bytesToBlob(bytes: Uint8Array, mime: string): Blob {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Blob([copy], { type: mime || 'application/octet-stream' })
}

/** Base64-encode bytes in chunks safe for bridge / stack limits. */
export function bytesToBase64(bytes: Uint8Array): string {
  const step = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + step))
    for (let j = 0; j < slice.length; j++) binary += String.fromCharCode(slice[j])
  }
  return btoa(binary)
}

function browserAnchorDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = sanitizeFileName(filename)
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* ignore */
    }
  }, 60_000)
}

/**
 * Trigger a "Save file" download for a Blob. On Android the native bridge saves
 * the bytes to the device Downloads collection in chunks (WebView cannot write
 * blob: anchor downloads itself); browsers keep the regular anchor download.
 */
export function triggerBrowserDownload(blob: Blob, filename: string): void {
  const safeName = sanitizeFileName(filename)
  const bridge = typeof window !== 'undefined' ? window.NostrHallAndroid : undefined
  if (
    bridge &&
    typeof bridge.beginDownload === 'function' &&
    typeof bridge.appendDownloadChunk === 'function' &&
    typeof bridge.finishDownload === 'function'
  ) {
    const mime = blob.type || 'application/octet-stream'
    void (async () => {
      let started = false
      try {
        if (!bridge.beginDownload(safeName, mime)) throw new Error('Native download could not start')
        started = true
        const bytes = new Uint8Array(await blob.arrayBuffer())
        const chunkSize = 48 * 1024
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize))
          if (!bridge.appendDownloadChunk(bytesToBase64(chunk))) throw new Error('Native download write failed')
        }
        bridge.finishDownload()
      } catch {
        if (started) {
          try {
            bridge.abortDownload()
          } catch {
            /* ignore */
          }
        }
        if (typeof document !== 'undefined') browserAnchorDownload(blob, safeName)
      }
    })()
    return
  }
  browserAnchorDownload(blob, safeName)
}

function asTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

/**
 * Validate and sanitize a list of FS nodes (from localStorage or from a host's
 * `files` data-channel message). Enforces unique ids, valid parent folders,
 * no cycles, sanitized names and size limits.
 */
export function normalizeFsNodes(
  input: unknown,
  opts: { onlyShared?: boolean; maxNodes?: number } = {},
): FsNode[] {
  if (!Array.isArray(input)) return []
  const maxNodes = opts.maxNodes ?? MAX_FS_NODES
  const now = Date.now()
  const clean: FsNode[] = []
  const seenIds = new Set<string>()

  for (const raw of input) {
    if (clean.length >= maxNodes) break
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    if (typeof r.id !== 'string' || !/^[0-9a-f]{6,24}$/.test(r.id) || seenIds.has(r.id)) continue
    if (r.kind !== 'folder' && r.kind !== 'file') continue
    const name = sanitizeFsName(r.name)
    if (!name) continue
    const parentId = typeof r.parentId === 'string' && r.parentId ? r.parentId : null
    if (parentId === r.id) continue
    let size = 0
    if (r.kind === 'file') {
      if (typeof r.size !== 'number' || !Number.isFinite(r.size) || r.size < 0 || r.size > MAX_TRANSFER_BYTES) continue
      size = Math.floor(r.size)
    }
    const node: FsNode = {
      id: r.id,
      parentId,
      kind: r.kind,
      name,
      shared: opts.onlyShared ? true : r.shared !== false,
      size,
      mime: r.kind === 'file' ? sanitizeMime(r.mime) : '',
      createdAt: asTimestamp(r.createdAt, now),
      updatedAt: asTimestamp(r.updatedAt, now),
    }
    seenIds.add(node.id)
    clean.push(node)
  }

  // Keep only nodes whose parent chain consists of valid folders and is acyclic.
  const byId = new Map(clean.map((n) => [n.id, n]))
  const valid: FsNode[] = []
  for (const node of clean) {
    let ok = true
    if (node.parentId !== null) {
      const visited = new Set<string>([node.id])
      let current = byId.get(node.parentId)
      if (!current || current.kind !== 'folder') ok = false
      while (ok && current) {
        if (visited.has(current.id)) {
          ok = false
          break
        }
        visited.add(current.id)
        if (current.parentId === null) break
        const parent = byId.get(current.parentId)
        if (!parent || parent.kind !== 'folder') {
          ok = false
          break
        }
        current = parent
      }
    }
    if (ok) valid.push(node)
  }
  return valid
}
