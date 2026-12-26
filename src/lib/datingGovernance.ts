/**
 * Platform + Dating governance, moderation state and enforcement reducer (pure logic).
 *
 * There is one authoritative moderation role registry (signed kind-30095 events
 * anchored to configured governance roots, with a deterministic first-moderator
 * bootstrap path when no roots are configured). Ordinary content moderation is
 * 1-of-N (any one active moderator with the required scope finalizes the action).
 * Escrow/dispute decisions use a separate ceil(N/2) approval quorum over the
 * currently eligible active moderators with the matching scope.
 *
 * Enforcement is derived deterministically from immutable signed action events:
 *   - suspension/restriction/store bans expire via signed expiresAt;
 *   - removal is permanent until overturned through a reviewed appeal;
 *   - content reject/remove/restrict states stay hidden across stale replays;
 *   - original decisions are preserved; appeal outcomes never overwrite history.
 */
import type {
  DatingGovernanceEntry,
  DatingGovernancePayload,
  DatingModerationActionPayload,
  DatingModerationActionRecord,
  DatingModerationDecision,
  DatingReportCategory,
  DatingReportStatus,
  ModerationActionCategory,
  ModeratorScope,
  ModerationTargetType,
  ProductModerationEdits,
  DatingModerationActionType,
} from './datingProtocol'
import { ALL_MODERATOR_SCOPES } from './datingProtocol'
import { isGovernanceRevokedAt } from './governanceGate'

export interface DatingGovernanceEventRecord {
  eventId: string
  signerPubkey: string
  eventCreatedAtSec: number
  payload: DatingGovernancePayload
}

export interface DatingGovernanceSnapshot {
  eventId: string
  signerPubkey: string
  eventCreatedAtSec: number
  payload: DatingGovernancePayload
}

export interface ContentModerationTarget {
  targetType: 'post' | 'product' | 'store'
  targetId: string
  targetPubkey: string | null
  status: 'visible' | 'approved' | 'rejected' | 'removed' | 'restricted'
  hidden: boolean
  actions: DatingModerationActionRecord[]
  edits: ProductModerationEdits
  previousState: string | null
  resultingState: string | null
  updatedAt: number
  lastAction: DatingModerationActionPayload | null
}

export interface StorePublishBanState {
  storeAddress: string
  targetPubkey: string
  active: boolean
  reason: string
  actorPubkey: string
  eventId: string
  createdAt: number
  updatedAt: number
  expiresAt?: number
  durationHours?: number
  liftedAt?: number
  liftedBy?: string
  liftReason?: string
  actions: DatingModerationActionRecord[]
}

export interface DisputeQuorumApproval {
  eventId: string
  actorPubkey: string
  decision: 'release' | 'refund'
  reason: string
  createdAt: number
  conflictPubkeys: string[]
}

export interface DisputeQuorumState {
  targetType: 'dispute' | 'escrow'
  targetId: string
  approvals: DisputeQuorumApproval[]
  finalizedDecision: 'release' | 'refund' | null
  finalizedAt: number | null
  finalizedEventId: string | null
  eligibleSnapshot: string[]
  requiredApprovals: number
  validApprovals: string[]
}

export interface DisputeQuorumEvaluation extends DisputeQuorumState {
  targetType: 'dispute' | 'escrow'
  targetId: string
  eligibleModerators: string[]
  requiredApprovals: number
  approvals: DisputeQuorumApproval[]
  counts: { release: number; refund: number }
  validApprovers: { release: string[]; refund: string[] }
  finalized: boolean
  finalizedDecision: 'release' | 'refund' | null
  finalizedAt: number | null
  finalizedEventId: string | null
  thresholdMet: boolean
}

const HEX64_RE = /^[0-9a-f]{64}$/
const STORE_ADDRESS_RE = /^30070:[0-9a-f]{64}:[A-Za-z0-9_-]{3,64}$/
const LEGACY_MODERATOR_SCOPES: ModeratorScope[] = ['dating']

export function normalizeGovernanceRoots(input: unknown): string[] {
  const list = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[\s,]+/) : []
  const out: string[] = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const pk = raw.trim().toLowerCase()
    if (HEX64_RE.test(pk) && !out.includes(pk)) out.push(pk)
  }
  return out
}

export function isGovernanceRoot(roots: string[], pubkey: string): boolean {
  return roots.includes(pubkey.toLowerCase())
}

/** Legacy entries without explicit scopes keep their original Dating-only scope. */
export function moderatorEntryScopes(entry: Pick<DatingGovernanceEntry, 'scopes'>): ModeratorScope[] {
  if (entry.scopes === undefined) return [...LEGACY_MODERATOR_SCOPES]
  return entry.scopes.filter((s): s is ModeratorScope => (ALL_MODERATOR_SCOPES as readonly string[]).includes(s))
}

export function moderatorEntryActiveAt(entry: DatingGovernanceEntry, at: number): boolean {
  if (!(entry.addedAt <= at)) return false
  if (entry.removedAt !== null && at >= entry.removedAt) return false
  if (entry.suspendedAt !== null && entry.suspendedAt !== undefined && at >= entry.suspendedAt) {
    if (entry.suspendedUntil === null || entry.suspendedUntil === undefined || at < entry.suspendedUntil) return false
  }
  return true
}

/**
 * Validate a governance record. When roots are configured, only root-signed
 * records are valid (preserving the existing deployment-owner trust anchor).
 * When no roots are configured, a deterministic first-run bootstrap path is
 * accepted: the first sequence-1 bootstrap record signed by the appointed
 * signer wins; subsequent updates must be signed by an active governance-scope
 * moderator in the prior accepted snapshot.
 */
export function validateGovernanceRecord(
  record: DatingGovernanceEventRecord,
  roots: string[],
  prior?: DatingGovernancePayload | null,
): { valid: boolean; error: string } {
  if (!record.eventId || !HEX64_RE.test(record.eventId)) return { valid: false, error: 'Invalid governance event id' }
  if (!Number.isFinite(record.eventCreatedAtSec)) return { valid: false, error: 'Invalid governance event timestamp' }
  const p = record.payload
  if (p.v !== 1 || p.type !== 'dating-governance') return { valid: false, error: 'Invalid governance payload' }
  if (!Number.isFinite(p.updatedAt) || p.updatedAt <= 0) return { valid: false, error: 'Invalid governance timestamp' }
  if (p.sequence < 0) return { valid: false, error: 'Invalid governance sequence' }

  if (roots.length > 0) {
    if (!isGovernanceRoot(roots, record.signerPubkey)) {
      return { valid: false, error: 'Governance event is not signed by a configured governance root' }
    }
  } else {
    const signer = record.signerPubkey.toLowerCase()
    if (!prior) {
      if (p.bootstrap !== true) return { valid: false, error: 'No Dating governance root is configured' }
      if (p.sequence !== 1) return { valid: false, error: 'Bootstrap governance must have sequence 1' }
      const self = p.moderators.find((m) => m.pubkey === signer)
      const eventMs = record.eventCreatedAtSec * 1000
      if (
        !self ||
        self.removedAt !== null ||
        !moderatorEntryActiveAt(self, eventMs) ||
        !moderatorEntryScopes(self).includes('governance')
      ) {
        return { valid: false, error: 'Bootstrap governance must appoint its signer as an active governance moderator' }
      }
    } else {
      if (p.sequence <= prior.sequence) return { valid: false, error: 'Governance sequence must increase' }
      const eventMs = record.eventCreatedAtSec * 1000
      if (prior.updatedAt > eventMs + 5 * 60_000) {
        return { valid: false, error: 'Governance update cannot predate the previous snapshot' }
      }
      if (!isModeratorForAnyScopeAt(prior, [], signer, ['governance'], eventMs)) {
        return { valid: false, error: 'Governance signer is not an active governance moderator' }
      }
    }
  }

  for (const entry of p.moderators) {
    if (!HEX64_RE.test(entry.pubkey)) return { valid: false, error: 'Invalid moderator pubkey in governance' }
    if (!Number.isFinite(entry.addedAt) || entry.addedAt < 0) return { valid: false, error: 'Invalid moderator addedAt' }
    if (entry.removedAt !== null && (!Number.isFinite(entry.removedAt) || entry.removedAt < entry.addedAt)) {
      return { valid: false, error: 'Invalid moderator removedAt' }
    }
    if (entry.scopes !== undefined) {
      if (!Array.isArray(entry.scopes) || entry.scopes.some((s) => !(ALL_MODERATOR_SCOPES as readonly string[]).includes(s))) {
        return { valid: false, error: 'Invalid moderator scope in governance' }
      }
    }
    if (
      entry.suspendedAt !== null &&
      entry.suspendedAt !== undefined &&
      (!Number.isFinite(entry.suspendedAt) || entry.suspendedAt < entry.addedAt)
    ) {
      return { valid: false, error: 'Invalid moderator suspendedAt' }
    }
    if (
      entry.suspendedUntil !== null &&
      entry.suspendedUntil !== undefined &&
      (entry.suspendedAt === null ||
        entry.suspendedAt === undefined ||
        !Number.isFinite(entry.suspendedUntil) ||
        entry.suspendedUntil <= entry.suspendedAt)
    ) {
      return { valid: false, error: 'Invalid moderator suspendedUntil' }
    }
  }
  return { valid: true, error: '' }
}

/** Pick the newest valid governance event (highest sequence, then updatedAt, then event time). */
export function pickLatestGovernance(
  records: DatingGovernanceEventRecord[],
  roots: string[],
): DatingGovernanceSnapshot | null {
  if (roots.length > 0) {
    let best: DatingGovernanceSnapshot | null = null
    for (const record of records) {
      if (!validateGovernanceRecord(record, roots).valid) continue
      if (
        !best ||
        record.payload.sequence > best.payload.sequence ||
        (record.payload.sequence === best.payload.sequence && record.payload.updatedAt > best.payload.updatedAt) ||
        (record.payload.sequence === best.payload.sequence &&
          record.payload.updatedAt === best.payload.updatedAt &&
          record.eventCreatedAtSec > best.eventCreatedAtSec)
      ) {
        best = { ...record }
      }
    }
    return best
  }
  // Open first-run bootstrap chain: deterministic ordering (first bootstrap wins by
  // sequence, update time, signed event time and event id, independent of relay order).
  const sorted = [...records].sort(
    (a, b) =>
      a.payload.sequence - b.payload.sequence ||
      a.payload.updatedAt - b.payload.updatedAt ||
      a.eventCreatedAtSec - b.eventCreatedAtSec ||
      a.eventId.localeCompare(b.eventId),
  )
  let best: DatingGovernanceSnapshot | null = null
  for (const record of sorted) {
    if (!validateGovernanceRecord(record, roots, best?.payload ?? null).valid) continue
    best = { ...record }
  }
  return best
}

function activeEntriesWithScopes(
  governance: DatingGovernancePayload | null,
  scopes: readonly ModeratorScope[],
  at: number,
): DatingGovernanceEntry[] {
  if (!governance) return []
  return governance.moderators.filter(
    (entry) => moderatorEntryActiveAt(entry, at) && moderatorEntryScopes(entry).some((s) => scopes.includes(s)),
  )
}

/** Active moderators at a timestamp. Governance roots are always authorized anchors. */
export function moderatorsAt(governance: DatingGovernancePayload | null, roots: string[], at = Date.now()): string[] {
  const out = new Set<string>(roots.map((p) => p.toLowerCase()))
  if (governance) {
    for (const entry of governance.moderators) {
      if (moderatorEntryActiveAt(entry, at)) out.add(entry.pubkey)
    }
  }
  return [...out].sort()
}

export function moderatorsForScopesAt(
  governance: DatingGovernancePayload | null,
  roots: string[],
  scopes: readonly ModeratorScope[],
  at = Date.now(),
): string[] {
  const out = new Set<string>(roots.map((p) => p.toLowerCase()))
  for (const entry of activeEntriesWithScopes(governance, scopes, at)) out.add(entry.pubkey)
  return [...out].sort()
}

export function moderatorsForScopeAt(
  governance: DatingGovernancePayload | null,
  roots: string[],
  scope: ModeratorScope,
  at = Date.now(),
): string[] {
  return moderatorsForScopesAt(governance, roots, [scope], at)
}

export function isModeratorAt(
  governance: DatingGovernancePayload | null,
  roots: string[],
  pubkey: string,
  at = Date.now(),
): boolean {
  const pk = pubkey.toLowerCase()
  if (roots.includes(pk)) return true
  if (!governance) return false
  return governance.moderators.some((entry) => entry.pubkey === pk && moderatorEntryActiveAt(entry, at))
}

export function isModeratorForScopeAt(
  governance: DatingGovernancePayload | null,
  roots: string[],
  pubkey: string,
  scope: ModeratorScope,
  at = Date.now(),
): boolean {
  return isModeratorForAnyScopeAt(governance, roots, pubkey, [scope], at)
}

export function isModeratorForAnyScopeAt(
  governance: DatingGovernancePayload | null,
  roots: string[],
  pubkey: string,
  scopes: readonly ModeratorScope[],
  at = Date.now(),
): boolean {
  const pk = pubkey.toLowerCase()
  if (roots.includes(pk)) return true
  if (!governance) return false
  return governance.moderators.some(
    (entry) =>
      entry.pubkey === pk &&
      moderatorEntryActiveAt(entry, at) &&
      moderatorEntryScopes(entry).some((s) => scopes.includes(s)),
  )
}

/** Explicit active moderator entries (excludes implicit roots) for setup/bootstrap checks. */
export function activeAppointedModerators(
  governance: DatingGovernancePayload | null,
  at = Date.now(),
): DatingGovernanceEntry[] {
  if (!governance) return []
  return governance.moderators.filter((entry) => moderatorEntryActiveAt(entry, at))
}

export function currentModerators(governance: DatingGovernancePayload | null, roots: string[]): string[] {
  return moderatorsAt(governance, roots, Date.now())
}

/** Current recipients for new sealed reports/notes/appeals (roots + currently active moderators). */
export function moderationRecipients(governance: DatingGovernancePayload | null, roots: string[]): string[] {
  return moderatorsForScopesAt(governance, roots, ALL_MODERATOR_SCOPES, Date.now())
}

export function moderationRecipientsForScopes(
  governance: DatingGovernancePayload | null,
  roots: string[],
  scopes: readonly ModeratorScope[],
  at = Date.now(),
): string[] {
  return moderatorsForScopesAt(governance, roots, scopes, at)
}

export function addModeratorToGovernance(
  governance: DatingGovernancePayload | null,
  roots: string[],
  pubkey: string,
  at = Date.now(),
  opts: { scopes?: readonly ModeratorScope[]; reason?: string } = {},
): DatingGovernancePayload {
  const pk = pubkey.toLowerCase()
  if (!HEX64_RE.test(pk)) throw new Error('Enter a valid moderator public key')
  const scopes = (opts.scopes?.length ? [...new Set(opts.scopes)] : [...ALL_MODERATOR_SCOPES]).filter((s): s is ModeratorScope =>
    (ALL_MODERATOR_SCOPES as readonly string[]).includes(s),
  )
  if (!scopes.length) throw new Error('Choose at least one moderator scope')
  const base = governance ?? {
    v: 1 as const,
    type: 'dating-governance' as const,
    moderators: [],
    updatedAt: at,
    sequence: 0,
  }
  const moderators: DatingGovernanceEntry[] = base.moderators.map((entry) => ({ ...entry }))
  const existing = moderators.find((entry) => entry.pubkey === pk)
  if (existing) {
    if (existing.removedAt === null) {
      if (existing.scopes !== undefined && JSON.stringify(existing.scopes) === JSON.stringify(scopes)) {
        return { ...base, moderators }
      }
      existing.scopes = scopes
      if (opts.reason) existing.reason = opts.reason
      return { ...base, moderators, updatedAt: Math.max(at, base.updatedAt + 1), sequence: base.sequence + 1 }
    }
    // Re-adding after removal: new grant time with fresh scopes and cleared suspension.
    existing.addedAt = at
    existing.removedAt = null
    existing.scopes = scopes
    delete existing.suspendedAt
    delete existing.suspendedUntil
    if (opts.reason) existing.reason = opts.reason
  } else {
    moderators.push({
      pubkey: pk,
      addedAt: at,
      removedAt: null,
      scopes,
      ...(opts.reason ? { reason: opts.reason } : {}),
    })
  }
  void roots
  return { ...base, moderators, updatedAt: Math.max(at, base.updatedAt + 1), sequence: base.sequence + 1 }
}

export function removeModeratorFromGovernance(
  governance: DatingGovernancePayload | null,
  roots: string[],
  pubkey: string,
  at = Date.now(),
  reason = '',
): DatingGovernancePayload {
  const pk = pubkey.toLowerCase()
  if (roots.includes(pk)) throw new Error('Governance root moderators cannot be removed through the moderator list')
  if (!governance) throw new Error('No Dating governance event exists yet')
  const moderators: DatingGovernanceEntry[] = governance.moderators.map((entry) => ({ ...entry }))
  const existing = moderators.find((entry) => entry.pubkey === pk)
  if (!existing || existing.removedAt !== null) throw new Error('This participant is not an active Dating moderator')
  existing.removedAt = at
  if (reason) existing.reason = reason
  return { ...governance, moderators, updatedAt: Math.max(at, governance.updatedAt + 1), sequence: governance.sequence + 1 }
}

export function suspendModeratorInGovernance(
  governance: DatingGovernancePayload | null,
  roots: string[],
  pubkey: string,
  until: number,
  at = Date.now(),
  reason = '',
): DatingGovernancePayload {
  const pk = pubkey.toLowerCase()
  if (roots.includes(pk)) throw new Error('Governance root moderators cannot be suspended through the moderator list')
  if (!governance) throw new Error('No Dating governance event exists yet')
  if (!Number.isFinite(until) || until <= at) throw new Error('Moderator suspension expiry must be in the future')
  const moderators: DatingGovernanceEntry[] = governance.moderators.map((entry) => ({ ...entry }))
  const existing = moderators.find((entry) => entry.pubkey === pk)
  if (!existing || existing.removedAt !== null) throw new Error('This participant is not an active Dating moderator')
  existing.suspendedAt = at
  existing.suspendedUntil = until
  if (reason) existing.reason = reason
  return { ...governance, moderators, updatedAt: Math.max(at, governance.updatedAt + 1), sequence: governance.sequence + 1 }
}

export function restoreModeratorInGovernance(
  governance: DatingGovernancePayload | null,
  roots: string[],
  pubkey: string,
  at = Date.now(),
  reason = '',
): DatingGovernancePayload {
  const pk = pubkey.toLowerCase()
  if (!governance) throw new Error('No Dating governance event exists yet')
  const moderators: DatingGovernanceEntry[] = governance.moderators.map((entry) => ({ ...entry }))
  const existing = moderators.find((entry) => entry.pubkey === pk)
  if (!existing || existing.removedAt !== null) throw new Error('This participant is not an active Dating moderator')
  delete existing.suspendedAt
  delete existing.suspendedUntil
  if (reason) existing.reason = reason
  void roots
  return { ...governance, moderators, updatedAt: Math.max(at, governance.updatedAt + 1), sequence: governance.sequence + 1 }
}

// ---------------------------------------------------------------------------
// Moderation reducer
// ---------------------------------------------------------------------------

export interface DatingReportCase {
  reportId: string
  status: DatingReportStatus
  assignedModeratorPubkey: string | null
  actions: DatingModerationActionRecord[]
  decisionEventIds: string[]
  appealIds: string[]
  createdAt: number
  updatedAt: number
  targetPubkey: string | null
  lastDecision: DatingModerationActionPayload | null
}

export interface DatingEnforcementDecision {
  eventId: string
  targetPubkey: string
  action: 'warning' | 'suspend' | 'remove' | 'restrict'
  actorPubkey: string
  createdAt: number
  expiresAt?: number
  modifiedExpiresAt?: number
  reason: string
  policy: string
  category?: ModerationActionCategory
  reportId?: string
  targetType?: ModerationTargetType
  targetId?: string
  overturnedBy?: {
    appealId: string
    decision: DatingModerationDecision
    actorPubkey: string
    at: number
  }
}

export interface DatingAppealState {
  appealId: string
  appellantPubkey: string | null
  targetDecisionEventId: string | null
  createdAt: number
  status: 'pending' | 'under_review' | 'decided'
  assignedModeratorPubkey: string | null
  reviewerPubkey: string | null
  outcome: DatingModerationDecision | null
  reason: string
  decidedAt: number | null
  actions: DatingModerationActionRecord[]
}

export interface DatingModerationState {
  actions: DatingModerationActionRecord[]
  reports: Record<string, DatingReportCase>
  decisions: Record<string, DatingEnforcementDecision>
  appeals: Record<string, DatingAppealState>
  /** Content moderation state keyed by `<targetType>:<targetId>`. */
  content: Record<string, ContentModerationTarget>
  /** Store-scoped publishing bans keyed by `<storeAddress>:<targetPubkey>`. */
  storeBans: Record<string, StorePublishBanState>
  /** Escrow/dispute moderator approval quorums keyed by `<targetType>:<targetId>`. */
  quorums: Record<string, DisputeQuorumState>
}

export interface DatingEnforcementState {
  targetPubkey: string
  removed: boolean
  removalDecision: DatingEnforcementDecision | null
  suspended: boolean
  suspensionDecision: DatingEnforcementDecision | null
  suspensionExpiresAt: number | null
  restricted: boolean
  restrictionDecision: DatingEnforcementDecision | null
  restrictionExpiresAt: number | null
  warningCount: number
  activeWarnings: DatingEnforcementDecision[]
  blockingReason: string
}

export function createDatingModerationState(): DatingModerationState {
  return { actions: [], reports: {}, decisions: {}, appeals: {}, content: {}, storeBans: {}, quorums: {} }
}

export function registerReport(
  state: DatingModerationState,
  input: { reportId: string; createdAt: number; targetPubkey?: string | null },
): void {
  if (state.reports[input.reportId]) return
  state.reports[input.reportId] = {
    reportId: input.reportId,
    status: 'pending',
    assignedModeratorPubkey: null,
    actions: [],
    decisionEventIds: [],
    appealIds: [],
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    targetPubkey: input.targetPubkey ?? null,
    lastDecision: null,
  }
}

export function registerAppeal(
  state: DatingModerationState,
  input: { appealId: string; appellantPubkey: string; targetDecisionEventId: string; createdAt: number },
): void {
  if (!state.appeals[input.appealId]) {
    state.appeals[input.appealId] = {
      appealId: input.appealId,
      appellantPubkey: input.appellantPubkey,
      targetDecisionEventId: input.targetDecisionEventId,
      createdAt: input.createdAt,
      status: 'pending',
      assignedModeratorPubkey: null,
      reviewerPubkey: null,
      outcome: null,
      reason: '',
      decidedAt: null,
      actions: [],
    }
  }
  const decision = state.decisions[input.targetDecisionEventId]
  if (decision?.reportId) {
    const report = state.reports[decision.reportId]
    if (report && !report.appealIds.includes(input.appealId)) report.appealIds.push(input.appealId)
  }
}

function ensureReport(state: DatingModerationState, reportId: string, at: number): DatingReportCase {
  if (!state.reports[reportId]) {
    registerReport(state, { reportId, createdAt: at })
  }
  return state.reports[reportId]
}

function ensureAppeal(state: DatingModerationState, appealId: string, at: number): DatingAppealState {
  if (!state.appeals[appealId]) {
    state.appeals[appealId] = {
      appealId,
      appellantPubkey: null,
      targetDecisionEventId: null,
      createdAt: at,
      status: 'pending',
      assignedModeratorPubkey: null,
      reviewerPubkey: null,
      outcome: null,
      reason: '',
      decidedAt: null,
      actions: [],
    }
  }
  return state.appeals[appealId]
}

/** Required approvals for an escrow/dispute decision: ceil(N / 2), never 0. */
export function calculateQuorumThreshold(eligibleCount: number): number {
  const n = Math.max(0, Math.floor(Number(eligibleCount) || 0))
  if (n <= 0) return 0
  return Math.ceil(n / 2)
}

function requiredScopesForAction(p: DatingModerationActionPayload): { scopes: ModeratorScope[]; legacyDating: boolean } {
  if (p.action === 'store-ban' || p.action === 'store-unban' || p.targetType === 'store-publish') {
    return { scopes: ['products', 'stores'], legacyDating: false }
  }
  if (p.action === 'quorum-approve' || p.targetType === 'dispute' || p.targetType === 'escrow') {
    if (p.targetType === 'escrow') return { scopes: ['escrow'], legacyDating: false }
    return { scopes: ['disputes'], legacyDating: false }
  }
  switch (p.targetType) {
    case 'post':
      return { scopes: ['posts'], legacyDating: false }
    case 'product':
      return { scopes: ['products'], legacyDating: false }
    case 'store':
      return { scopes: ['stores'], legacyDating: false }
    case 'profile':
      return { scopes: ['profiles'], legacyDating: false }
    case 'moderator':
      return { scopes: ['governance'], legacyDating: false }
    case 'dating':
    case undefined:
      return { scopes: ['dating'], legacyDating: true }
    default:
      return { scopes: ['dating'], legacyDating: true }
  }
}

export function applyModerationAction(
  state: DatingModerationState,
  record: DatingModerationActionRecord,
  governance: DatingGovernancePayload | null,
  roots: string[],
  opts: { now?: number } = {},
): { applied: boolean; error: string } {
  const p = record.payload
  const actor = record.signerPubkey.toLowerCase()
  if (p.actorPubkey !== actor) return { applied: false, error: 'Action actor does not match signer' }
  if (isGovernanceRevokedAt(actor, p.createdAt)) {
    return { applied: false, error: 'Moderator credential has been revoked' }
  }
  if (
    !Number.isFinite(record.eventCreatedAtSec) ||
    Math.abs(record.eventCreatedAtSec * 1000 - p.createdAt) > 5 * 60_000
  ) {
    return { applied: false, error: 'Action timestamp does not match signed event time' }
  }
  const { scopes: requiredScopes, legacyDating } = requiredScopesForAction(p)
  if (!isModeratorForAnyScopeAt(governance, roots, actor, requiredScopes, p.createdAt)) {
    const label = legacyDating ? 'Dating moderator' : `moderator for ${requiredScopes.join('/')}`
    return { applied: false, error: `Signer was not an active ${label} at action time` }
  }
  if (state.actions.some((a) => a.eventId === record.eventId)) return { applied: false, error: 'Duplicate moderation action' }

  const targetType: ModerationTargetType = p.targetType ?? 'dating'
  const isContentTarget = targetType === 'post' || targetType === 'product' || targetType === 'store'
  if (
    (targetType === 'profile' || targetType === 'dating') &&
    p.targetPubkey &&
    p.targetPubkey.toLowerCase() === actor &&
    p.action !== 'appeal-claim' &&
    p.action !== 'appeal-decision'
  ) {
    return { applied: false, error: 'Moderators cannot apply enforcement to themselves' }
  }
  if (p.action === 'quorum-approve') {
    if (p.conflictPubkeys?.some((pk) => pk.toLowerCase() === actor)) {
      return { applied: false, error: 'Moderator has a conflict of interest for this decision' }
    }
    if (p.targetType === 'escrow') {
      // escrow scope was already checked above according to targetType; ensure exact scope
      if (!isModeratorForAnyScopeAt(governance, roots, actor, ['escrow'], p.createdAt)) {
        return { applied: false, error: 'Signer was not an active moderator for escrow at action time' }
      }
    }
  }
  if (p.action === 'assign') {
    const targetModerator = p.assignedModeratorPubkey
    if (!targetModerator || !isModeratorAt(governance, roots, targetModerator, p.createdAt)) {
      return { applied: false, error: 'Assigned moderator is not active' }
    }
  }
  if (p.action === 'appeal-decision') {
    const appeal = p.appealId ? state.appeals[p.appealId] : undefined
    const original = p.targetDecisionEventId ? state.decisions[p.targetDecisionEventId] : undefined
    if (!p.appealId || !appeal) return { applied: false, error: 'Appeal not found for appeal decision' }
    if (!original) return { applied: false, error: 'Original moderation decision not found' }
    if (original.targetPubkey !== p.targetPubkey) return { applied: false, error: 'Appeal target decision mismatch' }
    if (original.reportId && p.reportId && original.reportId !== p.reportId) {
      return { applied: false, error: 'Appeal decision report mismatch' }
    }
    if (appeal.status === 'decided') return { applied: false, error: 'Appeal has already been decided' }
    // Where another active moderator is available, require a different reviewer.
    const modsAtTime = moderatorsAt(governance, roots, p.createdAt)
    const anotherReviewerAvailable = modsAtTime.some((m) => m !== original.actorPubkey)
    if (anotherReviewerAvailable && actor === original.actorPubkey) {
      return { applied: false, error: 'Another moderator must review this appeal' }
    }
  }
  if (p.action === 'appeal-claim') {
    const appeal = p.appealId ? state.appeals[p.appealId] : undefined
    if (!appeal) return { applied: false, error: 'Appeal not found for appeal claim' }
    if (appeal.status === 'decided') return { applied: false, error: 'Appeal has already been decided' }
  }

  // Quorum approval: dedupe one vote per moderator/action and evaluate at action time.
  if (p.action === 'quorum-approve') {
    if (targetType !== 'dispute' && targetType !== 'escrow') {
      return { applied: false, error: 'Quorum approval requires a dispute or escrow target' }
    }
    if (!p.targetId || !p.decision || (p.decision !== 'release' && p.decision !== 'refund')) {
      return { applied: false, error: 'Invalid quorum approval payload' }
    }
    const qKey = `${targetType}:${p.targetId}`
    const existingQuorum = state.quorums[qKey]
    if (existingQuorum?.approvals.some((a) => a.actorPubkey === actor)) {
      return { applied: false, error: 'Moderator already submitted an approval for this decision' }
    }
    if (existingQuorum?.finalizedDecision) {
      return { applied: false, error: 'Decision quorum is already finalized' }
    }
    const scope: ModeratorScope = targetType === 'dispute' ? 'disputes' : 'escrow'
    const eligible = moderatorsForScopeAt(governance, roots, scope, p.createdAt)
    const approval: DisputeQuorumApproval = {
      eventId: record.eventId,
      actorPubkey: actor,
      decision: p.decision,
      reason: p.reason,
      createdAt: p.createdAt,
      conflictPubkeys: [...(p.conflictPubkeys ?? [])],
    }
    let quorum = existingQuorum ?? {
      targetType,
      targetId: p.targetId,
      approvals: [],
      finalizedDecision: null as 'release' | 'refund' | null,
      finalizedAt: null as number | null,
      finalizedEventId: null as string | null,
      eligibleSnapshot: [],
      requiredApprovals: 0,
      validApprovals: [],
    }
    quorum.approvals.push(approval)
    // Recalculate from all approvals valid at this action's timestamp (historical eligibility
    // from signed governance add/remove/suspend timestamps; demoted moderators excluded).
    const eligibleAt = eligible
    const eligibleSet = new Set(eligibleAt)
    const valid = quorum.approvals.filter(
      (a) => eligibleSet.has(a.actorPubkey) && !a.conflictPubkeys.some((pk) => pk.toLowerCase() === a.actorPubkey),
    )
    const required = calculateQuorumThreshold(eligibleAt.length)
    const releaseApprovers = [...new Set(valid.filter((a) => a.decision === 'release').map((a) => a.actorPubkey))].sort()
    const refundApprovers = [...new Set(valid.filter((a) => a.decision === 'refund').map((a) => a.actorPubkey))].sort()
    quorum.eligibleSnapshot = eligibleAt
    quorum.requiredApprovals = required
    if (!quorum.finalizedDecision && required > 0) {
      // The latest action itself must be a valid approval for the winning decision.
      if (approval.decision === 'release' && releaseApprovers.length >= required) {
        quorum.finalizedDecision = 'release'
        quorum.finalizedAt = p.createdAt
        quorum.finalizedEventId = record.eventId
        quorum.validApprovals = releaseApprovers
      } else if (approval.decision === 'refund' && refundApprovers.length >= required) {
        quorum.finalizedDecision = 'refund'
        quorum.finalizedAt = p.createdAt
        quorum.finalizedEventId = record.eventId
        quorum.validApprovals = refundApprovers
      } else {
        quorum.validApprovals = approval.decision === 'release' ? releaseApprovers : refundApprovers
      }
    }
    state.quorums[qKey] = quorum
    state.actions.push(record)
    if (p.reportId) {
      const report = ensureReport(state, p.reportId, p.createdAt)
      report.updatedAt = Math.max(report.updatedAt, p.createdAt)
      report.actions.push(record)
    }
    return { applied: true, error: '' }
  }

  state.actions.push(record)

  if (p.reportId) {
    const report = ensureReport(state, p.reportId, p.createdAt)
    report.updatedAt = Math.max(report.updatedAt, p.createdAt)
    report.actions.push(record)
    if (p.targetPubkey) report.targetPubkey = p.targetPubkey
    if (p.action === 'assign' && p.assignedModeratorPubkey) {
      report.assignedModeratorPubkey = p.assignedModeratorPubkey
      if (report.status === 'pending') report.status = 'under_review'
    } else if (p.action === 'request-info') {
      report.status = 'additional_info_requested'
      if (p.assignedModeratorPubkey) report.assignedModeratorPubkey = p.assignedModeratorPubkey
    } else if (p.action === 'dismiss') {
      report.status = 'resolved_no_violation'
      report.lastDecision = p
    } else if (p.action === 'warning') {
      report.status = 'resolved_warning_issued'
      report.lastDecision = p
    } else if (p.action === 'suspend') {
      report.status = 'resolved_temporary_suspension'
      report.lastDecision = p
    } else if (p.action === 'remove') {
      report.status = 'resolved_profile_removed'
      report.lastDecision = p
    } else if (p.action === 'reopen') {
      report.status = 'under_review'
    } else if (p.action === 'restrict') {
      if (report.status === 'pending') report.status = 'under_review'
      report.lastDecision = p
    } else if (
      p.action === 'approve' ||
      p.action === 'reject' ||
      p.action === 'restore' ||
      p.action === 'edit' ||
      p.action === 'store-ban' ||
      p.action === 'store-unban'
    ) {
      report.lastDecision = p
      if (p.action === 'restore' || p.action === 'approve' || p.action === 'store-unban') {
        report.status = 'resolved_no_violation'
      } else if (p.action === 'reject' || p.action === 'store-ban') {
        report.status = 'resolved_profile_removed'
      } else if (p.action === 'edit') {
        report.status = 'resolved_no_violation'
      }
    }
    if (['warning', 'suspend', 'remove', 'restrict'].includes(p.action)) {
      if (!report.decisionEventIds.includes(record.eventId)) report.decisionEventIds.push(record.eventId)
    }
  }

  // Content moderation actions (1-of-N): deterministically derive visible/hidden state.
  if (isContentTarget) {
    const type = targetType as 'post' | 'product' | 'store'
    if (!p.targetId) return { applied: false, error: 'Content target id missing' }
    const key = `${type}:${p.targetId}`
    const existing = state.content[key]
    const currentStatus = existing?.status ?? 'visible'
    const target: ContentModerationTarget =
      existing ?? {
        targetType: type,
        targetId: p.targetId,
        targetPubkey: p.targetPubkey ?? null,
        status: 'visible',
        hidden: false,
        actions: [],
        edits: {},
        previousState: null,
        resultingState: null,
        updatedAt: p.createdAt,
        lastAction: null,
      }
    target.previousState = p.previousState ?? currentStatus
    if (p.targetPubkey) target.targetPubkey = p.targetPubkey
    let nextStatus: ContentModerationTarget['status'] = currentStatus
    if (p.action === 'approve' || p.action === 'restore') {
      nextStatus = 'approved'
    } else if (p.action === 'reject') {
      nextStatus = 'rejected'
    } else if (p.action === 'remove') {
      nextStatus = 'removed'
    } else if (p.action === 'restrict') {
      nextStatus = 'restricted'
    } else if (p.action === 'edit') {
      nextStatus = currentStatus === 'removed' || currentStatus === 'rejected' ? currentStatus : 'approved'
      if (p.edits) target.edits = { ...target.edits, ...p.edits }
    }
    target.status = nextStatus
    target.hidden = nextStatus === 'rejected' || nextStatus === 'removed' || nextStatus === 'restricted'
    target.resultingState = nextStatus
    target.updatedAt = Math.max(target.updatedAt, p.createdAt)
    target.lastAction = p
    target.actions.push(record)
    state.content[key] = target
    return { applied: true, error: '' }
  }

  // Store-specific publishing bans (scoped, permanent or expiring).
  if (p.action === 'store-ban' || p.action === 'store-unban') {
    if (!p.targetPubkey || !p.storeAddress || !STORE_ADDRESS_RE.test(p.storeAddress)) {
      return { applied: false, error: 'Invalid store publishing ban target' }
    }
    const key = `${p.storeAddress}:${p.targetPubkey}`
    const existing = state.storeBans[key]
    const ban: StorePublishBanState =
      existing ?? {
        storeAddress: p.storeAddress,
        targetPubkey: p.targetPubkey,
        active: false,
        reason: '',
        actorPubkey: actor,
        eventId: record.eventId,
        createdAt: p.createdAt,
        updatedAt: p.createdAt,
        actions: [],
      }
    ban.actions.push(record)
    ban.updatedAt = Math.max(ban.updatedAt, p.createdAt)
    if (p.action === 'store-ban') {
      ban.active = true
      ban.reason = p.reason
      ban.actorPubkey = actor
      ban.eventId = record.eventId
      ban.createdAt = p.createdAt
      if (p.expiresAt !== undefined) ban.expiresAt = p.expiresAt
      else delete ban.expiresAt
      if (p.durationHours !== undefined) ban.durationHours = p.durationHours
      else delete ban.durationHours
      delete ban.liftedAt
      delete ban.liftedBy
      delete ban.liftReason
    } else {
      ban.active = false
      ban.liftedAt = p.createdAt
      ban.liftedBy = actor
      ban.liftReason = p.reason
    }
    state.storeBans[key] = ban
    return { applied: true, error: '' }
  }

  if (p.action === 'moderator-role-change') {
    return { applied: true, error: '' }
  }

  // Enforcement decisions for profiles / Dating profiles.
  if (['warning', 'suspend', 'remove', 'restrict'].includes(p.action)) {
    if (!p.targetPubkey) return { applied: false, error: 'Enforcement action is missing target' }
    state.decisions[record.eventId] = {
      eventId: record.eventId,
      targetPubkey: p.targetPubkey,
      action: p.action as DatingEnforcementDecision['action'],
      actorPubkey: actor,
      createdAt: p.createdAt,
      ...(p.expiresAt !== undefined ? { expiresAt: p.expiresAt } : {}),
      reason: p.reason,
      policy: p.policy,
      ...(p.category ? { category: p.category } : {}),
      ...(p.reportId ? { reportId: p.reportId } : {}),
      targetType,
      ...(p.targetId ? { targetId: p.targetId } : {}),
    }
  }

  if (p.action === 'appeal-claim' && p.appealId) {
    const appeal = ensureAppeal(state, p.appealId, p.createdAt)
    appeal.status = 'under_review'
    appeal.assignedModeratorPubkey = p.assignedModeratorPubkey ?? actor
    appeal.actions.push(record)
  }
  if (
    p.action === 'appeal-decision' &&
    p.appealId &&
    p.targetDecisionEventId &&
    p.targetPubkey &&
    (p.decision === 'upheld' || p.decision === 'overturned' || p.decision === 'modified')
  ) {
    const appeal = ensureAppeal(state, p.appealId, p.createdAt)
    appeal.status = 'decided'
    appeal.assignedModeratorPubkey = p.assignedModeratorPubkey ?? appeal.assignedModeratorPubkey ?? actor
    appeal.reviewerPubkey = actor
    appeal.outcome = p.decision
    appeal.reason = p.reason
    appeal.decidedAt = p.createdAt
    appeal.actions.push(record)
    const decision = state.decisions[p.targetDecisionEventId]
    if (decision) {
      if (p.decision === 'overturned') {
        decision.overturnedBy = { appealId: p.appealId, decision: p.decision, actorPubkey: actor, at: p.createdAt }
      } else if (p.decision === 'modified' && p.expiresAt !== undefined) {
        decision.modifiedExpiresAt = p.expiresAt
      }
    }
  }

  return { applied: true, error: '' }
}

export function enforcementForPubkey(
  state: DatingModerationState,
  pubkey: string,
  now = Date.now(),
): DatingEnforcementState {
  const pk = pubkey.toLowerCase()
  const decisions = Object.values(state.decisions).filter(
    (d) => d.targetPubkey === pk && (d.targetType === undefined || d.targetType === 'dating' || d.targetType === 'profile'),
  )
  const warnings = decisions.filter((d) => d.action === 'warning' && !d.overturnedBy)
  const removal = decisions
    .filter((d) => d.action === 'remove' && !d.overturnedBy)
    .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
  let suspension: DatingEnforcementDecision | null = null
  for (const d of decisions) {
    if (d.action !== 'suspend' || d.overturnedBy) continue
    const exp = d.modifiedExpiresAt ?? d.expiresAt
    if (exp === undefined || exp <= now) continue
    if (!suspension || (suspension.modifiedExpiresAt ?? suspension.expiresAt ?? 0) < exp) suspension = d
  }
  let restriction: DatingEnforcementDecision | null = null
  let restrictionExpiresAt: number | null = null
  for (const d of decisions) {
    if (d.action !== 'restrict' || d.overturnedBy) continue
    const exp = d.modifiedExpiresAt ?? d.expiresAt
    if (exp !== undefined && exp <= now) continue
    if (!restriction) {
      restriction = d
      restrictionExpiresAt = exp ?? null
      continue
    }
    const currentExp = restrictionExpiresAt ?? Number.POSITIVE_INFINITY
    const nextExp = exp ?? Number.POSITIVE_INFINITY
    if (nextExp > currentExp) {
      restriction = d
      restrictionExpiresAt = exp ?? null
    }
  }
  const suspensionExpiresAt = suspension ? suspension.modifiedExpiresAt ?? suspension.expiresAt ?? null : null
  const removed = !!removal
  const suspended = !!suspension
  const restricted = !!restriction
  let blockingReason = ''
  if (removed) blockingReason = removal?.targetType === 'profile' ? 'Profile was removed by moderation' : 'Dating profile was removed by moderation'
  else if (suspended) blockingReason = suspension?.targetType === 'profile' ? 'Profile is temporarily suspended' : 'Dating profile is temporarily suspended'
  else if (restricted) blockingReason = restriction?.targetType === 'profile' ? 'Profile publishing is restricted' : 'Dating profile creation/publishing is restricted'
  return {
    targetPubkey: pk,
    removed,
    removalDecision: removal,
    suspended,
    suspensionDecision: suspension,
    suspensionExpiresAt,
    restricted,
    restrictionDecision: restriction,
    restrictionExpiresAt,
    warningCount: warnings.length,
    activeWarnings: warnings,
    blockingReason,
  }
}

/** Platform-wide profile status only from explicit profile-scope actions (Dating actions stay Dating-scoped). */
export function platformProfileEnforcementForPubkey(
  state: DatingModerationState,
  pubkey: string,
  now = Date.now(),
): DatingEnforcementState {
  const pk = pubkey.toLowerCase()
  const decisions = Object.values(state.decisions).filter((d) => d.targetPubkey === pk && d.targetType === 'profile')
  const warnings = decisions.filter((d) => d.action === 'warning' && !d.overturnedBy)
  const removal = decisions
    .filter((d) => d.action === 'remove' && !d.overturnedBy)
    .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
  let suspension: DatingEnforcementDecision | null = null
  for (const d of decisions) {
    if (d.action !== 'suspend' || d.overturnedBy) continue
    const exp = d.modifiedExpiresAt ?? d.expiresAt
    if (exp === undefined || exp <= now) continue
    if (!suspension || (suspension.modifiedExpiresAt ?? suspension.expiresAt ?? 0) < exp) suspension = d
  }
  let restriction: DatingEnforcementDecision | null = null
  let restrictionExpiresAt: number | null = null
  for (const d of decisions) {
    if (d.action !== 'restrict' || d.overturnedBy) continue
    const exp = d.modifiedExpiresAt ?? d.expiresAt
    if (exp !== undefined && exp <= now) continue
    const currentExp = restrictionExpiresAt ?? Number.POSITIVE_INFINITY
    const nextExp = exp ?? Number.POSITIVE_INFINITY
    if (!restriction || nextExp > currentExp) {
      restriction = d
      restrictionExpiresAt = exp ?? null
    }
  }
  const removed = !!removal
  const suspended = !!suspension
  const restricted = !!restriction
  return {
    targetPubkey: pk,
    removed,
    removalDecision: removal,
    suspended,
    suspensionDecision: suspension,
    suspensionExpiresAt: suspension ? suspension.modifiedExpiresAt ?? suspension.expiresAt ?? null : null,
    restricted,
    restrictionDecision: restriction,
    restrictionExpiresAt,
    warningCount: warnings.length,
    activeWarnings: warnings,
    blockingReason: removed
      ? 'Profile was removed by moderation'
      : suspended
        ? 'Profile is temporarily suspended'
        : restricted
          ? 'Profile publishing is restricted'
          : '',
  }
}

export function isDatingInteractionBlocked(enforcement: DatingEnforcementState): boolean {
  return enforcement.removed || enforcement.suspended || enforcement.restricted
}

export function isModeratorRoleAction(action: DatingModerationActionType): boolean {
  return action === 'moderator-role-change'
}

export function contentTargetKey(targetType: string, targetId: string): string {
  return `${targetType}:${targetId}`
}

export function contentModerationFor(
  state: DatingModerationState,
  targetType: 'post' | 'product' | 'store',
  targetId: string,
): ContentModerationTarget | null {
  return state.content[contentTargetKey(targetType, targetId)] ?? null
}

export function storeBanKey(storeAddress: string, targetPubkey: string): string {
  return `${storeAddress.toLowerCase()}:${targetPubkey.toLowerCase()}`
}

export function storeBanIsActive(ban: StorePublishBanState | undefined, now = Date.now()): boolean {
  if (!ban || !ban.active) return false
  if (ban.expiresAt !== undefined && ban.expiresAt <= now) return false
  return true
}

export function activeStoreBanFor(
  state: DatingModerationState,
  storeAddress: string,
  targetPubkey: string,
  now = Date.now(),
): StorePublishBanState | null {
  const ban = state.storeBans[storeBanKey(storeAddress, targetPubkey)]
  return storeBanIsActive(ban, now) ? ban ?? null : null
}

export function activeStoreBansForPubkey(
  state: DatingModerationState,
  targetPubkey: string,
  now = Date.now(),
): StorePublishBanState[] {
  const pk = targetPubkey.toLowerCase()
  return Object.values(state.storeBans).filter((b) => b.targetPubkey === pk && storeBanIsActive(b, now))
}

/** Evaluate a dispute/escrow quorum against the current active eligible moderator set. */
export function evaluateDisputeQuorum(
  state: DatingModerationState,
  governance: DatingGovernancePayload | null,
  roots: string[],
  targetType: 'dispute' | 'escrow',
  targetId: string,
  now = Date.now(),
): DisputeQuorumEvaluation {
  const scope: ModeratorScope = targetType === 'dispute' ? 'disputes' : 'escrow'
  const eligibleModerators = moderatorsForScopeAt(governance, roots, scope, now)
  const required = calculateQuorumThreshold(eligibleModerators.length)
  const qKey = `${targetType}:${targetId}`
  const stored = state.quorums[qKey]
  const approvals = stored?.approvals ?? []
  const eligibleSet = new Set(eligibleModerators)
  const valid = approvals.filter(
    (a) =>
      eligibleSet.has(a.actorPubkey) &&
      !a.conflictPubkeys.some((pk) => pk.toLowerCase() === a.actorPubkey),
  )
  const releaseApprovers = [...new Set(valid.filter((a) => a.decision === 'release').map((a) => a.actorPubkey))].sort()
  const refundApprovers = [...new Set(valid.filter((a) => a.decision === 'refund').map((a) => a.actorPubkey))].sort()
  let finalizedDecision: 'release' | 'refund' | null = stored?.finalizedDecision ?? null
  let finalizedAt = stored?.finalizedAt ?? null
  let finalizedEventId = stored?.finalizedEventId ?? null
  // If not yet finalized at action time but current eligibility now reaches threshold, keep pending
  // until an explicit approval action finalizes; report current counts so UI/API can guide action.
  return {
    targetType,
    targetId,
    eligibleSnapshot: eligibleModerators,
    eligibleModerators,
    requiredApprovals: required,
    validApprovals: finalizedDecision ? (finalizedDecision === 'release' ? releaseApprovers : refundApprovers) : [],
    approvals,
    counts: { release: releaseApprovers.length, refund: refundApprovers.length },
    validApprovers: { release: releaseApprovers, refund: refundApprovers },
    finalized: !!finalizedDecision,
    finalizedDecision,
    finalizedAt,
    finalizedEventId,
    thresholdMet:
      !!finalizedDecision ||
      (required > 0 && (releaseApprovers.length >= required || refundApprovers.length >= required)),
  }
}
