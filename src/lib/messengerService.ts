/**
 * Nostr messenger service: NIP-04 direct messages, local + relay-synced
 * contacts (kind 3) and encrypted room invitations. Reactive refs feed the
 * Messenger tab; the same methods back the `window.NostrWebRTC.messenger` API.
 */
import { reactive, ref, watch } from 'vue'
import { nip19, type Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag, nowSec } from './protocol'
import {
  MESSENGER_LIMITS,
  buildContactListTemplate,
  buildDmTemplate,
  cleanContactName,
  contactNpub,
  dmPeerForEvent,
  normalizeCallSignal,
  normalizeContactInputs,
  normalizePubkeyInput,
  normalizeRoomInvite,
  parseContactListEvent,
  parseDmContent,
  serializeCallSignal,
  serializeRoomInvite,
  type CallSignal,
  type ContactInput,
  type RoomInvite,
} from './messengerProtocol'
import {
  normalizeEscrowRequestPayload,
  serializeEscrowRequest,
  type EscrowRequestPayload,
} from './escrowProtocol'
import { describeError } from './ui'

export interface ContactRecord {
  pubkey: string
  npub: string
  name: string
}

export type MessageStatus = 'sending' | 'sent' | 'failed'

export interface MessengerMessage {
  /** Nostr event id (also the optimistic id before relay confirmation). */
  id: string
  peerPubkey: string
  peerNpub: string
  fromMe: boolean
  kind: 'text' | 'invite'
  /** Display text, or “WebRTC invite · <title>” for invitations. */
  text: string
  invite?: RoomInvite
  ts: number
  status: MessageStatus
}

export interface ConversationSummary {
  peerPubkey: string
  peerNpub: string
  name: string
  lastMessage: MessengerMessage
  lastTs: number
  unread: number
}

/** Encrypted call control event (kept out of the visible DM thread). */
export interface CallSignalRecord {
  id: string
  peerPubkey: string
  peerNpub: string
  fromMe: boolean
  signal: CallSignal
  ts: number
}

/** Encrypted self-escrow request DM (kept out of the visible DM thread). */
export interface EscrowRequestRecord {
  id: string
  peerPubkey: string
  peerNpub: string
  fromMe: boolean
  request: EscrowRequestPayload
  ts: number
}

export function contactsStorageKey(pubkey: string): string {
  return `nw.v1.contacts.${pubkey}`
}

export function readStateStorageKey(pubkey: string): string {
  return `nw.v1.messenger.read.${pubkey}`
}

interface StoredContacts {
  contacts: ContactInput[]
  updatedAt: number
}

export function loadStoredContactsRecord(pubkey: string): StoredContacts | null {
  if (!pubkey) return null
  try {
    const raw = localStorage.getItem(contactsStorageKey(pubkey))
    if (!raw) return null
    const parsed = JSON.parse(raw) as { contacts?: unknown; updatedAt?: unknown }
    if (!parsed || typeof parsed !== 'object') return null
    return {
      contacts: normalizeContactInputs(parsed.contacts),
      updatedAt:
        typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
    }
  } catch {
    return null
  }
}

function toContactRecords(inputs: ContactInput[]): ContactRecord[] {
  return inputs.map((c) => ({ pubkey: c.pubkey, npub: contactNpub(c.pubkey), name: c.name }))
}

export class MessengerService {
  readonly contacts = ref<ContactRecord[]>([])
  readonly messages = ref<MessengerMessage[]>([])
  readonly callSignals = ref<CallSignalRecord[]>([])
  readonly escrowRequests = ref<EscrowRequestRecord[]>([])
  readonly readAt = reactive<Record<string, number>>({})
  readonly loading = ref(true)

  private readonly nostr: NostrService
  private messageMap = new Map<string, MessengerMessage>()
  private callSignalMap = new Map<string, CallSignalRecord>()
  private escrowRequestMap = new Map<string, EscrowRequestRecord>()
  private contactsUpdatedAt = 0
  private lastContactEventSec = 0
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private started = false
  private hashtag = ''

  constructor(nostr: NostrService) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.hashtag = this.nostr.hashtag.value
    this.loadLocalState()
    this.resubscribe()
    this.stopWatch = watch(
      () => `${this.nostr.hashtag.value}|${this.nostr.relays.value.join(',')}`,
      () => {
        this.hashtag = this.nostr.hashtag.value
        this.resubscribe()
      },
    )
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.loadLocalState()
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
    this.stopIdentityWatch?.()
  }

  refresh(): void {
    this.resubscribe()
  }

  private loadLocalState(): void {
    const me = this.nostr.pubkey.value
    const stored = loadStoredContactsRecord(me)
    this.contacts.value = toContactRecords(stored?.contacts ?? [])
    this.contactsUpdatedAt = stored?.updatedAt ?? 0
    this.lastContactEventSec = Math.floor(this.contactsUpdatedAt / 1000)
    // Read markers
    for (const key of Object.keys(this.readAt)) delete this.readAt[key]
    try {
      const raw = me ? localStorage.getItem(readStateStorageKey(me)) : null
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        if (parsed && typeof parsed === 'object') {
          for (const [peer, value] of Object.entries(parsed)) {
            if (/^[0-9a-f]{64}$/.test(peer) && typeof value === 'number' && Number.isFinite(value)) {
              this.readAt[peer] = value
            }
          }
        }
      }
    } catch {
      /* ignore corrupted read markers */
    }
  }

  private clearMessages(): void {
    this.messageMap.clear()
    this.messages.value = []
    this.callSignalMap.clear()
    this.callSignals.value = []
    this.escrowRequestMap.clear()
    this.escrowRequests.value = []
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.clearMessages()
    this.loading.value = true
    if (!this.started) return
    const me = this.nostr.pubkey.value
    if (!me) return
    const hashtag = this.hashtag = this.nostr.hashtag.value
    this.nostr.log('info', 'messenger', `Subscribing to NIP-04 DMs and contacts on #${hashtag}`)
    this.unsub = this.nostr.subscribe(
      [
        { kinds: [KINDS.DM], '#p': [me], '#t': [hashtag] },
        { kinds: [KINDS.DM], authors: [me], '#t': [hashtag] },
        { kinds: [KINDS.CONTACTS], authors: [me], '#t': [hashtag] },
      ],
      {
        onevent: (event) => this.onEvent(event),
        oneose: () => {
          this.loading.value = false
        },
        onclose: (reasons) => {
          this.loading.value = false
          if (reasons.length) this.nostr.log('warn', 'messenger', `Messenger subscription closed on ${reasons.length} relay(s)`)
        },
      },
    )
  }

  private onEvent(event: Event): void {
    try {
      if (event.kind === KINDS.DM) this.indexDm(event)
      else if (event.kind === KINDS.CONTACTS) this.indexContactList(event)
    } catch (err) {
      this.nostr.log('warn', 'messenger', `Ignored malformed messenger event: ${describeError(err)}`)
    }
  }

  private indexContactList(event: Event): void {
    const me = this.nostr.pubkey.value
    if (!me || event.pubkey !== me) return
    if (!hasHashtag(event, this.hashtag)) return
    let inputs: ContactInput[]
    try {
      inputs = parseContactListEvent(event)
    } catch {
      return
    }
    const remoteAt = event.created_at * 1000
    this.lastContactEventSec = Math.max(this.lastContactEventSec, event.created_at)
    if (remoteAt < this.contactsUpdatedAt) return
    this.contacts.value = toContactRecords(inputs)
    this.contactsUpdatedAt = remoteAt
    this.persistContacts()
  }

  private indexDm(event: Event): void {
    const me = this.nostr.pubkey.value
    if (!me) return
    if (!hasHashtag(event, this.hashtag)) return
    const peer = dmPeerForEvent(event, me)
    if (!peer) return
    let plaintext: string
    try {
      plaintext = this.nostr.decryptDm(peer, event.content)
    } catch {
      this.nostr.log('warn', 'messenger', `Could not decrypt DM ${event.id.slice(0, 10)}…`)
      return
    }
    const content = parseDmContent(plaintext)
    const fromMe = event.pubkey === me
    if (content.kind === 'call-signal') {
      if (this.callSignalMap.has(event.id)) return
      const record: CallSignalRecord = {
        id: event.id,
        peerPubkey: peer,
        peerNpub: contactNpub(peer),
        fromMe,
        signal: content.signal,
        ts: event.created_at * 1000,
      }
      this.callSignalMap.set(event.id, record)
      this.publishCallSignals()
      return
    }
    if (content.kind === 'escrow-request') {
      if (this.escrowRequestMap.has(event.id)) return
      const record: EscrowRequestRecord = {
        id: event.id,
        peerPubkey: peer,
        peerNpub: contactNpub(peer),
        fromMe,
        request: content.request,
        ts: event.created_at * 1000,
      }
      this.escrowRequestMap.set(event.id, record)
      this.publishEscrowRequests()
      return
    }
    const existing = this.messageMap.get(event.id)
    if (existing && existing.status === 'sent') return
    const message: MessengerMessage = {
      id: event.id,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      fromMe,
      kind: content.kind,
      text:
        content.kind === 'invite'
          ? `${content.invite.purpose === 'call' ? 'WebRTC call' : 'WebRTC invite'} · ${content.invite.title}`
          : content.text,
      ...(content.kind === 'invite' ? { invite: content.invite } : {}),
      ts: event.created_at * 1000,
      status: 'sent',
    }
    this.messageMap.set(event.id, message)
    this.publishMessages()
  }

  private publishMessages(): void {
    this.messages.value = [...this.messageMap.values()].sort(
      (a, b) => a.ts - b.ts || a.id.localeCompare(b.id),
    )
  }

  private publishCallSignals(): void {
    this.callSignals.value = [...this.callSignalMap.values()].sort(
      (a, b) => a.ts - b.ts || a.id.localeCompare(b.id),
    )
  }

  private publishEscrowRequests(): void {
    this.escrowRequests.value = [...this.escrowRequestMap.values()].sort(
      (a, b) => a.ts - b.ts || a.id.localeCompare(b.id),
    )
  }

  // -------------------------------------------------------------------------
  // Contacts
  // -------------------------------------------------------------------------

  private persistContacts(): void {
    const me = this.nostr.pubkey.value
    if (!me) return
    try {
      const payload: StoredContacts = {
        contacts: this.contacts.value.map((c) => ({ pubkey: c.pubkey, name: c.name })),
        updatedAt: this.contactsUpdatedAt,
      }
      localStorage.setItem(contactsStorageKey(me), JSON.stringify(payload))
    } catch {
      /* ignore quota/storage errors */
    }
  }

  private async publishContactList(createdAtSec: number): Promise<void> {
    const me = this.nostr.pubkey.value
    if (!me) return
    const template = buildContactListTemplate(
      this.contacts.value.map((c) => ({ pubkey: c.pubkey, name: c.name })),
      { hashtag: this.hashtag || normalizeHashtag(this.nostr.hashtag.value), createdAt: createdAtSec },
    )
    try {
      const event = this.nostr.sign(template)
      const { ok } = await this.nostr.publishSigned(event, 'contact list')
      if (ok === 0) this.nostr.log('warn', 'messenger', 'No relay accepted the contact list — kept locally')
    } catch (err) {
      this.nostr.log('warn', 'messenger', `Could not publish contact list: ${describeError(err)}`)
    }
  }

  contactFor(pubkey: string): ContactRecord | undefined {
    return this.contacts.value.find((c) => c.pubkey === pubkey)
  }

  contactDisplayName(pubkey: string): string {
    const contact = this.contactFor(pubkey)
    if (contact?.name) return contact.name
    try {
      return shortNpubLocal(nip19.npubEncode(pubkey))
    } catch {
      return pubkey.slice(0, 10)
    }
  }

  async addContact(input: string, name?: string): Promise<ContactRecord> {
    const me = this.nostr.pubkey.value
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) throw new Error('Enter a valid npub1… or 64-character hex public key')
    if (me && pubkey === me) throw new Error('You cannot add your own identity as a contact')
    const clean = cleanContactName(name)
    const existing = this.contactFor(pubkey)
    if (existing) {
      if (clean && clean !== existing.name) {
        existing.name = clean
        this.contacts.value = [...this.contacts.value]
        await this.bumpAndPublishContacts()
      }
      return existing
    }
    const record: ContactRecord = { pubkey, npub: contactNpub(pubkey), name: clean }
    this.contacts.value = [...this.contacts.value, record]
    await this.bumpAndPublishContacts()
    return record
  }

  async removeContact(input: string): Promise<void> {
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) return
    const next = this.contacts.value.filter((c) => c.pubkey !== pubkey)
    if (next.length === this.contacts.value.length) return
    this.contacts.value = next
    await this.bumpAndPublishContacts()
  }

  async setContactName(input: string, name: string): Promise<void> {
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) return
    const contact = this.contactFor(pubkey)
    if (!contact) {
      await this.addContact(pubkey, name)
      return
    }
    const clean = cleanContactName(name)
    if (contact.name === clean) return
    contact.name = clean
    this.contacts.value = [...this.contacts.value]
    await this.bumpAndPublishContacts()
  }

  private async bumpAndPublishContacts(): Promise<void> {
    const created = Math.max(nowSec(), this.lastContactEventSec + 1)
    this.lastContactEventSec = created
    this.contactsUpdatedAt = created * 1000
    this.persistContacts()
    await this.publishContactList(created)
  }

  /** Make sure a peer exists in contacts (used when opening chats from orders). */
  async ensureContact(input: string, name?: string): Promise<ContactRecord | null> {
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) return null
    if (pubkey === this.nostr.pubkey.value) return null
    const existing = this.contactFor(pubkey)
    if (existing) {
      if (!existing.name && cleanContactName(name)) {
        await this.setContactName(pubkey, name ?? '')
        return this.contactFor(pubkey) ?? existing
      }
      return existing
    }
    try {
      return await this.addContact(pubkey, name)
    } catch {
      return null
    }
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------

  messagesFor(peerPubkey: string): MessengerMessage[] {
    return this.messages.value.filter((m) => m.peerPubkey === peerPubkey)
  }

  conversations(): ConversationSummary[] {
    const grouped = new Map<string, MessengerMessage[]>()
    for (const message of this.messages.value) {
      const list = grouped.get(message.peerPubkey)
      if (list) list.push(message)
      else grouped.set(message.peerPubkey, [message])
    }
    const contactNames = new Map(this.contacts.value.map((c) => [c.pubkey, c.name]))
    const summaries: ConversationSummary[] = []
    for (const [peerPubkey, list] of grouped) {
      const last = list[list.length - 1]
      if (!last) continue
      const peerNpub = last.peerNpub
      const name = contactNames.get(peerPubkey) || shortNpubLocal(peerNpub)
      const readTs = this.readAt[peerPubkey] ?? 0
      const unread = list.filter((m) => !m.fromMe && m.ts > readTs).length
      summaries.push({ peerPubkey, peerNpub, name, lastMessage: last, lastTs: last.ts, unread })
    }
    return summaries.sort((a, b) => b.lastTs - a.lastTs || a.peerPubkey.localeCompare(b.peerPubkey))
  }

  unreadFor(peerPubkey: string): number {
    const readTs = this.readAt[peerPubkey] ?? 0
    let count = 0
    for (const message of this.messages.value) {
      if (message.peerPubkey === peerPubkey && !message.fromMe && message.ts > readTs) count++
    }
    return count
  }

  totalUnread(): number {
    let count = 0
    for (const summary of this.conversations()) count += summary.unread
    return count
  }

  markRead(peerPubkey: string): void {
    const me = this.nostr.pubkey.value
    if (!me || !peerPubkey) return
    let newest = Date.now()
    for (const message of this.messages.value) {
      if (message.peerPubkey === peerPubkey && !message.fromMe) newest = Math.max(newest, message.ts + 1)
    }
    if ((this.readAt[peerPubkey] ?? 0) >= newest) return
    this.readAt[peerPubkey] = newest
    try {
      const out: Record<string, number> = {}
      for (const [peer, ts] of Object.entries(this.readAt)) out[peer] = ts
      localStorage.setItem(readStateStorageKey(me), JSON.stringify(out))
    } catch {
      /* ignore */
    }
  }

  async sendMessage(peerInput: string, text: string): Promise<MessengerMessage> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid npub1… or hex public key for the recipient')
    if (peer === me) throw new Error('You cannot send a direct message to yourself')
    const clean = typeof text === 'string' ? text.replace(/\r/g, '').trim() : ''
    if (!clean) throw new Error('Write a message first')
    return this.sendPlaintext(peer, clean.slice(0, MESSENGER_LIMITS.maxMessageLength), 'text')
  }

  async sendInvite(peerInput: string, inviteInput: RoomInvite): Promise<MessengerMessage> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid npub1… or hex public key for the recipient')
    if (peer === me) throw new Error('You cannot call or invite yourself')
    const invite = normalizeRoomInvite(inviteInput)
    return this.sendPlaintext(peer, serializeRoomInvite(invite), 'invite', invite)
  }

  /** Send an encrypted call control signal (declined/busy/cancelled/ended) via NIP-04 DM. */
  async sendCallSignal(peerInput: string, signalInput: CallSignal): Promise<CallSignalRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid npub1… or hex public key for the recipient')
    if (peer === me) throw new Error('You cannot send a call signal to yourself')
    const signal = normalizeCallSignal(signalInput)
    const hashtag = this.hashtag || normalizeHashtag(this.nostr.hashtag.value)
    const ciphertext = this.nostr.encryptDm(peer, serializeCallSignal(signal))
    const template = buildDmTemplate(ciphertext, { recipient: peer, hashtag })
    const event = this.nostr.sign(template)
    const record: CallSignalRecord = {
      id: event.id,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      fromMe: true,
      signal,
      ts: event.created_at * 1000,
    }
    this.callSignalMap.set(event.id, record)
    this.publishCallSignals()
    const { ok } = await this.nostr.publishSigned(event, `call-signal→${peer.slice(0, 8)}…`)
    if (ok === 0) throw new Error('No relay accepted the call signal — check Settings → Relays')
    return record
  }

  /** Send an encrypted self-escrow request DM (buyer -> seller). */
  async sendEscrowRequest(peerInput: string, requestInput: EscrowRequestPayload): Promise<EscrowRequestRecord> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid npub1… or hex public key for the recipient')
    if (peer === me) throw new Error('You cannot send an escrow request to yourself')
    const request = normalizeEscrowRequestPayload(requestInput)
    const hashtag = this.hashtag || normalizeHashtag(this.nostr.hashtag.value)
    const ciphertext = this.nostr.encryptDm(peer, serializeEscrowRequest(request))
    const template = buildDmTemplate(ciphertext, { recipient: peer, hashtag })
    const event = this.nostr.sign(template)
    const record: EscrowRequestRecord = {
      id: event.id,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      fromMe: true,
      request,
      ts: event.created_at * 1000,
    }
    this.escrowRequestMap.set(event.id, record)
    this.publishEscrowRequests()
    const { ok } = await this.nostr.publishSigned(event, `escrow-request→${peer.slice(0, 8)}…`)
    if (ok === 0) throw new Error('No relay accepted the escrow request — check Settings → Relays')
    return record
  }

  private async sendPlaintext(
    peer: string,
    plaintext: string,
    kind: 'text' | 'invite',
    invite?: RoomInvite,
  ): Promise<MessengerMessage> {
    const hashtag = this.hashtag || normalizeHashtag(this.nostr.hashtag.value)
    const ciphertext = this.nostr.encryptDm(peer, plaintext)
    const template = buildDmTemplate(ciphertext, { recipient: peer, hashtag })
    const event = this.nostr.sign(template)
    const message: MessengerMessage = {
      id: event.id,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      fromMe: true,
      kind,
      text:
        kind === 'invite'
          ? `${invite?.purpose === 'call' ? 'WebRTC call' : 'WebRTC invite'} · ${invite?.title ?? 'Private room'}`
          : plaintext,
      ...(kind === 'invite' && invite ? { invite: { ...invite } } : {}),
      ts: event.created_at * 1000,
      status: 'sending',
    }
    this.messageMap.set(event.id, message)
    this.publishMessages()

    const finish = (status: MessageStatus): MessengerMessage => {
      const current = this.messageMap.get(event.id) ?? message
      const next: MessengerMessage = { ...current, status }
      this.messageMap.set(event.id, next)
      this.publishMessages()
      return next
    }

    try {
      const { ok } = await this.nostr.publishSigned(event, `dm→${peer.slice(0, 8)}…`)
      if (ok === 0) {
        finish('failed')
        throw new Error('No relay accepted the message — check Settings → Relays')
      }
      return finish('sent')
    } catch (err) {
      if (!(err instanceof Error && err.message.startsWith('No relay accepted'))) finish('failed')
      throw err
    }
  }
}

export function shortNpubLocal(npub: string): string {
  if (npub.length <= 18) return npub
  return `${npub.slice(0, 12)}…${npub.slice(-5)}`
}

export const messengerService = new MessengerService(defaultNostr)
