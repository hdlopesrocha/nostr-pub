/**
 * Nostr messenger service: NIP-04 direct messages, local + relay-synced
 * contacts (kind 3) and encrypted room invitations. Reactive refs feed the
 * Messenger tab; the same methods back the `window.NostrWebRTC.messenger` API.
 */
import { computed, reactive, ref, watch } from 'vue'
import { nip19, type Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag, nowSec, verifySignedEvent } from './protocol'
import { bytesToHex, hexToBytes } from './crypto'
import {
  createNip17RumorAndWraps,
  unwrapNip17Event,
  type Nip17FileAttachment,
} from './nip17Protocol'
import { relayListService, type RelayListService } from './relayListService'
import { socialGraphService, type SocialGraphService } from './socialGraphService'
import {
  MESSENGER_LIMITS,
  buildContactListTemplate,
  buildDmTemplate,
  cleanContactName,
  contactNpub,
  dmPeerForEvent,
  normalizeCallSignal,
  normalizeContactInputs,
  normalizeLiveLocationShare,
  normalizePubkeyInput,
  normalizeRoomInvite,
  parseContactListEvent,
  parseDmContent,
  serializeCallSignal,
  serializeLiveLocationShare,
  serializeRoomInvite,
  type CallSignal,
  type ContactInput,
  type LiveLocationShare,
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
  /** For NIP-17 this is the unsigned rumor id (shared across all gift wraps). */
  id: string
  peerPubkey: string
  peerNpub: string
  fromMe: boolean
  kind: 'text' | 'file' | 'invite' | 'location'
  /** Display text, or “WebRTC invite · <title>” / location preview for structured messages. */
  text: string
  invite?: RoomInvite
  /** Latest real-time location update for this sharing session. */
  location?: LiveLocationShare
  attachments?: Nip17FileAttachment[]
  replyTo?: string | null
  subject?: string
  transport?: 'nip17' | 'nip4'
  ts: number
  status: MessageStatus
}

export interface IncomingDatingLetter {
  eventId: string
  peerPubkey: string
  peerNpub: string
  fromMe: boolean
  ts: number
  letter: unknown
}

export type DatingLetterHandler = (input: IncomingDatingLetter) => void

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

function locationText(location: LiveLocationShare): string {
  if (!location.active) return 'Live location ended'
  const place = location.label ? `${location.label} · ` : ''
  return `Live location · ${place}${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}`
}

function isNewerLocation(incoming: LiveLocationShare, current: LiveLocationShare): boolean {
  if (incoming.updatedAt !== current.updatedAt) return incoming.updatedAt > current.updatedAt
  return true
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
  readonly contacts = computed<ContactRecord[]>(() =>
    this.graph.following.value.map((c) => ({ pubkey: c.pubkey, npub: c.npub, name: c.name })),
  )
  readonly localAddressBook = ref<ContactRecord[]>([])
  readonly messages = ref<MessengerMessage[]>([])
  readonly callSignals = ref<CallSignalRecord[]>([])
  readonly escrowRequests = ref<EscrowRequestRecord[]>([])
  readonly readAt = reactive<Record<string, number>>({})
  readonly loading = ref(true)

  private readonly nostr: NostrService
  private readonly graph: SocialGraphService
  private readonly relayLists: RelayListService
  private messageMap = new Map<string, MessengerMessage>()
  private callSignalMap = new Map<string, CallSignalRecord>()
  private escrowRequestMap = new Map<string, EscrowRequestRecord>()
  /** Maps peer + direction + location sessionId to the current message id in messageMap. */
  private locationSlots = new Map<string, string>()
  private unsub: (() => void) | null = null
  private dmRelayUnsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private started = false
  private hashtag = ''
  private seenGiftWrapIds = new Set<string>()
  private readonly datingLetterHandlers = new Set<DatingLetterHandler>()

  constructor(
    nostr: NostrService,
    graph: SocialGraphService = socialGraphService,
    relayLists: RelayListService = relayListService,
  ) {
    this.nostr = nostr
    this.graph = graph
    this.relayLists = relayLists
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
    this.dmRelayUnsub?.()
    this.dmRelayUnsub = null
    this.stopWatch?.()
    this.stopIdentityWatch?.()
  }

  refresh(): void {
    this.resubscribe()
  }

  /** Subscribe to encrypted Dating letter envelopes carried over the existing kind-4 DM transport. */
  onDatingLetter(handler: DatingLetterHandler): () => void {
    this.datingLetterHandlers.add(handler)
    return () => this.datingLetterHandlers.delete(handler)
  }

  /**
   * Send a Dating envelope using NIP-44 encryption over the existing DM
   * subscription/publish infrastructure. Older clients cannot decrypt NIP-44
   * envelopes as NIP-04 and ignore them.
   */
  async sendDatingLetter(peerInput: string, letter: unknown): Promise<{ eventId: string; ts: number }> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid npub1… or hex public key for Dating')
    if (peer === me) throw new Error('You cannot send a Dating letter to yourself')
    const hashtag = this.hashtag || normalizeHashtag(this.nostr.hashtag.value)
    const plaintext = JSON.stringify(letter)
    const ciphertext = this.nostr.encryptDm44(peer, plaintext)
    const template = buildDmTemplate(ciphertext, { recipient: peer, hashtag })
    const event = this.nostr.sign(template)
    const { ok } = await this.nostr.publishSigned(event, `dating letter→${peer.slice(0, 8)}…`)
    if (ok === 0) throw new Error('No relay accepted the Dating message — check Settings → Relays')
    return { eventId: event.id, ts: event.created_at * 1000 }
  }

  private dispatchDatingLetter(input: IncomingDatingLetter): void {
    for (const handler of [...this.datingLetterHandlers]) {
      try {
        handler(input)
      } catch (err) {
        this.nostr.log('warn', 'dating', `Dating letter handler failed: ${describeError(err)}`)
      }
    }
  }

  private loadLocalState(): void {
    const me = this.nostr.pubkey.value
    const stored = loadStoredContactsRecord(me)
    // Preserve legacy local Nostr Pub contact lists when the canonical kind-3
    // social graph has no relays/cache yet. The graph remains the single source
    // of truth and publishes the merged list on the next follow/unfollow.
    if (stored?.contacts?.length && this.graph && typeof (this.graph as unknown as { migrateLocalContacts?: (c: ContactInput[]) => void }).migrateLocalContacts === 'function') {
      ;(this.graph as unknown as { migrateLocalContacts: (c: ContactInput[]) => void }).migrateLocalContacts(stored.contacts)
    }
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
    this.locationSlots.clear()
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
    this.nostr.log('info', 'messenger', 'Subscribing to NIP-17 gift wraps, legacy DMs and contacts')
    this.unsub = this.nostr.subscribe(
      [
        { kinds: [KINDS.DM], '#p': [me], limit: 200 },
        { kinds: [KINDS.DM], authors: [me], limit: 200 },
        { kinds: [KINDS.GIFT_WRAP], '#p': [me], limit: 250 },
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
    void this.setupDmRelaySubscription(me, hashtag)
  }

  private async setupDmRelaySubscription(me: string, _hashtag: string): Promise<void> {
    try {
      const relays = await this.relayLists.getDmRelays(me)
      if (!relays.length || !this.started) return
      this.dmRelayUnsub?.()
      this.dmRelayUnsub = this.nostr.subscribe(
        [{ kinds: [KINDS.GIFT_WRAP], '#p': [me], limit: 250 }],
        { onevent: (event) => this.onEvent(event) },
        { relays },
      )
    } catch {
      /* fallback configured read relays already subscribed */
    }
  }

  private onEvent(event: Event): void {
    try {
      if (event.kind === KINDS.GIFT_WRAP) {
        this.indexGiftWrap(event)
      } else if (event.kind === KINDS.DM) {
        this.indexDm(event)
      }
    } catch (err) {
      this.nostr.log('warn', 'messenger', `Ignored malformed messenger event: ${describeError(err)}`)
    }
  }

  private indexGiftWrap(event: Event): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    if (this.seenGiftWrapIds.has(event.id)) return
    this.seenGiftWrapIds.add(event.id)
    if (this.seenGiftWrapIds.size > 5000) {
      const first = this.seenGiftWrapIds.values().next().value
      if (first) this.seenGiftWrapIds.delete(first)
    }
    const secret = this.nostr.getSecretKeyHex()
    if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) return
    const unwrapped = unwrapNip17Event(event, hexToBytes(secret.toLowerCase()), me)
    if (!unwrapped) return
    const peer = unwrapped.peerPubkey
    if (!peer) return
    const existing = this.messageMap.get(unwrapped.rumorId)
    if (existing) {
      if (existing.status !== 'sent') {
        const updated: MessengerMessage = { ...existing, status: 'sent' }
        this.messageMap.set(existing.id, updated)
        this.publishMessages()
      }
      return
    }
    const message: MessengerMessage = {
      id: unwrapped.rumorId,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      fromMe: unwrapped.fromMe,
      kind: unwrapped.kind === KINDS.FILE_DM ? 'file' : 'text',
      text:
        unwrapped.kind === KINDS.FILE_DM
          ? unwrapped.text || `File attachment${unwrapped.attachments[0]?.mime ? ` (${unwrapped.attachments[0].mime})` : ''}`
          : unwrapped.text,
      ...(unwrapped.attachments.length ? { attachments: unwrapped.attachments } : {}),
      ...(unwrapped.replyTo ? { replyTo: unwrapped.replyTo } : {}),
      ...(unwrapped.subject ? { subject: unwrapped.subject } : {}),
      transport: 'nip17',
      ts: unwrapped.createdAt,
      status: 'sent',
    }
    this.messageMap.set(message.id, message)
    this.publishMessages()
  }

  private indexDm(event: Event): void {
    const me = this.nostr.pubkey.value
    if (!me) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    const peer = dmPeerForEvent(event, me)
    if (!peer) return
    let plaintext: string
    try {
      plaintext = this.nostr.decryptAnyDm(peer, event.content)
    } catch {
      this.nostr.log('warn', 'messenger', `Could not decrypt DM ${event.id.slice(0, 10)}…`)
      return
    }
    const fromMe = event.pubkey === me
    if (plaintext.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(plaintext) as { type?: unknown; v?: unknown }
        if (parsed && parsed.v === 1 && parsed.type === 'dating-envelope') {
          this.dispatchDatingLetter({
            eventId: event.id,
            peerPubkey: peer,
            peerNpub: contactNpub(peer),
            fromMe,
            ts: event.created_at * 1000,
            letter: parsed,
          })
          return
        }
      } catch {
        /* fall through to ordinary DM parsing */
      }
    }
    const content = parseDmContent(plaintext)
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
    if (content.kind === 'location') {
      this.indexLocationMessage(event, peer, fromMe, content.location)
      return
    }
    // Structured order/dispute coordination DMs are handled by dedicated services.
    if (
      content.kind === 'order-snapshot' ||
      content.kind === 'order-update' ||
      content.kind === 'dispute-message'
    ) {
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
      transport: 'nip4',
      ts: event.created_at * 1000,
      status: 'sent',
    }
    this.messageMap.set(event.id, message)
    this.publishMessages()
  }

  private locationSlotKey(peer: string, fromMe: boolean, sessionId: string): string {
    return `${peer}:${fromMe ? 'me' : 'peer'}:${sessionId}`
  }

  private replaceLocationMessage(
    peer: string,
    fromMe: boolean,
    sessionId: string,
    message: MessengerMessage,
  ): void {
    const slot = this.locationSlotKey(peer, fromMe, sessionId)
    const previousId = this.locationSlots.get(slot)
    if (previousId && previousId !== message.id) this.messageMap.delete(previousId)
    this.locationSlots.set(slot, message.id)
    this.messageMap.set(message.id, message)
    this.publishMessages()
  }

  private indexLocationMessage(event: Event, peer: string, fromMe: boolean, location: LiveLocationShare): void {
    const slot = this.locationSlotKey(peer, fromMe, location.sessionId)
    const previousId = this.locationSlots.get(slot)
    const previous = previousId ? this.messageMap.get(previousId) : undefined
    if (previous?.location && previous.id !== event.id && !isNewerLocation(location, previous.location)) return
    const message: MessengerMessage = {
      id: event.id,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      fromMe,
      kind: 'location',
      text: locationText(location),
      location: { ...location },
      ts: event.created_at * 1000,
      status: 'sent',
    }
    this.replaceLocationMessage(peer, fromMe, location.sessionId, message)
  }

  /** Latest location message in a thread (optionally filtered by author or session id). */
  latestLocationMessage(
    peerPubkey: string,
    opts: { fromMe?: boolean; sessionId?: string } = {},
  ): MessengerMessage | undefined {
    const matches = this.messages.value.filter(
      (m) =>
        m.peerPubkey === peerPubkey &&
        m.kind === 'location' &&
        !!m.location &&
        (opts.fromMe === undefined || m.fromMe === opts.fromMe) &&
        (opts.sessionId === undefined || m.location.sessionId === opts.sessionId),
    )
    return matches[matches.length - 1]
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

  contactFor(pubkey: string): ContactRecord | undefined {
    const pk = pubkey.toLowerCase()
    const graphContact = this.graph.contactFor(pk)
    if (graphContact) return { pubkey: graphContact.pubkey, npub: graphContact.npub, name: graphContact.name }
    return this.localAddressBook.value.find((c) => c.pubkey === pk)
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
    const contact = await this.graph.follow(pubkey, cleanContactName(name))
    return { pubkey: contact.pubkey, npub: contact.npub, name: contact.name }
  }

  async removeContact(input: string): Promise<void> {
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) return
    await this.graph.unfollow(pubkey)
  }

  async setContactName(input: string, name: string): Promise<void> {
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) return
    await this.graph.setPetname(pubkey, name)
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

  async sendMessage(
    peerInput: string,
    text: string,
    opts: { replyTo?: string; subject?: string; transport?: 'nip17' | 'nip4' } = {},
  ): Promise<MessengerMessage> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid npub1… or hex public key for the recipient')
    if (peer === me) throw new Error('You cannot send a direct message to yourself')
    const clean = typeof text === 'string' ? text.replace(/\r/g, '').trim() : ''
    if (!clean) throw new Error('Write a message first')
    if (opts.transport === 'nip4') {
      return this.sendPlaintext(peer, clean.slice(0, MESSENGER_LIMITS.maxMessageLength), 'text')
    }
    return this.sendNip17Message(peer, clean.slice(0, MESSENGER_LIMITS.maxMessageLength), opts)
  }

  /** Send a standard NIP-17 kind-14 direct message with sender copy and DM-relay routing. */
  private async sendNip17Message(
    peer: string,
    text: string,
    opts: { replyTo?: string; subject?: string } = {},
  ): Promise<MessengerMessage> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const secret = this.nostr.getSecretKeyHex()
    if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) {
      throw new Error('NIP-17 requires a local identity key for NIP-44 encryption (NIP-07 currently signs public events only; choose legacy NIP-04 transport if needed)')
    }
    const createdAt = Date.now()
    const { rumor, wraps } = createNip17RumorAndWraps({
      senderPrivateKey: hexToBytes(secret.toLowerCase()),
      senderPubkey: me,
      recipientPubkeys: [peer],
      kind: KINDS.PRIVATE_DM,
      content: text,
      ...(opts.subject ? { subject: opts.subject } : {}),
      ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
      createdAt,
    })
    const optimistic: MessengerMessage = {
      id: rumor.id,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      fromMe: true,
      kind: 'text',
      text,
      transport: 'nip17',
      ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
      ...(opts.subject ? { subject: opts.subject } : {}),
      ts: createdAt,
      status: 'sending',
    }
    this.messageMap.set(rumor.id, optimistic)
    this.publishMessages()
    const relays = await this.relayLists.dmDeliveryRelays(peer)
    let accepted = 0
    // wraps[0] is the recipient copy, wraps[1] the sender copy.
    for (let i = 0; i < wraps.length; i++) {
      try {
        const result = await this.nostr.publishSigned(wraps[i], i === 0 ? `NIP-17 DM→${peer.slice(0, 8)}…` : 'NIP-17 sender copy', { relays })
        if (i === 0) accepted = result.ok
        this.seenGiftWrapIds.add(wraps[i].id)
      } catch {
        if (i === 0) accepted = 0
      }
    }
    const status: MessageStatus = accepted > 0 ? 'sent' : 'failed'
    const final: MessengerMessage = { ...optimistic, status }
    this.messageMap.set(rumor.id, final)
    this.publishMessages()
    if (accepted === 0) throw new Error('No DM relay accepted the NIP-17 message — configure DM relays or check Settings → Relays')
    return final
  }

  /** Send a NIP-17 kind-15 file message referencing already uploaded media metadata. */
  async sendFileMessage(
    peerInput: string,
    attachment: Nip17FileAttachment,
    opts: { text?: string; replyTo?: string; subject?: string } = {},
  ): Promise<MessengerMessage> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid recipient public key')
    if (peer === me) throw new Error('You cannot send a direct message to yourself')
    const secret = this.nostr.getSecretKeyHex()
    if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) throw new Error('NIP-17 requires a local identity key')
    const createdAt = Date.now()
    const { rumor, wraps } = createNip17RumorAndWraps({
      senderPrivateKey: hexToBytes(secret.toLowerCase()),
      senderPubkey: me,
      recipientPubkeys: [peer],
      kind: KINDS.FILE_DM,
      content: attachment.url,
      attachments: [{ ...attachment, ...(opts.text ? { alt: opts.text } : {}) }],
      ...(opts.subject ? { subject: opts.subject } : {}),
      ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
      createdAt,
    })
    const optimistic: MessengerMessage = {
      id: rumor.id,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      fromMe: true,
      kind: 'file',
      text: opts.text || `File attachment${attachment.mime ? ` (${attachment.mime})` : ''}`,
      attachments: [attachment],
      transport: 'nip17',
      ts: createdAt,
      status: 'sending',
    }
    this.messageMap.set(rumor.id, optimistic)
    this.publishMessages()
    const relays = await this.relayLists.dmDeliveryRelays(peer)
    let accepted = 0
    for (let i = 0; i < wraps.length; i++) {
      const result = await this.nostr.publishSigned(wraps[i], i === 0 ? `NIP-17 file→${peer.slice(0, 8)}…` : 'NIP-17 file sender copy', { relays })
      if (i === 0) accepted = result.ok
      this.seenGiftWrapIds.add(wraps[i].id)
    }
    const final: MessengerMessage = { ...optimistic, status: accepted > 0 ? 'sent' : 'failed' }
    this.messageMap.set(rumor.id, final)
    this.publishMessages()
    if (accepted === 0) throw new Error('No DM relay accepted the NIP-17 file message')
    return final
  }

  /** Load older NIP-04 / NIP-17 events for a conversation. */
  async loadOlderMessages(peerInput: string, limit = 100): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    const peer = normalizePubkeyInput(peerInput)
    if (!me || !peer) return
    try {
      const legacy = await this.nostr.fetchEvents(
        { kinds: [KINDS.DM], '#p': [me], authors: [peer], limit: Math.min(limit, 200) },
        { timeoutMs: 4000 },
      )
      for (const event of legacy) this.indexDm(event)
      const wraps = await this.nostr.fetchEvents(
        { kinds: [KINDS.GIFT_WRAP], '#p': [me], limit: Math.min(limit, 250) },
        { timeoutMs: 5000 },
      )
      for (const event of wraps) this.indexGiftWrap(event)
    } catch {
      /* best effort */
    }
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

  /** Publish one encrypted live-location update (active or stop) as a NIP-04 DM. */
  async sendLocationShare(peerInput: string, shareInput: LiveLocationShare): Promise<MessengerMessage> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid npub1… or hex public key for the recipient')
    if (peer === me) throw new Error('You cannot share a location with yourself')
    const location = normalizeLiveLocationShare(shareInput)
    const hashtag = this.hashtag || normalizeHashtag(this.nostr.hashtag.value)
    const ciphertext = this.nostr.encryptDm(peer, serializeLiveLocationShare(location))
    const template = buildDmTemplate(ciphertext, { recipient: peer, hashtag })
    const event = this.nostr.sign(template)
    const message: MessengerMessage = {
      id: event.id,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      fromMe: true,
      kind: 'location',
      text: locationText(location),
      location: { ...location },
      ts: event.created_at * 1000,
      status: 'sending',
    }
    const slot = this.locationSlotKey(peer, true, location.sessionId)
    const prev = this.locationSlots.get(slot)
    const prevMsg = prev ? this.messageMap.get(prev) : undefined
    if (!prevMsg?.location || prevMsg.id === event.id || isNewerLocation(location, prevMsg.location)) {
      this.replaceLocationMessage(peer, true, location.sessionId, message)
    }
    const { ok } = await this.nostr.publishSigned(event, `live-location→${peer.slice(0, 8)}…`)
    const currentKey = this.locationSlots.get(slot)
    const current = currentKey ? this.messageMap.get(currentKey) : undefined
    if (!current || current.id !== event.id) return current ?? message
    const next: MessengerMessage = { ...current, status: ok > 0 ? 'sent' : 'failed' }
    this.messageMap.set(event.id, next)
    this.publishMessages()
    if (ok === 0) throw new Error('No relay accepted the live location update — check Settings → Relays')
    return next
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
          ? `${invite?.purpose === 'call' ? 'Pub Call' : 'Private Pub invite'} · ${invite?.title ?? 'Private Pub'}`
          : plaintext,
      ...(kind === 'invite' && invite ? { invite: { ...invite } } : {}),
      transport: 'nip4',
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
