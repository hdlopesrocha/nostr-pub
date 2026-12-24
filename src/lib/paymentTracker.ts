/**
 * Real-time Bitcoin payment tracking.
 *
 * The blockchain is the source of truth. Nostr events and local coordination
 * updates can only advance "coordination" overlays (shipped, release requested,
 * dispute opened, …); a payment is never shown as detected/funded/released
 * based on a Nostr or user claim alone.
 *
 * Features: provider failover and cross-checking, polling fallback with
 * exponential retry, online/visibility recovery, duplicate/out-of-order event
 * rejection, reorganisation handling, stale-data detection and persistent
 * tracking across browser restarts.
 */
import { ref, watch } from 'vue'
import type { NostrService } from './nostr'
import { nostr as defaultNostr } from './nostr'
import {
  PAYMENT_STATE_LABELS,
  isPaymentState,
  type PaymentState,
} from './orderProtocol'
import { type ChainTx, type BitcoinChainClient, createDefaultChainClient } from './bitcoinProvider'
import { isValidBitcoinAddress } from './escrowBitcoin'
import { bytesToHex } from './crypto'
import { addressToScriptHex } from './bitcoinProvider'

export interface PaymentHistoryEntry {
  at: number
  state: PaymentState
  detail: string
  txid?: string
  confirmations?: number
}

export interface TrackedPayment {
  orderId: string
  escrowAddress: string
  network: 'mainnet' | 'testnet'
  expectedAmountSats: number
  confirmationTarget: number
  /** Chain-derived state. */
  chainState: PaymentState
  /** Effective state (chain state combined with coordination overlay). */
  state: PaymentState
  coordinatedState: PaymentState | null
  coordinatedAt: number
  depositTxid: string | null
  depositVout: number | null
  depositValueSats: number | null
  confirmations: number
  requiredConfirmations: number
  releaseTxid: string | null
  refundTxid: string | null
  releaseConfirmations: number
  refundConfirmations: number
  /** Optional expected destination scripts for independently validating release/refund tx outputs. */
  expectedReleaseScriptHex: string | null
  expectedRefundScriptHex: string | null
  detectedAt: number | null
  confirmedAt: number | null
  releasedAt: number | null
  refundedAt: number | null
  expiresAt: number | null
  recoveryAfter: number | null
  lastCheckedAt: number | null
  lastUpdatedAt: number
  lastError: string | null
  stale: boolean
  consistent: boolean
  sources: string[]
  explorerTxUrl: string | null
  explorerAddressUrl: string | null
  history: PaymentHistoryEntry[]
  /** Internal polling bookkeeping. */
  consecutiveErrors?: number
  nextRetryAt?: number
  lastEventKey?: string
}

export interface RegisterPaymentInput {
  orderId: string
  escrowAddress: string
  network: 'mainnet' | 'testnet'
  expectedAmountSats: number
  confirmationTarget?: number
  expiresAt?: number
  recoveryAfter?: number
}

export interface PaymentCoordinatedUpdate {
  state: PaymentState
  at: number
  /** Optional unique update id used for replay/dedupe protection. */
  id?: string
  detail?: string
  txid?: string
}

export interface PaymentTrackerOptions {
  client?: BitcoinChainClient
  pollIntervalMs?: number
  staleAfterMs?: number
  maxBackoffMs?: number
}

export interface PaymentSnapshot extends TrackedPayment {
  stateLabel: string
  explorerReleaseTxUrl: string | null
  explorerRefundTxUrl: string | null
  explorerDepositTxUrl: string | null
  btcValue: string
  fiatValue: string | null
}

const STORAGE_PREFIX = 'nw.v1.payments.v2.'
const MAX_HISTORY = 80

export function paymentStorageKey(pubkey: string): string {
  return `${STORAGE_PREFIX}${pubkey || 'guest'}`
}

export function formatSatsValue(sats: number): string {
  const n = Math.max(0, Math.round(sats))
  return `${n.toLocaleString('en-US')} sats`
}

export function satsToBtcString(sats: number): string {
  const n = Math.max(0, Math.round(sats))
  const whole = Math.floor(n / 1e8)
  const frac = String(n % 1e8).padStart(8, '0').replace(/0+$/, '')
  return `${whole}${frac ? `.${frac}` : ''} BTC`
}

export function createTrackedPayment(input: RegisterPaymentInput, now = Date.now()): TrackedPayment {
  if (!input.orderId) throw new Error('Payment tracking requires an order id')
  if (!isValidBitcoinAddress(input.escrowAddress, input.network)) {
    throw new Error('Invalid escrow address for payment tracking')
  }
  if (!Number.isSafeInteger(input.expectedAmountSats) || input.expectedAmountSats <= 0) {
    throw new Error('Invalid expected escrow amount')
  }
  const confirmationTarget =
    typeof input.confirmationTarget === 'number' && Number.isInteger(input.confirmationTarget) && input.confirmationTarget >= 1
      ? Math.min(input.confirmationTarget, 100)
      : 1
  return {
    orderId: input.orderId,
    escrowAddress: input.escrowAddress.trim(),
    network: input.network,
    expectedAmountSats: input.expectedAmountSats,
    confirmationTarget,
    chainState: 'AWAITING_PAYMENT',
    state: 'AWAITING_PAYMENT',
    coordinatedState: null,
    coordinatedAt: 0,
    depositTxid: null,
    depositVout: null,
    depositValueSats: null,
    confirmations: 0,
    requiredConfirmations: confirmationTarget,
    releaseTxid: null,
    refundTxid: null,
    releaseConfirmations: 0,
    refundConfirmations: 0,
    expectedReleaseScriptHex: null,
    expectedRefundScriptHex: null,
    detectedAt: null,
    confirmedAt: null,
    releasedAt: null,
    refundedAt: null,
    expiresAt: input.expiresAt ?? null,
    recoveryAfter: input.recoveryAfter ?? null,
    lastCheckedAt: null,
    lastUpdatedAt: now,
    lastError: null,
    stale: false,
    consistent: true,
    sources: [],
    explorerTxUrl: null,
    explorerAddressUrl: null,
    history: [],
    consecutiveErrors: 0,
  }
}

export function normalizeTrackedPayment(raw: unknown): TrackedPayment | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  try {
    const base = createTrackedPayment(
      {
        orderId: typeof rec.orderId === 'string' ? rec.orderId : '',
        escrowAddress: typeof rec.escrowAddress === 'string' ? rec.escrowAddress : '',
        network: rec.network === 'testnet' ? 'testnet' : 'mainnet',
        expectedAmountSats: typeof rec.expectedAmountSats === 'number' ? rec.expectedAmountSats : 0,
        confirmationTarget: typeof rec.confirmationTarget === 'number' ? rec.confirmationTarget : 1,
        ...(typeof rec.expiresAt === 'number' ? { expiresAt: rec.expiresAt } : {}),
        ...(typeof rec.recoveryAfter === 'number' ? { recoveryAfter: rec.recoveryAfter } : {}),
      },
      typeof rec.lastUpdatedAt === 'number' ? rec.lastUpdatedAt : Date.now(),
    )
    base.chainState = isPaymentState(rec.chainState) ? rec.chainState : 'AWAITING_PAYMENT'
    base.state = isPaymentState(rec.state) ? rec.state : base.chainState
    base.coordinatedState = isPaymentState(rec.coordinatedState) ? rec.coordinatedState : null
    base.coordinatedAt = typeof rec.coordinatedAt === 'number' ? rec.coordinatedAt : 0
    base.depositTxid = typeof rec.depositTxid === 'string' && /^[0-9a-f]{64}$/.test(rec.depositTxid) ? rec.depositTxid : null
    base.depositVout = typeof rec.depositVout === 'number' ? rec.depositVout : null
    base.depositValueSats = typeof rec.depositValueSats === 'number' ? rec.depositValueSats : null
    base.confirmations = typeof rec.confirmations === 'number' ? Math.max(0, Math.floor(rec.confirmations)) : 0
    base.releaseTxid = typeof rec.releaseTxid === 'string' && /^[0-9a-f]{64}$/.test(rec.releaseTxid) ? rec.releaseTxid : null
    base.refundTxid = typeof rec.refundTxid === 'string' && /^[0-9a-f]{64}$/.test(rec.refundTxid) ? rec.refundTxid : null
    base.releaseConfirmations = typeof rec.releaseConfirmations === 'number' ? Math.max(0, Math.floor(rec.releaseConfirmations)) : 0
    base.refundConfirmations = typeof rec.refundConfirmations === 'number' ? Math.max(0, Math.floor(rec.refundConfirmations)) : 0
    base.expectedReleaseScriptHex = typeof rec.expectedReleaseScriptHex === 'string' ? rec.expectedReleaseScriptHex : null
    base.expectedRefundScriptHex = typeof rec.expectedRefundScriptHex === 'string' ? rec.expectedRefundScriptHex : null
    base.detectedAt = typeof rec.detectedAt === 'number' ? rec.detectedAt : null
    base.confirmedAt = typeof rec.confirmedAt === 'number' ? rec.confirmedAt : null
    base.releasedAt = typeof rec.releasedAt === 'number' ? rec.releasedAt : null
    base.refundedAt = typeof rec.refundedAt === 'number' ? rec.refundedAt : null
    base.lastCheckedAt = typeof rec.lastCheckedAt === 'number' ? rec.lastCheckedAt : null
    base.lastError = typeof rec.lastError === 'string' ? rec.lastError : null
    base.stale = !!rec.stale
    base.consistent = rec.consistent !== false
    base.sources = Array.isArray(rec.sources) ? rec.sources.filter((s): s is string => typeof s === 'string') : []
    base.explorerTxUrl = typeof rec.explorerTxUrl === 'string' ? rec.explorerTxUrl : null
    base.explorerAddressUrl = typeof rec.explorerAddressUrl === 'string' ? rec.explorerAddressUrl : null
    base.history = Array.isArray(rec.history)
      ? rec.history
          .filter((entry): entry is PaymentHistoryEntry => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
            const e = entry as Record<string, unknown>
            return isPaymentState(e.state) && typeof e.at === 'number' && typeof e.detail === 'string'
          })
          .slice(-MAX_HISTORY)
      : []
    base.lastEventKey = typeof rec.lastEventKey === 'string' ? rec.lastEventKey : undefined
    return base
  } catch {
    return null
  }
}

/**
 * Derive the chain state from verified chain data. Exported for deterministic unit tests.
 */
export function deriveChainState(opts: {
  depositFound: boolean
  confirmations: number
  confirmationTarget: number
  releaseConfirmed: boolean
  refundConfirmed: boolean
  expired: boolean
  recoveryRequired: boolean
}): PaymentState {
  if (opts.releaseConfirmed) return 'PAYMENT_RELEASED'
  if (opts.refundConfirmed) return 'REFUNDED'
  if (!opts.depositFound) {
    if (opts.recoveryRequired) return 'RECOVERY_REQUIRED'
    if (opts.expired) return 'ESCROW_EXPIRED'
    return 'AWAITING_PAYMENT'
  }
  if (opts.confirmations >= opts.confirmationTarget && opts.confirmations >= 1) {
    if (opts.recoveryRequired) return 'RECOVERY_REQUIRED'
    return 'ESCROW_FUNDED'
  }
  if (opts.confirmations === 0) return 'TRANSACTION_DETECTED'
  return 'AWAITING_CONFIRMATIONS'
}

/** Combine verified chain state with a non-authoritative coordination overlay. */
export function combineChainAndCoordinatedState(
  chainState: PaymentState,
  coordinatedState: PaymentState | null,
): PaymentState {
  const chainFinal = new Set<PaymentState>(['PAYMENT_RELEASED', 'REFUNDED'])
  if (chainFinal.has(chainState)) return chainState
  if (chainState === 'RECOVERY_REQUIRED' || chainState === 'ESCROW_EXPIRED') {
    // Disputes can still be active while recovery is needed; chain expiry stays visible otherwise.
    if (coordinatedState === 'UNDER_ARBITRATION' || coordinatedState === 'DISPUTE_OPENED') return coordinatedState
    return chainState
  }
  if (!coordinatedState) return chainState
  if (chainState === 'AWAITING_PAYMENT' || chainState === 'TRANSACTION_DETECTED' || chainState === 'AWAITING_CONFIRMATIONS') {
    // Coordination overlays must not imply funds are secured before confirmations.
    if (coordinatedState === 'DISPUTE_OPENED' || coordinatedState === 'UNDER_ARBITRATION') return coordinatedState
    return chainState
  }
  // Escrow funded: coordination overlays like shipped / release requested / dispute take effect.
  return coordinatedState
}

function txSpendsDeposit(tx: ChainTx, depositTxid: string | null): boolean {
  if (!depositTxid) return false
  return tx.inputs.some((input) => input.txid === depositTxid.toLowerCase())
}

function txPaysScript(tx: ChainTx, scriptHex: string | null): boolean {
  if (!scriptHex) return false
  return tx.outputs.some((out) => out.scriptHex === scriptHex && out.valueSats > 0)
}

export class PaymentTracker {
  readonly records = ref<TrackedPayment[]>([])
  readonly lastPollAt = ref(0)
  readonly pollError = ref('')

  private readonly nostr: NostrService
  private client: BitcoinChainClient
  private readonly pollIntervalMs: number
  private readonly staleAfterMs: number
  private readonly maxBackoffMs: number
  private map = new Map<string, TrackedPayment>()
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private stopIdentityWatch: (() => void) | null = null
  private started = false
  private loadedFor = ''
  private polling = false
  private inFlight = new Set<string>()
  private notifier: ((orderId: string, snapshot: PaymentSnapshot, previous: TrackedPayment | null) => void) | null = null
  private onlineHandler: (() => void) | null = null
  private visibilityHandler: (() => void) | null = null

  constructor(nostr: NostrService = defaultNostr, options: PaymentTrackerOptions = {}) {
    this.nostr = nostr
    this.client = options.client ?? createDefaultChainClient()
    this.pollIntervalMs = options.pollIntervalMs ?? 15_000
    this.staleAfterMs = options.staleAfterMs ?? 60_000
    this.maxBackoffMs = options.maxBackoffMs ?? 120_000
  }

  setClient(client: BitcoinChainClient): void {
    this.client = client
  }

  setNotifier(fn: ((orderId: string, snapshot: PaymentSnapshot, previous: TrackedPayment | null) => void) | null): void {
    this.notifier = fn
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.load()
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => this.load(),
    )
    if (typeof window !== 'undefined') {
      this.onlineHandler = () => void this.pollAll(true)
      this.visibilityHandler = () => {
        if (typeof document === 'undefined' || document.visibilityState === 'visible') void this.pollAll(true)
      }
      window.addEventListener('online', this.onlineHandler)
      document.addEventListener('visibilitychange', this.visibilityHandler)
    }
    this.pollTimer = setInterval(() => void this.pollAll(false), this.pollIntervalMs)
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
    this.stopIdentityWatch?.()
    this.stopIdentityWatch = null
    if (typeof window !== 'undefined' && this.onlineHandler) window.removeEventListener('online', this.onlineHandler)
    if (typeof document !== 'undefined' && this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler)
    }
    this.onlineHandler = null
    this.visibilityHandler = null
  }

  private storageKey(): string {
    return paymentStorageKey(this.nostr.pubkey.value)
  }

  load(): void {
    this.loadedFor = this.nostr.pubkey.value
    this.map.clear()
    let raw: string | null = null
    try {
      if (typeof localStorage !== 'undefined') raw = localStorage.getItem(this.storageKey())
    } catch {
      raw = null
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const record = normalizeTrackedPayment(item)
            if (record) this.map.set(record.orderId, record)
          }
        }
      } catch {
        /* ignore corrupt storage */
      }
    }
    this.publish()
  }

  private persist(): void {
    if (this.loadedFor !== this.nostr.pubkey.value) this.load()
    try {
      if (typeof localStorage === 'undefined') return
      localStorage.setItem(this.storageKey(), JSON.stringify([...this.map.values()]))
    } catch {
      /* storage may be unavailable */
    }
  }

  private publish(): void {
    this.records.value = [...this.map.values()].sort((a, b) => b.lastUpdatedAt - a.lastUpdatedAt)
  }

  get(orderId: string): TrackedPayment | undefined {
    return this.map.get(orderId)
  }

  list(): TrackedPayment[] {
    return [...this.map.values()]
  }

  /** Start tracking an escrow deposit (idempotent; keeps existing progress on re-register). */
  register(input: RegisterPaymentInput): TrackedPayment {
    const existing = this.map.get(input.orderId)
    if (existing) {
      // Never let a re-registration silently change the expected amount/address.
      if (
        existing.escrowAddress !== input.escrowAddress.trim() ||
        existing.expectedAmountSats !== input.expectedAmountSats ||
        existing.network !== input.network
      ) {
        throw new Error('Payment tracking terms cannot be changed after registration')
      }
      return existing
    }
    const record = createTrackedPayment(input)
    record.explorerAddressUrl = this.client.explorerAddressUrl(record.escrowAddress, record.network) || null
    this.addHistory(record, record.state, 'Escrow payment tracking started', undefined, undefined, false)
    this.map.set(record.orderId, record)
    this.persist()
    this.publish()
    return record
  }

  unregister(orderId: string): void {
    if (this.map.delete(orderId)) {
      this.persist()
      this.publish()
    }
  }

  /** Register expected release/refund recipient scripts for independent tx validation. */
  setExpectedScripts(
    orderId: string,
    scripts: { releaseScriptHex?: string | null; refundScriptHex?: string | null },
  ): void {
    const record = this.map.get(orderId)
    if (!record) return
    if (scripts.releaseScriptHex !== undefined) record.expectedReleaseScriptHex = scripts.releaseScriptHex
    if (scripts.refundScriptHex !== undefined) record.expectedRefundScriptHex = scripts.refundScriptHex
    record.lastUpdatedAt = Date.now()
    this.persist()
    this.publish()
  }

  setExpectedAddresses(
    orderId: string,
    addresses: { releaseAddress?: string; refundAddress?: string },
  ): void {
    const record = this.map.get(orderId)
    if (!record) return
    try {
      if (addresses.releaseAddress) {
        record.expectedReleaseScriptHex = addressToScriptHex(addresses.releaseAddress, record.network)
      }
      if (addresses.refundAddress) {
        record.expectedRefundScriptHex = addressToScriptHex(addresses.refundAddress, record.network)
      }
    } catch {
      /* invalid addresses are ignored; validation will simply require chain existence */
    }
    record.lastUpdatedAt = Date.now()
    this.persist()
    this.publish()
  }

  setReleaseTxid(orderId: string, txid: string | null): void {
    const record = this.map.get(orderId)
    if (!record) return
    if (txid && !/^[0-9a-f]{64}$/i.test(txid)) throw new Error('Invalid release txid')
    record.releaseTxid = txid ? txid.toLowerCase() : null
    record.releaseConfirmations = 0
    record.lastUpdatedAt = Date.now()
    this.persist()
    this.publish()
  }

  setRefundTxid(orderId: string, txid: string | null): void {
    const record = this.map.get(orderId)
    if (!record) return
    if (txid && !/^[0-9a-f]{64}$/i.test(txid)) throw new Error('Invalid refund txid')
    record.refundTxid = txid ? txid.toLowerCase() : null
    record.refundConfirmations = 0
    record.lastUpdatedAt = Date.now()
    this.persist()
    this.publish()
  }

  /**
   * Apply a coordination overlay received via Nostr or local user action.
   * Older/replayed updates are ignored; privacy-sensitive details stay encrypted.
   */
  applyCoordination(orderId: string, update: PaymentCoordinatedUpdate): boolean {
    const record = this.map.get(orderId)
    if (!record) return false
    if (!isPaymentState(update.state)) return false
    if (record.coordinatedAt && update.at <= record.coordinatedAt) return false
    const key = `${update.id ?? ''}:${update.state}:${update.at}`
    if (record.lastEventKey === key) return false
    if (update.txid) {
      if (!/^[0-9a-f]{64}$/i.test(update.txid)) return false
      const lower = update.txid.toLowerCase()
      if (update.state === 'RELEASE_TRANSACTION_BROADCAST') record.releaseTxid = lower
      if (update.state === 'REFUND_TRANSACTION_BROADCAST') record.refundTxid = lower
    }
    record.coordinatedState = update.state
    record.coordinatedAt = update.at
    record.lastEventKey = key
    record.state = combineChainAndCoordinatedState(record.chainState, record.coordinatedState)
    // Chain explorer link for coordination txid, but never mark paid/released until chain verifies.
    if (update.txid) record.explorerTxUrl = this.client.explorerTxUrl(update.txid, record.network) || record.explorerTxUrl
    this.addHistory(record, record.state, update.detail ?? `Coordination: ${PAYMENT_STATE_LABELS[update.state]}`, update.txid)
    record.lastUpdatedAt = Date.now()
    this.persist()
    this.publish()
    this.notify(record, null)
    return true
  }

  private addHistory(
    record: TrackedPayment,
    state: PaymentState,
    detail: string,
    txid?: string,
    confirmations?: number,
    touch = true,
  ): void {
    const at = Date.now()
    const last = record.history[record.history.length - 1]
    if (last && last.state === state && last.detail === detail && last.txid === txid && last.confirmations === confirmations) {
      return
    }
    record.history.push({
      at,
      state,
      detail,
      ...(txid ? { txid } : {}),
      ...(confirmations !== undefined ? { confirmations } : {}),
    })
    // Keep chronological order even if concurrent callbacks deliver out of order.
    record.history.sort((a, b) => a.at - b.at)
    if (record.history.length > MAX_HISTORY) record.history = record.history.slice(-MAX_HISTORY)
    if (touch) record.lastUpdatedAt = at
  }

  private notify(record: TrackedPayment, previous: TrackedPayment | null): void {
    if (!this.notifier) return
    try {
      this.notifier(record.orderId, this.snapshot(record), previous)
    } catch {
      /* listeners must not break tracking */
    }
  }

  private setChainState(record: TrackedPayment, next: PaymentState, detail: string, txid?: string, confirmations?: number): boolean {
    const previous = { ...record }
    const changed = record.chainState !== next
    record.chainState = next
    const effective = combineChainAndCoordinatedState(next, record.coordinatedState)
    if (changed || record.state !== effective) {
      record.state = effective
      this.addHistory(record, effective, detail, txid, confirmations)
      record.lastUpdatedAt = Date.now()
      this.notify(record, previous)
      return true
    }
    // Even without a state change, update confirmation details on the latest history entry.
    const last = record.history[record.history.length - 1]
    if (last && confirmations !== undefined && last.state === effective && last.confirmations !== confirmations) {
      last.confirmations = confirmations
      record.lastUpdatedAt = Date.now()
    }
    return false
  }

  private markError(record: TrackedPayment, message: string): void {
    const now = Date.now()
    record.lastCheckedAt = now
    record.lastError = message
    record.consecutiveErrors = (record.consecutiveErrors ?? 0) + 1
    const backoff = Math.min(this.maxBackoffMs, this.pollIntervalMs * 2 ** Math.min(record.consecutiveErrors, 6))
    record.nextRetryAt = now + backoff
    record.stale = true
    record.lastUpdatedAt = now
  }

  /** Poll one tracked order once against the blockchain. */
  async refreshOrder(orderId: string): Promise<TrackedPayment | null> {
    const record = this.map.get(orderId)
    if (!record) return null
    if (this.inFlight.has(orderId)) return record
    this.inFlight.add(orderId)
    try {
      const now = Date.now()
      let depositFound = false
      let depositTx: ChainTx | null = null
      let providerOutage = false
      const isNotFoundError = (message: string): boolean => /not found|404|no such|unknown transaction|invalid transaction id/i.test(message)
      try {
        if (record.depositTxid) {
          try {
            const tx = await this.client.getTx(record.depositTxid, record.network)
            const scriptHex = addressToScriptHex(record.escrowAddress, record.network)
            const matching = tx.outputs.filter((out) => out.scriptHex === scriptHex)
            const paid = matching.reduce((sum, out) => sum + out.valueSats, 0)
            if (tx.consistent === false) {
              record.consistent = false
              record.sources = tx.sources
            } else {
              record.consistent = true
              record.sources = tx.sources
            }
            if (paid >= record.expectedAmountSats) {
              depositFound = true
              depositTx = tx
              const chosen = matching.sort((a, b) => b.valueSats - a.valueSats)[0]
              record.depositVout = chosen.vout
              record.depositValueSats = paid
            } else {
              // The previously detected tx no longer pays enough (reorg/replacement).
              record.depositTxid = null
              record.depositVout = null
              record.depositValueSats = null
            }
          } catch (err) {
            const message = (err as Error)?.message ?? String(err)
            if (isNotFoundError(message)) {
              // A vanished deposit after a reorg must not keep showing as confirmed.
              if (record.confirmations > 0 || record.chainState === 'ESCROW_FUNDED') {
                record.depositTxid = null
                record.depositVout = null
                record.depositValueSats = null
                record.confirmations = 0
                record.confirmedAt = null
                this.addHistory(record, 'AWAITING_PAYMENT', `Deposit transaction no longer found (possible reorg): ${message}`)
              }
              record.lastError = message
            } else {
              // Transient provider/network outage: keep the last verified chain state,
              // flag stale data and retry with exponential backoff.
              providerOutage = true
              record.lastError = message
            }
          }
        }
        if (!depositFound && !record.depositTxid && !providerOutage) {
          // Detect deposits independently by scanning address transactions and validating each tx.
          try {
            const txids = await this.client.getAddressTxs(record.escrowAddress, record.network)
            const scriptHex = addressToScriptHex(record.escrowAddress, record.network)
            const candidates: { tx: ChainTx; total: number; vout: number }[] = []
            for (const txid of txids.slice(0, 12)) {
              try {
                const tx = await this.client.getTx(txid, record.network)
                const outputs = tx.outputs.filter((out) => out.scriptHex === scriptHex)
                const total = outputs.reduce((sum, out) => sum + out.valueSats, 0)
                if (total >= record.expectedAmountSats) {
                  candidates.push({ tx, total, vout: outputs.sort((a, b) => b.valueSats - a.valueSats)[0].vout })
                }
              } catch {
                /* skip unavailable tx */
              }
            }
            if (candidates.length) {
              // Prefer confirmed transactions, then highest confirmations, then value.
              candidates.sort(
                (a, b) =>
                  Number(b.tx.status.confirmed) - Number(a.tx.status.confirmed) ||
                  b.tx.status.confirmations - a.tx.status.confirmations ||
                  b.total - a.total,
              )
              const best = candidates[0]
              depositFound = true
              depositTx = best.tx
              record.depositTxid = best.tx.txid
              record.depositVout = best.vout
              record.depositValueSats = best.total
              record.consistent = best.tx.consistent
              record.sources = best.tx.sources
            }
          } catch (err) {
            const message = (err as Error)?.message ?? String(err)
            record.lastError = message
            if (!isNotFoundError(message)) providerOutage = true
          }
        }
      } catch (err) {
        providerOutage = true
        record.lastError = (err as Error)?.message ?? String(err)
      }

      if (providerOutage && record.lastError && record.chainState !== 'AWAITING_PAYMENT') {
        // Preserve the last verified state during outages and surface stale/error status.
        this.markError(record, record.lastError)
        this.persist()
        this.publish()
        return record
      }

      record.lastCheckedAt = now
      record.lastError = null
      record.consecutiveErrors = 0
      record.nextRetryAt = 0
      record.stale = false
      record.requiredConfirmations = record.confirmationTarget

      if (depositTx) {
        const confirmations = depositTx.status.confirmations
        if (record.confirmations > confirmations && record.confirmations > 0) {
          this.addHistory(
            record,
            'AWAITING_CONFIRMATIONS',
            `Chain reorganisation: confirmations dropped from ${record.confirmations} to ${confirmations}`,
            depositTx.txid,
            confirmations,
          )
        }
        record.confirmations = confirmations
        if (confirmations > 0 && !record.detectedAt) record.detectedAt = now
        if (confirmations >= record.confirmationTarget && confirmations >= 1) {
          if (!record.confirmedAt) record.confirmedAt = now
        } else if (record.confirmedAt && confirmations < record.confirmationTarget) {
          record.confirmedAt = null
        }
        record.explorerTxUrl = this.client.explorerTxUrl(depositTx.txid, record.network) || record.explorerTxUrl
      } else {
        if (record.confirmations !== 0) record.confirmations = 0
      }

      // Verify release transaction if known.
      let releaseConfirmed = false
      let releaseUnconfirmed = false
      if (record.releaseTxid) {
        try {
          const tx = await this.client.getTx(record.releaseTxid, record.network)
          const spends = txSpendsDeposit(tx, record.depositTxid) || !record.depositTxid
          const paysExpected =
            !record.expectedReleaseScriptHex || txPaysScript(tx, record.expectedReleaseScriptHex)
          if (spends && paysExpected) {
            record.releaseConfirmations = tx.status.confirmations
            releaseUnconfirmed = !tx.status.confirmed
            releaseConfirmed = tx.status.confirmed && tx.status.confirmations >= 1
            if (releaseConfirmed && !record.releasedAt) record.releasedAt = now
          } else {
            this.addHistory(record, record.state, 'Ignored release txid that does not spend the deposit to the expected recipient', record.releaseTxid)
            record.releaseTxid = null
            record.releaseConfirmations = 0
          }
        } catch (err) {
          const message = (err as Error)?.message ?? String(err)
          if (isNotFoundError(message)) {
            // Released state must be revoked if chain no longer sees the tx (reorg).
            if (record.releasedAt) {
              record.releasedAt = null
              this.addHistory(record, 'RELEASE_TRANSACTION_BROADCAST', `Release transaction no longer confirmed (possible reorg)`)
            }
            record.lastError = message
          } else {
            providerOutage = true
            record.lastError = message
          }
        }
      }

      let refundConfirmed = false
      let refundUnconfirmed = false
      if (record.refundTxid) {
        try {
          const tx = await this.client.getTx(record.refundTxid, record.network)
          const spends = txSpendsDeposit(tx, record.depositTxid) || !record.depositTxid
          const paysExpected = !record.expectedRefundScriptHex || txPaysScript(tx, record.expectedRefundScriptHex)
          if (spends && paysExpected) {
            record.refundConfirmations = tx.status.confirmations
            refundUnconfirmed = !tx.status.confirmed
            refundConfirmed = tx.status.confirmed && tx.status.confirmations >= 1
            if (refundConfirmed && !record.refundedAt) record.refundedAt = now
          } else {
            this.addHistory(record, record.state, 'Ignored refund txid that does not spend the deposit to the expected recipient', record.refundTxid)
            record.refundTxid = null
            record.refundConfirmations = 0
          }
        } catch (err) {
          const message = (err as Error)?.message ?? String(err)
          if (isNotFoundError(message)) {
            if (record.refundedAt) {
              record.refundedAt = null
              this.addHistory(record, 'REFUND_TRANSACTION_BROADCAST', 'Refund transaction no longer confirmed (possible reorg)')
            }
            record.lastError = message
          } else {
            providerOutage = true
            record.lastError = message
          }
        }
      }
      if (providerOutage && record.lastError) {
        this.markError(record, record.lastError)
        this.persist()
        this.publish()
        return record
      }
      if (record.releaseTxid) record.explorerTxUrl = this.client.explorerTxUrl(record.releaseTxid, record.network) || record.explorerTxUrl
      if (record.refundTxid) record.explorerTxUrl = this.client.explorerTxUrl(record.refundTxid, record.network) || record.explorerTxUrl

      const expired = !depositFound && !!record.expiresAt && now > record.expiresAt
      const recoveryRequired =
        !!record.recoveryAfter &&
        now > record.recoveryAfter &&
        depositFound &&
        !releaseConfirmed &&
        !refundConfirmed &&
        record.coordinatedState !== 'UNDER_ARBITRATION' &&
        record.coordinatedState !== 'DISPUTE_OPENED' &&
        record.coordinatedState !== 'DISPUTE_RESOLVED'

      const nextChainState = deriveChainState({
        depositFound,
        confirmations: record.confirmations,
        confirmationTarget: record.confirmationTarget,
        releaseConfirmed,
        refundConfirmed,
        expired,
        recoveryRequired,
      })

      // Broadcast-but-unconfirmed release/refund are coordination-visible but not final.
      let detail = PAYMENT_STATE_LABELS[nextChainState]
      if (nextChainState === 'TRANSACTION_DETECTED') detail = 'Deposit transaction detected in mempool (0 confirmations)'
      else if (nextChainState === 'AWAITING_CONFIRMATIONS') detail = `Deposit has ${record.confirmations}/${record.confirmationTarget} confirmations`
      else if (nextChainState === 'ESCROW_FUNDED') detail = `Deposit confirmed (${record.confirmations}/${record.confirmationTarget} confirmations) — escrow funded`
      else if (nextChainState === 'PAYMENT_RELEASED') detail = 'Release transaction confirmed on-chain'
      else if (nextChainState === 'REFUNDED') detail = 'Refund transaction confirmed on-chain'

      if (nextChainState === 'AWAITING_PAYMENT' && (releaseUnconfirmed || refundUnconfirmed)) {
        // handled via coordination/history below
      }
      this.setChainState(record, nextChainState, detail, depositTx?.txid ?? record.depositTxid ?? undefined, record.confirmations)

      // If a release/refund tx is broadcast but unconfirmed, reflect broadcast state unless chain final/other dispute.
      if (nextChainState !== 'PAYMENT_RELEASED' && nextChainState !== 'REFUNDED') {
        if (record.releaseTxid && releaseUnconfirmed) {
          const prev = { ...record }
          record.state = 'RELEASE_TRANSACTION_BROADCAST'
          this.addHistory(record, 'RELEASE_TRANSACTION_BROADCAST', 'Release transaction broadcast — awaiting confirmation', record.releaseTxid)
          record.lastUpdatedAt = now
          this.notify(record, prev)
        } else if (record.refundTxid && refundUnconfirmed) {
          const prev = { ...record }
          record.state = 'REFUND_TRANSACTION_BROADCAST'
          this.addHistory(record, 'REFUND_TRANSACTION_BROADCAST', 'Refund transaction broadcast — awaiting confirmation', record.refundTxid)
          record.lastUpdatedAt = now
          this.notify(record, prev)
        }
      }
      if (nextChainState === 'ESCROW_FUNDED' && record.confirmedAt) {
        this.addHistory(record, 'DEPOSIT_CONFIRMED', `Deposit confirmed in block (${record.confirmations} confirmation${record.confirmations === 1 ? '' : 's'})`, record.depositTxid ?? undefined, record.confirmations)
      }
      if (nextChainState === 'ESCROW_FUNDED' && record.coordinatedState) {
        record.state = combineChainAndCoordinatedState(nextChainState, record.coordinatedState)
      }
      record.lastUpdatedAt = Date.now()
      this.persist()
      this.publish()
      this.notify(record, null)
      return record
    } catch (err) {
      this.markError(record, (err as Error)?.message ?? String(err))
      this.persist()
      this.publish()
      return record
    } finally {
      this.inFlight.delete(orderId)
    }
  }

  /** Poll all tracked orders (respecting backoff for failing records). */
  async pollAll(force = false): Promise<void> {
    if (this.polling) return
    this.polling = true
    try {
      const now = Date.now()
      const due = [...this.map.values()].filter((record) => {
        if (force) return true
        if (record.nextRetryAt && record.nextRetryAt > now) return false
        return true
      })
      for (const record of due) {
        await this.refreshOrder(record.orderId)
      }
      this.lastPollAt.value = Date.now()
      const staleAny = [...this.map.values()].some((record) => record.stale)
      this.pollError.value = staleAny ? 'Some payment data may be stale — retrying blockchain providers' : ''
    } finally {
      this.polling = false
    }
  }

  snapshot(record: TrackedPayment): PaymentSnapshot {
    const explorerBase = (txid: string | null): string | null =>
      txid ? this.client.explorerTxUrl(txid, record.network) || null : null
    return {
      ...record,
      stateLabel: PAYMENT_STATE_LABELS[record.state],
      explorerReleaseTxUrl: explorerBase(record.releaseTxid),
      explorerRefundTxUrl: explorerBase(record.refundTxid),
      explorerDepositTxUrl: explorerBase(record.depositTxid),
      btcValue: satsToBtcString(record.depositValueSats ?? record.expectedAmountSats),
      fiatValue: null,
    }
  }
}

export const paymentTracker = new PaymentTracker(defaultNostr)
