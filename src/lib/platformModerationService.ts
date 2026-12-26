/**
 * Unified platform moderation service (event-sourced over existing Nostr relays).
 *
 * Authority model
 *  - One governance registry (kind 30095, shared with Dating) with scoped active
 *    moderators; roots are deployment authorities with all scopes.
 *  - Ordinary content/profile/store/product/post moderation is 1-of-N: any one
 *    active moderator with the matching scope can finalize an action (kind 1076).
 *  - Escrow/dispute decisions use a separate ceil(N/2) approval quorum over the
 *    currently eligible active moderators with the escrow/disputes scope.
 *  - Every privileged service/API call re-checks the current governance state;
 *    removals/suspensions/revocations take effect immediately. There is no server
 *    backend in this serverless Nostr app: verification and authorization are
 *    enforced by the shared protocol/reducer and every client/API mutation.
 */
import { computed, ref, watch } from 'vue'
import type { Event as NostrEvent } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag, nowSec, verifySignedEvent } from './protocol'
import { pushNotification } from './notifications'
import { TIMINGS } from './timings'
import { describeError } from './ui'
import {
  ALL_MODERATOR_SCOPES,
  DATING_MARKERS,
  DATING_REPORT_CATEGORY_LABELS,
  DATING_REPORT_STATUS_LABELS,
  buildDatingBlobChunkTemplate,
  buildDatingGovernanceTemplate,
  buildDatingModerationActionTemplate,
  buildDatingSealedTemplate,
  isModerationActionCategory,
  normalizeAppealPayload,
  normalizeModerationActionPayload,
  normalizeModerationNotePayload,
  normalizeReportPayload,
  normalizeSealedEnvelope,
  parseDatingBlobChunkEvent,
  parseDatingGovernanceEvent,
  parseDatingModerationActionEvent,
  parseDatingSealedEvent,
  requirePubkey,
  type DatingAppealPayload,
  type DatingEvidenceFile,
  type DatingModerationActionPayload,
  type DatingModerationActionRecord,
  type DatingModerationNotePayload,
  type DatingReportPayload,
  type DatingSealedEnvelope,
  type ModeratorScope,
  type ModerationTargetType,
  type ProductModerationEdits,
  type DatingGovernancePayload,
} from './datingProtocol'
import {
  activeAppointedModerators,
  activeStoreBanFor,
  activeStoreBansForPubkey,
  addModeratorToGovernance,
  applyModerationAction,
  contentModerationFor,
  createDatingModerationState,
  enforcementForPubkey,
  evaluateDisputeQuorum,
  isModeratorAt,
  isModeratorForAnyScopeAt,
  isModeratorForScopeAt,
  moderationRecipientsForScopes,
  pickLatestGovernance,
  platformProfileEnforcementForPubkey,
  registerReport,
  removeModeratorFromGovernance,
  restoreModeratorInGovernance,
  storeBanIsActive,
  suspendModeratorInGovernance,
  validateGovernanceRecord,
  type ContentModerationTarget,
  type DatingEnforcementState,
  type DatingGovernanceEventRecord,
  type DatingGovernanceSnapshot,
  type DatingModerationState,
  type DisputeQuorumEvaluation,
  type StorePublishBanState,
} from './datingGovernance'
import {
  decryptDatingBlob,
  encryptDatingBlob,
  encryptDatingJson,
  decryptDatingJson,
  generateDatingKey,
  newDatingId,
  type EncryptedBlobRef,
} from './datingCrypto'
import { prepareDatingEvidenceImage } from './datingMedia'
import {
  PLATFORM_REPORT_CATEGORIES,
  PLATFORM_REPORT_CATEGORY_LABELS,
  PLATFORM_REPORT_LIMITS,
  isPlatformReportCategory,
  isPlatformReportTargetType,
  newPlatformReportId,
  normalizePlatformReportPayload,
  parsePlatformProductTargetId,
  platformProductTargetId,
  type PlatformReportCategory,
  type PlatformReportPayload,
  type PlatformReportTargetType,
} from './platformModerationProtocol'
import { parseMarketReportEvent, REPORT_CATEGORY_LABELS, type MarketReportRecord } from './reportProtocol'
import { isGovernanceRevokedAt } from './governanceGate'

const ROOTS_STORAGE_KEY = 'nw.v1.dating.governanceRoots'
const LOCAL_REPORTS_PREFIX = 'nw.v1.moderation.reports.'
/** Default first moderator / governance root: npub1vllnekxk2gqhmahcspn90n95a2plr3ldc2t8jk9r23vlj550lzzqfycvmr. */
const DEFAULT_PLATFORM_GOVERNANCE_ROOTS = ['67ff3cd8d652017df6f8806657ccb4ea83f1c7edc2967958a35459f9528ff884']
const HEX64_RE = /^[0-9a-f]{64}$/
const STORE_ADDRESS_RE = /^30070:[0-9a-f]{64}:[A-Za-z0-9_-]{3,64}$/

function parseRootList(raw: unknown): string[] {
  let list: unknown[] = []
  if (Array.isArray(raw)) list = raw
  else if (typeof raw === 'string') list = raw.split(/[\s,]+/)
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const pk = item.trim().toLowerCase()
    if (HEX64_RE.test(pk) && !out.includes(pk)) out.push(pk)
  }
  return out
}

function loadConfiguredRoots(): string[] {
  try {
    const stored = localStorage.getItem(ROOTS_STORAGE_KEY)
    if (stored !== null) {
      const parsed = JSON.parse(stored)
      if (Array.isArray(parsed)) return parseRootList(parsed)
      const list = parseRootList(parsed)
      if (list.length) return list
    }
  } catch {
    /* ignore */
  }
  const envRaw = (import.meta.env.VITE_DATING_GOVERNANCE_PUBKEYS as string | undefined) ?? ''
  const envList = parseRootList(envRaw)
  if (envList.length) return envList
  try {
    const params = new URLSearchParams(location.search)
    const q = parseRootList(params.get('datingGovernanceRoots') ?? params.get('datingGovernanceRoot'))
    if (q.length) return q
  } catch {
    /* ignore */
  }
  return [...DEFAULT_PLATFORM_GOVERNANCE_ROOTS]
}

function saveConfiguredRoots(roots: string[]): void {
  try {
    localStorage.setItem(ROOTS_STORAGE_KEY, JSON.stringify(roots))
  } catch {
    /* ignore */
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('nw:governance-roots-changed', { detail: roots }))
    } catch {
      /* ignore */
    }
  }
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function cleanMultiline(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max) : ''
}

export function platformReportScopes(targetType: PlatformReportTargetType | ModerationTargetType): ModeratorScope[] {
  switch (targetType) {
    case 'post':
      return ['posts']
    case 'product':
      return ['products']
    case 'store':
      return ['stores']
    case 'profile':
      return ['profiles']
    case 'dating':
      return ['dating']
    case 'store-publish':
      return ['products', 'stores']
    case 'dispute':
      return ['disputes']
    case 'escrow':
      return ['escrow']
    default:
      return ['posts', 'products', 'stores', 'profiles', 'dating']
  }
}

export interface PlatformReportSummaryLocal {
  reportId: string
  targetType: PlatformReportTargetType
  targetId: string
  category: PlatformReportCategory
  createdAt: number
}

export interface PlatformReportCaseAction {
  eventId: string
  action: string
  actorPubkey: string
  createdAt: number
  reason: string
  policy: string
  targetType?: ModerationTargetType
  targetId?: string
  previousState?: string
  resultingState?: string
  expiresAt?: number
  decision?: string
  reportId?: string
  assignedModeratorPubkey?: string
  edits?: ProductModerationEdits
}

export interface PlatformReportCase {
  reportId: string
  eventId: string
  source: 'platform-sealed' | 'dating-sealed' | 'legacy-public'
  createdAt: number
  reporterPubkey: string
  reporterNpub: string
  targetType: PlatformReportTargetType | 'dating'
  targetId: string
  targetPubkey: string | null
  storeAddress?: string
  productId?: string
  category: string
  categoryLabel: string
  description: string
  context?: string
  selectedMessages: Array<{ id: string; fromPubkey: string; text: string; createdAt: number }>
  files: DatingEvidenceFile[]
  evidenceRetentionUntil: number
  evidenceExpired: boolean
  status: string
  statusLabel: string
  assignedModeratorPubkey: string | null
  actions: PlatformReportCaseAction[]
  notes: Array<DatingModerationNotePayload & { eventId: string }>
  contentState: ContentModerationTarget | null
  targetProfileEnforcement: DatingEnforcementState | null
  possibleCoordinatedReporting: boolean
  reportCount24h: number
  legacyPublic: boolean
}

export interface ModerationActionInput {
  action: DatingModerationActionPayload['action']
  reportId?: string
  targetType?: ModerationTargetType
  targetId?: string
  targetPubkey?: string
  assignedModeratorPubkey?: string
  storeAddress?: string
  productId?: string
  category?: PlatformReportCategory | import('./datingProtocol').DatingReportCategory
  reason?: string
  policy?: string
  durationHours?: number
  expiresAt?: number
  decision?: DatingModerationActionPayload['decision']
  edits?: ProductModerationEdits
  conflictPubkeys?: string[]
  roleChange?: DatingModerationActionPayload['roleChange']
  moderatorScopes?: ModeratorScope[]
  suspendedUntil?: number | null
}

export interface EvidenceAccessAuditRecord {
  reportId: string
  fileId: string
  moderatorPubkey: string
  accessedAt: number
}

export interface PlatformAuditEntry {
  eventId: string
  kind: 'moderation-action' | 'governance-update' | 'quorum-finalized' | 'evidence-access'
  action: string
  actorPubkey: string
  createdAt: number
  targetType?: string
  targetId?: string
  targetPubkey?: string
  reason?: string
  policy?: string
  scope?: string
  previousState?: string
  resultingState?: string
  expiresAt?: number
  reportId?: string
  appealId?: string
  decision?: string
  roleChange?: string
  moderatorScopes?: ModeratorScope[]
  eligibleModerators?: string[]
  requiredApprovals?: number
  validApprovals?: string[]
  sequence?: number
  details?: Record<string, unknown>
}

export class PlatformModerationService {
  readonly loading = ref(true)
  readonly ready = ref(false)
  readonly clock = ref(Date.now())
  readonly governance = ref<DatingGovernanceSnapshot | null>(null)
  readonly trustedRoots = ref<string[]>(loadConfiguredRoots())
  readonly moderationState = ref<DatingModerationState>(createDatingModerationState())
  readonly moderationRevision = ref(0)
  readonly cases = ref<PlatformReportCase[]>([])
  readonly evidenceAccessLog = ref<EvidenceAccessAuditRecord[]>([])

  readonly isModerator = computed(() => {
    void this.clock.value
    void this.moderationRevision.value
    const me = this.nostr.pubkey.value
    return !!me && isModeratorAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, Date.now())
  })

  private readonly nostr: NostrService
  private started = false
  private hashtag = ''
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private clockTimer: ReturnType<typeof setInterval> | null = null
  private rootsListener: ((ev: Event) => void) | null = null
  private seenEvents = new Set<string>()
  private governanceEvents = new Map<string, DatingGovernanceEventRecord>()
  private actionEvents = new Map<string, DatingModerationActionRecord>()
  private sealedEvents = new Map<string, { entity: 'report' | 'appeal' | 'note'; eventId: string; createdAt: number; authorPubkey: string; envelope: DatingSealedEnvelope }>()
  private reportPayloadCache = new Map<string, PlatformReportPayload | DatingReportPayload>()
  private appealPayloadCache = new Map<string, DatingAppealPayload>()
  private notePayloadCache = new Map<string, DatingModerationNotePayload>()
  private legacyReports = new Map<string, MarketReportRecord>()
  private localReports = new Map<string, PlatformReportSummaryLocal>()
  private lastActionNotify = new Set<string>()

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.hashtag = this.nostr.hashtag.value
    this.trustedRoots.value = loadConfiguredRoots()
    this.loadLocalReports()
    this.resubscribe()
    this.clockTimer = setInterval(() => {
      this.clock.value = Date.now()
    }, 1000)
    this.stopWatch = watch(
      () => `${this.nostr.hashtag.value}|${this.nostr.relays.value.join(',')}`,
      () => {
        this.hashtag = this.nostr.hashtag.value
        this.resubscribe()
      },
    )
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.loadLocalReports()
        this.resubscribe()
      },
    )
    if (typeof window !== 'undefined') {
      this.rootsListener = (ev: Event) => {
        const detail = (ev as CustomEvent).detail
        if (detail !== undefined) this.applyRoots(parseRootList(detail))
        else this.applyRoots(loadConfiguredRoots())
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
    this.stopIdentityWatch?.()
    if (this.clockTimer) clearInterval(this.clockTimer)
    this.clockTimer = null
    if (this.rootsListener && typeof window !== 'undefined') {
      window.removeEventListener('nw:governance-roots-changed', this.rootsListener)
      this.rootsListener = null
    }
  }

  refresh(): void {
    this.resubscribe()
  }

  configureGovernanceRoots(roots: string[]): string[] {
    const raw = Array.isArray(roots) ? roots : [roots]
    const normalized = parseRootList(raw)
    if (raw.length > 0 && !normalized.length) throw new Error('Add at least one valid governance root public key')
    this.applyRoots(normalized)
    saveConfiguredRoots(normalized)
    return normalized
  }

  private applyRoots(normalized: string[]): void {
    this.trustedRoots.value = normalized
    const latest = pickLatestGovernance([...this.governanceEvents.values()], normalized)
    this.governance.value = latest
    this.rebuildModerationState()
    if (latest) void this.refreshModerationData().catch(() => undefined)
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.seenEvents.clear()
    this.governanceEvents.clear()
    this.actionEvents.clear()
    this.sealedEvents.clear()
    this.legacyReports.clear()
    this.reportPayloadCache.clear()
    this.appealPayloadCache.clear()
    this.notePayloadCache.clear()
    this.governance.value = null
    this.moderationState.value = createDatingModerationState()
    this.cases.value = []
    this.moderationRevision.value++
    this.loading.value = true
    this.ready.value = false
    if (!this.started) return
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    const hashtag = (this.hashtag = this.nostr.hashtag.value)
    const filters: Parameters<NostrService['subscribe']>[0] = [
      { kinds: [KINDS.DATING_GOVERNANCE, KINDS.DATING_MODERATION_ACTION, KINDS.DATING_REPORT, KINDS.DATING_MODERATION_NOTE, KINDS.DATING_APPEAL], '#t': [hashtag] },
      { kinds: [KINDS.REPORT], '#t': [hashtag] },
    ]
    this.unsub = this.nostr.subscribe(filters, {
      onevent: (event) => {
        void this.onNostrEvent(event)
      },
      oneose: () => {
        this.loading.value = false
        this.ready.value = true
        this.rebuildModerationState()
        void this.refreshModerationData().catch(() => undefined)
      },
      onclose: (reasons) => {
        this.loading.value = false
        if (reasons.length) this.nostr.log('warn', 'moderation', `Moderation subscription closed on ${reasons.length} relay(s)`)
      },
    })
  }

  refreshRootsFromStorage(): string[] {
    const roots = loadConfiguredRoots()
    this.applyRoots(roots)
    return roots
  }

  // ---------------------------------------------------------------------------
  // Indexing
  // ---------------------------------------------------------------------------

  private async onNostrEvent(event: NostrEvent): Promise<void> {
    if (!this.started || this.seenEvents.has(event.id)) return
    if (!hasHashtag(event, this.hashtag)) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    this.seenEvents.add(event.id)
    if (this.seenEvents.size > 3000) {
      const first = this.seenEvents.values().next().value
      if (first !== undefined) this.seenEvents.delete(first)
    }
    try {
      if (event.kind === KINDS.DATING_GOVERNANCE) this.indexGovernanceEvent(event)
      else if (event.kind === KINDS.DATING_MODERATION_ACTION) this.indexActionEvent(event)
      else if (event.kind === KINDS.DATING_REPORT || event.kind === KINDS.DATING_MODERATION_NOTE || event.kind === KINDS.DATING_APPEAL) {
        this.indexSealedEvent(event)
      } else if (event.kind === KINDS.REPORT) {
        const report = parseMarketReportEvent(event)
        if (!this.legacyReports.has(report.id)) {
          this.legacyReports.set(report.id, report)
          this.rebuildModerationState()
        }
      }
    } catch (err) {
      this.nostr.log('warn', 'moderation', `Ignored malformed moderation event: ${describeError(err)}`)
    }
  }

  private indexGovernanceEvent(event: NostrEvent): void {
    const parsed = parseDatingGovernanceEvent(event)
    const record: DatingGovernanceEventRecord = {
      eventId: parsed.id,
      signerPubkey: parsed.pubkey,
      eventCreatedAtSec: parsed.createdAtSec,
      payload: parsed.payload,
    }
    this.governanceEvents.set(record.eventId, record)
    const latest = pickLatestGovernance([...this.governanceEvents.values()], this.trustedRoots.value)
    if (latest?.eventId === this.governance.value?.eventId) return
    this.governance.value = latest
    this.rebuildModerationState()
    void this.refreshModerationData().catch(() => undefined)
    if (latest && latest.payload.bootstrap) {
      const winner = latest.payload.moderators.find((m) => m.addedAt === latest.payload.updatedAt || m.addedAt <= latest.eventCreatedAtSec * 1000)?.pubkey
      if (winner && winner === this.nostr.pubkey.value?.toLowerCase()) {
        pushNotification({
          id: `moderation-bootstrap:${latest.eventId}`,
          kind: 'moderation',
          title: 'First moderator appointed',
          body: 'Initial setup is complete. Moderation is now governed by the active moderator set.',
          href: '#/moderation',
        })
      }
    }
  }

  private indexActionEvent(event: NostrEvent): void {
    const record = parseDatingModerationActionEvent(event)
    this.actionEvents.set(record.eventId, record)
    this.rebuildModerationState()
    this.notifyActionIfRelevant(record)
    void this.refreshModerationData().catch(() => undefined)
  }

  private indexSealedEvent(event: NostrEvent): void {
    const parsed = parseDatingSealedEvent(event)
    this.sealedEvents.set(parsed.eventId, {
      entity: parsed.entity,
      eventId: parsed.eventId,
      createdAt: event.created_at * 1000,
      authorPubkey: parsed.authorPubkey,
      envelope: parsed.envelope,
    })
    this.rebuildModerationState()
    void this.refreshModerationData().catch(() => undefined)
  }

  private rebuildModerationState(): void {
    const governance = this.governance.value?.payload ?? null
    const state = createDatingModerationState()
    for (const summary of this.localReports.values()) {
      registerReport(state, {
        reportId: summary.reportId,
        createdAt: summary.createdAt,
        targetPubkey: summary.targetType === 'profile' ? summary.targetId : null,
      })
    }
    for (const entry of this.sealedEvents.values()) {
      if (entry.entity === 'report') {
        const payload = this.reportPayloadCache.get(entry.envelope.id)
        registerReport(state, {
          reportId: entry.envelope.id,
          createdAt: entry.createdAt,
          targetPubkey:
            payload && payload.type === 'platform-report'
              ? payload.targetPubkey ?? (payload.targetType === 'profile' ? payload.targetId : null)
              : payload?.type === 'dating-report'
                ? payload.targetPubkey
                : null,
        })
      }
    }
    const actions = [...this.actionEvents.values()].sort(
      (a, b) => a.payload.createdAt - b.payload.createdAt || a.eventId.localeCompare(b.eventId),
    )
    for (const action of actions) {
      const result = applyModerationAction(state, action, governance, this.trustedRoots.value)
      if (!result.applied) {
        this.nostr.log('warn', 'moderation', `Ignored unauthorized/invalid moderation action ${action.eventId.slice(0, 10)}…: ${result.error}`)
      }
    }
    this.moderationState.value = state
    this.moderationRevision.value++
    this.rebuildCases()
  }

  private rebuildCases(): void {
    const now = Date.now()
    const list: PlatformReportCase[] = []
    for (const entry of this.sealedEvents.values()) {
      if (entry.entity !== 'report') continue
      const reportId = entry.envelope.id
      const payload = this.reportPayloadCache.get(reportId)
      if (!payload) continue
      const stateReport = this.moderationState.value.reports[reportId]
      if (payload.type === 'platform-report') {
        const actions = this.caseActions(reportId, payload.targetType, payload.targetId)
        const statusInfo = this.derivedReportStatus(stateReport?.status ?? null, payload.targetType, payload.targetId, actions)
        list.push({
          reportId,
          eventId: entry.eventId,
          source: 'platform-sealed',
          createdAt: payload.createdAt,
          reporterPubkey: payload.reporterPubkey,
          reporterNpub: this.npubSafe(payload.reporterPubkey),
          targetType: payload.targetType,
          targetId: payload.targetId,
          targetPubkey: payload.targetPubkey ?? (payload.targetType === 'profile' ? payload.targetId : null),
          ...(payload.storeAddress ? { storeAddress: payload.storeAddress } : {}),
          ...(payload.productId ? { productId: payload.productId } : {}),
          category: payload.category,
          categoryLabel: PLATFORM_REPORT_CATEGORY_LABELS[payload.category],
          description: payload.description,
          ...(payload.context ? { context: payload.context } : {}),
          selectedMessages: [],
          files: payload.files,
          evidenceRetentionUntil: payload.evidenceRetentionUntil,
          evidenceExpired: now > payload.evidenceRetentionUntil,
          status: statusInfo.status,
          statusLabel: statusInfo.statusLabel,
          assignedModeratorPubkey: stateReport?.assignedModeratorPubkey ?? null,
          actions,
          notes: this.notesForReport(reportId),
          contentState:
            payload.targetType === 'post' || payload.targetType === 'product' || payload.targetType === 'store'
              ? contentModerationFor(this.moderationState.value, payload.targetType, payload.targetId)
              : null,
          targetProfileEnforcement: payload.targetPubkey
            ? platformProfileEnforcementForPubkey(this.moderationState.value, payload.targetPubkey, now)
            : null,
          possibleCoordinatedReporting: 0 >= 3,
          reportCount24h: 0,
          legacyPublic: false,
        })
      } else if (payload.type === 'dating-report') {
        const actions = this.caseActions(reportId, 'dating', payload.targetPubkey)
        const statusInfo = this.derivedReportStatus(stateReport?.status ?? null, 'dating', payload.targetPubkey, actions)
        list.push({
          reportId,
          eventId: entry.eventId,
          source: 'dating-sealed',
          createdAt: payload.createdAt,
          reporterPubkey: payload.reporterPubkey,
          reporterNpub: this.npubSafe(payload.reporterPubkey),
          targetType: 'dating',
          targetId: payload.targetPubkey,
          targetPubkey: payload.targetPubkey,
          category: payload.category,
          categoryLabel: DATING_REPORT_CATEGORY_LABELS[payload.category],
          description: payload.description,
          ...(payload.context ? { context: payload.context } : {}),
          selectedMessages: payload.selectedMessages.map((m) => ({ id: m.id, fromPubkey: m.fromPubkey, text: m.text, createdAt: m.createdAt })),
          files: payload.files,
          evidenceRetentionUntil: payload.evidenceRetentionUntil,
          evidenceExpired: now > payload.evidenceRetentionUntil,
          status: statusInfo.status,
          statusLabel: statusInfo.statusLabel,
          assignedModeratorPubkey: stateReport?.assignedModeratorPubkey ?? null,
          actions,
          notes: this.notesForReport(reportId),
          contentState: null,
          targetProfileEnforcement: enforcementForPubkey(this.moderationState.value, payload.targetPubkey, now),
          possibleCoordinatedReporting: false,
          reportCount24h: 0,
          legacyPublic: false,
        })
      }
    }
    // Legacy public NIP-56 marketplace reports (kind 1984) remain supported and are visible
    // to moderators in the unified dashboard; they are public by protocol (legacy behavior).
    const legacyByTarget = new Map<string, MarketReportRecord[]>()
    for (const report of this.legacyReports.values()) {
      const targetType = report.productId ? 'product' : 'store'
      const targetId = report.productId ? platformProductTargetId(report.storeAddress, report.productId) : report.storeAddress
      const key = `${targetType}:${targetId}`
      const arr = legacyByTarget.get(key) ?? []
      arr.push(report)
      legacyByTarget.set(key, arr)
    }
    for (const [key, reports] of legacyByTarget) {
      const first = reports[0]
      const targetType = first.productId ? 'product' : 'store'
      const targetId = first.productId ? platformProductTargetId(first.storeAddress, first.productId) : first.storeAddress
      const actions = this.caseActions(undefined, targetType, targetId)
      const recentCount = reports.filter((r) => Math.abs(now - r.ts) < 86_400_000).length
      const contentState = contentModerationFor(this.moderationState.value, targetType, targetId)
      const publicStatus = contentState
        ? contentState.status === 'rejected' || contentState.status === 'removed' || contentState.status === 'restricted'
          ? 'resolved_profile_removed'
          : 'resolved_no_violation'
        : this.moderationState.value.actions.some(
            (a) => a.payload.reportId === first.id && (a.payload.action === 'dismiss' || a.payload.action === 'approve'),
          )
          ? 'resolved_no_violation'
          : this.moderationState.value.actions.some((a) => a.payload.reportId === first.id && (a.payload.action === 'reject' || a.payload.action === 'remove'))
            ? 'resolved_profile_removed'
            : 'pending'
      list.push({
        reportId: first.id,
        eventId: first.id,
        source: 'legacy-public',
        createdAt: first.ts,
        reporterPubkey: first.reporterPubkey,
        reporterNpub: this.npubSafe(first.reporterPubkey),
        targetType,
        targetId,
        targetPubkey: first.storePubkey,
        ...(first.productId ? { storeAddress: first.storeAddress, productId: first.productId } : { storeAddress: first.storeAddress }),
        category: first.category,
        categoryLabel: REPORT_CATEGORY_LABELS[first.category],
        description: first.note || `Community report on ${key}`,
        selectedMessages: [],
        files: [],
        evidenceRetentionUntil: first.ts + 180 * 86_400_000,
        evidenceExpired: false,
        status: publicStatus,
        statusLabel:
          publicStatus === 'resolved_profile_removed'
            ? 'Resolved — content rejected/removed'
            : publicStatus === 'resolved_no_violation'
              ? 'Resolved — no violation'
              : 'Pending',
        assignedModeratorPubkey: null,
        actions,
        notes: [],
        contentState,
        targetProfileEnforcement: platformProfileEnforcementForPubkey(this.moderationState.value, first.storePubkey, now),
        possibleCoordinatedReporting: recentCount >= 3,
        reportCount24h: recentCount,
        legacyPublic: true,
      })
    }
    this.cases.value = list.sort((a, b) => b.createdAt - a.createdAt || a.reportId.localeCompare(b.reportId))
  }

  private derivedReportStatus(
    legacyStateStatus: string | null,
    targetType: string,
    targetId: string,
    actions: PlatformReportCaseAction[],
  ): { status: string; statusLabel: string } {
    if (legacyStateStatus === 'resolved_no_violation') return { status: legacyStateStatus, statusLabel: 'Resolved — no violation' }
    if (legacyStateStatus === 'resolved_profile_removed' || legacyStateStatus === 'resolved_temporary_suspension' || legacyStateStatus === 'resolved_warning_issued') {
      return { status: legacyStateStatus, statusLabel: legacyStateStatus.replace(/^resolved_/, 'Resolved — ').replace(/_/g, ' ') }
    }
    if (legacyStateStatus === 'under_review' || legacyStateStatus === 'additional_info_requested') {
      return { status: legacyStateStatus, statusLabel: legacyStateStatus.replace(/_/g, ' ') }
    }
    if (targetType === 'post' || targetType === 'product' || targetType === 'store') {
      const content = contentModerationFor(this.moderationState.value, targetType, targetId)
      if (content) {
        if (content.hidden) return { status: 'resolved_profile_removed', statusLabel: 'Resolved — content rejected/removed' }
        return { status: 'resolved_no_violation', statusLabel: 'Resolved — content allowed' }
      }
    }
    const last = actions[actions.length - 1]
    if (last) {
      if (['dismiss', 'approve', 'restore', 'store-unban'].includes(last.action)) {
        return { status: 'resolved_no_violation', statusLabel: 'Resolved — no violation' }
      }
      if (['reject', 'remove', 'store-ban'].includes(last.action)) {
        return { status: 'resolved_profile_removed', statusLabel: 'Resolved — content rejected/removed' }
      }
      if (last.action === 'warning') return { status: 'resolved_warning_issued', statusLabel: 'Resolved — warning issued' }
      if (last.action === 'suspend') return { status: 'resolved_temporary_suspension', statusLabel: 'Resolved — temporary suspension' }
      if (last.action === 'assign' || last.action === 'reopen' || last.action === 'request-info') {
        return { status: 'under_review', statusLabel: 'Under review' }
      }
    }
    return { status: 'pending', statusLabel: 'Pending' }
  }

  private caseActions(reportId: string | undefined, targetType: string, targetId: string): PlatformReportCaseAction[] {
    const key = `${targetType}:${targetId}`
    const content = this.moderationState.value.content[key]
    const seen = new Set<string>()
    const out: PlatformReportCaseAction[] = []
    const push = (a: DatingModerationActionRecord) => {
      if (seen.has(a.eventId)) return
      // include actions linked to report OR actions directly targeting the content/profile
      const matchesReport = reportId && a.payload.reportId === reportId
      const matchesTarget =
        a.payload.targetType === targetType &&
        a.payload.targetId === targetId
      const matchesProfile =
        targetType === 'dating' &&
        a.payload.targetPubkey === targetId &&
        (!a.payload.targetType || a.payload.targetType === 'dating')
      if (!matchesReport && !matchesTarget && !matchesProfile) return
      seen.add(a.eventId)
      out.push({
        eventId: a.eventId,
        action: a.payload.action,
        actorPubkey: a.payload.actorPubkey,
        createdAt: a.payload.createdAt,
        reason: a.payload.reason,
        policy: a.payload.policy,
        ...(a.payload.targetType ? { targetType: a.payload.targetType } : {}),
        ...(a.payload.targetId ? { targetId: a.payload.targetId } : {}),
        ...(a.payload.previousState ? { previousState: a.payload.previousState } : {}),
        ...(a.payload.resultingState ? { resultingState: a.payload.resultingState } : {}),
        ...(a.payload.expiresAt !== undefined ? { expiresAt: a.payload.expiresAt } : {}),
        ...(a.payload.decision ? { decision: String(a.payload.decision) } : {}),
        ...(a.payload.reportId ? { reportId: a.payload.reportId } : {}),
        ...(a.payload.assignedModeratorPubkey ? { assignedModeratorPubkey: a.payload.assignedModeratorPubkey } : {}),
        ...(a.payload.edits ? { edits: { ...a.payload.edits } } : {}),
      })
    }
    for (const a of this.moderationState.value.actions) push(a)
    if (content) for (const a of content.actions) push(a)
    return out.sort((a, b) => a.createdAt - b.createdAt || a.eventId.localeCompare(b.eventId))
  }

  private notesForReport(reportId: string): Array<DatingModerationNotePayload & { eventId: string }> {
    return [...this.notePayloadCache.values()]
      .filter((n) => n.reportId === reportId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((n) => ({ ...n, eventId: [...this.sealedEvents.values()].find((e) => e.envelope.id === n.noteId)?.eventId ?? '' }))
  }

  private npubSafe(pubkey: string): string {
    try {
      // Lazy require avoids adding a runtime dependency for non-UI consumers.
      return pubkey.length === 64 ? pubkey : shortPubkey(pubkey)
    } catch {
      return shortPubkey(pubkey)
    }
  }

  // ---------------------------------------------------------------------------
  // Sealed envelopes / reports / notes / evidence
  // ---------------------------------------------------------------------------

  private isReportRecipientScope(pubkey: string, payload: PlatformReportPayload | DatingReportPayload, at = Date.now()): boolean {
    if (payload.type === 'dating-report') {
      return isModeratorForAnyScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, pubkey, ['dating'], at)
    }
    return isModeratorForAnyScopeAt(
      this.governance.value?.payload ?? null,
      this.trustedRoots.value,
      pubkey,
      platformReportScopes(payload.targetType),
      at,
    )
  }

  private async openSealedEnvelope(envelope: DatingSealedEnvelope, scopeScopes?: ModeratorScope[]): Promise<{ keyB64: string; payload: unknown }> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const allowed = scopeScopes ?? ALL_MODERATOR_SCOPES
    if (!isModeratorForAnyScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, allowed, Date.now())) {
      throw new Error('Only active moderators can decrypt moderation envelopes')
    }
    const recipient = envelope.recipients.find((r) => r.pubkey === me)
    if (!recipient) throw new Error('This moderation envelope was not encrypted for your current moderator key')
    const keyB64 = this.nostr.decryptDm44(envelope.authorPubkey, recipient.sealedKey)
    const aad = `dating-sealed|${envelope.entity}|${envelope.id}|${envelope.authorPubkey}`
    const payload = await decryptDatingJson(keyB64, { iv: envelope.iv, ct: envelope.ct }, aad)
    return { keyB64, payload }
  }

  private async sealEnvelope(
    entity: 'report' | 'appeal' | 'note',
    id: string,
    authorPubkey: string,
    payload: unknown,
    recipients: string[],
    createdAt: number,
  ): Promise<DatingSealedEnvelope> {
    if (!recipients.length) throw new Error('No active moderator is configured to receive this report yet')
    const { keyB64 } = await generateDatingKey()
    const box = await encryptDatingJson(keyB64, payload, `dating-sealed|${entity}|${id}|${authorPubkey}`)
    const sealedRecipients = recipients.map((pubkey) => ({
      pubkey,
      sealedKey: this.nostr.encryptDm44(pubkey, keyB64),
    }))
    return normalizeSealedEnvelope({
      v: 1,
      type: 'dating-sealed',
      entity,
      id,
      authorPubkey,
      createdAt,
      recipients: sealedRecipients,
      iv: box.iv,
      ct: box.ct,
    })
  }

  private async refreshModerationData(): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    if (!isModeratorAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, Date.now())) {
      this.reportPayloadCache.clear()
      this.appealPayloadCache.clear()
      this.notePayloadCache.clear()
      this.rebuildModerationState()
      return
    }
    let changed = false
    for (const entry of this.sealedEvents.values()) {
      if (entry.entity === 'note') {
        if (this.notePayloadCache.has(entry.envelope.id)) continue
        if (!entry.envelope.recipients.some((r) => r.pubkey === me)) continue
        try {
          const { payload } = await this.openSealedEnvelope(entry.envelope)
          const note = normalizeModerationNotePayload(payload)
          if (note.noteId !== entry.envelope.id || note.moderatorPubkey !== entry.authorPubkey) continue
          this.notePayloadCache.set(note.noteId, note)
          changed = true
        } catch {
          /* not decryptable */
        }
        continue
      }
      if (entry.entity === 'appeal') {
        if (this.appealPayloadCache.has(entry.envelope.id)) continue
        if (!entry.envelope.recipients.some((r) => r.pubkey === me)) continue
        try {
          const { payload } = await this.openSealedEnvelope(entry.envelope)
          const appeal = normalizeAppealPayload(payload)
          if (appeal.appealId !== entry.envelope.id || appeal.appellantPubkey !== entry.authorPubkey) continue
          this.appealPayloadCache.set(appeal.appealId, appeal)
          changed = true
        } catch {
          /* not decryptable */
        }
        continue
      }
      if (entry.entity === 'report') {
        if (this.reportPayloadCache.has(entry.envelope.id)) continue
        if (!entry.envelope.recipients.some((r) => r.pubkey === me)) continue
        try {
          const { payload } = await this.openSealedEnvelope(entry.envelope)
          const rec = payload as { type?: unknown }
          if (rec?.type === 'platform-report') {
            const report = normalizePlatformReportPayload(payload)
            if (report.reportId !== entry.envelope.id || report.reporterPubkey !== entry.authorPubkey) continue
            if (!this.isReportRecipientScope(me, report)) continue
            this.reportPayloadCache.set(entry.envelope.id, report)
            changed = true
          } else if (rec?.type === 'dating-report') {
            const report = normalizeReportPayload(payload)
            if (report.reportId !== entry.envelope.id || report.reporterPubkey !== entry.authorPubkey) continue
            if (!this.isReportRecipientScope(me, report)) continue
            this.reportPayloadCache.set(entry.envelope.id, report)
            changed = true
          }
        } catch {
          /* not decryptable / not our scope */
        }
      }
    }
    if (changed) this.rebuildModerationState()
  }

  private async publishEncryptedEvidence(
    keyB64: string,
    value: unknown,
    mime: string,
    expiresAt: number,
    createdAt: number,
  ): Promise<EncryptedBlobRef> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const blobId = newDatingId('pev')
    const aad = `dating-blob|evidence|${blobId}|${me}`
    const encrypted = await encryptDatingBlob(keyB64, value, aad)
    const chunkIds: string[] = []
    const baseSec = Math.floor(createdAt / 1000)
    for (let i = 0; i < encrypted.parts.length; i++) {
      const template = buildDatingBlobChunkTemplate(
        { v: 1, type: 'dating-blob-chunk', blobId, index: i, total: encrypted.parts.length, part: encrypted.parts[i] },
        { hashtag: this.hashtag, kind: 'evidence', createdAt: baseSec, expiresAt },
      )
      const event = this.nostr.sign(template)
      this.seenEvents.add(event.id)
      const { ok } = await this.nostr.publishSigned(event, `moderation evidence chunk ${i + 1}/${encrypted.parts.length}`)
      if (ok === 0) throw new Error('No relay accepted the moderation evidence')
      chunkIds.push(event.id)
    }
    return {
      v: 1,
      blobId,
      ownerPubkey: me,
      chunkIds,
      chunkCount: chunkIds.length,
      mime,
      ciphertextSize: encrypted.ciphertextSize,
      sha256: encrypted.sha256,
      iv: encrypted.iv,
    }
  }

  private async decryptEvidenceBlob(keyB64: string, ref: EncryptedBlobRef): Promise<any> {
    if (!ref.chunkIds.length) throw new Error('Encrypted evidence has no chunks')
    const events = await this.nostr.fetchEvents({ ids: ref.chunkIds, kinds: [KINDS.DATING_EVIDENCE_CHUNK] }, { timeoutMs: 6000 })
    const byId = new Map(events.map((e) => [e.id, e]))
    const parts: Array<{ index: number; total: number; part: string }> = []
    for (const id of ref.chunkIds) {
      const event = byId.get(id)
      if (!event) throw new Error('Encrypted evidence chunk is missing from relays')
      if (event.pubkey.toLowerCase() !== ref.ownerPubkey.toLowerCase()) throw new Error('Evidence chunk owner mismatch')
      if (!verifySignedEvent(event)) throw new Error('Evidence chunk signature invalid')
      const parsed = parseDatingBlobChunkEvent(event, 'evidence')
      if (parsed.blobId !== ref.blobId) throw new Error('Evidence chunk id mismatch')
      parts.push({ index: parsed.index, total: parsed.total, part: parsed.part })
    }
    parts.sort((a, b) => a.index - b.index)
    if (parts.length !== ref.chunkCount || parts.some((p, i) => p.index !== i || p.total !== parts.length)) {
      throw new Error('Encrypted evidence chunks are incomplete')
    }
    const aad = `dating-blob|evidence|${ref.blobId}|${ref.ownerPubkey.toLowerCase()}`
    return decryptDatingBlob(keyB64, ref, parts.map((p) => p.part), aad)
  }

  private async prepareEvidenceFiles(
    files: Array<{ name: string; mime: string; dataUrl: string }> | undefined,
    createdAt: number,
    retentionUntil: number,
  ): Promise<DatingEvidenceFile[]> {
    const out: DatingEvidenceFile[] = []
    if (!files?.length) return out
    if (files.length > PLATFORM_REPORT_LIMITS.maxEvidenceFiles) {
      throw new Error(`At most ${PLATFORM_REPORT_LIMITS.maxEvidenceFiles} evidence files can be submitted`)
    }
    for (const file of files.slice(0, PLATFORM_REPORT_LIMITS.maxEvidenceFiles)) {
      const name = cleanText(file.name, 120) || 'evidence'
      const mime = cleanText(file.mime, 60) || 'application/octet-stream'
      if (typeof file.dataUrl !== 'string' || !file.dataUrl.startsWith('data:') || file.dataUrl.length > 400_000) {
        throw new Error('Invalid evidence file data')
      }
      const { keyB64 } = await generateDatingKey()
      const ref = await this.publishEncryptedEvidence(
        keyB64,
        { v: 1, type: 'platform-evidence-blob', name, mime, dataUrl: file.dataUrl, createdAt },
        mime,
        retentionUntil,
        createdAt,
      )
      out.push({
        id: newDatingId('pevf'),
        name,
        mime,
        size: Math.floor((file.dataUrl.length * 3) / 4),
        sha256: ref.sha256,
        keyB64,
        blobRef: ref,
      })
    }
    return out
  }

  async prepareEvidenceUpload(file: File): Promise<{ name: string; mime: string; dataUrl: string; kind: 'image' }> {
    const prepared = await prepareDatingEvidenceImage(file)
    return { name: file.name || 'evidence.webp', mime: prepared.previewMime, dataUrl: prepared.previewDataUrl, kind: 'image' }
  }

  // ---------------------------------------------------------------------------
  // Local report cache
  // ---------------------------------------------------------------------------

  private localReportsKey(): string {
    return `${LOCAL_REPORTS_PREFIX}${this.nostr.pubkey.value || 'guest'}`
  }

  private loadLocalReports(): void {
    this.localReports.clear()
    try {
      const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(this.localReportsKey())
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) return
      for (const rawItem of parsed) {
        if (!rawItem || typeof rawItem !== 'object') continue
        const item = rawItem as Record<string, unknown>
        if (
          typeof item.reportId === 'string' &&
          isPlatformReportTargetType(item.targetType) &&
          typeof item.targetId === 'string' &&
          isPlatformReportCategory(item.category) &&
          typeof item.createdAt === 'number'
        ) {
          this.localReports.set(item.reportId, {
            reportId: item.reportId,
            targetType: item.targetType,
            targetId: item.targetId,
            category: item.category,
            createdAt: item.createdAt,
          })
        }
      }
    } catch {
      /* ignore */
    }
  }

  private saveLocalReports(): void {
    try {
      if (typeof localStorage === 'undefined') return
      localStorage.setItem(this.localReportsKey(), JSON.stringify([...this.localReports.values()]))
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------------------
  // Governance bootstrap & moderator management
  // ---------------------------------------------------------------------------

  governanceStatus(): {
    setupMode: boolean
    bootstrapAuthority: 'root' | 'open' | 'closed'
    activeModerators: string[]
    appointedModerators: string[]
    roots: string[]
    governance: DatingGovernancePayload | null
  } {
    void this.clock.value
    void this.moderationRevision.value
    const now = Date.now()
    const governance = this.governance.value?.payload ?? null
    const appointed = activeAppointedModerators(governance, now).map((e) => e.pubkey)
    const authority: 'root' | 'open' | 'closed' = appointed.length > 0 ? 'closed' : this.trustedRoots.value.length ? 'root' : 'open'
    const activeSet = new Set<string>(this.trustedRoots.value)
    for (const entry of activeAppointedModerators(governance, now)) activeSet.add(entry.pubkey)
    return {
      setupMode: appointed.length === 0,
      bootstrapAuthority: authority,
      activeModerators: [...activeSet].sort(),
      appointedModerators: appointed.sort(),
      roots: [...this.trustedRoots.value],
      governance,
    }
  }

  activeModerators(scopes?: ModeratorScope[]): string[] {
    void this.clock.value
    void this.moderationRevision.value
    const list = scopes?.length ? scopes : ALL_MODERATOR_SCOPES
    const out = new Set<string>(this.trustedRoots.value)
    const gov = this.governance.value?.payload ?? null
    if (gov) {
      for (const entry of gov.moderators) {
        if (isModeratorForAnyScopeAt(gov, this.trustedRoots.value, entry.pubkey, [...list], Date.now())) out.add(entry.pubkey)
      }
    }
    return [...out].sort()
  }

  moderatorScopesFor(pubkey?: string | null): ModeratorScope[] {
    const pk = (pubkey ?? this.nostr.pubkey.value)?.toLowerCase()
    if (!pk) return []
    if (this.trustedRoots.value.includes(pk)) return [...ALL_MODERATOR_SCOPES]
    const gov = this.governance.value?.payload ?? null
    if (!gov) return []
    const now = Date.now()
    const entry = gov.moderators.find((e) => e.pubkey === pk)
    if (!entry) return []
    const fromEntry = entry.scopes === undefined ? (['dating'] as ModeratorScope[]) : entry.scopes
    const active = fromEntry.filter((scope) => isModeratorForScopeAt(gov, this.trustedRoots.value, pk, scope, now))
    return active.sort((a, b) => a.localeCompare(b))
  }

  isModeratorNow(pubkey = this.nostr.pubkey.value, scope?: ModeratorScope): boolean {
    void this.clock.value
    void this.moderationRevision.value
    if (!pubkey) return false
    const now = Date.now()
    if (isGovernanceRevokedAt(pubkey, now)) return false
    const gov = this.governance.value?.payload ?? null
    return scope
      ? isModeratorForScopeAt(gov, this.trustedRoots.value, pubkey, scope, now)
      : isModeratorAt(gov, this.trustedRoots.value, pubkey, now)
  }

  private assertCanGovernance(): string {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    if (isGovernanceRevokedAt(me, Date.now())) throw new Error('Moderator credential has been revoked')
    const roots = this.trustedRoots.value
    if (roots.length > 0 ? roots.includes(me) : isModeratorForScopeAt(this.governance.value?.payload ?? null, roots, me, 'governance', Date.now())) {
      return me
    }
    throw new Error(
      roots.length > 0
        ? 'Only a configured governance root can update moderators'
        : 'Only an active governance-scope moderator can update moderators',
    )
  }

  private async publishGovernancePayload(payload: DatingGovernancePayload, label: string): Promise<DatingGovernancePayload> {
    const signer = this.nostr.pubkey.value?.toLowerCase()
    if (!signer) throw new Error('No Nostr identity available')
    const eventSec = this.nextGovernanceEventSec(signer)
    const stampedPayload: DatingGovernancePayload = { ...payload, updatedAt: Math.max(payload.updatedAt, eventSec * 1000) }
    const dTag = this.trustedRoots.value.length === 0 ? `dating-governance:${stampedPayload.sequence}` : 'dating-governance'
    const tpl = buildDatingGovernanceTemplate(stampedPayload, { hashtag: this.hashtag, createdAt: eventSec, dTag })
    const event = this.nostr.sign(tpl)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, label)
    if (ok === 0) throw new Error('No relay accepted the governance update — check Settings → Relays')
    const record: DatingGovernanceEventRecord = {
      eventId: event.id,
      signerPubkey: this.nostr.pubkey.value.toLowerCase(),
      eventCreatedAtSec: event.created_at,
      payload: JSON.parse(JSON.stringify(stampedPayload)) as DatingGovernancePayload,
    }
    this.governanceEvents.set(record.eventId, record)
    const latest = pickLatestGovernance([...this.governanceEvents.values()], this.trustedRoots.value)
    if (!latest || latest.eventId !== record.eventId) {
      // If we are in open rootless bootstrap and another concurrent bootstrap won deterministically, reject.
      if (this.trustedRoots.value.length === 0 && stampedPayload.bootstrap) {
        this.governance.value = latest
        this.rebuildModerationState()
        throw new Error('Another first-moderator bootstrap attempt won; reload moderation state')
      }
    }
    this.governance.value = latest
    this.rebuildModerationState()
    await this.refreshModerationData().catch(() => undefined)

    // Append an immutable audit action for role promotion/demotion/suspension/bootstrap.
    await this.publishRoleAuditAction(payload, event, label).catch((err) => {
      this.nostr.log('warn', 'moderation', `Governance audit event failed: ${describeError(err)}`)
    })
    return payload
  }

  private async publishRoleAuditAction(payload: DatingGovernancePayload, governanceEvent: NostrEvent, label: string): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    const now = Date.now()
    let targetPubkey: string | undefined
    let roleChange: DatingModerationActionPayload['roleChange'] | undefined
    let moderatorScopes: ModeratorScope[] | undefined
    let suspendedUntil: number | null | undefined
    if (payload.bootstrap) {
      targetPubkey = me
      roleChange = 'bootstrap'
      moderatorScopes = [...ALL_MODERATOR_SCOPES]
    } else {
      // Find the most recently changed entry compared to our previous cached? We don't have prior here,
      // so record a governance-update audit with target fields from caller metadata if supplied on payload.
      // Fallback: record the active appointed moderator(s) with roleChange omitted -> use 'governance-update' action?
      return
    }
    const actionPayload = normalizeModerationActionPayload({
      v: 1,
      type: 'dating-moderation-action',
      action: 'moderator-role-change',
      actorPubkey: me,
      createdAt: now,
      targetType: 'moderator',
      targetId: targetPubkey,
      targetPubkey,
      roleChange,
      moderatorScopes,
      ...(suspendedUntil !== undefined ? { suspendedUntil } : {}),
      reason: label || 'Moderator role updated',
      policy: 'platform-governance-v1',
    })
    const tpl = buildDatingModerationActionTemplate(
      {
        action: actionPayload.action,
        actorPubkey: actionPayload.actorPubkey,
        createdAt: actionPayload.createdAt,
        ...(actionPayload.targetType ? { targetType: actionPayload.targetType } : {}),
        ...(actionPayload.targetId ? { targetId: actionPayload.targetId } : {}),
        ...(actionPayload.targetPubkey ? { targetPubkey: actionPayload.targetPubkey } : {}),
        ...(actionPayload.roleChange ? { roleChange: actionPayload.roleChange } : {}),
        ...(actionPayload.moderatorScopes ? { moderatorScopes: actionPayload.moderatorScopes } : {}),
        ...(actionPayload.suspendedUntil !== undefined ? { suspendedUntil: actionPayload.suspendedUntil } : {}),
        reason: actionPayload.reason,
        policy: actionPayload.policy,
      },
      { hashtag: this.hashtag },
    )
    const event = this.nostr.sign(tpl)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `moderation role audit ${label}`)
    if (ok > 0) {
      const record = parseDatingModerationActionEvent(event)
      this.actionEvents.set(record.eventId, record)
      this.rebuildModerationState()
    }
    void governanceEvent
  }

  async bootstrapFirstModerator(pubkeyInput?: string): Promise<DatingGovernancePayload> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const now = Date.now()
    const current = this.governance.value?.payload ?? null
    if (activeAppointedModerators(current, now).length > 0) {
      throw new Error('Bootstrap is closed: active moderators already exist')
    }
    const roots = this.trustedRoots.value
    const eventSec = Math.max(nowSec(), 1)
    const addedAt = eventSec * 1000
    if (roots.length > 0) {
      if (!roots.includes(me)) throw new Error('First-moderator bootstrap requires a configured governance root')
      const target = pubkeyInput ? requirePubkey(pubkeyInput, 'first moderator public key') : me
      const base: DatingGovernancePayload = current ?? {
        v: 1,
        type: 'dating-governance',
        moderators: [],
        updatedAt: now,
        sequence: 0,
      }
      const next = addModeratorToGovernance(base, roots, target, addedAt, { scopes: ALL_MODERATOR_SCOPES, reason: 'First moderator bootstrap' })
      return await this.publishGovernanceChange(
        { ...next, updatedAt: Math.max(now, next.updatedAt) },
        target,
        'bootstrap',
        [...ALL_MODERATOR_SCOPES],
        'First moderator bootstrap',
      )
    }
    // Open rootless first-run bootstrap: only the signing identity can bootstrap itself.
    if (pubkeyInput && requirePubkey(pubkeyInput, 'first moderator public key') !== me) {
      throw new Error('Open bootstrap may only appoint the signing identity')
    }
    const payload: DatingGovernancePayload = {
      v: 1,
      type: 'dating-governance',
      moderators: [{ pubkey: me, addedAt, removedAt: null, scopes: [...ALL_MODERATOR_SCOPES], reason: 'First moderator bootstrap' }],
      updatedAt: eventSec * 1000,
      sequence: 1,
      bootstrap: true,
    }
    // Validate locally before publishing.
    const validation = validateGovernanceRecord(
      { eventId: '1'.repeat(64), signerPubkey: me, eventCreatedAtSec: eventSec, payload },
      [],
      null,
    )
    if (!validation.valid) throw new Error(validation.error)
    return await this.publishGovernancePayload(payload, `bootstrap first moderator ${me.slice(0, 8)}…`)
  }

  private nextGovernanceEventSec(signerPubkey: string): number {
    const signer = signerPubkey.toLowerCase()
    let maxStored = 0
    for (const rec of this.governanceEvents.values()) {
      if (rec.signerPubkey === signer) maxStored = Math.max(maxStored, rec.eventCreatedAtSec)
    }
    return Math.max(nowSec(), maxStored + 1, 1)
  }

  private async publishGovernanceChange(
    next: DatingGovernancePayload,
    targetPubkey: string,
    roleChange: 'appoint' | 'remove' | 'suspend' | 'restore' | 'bootstrap',
    scopes: ModeratorScope[],
    reason: string,
  ): Promise<DatingGovernancePayload> {
    const me = this.assertCanGovernance()
    const eventSec = this.nextGovernanceEventSec(me)
    const payload: DatingGovernancePayload = { ...next, updatedAt: Math.max(Date.now(), eventSec * 1000), sequence: Math.max(next.sequence, (this.governance.value?.payload.sequence ?? 0) + 1) }
    // Rootless governance chains must retain every sequence on relays. Addressable events with the
    // same d-tag replace previous snapshots, which would erase bootstrap/authorization history;
    // per-sequence d-tags keep the signed chain append-only in open-bootstrap deployments.
    const dTag = this.trustedRoots.value.length === 0 ? `dating-governance:${payload.sequence}` : 'dating-governance'
    const tpl = buildDatingGovernanceTemplate(payload, { hashtag: this.hashtag, createdAt: eventSec, dTag })
    const event = this.nostr.sign(tpl)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `moderation governance ${roleChange} ${targetPubkey.slice(0, 8)}…`)
    if (ok === 0) throw new Error('No relay accepted the governance update — check Settings → Relays')
    const record: DatingGovernanceEventRecord = {
      eventId: event.id,
      signerPubkey: me,
      eventCreatedAtSec: event.created_at,
      payload: normalizeGovernanceForService(payload),
    }
    this.governanceEvents.set(record.eventId, record)
    this.governance.value = pickLatestGovernance([...this.governanceEvents.values()], this.trustedRoots.value)
    this.rebuildModerationState()
    await this.refreshModerationData().catch(() => undefined)
    // Immutable role-change audit action.
    try {
      const auditNow = Date.now()
      const actionPayload = normalizeModerationActionPayload({
        v: 1,
        type: 'dating-moderation-action',
        action: 'moderator-role-change',
        actorPubkey: me,
        createdAt: auditNow,
        targetType: 'moderator',
        targetId: targetPubkey,
        targetPubkey,
        roleChange,
        moderatorScopes: scopes,
        reason,
        policy: 'platform-governance-v1',
      })
      const tplAction = buildDatingModerationActionTemplate(
        {
          action: actionPayload.action,
          actorPubkey: actionPayload.actorPubkey,
          createdAt: actionPayload.createdAt,
          targetType: 'moderator',
          targetId: targetPubkey,
          targetPubkey,
          roleChange,
          moderatorScopes: scopes,
          reason: actionPayload.reason,
          policy: actionPayload.policy,
        },
        { hashtag: this.hashtag, createdAt: Math.max(nowSec(), event.created_at) },
      )
      const actionEvent = this.nostr.sign(tplAction)
      this.seenEvents.add(actionEvent.id)
      const res = await this.nostr.publishSigned(actionEvent, `moderation role audit ${roleChange}`)
      if (res.ok > 0) {
        const actionRecord = parseDatingModerationActionEvent(actionEvent)
        this.actionEvents.set(actionRecord.eventId, actionRecord)
        this.rebuildModerationState()
      }
    } catch (err) {
      this.nostr.log('warn', 'moderation', `Role audit event failed: ${describeError(err)}`)
    }
    return payload
  }

  async addModerator(pubkeyInput: string, scopes?: ModeratorScope[]): Promise<DatingGovernancePayload> {
    this.assertCanGovernance()
    const pk = requirePubkey(pubkeyInput, 'moderator public key')
    const next = addModeratorToGovernance(this.governance.value?.payload ?? null, this.trustedRoots.value, pk, Date.now(), {
      ...(scopes?.length ? { scopes } : {}),
    })
    const chosen = next.moderators.find((m) => m.pubkey === pk)?.scopes ?? scopes ?? [...ALL_MODERATOR_SCOPES]
    return await this.publishGovernanceChange(next, pk, 'appoint', chosen, 'Moderator appointed')
  }

  async removeModerator(pubkeyInput: string, reason = 'Moderator removed'): Promise<DatingGovernancePayload> {
    this.assertCanGovernance()
    const pk = requirePubkey(pubkeyInput, 'moderator public key')
    const current = this.governance.value?.payload ?? null
    const entry = current?.moderators.find((m) => m.pubkey === pk)
    const scopes = entry ? (entry.scopes ?? ['dating' as ModeratorScope]) : []
    const next = removeModeratorFromGovernance(current, this.trustedRoots.value, pk, Date.now(), reason)
    return await this.publishGovernanceChange(next, pk, 'remove', [...scopes], reason)
  }

  async suspendModerator(pubkeyInput: string, durationHoursOrUntil: number, reason = 'Moderator suspended'): Promise<DatingGovernancePayload> {
    this.assertCanGovernance()
    const pk = requirePubkey(pubkeyInput, 'moderator public key')
    const now = Date.now()
    const until =
      durationHoursOrUntil > 1_000_000_000_000 ? Math.floor(durationHoursOrUntil) : now + Math.max(1, Math.floor(durationHoursOrUntil)) * 3_600_000
    const current = this.governance.value?.payload ?? null
    const entry = current?.moderators.find((m) => m.pubkey === pk)
    const scopes = entry ? (entry.scopes ?? ['dating' as ModeratorScope]) : []
    const next = suspendModeratorInGovernance(current, this.trustedRoots.value, pk, until, now, reason)
    return await this.publishGovernanceChange(next, pk, 'suspend', [...scopes], reason)
  }

  async restoreModerator(pubkeyInput: string, reason = 'Moderator restriction restored'): Promise<DatingGovernancePayload> {
    this.assertCanGovernance()
    const pk = requirePubkey(pubkeyInput, 'moderator public key')
    const current = this.governance.value?.payload ?? null
    const entry = current?.moderators.find((m) => m.pubkey === pk)
    const scopes = entry ? (entry.scopes ?? ['dating' as ModeratorScope]) : []
    const next = restoreModeratorInGovernance(current, this.trustedRoots.value, pk, Date.now(), reason)
    return await this.publishGovernanceChange(next, pk, 'restore', [...scopes], reason)
  }

  // ---------------------------------------------------------------------------
  // Authorization helpers for other services/API
  // ---------------------------------------------------------------------------

  assertModeratorForTarget(targetType: ModerationTargetType, action: DatingModerationActionPayload['action'] = 'dismiss', at = Date.now()): string {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    if (isGovernanceRevokedAt(me, at)) throw new Error('Only active moderators can perform this action (credential revoked)')
    const scopes = platformReportScopes(targetType)
    if (!isModeratorForAnyScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, scopes, at)) {
      throw new Error(`Only active moderators with ${scopes.join('/')} scope can perform this action`)
    }
    void action
    return me
  }

  assertAnyModerator(): string {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const now = Date.now()
    if (isGovernanceRevokedAt(me, now)) throw new Error('Only active moderators can perform this action (credential revoked)')
    if (!isModeratorAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, now)) {
      throw new Error('Only active moderators can perform this action')
    }
    return me
  }

  profileEnforcement(pubkey: string, now = Date.now()): DatingEnforcementState {
    return platformProfileEnforcementForPubkey(this.moderationState.value, pubkey, now)
  }

  isProfileContentHidden(pubkey: string, now = Date.now()): boolean {
    const e = this.profileEnforcement(pubkey, now)
    return e.removed || e.suspended
  }

  isProfilePublishingBlocked(pubkey: string, now = Date.now()): boolean {
    const e = this.profileEnforcement(pubkey, now)
    return e.removed || e.suspended || e.restricted
  }

  contentState(targetType: 'post' | 'product' | 'store', targetId: string): ContentModerationTarget | null {
    return contentModerationFor(this.moderationState.value, targetType, targetId)
  }

  isContentHidden(targetType: 'post' | 'product' | 'store', targetId: string): boolean {
    const s = this.contentState(targetType, targetId)
    return !!s?.hidden
  }

  productEdits(storeAddress: string, productId: string): ProductModerationEdits {
    const s = this.contentState('product', platformProductTargetId(storeAddress, productId))
    return s?.edits ?? {}
  }

  storeBanFor(storeAddress: string, pubkey: string, now = Date.now()): StorePublishBanState | null {
    return activeStoreBanFor(this.moderationState.value, storeAddress.toLowerCase(), pubkey.toLowerCase(), now)
  }

  storeBansFor(pubkey: string, now = Date.now()): StorePublishBanState[] {
    return activeStoreBansForPubkey(this.moderationState.value, pubkey, now)
  }

  isStoreBanned(storeAddress: string, ownerPubkey: string, now = Date.now()): boolean {
    return !!this.storeBanFor(storeAddress, ownerPubkey, now)
  }

  /** Server-side guard used by StoreService before any create/edit/republish submission. */
  assertStorePublishAllowed(pubkey: string, storeAddress: string, now = Date.now()): void {
    const pk = pubkey.toLowerCase()
    const ban = this.storeBanFor(storeAddress, pk, now)
    if (ban) {
      const expiry = ban.expiresAt ? ` until ${new Date(ban.expiresAt).toLocaleString()}` : ' (permanent)'
      throw new Error(
        `You are banned from publishing products in store ${storeAddress}${expiry}. Reason: ${ban.reason}. Store-scoped restriction — other stores are unaffected. Appeal: open Moderation and include this store address and reason for active moderators to review.`,
      )
    }
    const enforcement = this.profileEnforcement(pk, now)
    if (enforcement.removed || enforcement.suspended || enforcement.restricted) {
      throw new Error(`${enforcement.blockingReason}. Publishing products is currently disabled; you can appeal from the moderation settings.`)
    }
  }

  assertCanPublishContent(pubkey: string, type: 'post' | 'product' | 'store' | 'dating' = 'post', now = Date.now()): void {
    const e = this.profileEnforcement(pubkey, now)
    if (e.removed || e.suspended || e.restricted) {
      throw new Error(`${e.blockingReason}. Publishing ${type} content is currently disabled; you can appeal to active moderators.`)
    }
  }

  // ---------------------------------------------------------------------------
  // Reports and moderation workflow
  // ---------------------------------------------------------------------------

  async submitReport(input: {
    targetType: PlatformReportTargetType
    targetId?: string
    targetPubkey?: string
    storeAddress?: string
    productId?: string
    category: PlatformReportCategory
    description: string
    context?: string
    evidenceFiles?: Array<{ name: string; mime: string; dataUrl: string }>
  }): Promise<{ reportId: string; status: 'pending' }> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    if (!isPlatformReportTargetType(input.targetType)) throw new Error('Choose a report target type')
    if (!isPlatformReportCategory(input.category)) throw new Error('Choose a report category')
    const description = cleanMultiline(input.description, PLATFORM_REPORT_LIMITS.description)
    if (!description) throw new Error('Describe the problem in your report')
    let targetId = (input.targetId ?? '').trim()
    let targetPubkey = input.targetPubkey?.toLowerCase()
    let storeAddress = input.storeAddress?.trim().toLowerCase()
    let productId = input.productId?.trim()
    if (input.targetType === 'product') {
      if (!storeAddress || !productId) {
        const parsed = parsePlatformProductTargetId(targetId)
        if (!parsed) throw new Error('Product reports require storeAddress and productId (or a product target id)')
        storeAddress = parsed.storeAddress
        productId = parsed.productId
      }
      if (!STORE_ADDRESS_RE.test(storeAddress)) throw new Error('Invalid store address')
      targetId = platformProductTargetId(storeAddress, productId)
    } else if (input.targetType === 'store') {
      targetId = storeAddress ?? targetId
      if (!STORE_ADDRESS_RE.test(targetId)) throw new Error('Invalid store address')
      storeAddress = targetId
    } else if (input.targetType === 'profile') {
      targetId = (targetPubkey ?? targetId).toLowerCase()
      if (!HEX64_RE.test(targetId)) throw new Error('Invalid profile pubkey')
      targetPubkey = targetId
    } else if (input.targetType === 'post') {
      targetId = targetId.toLowerCase()
      if (!HEX64_RE.test(targetId)) throw new Error('Invalid post target id')
    }
    if (targetPubkey && targetPubkey === me) throw new Error('You cannot report yourself')
    const now = Date.now()
    const existing = [...this.localReports.values()]
    if (existing.some((r) => r.targetType === input.targetType && r.targetId === targetId && r.category === input.category && now - r.createdAt < 86_400_000)) {
      throw new Error('You already reported this content for this category recently')
    }
    const last = existing.reduce((max, r) => Math.max(max, r.createdAt), 0)
    if (last && now - last < Math.min(PLATFORM_REPORT_LIMITS.cooldownMs, TIMINGS.datingReportCooldownMs)) {
      throw new Error('Please wait briefly before submitting another report')
    }
    if (existing.filter((r) => now - r.createdAt < 3_600_000).length >= PLATFORM_REPORT_LIMITS.maxReportsPerHour) {
      throw new Error('Too many reports in the last hour — try again later')
    }
    const reportId = newPlatformReportId()
    const retentionUntil = now + PLATFORM_REPORT_LIMITS.evidenceRetentionDays * 86_400_000
    const files = await this.prepareEvidenceFiles(input.evidenceFiles, now, retentionUntil)
    const payload = normalizePlatformReportPayload({
      v: 1,
      type: 'platform-report',
      reportId,
      reporterPubkey: me,
      targetType: input.targetType,
      targetId,
      ...(targetPubkey ? { targetPubkey } : {}),
      ...(storeAddress ? { storeAddress } : {}),
      ...(productId ? { productId } : {}),
      category: input.category,
      description,
      ...(input.context && cleanMultiline(input.context, PLATFORM_REPORT_LIMITS.context)
        ? { context: cleanMultiline(input.context, PLATFORM_REPORT_LIMITS.context) }
        : {}),
      files,
      createdAt: now,
      evidenceRetentionUntil: retentionUntil,
    })
    const scopes = platformReportScopes(payload.targetType)
    const recipients = moderationRecipientsForScopes(this.governance.value?.payload ?? null, this.trustedRoots.value, scopes, now)
    const envelope = await this.sealEnvelope('report', reportId, me, payload, recipients, now)
    const template = buildDatingSealedTemplate({ kind: 'report', envelope }, { hashtag: this.hashtag, createdAt: Math.max(nowSec(), 1) })
    const event = this.nostr.sign(template)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `platform report ${reportId.slice(0, 12)}…`)
    if (ok === 0) throw new Error('No relay accepted the moderation report')
    this.sealedEvents.set(event.id, { entity: 'report', eventId: event.id, createdAt: now, authorPubkey: me, envelope })
    this.reportPayloadCache.set(reportId, payload)
    this.localReports.set(reportId, {
      reportId,
      targetType: payload.targetType,
      targetId: payload.targetId,
      category: payload.category,
      createdAt: now,
    })
    this.saveLocalReports()
    this.rebuildModerationState()
    pushNotification({
      id: `platform-report-submitted:${reportId}`,
      kind: 'moderation',
      title: 'Report submitted',
      body: `Report ${reportId} was sealed for active moderators.`,
      href: '#/moderation',
    })
    return { reportId, status: 'pending' }
  }

  async submitAppeal(input: { targetDecisionEventId: string; explanation: string; evidenceFiles?: Array<{ name: string; mime: string; dataUrl: string }> }): Promise<{ appealId: string }> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const targetDecisionId = input.targetDecisionEventId.toLowerCase()
    const decision = this.moderationState.value.decisions[targetDecisionId]
    if (!decision || decision.targetPubkey !== me) throw new Error('Moderation decision not found for your profile')
    const explanation = cleanMultiline(input.explanation, 3000)
    if (!explanation) throw new Error('Explain why you are appealing this decision')
    const existing = [...this.appealPayloadCache.values()].filter((a) => a.appellantPubkey === me && a.targetDecisionEventId === targetDecisionId)
    if (existing.length >= 3) throw new Error('You have reached the maximum number of appeals for this decision')
    const appealId = newDatingId('papp')
    const now = Date.now()
    const retentionUntil = now + PLATFORM_REPORT_LIMITS.evidenceRetentionDays * 86_400_000
    const files = await this.prepareEvidenceFiles(input.evidenceFiles, now, retentionUntil)
    const payload = normalizeAppealPayload({
      v: 1,
      type: 'dating-appeal',
      appealId,
      appellantPubkey: me,
      targetDecisionEventId: targetDecisionId,
      explanation,
      files,
      createdAt: now,
    })
    const appealScopes: ModeratorScope[] =
      decision.targetType === 'dating' || decision.targetType === undefined
        ? ['dating']
        : platformReportScopes(decision.targetType)
    const recipients = moderationRecipientsForScopes(this.governance.value?.payload ?? null, this.trustedRoots.value, appealScopes, now)
    const envelope = await this.sealEnvelope('appeal', appealId, me, payload, recipients, now)
    const template = buildDatingSealedTemplate({ kind: 'appeal', envelope }, { hashtag: this.hashtag, createdAt: Math.max(nowSec(), 1) })
    const event = this.nostr.sign(template)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `platform appeal ${appealId.slice(0, 12)}…`)
    if (ok === 0) throw new Error('No relay accepted the appeal')
    this.sealedEvents.set(event.id, { entity: 'appeal', eventId: event.id, createdAt: now, authorPubkey: me, envelope })
    this.appealPayloadCache.set(appealId, payload)
    this.rebuildModerationState()
    return { appealId }
  }

  listCases(filter: {
    targetType?: string | 'all'
    status?: string | 'all'
    category?: string | 'all'
    assigned?: 'me' | 'unassigned' | 'all'
    open?: boolean
  } = {}): PlatformReportCase[] {
    const me = this.assertAnyModerator()
    const now = Date.now()
    const out: PlatformReportCase[] = []
    for (const c of this.cases.value) {
      const scopes = c.targetType === 'dating' ? (['dating'] as ModeratorScope[]) : platformReportScopes(c.targetType)
      if (!isModeratorForAnyScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, scopes, now)) continue
      if (filter.targetType && filter.targetType !== 'all' && c.targetType !== filter.targetType) continue
      if (filter.status && filter.status !== 'all' && c.status !== filter.status) continue
      if (filter.category && filter.category !== 'all' && c.category !== filter.category) continue
      if (filter.assigned === 'me' && c.assignedModeratorPubkey !== me) continue
      if (filter.assigned === 'unassigned' && c.assignedModeratorPubkey) continue
      const resolved = c.status.startsWith('resolved')
      if (filter.open === true && resolved) continue
      if (filter.open === false && !resolved) continue
      out.push(c)
    }
    // enrich report count
    return out.map((c) => {
      const count = this.cases.value.filter((x) => x.targetType === c.targetType && x.targetId === c.targetId && Math.abs(now - x.createdAt) < 86_400_000).length
      return { ...c, reportCount24h: count, possibleCoordinatedReporting: count >= 3 }
    })
  }

  casesForTarget(targetType: PlatformReportTargetType | 'dating', targetId: string): PlatformReportCase[] {
    this.assertAnyModerator()
    return this.cases.value.filter((c) => c.targetType === targetType && c.targetId === targetId)
  }

  async moderate(input: ModerationActionInput): Promise<DatingModerationActionRecord> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    let targetType: ModerationTargetType = input.targetType ?? 'dating'
    let targetId = input.targetId?.trim()
    let targetPubkey = input.targetPubkey?.toLowerCase()
    let storeAddress = input.storeAddress?.trim().toLowerCase()
    let productId = input.productId?.trim()
    let reportId = input.reportId
    let category = input.category

    // Resolve target metadata from the linked report when omitted by UI/API callers.
    if (reportId) {
      const c = this.cases.value.find((item) => item.reportId === reportId)
      if (c && input.targetType === undefined) targetType = c.targetType as ModerationTargetType
      if (c) {
        targetId = targetId ?? c.targetId
        targetPubkey = targetPubkey ?? c.targetPubkey ?? undefined
        storeAddress = storeAddress ?? c.storeAddress
        productId = productId ?? c.productId
        category = category ?? (c.category as PlatformReportCategory)
      }
    }
    if (input.action === 'store-ban' || input.action === 'store-unban') targetType = 'store-publish'
    if (input.action === 'quorum-approve') {
      targetType = input.targetType === 'escrow' ? 'escrow' : 'dispute'
    }
    if (input.action === 'moderator-role-change') targetType = 'moderator'
    const scopes = platformReportScopes(targetType)
    this.assertModeratorForTarget(targetType, input.action)
    if (targetType === 'profile' || targetType === 'dating') {
      targetPubkey = targetPubkey ?? targetId
      targetId = targetId ?? targetPubkey
      if (targetPubkey && targetPubkey === me && input.action !== 'dismiss' && input.action !== 'request-info' && input.action !== 'reopen') {
        throw new Error('Moderators cannot moderate their own profile')
      }
    }
    if (targetType === 'post') {
      if (!targetId) throw new Error('Post target id is required')
      targetId = targetId.toLowerCase()
    }
    if (targetType === 'store') {
      targetId = storeAddress ?? targetId
      if (!targetId || !STORE_ADDRESS_RE.test(targetId)) throw new Error('Store address target is required')
      storeAddress = targetId
    }
    if (targetType === 'product') {
      if (!storeAddress || !productId) {
        const parsed = targetId ? parsePlatformProductTargetId(targetId) : null
        if (parsed) {
          storeAddress = parsed.storeAddress
          productId = parsed.productId
        }
      }
      if (!storeAddress || !productId) throw new Error('Product target requires storeAddress and productId')
      if (!STORE_ADDRESS_RE.test(storeAddress)) throw new Error('Invalid store address')
      targetId = platformProductTargetId(storeAddress, productId)
    }
    if (targetType === 'store-publish') {
      if (!targetPubkey || !storeAddress || !STORE_ADDRESS_RE.test(storeAddress)) {
        throw new Error('Store publishing ban requires targetPubkey and storeAddress')
      }
      targetId = storeAddress
    }
    if (targetType === 'dispute' || targetType === 'escrow') {
      if (!targetId) throw new Error('Dispute/escrow target id is required')
    }
    const now = Date.now()
    let expiresAt = input.expiresAt
    if ((input.action === 'suspend' || input.action === 'restrict' || input.action === 'store-ban') && expiresAt === undefined && input.durationHours !== undefined) {
      expiresAt = now + Math.max(1, Math.floor(input.durationHours)) * 3_600_000
    }
    // Derive previous/resulting state for audit where relevant.
    let previousState: string | undefined
    let resultingState: string | undefined
    if (targetType === 'post' || targetType === 'product' || targetType === 'store') {
      const existing = this.contentState(targetType, targetId!)
      previousState = existing?.status ?? 'visible'
      resultingState =
        input.action === 'approve' || input.action === 'restore'
          ? 'approved'
          : input.action === 'reject'
            ? 'rejected'
            : input.action === 'remove'
              ? 'removed'
              : input.action === 'restrict'
                ? 'restricted'
                : previousState
    }
    const reason = cleanMultiline(input.reason, 2000) || (input.action === 'approve' ? 'Approved by moderator' : '')
    const payload = normalizeModerationActionPayload({
      v: 1,
      type: 'dating-moderation-action',
      action: input.action,
      actorPubkey: me,
      createdAt: now,
      ...(reportId ? { reportId } : {}),
      ...(targetType ? { targetType } : {}),
      ...(targetId ? { targetId } : {}),
      ...(targetPubkey ? { targetPubkey } : {}),
      ...(input.assignedModeratorPubkey ? { assignedModeratorPubkey: input.assignedModeratorPubkey.toLowerCase() } : {}),
      ...(storeAddress ? { storeAddress } : {}),
      ...(productId ? { productId } : {}),
      ...(previousState ? { previousState } : {}),
      ...(resultingState ? { resultingState } : {}),
      ...(input.edits ? { edits: input.edits } : {}),
      ...(category && isModerationActionCategory(category) ? { category } : {}),
      reason: reason || 'Moderation action',
      policy: input.policy ?? 'platform-moderation-policy-v1',
      ...(input.durationHours !== undefined ? { durationHours: input.durationHours } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(input.decision ? { decision: input.decision } : {}),
      ...(input.conflictPubkeys?.length ? { conflictPubkeys: input.conflictPubkeys } : {}),
      ...(input.roleChange ? { roleChange: input.roleChange } : {}),
      ...(input.moderatorScopes?.length ? { moderatorScopes: input.moderatorScopes } : {}),
      ...(input.suspendedUntil !== undefined ? { suspendedUntil: input.suspendedUntil } : {}),
    })
    // Preview validation against a cloned state to return clean authorization/reducer errors.
    const preview = createDatingModerationState()
    preview.actions = [...this.moderationState.value.actions]
    preview.reports = JSON.parse(JSON.stringify(this.moderationState.value.reports))
    preview.decisions = JSON.parse(JSON.stringify(this.moderationState.value.decisions))
    preview.appeals = JSON.parse(JSON.stringify(this.moderationState.value.appeals))
    preview.content = JSON.parse(JSON.stringify(this.moderationState.value.content))
    preview.storeBans = JSON.parse(JSON.stringify(this.moderationState.value.storeBans))
    preview.quorums = JSON.parse(JSON.stringify(this.moderationState.value.quorums))
    const candidate: DatingModerationActionRecord = {
      eventId: '0'.repeat(64),
      eventCreatedAtSec: Math.floor(now / 1000),
      signerPubkey: me,
      payload,
    }
    const check = applyModerationAction(preview, candidate, this.governance.value?.payload ?? null, this.trustedRoots.value)
    if (!check.applied) throw new Error(check.error)
    const template = buildDatingModerationActionTemplate(
      {
        action: payload.action,
        actorPubkey: payload.actorPubkey,
        createdAt: payload.createdAt,
        ...(payload.reportId ? { reportId: payload.reportId } : {}),
        ...(payload.targetType ? { targetType: payload.targetType } : {}),
        ...(payload.targetId ? { targetId: payload.targetId } : {}),
        ...(payload.targetPubkey ? { targetPubkey: payload.targetPubkey } : {}),
        ...(payload.assignedModeratorPubkey ? { assignedModeratorPubkey: payload.assignedModeratorPubkey } : {}),
        ...(payload.category ? { category: payload.category } : {}),
        ...(payload.storeAddress ? { storeAddress: payload.storeAddress } : {}),
        ...(payload.previousState ? { previousState: payload.previousState } : {}),
        ...(payload.resultingState ? { resultingState: payload.resultingState } : {}),
        ...(payload.edits ? { edits: payload.edits } : {}),
        ...(payload.decision ? { decision: payload.decision } : {}),
        ...(payload.durationHours !== undefined ? { durationHours: payload.durationHours } : {}),
        ...(payload.expiresAt !== undefined ? { expiresAt: payload.expiresAt } : {}),
        ...(payload.roleChange ? { roleChange: payload.roleChange } : {}),
        ...(payload.moderatorScopes ? { moderatorScopes: payload.moderatorScopes } : {}),
        ...(payload.suspendedUntil !== undefined ? { suspendedUntil: payload.suspendedUntil } : {}),
        ...(payload.conflictPubkeys ? { conflictPubkeys: payload.conflictPubkeys } : {}),
        reason: payload.reason,
        policy: payload.policy,
      },
      { hashtag: this.hashtag, createdAt: Math.max(nowSec(), 1) },
    )
    const event = this.nostr.sign(template)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `moderation ${payload.action} ${targetType}`)
    if (ok === 0) throw new Error('No relay accepted the moderation action')
    const record = parseDatingModerationActionEvent(event)
    this.actionEvents.set(record.eventId, record)
    this.rebuildModerationState()
    this.notifyActionIfRelevant(record)
    await this.refreshModerationData().catch(() => undefined)
    return record
  }

  private notifyActionIfRelevant(record: DatingModerationActionRecord): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    const p = record.payload
    if (this.lastActionNotify.has(record.eventId)) return
    if (!this.moderationState.value.actions.some((a) => a.eventId === record.eventId)) return
    if (Date.now() - p.createdAt > 24 * 3_600_000) return
    const affectsMe =
      p.targetPubkey === me ||
      (p.targetType === 'post' && p.targetId && p.targetPubkey === me) ||
      (p.action === 'store-ban' && p.targetPubkey === me)
    if (!affectsMe) return
    if (p.targetType === 'dating') return
    this.lastActionNotify.add(record.eventId)
    const title =
      p.action === 'warning'
        ? 'Moderation warning'
        : p.action === 'suspend'
          ? 'Account/profile temporarily suspended'
          : p.action === 'remove'
            ? 'Content/profile removed by moderation'
            : p.action === 'restrict'
              ? 'Profile publishing restricted'
              : p.action === 'store-ban'
                ? 'Store publishing restricted'
                : p.action === 'store-unban'
                  ? 'Store publishing restriction lifted'
                  : p.action === 'appeal-decision'
                    ? `Appeal ${p.decision ?? 'decided'}`
                    : 'Moderation updated'
    pushNotification({
      id: `platform-moderation:${record.eventId}`,
      kind: 'moderation',
      title,
      body: p.reason ? p.reason.slice(0, 220) : 'Open moderation settings to review the decision.',
      href: '#/moderation',
    })
  }

  async addModerationNote(reportId: string, text: string): Promise<DatingModerationNotePayload> {
    const me = this.assertAnyModerator()
    const clean = cleanMultiline(text, 3000)
    if (!clean) throw new Error('Write an internal note first')
    await this.refreshModerationData()
    const reportCase = this.cases.value.find((c) => c.reportId === reportId)
    if (!reportCase) throw new Error('Report not found or outside your moderation scope')
    const reportScopes: ModeratorScope[] = reportCase.targetType === 'dating' ? ['dating'] : platformReportScopes(reportCase.targetType)
    if (!isModeratorForAnyScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, reportScopes, Date.now())) {
      throw new Error(`Your moderator scope does not allow notes on ${reportCase.targetType} reports`)
    }
    const noteId = newDatingId('pnote')
    const now = Date.now()
    const payload = normalizeModerationNotePayload({
      v: 1,
      type: 'dating-moderation-note',
      noteId,
      reportId,
      moderatorPubkey: me,
      text: clean,
      createdAt: now,
    })
    const recipients = moderationRecipientsForScopes(this.governance.value?.payload ?? null, this.trustedRoots.value, reportScopes, now)
    const envelope = await this.sealEnvelope('note', noteId, me, payload, recipients, now)
    const template = buildDatingSealedTemplate({ kind: 'note', envelope }, { hashtag: this.hashtag, createdAt: Math.max(nowSec(), 1) })
    const event = this.nostr.sign(template)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `moderation note ${noteId.slice(0, 12)}…`)
    if (ok === 0) throw new Error('No relay accepted the moderation note')
    this.sealedEvents.set(event.id, { entity: 'note', eventId: event.id, createdAt: now, authorPubkey: me, envelope })
    this.notePayloadCache.set(noteId, payload)
    this.rebuildModerationState()
    return payload
  }

  async getEvidenceDataUrl(reportId: string, fileId: string): Promise<{ name: string; mime: string; dataUrl: string }> {
    const me = this.assertAnyModerator()
    await this.refreshModerationData()
    const payload = this.reportPayloadCache.get(reportId)
    if (!payload) throw new Error('Report details unavailable to your moderator key')
    const report = payload.type === 'platform-report' ? payload : payload
    const scopes = payload.type === 'platform-report' ? platformReportScopes(payload.targetType) : (['dating'] as ModeratorScope[])
    if (!isModeratorForAnyScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, scopes, Date.now())) {
      throw new Error('Your moderator scope does not allow access to this evidence')
    }
    if (Date.now() > report.evidenceRetentionUntil) throw new Error('Evidence retention period has expired for this report')
    const file = report.files.find((f) => f.id === fileId)
    if (!file) throw new Error('Evidence file not found')
    this.evidenceAccessLog.value = [
      ...this.evidenceAccessLog.value,
      { reportId, fileId, moderatorPubkey: me, accessedAt: Date.now() },
    ]
    const blob = await this.decryptEvidenceBlob(file.keyB64, file.blobRef)
    if (!blob || typeof blob.dataUrl !== 'string' || !blob.dataUrl.startsWith('data:')) {
      throw new Error('Invalid decrypted evidence payload')
    }
    return { name: String(blob.name ?? file.name), mime: String(blob.mime ?? file.mime), dataUrl: blob.dataUrl }
  }

  evidenceAccessHistory(reportId?: string): EvidenceAccessAuditRecord[] {
    this.assertAnyModerator()
    return this.evidenceAccessLog.value.filter((r) => !reportId || r.reportId === reportId)
  }

  // ---------------------------------------------------------------------------
  // Escrow / dispute quorum API (ceil(N/2))
  // ---------------------------------------------------------------------------

  disputeQuorum(targetType: 'dispute' | 'escrow', targetId: string): DisputeQuorumEvaluation {
    void this.clock.value
    void this.moderationRevision.value
    return evaluateDisputeQuorum(
      this.moderationState.value,
      this.governance.value?.payload ?? null,
      this.trustedRoots.value,
      targetType,
      targetId,
      Date.now(),
    )
  }

  assertDisputeDecisionAllowed(targetId: string, decision: 'release' | 'refund', targetType: 'dispute' | 'escrow' = 'dispute'): void {
    const status = this.disputeQuorum(targetType, targetId)
    const governance = this.governanceStatus()
    // Legacy single-arbitrator behavior remains when no appointed moderators exist and no
    // governance quorum approvals have been submitted; once governance is active, ceil(N/2)
    // approvals from currently eligible moderators are mandatory.
    if (governance.setupMode && status.approvals.length === 0) return
    if (status.approvals.length > 0 && !status.finalized) {
      throw new Error(
        `Dispute decision requires ceil(N/2) moderator quorum: ${status.requiredApprovals} required, ` +
          `${Math.max(status.counts.release, status.counts.refund)} valid approval(s) currently.`,
      )
    }
    if (!status.finalized) {
      throw new Error(
        `Dispute decision requires ceil(N/2) moderator quorum: ${status.requiredApprovals} approval(s) required from ${status.eligibleModerators.length} eligible moderator(s).`,
      )
    }
    if (status.finalizedDecision !== decision) {
      throw new Error(`Moderator quorum finalized a different decision: ${status.finalizedDecision}`)
    }
  }

  async approveDisputeDecision(
    targetId: string,
    decision: 'release' | 'refund',
    reason: string,
    opts: { targetType?: 'dispute' | 'escrow'; conflictPubkeys?: string[]; reportId?: string } = {},
  ): Promise<DatingModerationActionRecord> {
    const targetType = opts.targetType ?? 'dispute'
    this.assertModeratorForTarget(targetType, 'quorum-approve')
    const status = this.disputeQuorum(targetType, targetId)
    if (status.finalized) throw new Error(`Decision quorum is already finalized: ${status.finalizedDecision}`)
    await this.moderate({
      action: 'quorum-approve',
      targetType,
      targetId,
      decision,
      reason,
      conflictPubkeys: opts.conflictPubkeys,
      ...(opts.reportId ? { reportId: opts.reportId } : {}),
    })
    const updated = this.disputeQuorum(targetType, targetId)
    return this.actionEvents.get(updated.finalizedEventId ?? '') ?? [...this.actionEvents.values()].slice(-1)[0]
  }

  // ---------------------------------------------------------------------------
  // Audit
  // ---------------------------------------------------------------------------

  governanceAuditEntries(): PlatformAuditEntry[] {
    const roots = this.trustedRoots.value
    const sorted = [...this.governanceEvents.values()].sort(
      (a, b) => a.payload.sequence - b.payload.sequence || a.eventCreatedAtSec - b.eventCreatedAtSec || a.eventId.localeCompare(b.eventId),
    )
    // keep only records valid in chain
    const valid: DatingGovernanceEventRecord[] = []
    let prior: DatingGovernancePayload | null = null
    for (const rec of sorted) {
      if (validateGovernanceRecord(rec, roots, prior).valid) {
        valid.push(rec)
        prior = rec.payload
      }
    }
    return valid.map((rec) => ({
      eventId: rec.eventId,
      kind: 'governance-update',
      action: rec.payload.bootstrap ? 'bootstrap-moderator' : 'governance-update',
      actorPubkey: rec.signerPubkey,
      createdAt: rec.payload.updatedAt,
      targetType: 'moderator',
      reason: rec.payload.bootstrap ? 'First moderator bootstrap' : `Governance sequence #${rec.payload.sequence}`,
      policy: 'platform-governance-v1',
      scope: 'governance',
      moderatorScopes: [...ALL_MODERATOR_SCOPES],
      sequence: rec.payload.sequence,
      details: {
        moderators: rec.payload.moderators.map((m) => ({
          pubkey: m.pubkey,
          addedAt: m.addedAt,
          removedAt: m.removedAt,
          scopes: m.scopes ?? ['dating'],
          suspendedAt: m.suspendedAt ?? null,
          suspendedUntil: m.suspendedUntil ?? null,
        })),
      },
    }))
  }

  auditLog(filter: { targetType?: string; targetId?: string; action?: string } = {}): PlatformAuditEntry[] {
    this.assertAnyModerator()
    const out: PlatformAuditEntry[] = []
    for (const rec of this.moderationState.value.actions) {
      const p = rec.payload
      const entry: PlatformAuditEntry = {
        eventId: rec.eventId,
        kind: 'moderation-action',
        action: p.action,
        actorPubkey: p.actorPubkey,
        createdAt: p.createdAt,
        ...(p.targetType ? { targetType: p.targetType } : {}),
        ...(p.targetId ? { targetId: p.targetId } : {}),
        ...(p.targetPubkey ? { targetPubkey: p.targetPubkey } : {}),
        reason: p.reason,
        policy: p.policy,
        ...(p.targetType ? { scope: p.targetType } : {}),
        ...(p.previousState ? { previousState: p.previousState } : {}),
        ...(p.resultingState ? { resultingState: p.resultingState } : {}),
        ...(p.expiresAt !== undefined ? { expiresAt: p.expiresAt } : {}),
        ...(p.reportId ? { reportId: p.reportId } : {}),
        ...(p.appealId ? { appealId: p.appealId } : {}),
        ...(p.decision ? { decision: String(p.decision) } : {}),
        ...(p.roleChange ? { roleChange: p.roleChange } : {}),
        ...(p.moderatorScopes ? { moderatorScopes: p.moderatorScopes } : {}),
      }
      out.push(entry)
    }
    for (const [key, q] of Object.entries(this.moderationState.value.quorums)) {
      if (!q.finalizedDecision) continue
      const [targetType, ...rest] = key.split(':')
      out.push({
        eventId: q.finalizedEventId ?? `quorum-${key}`,
        kind: 'quorum-finalized',
        action: 'quorum-finalized',
        actorPubkey: q.approvals.find((a) => a.eventId === q.finalizedEventId)?.actorPubkey ?? '',
        createdAt: q.finalizedAt ?? Date.now(),
        targetType,
        targetId: rest.join(':'),
        reason: `ceil(N/2) quorum reached`,
        policy: 'platform-governance-v1',
        scope: targetType,
        decision: q.finalizedDecision,
        eligibleModerators: q.eligibleSnapshot,
        requiredApprovals: q.requiredApprovals,
        validApprovals: q.validApprovals,
      })
      void q
    }
    for (const g of this.governanceAuditEntries()) out.push(g)
    for (const e of this.evidenceAccessLog.value) {
      out.push({
        eventId: `evidence-access:${e.reportId}:${e.fileId}:${e.moderatorPubkey}:${e.accessedAt}`,
        kind: 'evidence-access',
        action: 'evidence-access',
        actorPubkey: e.moderatorPubkey,
        createdAt: e.accessedAt,
        targetType: 'report',
        targetId: e.reportId,
        reason: `Viewed evidence file ${e.fileId}`,
        policy: 'moderation-evidence-access-v1',
        scope: 'reports',
      })
    }
    return out
      .filter((e) => !filter.targetType || e.targetType === filter.targetType)
      .filter((e) => !filter.targetId || e.targetId === filter.targetId)
      .filter((e) => !filter.action || e.action === filter.action)
      .sort((a, b) => b.createdAt - a.createdAt || a.eventId.localeCompare(b.eventId))
  }

  myDecisions(pubkey?: string | null): Array<{
    eventId: string
    targetType: string
    targetId: string
    action: string
    reason: string
    createdAt: number
    expiresAt: number | null
    overturned: boolean
  }> {
    void this.clock.value
    void this.moderationRevision.value
    const me = (pubkey ?? this.nostr.pubkey.value)?.toLowerCase()
    if (!me) return []
    return Object.values(this.moderationState.value.decisions)
      .filter((d) => d.targetPubkey === me)
      .map((d) => ({
        eventId: d.eventId,
        targetType: d.targetType ?? 'dating',
        targetId: d.targetId ?? me,
        action: d.action,
        reason: d.reason,
        createdAt: d.createdAt,
        expiresAt: d.modifiedExpiresAt ?? d.expiresAt ?? null,
        overturned: !!d.overturnedBy,
      }))
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  myReports(): Array<{ reportId: string; targetType: PlatformReportTargetType; targetId: string; category: PlatformReportCategory; categoryLabel: string; createdAt: number; status: string; statusLabel: string }> {
    void this.moderationRevision.value
    return [...this.localReports.values()].map((r) => {
      const c = this.cases.value.find((x) => x.reportId === r.reportId)
      return {
        ...r,
        categoryLabel: PLATFORM_REPORT_CATEGORY_LABELS[r.category],
        status: c?.status ?? 'pending',
        statusLabel: c?.statusLabel ?? 'Pending',
      }
    })
  }

  restrictionsFor(pubkey?: string | null): {
    profile: DatingEnforcementState
    storeBans: StorePublishBanState[]
    canPublish: boolean
    blockingReason: string
  } {
    const pk = (pubkey ?? this.nostr.pubkey.value)?.toLowerCase() ?? ''
    const profile = this.profileEnforcement(pk)
    const storeBans = this.storeBansFor(pk)
    const canPublish = !(profile.removed || profile.suspended || profile.restricted) && storeBans.length === 0
    return {
      profile,
      storeBans,
      canPublish,
      blockingReason:
        profile.removed || profile.suspended || profile.restricted
          ? profile.blockingReason
          : storeBans.length
            ? `Store publishing restriction: ${storeBans[0].reason}`
            : '',
    }
  }

  canModerateTarget(targetType: ModerationTargetType, pubkey?: string | null): boolean {
    const pk = (pubkey ?? this.nostr.pubkey.value)?.toLowerCase()
    if (!pk) return false
    return isModeratorForAnyScopeAt(
      this.governance.value?.payload ?? null,
      this.trustedRoots.value,
      pk,
      platformReportScopes(targetType),
      Date.now(),
    )
  }

  evidenceAccessLogRef(): EvidenceAccessAuditRecord[] {
    return [...this.evidenceAccessLog.value]
  }

  async refreshCases(): Promise<void> {
    await this.refreshModerationData()
    this.rebuildModerationState()
  }

  // Retained for compatibility with Dating service categories helper usage.
  platformReportCategories(): Array<{ category: PlatformReportCategory; label: string }> {
    return PLATFORM_REPORT_CATEGORIES.map((category) => ({ category, label: PLATFORM_REPORT_CATEGORY_LABELS[category] }))
  }

}

function normalizeGovernanceForService(payload: DatingGovernancePayload): DatingGovernancePayload {
  return JSON.parse(JSON.stringify(payload)) as DatingGovernancePayload
}

function shortPubkey(pk: string): string {
  if (!pk) return '—'
  return pk.length > 16 ? `${pk.slice(0, 8)}…${pk.slice(-4)}` : pk
}

export const platformModerationService = new PlatformModerationService(defaultNostr)
