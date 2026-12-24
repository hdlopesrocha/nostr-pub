/**
 * Decentralised arbitrator discovery, identity verification and reputation.
 *
 * Arbitrators publish self-signed profiles (kind 30075, parameterized
 * replaceable, d = arbitrator pubkey) containing their Bitcoin fee key/address,
 * fee schedule and supported networks. Users verify the profile signature and
 * choose an arbitrator; the marketplace operator is never assumed to be one.
 * Reviews are signed kind-30076 events (one per reviewer/order).
 */
import type { Event, EventTemplate } from 'nostr-tools'
import { CLIENT_TAG, KINDS, ProtocolError, cleanText, normalizeHashtag, nowSec, tagValues } from './protocol'
import { isEscrowNetwork, isValidBitcoinAddress, isValidBitcoinPubkey, type EscrowNetwork } from './escrowBitcoin'

export const ARBITRATOR_MARKERS = {
  PROFILE: 'nostr-arbitrator-profile',
  REVIEW: 'nostr-arbitrator-review',
} as const

export interface ArbitratorFeePolicy {
  /** 'flat' = fixed sats; 'percent' = basis points of escrow amount with optional bounds. */
  type: 'flat' | 'percent'
  flatFeeSats?: number
  percentBps?: number
  minFeeSats?: number
  maxFeeSats?: number
}

export interface ArbitratorProfile {
  v: 1
  type: 'arbitrator-profile'
  pubkey: string
  name: string
  description: string
  bitcoinPubkey: string
  payoutAddress: string
  networks: EscrowNetwork[]
  feePolicy: ArbitratorFeePolicy
  languages: string[]
  contact?: string
  updatedAt: number
}

export interface ArbitratorReview {
  v: 1
  type: 'arbitrator-review'
  arbitratorPubkey: string
  orderId: string
  reviewerPubkey: string
  rating: number
  outcome?: 'release' | 'refund' | 'settled'
  comment?: string
  createdAt: number
}

const HEX64_RE = /^[0-9a-f]{64}$/

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function cleanLine(v: unknown, max: number): string {
  return typeof v === 'string' ? cleanText(v, max) : ''
}

function requireHex64(v: unknown, label: string): string {
  if (typeof v !== 'string' || !HEX64_RE.test(v.toLowerCase())) throw new ProtocolError(`Invalid ${label}`)
  return v.toLowerCase()
}

function nonNegInt(v: unknown, label: string, max = 21_000_000): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v) || v < 0 || v > max) {
    throw new ProtocolError(`Invalid ${label}`)
  }
  return v
}

export function normalizeArbitratorFeePolicy(input: unknown): ArbitratorFeePolicy {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid arbitrator fee policy')
  if (rec.type === 'flat') {
    const flatFeeSats = nonNegInt(rec.flatFeeSats ?? 0, 'flat arbitrator fee')
    return { type: 'flat', flatFeeSats }
  }
  if (rec.type === 'percent') {
    const percentBps = nonNegInt(rec.percentBps ?? 0, 'arbitrator percent fee', 10_000)
    const policy: ArbitratorFeePolicy = { type: 'percent', percentBps }
    if (rec.minFeeSats !== undefined) policy.minFeeSats = nonNegInt(rec.minFeeSats, 'minimum fee')
    if (rec.maxFeeSats !== undefined) policy.maxFeeSats = nonNegInt(rec.maxFeeSats, 'maximum fee')
    if (policy.minFeeSats !== undefined && policy.maxFeeSats !== undefined && policy.minFeeSats > policy.maxFeeSats) {
      throw new ProtocolError('Arbitrator fee bounds are inverted')
    }
    return policy
  }
  throw new ProtocolError('Unsupported arbitrator fee policy type')
}

/** Integer-safe arbitrator fee calculation (sats). Uses BigInt to avoid float errors. */
export function arbitratorFeeSatsFor(policy: ArbitratorFeePolicy, escrowAmountSats: number): number {
  if (!Number.isSafeInteger(escrowAmountSats) || escrowAmountSats <= 0) throw new Error('Invalid escrow amount')
  if (policy.type === 'flat') {
    const fee = policy.flatFeeSats ?? 0
    if (fee >= escrowAmountSats) throw new Error('Arbitrator fee must be smaller than escrow amount')
    return fee
  }
  const bps = policy.percentBps ?? 0
  const raw = Number((BigInt(escrowAmountSats) * BigInt(bps)) / 10_000n)
  const min = policy.minFeeSats ?? 0
  const max = policy.maxFeeSats ?? Number.MAX_SAFE_INTEGER
  const fee = Math.min(max, Math.max(min, raw))
  if (fee >= escrowAmountSats) throw new Error('Arbitrator fee must be smaller than escrow amount')
  return fee
}

export function normalizeArbitratorProfile(input: unknown): ArbitratorProfile {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid arbitrator profile')
  if (rec.v !== 1 || rec.type !== 'arbitrator-profile') throw new ProtocolError('Not a v1 arbitrator-profile')
  const pubkey = requireHex64(rec.pubkey, 'arbitrator pubkey')
  const name = cleanLine(rec.name, 80)
  if (!name) throw new ProtocolError('Arbitrator profile needs a name')
  const bitcoinPubkey = typeof rec.bitcoinPubkey === 'string' ? rec.bitcoinPubkey.toLowerCase() : ''
  if (!isValidBitcoinPubkey(bitcoinPubkey)) throw new ProtocolError('Invalid arbitrator Bitcoin public key')
  const payoutAddress = typeof rec.payoutAddress === 'string' ? rec.payoutAddress.trim() : ''
  if (!payoutAddress) throw new ProtocolError('Arbitrator profile needs a payout address')
  const networksRaw = Array.isArray(rec.networks) ? rec.networks : []
  const networks = [...new Set(networksRaw.filter((n): n is EscrowNetwork => isEscrowNetwork(n)))]
  if (!networks.length) throw new ProtocolError('Arbitrator must support mainnet or testnet')
  for (const network of networks) {
    if (!isValidBitcoinAddress(payoutAddress, network)) {
      throw new ProtocolError(`Arbitrator payout address is invalid for ${network}`)
    }
  }
  return {
    v: 1,
    type: 'arbitrator-profile',
    pubkey,
    name,
    description: cleanLine(rec.description, 600),
    bitcoinPubkey,
    payoutAddress,
    networks,
    feePolicy: normalizeArbitratorFeePolicy(rec.feePolicy),
    languages: Array.isArray(rec.languages)
      ? rec.languages
          .map((lang) => cleanLine(lang, 12))
          .filter((lang) => /^[a-zA-Z]{2,3}([_-][a-zA-Z0-9]{2,8})?$/.test(lang))
          .slice(0, 12)
      : [],
    ...(cleanLine(rec.contact, 160) ? { contact: cleanLine(rec.contact, 160) } : {}),
    updatedAt:
      typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
        ? Math.floor(rec.updatedAt)
        : Date.now(),
  }
}

export function buildArbitratorProfileTemplate(
  profile: ArbitratorProfile,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const normalized = normalizeArbitratorProfile(profile)
  const hashtag = normalizeHashtag(opts.hashtag)
  return {
    kind: KINDS.ARBITRATOR,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', normalized.pubkey],
      ['t', hashtag],
      ['t', ARBITRATOR_MARKERS.PROFILE],
      ['name', normalized.name],
      ['p', normalized.pubkey],
      ...normalized.networks.map((network) => ['network', network] as string[]),
      ['fee', normalized.feePolicy.type],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(normalized),
  }
}

export function parseArbitratorProfileEvent(event: Event): ArbitratorProfile {
  if (event.kind !== KINDS.ARBITRATOR) throw new ProtocolError('Not an arbitrator profile event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === ARBITRATOR_MARKERS.PROFILE)) {
    throw new ProtocolError('Event is not marked as an arbitrator profile')
  }
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (!d || !HEX64_RE.test(d.toLowerCase())) throw new ProtocolError('Arbitrator profile has invalid d tag')
  const signer = event.pubkey.toLowerCase()
  if (d.toLowerCase() !== signer) throw new ProtocolError('Arbitrator profile d tag must equal its signer pubkey')
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    throw new ProtocolError('Malformed arbitrator profile JSON')
  }
  const profile = normalizeArbitratorProfile(raw)
  if (profile.pubkey !== signer) throw new ProtocolError('Arbitrator profile pubkey does not match its signer')
  const names = tagValues(event, 'p').map((p) => p.toLowerCase())
  if (!names.includes(signer)) throw new ProtocolError('Arbitrator profile must p-tag its signer')
  return profile
}

export function normalizeArbitratorReview(input: unknown): ArbitratorReview {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid arbitrator review')
  if (rec.v !== 1 || rec.type !== 'arbitrator-review') throw new ProtocolError('Not a v1 arbitrator-review')
  const arbitratorPubkey = requireHex64(rec.arbitratorPubkey, 'arbitrator pubkey')
  const reviewerPubkey = requireHex64(rec.reviewerPubkey, 'reviewer pubkey')
  if (arbitratorPubkey === reviewerPubkey) throw new ProtocolError('Arbitrator cannot review themselves')
  const orderId = typeof rec.orderId === 'string' ? rec.orderId.trim() : ''
  if (!/^ord_[A-Za-z0-9_-]{6,64}$/.test(orderId)) throw new ProtocolError('Invalid review order id')
  if (typeof rec.rating !== 'number' || !Number.isInteger(rec.rating) || rec.rating < 1 || rec.rating > 5) {
    throw new ProtocolError('Review rating must be 1-5')
  }
  const outcome = rec.outcome === 'release' || rec.outcome === 'refund' || rec.outcome === 'settled' ? rec.outcome : undefined
  return {
    v: 1,
    type: 'arbitrator-review',
    arbitratorPubkey,
    orderId,
    reviewerPubkey,
    rating: rec.rating,
    ...(outcome ? { outcome } : {}),
    ...(cleanLine(rec.comment, 400) ? { comment: cleanLine(rec.comment, 400) } : {}),
    createdAt:
      typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) && rec.createdAt > 0
        ? Math.floor(rec.createdAt)
        : Date.now(),
  }
}

export function buildArbitratorReviewTemplate(
  review: ArbitratorReview,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const normalized = normalizeArbitratorReview(review)
  const hashtag = normalizeHashtag(opts.hashtag)
  return {
    kind: KINDS.ARBITRATOR_REVIEW,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['t', hashtag],
      ['t', ARBITRATOR_MARKERS.REVIEW],
      ['p', normalized.arbitratorPubkey],
      ['order', normalized.orderId],
      ['rating', String(normalized.rating)],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(normalized),
  }
}

export function parseArbitratorReviewEvent(event: Event): ArbitratorReview {
  if (event.kind !== KINDS.ARBITRATOR_REVIEW) throw new ProtocolError('Not an arbitrator review event')
  if (!event.tags.some((t) => t[0] === 't' && t[1] === ARBITRATOR_MARKERS.REVIEW)) {
    throw new ProtocolError('Event is not marked as an arbitrator review')
  }
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    throw new ProtocolError('Malformed arbitrator review JSON')
  }
  const review = normalizeArbitratorReview(raw)
  if (review.reviewerPubkey !== event.pubkey.toLowerCase()) {
    throw new ProtocolError('Review reviewerPubkey does not match event signer')
  }
  const pTags = tagValues(event, 'p').map((p) => p.toLowerCase())
  if (!pTags.includes(review.arbitratorPubkey)) throw new ProtocolError('Review does not p-tag its arbitrator')
  return review
}

export interface ArbitratorReputation {
  arbitratorPubkey: string
  reviewCount: number
  averageRating: number | null
  outcomes: { release: number; refund: number; settled: number }
}

export function aggregateArbitratorReputation(reviews: ArbitratorReview[]): ArbitratorReputation[] {
  const map = new Map<string, { sum: number; count: number; release: number; refund: number; settled: number }>()
  const seen = new Set<string>()
  for (const review of reviews) {
    const key = `${review.arbitratorPubkey}:${review.reviewerPubkey}:${review.orderId}`
    if (seen.has(key)) continue
    seen.add(key)
    let entry = map.get(review.arbitratorPubkey)
    if (!entry) {
      entry = { sum: 0, count: 0, release: 0, refund: 0, settled: 0 }
      map.set(review.arbitratorPubkey, entry)
    }
    entry.sum += review.rating
    entry.count++
    if (review.outcome) entry[review.outcome]++
  }
  return [...map.entries()].map(([arbitratorPubkey, entry]) => ({
    arbitratorPubkey,
    reviewCount: entry.count,
    averageRating: entry.count ? Math.round((entry.sum / entry.count) * 100) / 100 : null,
    outcomes: { release: entry.release, refund: entry.refund, settled: entry.settled },
  }))
}
