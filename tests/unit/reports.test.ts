import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import {
  REPORT_CATEGORIES,
  REPORT_MARKERS,
  buildMarketReportTemplate,
  isReportCategory,
  isStaleStore,
  parseMarketReportEvent,
  reportsHideTarget,
  uniqueReporters,
  type MarketReportRecord,
} from '../../src/lib/reportProtocol'
import { storeAddress } from '../../src/lib/storeProtocol'
import { ProtocolError } from '../../src/lib/protocol'

const sellerSk = generateSecretKey()
const sellerPk = getPublicKey(sellerSk)
const reporterASk = generateSecretKey()
const reporterAPk = getPublicKey(reporterASk)
const reporterBSk = generateSecretKey()
const reporterBPk = getPublicKey(reporterBSk)
const storeEventId = 'ab'.repeat(32)
const storeId = `store-${sellerPk.slice(0, 16)}`
const address = storeAddress(sellerPk, storeId)

describe('marketplace report protocol (kind 1984)', () => {
  it('builds and parses store-level NIP-56 reports with category and marker tags', () => {
    const template = buildMarketReportTemplate(
      {
        storePubkey: sellerPk,
        storeId,
        storeEventId,
        category: 'spam',
        note: '  duplicate   spam store \u0000 ',
      },
      { hashtag: '#Nostr-WebRTC', createdAt: 1_766_000_000 },
    )
    expect(template.kind).toBe(1984)
    expect(template.created_at).toBe(1_766_000_000)
    expect(template.tags).toContainEqual(['t', 'nostr-webrtc'])
    expect(template.tags).toContainEqual(['t', REPORT_MARKERS.REPORT])
    expect(template.tags).toContainEqual(['p', sellerPk])
    expect(template.tags).toContainEqual(['e', storeEventId])
    expect(template.tags).toContainEqual(['a', address])
    expect(template.tags).toContainEqual(['report', 'spam'])
    expect(template.tags).toContainEqual(['category', 'spam'])
    expect(template.tags.some((t) => t[0] === 'product')).toBe(false)
    expect(template.content).toBe('duplicate   spam store')

    const event = finalizeEvent(template, reporterASk)
    const parsed = parseMarketReportEvent(event)
    expect(parsed).toMatchObject({
      id: event.id,
      reporterPubkey: reporterAPk,
      category: 'spam',
      note: 'duplicate   spam store',
      storePubkey: sellerPk,
      storeId,
      storeAddress: address,
      storeEventId,
      productId: null,
      ts: 1_766_000_000_000,
    })
  })

  it('builds and parses product-level reports for unavailable/inactive categories', () => {
    const template = buildMarketReportTemplate(
      {
        storePubkey: sellerPk,
        storeId,
        storeEventId,
        productId: 'prd-old',
        category: 'unavailable',
        note: 'sold out for weeks',
      },
      { hashtag: 'nostr-webrtc', createdAt: 1_766_000_100 },
    )
    expect(template.tags).toContainEqual(['report', 'other'])
    expect(template.tags).toContainEqual(['category', 'unavailable'])
    expect(template.tags).toContainEqual(['product', 'prd-old'])
    const event = finalizeEvent(template, reporterBSk)
    const parsed = parseMarketReportEvent(event)
    expect(parsed).toMatchObject({
      reporterPubkey: reporterBPk,
      category: 'unavailable',
      productId: 'prd-old',
      storeAddress: address,
    })
    for (const category of REPORT_CATEGORIES) {
      expect(isReportCategory(category)).toBe(true)
      const built = buildMarketReportTemplate(
        { storePubkey: sellerPk, storeId, storeEventId, category },
        { hashtag: 'x', createdAt: 1 },
      )
      expect(built.tags).toContainEqual(['category', category])
      expect(built.tags).toContainEqual(['report', category === 'spam' ? 'spam' : 'other'])
    }
    expect(isReportCategory('nudity')).toBe(false)
  })

  it('rejects malformed report events, wrong addresses, kinds and categories', () => {
    const base = buildMarketReportTemplate(
      { storePubkey: sellerPk, storeId, storeEventId, category: 'other', note: 'x' },
      { hashtag: 'nostr-webrtc', createdAt: 1 },
    )
    const event = finalizeEvent(base, reporterASk)
    expect(parseMarketReportEvent(event).category).toBe('other')
    expect(() => parseMarketReportEvent({ ...event, kind: 1 })).toThrow('Not a report event')
    expect(() =>
      parseMarketReportEvent({
        ...event,
        tags: event.tags.filter((t) => !(t[0] === 't' && t[1] === REPORT_MARKERS.REPORT)),
      }),
    ).toThrow('marked as a Nostr Hall report')
    expect(() =>
      parseMarketReportEvent({
        ...event,
        tags: event.tags.map((t) => (t[0] === 'a' ? ['a', `30070:${reporterAPk}:${storeId}`] : t)),
      }),
    ).toThrow('invalid store address')
    expect(() =>
      parseMarketReportEvent({
        ...event,
        tags: event.tags.map((t) => (t[0] === 'category' ? ['category', 'bogus'] : t)),
      }),
    ).toThrow('invalid category')
    expect(() =>
      parseMarketReportEvent({
        ...event,
        tags: [...event.tags, ['product', 'bad id!']],
      }),
    ).toThrow('invalid product id')

    const badInputs = [
      { storePubkey: 'bad', storeId, storeEventId, category: 'spam' as const },
      { storePubkey: sellerPk, storeId: 'bad id', storeEventId, category: 'spam' as const },
      { storePubkey: sellerPk, storeId, storeEventId: 'nope', category: 'spam' as const },
      { storePubkey: sellerPk, storeId, storeEventId, productId: 'bad id', category: 'spam' as const },
      { storePubkey: sellerPk, storeId, storeEventId, category: 'bogus' as unknown as 'spam' },
    ]
    for (const input of badInputs) {
      expect(() => buildMarketReportTemplate(input, { hashtag: 'x' })).toThrow(ProtocolError)
    }
  })
})

describe('report moderation rules', () => {
  const report = (reporterPubkey: string, category: MarketReportRecord['category']): MarketReportRecord => ({
    id: `${reporterPubkey}-${category}`,
    reporterPubkey,
    category,
    note: '',
    storePubkey: sellerPk,
    storeId,
    storeAddress: address,
    storeEventId,
    productId: null,
    ts: 1,
  })

  it('counts unique reporters and applies own-report / threshold rules', () => {
    const a = report(reporterAPk, 'spam')
    const b = report(reporterBPk, 'spam')
    expect(uniqueReporters([a, { ...a, id: 'dup' }]).size).toBe(1)
    // Own report hides immediately for that reporter, even before threshold.
    expect(reportsHideTarget([a], reporterAPk, 2, false)).toBe(true)
    expect(reportsHideTarget([a], reporterBPk, 2, false)).toBe(false)
    // Duplicate reports from one reporter do not reach the threshold for others.
    expect(reportsHideTarget([a, { ...a, id: 'dup' }], 'someone-else', 2, false)).toBe(false)
    // Two distinct reporters hide for everyone.
    expect(reportsHideTarget([a, b], 'someone-else', 2, false)).toBe(true)
    // Threshold 1 hides with a single report for everyone.
    expect(reportsHideTarget([a], 'someone-else', 1, false)).toBe(true)
    expect(reportsHideTarget([], reporterAPk, 1, true)).toBe(false)
  })

  it('hides a stale store with a single seller_inactive report', () => {
    const inactiveA = report(reporterAPk, 'seller_inactive')
    const spamA = report(reporterAPk, 'spam')
    expect(reportsHideTarget([inactiveA], 'someone-else', 2, false)).toBe(false)
    expect(reportsHideTarget([inactiveA], 'someone-else', 2, true)).toBe(true)
    expect(reportsHideTarget([spamA], 'someone-else', 2, true)).toBe(false)
    expect(reportsHideTarget([inactiveA, report(reporterBPk, 'unavailable')], 'observer', 2, true)).toBe(true)
  })

  it('detects stale stores from their last update timestamp', () => {
    const now = 1_800_000_000_000
    expect(isStaleStore(now, 30, now)).toBe(false)
    expect(isStaleStore(now - 29 * 86_400_000, 30, now)).toBe(false)
    expect(isStaleStore(now - 30 * 86_400_000, 30, now)).toBe(true)
    expect(isStaleStore(now, 0, now)).toBe(true)
    expect(isStaleStore(now, -1, now)).toBe(false)
  })
})
