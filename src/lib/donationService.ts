/**
 * Post donation service: Nostr donation requests (kind 30080) + Bitcoin chain
 * verification. Pending/failed/expired donations are never included in
 * confirmed totals; only a tx whose output script pays the requested address
 * and amount and is confirmed on-chain is counted.
 */
import { reactive, ref, watch } from 'vue'
import type { Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag, nowSec, verifySignedEvent } from './protocol'
import { describeError } from './ui'
import { createDefaultChainClient } from './bitcoinProvider'
import type { EscrowNetwork } from './escrowBitcoin'
import { socialService, type SocialService } from './socialService'
import {
  DONATION_MARKERS,
  buildDonationConfigTemplate,
  buildDonationTemplate,
  newDonationId,
  parseDonationEvent,
  normalizeDonationPayload,
  type DonationConfigPayload,
  type DonationPayload,
  type DonationStatus,
} from './donationProtocol'

export interface DonationRecord {
  payload: DonationPayload
  eventId: string
  eventCreatedAt: number
  status: DonationStatus
  confirmations: number
  totalPaidSats: number | null
  verifiedAt: number | null
  confirmedAt: number | null
  lastCheckedAt: number | null
  error: string | null
  explorerTxUrl: string | null
}

export interface DonationSummary {
  postEventId: string
  totalSats: number
  count: number
  pendingCount: number
  recent: DonationRecord[]
}

export interface DonationChainVerifier {
  verifyPayment(opts: {
    txid: string
    address: string
    network: EscrowNetwork
    minAmountSats: number
    requiredConfirmations?: number
  }): Promise<{
    tx: { status: { confirmed: boolean; confirmations: number } }
    totalPaidSats: number
    meetsAmount: boolean
    meetsConfirmations: boolean
    confirmations: number
  }>
  explorerTxUrl(txid: string, network: EscrowNetwork): string
}

const STORE_VERIFY_INTERVAL_MS = 20_000

export class DonationService {
  readonly donations = ref<DonationRecord[]>([])
  readonly configs = reactive<Record<string, DonationConfigPayload>>({})
  readonly loading = ref(true)
  readonly lastError = ref('')

  private readonly nostr: NostrService
  private readonly social: Pick<SocialService, 'getPost'>
  private verifier: DonationChainVerifier
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private started = false
  private hashtag = ''
  private configMeta = new Map<string, { eventId: string; eventCreatedAt: number }>()
  private donationMeta = new Map<string, { eventId: string; eventCreatedAt: number }>()
  private recordMap = new Map<string, DonationRecord>()
  private seenEvents = new Set<string>()
  private verifying = new Map<string, Promise<DonationRecord | null>>()

  constructor(
    nostr: NostrService = defaultNostr,
    verifier?: DonationChainVerifier,
    social: Pick<SocialService, 'getPost'> = socialService,
  ) {
    this.nostr = nostr
    this.social = social
    this.verifier = verifier ?? createDefaultChainClient()
  }

  setVerifier(verifier: DonationChainVerifier): void {
    this.verifier = verifier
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
    if (typeof window !== 'undefined') {
      this.timer = setInterval(() => void this.verifyPending(), STORE_VERIFY_INTERVAL_MS)
    }
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopWatch?.()
    this.stopWatch = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  refresh(): void {
    this.resubscribe()
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.seenEvents.clear()
    this.loading.value = true
    if (!this.started) return
    const hashtag = this.hashtag
    this.unsub = this.nostr.subscribe(
      [{ kinds: [KINDS.DONATION], '#t': [hashtag] }],
      {
        onevent: (event) => this.onEvent(event),
        oneose: () => {
          this.loading.value = false
        },
        onclose: () => {
          this.loading.value = false
        },
      },
    )
  }

  private onEvent(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    if (this.seenEvents.has(event.id)) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    this.seenEvents.add(event.id)
    this.indexEvent(event)
  }

  private indexEvent(event: Event): void {
    const parsed = parseDonationEvent(event)
    if (!parsed) return
    if (parsed.kind === 'config' && parsed.config) {
      const config = parsed.config
      const existingMeta = this.configMeta.get(config.postEventId)
      if (existingMeta && (parsed.eventCreatedAt < existingMeta.eventCreatedAt || (parsed.eventCreatedAt === existingMeta.eventCreatedAt && parsed.eventId >= existingMeta.eventId))) {
        return
      }
      const post = this.social.getPost(config.postEventId)
      if (post && post.payload.authorPubkey.toLowerCase() !== config.authorPubkey) return
      this.configMeta.set(config.postEventId, { eventId: parsed.eventId, eventCreatedAt: parsed.eventCreatedAt })
      this.configs[config.postEventId] = config
      return
    }
    if (parsed.kind === 'donation' && parsed.donation) {
      const incoming = parsed.donation
      const existingMeta = this.donationMeta.get(incoming.donationId)
      const existing = this.recordMap.get(incoming.donationId)
      if (existingMeta && (parsed.eventCreatedAt < existingMeta.eventCreatedAt || (parsed.eventCreatedAt === existingMeta.eventCreatedAt && parsed.eventId >= existingMeta.eventId))) {
        return
      }
      if (existing) {
        const prev = existing.payload
        if (
          prev.postEventId !== incoming.postEventId ||
          prev.donorPubkey !== incoming.donorPubkey ||
          prev.address !== incoming.address ||
          prev.network !== incoming.network ||
          prev.amountSats !== incoming.amountSats
        ) {
          return // immutable donation request terms; ignore conflicting replacement
        }
        if (incoming.txid && incoming.txid === prev.txid) return
      }
      this.donationMeta.set(incoming.donationId, { eventId: parsed.eventId, eventCreatedAt: parsed.eventCreatedAt })
      const record: DonationRecord = existing
        ? {
            ...existing,
            payload: incoming,
            eventId: parsed.eventId,
            eventCreatedAt: parsed.eventCreatedAt,
            ...(incoming.txid && incoming.txid !== existing.payload.txid
              ? { status: 'pending' as DonationStatus, confirmedAt: null, verifiedAt: null, error: null }
              : {}),
          }
        : {
            payload: incoming,
            eventId: parsed.eventId,
            eventCreatedAt: parsed.eventCreatedAt,
            status: 'pending',
            confirmations: 0,
            totalPaidSats: null,
            verifiedAt: null,
            confirmedAt: null,
            lastCheckedAt: null,
            error: null,
            explorerTxUrl: null,
          }
      this.recordMap.set(incoming.donationId, record)
      this.publish()
      if (incoming.txid) void this.verifyDonation(incoming.donationId)
    }
  }

  private publish(): void {
    this.donations.value = [...this.recordMap.values()].sort(
      (a, b) => b.payload.createdAt - a.payload.createdAt || a.payload.donationId.localeCompare(b.payload.donationId),
    )
  }

  /** Reactive lookup for a post's configured donation address (config event or post payload). */
  configFor(postEventId: string): DonationConfigPayload | null {
    void this.configs[postEventId]
    const fromEvent = this.configs[postEventId]
    if (fromEvent) return fromEvent
    const post = this.social.getPost(postEventId)
    const embedded = post?.payload.donation
    if (!embedded) return null
    const authorPubkey = post.payload.authorPubkey.toLowerCase()
    return {
      v: 1,
      type: 'donation-config',
      postEventId,
      authorPubkey,
      address: embedded.address,
      network: embedded.network,
      updatedAt: post.payload.createdAt,
    }
  }

  async setPostDonationConfig(
    postEventId: string,
    input: { address: string; network: EscrowNetwork },
  ): Promise<DonationConfigPayload> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const post = this.social.getPost(postEventId)
    if (!post) throw new Error('Post not found in the feed')
    if (post.payload.authorPubkey.toLowerCase() !== me.toLowerCase()) {
      throw new Error('Only the post author can configure donations for this post')
    }
    const config = {
      v: 1 as const,
      type: 'donation-config' as const,
      postEventId,
      authorPubkey: me,
      address: input.address.trim(),
      network: input.network,
      updatedAt: Date.now(),
    }
    const existingConfig = this.configMeta.get(postEventId)
    const template = buildDonationConfigTemplate(config, {
      hashtag: normalizeHashtag(this.nostr.hashtag.value),
      createdAt: Math.max(nowSec(), Math.floor((existingConfig?.eventCreatedAt ?? 0) / 1000) + 1),
    })
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `donation config ${postEventId.slice(0, 10)}…`)
    if (res.ok === 0) throw new Error('No relay accepted the donation configuration')
    this.seenEvents.add(event.id)
    this.indexEvent(event)
    return config
  }

  async createDonation(input: {
    postEventId: string
    amountSats: number
    donorName?: string
  }): Promise<DonationRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const post = this.social.getPost(input.postEventId)
    if (!post) throw new Error('Post not found in the feed')
    const config = this.configFor(input.postEventId)
    if (!config) throw new Error('The post author has not enabled Bitcoin donations yet')
    const payload = normalizeDonationPayload({
      v: 1,
      type: 'donation',
      donationId: newDonationId(),
      postEventId: input.postEventId,
      postAuthorPubkey: post.payload.authorPubkey,
      donorPubkey: me,
      donorName: input.donorName?.trim() || 'Bitcoin supporter',
      amountSats: input.amountSats,
      address: config.address,
      network: config.network,
      createdAt: Date.now(),
      expiresAt: Date.now() + 60 * 60 * 1000,
    })
    const template = buildDonationTemplate(payload, {
      hashtag: normalizeHashtag(this.nostr.hashtag.value),
    })
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `donation ${payload.amountSats} sats → ${input.postEventId.slice(0, 8)}…`)
    if (res.ok === 0) throw new Error('No relay accepted the donation request')
    this.seenEvents.add(event.id)
    this.indexEvent(event)
    const record = this.recordMap.get(payload.donationId)
    if (!record) throw new Error('Donation request was published but could not be indexed')
    return { ...record, payload: { ...record.payload } }
  }

  async attachPayment(donationId: string, txidInput: string): Promise<DonationRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const existing = this.recordMap.get(donationId)
    if (!existing) throw new Error('Donation request not found')
    if (existing.payload.donorPubkey.toLowerCase() !== me.toLowerCase()) {
      throw new Error('Only the donor can attach the payment transaction')
    }
    const txid = txidInput.trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(txid)) throw new Error('Enter a valid 64-character Bitcoin transaction id')
    const payload = normalizeDonationPayload({ ...existing.payload, txid })
    const template = buildDonationTemplate(payload, {
      hashtag: normalizeHashtag(this.nostr.hashtag.value),
      createdAt: Math.max(nowSec(), Math.floor(existing.eventCreatedAt / 1000) + 1),
    })
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `donation payment ${donationId} tx ${txid.slice(0, 10)}…`)
    if (res.ok === 0) throw new Error('No relay accepted the donation payment proof')
    this.seenEvents.add(event.id)
    this.indexEvent(event)
    await this.verifyDonation(donationId)
    return this.get(donationId) ?? existing
  }

  get(donationId: string): DonationRecord | null {
    const record = this.recordMap.get(donationId)
    return record ? { ...record, payload: { ...record.payload } } : null
  }

  donationsFor(postEventId: string): DonationRecord[] {
    return this.donations.value
      .filter((record) => record.payload.postEventId === postEventId)
      .sort((a, b) => a.payload.createdAt - b.payload.createdAt)
  }

  confirmedDonationsFor(postEventId: string): DonationRecord[] {
    return this.donationsFor(postEventId).filter((record) => record.status === 'confirmed')
  }

  summaryFor(postEventId: string): DonationSummary {
    // Read the reactive list so Vue updates summaries as verification completes.
    const list = this.donations.value
    const forPost = list.filter((record) => record.payload.postEventId === postEventId)
    const confirmed = forPost.filter((record) => record.status === 'confirmed')
    const recent = [...confirmed]
      .sort((a, b) => (b.confirmedAt ?? b.payload.createdAt) - (a.confirmedAt ?? a.payload.createdAt))
      .slice(0, 5)
    return {
      postEventId,
      totalSats: confirmed.reduce((sum, record) => sum + record.payload.amountSats, 0),
      count: confirmed.length,
      pendingCount: forPost.filter((record) => ['pending', 'detected', 'confirming'].includes(record.status)).length,
      recent,
    }
  }

  recentConfirmedDonations(limit = 5): DonationRecord[] {
    return [...this.donations.value]
      .filter((record) => record.status === 'confirmed')
      .sort((a, b) => (b.confirmedAt ?? b.payload.createdAt) - (a.confirmedAt ?? a.payload.createdAt))
      .slice(0, Math.max(0, limit))
      .map((record) => ({ ...record, payload: { ...record.payload } }))
  }

  async verifyDonation(donationId: string): Promise<DonationRecord | null> {
    const record = this.recordMap.get(donationId)
    if (!record) return null
    if (!record.payload.txid) {
      if (Date.now() > record.payload.expiresAt && record.status === 'pending') {
        record.status = 'expired'
        record.lastCheckedAt = Date.now()
        this.publish()
      }
      return this.get(donationId)
    }
    const inFlight = this.verifying.get(donationId)
    if (inFlight) return inFlight
    const task = this.runDonationVerification(record).finally(() => {
      if (this.verifying.get(donationId) === task) this.verifying.delete(donationId)
    })
    this.verifying.set(donationId, task)
    return task
  }

  private async runDonationVerification(record: DonationRecord): Promise<DonationRecord | null> {
    const txid = record.payload.txid
    if (!txid) return this.get(record.payload.donationId)
    try {
      const verified = await this.verifier.verifyPayment({
        txid,
        address: record.payload.address,
        network: record.payload.network,
        minAmountSats: record.payload.amountSats,
        requiredConfirmations: 1,
      })
      const now = Date.now()
      record.lastCheckedAt = now
      record.totalPaidSats = verified.totalPaidSats
      record.confirmations = verified.confirmations
      record.verifiedAt = now
      record.error = null
      if (!verified.meetsAmount) {
        record.status = 'failed'
        record.error = `Transaction pays ${verified.totalPaidSats} sats, below the requested ${record.payload.amountSats} sats`
        record.confirmedAt = null
      } else if (verified.meetsConfirmations) {
        record.status = 'confirmed'
        record.confirmedAt = record.confirmedAt ?? now
      } else {
        record.status = verified.confirmations > 0 ? 'confirming' : 'detected'
        record.confirmedAt = null
        record.error = verified.confirmations > 0
          ? `Payment detected — ${verified.confirmations}/1 confirmation`
          : 'Payment detected in mempool — awaiting confirmation'
      }
      record.explorerTxUrl = this.verifier.explorerTxUrl(txid, record.payload.network) || null
      this.publish()
      return this.get(record.payload.donationId)
    } catch (err) {
      const now = Date.now()
      record.lastCheckedAt = now
      record.error = describeError(err)
      if (now > record.payload.expiresAt && record.status !== 'confirmed') record.status = 'expired'
      this.publish()
      return this.get(record.payload.donationId)
    }
  }

  async verifyPending(): Promise<void> {
    const pending = [...this.recordMap.values()].filter(
      (record) => !!record.payload.txid && ['pending', 'detected', 'confirming'].includes(record.status),
    )
    for (const record of pending) {
      if (this.verifying.has(record.payload.donationId)) continue
      await this.verifyDonation(record.payload.donationId)
    }
  }
}

export const donationService = new DonationService(defaultNostr)
void DONATION_MARKERS
