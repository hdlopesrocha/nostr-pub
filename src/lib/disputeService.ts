/**
 * Dispute / arbitration coordination service.
 *
 * Evidence, communication and arbitrator decisions travel via NIP-04
 * encrypted DMs between the buyer, seller and selected arbitrator. Only the
 * minimal dispute/arbitration actions are published publicly through escrow
 * protocol events (kind 1074), and they never contain evidence details.
 */
import { ref, watch } from 'vue'
import type { Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag } from './protocol'
import { describeError } from './ui'
import { orderService } from './orderService'
import { escrowService } from './escrowService'
import {
  DISPUTE_REASON_LABELS,
  hashEvidence,
  newDisputeId,
  normalizeDisputeMessage,
  normalizeDisputeRecord,
  serializeDisputeMessage,
  validateDisputeActor,
  type DisputeAttachment,
  type DisputeMessage,
  type DisputeMessageRecord,
  type DisputeReason,
  type DisputeRecord,
} from './disputeProtocol'
import { buildDmTemplate, dmPeerForEvent, normalizePubkeyInput } from './messengerProtocol'
import type { OrderRecordV2 } from './orderProtocol'
import { platformModerationService } from './platformModerationService'

export function disputeStorageKey(pubkey: string): string {
  return `nw.v1.disputes.v2.${pubkey || 'guest'}`
}

export interface EvidenceAttachmentInput {
  name: string
  mime: string
  size: number
  dataUrl?: string
}

export class DisputeService {
  readonly records = ref<DisputeRecord[]>([])

  private readonly nostr: NostrService
  private map = new Map<string, DisputeRecord>()
  private seenEvents = new Set<string>()
  private unsub: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private stopEscrowWatch: (() => void) | null = null
  private started = false
  private loadedFor = ''
  private hashtag = ''

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.load()
    this.resubscribe()
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.load()
        this.resubscribe()
      },
    )
    this.stopEscrowWatch = watch(
      () => escrowService.records.value.map((r) => `${r.orderId}:${r.state.status}:${r.state.disputed}:${r.state.arbitrationDecision ?? ''}`).join(','),
      () => this.syncFromEscrow(),
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopIdentityWatch?.()
    this.stopEscrowWatch?.()
  }

  private storageKey(): string {
    return disputeStorageKey(this.nostr.pubkey.value)
  }

  load(): void {
    this.loadedFor = this.nostr.pubkey.value
    this.map.clear()
    try {
      if (typeof localStorage === 'undefined' || !this.nostr.pubkey.value) {
        this.publish()
        return
      }
      const raw = localStorage.getItem(this.storageKey())
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const record = normalizeDisputeRecord(item)
            if (record) this.map.set(record.disputeId, record)
          }
        }
      }
    } catch {
      /* ignore corrupt storage */
    }
    this.publish()
  }

  private persist(): void {
    if (!this.nostr.pubkey.value || this.loadedFor !== this.nostr.pubkey.value) return
    try {
      if (typeof localStorage === 'undefined') return
      localStorage.setItem(this.storageKey(), JSON.stringify([...this.map.values()]))
    } catch {
      /* storage may be unavailable */
    }
  }

  private publish(): void {
    this.records.value = [...this.map.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.disputeId.localeCompare(b.disputeId))
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    const me = this.nostr.pubkey.value
    if (!this.started || !me) return
    this.hashtag = this.nostr.hashtag.value
    const hashtag = this.hashtag
    this.unsub = this.nostr.subscribe(
      [
        { kinds: [KINDS.DM], '#p': [me], '#t': [hashtag] },
        { kinds: [KINDS.DM], authors: [me], '#t': [hashtag] },
      ],
      {
        onevent: (event) => this.onEvent(event),
      },
    )
  }

  private onEvent(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    const me = this.nostr.pubkey.value
    if (!me || this.seenEvents.has(event.id)) return
    const peer = dmPeerForEvent(event, me)
    if (!peer) return
    let plaintext: string
    try {
      plaintext = this.nostr.decryptDm(peer, event.content)
    } catch {
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(plaintext)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object' || (parsed as Record<string, unknown>).type !== 'dispute-message') return
    let message: DisputeMessage
    try {
      message = normalizeDisputeMessage(parsed)
    } catch {
      return
    }
    this.seenEvents.add(event.id)
    if (message.actorPubkey !== peer.toLowerCase()) {
      this.nostr.log('warn', 'disputes', 'Ignored dispute message with actor/signer mismatch')
      return
    }
    this.receiveMessage(message, event.id, peer, event.created_at * 1000)
  }

  private receiveMessage(message: DisputeMessage, eventId: string, peer: string, receivedAt: number): void {
    let record = this.map.get(message.disputeId)
    const order = orderService.get(message.orderId)
    const orderRole = order?.role ?? null
    if (!record) {
      if (!order) return
      const snapshot = order.snapshot
      if (
        message.actorPubkey !== snapshot.buyerPubkey &&
        message.actorPubkey !== snapshot.sellerPubkey &&
        message.actorPubkey !== snapshot.arbitrator.pubkey
      ) {
        return
      }
      record = {
        disputeId: message.disputeId,
        orderId: snapshot.orderId,
        buyerPubkey: snapshot.buyerPubkey,
        sellerPubkey: snapshot.sellerPubkey,
        arbitratorPubkey: snapshot.arbitrator.pubkey,
        openedBy: message.actorPubkey,
        reason: 'other',
        description: message.kind === 'message' ? message.text : '',
        status: 'open',
        decision: null,
        openedAt: message.at,
        updatedAt: message.at,
        messages: [],
      }
      this.map.set(record.disputeId, record)
    }
    if (
      !validateDisputeActor(message, {
        buyerPubkey: record.buyerPubkey,
        sellerPubkey: record.sellerPubkey,
        arbitratorPubkey: record.arbitratorPubkey,
      })
    ) {
      return
    }
    if (record.messages.some((entry) => entry.eventId === eventId || entry.id === message.disputeId + ':' + message.at)) return
    const entry: DisputeMessageRecord = {
      ...message,
      id: eventId,
      eventId,
      fromMe: false,
      peerPubkey: peer,
      receivedAt,
    }
    record.messages.push(entry)
    record.messages.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    if (message.kind === 'decision' && message.decision) {
      record.decision = message.decision
      record.status = 'resolved'
    }
    record.updatedAt = Math.max(record.updatedAt, receivedAt)
    orderService.addOrderTimeline(record.orderId, {
      id: `dispute-dm-${eventId}`,
      at: message.at,
      kind: message.kind === 'decision' ? 'arbitrator_decision' : 'dispute',
      title:
        message.kind === 'evidence'
          ? 'Encrypted evidence submitted'
          : message.kind === 'decision'
            ? `Arbitrator decision received: ${message.decision}`
            : 'Encrypted dispute message received',
      detail: `From ${message.actorPubkey.slice(0, 16)}… · evidence stays encrypted via Nostr DM`,
      actorPubkey: message.actorPubkey,
    })
    this.persist()
    this.publish()
    void orderRole
  }

  private syncFromEscrow(): void {
    for (const record of this.map.values()) {
      const escrow = escrowService.recordFor(record.orderId)
      if (!escrow) continue
      let changed = false
      if (escrow.state.arbitrationAccepted && record.status === 'open') {
        record.status = 'under_arbitration'
        changed = true
      }
      if (escrow.state.arbitrationDecision && record.status !== 'resolved') {
        record.status = 'resolved'
        record.decision = escrow.state.arbitrationDecision
        changed = true
      }
      if (escrow.state.released && !record.decision) {
        record.status = 'resolved'
        record.decision = 'release'
        changed = true
      }
      if (escrow.state.refunded && !record.decision) {
        record.status = 'resolved'
        record.decision = 'refund'
        changed = true
      }
      if (changed) {
        record.updatedAt = Date.now()
        this.persist()
        this.publish()
      }
    }
  }

  list(): DisputeRecord[] {
    return this.records.value
  }

  get(disputeId: string): DisputeRecord | undefined {
    return this.map.get(disputeId)
  }

  forOrder(orderId: string): DisputeRecord | undefined {
    return this.records.value.find((record) => record.orderId === orderId)
  }

  forArbitrator(pubkey = this.nostr.pubkey.value): DisputeRecord[] {
    return this.records.value.filter((record) => record.arbitratorPubkey === pubkey)
  }

  private async sendMessageTo(peer: string, message: DisputeMessage, label: string): Promise<DisputeMessageRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const ciphertext = this.nostr.encryptDm(peer, serializeDisputeMessage(message))
    const template = buildDmTemplate(ciphertext, {
      recipient: peer,
      hashtag: normalizeHashtag(this.nostr.hashtag.value),
    })
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, label)
    if (res.ok === 0) throw new Error('No relay accepted the encrypted dispute message — check Settings → Relays')
    this.seenEvents.add(event.id)
    const record: DisputeMessageRecord = {
      ...message,
      id: event.id,
      eventId: event.id,
      fromMe: true,
      peerPubkey: peer,
      receivedAt: Date.now(),
    }
    return record
  }

  private async broadcastDisputeMessage(
    record: DisputeRecord,
    input: { kind: DisputeMessage['kind']; text: string; attachments?: DisputeAttachment[]; decision?: 'release' | 'refund' },
  ): Promise<DisputeMessageRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const participants = [record.buyerPubkey, record.sellerPubkey, record.arbitratorPubkey].filter(
      (pubkey) => pubkey !== me,
    )
    if (!participants.length) throw new Error('No dispute participants to message')
    const message: DisputeMessage = normalizeDisputeMessage({
      v: 1,
      type: 'dispute-message',
      orderId: record.orderId,
      disputeId: record.disputeId,
      kind: input.kind,
      actorPubkey: me,
      text: input.text,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.decision ? { decision: input.decision } : {}),
      at: Date.now(),
    })
    let firstRecord: DisputeMessageRecord | null = null
    for (const peer of participants) {
      const sent = await this.sendMessageTo(peer, message, `dispute ${record.disputeId} → ${peer.slice(0, 8)}…`)
      if (!firstRecord) firstRecord = sent
    }
    const stored: DisputeMessageRecord = firstRecord as DisputeMessageRecord
    record.messages.push(stored)
    record.messages.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    if (input.kind === 'decision' && input.decision) {
      record.decision = input.decision
      record.status = 'resolved'
    }
    record.updatedAt = Date.now()
    this.persist()
    this.publish()
    return stored
  }

  /**
   * Open a dispute for a funded order and coordinate it with the selected
   * arbitrator. Only a generic reason label is published; details stay in
   * encrypted DMs.
   */
  async openDispute(orderId: string, reason: DisputeReason, description = ''): Promise<DisputeRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const order = orderService.get(orderId)
    if (!order) throw new Error('Order not found — sync your orders first')
    const snapshot = order.snapshot
    if (me !== snapshot.buyerPubkey && me !== snapshot.sellerPubkey) {
      throw new Error('Only the buyer or seller can open a dispute')
    }
    if (this.forOrder(orderId)) throw new Error('A dispute already exists for this order')
    const escrow = escrowService.recordFor(orderId)
    if (!escrow?.matched) throw new Error('Escrow contract must be active before opening a dispute')
    await escrowService.disputeEscrow(orderId, DISPUTE_REASON_LABELS[reason])
    const disputeId = newDisputeId()
    const record: DisputeRecord = {
      disputeId,
      orderId,
      buyerPubkey: snapshot.buyerPubkey,
      sellerPubkey: snapshot.sellerPubkey,
      arbitratorPubkey: snapshot.arbitrator.pubkey,
      openedBy: me,
      reason,
      description: description.trim().slice(0, 2000),
      status: 'open',
      decision: null,
      openedAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
    }
    this.map.set(disputeId, record)
    const text = description.trim()
      ? `${DISPUTE_REASON_LABELS[reason]}: ${description.trim()}`
      : DISPUTE_REASON_LABELS[reason]
    try {
      await this.broadcastDisputeMessage(record, { kind: 'message', text })
    } catch (err) {
      this.nostr.log('warn', 'disputes', `Dispute opened but encrypted notification failed: ${describeError(err)}`)
    }
    orderService.addOrderTimeline(orderId, {
      id: `dispute-open-${disputeId}`,
      at: record.openedAt,
      kind: 'dispute',
      title: `Dispute opened: ${DISPUTE_REASON_LABELS[reason]}`,
      detail: `Encrypted details sent to seller and arbitrator ${snapshot.arbitrator.pubkey.slice(0, 16)}…`,
      actorPubkey: me,
    })
    this.persist()
    this.publish()
    return record
  }

  async submitEvidence(
    orderId: string,
    text: string,
    attachments: EvidenceAttachmentInput[] = [],
  ): Promise<DisputeMessageRecord> {
    const record = this.forOrder(orderId)
    if (!record) throw new Error('No dispute found for this order')
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    if (record.status === 'resolved') throw new Error('This dispute is already resolved')
    const trimmed = text.trim().slice(0, 4000)
    if (!trimmed && !attachments.length) throw new Error('Enter evidence text or attach a file')
    const normalizedAttachments: DisputeAttachment[] = []
    const hashes: string[] = []
    for (const raw of attachments.slice(0, 6)) {
      if (!raw.dataUrl) throw new Error('Evidence attachment payload is missing')
      const attachment: DisputeAttachment = {
        name: raw.name.slice(0, 120),
        mime: raw.mime.slice(0, 80),
        size: raw.size,
        sha256: hashEvidence(raw.dataUrl),
        dataUrl: raw.dataUrl,
      }
      normalizedAttachments.push(attachment)
      hashes.push(attachment.sha256)
    }
    if (trimmed) hashes.unshift(hashEvidence(trimmed))
    const sent = await this.broadcastDisputeMessage(record, {
      kind: 'evidence',
      text: trimmed,
      ...(normalizedAttachments.length ? { attachments: normalizedAttachments } : {}),
    })
    if (hashes.length) sent.evidenceHashes = hashes
    this.persist()
    orderService.addOrderTimeline(orderId, {
      id: `evidence-${sent.id}`,
      at: sent.at,
      kind: 'dispute',
      title: 'Encrypted evidence submitted',
      detail: `${normalizedAttachments.length} attachment(s) · shared privately with dispute participants`,
      actorPubkey: me,
    })
    return sent
  }

  async sendDisputeMessage(orderId: string, text: string): Promise<DisputeMessageRecord> {
    const record = this.forOrder(orderId)
    if (!record) throw new Error('No dispute found for this order')
    const trimmed = text.trim().slice(0, 4000)
    if (!trimmed) throw new Error('Enter a message')
    return this.broadcastDisputeMessage(record, { kind: 'message', text: trimmed })
  }

  /** Arbitrator accepts the open dispute. */
  async acceptArbitration(orderId: string): Promise<DisputeRecord> {
    const record = this.forOrder(orderId)
    if (!record) throw new Error('No dispute found for this order')
    const me = this.nostr.pubkey.value
    if (me !== record.arbitratorPubkey) throw new Error('Only the selected arbitrator can accept this dispute')
    await escrowService.acceptArbitration(orderId)
    record.status = 'under_arbitration'
    record.updatedAt = Date.now()
    this.persist()
    this.publish()
    await this.broadcastDisputeMessage(record, {
      kind: 'message',
      text: 'The arbitrator accepted this dispute and is reviewing the evidence.',
    }).catch(() => undefined)
    return record
  }

  /** Arbitrator issues the on-chain release/refund decision. */
  async decideDispute(orderId: string, decision: 'release' | 'refund', reason = ''): Promise<DisputeRecord> {
    const record = this.forOrder(orderId)
    if (!record) throw new Error('No dispute found for this order')
    const me = this.nostr.pubkey.value
    if (me !== record.arbitratorPubkey) throw new Error('Only the selected arbitrator can decide this dispute')
    platformModerationService.assertDisputeDecisionAllowed(orderId, decision, 'dispute')
    await escrowService.decideArbitration(orderId, decision, reason.slice(0, 300))
    record.status = 'resolved'
    record.decision = decision
    record.updatedAt = Date.now()
    this.persist()
    this.publish()
    await this.broadcastDisputeMessage(record, {
      kind: 'decision',
      decision,
      text: reason.trim() || (decision === 'release' ? 'Arbitrator decision: release funds to seller' : 'Arbitrator decision: refund buyer'),
    }).catch((err) => this.nostr.log('warn', 'disputes', `Could not DM decision: ${describeError(err)}`))
    orderService.addOrderTimeline(orderId, {
      id: `arbitration-decision-${record.disputeId}`,
      at: Date.now(),
      kind: 'arbitrator_decision',
      title: `Arbitrator decided: ${decision}`,
      detail: reason.trim() || undefined,
      actorPubkey: me,
    })
    return record
  }
}

export const disputeService = new DisputeService(defaultNostr)
void normalizePubkeyInput
