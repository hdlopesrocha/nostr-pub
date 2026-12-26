/**
 * Nostr Dating service: event-sourced profiles, discovery, likes/matches,
 * encrypted match communication, reporting, moderation, appeals and governance.
 *
 * All "backend" behavior happens through signed Nostr events on existing relays
 * and local verification/reducers (the repository is serverless). Sensitive
 * payloads are encrypted client-side (AES-256-GCM / NIP-44); private keys never
 * leave the browser and are never transmitted.
 */
import { computed, ref, watch } from 'vue'
import { getEventHash, generateSecretKey, getPublicKey, type Event } from 'nostr-tools'
import { createRumor, createSeal, createWrap, unwrapEvent } from 'nostr-tools/nip59'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag, nowSec, verifySignedEvent } from './protocol'
import { messengerService, type IncomingDatingLetter } from './messengerService'
import { pushNotification } from './notifications'
import { TIMINGS } from './timings'
import { describeError } from './ui'
import { haversineKm } from './geo'
import { platformModerationService } from './platformModerationService'
import {
  ALL_MODERATOR_SCOPES,
  DATING_LIMITS,
  DATING_REPORT_CATEGORY_LABELS,
  DATING_REPORT_STATUS_LABELS,
  buildDiscoverableCard,
  buildDatingBlobChunkTemplate,
  buildDatingGovernanceTemplate,
  buildDatingModerationActionTemplate,
  buildDatingPrivateTemplate,
  buildDatingProfileTemplate,
  buildDatingSealedTemplate,
  candidateMatchesPreferences,
  compatibilitySummary,
  computeDatingCompatibility,
  defaultDatingPreferences,
  defaultDatingSettings,
  isDatingReportCategory,
  isDatingVisibility,
  newDatingProfileId,
  normalizeAppealPayload,
  normalizeDatingCard,
  normalizeDatingLetter,
  normalizeDatingMessagePayload,
  normalizeModerationNotePayload,
  normalizePreferences,
  normalizePrivateProfile,
  normalizePrivateState,
  normalizeSettings,
  normalizeModerationActionPayload,
  normalizeReportPayload,
  normalizeSealedEnvelope,
  normalizeTombstone,
  requirePubkey,
  parseDatingBlobChunkEvent,
  parseDatingGovernanceEvent,
  parseDatingModerationActionEvent,
  parseDatingPrivateEvent,
  parseDatingProfileEvent,
  parseDatingSealedEvent,
  type DatingAppealPayload,
  type DatingCardTombstone,
  type DatingDiscoverableCard,
  type DatingEvidenceFile,
  type DatingGovernancePayload,
  type DatingLetter,
  type DatingMessagePayload,
  type DatingModerationActionPayload,
  type DatingModerationActionRecord,
  type DatingModerationNotePayload,
  type DatingOutgoingLikeRecord,
  type DatingPendingPsiSession,
  type DatingPendingMatchConfirmation,
  type DatingPendingPsiAck,
  type DatingPhotoEntry,
  type DatingPhotoVisibility,
  type DatingPreferences,
  type DatingPrivateProfile,
  type DatingPrivateState,
  type DatingReportCategory,
  type DatingReportPayload,
  type DatingReportStatus,
  type DatingSealedEnvelope,
  type DatingSettings,
  type DatingVisibility,
  type ModeratorScope,
  type ModerationActionCategory,
} from './datingProtocol'
import {
  decryptDatingBlob,
  decryptDatingJson,
  decryptDirectoryJson,
  decryptMatchBox,
  decryptSelfJson,
  deriveMatchId,
  encryptDatingBlob,
  encryptDatingJson,
  encryptDirectoryJson,
  encryptMatchBox,
  encryptSelfJson,
  generateDatingKey,
  newDatingId,
  type EncryptedBlobRef,
} from './datingCrypto'
import { coarsenGeo, prepareDatingEvidenceImage, prepareDatingImage, prepareDatingMessageAttachment } from './datingMedia'
import {
  DATING_PSI_PROTOCOL,
  DATING_PSI_TTL_MS,
  DATING_PSI_MAX_LOVES,
  DATING_PSI_RATE_LIMIT_PER_MINUTE,
  DATING_PSI_RUMOR_KIND,
  blindEvaluateLoveToken,
  blindLovePairTag,
  buildLoveTokenBucket,
  constantTimeEqualBytes,
  deriveLoveOprfKeys,
  deriveLovePairTag,
  evaluateLoveToken,
  finalizeLoveToken,
  loveTokenInBucket,
  normalizeDatingPsiMatchAck,
  normalizeDatingPsiMatchConfirm,
  normalizeDatingPsiRequest,
  normalizeDatingPsiResponse,
  psiRequestExpired,
  psiRequestHash,
  validateWrappedPsiRumor,
  type DatingPsiRequest,
  type DatingPsiResponse,
} from './datingPsi'
import { b64ToBytes, bytesToB64, bytesToHex, hexToBytes } from './crypto'
import { proveAgeOver18, validateAgeEvidence, ageYearsAt, parseBirthDate } from './datingZk'
import {
  addModeratorToGovernance,
  applyModerationAction,
  createDatingModerationState,
  enforcementForPubkey,
  isDatingInteractionBlocked,
  isModeratorForScopeAt,
  moderationRecipientsForScopes,
  pickLatestGovernance,
  registerAppeal,
  registerReport,
  removeModeratorFromGovernance,
  restoreModeratorInGovernance,
  suspendModeratorInGovernance,
  validateGovernanceRecord,
  type DatingAppealState,
  type DatingEnforcementDecision,
  type DatingEnforcementState,
  type DatingGovernanceEventRecord,
  type DatingGovernanceSnapshot,
  type DatingModerationState,
  type DatingReportCase,
} from './datingGovernance'

/**
 * Production default first moderator / trust anchor
 * (npub1vllnekxk2gqhmahcspn90n95a2plr3ldc2t8jk9r23vlj550lzzqfycvmr); override via env/local settings/API.
 */
export const DEFAULT_DATING_GOVERNANCE_ROOTS = ['67ff3cd8d652017df6f8806657ccb4ea83f1c7edc2967958a35459f9528ff884']

const ROOTS_STORAGE_KEY = 'nw.v1.dating.governanceRoots'
const AGE_ISSUERS_STORAGE_KEY = 'nw.v1.dating.ageIssuers'
const PRIVATE_CACHE_PREFIX = 'nw.v1.dating.private.'

function privateCacheKey(pubkey: string): string {
  return `${PRIVATE_CACHE_PREFIX}${pubkey}`
}

function parseRootList(raw: unknown): string[] {
  let list: unknown[] = []
  if (Array.isArray(raw)) list = raw
  else if (typeof raw === 'string') list = raw.split(/[\s,]+/)
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const pk = item.trim().toLowerCase()
    if (/^[0-9a-f]{64}$/.test(pk) && !out.includes(pk)) out.push(pk)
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
    const q = parseRootList(params.get('datingGovernanceRoots') ?? params.get('datingGovernanceRoot') ?? '')
    if (q.length) return q
  } catch {
    /* ignore */
  }
  return [...DEFAULT_DATING_GOVERNANCE_ROOTS]
}

function loadConfiguredAgeIssuers(): string[] {
  try {
    const stored = localStorage.getItem(AGE_ISSUERS_STORAGE_KEY)
    if (stored) {
      const parsed = JSON.parse(stored)
      const list = Array.isArray(parsed) ? parsed.map((x) => String(x).toLowerCase()) : []
      const filtered = list.filter((x) => /^0[23][0-9a-f]{64}$/.test(x))
      if (filtered.length) return filtered
    }
  } catch {
    /* ignore */
  }
  const envRaw = (import.meta.env.VITE_DATING_AGE_ISSUERS as string | undefined) ?? ''
  const envList = envRaw
    .split(/[\s,]+/)
    .map((x) => x.trim().toLowerCase())
    .filter((x) => /^0[23][0-9a-f]{64}$/.test(x))
  return [...new Set(envList)]
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

export interface DatingIncomingLike {
  likeId: string
  fromPubkey: string
  createdAt: number
  profileUpdatedAt: number
  dismissed?: boolean
}

export interface DatingMessage {
  id: string
  matchId: string
  fromPubkey: string
  toPubkey: string
  fromMe: boolean
  text: string
  attachment?: DatingMessagePayload['attachment']
  createdAt: number
  keyEpoch: number
  status: 'sending' | 'sent' | 'failed'
}

export interface DatingLoveState {
  pubkey: string
  self: boolean
  loved: boolean
  likeId: string | null
  sentAt: number | null
  matched: boolean
  matchId: string | null
  blocked: boolean
  hasDatingProfile: boolean
  targetAvailable: boolean
  canLike: boolean
  canRemoveLove: boolean
  reason: string
}

export interface DatingOutgoingLoveView {
  likeId: string
  peerPubkey: string
  sentAt: number
  matched: boolean
  matchId: string | null
  card: DatingDiscoverableCard | null
}

export interface DatingReceivedLoveView extends DatingIncomingLike {
  matched: boolean
  matchId: string | null
  card: DatingDiscoverableCard | null
}

export interface DatingDiscoveryItem {
  card: DatingDiscoverableCard
  compatibility: ReturnType<typeof computeDatingCompatibility>
  compatibilitySummary: string
  distanceKm: number | null
}

export interface DatingDiscoveryResult {
  items: DatingDiscoveryItem[]
  total: number
  offset: number
  limit: number
  hasMore: boolean
}

export interface DatingMatchView {
  match: DatingPrivateState['matches'][number]
  peerCard: DatingDiscoverableCard | null
  messages: DatingMessage[]
  unread: number
  enforcement: DatingEnforcementState | null
  blocked: boolean
}

export interface DatingModerationActionView {
  eventId: string
  action: string
  actorPubkey: string
  createdAt: number
  reason: string
  policy: string
  category?: ModerationActionCategory
  durationHours?: number
  expiresAt?: number
  decision?: string
  targetDecisionEventId?: string
  assignedModeratorPubkey?: string
  targetPubkey?: string
  reportId?: string
  appealId?: string
}

export interface DatingModerationNoteView extends DatingModerationNotePayload {
  eventId: string
}

export interface DatingAppealModerationView {
  appealId: string
  eventId: string
  appellantPubkey: string
  targetDecisionEventId: string
  explanation: string
  files: DatingEvidenceFile[]
  createdAt: number
  status: DatingAppealState['status']
  assignedModeratorPubkey: string | null
  reviewerPubkey: string | null
  outcome: DatingAppealState['outcome']
  outcomeReason: string
  decidedAt: number | null
  originalModeratorPubkey: string | null
  originalAction: DatingEnforcementDecision['action'] | null
}

export interface DatingModerationCaseView {
  reportId: string
  eventId: string
  createdAt: number
  reporterPubkey: string
  targetPubkey: string
  category: DatingReportCategory
  categoryLabel: string
  description: string
  context?: string
  matchId?: string | null
  selectedMessages: DatingReportPayload['selectedMessages']
  files: DatingEvidenceFile[]
  evidenceRetentionUntil: number
  evidenceExpired: boolean
  status: DatingReportStatus
  statusLabel: string
  assignedModeratorPubkey: string | null
  actions: DatingModerationActionView[]
  internalNotes: DatingModerationNoteView[]
  appeals: DatingAppealModerationView[]
  targetProfile: DatingDiscoverableCard | null
  targetEnforcement: DatingEnforcementState | null
  reportCount24h: number
  possibleCoordinatedReporting: boolean
}

export interface DatingProfileInput {
  displayName: string
  dateOfBirth: string
  bio?: string
  locationLabel?: string
  approxLocation?: { lat: number; lng: number } | null
  languages?: string[]
  interests?: string[]
  hobbies?: string[]
  lifestyle?: string[]
  occupation?: string
  personalInfo?: string
  visibility?: DatingVisibility
  fieldVisibility?: Partial<DatingPrivateProfile['fieldVisibility']>
  ageCredential?: DatingPrivateProfile['ageCredential']
}

export interface DatingReportInput {
  targetPubkey: string
  category: DatingReportCategory
  description: string
  context?: string
  matchId?: string | null
  selectedMessageIds?: string[]
  evidenceFiles?: Array<{ name: string; mime: string; dataUrl: string; kind?: 'image' | 'file' }>
}

export interface DatingModerationActionInput {
  action: DatingModerationActionPayload['action']
  reportId?: string
  appealId?: string
  targetPubkey?: string
  assignedModeratorPubkey?: string
  category?: DatingReportCategory
  reason?: string
  policy?: string
  durationHours?: number
  expiresAt?: number
  decision?: DatingModerationActionPayload['decision']
  targetDecisionEventId?: string
}

export class DatingService {
  readonly loading = ref(true)
  readonly ready = ref(false)
  readonly error = ref('')
  readonly clock = ref(Date.now())
  readonly privateState = ref<DatingPrivateState>(normalizePrivateState({}))
  readonly cards = ref<Record<string, DatingDiscoverableCard>>({})
  readonly tombstones = ref<Record<string, DatingCardTombstone>>({})
  readonly messages = ref<DatingMessage[]>([])
  readonly governance = ref<DatingGovernanceSnapshot | null>(null)
  readonly moderationState = ref<DatingModerationState>(createDatingModerationState())
  readonly trustedRoots = ref<string[]>(loadConfiguredRoots())
  readonly trustedAgeIssuers = ref<string[]>(loadConfiguredAgeIssuers())
  readonly moderationRevision = ref(0)
  readonly profile = computed(() => this.privateState.value.profile)
  readonly matches = computed(() => this.privateState.value.matches)
  readonly blocked = computed(() => this.privateState.value.blocked)
  readonly preferences = computed(() => this.privateState.value.preferences)
  readonly settings = computed(() => this.privateState.value.settings)
  readonly isModerator = computed(() => {
    void this.clock.value
    void this.moderationRevision.value
    const me = this.nostr.pubkey.value
    return !!me && isModeratorForScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, 'dating', Date.now())
  })
  readonly reports = computed(() => this.privateState.value.reports)

  private readonly nostr: NostrService
  private started = false
  private hashtag = ''
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private unsubscribeLetters: (() => void) | null = null
  private psiUnsub: (() => void) | null = null
  private stopPsiWatch: (() => void) | null = null
  private seenPsiWraps = new Set<string>()
  private psiRequestTimes: number[] = []
  private psiFlushBusy = false
  private clockTimer: ReturnType<typeof setInterval> | null = null
  private rootsListener: ((ev: globalThis.Event) => void) | null = null
  private seenEvents = new Set<string>()
  private profileEventMs = new Map<string, number>()
  private governanceEvents = new Map<string, DatingGovernanceEventRecord>()
  private actionEvents = new Map<string, DatingModerationActionRecord>()
  private reportEvents = new Map<string, { eventId: string; createdAt: number; authorPubkey: string; envelope: DatingSealedEnvelope }>()
  private appealEvents = new Map<string, { eventId: string; createdAt: number; authorPubkey: string; envelope: DatingSealedEnvelope }>()
  private noteEvents = new Map<string, { eventId: string; createdAt: number; authorPubkey: string; envelope: DatingSealedEnvelope }>()
  private reportPayloadCache = new Map<string, DatingReportPayload>()
  private appealPayloadCache = new Map<string, DatingAppealPayload>()
  private notePayloadCache = new Map<string, DatingModerationNotePayload>()
  private messageMap = new Map<string, DatingMessage>()
  private pendingMatchProfiles = new Map<string, DatingDiscoverableCard>()
  private photoCache = new Map<string, { previewDataUrl: string; thumbDataUrl: string; width: number; height: number; mime: string }>()
  private lastPrivateEventSec = 0
  private lastProfilePublishSec = 0
  private lastPrivateRelaySec = 0
  private notifiedActions = new Set<string>()
  private privateStateWriteChain: Promise<void> = Promise.resolve()
  private bootstrapDone = false

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.hashtag = this.nostr.hashtag.value
    this.trustedRoots.value = loadConfiguredRoots()
    this.trustedAgeIssuers.value = loadConfiguredAgeIssuers()
    this.loadCachedPrivateState()
    this.unsubscribeLetters = messengerService.onDatingLetter((input) => {
      void this.onDatingLetter(input)
    })
    this.resubscribe()
    this.stopPsiWatch = watch(
      () => this.currentState().pendingPsiSessions.map((session) => session.sessionPubkey).sort().join(','),
      () => {
        if (this.started) this.setupPsiSubscription()
      },
    )
    this.clockTimer = setInterval(() => {
      this.clock.value = Date.now()
    }, 1000)
    if (typeof window !== 'undefined') {
      this.rootsListener = (ev: globalThis.Event) => {
        const detail = (ev as CustomEvent).detail
        const nextRoots = detail !== undefined ? parseRootList(detail) : loadConfiguredRoots()
        this.applyGovernanceRoots(nextRoots)
      }
      window.addEventListener('nw:governance-roots-changed', this.rootsListener)
    }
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
        this.seenEvents.clear()
        this.seenPsiWraps.clear()
        this.psiRequestTimes = []
        this.cards.value = {}
        this.tombstones.value = {}
        this.govReset()
        this.loadCachedPrivateState()
        this.resubscribe()
      },
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.unsubscribeLetters?.()
    this.unsubscribeLetters = null
    this.psiUnsub?.()
    this.psiUnsub = null
    this.stopPsiWatch?.()
    this.stopPsiWatch = null
    this.stopWatch?.()
    this.stopIdentityWatch?.()
    this.stopWatch = null
    this.stopIdentityWatch = null
    if (this.clockTimer) clearInterval(this.clockTimer)
    this.clockTimer = null
    if (this.rootsListener && typeof window !== 'undefined') {
      window.removeEventListener('nw:governance-roots-changed', this.rootsListener)
      this.rootsListener = null
    }
  }

  private govReset(): void {
    this.governanceEvents.clear()
    this.governance.value = null
    this.actionEvents.clear()
    this.reportEvents.clear()
    this.appealEvents.clear()
    this.noteEvents.clear()
    this.reportPayloadCache.clear()
    this.appealPayloadCache.clear()
    this.notePayloadCache.clear()
    this.moderationState.value = createDatingModerationState()
    this.moderationRevision.value++
  }

  private loadCachedPrivateState(): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) {
      this.privateState.value = normalizePrivateState({})
      return
    }
    try {
      const raw = localStorage.getItem(privateCacheKey(me))
      if (!raw) {
        this.privateState.value = normalizePrivateState({})
        this.lastPrivateEventSec = 0
        this.lastPrivateRelaySec = 0
        return
      }
      const cached = JSON.parse(raw) as { createdAtSec?: unknown; content?: unknown }
      if (cached && typeof cached.content === 'string') {
        const state = normalizePrivateState(decryptSelfJson(this.nostr, cached.content))
        this.privateState.value = state
        this.lastPrivateEventSec = typeof cached.createdAtSec === 'number' ? Math.floor(cached.createdAtSec) : Math.floor(state.updatedAt / 1000)
        this.lastPrivateRelaySec = this.lastPrivateEventSec
      }
    } catch {
      this.privateState.value = normalizePrivateState({})
    }
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.seenEvents.clear()
    this.cards.value = {}
    this.tombstones.value = {}
    this.profileEventMs.clear()
    this.messageMap.clear()
    this.messages.value = []
    this.govReset()
    this.loading.value = true
    this.ready.value = false
    if (!this.started) return
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    const hashtag = (this.hashtag = this.nostr.hashtag.value)
    const filters: Parameters<NostrService['subscribe']>[0] = [
      { kinds: [KINDS.DATING_PROFILE], '#t': [hashtag], limit: 500 },
      { kinds: [KINDS.DATING_GOVERNANCE, KINDS.DATING_MODERATION_ACTION, KINDS.DATING_REPORT, KINDS.DATING_APPEAL, KINDS.DATING_MODERATION_NOTE], '#t': [hashtag] },
      { kinds: [KINDS.DATING_PRIVATE], authors: [me], '#t': [hashtag] },
    ]
    this.unsub = this.nostr.subscribe(filters, {
      onevent: (event) => {
        void this.onNostrEvent(event)
      },
      oneose: () => {
        this.loading.value = false
        this.ready.value = true
        void this.bootstrap()
      },
      onclose: (reasons) => {
        this.loading.value = false
        if (reasons.length) this.nostr.log('warn', 'dating', `Dating subscription closed on ${reasons.length} relay(s)`)
      },
    })
    this.setupPsiSubscription()
  }

  private setupPsiSubscription(): void {
    this.psiUnsub?.()
    this.psiUnsub = null
    if (!this.started) return
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    const sessionPubkeys = this.currentState().pendingPsiSessions.map((session) => session.sessionPubkey)
    const recipients = [...new Set([me, ...sessionPubkeys])]
    this.psiUnsub = this.nostr.subscribe(
      [{ kinds: [KINDS.GIFT_WRAP], '#p': recipients, limit: 300 }],
      {
        onevent: (event) => {
          void this.onPsiGiftWrap(event)
        },
        oneose: () => {
          void this.flushPendingPsi()
        },
        onclose: () => undefined,
      },
    )
  }

  private async bootstrap(): Promise<void> {
    if (this.bootstrapDone) return
    this.bootstrapDone = true
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    try {
      const events = await this.nostr.fetchEvents(
        { kinds: [KINDS.DATING_PRIVATE], authors: [me], '#t': [this.hashtag] },
        { timeoutMs: 4500 },
      )
      const latest = events.sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id))[0]
      if (latest) await this.indexPrivateEvent(latest)
    } catch {
      /* subscription will still deliver */
    }
  }

  refresh(): void {
    this.bootstrapDone = false
    this.resubscribe()
  }

  configureGovernanceRoots(roots: string[]): string[] {
    const raw = Array.isArray(roots) ? roots : [roots]
    const normalized = parseRootList(raw)
    if (raw.length > 0 && !normalized.length) throw new Error('Add at least one valid governance root public key')
    this.applyGovernanceRoots(normalized)
    try {
      localStorage.setItem(ROOTS_STORAGE_KEY, JSON.stringify(normalized))
    } catch {
      /* ignore */
    }
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('nw:governance-roots-changed', { detail: normalized }))
      } catch {
        /* ignore */
      }
    }
    return normalized
  }

  private applyGovernanceRoots(normalized: string[]): void {
    this.trustedRoots.value = normalized
    const latest = pickLatestGovernance([...this.governanceEvents.values()], normalized)
    this.governance.value = latest
    this.rebuildModerationState()
    void this.refreshModerationData().catch(() => undefined)
  }

  configureAgeIssuers(issuers: string[]): string[] {
    const normalized = [...new Set(issuers.map((x) => x.trim().toLowerCase()).filter((x) => /^0[23][0-9a-f]{64}$/.test(x)))]
    this.trustedAgeIssuers.value = normalized
    try {
      localStorage.setItem(AGE_ISSUERS_STORAGE_KEY, JSON.stringify(normalized))
    } catch {
      /* ignore */
    }
    return normalized
  }

  // -------------------------------------------------------------------------
  // Event indexing
  // -------------------------------------------------------------------------

  private async onNostrEvent(event: Event): Promise<void> {
    if (!this.started || this.seenEvents.has(event.id)) return
    if (!hasHashtag(event, this.hashtag)) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    this.seenEvents.add(event.id)
    if (this.seenEvents.size > 2500) {
      const first = this.seenEvents.values().next().value
      if (first !== undefined) this.seenEvents.delete(first)
    }
    try {
      if (event.kind === KINDS.DATING_PROFILE) await this.indexProfileEvent(event)
      else if (event.kind === KINDS.DATING_PRIVATE) await this.indexPrivateEvent(event)
      else if (event.kind === KINDS.DATING_GOVERNANCE) await this.indexGovernanceEvent(event)
      else if (event.kind === KINDS.DATING_MODERATION_ACTION) await this.indexModerationActionEvent(event)
      else if (event.kind === KINDS.DATING_REPORT || event.kind === KINDS.DATING_APPEAL || event.kind === KINDS.DATING_MODERATION_NOTE) {
        await this.indexSealedEvent(event)
      }
    } catch (err) {
      this.nostr.log('warn', 'dating', `Ignored malformed Dating event kind ${event.kind}: ${describeError(err)}`)
    }
  }

  private async indexProfileEvent(event: Event): Promise<void> {
    const record = parseDatingProfileEvent(event)
    const previousMs = this.profileEventMs.get(record.pubkey) ?? 0
    if (record.createdAt < previousMs) return
    let decrypted: unknown
    try {
      decrypted = await decryptDirectoryJson(this.hashtag, record.content)
    } catch {
      return
    }
    const rec = decrypted && typeof decrypted === 'object' ? (decrypted as Record<string, unknown>) : null
    if (!rec) return
    if (rec.type === 'dating-card') {
      let card: DatingDiscoverableCard
      try {
        card = normalizeDatingCard(rec)
      } catch {
        return
      }
      if (card.pubkey !== record.pubkey) return
      if (card.visibility !== 'discoverable') return
      const evidence = validateAgeEvidence(card.ageProof, card.ageCredential, {
        subjectPubkey: card.pubkey,
        trustedIssuers: this.trustedAgeIssuers.value,
      })
      if (!evidence.valid) {
        this.nostr.log('warn', 'dating', `Ignored Dating card with invalid age proof for ${card.pubkey.slice(0, 8)}…`)
        return
      }
      this.profileEventMs.set(record.pubkey, record.createdAt)
      const nextCards = { ...this.cards.value, [record.pubkey]: card }
      this.cards.value = nextCards
      const nextTombs = { ...this.tombstones.value }
      delete nextTombs[record.pubkey]
      this.tombstones.value = nextTombs
    } else if (rec.type === 'dating-tombstone') {
      let tomb: DatingCardTombstone
      try {
        tomb = normalizeTombstone(rec)
      } catch {
        return
      }
      if (tomb.pubkey !== record.pubkey || !tomb.profileId) return
      this.profileEventMs.set(record.pubkey, record.createdAt)
      const nextTombs = { ...this.tombstones.value, [record.pubkey]: tomb }
      this.tombstones.value = nextTombs
      const nextCards = { ...this.cards.value }
      delete nextCards[record.pubkey]
      this.cards.value = nextCards
    }
  }

  private async indexPrivateEvent(event: Event): Promise<void> {
    const record = parseDatingPrivateEvent(event)
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me || record.pubkey !== me) return
    if (record.createdAtSec <= this.lastPrivateRelaySec) return
    let incoming: DatingPrivateState
    try {
      incoming = normalizePrivateState(decryptSelfJson(this.nostr, record.content))
    } catch {
      return
    }
    this.lastPrivateRelaySec = record.createdAtSec
    const current = this.privateState.value
    if (current.updatedAt > incoming.updatedAt + 500 && this.lastPrivateEventSec > record.createdAtSec) return
    this.privateState.value = incoming
    this.lastPrivateEventSec = Math.max(this.lastPrivateEventSec, record.createdAtSec)
    try {
      localStorage.setItem(privateCacheKey(me), JSON.stringify({ createdAtSec: record.createdAtSec, content: record.content }))
    } catch {
      /* ignore */
    }
    this.setupPsiSubscription()
    void this.flushPendingPsi()
  }

  private async indexGovernanceEvent(event: Event): Promise<void> {
    const record = parseDatingGovernanceEvent(event)
    const candidate: DatingGovernanceEventRecord = {
      eventId: record.id,
      signerPubkey: record.pubkey,
      eventCreatedAtSec: record.createdAtSec,
      payload: record.payload,
    }
    // Keep valid/invalid candidates indexed and let the deterministic chain picker validate
    // them together: rootless governance sequences can arrive out of relay order.
    this.governanceEvents.set(candidate.eventId, candidate)
    const latest = pickLatestGovernance([...this.governanceEvents.values()], this.trustedRoots.value)
    if (!latest) {
      const prior = pickLatestGovernance(
        [...this.governanceEvents.values()].filter((r) => r.eventId !== candidate.eventId),
        this.trustedRoots.value,
      )?.payload ?? null
      const validation = validateGovernanceRecord(candidate, this.trustedRoots.value, prior)
      if (!validation.valid) {
        this.nostr.log('warn', 'dating', `Ignored governance event: ${validation.error}`)
      }
      return
    }
    if (latest.eventId === this.governance.value?.eventId) return
    this.governance.value = latest
    this.rebuildModerationState()
    await this.refreshModerationData().catch(() => undefined)
  }

  private async indexModerationActionEvent(event: Event): Promise<void> {
    const record = parseDatingModerationActionEvent(event)
    this.actionEvents.set(record.eventId, record)
    this.rebuildModerationState()
    if (this.moderationState.value.actions.some((a) => a.eventId === record.eventId)) {
      this.notifyIfActionAffectsMe(record)
    }
    await this.refreshModerationData().catch(() => undefined)
  }

  private async indexSealedEvent(event: Event): Promise<void> {
    const parsed = parseDatingSealedEvent(event)
    const entry = { eventId: parsed.eventId, createdAt: event.created_at * 1000, authorPubkey: parsed.authorPubkey, envelope: parsed.envelope }
    if (parsed.entity === 'report') {
      this.reportEvents.set(parsed.envelope.id, entry)
      registerReport(this.moderationState.value, { reportId: parsed.envelope.id, createdAt: entry.createdAt })
    } else if (parsed.entity === 'appeal') {
      this.appealEvents.set(parsed.envelope.id, entry)
      registerAppeal(this.moderationState.value, {
        appealId: parsed.envelope.id,
        appellantPubkey: parsed.envelope.authorPubkey,
        targetDecisionEventId: '',
        createdAt: entry.createdAt,
      })
    } else {
      this.noteEvents.set(parsed.envelope.id, entry)
    }
    this.rebuildModerationState()
    await this.refreshModerationData().catch(() => undefined)
  }

  private rebuildModerationState(): void {
    const governancePayload = this.governance.value?.payload ?? null
    const state = createDatingModerationState()
    for (const [reportId, entry] of this.reportEvents) {
      const payload = this.reportPayloadCache.get(reportId)
      registerReport(state, { reportId, createdAt: entry.createdAt, targetPubkey: payload?.targetPubkey ?? null })
    }
    // Own reports/appeals are known locally even before their relay echo arrives.
    for (const summary of this.privateState.value.reports) {
      registerReport(state, { reportId: summary.reportId, createdAt: summary.createdAt, targetPubkey: summary.targetPubkey })
    }
    for (const [appealId, entry] of this.appealEvents) {
      const payload = this.appealPayloadCache.get(appealId)
      const own = this.privateState.value.appeals.find((a) => a.appealId === appealId)
      registerAppeal(state, {
        appealId,
        appellantPubkey: payload?.appellantPubkey ?? entry.authorPubkey,
        targetDecisionEventId: payload?.targetDecisionEventId ?? own?.targetDecisionEventId ?? '',
        createdAt: entry.createdAt,
      })
    }
    for (const own of this.privateState.value.appeals) {
      registerAppeal(state, {
        appealId: own.appealId,
        appellantPubkey: this.nostr.pubkey.value.toLowerCase(),
        targetDecisionEventId: own.targetDecisionEventId,
        createdAt: own.createdAt,
      })
    }
    const sorted = [...this.actionEvents.values()].sort(
      (a, b) => a.payload.createdAt - b.payload.createdAt || a.eventId.localeCompare(b.eventId),
    )
    for (const action of sorted) {
      const result = applyModerationAction(state, action, governancePayload, this.trustedRoots.value)
      if (!result.applied) {
        this.nostr.log('warn', 'dating', `Ignored unauthorized/invalid Dating moderation action ${action.eventId.slice(0, 10)}…: ${result.error}`)
      }
    }
    this.moderationState.value = state
    this.moderationRevision.value++
  }

  private async openSealedEnvelope(envelope: DatingSealedEnvelope): Promise<{ keyB64: string; payload: unknown }> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!isModeratorForScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, 'dating', Date.now())) {
      throw new Error('Only active Dating moderators can decrypt moderation envelopes')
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
    if (!recipients.length) throw new Error('No active Dating moderation authority is configured')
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

  async refreshModerationData(): Promise<void> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) return
    if (!isModeratorForScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, 'dating', Date.now())) {
      this.reportPayloadCache.clear()
      this.appealPayloadCache.clear()
      this.notePayloadCache.clear()
      this.rebuildModerationState()
      return
    }
    for (const [reportId, entry] of this.reportEvents) {
      if (this.reportPayloadCache.has(reportId)) continue
      if (!entry.envelope.recipients.some((r) => r.pubkey === me)) continue
      try {
        const { payload } = await this.openSealedEnvelope(entry.envelope)
        const report = normalizeReportPayload(payload)
        if (report.reportId !== reportId || report.reporterPubkey !== entry.authorPubkey) continue
        this.reportPayloadCache.set(reportId, report)
      } catch {
        /* not decryptable by this moderator */
      }
    }
    for (const [appealId, entry] of this.appealEvents) {
      if (this.appealPayloadCache.has(appealId)) continue
      if (!entry.envelope.recipients.some((r) => r.pubkey === me)) continue
      try {
        const { payload } = await this.openSealedEnvelope(entry.envelope)
        const appeal = normalizeAppealPayload(payload)
        if (appeal.appealId !== appealId || appeal.appellantPubkey !== entry.authorPubkey) continue
        this.appealPayloadCache.set(appealId, appeal)
      } catch {
        /* not decryptable */
      }
    }
    for (const [noteId, entry] of this.noteEvents) {
      if (this.notePayloadCache.has(noteId)) continue
      if (!entry.envelope.recipients.some((r) => r.pubkey === me)) continue
      try {
        const { payload } = await this.openSealedEnvelope(entry.envelope)
        const note = normalizeModerationNotePayload(payload)
        if (note.noteId !== noteId || note.moderatorPubkey !== entry.authorPubkey) continue
        this.notePayloadCache.set(noteId, note)
      } catch {
        /* not decryptable */
      }
    }
    this.rebuildModerationState()
  }

  private notifyIfActionAffectsMe(record: DatingModerationActionRecord): void {
    const p = record.payload
    const me = this.nostr.pubkey.value.toLowerCase()
    if (p.targetPubkey !== me) return
    if (this.notifiedActions.has(record.eventId)) return
    if (Date.now() - p.createdAt > 24 * 3_600_000) return
    if (p.action === 'warning' || p.action === 'suspend' || p.action === 'remove' || p.action === 'restrict') {
      this.notifiedActions.add(record.eventId)
      if (!this.privateState.value.settings.notifyModeration) return
      const label =
        p.action === 'warning'
          ? 'Moderation warning'
          : p.action === 'suspend'
            ? 'Dating profile suspended'
            : p.action === 'remove'
              ? 'Dating profile removed'
              : 'Dating profile creation restricted'
      pushNotification({
        id: `dating-action:${record.eventId}`,
        kind: 'dating',
        title: label,
        body: p.reason ? p.reason.slice(0, 220) : 'Open Dating to review the moderation decision and appeal options.',
        href: '#/dating',
      })
    } else if (p.action === 'appeal-decision') {
      this.notifiedActions.add(record.eventId)
      if (!this.privateState.value.settings.notifyModeration) return
      pushNotification({
        id: `dating-appeal:${record.eventId}`,
        kind: 'dating',
        title: `Dating appeal ${p.decision ?? 'decided'}`,
        body: p.reason ? p.reason.slice(0, 220) : 'Open Dating to see the appeal outcome.',
        href: '#/dating',
      })
    }
  }

  // -------------------------------------------------------------------------
  // Private state persistence & profile
  // -------------------------------------------------------------------------

  private currentState(): DatingPrivateState {
    return this.privateState.value
  }

  private publishPrivateState(): Promise<void> {
    this.privateStateWriteChain = this.privateStateWriteChain.then(async () => {
      const me = this.nostr.pubkey.value.toLowerCase()
      if (!me) return
      const state = normalizePrivateState({ ...this.currentState(), updatedAt: Date.now() })
      this.privateState.value = state
      const content = encryptSelfJson(this.nostr, state)
      const createdSec = Math.max(nowSec(), this.lastPrivateEventSec + 1, Math.floor(state.updatedAt / 1000))
      this.lastPrivateEventSec = createdSec
      const template = buildDatingPrivateTemplate(content, { hashtag: this.hashtag, createdAt: createdSec })
      const event = this.nostr.sign(template)
      try {
        localStorage.setItem(privateCacheKey(me), JSON.stringify({ createdAtSec: createdSec, content }))
      } catch {
        /* ignore */
      }
      this.seenEvents.add(event.id)
      const { ok } = await this.nostr.publishSigned(event, `dating private state ${me.slice(0, 8)}…`)
      if (ok === 0) this.nostr.log('warn', 'dating', 'No relay accepted private Dating state — kept locally')
    })
    return this.privateStateWriteChain
  }

  private async publishCardOrTombstone(profile: DatingPrivateProfile | null): Promise<void> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) return
    const profileId = profile?.profileId ?? this.currentState().profileId
    const now = Date.now()
    if (profile && profile.visibility === 'discoverable') {
      this.assertPlatformPublishingAllowed(me)
      const card = buildDiscoverableCard(profile, me, 'discoverable')
      const evidence = validateAgeEvidence(card.ageProof, card.ageCredential, {
        subjectPubkey: me,
        trustedIssuers: this.trustedAgeIssuers.value,
      })
      if (!evidence.valid) throw new Error(evidence.error)
      const content = await encryptDirectoryJson(this.hashtag, card)
      const createdSec = Math.max(nowSec(), this.lastProfilePublishSec + 1)
      this.lastProfilePublishSec = createdSec
      const template = buildDatingProfileTemplate(content, { hashtag: this.hashtag, pubkey: me, createdAt: createdSec })
      const event = this.nostr.sign(template)
      this.seenEvents.add(event.id)
      const { ok } = await this.nostr.publishSigned(event, `dating profile ${card.displayName.slice(0, 20)}`)
      if (ok === 0) throw new Error('No relay accepted the Dating profile card — check Settings → Relays')
      this.profileEventMs.set(me, createdSec * 1000)
      this.cards.value = { ...this.cards.value, [me]: card }
      const nextTombs = { ...this.tombstones.value }
      delete nextTombs[me]
      this.tombstones.value = nextTombs
    } else {
      const visibility: Exclude<DatingVisibility, 'discoverable'> =
        profile && profile.visibility !== 'discoverable' ? profile.visibility : 'hidden'
      const tomb = normalizeTombstone({
        v: 1,
        type: 'dating-tombstone',
        profileId,
        pubkey: me,
        visibility,
        updatedAt: now,
      })
      const content = await encryptDirectoryJson(this.hashtag, tomb)
      const createdSec = Math.max(nowSec(), this.lastProfilePublishSec + 1)
      this.lastProfilePublishSec = createdSec
      const template = buildDatingProfileTemplate(content, { hashtag: this.hashtag, pubkey: me, createdAt: createdSec })
      const event = this.nostr.sign(template)
      this.seenEvents.add(event.id)
      const { ok } = await this.nostr.publishSigned(event, `dating profile tombstone ${me.slice(0, 8)}…`)
      if (ok === 0) throw new Error('No relay accepted the Dating visibility update')
      this.profileEventMs.set(me, createdSec * 1000)
      const nextCards = { ...this.cards.value }
      delete nextCards[me]
      this.cards.value = nextCards
      this.tombstones.value = { ...this.tombstones.value, [me]: tomb }
    }
  }

  private isPlatformProfileHidden(pubkey: string, now = Date.now()): boolean {
    return platformModerationService.isProfileContentHidden(pubkey, now)
  }

  private assertPlatformPublishingAllowed(pubkey: string, now = Date.now()): void {
    const e = platformModerationService.profileEnforcement(pubkey, now)
    if (e.removed || e.suspended || e.restricted) {
      throw new Error(`${e.blockingReason}. Dating publishing is currently disabled; appeal to active moderators from the Moderation page.`)
    }
  }

  private assertCanParticipate(): void {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const enforcement = enforcementForPubkey(this.moderationState.value, me, Date.now())
    if (isDatingInteractionBlocked(enforcement)) {
      const suffix = enforcement.removed || enforcement.suspended ? ' — you can appeal from Settings' : ''
      throw new Error(`${enforcement.blockingReason}${suffix}`)
    }
    this.assertPlatformPublishingAllowed(me)
  }

  private async publishMatchesProfileToPeer(peerPubkey: string): Promise<void> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const profile = this.profile.value
    if (!profile || profile.visibility === 'inactive') return
    try {
      const card = buildDiscoverableCard(profile, me, 'matches')
      const matchId = deriveMatchId(me, peerPubkey)
      await messengerService.sendDatingLetter(peerPubkey, {
        v: 1,
        type: 'dating-envelope',
        kind: 'match-profile',
        matchId,
        fromPubkey: me,
        toPubkey: peerPubkey,
        card,
        createdAt: Date.now(),
      })
    } catch (err) {
      this.nostr.log('warn', 'dating', `Could not send matches profile to ${peerPubkey.slice(0, 8)}…: ${describeError(err)}`)
    }
  }

  async saveProfile(input: DatingProfileInput): Promise<DatingPrivateProfile> {
    const me = this.nostr.pubkey.value.toLowerCase()
    this.assertCanParticipate()
    const existing = this.currentState().profile
    const displayName = cleanText(input.displayName, DATING_LIMITS.displayName)
    if (!displayName) throw new Error('Enter a display name')
    const birth = parseBirthDate(input.dateOfBirth)
    if (ageYearsAt(birth.iso, Date.now()) < 18) throw new Error('You must be at least 18 years old to use Dating')
    const ageProof = proveAgeOver18({ birthDate: birth.iso, subjectPubkey: me })
    const credential = input.ageCredential
    const evidence = validateAgeEvidence(ageProof, credential, {
      subjectPubkey: me,
      trustedIssuers: this.trustedAgeIssuers.value,
    })
    if (!evidence.valid) throw new Error(evidence.error)
    const now = Date.now()
    const profile: DatingPrivateProfile = normalizePrivateProfile({
      v: 1,
      type: 'dating-private-profile',
      profileId: existing?.profileId ?? this.currentState().profileId ?? newDatingProfileId(),
      displayName,
      dateOfBirth: birth.iso,
      age: ageYearsAt(birth.iso, now),
      ageProof,
      ...(credential ? { ageCredential: credential } : {}),
      bio: input.bio ?? '',
      locationLabel: input.locationLabel ?? '',
      approxLocation: input.approxLocation
        ? coarsenGeo(input.approxLocation.lat, input.approxLocation.lng, 1)
        : null,
      languages: input.languages ?? [],
      interests: input.interests ?? [],
      hobbies: input.hobbies ?? [],
      lifestyle: input.lifestyle ?? [],
      occupation: input.occupation ?? '',
      personalInfo: input.personalInfo ?? '',
      visibility: input.visibility ?? existing?.visibility ?? 'discoverable',
      fieldVisibility: { ...(existing?.fieldVisibility ?? {}), ...(input.fieldVisibility ?? {}) },
      photos: existing?.photos ?? [],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    })
    // Re-verify normalized profile evidence and save/publish.
    const check = validateAgeEvidence(profile.ageProof, profile.ageCredential, {
      subjectPubkey: me,
      trustedIssuers: this.trustedAgeIssuers.value,
    })
    if (!check.valid) throw new Error(check.error)
    this.privateState.value = normalizePrivateState({
      ...this.currentState(),
      profile,
      profileId: profile.profileId,
    })
    await this.publishPrivateState()
    await this.publishCardOrTombstone(profile)
    if (profile.visibility === 'discoverable' || profile.visibility === 'hidden' || profile.visibility === 'matches' || profile.visibility === 'unavailable') {
      for (const match of this.currentState().matches) {
        if (match.status === 'active') void this.publishMatchesProfileToPeer(match.peerPubkey)
      }
    }
    return profile
  }

  async setVisibility(visibility: DatingVisibility): Promise<DatingPrivateProfile | null> {
    if (!isDatingVisibility(visibility)) throw new Error('Invalid profile visibility')
    const profile = this.profile.value
    if (!profile) throw new Error('Create a Dating profile first')
    // Even a removed/suspended/restricted member may hide/deactivate their own profile
    // (publishing a tombstone); publishing a discoverable card still requires good standing.
    if (visibility === 'discoverable') this.assertCanParticipate()
    const next: DatingPrivateProfile = normalizePrivateProfile({ ...profile, visibility, updatedAt: Date.now() })
    this.privateState.value = normalizePrivateState({ ...this.currentState(), profile: next })
    await this.publishPrivateState()
    await this.publishCardOrTombstone(next)
    if (next.visibility === 'hidden' || next.visibility === 'matches' || next.visibility === 'unavailable') {
      for (const match of this.currentState().matches) {
        if (match.status === 'active') void this.publishMatchesProfileToPeer(match.peerPubkey)
      }
    }
    return next
  }

  async deactivateProfile(): Promise<void> {
    await this.setVisibility('inactive')
  }

  async deleteProfile(): Promise<void> {
    if (!this.profile.value && !this.currentState().profileId) return
    const photos = this.profile.value?.photos ?? []
    const state = this.currentState()
    // Deleting optional Dating-specific information removes the optional card,
    // photos and preferences but preserves private Loves, Matches and blocks:
    // the normal Nostr identity remains fully usable for Love and messaging.
    this.privateState.value = normalizePrivateState({
      ...state,
      profile: null,
      profileId: newDatingProfileId(),
      passed: [],
    })
    await this.publishPrivateState()
    await this.publishCardOrTombstone(null)
    // Best-effort NIP-09 deletion requests for encrypted photo chunk events authored by this identity.
    // Do NOT request deletion of the profile address: that would also delete the tombstone from relays
    // honouring NIP-09, preventing honest peers from learning that the profile was removed. The
    // newer addressable tombstone replaces the old card on relays/clients instead.
    const eventIds: string[] = []
    for (const photo of photos) eventIds.push(...photo.blobRef.chunkIds)
    try {
      if (eventIds.length) {
        await this.nostr.deletePosts(
          { eventIds, kinds: [KINDS.DATING_PHOTO_CHUNK], hashtag: this.hashtag, reason: 'Dating profile deleted' },
          'delete Dating photo chunks',
        )
      }
    } catch {
      /* deletion requests are best effort; tombstone already hides profile and keys are removed locally */
    }
    this.photoCache.clear()
  }

  async updatePreferences(patch: Partial<DatingPreferences>): Promise<DatingPreferences> {
    const next = normalizePreferences({ ...this.currentState().preferences, ...patch })
    this.privateState.value = normalizePrivateState({ ...this.currentState(), preferences: next })
    await this.publishPrivateState()
    return next
  }

  async updateSettings(patch: Partial<DatingSettings>): Promise<DatingSettings> {
    const next = normalizeSettings({ ...this.currentState().settings, ...patch })
    this.privateState.value = normalizePrivateState({ ...this.currentState(), settings: next })
    await this.publishPrivateState()
    return next
  }

  async requestLocationCoarsening(): Promise<{ lat: number; lng: number; precision: 'coarse' }> {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      throw new Error('Geolocation is unavailable in this browser')
    }
    return await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const coarse = coarsenGeo(pos.coords.latitude, pos.coords.longitude, 1)
          if (!coarse) reject(new Error('Invalid geolocation coordinates'))
          else resolve(coarse)
        },
        () => reject(new Error('Could not get approximate location — enter a general location label instead')),
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 300_000 },
      )
    })
  }

  // -------------------------------------------------------------------------
  // Photos (encrypted at rest in chunks)
  // -------------------------------------------------------------------------

  private blobAad(kind: 'photo' | 'evidence' | 'attachment', blobId: string, ownerPubkey: string): string {
    return `dating-blob|${kind}|${blobId}|${ownerPubkey.toLowerCase()}`
  }

  private async publishEncryptedBlob(
    kind: 'photo' | 'evidence',
    keyB64: string,
    value: unknown,
    opts: { mime?: string; expiresAt?: number; createdAt?: number } = {},
  ): Promise<EncryptedBlobRef> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const blobId = newDatingId(kind === 'photo' ? 'dph' : 'dev')
    const aad = this.blobAad(kind, blobId, me)
    const encrypted = await encryptDatingBlob(keyB64, value, aad)
    const chunkIds: string[] = []
    const baseSec = opts.createdAt ? Math.floor(opts.createdAt / 1000) : nowSec()
    for (let i = 0; i < encrypted.parts.length; i++) {
      const template = buildDatingBlobChunkTemplate(
        { v: 1, type: 'dating-blob-chunk', blobId, index: i, total: encrypted.parts.length, part: encrypted.parts[i] },
        { hashtag: this.hashtag, kind, createdAt: baseSec, expiresAt: opts.expiresAt },
      )
      const event = this.nostr.sign(template)
      this.seenEvents.add(event.id)
      const { ok } = await this.nostr.publishSigned(event, `dating ${kind} chunk ${i + 1}/${encrypted.parts.length}`)
      if (ok === 0) throw new Error(`No relay accepted Dating ${kind} data`)
      chunkIds.push(event.id)
    }
    return {
      v: 1,
      blobId,
      ownerPubkey: me,
      chunkIds,
      chunkCount: chunkIds.length,
      mime: opts.mime ?? 'application/json',
      ciphertextSize: encrypted.ciphertextSize,
      sha256: encrypted.sha256,
      iv: encrypted.iv,
    }
  }

  private async fetchEncryptedBlobParts(ref: EncryptedBlobRef, kind: 'photo' | 'evidence'): Promise<string[]> {
    if (!ref.chunkIds.length) throw new Error('Encrypted blob has no chunks')
    const expectedKind = kind === 'photo' ? KINDS.DATING_PHOTO_CHUNK : KINDS.DATING_EVIDENCE_CHUNK
    const events = await this.nostr.fetchEvents({ ids: ref.chunkIds, kinds: [expectedKind] }, { timeoutMs: 6000 })
    const byId = new Map(events.map((e) => [e.id, e]))
    const parts: Array<{ index: number; total: number; part: string }> = []
    for (const id of ref.chunkIds) {
      const event = byId.get(id)
      if (!event) throw new Error('Encrypted blob chunk is missing from relays')
      if (event.pubkey.toLowerCase() !== ref.ownerPubkey.toLowerCase()) throw new Error('Encrypted blob chunk owner mismatch')
      if (!verifySignedEvent(event)) throw new Error('Encrypted blob chunk signature invalid')
      const parsed = parseDatingBlobChunkEvent(event, kind)
      if (parsed.blobId !== ref.blobId) throw new Error('Encrypted blob chunk id mismatch')
      parts.push({ index: parsed.index, total: parsed.total, part: parsed.part })
    }
    parts.sort((a, b) => a.index - b.index)
    if (parts.length !== ref.chunkCount || parts.some((p, i) => p.index !== i || p.total !== parts.length)) {
      throw new Error('Encrypted blob chunks are incomplete')
    }
    return parts.map((p) => p.part)
  }

  private async fetchDecryptBlob(kind: 'photo' | 'evidence', keyB64: string, ref: EncryptedBlobRef): Promise<any> {
    const parts = await this.fetchEncryptedBlobParts(ref, kind)
    const plain = await decryptDatingBlob(keyB64, ref, parts, this.blobAad(kind, ref.blobId, ref.ownerPubkey))
    return plain
  }

  async addPhoto(file: File, visibility: DatingPhotoVisibility = 'matches'): Promise<DatingPhotoEntry> {
    const me = this.nostr.pubkey.value.toLowerCase()
    this.assertCanParticipate()
    const profile = this.profile.value
    if (!profile) throw new Error('Create and save your Dating profile before adding photos')
    if (!['public', 'matches', 'private'].includes(visibility)) throw new Error('Invalid photo visibility')
    if (profile.photos.length >= DATING_LIMITS.photos) throw new Error(`Maximum ${DATING_LIMITS.photos} photos`)
    const prepared = await prepareDatingImage(file)
    const { keyB64 } = await generateDatingKey()
    const blobRef = await this.publishEncryptedBlob(
      'photo',
      keyB64,
      {
        v: 1,
        type: 'dating-photo-blob',
        previewDataUrl: prepared.previewDataUrl,
        thumbDataUrl: prepared.thumbDataUrl,
        previewMime: prepared.previewMime,
        thumbMime: prepared.thumbMime,
        width: prepared.width,
        height: prepared.height,
      },
      { mime: prepared.previewMime },
    )
    const photo: DatingPhotoEntry = {
      v: 1,
      id: newDatingId('dph'),
      main: profile.photos.length === 0,
      order: profile.photos.length,
      visibility,
      keyB64,
      width: prepared.width,
      height: prepared.height,
      mime: prepared.previewMime,
      size: prepared.originalSize,
      sha256: blobRef.sha256,
      blobRef,
      createdAt: Date.now(),
    }
    const photos = [...profile.photos, photo].map((p, index) => ({ ...p, order: index }))
    const next = normalizePrivateProfile({ ...profile, photos, updatedAt: Date.now() })
    this.privateState.value = normalizePrivateState({ ...this.currentState(), profile: next })
    await this.publishPrivateState()
    await this.publishCardOrTombstone(next)
    return photo
  }

  async updatePhoto(photoId: string, patch: { visibility?: DatingPhotoVisibility; caption?: string }): Promise<DatingPhotoEntry[]> {
    const profile = this.profile.value
    if (!profile) throw new Error('Create a Dating profile first')
    this.assertCanParticipate()
    if (patch.visibility !== undefined && !['public', 'matches', 'private'].includes(patch.visibility)) {
      throw new Error('Invalid photo visibility')
    }
    const photos = profile.photos.map((p) => {
      if (p.id !== photoId) return p
      return {
        ...p,
        ...(patch.visibility ? { visibility: patch.visibility } : {}),
        ...(patch.caption !== undefined ? { caption: cleanText(patch.caption, 140) } : {}),
      }
    })
    if (!photos.some((p) => p.id === photoId)) throw new Error('Photo not found')
    const next = normalizePrivateProfile({ ...profile, photos, updatedAt: Date.now() })
    this.privateState.value = normalizePrivateState({ ...this.currentState(), profile: next })
    await this.publishPrivateState()
    await this.publishCardOrTombstone(next)
    return next.photos
  }

  async setMainPhoto(photoId: string): Promise<DatingPhotoEntry[]> {
    const profile = this.profile.value
    if (!profile) throw new Error('Create a Dating profile first')
    this.assertCanParticipate()
    if (!profile.photos.some((p) => p.id === photoId)) throw new Error('Photo not found')
    const photos = profile.photos.map((p) => ({ ...p, main: p.id === photoId }))
    const next = normalizePrivateProfile({ ...profile, photos, updatedAt: Date.now() })
    this.privateState.value = normalizePrivateState({ ...this.currentState(), profile: next })
    await this.publishPrivateState()
    await this.publishCardOrTombstone(next)
    return next.photos
  }

  async reorderPhotos(ids: string[]): Promise<DatingPhotoEntry[]> {
    const profile = this.profile.value
    if (!profile) throw new Error('Create a Dating profile first')
    this.assertCanParticipate()
    const map = new Map(profile.photos.map((p) => [p.id, p]))
    if (ids.length !== profile.photos.length || ids.some((id) => !map.has(id))) {
      throw new Error('Photo order must include every photo exactly once')
    }
    const photos = ids.map((id, index) => ({ ...map.get(id)!, order: index }))
    const next = normalizePrivateProfile({ ...profile, photos, updatedAt: Date.now() })
    this.privateState.value = normalizePrivateState({ ...this.currentState(), profile: next })
    await this.publishPrivateState()
    await this.publishCardOrTombstone(next)
    return next.photos
  }

  async deletePhoto(photoId: string): Promise<DatingPhotoEntry[]> {
    const profile = this.profile.value
    if (!profile) throw new Error('Create a Dating profile first')
    this.assertCanParticipate()
    const target = profile.photos.find((p) => p.id === photoId)
    if (!target) throw new Error('Photo not found')
    let photos = profile.photos.filter((p) => p.id !== photoId).map((p, index) => ({ ...p, order: index }))
    if (photos.length && !photos.some((p) => p.main)) photos = photos.map((p, i) => ({ ...p, main: i === 0 }))
    const next = normalizePrivateProfile({ ...profile, photos, updatedAt: Date.now() })
    this.privateState.value = normalizePrivateState({ ...this.currentState(), profile: next })
    await this.publishPrivateState()
    await this.publishCardOrTombstone(next)
    this.photoCache.delete(`${target.blobRef.blobId}:${target.keyB64}`)
    try {
      await this.nostr.deletePosts(
        { eventIds: target.blobRef.chunkIds, kinds: [KINDS.DATING_PHOTO_CHUNK], hashtag: this.hashtag, reason: 'Dating photo deleted' },
        'delete Dating photo chunks',
      )
    } catch {
      /* best effort; removing key makes ciphertext unreadable for future viewers */
    }
    return next.photos
  }

  async getPhotoDataUrl(cardOrEntry: { keyB64?: string; blobRef?: EncryptedBlobRef; width?: number; height?: number; mime?: string }, variant: 'preview' | 'thumb' = 'thumb'): Promise<string> {
    const keyB64 = cardOrEntry.keyB64
    const ref = cardOrEntry.blobRef
    if (!keyB64 || !ref) throw new Error('Photo decryption key is not available')
    const cacheKey = `${ref.blobId}:${keyB64}`
    let cached = this.photoCache.get(cacheKey)
    if (!cached) {
      try {
        const blob = await this.fetchDecryptBlob('photo', keyB64, ref)
        if (!blob || typeof blob.previewDataUrl !== 'string' || typeof blob.thumbDataUrl !== 'string') {
          throw new Error('Invalid decrypted photo payload')
        }
        cached = {
          previewDataUrl: blob.previewDataUrl,
          thumbDataUrl: blob.thumbDataUrl,
          width: Number(blob.width) || 1,
          height: Number(blob.height) || 1,
          mime: String(blob.previewMime ?? 'image/webp'),
        }
        this.photoCache.set(cacheKey, cached)
      } catch (err) {
        throw new Error(`Could not decrypt photo: ${describeError(err)}`)
      }
    }
    return variant === 'preview' ? cached.previewDataUrl : cached.thumbDataUrl
  }

  async photoDataUrlFor(ownerPubkey: string, photoId: string, variant: 'preview' | 'thumb' = 'thumb'): Promise<string> {
    const pk = ownerPubkey.toLowerCase()
    const me = this.nostr.pubkey.value.toLowerCase()
    let photo: DatingPhotoEntry | undefined
    if (pk === me) photo = this.profile.value?.photos.find((p) => p.id === photoId)
    else {
      photo =
        this.cards.value[pk]?.photos.find((p) => p.id === photoId) ??
        this.currentState().matches.find((m) => m.peerPubkey === pk && m.status === 'active')?.peerCard?.photos.find((p) => p.id === photoId)
    }
    if (!photo) throw new Error('Photo not found for this profile')
    return await this.getPhotoForViewer(pk, photo, variant)
  }

  async getPhotoForViewer(ownerPubkey: string, photo: DatingPhotoEntry, variant: 'preview' | 'thumb' = 'thumb'): Promise<string> {
    const pk = ownerPubkey.toLowerCase()
    const me = this.nostr.pubkey.value.toLowerCase()
    if (pk === me) return await this.getPhotoDataUrl(photo, variant)
    if (photo.visibility === 'private') throw new Error('This photo is private')
    let keyB64 = photo.keyB64
    if (!keyB64) throw new Error('Photo key is unavailable')
    // Matches-only photos require an active match and the matches card key; public cards already carry keys.
    if (photo.visibility === 'matches') {
      const match = this.currentState().matches.find((m) => m.peerPubkey === pk && m.status === 'active')
      if (!match) throw new Error('Only matches can view this photo')
    }
    return await this.getPhotoDataUrl({ keyB64, blobRef: photo.blobRef }, variant)
  }

  // -------------------------------------------------------------------------
  // Discovery, filters, compatibility
  // -------------------------------------------------------------------------

  private validatedCard(card: DatingDiscoverableCard): boolean {
    if (card.visibility !== 'discoverable') return false
    return validateAgeEvidence(card.ageProof, card.ageCredential, {
      subjectPubkey: card.pubkey,
      trustedIssuers: this.trustedAgeIssuers.value,
    }).valid
  }

  discover(opts: { query?: string; limit?: number; offset?: number; preferences?: Partial<DatingPreferences> } = {}): DatingDiscoveryResult {
    const me = this.nostr.pubkey.value.toLowerCase()
    const state = this.currentState()
    const prefs = normalizePreferences({ ...state.preferences, ...(opts.preferences ?? {}) })
    const limit = Math.max(1, Math.min(50, Math.floor(opts.limit ?? 12)))
    const offset = Math.max(0, Math.floor(opts.offset ?? 0))
    const blocked = new Set(state.blocked)
    const passed = new Set(state.passed)
    const items: DatingDiscoveryItem[] = []
    for (const card of Object.values(this.cards.value)) {
      if (!me || card.pubkey === me) continue
      if (blocked.has(card.pubkey) || passed.has(card.pubkey)) continue
      if (!this.validatedCard(card)) continue
      const nowTs = Date.now()
      const enforcement = enforcementForPubkey(this.moderationState.value, card.pubkey, nowTs)
      if (isDatingInteractionBlocked(enforcement)) continue
      if (this.isPlatformProfileHidden(card.pubkey, nowTs)) continue
      if (!candidateMatchesPreferences(card, { profile: state.profile, preferences: prefs }, opts.query ?? '')) continue
      const compatibility = computeDatingCompatibility({ profile: state.profile, preferences: prefs }, card)
      const distanceKm =
        state.profile?.approxLocation && card.location
          ? haversineKm(state.profile.approxLocation, card.location)
          : null
      items.push({ card, compatibility, compatibilitySummary: compatibilitySummary(compatibility), distanceKm })
    }
    items.sort((a, b) => {
      const diff = b.compatibility.score - a.compatibility.score
      if (diff !== 0) return diff
      return (b.card.updatedAt ?? 0) - (a.card.updatedAt ?? 0) || a.card.pubkey.localeCompare(b.card.pubkey)
    })
    return {
      items: items.slice(offset, offset + limit),
      total: items.length,
      offset,
      limit,
      hasMore: offset + limit < items.length,
    }
  }

  getCard(pubkey: string): DatingDiscoverableCard | null {
    const pk = pubkey.toLowerCase()
    if (this.isPlatformProfileHidden(pk)) return null
    return this.cards.value[pk] ?? null
  }

  getTombstone(pubkey: string): DatingCardTombstone | null {
    return this.tombstones.value[pubkey.toLowerCase()] ?? null
  }

  async fetchProfileCard(pubkey: string): Promise<DatingDiscoverableCard | null> {
    const pk = requirePubkey(pubkey)
    if (this.cards.value[pk]) return this.cards.value[pk]
    const events = await this.nostr.fetchEvents(
      { kinds: [KINDS.DATING_PROFILE], authors: [pk], '#t': [this.hashtag], limit: 1 },
      { timeoutMs: 4500 },
    )
    const latest = events.sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id))[0]
    if (latest && verifySignedEvent(latest)) await this.indexProfileEvent(latest)
    if (this.isPlatformProfileHidden(pk)) return null
    return this.cards.value[pk] ?? null
  }

  // -------------------------------------------------------------------------
  // Likes, matches, blocking, messages
  // -------------------------------------------------------------------------

  private pushMessage(message: DatingMessage): void {
    const existing = this.messageMap.get(message.id)
    const next = existing ? { ...existing, ...message } : message
    this.messageMap.set(next.id, next)
    this.messages.value = [...this.messageMap.values()].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    )
  }

  private shouldNotifyForLetter(input: IncomingDatingLetter): boolean {
    const age = Date.now() - input.ts
    return Number.isFinite(age) && age >= -60_000 && age <= 120_000
  }

  private updateMatch(matchId: string, patch: Partial<DatingPrivateState['matches'][number]>): void {
    this.privateState.value = normalizePrivateState({
      ...this.currentState(),
      matches: this.currentState().matches.map((m) => (m.matchId === matchId ? { ...m, ...patch } : m)),
    })
  }

  private notifyDating(kind: 'match' | 'message' | 'report' | 'moderation', id: string, title: string, body: string): void {
    const settings = this.currentState().settings
    if (kind === 'match' && !settings.notifyMatches) return
    if (kind === 'message' && !settings.notifyMessages) return
    if (kind === 'report' && !settings.notifyReports) return
    if (kind === 'moderation' && !settings.notifyModeration) return
    pushNotification({ id, kind: 'dating', title, body, href: '#/dating' })
  }

  /** Deprecated legacy API: unilateral incoming Loves are never stored or exposed. */
  receivedLoves(): DatingReceivedLoveView[] {
    return []
  }

  /** Deprecated legacy API: there is no incoming-Love counter. */
  receivedLovesCount(): number {
    return 0
  }

  /** Deprecated legacy API: unilateral Loves are never disclosed to recipients. */
  incomingLikeList(): DatingIncomingLike[] {
    return []
  }

  outgoingLoves(): DatingOutgoingLoveView[] {
    const state = this.currentState()
    return state.outgoingLikes
      .filter((r) => r.status === 'active')
      .sort((a, b) => b.sentAt - a.sentAt || a.peerPubkey.localeCompare(b.peerPubkey))
      .map((r) => {
        const match = state.matches.find((m) => m.peerPubkey === r.peerPubkey && m.status === 'active')
        return {
          likeId: r.likeId,
          peerPubkey: r.peerPubkey,
          sentAt: r.sentAt,
          matched: !!match,
          matchId: match?.matchId ?? null,
          card: this.cards.value[r.peerPubkey] ?? match?.peerCard ?? null,
        }
      })
  }

  loveState(pubkeyInput: string): DatingLoveState {
    const me = this.nostr.pubkey.value.toLowerCase()
    const pubkey = requirePubkey(pubkeyInput)
    const self = pubkey === me
    const state = this.currentState()
    const active = state.outgoingLikes.find((r) => r.peerPubkey === pubkey && r.status === 'active') ?? null
    const anyMatch = state.matches.find((m) => m.peerPubkey === pubkey) ?? null
    const match = anyMatch?.status === 'active' ? anyMatch : null
    const unmatched = anyMatch?.status === 'unmatched'
    const blocked = state.blocked.includes(pubkey)
    const hasDatingProfile = !!this.profile.value
    const nowTs = Date.now()
    const targetBlocked =
      isDatingInteractionBlocked(enforcementForPubkey(this.moderationState.value, pubkey, nowTs)) ||
      this.isPlatformProfileHidden(pubkey, nowTs)
    let reason = ''
    if (self) reason = 'This is your own profile'
    else if (blocked) reason = 'Unblock this member before sending Love'
    else if (targetBlocked) reason = 'This member is currently unavailable'
    else if (unmatched && !active) reason = 'This Match has ended'
    else if (state.outgoingLikes.filter((r) => r.status === 'active').length >= DATING_PSI_MAX_LOVES && !active) {
      reason = 'Active Love limit reached'
    }
    const canLike = !self && !active && !blocked && !targetBlocked && !unmatched && !!this.nostr.pubkey.value
    return {
      pubkey,
      self,
      loved: !!active,
      likeId: active?.likeId ?? null,
      sentAt: active?.sentAt ?? null,
      matched: !!match,
      matchId: match?.matchId ?? null,
      blocked,
      hasDatingProfile,
      targetAvailable: !self && !targetBlocked,
      canLike,
      canRemoveLove: !!active,
      reason,
    }
  }

  /**
   * Register a private Love using RFC 9497 OPRF private set membership.
   * No unilateral Love message, notification, count or incoming record is
   * delivered to the target. If the target also actively Loves the sender,
   * an anonymous PSI response will eventually produce a mutually verified match.
   */
  async like(pubkeyInput: string): Promise<{
    matched: boolean
    match: DatingPrivateState['matches'][number] | null
    likeId: string | null
  }> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    this.assertCanParticipate()
    const pubkey = requirePubkey(pubkeyInput)
    if (pubkey === me) throw new Error('You cannot Love your own profile')
    const state = this.currentState()
    if (state.blocked.includes(pubkey)) throw new Error('Unblock this participant before sending Love')
    const enforcement = enforcementForPubkey(this.moderationState.value, pubkey, Date.now())
    if (isDatingInteractionBlocked(enforcement) || this.isPlatformProfileHidden(pubkey)) {
      throw new Error('This member is currently unavailable')
    }
    const existingMatch = state.matches.find((m) => m.peerPubkey === pubkey) ?? null
    const activeOutgoing = state.outgoingLikes.find((r) => r.peerPubkey === pubkey && r.status === 'active') ?? null
    if (activeOutgoing) {
      return { matched: existingMatch?.status === 'active', match: existingMatch, likeId: activeOutgoing.likeId }
    }
    if (existingMatch && existingMatch.status === 'unmatched') {
      return { matched: false, match: existingMatch, likeId: null }
    }
    if (state.outgoingLikes.filter((r) => r.status === 'active').length >= DATING_PSI_MAX_LOVES) {
      throw new Error(`You can have at most ${DATING_PSI_MAX_LOVES} active private Loves`)
    }
    const secretHex = this.nostr.getSecretKeyHex()
    if (!secretHex || !/^[0-9a-f]{64}$/i.test(secretHex)) {
      throw new Error('Private matching requires the local Nostr secret key')
    }
    const likeId = newDatingId('dlike')
    const createdAt = Math.max(
      Date.now(),
      ...state.outgoingLikes.filter((r) => r.peerPubkey === pubkey).map((r) => r.sentAt + 1),
    )
    const sessionSk = generateSecretKey()
    const sessionPub = getPublicKey(sessionSk)
    const conversationKey = this.nostr.nip44ConversationKey(pubkey)
    const pairTag = deriveLovePairTag(conversationKey, me, pubkey)
    const { blind, blinded } = blindLovePairTag(pairTag)
    const sessionId = newDatingId('dpsi')
    const request: DatingPsiRequest = {
      v: 1,
      protocol: DATING_PSI_PROTOCOL,
      type: 'dating-psi-request',
      sessionId,
      blinded: bytesToB64(blinded),
      replyPubkey: sessionPub,
      createdAt,
    }
    const pending: DatingPendingPsiSession = {
      sessionId,
      peerPubkey: pubkey,
      likeId,
      sessionPrivateKey: bytesToHex(sessionSk),
      sessionPubkey: sessionPub,
      replyPubkey: sessionPub,
      blindB64: bytesToB64(blind),
      requestHash: psiRequestHash(request),
      createdAt,
      expiresAt: createdAt + DATING_PSI_TTL_MS,
    }
    const previousState = state
    const nextState = normalizePrivateState({
      ...state,
      outgoingLikes: [
        ...state.outgoingLikes,
        { likeId, peerPubkey: pubkey, sentAt: createdAt, status: 'active' as const },
      ],
      pendingPsiSessions: [...state.pendingPsiSessions, pending],
      passed: state.passed.filter((p) => p !== pubkey),
    })
    this.privateState.value = nextState
    try {
      await this.sendAnonymousPsiRequest(pubkey, sessionSk, request)
    } catch (err) {
      this.privateState.value = previousState
      throw err
    }
    await this.publishPrivateState()
    return { matched: false, match: null, likeId }
  }

  /**
   * Withdraw a private Love locally. If no active match exists, no network
   * message is sent and the target learns nothing. If an active match exists,
   * the match is ended and the peer receives the existing encrypted unmatch
   * notice (never a "Love withdrawn" assertion).
   */
  async unlike(pubkeyInput: string): Promise<{ withdrawn: boolean; likeId: string | null; unlikeId: string | null }> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const pubkey = requirePubkey(pubkeyInput)
    if (pubkey === me) throw new Error('You cannot withdraw Love from yourself')
    const state = this.currentState()
    const active = state.outgoingLikes.find((r) => r.peerPubkey === pubkey && r.status === 'active')
    if (!active) return { withdrawn: false, likeId: null, unlikeId: null }
    const unlikeId = newDatingId('dunlike')
    const now = Math.max(Date.now(), active.sentAt + 1)
    const match = state.matches.find((m) => m.peerPubkey === pubkey && m.status === 'active') ?? null
    this.privateState.value = normalizePrivateState({
      ...state,
      outgoingLikes: state.outgoingLikes.map((r) =>
        r.likeId === active.likeId ? { ...r, status: 'withdrawn' as const, withdrawnAt: now, unlikeId } : r,
      ),
      pendingPsiSessions: state.pendingPsiSessions.filter((s) => s.peerPubkey !== pubkey),
      pendingMatchConfirmations: state.pendingMatchConfirmations.filter((c) => c.peerPubkey !== pubkey),
      pendingPsiAcks: state.pendingPsiAcks.filter((a) => a.peerPubkey !== pubkey),
      matches: state.matches.map((m) =>
        match && m.matchId === match.matchId
          ? { ...m, status: 'unmatched' as const, unmatchedAt: now, unmatchedBy: me }
          : m,
      ),
    })
    await this.publishPrivateState()
    if (match) await this.sendUnmatchNotice(match, 'Love withdrawn')
    return { withdrawn: true, likeId: active.likeId, unlikeId }
  }

  async pass(pubkeyInput: string): Promise<void> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const pubkey = requirePubkey(pubkeyInput)
    if (pubkey === me) return
    const state = this.currentState()
    if (state.passed.includes(pubkey)) return
    this.privateState.value = normalizePrivateState({ ...state, passed: [...state.passed, pubkey] })
    await this.publishPrivateState()
  }

  async block(pubkeyInput: string): Promise<void> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const pubkey = requirePubkey(pubkeyInput)
    if (pubkey === me) throw new Error('You cannot block yourself')
    const state = this.currentState()
    if (!state.blocked.includes(pubkey)) {
      const activeMatch = state.matches.find((m) => m.peerPubkey === pubkey && m.status === 'active') ?? null
      this.privateState.value = normalizePrivateState({
        ...state,
        blocked: [...state.blocked, pubkey],
        pendingPsiSessions: state.pendingPsiSessions.filter((s) => s.peerPubkey !== pubkey),
        pendingMatchConfirmations: state.pendingMatchConfirmations.filter((c) => c.peerPubkey !== pubkey),
        pendingPsiAcks: state.pendingPsiAcks.filter((a) => a.peerPubkey !== pubkey),
        matches: state.matches.map((m) =>
          m.peerPubkey === pubkey && m.status === 'active'
            ? { ...m, status: 'unmatched' as const, unmatchedAt: Date.now(), unmatchedBy: me }
            : m,
        ),
      })
      await this.publishPrivateState()
      if (activeMatch) await this.sendUnmatchNotice(activeMatch, 'Blocked')
    }
  }

  async unblock(pubkeyInput: string): Promise<void> {
    const pubkey = requirePubkey(pubkeyInput)
    const state = this.currentState()
    if (!state.blocked.includes(pubkey)) return
    this.privateState.value = normalizePrivateState({ ...state, blocked: state.blocked.filter((p) => p !== pubkey) })
    await this.publishPrivateState()
  }

  /** Deprecated legacy API: incoming unilateral Loves do not exist. */
  async dismissIncomingLike(pubkeyInput: string): Promise<void> {
    const pubkey = requirePubkey(pubkeyInput)
    const state = this.currentState()
    if (!state.passed.includes(pubkey)) await this.pass(pubkey)
  }

  private async sendUnmatchNotice(match: DatingPrivateState['matches'][number], reason = 'Unmatched'): Promise<void> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) return
    try {
      await messengerService.sendDatingLetter(match.peerPubkey, {
        v: 1,
        type: 'dating-envelope',
        kind: 'unmatch',
        matchId: match.matchId,
        fromPubkey: me,
        toPubkey: match.peerPubkey,
        createdAt: Date.now(),
        reason,
      })
    } catch {
      /* local match revocation is authoritative; peer notice is best effort */
    }
  }

  /** Activate a mutual match only after cryptographic PSI match confirmation/ack. */
  private async activateMatch(peerPubkey: string): Promise<DatingPrivateState['matches'][number] | null> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const peer = peerPubkey.toLowerCase()
    if (!me || peer === me) return null
    const state = this.currentState()
    const matchId = deriveMatchId(me, peer)
    const existing = state.matches.find((m) => m.matchId === matchId || m.peerPubkey === peer)
    if (existing) {
      if (existing.status === 'unmatched') return existing
      const pending = this.pendingMatchProfiles.get(peer)
      if (pending && !existing.peerCard) {
        this.pendingMatchProfiles.delete(peer)
        this.updateMatch(existing.matchId, { peerCard: pending })
        await this.publishPrivateState()
      }
      return this.currentState().matches.find((m) => m.matchId === existing.matchId) ?? existing
    }
    if (!state.outgoingLikes.some((r) => r.peerPubkey === peer && r.status === 'active')) return null
    if (state.blocked.includes(peer)) return null
    const now = Date.now()
    const match: DatingPrivateState['matches'][number] = {
      matchId,
      peerPubkey: peer,
      createdAt: now,
      matchedAt: now,
      status: 'active',
      keyEpoch: 1,
    }
    const pending = this.pendingMatchProfiles.get(peer)
    if (pending) {
      match.peerCard = pending
      this.pendingMatchProfiles.delete(peer)
    }
    this.privateState.value = normalizePrivateState({ ...this.currentState(), matches: [...this.currentState().matches, match] })
    await this.publishPrivateState()
    this.notifyDating('match', `dating-match:${matchId}`, 'New mutual match', 'Open Dating to say hello privately.')
    void this.publishMatchesProfileToPeer(peer)
    return this.currentState().matches.find((m) => m.matchId === matchId) ?? match
  }

  async unmatch(matchId: string): Promise<void> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const match = this.currentState().matches.find((m) => m.matchId === matchId)
    if (!match) throw new Error('Match not found')
    if (match.status === 'unmatched') return
    const now = Date.now()
    const state = this.currentState()
    this.privateState.value = normalizePrivateState({
      ...state,
      matches: state.matches.map((m) =>
        m.matchId === matchId ? { ...m, status: 'unmatched' as const, unmatchedAt: now, unmatchedBy: me } : m,
      ),
      pendingPsiSessions: state.pendingPsiSessions.filter((s) => s.peerPubkey !== match.peerPubkey),
      pendingMatchConfirmations: state.pendingMatchConfirmations.filter((c) => c.peerPubkey !== match.peerPubkey),
      pendingPsiAcks: state.pendingPsiAcks.filter((a) => a.peerPubkey !== match.peerPubkey),
    })
    await this.publishPrivateState()
    await this.sendUnmatchNotice(match, 'Unmatched')
  }

  async rotateMatchKey(matchId: string): Promise<number> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const match = this.currentState().matches.find((m) => m.matchId === matchId && m.status === 'active')
    if (!match) throw new Error('Active match not found')
    if (this.currentState().blocked.includes(match.peerPubkey)) throw new Error('This participant is blocked')
    const nextEpoch = Math.min(1000, match.keyEpoch + 1)
    if (nextEpoch === match.keyEpoch) throw new Error('Match key rotation limit reached')
    await messengerService.sendDatingLetter(match.peerPubkey, {
      v: 1,
      type: 'dating-envelope',
      kind: 'key-rotate',
      matchId,
      fromPubkey: me,
      toPubkey: match.peerPubkey,
      keyEpoch: nextEpoch,
      createdAt: Date.now(),
    })
    this.updateMatch(matchId, { keyEpoch: nextEpoch })
    await this.publishPrivateState()
    return nextEpoch
  }

  matchView(matchId: string): DatingMatchView | null {
    const match = this.currentState().matches.find((m) => m.matchId === matchId)
    if (!match) return null
    const msgs = this.messagesForMatch(matchId)
    const lastRead = match.lastReadAt ?? 0
    return {
      match,
      peerCard: match.peerCard ?? this.cards.value[match.peerPubkey] ?? null,
      messages: msgs,
      unread: msgs.filter((m) => !m.fromMe && m.createdAt > lastRead).length,
      enforcement: enforcementForPubkey(this.moderationState.value, match.peerPubkey, Date.now()),
      blocked: this.currentState().blocked.includes(match.peerPubkey),
    }
  }

  messagesForMatch(matchId: string): DatingMessage[] {
    return this.messages.value.filter((m) => m.matchId === matchId)
  }

  async markMatchRead(matchId: string): Promise<void> {
    const match = this.currentState().matches.find((m) => m.matchId === matchId)
    if (!match) return
    const newest = this.messagesForMatch(matchId).reduce((max, m) => Math.max(max, m.createdAt), 0)
    if (newest <= (match.lastReadAt ?? 0)) return
    this.updateMatch(matchId, { lastReadAt: Date.now() })
    await this.publishPrivateState()
  }

  async sendMessage(
    matchId: string,
    text: string,
    attachment?: { name: string; mime: string; dataUrl: string; width?: number; height?: number },
  ): Promise<DatingMessage> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const match = this.currentState().matches.find((m) => m.matchId === matchId && m.status === 'active')
    if (!match) throw new Error('This match is no longer active')
    if (this.currentState().blocked.includes(match.peerPubkey)) throw new Error('This participant is blocked')
    const peerEnforcement = enforcementForPubkey(this.moderationState.value, match.peerPubkey, Date.now())
    if (isDatingInteractionBlocked(peerEnforcement) || this.isPlatformProfileHidden(match.peerPubkey)) {
      throw new Error('This participant is currently unavailable due to moderation')
    }
    const myEnforcement = enforcementForPubkey(this.moderationState.value, me, Date.now())
    if (isDatingInteractionBlocked(myEnforcement) || this.isPlatformProfileHidden(me)) {
      throw new Error('Dating interaction is restricted for your profile')
    }
    const messageId = newDatingId('dmsg')
    const createdAt = Date.now()
    const payload = normalizeDatingMessagePayload({
      v: 1,
      type: 'dating-message',
      matchId,
      messageId,
      fromPubkey: me,
      toPubkey: match.peerPubkey,
      text: text ?? '',
      ...(attachment ? { attachment } : {}),
      createdAt,
    })
    const conversationKey = this.nostr.nip44ConversationKey(match.peerPubkey)
    const box = await encryptMatchBox(conversationKey, matchId, match.keyEpoch, payload)
    const letter: DatingLetter = {
      v: 1,
      type: 'dating-envelope',
      kind: 'message',
      matchId,
      messageId,
      fromPubkey: me,
      toPubkey: match.peerPubkey,
      keyEpoch: match.keyEpoch,
      createdAt,
      box,
    }
    const optimistic: DatingMessage = {
      id: messageId,
      matchId,
      fromPubkey: me,
      toPubkey: match.peerPubkey,
      fromMe: true,
      text: payload.text,
      ...(payload.attachment ? { attachment: payload.attachment } : {}),
      createdAt,
      keyEpoch: match.keyEpoch,
      status: 'sending',
    }
    this.pushMessage(optimistic)
    try {
      await messengerService.sendDatingLetter(match.peerPubkey, letter)
      this.pushMessage({ ...optimistic, status: 'sent' })
      this.updateMatch(matchId, { lastMessageAt: createdAt, lastReadAt: Date.now() })
      await this.publishPrivateState()
      return this.messageMap.get(messageId) ?? { ...optimistic, status: 'sent' }
    } catch (err) {
      this.pushMessage({ ...optimistic, status: 'failed' })
      throw err
    }
  }

  // -------------------------------------------------------------------------
  // Private set membership (RFC 9497 OPRF over anonymous NIP-59 gift wraps)
  // -------------------------------------------------------------------------

  private localSecretKeyBytes(): Uint8Array | null {
    const hex = this.nostr.getSecretKeyHex()
    if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) return null
    return hexToBytes(hex.toLowerCase())
  }

  private async publishPsiGiftWrap(
    payload: Record<string, unknown>,
    recipientPubkey: string,
    signerSecretKey: Uint8Array,
    label: string,
  ): Promise<void> {
    const unsigned = {
      kind: DATING_PSI_RUMOR_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [] as string[][],
      content: JSON.stringify(payload),
    }
    const rumor = createRumor(unsigned, signerSecretKey)
    const seal = createSeal(rumor, signerSecretKey, recipientPubkey)
    const wrap = createWrap(seal, recipientPubkey)
    const { ok } = await this.nostr.publishSigned(wrap, label)
    if (ok === 0) throw new Error('No relay accepted the private Dating message — check Settings → Relays')
  }

  private async sendAnonymousPsiRequest(
    peerPubkey: string,
    sessionSecretKey: Uint8Array,
    request: DatingPsiRequest,
  ): Promise<void> {
    await this.publishPsiGiftWrap(request as unknown as Record<string, unknown>, peerPubkey, sessionSecretKey, 'dating private Love query')
  }

  private unwrapPsiGiftWrap(event: Event, recipientSecretKey: Uint8Array) {
    try {
      if (!verifySignedEvent(event)) return null
      const rumor = unwrapEvent(event, recipientSecretKey)
      return validateWrappedPsiRumor(event, rumor, (input) =>
        getEventHash({
          ...input,
          id: '',
          sig: '',
          pubkey: input.pubkey,
          kind: input.kind,
          created_at: input.created_at,
          tags: input.tags,
          content: input.content,
        } as Event),
      )
    } catch {
      return null
    }
  }

  private rememberPsiWrap(eventId: string): boolean {
    if (this.seenPsiWraps.has(eventId)) return false
    this.seenPsiWraps.add(eventId)
    if (this.seenPsiWraps.size > 5000) {
      const first = this.seenPsiWraps.values().next().value
      if (first) this.seenPsiWraps.delete(first)
    }
    return true
  }

  private async onPsiGiftWrap(event: Event): Promise<void> {
    if (!event || event.kind !== KINDS.GIFT_WRAP) return
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    const staticKey = this.localSecretKeyBytes()
    if (!staticKey) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    if (!this.rememberPsiWrap(event.id)) return
    const pTags = event.tags.filter((t) => Array.isArray(t) && t[0] === 'p' && typeof t[1] === 'string').map((t) => t[1].toLowerCase())
    if (pTags.includes(me)) {
      const unwrapped = this.unwrapPsiGiftWrap(event, staticKey)
      if (!unwrapped) return
      const type = unwrapped.payload.type
      if (type === 'dating-psi-request') {
        await this.handlePsiRequest(unwrapped.payload, unwrapped.senderPubkey)
      } else if (type === 'dating-match-confirm') {
        await this.handlePsiMatchConfirm(unwrapped.payload, unwrapped.senderPubkey)
      } else if (type === 'dating-match-ack') {
        await this.handlePsiMatchAck(unwrapped.payload, unwrapped.senderPubkey)
      }
      return
    }
    const session = this.currentState().pendingPsiSessions.find((s) => pTags.includes(s.sessionPubkey.toLowerCase()))
    if (!session) return
    if (psiRequestExpired(session.createdAt)) return
    const sessionKey = hexToBytes(session.sessionPrivateKey)
    const unwrapped = this.unwrapPsiGiftWrap(event, sessionKey)
    if (!unwrapped) return
    if (unwrapped.senderPubkey !== session.peerPubkey) return
    if (unwrapped.payload.type !== 'dating-psi-response') return
    await this.handlePsiResponse(session, unwrapped.payload)
  }

  private async handlePsiRequest(payload: Record<string, unknown>, senderSessionPubkey: string): Promise<void> {
    let request: DatingPsiRequest
    try {
      request = normalizeDatingPsiRequest(payload)
    } catch {
      return
    }
    // The anonymous request must be signed by the same ephemeral key that will
    // receive Bob's response; no static sender identity is present.
    if (request.replyPubkey !== senderSessionPubkey.toLowerCase()) return
    if (psiRequestExpired(request.createdAt)) return
    const now = Date.now()
    this.psiRequestTimes = this.psiRequestTimes.filter((ts) => now - ts < 60_000)
    if (this.psiRequestTimes.length >= DATING_PSI_RATE_LIMIT_PER_MINUTE) return
    this.psiRequestTimes.push(now)
    const me = this.nostr.pubkey.value?.toLowerCase()
    const staticKey = this.localSecretKeyBytes()
    if (!me || !staticKey) return
    if (this.currentState().processedPsiRequests.includes(request.sessionId)) return
    if (
      isDatingInteractionBlocked(enforcementForPubkey(this.moderationState.value, me, now)) ||
      this.isPlatformProfileHidden(me, now)
    ) {
      return
    }
    let keys: { secretKey: Uint8Array; publicKey: Uint8Array }
    try {
      keys = deriveLoveOprfKeys(bytesToHex(staticKey))
    } catch {
      return
    }
    const state = this.currentState()
    const pairTags: Uint8Array[] = []
    for (const love of state.outgoingLikes) {
      if (love.status !== 'active') continue
      const peer = love.peerPubkey
      if (peer === me || state.blocked.includes(peer)) continue
      if (this.isPlatformProfileHidden(peer, now)) continue
      if (isDatingInteractionBlocked(enforcementForPubkey(this.moderationState.value, peer, now))) continue
      try {
        const conversationKey = this.nostr.nip44ConversationKey(peer)
        pairTags.push(deriveLovePairTag(conversationKey, me, peer))
      } catch {
        /* skip malformed peer */
      }
    }
    let tokens: string[]
    let evaluated: Uint8Array
    try {
      tokens = buildLoveTokenBucket(keys.secretKey, pairTags)
      evaluated = blindEvaluateLoveToken(keys.secretKey, b64ToBytes(request.blinded))
    } catch {
      return
    }
    const response: DatingPsiResponse = {
      v: 1,
      protocol: DATING_PSI_PROTOCOL,
      type: 'dating-psi-response',
      sessionId: request.sessionId,
      requestHash: psiRequestHash(request),
      evaluated: bytesToB64(evaluated),
      tokens,
      createdAt: now,
    }
    try {
      await this.publishPsiGiftWrap(
        response as unknown as Record<string, unknown>,
        request.replyPubkey,
        staticKey,
        'Dating private match response',
      )
      const latest = this.currentState()
      if (!latest.processedPsiRequests.includes(request.sessionId)) {
        this.privateState.value = normalizePrivateState({
          ...latest,
          processedPsiRequests: [...latest.processedPsiRequests, request.sessionId].slice(-256),
        })
        await this.publishPrivateState()
      }
    } catch (err) {
      this.nostr.log('warn', 'dating', `Could not deliver private matching response: ${describeError(err)}`)
    }
  }

  private async handlePsiResponse(session: DatingPendingPsiSession, payload: Record<string, unknown>): Promise<void> {
    let response: DatingPsiResponse
    try {
      response = normalizeDatingPsiResponse(payload)
    } catch {
      return
    }
    if (response.sessionId !== session.sessionId || response.requestHash !== session.requestHash) return
    if (psiRequestExpired(session.createdAt) || !this.localSecretKeyBytes()) return
    const me = this.nostr.pubkey.value.toLowerCase()
    let matched = false
    let tokenBytes: Uint8Array | null = null
    try {
      const conversationKey = this.nostr.nip44ConversationKey(session.peerPubkey)
      const pairTag = deriveLovePairTag(conversationKey, me, session.peerPubkey)
      tokenBytes = finalizeLoveToken(pairTag, b64ToBytes(session.blindB64), b64ToBytes(response.evaluated))
      matched = loveTokenInBucket(tokenBytes, response.tokens)
    } catch {
      matched = false
    }
    const state = this.currentState()
    const removeSession = (s: DatingPrivateState) => s.pendingPsiSessions.filter((item) => item.sessionId !== session.sessionId)
    if (!matched) {
      this.privateState.value = normalizePrivateState({ ...state, pendingPsiSessions: removeSession(state) })
      await this.publishPrivateState()
      return
    }
    // A withdrawn/unmatched/blocked relationship never becomes a match.
    const existing = state.matches.find((m) => m.peerPubkey === session.peerPubkey) ?? null
    const activeLove = state.outgoingLikes.some((r) => r.peerPubkey === session.peerPubkey && r.status === 'active')
    if (!activeLove || existing?.status === 'unmatched' || state.blocked.includes(session.peerPubkey)) {
      this.privateState.value = normalizePrivateState({ ...state, pendingPsiSessions: removeSession(state) })
      await this.publishPrivateState()
      return
    }
    const matchId = deriveMatchId(me, session.peerPubkey)
    if (existing?.status === 'active') {
      this.privateState.value = normalizePrivateState({ ...state, pendingPsiSessions: removeSession(state) })
      await this.publishPrivateState()
      return
    }
    if (!tokenBytes) return
    const confirmation: DatingPendingMatchConfirmation = {
      peerPubkey: session.peerPubkey,
      matchId,
      sessionId: session.sessionId,
      tokenB64: bytesToB64(tokenBytes),
      createdAt: Date.now(),
      expiresAt: Date.now() + DATING_PSI_TTL_MS,
    }
    this.privateState.value = normalizePrivateState({
      ...state,
      pendingPsiSessions: removeSession(state),
      pendingMatchConfirmations: [
        ...state.pendingMatchConfirmations.filter(
          (c) => !(c.matchId === matchId && c.sessionId === confirmation.sessionId),
        ),
        confirmation,
      ],
    })
    await this.publishPrivateState()
    try {
      await this.sendPsiMatchConfirm(confirmation)
    } catch (err) {
      this.nostr.log('warn', 'dating', `Could not deliver private match confirmation yet: ${describeError(err)}`)
    }
  }

  private async sendPsiMatchConfirm(confirmation: DatingPendingMatchConfirmation): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    const staticKey = this.localSecretKeyBytes()
    if (!me || !staticKey) return
    const payload = {
      v: 1,
      protocol: DATING_PSI_PROTOCOL,
      type: 'dating-match-confirm',
      matchId: confirmation.matchId,
      sessionId: confirmation.sessionId,
      token: confirmation.tokenB64,
      fromPubkey: me,
      toPubkey: confirmation.peerPubkey,
      createdAt: Date.now(),
    }
    await this.publishPsiGiftWrap(payload, confirmation.peerPubkey, staticKey, 'Dating match confirmation')
  }

  private async handlePsiMatchConfirm(payload: Record<string, unknown>, senderPubkey: string): Promise<void> {
    let confirm
    try {
      confirm = normalizeDatingPsiMatchConfirm(payload)
    } catch {
      return
    }
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me || senderPubkey.toLowerCase() !== confirm.fromPubkey || confirm.toPubkey !== me) return
    if (psiRequestExpired(confirm.createdAt)) return
    const peer = confirm.fromPubkey
    if (peer === me || confirm.matchId !== deriveMatchId(me, peer)) return
    const state = this.currentState()
    if (state.blocked.includes(peer)) return
    const now = Date.now()
    if (
      isDatingInteractionBlocked(enforcementForPubkey(this.moderationState.value, me, now)) ||
      isDatingInteractionBlocked(enforcementForPubkey(this.moderationState.value, peer, now)) ||
      this.isPlatformProfileHidden(me, now) ||
      this.isPlatformProfileHidden(peer, now)
    ) {
      return
    }
    const activeLove = state.outgoingLikes.some((r) => r.peerPubkey === peer && r.status === 'active')
    if (!activeLove) return
    const existing = state.matches.find((m) => m.matchId === confirm.matchId || m.peerPubkey === peer) ?? null
    if (existing?.status === 'unmatched') return
    const staticKey = this.localSecretKeyBytes()
    if (!staticKey) return
    let expected: Uint8Array
    try {
      const keys = deriveLoveOprfKeys(bytesToHex(staticKey))
      const conversationKey = this.nostr.nip44ConversationKey(peer)
      const pairTag = deriveLovePairTag(conversationKey, me, peer)
      expected = evaluateLoveToken(keys.secretKey, pairTag)
    } catch {
      return
    }
    if (!constantTimeEqualBytes(expected, b64ToBytes(confirm.token))) return
    if (!existing) {
      const match = await this.activateMatch(peer)
      if (!match || match.status !== 'active') return
    }
    // Deliver an authenticated acknowledgment; Alice activates only after this ack.
    const ack: DatingPendingPsiAck = {
      peerPubkey: peer,
      matchId: confirm.matchId,
      sessionId: confirm.sessionId,
      createdAt: Date.now(),
    }
    const withAck = this.currentState()
    if (!withAck.pendingPsiAcks.some((a) => a.matchId === ack.matchId && a.sessionId === ack.sessionId)) {
      this.privateState.value = normalizePrivateState({ ...withAck, pendingPsiAcks: [...withAck.pendingPsiAcks, ack] })
      await this.publishPrivateState()
    }
    try {
      await this.sendPsiMatchAck(ack)
      const latest = this.currentState()
      this.privateState.value = normalizePrivateState({
        ...latest,
        pendingPsiAcks: latest.pendingPsiAcks.filter((a) => !(a.matchId === ack.matchId && a.sessionId === ack.sessionId)),
      })
      await this.publishPrivateState()
    } catch {
      /* retained in pendingPsiAcks for retry */
    }
  }

  private async sendPsiMatchAck(ack: DatingPendingPsiAck): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    const staticKey = this.localSecretKeyBytes()
    if (!me || !staticKey) return
    const payload = {
      v: 1,
      protocol: DATING_PSI_PROTOCOL,
      type: 'dating-match-ack',
      matchId: ack.matchId,
      sessionId: ack.sessionId,
      fromPubkey: me,
      toPubkey: ack.peerPubkey,
      createdAt: Date.now(),
    }
    await this.publishPsiGiftWrap(payload, ack.peerPubkey, staticKey, 'Dating match acknowledgment')
  }

  private async handlePsiMatchAck(payload: Record<string, unknown>, senderPubkey: string): Promise<void> {
    let ack
    try {
      ack = normalizeDatingPsiMatchAck(payload)
    } catch {
      return
    }
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me || senderPubkey.toLowerCase() !== ack.fromPubkey || ack.toPubkey !== me) return
    if (psiRequestExpired(ack.createdAt)) return
    const peer = ack.fromPubkey
    if (peer === me || ack.matchId !== deriveMatchId(me, peer)) return
    const state = this.currentState()
    if (state.blocked.includes(peer)) return
    const confirmation = state.pendingMatchConfirmations.find(
      (c) => c.peerPubkey === peer && c.matchId === ack.matchId && c.sessionId === ack.sessionId,
    )
    if (!confirmation) return
    const activeLove = state.outgoingLikes.some((r) => r.peerPubkey === peer && r.status === 'active')
    if (!activeLove) return
    const existing = state.matches.find((m) => m.peerPubkey === peer) ?? null
    if (existing?.status === 'unmatched') return
    this.privateState.value = normalizePrivateState({
      ...state,
      pendingMatchConfirmations: state.pendingMatchConfirmations.filter(
        (c) => !(c.matchId === ack.matchId && c.sessionId === ack.sessionId),
      ),
      pendingPsiSessions: state.pendingPsiSessions.filter((s) => s.peerPubkey !== peer),
    })
    await this.publishPrivateState()
    await this.activateMatch(peer)
  }

  private async flushPendingPsi(): Promise<void> {
    if (this.psiFlushBusy || !this.started) return
    this.psiFlushBusy = true
    try {
      const me = this.nostr.pubkey.value?.toLowerCase()
      if (!me || !this.localSecretKeyBytes()) return
      const confirms = [...this.currentState().pendingMatchConfirmations].filter((c) => !psiRequestExpired(c.createdAt))
      for (const confirmation of confirms) {
        try {
          await this.sendPsiMatchConfirm(confirmation)
        } catch {
          break
        }
      }
      const acks = [...this.currentState().pendingPsiAcks]
      for (const ack of acks) {
        try {
          await this.sendPsiMatchAck(ack)
          const latest = this.currentState()
          this.privateState.value = normalizePrivateState({
            ...latest,
            pendingPsiAcks: latest.pendingPsiAcks.filter(
              (a) => !(a.matchId === ack.matchId && a.sessionId === ack.sessionId),
            ),
          })
          await this.publishPrivateState()
        } catch {
          break
        }
      }
    } finally {
      this.psiFlushBusy = false
    }
  }

  private async onDatingLetter(input: IncomingDatingLetter): Promise<void> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) return
    if (input.peerPubkey.toLowerCase() === me) return
    let letter: DatingLetter
    try {
      letter = normalizeDatingLetter(input.letter)
    } catch {
      // Legacy unilateral like/unlike letters and unknown kinds are rejected/ignored.
      return
    }
    const peer = input.peerPubkey.toLowerCase()
    if (letter.fromPubkey !== peer || letter.toPubkey !== me) return
    if (input.fromMe && letter.kind !== 'message' && letter.kind !== 'key-rotate' && letter.kind !== 'unmatch') return
    if (this.currentState().blocked.includes(peer)) return
    try {
      if (letter.kind === 'match-profile') {
        if (input.fromMe) return
        const expectedMatch = deriveMatchId(me, peer)
        if (letter.matchId !== expectedMatch) return
        if (
          isDatingInteractionBlocked(enforcementForPubkey(this.moderationState.value, me, Date.now())) ||
          isDatingInteractionBlocked(enforcementForPubkey(this.moderationState.value, peer, Date.now())) ||
          this.isPlatformProfileHidden(me, Date.now()) ||
          this.isPlatformProfileHidden(peer, Date.now())
        ) {
          return
        }
        if (letter.card.pubkey !== peer || letter.card.visibility !== 'matches') return
        const evidence = validateAgeEvidence(letter.card.ageProof, letter.card.ageCredential, {
          subjectPubkey: peer,
          trustedIssuers: this.trustedAgeIssuers.value,
        })
        if (!evidence.valid) return
        const match = this.currentState().matches.find((m) => m.matchId === expectedMatch)
        if (!match) {
          this.pendingMatchProfiles.set(peer, letter.card)
          return
        }
        if (match.status !== 'active') return
        this.updateMatch(expectedMatch, { peerCard: letter.card })
        await this.publishPrivateState()
        return
      }
      if (letter.kind === 'message') {
        const match = this.currentState().matches.find((m) => m.matchId === letter.matchId && m.peerPubkey === peer)
        if (!match) return
        if (match.status !== 'active') return
        if (this.currentState().blocked.includes(peer)) return
        const peerEnforcement = enforcementForPubkey(this.moderationState.value, peer, Date.now())
        const myEnforcement = enforcementForPubkey(this.moderationState.value, me, Date.now())
        if (
          isDatingInteractionBlocked(peerEnforcement) ||
          isDatingInteractionBlocked(myEnforcement) ||
          this.isPlatformProfileHidden(me, Date.now()) ||
          this.isPlatformProfileHidden(peer, Date.now())
        ) {
          return
        }
        if (letter.keyEpoch < 1 || letter.keyEpoch > 1000) return
        if (this.messageMap.has(letter.messageId)) return
        const conversationKey = this.nostr.nip44ConversationKey(peer)
        let payload: DatingMessagePayload
        try {
          const boxPlain = await decryptMatchBox(conversationKey, letter.matchId, letter.keyEpoch, letter.box)
          payload = normalizeDatingMessagePayload(boxPlain)
        } catch {
          return
        }
        if (
          payload.matchId !== letter.matchId ||
          payload.messageId !== letter.messageId ||
          payload.fromPubkey !== letter.fromPubkey ||
          payload.toPubkey !== letter.toPubkey
        ) {
          return
        }
        const message: DatingMessage = {
          id: payload.messageId,
          matchId: payload.matchId,
          fromPubkey: payload.fromPubkey,
          toPubkey: payload.toPubkey,
          fromMe: input.fromMe,
          text: payload.text,
          ...(payload.attachment ? { attachment: payload.attachment } : {}),
          createdAt: payload.createdAt,
          keyEpoch: letter.keyEpoch,
          status: 'sent',
        }
        this.pushMessage(message)
        if (letter.keyEpoch > match.keyEpoch) {
          this.updateMatch(match.matchId, { keyEpoch: letter.keyEpoch, lastMessageAt: payload.createdAt })
        } else {
          this.updateMatch(match.matchId, { lastMessageAt: payload.createdAt })
        }
        await this.publishPrivateState()
        if (!input.fromMe && this.shouldNotifyForLetter(input)) {
          this.notifyDating('message', `dating-msg:${payload.messageId}`, 'New message from a match', 'Open Dating to reply privately.')
        }
        return
      }
      if (letter.kind === 'key-rotate') {
        const match = this.currentState().matches.find((m) => m.matchId === letter.matchId && m.peerPubkey === peer)
        if (!match || match.status !== 'active') return
        if (letter.keyEpoch <= match.keyEpoch || letter.keyEpoch > 1000) return
        this.updateMatch(match.matchId, { keyEpoch: letter.keyEpoch })
        await this.publishPrivateState()
        return
      }
      if (letter.kind === 'unmatch') {
        const match = this.currentState().matches.find((m) => m.matchId === letter.matchId && m.peerPubkey === peer)
        if (!match || match.status === 'unmatched') return
        this.updateMatch(match.matchId, { status: 'unmatched', unmatchedAt: Date.now(), unmatchedBy: peer })
        await this.publishPrivateState()
        if (!input.fromMe && this.shouldNotifyForLetter(input)) {
          this.notifyDating('match', `dating-unmatch:${match.matchId}:${letter.createdAt}`, 'Match ended', 'A match unmatched you. New messages are disabled.')
        }
      }
    } catch (err) {
      this.nostr.log('warn', 'dating', `Rejected Dating letter: ${describeError(err)}`)
    }
  }

  // -------------------------------------------------------------------------
  // Reports, evidence and appeals
  // -------------------------------------------------------------------------

  myEnforcement(): DatingEnforcementState {
    const me = this.nostr.pubkey.value.toLowerCase()
    return enforcementForPubkey(this.moderationState.value, me, Date.now())
  }

  /** All moderation decisions addressed to the current identity (for status display and appeals). */
  myModerationDecisions(): DatingEnforcementDecision[] {
    const me = this.nostr.pubkey.value.toLowerCase()
    return Object.values(this.moderationState.value.decisions)
      .filter((d) => d.targetPubkey === me)
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  /** Append-only moderation action audit trail (signed events), newest first. */
  moderationAuditLog(): DatingModerationActionView[] {
    return [...this.actionEvents.values()]
      .sort((a, b) => b.payload.createdAt - a.payload.createdAt || a.eventId.localeCompare(b.eventId))
      .map((record) => this.actionView(record))
  }

  enforcementFor(pubkey: string): DatingEnforcementState {
    return enforcementForPubkey(this.moderationState.value, pubkey, Date.now())
  }

  myReportStatus(reportId: string): DatingReportCase | null {
    return this.moderationState.value.reports[reportId] ?? null
  }

  myReports(): Array<{
    reportId: string
    targetPubkey: string
    category: DatingReportCategory
    categoryLabel: string
    createdAt: number
    status: DatingReportStatus
    statusLabel: string
    assignedModeratorPubkey: string | null
    decisionReason: string | null
  }> {
    return this.currentState().reports.map((r) => {
      const c = this.moderationState.value.reports[r.reportId]
      return {
        reportId: r.reportId,
        targetPubkey: r.targetPubkey,
        category: r.category,
        categoryLabel: DATING_REPORT_CATEGORY_LABELS[r.category],
        createdAt: r.createdAt,
        status: c?.status ?? 'pending',
        statusLabel: DATING_REPORT_STATUS_LABELS[c?.status ?? 'pending'],
        assignedModeratorPubkey: c?.assignedModeratorPubkey ?? null,
        decisionReason: c?.lastDecision?.reason ?? null,
      }
    })
  }

  myAppeals(): Array<{
    appealId: string
    targetDecisionEventId: string
    createdAt: number
    status: DatingAppealState['status'] | 'unknown'
    outcome: DatingAppealState['outcome']
    reason: string
    decidedAt: number | null
    reviewerPubkey: string | null
  }> {
    return this.currentState().appeals.map((a) => {
      const state = this.moderationState.value.appeals[a.appealId]
      return {
        appealId: a.appealId,
        targetDecisionEventId: a.targetDecisionEventId,
        createdAt: a.createdAt,
        status: state?.status ?? 'unknown',
        outcome: state?.outcome ?? null,
        reason: state?.reason ?? '',
        decidedAt: state?.decidedAt ?? null,
        reviewerPubkey: state?.reviewerPubkey ?? null,
      }
    })
  }

  private async prepareEvidenceFiles(
    files: Array<{ name: string; mime: string; dataUrl: string; kind?: 'image' | 'file' }> | undefined,
    createdAt: number,
    retentionUntil: number,
  ): Promise<DatingEvidenceFile[]> {
    const out: DatingEvidenceFile[] = []
    if (!files?.length) return out
    if (files.length > DATING_LIMITS.maxEvidenceFiles) {
      throw new Error(`At most ${DATING_LIMITS.maxEvidenceFiles} evidence files can be submitted`)
    }
    for (const file of files.slice(0, DATING_LIMITS.maxEvidenceFiles)) {
      const name = cleanText(file.name, 120) || 'evidence'
      const mime = cleanText(file.mime, 60) || 'application/octet-stream'
      if (typeof file.dataUrl !== 'string' || !file.dataUrl.startsWith('data:') || file.dataUrl.length > 400_000) {
        throw new Error('Invalid evidence file data')
      }
      const { keyB64 } = await generateDatingKey()
      const blobRef = await this.publishEncryptedBlob(
        'evidence',
        keyB64,
        { v: 1, type: 'dating-evidence-blob', name, mime, dataUrl: file.dataUrl, createdAt },
        { mime, expiresAt: retentionUntil, createdAt },
      )
      out.push({
        id: newDatingId('devf'),
        name,
        mime,
        size: Math.floor((file.dataUrl.length * 3) / 4),
        sha256: blobRef.sha256,
        keyB64,
        blobRef,
      })
    }
    return out
  }

  async submitReport(input: DatingReportInput): Promise<{ reportId: string; status: DatingReportStatus }> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    this.assertCanParticipate()
    if (!this.profile.value) throw new Error('Create a Dating profile before reporting')
    const targetPubkey = requirePubkey(input.targetPubkey, 'report target')
    if (targetPubkey === me) throw new Error('You cannot report yourself')
    if (!isDatingReportCategory(input.category)) throw new Error('Choose a report category')
    const description = cleanText(input.description, DATING_LIMITS.reportDescription)
    if (!description) throw new Error('Describe the problem in your report')
    const state = this.currentState()
    const now = Date.now()
    const recent = state.reports.filter((r) => now - r.createdAt < 86_400_000 && r.targetPubkey === targetPubkey && r.category === input.category)
    if (recent.length) throw new Error('You already reported this profile for this category recently')
    const lastReport = state.reports.reduce((max, r) => Math.max(max, r.createdAt), 0)
    if (lastReport && now - lastReport < TIMINGS.datingReportCooldownMs) {
      throw new Error('Please wait briefly before submitting another report')
    }
    if (state.reports.filter((r) => now - r.createdAt < 3_600_000).length >= DATING_LIMITS.maxReportsPerHour) {
      throw new Error('Too many reports in the last hour — try again later')
    }
    if (input.matchId) {
      const match = state.matches.find((m) => m.matchId === input.matchId && m.peerPubkey === targetPubkey)
      if (!match) throw new Error('Match not found for the selected participant')
    }
    const selectedMessages: DatingReportPayload['selectedMessages'] = []
    if (input.selectedMessageIds?.length) {
      if (input.selectedMessageIds.length > DATING_LIMITS.maxEvidenceMessages) {
        throw new Error('Too many selected messages')
      }
      for (const id of input.selectedMessageIds) {
        const msg = this.messageMap.get(id)
        if (!msg) throw new Error('Selected message not found in your matches')
        if (input.matchId && msg.matchId !== input.matchId) throw new Error('Selected message does not belong to this match')
        if (msg.fromPubkey !== targetPubkey && msg.toPubkey !== targetPubkey) {
          throw new Error('Selected message does not involve this participant')
        }
        selectedMessages.push({
          id: msg.id,
          matchId: msg.matchId,
          fromPubkey: msg.fromPubkey,
          text: msg.text,
          createdAt: msg.createdAt,
        })
      }
    }
    const reportId = newDatingId('drep')
    const retentionUntil = now + DATING_LIMITS.evidenceRetentionDays * 86_400_000
    const files = await this.prepareEvidenceFiles(input.evidenceFiles, now, retentionUntil)
    const payload = normalizeReportPayload({
      v: 1,
      type: 'dating-report',
      reportId,
      reporterPubkey: me,
      targetPubkey,
      category: input.category,
      description,
      ...(input.context && cleanText(input.context, DATING_LIMITS.reportContext) ? { context: cleanText(input.context, DATING_LIMITS.reportContext) } : {}),
      ...(input.matchId ? { matchId: input.matchId } : {}),
      selectedMessages,
      files,
      createdAt: now,
      evidenceRetentionUntil: retentionUntil,
    })
    const recipients = moderationRecipientsForScopes(this.governance.value?.payload ?? null, this.trustedRoots.value, ['dating'], now)
    const envelope = await this.sealEnvelope('report', reportId, me, payload, recipients, now)
    const template = buildDatingSealedTemplate({ kind: 'report', envelope }, { hashtag: this.hashtag, createdAt: Math.max(nowSec(), 1) })
    const event = this.nostr.sign(template)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `dating report ${reportId.slice(0, 12)}…`)
    if (ok === 0) throw new Error('No relay accepted the Dating report')
    this.reportEvents.set(reportId, { eventId: event.id, createdAt: now, authorPubkey: me, envelope })
    this.reportPayloadCache.set(reportId, payload)
    this.privateState.value = normalizePrivateState({
      ...state,
      reports: [...state.reports, { reportId, targetPubkey, category: input.category, createdAt: now }],
    })
    await this.publishPrivateState()
    this.rebuildModerationState()
    this.notifyDating('report', `dating-report-submitted:${reportId}`, 'Report submitted', `Report ${reportId} was submitted to Dating moderators.`)
    return { reportId, status: 'pending' }
  }

  async submitAppeal(input: { targetDecisionEventId: string; explanation: string; evidenceFiles?: DatingReportInput['evidenceFiles'] }): Promise<{ appealId: string }> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const targetDecisionEventId = input.targetDecisionEventId.toLowerCase()
    const decision = this.moderationState.value.decisions[targetDecisionEventId]
    if (!decision || decision.targetPubkey !== me) {
      throw new Error('Moderation decision not found for your profile')
    }
    const explanation = cleanText(input.explanation, DATING_LIMITS.appealExplanation)
    if (!explanation) throw new Error('Explain why you are appealing this decision')
    const state = this.currentState()
    const existing = state.appeals.filter((a) => a.targetDecisionEventId === targetDecisionEventId)
    if (existing.length >= DATING_LIMITS.maxAppealsPerDecision) {
      throw new Error('You have reached the maximum number of appeals for this decision')
    }
    const appealId = newDatingId('dapp')
    const now = Date.now()
    const retentionUntil = now + DATING_LIMITS.evidenceRetentionDays * 86_400_000
    const files = await this.prepareEvidenceFiles(input.evidenceFiles, now, retentionUntil)
    const payload = normalizeAppealPayload({
      v: 1,
      type: 'dating-appeal',
      appealId,
      appellantPubkey: me,
      targetDecisionEventId,
      explanation,
      files,
      createdAt: now,
    })
    const recipients = moderationRecipientsForScopes(this.governance.value?.payload ?? null, this.trustedRoots.value, ['dating'], now)
    const envelope = await this.sealEnvelope('appeal', appealId, me, payload, recipients, now)
    const template = buildDatingSealedTemplate({ kind: 'appeal', envelope }, { hashtag: this.hashtag })
    const event = this.nostr.sign(template)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `dating appeal ${appealId.slice(0, 12)}…`)
    if (ok === 0) throw new Error('No relay accepted the Dating appeal')
    this.appealEvents.set(appealId, { eventId: event.id, createdAt: now, authorPubkey: me, envelope })
    this.privateState.value = normalizePrivateState({
      ...state,
      appeals: [...state.appeals, { appealId, targetDecisionEventId, createdAt: now }],
    })
    await this.publishPrivateState()
    this.rebuildModerationState()
    this.notifyDating('moderation', `dating-appeal-submitted:${appealId}`, 'Appeal submitted', `Appeal ${appealId} was sent to Dating moderators.`)
    return { appealId }
  }

  // -------------------------------------------------------------------------
  // Moderator methods (re-authorize on every call)
  // -------------------------------------------------------------------------

  private assertModerator(): string {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    if (!isModeratorForScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, me, 'dating', Date.now())) {
      throw new Error('Only active Dating moderators can perform this action')
    }
    return me
  }

  isModeratorNow(pubkey = this.nostr.pubkey.value): boolean {
    if (!pubkey) return false
    return isModeratorForScopeAt(this.governance.value?.payload ?? null, this.trustedRoots.value, pubkey, 'dating', Date.now())
  }

  activeModerators(): string[] {
    return moderationRecipientsForScopes(this.governance.value?.payload ?? null, this.trustedRoots.value, ['dating'], Date.now())
  }

  async publishGovernanceModerators(moderatorsInput: string[]): Promise<DatingGovernancePayload> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const roots = this.trustedRoots.value
    if (!roots.includes(me)) throw new Error('Only a configured governance root can update Dating moderators')
    const desired = parseRootList(moderatorsInput)
    const now = Date.now()
    const current = this.governance.value?.payload ?? null
    const existing = new Map((current?.moderators ?? []).map((e) => [e.pubkey, { ...e }]))
    const entries = [...(current?.moderators ?? []).map((e) => ({ ...e }))]
    for (const entry of entries) {
      if (!desired.includes(entry.pubkey) && entry.removedAt === null) entry.removedAt = now
    }
    for (const pk of desired) {
      const found = entries.find((e) => e.pubkey === pk)
      if (found) {
        if (found.removedAt !== null) {
          found.addedAt = now
          found.removedAt = null
          delete found.suspendedAt
          delete found.suspendedUntil
        }
        if (found.scopes === undefined) found.scopes = [...ALL_MODERATOR_SCOPES]
      } else if (!existing.has(pk)) {
        entries.push({ pubkey: pk, addedAt: now, removedAt: null, scopes: [...ALL_MODERATOR_SCOPES] })
      }
    }
    const payload: DatingGovernancePayload = {
      v: 1,
      type: 'dating-governance',
      moderators: entries,
      updatedAt: now,
      sequence: (current?.sequence ?? 0) + 1,
    }
    let maxStoredSec = 0
    for (const rec of this.governanceEvents.values()) {
      if (rec.signerPubkey === me) maxStoredSec = Math.max(maxStoredSec, rec.eventCreatedAtSec)
    }
    const template = buildDatingGovernanceTemplate(payload, { hashtag: this.hashtag, createdAt: Math.max(nowSec(), maxStoredSec + 1, 1) })
    const event = this.nostr.sign(template)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `dating governance seq ${payload.sequence}`)
    if (ok === 0) throw new Error('No relay accepted the Dating governance update')
    const record: DatingGovernanceEventRecord = {
      eventId: event.id,
      signerPubkey: me,
      eventCreatedAtSec: event.created_at,
      payload: normalizeGovernancePayloadForPublish(payload),
    }
    this.governanceEvents.set(record.eventId, record)
    this.governance.value = pickLatestGovernance([...this.governanceEvents.values()], roots)
    this.rebuildModerationState()
    await this.refreshModerationData().catch(() => undefined)
    return payload
  }

  async addModerator(pubkeyInput: string, scopes?: ModeratorScope[]): Promise<DatingGovernancePayload> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!this.trustedRoots.value.includes(me)) throw new Error('Only a configured governance root can add moderators')
    const pk = requirePubkey(pubkeyInput, 'moderator public key')
    const current = this.governance.value?.payload ?? null
    addModeratorToGovernance(current, this.trustedRoots.value, pk, Date.now(), scopes ? { scopes } : {})
    const nextActive = new Set((current?.moderators ?? []).filter((e) => e.removedAt === null).map((e) => e.pubkey))
    nextActive.add(pk)
    return await this.publishGovernanceModerators([...nextActive])
  }

  async removeModerator(pubkeyInput: string): Promise<DatingGovernancePayload> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!this.trustedRoots.value.includes(me)) throw new Error('Only a configured governance root can remove moderators')
    const pk = requirePubkey(pubkeyInput, 'moderator public key')
    const current = this.governance.value?.payload ?? null
    removeModeratorFromGovernance(current, this.trustedRoots.value, pk, Date.now())
    const nextActive = (current?.moderators ?? []).filter((e) => e.pubkey !== pk && e.removedAt === null).map((e) => e.pubkey)
    return await this.publishGovernanceModerators(nextActive)
  }

  async suspendModerator(pubkeyInput: string, durationHours: number, reason = ''): Promise<DatingGovernancePayload> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!this.trustedRoots.value.includes(me)) throw new Error('Only a configured governance root can suspend moderators')
    const pk = requirePubkey(pubkeyInput, 'moderator public key')
    const now = Date.now()
    const next = suspendModeratorInGovernance(
      this.governance.value?.payload ?? null,
      this.trustedRoots.value,
      pk,
      now + Math.max(1, Math.floor(durationHours)) * 3_600_000,
      now,
      reason,
    )
    return await this.publishGovernanceModerators(next.moderators.filter((e) => e.removedAt === null).map((e) => e.pubkey))
  }

  async restoreModerator(pubkeyInput: string, reason = ''): Promise<DatingGovernancePayload> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!this.trustedRoots.value.includes(me)) throw new Error('Only a configured governance root can restore moderators')
    const pk = requirePubkey(pubkeyInput, 'moderator public key')
    const next = restoreModeratorInGovernance(this.governance.value?.payload ?? null, this.trustedRoots.value, pk, Date.now(), reason)
    return await this.publishGovernanceModerators(next.moderators.filter((e) => e.removedAt === null).map((e) => e.pubkey))
  }

  async moderationCases(filter: {
    status?: DatingReportStatus | 'all'
    category?: DatingReportCategory | 'all'
    assigned?: 'me' | 'unassigned' | 'all'
    open?: boolean
    from?: number
    to?: number
  } = {}): Promise<DatingModerationCaseView[]> {
    this.assertModerator()
    await this.refreshModerationData()
    const now = Date.now()
    const cases: DatingModerationCaseView[] = []
    for (const [reportId, entry] of this.reportEvents) {
      const payload = this.reportPayloadCache.get(reportId)
      if (!payload) continue
      const caseState = this.moderationState.value.reports[reportId]
      if (!caseState) continue
      if (filter.status && filter.status !== 'all' && caseState.status !== filter.status) continue
      if (filter.category && filter.category !== 'all' && payload.category !== filter.category) continue
      if (filter.assigned === 'me' && caseState.assignedModeratorPubkey !== this.nostr.pubkey.value.toLowerCase()) continue
      if (filter.assigned === 'unassigned' && caseState.assignedModeratorPubkey) continue
      const resolved = caseState.status.startsWith('resolved_')
      if (filter.open === true && resolved) continue
      if (filter.open === false && !resolved) continue
      if (filter.from && entry.createdAt < filter.from) continue
      if (filter.to && entry.createdAt > filter.to) continue
      const reportCount24h = [...this.reportPayloadCache.values()].filter(
        (r) => r.targetPubkey === payload.targetPubkey && Math.abs(now - r.createdAt) < 86_400_000,
      ).length
      const actionsForReport = caseState.actions.map((a) => this.actionView(a))
      const notes = [...this.notePayloadCache.values()]
        .filter((n) => n.reportId === reportId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((n) => ({ ...n, eventId: this.noteEvents.get(n.noteId)?.eventId ?? '' }))
      const appeals: DatingAppealModerationView[] = []
      for (const appealId of caseState.appealIds) {
        const appealPayload = this.appealPayloadCache.get(appealId)
        const appealState = this.moderationState.value.appeals[appealId]
        if (!appealState) continue
        const decision = appealPayload ? this.moderationState.value.decisions[appealPayload.targetDecisionEventId] : undefined
        appeals.push({
          appealId,
          eventId: this.appealEvents.get(appealId)?.eventId ?? '',
          appellantPubkey: appealPayload?.appellantPubkey ?? appealState.appellantPubkey ?? '',
          targetDecisionEventId: appealPayload?.targetDecisionEventId ?? appealState.targetDecisionEventId ?? '',
          explanation: appealPayload?.explanation ?? '',
          files: appealPayload?.files ?? [],
          createdAt: appealPayload?.createdAt ?? appealState.createdAt,
          status: appealState.status,
          assignedModeratorPubkey: appealState.assignedModeratorPubkey,
          reviewerPubkey: appealState.reviewerPubkey,
          outcome: appealState.outcome,
          outcomeReason: appealState.reason,
          decidedAt: appealState.decidedAt,
          originalModeratorPubkey: decision?.actorPubkey ?? null,
          originalAction: decision?.action ?? null,
        })
      }
      cases.push({
        reportId,
        eventId: entry.eventId,
        createdAt: entry.createdAt,
        reporterPubkey: payload.reporterPubkey,
        targetPubkey: payload.targetPubkey,
        category: payload.category,
        categoryLabel: DATING_REPORT_CATEGORY_LABELS[payload.category],
        description: payload.description,
        ...(payload.context ? { context: payload.context } : {}),
        ...(payload.matchId ? { matchId: payload.matchId } : {}),
        selectedMessages: payload.selectedMessages,
        files: payload.files,
        evidenceRetentionUntil: payload.evidenceRetentionUntil,
        evidenceExpired: now > payload.evidenceRetentionUntil,
        status: caseState.status,
        statusLabel: DATING_REPORT_STATUS_LABELS[caseState.status],
        assignedModeratorPubkey: caseState.assignedModeratorPubkey,
        actions: actionsForReport,
        internalNotes: notes,
        appeals,
        targetProfile: this.cards.value[payload.targetPubkey] ?? null,
        targetEnforcement: enforcementForPubkey(this.moderationState.value, payload.targetPubkey, now),
        reportCount24h,
        possibleCoordinatedReporting: reportCount24h >= 3,
      })
    }
    return cases.sort((a, b) => {
      const openA = a.status.startsWith('resolved_') ? 1 : 0
      const openB = b.status.startsWith('resolved_') ? 1 : 0
      return openA - openB || b.createdAt - a.createdAt || a.reportId.localeCompare(b.reportId)
    })
  }

  private actionView(a: DatingModerationActionRecord): DatingModerationActionView {
    return {
      eventId: a.eventId,
      action: a.payload.action,
      actorPubkey: a.payload.actorPubkey,
      createdAt: a.payload.createdAt,
      reason: a.payload.reason,
      policy: a.payload.policy,
      ...(a.payload.category ? { category: a.payload.category } : {}),
      ...(a.payload.durationHours !== undefined ? { durationHours: a.payload.durationHours } : {}),
      ...(a.payload.expiresAt !== undefined ? { expiresAt: a.payload.expiresAt } : {}),
      ...(a.payload.decision ? { decision: a.payload.decision } : {}),
      ...(a.payload.targetDecisionEventId ? { targetDecisionEventId: a.payload.targetDecisionEventId } : {}),
      ...(a.payload.assignedModeratorPubkey ? { assignedModeratorPubkey: a.payload.assignedModeratorPubkey } : {}),
      ...(a.payload.targetPubkey ? { targetPubkey: a.payload.targetPubkey } : {}),
      ...(a.payload.reportId ? { reportId: a.payload.reportId } : {}),
      ...(a.payload.appealId ? { appealId: a.payload.appealId } : {}),
    }
  }

  appealsForModeration(): DatingAppealModerationView[] {
    this.assertModerator()
    const out: DatingAppealModerationView[] = []
    for (const appeal of Object.values(this.moderationState.value.appeals)) {
      const payload = this.appealPayloadCache.get(appeal.appealId)
      if (!payload) continue
      const decision = this.moderationState.value.decisions[payload.targetDecisionEventId]
      out.push({
        appealId: appeal.appealId,
        eventId: this.appealEvents.get(appeal.appealId)?.eventId ?? '',
        appellantPubkey: payload.appellantPubkey,
        targetDecisionEventId: payload.targetDecisionEventId,
        explanation: payload.explanation,
        files: payload.files,
        createdAt: payload.createdAt,
        status: appeal.status,
        assignedModeratorPubkey: appeal.assignedModeratorPubkey,
        reviewerPubkey: appeal.reviewerPubkey,
        outcome: appeal.outcome,
        outcomeReason: appeal.reason,
        decidedAt: appeal.decidedAt,
        originalModeratorPubkey: decision?.actorPubkey ?? null,
        originalAction: decision?.action ?? null,
      })
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  async addModerationNote(reportId: string, text: string): Promise<DatingModerationNotePayload> {
    const me = this.assertModerator()
    const clean = cleanText(text, 3000)
    if (!clean) throw new Error('Write an internal note first')
    const noteId = newDatingId('dnote')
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
    const recipients = moderationRecipientsForScopes(this.governance.value?.payload ?? null, this.trustedRoots.value, ['dating'], now)
    const envelope = await this.sealEnvelope('note', noteId, me, payload, recipients, now)
    const template = buildDatingSealedTemplate({ kind: 'note', envelope }, { hashtag: this.hashtag })
    const event = this.nostr.sign(template)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `dating moderation note ${noteId.slice(0, 12)}…`)
    if (ok === 0) throw new Error('No relay accepted the internal moderation note')
    this.noteEvents.set(noteId, { eventId: event.id, createdAt: now, authorPubkey: me, envelope })
    this.notePayloadCache.set(noteId, payload)
    this.rebuildModerationState()
    return payload
  }

  async moderateReport(input: DatingModerationActionInput): Promise<DatingModerationActionRecord> {
    const me = this.assertModerator()
    const now = Date.now()
    let targetPubkey = input.targetPubkey
    let reportId = input.reportId
    let category = input.category
    if (reportId) {
      const payload = this.reportPayloadCache.get(reportId)
      if (!payload) {
        await this.refreshModerationData()
      }
    }
    const reportPayload = reportId ? this.reportPayloadCache.get(reportId) : undefined
    if (reportPayload) {
      targetPubkey = targetPubkey ?? reportPayload.targetPubkey
      category = category ?? reportPayload.category
    }
    if (['warning', 'suspend', 'remove', 'restrict'].includes(input.action) && !targetPubkey) {
      throw new Error('Enforcement action requires a target profile')
    }
    let expiresAt = input.expiresAt
    if (input.action === 'suspend' && expiresAt === undefined && input.durationHours !== undefined) {
      expiresAt = now + input.durationHours * 3_600_000
    }
    if (input.action === 'restrict' && expiresAt === undefined && input.durationHours !== undefined) {
      expiresAt = now + input.durationHours * 3_600_000
    }
    const payload = normalizeModerationActionPayload({
      v: 1,
      type: 'dating-moderation-action',
      action: input.action,
      actorPubkey: me,
      createdAt: now,
      ...(reportId ? { reportId } : {}),
      ...(input.appealId ? { appealId: input.appealId } : {}),
      ...(targetPubkey ? { targetPubkey } : {}),
      ...(input.assignedModeratorPubkey ? { assignedModeratorPubkey: input.assignedModeratorPubkey } : {}),
      ...(category ? { category } : {}),
      reason: input.reason ?? '',
      policy: input.policy ?? 'dating-community-policy-v1',
      ...(input.durationHours !== undefined ? { durationHours: input.durationHours } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      ...(input.decision ? { decision: input.decision } : {}),
      ...(input.targetDecisionEventId ? { targetDecisionEventId: input.targetDecisionEventId } : {}),
    })
    // Validate governance/reducer rules before publishing where possible.
    const preview = createDatingModerationState()
    preview.actions = [...this.moderationState.value.actions]
    preview.reports = JSON.parse(JSON.stringify(this.moderationState.value.reports))
    preview.decisions = JSON.parse(JSON.stringify(this.moderationState.value.decisions))
    preview.appeals = JSON.parse(JSON.stringify(this.moderationState.value.appeals))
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
        ...(payload.appealId ? { appealId: payload.appealId } : {}),
        ...(payload.targetPubkey ? { targetPubkey: payload.targetPubkey } : {}),
        ...(payload.assignedModeratorPubkey ? { assignedModeratorPubkey: payload.assignedModeratorPubkey } : {}),
        ...(payload.category ? { category: payload.category } : {}),
        reason: payload.reason,
        policy: payload.policy,
        ...(payload.durationHours !== undefined ? { durationHours: payload.durationHours } : {}),
        ...(payload.expiresAt !== undefined ? { expiresAt: payload.expiresAt } : {}),
        ...(payload.decision ? { decision: payload.decision } : {}),
        ...(payload.targetDecisionEventId ? { targetDecisionEventId: payload.targetDecisionEventId } : {}),
      },
      { hashtag: this.hashtag, createdAt: Math.max(nowSec(), 1) },
    )
    const event = this.nostr.sign(template)
    this.seenEvents.add(event.id)
    const { ok } = await this.nostr.publishSigned(event, `dating moderation ${payload.action}`)
    if (ok === 0) throw new Error('No relay accepted the moderation action')
    const record = parseDatingModerationActionEvent(event)
    this.actionEvents.set(record.eventId, record)
    this.rebuildModerationState()
    if (this.moderationState.value.actions.some((a) => a.eventId === record.eventId)) {
      this.notifyIfActionAffectsMe(record)
    }
    await this.refreshModerationData().catch(() => undefined)
    return record
  }

  async claimAppeal(appealId: string, assignTo?: string): Promise<DatingModerationActionRecord> {
    const me = this.assertModerator()
    await this.refreshModerationData()
    const appeal = this.moderationState.value.appeals[appealId]
    if (!appeal) throw new Error('Appeal not found')
    const payload = this.appealPayloadCache.get(appealId)
    const original = payload ? this.moderationState.value.decisions[payload.targetDecisionEventId] : undefined
    return await this.moderateReport({
      action: 'appeal-claim',
      appealId,
      reportId: original?.reportId,
      targetPubkey: original?.targetPubkey,
      assignedModeratorPubkey: assignTo ? requirePubkey(assignTo, 'moderator') : me,
      reason: 'Appeal claimed for review',
    })
  }

  async reviewAppeal(input: {
    appealId: string
    decision: 'upheld' | 'overturned' | 'modified'
    reason: string
    expiresAt?: number
  }): Promise<DatingModerationActionRecord> {
    const me = this.assertModerator()
    await this.refreshModerationData()
    const appealPayload = this.appealPayloadCache.get(input.appealId)
    if (!appealPayload) throw new Error('Appeal payload is unavailable to your moderator key')
    const original = this.moderationState.value.decisions[appealPayload.targetDecisionEventId]
    if (!original) throw new Error('Original moderation decision not found')
    return await this.moderateReport({
      action: 'appeal-decision',
      appealId: input.appealId,
      reportId: original.reportId,
      targetPubkey: original.targetPubkey,
      targetDecisionEventId: original.eventId,
      decision: input.decision,
      reason: input.reason,
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
      assignedModeratorPubkey: me,
    })
  }

  async getEvidenceDataUrl(reportId: string, fileId: string): Promise<{ name: string; mime: string; dataUrl: string }> {
    this.assertModerator()
    await this.refreshModerationData()
    const report = this.reportPayloadCache.get(reportId)
    if (!report) throw new Error('Report details unavailable to your moderator key')
    if (Date.now() > report.evidenceRetentionUntil) {
      throw new Error('Evidence retention period has expired for this report')
    }
    const file = report.files.find((f) => f.id === fileId)
    if (!file) throw new Error('Evidence file not found')
    const blob = await this.fetchDecryptBlob('evidence', file.keyB64, file.blobRef)
    if (!blob || typeof blob.dataUrl !== 'string' || !blob.dataUrl.startsWith('data:')) {
      throw new Error('Invalid decrypted evidence payload')
    }
    return { name: String(blob.name ?? file.name), mime: String(blob.mime ?? file.mime), dataUrl: blob.dataUrl }
  }

  async prepareEvidenceUpload(file: File): Promise<{ name: string; mime: string; dataUrl: string; kind: 'image' }> {
    const prepared = await prepareDatingEvidenceImage(file)
    return { name: file.name || 'evidence.webp', mime: prepared.previewMime, dataUrl: prepared.previewDataUrl, kind: 'image' }
  }

  async prepareMessageImage(file: File): Promise<{ name: string; mime: string; dataUrl: string; width: number; height: number }> {
    const prepared = await prepareDatingMessageAttachment(file)
    return {
      name: file.name || 'image.webp',
      mime: prepared.previewMime,
      dataUrl: prepared.previewDataUrl,
      width: prepared.width,
      height: prepared.height,
    }
  }
}

function normalizeGovernancePayloadForPublish(payload: DatingGovernancePayload): DatingGovernancePayload {
  // Already normalized by caller; deep copy to avoid reactive references escaping.
  return JSON.parse(JSON.stringify(payload)) as DatingGovernancePayload
}

export const datingService = new DatingService(defaultNostr)
