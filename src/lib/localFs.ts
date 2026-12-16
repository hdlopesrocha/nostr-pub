/**
 * LocalFileSystem — the host's virtual file system, persisted in localStorage.
 *
 * Storage layout
 *   nw.v1.fs.tree          JSON { v: 1, nodes: FsNode[] }   (folders + file metadata + shared flags)
 *   nw.v1.fs.blob.<fileId> base64 content of each file
 *
 * The raw content budget is FS_LIMIT_BYTES (2 MiB); base64 expands it by ~33%
 * and every write is guarded against QuotaExceededError with rollback.
 * Folder/file sharing is hierarchical: a node is visible to guests only when
 * it and every ancestor are marked `shared`.
 */
import { ref } from 'vue'
import { b64ToBytes, bytesToB64 } from './crypto'
import {
  FS_NAME_MAX,
  MAX_FS_NODES,
  formatBytes,
  normalizeFsNodes,
  sanitizeFsName,
  sanitizeMime,
} from './files'
import { randomId } from './protocol'
import type { FsNode } from './types'

export const FS_TREE_KEY = 'nw.v1.fs.tree'
export const FS_BLOB_PREFIX = 'nw.v1.fs.blob.'
/** Raw content budget for files stored in localStorage. */
export const FS_LIMIT_BYTES = 2 * 1024 * 1024

export type FsResult<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AddFilesResult {
  accepted: FsNode[]
  rejected: { name: string; reason: string }[]
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function totalFileBytes(nodes: FsNode[]): number {
  let sum = 0
  for (const node of nodes) if (node.kind === 'file') sum += node.size
  return sum
}

export function sortFsNodes(nodes: FsNode[]): FsNode[] {
  return [...nodes].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
    const cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id)
  })
}

/** Children of a folder (or the root when parentId is null/missing), folders first. */
export function childrenOf(nodes: FsNode[], parentId: string | null): FsNode[] {
  const ids = new Set(nodes.map((n) => n.id))
  const pid = parentId && ids.has(parentId) ? parentId : null
  return sortFsNodes(nodes.filter((n) => (n.parentId ?? null) === pid))
}

/** Chain of nodes from the top-most ancestor down to `id`. */
export function nodePath(nodes: FsNode[], id: string | null): FsNode[] {
  if (!id) return []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const path: FsNode[] = []
  const seen = new Set<string>()
  let current = byId.get(id)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    path.unshift(current)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return path
}

/** True when nodeId is ancestorId itself or lies anywhere inside that folder. */
export function isDescendant(nodes: FsNode[], ancestorId: string, nodeId: string): boolean {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const seen = new Set<string>()
  let current = byId.get(nodeId)
  while (current && !seen.has(current.id)) {
    if (current.id === ancestorId) return true
    seen.add(current.id)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return false
}

/** Effective guest visibility: the node and all of its ancestors are shared. */
export function isEffectivelyShared(nodes: FsNode[], id: string): boolean {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const seen = new Set<string>()
  let current = byId.get(id)
  while (current) {
    if (seen.has(current.id)) return false
    seen.add(current.id)
    if (!current.shared) return false
    if (current.parentId === null) return true
    current = byId.get(current.parentId)
  }
  return false
}

/** The subtree (folders + files) that guests are allowed to see. */
export function effectiveSharedNodes(nodes: FsNode[]): FsNode[] {
  return sortFsNodes(nodes.filter((n) => isEffectivelyShared(nodes, n.id)))
}

/** Return `desired` or a suffixed variant ("name (2).ext") that is unique among siblings. */
export function uniqueFsName(nodes: FsNode[], parentId: string | null, desired: string): string {
  const base = sanitizeFsName(desired) || 'file'
  const taken = new Set(
    nodes.filter((n) => (n.parentId ?? null) === parentId).map((n) => n.name.toLowerCase()),
  )
  if (!taken.has(base.toLowerCase())) return base
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot) : ''
  for (let i = 2; i < 100000; i++) {
    const suffix = ` (${i})`
    const maxStem = Math.max(1, FS_NAME_MAX - suffix.length - ext.length)
    const candidate = sanitizeFsName(`${stem.slice(0, maxStem)}${suffix}${ext}`)
    if (candidate && !taken.has(candidate.toLowerCase())) return candidate
  }
  return sanitizeFsName(`${stem.slice(0, 24)}-${randomId(3)}${ext}`) || `file-${randomId(3)}`
}

export class LocalFileSystem {
  /** All nodes (full tree) for the host. Reactively updated. */
  readonly nodes = ref<FsNode[]>([])
  readonly usedBytes = ref(0)
  readonly storageError = ref<string | null>(null)
  private bytes = new Map<string, Uint8Array>()
  private initialized = false

  init(): void {
    if (this.initialized) return
    this.initialized = true
    this.reload()
  }

  /** Reload the tree and blobs from localStorage (also useful after external changes/tests). */
  reload(): void {
    this.bytes.clear()
    const s = storage()
    if (!s) {
      this.nodes.value = []
      this.usedBytes.value = 0
      this.storageError.value = 'localStorage is unavailable — files cannot be persisted'
      return
    }
    try {
      const raw = s.getItem(FS_TREE_KEY)
      if (!raw) {
        this.nodes.value = []
        this.usedBytes.value = 0
        this.storageError.value = null
        return
      }
      const parsed = JSON.parse(raw) as { v?: unknown; nodes?: unknown }
      const loaded = normalizeFsNodes(parsed && parsed.v === 1 ? parsed.nodes : [], { maxNodes: MAX_FS_NODES })
      const kept: FsNode[] = []
      for (const node of loaded) {
        if (node.kind === 'folder') {
          kept.push(node)
          continue
        }
        const b64 = s.getItem(FS_BLOB_PREFIX + node.id)
        if (b64 === null) continue
        try {
          const data = b64ToBytes(b64)
          if (data.byteLength > FS_LIMIT_BYTES) continue
          this.bytes.set(node.id, data)
          kept.push({ ...node, size: data.byteLength })
        } catch {
          try {
            s.removeItem(FS_BLOB_PREFIX + node.id)
          } catch {
            /* ignore */
          }
        }
      }
      this.nodes.value = kept
      this.usedBytes.value = totalFileBytes(kept)
      this.storageError.value = null
    } catch {
      this.bytes.clear()
      this.nodes.value = []
      this.usedBytes.value = 0
      this.storageError.value = 'Could not read the local file system from localStorage'
    }
  }

  getBytes(fileId: string): Uint8Array | undefined {
    return this.bytes.get(fileId)
  }

  getNode(id: string): FsNode | undefined {
    return this.nodes.value.find((n) => n.id === id)
  }

  getSharedNodes(): FsNode[] {
    return effectiveSharedNodes(this.nodes.value)
  }

  // -------------------------------------------------------------------------
  // Mutations (persist first, then commit reactive state)
  // -------------------------------------------------------------------------

  createFolder(parentId: string | null, rawName: string): FsResult<FsNode> {
    const name = sanitizeFsName(rawName)
    if (!name) return { ok: false, error: 'Enter a folder name (up to 80 characters, no slashes)' }
    const parent = this.resolveFolder(parentId)
    if (parentId && !parent) return { ok: false, error: 'Destination folder no longer exists' }
    if (this.nodes.value.length >= MAX_FS_NODES) {
      return { ok: false, error: `File system limit reached (${MAX_FS_NODES} items)` }
    }
    if (this.nameTaken(this.nodes.value, parent, name)) {
      return { ok: false, error: `An item named “${name}” already exists here` }
    }
    const now = Date.now()
    const node: FsNode = {
      id: randomId(6),
      parentId: parent,
      kind: 'folder',
      name,
      shared: true,
      size: 0,
      mime: '',
      createdAt: now,
      updatedAt: now,
    }
    const next = [...this.nodes.value, node]
    const err = this.persistTree(next)
    if (err) return { ok: false, error: err }
    this.commit(next)
    return { ok: true, value: node }
  }

  renameNode(id: string, rawName: string): FsResult<FsNode> {
    const node = this.getNode(id)
    if (!node) return { ok: false, error: 'Item no longer exists' }
    const name = sanitizeFsName(rawName)
    if (!name) return { ok: false, error: 'Enter a name (up to 80 characters, no slashes)' }
    if (name === node.name) return { ok: true, value: node }
    if (this.nameTaken(this.nodes.value, node.parentId ?? null, name, node.id)) {
      return { ok: false, error: `An item named “${name}” already exists here` }
    }
    const updated: FsNode = { ...node, name, updatedAt: Date.now() }
    const next = this.nodes.value.map((n) => (n.id === id ? updated : n))
    const err = this.persistTree(next)
    if (err) return { ok: false, error: err }
    this.commit(next)
    return { ok: true, value: updated }
  }

  moveNode(id: string, newParentId: string | null): FsResult<FsNode> {
    const node = this.getNode(id)
    if (!node) return { ok: false, error: 'Item no longer exists' }
    const dest = this.resolveFolder(newParentId)
    if (newParentId && !dest) return { ok: false, error: 'Destination folder no longer exists' }
    if ((node.parentId ?? null) === dest) return { ok: true, value: node }
    if (node.kind === 'folder' && dest && isDescendant(this.nodes.value, node.id, dest)) {
      return { ok: false, error: 'Cannot move a folder into itself or one of its subfolders' }
    }
    const siblingsWithout = this.nodes.value.filter((n) => n.id !== id)
    const name = uniqueFsName(siblingsWithout, dest, node.name)
    const updated: FsNode = { ...node, parentId: dest, name, updatedAt: Date.now() }
    const next = this.nodes.value.map((n) => (n.id === id ? updated : n))
    const err = this.persistTree(next)
    if (err) return { ok: false, error: err }
    this.commit(next)
    return { ok: true, value: updated }
  }

  deleteNode(id: string): FsResult<{ removedIds: string[]; removedFileIds: string[] }> {
    const node = this.getNode(id)
    if (!node) return { ok: false, error: 'Item no longer exists' }
    const removed = new Set<string>([id])
    let changed = true
    while (changed) {
      changed = false
      for (const n of this.nodes.value) {
        if (n.parentId && removed.has(n.parentId) && !removed.has(n.id)) {
          removed.add(n.id)
          changed = true
        }
      }
    }
    const next = this.nodes.value.filter((n) => !removed.has(n.id))
    const err = this.persistTree(next)
    if (err) return { ok: false, error: err }
    const removedFileIds = this.nodes.value
      .filter((n) => n.kind === 'file' && removed.has(n.id))
      .map((n) => n.id)
    this.commit(next)
    const s = storage()
    for (const fileId of removedFileIds) {
      this.bytes.delete(fileId)
      if (s) {
        try {
          s.removeItem(FS_BLOB_PREFIX + fileId)
        } catch {
          /* ignore */
        }
      }
    }
    return { ok: true, value: { removedIds: [...removed], removedFileIds } }
  }

  setShared(id: string, shared: boolean): FsResult<FsNode> {
    const node = this.getNode(id)
    if (!node) return { ok: false, error: 'Item no longer exists' }
    if (node.shared === shared) return { ok: true, value: node }
    const updated: FsNode = { ...node, shared, updatedAt: Date.now() }
    const next = this.nodes.value.map((n) => (n.id === id ? updated : n))
    const err = this.persistTree(next)
    if (err) return { ok: false, error: err }
    this.commit(next)
    return { ok: true, value: updated }
  }

  setAllShared(shared: boolean): FsResult<number> {
    let changed = 0
    const now = Date.now()
    const next = this.nodes.value.map((n) => {
      if (n.shared === shared) return n
      changed++
      return { ...n, shared, updatedAt: now }
    })
    if (!changed) return { ok: true, value: 0 }
    const err = this.persistTree(next)
    if (err) return { ok: false, error: err }
    this.commit(next)
    return { ok: true, value: changed }
  }

  async addFiles(files: File[], parentId: string | null = null): Promise<AddFilesResult> {
    const rejected: { name: string; reason: string }[] = []
    const dest = this.resolveFolder(parentId)
    if (parentId && !dest) return { accepted: [], rejected: [{ name: '*', reason: 'Destination folder no longer exists' }] }
    const s = storage()
    if (!s) {
      return {
        accepted: [],
        rejected: Array.from(files).map((f) => ({
          name: sanitizeFsName(f.name) || 'file',
          reason: 'localStorage is unavailable',
        })),
      }
    }

    // Phase 1: read and validate every file before writing anything.
    const staged: { node: FsNode; data: Uint8Array; b64: string }[] = []
    const working = [...this.nodes.value]
    let total = this.usedBytes.value
    for (const file of Array.from(files)) {
      const requestedName = sanitizeFsName(file.name) || 'file'
      if (working.length >= MAX_FS_NODES) {
        rejected.push({ name: requestedName, reason: `item limit reached (${MAX_FS_NODES})` })
        continue
      }
      let data: Uint8Array
      try {
        data = new Uint8Array(await file.arrayBuffer())
      } catch {
        rejected.push({ name: requestedName, reason: 'could not read the file' })
        continue
      }
      if (data.byteLength > FS_LIMIT_BYTES) {
        rejected.push({ name: requestedName, reason: `larger than the ${formatBytes(FS_LIMIT_BYTES)} storage budget` })
        continue
      }
      if (total + data.byteLength > FS_LIMIT_BYTES) {
        rejected.push({
          name: requestedName,
          reason: `localStorage budget exceeded (${formatBytes(FS_LIMIT_BYTES)} total)`,
        })
        continue
      }
      const name = uniqueFsName(working, dest, requestedName)
      const now = Date.now()
      const node: FsNode = {
        id: randomId(6),
        parentId: dest,
        kind: 'file',
        name,
        shared: true,
        size: data.byteLength,
        mime: sanitizeMime(file.type),
        createdAt: now,
        updatedAt: now,
      }
      staged.push({ node, data, b64: bytesToB64(data) })
      working.push(node)
      total += data.byteLength
    }
    if (!staged.length) return { accepted: [], rejected }

    // Phase 2: write each blob; keep only the ones localStorage accepts.
    const accepted: FsNode[] = []
    const writtenIds: string[] = []
    const acceptedData = new Map<string, Uint8Array>()
    for (const item of staged) {
      try {
        s.setItem(FS_BLOB_PREFIX + item.node.id, item.b64)
        writtenIds.push(item.node.id)
        accepted.push(item.node)
        acceptedData.set(item.node.id, item.data)
      } catch {
        rejected.push({ name: item.node.name, reason: 'localStorage quota exceeded' })
      }
    }
    if (!accepted.length) return { accepted: [], rejected }

    // Phase 3: persist the updated tree; roll back blobs if that fails.
    const nextNodes = [...this.nodes.value, ...accepted]
    const err = this.persistTree(nextNodes)
    if (err) {
      for (const id of writtenIds) {
        try {
          s.removeItem(FS_BLOB_PREFIX + id)
        } catch {
          /* ignore */
        }
      }
      return {
        accepted: [],
        rejected: [...rejected, ...accepted.map((n) => ({ name: n.name, reason: err }))],
      }
    }
    for (const [id, data] of acceptedData) this.bytes.set(id, data)
    this.commit(nextNodes)
    return { accepted, rejected }
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  private resolveFolder(parentId: string | null | undefined): string | null {
    if (!parentId) return null
    const node = this.nodes.value.find((n) => n.id === parentId)
    return node && node.kind === 'folder' ? node.id : null
  }

  private nameTaken(nodes: FsNode[], parentId: string | null, name: string, exceptId?: string): boolean {
    const needle = name.toLowerCase()
    return nodes.some(
      (n) => n.id !== exceptId && (n.parentId ?? null) === parentId && n.name.toLowerCase() === needle,
    )
  }

  private persistTree(nextNodes: FsNode[]): string | null {
    const s = storage()
    if (!s) {
      this.storageError.value = 'localStorage is unavailable'
      return 'localStorage is unavailable'
    }
    try {
      s.setItem(FS_TREE_KEY, JSON.stringify({ v: 1, nodes: nextNodes }))
      this.storageError.value = null
      return null
    } catch {
      const message = 'Not enough localStorage space to save the file system'
      this.storageError.value = message
      return message
    }
  }

  private commit(nextNodes: FsNode[]): void {
    this.nodes.value = nextNodes
    this.usedBytes.value = totalFileBytes(nextNodes)
  }
}

export const localFs = new LocalFileSystem()
