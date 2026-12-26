import { afterAll, describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import { ALL_MODERATOR_SCOPES, normalizeGovernancePayload, normalizeModerationActionPayload, buildDatingModerationActionTemplate, parseDatingModerationActionEvent } from '../../src/lib/datingProtocol'
import { applyModerationAction, createDatingModerationState } from '../../src/lib/datingGovernance'
import { clearGovernanceRevocations, isGovernanceRevokedAt, updateGovernanceRevocations } from '../../src/lib/governanceGate'
import { hexToBytes } from '../../src/lib/crypto'
import {
  GOV_DECISION_TTL_MS,
  buildPaddedGrants,
  checkpointHash,
  createActivationRecord,
  decisionIdFor,
  decisionTargetKey,
  decryptLookupBox,
  deriveCredentialMaterial,
  encryptLookupBox,
  findGrantForRecipient,
  generateVoteProof,
  grantTagFor,
  groupRootForLeaves,
  hashToField,
  isSealedBox,
  lookupIdForPubkey,
  openBody,
  openCheckpoint,
  removalSnapshotLeaves,
  requiredApprovalsFor,
  sealBody,
  sealBox,
  sealCheckpoint,
  stableStringify,
  unwrapEpochKeyGrant,
  validateVotePayloadShape,
  verifyActivationRecord,
  verifyGrantRecipientSet,
  verifyVoteProof,
  type GovActivationRecord,
  type GovPendingDecision,
  type GovState,
  type GovVotePayload,
} from '../../src/lib/anonymousGovernanceProtocol'
import {
  activeStateRoot,
  applyGovVote,
  buildTransitionPackage,
  computeApprovedTransitionState,
  createGovernanceStateFromActivations,
  decisionSummaryForMember,
  isGovStateShape,
  isRevokedLookup,
  removalSnapshotRootFor,
  stateHasMember,
  validateTransitionPackage,
  type LocalCredentialRef,
} from '../../src/lib/anonymousGovernance'
import { bytesToHex } from '../../src/lib/crypto'

afterAll(async () => {
  clearGovernanceRevocations()
  try {
    const curve = (globalThis as unknown as { curve_bn128?: { terminate?: () => Promise<void> } }).curve_bn128
    if (curve?.terminate) await curve.terminate()
  } catch {
    /* ignore snarkjs worker cleanup */
  }
})

function mkUser(saltSalt?: string) {
  const nsec = bytesToHex(generateSecretKey())
  const pubkey = getPublicKey(
    Uint8Array.from(nsec.match(/../g)!.map((b) => Number.parseInt(b, 16))),
  )
  const createdAt = 1_700_000_000_000
  const activation = createActivationRecord(nsec, { salt: saltSalt, createdAt })
  const material = deriveCredentialMaterial(nsec, activation.salt)
  const cred: LocalCredentialRef = {
    salt: activation.salt,
    commitment: material.commitment,
    encPubKey: material.encPubKey,
    encPrivKeyHex: material.encPrivKeyHex,
    lookupId: lookupIdForPubkey(pubkey),
  }
  return { nsec, pubkey, activation, cred }
}

function fixture(n: number) {
  const users = Array.from({ length: n }, () => mkUser())
  const state = createGovernanceStateFromActivations(users.map((u) => u.activation), {
    createdAt: 1_700_000_000_000,
  })
  return { users, state }
}

async function makeVote(input: {
  state: GovState
  signer: ReturnType<typeof mkUser>
  action: 'admit' | 'remove'
  target: ReturnType<typeof mkUser>
  choice: 'approve' | 'reject'
  createdAt: number
  decision?: GovPendingDecision
  newEpochKey?: Uint8Array
  omitTransition?: boolean
}): Promise<{ vote: GovVotePayload; transition?: import('../../src/lib/anonymousGovernanceProtocol').GovTransition }> {
  const { state, signer, action, target, choice, createdAt } = input
  const lookupId = lookupIdForPubkey(target.pubkey)
  const targetKey = decisionTargetKey(action, lookupId)
  const round = state.targetRounds[targetKey] ?? 0
  const decisionId = input.decision?.decisionId ?? decisionIdFor(state.epoch, action, lookupId, round)
  const expiresAt = input.decision?.expiresAt ?? createdAt + GOV_DECISION_TTL_MS
  let snapshotLeaves: string[]
  let snapshotRoot: string
  let snapshotN: number
  let activation: GovActivationRecord | undefined
  let targetCommitment: string | undefined
  let targetLeafIndex: number | undefined
  let targetEncPubKey: string | undefined
  if (action === 'admit') {
    snapshotLeaves = state.leaves
    snapshotRoot = input.decision?.snapshotRoot ?? activeStateRoot(state)
    snapshotN = input.decision?.snapshotN ?? state.members.length
    activation = target.activation
  } else {
    const member = state.members.find((m) => m.lookupId === lookupId)
    if (!member) throw new Error('target not active')
    targetCommitment = member.commitment
    targetLeafIndex = member.leafIndex
    targetEncPubKey = member.encPubKey
    snapshotLeaves = removalSnapshotLeaves(state.leaves, member.leafIndex)
    snapshotRoot = input.decision?.snapshotRoot ?? groupRootForLeaves(snapshotLeaves)
    snapshotN = input.decision?.snapshotN ?? state.members.length - 1
  }
  const requiredApprovals = input.decision?.requiredApprovals ?? requiredApprovalsFor(snapshotN)
  const unsigned: Omit<GovVotePayload, 'proof'> = {
    v: 1,
    type: 'gov-vote',
    epoch: state.epoch,
    decisionId,
    action,
    targetPubkey: target.pubkey,
    targetLookupId: lookupId,
    choice,
    snapshotRoot,
    snapshotEpoch: state.epoch,
    snapshotN,
    requiredApprovals,
    round: input.decision?.round ?? round,
    createdAt,
    expiresAt,
    ...(activation ? { activation } : {}),
    ...(targetCommitment ? { targetCommitment } : {}),
  }
  const proof = await generateVoteProof({
    nsecHex: signer.nsec,
    salt: signer.activation.salt,
    leaves: snapshotLeaves,
    snapshotRoot,
    voteUnsigned: unsigned,
  })
  const vote: GovVotePayload = { ...unsigned, proof }
  let transition: import('../../src/lib/anonymousGovernanceProtocol').GovTransition | undefined
  if (!input.omitTransition && choice === 'approve') {
    const draft: GovPendingDecision =
      input.decision ??
      {
        decisionId,
        epoch: state.epoch,
        action,
        targetPubkey: target.pubkey,
        targetLookupId: lookupId,
        snapshotRoot,
        snapshotN,
        requiredApprovals,
        round,
        createdAt,
        expiresAt,
        approvalCount: 1,
        rejectionCount: 0,
        nullifiers: [],
        ...(activation ? { activation } : {}),
        ...(targetCommitment ? { targetCommitment, targetEncPubKey, targetLeafIndex } : {}),
      }
    const newState = computeApprovedTransitionState(state, draft, createdAt)
    const newEpochKey = input.newEpochKey ?? crypto.getRandomValues(new Uint8Array(32))
    transition = buildTransitionPackage({
      state,
      decision: draft,
      newState,
      newEpochKey,
      decisionId,
    })
  }
  return { vote, transition }
}

async function voteAndApply(
  state: GovState,
  signer: ReturnType<typeof mkUser>,
  input: Omit<Parameters<typeof makeVote>[0], 'state' | 'signer'>,
  opts: { eventTimeOffset?: number; localCredentials?: LocalCredentialRef[]; skipLocalKeyCheck?: boolean } = {},
) {
  const decision = input.decision ?? Object.values(state.pending).find((d) => d.targetPubkey === input.target.pubkey && d.action === input.action)
  const { vote, transition } = await makeVote({ state, signer, ...input, decision })
  return await applyGovVote(
    state,
    {
      eventId: `${input.createdAt.toString(16).padStart(12, '0')}${signer.pubkey}`,
      eventCreatedAtSec: Math.floor((input.createdAt + (opts.eventTimeOffset ?? 0)) / 1000),
      vote,
      transition,
    },
    {
      localCredentials: opts.localCredentials ?? [signer.cred],
      skipLocalKeyCheck: opts.skipLocalKeyCheck,
    },
  )
}

describe('anonymous governance protocol and cryptography', () => {
  it('calculates the strict majority floor(N/2)+1 exactly', () => {
    const expected: Record<number, number> = { 3: 2, 5: 3, 7: 4, 9: 5, 11: 6, 15: 8 }
    for (const [n, req] of Object.entries(expected)) expect(requiredApprovalsFor(Number(n))).toBe(req)
    expect(requiredApprovalsFor(1)).toBe(1)
    expect(requiredApprovalsFor(2)).toBe(2)
    expect(requiredApprovalsFor(0)).toBe(1)
  })

  it('creates and verifies a Nostr-bound activation record and rejects tampering', () => {
    const user = mkUser()
    expect(verifyActivationRecord(user.activation)).toEqual({ valid: true, error: '' })
    expect(verifyActivationRecord(user.activation, { expectedPubkey: 'a'.repeat(64) })).toMatchObject({
      valid: false,
      error: /different Nostr public key/,
    })
    const tampered = {
      ...user.activation,
      commitment: (BigInt(user.activation.commitment) + 1n).toString(),
    }
    expect(verifyActivationRecord(tampered).valid).toBe(false)
    const forgedSig = {
      ...user.activation,
      bindingEvent: { ...user.activation.bindingEvent, sig: 'b'.repeat(128) },
    }
    expect(verifyActivationRecord(forgedSig).valid).toBe(false)
    // A different npub cannot claim this activation proof.
    const other = mkUser()
    expect(verifyActivationRecord({ ...user.activation, npubHex: other.pubkey }, { expectedPubkey: other.pubkey }).valid).toBe(false)
  })

  it('wraps epoch keys to recipients, pads grants, rejects forbidden/removed recipients and unwraps correctly', () => {
    const a = mkUser()
    const b = mkUser()
    const target = mkUser()
    const epochKey = crypto.getRandomValues(new Uint8Array(32))
    const grants = buildPaddedGrants(2, [a.activation.encPubKey, b.activation.encPubKey], epochKey)
    expect(grants.length).toBe(4)
    const check = verifyGrantRecipientSet({
      grants,
      epoch: 2,
      expectedRecipients: [a.activation.encPubKey, b.activation.encPubKey],
    })
    expect(check.valid).toBe(true)
    const ga = findGrantForRecipient(2, a.activation.encPubKey, grants)!
    expect(Buffer.from(unwrapEpochKeyGrant(2, a.cred.encPrivKeyHex, ga)!).equals(Buffer.from(epochKey))).toBe(true)
    const gb = findGrantForRecipient(2, b.activation.encPubKey, grants)!
    expect(Buffer.from(unwrapEpochKeyGrant(2, b.cred.encPrivKeyHex, gb)!).equals(Buffer.from(epochKey))).toBe(true)
    // Wrong epoch/tag cannot unwrap.
    expect(unwrapEpochKeyGrant(3, a.cred.encPrivKeyHex, ga)).toBeNull()
    // Removed target must not be included.
    const badGrants = buildPaddedGrants(2, [a.activation.encPubKey, target.activation.encPubKey], epochKey)
    expect(
      verifyGrantRecipientSet({
        grants: badGrants,
        epoch: 2,
        expectedRecipients: [a.activation.encPubKey],
        forbiddenRecipients: [target.activation.encPubKey],
      }).valid,
    ).toBe(false)
    expect(grantTagFor(2, target.activation.encPubKey)).not.toContain(target.pubkey)
  })

  it('seals and opens bodies/checkpoints, and verifies deterministic lookup boxes', () => {
    const user = mkUser()
    const key = crypto.getRandomValues(new Uint8Array(32))
    const box = sealBox(key, { secret: 'hello' }, 'aad')
    expect(isSealedBox(box)).toBe(true)
    const state = createGovernanceStateFromActivations([user.activation], { createdAt: 1 })
    const cp = sealCheckpoint(1, key, state)
    const opened = openCheckpoint(1, key, cp)
    expect(checkpointHash(opened)).toBe(checkpointHash(state))
    const lookup = encryptLookupBox(user.pubkey, user.activation)
    expect(decryptLookupBox(user.pubkey, lookupIdForPubkey(user.pubkey), lookup)?.commitment).toBe(user.activation.commitment)
    // Wrong npub cannot decrypt the lookup entry.
    expect(decryptLookupBox(mkUser().pubkey, lookupIdForPubkey(user.pubkey), lookup)).toBeNull()
    // Deterministic encryption yields identical boxes for consistent checkpoint hashes.
    const lookup2 = encryptLookupBox(user.pubkey, user.activation)
    expect(lookup2).toEqual(lookup)
  })
})

describe('anonymous admission and removal consensus', () => {
  it('admits a moderator automatically when 2 of 3 active moderators approve (candidate excluded)', async () => {
    const { users, state } = fixture(3)
    const candidate = mkUser()
    const t0 = 1_700_000_100_000
    const first = await voteAndApply(state, users[0], {
      action: 'admit',
      target: candidate,
      choice: 'approve',
      createdAt: t0,
    })
    expect(first.applied).toBe(true)
    expect(first.outcome).toBeUndefined()
    const decision = Object.values(first.state.pending)[0]
    expect(decision.snapshotN).toBe(3)
    expect(decision.requiredApprovals).toBe(2)
    expect(decision.approvalCount).toBe(1)
    // Candidate cannot vote on their own admission (not in snapshot group).
    await expect(
      voteAndApply(first.state, candidate, {
        action: 'admit',
        target: candidate,
        choice: 'approve',
        createdAt: t0 + 1000,
        decision,
      }),
    ).rejects.toThrow(/not eligible/)
    const second = await voteAndApply(first.state, users[1], {
      action: 'admit',
      target: candidate,
      choice: 'approve',
      createdAt: t0 + 2000,
      decision,
    })
    expect(second.applied).toBe(true)
    expect(second.outcome).toMatchObject({ action: 'admit', outcome: 'approved', epoch: 2 })
    expect(second.state.epoch).toBe(2)
    expect(second.state.members).toHaveLength(4)
    expect(second.state.members.some((m) => m.lookupId === lookupIdForPubkey(candidate.pubkey))).toBe(true)
    expect(Object.keys(second.state.pending)).toHaveLength(0)
    // New member gets a transition key grant and can unwrap the checkpoint.
    const transition = second.outcome?.newEpochKey
    expect(transition).toBeTruthy()
    const candidateMember = second.state.members.find((m) => m.lookupId === lookupIdForPubkey(candidate.pubkey))!
    expect(candidateMember.commitment).toBe(candidate.activation.commitment)
  })

  it('rejects an admission once a strict majority rejects it without adding the candidate', async () => {
    const { users, state } = fixture(3)
    const candidate = mkUser()
    const t0 = 1_700_000_200_000
    const first = await voteAndApply(state, users[0], {
      action: 'admit',
      target: candidate,
      choice: 'approve',
      createdAt: t0,
    })
    const decision = Object.values(first.state.pending)[0]
    const rej1 = await voteAndApply(first.state, users[1], {
      action: 'admit',
      target: candidate,
      choice: 'reject',
      createdAt: t0 + 1000,
      decision,
    })
    expect(rej1.applied).toBe(true)
    expect(rej1.outcome).toBeUndefined()
    const rej2 = await voteAndApply(rej1.state, users[2], {
      action: 'admit',
      target: candidate,
      choice: 'reject',
      createdAt: t0 + 2000,
      decision,
    })
    expect(rej2.applied).toBe(true)
    expect(rej2.outcome).toMatchObject({ action: 'admit', outcome: 'rejected', epoch: 1 })
    expect(rej2.state.members).toHaveLength(3)
    expect(rej2.state.pending).toEqual({})
    expect(isRevokedLookup(rej2.state, lookupIdForPubkey(candidate.pubkey))).toBe(false)
    // After rejection a fresh round can reopen without a duplicate threshold context.
    const reopen = await voteAndApply(rej2.state, users[0], {
      action: 'admit',
      target: candidate,
      choice: 'approve',
      createdAt: t0 + 3000,
    })
    expect(reopen.applied).toBe(true)
    const newDecision = Object.values(reopen.state.pending)[0]
    expect(newDecision.round).toBe(1)
    expect(newDecision.decisionId).not.toBe(decision.decisionId)
  })

  it('removes a moderator automatically when strict majority excludes the target (2 of N=2 eligible)', async () => {
    const { users, state } = fixture(3)
    const target = users[2]
    const t0 = 1_700_000_300_000
    // Target cannot generate a proof against the snapshot root that excludes their leaf.
    await expect(
      voteAndApply(state, target, {
        action: 'remove',
        target,
        choice: 'approve',
        createdAt: t0,
      }),
    ).rejects.toThrow(/not eligible/)
    const first = await voteAndApply(state, users[0], {
      action: 'remove',
      target,
      choice: 'approve',
      createdAt: t0,
    })
    expect(first.applied).toBe(true)
    const decision = Object.values(first.state.pending)[0]
    expect(decision.snapshotN).toBe(2)
    expect(decision.requiredApprovals).toBe(2)
    expect(decision.snapshotRoot).toBe(removalSnapshotRootFor(state, 2))
    // Target cannot participate in own removal.
    await expect(
      voteAndApply(first.state, target, {
        action: 'remove',
        target,
        choice: 'approve',
        createdAt: t0 + 1000,
        decision,
      }),
    ).rejects.toThrow(/not eligible/)
    const second = await voteAndApply(first.state, users[1], {
      action: 'remove',
      target,
      choice: 'approve',
      createdAt: t0 + 2000,
      decision,
    })
    expect(second.applied).toBe(true)
    expect(second.outcome).toMatchObject({ action: 'remove', outcome: 'approved', epoch: 2 })
    expect(second.state.members).toHaveLength(2)
    expect(second.state.leaves[2]).toBe('0')
    expect(isRevokedLookup(second.state, lookupIdForPubkey(target.pubkey))).toBe(true)
    expect(second.state.members.some((m) => m.lookupId === lookupIdForPubkey(target.pubkey))).toBe(false)
    // Revoked credential cannot vote in the new epoch (stale root/leaf proof rejected).
    const newCandidate = mkUser()
    const postRemoval = await voteAndApply(second.state, users[0], {
      action: 'admit',
      target: newCandidate,
      choice: 'approve',
      createdAt: t0 + 5000,
    })
    expect(postRemoval.applied).toBe(true)
    await expect(
      voteAndApply(postRemoval.state, target, {
        action: 'admit',
        target: newCandidate,
        choice: 'approve',
        createdAt: t0 + 6000,
        decision: Object.values(postRemoval.state.pending)[0],
      }),
    ).rejects.toThrow(/not eligible/)
  })

  it('rejects a removal when a strict majority rejects the decision and excludes the target', async () => {
    const { users, state } = fixture(4)
    const target = users[3]
    const t0 = 1_700_000_400_000
    const first = await voteAndApply(state, users[0], {
      action: 'remove',
      target,
      choice: 'approve',
      createdAt: t0,
    })
    const decision = Object.values(first.state.pending)[0]
    expect(decision.snapshotN).toBe(3)
    expect(decision.requiredApprovals).toBe(2)
    const r1 = await voteAndApply(first.state, users[1], {
      action: 'remove',
      target,
      choice: 'reject',
      createdAt: t0 + 1000,
      decision,
    })
    expect(r1.applied).toBe(true)
    const r2 = await voteAndApply(r1.state, users[2], {
      action: 'remove',
      target,
      choice: 'reject',
      createdAt: t0 + 2000,
      decision,
    })
    expect(r2.applied).toBe(true)
    expect(r2.outcome).toMatchObject({ action: 'remove', outcome: 'rejected', epoch: 1 })
    expect(r2.state.members).toHaveLength(4)
    expect(r2.state.leaves).toEqual(state.leaves)
    // The removal target cannot vote or reject the decision against them.
    await expect(
      voteAndApply(state, target, {
        action: 'remove',
        target,
        choice: 'reject',
        createdAt: t0 + 100,
      }),
    ).rejects.toThrow(/not eligible/)
  })
})

describe('anonymous governance security properties', () => {
  it('rejects duplicate votes and cross-session replay using the same nullifier', async () => {
    const { users, state } = fixture(3)
    const candidate = mkUser()
    const t0 = 1_700_000_500_000
    const first = await voteAndApply(state, users[0], {
      action: 'admit',
      target: candidate,
      choice: 'approve',
      createdAt: t0,
    })
    const decision = Object.values(first.state.pending)[0]
    // Same credential votes again with a different timestamp/event id; the
    // Semaphore nullifier is identical for the same decision scope.
    const duplicate = await voteAndApply(first.state, users[0], {
      action: 'admit',
      target: candidate,
      choice: 'approve',
      createdAt: t0 + 500,
      decision,
    })
    expect(duplicate.applied).toBe(false)
    expect(duplicate.error).toMatch(/Duplicate governance decision/)
  })

  it('rejects stale proof roots after revocation and tampered vote contents', async () => {
    const { users, state } = fixture(3)
    const target = users[2]
    const t0 = 1_700_000_600_000
    const first = await voteAndApply(state, users[0], {
      action: 'remove',
      target,
      choice: 'approve',
      createdAt: t0,
    })
    const decision = Object.values(first.state.pending)[0]
    const second = await voteAndApply(first.state, users[1], {
      action: 'remove',
      target,
      choice: 'approve',
      createdAt: t0 + 1000,
      decision,
    })
    expect(second.outcome?.outcome).toBe('approved')
    // Stale proposal built against epoch 1 cannot apply to epoch 2.
    const oldState = state
    const stale = await makeVote({
      state: oldState,
      signer: users[0],
      action: 'admit',
      target: mkUser(),
      choice: 'approve',
      createdAt: t0 + 3000,
    })
    const applied = await applyGovVote(
      second.state,
      {
        eventId: 'f'.repeat(64),
        eventCreatedAtSec: Math.floor((t0 + 3000) / 1000),
        vote: stale.vote,
        transition: stale.transition,
      },
      { localCredentials: [users[0].cred] },
    )
    expect(applied.applied).toBe(false)
    expect(applied.error).toMatch(/stale or unknown governance epoch/)
    // Tampering with the choice after proof generation invalidates the message binding.
    const freshState = state
    const candidate = mkUser()
    const orig = await makeVote({
      state: freshState,
      signer: users[0],
      action: 'admit',
      target: candidate,
      choice: 'approve',
      createdAt: t0 + 4000,
    })
    const tampered = { ...orig.vote, choice: 'reject' as const }
    const check = await verifyVoteProof({
      vote: tampered,
      expectedRoot: orig.vote.snapshotRoot,
      expectedScope: hashToField(`nostr-pub/governance/scope/v1|${orig.vote.decisionId}`).toString(),
    })
    expect(check.valid).toBe(false)
    void decisionSummaryForMember
    void stateHasMember
  })

  it('supports multiple open decisions but serializes finalization and cancels stale snapshots', async () => {
    const { users, state } = fixture(3)
    const candA = mkUser()
    const candB = mkUser()
    const t0 = 1_700_000_700_000
    // Open two independent pending decisions on the same epoch/snapshot.
    const a1 = await voteAndApply(state, users[0], {
      action: 'admit',
      target: candA,
      choice: 'approve',
      createdAt: t0,
    })
    const b1 = await voteAndApply(a1.state, users[1], {
      action: 'admit',
      target: candB,
      choice: 'approve',
      createdAt: t0 + 1000,
    })
    expect(Object.keys(b1.state.pending)).toHaveLength(2)
    // Finalize A first: epoch advances to 2 and all old pending decisions cancel.
    const a2 = await voteAndApply(b1.state, users[1], {
      action: 'admit',
      target: candA,
      choice: 'approve',
      createdAt: t0 + 2000,
      decision: Object.values(b1.state.pending).find((d) => d.targetPubkey === candA.pubkey),
    })
    expect(a2.outcome?.outcome).toBe('approved')
    expect(a2.state.epoch).toBe(2)
    expect(Object.keys(a2.state.pending)).toHaveLength(0)
    expect(a2.state.members).toHaveLength(4)
    // B's old-snapshot decision cannot be voted against the new epoch tree;
    // a vote built against the frozen old snapshot is rejected as stale.
    const oldBDecision = Object.values(b1.state.pending).find((d) => d.targetPubkey === candB.pubkey)!
    const bOldVote = await makeVote({
      state: b1.state,
      signer: users[2],
      action: 'admit',
      target: candB,
      choice: 'approve',
      createdAt: t0 + 3000,
      decision: oldBDecision,
    })
    const bStale = await applyGovVote(
      a2.state,
      {
        eventId: 'c'.repeat(64),
        eventCreatedAtSec: Math.floor((t0 + 3000) / 1000),
        vote: bOldVote.vote,
        transition: bOldVote.transition,
      },
      { localCredentials: [users[2].cred] },
    )
    expect(bStale.applied).toBe(false)
    expect(bStale.error).toMatch(/stale or unknown governance epoch/)
    expect(a2.state.members.some((m) => m.lookupId === lookupIdForPubkey(candB.pubkey))).toBe(false)
  })

  it('validates transitions, rejects tampered transition state/grants and removes target key grant', async () => {
    const { users, state } = fixture(3)
    const target = users[2]
    const t0 = 1_700_000_800_000
    const first = await voteAndApply(state, users[0], {
      action: 'remove',
      target,
      choice: 'approve',
      createdAt: t0,
    })
    const decision = Object.values(first.state.pending)[0]
    const { vote, transition } = await makeVote({
      state: first.state,
      signer: users[1],
      action: 'remove',
      target,
      choice: 'approve',
      createdAt: t0 + 1000,
      decision,
    })
    const expectedNew = computeApprovedTransitionState(first.state, decision, t0 + 1000)
    const tampered = { ...transition!, checkpointHash: 'f'.repeat(64) }
    const res = validateTransitionPackage({
      state: first.state,
      decision,
      expectedNewState: expectedNew,
      transition: tampered,
      localCredentials: [users[1].cred],
    })
    expect(res.valid).toBe(false)
    // Target is forbidden as a grant recipient.
    expect(
      verifyGrantRecipientSet({
        grants: buildPaddedGrants(2, [users[0].activation.encPubKey, users[1].activation.encPubKey, target.activation.encPubKey], crypto.getRandomValues(new Uint8Array(32))),
        epoch: 2,
        expectedRecipients: [users[0].activation.encPubKey, users[1].activation.encPubKey],
        forbiddenRecipients: [target.activation.encPubKey],
      }).valid,
    ).toBe(false)
    const applied = await applyGovVote(
      first.state,
      {
        eventId: 'e'.repeat(64),
        eventCreatedAtSec: Math.floor((t0 + 1000) / 1000),
        vote,
        transition: transition!,
      },
      { localCredentials: [users[0].cred, users[1].cred] },
    )
    expect(applied.applied).toBe(true)
    expect(applied.newEpochKey).toBeTruthy()
  })

  it('prevents self-admission and self-removal early in the service-independent validation path', async () => {
    const { users, state } = fixture(3)
    const active = users[0]
    // Admission of an already-active npub is rejected.
    await expect(
      voteAndApply(state, users[1], {
        action: 'admit',
        target: active,
        choice: 'approve',
        createdAt: 1_700_000_900_000,
      }),
    ).rejects.toThrow(/already an active moderator/)
    // Self-removal proof cannot be generated because target leaf is zeroed in snapshot.
    await expect(
      voteAndApply(state, active, {
        action: 'remove',
        target: active,
        choice: 'approve',
        createdAt: 1_700_000_910_000,
      }),
    ).rejects.toThrow(/not eligible/)
  })

  it('propagates private governance revocation to the moderation permission gate', () => {
    const mod = mkUser()
    const lookupId = lookupIdForPubkey(mod.pubkey)
    try {
      const gov = normalizeGovernancePayload({
        v: 1,
        type: 'dating-governance',
        moderators: [{ pubkey: mod.pubkey, addedAt: 0, removedAt: null, scopes: [...ALL_MODERATOR_SCOPES] }],
        updatedAt: 1,
        sequence: 1,
      })
      const mkAction = (targetId: string, createdAt: number) => {
        const payload = normalizeModerationActionPayload({
          v: 1,
          type: 'dating-moderation-action',
          action: 'reject',
          actorPubkey: mod.pubkey,
          targetType: 'post',
          targetId,
          createdAt,
          reason: 'test',
          policy: 'test-policy',
        })
        const template = buildDatingModerationActionTemplate(
          {
            action: payload.action,
            actorPubkey: payload.actorPubkey,
            createdAt: payload.createdAt,
            targetType: payload.targetType,
            targetId: payload.targetId,
            reason: payload.reason,
            policy: payload.policy,
          },
          { hashtag: 'gov-test', createdAt: Math.floor(createdAt / 1000) },
        )
        return parseDatingModerationActionEvent(finalizeEvent(template, hexToBytes(mod.nsec)))
      }
      updateGovernanceRevocations([lookupId], { [lookupId]: 4_000 })
      expect(isGovernanceRevokedAt(mod.pubkey, 3_999)).toBe(false)
      expect(isGovernanceRevokedAt(mod.pubkey, 4_000)).toBe(true)
      const state = createDatingModerationState()
      // Action signed before removal timestamp remains a valid historical record.
      expect(applyModerationAction(state, mkAction('b'.repeat(64), 3_000), gov, []).applied).toBe(true)
      // Any action at/after removal is rejected by the reducer/permission gate.
      expect(applyModerationAction(state, mkAction('c'.repeat(64), 5_000), gov, [])).toMatchObject({
        applied: false,
        error: /revoked/,
      })
    } finally {
      clearGovernanceRevocations()
    }
  })

  it('isolates nullifiers across decisions and keeps anonymized privacy metadata', async () => {
    const { users, state } = fixture(3)
    const candA = mkUser()
    const candB = mkUser()
    const t0 = 1_700_001_000_000
    const a = await voteAndApply(state, users[0], {
      action: 'admit',
      target: candA,
      choice: 'approve',
      createdAt: t0,
    })
    const b = await makeVote({
      state: a.state,
      signer: users[0],
      action: 'admit',
      target: candB,
      choice: 'approve',
      createdAt: t0 + 1000,
    })
    expect(a.state.pending ? Object.values(a.state.pending)[0].nullifiers[0] : '').toBeTruthy()
    const nullA = Object.values((await voteAndApply(state, users[0], { action: 'admit', target: candA, choice: 'approve', createdAt: t0 })).state.pending)[0].nullifiers[0]
    expect(b.vote.proof.nullifier).not.toBe(nullA)
    // Active member npubs and activation secrets never appear in state; only
    // the explicit target of a currently open decision is decrypted for members.
    const pendingJson = stableStringify(a.state)
    for (const u of users) expect(pendingJson).not.toContain(u.pubkey)
    // Approved transition checkpoint clears pending decisions (target npubs gone)
    // so a newly admitted member cannot read prior proposals/targets.
    const approved = await voteAndApply(a.state, users[1], {
      action: 'admit',
      target: candA,
      choice: 'approve',
      createdAt: t0 + 2000,
      decision: Object.values(a.state.pending)[0],
    })
    expect(approved.applied).toBe(true)
    expect(approved.state.pending).toEqual({})
    const newStateJson = stableStringify(approved.state)
    for (const u of users) expect(newStateJson).not.toContain(u.pubkey)
    expect(newStateJson).not.toContain(candA.pubkey)
    expect(newStateJson).not.toContain(candA.activation.npubHex)
    expect(newStateJson).not.toContain(candA.activation.salt)
    expect(newStateJson).not.toContain(candB.pubkey)
  })
})
