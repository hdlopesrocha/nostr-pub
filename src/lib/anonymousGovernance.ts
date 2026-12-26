/**
 * Deterministic anonymous governance reducer.
 *
 * Pure state transitions over decrypted, proof-verified vote payloads.
 * Membership is represented by an anonymous Semaphore LeanIMT; no moderator
 * npubs are stored in the checkpoint (only opaque per-npub lookup boxes and
 * hashed revocation ids). Strict majority is floor(N/2)+1 over a frozen
 * eligibility snapshot. Membership changes increment the epoch and cancel all
 * stale pending decisions, serializing concurrent finalisation deterministically.
 */
import type { Event as NostrEvent } from 'nostr-tools'
import { ALL_MODERATOR_SCOPES } from './datingProtocol'
import {
  GOV_DECISION_TTL_MS,
  GOV_MAX_LEAVES,
  buildGroup,
  buildPaddedGrants,
  checkpointHash,
  decisionIdFor,
  decisionTargetKey,
  decryptLookupBox,
  encryptLookupBox,
  findGrantForRecipient,
  grantTagFor,
  groupRootForLeaves,
  isGrantShape,
  isSealedBox,
  isTransitionShape,
  lookupIdForPubkey,
  openCheckpoint,
  removalSnapshotLeaves,
  requiredApprovalsFor,
  sealCheckpoint,
  scopeFieldForDecision,
  unwrapEpochKeyGrant,
  validateVotePayloadShape,
  verifyActivationRecord,
  verifyGrantRecipientSet,
  verifyVoteProof,
  type GovActivationRecord,
  type GovGenesisContent,
  type GovGrant,
  type GovMemberDescriptor,
  type GovPendingDecision,
  type GovSealedBox,
  type GovState,
  type GovTransition,
  type GovVotePayload,
} from './anonymousGovernanceProtocol'
const HEX64_RE = /^[0-9a-f]{64}$/
const DECIMAL_RE = /^(0|[1-9][0-9]{0,77})$/

export interface LocalCredentialRef {
  salt: string
  commitment: string
  encPubKey: string
  encPrivKeyHex: string
  lookupId?: string
}

export interface GovernanceReductionContext {
  localCredentials?: LocalCredentialRef[]
  /** Optional verification cache keyed by immutable event id. */
  proofCache?: Map<string, { valid: boolean; error: string }>
  /** Skip checking the local recipient grant (used by pure reducer unit tests). */
  skipLocalKeyCheck?: boolean
}

export interface ReducedVoteEvent {
  eventId: string
  eventCreatedAtSec: number
  vote: GovVotePayload
  transition?: GovTransition
}

export interface GovernanceDecisionOutcome {
  decisionId: string
  action: 'admit' | 'remove'
  outcome: 'approved' | 'rejected'
  targetPubkey: string
  targetLookupId: string
  finalizedAt: number
  epoch: number
  newEpochKey?: Uint8Array | null
  newState?: GovState
}

export interface GovernanceVoteResult {
  applied: boolean
  error: string
  state: GovState
  outcome?: GovernanceDecisionOutcome
  newEpochKey?: Uint8Array | null
}

function cloneState(state: GovState): GovState {
  return JSON.parse(JSON.stringify(state)) as GovState
}

function nowFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function activeStateRoot(state: GovState): string {
  return groupRootForLeaves(state.leaves)
}

export function removalSnapshotRootFor(state: GovState, leafIndex: number): string {
  return groupRootForLeaves(removalSnapshotLeaves(state.leaves, leafIndex))
}

export function stateMemberByLookupId(state: GovState, lookupId: string): GovMemberDescriptor | null {
  return state.members.find((m) => m.lookupId === lookupId) ?? null
}

export function memberRootMatches(state: GovState, root: string): boolean {
  try {
    return activeStateRoot(state) === root
  } catch {
    return false
  }
}

export function isGovStateShape(input: unknown): input is GovState {
  if (!input || typeof input !== 'object') return false
  const s = input as Partial<GovState>
  if (s.v !== 1 || s.type !== 'gov-state') return false
  if (!Number.isInteger(s.epoch) || (s.epoch ?? 0) < 1) return false
  if (!Array.isArray(s.leaves) || s.leaves.length === 0 || s.leaves.length > GOV_MAX_LEAVES) return false
  if (!s.leaves.every((l) => typeof l === 'string' && DECIMAL_RE.test(l))) return false
  if (!Array.isArray(s.members)) return false
  if (!Number.isInteger(s.members.length)) return false
  for (const m of s.members) {
    if (!m || typeof m !== 'object') return false
    if (!Number.isInteger(m.leafIndex) || m.leafIndex < 0 || m.leafIndex >= s.leaves.length) return false
    if (typeof m.commitment !== 'string' || !DECIMAL_RE.test(m.commitment) || m.commitment === '0') return false
    if (s.leaves[m.leafIndex] !== m.commitment) return false
    if (typeof m.encPubKey !== 'string' || !HEX64_RE.test(m.encPubKey)) return false
    if (typeof m.lookupId !== 'string' || !HEX64_RE.test(m.lookupId)) return false
    if (!isSealedBox(m.lookupBox)) return false
    if (!Array.isArray(m.scopes)) return false
  }
  const commitments = new Set(s.members.map((m) => m.commitment))
  if (commitments.size !== s.members.length) return false
  const lookups = new Set(s.members.map((m) => m.lookupId))
  if (lookups.size !== s.members.length) return false
  if (!s.pending || typeof s.pending !== 'object' || Array.isArray(s.pending)) return false
  if (!s.targetRounds || typeof s.targetRounds !== 'object' || Array.isArray(s.targetRounds)) return false
  if (!Array.isArray(s.closedDecisions) || !s.closedDecisions.every((x) => typeof x === 'string' && HEX64_RE.test(x))) return false
  if (!Array.isArray(s.revokedLookupIds) || !s.revokedLookupIds.every((x) => typeof x === 'string' && HEX64_RE.test(x))) return false
  if (s.revokedAt !== undefined) {
    if (!s.revokedAt || typeof s.revokedAt !== 'object' || Array.isArray(s.revokedAt)) return false
    for (const [key, value] of Object.entries(s.revokedAt)) {
      if (!HEX64_RE.test(key) || !nowFinite(value)) return false
    }
  }
  if (!nowFinite(s.createdAt) || !nowFinite(s.updatedAt)) return false
  try {
    // Validates leaf encoding and tree construction.
    buildGroup(s.leaves)
  } catch {
    return false
  }
  return true
}

export function createGovernanceStateFromActivations(
  activations: GovActivationRecord[],
  opts: { createdAt?: number; scopes?: string[] } = {},
): GovState {
  if (!Array.isArray(activations) || activations.length === 0) throw new Error('At least one activation is required')
  if (activations.length > GOV_MAX_LEAVES) throw new Error('Credential group capacity exceeded')
  const at = Math.floor(opts.createdAt ?? Date.now())
  const scopes = (opts.scopes?.length ? [...new Set(opts.scopes)] : [...ALL_MODERATOR_SCOPES]).filter((s) =>
    (ALL_MODERATOR_SCOPES as readonly string[]).includes(s),
  )
  if (!scopes.length) throw new Error('At least one moderator scope is required')
  const leaves: string[] = []
  const members: GovMemberDescriptor[] = []
  const seenLookups = new Set<string>()
  const seenCommitments = new Set<string>()
  const seenEncKeys = new Set<string>()
  activations.forEach((activation, index) => {
    const check = verifyActivationRecord(activation)
    if (!check.valid) throw new Error(check.error)
    const lookupId = lookupIdForPubkey(activation.npubHex)
    if (seenLookups.has(lookupId)) throw new Error('Duplicate moderator in initial state')
    if (seenCommitments.has(activation.commitment)) throw new Error('Duplicate credential commitment in initial state')
    if (seenEncKeys.has(activation.encPubKey)) throw new Error('Duplicate credential encryption key in initial state')
    seenLookups.add(lookupId)
    seenCommitments.add(activation.commitment)
    seenEncKeys.add(activation.encPubKey)
    leaves.push(activation.commitment)
    members.push({
      leafIndex: index,
      commitment: activation.commitment,
      encPubKey: activation.encPubKey,
      lookupId,
      lookupBox: encryptLookupBox(activation.npubHex, activation),
      scopes,
      addedEpoch: 1,
    })
  })
  const state: GovState = {
    v: 1,
    type: 'gov-state',
    epoch: 1,
    leaves,
    members,
    pending: {},
    targetRounds: {},
    closedDecisions: [],
    revokedLookupIds: [],
    revokedAt: {},
    createdAt: at,
    updatedAt: at,
  }
  if (!isGovStateShape(state)) throw new Error('Generated genesis state is malformed')
  return state
}

export function createGenesisState(input: {
  activation: GovActivationRecord
  createdAt?: number
  scopes?: string[]
}): GovState {
  return createGovernanceStateFromActivations([input.activation], {
    createdAt: input.createdAt,
    scopes: input.scopes,
  })
}

export function buildGenesisEnvelope(input: {
  state: GovState
  epochKey: Uint8Array
  mode: 'root' | 'open'
  genesisActivation?: GovActivationRecord
  recipientEncPubKeys?: string[]
}): GovGenesisContent {
  if (input.epochKey.length !== 32) throw new Error('Epoch key must be 32 bytes')
  if (!isGovStateShape(input.state) || input.state.epoch !== 1) throw new Error('Invalid genesis state')
  const recipients = input.recipientEncPubKeys ?? input.state.members.map((m) => m.encPubKey)
  if (input.mode === 'open') {
    if (!input.genesisActivation) throw new Error('Open bootstrap requires an activation record')
    if (!recipients.includes(input.genesisActivation.encPubKey)) {
      recipients.push(input.genesisActivation.encPubKey)
    }
  }
  return {
    v: 1,
    type: 'gov-genesis',
    mode: input.mode,
    epoch: 1,
    grants: buildPaddedGrants(1, recipients, input.epochKey),
    checkpoint: sealCheckpoint(1, input.epochKey, input.state),
    ...(input.mode === 'open' && input.genesisActivation ? { genesisActivation: input.genesisActivation } : {}),
  }
}

export function validateGenesisCheckpoint(
  content: GovGenesisContent,
  epochKey: Uint8Array,
): { valid: boolean; state: GovState | null; error: string } {
  try {
    if (!isGrantShape(content.grants[0]) && !Array.isArray(content.grants)) {
      return { valid: false, state: null, error: 'Missing genesis key grants' }
    }
    const state = openCheckpoint(1, epochKey, content.checkpoint)
    if (!isGovStateShape(state) || state.epoch !== 1) return { valid: false, state: null, error: 'Invalid genesis checkpoint' }
    if (state.members.length !== 1) return { valid: false, state: null, error: 'Genesis must appoint exactly one initial moderator' }
    const recipient = state.members[0]
    if (!Array.isArray(content.grants) || !content.grants.some(isGrantShape)) {
      return { valid: false, state: null, error: 'Missing genesis key grants' }
    }
    if (!findGrantForRecipient(1, recipient.encPubKey, content.grants)) {
      return { valid: false, state: null, error: 'Genesis does not grant the epoch key to its initial member' }
    }
    if (content.mode === 'open') {
      const act = content.genesisActivation
      if (!act || !verifyActivationRecord(act).valid) return { valid: false, state: null, error: 'Invalid open bootstrap activation' }
      if (
        recipient.commitment !== act.commitment ||
        recipient.encPubKey !== act.encPubKey ||
        recipient.lookupId !== lookupIdForPubkey(act.npubHex)
      ) {
        return { valid: false, state: null, error: 'Genesis member does not match its activation record' }
      }
    }
    return { valid: true, state, error: '' }
  } catch {
    return { valid: false, state: null, error: 'Invalid genesis checkpoint' }
  }
}

export function validateGenesisContentRecipients(content: GovGenesisContent): { valid: boolean; error: string } {
  if (!Array.isArray(content.grants)) return { valid: false, error: 'Missing genesis grants' }
  if (content.mode === 'open' && content.genesisActivation) {
    const grant = findGrantForRecipient(1, content.genesisActivation.encPubKey, content.grants)
    if (!grant) return { valid: false, error: 'Open bootstrap grant missing' }
  }
  return { valid: true, error: '' }
}

export function transitionRecipients(
  state: GovState,
  decision: Pick<GovPendingDecision, 'action' | 'activation' | 'targetEncPubKey' | 'targetLeafIndex' | 'targetCommitment'>,
): { recipients: string[]; forbidden: string[] } {
  if (decision.action === 'admit') {
    if (!decision.activation) throw new Error('Admission transition requires activation')
    const recipients = state.members.map((m) => m.encPubKey)
    if (!recipients.includes(decision.activation.encPubKey)) recipients.push(decision.activation.encPubKey)
    return { recipients, forbidden: [] }
  }
  const forbidden = decision.targetEncPubKey ? [decision.targetEncPubKey] : []
  const recipients = state.members
    .filter((m) => {
      if (decision.targetLeafIndex !== undefined && m.leafIndex === decision.targetLeafIndex) return false
      if (decision.targetCommitment && m.commitment === decision.targetCommitment) return false
      if (decision.targetEncPubKey && m.encPubKey === decision.targetEncPubKey) return false
      return true
    })
    .map((m) => m.encPubKey)
  return { recipients, forbidden }
}

export function computeApprovedTransitionState(
  state: GovState,
  decision: GovPendingDecision,
  finalizedAt: number,
): GovState {
  const next = cloneState(state)
  next.epoch = state.epoch + 1
  next.pending = {}
  next.targetRounds = {}
  next.closedDecisions = []
  next.updatedAt = Math.max(state.updatedAt, finalizedAt)
  if (decision.action === 'admit') {
    const act = decision.activation
    if (!act) throw new Error('Admission decision is missing activation')
    if (next.members.some((m) => m.lookupId === decision.targetLookupId)) throw new Error('Candidate is already an active moderator')
    if (next.members.some((m) => m.commitment === act.commitment || m.encPubKey === act.encPubKey)) {
      throw new Error('Candidate credential is already active')
    }
    if (next.leaves.length >= GOV_MAX_LEAVES) throw new Error('Credential group capacity exceeded')
    const leafIndex = next.leaves.length
    next.leaves.push(act.commitment)
    next.members.push({
      leafIndex,
      commitment: act.commitment,
      encPubKey: act.encPubKey,
      lookupId: lookupIdForPubkey(act.npubHex),
      lookupBox: encryptLookupBox(act.npubHex, act),
      scopes: [...ALL_MODERATOR_SCOPES],
      addedEpoch: next.epoch,
    })
    next.revokedLookupIds = next.revokedLookupIds.filter((id) => id !== decision.targetLookupId)
    if (next.revokedAt) delete next.revokedAt[decision.targetLookupId]
  } else {
    const member = next.members.find((m) => m.lookupId === decision.targetLookupId)
    if (!member) throw new Error('Removal target is not an active moderator')
    if (decision.targetLeafIndex !== undefined && member.leafIndex !== decision.targetLeafIndex) {
      throw new Error('Removal target leaf mismatch')
    }
    if (decision.targetCommitment && member.commitment !== decision.targetCommitment) {
      throw new Error('Removal target commitment mismatch')
    }
    next.leaves[member.leafIndex] = '0'
    next.members = next.members.filter((m) => m.leafIndex !== member.leafIndex)
    if (!next.revokedLookupIds.includes(decision.targetLookupId)) {
      next.revokedLookupIds.push(decision.targetLookupId)
    }
    next.revokedAt = { ...(next.revokedAt ?? {}), [decision.targetLookupId]: finalizedAt }
  }
  if (!isGovStateShape(next)) throw new Error('Computed transition state is malformed')
  return next
}

export function buildTransitionPackage(input: {
  state: GovState
  decision: GovPendingDecision
  newState: GovState
  newEpochKey: Uint8Array
  decisionId: string
}): GovTransition {
  const { recipients, forbidden } = transitionRecipients(input.state, input.decision)
  void forbidden
  const grants = buildPaddedGrants(input.newState.epoch, recipients, input.newEpochKey)
  const checkpoint = sealCheckpoint(input.newState.epoch, input.newEpochKey, input.newState)
  return {
    decisionId: input.decisionId,
    newEpoch: input.newState.epoch,
    checkpointHash: checkpointHash(input.newState),
    grants,
    checkpoint,
  }
}

export interface TransitionValidationResult {
  valid: boolean
  error: string
  newEpochKey?: Uint8Array | null
}

export function validateTransitionPackage(input: {
  state: GovState
  decision: GovPendingDecision
  expectedNewState: GovState
  transition: unknown
  localCredentials?: LocalCredentialRef[]
  skipLocalKeyCheck?: boolean
}): TransitionValidationResult {
  try {
    const transition = input.transition
    if (!isTransitionShape(transition)) return { valid: false, error: 'Malformed epoch transition' }
    if (transition.decisionId !== input.decision.decisionId) {
      return { valid: false, error: 'Transition decision id mismatch' }
    }
    if (transition.newEpoch !== input.state.epoch + 1 || transition.newEpoch !== input.expectedNewState.epoch) {
      return { valid: false, error: 'Transition epoch mismatch' }
    }
    const expectedHash = checkpointHash(input.expectedNewState)
    if (transition.checkpointHash !== expectedHash) {
      return { valid: false, error: 'Transition checkpoint hash mismatch' }
    }
    const { recipients, forbidden } = transitionRecipients(input.state, input.decision)
    const grantCheck = verifyGrantRecipientSet({
      grants: transition.grants,
      epoch: transition.newEpoch,
      expectedRecipients: recipients,
      forbiddenRecipients: forbidden,
    })
    if (!grantCheck.valid) return { valid: false, error: grantCheck.error }

    const local = input.localCredentials ?? []
    const activeNextCommitments = new Set(input.expectedNewState.members.map((m) => m.commitment))
    const activeNextEncKeys = new Set(input.expectedNewState.members.map((m) => m.encPubKey.toLowerCase()))
    let recoveredKey: Uint8Array | null = null
    let checkedOwnKey = false
    for (const cred of local) {
      const remainsActive = activeNextCommitments.has(cred.commitment) && activeNextEncKeys.has(cred.encPubKey.toLowerCase())
      if (!remainsActive) continue
      if (input.skipLocalKeyCheck) break
      const grant = findGrantForRecipient(transition.newEpoch, cred.encPubKey, transition.grants)
      if (!grant) return { valid: false, error: 'Transition is missing the local member key grant' }
      const key = unwrapEpochKeyGrant(transition.newEpoch, cred.encPrivKeyHex, grant)
      if (!key) return { valid: false, error: 'Could not unwrap the next epoch key' }
      const plain = openCheckpoint(transition.newEpoch, key, transition.checkpoint)
      if (checkpointHash(plain) !== expectedHash) {
        return { valid: false, error: 'Transition checkpoint plaintext does not match expected state' }
      }
      recoveredKey = key
      checkedOwnKey = true
      break
    }
    if (!input.skipLocalKeyCheck && !checkedOwnKey && local.length > 0) {
      // This local identity was the removed target or was not active; it still
      // validates the deterministic state transition but receives no new key.
      const removedLocal = local.some((c) => !activeNextCommitments.has(c.commitment))
      if (!removedLocal) return { valid: false, error: 'No local active member credential found for transition' }
      recoveredKey = null
    } else if (!checkedOwnKey && (input.localCredentials === undefined || input.skipLocalKeyCheck)) {
      // Pure reducer validation without any local key material: AEAD plaintext is
      // covered by the deterministic hash commitment, but only key holders can
      // verify ciphertext. Caller with keys gets the stronger check above.
      recoveredKey = null
    }
    return { valid: true, error: '', newEpochKey: recoveredKey }
  } catch {
    return { valid: false, error: 'Invalid epoch transition package' }
  }
}

function emptyOutcome(decision: GovPendingDecision, outcome: 'approved' | 'rejected', at: number, epoch: number): GovernanceDecisionOutcome {
  return {
    decisionId: decision.decisionId,
    action: decision.action,
    outcome,
    targetPubkey: decision.targetPubkey,
    targetLookupId: decision.targetLookupId,
    finalizedAt: at,
    epoch,
  }
}

function decisionForTarget(
  state: GovState,
  action: 'admit' | 'remove',
  targetLookupId: string,
): GovPendingDecision | null {
  for (const d of Object.values(state.pending)) {
    if (d.action === action && d.targetLookupId === targetLookupId) return d
  }
  return null
}

export async function applyGovVote(
  stateInput: GovState,
  event: ReducedVoteEvent,
  ctx: GovernanceReductionContext = {},
): Promise<GovernanceVoteResult> {
  const state = cloneState(stateInput)
  const rawVote = event.vote
  const shape = validateVotePayloadShape(rawVote)
  if (!shape.valid) return { applied: false, error: shape.error, state }
  const vote = rawVote
  const at = vote.createdAt
  if (event.eventCreatedAtSec !== Math.floor(at / 1000)) {
    return { applied: false, error: 'Vote timestamp does not match signed event time', state }
  }
  if (vote.epoch !== state.epoch) {
    return { applied: false, error: 'Vote is for a stale or unknown governance epoch', state }
  }
  const targetKey = decisionTargetKey(vote.action, vote.targetLookupId)
  let pending = decisionForTarget(state, vote.action, vote.targetLookupId)
  let currentRound = state.targetRounds[targetKey] ?? 0
  let decision: GovPendingDecision
  let expectedRoot: string

  if (pending && at > pending.expiresAt) {
    const nextRound = Math.max(currentRound, pending.round + 1)
    const nextDecisionId = decisionIdFor(state.epoch, vote.action, vote.targetLookupId, nextRound)
    if (vote.choice === 'approve' && vote.round === nextRound && vote.decisionId === nextDecisionId) {
      delete state.pending[pending.decisionId]
      if (!state.closedDecisions.includes(pending.decisionId)) state.closedDecisions.push(pending.decisionId)
      state.targetRounds[targetKey] = nextRound
      currentRound = nextRound
      pending = null
    } else {
      return { applied: false, error: 'Governance decision has expired', state: stateInput }
    }
  }

  if (!pending) {
    if (state.closedDecisions.includes(vote.decisionId)) {
      return { applied: false, error: 'Governance decision is already finalized', state }
    }
    if (vote.round !== currentRound) return { applied: false, error: 'Governance decision round mismatch', state }
    const expectedDecisionId = decisionIdFor(state.epoch, vote.action, vote.targetLookupId, currentRound)
    if (vote.decisionId !== expectedDecisionId) return { applied: false, error: 'Governance decision id mismatch', state }
    if (vote.choice !== 'approve') return { applied: false, error: 'Only an approval vote can open a new governance decision', state }
    if (vote.expiresAt !== at + GOV_DECISION_TTL_MS) {
      return { applied: false, error: 'New governance decisions must use the protocol expiry window', state }
    }

    if (vote.action === 'admit') {
      const act = vote.activation
      if (!act) return { applied: false, error: 'Admission proposal requires a candidate activation record', state }
      const check = verifyActivationRecord(act, { expectedPubkey: vote.targetPubkey })
      if (!check.valid) return { applied: false, error: check.error, state }
      if (lookupIdForPubkey(act.npubHex) !== vote.targetLookupId) {
        return { applied: false, error: 'Activation lookup binding mismatch', state }
      }
      if (state.members.some((m) => m.lookupId === vote.targetLookupId)) {
        return { applied: false, error: 'Candidate is already an active moderator', state }
      }
      if (state.members.some((m) => m.commitment === act.commitment || m.encPubKey === act.encPubKey)) {
        return { applied: false, error: 'Candidate credential is already active', state }
      }
      if (vote.snapshotN !== state.members.length) {
        return { applied: false, error: 'Admission snapshot N does not match active moderators', state }
      }
      if (vote.requiredApprovals !== requiredApprovalsFor(vote.snapshotN)) {
        return { applied: false, error: 'Invalid admission majority threshold', state }
      }
      if (state.members.length === 0) return { applied: false, error: 'No active moderators exist for admission', state }
      const root = activeStateRoot(state)
      if (vote.snapshotRoot !== root) return { applied: false, error: 'Admission snapshot root mismatch', state }
      if (state.leaves.length >= GOV_MAX_LEAVES) return { applied: false, error: 'Credential group capacity exceeded', state }
      expectedRoot = root
      decision = {
        decisionId: vote.decisionId,
        epoch: state.epoch,
        action: 'admit',
        targetPubkey: vote.targetPubkey,
        targetLookupId: vote.targetLookupId,
        snapshotRoot: root,
        snapshotN: state.members.length,
        requiredApprovals: requiredApprovalsFor(state.members.length),
        round: vote.round,
        createdAt: at,
        expiresAt: vote.expiresAt,
        approvalCount: 0,
        rejectionCount: 0,
        nullifiers: [],
        activation: act,
      }
    } else {
      const member = stateMemberByLookupId(state, vote.targetLookupId)
      if (!member) return { applied: false, error: 'Removal target is not an active moderator', state }
      if (vote.targetCommitment !== member.commitment) {
        return { applied: false, error: 'Removal target commitment mismatch', state }
      }
      const binding = decryptLookupBox(vote.targetPubkey, vote.targetLookupId, member.lookupBox)
      if (
        !binding ||
        binding.commitment !== member.commitment ||
        binding.encPubKey !== member.encPubKey ||
        lookupIdForPubkey(binding.npubHex) !== member.lookupId
      ) {
        return { applied: false, error: 'Removal target binding could not be verified', state }
      }
      if (state.members.length <= 1) {
        return { applied: false, error: 'Not enough eligible moderators to remove the sole moderator', state }
      }
      if (vote.snapshotN !== state.members.length - 1) {
        return { applied: false, error: 'Removal snapshot N must exclude the target', state }
      }
      if (vote.requiredApprovals !== requiredApprovalsFor(vote.snapshotN)) {
        return { applied: false, error: 'Invalid removal majority threshold', state }
      }
      if (vote.snapshotRoot !== removalSnapshotRootFor(state, member.leafIndex)) {
        return { applied: false, error: 'Removal snapshot root must exclude the target', state }
      }
      if (vote.round !== currentRound) return { applied: false, error: 'Governance decision round mismatch', state }
      expectedRoot = removalSnapshotRootFor(state, member.leafIndex)
      decision = {
        decisionId: vote.decisionId,
        epoch: state.epoch,
        action: 'remove',
        targetPubkey: vote.targetPubkey,
        targetLookupId: vote.targetLookupId,
        snapshotRoot: expectedRoot,
        snapshotN: state.members.length - 1,
        requiredApprovals: requiredApprovalsFor(state.members.length - 1),
        round: vote.round,
        createdAt: at,
        expiresAt: vote.expiresAt,
        approvalCount: 0,
        rejectionCount: 0,
        nullifiers: [],
        targetCommitment: member.commitment,
        targetEncPubKey: member.encPubKey,
        targetLeafIndex: member.leafIndex,
      }
    }
  } else {
    decision = pending
    if (vote.decisionId !== decision.decisionId) {
      return { applied: false, error: 'Governance decision id does not match the open decision', state }
    }
    if (vote.action !== decision.action || vote.targetPubkey !== decision.targetPubkey || vote.targetLookupId !== decision.targetLookupId) {
      return { applied: false, error: 'Vote target does not match the open decision', state }
    }
    if (
      vote.snapshotRoot !== decision.snapshotRoot ||
      vote.snapshotN !== decision.snapshotN ||
      vote.requiredApprovals !== decision.requiredApprovals ||
      vote.round !== decision.round ||
      vote.epoch !== decision.epoch
    ) {
      return { applied: false, error: 'Vote snapshot does not match the open decision', state }
    }
    if (at > decision.expiresAt) return { applied: false, error: 'Governance decision has expired', state }
    if (vote.expiresAt !== decision.expiresAt) return { applied: false, error: 'Vote expiry does not match the open decision', state }
    if (vote.action === 'admit') {
      if (vote.activation) {
        const act = vote.activation
        if (
          !decision.activation ||
          act.npubHex !== decision.activation.npubHex ||
          act.commitment !== decision.activation.commitment ||
          act.encPubKey !== decision.activation.encPubKey ||
          act.salt !== decision.activation.salt ||
          act.bindingEvent.id !== decision.activation.bindingEvent.id
        ) {
          return { applied: false, error: 'Admission activation does not match the open decision', state }
        }
      }
    } else {
      if (vote.targetCommitment && vote.targetCommitment !== decision.targetCommitment) {
        return { applied: false, error: 'Removal target does not match the open decision', state }
      }
    }
    expectedRoot = decision.snapshotRoot
  }

  const proofCacheKey = event.eventId
  let proofResult = ctx.proofCache?.get(proofCacheKey)
  if (!proofResult) {
    proofResult = await verifyVoteProof({
      vote,
      expectedRoot,
      expectedScope: scopeFieldForDecision(decision.decisionId).toString(),
    })
    ctx.proofCache?.set(proofCacheKey, proofResult)
  }
  if (!proofResult.valid) return { applied: false, error: proofResult.error, state }
  const nullifier = vote.proof.nullifier
  if (decision.nullifiers.includes(nullifier)) {
    return { applied: false, error: 'Duplicate governance decision from the same credential', state }
  }
  decision.nullifiers.push(nullifier)
  if (vote.choice === 'approve') decision.approvalCount++
  else decision.rejectionCount++

  const threshold = decision.requiredApprovals
  if (decision.approvalCount >= threshold) {
    let newState: GovState
    try {
      newState = computeApprovedTransitionState(state, decision, at)
    } catch (err) {
      return { applied: false, error: (err as Error).message, state: stateInput }
    }
    if (at > decision.expiresAt) return { applied: false, error: 'Governance decision has expired', state: stateInput }
    const transitionCheck = validateTransitionPackage({
      state: stateInput,
      decision,
      expectedNewState: newState,
      transition: event.transition,
      localCredentials: ctx.localCredentials,
      skipLocalKeyCheck: ctx.skipLocalKeyCheck,
    })
    if (!transitionCheck.valid) {
      return { applied: false, error: transitionCheck.error, state: stateInput }
    }
    const outcome = emptyOutcome(decision, 'approved', at, newState.epoch)
    outcome.newEpochKey = transitionCheck.newEpochKey ?? null
    outcome.newState = newState
    return { applied: true, error: '', state: newState, outcome, newEpochKey: transitionCheck.newEpochKey ?? null }
  }
  if (decision.rejectionCount >= threshold) {
    delete state.pending[decision.decisionId]
    if (!state.closedDecisions.includes(decision.decisionId)) state.closedDecisions.push(decision.decisionId)
    state.targetRounds[targetKey] = decision.round + 1
    state.updatedAt = Math.max(state.updatedAt, at)
    const outcome = emptyOutcome(decision, 'rejected', at, state.epoch)
    return { applied: true, error: '', state, outcome }
  }
  state.pending[decision.decisionId] = decision
  state.updatedAt = Math.max(state.updatedAt, at)
  if (!isGovStateShape(state)) return { applied: false, error: 'Resulting governance state is malformed', state: stateInput }
  return { applied: true, error: '', state }
}

export interface GovernanceReplayVoteEvent extends ReducedVoteEvent {
  epoch: number
  body: GovSealedBox
}

export interface GovernanceApplyEnvelopeResult {
  applied: boolean
  error: string
  state: GovState
  outcome?: GovernanceDecisionOutcome
  newEpochKey?: Uint8Array | null
  decryptedVote?: GovVotePayload
}

export async function applyGovVoteWithTransition(
  stateInput: GovState,
  event: ReducedVoteEvent,
  ctx: GovernanceReductionContext = {},
): Promise<GovernanceVoteResult> {
  return await applyGovVote(stateInput, event, ctx)
}

export function stateHasMember(state: GovState, credential: LocalCredentialRef): GovMemberDescriptor | null {
  return (
    state.members.find(
      (m) => m.commitment === credential.commitment && m.encPubKey.toLowerCase() === credential.encPubKey.toLowerCase(),
    ) ?? null
  )
}

export function stateHasLookup(state: GovState, lookupId: string): GovMemberDescriptor | null {
  return state.members.find((m) => m.lookupId === lookupId) ?? null
}

export function isRevokedLookup(state: GovState, lookupId: string): boolean {
  return state.revokedLookupIds.includes(lookupId)
}

export function decisionSummaryForMember(decision: GovPendingDecision): {
  decisionId: string
  action: 'admit' | 'remove'
  targetPubkey: string
  approvalCount: number
  rejectionCount: number
  requiredApprovals: number
  snapshotN: number
  createdAt: number
  expiresAt: number
  round: number
} {
  return {
    decisionId: decision.decisionId,
    action: decision.action,
    targetPubkey: decision.targetPubkey,
    approvalCount: decision.approvalCount,
    rejectionCount: decision.rejectionCount,
    requiredApprovals: decision.requiredApprovals,
    snapshotN: decision.snapshotN,
    createdAt: decision.createdAt,
    expiresAt: decision.expiresAt,
    round: decision.round,
  }
}

export function genesisCandidates(
  parsed: Array<{
    kind: 'genesis' | 'envelope'
    content: GovGenesisContent | import('./anonymousGovernanceProtocol').GovEnvelopeContent
    eventId: string
    signerPubkey: string
    eventCreatedAtSec: number
    event: NostrEvent
  }>,
  opts: { roots: string[] },
): Array<{ event: NostrEvent; content: GovGenesisContent }> {
  const roots = new Set(opts.roots.map((r) => r.toLowerCase()))
  const out: Array<{ event: NostrEvent; content: GovGenesisContent }> = []
  for (const item of parsed) {
    if (item.kind !== 'genesis') continue
    const content = item.content as GovGenesisContent
    if (content.mode === 'root') {
      if (roots.size === 0 || !roots.has(item.signerPubkey)) continue
    } else {
      if (roots.size > 0) continue
      if (!content.genesisActivation || content.genesisActivation.npubHex !== item.signerPubkey) continue
    }
    out.push({ event: item.event, content })
  }
  out.sort(
    (a, b) =>
      a.event.created_at - b.event.created_at ||
      a.event.id.localeCompare(b.event.id),
  )
  return out
}
