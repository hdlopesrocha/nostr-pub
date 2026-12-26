/**
 * Anonymous governance service.
 *
 * - Local credentials are derived deterministically from the user's nsec and a
 *   fresh activation salt; activation tokens are stored locally (never sent to
 *   other moderators as secrets).
 * - Governance messages are kind-1077 Nostr events signed by ephemeral keys,
 *   carrying epoch-AEAD ciphertext and opaque X25519 key grants.
 * - All events are replayed in deterministic (created_at, id) order so clients
 *   converge despite relay ordering/duplication.
 */
import { computed, ref, watch } from 'vue'
import type { Event as NostrEvent } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { verifySignedEvent } from './protocol'
import { platformModerationService } from './platformModerationService'
import { ALL_MODERATOR_SCOPES } from './datingProtocol'
import { clearGovernanceRevocations, updateGovernanceRevocations } from './governanceGate'
import {
  GOV_DECISION_TTL_MS,
  GOV_ENVELOPE_KIND,
  buildEphemeralGovEnvelopeEvent,
  buildGovEnvelopeTemplate,
  checkpointHash,
  createActivationRecord,
  decisionIdFor,
  decisionTargetKey,
  deriveCredentialMaterial,
  findGrantForRecipient,
  generateVoteProof,
  groupRootForLeaves,
  lookupIdForPubkey,
  npubToHex,
  openBody,
  openCheckpoint,
  parseGovEnvelopeEvent,
  removalSnapshotLeaves,
  requiredApprovalsFor,
  sealBody,
  unwrapEpochKeyGrant,
  validateVotePayloadShape,
  verifyActivationRecord,
  verifyGrantRecipientSet,
  type GovActivationRecord,
  type GovEnvelopeContent,
  type GovGenesisContent,
  type GovState,
  type GovTransition,
  type GovVotePayload,
} from './anonymousGovernanceProtocol'
import {
  activeStateRoot,
  applyGovVote,
  buildGenesisEnvelope,
  buildTransitionPackage,
  computeApprovedTransitionState,
  createGenesisState,
  decisionSummaryForMember,
  genesisCandidates,
  isGovStateShape,
  validateGenesisCheckpoint,
  type GovernanceDecisionOutcome,
  type LocalCredentialRef,
} from './anonymousGovernance'

const STORAGE_ACTIVATIONS = 'nw.v1.anonymousGovernance.activations.'
const STORAGE_LOCAL_VOTES = 'nw.v1.anonymousGovernance.votes.'
const HEX64_RE = /^[0-9a-f]{64}$/

interface StoredActivationRecord extends GovActivationRecord {}

interface ParsedStoredEvent {
  event: NostrEvent
  parsed: NonNullable<ReturnType<typeof parseGovEnvelopeEvent>>
  order: string
}

interface LocalVoteRecord {
  decisionId: string
  choice: 'approve' | 'reject'
  eventId: string
  createdAt: number
}

export interface GovernancePublicStatus {
  isModerator: boolean
  initialized: boolean
  epoch?: number
  activeModeratorCount?: number
  pendingDecisions?: Array<ReturnType<typeof decisionSummaryForMember>>
  recentOutcomes?: Array<{
    decisionId: string
    action: 'admit' | 'remove'
    outcome: 'approved' | 'rejected'
    finalizedAt: number
    epoch: number
  }>
  scopes?: string[]
  countingRule: string
}

function orderKey(event: { created_at: number; id: string }): string {
  return `${String(event.created_at).padStart(12, '0')}:${event.id}`
}

function eventOrder(event: { created_at: number; id: string }): [number, string] {
  return [event.created_at, event.id]
}

function parsedEnvelopeEpoch(item: ParsedStoredEvent): number {
  const content = item.parsed.content
  return 'epoch' in content && typeof content.epoch === 'number' ? content.epoch : 1
}

function compareParsed(a: ParsedStoredEvent, b: ParsedStoredEvent): number {
  // Epoch is a public monotonic counter, so ordering by epoch before the
  // one-second Nostr timestamp prevents same-second event-id tie-breaks from
  // reordering a membership finalisation ahead of events it unlocks.
  const epochDiff = parsedEnvelopeEpoch(a) - parsedEnvelopeEpoch(b)
  if (epochDiff !== 0) return epochDiff
  const [at, aid] = eventOrder(a.event)
  const [bt, bid] = eventOrder(b.event)
  return at - bt || aid.localeCompare(bid)
}

function randomEpochKey(): Uint8Array {
  const key = new Uint8Array(32)
  crypto.getRandomValues(key)
  return key
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? 'Unknown error')
}

export class AnonymousGovernanceService {
  readonly ready = ref(false)
  readonly loading = ref(true)
  readonly state = ref<GovState | null>(null)
  readonly revision = ref(0)
  readonly activeModerator = ref(false)
  readonly localOutcomes = ref<GovernanceDecisionOutcome[]>([])
  readonly lastError = ref('')

  readonly isModerator = computed(() => this.activeModerator.value && !!this.state.value)

  private readonly nostr: NostrService
  private started = false
  private hashtag = ''
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private rootsListener: ((ev: Event) => void) | null = null
  private parsedEvents = new Map<string, ParsedStoredEvent>()
  private proofCache = new Map<string, { valid: boolean; error: string }>()
  private epochKeys = new Map<number, Uint8Array>()
  private outcomesById = new Map<string, GovernanceDecisionOutcome>()
  private recomputeRunning = false
  private recomputeAgain = false
  private recomputePromise: Promise<void> | null = null
  private localVotes = new Map<string, LocalVoteRecord>()
  private memoryStore = new Map<string, string>()

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.hashtag = this.nostr.hashtag.value
    this.loadLocalVotes()
    this.resubscribe()
    this.stopWatch = watch(
      () => `${this.nostr.hashtag.value}|${this.nostr.relays.value.join(',')}`,
      () => {
        this.hashtag = this.nostr.hashtag.value
        this.resubscribe()
      },
    )
    watch(
      () => this.nostr.pubkey.value,
      () => {
        this.loadLocalVotes()
        this.outcomesById.clear()
        this.localOutcomes.value = []
        this.epochKeys.clear()
        void this.recompute()
      },
    )
    if (typeof window !== 'undefined') {
      this.rootsListener = () => {
        void this.recompute()
      }
      window.addEventListener('nw:governance-roots-changed', this.rootsListener)
    }
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopWatch?.()
    this.stopWatch = null
    if (this.rootsListener && typeof window !== 'undefined') {
      window.removeEventListener('nw:governance-roots-changed', this.rootsListener)
      this.rootsListener = null
    }
  }

  private roots(): string[] {
    return platformModerationService.trustedRoots.value.map((r) => r.toLowerCase())
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.parsedEvents.clear()
    this.proofCache.clear()
    this.state.value = null
    this.activeModerator.value = false
    this.epochKeys.clear()
    this.outcomesById.clear()
    this.localOutcomes.value = []
    this.loading.value = true
    this.ready.value = false
    if (!this.started) return
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    const hashtag = (this.hashtag = this.nostr.hashtag.value)
    this.unsub = this.nostr.subscribe(
      [{ kinds: [GOV_ENVELOPE_KIND], '#t': [hashtag] }],
      {
        onevent: (event) => {
          void this.onNostrEvent(event)
        },
        oneose: () => {
          this.loading.value = false
          this.ready.value = true
          void this.recompute()
        },
        onclose: (reasons) => {
          this.loading.value = false
          if (reasons.length) {
            this.nostr.log('warn', 'governance', `Anonymous governance subscription closed on ${reasons.length} relay(s)`)
          }
        },
      },
    )
  }

  private async onNostrEvent(event: NostrEvent): Promise<void> {
    if (!this.started) return
    if (event.kind !== GOV_ENVELOPE_KIND) return
    if (!event.tags.some((t) => t[0] === 't' && t[1] === this.hashtag)) return
    if (!verifySignedEvent(event)) return
    if (this.parsedEvents.has(event.id)) return
    const parsed = parseGovEnvelopeEvent(event)
    if (!parsed) return
    this.parsedEvents.set(event.id, { event, parsed, order: orderKey(event) })
    await this.recompute()
  }

  private ingestLocalEvent(event: NostrEvent): void {
    const parsed = parseGovEnvelopeEvent(event)
    if (!parsed) return
    if (!this.parsedEvents.has(event.id)) {
      this.parsedEvents.set(event.id, { event, parsed, order: orderKey(event) })
    }
  }

  // -------------------------------------------------------------------------
  // Local activation storage / credentials
  // -------------------------------------------------------------------------

  private storageKey(prefix: string, pubkey = this.nostr.pubkey.value?.toLowerCase() ?? ''): string {
    return `${prefix}${pubkey}`
  }

  private readStore(key: string): string | null {
    try {
      if (typeof localStorage !== 'undefined') {
        const value = localStorage.getItem(key)
        if (value !== null) return value
      }
    } catch {
      /* fall through to memory */
    }
    return this.memoryStore.get(key) ?? null
  }

  private writeStore(key: string, value: string): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, value)
        return
      }
    } catch {
      /* fall through to memory */
    }
    this.memoryStore.set(key, value)
  }

  private loadActivationTokens(): GovActivationRecord[] {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return []
    try {
      const raw = this.readStore(this.storageKey(STORAGE_ACTIVATIONS, me))
      if (!raw) return []
      const list = JSON.parse(raw) as unknown
      if (!Array.isArray(list)) return []
      const out: GovActivationRecord[] = []
      for (const item of list) {
        const valid = verifyActivationRecord(item, { expectedPubkey: me })
        if (valid.valid) out.push(item as GovActivationRecord)
      }
      return out
    } catch {
      return []
    }
  }

  private saveActivationTokens(tokens: GovActivationRecord[]): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    try {
      const dedup = new Map<string, GovActivationRecord>()
      for (const token of tokens) dedup.set(token.bindingEvent.id, token)
      this.writeStore(this.storageKey(STORAGE_ACTIVATIONS, me), JSON.stringify([...dedup.values()]))
    } catch {
      /* local storage unavailable */
    }
  }

  createActivationToken(opts: { createdAt?: number; salt?: string } = {}): GovActivationRecord {
    const nsec = this.nostr.getSecretKeyHex()
    if (!nsec) throw new Error('No Nostr identity available')
    const record = createActivationRecord(nsec, opts)
    const tokens = this.loadActivationTokens().filter((t) => t.bindingEvent.id !== record.bindingEvent.id)
    tokens.push(record)
    this.saveActivationTokens(tokens)
    void this.recompute()
    return record
  }

  importActivationToken(input: GovActivationRecord): GovActivationRecord {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const check = verifyActivationRecord(input, { expectedPubkey: me })
    if (!check.valid) throw new Error(check.error)
    const nsec = this.nostr.getSecretKeyHex()
    const material = deriveCredentialMaterial(nsec, input.salt)
    if (material.commitment !== input.commitment || material.encPubKey !== input.encPubKey) {
      throw new Error('Activation token does not match this Nostr identity key')
    }
    const tokens = this.loadActivationTokens().filter((t) => t.bindingEvent.id !== input.bindingEvent.id)
    tokens.push(input)
    this.saveActivationTokens(tokens)
    void this.recompute()
    return input
  }

  localActivationTokens(): GovActivationRecord[] {
    return this.loadActivationTokens()
  }

  localCredentials(): LocalCredentialRef[] {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return []
    const nsec = this.nostr.getSecretKeyHex()
    if (!nsec) return []
    const out: LocalCredentialRef[] = []
    const seen = new Set<string>()
    for (const token of this.loadActivationTokens()) {
      if (token.npubHex !== me) continue
      if (seen.has(token.commitment)) continue
      const material = deriveCredentialMaterial(nsec, token.salt)
      if (material.commitment !== token.commitment || material.encPubKey !== token.encPubKey) continue
      seen.add(token.commitment)
      out.push({
        salt: token.salt,
        commitment: material.commitment,
        encPubKey: material.encPubKey,
        encPrivKeyHex: material.encPrivKeyHex,
        lookupId: lookupIdForPubkey(me),
      })
    }
    return out
  }

  private loadLocalVotes(): void {
    this.localVotes.clear()
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    try {
      const raw = this.readStore(this.storageKey(STORAGE_LOCAL_VOTES, me))
      if (!raw) return
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return
      for (const item of parsed) {
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as LocalVoteRecord).decisionId === 'string' &&
          ((item as LocalVoteRecord).choice === 'approve' || (item as LocalVoteRecord).choice === 'reject')
        ) {
          const rec = item as LocalVoteRecord
          this.localVotes.set(rec.decisionId, rec)
        }
      }
    } catch {
      /* ignore */
    }
  }

  private saveLocalVotes(): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    try {
      this.writeStore(
        this.storageKey(STORAGE_LOCAL_VOTES, me),
        JSON.stringify([...this.localVotes.values()]),
      )
    } catch {
      /* ignore */
    }
  }

  // -------------------------------------------------------------------------
  // Deterministic replay
  // -------------------------------------------------------------------------

  async recompute(): Promise<void> {
    if (this.recomputeRunning) {
      this.recomputeAgain = true
      if (this.recomputePromise) await this.recomputePromise
      return
    }
    this.recomputeRunning = true
    this.recomputePromise = this.runRecomputeLoop()
    try {
      await this.recomputePromise
    } finally {
      this.recomputeRunning = false
      this.recomputePromise = null
    }
  }

  private async runRecomputeLoop(): Promise<void> {
    do {
      this.recomputeAgain = false
      await this.replay()
    } while (this.recomputeAgain)
  }

  private async replay(): Promise<void> {
    const parsed = [...this.parsedEvents.values()].sort(compareParsed)
    const roots = this.roots()
    const candidates = genesisCandidates(
      parsed.map((p) => ({
        kind: p.parsed.kind,
        content: p.parsed.content,
        eventId: p.parsed.eventId,
        signerPubkey: p.parsed.signerPubkey,
        eventCreatedAtSec: p.parsed.eventCreatedAtSec,
        event: p.event,
      })),
      { roots },
    )
    const credentials = this.localCredentials()
    if (!candidates.length) {
      this.applyReplayResult(null, new Map(), new Map())
      return
    }
    const genesis = candidates[0]
    const genesisContent = genesis.content as GovGenesisContent
    let state: GovState | null = null
    let startIndex = 0
    const epochKeys = new Map<number, Uint8Array>()

    // 1. Genesis path (initial/modern members present at genesis).
    for (const cred of credentials) {
      const grant = findGrantForRecipient(1, cred.encPubKey, genesisContent.grants)
      if (!grant) continue
      const key = unwrapEpochKeyGrant(1, cred.encPrivKeyHex, grant)
      if (!key) continue
      const validated = validateGenesisCheckpoint(genesisContent, key)
      if (!validated.valid || !validated.state) continue
      const grantSet = verifyGrantRecipientSet({
        grants: genesisContent.grants,
        epoch: 1,
        expectedRecipients: validated.state.members.map((m) => m.encPubKey),
      })
      if (!grantSet.valid) continue
      state = validated.state
      epochKeys.set(1, key)
      startIndex = 0
      break
    }

    // 2. Newly admitted member path: find the earliest transition checkpoint
    // matching one of our activation commitments, then replay forward.
    if (!state) {
      for (let i = 0; i < parsed.length; i++) {
        const item = parsed[i]
        if (item.parsed.kind !== 'envelope') continue
        const content = item.parsed.content as GovEnvelopeContent
        const transition = content.transition
        if (!transition) continue
        let found = false
        for (const cred of credentials) {
          const grant = findGrantForRecipient(transition.newEpoch, cred.encPubKey, transition.grants)
          if (!grant) continue
          const key = unwrapEpochKeyGrant(transition.newEpoch, cred.encPrivKeyHex, grant)
          if (!key) continue
          let checkpointState: GovState
          try {
            checkpointState = openCheckpoint(transition.newEpoch, key, transition.checkpoint)
          } catch {
            continue
          }
          if (!isGovStateShape(checkpointState) || checkpointState.epoch !== transition.newEpoch) continue
          if (checkpointHash(checkpointState) !== transition.checkpointHash) continue
          if (!checkpointState.members.some((m) => m.commitment === cred.commitment)) continue
          const grantSet = verifyGrantRecipientSet({
            grants: transition.grants,
            epoch: transition.newEpoch,
            expectedRecipients: checkpointState.members.map((m) => m.encPubKey),
          })
          if (!grantSet.valid) continue
          state = checkpointState
          epochKeys.set(transition.newEpoch, key)
          startIndex = 0
          found = true
          break
        }
        if (found) break
      }
    }

    if (!state) {
      this.applyReplayResult(null, new Map(), new Map())
      return
    }

    let current = state
    let changedOutcomes = false
    const processed = new Set<string>()
    // Replay epoch by epoch. Within an epoch, proof-bound payload timestamps
    // (millisecond createdAt) order votes deterministically even when Nostr
    // event created_at values share the same second.
    for (;;) {
      const epoch = current.epoch
      const key = epochKeys.get(epoch)
      if (!key) break
      const batch: Array<{ item: ParsedStoredEvent; vote: GovVotePayload; content: GovEnvelopeContent }> = []
      for (const item of parsed) {
        if (processed.has(item.event.id)) continue
        if (item.parsed.kind !== 'envelope') continue
        const content = item.parsed.content as GovEnvelopeContent
        if (content.epoch !== epoch) continue
        let vote: GovVotePayload
        try {
          vote = openBody(epoch, key, content.body)
        } catch (err) {
          processed.add(item.event.id)
          this.lastError.value = `Could not decrypt governance body: ${describeError(err)}`
          continue
        }
        const shape = validateVotePayloadShape(vote)
        if (!shape.valid) {
          processed.add(item.event.id)
          this.lastError.value = shape.error
          continue
        }
        if (vote.epoch !== epoch) {
          processed.add(item.event.id)
          this.lastError.value = 'Vote epoch does not match decrypted envelope epoch'
          continue
        }
        if (vote.createdAt > Date.now() + 10 * 60_000) {
          processed.add(item.event.id)
          continue
        }
        batch.push({ item, vote, content })
      }
      batch.sort(
        (a, b) =>
          a.vote.createdAt - b.vote.createdAt ||
          a.item.event.created_at - b.item.event.created_at ||
          a.item.event.id.localeCompare(b.item.event.id),
      )
      if (!batch.length) break
      let advanced = false
      for (const { item, vote, content } of batch) {
        if (processed.has(item.event.id)) continue
        processed.add(item.event.id)
        const result = await applyGovVote(
          current,
          {
            eventId: item.event.id,
            eventCreatedAtSec: item.event.created_at,
            vote,
            transition: content.transition,
          },
          {
            localCredentials: credentials,
            proofCache: this.proofCache,
          },
        )
        if (!result.applied) {
          this.lastError.value = result.error
          continue
        }
        current = result.state
        if (result.outcome) {
          const outcome = result.outcome
          if (!this.outcomesById.has(outcome.decisionId)) {
            this.outcomesById.set(outcome.decisionId, outcome)
            changedOutcomes = true
          }
          if (outcome.outcome === 'approved' && outcome.newEpochKey) {
            epochKeys.set(outcome.epoch, outcome.newEpochKey)
          }
          if (current.epoch !== epoch) {
            advanced = true
            break
          }
        } else if (current.epoch !== epoch) {
          advanced = true
          break
        }
      }
      if (!advanced) break
    }
    if (changedOutcomes) {
      this.localOutcomes.value = [...this.outcomesById.values()].sort((a, b) => b.finalizedAt - a.finalizedAt)
    }
    this.applyReplayResult(current, epochKeys, new Map())
    void startIndex
  }

  private applyReplayResult(state: GovState | null, epochKeys: Map<number, Uint8Array>, _unused: Map<number, Uint8Array>): void {
    void _unused
    this.state.value = state
    this.epochKeys = epochKeys
    const me = this.nostr.pubkey.value?.toLowerCase() ?? ''
    const creds = this.localCredentials()
    const lookupId = me ? lookupIdForPubkey(me) : ''
    const member = state && me ? state.members.find((m) => m.lookupId === lookupId) : null
    const active =
      !!state &&
      !!member &&
      creds.some((c) => c.commitment === member.commitment && c.encPubKey.toLowerCase() === member.encPubKey.toLowerCase()) &&
      !state.revokedLookupIds.includes(lookupId)
    this.activeModerator.value = !!active
    if (state) {
      updateGovernanceRevocations(state.revokedLookupIds ?? [], state.revokedAt ?? {})
    } else {
      clearGovernanceRevocations()
    }
    this.loading.value = false
    this.ready.value = true
    this.revision.value++
  }

  // -------------------------------------------------------------------------
  // Bootstrap / genesis
  // -------------------------------------------------------------------------

  async bootstrapFirstModerator(
    targetInput?: string,
    activationInput?: GovActivationRecord,
    opts: { createdAt?: number } = {},
  ): Promise<GovernancePublicStatus> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const existing = genesisCandidates(
      [...this.parsedEvents.values()]
        .sort(compareParsed)
        .map((p) => ({
          kind: p.parsed.kind,
          content: p.parsed.content,
          eventId: p.parsed.eventId,
          signerPubkey: p.parsed.signerPubkey,
          eventCreatedAtSec: p.parsed.eventCreatedAtSec,
          event: p.event,
        })),
      { roots: this.roots() },
    )
    if (existing.length) throw new Error('Bootstrap is closed: a governance genesis already exists')
    const target = targetInput ? npubToHex(targetInput) : me
    let activation: GovActivationRecord
    if (activationInput) {
      const check = verifyActivationRecord(activationInput, { expectedPubkey: target })
      if (!check.valid) throw new Error(check.error)
      activation = activationInput
    } else if (target === me) {
      const tokens = this.loadActivationTokens()
      const latest = tokens[tokens.length - 1]
      activation = latest ?? this.createActivationToken()
    } else {
      throw new Error('Admitting another initial moderator requires their activation token')
    }
    if (target === me) {
      this.importActivationToken(activation)
    }
    const createdAt = Math.floor(opts.createdAt ?? Date.now())
    const state = createGenesisState({
      activation,
      createdAt,
      scopes: [...ALL_MODERATOR_SCOPES],
    })
    const epochKey = randomEpochKey()
    const roots = this.roots()
    const hashtag = this.hashtag
    let mode: 'root' | 'open'
    let event: NostrEvent
    if (roots.length > 0) {
      if (!roots.includes(me)) throw new Error('First-moderator bootstrap requires a configured governance root')
      mode = 'root'
      const content = buildGenesisEnvelope({
        state,
        epochKey,
        mode: 'root',
        recipientEncPubKeys: [activation.encPubKey],
      })
      const template = buildGovEnvelopeTemplate(content, { hashtag, createdAt: Math.floor(createdAt / 1000) })
      event = this.nostr.sign(template)
    } else {
      if (target !== me) throw new Error('Open bootstrap may only appoint the signing identity')
      mode = 'open'
      const content = buildGenesisEnvelope({
        state,
        epochKey,
        mode: 'open',
        genesisActivation: activation,
        recipientEncPubKeys: [activation.encPubKey],
      })
      const template = buildGovEnvelopeTemplate(content, { hashtag, createdAt: Math.floor(createdAt / 1000) })
      event = this.nostr.sign(template)
    }
    const { ok } = await this.nostr.publishSigned(event, `anonymous governance bootstrap (${mode})`)
    if (ok === 0) throw new Error('No relay accepted the governance bootstrap — check Settings → Relays')
    this.ingestLocalEvent(event)
    await this.recompute()
    if (mode === 'open' && !this.isModerator.value) {
      throw new Error('Another first-moderator bootstrap attempt won; reload governance state')
    }
    return this.status()
  }

  // -------------------------------------------------------------------------
  // Voting helpers
  // -------------------------------------------------------------------------

  private assertActiveContext(): {
    me: string
    nsec: string
    state: GovState
    credential: LocalCredentialRef
    member: { leafIndex: number; commitment: string; encPubKey: string; lookupId: string; scopes: string[]; addedEpoch: number }
    epochKey: Uint8Array
  } {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const state = this.state.value
    if (!state) throw new Error('Anonymous governance is not initialized yet')
    const lookupId = lookupIdForPubkey(me)
    if (state.revokedLookupIds.includes(lookupId)) {
      throw new Error('Only active anonymous moderators can perform this action (credential revoked)')
    }
    const creds = this.localCredentials()
    const member = state.members.find((m) => m.lookupId === lookupId)
    if (!member) throw new Error('Only active anonymous moderators can perform this action')
    const credential = creds.find(
      (c) => c.commitment === member.commitment && c.encPubKey.toLowerCase() === member.encPubKey.toLowerCase(),
    )
    if (!credential) throw new Error('Only active anonymous moderators can perform this action')
    const epochKey = this.epochKeys.get(state.epoch)
    if (!epochKey) throw new Error('Current governance epoch key is unavailable; resync required')
    const nsec = this.nostr.getSecretKeyHex()
    if (!nsec) throw new Error('No Nostr identity available')
    return { me, nsec, state, credential, member, epochKey }
  }

  private async publishVote(
    ctx: { state: GovState; credential: LocalCredentialRef; epochKey: Uint8Array },
    input: {
      action: 'admit' | 'remove'
      targetPubkey: string
      targetLookupId: string
      choice: 'approve' | 'reject'
      snapshotRoot: string
      snapshotLeaves: string[]
      snapshotN: number
      requiredApprovals: number
      round: number
      decisionId: string
      createdAt: number
      expiresAt: number
      activation?: GovActivationRecord
      targetCommitment?: string
      transitionDecision?: import('./anonymousGovernanceProtocol').GovPendingDecision
    },
  ): Promise<{ event: NostrEvent; decisionId: string }> {
    const unsigned: Omit<GovVotePayload, 'proof'> = {
      v: 1,
      type: 'gov-vote',
      epoch: ctx.state.epoch,
      decisionId: input.decisionId,
      action: input.action,
      targetPubkey: input.targetPubkey,
      targetLookupId: input.targetLookupId,
      choice: input.choice,
      snapshotRoot: input.snapshotRoot,
      snapshotEpoch: ctx.state.epoch,
      snapshotN: input.snapshotN,
      requiredApprovals: input.requiredApprovals,
      round: input.round,
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
      ...(input.activation ? { activation: input.activation } : {}),
      ...(input.targetCommitment ? { targetCommitment: input.targetCommitment } : {}),
    }
    const proof = await generateVoteProof({
      nsecHex: this.nostr.getSecretKeyHex(),
      salt: ctx.credential.salt,
      leaves: input.snapshotLeaves,
      snapshotRoot: input.snapshotRoot,
      voteUnsigned: unsigned,
    })
    const vote: GovVotePayload = { ...unsigned, proof }
    let transition: GovTransition | undefined
    if (input.choice === 'approve' && input.transitionDecision) {
      const newState = computeApprovedTransitionState(ctx.state, input.transitionDecision, input.createdAt)
      const newEpochKey = randomEpochKey()
      transition = buildTransitionPackage({
        state: ctx.state,
        decision: input.transitionDecision,
        newState,
        newEpochKey,
        decisionId: input.decisionId,
      })
    }
    const body = sealBody(ctx.state.epoch, ctx.epochKey, vote)
    const content: GovEnvelopeContent = {
      v: 1,
      type: 'gov-envelope',
      epoch: ctx.state.epoch,
      body,
      ...(transition ? { transition } : {}),
    }
    const event = buildEphemeralGovEnvelopeEvent(content, {
      hashtag: this.hashtag,
      createdAt: Math.floor(input.createdAt / 1000),
    })
    const { ok } = await this.nostr.publishSigned(
      event,
      `anonymous governance ${input.action} ${input.choice} ${input.decisionId.slice(0, 10)}…`,
    )
    if (ok === 0) throw new Error('No relay accepted the anonymous governance decision')
    this.ingestLocalEvent(event)
    await this.recompute()
    const applied = this.localVotes.get(input.decisionId)
    void applied
    this.localVotes.set(input.decisionId, {
      decisionId: input.decisionId,
      choice: input.choice,
      eventId: event.id,
      createdAt: input.createdAt,
    })
    this.saveLocalVotes()
    return { event, decisionId: input.decisionId }
  }

  async proposeAdmission(targetInput: string, activationInput: GovActivationRecord): Promise<{ decisionId: string }> {
    const ctx = this.assertActiveContext()
    const targetPubkey = npubToHex(targetInput)
    const check = verifyActivationRecord(activationInput, { expectedPubkey: targetPubkey })
    if (!check.valid) throw new Error(check.error)
    const lookupId = lookupIdForPubkey(targetPubkey)
    if (ctx.state.members.some((m) => m.lookupId === lookupId)) throw new Error('This npub is already an active moderator')
    if (
      ctx.state.members.some(
        (m) => m.commitment === activationInput.commitment || m.encPubKey === activationInput.encPubKey,
      )
    ) {
      throw new Error('This credential is already active')
    }
    const pending = Object.values(ctx.state.pending).find(
      (d) => d.action === 'admit' && d.targetLookupId === lookupId,
    )
    if (pending && Date.now() <= pending.expiresAt) {
      return await this.voteOnDecision(pending.decisionId, 'approve')
    }
    const key = decisionTargetKey('admit', lookupId)
    const round = Math.max(ctx.state.targetRounds[key] ?? 0, pending ? pending.round + 1 : 0)
    const decisionId = decisionIdFor(ctx.state.epoch, 'admit', lookupId, round)
    if (this.localVotes.has(decisionId)) throw new Error('You already submitted a decision for this governance context')
    const createdAt = Math.max(Date.now(), ctx.state.updatedAt + 1)
    const expiresAt = createdAt + GOV_DECISION_TTL_MS
    const snapshotRoot = activeStateRoot(ctx.state)
    const snapshotN = ctx.state.members.length
    if (snapshotN < 1) throw new Error('No active moderators exist')
    const requiredApprovals = requiredApprovalsFor(snapshotN)
    const transitionDecision: import('./anonymousGovernanceProtocol').GovPendingDecision = {
      decisionId,
      epoch: ctx.state.epoch,
      action: 'admit',
      targetPubkey,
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
      activation: activationInput,
    }
    await this.publishVote(ctx, {
      action: 'admit',
      targetPubkey,
      targetLookupId: lookupId,
      choice: 'approve',
      snapshotRoot,
      snapshotLeaves: ctx.state.leaves,
      snapshotN,
      requiredApprovals,
      round,
      decisionId,
      createdAt,
      expiresAt,
      activation: activationInput,
      ...(requiredApprovals <= 1 ? { transitionDecision } : {}),
    })
    return { decisionId }
  }

  async proposeRemoval(targetInput: string): Promise<{ decisionId: string }> {
    const ctx = this.assertActiveContext()
    const targetPubkey = npubToHex(targetInput)
    if (targetPubkey === ctx.me) throw new Error('You cannot participate in the decision concerning your own removal')
    const lookupId = lookupIdForPubkey(targetPubkey)
    const member = ctx.state.members.find((m) => m.lookupId === lookupId)
    if (!member) throw new Error('This npub is not an active moderator')
    const pending = Object.values(ctx.state.pending).find(
      (d) => d.action === 'remove' && d.targetLookupId === lookupId,
    )
    if (pending && Date.now() <= pending.expiresAt) return await this.voteOnDecision(pending.decisionId, 'approve')
    const key = decisionTargetKey('remove', lookupId)
    const round = Math.max(ctx.state.targetRounds[key] ?? 0, pending ? pending.round + 1 : 0)
    const decisionId = decisionIdFor(ctx.state.epoch, 'remove', lookupId, round)
    if (this.localVotes.has(decisionId)) throw new Error('You already submitted a decision for this governance context')
    if (ctx.state.members.length <= 1) throw new Error('Not enough eligible moderators to remove the sole moderator')
    const snapshotLeaves = removalSnapshotLeaves(ctx.state.leaves, member.leafIndex)
    const snapshotRoot = groupRootForLeaves(snapshotLeaves)
    const snapshotN = ctx.state.members.length - 1
    const requiredApprovals = requiredApprovalsFor(snapshotN)
    const createdAt = Math.max(Date.now(), ctx.state.updatedAt + 1)
    const expiresAt = createdAt + GOV_DECISION_TTL_MS
    const transitionDecision: import('./anonymousGovernanceProtocol').GovPendingDecision = {
      decisionId,
      epoch: ctx.state.epoch,
      action: 'remove',
      targetPubkey,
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
      targetCommitment: member.commitment,
      targetEncPubKey: member.encPubKey,
      targetLeafIndex: member.leafIndex,
    }
    await this.publishVote(ctx, {
      action: 'remove',
      targetPubkey,
      targetLookupId: lookupId,
      choice: 'approve',
      snapshotRoot,
      snapshotLeaves,
      snapshotN,
      requiredApprovals,
      round,
      decisionId,
      createdAt,
      expiresAt,
      targetCommitment: member.commitment,
      ...(requiredApprovals <= 1 ? { transitionDecision } : {}),
    })
    return { decisionId }
  }

  async voteOnDecision(decisionId: string, choice: 'approve' | 'reject'): Promise<{ decisionId: string }> {
    const ctx = this.assertActiveContext()
    const decision = ctx.state.pending[decisionId]
    if (!decision) throw new Error('Governance decision is not open')
    if (choice !== 'approve' && choice !== 'reject') throw new Error('Invalid governance choice')
    if (this.localVotes.has(decisionId)) throw new Error('You already submitted a decision for this governance context')
    const now = Math.max(Date.now(), decision.createdAt + 1)
    if (now > decision.expiresAt) throw new Error('Governance decision has expired')
    if (decision.action === 'remove') {
      if (decision.targetPubkey === ctx.me) {
        throw new Error('You cannot participate in the decision concerning your own removal')
      }
      if (decision.targetLeafIndex === undefined) throw new Error('Removal decision target is missing')
    }
    const snapshotLeaves =
      decision.action === 'remove'
        ? removalSnapshotLeaves(ctx.state.leaves, decision.targetLeafIndex!)
        : ctx.state.leaves
    if (decision.action === 'admit' && decision.activation && decision.targetPubkey === ctx.me) {
      // An active moderator cannot be the candidate of an open admission in a valid state.
      throw new Error('You cannot participate in your own admission decision')
    }
    const transitionDecision: import('./anonymousGovernanceProtocol').GovPendingDecision = {
      ...decision,
      approvalCount: decision.approvalCount + (choice === 'approve' ? 1 : 0),
      rejectionCount: decision.rejectionCount + (choice === 'reject' ? 1 : 0),
    }
    await this.publishVote(ctx, {
      action: decision.action,
      targetPubkey: decision.targetPubkey,
      targetLookupId: decision.targetLookupId,
      choice,
      snapshotRoot: decision.snapshotRoot,
      snapshotLeaves,
      snapshotN: decision.snapshotN,
      requiredApprovals: decision.requiredApprovals,
      round: decision.round,
      decisionId,
      createdAt: now,
      expiresAt: decision.expiresAt,
      ...(decision.activation ? { activation: decision.activation } : {}),
      ...(decision.targetCommitment ? { targetCommitment: decision.targetCommitment } : {}),
      ...(choice === 'approve' && transitionDecision.approvalCount >= decision.requiredApprovals
        ? { transitionDecision }
        : {}),
    })
    return { decisionId }
  }

  approveDecision(decisionId: string): Promise<{ decisionId: string }> {
    return this.voteOnDecision(decisionId, 'approve')
  }

  rejectDecision(decisionId: string): Promise<{ decisionId: string }> {
    return this.voteOnDecision(decisionId, 'reject')
  }

  // -------------------------------------------------------------------------
  // Read APIs (privacy-preserving)
  // -------------------------------------------------------------------------

  pendingDecisionSummaries(): Array<ReturnType<typeof decisionSummaryForMember>> {
    if (!this.isModerator.value || !this.state.value) return []
    return Object.values(this.state.value.pending)
      .map(decisionSummaryForMember)
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  pendingDecision(decisionId: string): ReturnType<typeof decisionSummaryForMember> | null {
    if (!this.isModerator.value || !this.state.value) return null
    const decision = this.state.value.pending[decisionId]
    return decision ? decisionSummaryForMember(decision) : null
  }

  myVoteFor(decisionId: string): 'approve' | 'reject' | null {
    if (!this.isModerator.value) return null
    return this.localVotes.get(decisionId)?.choice ?? null
  }

  outcomes(): NonNullable<GovernancePublicStatus['recentOutcomes']> {
    if (!this.isModerator.value) return []
    return this.localOutcomes.value.map((o) => ({
      decisionId: o.decisionId,
      action: o.action,
      outcome: o.outcome,
      finalizedAt: o.finalizedAt,
      epoch: o.epoch,
    }))
  }

  status(): GovernancePublicStatus {
    const active = this.isModerator.value
    const state = this.state.value
    if (!active || !state) {
      return {
        isModerator: false,
        initialized: !!state,
        countingRule: 'strict-majority=floor(N/2)+1',
      }
    }
    const me = this.nostr.pubkey.value?.toLowerCase() ?? ''
    const lookupId = lookupIdForPubkey(me)
    const member = state.members.find((m) => m.lookupId === lookupId)
    return {
      isModerator: true,
      initialized: true,
      epoch: state.epoch,
      activeModeratorCount: state.members.length,
      pendingDecisions: this.pendingDecisionSummaries(),
      recentOutcomes: this.outcomes(),
      scopes: member?.scopes ?? [],
      countingRule: 'strict-majority=floor(N/2)+1',
    }
  }

  /** Explicitly refuse roster introspection; retained to make privacy contract testable. */
  roster(): never {
    throw new Error('The moderator roster is private and is not exposed by the anonymous governance service')
  }

  debugPublicState(): { epoch: number; activeMemberCount: number } | null {
    if (!this.isModerator.value || !this.state.value) return null
    return { epoch: this.state.value.epoch, activeMemberCount: this.state.value.members.length }
  }
}

export const anonymousGovernanceService = new AnonymousGovernanceService()
