/**
 * Centralized social notification state for replies, mentions, reactions,
 * reposts, new followers, NIP-17/legacy DMs and zap receipts.
 *
 * Persisted per identity; deduplicated; mutes are applied at presentation time;
 * subscription baselines avoid a burst of repeated notifications on reconnect.
 */
import { computed, ref, watch } from 'vue'
import type { Event, Filter } from 'nostr-tools'
import { nip19 } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, cleanText, verifySignedEvent } from './protocol'
import { listService, type SocialListService } from './listService'
import { zapService, type ZapService } from './zapService'
import { messengerService, type MessengerService } from './messengerService'
import { profileService } from './profileService'
import { profileHref } from './profileNavigation'

const HEX64_RE = /^[0-9a-f]{64}$/
const MAX_ITEMS = 300

export type SocialNotificationType = 'reply' | 'mention' | 'reaction' | 'repost' | 'follow' | 'dm' | 'zap' | 'article'

export interface SocialNotificationItem {
  id: string
  type: SocialNotificationType
  actorPubkey: string | null
  eventId: string | null
  targetId: string | null
  preview: string
  createdAt: number
  read: boolean
  href: string
}

function storageKey(prefix: string, pubkey: string): string {
  return `${prefix}${pubkey}`
}

function shortNpub(pubkey: string): string {
  try {
    const npub = nip19.npubEncode(pubkey)
    return npub.length > 18 ? `${npub.slice(0, 12)}…${npub.slice(-4)}` : npub
  } catch {
    return pubkey.slice(0, 10)
  }
}

export class SocialNotificationService {
  readonly items = ref<SocialNotificationItem[]>([])
  readonly ready = ref(false)
  readonly loading = ref(false)

  private readonly nostr: NostrService
  private readonly lists: SocialListService
  private readonly zaps: ZapService
  private readonly messenger: MessengerService
  private started = false
  private unsub: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private stopRelayWatch: (() => void) | null = null
  private stopZapWatch: (() => void) | null = null
  private stopMessengerWatch: (() => void) | null = null
  private seenEventKeys = new Set<string>()
  private followerBaselineDone = false
  private baselineFollowerAuthors = new Set<string>()
  private pendingFollowerAuthors = new Set<string>()
  private seenFollowerAuthors = new Set<string>()
  private seenMessageIds = new Set<string>()
  private seenReceiptIds = new Set<string>()

  constructor(
    nostr: NostrService = defaultNostr,
    opts: { lists?: SocialListService; zaps?: ZapService; messenger?: MessengerService } = {},
  ) {
    this.nostr = nostr
    this.lists = opts.lists ?? listService
    this.zaps = opts.zaps ?? zapService
    this.messenger = opts.messenger ?? messengerService
  }

  get visibleItems(): SocialNotificationItem[] {
    const me = this.nostr.pubkey.value
    if (!me) return []
    return this.items.value.filter((item) => {
      if (item.actorPubkey && this.lists.isPubkeyMuted(item.actorPubkey)) return false
      if (this.lists.isWordMuted(item.preview)) return false
      if (item.eventId && item.actorPubkey && this.lists.isDeleted(item.eventId, item.actorPubkey)) return false
      return true
    })
  }

  get unreadCount(): number {
    return this.visibleItems.filter((item) => !item.read).length
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.loadForIdentity()
    this.resubscribe()
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.unsub?.()
        this.unsub = null
        this.loadForIdentity()
        this.resubscribe()
      },
    )
    this.stopRelayWatch = watch(
      () => this.nostr.relays.value.join(','),
      () => this.resubscribe(),
    )
    this.stopZapWatch = watch(
      () => this.zaps.revision.value,
      () => this.processZapReceipts(),
    )
    this.stopMessengerWatch = watch(
      () => this.messenger.messages.value.map((m) => m.id).join(','),
      () => this.processMessengerMessages(),
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopIdentityWatch?.()
    this.stopRelayWatch?.()
    this.stopZapWatch?.()
    this.stopMessengerWatch?.()
  }

  private loadForIdentity(): void {
    const me = this.nostr.pubkey.value?.toLowerCase() ?? ''
    this.items.value = []
    this.seenEventKeys.clear()
    this.baselineFollowerAuthors.clear()
    this.pendingFollowerAuthors.clear()
    this.seenFollowerAuthors.clear()
    this.followerBaselineDone = false
    this.seenMessageIds.clear()
    this.seenReceiptIds.clear()
    if (!me) return
    try {
      if (typeof localStorage === 'undefined') return
      const raw = localStorage.getItem(storageKey('nw.v1.socialNotifications.v1.', me))
      if (!raw) return
      const parsed = JSON.parse(raw) as unknown
      if (Array.isArray(parsed)) {
        this.items.value = parsed
          .filter((item): item is SocialNotificationItem => {
            if (!item || typeof item !== 'object') return false
            const rec = item as Record<string, unknown>
            return typeof rec.id === 'string' && typeof rec.type === 'string' && typeof rec.preview === 'string' && typeof rec.createdAt === 'number'
          })
          .slice(0, MAX_ITEMS)
        for (const item of this.items.value) this.seenEventKeys.add(item.id)
      }
      const followersRaw = localStorage.getItem(storageKey('nw.v1.socialNotifications.followers.', me))
      if (followersRaw) {
        const list = JSON.parse(followersRaw) as unknown
        if (Array.isArray(list)) {
          for (const pk of list) if (typeof pk === 'string' && HEX64_RE.test(pk)) this.seenFollowerAuthors.add(pk)
          this.followerBaselineDone = true
        }
      }
      const messagesRaw = localStorage.getItem(storageKey('nw.v1.socialNotifications.messages.', me))
      if (messagesRaw) {
        const list = JSON.parse(messagesRaw) as unknown
        if (Array.isArray(list)) for (const id of list) if (typeof id === 'string') this.seenMessageIds.add(id)
      }
      const receiptsRaw = localStorage.getItem(storageKey('nw.v1.socialNotifications.receipts.', me))
      if (receiptsRaw) {
        const list = JSON.parse(receiptsRaw) as unknown
        if (Array.isArray(list)) for (const id of list) if (typeof id === 'string') this.seenReceiptIds.add(id)
      }
    } catch {
      /* ignore corrupt state */
    }
  }

  private persist(): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    try {
      if (typeof localStorage === 'undefined') return
      localStorage.setItem(
        storageKey('nw.v1.socialNotifications.v1.', me),
        JSON.stringify(this.items.value.slice(0, MAX_ITEMS)),
      )
      localStorage.setItem(
        storageKey('nw.v1.socialNotifications.followers.', me),
        JSON.stringify([...this.seenFollowerAuthors].slice(-1000)),
      )
      localStorage.setItem(
        storageKey('nw.v1.socialNotifications.messages.', me),
        JSON.stringify([...this.seenMessageIds].slice(-1000)),
      )
      localStorage.setItem(
        storageKey('nw.v1.socialNotifications.receipts.', me),
        JSON.stringify([...this.seenReceiptIds].slice(-1000)),
      )
    } catch {
      /* quota */
    }
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    if (!this.started) return
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    this.loading.value = true
    const filters: Filter[] = [
      { kinds: [KINDS.NOTE], '#p': [me], limit: 150 },
      { kinds: [KINDS.REACTION], '#p': [me], limit: 150 },
      { kinds: [KINDS.REPOST, KINDS.GENERIC_REPOST], '#p': [me], limit: 150 },
      { kinds: [KINDS.CONTACTS], '#p': [me], limit: 250 },
      { kinds: [KINDS.ARTICLE], '#p': [me], limit: 50 },
    ]
    this.unsub = this.nostr.subscribe(filters, {
      onevent: (event) => this.onEvent(event),
      oneose: () => {
        this.finishFollowerBaseline()
        this.loading.value = false
        this.ready.value = true
        this.processZapReceipts()
        this.processMessengerMessages()
      },
      onclose: () => {
        this.finishFollowerBaseline()
        this.loading.value = false
      },
    })
  }

  private finishFollowerBaseline(): void {
    if (this.followerBaselineDone) return
    this.followerBaselineDone = true
    for (const author of this.pendingFollowerAuthors) this.seenFollowerAuthors.add(author)
    this.pendingFollowerAuthors.clear()
    this.persist()
  }

  private onEvent(event: Event): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    const actor = event.pubkey.toLowerCase()
    if (actor === me) return
    if (this.lists.isPubkeyMuted(actor)) return
    if (event.kind === KINDS.CONTACTS) {
      if (!event.tags.some((t) => t[0] === 'p' && t[1]?.toLowerCase() === me)) return
      if (!this.followerBaselineDone) {
        this.pendingFollowerAuthors.add(actor)
        return
      }
      if (this.seenFollowerAuthors.has(actor)) return
      this.seenFollowerAuthors.add(actor)
      const key = `follow:${actor}:${me}`
      if (this.pushIfNew({
        id: key,
        type: 'follow',
        actorPubkey: actor,
        eventId: event.id,
        targetId: me,
        preview: `${shortNpub(actor)} followed you`,
        createdAt: event.created_at * 1000,
        read: false,
        href: profileHref(actor),
      })) {
        this.persist()
      }
      return
    }
    if (event.kind === KINDS.NOTE || event.kind === KINDS.ARTICLE) {
      const hasE = event.tags.some((t) => t[0] === 'e' && typeof t[1] === 'string' && HEX64_RE.test(t[1]))
      const kind = event.kind === KINDS.ARTICLE ? 'article' : hasE ? 'reply' : 'mention'
      const type: SocialNotificationType = kind === 'article' ? 'article' : kind
      const key = `${type}:${event.id}:${me}`
      if (this.pushIfNew({
        id: key,
        type: hasE && event.kind === KINDS.NOTE ? 'reply' : 'mention',
        actorPubkey: actor,
        eventId: event.id,
        targetId: event.tags.find((t) => t[0] === 'e')?.[1] ?? event.id,
        preview: cleanText(event.content, 180) || 'Mentioned you in a note',
        createdAt: event.created_at * 1000,
        read: false,
        href: `#/social?post=${event.id}`,
      })) {
        this.persist()
      }
      return
    }
    if (event.kind === KINDS.REACTION) {
      const target = event.tags.find((t) => t[0] === 'e')?.[1] ?? null
      const key = `reaction:${event.id}:${me}`
      if (this.pushIfNew({
        id: key,
        type: 'reaction',
        actorPubkey: actor,
        eventId: event.id,
        targetId: target,
        preview: `${shortNpub(actor)} reacted ${cleanText(event.content, 20)} to your note`,
        createdAt: event.created_at * 1000,
        read: false,
        href: target ? `#/social?post=${target}` : '#/social',
      })) {
        this.persist()
      }
      return
    }
    if (event.kind === KINDS.REPOST || event.kind === KINDS.GENERIC_REPOST) {
      const target = event.tags.find((t) => t[0] === 'e')?.[1] ?? null
      const key = `repost:${event.id}:${me}`
      if (this.pushIfNew({
        id: key,
        type: 'repost',
        actorPubkey: actor,
        eventId: event.id,
        targetId: target,
        preview: `${shortNpub(actor)} reposted your note`,
        createdAt: event.created_at * 1000,
        read: false,
        href: target ? `#/social?post=${target}` : '#/social',
      })) {
        this.persist()
      }
    }
  }

  private pushIfNew(item: SocialNotificationItem): boolean {
    if (this.seenEventKeys.has(item.id)) return false
    this.seenEventKeys.add(item.id)
    if (item.actorPubkey && this.lists.isPubkeyMuted(item.actorPubkey)) return false
    if (this.lists.isWordMuted(item.preview)) return false
    this.items.value = [item, ...this.items.value]
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .slice(0, MAX_ITEMS)
    return true
  }

  private processZapReceipts(): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    const receipts = this.zaps.profileReceipts[me] ?? []
    let changed = false
    for (const receipt of receipts) {
      if (this.seenReceiptIds.has(receipt.id)) continue
      this.seenReceiptIds.add(receipt.id)
      if (receipt.senderPubkey && this.lists.isPubkeyMuted(receipt.senderPubkey)) {
        changed = true
        continue
      }
      const key = `zap:${receipt.id}:${me}`
      if (this.pushIfNew({
        id: key,
        type: 'zap',
        actorPubkey: receipt.senderPubkey,
        eventId: receipt.eventId,
        targetId: receipt.eventId ?? me,
        preview: `${shortNpub(receipt.senderPubkey ?? me)} zapped you ${receipt.amountSats.toLocaleString('en-US')} sats${receipt.comment ? `: ${receipt.comment}` : ''}`,
        createdAt: receipt.createdAt,
        read: false,
        href: receipt.eventId ? `#/social?post=${receipt.eventId}` : profileHref(me),
      })) {
        changed = true
      }
    }
    if (changed) this.persist()
  }

  private processMessengerMessages(): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    let changed = false
    for (const message of this.messenger.messages.value) {
      if (message.fromMe) continue
      if (this.seenMessageIds.has(message.id)) continue
      this.seenMessageIds.add(message.id)
      if (this.lists.isPubkeyMuted(message.peerPubkey)) {
        changed = true
        continue
      }
      const key = `dm:${message.id}:${me}`
      if (this.pushIfNew({
        id: key,
        type: 'dm',
        actorPubkey: message.peerPubkey,
        eventId: message.id,
        targetId: message.peerPubkey,
        preview: `${shortNpub(message.peerPubkey)}: ${message.text.slice(0, 160)}`,
        createdAt: message.ts,
        read: false,
        href: `#/messenger?peer=${message.peerPubkey}`,
      })) {
        changed = true
      }
    }
    if (changed) this.persist()
  }

  markRead(id: string): void {
    let changed = false
    this.items.value = this.items.value.map((item) => {
      if (item.id === id && !item.read) {
        changed = true
        return { ...item, read: true }
      }
      return item
    })
    if (changed) this.persist()
  }

  markAllRead(): void {
    if (!this.items.value.some((item) => !item.read)) return
    this.items.value = this.items.value.map((item) => (item.read ? item : { ...item, read: true }))
    this.persist()
  }

  clear(): void {
    this.items.value = []
    this.persist()
  }

  profileLabel(pubkey: string | null): string {
    if (!pubkey) return 'Someone'
    return profileService.displayName(pubkey, shortNpub(pubkey))
  }
}

export const socialNotificationService = new SocialNotificationService(defaultNostr)
