/**
 * NIP-57 Lightning Zaps (separate from Nostr Pub's on-chain Bitcoin donations).
 *
 * - Resolves kind-0 lud16/lud06 metadata to LNURL-pay endpoints.
 * - Signs kind-9734 zap requests and requests a BOLT11 invoice from the
 *   recipient's LNURL callback (only when allowsNostr/nostrPubkey are present).
 * - Validates kind-9735 zap receipts and their embedded signed zap requests.
 * - Supports WebLN when an external wallet injects window.webln; otherwise the
 *   UI offers a lightning: invoice link. No custodial wallet is implemented.
 */
import { reactive, ref } from 'vue'
import type { Event, EventTemplate } from 'nostr-tools'
import { bech32 } from '@scure/base'
import { makeZapRequest, getSatoshisAmountFromBolt11, validateZapRequest } from 'nostr-tools/nip57'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, verifySignedEvent } from './protocol'
import { profileService } from './profileService'
import { parseProfileMetadata } from './profileService'

const HEX64_RE = /^[0-9a-f]{64}$/
const FETCH_TIMEOUT_MS = 6500

export interface LnurlPayInfo {
  url: string
  callback: string
  minSendable: number
  maxSendable: number
  allowsNostr: boolean
  nostrPubkey: string | null
  metadata?: string
}

export interface ZapInvoiceResult {
  invoice: string
  zapRequest: Event
  lnurl: LnurlPayInfo
  amountSats: number
  comment: string
  target: { type: 'profile' | 'event'; pubkey: string; eventId?: string }
}

export interface ZapReceiptRecord {
  id: string
  eventId: string | null
  recipientPubkey: string
  senderPubkey: string | null
  amountMsats: number
  amountSats: number
  comment: string
  bolt11: string
  createdAt: number
  event: Event
}

export interface ZapSummary {
  targetId: string
  totalSats: number
  count: number
  recent: Array<{ senderPubkey: string | null; amountSats: number; comment: string; createdAt: number; receiptId: string }>
}

function clean(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

async function fetchJson<T>(url: string): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

function decodeLud06(lud06: string): string | null {
  try {
    const { prefix, words } = bech32.decode(lud06.trim() as `${string}1${string}`, 1500)
    if (prefix.toLowerCase() !== 'lnurl') return null
    return new TextDecoder().decode(bech32.fromWords(words))
  } catch {
    return null
  }
}

async function fetchRawProfileMetadata(nostr: NostrService, pubkey: string): Promise<{ lud16?: string; lud06?: string } | null> {
  try {
    const events = await nostr.fetchEvents({ kinds: [0], authors: [pubkey], limit: 2 }, { timeoutMs: 3500 })
    let best: Event | null = null
    for (const event of events) {
      if (!verifySignedEvent(event)) continue
      if (!best || event.created_at > best.created_at) best = event
    }
    if (best) {
      const parsed = JSON.parse(best.content) as Record<string, unknown>
      return {
        ...(typeof parsed.lud16 === 'string' ? { lud16: parsed.lud16 } : {}),
        ...(typeof parsed.lud06 === 'string' ? { lud06: parsed.lud06 } : {}),
      }
    }
  } catch {
    /* best effort */
  }
  return null
}

export class ZapService {
  readonly receipts = reactive<Record<string, ZapReceiptRecord[]>>({})
  readonly profileReceipts = reactive<Record<string, ZapReceiptRecord[]>>({})
  readonly loading = ref(false)
  readonly revision = ref(0)

  private readonly nostr: NostrService
  private started = false
  private unsub: (() => void) | null = null
  private seenReceiptIds = new Set<string>()
  private receiptById = new Map<string, ZapReceiptRecord>()
  private lnurlCache = new Map<string, { info: LnurlPayInfo | null; at: number }>()

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.unsub = this.nostr.subscribe(
      [{ kinds: [KINDS.ZAP_RECEIPT], limit: 250 }],
      {
        onevent: (event) => {
          void this.indexReceipt(event)
        },
      },
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
  }

  /** Resolve a recipient's LNURL-pay endpoint from kind-0 lud16/lud06. */
  async resolveLnurl(pubkeyInput: string, opts: { force?: boolean } = {}): Promise<LnurlPayInfo | null> {
    const pk = pubkeyInput.toLowerCase()
    if (!HEX64_RE.test(pk)) return null
    const cached = this.lnurlCache.get(pk)
    if (!opts.force && cached && Date.now() - cached.at < 10 * 60_000) return cached.info
    let lud16 = profileService.get(pk)?.lud16 ?? ''
    let lud06 = ''
    if (!lud16) {
      const fetched = await fetchRawProfileMetadata(this.nostr, pk)
      const rawProfile = await this.nostr.fetchEvents({ kinds: [0], authors: [pk], limit: 1 }, { timeoutMs: 2500 }).catch(() => [] as Event[])
      for (const event of rawProfile) {
        const parsed = parseProfileMetadata(event)
        if (parsed?.lud16) {
          lud16 = parsed.lud16
          break
        }
      }
      lud06 = fetched?.lud06 ?? ''
    }
    let url = ''
    if (lud16 && /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(lud16)) {
      const [name, domain] = lud16.toLowerCase().split('@')
      url = `https://${domain}/.well-known/lnurlp/${encodeURIComponent(name)}`
    } else if (lud06) {
      const decoded = decodeLud06(lud06)
      if (decoded && /^https:\/\//i.test(decoded)) url = decoded
    }
    if (!url) return null
    try {
      const data = await fetchJson<Record<string, unknown>>(url)
      if (typeof data.callback !== 'string' || !/^https:\/\//i.test(data.callback)) return null
      const minSendable = Number(data.minSendable ?? 0)
      const maxSendable = Number(data.maxSendable ?? 0)
      if (!Number.isFinite(minSendable) || !Number.isFinite(maxSendable) || maxSendable <= 0) return null
      const allowsNostr = data.allowsNostr === true
      const nostrPubkey = typeof data.nostrPubkey === 'string' && HEX64_RE.test(data.nostrPubkey.toLowerCase())
        ? data.nostrPubkey.toLowerCase()
        : null
      const info: LnurlPayInfo = {
        url,
        callback: data.callback,
        minSendable: Math.max(0, Math.floor(minSendable)),
        maxSendable: Math.floor(maxSendable),
        allowsNostr,
        nostrPubkey,
        ...(typeof data.metadata === 'string' ? { metadata: data.metadata } : {}),
      }
      this.lnurlCache.set(pk, { info, at: Date.now() })
      return info
    } catch {
      this.lnurlCache.set(pk, { info: null, at: Date.now() })
      return null
    }
  }

  async createZapInvoice(input: {
    recipientPubkey: string
    amountSats: number
    comment?: string
    eventId?: string
    eventKind?: number
    eventTags?: string[][]
    relays?: string[]
  }): Promise<ZapInvoiceResult> {
    if (!this.nostr.pubkey.value) throw new Error('No Nostr identity available')
    const recipient = input.recipientPubkey.toLowerCase()
    if (!HEX64_RE.test(recipient)) throw new Error('Invalid zap recipient public key')
    const amountSats = Math.floor(Number(input.amountSats))
    if (!Number.isFinite(amountSats) || amountSats <= 0) throw new Error('Enter a positive zap amount in sats')
    const amountMsats = amountSats * 1000
    const lnurl = await this.resolveLnurl(recipient)
    if (!lnurl) throw new Error('Recipient has no valid LNURL-pay Lightning address')
    if (!lnurl.allowsNostr || !lnurl.nostrPubkey) throw new Error('Recipient Lightning endpoint does not support NIP-57 Zaps')
    if (amountMsats < lnurl.minSendable || amountMsats > lnurl.maxSendable) {
      throw new Error(
        `Amount must be between ${Math.ceil(lnurl.minSendable / 1000)} and ${Math.floor(lnurl.maxSendable / 1000)} sats for this recipient`,
      )
    }
    const relays = (input.relays?.length ? input.relays : this.nostr.writeRelayUrls()).slice(0, 8)
    const comment = clean(input.comment ?? '', 300)
    let template: EventTemplate
    if (input.eventId) {
      const existingEvent = await this.nostr.fetchEvents({ ids: [input.eventId], limit: 1 }, { timeoutMs: 2500 }).catch(() => [] as Event[])
      const found = existingEvent.find((e) => e.id === input.eventId)
      const eventForZap = found ?? {
        id: input.eventId,
        kind: input.eventKind ?? 1,
        pubkey: recipient,
        created_at: 0,
        tags: input.eventTags ?? [],
        content: '',
        sig: '',
      }
      template = makeZapRequest({
        event: eventForZap as Event,
        amount: amountMsats,
        comment,
        relays,
      }) as EventTemplate
    } else {
      template = makeZapRequest({ pubkey: recipient, amount: amountMsats, comment, relays }) as EventTemplate
    }
    // NIP-57 recommends (optionally) the bech32-encoded lnurl pay URL tag.
    let encodedLnurl = ''
    try {
      encodedLnurl = bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(lnurl.url)), 1500)
    } catch {
      encodedLnurl = ''
    }
    if (encodedLnurl) template.tags = [...template.tags, ['lnurl', encodedLnurl]]
    const zapRequest = (await this.nostr.signTemplateAsync(template)) as Event
    const validationError = validateZapRequest(JSON.stringify(zapRequest))
    if (validationError) throw new Error(`Invalid zap request: ${validationError}`)
    const callbackUrl = new URL(lnurl.callback)
    callbackUrl.searchParams.set('amount', String(amountMsats))
    callbackUrl.searchParams.set('nostr', JSON.stringify(zapRequest))
    if (encodedLnurl) callbackUrl.searchParams.set('lnurl', encodedLnurl)
    const invoiceRes = await fetchJson<{ pr?: unknown; status?: unknown; reason?: unknown }>(callbackUrl.toString())
    if (typeof invoiceRes.pr !== 'string' || invoiceRes.pr.length < 50) {
      throw new Error(typeof invoiceRes.reason === 'string' ? invoiceRes.reason : 'LNURL endpoint did not return a valid invoice')
    }
    if (typeof invoiceRes.status === 'string' && invoiceRes.status === 'ERROR') {
      throw new Error(typeof invoiceRes.reason === 'string' ? invoiceRes.reason : 'LNURL endpoint rejected the invoice request')
    }
    // Sanity check invoice amount when decodable.
    const decodedSats = getSatoshisAmountFromBolt11(invoiceRes.pr)
    if (decodedSats > 0 && decodedSats !== amountSats) {
      throw new Error(`Lightning invoice amount (${decodedSats} sats) does not match requested amount (${amountSats} sats)`)
    }
    return {
      invoice: invoiceRes.pr,
      zapRequest,
      lnurl,
      amountSats,
      comment,
      target: {
        type: input.eventId ? 'event' : 'profile',
        pubkey: recipient,
        ...(input.eventId ? { eventId: input.eventId } : {}),
      },
    }
  }

  /** Pay a BOLT11 invoice using an injected WebLN wallet; returns the wallet response. */
  async payWithWebLn(invoice: string): Promise<{ preimage: string | null }> {
    const webln = (globalThis as unknown as { webln?: { sendPayment?: (pr: string) => Promise<{ preimage?: string }> } }).webln
    if (!webln?.sendPayment) throw new Error('No WebLN wallet is connected; pay the invoice with an external Lightning wallet')
    if (!invoice) throw new Error('Missing Lightning invoice')
    const result = await webln.sendPayment(invoice)
    if (!result || typeof result.preimage !== 'string' || !result.preimage) {
      throw new Error('Lightning wallet did not return a payment preimage; zap is not confirmed')
    }
    return { preimage: result.preimage }
  }

  /**
   * NIP-57 Appendix F validation: receipt signer equals the recipient LNURL
   * provider nostrPubkey, invoice amount matches the embedded zap request and
   * (when a zap request carries lnurl) it matches the recipient endpoint.
   */
  async verifyReceiptWithEndpoint(receipt: ZapReceiptRecord, recipientPubkey: string): Promise<{ valid: boolean; error: string }> {
    const lnurl = await this.resolveLnurl(recipientPubkey)
    if (!lnurl) return { valid: false, error: 'Recipient has no LNURL endpoint to verify this receipt' }
    if (!lnurl.nostrPubkey) return { valid: false, error: 'Recipient LNURL endpoint has no nostrPubkey' }
    if (receipt.event.pubkey.toLowerCase() !== lnurl.nostrPubkey) {
      return { valid: false, error: 'Zap receipt signer does not match the recipient LNURL nostrPubkey' }
    }
    const description = receipt.event.tags.find((t) => t[0] === 'description')?.[1] ?? ''
    let zr: Record<string, unknown>
    try {
      zr = JSON.parse(description) as Record<string, unknown>
    } catch {
      return { valid: false, error: 'Malformed embedded zap request' }
    }
    const zrLnurl = Array.isArray(zr.tags)
      ? (zr.tags as string[][]).find((t) => t[0] === 'lnurl')?.[1]
      : undefined
    if (zrLnurl) {
      let decoded: string | null = null
      try {
        const { words } = bech32.decode(zrLnurl as `${string}1${string}`, 1500)
        decoded = new TextDecoder().decode(bech32.fromWords(words))
      } catch {
        decoded = null
      }
      if (decoded && decoded !== lnurl.url) return { valid: false, error: 'Zap request lnurl does not match the recipient endpoint' }
    }
    const invoiceSats = getSatoshisAmountFromBolt11(receipt.bolt11)
    if (invoiceSats > 0 && receipt.amountSats > 0 && invoiceSats !== receipt.amountSats) {
      return { valid: false, error: 'Bolt11 invoice amount does not match zap request amount' }
    }
    return { valid: true, error: '' }
  }

  async waitForReceipt(eventId: string, zapRequestId: string, opts: { timeoutMs?: number } = {}): Promise<ZapReceiptRecord | null> {
    const deadline = Date.now() + Math.min(opts.timeoutMs ?? 15000, 60000)
    while (Date.now() < deadline) {
      const records = this.receipts[eventId.toLowerCase()] ?? []
      const found = records.find((r) => {
        try {
          const description = r.event.tags.find((t) => t[0] === 'description')?.[1]
          const zr = description ? (JSON.parse(description) as Event) : null
          return zr?.id === zapRequestId
        } catch {
          return false
        }
      })
      if (found) return found
      await new Promise((r) => setTimeout(r, 500))
      try {
        const events = await this.nostr.fetchEvents({ kinds: [KINDS.ZAP_RECEIPT], '#e': [eventId], limit: 50 }, { timeoutMs: 2500 })
        for (const event of events) await this.indexReceipt(event)
      } catch {
        /* retry until timeout */
      }
    }
    return null
  }

  async fetchReceiptsForEvent(eventId: string): Promise<ZapReceiptRecord[]> {
    const id = eventId.toLowerCase()
    if (!HEX64_RE.test(id)) return []
    this.loading.value = true
    try {
      const events = await this.nostr.fetchEvents({ kinds: [KINDS.ZAP_RECEIPT], '#e': [id], limit: 150 }, { timeoutMs: 4000 })
      for (const event of events) await this.indexReceipt(event, false)
    } catch {
      /* return cached */
    } finally {
      this.loading.value = false
    }
    return this.receipts[id] ?? []
  }

  async fetchReceiptsForProfile(pubkey: string): Promise<ZapReceiptRecord[]> {
    const pk = pubkey.toLowerCase()
    if (!HEX64_RE.test(pk)) return []
    this.loading.value = true
    try {
      const events = await this.nostr.fetchEvents({ kinds: [KINDS.ZAP_RECEIPT], '#p': [pk], limit: 150 }, { timeoutMs: 4000 })
      for (const event of events) await this.indexReceipt(event, false)
    } catch {
      /* cached */
    } finally {
      this.loading.value = false
    }
    return this.profileReceipts[pk] ?? []
  }

  private async indexReceipt(event: Event, persistView = true): Promise<boolean> {
    if (!event || event.kind !== KINDS.ZAP_RECEIPT) return false
    if (this.seenReceiptIds.has(event.id)) return true
    try {
      if (!verifySignedEvent(event)) return false
    } catch {
      return false
    }
    const descriptionRaw = event.tags.find((t) => t[0] === 'description')?.[1]
    if (!descriptionRaw) return false
    const validationError = validateZapRequest(descriptionRaw)
    if (validationError) return false
    let zr: Event
    try {
      zr = JSON.parse(descriptionRaw) as Event
    } catch {
      return false
    }
    if (zr.kind !== KINDS.ZAP_REQUEST) return false
    const amountTag = zr.tags.find((t) => t[0] === 'amount')?.[1]
    const amountMsats = amountTag && /^\d+$/.test(amountTag) ? Number(amountTag) : 0
    if (!Number.isFinite(amountMsats) || amountMsats <= 0) return false
    const bolt11 = event.tags.find((t) => t[0] === 'bolt11')?.[1] ?? ''
    if (!bolt11) return false
    const pTag = zr.tags.find((t) => t[0] === 'p')?.[1]?.toLowerCase()
    if (!pTag || !HEX64_RE.test(pTag)) return false
    const receiptP = event.tags.filter((t) => t[0] === 'p').map((t) => t[1]?.toLowerCase())
    if (!receiptP.includes(pTag)) return false
    const zrE = zr.tags.find((t) => t[0] === 'e')?.[1]?.toLowerCase()
    const receiptE = event.tags.find((t) => t[0] === 'e')?.[1]?.toLowerCase()
    if (zrE && receiptE && zrE !== receiptE) return false
    if (zrE && !receiptE) return false
    if (receiptE && !zrE) return false
    const zrA = zr.tags.find((t) => t[0] === 'a')?.[1]
    const receiptA = event.tags.find((t) => t[0] === 'a')?.[1]
    if (zrA && receiptA && zrA !== receiptA) return false
    const senderTag = event.tags.find((t) => t[0] === 'P')?.[1]?.toLowerCase()
    if (senderTag && zr.pubkey?.toLowerCase() && senderTag !== zr.pubkey.toLowerCase()) return false
    const decodedSats = getSatoshisAmountFromBolt11(bolt11)
    if (decodedSats > 0 && Math.round(amountMsats / 1000) > 0 && decodedSats !== Math.round(amountMsats / 1000)) {
      return false
    }
    // NIP-57 Appendix F: when the recipient LNURL endpoint is resolvable, the
    // receipt signer MUST equal its advertised nostrPubkey.
    const lnurlInfo = await this.resolveLnurl(pTag).catch(() => null)
    if (lnurlInfo) {
      if (!lnurlInfo.allowsNostr || !lnurlInfo.nostrPubkey) return false
      if (event.pubkey.toLowerCase() !== lnurlInfo.nostrPubkey) return false
    }
    const receipt: ZapReceiptRecord = {
      id: event.id,
      eventId: (receiptE ?? zrE ?? null),
      recipientPubkey: pTag,
      senderPubkey: zr.pubkey?.toLowerCase() ?? null,
      amountMsats,
      amountSats: Math.round(amountMsats / 1000),
      comment: clean(zr.content ?? '', 300),
      bolt11,
      createdAt: event.created_at * 1000,
      event,
    }
    this.seenReceiptIds.add(event.id)
    if (this.seenReceiptIds.size > 5000) {
      const first = this.seenReceiptIds.values().next().value
      if (first) this.seenReceiptIds.delete(first)
    }
    this.receiptById.set(receipt.id, receipt)
    if (receipt.eventId) {
      const list = this.receipts[receipt.eventId] ?? []
      if (!list.some((r) => r.id === receipt.id)) list.push(receipt)
      this.receipts[receipt.eventId] = list
    }
    const prof = this.profileReceipts[receipt.recipientPubkey] ?? []
    if (!prof.some((r) => r.id === receipt.id)) prof.push(receipt)
    this.profileReceipts[receipt.recipientPubkey] = prof
    if (persistView) this.revision.value++
    return true
  }

  summaryForEvent(eventId: string): ZapSummary {
    void this.revision.value
    return this.summarize(eventId.toLowerCase(), this.receipts[eventId.toLowerCase()] ?? [])
  }

  summaryForProfile(pubkey: string): ZapSummary {
    void this.revision.value
    const pk = pubkey.toLowerCase()
    return this.summarize(pk, this.profileReceipts[pk] ?? [])
  }

  private summarize(targetId: string, records: ZapReceiptRecord[]): ZapSummary {
    const sorted = [...records].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    return {
      targetId,
      totalSats: records.reduce((sum, r) => sum + r.amountSats, 0),
      count: records.length,
      recent: sorted.slice(0, 10).map((r) => ({
        senderPubkey: r.senderPubkey,
        amountSats: r.amountSats,
        comment: r.comment,
        createdAt: r.createdAt,
        receiptId: r.id,
      })),
    }
  }
}

export const zapService = new ZapService(defaultNostr)
