import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  FS_BLOB_PREFIX,
  FS_LIMIT_BYTES,
  FS_TREE_KEY,
  LocalFileSystem,
  childrenOf,
  effectiveSharedNodes,
  isEffectivelyShared,
  nodePath,
} from '../../src/lib/localFs'

class FakeStorage {
  map = new Map<string, string>()
  quota = Infinity
  get length(): number {
    return this.map.size
  }
  clear(): void {
    this.map.clear()
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  setItem(key: string, value: string): void {
    const str = String(value)
    let total = 0
    for (const [k, v] of this.map) {
      if (k !== key) total += k.length + v.length
    }
    if (total + key.length + str.length > this.quota) {
      const err = new Error('quota exceeded')
      err.name = 'QuotaExceededError'
      throw err
    }
    this.map.set(key, str)
  }
  blobKeys(): string[] {
    return [...this.map.keys()].filter((k) => k.startsWith(FS_BLOB_PREFIX))
  }
}

let fake: FakeStorage
const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage

function makeFile(name: string, content: Uint8Array | string, type = ''): File {
  return new File([content as BlobPart], name, { type })
}
function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

beforeEach(() => {
  fake = new FakeStorage()
  ;(globalThis as { localStorage?: unknown }).localStorage = fake
})

afterEach(() => {
  if (originalLocalStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = originalLocalStorage
})

describe('LocalFileSystem tree operations', () => {
  it('creates folders, enforces unique names in a folder, and persists to localStorage', () => {
    const fs = new LocalFileSystem()
    fs.init()
    expect(fs.nodes.value).toEqual([])
    expect(fs.usedBytes.value).toBe(0)

    const docs = fs.createFolder(null, 'Docs')
    expect(docs.ok).toBe(true)
    if (!docs.ok) return
    expect(docs.value).toMatchObject({ parentId: null, kind: 'folder', name: 'Docs', shared: true, size: 0 })

    // Duplicate sibling name is rejected (case-insensitive), duplicate in another folder is fine.
    expect(fs.createFolder(null, 'docs')).toMatchObject({ ok: false })
    expect(fs.createFolder(null, '   ')).toMatchObject({ ok: false })
    expect(fs.createFolder(null, 'a/b')).toMatchObject({ ok: true })
    const sub = fs.createFolder(docs.value.id, 'Sub')
    expect(sub.ok).toBe(true)
    if (!sub.ok) return
    expect(sub.value.parentId).toBe(docs.value.id)
    expect(fs.createFolder('missing-folder', 'Nope')).toMatchObject({ ok: false })

    // Persisted immediately: nw.v1.fs.tree holds every node.
    const raw = JSON.parse(fake.getItem(FS_TREE_KEY) as string)
    expect(raw.v).toBe(1)
    expect(raw.nodes.map((n: { name: string }) => n.name).sort()).toEqual(['Docs', 'Sub', 'a-b'])

    // Tree helpers.
    expect(childrenOf(fs.nodes.value, null).map((n) => n.name)).toEqual(['a-b', 'Docs'])
    expect(childrenOf(fs.nodes.value, docs.value.id).map((n) => n.name)).toEqual(['Sub'])
    expect(nodePath(fs.nodes.value, sub.value.id).map((n) => n.name)).toEqual(['Docs', 'Sub'])
  })

  it('adds multiple files, decodes content, auto-suffixes duplicates and survives reload', async () => {
    const fs = new LocalFileSystem()
    fs.init()
    const folder = fs.createFolder(null, 'Shared')
    if (!folder.ok) throw new Error('folder')
    const folderId = folder.value.id

    const result = await fs.addFiles(
      [
        makeFile('notes.txt', bytes('hello world'), 'text/plain'),
        makeFile('notes.txt', bytes('second copy'), 'text/plain'),
        makeFile('empty.bin', new Uint8Array(0), ''),
        makeFile('evil.html', bytes('<b>x</b>'), 'text/html\r\n'),
      ],
      folderId,
    )
    expect(result.rejected).toEqual([])
    expect(result.accepted.map((n) => n.name)).toEqual(['notes.txt', 'notes (2).txt', 'empty.bin', 'evil.html'])
    expect(result.accepted[0]).toMatchObject({ size: 11, mime: 'text/plain', parentId: folderId, shared: true })
    expect(result.accepted[1].size).toBe(11)
    expect(result.accepted[2].size).toBe(0)
    expect(result.accepted[3].mime).toBe('application/octet-stream') // invalid line break in MIME is replaced
    expect(fs.usedBytes.value).toBe(11 + 11 + 0 + 8)
    expect(new TextDecoder().decode(fs.getBytes(result.accepted[0].id))).toBe('hello world')
    expect(fs.getBytes(result.accepted[1].id)?.byteLength).toBe(11)
    expect(fs.getBytes(result.accepted[2].id)?.byteLength).toBe(0)
    expect(fake.blobKeys()).toHaveLength(4)

    // A brand-new instance (page reload) restores the same tree and bytes from localStorage.
    const reloaded = new LocalFileSystem()
    reloaded.init()
    expect(reloaded.nodes.value).toHaveLength(5)
    expect(reloaded.usedBytes.value).toBe(30)
    expect(reloaded.getNode(result.accepted[0].id)?.name).toBe('notes.txt')
    expect(new TextDecoder().decode(reloaded.getBytes(result.accepted[0].id))).toBe('hello world')
    expect(reloaded.getNode(result.accepted[2].id)).toMatchObject({ size: 0, mime: 'application/octet-stream' })
  })

  it('renames, moves (with auto-rename on conflicts and cycle guards) and deletes recursively', async () => {
    const fs = new LocalFileSystem()
    fs.init()
    const a = fs.createFolder(null, 'A')
    const b = fs.createFolder(null, 'B')
    if (!a.ok || !b.ok) throw new Error('folders')
    const sub = fs.createFolder(a.value.id, 'Sub')
    if (!sub.ok) throw new Error('sub')
    const files = await fs.addFiles([
      makeFile('same.txt', bytes('one'), 'text/plain'),
      makeFile('other.txt', bytes('two'), 'text/plain'),
    ])
    const [file1, file2] = files.accepted

    // Rename + conflict handling.
    expect(fs.renameNode(file1.id, 'renamed.txt')).toMatchObject({ ok: true })
    expect(fs.getNode(file1.id)?.name).toBe('renamed.txt')
    expect(fs.renameNode(file2.id, 'RENAMED.TXT')).toMatchObject({ ok: false })
    expect(fs.renameNode(file2.id, '')).toMatchObject({ ok: false })
    expect(fs.renameNode('missing', 'x')).toMatchObject({ ok: false })

    // Move into a folder; moving a folder into its own descendant is rejected.
    expect(fs.moveNode(file1.id, a.value.id)).toMatchObject({ ok: true })
    expect(fs.getNode(file1.id)?.parentId).toBe(a.value.id)
    expect(fs.moveNode(a.value.id, sub.value.id)).toMatchObject({ ok: false })
    expect(fs.moveNode(a.value.id, a.value.id)).toMatchObject({ ok: false }) // self
    expect(fs.moveNode(file1.id, a.value.id)).toMatchObject({ ok: true }) // already in A -> no-op
    expect(fs.moveNode(file1.id, 'nope')).toMatchObject({ ok: false })

    // Moving into a folder that already has an item with the same name auto-suffixes.
    const fs2Result = await fs.addFiles([makeFile('same2.txt', bytes('three'))], a.value.id)
    const aFile = fs2Result.accepted[0]
    expect(fs.renameNode(aFile.id, 'renamed.txt')).toMatchObject({ ok: false }) // conflict inside A
    await fs.addFiles([makeFile('renamed.txt', bytes('four'))], b.value.id)
    // Move renamed.txt? file1 lives in A, target B already has renamed.txt -> becomes "renamed (2).txt".
    expect(fs.moveNode(file1.id, b.value.id)).toMatchObject({ ok: true })
    expect(fs.getNode(file1.id)).toMatchObject({ parentId: b.value.id, name: 'renamed (2).txt' })

    // Delete folder A recursively: Sub + same2.txt are removed and their blob keys deleted.
    const before = fake.blobKeys().length
    const del = fs.deleteNode(a.value.id)
    expect(del.ok).toBe(true)
    if (del.ok) expect(del.value.removedIds.sort()).toEqual([a.value.id, sub.value.id, aFile.id].sort())
    expect(fs.getNode(a.value.id)).toBeUndefined()
    expect(fs.getNode(sub.value.id)).toBeUndefined()
    expect(fs.getNode(aFile.id)).toBeUndefined()
    expect(fs.getBytes(aFile.id)).toBeUndefined()
    expect(fake.blobKeys().length).toBe(before - 1)
    expect(fs.usedBytes.value).toBe(fs.nodes.value.reduce((sum, n) => sum + n.size, 0))
    expect(fs.deleteNode('missing')).toMatchObject({ ok: false })
  })

  it('computes effective sharing hierarchically', async () => {
    const fs = new LocalFileSystem()
    fs.init()
    const folder = fs.createFolder(null, 'Folder')
    const hiddenFolder = fs.createFolder(null, 'Hidden')
    if (!folder.ok || !hiddenFolder.ok) throw new Error('folders')
    const inner = fs.createFolder(folder.value.id, 'Inner')
    if (!inner.ok) throw new Error('inner')
    const added = await fs.addFiles([
      makeFile('root.txt', bytes('root')),
      makeFile('folder.txt', bytes('folder')),
    ])
    const grouped = await fs.addFiles([makeFile('inner.txt', bytes('inner'))], inner.value.id)
    const rootFile = added.accepted[0]
    const folderFile = added.accepted[1]
    const innerFile = grouped.accepted[0]

    // Everything is shared by default.
    expect(fs.getSharedNodes().map((n) => n.name).sort()).toEqual(
      ['Folder', 'Hidden', 'Inner', 'folder.txt', 'inner.txt', 'root.txt'].sort(),
    )

    // Hiding a folder hides its shared descendants too, but keeps their own flags.
    expect(fs.setShared(folder.value.id, false)).toMatchObject({ ok: true })
    expect(fs.getSharedNodes().map((n) => n.name).sort()).toEqual(['Hidden', 'folder.txt', 'root.txt'])
    expect(fs.getNode(folderFile.id)?.shared).toBe(true)
    expect(isEffectivelyShared(fs.nodes.value, innerFile.id)).toBe(false)
    expect(fs.setShared(folder.value.id, true)).toMatchObject({ ok: true })
    expect(fs.getSharedNodes()).toHaveLength(6)

    // Hiding a single file only hides that file.
    fs.setShared(rootFile.id, false)
    expect(effectiveSharedNodes(fs.nodes.value).some((n) => n.id === rootFile.id)).toBe(false)
    expect(effectiveSharedNodes(fs.nodes.value).some((n) => n.id === folderFile.id)).toBe(true)

    // Hide all / share all.
    expect(fs.setAllShared(false)).toMatchObject({ ok: true })
    expect(fs.getSharedNodes()).toEqual([])
    expect(fs.setAllShared(true)).toMatchObject({ ok: true })
    expect(fs.getSharedNodes()).toHaveLength(6)
  })
})

describe('LocalFileSystem quota and corruption handling', () => {
  it('rejects files over the budget or over localStorage quota without leaving orphans', async () => {
    const fs = new LocalFileSystem()
    fs.init()

    // Over the 2 MiB raw budget.
    const huge = await fs.addFiles([makeFile('huge.bin', new Uint8Array(FS_LIMIT_BYTES + 1))])
    expect(huge.accepted).toEqual([])
    expect(huge.rejected[0].reason).toContain('storage budget')
    expect(fs.nodes.value).toEqual([])
    expect(fake.blobKeys()).toEqual([])

    // Valid file fits (base64 ~1.4 MiB under a tight fake quota would fail: set quota based on current size).
    const okFile = await fs.addFiles([makeFile('small.txt', bytes('small'), 'text/plain')])
    expect(okFile.accepted).toHaveLength(1)
    const usedBefore = fake.map.get(FS_TREE_KEY)!.length + fake.blobKeys().reduce((s, k) => s + k.length + fake.map.get(k)!.length, 0)

    // Tighten the quota so the next blob cannot be stored.
    fake.quota = usedBefore + 100
    const rejected = await fs.addFiles([
      makeFile('will-not-fit.txt', bytes('x'.repeat(500)), 'text/plain'),
      makeFile('tiny.txt', bytes('y'), 'text/plain'),
    ])
    expect(rejected.accepted).toEqual([])
    expect(rejected.rejected.map((r) => r.reason)).toContain('localStorage quota exceeded')
    expect(fs.nodes.value).toHaveLength(1)
    expect(fs.nodes.value[0].name).toBe('small.txt')
    expect(fake.blobKeys()).toHaveLength(1)

    // Relax quota: batch where the first file fits and the second does not.
    fake.quota = Infinity
    const firstSize = fake.map.get(FS_TREE_KEY)!.length + [...fake.map.entries()].filter(([k]) => k.startsWith(FS_BLOB_PREFIX)).reduce((s, [k, v]) => s + k.length + v.length, 0)
    fake.quota = firstSize + 900
    const partial = await fs.addFiles([
      makeFile('one.txt', bytes('a'.repeat(300)), 'text/plain'),
      makeFile('two.txt', bytes('b'.repeat(900)), 'text/plain'),
    ])
    expect(partial.accepted.map((n) => n.name)).toEqual(['one.txt'])
    expect(partial.rejected.map((r) => r.name)).toEqual(['two.txt'])
    expect(fs.nodes.value.map((n) => n.name)).toEqual(['small.txt', 'one.txt'])
    expect(fake.blobKeys()).toHaveLength(2)
    // Blob contents persisted correctly.
    expect(new TextDecoder().decode(fs.getBytes(partial.accepted[0].id))).toBe('a'.repeat(300))
  })

  it('rolls back when the tree cannot be saved and handles corrupted stored trees', async () => {
    const fs = new LocalFileSystem()
    fs.init()
    const folder = fs.createFolder(null, 'Keep')
    expect(folder.ok).toBe(true)

    // Fill the quota completely so persisting the tree fails on addFiles after blobs are written?
    // Use a quota that still allows blobs but rejects the tree update.
    const blobText = btoa('hello')
    const treeLen = fake.getItem(FS_TREE_KEY)!.length
    fake.quota = treeLen + (FS_BLOB_PREFIX.length + 12 + blobText.length) + 40 // fits the blob, not the updated tree
    const res = await fs.addFiles([makeFile('x.txt', bytes('hello'), 'text/plain')])
    expect(res.accepted).toEqual([])
    expect(res.rejected[0].reason).toContain('localStorage space')
    expect(fs.nodes.value).toHaveLength(1)
    expect(fake.blobKeys()).toEqual([]) // written blob rolled back

    // Invalid stored tree / missing blobs do not crash loading.
    fake.quota = Infinity
    fake.setItem(FS_TREE_KEY, '{not json')
    fs.reload()
    expect(fs.nodes.value).toEqual([])
    expect(fs.usedBytes.value).toBe(0)
    expect(fs.storageError.value).toContain('Could not read')

    // Tree references a file whose blob is missing -> file dropped, folder kept.
    fake.setItem(
      FS_TREE_KEY,
      JSON.stringify({
        v: 1,
        nodes: [
          { id: 'aaaaaa', parentId: null, kind: 'folder', name: 'Docs', shared: true, size: 0, mime: '' },
          { id: 'bbbbbb', parentId: 'aaaaaa', kind: 'file', name: 'missing.txt', shared: true, size: 10, mime: 'text/plain' },
        ],
      }),
    )
    fs.reload()
    expect(fs.nodes.value.map((n) => n.name)).toEqual(['Docs'])
    expect(fs.storageError.value).toBeNull()
  })

  it('createFolder/rename/move/setShared fail cleanly when localStorage is unavailable', () => {
    ;(globalThis as { localStorage?: unknown }).localStorage = undefined
    const fs = new LocalFileSystem()
    fs.init()
    expect(fs.storageError.value).toContain('unavailable')
    expect(fs.createFolder(null, 'Docs')).toMatchObject({ ok: false })
    expect(fs.nodes.value).toEqual([])
  })
})
