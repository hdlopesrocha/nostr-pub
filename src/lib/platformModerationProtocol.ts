/**
 * Unified platform moderation report payloads and target helpers.
 *
 * Platform reports use the existing sealed report event envelope (kind 30094,
 * entity "report", encrypted per active moderator/root recipient) but carry a
 * `platform-report` payload that can target posts, products, stores or user
 * profiles. The reported party never receives the report content or reporter
 * identity; relays only observe the signed reporter envelope and recipient keys.
 */
import { bytesToHex } from './crypto'
import { ProtocolError, cleanText } from './protocol'
import {
  DATING_LIMITS,
  normalizeEvidenceFile,
  type DatingEvidenceFile,
  type DatingSealedEnvelope,
} from './datingProtocol'

export const PLATFORM_REPORT_CATEGORIES = [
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
export type PlatformReportCategory = (typeof PLATFORM_REPORT_CATEGORIES)[number]

export const PLATFORM_REPORT_CATEGORY_LABELS: Record<PlatformReportCategory, string> = {
  spam: 'Spam',
  scam: 'Scam or fraud',
  impersonation: 'Impersonation or fake identity',
  harassment: 'Harassment',
  threats: 'Threats or intimidation',
  inappropriate_content: 'Inappropriate or prohibited content',
  financial_solicitation: 'Financial solicitation or payment abuse',
  privacy_violation: 'Privacy violation',
  underage: 'Underage user',
  counterfeit: 'Counterfeit or intellectual-property concern',
  other: 'Other',
}

export const PLATFORM_REPORT_TARGETS = ['post', 'product', 'store', 'profile'] as const
export type PlatformReportTargetType = (typeof PLATFORM_REPORT_TARGETS)[number]

export interface PlatformReportPayload {
  v: 1
  type: 'platform-report'
  reportId: string
  reporterPubkey: string
  targetType: PlatformReportTargetType
  targetId: string
  targetPubkey?: string
  storeAddress?: string
  productId?: string
  category: PlatformReportCategory
  description: string
  context?: string
  files: DatingEvidenceFile[]
  createdAt: number
  evidenceRetentionUntil: number
}

export const PLATFORM_REPORT_LIMITS = {
  description: 3000,
  context: 2000,
  evidenceRetentionDays: DATING_LIMITS.evidenceRetentionDays,
  maxEvidenceFiles: DATING_LIMITS.maxEvidenceFiles,
  maxReportsPerHour: 10,
  cooldownMs: 2000,
} as const

const HEX64_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{3,96}$/
const STORE_ADDRESS_RE = /^30070:[0-9a-f]{64}:[A-Za-z0-9_-]{3,64}$/

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function cleanLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return cleanText(v, max)
}

function cleanMultiline(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max)
}

function maybePubkey(v: unknown): string | undefined {
  return typeof v === 'string' && HEX64_RE.test(v.toLowerCase()) ? v.toLowerCase() : undefined
}

function requirePubkey(v: unknown, label: string): string {
  const pk = maybePubkey(v)
  if (!pk) throw new ProtocolError(`Invalid ${label}`)
  return pk
}

export function newPlatformReportId(): string {
  const random = new Uint8Array(8)
  crypto.getRandomValues(random)
  return `prep_${Date.now().toString(36)}_${bytesToHex(random)}`
}

export function isPlatformReportCategory(v: unknown): v is PlatformReportCategory {
  return typeof v === 'string' && (PLATFORM_REPORT_CATEGORIES as readonly string[]).includes(v)
}

export function isPlatformReportTargetType(v: unknown): v is PlatformReportTargetType {
  return typeof v === 'string' && (PLATFORM_REPORT_TARGETS as readonly string[]).includes(v)
}

export function platformProductTargetId(storeAddress: string, productId: string): string {
  return `${storeAddress.toLowerCase()}#${productId}`
}

export function parsePlatformProductTargetId(targetId: string): { storeAddress: string; productId: string } | null {
  const idx = targetId.indexOf('#')
  if (idx <= 0) return null
  const storeAddress = targetId.slice(0, idx).toLowerCase()
  const productId = targetId.slice(idx + 1)
  if (!STORE_ADDRESS_RE.test(storeAddress) || !ID_RE.test(productId)) return null
  return { storeAddress, productId }
}

export function normalizePlatformReportPayload(input: unknown): PlatformReportPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid platform report payload')
  if (rec.v !== 1 || rec.type !== 'platform-report') throw new ProtocolError('Not a v1 platform-report payload')
  const reportId = typeof rec.reportId === 'string' && ID_RE.test(rec.reportId) ? rec.reportId : null
  if (!reportId) throw new ProtocolError('Invalid platform report id')
  const reporterPubkey = requirePubkey(rec.reporterPubkey, 'reporter pubkey')
  if (!isPlatformReportTargetType(rec.targetType)) throw new ProtocolError('Invalid platform report target type')
  const targetType = rec.targetType
  const targetId = cleanLine(rec.targetId, 240)
  if (!targetId) throw new ProtocolError('Platform report needs a target id')
  const targetPubkey = maybePubkey(rec.targetPubkey)
  if (targetPubkey && targetPubkey === reporterPubkey) throw new ProtocolError('You cannot report yourself')
  const storeAddressRaw = typeof rec.storeAddress === 'string' ? rec.storeAddress.trim().toLowerCase() : ''
  const storeAddress = STORE_ADDRESS_RE.test(storeAddressRaw) ? storeAddressRaw : undefined
  const productIdRaw = typeof rec.productId === 'string' ? rec.productId.trim() : ''
  const productId = ID_RE.test(productIdRaw) ? productIdRaw : undefined
  if (targetType === 'store' && !STORE_ADDRESS_RE.test(targetId)) throw new ProtocolError('Invalid store report target')
  if (targetType === 'product' && !parsePlatformProductTargetId(targetId)) throw new ProtocolError('Invalid product report target')
  if (targetType === 'post' && !HEX64_RE.test(targetId.toLowerCase())) throw new ProtocolError('Invalid post report target')
  if (targetType === 'profile' && !HEX64_RE.test(targetId.toLowerCase())) throw new ProtocolError('Invalid profile report target')
  if (!isPlatformReportCategory(rec.category)) throw new ProtocolError('Invalid platform report category')
  const description = cleanMultiline(rec.description, PLATFORM_REPORT_LIMITS.description)
  if (!description) throw new ProtocolError('Describe the problem in your report')
  const contextRaw = cleanMultiline(rec.context, PLATFORM_REPORT_LIMITS.context)
  const files: DatingEvidenceFile[] = []
  if (Array.isArray(rec.files)) {
    for (const raw of rec.files.slice(0, PLATFORM_REPORT_LIMITS.maxEvidenceFiles)) {
      try {
        files.push(normalizeEvidenceFile(raw))
      } catch {
        /* skip malformed evidence entry */
      }
    }
  }
  const now = Date.now()
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : now
  const retention =
    typeof rec.evidenceRetentionUntil === 'number' && rec.evidenceRetentionUntil > createdAt
      ? Math.floor(rec.evidenceRetentionUntil)
      : createdAt + PLATFORM_REPORT_LIMITS.evidenceRetentionDays * 86_400_000
  return {
    v: 1,
    type: 'platform-report',
    reportId,
    reporterPubkey,
    targetType,
    targetId: targetType === 'profile' || targetType === 'post' ? targetId.toLowerCase() : targetId,
    ...(targetPubkey ? { targetPubkey } : {}),
    ...(storeAddress ? { storeAddress } : {}),
    ...(productId ? { productId } : {}),
    category: rec.category,
    description,
    ...(contextRaw ? { context: contextRaw } : {}),
    files,
    createdAt,
    evidenceRetentionUntil: retention,
  }
}

export function buildPlatformReportSealedEnvelope(
  input: Omit<PlatformReportPayload, 'v' | 'type'>,
): PlatformReportPayload {
  return normalizePlatformReportPayload({ v: 1, type: 'platform-report', ...input })
}

export type { DatingSealedEnvelope }
