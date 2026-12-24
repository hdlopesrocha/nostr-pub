/**
 * Deterministic audio relay tree planner.
 *
 * Every participant shares lightweight presence metrics (health, load,
 * maxChildren). All clients run the same deterministic planner to obtain the
 * same rooted tree: the creator is root while online; if the creator disappears
 * the healthiest/lowest-pubkey online peer becomes root and orphaned nodes
 * automatically reattach. Effective child capacity shrinks with load and poor
 * health, distributing relay duties without concentrating streams on weak peers.
 */
export interface AudioTopologyNode {
  pubkey: string
  online: boolean
  health: number
  load: number
  maxChildren: number
}

export interface AudioTopologyOptions {
  hostPubkey?: string | null
  maxDepth?: number
  defaultMaxChildren?: number
}

export interface AudioTopologyAssignment {
  pubkey: string
  parentId: string | null
  depth: number
  children: string[]
  capacity: number
}

export interface AudioTopologyPlan {
  rootId: string | null
  assignments: Record<string, AudioTopologyAssignment>
  unassigned: string[]
  maxDepth: number
}

export interface LocalAudioTopology {
  rootId: string | null
  selfId: string
  parentId: string | null
  childrenIds: string[]
  neighborIds: string[]
  depth: number
  assignmentCount: number
  unassignedCount: number
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v))
}

export function effectiveChildCapacity(node: AudioTopologyNode): number {
  const health = clamp(Number.isFinite(node.health) ? node.health : 1, 0, 1)
  const maxChildren = Math.max(0, Math.min(16, Math.floor(Number.isFinite(node.maxChildren) ? node.maxChildren : 4)))
  const load = Math.max(0, Number.isFinite(node.load) ? node.load : 0)
  if (maxChildren <= 0) return 0
  // Healthy peers carry their configured fan-out; load reduces available slots.
  const usable = Math.floor(maxChildren * (0.35 + 0.65 * health)) - Math.floor(load / 2)
  return Math.max(0, Math.min(maxChildren, usable))
}

export function planAudioTopology(
  input: AudioTopologyNode[],
  options: AudioTopologyOptions = {},
): AudioTopologyPlan {
  const maxDepth = Math.max(1, Math.min(16, Math.floor(options.maxDepth ?? 8)))
  const defaultMaxChildren = Math.max(1, Math.min(12, Math.floor(options.defaultMaxChildren ?? 4)))
  const map = new Map<string, AudioTopologyNode>()
  for (const raw of input) {
    const pubkey = raw.pubkey.toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(pubkey) || !raw.online || map.has(pubkey)) continue
    map.set(pubkey, {
      pubkey,
      online: true,
      health: clamp(Number.isFinite(raw.health) ? raw.health : 1, 0, 1),
      load: Math.max(0, Number.isFinite(raw.load) ? raw.load : 0),
      maxChildren: Math.max(0, Math.min(16, Number.isFinite(raw.maxChildren) ? Math.floor(raw.maxChildren) : defaultMaxChildren)),
    })
  }
  const nodes = [...map.values()].sort((a, b) => a.pubkey.localeCompare(b.pubkey))
  if (!nodes.length) {
    return { rootId: null, assignments: {}, unassigned: [], maxDepth }
  }
  const host = options.hostPubkey?.toLowerCase() ?? ''
  let root: AudioTopologyNode | null = map.get(host) ?? null
  if (!root) {
    root = [...nodes].sort((a, b) => {
      const ah = a.health - a.load * 0.03
      const bh = b.health - b.load * 0.03
      return bh - ah || a.pubkey.localeCompare(b.pubkey)
    })[0]
  }
  const assignments: Record<string, AudioTopologyAssignment> = {}
  const rootCap = Math.max(1, effectiveChildCapacity(root))
  assignments[root.pubkey] = {
    pubkey: root.pubkey,
    parentId: null,
    depth: 0,
    children: [],
    capacity: rootCap,
  }
  const unassigned = new Set(nodes.filter((n) => n.pubkey !== root!.pubkey).map((n) => n.pubkey))
  const parentScore = (parent: AudioTopologyAssignment): number => {
    const node = map.get(parent.pubkey)!
    const cap = Math.max(1, parent.capacity)
    const ratio = parent.children.length / cap
    return (
      parent.depth * 1.7 +
      ratio * 4 +
      parent.children.length * 0.35 +
      (1 - node.health) * 5 +
      node.load * 0.55 +
      (parent.parentId === null ? 0.15 : 0)
    )
  }
  // Attach healthier/high-capacity peers early so they become useful relays,
  // then place weaker peers as leaves without overloading them.
  const order = [...unassigned].sort((a, b) => {
    const na = map.get(a)!
    const nb = map.get(b)!
    return nb.health - na.health || na.load - nb.load || na.pubkey.localeCompare(nb.pubkey)
  })
  const failedToPlace: string[] = []
  for (const pubkey of order) {
    const candidates = Object.values(assignments)
      .filter((parent) => parent.depth + 1 <= maxDepth && parent.children.length < Math.max(1, parent.capacity))
      .sort((a, b) => parentScore(a) - parentScore(b) || a.pubkey.localeCompare(b.pubkey))
    const parent = candidates[0]
    if (!parent) {
      failedToPlace.push(pubkey)
      continue
    }
    const node = map.get(pubkey)!
    parent.children.push(pubkey)
    assignments[pubkey] = {
      pubkey,
      parentId: parent.pubkey,
      depth: parent.depth + 1,
      children: [],
      capacity: effectiveChildCapacity(node),
    }
    unassigned.delete(pubkey)
  }
  return {
    rootId: root.pubkey,
    assignments,
    unassigned: failedToPlace.sort(),
    maxDepth,
  }
}

export function localAudioTopology(plan: AudioTopologyPlan, selfPubkey: string): LocalAudioTopology {
  const selfId = selfPubkey.toLowerCase()
  const own = plan.assignments[selfId]
  const parentId = own?.parentId ?? null
  const childrenIds = own ? [...own.children] : []
  const neighborSet = new Set<string>(childrenIds)
  if (parentId) neighborSet.add(parentId)
  neighborSet.delete(selfId)
  return {
    rootId: plan.rootId,
    selfId,
    parentId,
    childrenIds,
    neighborIds: [...neighborSet].sort(),
    depth: own?.depth ?? 0,
    assignmentCount: Object.keys(plan.assignments).length,
    unassignedCount: plan.unassigned.length,
  }
}

/** Returns true when candidate would be a descendant of ancestor in the plan. */
export function isAudioDescendant(
  assignments: Record<string, AudioTopologyAssignment>,
  candidateId: string,
  ancestorId: string,
): boolean {
  let current = assignments[candidateId.toLowerCase()]
  let hops = 0
  while (current?.parentId && hops < 64) {
    if (current.parentId === ancestorId.toLowerCase()) return true
    current = assignments[current.parentId]
    hops++
  }
  return false
}

/** Verify plan invariants (used by tests and for defensive debugging). */
export function validateAudioTopologyPlan(plan: AudioTopologyPlan): { valid: boolean; error: string } {
  if (!plan.rootId) return { valid: plan.assignments && Object.keys(plan.assignments).length === 0, error: 'empty plan has root' }
  const seen = new Set<string>()
  for (const [id, node] of Object.entries(plan.assignments)) {
    if (seen.has(id)) return { valid: false, error: `duplicate node ${id}` }
    seen.add(id)
    if (node.pubkey !== id) return { valid: false, error: `pubkey mismatch ${id}` }
    if (node.parentId) {
      const parent = plan.assignments[node.parentId]
      if (!parent) return { valid: false, error: `missing parent ${node.parentId}` }
      if (!parent.children.includes(id)) return { valid: false, error: `parent ${node.parentId} missing child ${id}` }
      if (parent.depth + 1 !== node.depth) return { valid: false, error: `depth mismatch ${id}` }
      if (isAudioDescendant(plan.assignments, node.parentId, id)) return { valid: false, error: `cycle at ${id}` }
    } else if (id !== plan.rootId) {
      return { valid: false, error: `multiple roots ${id}` }
    }
    if (node.depth > plan.maxDepth) return { valid: false, error: `depth exceeded ${id}` }
  }
  for (const child of Object.values(plan.assignments).flatMap((n) => n.children)) {
    if (!plan.assignments[child]) return { valid: false, error: `orphan child ${child}` }
  }
  return { valid: true, error: '' }
}
