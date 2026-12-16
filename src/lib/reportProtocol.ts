/**
 * Marketplace reporting & moderation protocol (NIP-56 kind 1984).
 *
 * A report targets a store (address 30070:<seller>:<storeId>) or one product
 * inside that store (`product` tag). Reports are signed by the reporter's
 * identity, tagged with the app hashtag and include standard NIP-56 `p`/`e`/
 * `report` tags plus Nostr Hall's `category` tag:
 *
 *   1984 report
 *     ["t", hashtag], ["t", "nostr-hall-report"]
 *     ["p", sellerPubkey], ["e", storeEventId],
 *     ["a", "30070:<sellerPubkey>:<storeId>"]
 *     ["report", "spam" | "other"]          // NIP-56 standard type
 *     ["category", "spam" | "unavailable" | "seller_inactive" | "other"]
 *     ["product", productId]                // only for product-level reports
 *
 * Reports cannot delete events signed by another identity on relays (NIP-09
 * deletions are author-only); clients aggregate reports and hide reported
 * stores/products from feeds, catalogs and detail views.
 */
import type { Event, EventTemplate } from 'nostr-tools'
import { CLIENT_TAG, KINDS, ProtocolError, firstTag, hasTag, normalizeHashtag, nowSec } from './protocol'
import { isStoreId, parseAddress, storeAddress } from './storeProtocol'

export const REPORT_MARKERS = {
  REPORT: 'nostr-hall-report',
} as const

export const REPORT_CATEGORIES = ['spam', 'unavailable', 'seller_inactive', 'other'] as const
export type ReportCategory = (typeof REPORT_CATEGORIES)[number]

export const REPORT_CATEGORY_LABELS: Record<ReportCategory, string> = {
  spam: 'Spam / scam',
  unavailable: 'No longer available',
  seller_inactive: 'Seller inactive / never updated',
  other: 'Other issue',
}

export const REPORT_CATEGORY_HINTS: Record<ReportCategory, string> = {
  spam: 'Duplicate, fraudulent, misleading or promotional spam listing.',
  unavailable: 'The product is out of stock, removed or can no longer be bought.',
  seller_inactive: 'The seller never updates the store or does not respond to buyers.',
  other: 'Any other problem with this store or product.',
}

const HEX64_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{3,64}$/

export function isReportCategory(value: unknown): value is ReportCategory {
  return typeof value === 'string' && (REPORT_CATEGORIES as readonly string[]).includes(value)
}

function cleanNote(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 500)
}

export interface MarketReportRecord {
  id: string
  reporterPubkey: string
  /** Report category. */
  category: ReportCategory
  note: string
  storePubkey: string
  storeId: string
  storeAddress: string
  storeEventId: string
  /** Product id for product-level reports, null for store-level reports. */
  productId: string | null
  /** Report author event timestamp (ms). */
  ts: number
}

export interface BuildReportInput {
  storePubkey: string
  storeId: string
  storeEventId: string
  productId?: string | null
  category: ReportCategory
  note?: string
}

export function buildMarketReportTemplate(
  input: BuildReportInput,
  opts: { hashtag: string; createdAt?: number },
): EventTemplate {
  if (!HEX64_RE.test(input.storePubkey)) throw new ProtocolError('Report target store pubkey is invalid')
  if (!isStoreId(input.storeId)) throw new ProtocolError('Report target store id is invalid')
  if (!HEX64_RE.test(input.storeEventId)) throw new ProtocolError('Report target store event id is invalid')
  if (!isReportCategory(input.category)) throw new ProtocolError('Invalid report category')
  const productId = typeof input.productId === 'string' && input.productId.trim() ? input.productId.trim() : null
  if (productId && !ID_RE.test(productId)) throw new ProtocolError('Report product id is invalid')
  const standardType = input.category === 'spam' ? 'spam' : 'other'
  const tags: string[][] = [
    ['t', normalizeHashtag(opts.hashtag)],
    ['t', REPORT_MARKERS.REPORT],
    ['p', input.storePubkey],
    ['e', input.storeEventId],
    ['a', storeAddress(input.storePubkey, input.storeId)],
    ['report', standardType],
    ['category', input.category],
  ]
  if (productId) tags.push(['product', productId])
  tags.push(['client', CLIENT_TAG])
  return {
    kind: KINDS.REPORT,
    created_at: opts.createdAt ?? nowSec(),
    tags,
    content: cleanNote(input.note),
  }
}

export function parseMarketReportEvent(event: Event): MarketReportRecord {
  if (event.kind !== KINDS.REPORT) throw new ProtocolError('Not a report event')
  if (!hasTag(event, 't', REPORT_MARKERS.REPORT)) throw new ProtocolError('Event is not marked as a Nostr Hall report')
  const reporterPubkey = event.pubkey
  if (!HEX64_RE.test(reporterPubkey)) throw new ProtocolError('Report author pubkey is invalid')
  const storePubkey = firstTag(event, 'p')
  if (!storePubkey || !HEX64_RE.test(storePubkey)) throw new ProtocolError('Report is missing a valid target store pubkey')
  const storeEventId = firstTag(event, 'e')
  if (!storeEventId || !HEX64_RE.test(storeEventId)) throw new ProtocolError('Report is missing a valid target store event id')
  const address = firstTag(event, 'a')
  const parsed = address ? parseAddress(address) : null
  if (!parsed || parsed.kind !== KINDS.STORE || parsed.pubkey !== storePubkey || !isStoreId(parsed.d)) {
    throw new ProtocolError('Report has an invalid store address')
  }
  const category = firstTag(event, 'category')
  if (!isReportCategory(category)) throw new ProtocolError('Report has an invalid category')
  const productRaw = firstTag(event, 'product')
  if (productRaw && !ID_RE.test(productRaw)) throw new ProtocolError('Report has an invalid product id')
  return {
    id: event.id,
    reporterPubkey,
    category,
    note: cleanNote(event.content),
    storePubkey,
    storeId: parsed.d,
    storeAddress: address as string,
    storeEventId,
    productId: productRaw ?? null,
    ts: event.created_at * 1000,
  }
}

/** Count independent reporters (duplicate reports from the same identity count once). */
export function uniqueReporters(reports: Pick<MarketReportRecord, 'reporterPubkey'>[]): Set<string> {
  return new Set(reports.map((report) => report.reporterPubkey))
}

/**
 * Decide whether reports hide a store/product.
 *  - own report removes the item for the reporting identity immediately;
 *  - at least `threshold` independent reporters hide it for everyone;
 *  - a stale listing with at least one `seller_inactive` report hides with a single report.
 */
export function reportsHideTarget(
  reports: Pick<MarketReportRecord, 'reporterPubkey' | 'category'>[],
  me: string,
  threshold: number,
  stale: boolean,
): boolean {
  if (!reports.length) return false
  const reporters = uniqueReporters(reports)
  if (me && reporters.has(me)) return true
  if (reporters.size >= Math.max(1, Math.floor(threshold))) return true
  if (stale && reports.some((report) => report.category === 'seller_inactive')) return true
  return false
}

/** A store is stale when it has not been updated for `staleDays` days (0 = immediately stale for tests/demos). */
export function isStaleStore(updatedAt: number, staleDays: number, now = Date.now()): boolean {
  if (!Number.isFinite(staleDays) || staleDays < 0) return false
  const maxAgeMs = staleDays * 24 * 60 * 60 * 1000
  return now - updatedAt >= maxAgeMs
}
