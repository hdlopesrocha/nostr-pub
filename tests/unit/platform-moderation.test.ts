import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import {
  ALL_MODERATOR_SCOPES,
  buildDatingGovernanceTemplate,
  buildDatingModerationActionTemplate,
  normalizeGovernancePayload,
  normalizeModerationActionPayload,
  parseDatingGovernanceEvent,
  parseDatingModerationActionEvent,
  type DatingGovernancePayload,
  type DatingModerationActionRecord,
  type ModeratorScope,
} from '../../src/lib/datingProtocol'
import {
  activeAppointedModerators,
  activeStoreBanFor,
  addModeratorToGovernance,
  applyModerationAction,
  calculateQuorumThreshold,
  contentModerationFor,
  createDatingModerationState,
  enforcementForPubkey,
  evaluateDisputeQuorum,
  isModeratorForScopeAt,
  moderatorsForScopeAt,
  pickLatestGovernance,
  platformProfileEnforcementForPubkey,
  removeModeratorFromGovernance,
  restoreModeratorInGovernance,
  suspendModeratorInGovernance,
  validateGovernanceRecord,
  type DatingGovernanceEventRecord,
} from '../../src/lib/datingGovernance'
import {
  normalizePlatformReportPayload,
  platformProductTargetId,
  PLATFORM_REPORT_CATEGORY_LABELS,
} from '../../src/lib/platformModerationProtocol'

function mkKey() {
  const sk = generateSecretKey()
  return { sk, pk: getPublicKey(sk) }
}

function govPayload(moderators: Array<{ pubkey: string; scopes?: ModeratorScope[]; addedAt?: number; removedAt?: number | null; suspendedAt?: number | null; suspendedUntil?: number | null }>, opts: Partial<DatingGovernancePayload> = {}): DatingGovernancePayload {
  return normalizeGovernancePayload({
    v: 1,
    type: 'dating-governance',
    moderators: moderators.map((m) => ({
      pubkey: m.pubkey,
      addedAt: m.addedAt ?? 0,
      removedAt: m.removedAt ?? null,
      ...(m.scopes !== undefined ? { scopes: m.scopes } : {}),
      ...(m.suspendedAt !== undefined ? { suspendedAt: m.suspendedAt } : {}),
      ...(m.suspendedUntil !== undefined ? { suspendedUntil: m.suspendedUntil } : {}),
    })),
    updatedAt: opts.updatedAt ?? 1,
    sequence: opts.sequence ?? 1,
    ...(opts.bootstrap ? { bootstrap: true } : {}),
  })
}

let eventSeq = 100
function actionRecord(
  signer: { sk: Uint8Array; pk: string },
  payloadInput: Record<string, unknown>,
  createdAt: number,
): DatingModerationActionRecord {
  const payload = normalizeModerationActionPayload({
    v: 1,
    type: 'dating-moderation-action',
    actorPubkey: signer.pk,
    createdAt,
    reason: 'policy reason',
    policy: 'platform-policy-v1',
    ...payloadInput,
  })
  const template = buildDatingModerationActionTemplate(
    {
      action: payload.action,
      actorPubkey: payload.actorPubkey,
      createdAt: payload.createdAt,
      ...(payload.reportId ? { reportId: payload.reportId } : {}),
      ...(payload.targetType ? { targetType: payload.targetType } : {}),
      ...(payload.targetId ? { targetId: payload.targetId } : {}),
      ...(payload.targetPubkey ? { targetPubkey: payload.targetPubkey } : {}),
      ...(payload.storeAddress ? { storeAddress: payload.storeAddress } : {}),
      ...(payload.previousState ? { previousState: payload.previousState } : {}),
      ...(payload.resultingState ? { resultingState: payload.resultingState } : {}),
      ...(payload.edits ? { edits: payload.edits } : {}),
      ...(payload.decision ? { decision: payload.decision } : {}),
      ...(payload.durationHours !== undefined ? { durationHours: payload.durationHours } : {}),
      ...(payload.expiresAt !== undefined ? { expiresAt: payload.expiresAt } : {}),
      ...(payload.conflictPubkeys ? { conflictPubkeys: payload.conflictPubkeys } : {}),
      ...(payload.roleChange ? { roleChange: payload.roleChange } : {}),
      ...(payload.moderatorScopes ? { moderatorScopes: payload.moderatorScopes } : {}),
      ...(payload.suspendedUntil !== undefined ? { suspendedUntil: payload.suspendedUntil } : {}),
      reason: payload.reason,
      policy: payload.policy,
    },
    { hashtag: 'nostr-webrtc', createdAt: Math.floor(createdAt / 1000) },
  )
  eventSeq++
  const event = finalizeEvent({ ...template, created_at: Math.floor(createdAt / 1000) }, signer.sk)
  return parseDatingModerationActionEvent(event)
}

function applyAll(state: ReturnType<typeof createDatingModerationState>, records: DatingModerationActionRecord[], gov: DatingGovernancePayload | null, roots: string[] = []) {
  const sorted = [...records].sort((a, b) => a.payload.createdAt - b.payload.createdAt || a.eventId.localeCompare(b.eventId))
  return sorted.map((r) => applyModerationAction(state, r, gov, roots))
}

describe('Unified governance, scopes and first-moderator bootstrap', () => {
  const root = mkKey()
  const modA = mkKey()
  const modB = mkKey()

  it('normalizes scoped entries/suspensions and keeps legacy entries Dating-only (no silent scope escalation)', () => {
    const payload = normalizeGovernancePayload({
      v: 1,
      type: 'dating-governance',
      moderators: [
        { pubkey: modA.pk, addedAt: 10, removedAt: null },
        { pubkey: modB.pk, addedAt: 20, removedAt: null, scopes: ['posts', 'products', 'bogus'], suspendedAt: 30, suspendedUntil: 50 },
      ],
      updatedAt: 100,
      sequence: 2,
    })
    expect(payload.moderators[0].scopes).toBeUndefined()
    expect(payload.moderators[1].scopes).toEqual(['posts', 'products'])
    expect(payload.moderators[1].suspendedAt).toBe(30)
    // Legacy entries without scopes only keep Dating scope.
    expect(isModeratorForScopeAt(payload, [], modA.pk, 'dating', 100)).toBe(true)
    expect(isModeratorForScopeAt(payload, [], modA.pk, 'posts', 100)).toBe(false)
    // Explicit scopes are enforced and suspension windows expire automatically.
    expect(isModeratorForScopeAt(payload, [], modB.pk, 'posts', 25)).toBe(true)
    expect(isModeratorForScopeAt(payload, [], modB.pk, 'posts', 35)).toBe(false)
    expect(isModeratorForScopeAt(payload, [], modB.pk, 'posts', 60)).toBe(true)
    expect(isModeratorForScopeAt(payload, [], modB.pk, 'stores', 60)).toBe(false)
    // Roots are deployment authorities with all scopes.
    expect(isModeratorForScopeAt(payload, [root.pk], root.pk, 'posts', 100)).toBe(true)
    expect(isModeratorForScopeAt(payload, [root.pk], root.pk, 'disputes', 100)).toBe(true)
  })

  it('validates root-governed changes and immediate demotion/suspension/restoration', () => {
    const emptyBase = addModeratorToGovernance(null, [root.pk], modA.pk, 1000, { scopes: ['posts', 'products'] })
    expect(emptyBase.moderators.find((m) => m.pubkey === modA.pk)?.scopes).toEqual(['posts', 'products'])
    const demo = removeModeratorFromGovernance(emptyBase, [root.pk], modA.pk, 2000, 'demoted')
    expect(demo.moderators.find((m) => m.pubkey === modA.pk)?.removedAt).toBe(2000)
    expect(isModeratorForScopeAt(demo, [root.pk], modA.pk, 'posts', 1999)).toBe(true)
    expect(isModeratorForScopeAt(demo, [root.pk], modA.pk, 'posts', 2000)).toBe(false)
    const readd = addModeratorToGovernance(demo, [root.pk], modA.pk, 3000, { scopes: ['posts'] })
    expect(readd.moderators.find((m) => m.pubkey === modA.pk)).toMatchObject({ addedAt: 3000, removedAt: null, scopes: ['posts'] })
    const susp = suspendModeratorInGovernance(readd, [root.pk], modA.pk, 5000, 3500, 'review')
    expect(isModeratorForScopeAt(susp, [root.pk], modA.pk, 'posts', 4000)).toBe(false)
    expect(isModeratorForScopeAt(susp, [root.pk], modA.pk, 'posts', 5001)).toBe(true)
    const restored = restoreModeratorInGovernance(susp, [root.pk], modA.pk, 6000)
    expect(isModeratorForScopeAt(restored, [root.pk], modA.pk, 'posts', 4500)).toBe(true)
    expect(() => removeModeratorFromGovernance(restored, [root.pk], root.pk, 7000)).toThrow('Governance root moderators cannot be removed')
    // A non-root governance event is rejected when roots are configured.
    const record: DatingGovernanceEventRecord = {
      eventId: 'a'.repeat(64),
      signerPubkey: modA.pk,
      eventCreatedAtSec: 10,
      payload: restored,
    }
    expect(validateGovernanceRecord(record, [root.pk])).toMatchObject({ valid: false, error: 'Governance event is not signed by a configured governance root' })
    expect(validateGovernanceRecord({ ...record, signerPubkey: root.pk }, [root.pk])).toEqual({ valid: true, error: '' })
  })

  it('supports deterministic single-winner rootless first-moderator bootstrap and closes it once moderators exist', () => {
    const a = mkKey()
    const b = mkKey()
    const baseA = { v: 1 as const, type: 'dating-governance' as const, sequence: 1, updatedAt: 1000, bootstrap: true, moderators: [{ pubkey: a.pk, addedAt: 1000, removedAt: null, scopes: [...ALL_MODERATOR_SCOPES] }] }
    const baseB = { ...baseA, moderators: [{ pubkey: b.pk, addedAt: 1000, removedAt: null, scopes: [...ALL_MODERATOR_SCOPES] }] }
    const recA: DatingGovernanceEventRecord = { eventId: 'b'.repeat(64), signerPubkey: a.pk, eventCreatedAtSec: 1, payload: baseA }
    const recB: DatingGovernanceEventRecord = { eventId: 'a'.repeat(64), signerPubkey: b.pk, eventCreatedAtSec: 1, payload: baseB }
    expect(validateGovernanceRecord(recA, [])).toEqual({ valid: true, error: '' })
    expect(validateGovernanceRecord({ ...recA, signerPubkey: b.pk }, [])).toMatchObject({ valid: false })
    expect(validateGovernanceRecord({ ...recA, payload: { ...baseA, bootstrap: false } }, [])).toMatchObject({ valid: false })
    // Concurrent bootstrap attempts: deterministic ordering picks exactly one winner (here lower event id wins).
    const winner = pickLatestGovernance([recA, recB], [])
    expect(winner?.eventId).toBe(recB.eventId)
    expect(winner?.payload.moderators.map((m) => m.pubkey)).toEqual([b.pk])
    expect(activeAppointedModerators(winner?.payload ?? null, 2000).map((m) => m.pubkey)).toEqual([b.pk])
    expect(isModeratorForScopeAt(winner?.payload ?? null, [], a.pk, 'posts', 2000)).toBe(false)
    expect(isModeratorForScopeAt(winner?.payload ?? null, [], b.pk, 'posts', 2000)).toBe(true)

    // Subsequent governance changes must be signed by the active governance moderator; a second
    // bootstrap attempt (or a different signer) is rejected once a snapshot exists.
    const next = addModeratorToGovernance(winner!.payload, [], a.pk, 5000, { scopes: ['posts'] })
    const nextRec: DatingGovernanceEventRecord = { eventId: 'c'.repeat(64), signerPubkey: b.pk, eventCreatedAtSec: 2, payload: next }
    expect(validateGovernanceRecord(nextRec, [], winner!.payload)).toEqual({ valid: true, error: '' })
    const loserNextRec: DatingGovernanceEventRecord = { eventId: 'd'.repeat(64), signerPubkey: a.pk, eventCreatedAtSec: 2, payload: next }
    expect(validateGovernanceRecord(loserNextRec, [], winner!.payload)).toMatchObject({ valid: false })
    const secondBootstrap: DatingGovernanceEventRecord = { eventId: 'e'.repeat(64), signerPubkey: a.pk, eventCreatedAtSec: 2, payload: baseA }
    expect(validateGovernanceRecord(secondBootstrap, [], winner!.payload)).toMatchObject({ valid: false })
    const chain = pickLatestGovernance([recA, recB, nextRec], [])
    expect(chain?.payload.sequence).toBe(2)
    expect(chain?.payload.moderators.some((m) => m.pubkey === a.pk && m.removedAt === null)).toBe(true)
  })
})

describe('1-of-N ordinary content, store, profile and store-scoped ban moderation', () => {
  const root = mkKey()
  const modPost = mkKey()
  const modStore = mkKey()
  const modProfile = mkKey()
  const modAll = mkKey()
  const outsider = mkKey()
  const author = mkKey()
  const gov = govPayload([
    { pubkey: modPost.pk, scopes: ['posts'] },
    { pubkey: modStore.pk, scopes: ['products', 'stores'] },
    { pubkey: modProfile.pk, scopes: ['profiles'] },
    { pubkey: modAll.pk, scopes: [...ALL_MODERATOR_SCOPES] },
  ])
  const roots = [root.pk]

  it('allows one authorized moderator to finalize post moderation without quorum; rejects non-mod/demoted/out-of-scope', () => {
    const state = createDatingModerationState()
    const postId = '1'.repeat(64)
    const remove = actionRecord(modPost, { action: 'remove', targetType: 'post', targetId: postId, targetPubkey: author.pk, reason: 'spam' }, 1000)
    expect(applyModerationAction(state, remove, gov, roots)).toEqual({ applied: true, error: '' })
    expect(contentModerationFor(state, 'post', postId)).toMatchObject({ status: 'removed', hidden: true })
    // One decision is final; no second vote/approval is required.
    expect(state.content[`post:${postId}`].actions).toHaveLength(1)
    // Duplicate/replayed event rejected.
    expect(applyModerationAction(state, remove, gov, roots)).toMatchObject({ applied: false, error: 'Duplicate moderation action' })
    // Restore works with another single moderator with the posts scope (same scope) and preserves history.
    const restore = actionRecord(modPost, { action: 'restore', targetType: 'post', targetId: postId, targetPubkey: author.pk, previousState: 'removed', resultingState: 'approved', reason: 'false positive' }, 2000)
    expect(applyModerationAction(state, restore, gov, roots).applied).toBe(true)
    expect(contentModerationFor(state, 'post', postId)).toMatchObject({ status: 'approved', hidden: false })
    expect(state.content[`post:${postId}`].actions).toHaveLength(2)
    expect(state.actions.map((a) => a.payload.action)).toEqual(['remove', 'restore'])

    // Non-moderator denied.
    const nonMod = actionRecord(outsider, { action: 'reject', targetType: 'post', targetId: postId, reason: 'nope' }, 3000)
    expect(applyModerationAction(state, nonMod, gov, roots)).toMatchObject({ applied: false, error: /not an active moderator/ })
    // Out-of-scope moderator denied (store mod cannot moderate a post).
    const wrongScope = actionRecord(modStore, { action: 'reject', targetType: 'post', targetId: postId, reason: 'nope' }, 3100)
    expect(applyModerationAction(state, wrongScope, gov, roots).applied).toBe(false)
    // Demoted moderator denied for actions after removal timestamp (governance records removedAt).
    const demotedGov = govPayload([
      { pubkey: modPost.pk, scopes: ['posts'], removedAt: 2500 },
      { pubkey: modAll.pk, scopes: [...ALL_MODERATOR_SCOPES] },
    ])
    const stale = actionRecord(modPost, { action: 'reject', targetType: 'post', targetId: postId, reason: 'stale session' }, 2600)
    expect(applyModerationAction(state, stale, demotedGov, roots).applied).toBe(false)
    const beforeDemotion = actionRecord(modPost, { action: 'restore', targetType: 'post', targetId: postId, reason: 'valid at time' }, 2400)
    const state2 = createDatingModerationState()
    expect(applyModerationAction(state2, beforeDemotion, demotedGov, roots).applied).toBe(true)
    // Root authority always allowed.
    expect(applyModerationAction(state, actionRecord(root, { action: 'reject', targetType: 'post', targetId: postId, reason: 'root action' }, 4000), demotedGov, roots).applied).toBe(true)
  })

  it('moderates products/stores and supports audited product metadata edits', () => {
    const state = createDatingModerationState()
    const storeAddress = `30070:${author.pk}:store-${author.pk.slice(0, 16)}`
    const productId = 'prd-1'
    const productTarget = platformProductTargetId(storeAddress, productId)
    const rejectProduct = actionRecord(modStore, {
      action: 'reject',
      targetType: 'product',
      targetId: productTarget,
      storeAddress,
      productId,
      targetPubkey: author.pk,
      previousState: 'visible',
      resultingState: 'rejected',
      reason: 'prohibited product',
    }, 1000)
    expect(applyModerationAction(state, rejectProduct, gov, roots).applied).toBe(true)
    expect(contentModerationFor(state, 'product', productTarget)).toMatchObject({ status: 'rejected', hidden: true })
    const edit = actionRecord(modStore, {
      action: 'edit',
      targetType: 'product',
      targetId: productTarget,
      storeAddress,
      productId,
      targetPubkey: author.pk,
      edits: { name: 'Corrected product name', category: 'Home & Garden', price: 12.5 },
      reason: 'misleading name correction',
    }, 1100)
    expect(applyModerationAction(state, edit, gov, roots).applied).toBe(true)
    expect(contentModerationFor(state, 'product', productTarget)?.edits).toEqual({ name: 'Corrected product name', category: 'Home & Garden', price: 12.5 })
    // Product hidden state remains rejected until restore; edit is audited with edits.
    expect(contentModerationFor(state, 'product', productTarget)?.hidden).toBe(true)
    const restore = actionRecord(modStore, { action: 'restore', targetType: 'product', targetId: productTarget, storeAddress, productId, reason: 'verified after edit' }, 1200)
    expect(applyModerationAction(state, restore, gov, roots).applied).toBe(true)
    expect(contentModerationFor(state, 'product', productTarget)).toMatchObject({ status: 'approved', hidden: false })
    const storeRemove = actionRecord(modStore, { action: 'remove', targetType: 'store', targetId: storeAddress, storeAddress, targetPubkey: author.pk, reason: 'fraudulent store' }, 1300)
    expect(applyModerationAction(state, storeRemove, gov, roots).applied).toBe(true)
    expect(contentModerationFor(state, 'store', storeAddress)).toMatchObject({ status: 'removed', hidden: true })
    // Out-of-scope profile-only moderator cannot remove store/product.
    expect(applyModerationAction(state, actionRecord(modPost, { action: 'remove', targetType: 'store', targetId: storeAddress, storeAddress, reason: 'wrong scope' }, 1400), gov, roots).applied).toBe(false)
  })

  it('enforces store-specific publishing bans only for the targeted store, with expiry and lifting', () => {
    const state = createDatingModerationState()
    const storeA = `30070:${author.pk}:store-a1`
    const storeB = `30070:${author.pk}:store-b2`
    const t0 = 10_000
    const ban = actionRecord(modStore, {
      action: 'store-ban',
      targetType: 'store-publish',
      targetPubkey: author.pk,
      storeAddress: storeA,
      targetId: storeA,
      reason: 'repeated prohibited listings',
      durationHours: 2,
    }, t0)
    // Optional missing targetId/targetType are filled by normalizer? include targetId here; ban is signed.
    expect(applyModerationAction(state, ban, gov, roots).applied).toBe(true)
    expect(activeStoreBanFor(state, storeA, author.pk, t0 + 1000)?.reason).toBe('repeated prohibited listings')
    expect(activeStoreBanFor(state, storeB, author.pk, t0 + 1000)).toBeNull()
    // Expiry is enforced from signed expiresAt, not UI-only.
    expect(activeStoreBanFor(state, storeA, author.pk, t0 + 2 * 3_600_000 + 1)).toBeNull()
    // Lifting by an authorized moderator works and is audited; non-authorized ban fails.
    const lift = actionRecord(modStore, {
      action: 'store-unban',
      targetType: 'store-publish',
      targetPubkey: author.pk,
      storeAddress: storeA,
      targetId: storeA,
      reason: 'appeal accepted',
    }, t0 + 5000)
    expect(applyModerationAction(state, lift, gov, roots).applied).toBe(true)
    expect(activeStoreBanFor(state, storeA, author.pk, t0 + 6000)).toBeNull()
    expect(state.storeBans[`${storeA}:${author.pk}`]).toMatchObject({ active: false, liftedBy: modStore.pk, liftReason: 'appeal accepted' })
    expect(applyModerationAction(state, actionRecord(outsider, { action: 'store-ban', targetType: 'store-publish', targetPubkey: author.pk, storeAddress: storeB, targetId: storeB, reason: 'nope' }, t0 + 7000), gov, roots).applied).toBe(false)
    // Permanent ban has no expiry and remains active.
    const perm = actionRecord(modStore, { action: 'store-ban', targetType: 'store-publish', targetPubkey: author.pk, storeAddress: storeB, targetId: storeB, reason: 'permanent' }, t0 + 8000)
    expect(applyModerationAction(state, perm, gov, roots).applied).toBe(true)
    expect(activeStoreBanFor(state, storeB, author.pk, t0 + 10 * 365 * 86_400_000)?.reason).toBe('permanent')
    // Multiple actions audit trail preserved.
    expect(state.storeBans[`${storeA}:${author.pk}`].actions).toHaveLength(2)
  })

  it('moderates profiles 1-of-N without deleting unrelated account and keeps Dating vs platform scope separate', () => {
    const state = createDatingModerationState()
    const t0 = 100_000
    const warn = actionRecord(modProfile, { action: 'warning', targetType: 'profile', targetPubkey: author.pk, targetId: author.pk, reason: 'warning' }, t0)
    const suspend = actionRecord(modProfile, { action: 'suspend', targetType: 'profile', targetPubkey: author.pk, targetId: author.pk, reason: 'temporary suspension', durationHours: 24 }, t0 + 1000)
    const restrict = actionRecord(modProfile, { action: 'restrict', targetType: 'profile', targetPubkey: author.pk, targetId: author.pk, reason: 'publishing restriction', durationHours: 12 }, t0 + 2000)
    enforce: {
      expect(applyModerationAction(state, warn, gov, roots).applied).toBe(true)
      expect(applyModerationAction(state, suspend, gov, roots).applied).toBe(true)
      expect(applyModerationAction(state, restrict, gov, roots).applied).toBe(true)
      expect(state.actions).toHaveLength(3)
    }
    const platform = platformProfileEnforcementForPubkey(state, author.pk, t0 + 3000)
    expect(platform).toMatchObject({ removed: false, suspended: true, restricted: true, warningCount: 1 })
    expect(platform.suspensionExpiresAt).toBe(t0 + 1000 + 24 * 3_600_000)
    expect(platform.restrictionExpiresAt).toBe(t0 + 2000 + 12 * 3_600_000)
    expect(platformProfileEnforcementForPubkey(state, author.pk, t0 + 1000 + 24 * 3_600_000 + 1).suspended).toBe(false)
    expect(platformProfileEnforcementForPubkey(state, author.pk, t0 + 2000 + 12 * 3_600_000 + 1).restricted).toBe(false)
    // Profile removal is visible to Dating discovery through combined enforcement but does not remove Nostr identity.
    const remove = actionRecord(modProfile, { action: 'remove', targetType: 'profile', targetPubkey: author.pk, targetId: author.pk, reason: 'permanent removal' }, t0 + 4000)
    expect(applyModerationAction(state, remove, gov, roots).applied).toBe(true)
    expect(platformProfileEnforcementForPubkey(state, author.pk, t0 + 5000).removed).toBe(true)
    expect(enforcementForPubkey(state, author.pk, t0 + 5000).removed).toBe(true)
    // A Dating-only action (legacy scope) does NOT leak into platform-wide profile enforcement.
    const datingOnly = actionRecord(modAll, { action: 'remove', reportId: 'drep_x', targetPubkey: outsider.pk, reason: 'dating profile removed' }, t0 + 6000)
    expect(applyModerationAction(state, datingOnly, gov, roots).applied).toBe(true)
    expect(enforcementForPubkey(state, outsider.pk, t0 + 7000).removed).toBe(true)
    expect(platformProfileEnforcementForPubkey(state, outsider.pk, t0 + 7000).removed).toBe(false)
    // Moderators cannot enforce against themselves.
    expect(applyModerationAction(state, actionRecord(modProfile, { action: 'warning', targetType: 'profile', targetPubkey: modProfile.pk, targetId: modProfile.pk, reason: 'self' }, t0 + 8000), gov, roots).applied).toBe(false)
  })
})

describe('ceil(N/2) escrow/dispute quorum governance', () => {
  const keys = Array.from({ length: 6 }, () => mkKey())
  const authorize = keys.map((k) => k)

  it('calculates the exact threshold for N=1..6 (ceil(N/2))', () => {
    const expected: Record<number, number> = { 0: 0, 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3 }
    for (const [n, threshold] of Object.entries(expected)) {
      expect(calculateQuorumThreshold(Number(n))).toBe(threshold)
    }
    expect(calculateQuorumThreshold(-3)).toBe(0)
    expect(calculateQuorumThreshold(2.9)).toBe(1)
  })

  it('requires and finalizes the ceil(N/2) approvals exactly once for N=1 through 6', () => {
    for (let n = 1; n <= 6; n++) {
      const mods = authorize.slice(0, n)
      const gov = govPayload(mods.map((k) => ({ pubkey: k.pk, scopes: ['disputes'] })))
      const state = createDatingModerationState()
      const targetId = `order-${n}`
      const threshold = Math.ceil(n / 2)
      const t0 = 1_000_000
      for (let i = 0; i < threshold - 1; i++) {
        const rec = actionRecord(mods[i], { action: 'quorum-approve', targetType: 'dispute', targetId, decision: 'release', reason: `approval ${i}` }, t0 + i * 1000)
        expect(applyModerationAction(state, rec, gov, []).applied).toBe(true)
        const evalPending = evaluateDisputeQuorum(state, gov, [], 'dispute', targetId, t0 + i * 1000 + 10)
        expect(evalPending.requiredApprovals).toBe(threshold)
        expect(evalPending.finalized).toBe(false)
      }
      const finalRec = actionRecord(mods[threshold - 1], { action: 'quorum-approve', targetType: 'dispute', targetId, decision: 'release', reason: 'final approval' }, t0 + threshold * 1000)
      expect(applyModerationAction(state, finalRec, gov, []).applied).toBe(true)
      const evalFinal = evaluateDisputeQuorum(state, gov, [], 'dispute', targetId, t0 + threshold * 1000 + 10)
      expect(evalFinal.finalized).toBe(true)
      expect(evalFinal.finalizedDecision).toBe('release')
      expect(evalFinal.finalizedEventId).toBe(finalRec.eventId)
      expect(evalFinal.requiredApprovals).toBe(threshold)
      expect(evalFinal.validApprovers.release).toHaveLength(threshold)
      // Exactly once: extra approvals are rejected and opposite decisions cannot change the result.
      const after = actionRecord(mods[threshold - 1], { action: 'quorum-approve', targetType: 'dispute', targetId, decision: 'refund', reason: 'late' }, t0 + threshold * 1000 + 500)
      expect(applyModerationAction(state, after, gov, []).applied).toBe(false)
    }
  })

  it('dedupes duplicate moderator approvals, rejects conflicts/replays and checks scope', () => {
    const gov = govPayload([
      { pubkey: keys[0].pk, scopes: ['disputes'] },
      { pubkey: keys[1].pk, scopes: ['disputes'] },
      { pubkey: keys[2].pk, scopes: ['disputes'] },
      { pubkey: keys[3].pk, scopes: ['posts'] },
    ])
    const state = createDatingModerationState()
    const targetId = 'order-dedupe'
    const t0 = 2_000_000
    const a1 = actionRecord(keys[0], { action: 'quorum-approve', targetType: 'dispute', targetId, decision: 'refund', reason: 'first' }, t0)
    expect(applyModerationAction(state, a1, gov, []).applied).toBe(true)
    // Same moderator trying to vote again via a new event/session is rejected (cannot count twice).
    const a2 = actionRecord(keys[0], { action: 'quorum-approve', targetType: 'dispute', targetId, decision: 'refund', reason: 'duplicate session' }, t0 + 100)
    expect(applyModerationAction(state, a2, gov, []).applied).toBe(false)
    // Out-of-scope moderator cannot vote.
    const wrong = actionRecord(keys[3], { action: 'quorum-approve', targetType: 'dispute', targetId, decision: 'refund', reason: 'wrong scope' }, t0 + 200)
    expect(applyModerationAction(state, wrong, gov, []).applied).toBe(false)
    // Conflict of interest (buyer/seller/arbitrator) cannot approve.
    const conflicted = actionRecord(keys[1], {
      action: 'quorum-approve',
      targetType: 'dispute',
      targetId,
      decision: 'refund',
      reason: 'conflict',
      conflictPubkeys: [keys[1].pk, keys[2].pk],
    }, t0 + 300)
    expect(applyModerationAction(state, conflicted, gov, []).applied).toBe(false)
    // 3 eligible disputes mods -> threshold 2; keys[1] was conflicted; keys[1] can still vote without conflict.
    const b = actionRecord(keys[1], { action: 'quorum-approve', targetType: 'dispute', targetId, decision: 'refund', reason: 'second' }, t0 + 400)
    expect(applyModerationAction(state, b, gov, []).applied).toBe(true)
    const q = evaluateDisputeQuorum(state, gov, [], 'dispute', targetId, t0 + 500)
    expect(q.requiredApprovals).toBe(2)
    expect(q.finalizedDecision).toBe('refund')
    expect(q.validApprovers.refund).toEqual([keys[0].pk, keys[1].pk].sort())
  })

  it('recalculates pending approvals when a moderator is demoted or suspended before finalization', () => {
    const t0 = 3_000_000
    // Initial: 4 disputes moderators, threshold 2.
    const govBefore = govPayload(keys.slice(0, 4).map((k) => ({ pubkey: k.pk, scopes: ['disputes'] })))
    // keys[0] approved while active at t0; then removed at t0+1000; keys[1] approves at t0+2000;
    // keys[2] approves at t0+3000.
    const r0 = actionRecord(keys[0], { action: 'quorum-approve', targetType: 'dispute', targetId: 'order-demote', decision: 'release', reason: 'early' }, t0)
    const r1 = actionRecord(keys[1], { action: 'quorum-approve', targetType: 'dispute', targetId: 'order-demote', decision: 'release', reason: 'second' }, t0 + 2000)
    const r2 = actionRecord(keys[2], { action: 'quorum-approve', targetType: 'dispute', targetId: 'order-demote', decision: 'release', reason: 'third' }, t0 + 3000)
    const govAfter = govPayload([
      { pubkey: keys[0].pk, scopes: ['disputes'], addedAt: 0, removedAt: t0 + 1000 },
      { pubkey: keys[1].pk, scopes: ['disputes'] },
      { pubkey: keys[2].pk, scopes: ['disputes'] },
      { pubkey: keys[3].pk, scopes: ['disputes'] },
    ])
    const state = createDatingModerationState()
    // r0 accepted (active at t0), r1 pending: eligible at t0+2000 excludes keys[0] => N=3 threshold2, only keys[1] => pending.
    expect(applyModerationAction(state, r0, govAfter, []).applied).toBe(true)
    expect(applyModerationAction(state, r1, govAfter, []).applied).toBe(true)
    const pending = evaluateDisputeQuorum(state, govAfter, [], 'dispute', 'order-demote', t0 + 2500)
    expect(pending.requiredApprovals).toBe(2)
    expect(pending.validApprovers.release).toEqual([keys[1].pk])
    expect(pending.finalized).toBe(false)
    // r2 reaches threshold 2 with keys[1]+keys[2]; demoted keys[0]'s approval is NOT counted.
    expect(applyModerationAction(state, r2, govAfter, []).applied).toBe(true)
    const finalized = evaluateDisputeQuorum(state, govAfter, [], 'dispute', 'order-demote', t0 + 3500)
    expect(finalized.finalizedDecision).toBe('release')
    expect(finalized.validApprovers.release).toEqual([keys[1].pk, keys[2].pk].sort())
    expect(finalized.validApprovers.release).not.toContain(keys[0].pk)
    expect(finalized.eligibleModerators).not.toContain(keys[0].pk)
    expect(finalized.requiredApprovals).toBe(2)

    // Pending approvals when moderator is suspended before finalization.
    const state2 = createDatingModerationState()
    const s0 = actionRecord(keys[1], { action: 'quorum-approve', targetType: 'dispute', targetId: 'order-suspend', decision: 'refund', reason: 'a' }, t0)
    const sGov = govPayload([
      { pubkey: keys[1].pk, scopes: ['disputes'], suspendedAt: t0 + 500, suspendedUntil: t0 + 5000 },
      { pubkey: keys[2].pk, scopes: ['disputes'] },
      { pubkey: keys[3].pk, scopes: ['disputes'] },
    ])
    expect(applyModerationAction(state2, s0, sGov, []).applied).toBe(true)
    const ev = evaluateDisputeQuorum(state2, sGov, [], 'dispute', 'order-suspend', t0 + 1000)
    expect(ev.requiredApprovals).toBe(1)
    expect(ev.validApprovers.refund).toEqual([])
    expect(ev.finalized).toBe(false)
  })

  it('isolates escrow scope and never uses 1-of-N for quorum approvals', () => {
    const gov = govPayload([
      { pubkey: keys[0].pk, scopes: ['escrow'] },
      { pubkey: keys[1].pk, scopes: ['escrow'] },
      { pubkey: keys[2].pk, scopes: ['escrow'] },
      { pubkey: keys[3].pk, scopes: ['posts'] },
    ])
    const state = createDatingModerationState()
    const targetId = 'order-escrow'
    const t0 = 4_000_000
    // Posts-only moderator cannot approve escrow, and escrow-only cannot approve a dispute.
    expect(applyModerationAction(state, actionRecord(keys[3], { action: 'quorum-approve', targetType: 'escrow', targetId, decision: 'release', reason: 'wrong' }, t0), gov, []).applied).toBe(false)
    expect(
      applyModerationAction(
        state,
        actionRecord(keys[0], { action: 'quorum-approve', targetType: 'dispute', targetId: 'order-dispute-scope', decision: 'release', reason: 'wrong scope' }, t0),
        gov,
        [],
      ).applied,
    ).toBe(false)
    // One of three escrow moderators is not enough (threshold 2).
    const a = actionRecord(keys[0], { action: 'quorum-approve', targetType: 'escrow', targetId, decision: 'release', reason: 'one' }, t0 + 1000)
    expect(applyModerationAction(state, a, gov, []).applied).toBe(true)
    expect(evaluateDisputeQuorum(state, gov, [], 'escrow', targetId, t0 + 1100).finalized).toBe(false)
    const b = actionRecord(keys[1], { action: 'quorum-approve', targetType: 'escrow', targetId, decision: 'release', reason: 'two' }, t0 + 2000)
    expect(applyModerationAction(state, b, gov, []).applied).toBe(true)
    const q = evaluateDisputeQuorum(state, gov, [], 'escrow', targetId, t0 + 2100)
    expect(q.requiredApprovals).toBe(2)
    expect(q.finalizedDecision).toBe('release')
  })
})

describe('Platform report payload privacy and validation', () => {
  const reporter = mkKey()
  const target = mkKey()

  it('normalizes reports for posts/products/stores/profiles with expanded categories and rejects self/invalid targets', () => {
    const storeAddress = `30070:${target.pk}:store-${target.pk.slice(0, 16)}`
    expect(PLATFORM_REPORT_CATEGORY_LABELS.underage).toContain('Underage')
    const base = {
      v: 1,
      type: 'platform-report',
      reportId: 'prep_123',
      reporterPubkey: reporter.pk,
      description: 'bad content',
      category: 'harassment',
      createdAt: 1000,
    }
    const post = normalizePlatformReportPayload({ ...base, targetType: 'post', targetId: 'a'.repeat(64) })
    expect(post).toMatchObject({ targetType: 'post', targetId: 'a'.repeat(64), category: 'harassment' })
    const productId = 'prd-1'
    const product = normalizePlatformReportPayload({
      ...base,
      targetType: 'product',
      targetId: platformProductTargetId(storeAddress, productId),
      storeAddress,
      productId,
      targetPubkey: target.pk,
    })
    expect(product.productId).toBe('prd-1')
    const profile = normalizePlatformReportPayload({ ...base, targetType: 'profile', targetId: target.pk, targetPubkey: target.pk })
    expect(profile.targetPubkey).toBe(target.pk)
    expect(() => normalizePlatformReportPayload({ ...base, reporterPubkey: target.pk, targetType: 'profile', targetId: target.pk, targetPubkey: target.pk })).toThrow('report yourself')
    expect(() => normalizePlatformReportPayload({ ...base, targetType: 'product', targetId: 'bad' })).toThrow('product report target')
    expect(() => normalizePlatformReportPayload({ ...base, targetType: 'post', targetId: 'not-hex' })).toThrow('post report target')
    expect(() => normalizePlatformReportPayload({ ...base, targetType: 'store', targetId: 'bad-address' })).toThrow('store report target')
    expect(() => normalizePlatformReportPayload({ ...base, category: 'nope', targetType: 'post', targetId: 'a'.repeat(64) })).toThrow('Invalid platform report category')
    expect(() => normalizePlatformReportPayload({ ...base, description: ' ', targetType: 'post', targetId: 'a'.repeat(64) })).toThrow('Describe the problem')
  })
})

describe('Platform action categories and rootless governance addressing', () => {
  it('preserves platform report categories on immutable moderation action audit payloads', () => {
    const mod = mkKey()
    const target = mkKey()
    const base = {
      v: 1,
      type: 'dating-moderation-action',
      actorPubkey: mod.pk,
      action: 'reject',
      targetType: 'post',
      targetId: 'a'.repeat(64),
      createdAt: 5000,
      reason: 'platform category propagation',
      policy: 'platform-moderation-policy-v1',
    }
    const impersonation = normalizeModerationActionPayload({ ...base, category: 'impersonation' })
    expect(impersonation.category).toBe('impersonation')
    const counterfeit = normalizeModerationActionPayload({
      ...base,
      action: 'warning',
      targetType: 'profile',
      targetId: target.pk,
      targetPubkey: target.pk,
      category: 'counterfeit',
    })
    expect(counterfeit.category).toBe('counterfeit')
    const datingCategory = normalizeModerationActionPayload({
      ...base,
      action: 'warning',
      reportId: 'drep_123',
      targetType: 'dating',
      targetId: target.pk,
      targetPubkey: target.pk,
      category: 'fake_impersonation',
    })
    expect(datingCategory.category).toBe('fake_impersonation')
    expect(normalizeModerationActionPayload({ ...base, category: 'not-a-category' }).category).toBeUndefined()
  })

  it('keeps rootless governance sequences addressable by per-sequence d tags without losing chain order', () => {
    const a = mkKey()
    const first: DatingGovernancePayload = {
      v: 1,
      type: 'dating-governance',
      sequence: 1,
      updatedAt: 1000,
      bootstrap: true,
      moderators: [{ pubkey: a.pk, addedAt: 1000, removedAt: null, scopes: [...ALL_MODERATOR_SCOPES] }],
    }
    const second: DatingGovernancePayload = {
      ...first,
      sequence: 2,
      updatedAt: 2000,
      moderators: [...first.moderators, { pubkey: mkKey().pk, addedAt: 2000, removedAt: null, scopes: ['posts'] }],
    }
    const firstEvent = finalizeEvent(
      buildDatingGovernanceTemplate(first, { hashtag: 'nostr-pub', createdAt: 10, dTag: 'dating-governance:1' }),
      a.sk,
    )
    const secondEvent = finalizeEvent(
      buildDatingGovernanceTemplate(second, { hashtag: 'nostr-pub', createdAt: 11, dTag: 'dating-governance:2' }),
      a.sk,
    )
    expect(firstEvent.tags).toContainEqual(['d', 'dating-governance:1'])
    expect(secondEvent.tags).toContainEqual(['d', 'dating-governance:2'])
    const parsedFirst = parseDatingGovernanceEvent(firstEvent)
    const parsedSecond = parseDatingGovernanceEvent(secondEvent)
    expect(parsedFirst.payload.sequence).toBe(1)
    expect(parsedSecond.payload.sequence).toBe(2)
    const badSuffix = finalizeEvent(
      buildDatingGovernanceTemplate(second, { hashtag: 'nostr-pub', createdAt: 12, dTag: 'dating-governance:1' }),
      a.sk,
    )
    expect(() => parseDatingGovernanceEvent(badSuffix)).toThrow('Invalid governance d tag')
  })
})
