/**
 * Marketplace community reports: subscribes to NIP-56 kind-1984 report events
 * and aggregates them per store/product. Report authors (not relay admins)
 * cannot delete someone else's signed events; instead clients hide reported
 * stores/products from feeds, catalog, detail views and API listings once:
 *   • the current identity reported the item (immediate local hide),
 *   • at least `reportThreshold` unique identities reported it, or
 *   • the store is stale (`staleDays`) and has a `seller_inactive` report.
 */
import { ref, watch } from 'vue'
import type { Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag } from './protocol'
import {
  buildMarketReportTemplate,
  isReportCategory,
  isStaleStore,
  parseMarketReportEvent,
  reportsHideTarget,
  uniqueReporters,
  type MarketReportRecord,
  type ReportCategory,
} from './reportProtocol'
import type { StoreProduct } from './storeProtocol'
import type { StoreSummary } from './storeService'
import { platformModerationService } from './platformModerationService'
import { platformProductTargetId } from './platformModerationProtocol'
import { TIMINGS } from './timings'
import { describeError } from './ui'

export class ReportService {
  readonly reports = ref<MarketReportRecord[]>([])
  readonly loading = ref(true)

  private readonly nostr: NostrService
  private reportMap = new Map<string, MarketReportRecord>()
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private started = false
  private hashtag = ''

  constructor(nostr: NostrService) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.hashtag = this.nostr.hashtag.value
    this.resubscribe()
    this.stopWatch = watch(
      () => `${this.nostr.hashtag.value}|${this.nostr.relays.value.join(',')}`,
      () => {
        this.hashtag = this.nostr.hashtag.value
        this.resubscribe()
      },
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopWatch?.()
  }

  refresh(): void {
    this.resubscribe()
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.reportMap.clear()
    this.reports.value = []
    this.loading.value = true
    if (!this.started) return
    const hashtag = this.hashtag
    this.nostr.log('info', 'reports', `Subscribing to community reports on #${hashtag}`)
    this.unsub = this.nostr.subscribe(
      [{ kinds: [KINDS.REPORT], '#t': [hashtag] }],
      {
        onevent: (event) => this.onEvent(event),
        oneose: () => {
          this.loading.value = false
        },
        onclose: (reasons) => {
          this.loading.value = false
          if (reasons.length) this.nostr.log('warn', 'reports', `Report feed closed on ${reasons.length} relay(s)`)
        },
      },
    )
  }

  private onEvent(event: Event): void {
    if (event.kind !== KINDS.REPORT) return
    if (!hasHashtag(event, this.hashtag)) return
    try {
      const record = parseMarketReportEvent(event)
      this.indexReport(record)
    } catch (err) {
      this.nostr.log('warn', 'reports', `Ignored malformed report event: ${describeError(err)}`)
    }
  }

  private indexReport(record: MarketReportRecord): void {
    if (this.reportMap.has(record.id)) return
    this.reportMap.set(record.id, record)
    this.reports.value = [...this.reportMap.values()].sort(
      (a, b) => a.ts - b.ts || a.id.localeCompare(b.id),
    )
  }

  /** Publish a signed NIP-56 report for a store or one of its products. */
  async submitReport(
    store: StoreSummary,
    product: StoreProduct | null,
    category: ReportCategory,
    note = '',
  ): Promise<MarketReportRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    if (!isReportCategory(category)) throw new Error('Choose a report category')
    if (store.pubkey === me) throw new Error('You cannot report your own store')
    const hashtag = this.hashtag || normalizeHashtag(this.nostr.hashtag.value)
    const template = buildMarketReportTemplate(
      {
        storePubkey: store.pubkey,
        storeId: store.storeId,
        storeEventId: store.eventId,
        productId: product?.id ?? null,
        category,
        note,
      },
      { hashtag },
    )
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(
      event,
      `report ${category}${product ? ` · ${product.name.slice(0, 20)}` : ` · ${store.name.slice(0, 20)}`}`,
    )
    if (ok === 0) throw new Error('No relay accepted the report — check Settings → Relays')
    const record = parseMarketReportEvent(event)
    this.indexReport(record)
    return record
  }

  reportsForStore(storeAddressValue: string): MarketReportRecord[] {
    return this.reports.value.filter(
      (report) => report.storeAddress === storeAddressValue && report.productId === null,
    )
  }

  reportsForProduct(storeAddressValue: string, productId: string): MarketReportRecord[] {
    return this.reports.value.filter(
      (report) => report.storeAddress === storeAddressValue && report.productId === productId,
    )
  }

  reportCount(storeAddressValue: string, productId: string | null = null): number {
    const list = productId
      ? this.reportsForProduct(storeAddressValue, productId)
      : this.reportsForStore(storeAddressValue)
    return uniqueReporters(list).size
  }

  isStoreStale(store: StoreSummary): boolean {
    return isStaleStore(store.updatedAt || store.event.created_at * 1000, TIMINGS.reportStaleDays)
  }

  private hideRule(reports: MarketReportRecord[], stale: boolean): boolean {
    return reportsHideTarget(reports, this.nostr.pubkey.value, TIMINGS.reportThreshold, stale)
  }

  isStoreHidden(store: StoreSummary): boolean {
    if (platformModerationService.isContentHidden('store', store.address)) return true
    if (platformModerationService.isProfileContentHidden(store.pubkey)) return true
    // Store publishing ban hides a restricted store from other users; the owner still sees the
    // store with an explicit restriction explanation banner instead of a silent disappearance.
    if (platformModerationService.storeBanFor(store.address, store.pubkey) && !store.isMine) return true
    const reports = this.reportsForStore(store.address)
    if (!reports.length) return false
    return this.hideRule(reports, this.isStoreStale(store))
  }

  isProductHidden(store: StoreSummary, productId: string): boolean {
    if (this.isStoreHidden(store)) return true
    if (platformModerationService.isContentHidden('product', platformProductTargetId(store.address, productId))) return true
    const reports = this.reportsForProduct(store.address, productId)
    if (!reports.length) return false
    return this.hideRule(reports, this.isStoreStale(store))
  }

  /** Alias used by feeds/catalogs to check if a product must be omitted. */
  isProductBlocked(store: StoreSummary, productId: string): boolean {
    return this.isProductHidden(store, productId)
  }
}

export const reportService = new ReportService(defaultNostr)
