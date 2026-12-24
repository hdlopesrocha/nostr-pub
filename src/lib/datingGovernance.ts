/**
 * Dating governance, moderation state and enforcement reducer (pure logic).
 *
 * The existing repository has room-scoped audio moderators and marketplace
 * arbiters, but no platform-wide moderation role registry. Dating needs a single
 * authoritative global role source; it is defined as signed kind-30095
 * governance events anchored to configured root public key(s), using the same
 * Nostr identity/signature verification as every other feature. All protected
 * actions re-check the currently active moderator set at execution time and the
 * reducer validates the signer was a moderator at the action timestamp.
 *
 * Enforcement is derived deterministically from immutable signed action events:
 *   - suspension/restriction expire automatically via their signed expiresAt;
 *   - removal is permanent until overturned through a reviewed appeal;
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
} from './datingProtocol'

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

const HEX64_RE = /^[0-9a-f]{64}$/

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

export function validateGovernanceRecord(
  record: DatingGovernanceEventRecord,
  roots: string[],
): { valid: boolean; error: string } {
  if (!roots.length) return { valid: false, error: 'No Dating governance root is configured' }
  if (!isGovernanceRoot(roots, record.signerPubkey)) {
    return { valid: false, error: 'Governance event is not signed by a configured governance root' }
  }
  if (!record.eventId || !/^[0-9a-f]{64}$/i.test(record.eventId)) return { valid: false, error: 'Invalid governance event id' }
  const p = record.payload
  if (p.v !== 1 || p.type !== 'dating-governance') return { valid: false, error: 'Invalid governance payload' }
  if (!Number.isFinite(p.updatedAt) || p.updatedAt <= 0) return { valid: false, error: 'Invalid governance timestamp' }
  if (p.sequence < 0) return { valid: false, error: 'Invalid governance sequence' }
  for (const entry of p.moderators) {
    if (!HEX64_RE.test(entry.pubkey)) return { valid: false, error: 'Invalid moderator pubkey in governance' }
    if (!Number.isFinite(entry.addedAt) || entry.addedAt < 0) return { valid: false, error: 'Invalid moderator addedAt' }
    if (entry.removedAt !== null && (!Number.isFinite(entry.removedAt) || entry.removedAt < entry.addedAt)) {
      return { valid: false, error: 'Invalid moderator removedAt' }
    }
  }
  return { valid: true, error: '' }
}

/** Pick the newest valid governance event (highest sequence, then updatedAt, then event time). */
export function pickLatestGovernance(
  records: DatingGovernanceEventRecord[],
  roots: string[],
): DatingGovernanceSnapshot | null {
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

/** Active moderators at a timestamp. Governance roots are always authorized anchors. */
export function moderatorsAt(governance: DatingGovernancePayload | null, roots: string[], at = Date.now()): string[] {
  const out = new Set<string>(roots.map((p) => p.toLowerCase()))
  if (governance) {
    for (const entry of governance.moderators) {
      if (entry.addedAt <= at && (entry.removedAt === null || at < entry.removedAt)) out.add(entry.pubkey)
    }
  }
  return [...out].sort()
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
  return governance.moderators.some(
    (entry) => entry.pubkey === pk && entry.addedAt <= at && (entry.removedAt === null || at < entry.removedAt),
  )
}

export function currentModerators(governance: DatingGovernancePayload | null, roots: string[]): string[] {
  return moderatorsAt(governance, roots, Date.now())
}

/** Current recipients for new sealed reports/notes/appeals (roots + currently active moderators). */
export function moderationRecipients(governance: DatingGovernancePayload | null, roots: string[]): string[] {
  return moderatorsAt(governance, roots, Date.now())
}

export function addModeratorToGovernance(
  governance: DatingGovernancePayload | null,
  roots: string[],
  pubkey: string,
  at = Date.now(),
): DatingGovernancePayload {
  const pk = pubkey.toLowerCase()
  if (!HEX64_RE.test(pk)) throw new Error('Enter a valid moderator public key')
  const base = governance ?? { v: 1 as const, type: 'dating-governance' as const, moderators: [], updatedAt: at, sequence: 0 }
  const moderators: DatingGovernanceEntry[] = base.moderators.map((entry) => ({ ...entry }))
  const existing = moderators.find((entry) => entry.pubkey === pk)
  if (existing) {
    if (existing.removedAt === null) return { ...base, moderators }
    // Re-adding after removal: move removedAt to null and update addedAt to the new grant time.
    existing.addedAt = at
    existing.removedAt = null
  } else {
    moderators.push({ pubkey: pk, addedAt: at, removedAt: null })
  }
  void roots
  return { ...base, moderators, updatedAt: at, sequence: base.sequence + 1 }
}

export function removeModeratorFromGovernance(
  governance: DatingGovernancePayload | null,
  roots: string[],
  pubkey: string,
  at = Date.now(),
): DatingGovernancePayload {
  const pk = pubkey.toLowerCase()
  if (roots.includes(pk)) throw new Error('Governance root moderators cannot be removed through the moderator list')
  if (!governance) throw new Error('No Dating governance event exists yet')
  const moderators: DatingGovernanceEntry[] = governance.moderators.map((entry) => ({ ...entry }))
  const existing = moderators.find((entry) => entry.pubkey === pk)
  if (!existing || existing.removedAt !== null) throw new Error('This participant is not an active Dating moderator')
  existing.removedAt = at
  return { ...governance, moderators, updatedAt: at, sequence: governance.sequence + 1 }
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
  category?: DatingReportCategory
  reportId?: string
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
  return { actions: [], reports: {}, decisions: {}, appeals: {} }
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

export function applyModerationAction(
  state: DatingModerationState,
  record: DatingModerationActionRecord,
  governance: DatingGovernancePayload | null,
  roots: string[],
): { applied: boolean; error: string } {
  const p = record.payload
  const actor = record.signerPubkey.toLowerCase()
  if (p.actorPubkey !== actor) return { applied: false, error: 'Action actor does not match signer' }
  if (
    !Number.isFinite(record.eventCreatedAtSec) ||
    Math.abs(record.eventCreatedAtSec * 1000 - p.createdAt) > 5 * 60_000
  ) {
    return { applied: false, error: 'Action timestamp does not match signed event time' }
  }
  if (!isModeratorAt(governance, roots, actor, p.createdAt)) {
    return { applied: false, error: 'Signer was not an active Dating moderator at action time' }
  }
  if (state.actions.some((a) => a.eventId === record.eventId)) return { applied: false, error: 'Duplicate moderation action' }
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
    }
    if (p.action === 'warning' || p.action === 'suspend' || p.action === 'remove' || p.action === 'restrict') {
      if (!report.decisionEventIds.includes(record.eventId)) report.decisionEventIds.push(record.eventId)
    }
  }

  if (p.action === 'warning' || p.action === 'suspend' || p.action === 'remove' || p.action === 'restrict') {
    if (!p.targetPubkey) return { applied: false, error: 'Enforcement action is missing target' }
    state.decisions[record.eventId] = {
      eventId: record.eventId,
      targetPubkey: p.targetPubkey,
      action: p.action,
      actorPubkey: actor,
      createdAt: p.createdAt,
      ...(p.expiresAt !== undefined ? { expiresAt: p.expiresAt } : {}),
      reason: p.reason,
      policy: p.policy,
      ...(p.category ? { category: p.category } : {}),
      ...(p.reportId ? { reportId: p.reportId } : {}),
    }
  }

  if (p.action === 'appeal-claim' && p.appealId) {
    const appeal = ensureAppeal(state, p.appealId, p.createdAt)
    appeal.status = 'under_review'
    appeal.assignedModeratorPubkey = p.assignedModeratorPubkey ?? actor
    appeal.actions.push(record)
  }
  if (p.action === 'appeal-decision' && p.appealId && p.targetDecisionEventId && p.targetPubkey && p.decision) {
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
  const decisions = Object.values(state.decisions).filter((d) => d.targetPubkey === pk)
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
  if (removed) blockingReason = 'Dating profile was removed by moderation'
  else if (suspended) blockingReason = 'Dating profile is temporarily suspended'
  else if (restricted) blockingReason = 'Dating profile creation/publishing is restricted'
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

export function isDatingInteractionBlocked(enforcement: DatingEnforcementState): boolean {
  return enforcement.removed || enforcement.suspended || enforcement.restricted
}
