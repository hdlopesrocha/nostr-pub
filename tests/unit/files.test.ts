import { describe, expect, it } from 'vitest'
import {
  FILE_CHUNK_SIZE,
  bytesToBase64,
  bytesToBlob,
  decodeFileChunk,
  encodeFileChunk,
  formatBytes,
  normalizeFsNodes,
  percentOf,
  randomTransferId,
  sanitizeFileName,
  sanitizeFsName,
  sanitizeMime,
} from '../../src/lib/files'

describe('file helpers', () => {
  it('sanitizes download and file-system names', () => {
    expect(sanitizeFileName('report final.pdf')).toBe('report final.pdf')
    expect(sanitizeFileName('../../etc/passwd')).toBe('.._.._etc_passwd')
    expect(sanitizeFileName('..')).toBe('file')
    expect(sanitizeFileName('a\u0000b\nc')).toBe('abc')
    expect(sanitizeFileName('x'.repeat(400))).toHaveLength(180)

    expect(sanitizeFsName('  My   Folder  ')).toBe('My Folder')
    expect(sanitizeFsName('a/b\\c')).toBe('a-b-c')
    expect(sanitizeFsName('..')).toBe('')
    expect(sanitizeFsName('   ')).toBe('')
    expect(sanitizeFsName('.')).toBe('')
    expect(sanitizeFsName('x'.repeat(200))).toHaveLength(80)
  })

  it('base64-encodes arbitrary bytes in chunks for the Android download bridge', () => {
    expect(bytesToBase64(new Uint8Array([]))).toBe('')
    expect(bytesToBase64(new TextEncoder().encode('Nostr Hall'))).toBe('Tm9zdHIgSGFsbA==')
    const large = new Uint8Array(100_000)
    for (let i = 0; i < large.length; i++) large[i] = i % 256
    const encoded = bytesToBase64(large)
    expect(encoded).toBe(Buffer.from(large).toString('base64'))
  })

  it('sanitizes MIME types and formats sizes/progress', () => {
    expect(sanitizeMime('Text/Plain')).toBe('text/plain')
    expect(sanitizeMime('application/octet-stream')).toBe('application/octet-stream')
    expect(sanitizeMime('nonsense')).toBe('application/octet-stream')
    expect(sanitizeMime(undefined)).toBe('application/octet-stream')
    expect(sanitizeMime('text/html; charset=utf-8')).toBe('application/octet-stream')
    expect(sanitizeMime('text/html\r\n')).toBe('text/html')

    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(999)).toBe('999 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(20 * 1024)).toBe('20 KB')
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB')
    expect(formatBytes(-5)).toBe('0 B')

    expect(percentOf(0, 100)).toBe(0)
    expect(percentOf(50, 100)).toBe(50)
    expect(percentOf(200, 100)).toBe(100)
    expect(percentOf(10, 0)).toBe(0)
  })

  it('generates non-zero 32-bit transfer ids', () => {
    for (let i = 0; i < 20; i++) {
      const id = randomTransferId()
      expect(Number.isInteger(id)).toBe(true)
      expect(id).toBeGreaterThan(0)
      expect(id).toBeLessThanOrEqual(0xffffffff)
    }
  })
})

describe('file chunk framing', () => {
  it('encodes and decodes binary frames with transferId, seq and payload', () => {
    const payload = new Uint8Array([1, 2, 3, 250, 251, 252])
    const frame = encodeFileChunk(0x01020304, 0xdeadbeef, payload)
    expect(frame.byteLength).toBe(8 + payload.byteLength)
    expect([...frame.subarray(0, 8)]).toEqual([1, 2, 3, 4, 0xde, 0xad, 0xbe, 0xef])

    const decoded = decodeFileChunk(frame.buffer)
    expect(decoded).not.toBeNull()
    expect(decoded!.transferId).toBe(0x01020304)
    expect(decoded!.seq).toBe(0xdeadbeef)
    expect([...decoded!.payload]).toEqual([...payload])
  })

  it('decodes frames received as views with a non-zero byteOffset', () => {
    const payload = new Uint8Array(32).map((_, i) => i * 7)
    const frame = encodeFileChunk(42, 7, payload)
    const padded = new Uint8Array(frame.byteLength + 5)
    padded.set(frame, 5)
    const view = padded.subarray(5)
    const decoded = decodeFileChunk(view)
    expect(decoded).not.toBeNull()
    expect(decoded!.transferId).toBe(42)
    expect(decoded!.seq).toBe(7)
    expect([...decoded!.payload]).toEqual([...payload])
  })

  it('rejects short or invalid frames and handles the maximum chunk size', () => {
    expect(decodeFileChunk(new Uint8Array(0))).toBeNull()
    expect(decodeFileChunk(new Uint8Array(7))).toBeNull()
    expect(decodeFileChunk(new Uint8Array(8))).not.toBeNull()
    expect(decodeFileChunk({} as unknown as ArrayBuffer)).toBeNull()

    const big = new Uint8Array(FILE_CHUNK_SIZE).fill(9)
    const decoded = decodeFileChunk(encodeFileChunk(1, 2, big))
    expect(decoded!.payload.byteLength).toBe(FILE_CHUNK_SIZE)
    expect(decoded!.payload[0]).toBe(9)
  })

  it('builds blobs preserving bytes', async () => {
    const bytes = new Uint8Array([0, 1, 2, 255])
    const blob = bytesToBlob(bytes, 'application/octet-stream')
    expect(blob.size).toBe(4)
    expect(blob.type).toBe('application/octet-stream')
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0, 1, 2, 255])
  })
})

describe('normalizeFsNodes (untrusted shared trees)', () => {
  const now = 1766000000000
  const folder = (id: string, parentId: string | null, name: string, shared = true) => ({
    id,
    parentId,
    kind: 'folder',
    name,
    shared,
    size: 0,
    mime: '',
    createdAt: now,
    updatedAt: now,
  })
  const file = (id: string, parentId: string | null, name: string, size = 10, shared = true) => ({
    id,
    parentId,
    kind: 'file',
    name,
    shared,
    size,
    mime: 'text/plain',
    createdAt: now,
    updatedAt: now,
  })

  it('keeps valid nodes and forces shared=true for guests', () => {
    const nodes = normalizeFsNodes(
      [folder('aaaaaa', null, 'Docs'), file('bbbbbb', 'aaaaaa', 'a.txt', 12, false)],
      { onlyShared: true },
    )
    expect(nodes).toHaveLength(2)
    expect(nodes.every((n) => n.shared)).toBe(true)
    expect(nodes[1].size).toBe(12)
  })

  it('drops invalid ids, kinds, names, oversized files, orphans and cycles', () => {
    const nodes = normalizeFsNodes([
      folder('aaaaaa', null, 'Good'),
      { ...folder('bad id!', null, 'Bad id') },
      { ...folder('cccccc', null, 'Bad kind'), kind: 'symlink' },
      folder('dddddd', null, '..'),
      file('eeeeee', 'aaaaaa', 'huge.bin', 999_999_999),
      file('ffffff', 'missing', 'orphan.txt', 5),
      file('111111', 'cccccc', 'under bad kind', 5),
      // cycle: a -> b -> a
      folder('ababab', 'bababa', 'A'),
      folder('bababa', 'ababab', 'B'),
      file('222222', 'ababab', 'in cycle.txt', 3),
      // self-parent
      folder('333333', '333333', 'Self'),
      file('444444', null, 'ok.txt', 7),
      file('444444', null, 'duplicate id.txt', 7),
    ])
    expect(nodes.map((n) => n.name)).toEqual(['Good', 'ok.txt'])
  })

  it('enforces maxNodes and rejects non-arrays', () => {
    expect(normalizeFsNodes('nope')).toEqual([])
    expect(normalizeFsNodes(null)).toEqual([])
    const many = Array.from({ length: 10 }, (_, i) => file(`a${String(i).padStart(5, '0')}`, null, `f${i}.txt`, 1))
    expect(normalizeFsNodes(many, { maxNodes: 4 })).toHaveLength(4)
  })
})
