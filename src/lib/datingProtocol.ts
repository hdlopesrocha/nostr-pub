/**
 * Nostr Dating protocol (event-sourced over the existing Nostr identity/relay/DM layer).
 *
 * Kinds:
 *   30090 DATING_PROFILE           addressable (d = pubkey), content = directory-key encrypted discoverable card or tombstone
 *   30091 DATING_PRIVATE           addressable (d = 'private', author = self), content = NIP-44 self-encrypted private profile/preferences/relations
 *   30092 DATING_PHOTO_CHUNK       addressable (d = blobId-part-N), content = encrypted photo/attachment ciphertext part
 *   30094 DATING_REPORT            addressable (d = reportId), content = sealed envelope encrypted to current moderators
 *   30095 DATING_GOVERNANCE        addressable (d = 'dating-governance'), signed by configured governance root(s)
 *   30097 DATING_MODERATION_NOTE   addressable (d = noteId), sealed envelope internal note for current moderators
 *   30098 DATING_EVIDENCE_CHUNK    addressable (d = blobId-part-N), encrypted evidence ciphertext part
 *   30099 DATING_APPEAL            addressable (d = appealId), sealed envelope encrypted to current moderators
 *   1076  DATING_MODERATION_ACTION regular immutable signed moderation/audit event
 */
import type { Event, EventTemplate } from 'nostr-tools'
import { CLIENT_TAG, KINDS, ProtocolError, cleanText, normalizeHashtag, nowSec, tagValues } from './protocol'
import { haversineKm, type GeoPoint } from './geo'
import { bytesToB64, b64ToBytes, bytesToHex, hexToBytes } from './crypto'
import { sha256 } from '@noble/hashes/sha2.js'
import type { DatingAgeCredential, DatingAgeProof } from './datingZk'
import type { EncryptedBlobRef, EncryptedJsonBox } from './datingCrypto'

export const DATING_MARKERS = {
  PROFILE: 'nostr-dating-profile',
  PRIVATE: 'nostr-dating-private',
  PHOTO: 'nostr-dating-photo',
  REPORT: 'nostr-dating-report',
  GOVERNANCE: 'nostr-dating-governance',
  NOTE: 'nostr-dating-moderation-note',
  EVIDENCE: 'nostr-dating-evidence',
  APPEAL: 'nostr-dating-appeal',
  ACTION: 'nostr-dating-moderation-action',
} as const

export const DATING_VISIBILITIES = ['discoverable', 'hidden', 'matches', 'unavailable', 'inactive'] as const
export type DatingVisibility = (typeof DATING_VISIBILITIES)[number]
export const DATING_VISIBILITY_LABELS: Record<DatingVisibility, string> = {
  discoverable: 'Visible in Dating discovery',
  hidden: 'Hidden from discovery',
  matches: 'Visible only to existing matches',
  unavailable: 'Temporarily unavailable',
  inactive: 'Inactive',
}

export const DATING_FIELD_VISIBILITIES = [
  'age',
  'location',
  'bio',
  'interests',
  'hobbies',
  'lifestyle',
  'occupation',
  'personalInfo',
] as const
export type DatingFieldKey = (typeof DATING_FIELD_VISIBILITIES)[number]
export type DatingFieldVisibility = Record<DatingFieldKey, boolean>
export const DEFAULT_DATING_FIELD_VISIBILITY: DatingFieldVisibility = {
  age: true,
  location: true,
  bio: true,
  interests: true,
  hobbies: true,
  lifestyle: true,
  occupation: true,
  personalInfo: false,
}

export const DATING_PHOTO_VISIBILITIES = ['public', 'matches', 'private'] as const
export type DatingPhotoVisibility = (typeof DATING_PHOTO_VISIBILITIES)[number]
export const DATING_PHOTO_VISIBILITY_LABELS: Record<DatingPhotoVisibility, string> = {
  public: 'Visible to discoverable profiles',
  matches: 'Visible only to matches',
  private: 'Private — only me',
}

export const DATING_REPORT_CATEGORIES = [
  'fake_impersonation',
  'harassment',
  'threats',
  'scam',
  'financial_solicitation',
  'inappropriate_content',
  'spam',
  'underage',
  'privacy_violation',
  'other',
] as const
export type DatingReportCategory = (typeof DATING_REPORT_CATEGORIES)[number]
/** Platform report categories accepted on immutable moderation action audit payloads. */
export const PLATFORM_MODERATION_ACTION_CATEGORIES = [
  'spam',
  'scam',
  'impersonation',
  'harassment',
  'threats',
  'inappropriate_content',
  'financial_solicitation',
  'privacy_violation',
  'underage',
  'counterfeit',
  'other',
] as const
export type ModerationActionCategory = DatingReportCategory | (typeof PLATFORM_MODERATION_ACTION_CATEGORIES)[number]
export function isModerationActionCategory(v: unknown): v is ModerationActionCategory {
  return (
    isDatingReportCategory(v) ||
    (typeof v === 'string' && (PLATFORM_MODERATION_ACTION_CATEGORIES as readonly string[]).includes(v))
  )
}
export const DATING_REPORT_CATEGORY_LABELS: Record<DatingReportCategory, string> = {
  fake_impersonation: 'Fake or impersonation profile',
  harassment: 'Harassment or abusive behaviour',
  threats: 'Threats or intimidation',
  scam: 'Scam or fraud',
  financial_solicitation: 'Financial solicitation',
  inappropriate_content: 'Inappropriate content',
  spam: 'Spam or advertising',
  underage: 'Underage user',
  privacy_violation: 'Privacy violation',
  other: 'Other',
}

export const DATING_REPORT_STATUSES = [
  'pending',
  'under_review',
  'additional_info_requested',
  'resolved_no_violation',
  'resolved_warning_issued',
  'resolved_temporary_suspension',
  'resolved_profile_removed',
] as const
export type DatingReportStatus = (typeof DATING_REPORT_STATUSES)[number]
export const DATING_REPORT_STATUS_LABELS: Record<DatingReportStatus, string> = {
  pending: 'Pending',
  under_review: 'Under review',
  additional_info_requested: 'Additional information requested',
  resolved_no_violation: 'Resolved — no violation',
  resolved_warning_issued: 'Resolved — warning issued',
  resolved_temporary_suspension: 'Resolved — temporary suspension',
  resolved_profile_removed: 'Resolved — profile removed',
}

export const MODERATOR_SCOPES = [
  'posts',
  'products',
  'stores',
  'profiles',
  'dating',
  'escrow',
  'disputes',
  'governance',
] as const
export type ModeratorScope = (typeof MODERATOR_SCOPES)[number]
export const ALL_MODERATOR_SCOPES: readonly ModeratorScope[] = [...MODERATOR_SCOPES]

export const MODERATION_TARGET_TYPES = [
  'dating',
  'post',
  'product',
  'store',
  'profile',
  'store-publish',
  'dispute',
  'escrow',
  'moderator',
] as const
export type ModerationTargetType = (typeof MODERATION_TARGET_TYPES)[number]

export const DATING_MODERATION_ACTIONS = [
  'assign',
  'request-info',
  'dismiss',
  'warning',
  'suspend',
  'remove',
  'restrict',
  'reopen',
  'appeal-claim',
  'appeal-decision',
  'approve',
  'reject',
  'edit',
  'restore',
  'store-ban',
  'store-unban',
  'quorum-approve',
  'moderator-role-change',
] as const
export type DatingModerationActionType = (typeof DATING_MODERATION_ACTIONS)[number]
export type DatingModerationDecision = 'upheld' | 'overturned' | 'modified'

export interface ProductModerationEdits {
  name?: string
  description?: string
  category?: string
  price?: number
  currency?: string
}

export const DATING_INTEREST_MODES = ['any', 'all', 'atLeast'] as const
export type DatingInterestMode = (typeof DATING_INTEREST_MODES)[number]

export const DATING_LIFESTYLE_SUGGESTIONS = [
  'non-smoker',
  'smoker',
  'social-drinker',
  'no-alcohol',
  'vegetarian',
  'vegan',
  'active',
  'pet-lover',
  'early-bird',
  'night-owl',
  'coffee-lover',
  'homebody',
] as const

export const DATING_LIMITS = {
  displayName: 60,
  bio: 2000,
  text: 4000,
  tag: 30,
  tags: 24,
  languages: 12,
  photos: 6,
  about: 500,
  reportDescription: 3000,
  reportContext: 2000,
  appealExplanation: 3000,
  reasons: 2000,
  maxReportsPerHour: 6,
  maxAppealsPerDecision: 3,
  evidenceRetentionDays: 180,
  maxEvidenceFiles: 4,
  maxEvidenceMessages: 30,
  maxLoves: 128,
} as const

export const DATING_DEFAULTS = {
  ageMin: 18,
  ageMax: 99,
  maxDistanceKm: null as number | null,
  language: [],
  interests: [],
  hobbies: [],
  lifestyle: [],
  interestMode: 'any' as DatingInterestMode,
  minSharedInterests: 1,
  useGeo: false,
  notifyMatches: true,
  notifyMessages: true,
  notifyModeration: true,
  notifyReports: true,
}

const HEX64_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{3,96}$/
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function exactBase64(v: unknown, bytes: number): string | null {
  if (typeof v !== 'string' || v.length > 512 || !BASE64_RE.test(v)) return null
  try {
    return b64ToBytes(v).length === bytes ? v : null
  } catch {
    return null
  }
}

function cleanLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanMultiline(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max)
}

function cleanTag(v: unknown): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[^\w +#.'-]/g, '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, DATING_LIMITS.tag)
}

export function normalizeDatingTags(input: unknown, maxCount = DATING_LIMITS.tags): string[] {
  const out: string[] = []
  if (!Array.isArray(input)) return out
  for (const raw of input) {
    const tag = cleanTag(raw)
    if (!tag) continue
    if (!out.includes(tag)) out.push(tag)
    if (out.length >= maxCount) break
  }
  return out
}

export function normalizeLanguages(input: unknown): string[] {
  const out: string[] = []
  if (!Array.isArray(input)) return out
  for (const raw of input) {
    const lang = cleanLine(raw, 20)
    if (!lang) continue
    if (!out.some((l) => l.toLowerCase() === lang.toLowerCase())) out.push(lang)
    if (out.length >= DATING_LIMITS.languages) break
  }
  return out
}

export function maybePubkey(v: unknown): string | undefined {
  return typeof v === 'string' && HEX64_RE.test(v.toLowerCase()) ? v.toLowerCase() : undefined
}

export function requirePubkey(v: unknown, label = 'public key'): string {
  if (typeof v !== 'string' || !HEX64_RE.test(v.toLowerCase())) throw new ProtocolError(`Invalid ${label}`)
  return v.toLowerCase()
}

export function isDatingVisibility(v: unknown): v is DatingVisibility {
  return typeof v === 'string' && (DATING_VISIBILITIES as readonly string[]).includes(v)
}

export function isDatingReportCategory(v: unknown): v is DatingReportCategory {
  return typeof v === 'string' && (DATING_REPORT_CATEGORIES as readonly string[]).includes(v)
}

export function isDatingPhotoVisibility(v: unknown): v is DatingPhotoVisibility {
  return typeof v === 'string' && (DATING_PHOTO_VISIBILITIES as readonly string[]).includes(v)
}

// ---------------------------------------------------------------------------
// Profile / photo / blob types
// ---------------------------------------------------------------------------

export interface DatingApproxLocation extends GeoPoint {
  precision: 'coarse'
}

export interface DatingPhotoEntry {
  v: 1
  id: string
  main: boolean
  order: number
  visibility: DatingPhotoVisibility
  /** AES-256-GCM key (base64) for this photo blob. Present only where the audience may decrypt it. */
  keyB64: string
  width: number
  height: number
  mime: string
  size: number
  sha256: string
  blobRef: EncryptedBlobRef
  createdAt: number
  caption?: string
}

export interface DatingDiscoverableCard {
  v: 1
  type: 'dating-card'
  profileId: string
  pubkey: string
  displayName: string
  age?: number
  bio?: string
  location?: DatingApproxLocation
  locationLabel?: string
  languages: string[]
  interests: string[]
  hobbies: string[]
  lifestyle: string[]
  occupation?: string
  personalInfo?: string
  photos: DatingPhotoEntry[]
  ageProof: DatingAgeProof
  ageCredential?: DatingAgeCredential
  visibility: 'discoverable' | 'matches'
  updatedAt: number
}

export interface DatingCardTombstone {
  v: 1
  type: 'dating-tombstone'
  profileId: string
  pubkey: string
  visibility: Exclude<DatingVisibility, 'discoverable'>
  updatedAt: number
}

export interface DatingPrivateProfile {
  v: 1
  type: 'dating-private-profile'
  profileId: string
  displayName: string
  /** Private date of birth (YYYY-MM-DD). Never published in clear; only kept in self-encrypted state. */
  dateOfBirth: string
  age: number
  ageProof: DatingAgeProof
  ageCredential?: DatingAgeCredential
  bio: string
  locationLabel: string
  approxLocation: DatingApproxLocation | null
  languages: string[]
  interests: string[]
  hobbies: string[]
  lifestyle: string[]
  occupation: string
  personalInfo: string
  visibility: DatingVisibility
  fieldVisibility: DatingFieldVisibility
  photos: DatingPhotoEntry[]
  createdAt: number
  updatedAt: number
}

export interface DatingPreferences {
  ageMin: number
  ageMax: number
  maxDistanceKm: number | null
  locationQuery: string
  languages: string[]
  interests: string[]
  hobbies: string[]
  lifestyle: string[]
  interestMode: DatingInterestMode
  minSharedInterests: number
  useGeo: boolean
}

export interface DatingSettings {
  notifyMatches: boolean
  notifyMessages: boolean
  notifyModeration: boolean
  notifyReports: boolean
}

export interface DatingMatchRecord {
  matchId: string
  peerPubkey: string
  createdAt: number
  matchedAt: number
  status: 'active' | 'unmatched'
  unmatchedAt?: number
  unmatchedBy?: string
  keyEpoch: number
  peerCard?: DatingDiscoverableCard | null
  lastReadAt?: number
  lastMessageAt?: number
}

export interface DatingOutgoingLikeRecord {
  likeId: string
  peerPubkey: string
  sentAt: number
  status: 'active' | 'withdrawn'
  withdrawnAt?: number
  unlikeId?: string
}

export interface DatingPendingPsiSession {
  sessionId: string
  peerPubkey: string
  likeId: string
  sessionPrivateKey: string
  sessionPubkey: string
  replyPubkey: string
  blindB64: string
  requestHash: string
  createdAt: number
  expiresAt: number
}

export interface DatingPendingMatchConfirmation {
  peerPubkey: string
  matchId: string
  sessionId: string
  tokenB64: string
  createdAt: number
  expiresAt: number
  sentAt?: number
}

export interface DatingPendingPsiAck {
  peerPubkey: string
  matchId: string
  sessionId: string
  createdAt: number
}

export interface DatingReportSummaryLocal {
  reportId: string
  targetPubkey: string
  category: DatingReportCategory
  createdAt: number
}

export interface DatingAppealSummaryLocal {
  appealId: string
  targetDecisionEventId: string
  createdAt: number
}

export interface DatingPrivateState {
  v: 1
  type: 'dating-private-state'
  schemaVersion: 1
  profileId: string
  profile: DatingPrivateProfile | null
  preferences: DatingPreferences
  settings: DatingSettings
  liked: string[]
  /** Durable outgoing Love records (likeId/status/timestamps). `liked` is kept as the active derived pubkey list for backward compatibility. */
  outgoingLikes: DatingOutgoingLikeRecord[]
  /** Opaque private matching sessions (RFC 9497 OPRF queries) awaiting anonymous responses. */
  pendingPsiSessions: DatingPendingPsiSession[]
  /** Match confirmations awaiting the peer's authenticated match acknowledgment. */
  pendingMatchConfirmations: DatingPendingMatchConfirmation[]
  /** Match acknowledgments awaiting relay delivery. */
  pendingPsiAcks: DatingPendingPsiAck[]
  /** Opaque anonymous request ids already answered (replay protection across reloads). */
  processedPsiRequests: string[]
  passed: string[]
  blocked: string[]
  matches: DatingMatchRecord[]
  reports: DatingReportSummaryLocal[]
  appeals: DatingAppealSummaryLocal[]
  createdAt: number
  updatedAt: number
}

export function newDatingProfileId(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return `dp_${Date.now().toString(36)}_${bytesToHex(bytes)}`
}

export function defaultDatingPreferences(): DatingPreferences {
  return {
    ageMin: DATING_DEFAULTS.ageMin,
    ageMax: DATING_DEFAULTS.ageMax,
    maxDistanceKm: DATING_DEFAULTS.maxDistanceKm,
    locationQuery: '',
    languages: [],
    interests: [],
    hobbies: [],
    lifestyle: [],
    interestMode: DATING_DEFAULTS.interestMode,
    minSharedInterests: DATING_DEFAULTS.minSharedInterests,
    useGeo: DATING_DEFAULTS.useGeo,
  }
}

export function defaultDatingSettings(): DatingSettings {
  return {
    notifyMatches: DATING_DEFAULTS.notifyMatches,
    notifyMessages: DATING_DEFAULTS.notifyMessages,
    notifyModeration: DATING_DEFAULTS.notifyModeration,
    notifyReports: DATING_DEFAULTS.notifyReports,
  }
}

export function normalizeFieldVisibility(input: unknown): DatingFieldVisibility {
  const rec = asRecord(input) ?? {}
  const out = { ...DEFAULT_DATING_FIELD_VISIBILITY }
  for (const key of DATING_FIELD_VISIBILITIES) {
    if (typeof rec[key] === 'boolean') out[key] = rec[key] as boolean
  }
  return out
}

export function normalizePreferences(input: unknown): DatingPreferences {
  const rec = asRecord(input) ?? {}
  const ageMin = typeof rec.ageMin === 'number' && Number.isFinite(rec.ageMin) ? Math.max(18, Math.min(120, Math.floor(rec.ageMin))) : 18
  const ageMax = typeof rec.ageMax === 'number' && Number.isFinite(rec.ageMax) ? Math.max(ageMin, Math.min(120, Math.floor(rec.ageMax))) : 99
  const maxDistanceKm =
    typeof rec.maxDistanceKm === 'number' && Number.isFinite(rec.maxDistanceKm) && rec.maxDistanceKm > 0
      ? Math.min(20_000, Math.round(rec.maxDistanceKm))
      : null
  const interestMode =
    rec.interestMode === 'all' || rec.interestMode === 'atLeast' || rec.interestMode === 'any' ? rec.interestMode : 'any'
  const minShared = typeof rec.minSharedInterests === 'number' && Number.isFinite(rec.minSharedInterests)
    ? Math.max(1, Math.min(DATING_LIMITS.tags, Math.floor(rec.minSharedInterests)))
    : 1
  return {
    ageMin,
    ageMax,
    maxDistanceKm,
    locationQuery: cleanLine(rec.locationQuery, 80),
    languages: normalizeLanguages(rec.languages),
    interests: normalizeDatingTags(rec.interests),
    hobbies: normalizeDatingTags(rec.hobbies),
    lifestyle: normalizeDatingTags(rec.lifestyle),
    interestMode,
    minSharedInterests: minShared,
    useGeo: rec.useGeo === true && maxDistanceKm !== null,
  }
}

export function normalizeSettings(input: unknown): DatingSettings {
  const rec = asRecord(input) ?? {}
  // Legacy incoming-Love visibility settings are intentionally dropped: unilateral
  // Loves are never disclosed to recipients, so there is no visibility mode.
  return {
    notifyMatches: rec.notifyMatches !== false,
    notifyMessages: rec.notifyMessages !== false,
    notifyModeration: rec.notifyModeration !== false,
    notifyReports: rec.notifyReports !== false,
  }
}

export function legacyOutgoingLikeId(peerPubkey: string): string {
  return `dlegacy_${peerPubkey.toLowerCase().slice(0, 32)}`
}

export function normalizePrivateState(input: unknown): DatingPrivateState {
  const rec = asRecord(input) ?? {}
  const now = Date.now()
  let profile: DatingPrivateProfile | null = null
  if (rec.profile) {
    try {
      profile = normalizePrivateProfile(rec.profile)
    } catch {
      profile = null
    }
  }
  const profileId = typeof rec.profileId === 'string' && ID_RE.test(rec.profileId)
    ? rec.profileId
    : profile?.profileId ?? newDatingProfileId()
  const pubkeySet = (input: unknown): string[] => {
    const out: string[] = []
    if (!Array.isArray(input)) return out
    for (const raw of input) {
      const pk = maybePubkey(raw)
      if (pk && !out.includes(pk)) out.push(pk)
    }
    return out
  }
  const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? Math.floor(rec.updatedAt) : now
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : now
  const outgoingLikes: DatingOutgoingLikeRecord[] = []
  const seenLikeIds = new Set<string>()
  if (Array.isArray(rec.outgoingLikes)) {
    for (const raw of rec.outgoingLikes) {
      const r = asRecord(raw)
      if (!r) continue
      const likeId = typeof r.likeId === 'string' && ID_RE.test(r.likeId) ? r.likeId : null
      const peerPubkey = maybePubkey(r.peerPubkey)
      if (!likeId || !peerPubkey || seenLikeIds.has(likeId)) continue
      const sentAt = typeof r.sentAt === 'number' && Number.isFinite(r.sentAt) ? Math.floor(r.sentAt) : updatedAt
      const status = r.status === 'withdrawn' ? 'withdrawn' : 'active'
      seenLikeIds.add(likeId)
      outgoingLikes.push({
        likeId,
        peerPubkey,
        sentAt,
        status,
        ...(status === 'withdrawn' && typeof r.withdrawnAt === 'number' && Number.isFinite(r.withdrawnAt)
          ? { withdrawnAt: Math.floor(r.withdrawnAt) }
          : {}),
        ...(typeof r.unlikeId === 'string' && ID_RE.test(r.unlikeId) ? { unlikeId: r.unlikeId } : {}),
      })
    }
  }
  // Backward compatibility: old private states only stored `liked: string[]`
  // without like ids. Migrate any missing entries into deterministic legacy outgoing records.
  const legacyLiked = pubkeySet(rec.liked)
  for (const pk of legacyLiked) {
    if (outgoingLikes.some((r) => r.peerPubkey === pk)) continue
    const likeId = legacyOutgoingLikeId(pk)
    if (seenLikeIds.has(likeId)) {
      // Deterministic legacy id already represented (possibly withdrawn): never restore it from stale liked list.
      continue
    }
    seenLikeIds.add(likeId)
    outgoingLikes.push({
      likeId,
      peerPubkey: pk,
      sentAt: updatedAt || createdAt,
      status: 'active',
    })
  }
  // Ensure there is not more than one active outgoing Love per peer; keep the newest.
  const activeByPeer = new Map<string, DatingOutgoingLikeRecord>()
  for (const record of outgoingLikes) {
    if (record.status !== 'active') continue
    const prev = activeByPeer.get(record.peerPubkey)
    if (!prev || record.sentAt >= prev.sentAt) {
      if (prev) prev.status = 'withdrawn'
      activeByPeer.set(record.peerPubkey, record)
    } else {
      record.status = 'withdrawn'
    }
  }
  const liked = [...new Set(outgoingLikes.filter((r) => r.status === 'active').map((r) => r.peerPubkey))]
  const pendingPsiSessions: DatingPendingPsiSession[] = []
  const seenPsiSessions = new Set<string>()
  if (Array.isArray(rec.pendingPsiSessions)) {
    for (const raw of rec.pendingPsiSessions) {
      const r = asRecord(raw)
      if (!r) continue
      const sessionId = typeof r.sessionId === 'string' && ID_RE.test(r.sessionId) ? r.sessionId : null
      const peerPubkey = maybePubkey(r.peerPubkey)
      const likeId = typeof r.likeId === 'string' && ID_RE.test(r.likeId) ? r.likeId : null
      const sessionPrivateKey = typeof r.sessionPrivateKey === 'string' && HEX64_RE.test(r.sessionPrivateKey.toLowerCase())
        ? r.sessionPrivateKey.toLowerCase()
        : null
      const sessionPubkey = maybePubkey(r.sessionPubkey)
      const replyPubkey = maybePubkey(r.replyPubkey)
      const blindB64 = exactBase64(r.blindB64, 32)
      const requestHash = typeof r.requestHash === 'string' && HEX64_RE.test(r.requestHash.toLowerCase()) ? r.requestHash.toLowerCase() : null
      const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? Math.floor(r.createdAt) : null
      const expiresAt = typeof r.expiresAt === 'number' && Number.isFinite(r.expiresAt) ? Math.floor(r.expiresAt) : null
      if (
        !sessionId ||
        !peerPubkey ||
        !likeId ||
        !sessionPrivateKey ||
        !sessionPubkey ||
        !replyPubkey ||
        !blindB64 ||
        !requestHash ||
        createdAt === null ||
        expiresAt === null ||
        expiresAt <= now ||
        expiresAt <= createdAt ||
        expiresAt - createdAt > 14 * 86_400_000 ||
        seenPsiSessions.has(sessionId) ||
        pendingPsiSessions.length >= 128
      ) {
        continue
      }
      seenPsiSessions.add(sessionId)
      pendingPsiSessions.push({
        sessionId,
        peerPubkey,
        likeId,
        sessionPrivateKey,
        sessionPubkey,
        replyPubkey,
        blindB64,
        requestHash,
        createdAt,
        expiresAt,
      })
    }
  }
  const pendingMatchConfirmations: DatingPendingMatchConfirmation[] = []
  const seenConfirmations = new Set<string>()
  if (Array.isArray(rec.pendingMatchConfirmations)) {
    for (const raw of rec.pendingMatchConfirmations) {
      const r = asRecord(raw)
      if (!r) continue
      const peerPubkey = maybePubkey(r.peerPubkey)
      const matchId = typeof r.matchId === 'string' && ID_RE.test(r.matchId) ? r.matchId : null
      const sessionId = typeof r.sessionId === 'string' && ID_RE.test(r.sessionId) ? r.sessionId : null
      const tokenB64 = exactBase64(r.tokenB64, 64)
      const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? Math.floor(r.createdAt) : null
      const expiresAt = typeof r.expiresAt === 'number' && Number.isFinite(r.expiresAt) ? Math.floor(r.expiresAt) : null
      if (
        !peerPubkey ||
        !matchId ||
        !sessionId ||
        !tokenB64 ||
        createdAt === null ||
        expiresAt === null ||
        expiresAt <= now ||
        expiresAt <= createdAt ||
        expiresAt - createdAt > 14 * 86_400_000 ||
        seenConfirmations.has(`${matchId}|${sessionId}`) ||
        pendingMatchConfirmations.length >= 128
      ) {
        continue
      }
      seenConfirmations.add(`${matchId}|${sessionId}`)
      pendingMatchConfirmations.push({
        peerPubkey,
        matchId,
        sessionId,
        tokenB64,
        createdAt,
        expiresAt,
        ...(typeof r.sentAt === 'number' && Number.isFinite(r.sentAt) ? { sentAt: Math.floor(r.sentAt) } : {}),
      })
    }
  }
  const pendingPsiAcks: DatingPendingPsiAck[] = []
  const seenAcks = new Set<string>()
  if (Array.isArray(rec.pendingPsiAcks)) {
    for (const raw of rec.pendingPsiAcks) {
      const r = asRecord(raw)
      if (!r) continue
      const peerPubkey = maybePubkey(r.peerPubkey)
      const matchId = typeof r.matchId === 'string' && ID_RE.test(r.matchId) ? r.matchId : null
      const sessionId = typeof r.sessionId === 'string' && ID_RE.test(r.sessionId) ? r.sessionId : null
      const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? Math.floor(r.createdAt) : now
      if (!peerPubkey || !matchId || !sessionId || seenAcks.has(`${matchId}|${sessionId}`) || pendingPsiAcks.length >= 128) continue
      seenAcks.add(`${matchId}|${sessionId}`)
      pendingPsiAcks.push({ peerPubkey, matchId, sessionId, createdAt })
    }
  }
  const matches: DatingMatchRecord[] = []
  if (Array.isArray(rec.matches)) {
    for (const raw of rec.matches) {
      const m = asRecord(raw)
      if (!m) continue
      const matchId = typeof m.matchId === 'string' && ID_RE.test(m.matchId) ? m.matchId : null
      const peerPubkey = maybePubkey(m.peerPubkey)
      if (!matchId || !peerPubkey || matches.some((x) => x.matchId === matchId)) continue
      const matchedAt = typeof m.matchedAt === 'number' && Number.isFinite(m.matchedAt) ? Math.floor(m.matchedAt) : now
      const status = m.status === 'unmatched' ? 'unmatched' : 'active'
      matches.push({
        matchId,
        peerPubkey,
        createdAt: typeof m.createdAt === 'number' && Number.isFinite(m.createdAt) ? Math.floor(m.createdAt) : matchedAt,
        matchedAt,
        status,
        ...(status === 'unmatched' && typeof m.unmatchedAt === 'number' ? { unmatchedAt: Math.floor(m.unmatchedAt) } : {}),
        ...(status === 'unmatched' && typeof m.unmatchedBy === 'string' && HEX64_RE.test(m.unmatchedBy) ? { unmatchedBy: m.unmatchedBy } : {}),
        keyEpoch: typeof m.keyEpoch === 'number' && Number.isFinite(m.keyEpoch) ? Math.max(1, Math.min(1000, Math.floor(m.keyEpoch))) : 1,
        ...(m.peerCard ? { peerCard: normalizeDatingCard(m.peerCard) } : {}),
        ...(typeof m.lastReadAt === 'number' ? { lastReadAt: Math.floor(m.lastReadAt) } : {}),
        ...(typeof m.lastMessageAt === 'number' ? { lastMessageAt: Math.floor(m.lastMessageAt) } : {}),
      })
    }
  }
  const processedPsiRequests: string[] = []
  if (Array.isArray(rec.processedPsiRequests)) {
    for (const raw of rec.processedPsiRequests) {
      if (typeof raw !== 'string' || !ID_RE.test(raw) || processedPsiRequests.includes(raw)) continue
      processedPsiRequests.push(raw)
      if (processedPsiRequests.length >= 256) break
    }
  }
  const reports: DatingReportSummaryLocal[] = []
  if (Array.isArray(rec.reports)) {
    for (const raw of rec.reports) {
      const r = asRecord(raw)
      const reportId = typeof r?.reportId === 'string' && ID_RE.test(r.reportId) ? r.reportId : null
      const targetPubkey = maybePubkey(r?.targetPubkey)
      if (!reportId || !targetPubkey || !isDatingReportCategory(r?.category)) continue
      if (reports.some((x) => x.reportId === reportId)) continue
      reports.push({
        reportId,
        targetPubkey,
        category: r!.category as DatingReportCategory,
        createdAt: typeof r?.createdAt === 'number' ? Math.floor(r.createdAt) : now,
      })
    }
  }
  const appeals: DatingAppealSummaryLocal[] = []
  if (Array.isArray(rec.appeals)) {
    for (const raw of rec.appeals) {
      const a = asRecord(raw)
      const appealId = typeof a?.appealId === 'string' && ID_RE.test(a.appealId) ? a.appealId : null
      const targetDecisionEventId = typeof a?.targetDecisionEventId === 'string' && HEX64_RE.test(a.targetDecisionEventId)
        ? a.targetDecisionEventId
        : null
      if (!appealId || !targetDecisionEventId || appeals.some((x) => x.appealId === appealId)) continue
      appeals.push({
        appealId,
        targetDecisionEventId,
        createdAt: typeof a?.createdAt === 'number' ? Math.floor(a.createdAt) : now,
      })
    }
  }
  return {
    v: 1,
    type: 'dating-private-state',
    schemaVersion: 1,
    profileId,
    profile,
    preferences: normalizePreferences(rec.preferences),
    settings: normalizeSettings(rec.settings),
    liked,
    outgoingLikes,
    pendingPsiSessions,
    pendingMatchConfirmations,
    pendingPsiAcks,
    processedPsiRequests,
    passed: pubkeySet(rec.passed),
    blocked: pubkeySet(rec.blocked),
    matches,
    reports,
    appeals,
    createdAt,
    updatedAt,
  }
}

export function normalizePrivateProfile(input: unknown): DatingPrivateProfile {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid Dating private profile')
  if (rec.v !== 1 || rec.type !== 'dating-private-profile') throw new ProtocolError('Not a v1 dating-private-profile')
  const profileId = typeof rec.profileId === 'string' && ID_RE.test(rec.profileId) ? rec.profileId : newDatingProfileId()
  const displayName = cleanLine(rec.displayName, DATING_LIMITS.displayName)
  if (!displayName) throw new ProtocolError('Dating profile needs a display name')
  const dateOfBirth = typeof rec.dateOfBirth === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rec.dateOfBirth) ? rec.dateOfBirth : ''
  const age = typeof rec.age === 'number' && Number.isFinite(rec.age) ? Math.max(18, Math.floor(rec.age)) : 18
  const ageProof = rec.ageProof as DatingAgeProof
  if (!ageProof || typeof ageProof !== 'object') throw new ProtocolError('Dating profile needs an age proof')
  const photos: DatingPhotoEntry[] = []
  if (Array.isArray(rec.photos)) {
    for (const raw of rec.photos) {
      try {
        const photo = normalizePhotoEntry(raw)
        if (photos.length < DATING_LIMITS.photos && !photos.some((p) => p.id === photo.id)) photos.push(photo)
      } catch {
        /* ignore malformed cached photo entry */
      }
    }
  }
  const visibility = isDatingVisibility(rec.visibility) ? rec.visibility : 'discoverable'
  return {
    v: 1,
    type: 'dating-private-profile',
    profileId,
    displayName,
    dateOfBirth,
    age,
    ageProof,
    ...(rec.ageCredential ? { ageCredential: rec.ageCredential as DatingAgeCredential } : {}),
    bio: cleanMultiline(rec.bio, DATING_LIMITS.bio),
    locationLabel: cleanLine(rec.locationLabel, 80),
    approxLocation: normalizeApproxLocation(rec.approxLocation),
    languages: normalizeLanguages(rec.languages),
    interests: normalizeDatingTags(rec.interests),
    hobbies: normalizeDatingTags(rec.hobbies),
    lifestyle: normalizeDatingTags(rec.lifestyle),
    occupation: cleanLine(rec.occupation, 80),
    personalInfo: cleanMultiline(rec.personalInfo, DATING_LIMITS.about),
    visibility,
    fieldVisibility: normalizeFieldVisibility(rec.fieldVisibility),
    photos,
    createdAt: typeof rec.createdAt === 'number' ? Math.floor(rec.createdAt) : Date.now(),
    updatedAt: typeof rec.updatedAt === 'number' ? Math.floor(rec.updatedAt) : Date.now(),
  }
}

export function normalizeApproxLocation(input: unknown): DatingApproxLocation | null {
  const rec = asRecord(input)
  if (!rec) return null
  const lat = typeof rec.lat === 'number' && Number.isFinite(rec.lat) ? rec.lat : NaN
  const lng = typeof rec.lng === 'number' && Number.isFinite(rec.lng) ? rec.lng : NaN
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  return {
    lat: Math.round(lat * 10) / 10,
    lng: Math.round(lng * 10) / 10,
    precision: 'coarse',
    ...(typeof rec.label === 'string' && rec.label.trim() ? { label: cleanLine(rec.label, 80) } : {}),
  }
}

export function normalizeBlobRef(input: unknown): EncryptedBlobRef {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid encrypted blob reference')
  if (rec.v !== 1) throw new ProtocolError('Unsupported encrypted blob reference version')
  const blobId = typeof rec.blobId === 'string' && ID_RE.test(rec.blobId) ? rec.blobId : null
  const ownerPubkey = requirePubkey(rec.ownerPubkey, 'blob owner')
  const chunkIds = Array.isArray(rec.chunkIds)
    ? rec.chunkIds.filter((id): id is string => typeof id === 'string' && HEX64_RE.test(id.toLowerCase())).map((id) => id.toLowerCase())
    : []
  if (!blobId || !chunkIds.length) throw new ProtocolError('Invalid encrypted blob chunks')
  const chunkCount = typeof rec.chunkCount === 'number' && Number.isInteger(rec.chunkCount) ? rec.chunkCount : chunkIds.length
  if (chunkCount !== chunkIds.length) throw new ProtocolError('Encrypted blob chunk count mismatch')
  const sha256Hex = typeof rec.sha256 === 'string' && HEX64_RE.test(rec.sha256.toLowerCase()) ? rec.sha256.toLowerCase() : null
  const iv = typeof rec.iv === 'string' && rec.iv.length <= 64 ? rec.iv : null
  if (!sha256Hex || !iv) throw new ProtocolError('Invalid encrypted blob metadata')
  return {
    v: 1,
    blobId,
    ownerPubkey,
    chunkIds,
    chunkCount,
    mime: cleanLine(rec.mime, 60) || 'application/octet-stream',
    ciphertextSize: typeof rec.ciphertextSize === 'number' && rec.ciphertextSize > 0 ? Math.floor(rec.ciphertextSize) : 0,
    sha256: sha256Hex,
    iv,
  }
}

export function normalizePhotoEntry(input: unknown, requireKey = true): DatingPhotoEntry {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid Dating photo entry')
  if (rec.v !== 1) throw new ProtocolError('Unsupported Dating photo entry version')
  const id = typeof rec.id === 'string' && ID_RE.test(rec.id) ? rec.id : null
  if (!id) throw new ProtocolError('Invalid Dating photo id')
  const visibility: DatingPhotoVisibility = isDatingPhotoVisibility(rec.visibility) ? rec.visibility : 'matches'
  const keyB64 = typeof rec.keyB64 === 'string' ? rec.keyB64 : ''
  if (requireKey && b64ToBytesSafe(keyB64).length !== 32) throw new ProtocolError('Invalid Dating photo key')
  const blobRef = normalizeBlobRef(rec.blobRef)
  return {
    v: 1,
    id,
    main: rec.main === true,
    order:
      typeof rec.order === 'number' && Number.isInteger(rec.order) && rec.order >= 0 && rec.order <= 32
        ? rec.order
        : 0,
    visibility,
    keyB64,
    width: typeof rec.width === 'number' && rec.width > 0 ? Math.floor(rec.width) : 1,
    height: typeof rec.height === 'number' && rec.height > 0 ? Math.floor(rec.height) : 1,
    mime: cleanLine(rec.mime, 60) || 'image/webp',
    size: typeof rec.size === 'number' && rec.size > 0 ? Math.floor(rec.size) : 0,
    sha256: typeof rec.sha256 === 'string' && HEX64_RE.test(rec.sha256.toLowerCase()) ? rec.sha256.toLowerCase() : '',
    blobRef,
    createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : Date.now(),
    ...(typeof rec.caption === 'string' && rec.caption.trim() ? { caption: cleanLine(rec.caption, 140) } : {}),
  }
}

function b64ToBytesSafe(b64: string): Uint8Array {
  try {
    return b64ToBytes(b64)
  } catch {
    return new Uint8Array()
  }
}

export function normalizeDatingCard(input: unknown): DatingDiscoverableCard {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid Dating card')
  if (rec.v !== 1 || rec.type !== 'dating-card') throw new ProtocolError('Not a v1 Dating card')
  const profileId = typeof rec.profileId === 'string' && ID_RE.test(rec.profileId) ? rec.profileId : ''
  if (!profileId) throw new ProtocolError('Dating card has invalid profile id')
  const pubkey = requirePubkey(rec.pubkey, 'card pubkey')
  const displayName = cleanLine(rec.displayName, DATING_LIMITS.displayName)
  if (!displayName) throw new ProtocolError('Dating card needs a display name')
  const ageProof = rec.ageProof as DatingAgeProof
  if (!ageProof || typeof ageProof !== 'object') throw new ProtocolError('Dating card needs an age proof')
  const visibility = rec.visibility === 'matches' ? 'matches' : 'discoverable'
  const photos: DatingPhotoEntry[] = []
  if (Array.isArray(rec.photos)) {
    for (const raw of rec.photos) {
      if (photos.length >= DATING_LIMITS.photos) break
      try {
        const photo = normalizePhotoEntry(raw, true)
        if (photo.visibility === 'private') continue
        if (visibility === 'discoverable' && photo.visibility !== 'public') continue
        photos.push(photo)
      } catch {
        /* skip malformed photo */
      }
    }
  }
  const card: DatingDiscoverableCard = {
    v: 1,
    type: 'dating-card',
    profileId,
    pubkey,
    displayName,
    ...(typeof rec.age === 'number' && Number.isFinite(rec.age) && rec.age >= 18 ? { age: Math.floor(rec.age) } : {}),
    ...(cleanMultiline(rec.bio, DATING_LIMITS.bio) ? { bio: cleanMultiline(rec.bio, DATING_LIMITS.bio) } : {}),
    ...(normalizeApproxLocation(rec.location) ? { location: normalizeApproxLocation(rec.location)! } : {}),
    ...(cleanLine(rec.locationLabel, 80) ? { locationLabel: cleanLine(rec.locationLabel, 80) } : {}),
    languages: normalizeLanguages(rec.languages),
    interests: normalizeDatingTags(rec.interests),
    hobbies: normalizeDatingTags(rec.hobbies),
    lifestyle: normalizeDatingTags(rec.lifestyle),
    ...(cleanLine(rec.occupation, 80) ? { occupation: cleanLine(rec.occupation, 80) } : {}),
    ...(cleanMultiline(rec.personalInfo, DATING_LIMITS.about) ? { personalInfo: cleanMultiline(rec.personalInfo, DATING_LIMITS.about) } : {}),
    photos,
    ageProof,
    ...(rec.ageCredential && typeof rec.ageCredential === 'object' ? { ageCredential: rec.ageCredential as DatingAgeCredential } : {}),
    visibility,
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? Math.floor(rec.updatedAt) : Date.now(),
  }
  return card
}

export function normalizeTombstone(input: unknown): DatingCardTombstone {
  const rec = asRecord(input)
  if (!rec || rec.v !== 1 || rec.type !== 'dating-tombstone') throw new ProtocolError('Not a Dating tombstone')
  const visibility = rec.visibility
  if (typeof visibility !== 'string' || !(DATING_VISIBILITIES as readonly string[]).includes(visibility) || visibility === 'discoverable') {
    throw new ProtocolError('Invalid tombstone visibility')
  }
  return {
    v: 1,
    type: 'dating-tombstone',
    profileId: typeof rec.profileId === 'string' && ID_RE.test(rec.profileId) ? rec.profileId : '',
    pubkey: requirePubkey(rec.pubkey),
    visibility: visibility as Exclude<DatingVisibility, 'discoverable'>,
    updatedAt: typeof rec.updatedAt === 'number' ? Math.floor(rec.updatedAt) : Date.now(),
  }
}

/** Build a discoverable or matches-only card from the owner's private profile (respecting privacy switches). */
export function buildDiscoverableCard(
  profile: DatingPrivateProfile,
  pubkey: string,
  visibility: 'discoverable' | 'matches',
): DatingDiscoverableCard {
  const fv = profile.fieldVisibility
  const photos = profile.photos
    .slice()
    .sort((a, b) => a.order - b.order)
    .filter((p) => (visibility === 'discoverable' ? p.visibility === 'public' : p.visibility !== 'private'))
    .map((p) => ({ ...p, blobRef: { ...p.blobRef, chunkIds: [...p.blobRef.chunkIds] } }))
  const card: DatingDiscoverableCard = {
    v: 1,
    type: 'dating-card',
    profileId: profile.profileId,
    pubkey: pubkey.toLowerCase(),
    displayName: profile.displayName,
    ...(fv.age ? { age: profile.age } : {}),
    ...(fv.bio && profile.bio ? { bio: profile.bio } : {}),
    ...(fv.location && profile.locationLabel ? { locationLabel: profile.locationLabel } : {}),
    ...(fv.location && profile.approxLocation ? { location: { ...profile.approxLocation } } : {}),
    languages: profile.languages,
    ...(fv.interests ? { interests: profile.interests } : { interests: [] }),
    ...(fv.hobbies ? { hobbies: profile.hobbies } : { hobbies: [] }),
    ...(fv.lifestyle ? { lifestyle: profile.lifestyle } : { lifestyle: [] }),
    ...(fv.occupation && profile.occupation ? { occupation: profile.occupation } : {}),
    ...(fv.personalInfo && profile.personalInfo ? { personalInfo: profile.personalInfo } : {}),
    photos,
    ageProof: profile.ageProof,
    ...(profile.ageCredential ? { ageCredential: profile.ageCredential } : {}),
    visibility,
    updatedAt: profile.updatedAt,
  }
  return normalizeDatingCard(card)
}

// ---------------------------------------------------------------------------
// Letters (NIP-44 encrypted over existing MessengerService kind-4 DMs)
// ---------------------------------------------------------------------------

export interface DatingMatchProfileLetter {
  v: 1
  type: 'dating-envelope'
  kind: 'match-profile'
  matchId: string
  fromPubkey: string
  toPubkey: string
  card: DatingDiscoverableCard
  createdAt: number
}

export interface DatingMessagePayload {
  v: 1
  type: 'dating-message'
  matchId: string
  messageId: string
  fromPubkey: string
  toPubkey: string
  text: string
  attachment?: { name: string; mime: string; dataUrl: string; width?: number; height?: number }
  createdAt: number
}

export interface DatingMessageLetter {
  v: 1
  type: 'dating-envelope'
  kind: 'message'
  matchId: string
  messageId: string
  fromPubkey: string
  toPubkey: string
  keyEpoch: number
  createdAt: number
  box: EncryptedJsonBox
}

export interface DatingKeyRotateLetter {
  v: 1
  type: 'dating-envelope'
  kind: 'key-rotate'
  matchId: string
  fromPubkey: string
  toPubkey: string
  keyEpoch: number
  createdAt: number
}

export interface DatingUnmatchLetter {
  v: 1
  type: 'dating-envelope'
  kind: 'unmatch'
  matchId: string
  fromPubkey: string
  toPubkey: string
  createdAt: number
  reason?: string
}

export type DatingLetter =
  | DatingMatchProfileLetter
  | DatingMessageLetter
  | DatingKeyRotateLetter
  | DatingUnmatchLetter

function parseLetterBase(input: unknown): { rec: Record<string, unknown>; from: string; to: string; createdAt: number } {
  if (!asRecord(input)) throw new ProtocolError('Invalid Dating letter')
  const rec = input as Record<string, unknown>
  if (rec.v !== 1 || rec.type !== 'dating-envelope') throw new ProtocolError('Not a v1 Dating envelope')
  const fromPubkey = requirePubkey(rec.fromPubkey, 'letter sender')
  const toPubkey = requirePubkey(rec.toPubkey, 'letter recipient')
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : Date.now()
  return { rec, from: fromPubkey, to: toPubkey, createdAt }
}

export function normalizeDatingLetter(input: unknown): DatingLetter {
  const { rec, from, to, createdAt } = parseLetterBase(input)
  const kind = rec.kind
  if (kind === 'match-profile') {
    const matchId = typeof rec.matchId === 'string' && ID_RE.test(rec.matchId) ? rec.matchId : null
    if (!matchId) throw new ProtocolError('Invalid match profile id')
    const card = normalizeDatingCard(rec.card)
    if (card.pubkey !== from) throw new ProtocolError('Match profile card pubkey mismatch')
    return { v: 1, type: 'dating-envelope', kind: 'match-profile', matchId, fromPubkey: from, toPubkey: to, card, createdAt }
  }
  if (kind === 'message') {
    const matchId = typeof rec.matchId === 'string' && ID_RE.test(rec.matchId) ? rec.matchId : null
    const messageId = typeof rec.messageId === 'string' && ID_RE.test(rec.messageId) ? rec.messageId : null
    if (!matchId || !messageId) throw new ProtocolError('Invalid Dating message envelope ids')
    const box = asRecord(rec.box)
    if (!box || typeof box.iv !== 'string' || typeof box.ct !== 'string') throw new ProtocolError('Invalid Dating message box')
    const keyEpoch = typeof rec.keyEpoch === 'number' && Number.isInteger(rec.keyEpoch) && rec.keyEpoch >= 1 && rec.keyEpoch <= 1000
      ? rec.keyEpoch
      : 1
    return {
      v: 1,
      type: 'dating-envelope',
      kind: 'message',
      matchId,
      messageId,
      fromPubkey: from,
      toPubkey: to,
      keyEpoch,
      createdAt,
      box: { iv: box.iv, ct: box.ct },
    }
  }
  if (kind === 'key-rotate') {
    const matchId = typeof rec.matchId === 'string' && ID_RE.test(rec.matchId) ? rec.matchId : null
    if (!matchId) throw new ProtocolError('Invalid key rotation match id')
    const keyEpoch = typeof rec.keyEpoch === 'number' && Number.isInteger(rec.keyEpoch) && rec.keyEpoch >= 1 && rec.keyEpoch <= 1000
      ? rec.keyEpoch
      : null
    if (!keyEpoch) throw new ProtocolError('Invalid key rotation epoch')
    return { v: 1, type: 'dating-envelope', kind: 'key-rotate', matchId, fromPubkey: from, toPubkey: to, keyEpoch, createdAt }
  }
  if (kind === 'unmatch') {
    const matchId = typeof rec.matchId === 'string' && ID_RE.test(rec.matchId) ? rec.matchId : null
    if (!matchId) throw new ProtocolError('Invalid unmatch match id')
    return {
      v: 1,
      type: 'dating-envelope',
      kind: 'unmatch',
      matchId,
      fromPubkey: from,
      toPubkey: to,
      createdAt,
      ...(typeof rec.reason === 'string' && rec.reason.trim() ? { reason: cleanLine(rec.reason, 200) } : {}),
    }
  }
  throw new ProtocolError('Unsupported Dating envelope kind')
}

export function normalizeDatingMessagePayload(input: unknown): DatingMessagePayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid Dating message payload')
  if (rec.v !== 1 || rec.type !== 'dating-message') throw new ProtocolError('Not a v1 Dating message')
  const matchId = typeof rec.matchId === 'string' && ID_RE.test(rec.matchId) ? rec.matchId : null
  const messageId = typeof rec.messageId === 'string' && ID_RE.test(rec.messageId) ? rec.messageId : null
  if (!matchId || !messageId) throw new ProtocolError('Invalid Dating message ids')
  const text = cleanMultiline(rec.text, DATING_LIMITS.text)
  let attachment: DatingMessagePayload['attachment']
  if (rec.attachment && typeof rec.attachment === 'object' && !Array.isArray(rec.attachment)) {
    const a = rec.attachment as Record<string, unknown>
    if (typeof a.dataUrl === 'string' && /^data:image\/(png|jpeg|webp);base64,/i.test(a.dataUrl) && a.dataUrl.length <= 120_000) {
      attachment = {
        name: cleanLine(a.name, 100) || 'image',
        mime: a.mime === 'image/png' || a.mime === 'image/jpeg' || a.mime === 'image/webp' ? a.mime : 'image/webp',
        dataUrl: a.dataUrl,
        ...(typeof a.width === 'number' && a.width > 0 ? { width: Math.floor(a.width) } : {}),
        ...(typeof a.height === 'number' && a.height > 0 ? { height: Math.floor(a.height) } : {}),
      }
    }
  }
  if (!text && !attachment) throw new ProtocolError('Dating message needs text or an attachment')
  return {
    v: 1,
    type: 'dating-message',
    matchId,
    messageId,
    fromPubkey: requirePubkey(rec.fromPubkey, 'message sender'),
    toPubkey: requirePubkey(rec.toPubkey, 'message recipient'),
    text,
    ...(attachment ? { attachment } : {}),
    createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : Date.now(),
  }
}

// ---------------------------------------------------------------------------
// Sealed envelopes (reports, appeals, moderation notes)
// ---------------------------------------------------------------------------

export interface DatingSealedRecipient {
  pubkey: string
  /** NIP-44 ciphertext of the random symmetric key, encrypted from envelope author to recipient. */
  sealedKey: string
}

export interface DatingSealedEnvelope {
  v: 1
  type: 'dating-sealed'
  entity: 'report' | 'appeal' | 'note'
  id: string
  authorPubkey: string
  createdAt: number
  recipients: DatingSealedRecipient[]
  iv: string
  ct: string
}

export function normalizeSealedEnvelope(input: unknown, expected?: { entity?: 'report' | 'appeal' | 'note'; id?: string }): DatingSealedEnvelope {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid sealed Dating envelope')
  if (rec.v !== 1 || rec.type !== 'dating-sealed') throw new ProtocolError('Not a v1 dated sealed envelope')
  if (rec.entity !== 'report' && rec.entity !== 'appeal' && rec.entity !== 'note') throw new ProtocolError('Invalid sealed entity')
  if (expected?.entity && rec.entity !== expected.entity) throw new ProtocolError('Unexpected sealed entity type')
  const id = typeof rec.id === 'string' && ID_RE.test(rec.id) ? rec.id : null
  if (!id || (expected?.id && id !== expected.id)) throw new ProtocolError('Invalid sealed envelope id')
  const authorPubkey = requirePubkey(rec.authorPubkey, 'envelope author')
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : Date.now()
  const recipients: DatingSealedRecipient[] = []
  if (Array.isArray(rec.recipients)) {
    for (const raw of rec.recipients) {
      const r = asRecord(raw)
      if (!r) continue
      const pk = maybePubkey(r.pubkey)
      if (!pk || typeof r.sealedKey !== 'string' || !r.sealedKey || r.sealedKey.length > 12_000) continue
      if (recipients.some((x) => x.pubkey === pk)) continue
      recipients.push({ pubkey: pk, sealedKey: r.sealedKey })
      if (recipients.length >= 256) break
    }
  }
  if (!recipients.length) throw new ProtocolError('Sealed envelope has no moderation recipients')
  if (typeof rec.iv !== 'string' || typeof rec.ct !== 'string' || !rec.iv || !rec.ct) throw new ProtocolError('Sealed envelope is missing ciphertext')
  return {
    v: 1,
    type: 'dating-sealed',
    entity: rec.entity,
    id,
    authorPubkey,
    createdAt,
    recipients,
    iv: rec.iv,
    ct: rec.ct,
  }
}

export interface DatingEvidenceMessage {
  id: string
  matchId?: string
  fromPubkey: string
  text: string
  createdAt: number
}

export interface DatingEvidenceFile {
  id: string
  name: string
  mime: string
  size: number
  sha256: string
  keyB64: string
  blobRef: EncryptedBlobRef
}

export interface DatingReportPayload {
  v: 1
  type: 'dating-report'
  reportId: string
  reporterPubkey: string
  targetPubkey: string
  category: DatingReportCategory
  description: string
  context?: string
  matchId?: string | null
  selectedMessages: DatingEvidenceMessage[]
  files: DatingEvidenceFile[]
  createdAt: number
  evidenceRetentionUntil: number
}

export function normalizeEvidenceFile(input: unknown): DatingEvidenceFile {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid evidence file')
  const id = typeof rec.id === 'string' && ID_RE.test(rec.id) ? rec.id : null
  if (!id) throw new ProtocolError('Invalid evidence file id')
  if (typeof rec.keyB64 !== 'string' || b64ToBytesSafe(rec.keyB64).length !== 32) throw new ProtocolError('Invalid evidence key')
  const ref = normalizeBlobRef(rec.blobRef)
  return {
    id,
    name: cleanLine(rec.name, 120) || `evidence-${id}`,
    mime: cleanLine(rec.mime, 60) || 'application/octet-stream',
    size: typeof rec.size === 'number' && rec.size > 0 ? Math.floor(rec.size) : ref.ciphertextSize,
    sha256: typeof rec.sha256 === 'string' && HEX64_RE.test(rec.sha256.toLowerCase()) ? rec.sha256.toLowerCase() : ref.sha256,
    keyB64: rec.keyB64,
    blobRef: ref,
  }
}

export function normalizeReportPayload(input: unknown): DatingReportPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid Dating report payload')
  if (rec.v !== 1 || rec.type !== 'dating-report') throw new ProtocolError('Not a v1 Dating report')
  const reportId = typeof rec.reportId === 'string' && ID_RE.test(rec.reportId) ? rec.reportId : null
  if (!reportId) throw new ProtocolError('Invalid report id')
  const reporterPubkey = requirePubkey(rec.reporterPubkey, 'reporter')
  const targetPubkey = requirePubkey(rec.targetPubkey, 'report target')
  if (reporterPubkey === targetPubkey) throw new ProtocolError('You cannot report yourself')
  if (!isDatingReportCategory(rec.category)) throw new ProtocolError('Invalid report category')
  const description = cleanMultiline(rec.description, DATING_LIMITS.reportDescription)
  if (!description) throw new ProtocolError('Describe the problem in the report')
  const selectedMessages: DatingEvidenceMessage[] = []
  if (Array.isArray(rec.selectedMessages)) {
    for (const raw of rec.selectedMessages.slice(0, DATING_LIMITS.maxEvidenceMessages)) {
      const m = asRecord(raw)
      if (!m) continue
      const id = typeof m.id === 'string' && ID_RE.test(m.id) ? m.id : null
      const fromPubkey = maybePubkey(m.fromPubkey)
      const text = cleanMultiline(m.text, DATING_LIMITS.text)
      if (!id || !fromPubkey || !text) continue
      selectedMessages.push({
        id,
        ...(typeof m.matchId === 'string' && ID_RE.test(m.matchId) ? { matchId: m.matchId } : {}),
        fromPubkey,
        text,
        createdAt: typeof m.createdAt === 'number' ? Math.floor(m.createdAt) : Date.now(),
      })
    }
  }
  const files: DatingEvidenceFile[] = []
  if (Array.isArray(rec.files)) {
    for (const raw of rec.files.slice(0, DATING_LIMITS.maxEvidenceFiles)) {
      try {
        files.push(normalizeEvidenceFile(raw))
      } catch {
        /* ignore malformed evidence entry */
      }
    }
  }
  const now = Date.now()
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : now
  const retention = typeof rec.evidenceRetentionUntil === 'number' && rec.evidenceRetentionUntil > createdAt
    ? Math.floor(rec.evidenceRetentionUntil)
    : createdAt + DATING_LIMITS.evidenceRetentionDays * 86_400_000
  return {
    v: 1,
    type: 'dating-report',
    reportId,
    reporterPubkey,
    targetPubkey,
    category: rec.category,
    description,
    ...(cleanMultiline(rec.context, DATING_LIMITS.reportContext) ? { context: cleanMultiline(rec.context, DATING_LIMITS.reportContext) } : {}),
    ...(typeof rec.matchId === 'string' && ID_RE.test(rec.matchId) ? { matchId: rec.matchId } : {}),
    selectedMessages,
    files,
    createdAt,
    evidenceRetentionUntil: retention,
  }
}

export interface DatingAppealPayload {
  v: 1
  type: 'dating-appeal'
  appealId: string
  appellantPubkey: string
  targetDecisionEventId: string
  explanation: string
  files: DatingEvidenceFile[]
  createdAt: number
}

export function normalizeAppealPayload(input: unknown): DatingAppealPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid Dating appeal')
  if (rec.v !== 1 || rec.type !== 'dating-appeal') throw new ProtocolError('Not a v1 Dating appeal')
  const appealId = typeof rec.appealId === 'string' && ID_RE.test(rec.appealId) ? rec.appealId : null
  if (!appealId) throw new ProtocolError('Invalid appeal id')
  const appellantPubkey = requirePubkey(rec.appellantPubkey, 'appellant')
  const targetDecisionEventId = typeof rec.targetDecisionEventId === 'string' && HEX64_RE.test(rec.targetDecisionEventId.toLowerCase())
    ? rec.targetDecisionEventId.toLowerCase()
    : null
  if (!targetDecisionEventId) throw new ProtocolError('Invalid appealed decision event id')
  const explanation = cleanMultiline(rec.explanation, DATING_LIMITS.appealExplanation)
  if (!explanation) throw new ProtocolError('Write an explanation for your appeal')
  const files: DatingEvidenceFile[] = []
  if (Array.isArray(rec.files)) {
    for (const raw of rec.files.slice(0, DATING_LIMITS.maxEvidenceFiles)) {
      try {
        files.push(normalizeEvidenceFile(raw))
      } catch {
        /* ignore */
      }
    }
  }
  return {
    v: 1,
    type: 'dating-appeal',
    appealId,
    appellantPubkey,
    targetDecisionEventId,
    explanation,
    files,
    createdAt: typeof rec.createdAt === 'number' ? Math.floor(rec.createdAt) : Date.now(),
  }
}

export interface DatingModerationNotePayload {
  v: 1
  type: 'dating-moderation-note'
  noteId: string
  reportId?: string
  appealId?: string
  moderatorPubkey: string
  text: string
  createdAt: number
}

export function normalizeModerationNotePayload(input: unknown): DatingModerationNotePayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid moderation note')
  if (rec.v !== 1 || rec.type !== 'dating-moderation-note') throw new ProtocolError('Not a v1 moderation note')
  const noteId = typeof rec.noteId === 'string' && ID_RE.test(rec.noteId) ? rec.noteId : null
  if (!noteId) throw new ProtocolError('Invalid moderation note id')
  const text = cleanMultiline(rec.text, 3000)
  if (!text) throw new ProtocolError('Moderation note is empty')
  return {
    v: 1,
    type: 'dating-moderation-note',
    noteId,
    ...(typeof rec.reportId === 'string' && ID_RE.test(rec.reportId) ? { reportId: rec.reportId } : {}),
    ...(typeof rec.appealId === 'string' && ID_RE.test(rec.appealId) ? { appealId: rec.appealId } : {}),
    moderatorPubkey: requirePubkey(rec.moderatorPubkey, 'note moderator'),
    text,
    createdAt: typeof rec.createdAt === 'number' ? Math.floor(rec.createdAt) : Date.now(),
  }
}

// ---------------------------------------------------------------------------
// Governance and moderation actions
// ---------------------------------------------------------------------------

export interface DatingGovernanceEntry {
  pubkey: string
  addedAt: number
  removedAt: number | null
  /** Optional explicit moderation scopes. Legacy entries without scopes keep Dating-only scope. */
  scopes?: ModeratorScope[]
  suspendedAt?: number | null
  suspendedUntil?: number | null
  reason?: string
}

export interface DatingGovernancePayload {
  v: 1
  type: 'dating-governance'
  moderators: DatingGovernanceEntry[]
  updatedAt: number
  sequence: number
  /** Explicit marker for the deterministic first-moderator bootstrap path when no roots are configured. */
  bootstrap?: boolean
}

export function normalizeGovernancePayload(input: unknown): DatingGovernancePayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid Dating governance payload')
  if (rec.v !== 1 || rec.type !== 'dating-governance') throw new ProtocolError('Not a v1 dating-governance payload')
  const moderators: DatingGovernanceEntry[] = []
  const seen = new Map<string, DatingGovernanceEntry>()
  if (Array.isArray(rec.moderators)) {
    for (const raw of rec.moderators.slice(0, 128)) {
      const m = asRecord(raw)
      if (!m) continue
      const pk = maybePubkey(m.pubkey)
      if (!pk) continue
      const addedAt = typeof m.addedAt === 'number' && Number.isFinite(m.addedAt) ? Math.floor(m.addedAt) : 0
      const removedAt = typeof m.removedAt === 'number' && Number.isFinite(m.removedAt) && m.removedAt >= addedAt ? Math.floor(m.removedAt) : null
      let scopes: ModeratorScope[] | undefined
      if (Array.isArray(m.scopes)) {
        const list: ModeratorScope[] = []
        for (const rawScope of m.scopes) {
          if (typeof rawScope === 'string' && (MODERATOR_SCOPES as readonly string[]).includes(rawScope) && !list.includes(rawScope as ModeratorScope)) {
            list.push(rawScope as ModeratorScope)
          }
        }
        scopes = list
      }
      const suspendedAt =
        typeof m.suspendedAt === 'number' && Number.isFinite(m.suspendedAt) && m.suspendedAt >= 0 ? Math.floor(m.suspendedAt) : null
      let suspendedUntil: number | null = null
      if (typeof m.suspendedUntil === 'number' && Number.isFinite(m.suspendedUntil)) {
        const until = Math.floor(m.suspendedUntil)
        if (suspendedAt !== null && until > suspendedAt) suspendedUntil = until
      }
      const reason = cleanLine(m.reason, 300)
      const entry: DatingGovernanceEntry = {
        pubkey: pk,
        addedAt,
        removedAt,
        ...(scopes !== undefined ? { scopes } : {}),
        ...(suspendedAt !== null ? { suspendedAt } : {}),
        ...(suspendedUntil !== null ? { suspendedUntil } : {}),
        ...(reason ? { reason } : {}),
      }
      const existing = seen.get(pk)
      if (existing) {
        // Keep the most recent role entry for each pubkey (list is ordered oldest→newest).
        if (addedAt >= existing.addedAt) seen.set(pk, entry)
      } else {
        seen.set(pk, entry)
      }
    }
  }
  for (const entry of seen.values()) moderators.push(entry)
  return {
    v: 1,
    type: 'dating-governance',
    moderators,
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? Math.floor(rec.updatedAt) : Date.now(),
    sequence: typeof rec.sequence === 'number' && Number.isFinite(rec.sequence) ? Math.max(0, Math.floor(rec.sequence)) : 0,
    ...(rec.bootstrap === true ? { bootstrap: true } : {}),
  }
}

export interface DatingModerationActionPayload {
  v: 1
  type: 'dating-moderation-action'
  action: DatingModerationActionType
  actorPubkey: string
  createdAt: number
  reportId?: string
  appealId?: string
  targetPubkey?: string
  assignedModeratorPubkey?: string
  category?: ModerationActionCategory
  reason: string
  policy: string
  durationHours?: number
  expiresAt?: number
  decision?: DatingModerationDecision | 'release' | 'refund'
  targetDecisionEventId?: string
  /** Generic platform moderation target fields (absent targetType = legacy Dating scope). */
  targetType?: ModerationTargetType
  targetId?: string
  storeAddress?: string
  productId?: string
  previousState?: string
  resultingState?: string
  edits?: ProductModerationEdits
  moderatorScopes?: ModeratorScope[]
  suspendedUntil?: number | null
  roleChange?: 'appoint' | 'remove' | 'suspend' | 'restore' | 'bootstrap'
  conflictPubkeys?: string[]
}

export function normalizeModerationActionPayload(input: unknown): DatingModerationActionPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid moderation action')
  if (rec.v !== 1 || rec.type !== 'dating-moderation-action') throw new ProtocolError('Not a v1 dating-moderation-action')
  if (typeof rec.action !== 'string' || !(DATING_MODERATION_ACTIONS as readonly string[]).includes(rec.action)) {
    throw new ProtocolError('Unsupported Dating moderation action')
  }
  const action = rec.action as DatingModerationActionType
  const actorPubkey = requirePubkey(rec.actorPubkey, 'moderator')
  const now = Date.now()
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : now
  const reportId = typeof rec.reportId === 'string' && ID_RE.test(rec.reportId) ? rec.reportId : undefined
  const appealId = typeof rec.appealId === 'string' && ID_RE.test(rec.appealId) ? rec.appealId : undefined
  const targetPubkey = maybePubkey(rec.targetPubkey)
  const assignedModeratorPubkey = maybePubkey(rec.assignedModeratorPubkey)
  const category = isModerationActionCategory(rec.category) ? rec.category : undefined
  const reason = cleanMultiline(rec.reason, DATING_LIMITS.reasons)
  const policy = cleanLine(rec.policy, 80) || 'dating-community-policy-v1'
  const durationHours =
    typeof rec.durationHours === 'number' && Number.isFinite(rec.durationHours)
      ? Math.max(1, Math.min(24 * 365, Math.floor(rec.durationHours)))
      : undefined
  const expiresAtRaw = typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt) ? Math.floor(rec.expiresAt) : undefined
  const expiresAt = expiresAtRaw !== undefined ? expiresAtRaw : durationHours !== undefined ? createdAt + durationHours * 3_600_000 : undefined
  const decision =
    rec.decision === 'upheld' ||
    rec.decision === 'overturned' ||
    rec.decision === 'modified' ||
    rec.decision === 'release' ||
    rec.decision === 'refund'
      ? rec.decision
      : undefined
  const targetDecisionEventId =
    typeof rec.targetDecisionEventId === 'string' && HEX64_RE.test(rec.targetDecisionEventId.toLowerCase())
      ? rec.targetDecisionEventId.toLowerCase()
      : undefined
  const targetType =
    typeof rec.targetType === 'string' && (MODERATION_TARGET_TYPES as readonly string[]).includes(rec.targetType)
      ? (rec.targetType as ModerationTargetType)
      : undefined
  const targetId =
    typeof rec.targetId === 'string' && rec.targetId.trim().length >= 1 && rec.targetId.trim().length <= 240
      ? rec.targetId.trim()
      : undefined
  const storeAddressRaw = typeof rec.storeAddress === 'string' ? rec.storeAddress.trim().toLowerCase() : ''
  const storeAddress = /^30070:[0-9a-f]{64}:[A-Za-z0-9_-]{3,64}$/.test(storeAddressRaw) ? storeAddressRaw : undefined
  const productIdRaw = typeof rec.productId === 'string' ? rec.productId.trim() : ''
  const productId = ID_RE.test(productIdRaw) ? productIdRaw : undefined
  const previousState = typeof rec.previousState === 'string' ? cleanLine(rec.previousState, 80) : undefined
  const resultingState = typeof rec.resultingState === 'string' ? cleanLine(rec.resultingState, 80) : undefined
  let edits: ProductModerationEdits | undefined
  if (rec.edits && typeof rec.edits === 'object' && !Array.isArray(rec.edits)) {
    const e = rec.edits as Record<string, unknown>
    const out: ProductModerationEdits = {}
    if (typeof e.name === 'string' && cleanLine(e.name, 120)) out.name = cleanLine(e.name, 120)
    if (typeof e.description === 'string' && cleanMultiline(e.description, 2000)) out.description = cleanMultiline(e.description, 2000)
    if (typeof e.category === 'string' && cleanLine(e.category, 80)) out.category = cleanLine(e.category, 80)
    if (typeof e.price === 'number' && Number.isFinite(e.price) && e.price >= 0 && e.price <= 1_000_000_000) out.price = Math.round(e.price * 100) / 100
    if (typeof e.currency === 'string' && ['EUR', 'USD', 'GBP', 'CHF'].includes(e.currency)) out.currency = e.currency
    if (Object.keys(out).length) edits = out
  }
  let moderatorScopes: ModeratorScope[] | undefined
  if (Array.isArray(rec.moderatorScopes)) {
    const list: ModeratorScope[] = []
    for (const s of rec.moderatorScopes) {
      if (typeof s === 'string' && (MODERATOR_SCOPES as readonly string[]).includes(s) && !list.includes(s as ModeratorScope)) {
        list.push(s as ModeratorScope)
      }
    }
    moderatorScopes = list
  }
  const suspendedUntil =
    typeof rec.suspendedUntil === 'number' && Number.isFinite(rec.suspendedUntil)
      ? Math.floor(rec.suspendedUntil)
      : rec.suspendedUntil === null
        ? null
        : undefined
  const roleChange =
    rec.roleChange === 'appoint' || rec.roleChange === 'remove' || rec.roleChange === 'suspend' || rec.roleChange === 'restore' || rec.roleChange === 'bootstrap'
      ? rec.roleChange
      : undefined
  let conflictPubkeys: string[] | undefined
  if (Array.isArray(rec.conflictPubkeys)) {
    const list: string[] = []
    for (const raw of rec.conflictPubkeys.slice(0, 16)) {
      const pk = maybePubkey(raw)
      if (pk && !list.includes(pk)) list.push(pk)
    }
    if (list.length) conflictPubkeys = list
  }

  const contentTarget = targetType === 'post' || targetType === 'product' || targetType === 'store'
  const effectiveScope = rec.targetType ? targetType : 'dating'
  const requiresReport =
    ['assign', 'request-info', 'reopen'].includes(action) ||
    (action === 'dismiss' && effectiveScope === 'dating') ||
    (['warning', 'suspend', 'remove', 'restrict'].includes(action) && (!targetType || targetType === 'dating'))
  if (requiresReport && !reportId) throw new ProtocolError('Moderation action requires a report id')
  if (['approve', 'reject', 'edit', 'restore'].includes(action) && !contentTarget) {
    throw new ProtocolError('Content moderation action requires a post, product or store target')
  }
  if (['approve', 'reject', 'edit', 'restore'].includes(action) && !targetId) {
    throw new ProtocolError('Content moderation action requires a target id')
  }
  if (action === 'edit' && (!edits || !Object.keys(edits).length)) throw new ProtocolError('Edit action requires moderation edits')
  if (action === 'store-ban' || action === 'store-unban') {
    if (!targetPubkey) throw new ProtocolError('Store publishing ban requires a target pubkey')
    if (!storeAddress) throw new ProtocolError('Store publishing ban requires a valid store address')
    if (action === 'store-ban' && expiresAt !== undefined && expiresAt <= createdAt) {
      throw new ProtocolError('Store ban expiry must be in the future')
    }
  }
  if (action === 'quorum-approve') {
    if (targetType !== 'dispute' && targetType !== 'escrow') throw new ProtocolError('Quorum approval requires a dispute or escrow target')
    if (!targetId) throw new ProtocolError('Quorum approval requires a target id')
    if (rec.decision !== 'release' && rec.decision !== 'refund') throw new ProtocolError('Quorum approval requires a release or refund decision')
  }
  if (action === 'moderator-role-change') {
    if (!targetPubkey) throw new ProtocolError('Moderator role change requires a target pubkey')
    if (!roleChange) throw new ProtocolError('Moderator role change requires a role change kind')
  }
  if (['warning', 'suspend', 'remove', 'restrict'].includes(action) && !targetPubkey && !contentTarget && action !== 'remove') {
    throw new ProtocolError('Enforcement action requires a target pubkey')
  }
  if (action === 'remove' && !targetPubkey && !contentTarget) throw new ProtocolError('Enforcement action requires a target pubkey')
  if (
    ['dismiss', 'warning', 'suspend', 'remove', 'restrict', 'reopen', 'appeal-decision', 'reject', 'edit', 'restore', 'store-ban', 'store-unban', 'quorum-approve', 'moderator-role-change'].includes(action) &&
    !reason
  ) {
    throw new ProtocolError('A moderation decision requires a written reason')
  }
  if (action === 'assign' && !assignedModeratorPubkey) throw new ProtocolError('Assignment requires a moderator pubkey')
  if (action === 'suspend' && expiresAt === undefined) throw new ProtocolError('Suspension requires a duration or expiry')
  if (action === 'suspend' && expiresAt !== undefined && expiresAt <= createdAt) throw new ProtocolError('Suspension expiry must be in the future')
  if (action === 'restrict' && expiresAt !== undefined && expiresAt <= createdAt) throw new ProtocolError('Restriction expiry must be in the future')
  if ((action === 'appeal-claim' || action === 'appeal-decision') && !appealId) throw new ProtocolError('Appeal action requires an appeal id')
  if (
    action === 'appeal-decision' &&
    ((decision !== 'upheld' && decision !== 'overturned' && decision !== 'modified') ||
      !targetDecisionEventId ||
      !targetPubkey)
  ) {
    throw new ProtocolError('Appeal decision requires outcome, target decision and target pubkey')
  }
  return {
    v: 1,
    type: 'dating-moderation-action',
    action,
    actorPubkey,
    createdAt,
    ...(reportId ? { reportId } : {}),
    ...(appealId ? { appealId } : {}),
    ...(targetPubkey ? { targetPubkey } : {}),
    ...(assignedModeratorPubkey ? { assignedModeratorPubkey } : {}),
    ...(category ? { category } : {}),
    reason,
    policy,
    ...(durationHours !== undefined ? { durationHours } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(decision ? { decision } : {}),
    ...(targetDecisionEventId ? { targetDecisionEventId } : {}),
    ...(targetType ? { targetType } : {}),
    ...(targetId ? { targetId } : {}),
    ...(storeAddress ? { storeAddress } : {}),
    ...(productId ? { productId } : {}),
    ...(previousState ? { previousState } : {}),
    ...(resultingState ? { resultingState } : {}),
    ...(edits ? { edits } : {}),
    ...(moderatorScopes ? { moderatorScopes } : {}),
    ...(suspendedUntil !== undefined ? { suspendedUntil } : {}),
    ...(roleChange ? { roleChange } : {}),
    ...(conflictPubkeys ? { conflictPubkeys } : {}),
  }
}

// ---------------------------------------------------------------------------
// Event templates and parsers
// ---------------------------------------------------------------------------

export function buildDatingProfileTemplate(
  content: string,
  opts: { hashtag: string; pubkey: string; createdAt?: number; expiresAt?: number },
): EventTemplate {
  const pubkey = requirePubkey(opts.pubkey)
  return {
    kind: KINDS.DATING_PROFILE,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', pubkey],
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', DATING_MARKERS.PROFILE],
      ...(opts.expiresAt ? [['expiration', String(Math.floor(opts.expiresAt / 1000))]] : []),
      ['client', CLIENT_TAG],
    ],
    content,
  }
}

export interface DatingProfileEventRecord {
  id: string
  pubkey: string
  createdAt: number
  createdAtSec: number
  content: string
}

export function parseDatingProfileEvent(event: Event): DatingProfileEventRecord {
  if (event.kind !== KINDS.DATING_PROFILE) throw new ProtocolError('Not a Dating profile event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === DATING_MARKERS.PROFILE)) throw new ProtocolError('Missing Dating profile marker')
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (!d || d.toLowerCase() !== event.pubkey.toLowerCase()) throw new ProtocolError('Dating profile d tag must equal author pubkey')
  return { id: event.id, pubkey: event.pubkey.toLowerCase(), createdAt: event.created_at * 1000, createdAtSec: event.created_at, content: event.content }
}

export function buildDatingPrivateTemplate(content: string, opts: { hashtag: string; createdAt?: number }): EventTemplate {
  return {
    kind: KINDS.DATING_PRIVATE,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', 'private'],
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', DATING_MARKERS.PRIVATE],
      ['client', CLIENT_TAG],
    ],
    content,
  }
}

export function parseDatingPrivateEvent(event: Event): { id: string; pubkey: string; createdAtSec: number; content: string } {
  if (event.kind !== KINDS.DATING_PRIVATE) throw new ProtocolError('Not a Dating private event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === DATING_MARKERS.PRIVATE)) throw new ProtocolError('Missing Dating private marker')
  if (event.tags.find((t) => t[0] === 'd')?.[1] !== 'private') throw new ProtocolError('Invalid Dating private d tag')
  return { id: event.id, pubkey: event.pubkey.toLowerCase(), createdAtSec: event.created_at, content: event.content }
}

export interface DatingBlobChunkPayload {
  v: 1
  type: 'dating-blob-chunk'
  blobId: string
  index: number
  total: number
  part: string
}

export function normalizeBlobChunkPayload(input: unknown): DatingBlobChunkPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid blob chunk')
  if (rec.v !== 1 || rec.type !== 'dating-blob-chunk') throw new ProtocolError('Not a v1 blob chunk')
  const blobId = typeof rec.blobId === 'string' && ID_RE.test(rec.blobId) ? rec.blobId : null
  if (!blobId) throw new ProtocolError('Invalid blob chunk blob id')
  const total = typeof rec.total === 'number' && Number.isInteger(rec.total) && rec.total >= 1 && rec.total <= 64 ? rec.total : null
  const index = typeof rec.index === 'number' && Number.isInteger(rec.index) && rec.index >= 0 ? rec.index : null
  if (total === null || index === null || index >= total) throw new ProtocolError('Invalid blob chunk index/count')
  if (typeof rec.part !== 'string' || !BASE64_RE.test(rec.part) || rec.part.length > 80_000) throw new ProtocolError('Invalid blob chunk data')
  return { v: 1, type: 'dating-blob-chunk', blobId, index, total, part: rec.part }
}

export function buildDatingBlobChunkTemplate(
  payload: DatingBlobChunkPayload,
  opts: { hashtag: string; kind: 'photo' | 'evidence'; createdAt?: number; expiresAt?: number },
): EventTemplate {
  const normalized = normalizeBlobChunkPayload(payload)
  const kind = opts.kind === 'evidence' ? KINDS.DATING_EVIDENCE_CHUNK : KINDS.DATING_PHOTO_CHUNK
  const marker = opts.kind === 'evidence' ? DATING_MARKERS.EVIDENCE : DATING_MARKERS.PHOTO
  return {
    kind,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', `${normalized.blobId}-p${normalized.index}`],
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', marker],
      ...(opts.expiresAt ? [['expiration', String(Math.floor(opts.expiresAt / 1000))]] : []),
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(normalized),
  }
}

export function parseDatingBlobChunkEvent(event: Event, kind: 'photo' | 'evidence'): { blobId: string; index: number; total: number; part: string } {
  const expectedKind = kind === 'evidence' ? KINDS.DATING_EVIDENCE_CHUNK : KINDS.DATING_PHOTO_CHUNK
  const marker = kind === 'evidence' ? DATING_MARKERS.EVIDENCE : DATING_MARKERS.PHOTO
  if (event.kind !== expectedKind) throw new ProtocolError('Unexpected blob chunk event kind')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === marker)) throw new ProtocolError('Missing blob chunk marker')
  const payload = normalizeBlobChunkPayload(JSON.parse(event.content))
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (d !== `${payload.blobId}-p${payload.index}`) throw new ProtocolError('Blob chunk d tag mismatch')
  return { blobId: payload.blobId, index: payload.index, total: payload.total, part: payload.part }
}

export function buildDatingSealedTemplate(
  input: {
    kind: 'report' | 'appeal' | 'note'
    envelope: DatingSealedEnvelope
  },
  opts: { hashtag: string; createdAt?: number; expiresAt?: number },
): EventTemplate {
  const entity = input.kind
  const envelope = normalizeSealedEnvelope(input.envelope, { entity })
  const kind = entity === 'report' ? KINDS.DATING_REPORT : entity === 'appeal' ? KINDS.DATING_APPEAL : KINDS.DATING_MODERATION_NOTE
  const marker = entity === 'report' ? DATING_MARKERS.REPORT : entity === 'appeal' ? DATING_MARKERS.APPEAL : DATING_MARKERS.NOTE
  return {
    kind,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', envelope.id],
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', marker],
      ...(opts.expiresAt ? [['expiration', String(Math.floor(opts.expiresAt / 1000))]] : []),
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(envelope),
  }
}

export function parseDatingSealedEvent(event: Event): { entity: 'report' | 'appeal' | 'note'; eventId: string; authorPubkey: string; eventCreatedAtSec: number; envelope: DatingSealedEnvelope } {
  let entity: 'report' | 'appeal' | 'note' | null = null
  let marker = ''
  if (event.kind === KINDS.DATING_REPORT) {
    entity = 'report'
    marker = DATING_MARKERS.REPORT
  } else if (event.kind === KINDS.DATING_APPEAL) {
    entity = 'appeal'
    marker = DATING_MARKERS.APPEAL
  } else if (event.kind === KINDS.DATING_MODERATION_NOTE) {
    entity = 'note'
    marker = DATING_MARKERS.NOTE
  }
  if (!entity) throw new ProtocolError('Not a sealed Dating event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === marker)) throw new ProtocolError('Missing sealed Dating marker')
  const envelope = normalizeSealedEnvelope(JSON.parse(event.content), { entity })
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (d !== envelope.id) throw new ProtocolError('Sealed envelope d tag mismatch')
  if (envelope.authorPubkey !== event.pubkey.toLowerCase()) throw new ProtocolError('Sealed envelope author mismatch')
  return { entity, eventId: event.id, authorPubkey: event.pubkey.toLowerCase(), eventCreatedAtSec: event.created_at, envelope }
}

export function buildDatingGovernanceTemplate(
  payload: DatingGovernancePayload,
  opts: { hashtag: string; createdAt?: number; dTag?: string },
): EventTemplate {
  const normalized = normalizeGovernancePayload(payload)
  return {
    kind: KINDS.DATING_GOVERNANCE,
    created_at: opts.createdAt ?? nowSec(),
    tags: [['d', opts.dTag ?? 'dating-governance'], ['t', normalizeHashtag(opts.hashtag)], ['t', DATING_MARKERS.GOVERNANCE], ['client', CLIENT_TAG]],
    content: JSON.stringify(normalized),
  }
}

export function parseDatingGovernanceEvent(event: Event): { id: string; pubkey: string; createdAtSec: number; payload: DatingGovernancePayload } {
  if (event.kind !== KINDS.DATING_GOVERNANCE) throw new ProtocolError('Not a governance event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === DATING_MARKERS.GOVERNANCE)) throw new ProtocolError('Missing governance marker')
  const dTag = event.tags.find((t) => t[0] === 'd')?.[1]
  if (!dTag) throw new ProtocolError('Invalid governance d tag')
  const payload = normalizeGovernancePayload(JSON.parse(event.content))
  if (dTag !== 'dating-governance') {
    const match = /^dating-governance:(\d+)$/.exec(dTag)
    if (!match || Number(match[1]) !== payload.sequence) throw new ProtocolError('Invalid governance d tag')
  }
  return { id: event.id, pubkey: event.pubkey.toLowerCase(), createdAtSec: event.created_at, payload }
}

export interface DatingModerationActionRecord {
  eventId: string
  eventCreatedAtSec: number
  signerPubkey: string
  payload: DatingModerationActionPayload
}

export function buildDatingModerationActionTemplate(
  payloadInput: Omit<DatingModerationActionPayload, 'v' | 'type'>,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const payload = normalizeModerationActionPayload({ v: 1, type: 'dating-moderation-action', ...payloadInput })
  const tags: string[][] = [
    ['t', normalizeHashtag(opts.hashtag)],
    ['t', DATING_MARKERS.ACTION],
    ['action', payload.action],
    ...(payload.reportId ? [['report', payload.reportId]] : []),
    ...(payload.appealId ? [['appeal', payload.appealId]] : []),
    ...(payload.targetPubkey ? [['p', payload.targetPubkey]] : []),
    ...(payload.targetType ? [['target-type', payload.targetType]] : []),
    ...(payload.targetId ? [['target', payload.targetId]] : []),
    ...(payload.storeAddress ? [['store', payload.storeAddress]] : []),
    ...(payload.roleChange ? [['role-change', payload.roleChange]] : []),
    ['client', CLIENT_TAG],
  ]
  return { kind: KINDS.DATING_MODERATION_ACTION, created_at: opts.createdAt ?? nowSec(), tags, content: JSON.stringify(payload) }
}

export function parseDatingModerationActionEvent(event: Event): DatingModerationActionRecord {
  if (event.kind !== KINDS.DATING_MODERATION_ACTION) throw new ProtocolError('Not a moderation action event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === DATING_MARKERS.ACTION)) throw new ProtocolError('Missing moderation action marker')
  const payload = normalizeModerationActionPayload(JSON.parse(event.content))
  if (payload.actorPubkey !== event.pubkey.toLowerCase()) throw new ProtocolError('Moderation action actor does not match signer')
  const tagAction = event.tags.find((t) => t[0] === 'action')?.[1]
  if (tagAction && tagAction !== payload.action) throw new ProtocolError('Moderation action tag mismatch')
  const tagReport = event.tags.find((t) => t[0] === 'report')?.[1]
  if (tagReport && payload.reportId !== tagReport) throw new ProtocolError('Moderation report tag mismatch')
  const tagTarget = event.tags.find((t) => t[0] === 'p')?.[1]
  if (tagTarget && payload.targetPubkey && tagTarget.toLowerCase() !== payload.targetPubkey) throw new ProtocolError('Moderation target tag mismatch')
  const tagTargetType = event.tags.find((t) => t[0] === 'target-type')?.[1]
  if (tagTargetType && payload.targetType !== tagTargetType) throw new ProtocolError('Moderation target type tag mismatch')
  const tagTargetId = event.tags.find((t) => t[0] === 'target')?.[1]
  if (tagTargetId && payload.targetId !== tagTargetId) throw new ProtocolError('Moderation target id tag mismatch')
  const tagStore = event.tags.find((t) => t[0] === 'store')?.[1]
  if (tagStore && payload.storeAddress !== tagStore.toLowerCase()) throw new ProtocolError('Moderation store tag mismatch')
  const tagRoleChange = event.tags.find((t) => t[0] === 'role-change')?.[1]
  if (tagRoleChange && payload.roleChange !== tagRoleChange) throw new ProtocolError('Moderation role change tag mismatch')
  return {
    eventId: event.id,
    eventCreatedAtSec: event.created_at,
    signerPubkey: event.pubkey.toLowerCase(),
    payload,
  }
}

export function buildDatingReportRecipientsList(pubkeys: string[]): string[] {
  const out: string[] = []
  for (const raw of pubkeys) {
    const pk = maybePubkey(raw)
    if (pk && !out.includes(pk)) out.push(pk)
  }
  return out
}

// ---------------------------------------------------------------------------
// Discovery filters and compatibility (uses only public card data)
// ---------------------------------------------------------------------------

export interface DatingCompatibilityFactor {
  key: string
  label: string
  detail: string
  points: number
  maxPoints: number
}

export interface DatingCompatibilityResult {
  score: number
  factors: DatingCompatibilityFactor[]
  sharedInterests: string[]
  sharedHobbies: string[]
  sharedLanguages: string[]
  sharedLifestyle: string[]
}

function intersect(a: string[], b: string[]): string[] {
  const setB = new Set(b.map((x) => x.toLowerCase()))
  return a.filter((x) => setB.has(x.toLowerCase()))
}

export function computeDatingCompatibility(
  viewer: { profile: DatingPrivateProfile | null; preferences: DatingPreferences },
  card: DatingDiscoverableCard,
): DatingCompatibilityResult {
  const viewerInterests = viewer.profile?.fieldVisibility.interests ? viewer.profile.interests : []
  const viewerHobbies = viewer.profile?.fieldVisibility.hobbies ? viewer.profile.hobbies : []
  const viewerLifestyle = viewer.profile?.fieldVisibility.lifestyle ? viewer.profile.lifestyle : []
  const viewerLanguages = viewer.profile?.languages ?? []
  const sharedInterests = intersect(viewerInterests, card.interests)
  const sharedHobbies = intersect(viewerHobbies, card.hobbies)
  const sharedLanguages = intersect(viewerLanguages, card.languages)
  const sharedLifestyle = intersect(viewerLifestyle, card.lifestyle)
  const factors: DatingCompatibilityFactor[] = []
  const interestPoints = Math.min(40, sharedInterests.length * 14)
  factors.push({
    key: 'interests',
    label: 'Shared interests',
    detail: sharedInterests.length ? sharedInterests.join(', ') : 'No shared interests listed',
    points: interestPoints,
    maxPoints: 40,
  })
  const hobbyPoints = Math.min(20, sharedHobbies.length * 10)
  factors.push({
    key: 'hobbies',
    label: 'Shared hobbies',
    detail: sharedHobbies.length ? sharedHobbies.join(', ') : 'No shared hobbies listed',
    points: hobbyPoints,
    maxPoints: 20,
  })
  const languagePoints = Math.min(15, sharedLanguages.length * 8)
  factors.push({
    key: 'languages',
    label: 'Shared languages',
    detail: sharedLanguages.length ? sharedLanguages.join(', ') : 'No shared languages listed',
    points: languagePoints,
    maxPoints: 15,
  })
  const lifestylePoints = Math.min(15, sharedLifestyle.length * 8)
  factors.push({
    key: 'lifestyle',
    label: 'Lifestyle overlap',
    detail: sharedLifestyle.length ? sharedLifestyle.join(', ') : 'No shared lifestyle tags listed',
    points: lifestylePoints,
    maxPoints: 15,
  })
  let locationPoints = 0
  let locationDetail = 'Approximate location not shared'
  if (viewer.profile?.approxLocation && card.location) {
    const km = haversineKm(viewer.profile.approxLocation, card.location)
    locationPoints = km <= 10 ? 10 : km <= 50 ? 8 : km <= 150 ? 5 : km <= 500 ? 2 : 0
    locationDetail = `Approximately ${Math.round(km)} km apart (coarse location)`
  }
  factors.push({
    key: 'location',
    label: 'Approximate distance',
    detail: locationDetail,
    points: locationPoints,
    maxPoints: 10,
  })
  const score = Math.max(0, Math.min(100, factors.reduce((sum, f) => sum + f.points, 0)))
  return { score, factors, sharedInterests, sharedHobbies, sharedLanguages, sharedLifestyle }
}

export function candidateMatchesPreferences(
  card: DatingDiscoverableCard,
  viewer: { profile: DatingPrivateProfile | null; preferences: DatingPreferences },
  searchQuery = '',
): boolean {
  const prefs = viewer.preferences
  const q = searchQuery.trim().toLowerCase()
  if (q) {
    const haystack = [
      card.displayName,
      card.bio ?? '',
      card.locationLabel ?? '',
      card.occupation ?? '',
      card.personalInfo ?? '',
      ...card.interests,
      ...card.hobbies,
      ...card.lifestyle,
      ...card.languages,
    ]
      .join(' ')
      .toLowerCase()
    if (!q.split(/\s+/).every((term) => haystack.includes(term))) return false
  }
  const ageFilterNarrowed = prefs.ageMin > 18 || prefs.ageMax < 99
  if (ageFilterNarrowed) {
    if (card.age === undefined) return false
    if (card.age < prefs.ageMin || card.age > prefs.ageMax) return false
  } else if (card.age !== undefined && (card.age < prefs.ageMin || card.age > prefs.ageMax)) {
    return false
  }
  if (prefs.locationQuery.trim() && card.locationLabel) {
    if (!card.locationLabel.toLowerCase().includes(prefs.locationQuery.trim().toLowerCase())) return false
  } else if (prefs.locationQuery.trim() && !card.locationLabel) {
    return false
  }
  if (prefs.useGeo && prefs.maxDistanceKm !== null) {
    if (!viewer.profile?.approxLocation) return false
    if (!card.location) return false
    if (haversineKm(viewer.profile.approxLocation, card.location) > prefs.maxDistanceKm) return false
  }
  if (prefs.languages.length) {
    const shared = intersect(prefs.languages, card.languages)
    if (!shared.length) return false
  }
  if (prefs.hobbies.length) {
    const shared = intersect(prefs.hobbies, card.hobbies)
    if (!shared.length) return false
  }
  if (prefs.lifestyle.length) {
    const shared = intersect(prefs.lifestyle, card.lifestyle)
    if (!shared.length) return false
  }
  if (prefs.interests.length) {
    const shared = intersect(prefs.interests, card.interests)
    if (prefs.interestMode === 'any' && shared.length < 1) return false
    if (prefs.interestMode === 'all' && shared.length < prefs.interests.length) return false
    if (prefs.interestMode === 'atLeast' && shared.length < prefs.minSharedInterests) return false
  }
  return true
}

export function compatibilitySummary(result: DatingCompatibilityResult): string {
  const labels = result.factors
    .filter((f) => f.points > 0)
    .map((f) => f.label.toLowerCase())
  return labels.length
    ? `Based on ${labels.join(', ')}. This is a simple shared-trait indicator, not a scientific or psychological assessment.`
    : 'No shared traits listed yet. Compatibility is a simple shared-trait indicator, not a psychological assessment.'
}

// ---------------------------------------------------------------------------
// Event tagging helpers
// ---------------------------------------------------------------------------

export function eventTagValues(event: { tags: string[][] }, name: string): string[] {
  return tagValues(event, name)
}

export function eventCleanText(value: unknown, max: number): string {
  return cleanText(value, max)
}

export function eventB64Bytes(value: string): Uint8Array {
  return b64ToBytes(value)
}

export function eventHexBytes(value: string): Uint8Array {
  return hexToBytes(value)
}

export function eventSha256(value: string | Uint8Array): Uint8Array {
  return sha256(typeof value === 'string' ? new TextEncoder().encode(value) : value)
}

export function eventB64(value: Uint8Array): string {
  return bytesToB64(value)
}
