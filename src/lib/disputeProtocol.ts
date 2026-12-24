/**
 * Dispute and evidence protocol. All evidence and arbitration discussion is
 * carried inside NIP-04 encrypted direct messages — never public Nostr events.
 * Only minimal coordination actions (dispute opened, arbitrator decision) are
 * published, and those contain no delivery addresses or evidence contents.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from './crypto'
import { CLIENT_TAG, KINDS, ProtocolError, cleanText, nowSec } from './protocol'

export const DISPUTE_REASONS = [
  'not_delivered',
  'materially_different',
  'damaged',
  'seller_unresponsive',
  'false_non_delivery',
  'buyer_uncooperative',
  'invalid_refund_request',
  'other',
] as const

export type DisputeReason = (typeof DISPUTE_REASONS)[number]

export const DISPUTE_REASON_LABELS: Record<DisputeReason, string> = {
  not_delivered: 'Product was never delivered',
  materially_different: 'Product is materially different from its description',
  damaged: 'Product arrived damaged',
  seller_unresponsive: 'Seller failed to fulfil the order',
  false_non_delivery: 'Buyer falsely claims non-delivery',
  buyer_uncooperative: 'Buyer refuses to cooperate after delivery',
  invalid_refund_request: 'Buyer made an invalid refund request',
  other: 'Other',
}

export interface DisputeAttachment {
  name: string
  mime: string
  size: number
  sha256: string
  /** Optional inline encrypted payload (kept within the DM size budget). */
  dataUrl?: string
}

export interface DisputeMessage {
  v: 1
  type: 'dispute-message'
  orderId: string
  disputeId: string
  /** evidence/message/decision; arbitrator decisions are also published as kind-1074 actions. */
  kind: 'evidence' | 'message' | 'decision'
  actorPubkey: string
  text: string
  evidenceHashes?: string[]
  attachments?: DisputeAttachment[]
  decision?: 'release' | 'refund'
  at: number
}

export interface DisputeRecord {
  disputeId: string
  orderId: string
  buyerPubkey: string
  sellerPubkey: string
  arbitratorPubkey: string
  openedBy: string
  reason: DisputeReason
  description: string
  status: 'open' | 'under_arbitration' | 'resolved'
  decision: 'release' | 'refund' | null
  openedAt: number
  updatedAt: number
  messages: DisputeMessageRecord[]
}

export interface DisputeMessageRecord extends DisputeMessage {
  id: string
  eventId?: string
  fromMe?: boolean
  peerPubkey?: string
  receivedAt: number
}

const HEX64_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{3,64}$/
const MAX_ATTACHMENT_DATA_URL = 90_000

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

export function isDisputeReason(v: unknown): v is DisputeReason {
  return typeof v === 'string' && (DISPUTE_REASONS as readonly string[]).includes(v)
}

export function newDisputeId(now = Date.now()): string {
  const random = new Uint8Array(6)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(random)
  else for (let i = 0; i < random.length; i++) random[i] = Math.floor(Math.random() * 256)
  return `dsp_${now.toString(36)}_${bytesToHex(random)}`
}

export function hashEvidence(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
  return bytesToHex(sha256(bytes))
}

export function normalizeDisputeAttachment(input: unknown): DisputeAttachment {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid dispute attachment')
  const name = cleanText(rec.name, 120)
  if (!name) throw new ProtocolError('Attachment name is required')
  const mime = cleanText(rec.mime, 80) || 'application/octet-stream'
  const size = typeof rec.size === 'number' && Number.isInteger(rec.size) && rec.size >= 0 && rec.size <= 20_000_000 ? rec.size : null
  if (size === null) throw new ProtocolError('Invalid attachment size')
  if (typeof rec.sha256 !== 'string' || !HEX64_RE.test(rec.sha256.toLowerCase())) {
    throw new ProtocolError('Attachment sha256 is invalid')
  }
  const out: DisputeAttachment = { name, mime, size, sha256: rec.sha256.toLowerCase() }
  if (typeof rec.dataUrl === 'string' && rec.dataUrl) {
    if (rec.dataUrl.length > MAX_ATTACHMENT_DATA_URL) throw new ProtocolError('Attachment payload is too large for a DM')
    if (!/^data:[A-Za-z0-9.+/-]+;base64,[A-Za-z0-9+/=]+$/.test(rec.dataUrl)) {
      throw new ProtocolError('Attachment data URL is invalid')
    }
    if (rec.dataUrl.startsWith('data:image/svg')) throw new ProtocolError('SVG attachments are not allowed')
    out.dataUrl = rec.dataUrl
  }
  return out
}

export function normalizeDisputeMessage(input: unknown): DisputeMessage {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid dispute message')
  if (rec.v !== 1 || rec.type !== 'dispute-message') throw new ProtocolError('Not a v1 dispute-message')
  if (typeof rec.orderId !== 'string' || !rec.orderId.trim()) throw new ProtocolError('Invalid dispute order id')
  if (typeof rec.disputeId !== 'string' || !/^dsp_[A-Za-z0-9_-]{4,64}$/.test(rec.disputeId)) {
    throw new ProtocolError('Invalid dispute id')
  }
  if (rec.kind !== 'evidence' && rec.kind !== 'message' && rec.kind !== 'decision') {
    throw new ProtocolError('Invalid dispute message kind')
  }
  const actorPubkey = typeof rec.actorPubkey === 'string' ? rec.actorPubkey.toLowerCase() : ''
  if (!HEX64_RE.test(actorPubkey)) throw new ProtocolError('Invalid dispute actor pubkey')
  const text = typeof rec.text === 'string' ? rec.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 4000) : ''
  const attachments: DisputeAttachment[] = []
  if (Array.isArray(rec.attachments)) {
    for (const raw of rec.attachments.slice(0, 6)) attachments.push(normalizeDisputeAttachment(raw))
  }
  if (rec.kind === 'evidence' && !text && !attachments.length) {
    throw new ProtocolError('Evidence needs text or an attachment')
  }
  const decision =
    rec.decision === 'release' || rec.decision === 'refund' ? rec.decision : undefined
  if (rec.kind === 'decision' && !decision) throw new ProtocolError('Decision message requires a decision')
  const evidenceHashes = Array.isArray(rec.evidenceHashes)
    ? rec.evidenceHashes
        .filter((h): h is string => typeof h === 'string' && HEX64_RE.test(h.toLowerCase()))
        .map((h) => h.toLowerCase())
    : undefined
  return {
    v: 1,
    type: 'dispute-message',
    orderId: rec.orderId.trim().slice(0, 96),
    disputeId: rec.disputeId,
    kind: rec.kind,
    actorPubkey,
    text,
    ...(evidenceHashes?.length ? { evidenceHashes } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(decision ? { decision } : {}),
    at: typeof rec.at === 'number' && Number.isFinite(rec.at) && rec.at > 0 ? Math.floor(rec.at) : Date.now(),
  }
}

export function serializeDisputeMessage(message: DisputeMessage): string {
  return JSON.stringify(normalizeDisputeMessage(message))
}

/** Validate a dispute message against the order participants to prevent impersonation. */
export function validateDisputeActor(
  message: DisputeMessage,
  participants: { buyerPubkey: string; sellerPubkey: string; arbitratorPubkey: string },
): boolean {
  const actor = message.actorPubkey.toLowerCase()
  if (actor === participants.buyerPubkey.toLowerCase()) return true
  if (actor === participants.sellerPubkey.toLowerCase()) return true
  if (actor === participants.arbitratorPubkey.toLowerCase()) return true
  return false
}

export function normalizeDisputeRecord(input: unknown): DisputeRecord | null {
  const rec = asRecord(input)
  if (!rec) return null
  if (typeof rec.disputeId !== 'string' || !rec.disputeId.startsWith('dsp_')) return null
  if (typeof rec.orderId !== 'string' || !rec.orderId) return null
  const hex = (v: unknown): string | null =>
    typeof v === 'string' && HEX64_RE.test(v.toLowerCase()) ? v.toLowerCase() : null
  const buyerPubkey = hex(rec.buyerPubkey)
  const sellerPubkey = hex(rec.sellerPubkey)
  const arbitratorPubkey = hex(rec.arbitratorPubkey)
  const openedBy = hex(rec.openedBy)
  if (!buyerPubkey || !sellerPubkey || !arbitratorPubkey || !openedBy) return null
  if (!isDisputeReason(rec.reason)) return null
  const status = rec.status === 'under_arbitration' || rec.status === 'resolved' ? rec.status : 'open'
  const decision = rec.decision === 'release' || rec.decision === 'refund' ? rec.decision : null
  const messages: DisputeMessageRecord[] = []
  if (Array.isArray(rec.messages)) {
    for (const raw of rec.messages.slice(0, 500)) {
      const m = asRecord(raw)
      if (!m) continue
      try {
        const normalized = normalizeDisputeMessage(m)
        messages.push({
          ...normalized,
          id: typeof m.id === 'string' ? m.id : `${normalized.at}`,
          ...(typeof m.eventId === 'string' ? { eventId: m.eventId } : {}),
          ...(typeof m.fromMe === 'boolean' ? { fromMe: m.fromMe } : {}),
          ...(typeof m.peerPubkey === 'string' ? { peerPubkey: m.peerPubkey } : {}),
          receivedAt: typeof m.receivedAt === 'number' ? m.receivedAt : normalized.at,
        })
      } catch {
        /* skip invalid stored message */
      }
    }
  }
  messages.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
  return {
    disputeId: rec.disputeId,
    orderId: rec.orderId,
    buyerPubkey,
    sellerPubkey,
    arbitratorPubkey,
    openedBy,
    reason: rec.reason,
    description: typeof rec.description === 'string' ? rec.description.slice(0, 2000) : '',
    status,
    decision,
    openedAt: typeof rec.openedAt === 'number' ? rec.openedAt : Date.now(),
    updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : Date.now(),
    messages,
  }
}

void CLIENT_TAG
void KINDS
void nowSec
