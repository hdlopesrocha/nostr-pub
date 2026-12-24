/**
 * Post-linked Bitcoin donation protocol (kind 30080).
 *
 * A donation request is a public signed Nostr record that only contains a
 * public Bitcoin payment address, post reference and requested amount. It
 * never claims that a payment happened: payment state is derived by the
 * donation service from verified Bitcoin chain data (txid + output script +
 * confirmations).
 */
import type { Event, EventTemplate } from 'nostr-tools'
import { CLIENT_TAG, KINDS, ProtocolError, cleanText, normalizeHashtag, nowSec, tagValues } from './protocol'
import { isValidBitcoinAddress, type EscrowNetwork } from './escrowBitcoin'
import { bytesToHex } from './crypto'

export const DONATION_MARKERS = {
  CONFIG: 'nostr-donation-config',
  DONATION: 'nostr-donation',
} as const

export type DonationStatus = 'pending' | 'detected' | 'confirming' | 'confirmed' | 'failed' | 'expired'

export interface DonationConfigPayload {
  v: 1
  type: 'donation-config'
  postEventId: string
  authorPubkey: string
  address: string
  network: EscrowNetwork
  updatedAt: number
}

export interface DonationPayload {
  v: 1
  type: 'donation'
  donationId: string
  postEventId: string
  postAuthorPubkey: string
  donorPubkey: string
  donorName: string
  amountSats: number
  address: string
  network: EscrowNetwork
  txid?: string
  createdAt: number
  expiresAt: number
}

export interface DonationEventRecord {
  eventId: string
  eventCreatedAt: number
  kind: 'config' | 'donation'
  config?: DonationConfigPayload
  donation?: DonationPayload
}

const HEX64_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{3,80}$/
const MAX_DONATION_SATS = 21_000_000 * 100_000_000

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function normalizeNetwork(v: unknown): EscrowNetwork {
  if (v !== 'mainnet' && v !== 'testnet') throw new ProtocolError('Donation network must be mainnet or testnet')
  return v
}

function normalizeTxid(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || !HEX64_RE.test(v.toLowerCase())) throw new ProtocolError('Invalid donation payment txid')
  return v.toLowerCase()
}

export function newDonationId(): string {
  const bytes = new Uint8Array(8)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return `don_${Date.now().toString(36)}_${bytesToHex(bytes)}`
}

export function normalizeDonationConfig(input: unknown): DonationConfigPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid donation config')
  if (rec.v !== 1 || rec.type !== 'donation-config') throw new ProtocolError('Not a v1 donation-config')
  const postEventId = typeof rec.postEventId === 'string' ? rec.postEventId.toLowerCase() : ''
  if (!HEX64_RE.test(postEventId)) throw new ProtocolError('Invalid donation post reference')
  const authorPubkey = typeof rec.authorPubkey === 'string' ? rec.authorPubkey.toLowerCase() : ''
  if (!HEX64_RE.test(authorPubkey)) throw new ProtocolError('Invalid donation config author')
  const network = normalizeNetwork(rec.network)
  const address = typeof rec.address === 'string' ? rec.address.trim() : ''
  if (!isValidBitcoinAddress(address, network)) throw new ProtocolError(`Invalid ${network} donation address`)
  return {
    v: 1,
    type: 'donation-config',
    postEventId,
    authorPubkey,
    address,
    network,
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? Math.floor(rec.updatedAt) : Date.now(),
  }
}

export function buildDonationConfigTemplate(
  input: Omit<DonationConfigPayload, 'v' | 'type'>,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const config = normalizeDonationConfig({ v: 1, type: 'donation-config', ...input })
  return {
    kind: KINDS.DONATION,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', `cfg_${config.postEventId}`],
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', DONATION_MARKERS.CONFIG],
      ['e', config.postEventId],
      ['p', config.authorPubkey],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(config),
  }
}

export function normalizeDonationPayload(input: unknown): DonationPayload {
  const rec = asRecord(input)
  if (!rec) throw new ProtocolError('Invalid donation payload')
  if (rec.v !== 1 || rec.type !== 'donation') throw new ProtocolError('Not a v1 donation payload')
  const donationId = typeof rec.donationId === 'string' && ID_RE.test(rec.donationId) ? rec.donationId : null
  if (!donationId) throw new ProtocolError('Invalid donation id')
  const postEventId = typeof rec.postEventId === 'string' ? rec.postEventId.toLowerCase() : ''
  if (!HEX64_RE.test(postEventId)) throw new ProtocolError('Invalid donation post reference')
  const postAuthorPubkey = typeof rec.postAuthorPubkey === 'string' ? rec.postAuthorPubkey.toLowerCase() : ''
  if (!HEX64_RE.test(postAuthorPubkey)) throw new ProtocolError('Invalid post author pubkey')
  const donorPubkey = typeof rec.donorPubkey === 'string' ? rec.donorPubkey.toLowerCase() : ''
  if (!HEX64_RE.test(donorPubkey)) throw new ProtocolError('Invalid donor pubkey')
  const amountSats = typeof rec.amountSats === 'number' && Number.isSafeInteger(rec.amountSats) ? rec.amountSats : 0
  if (amountSats < 1 || amountSats > MAX_DONATION_SATS) throw new ProtocolError('Donation amount must be a positive integer number of satoshis')
  const network = normalizeNetwork(rec.network)
  const address = typeof rec.address === 'string' ? rec.address.trim() : ''
  if (!isValidBitcoinAddress(address, network)) throw new ProtocolError(`Invalid ${network} donation address`)
  const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? Math.floor(rec.createdAt) : Date.now()
  const expiresAt =
    typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt) && rec.expiresAt > createdAt
      ? Math.floor(rec.expiresAt)
      : createdAt + 60 * 60 * 1000
  const txid = normalizeTxid(rec.txid)
  return {
    v: 1,
    type: 'donation',
    donationId,
    postEventId,
    postAuthorPubkey,
    donorPubkey,
    donorName: cleanText(rec.donorName, 60) || 'Bitcoin supporter',
    amountSats,
    address,
    network,
    ...(txid ? { txid } : {}),
    createdAt,
    expiresAt,
  }
}

export function buildDonationTemplate(
  input: Omit<DonationPayload, 'v' | 'type'>,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  const donation = normalizeDonationPayload({ v: 1, type: 'donation', ...input })
  return {
    kind: KINDS.DONATION,
    created_at: opts.createdAt ?? nowSec(),
    tags: [
      ['d', donation.donationId],
      ['t', normalizeHashtag(opts.hashtag)],
      ['t', DONATION_MARKERS.DONATION],
      ['e', donation.postEventId],
      ['p', donation.postAuthorPubkey],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(donation),
  }
}

export function parseDonationEvent(event: Event): DonationEventRecord | null {
  if (event.kind !== KINDS.DONATION) return null
  const markers = new Set(event.tags.filter((t) => t[0] === 't').map((t) => t[1]))
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (!d) return null
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    return null
  }
  const signer = event.pubkey.toLowerCase()
  if (markers.has(DONATION_MARKERS.CONFIG)) {
    try {
      const config = normalizeDonationConfig(raw)
      if (d !== `cfg_${config.postEventId}`) return null
      if (config.authorPubkey !== signer) return null
      const eTag = tagValues(event, 'e')[0]?.toLowerCase()
      if (eTag && eTag !== config.postEventId) return null
      return { eventId: event.id, eventCreatedAt: event.created_at * 1000, kind: 'config', config }
    } catch {
      return null
    }
  }
  if (markers.has(DONATION_MARKERS.DONATION)) {
    try {
      const donation = normalizeDonationPayload(raw)
      if (d !== donation.donationId) return null
      if (donation.donorPubkey !== signer) return null
      const eTag = tagValues(event, 'e')[0]?.toLowerCase()
      if (eTag && eTag !== donation.postEventId) return null
      return { eventId: event.id, eventCreatedAt: event.created_at * 1000, kind: 'donation', donation }
    } catch {
      return null
    }
  }
  return null
}

/** Format a donation amount in sats and BTC without floating point errors. */
export function formatDonationSats(sats: number): string {
  return `${Math.max(0, Math.round(sats)).toLocaleString('en-US')} sats`
}

export function formatDonationBtc(sats: number): string {
  const n = Math.max(0, Math.round(sats))
  const whole = Math.floor(n / 100_000_000)
  const frac = String(n % 100_000_000).padStart(8, '0').replace(/0+$/, '')
  return `${whole}${frac ? `.${frac}` : ''} BTC`
}
