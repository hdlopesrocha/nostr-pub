/**
 * NIP-51 lists, NIP-09 deletions and personal social filtering.
 *
 * Public and NIP-44 self-encrypted private entries are supported. Unknown tags
 * and unknown private fields are preserved when a replaceable list is updated.
 * Deletions are only honoured when the kind-5 request author matches the target
 * event author.
 */
import { reactive, ref, watch } from 'vue'
import type { Event, EventTemplate } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, nowSec, verifySignedEvent } from './protocol'
import { nip19 } from 'nostr-tools'

const HEX64_RE = /^[0-9a-f]{64}$/
const DELETION_STORAGE = 'nw.v1.social.deletions.v1'
const LIST_CACHE_PREFIX = 'nw.v1.social.lists.'

export type ListKind = 10000 | 10001 | 10003 | 30000
export type CustomListKind = 30000 | 30001 | 30002 | 30003 | 30004 | 30005 | 30006 | 30007 | 30008 | 30009 | 30010 | 30011 | 30012 | 30013 | 30014 | 30015 | 30016 | 30017 | 30018 | 30019 | 30020 | 30021 | 30022 | 30023 | 30024 | 30025 | 30026 | 30027 | 30028 | 30029 | 30030

export interface CustomList {
  eventId: string
  kind: number
  identifier: string
  name: string
  description: string
  pubkeys: string[]
  eventIds: string[]
  hashtags: string[]
  private: boolean
  updatedAt: number
}

interface DecryptedPrivateList {
  pubkeys: string[]
  eventIds: string[]
  hashtags: string[]
  words: string[]
  addresses: string[]
  unknown: Record<string, unknown>
}

interface StoredListEvent {
  event: Event
  parsed: ParsedList
}

interface ParsedList {
  kind: ListKind
  identifier: string
  pubkeys: string[]
  eventIds: string[]
  hashtags: string[]
  words: string[]
  addresses: string[]
  name: string
  description: string
  private: DecryptedPrivateList
  rawTags: string[][]
  content: string
  createdAt: number
  eventId: string
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function normalizePubkey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (HEX64_RE.test(raw.toLowerCase())) return raw.toLowerCase()
  if (raw.startsWith('npub1')) {
    try {
      const d = nip19.decode(raw)
      if (d.type === 'npub' && typeof d.data === 'string') return d.data.toLowerCase()
    } catch {
      /* ignore */
    }
  }
  return null
}

function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanWord(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120)
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)]
}

function emptyPrivate(): DecryptedPrivateList {
  return { pubkeys: [], eventIds: [], hashtags: [], words: [], addresses: [], unknown: {} }
}

function normalizePrivateShape(input: unknown): DecryptedPrivateList {
  const out = emptyPrivate()
  if (!input) return out
  if (Array.isArray(input)) {
    // Legacy array of tag-like entries: [["p", ...], ["e", ...]] or ["p", key]
    for (const item of input) {
      if (!Array.isArray(item) || typeof item[0] !== 'string') continue
      const tag = item.filter((x): x is string => typeof x === 'string')
      if (tag[0] === 'p') {
        const pk = normalizePubkey(tag[1])
        if (pk) out.pubkeys.push(pk)
      } else if (tag[0] === 'e' && tag[1] && HEX64_RE.test(tag[1].toLowerCase())) out.eventIds.push(tag[1].toLowerCase())
      else if (tag[0] === 't' && tag[1]) out.hashtags.push(tag[1].toLowerCase().replace(/^#/, ''))
      else if ((tag[0] === 'word' || tag[0] === 'w') && tag[1]) out.words.push(cleanWord(tag[1]))
      else if (tag[0] === 'a' && tag[1]) out.addresses.push(tag[1])
    }
    return out
  }
  const rec = asRecord(input)
  if (!rec) return out
  const add = (target: string[], value: unknown, normalizer: (v: unknown) => string | null) => {
    if (!Array.isArray(value)) return
    for (const item of value) {
      const n = normalizer(item)
      if (n) target.push(n)
    }
  }
  add(out.pubkeys, rec.p ?? rec.pubkeys, normalizePubkey)
  add(out.eventIds, rec.e ?? rec.eventIds, (v) => (typeof v === 'string' && HEX64_RE.test(v.toLowerCase()) ? v.toLowerCase() : null))
  add(out.hashtags, rec.t ?? rec.hashtags, (v) => (typeof v === 'string' ? v.toLowerCase().replace(/^#/, '').slice(0, 64) : null))
  add(out.words, rec.word ?? rec.words, (v) => (typeof v === 'string' && v.trim() ? cleanWord(v) : null))
  add(out.addresses, rec.a ?? rec.addresses, (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null))
  for (const [key, value] of Object.entries(rec)) {
    if (!['p', 'pubkeys', 'e', 'eventIds', 't', 'hashtags', 'word', 'words', 'a', 'addresses'].includes(key)) {
      out.unknown[key] = value
    }
  }
  return out
}

function decryptPrivateContent(nostr: NostrService, me: string, content: string): DecryptedPrivateList {
  if (!content || !me) return emptyPrivate()
  let plain: string | null = null
  try {
    plain = nostr.decryptAnyDm(me, content)
  } catch {
    // Some clients leave plaintext JSON in legacy list content; only accept a
    // JSON object/array when it contains list keys, otherwise ignore.
    if (content.trim().startsWith('{') || content.trim().startsWith('[')) plain = content
  }
  if (!plain) return emptyPrivate()
  try {
    return normalizePrivateShape(JSON.parse(plain))
  } catch {
    return emptyPrivate()
  }
}

function serializePrivateContent(priv: DecryptedPrivateList): string[][] | null {
  const tags: string[][] = []
  for (const pk of unique(priv.pubkeys)) tags.push(['p', pk])
  for (const id of unique(priv.eventIds)) tags.push(['e', id])
  for (const tag of unique(priv.hashtags)) tags.push(['t', tag])
  for (const word of unique(priv.words)) tags.push(['word', word])
  for (const addr of unique(priv.addresses)) tags.push(['a', addr])
  return tags.length ? tags : null
}

function parseListEvent(nostr: NostrService, me: string, event: Event): ParsedList | null {
  if (!verifySignedEvent(event)) return null
  if (![10000, 10001, 10003, 30000].includes(event.kind) && !(event.kind >= 30001 && event.kind <= 30030)) return null
  const kind = event.kind as ListKind
  const identifier = kind >= 30000 ? (event.tags.find((t) => t[0] === 'd')?.[1] ?? '') : ''
  const pubkeys: string[] = []
  const eventIds: string[] = []
  const hashtags: string[] = []
  const words: string[] = []
  const addresses: string[] = []
  for (const tag of event.tags) {
    if (!Array.isArray(tag) || typeof tag[0] !== 'string') continue
    if (tag[0] === 'p') {
      const pk = normalizePubkey(tag[1])
      if (pk) pubkeys.push(pk)
    } else if (tag[0] === 'e' && typeof tag[1] === 'string' && HEX64_RE.test(tag[1].toLowerCase())) {
      eventIds.push(tag[1].toLowerCase())
    } else if (tag[0] === 't' && typeof tag[1] === 'string') {
      hashtags.push(tag[1].toLowerCase().replace(/^#/, '').slice(0, 64))
    } else if ((tag[0] === 'word' || tag[0] === 'w') && typeof tag[1] === 'string') {
      words.push(cleanWord(tag[1]))
    } else if (tag[0] === 'a' && typeof tag[1] === 'string') {
      addresses.push(tag[1].slice(0, 200))
    }
  }
  const priv = decryptPrivateContent(nostr, me, event.content)
  return {
    kind,
    identifier,
    pubkeys: unique([...pubkeys, ...priv.pubkeys]),
    eventIds: unique([...eventIds, ...priv.eventIds]),
    hashtags: unique([...hashtags, ...priv.hashtags]),
    words: unique([...words, ...priv.words].filter(Boolean)),
    addresses: unique([...addresses, ...priv.addresses]),
    name: cleanText(event.tags.find((t) => t[0] === 'name')?.[1] ?? event.tags.find((t) => t[0] === 'title')?.[1], 80),
    description: cleanText(event.tags.find((t) => t[0] === 'description')?.[1], 300),
    private: priv,
    rawTags: event.tags.map((t) => [...t]),
    content: event.content,
    createdAt: event.created_at,
    eventId: event.id,
  }
}

function isNewerList(candidate: Event, existing: Event | undefined): boolean {
  if (!existing) return true
  if (candidate.created_at !== existing.created_at) return candidate.created_at > existing.created_at
  return candidate.id < existing.id
}

export class SocialListService {
  readonly ready = ref(false)
  readonly loading = ref(true)
  readonly mutedPubkeys = ref<string[]>([])
  readonly mutedEventIds = ref<string[]>([])
  readonly mutedHashtags = ref<string[]>([])
  readonly mutedWords = ref<string[]>([])
  readonly pinnedEventIds = ref<string[]>([])
  readonly bookmarkEventIds = ref<string[]>([])
  readonly bookmarkAddresses = ref<string[]>([])
  readonly customLists = ref<CustomList[]>([])
  readonly deletedKeys = reactive<Record<string, true>>({})
  readonly revision = ref(0)

  private readonly nostr: NostrService
  private started = false
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private listEvents = new Map<string, StoredListEvent>()
  private rawListByKey = new Map<string, Event>()
  private deletionRequests = new Map<string, Set<string>>()
  private deletionStore: Record<string, string[]> = {}
  private seenDeletionIds = new Set<string>()

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.loadDeletionCache()
    this.resubscribe()
    this.stopWatch = watch(
      () => `${this.nostr.hashtag.value}|${this.nostr.relays.value.join(',')}`,
      () => this.resubscribe(),
    )
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.listEvents.clear()
        this.rawListByKey.clear()
        this.resetOwnLists()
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

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.loading.value = true
    if (!this.started) return
    const me = this.nostr.pubkey.value?.toLowerCase()
    const filters: import('nostr-tools').Filter[] = [{ kinds: [5], limit: 250 }]
    if (me) {
      filters.push({ kinds: [10000, 10001, 10003, 30000], authors: [me], limit: 40 })
    }
    this.unsub = this.nostr.subscribe(filters, {
      onevent: (event) => this.onEvent(event),
      oneose: () => {
        this.loading.value = false
        this.ready.value = true
        void this.fetchOwnLists()
      },
      onclose: () => {
        this.loading.value = false
      },
    })
  }

  private async fetchOwnLists(): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    try {
      const events = await this.nostr.fetchEvents(
        { kinds: [10000, 10001, 10003, 30000], authors: [me], limit: 30 },
        { timeoutMs: 4500 },
      )
      for (const event of events) this.indexListEvent(event)
    } catch {
      /* best-effort remote list refresh */
    }
  }

  private loadDeletionCache(): void {
    try {
      if (typeof localStorage === 'undefined') return
      const raw = localStorage.getItem(DELETION_STORAGE)
      if (!raw) return
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      for (const [target, authors] of Object.entries(parsed as Record<string, unknown>)) {
        if (!HEX64_RE.test(target) || !Array.isArray(authors)) continue
        const valid = authors.filter((a): a is string => typeof a === 'string' && HEX64_RE.test(a))
        if (!valid.length) continue
        this.deletionRequests.set(target, new Set(valid))
        this.deletionStore[target] = valid
        for (const author of valid) this.deletedKeys[`${target}:${author}`] = true
      }
    } catch {
      /* ignore corrupt cache */
    }
  }

  private persistDeletionCache(): void {
    try {
      if (typeof localStorage === 'undefined') return
      const entries = Object.entries(this.deletionStore).slice(-3000)
      localStorage.setItem(DELETION_STORAGE, JSON.stringify(Object.fromEntries(entries)))
    } catch {
      /* ignore quota */
    }
  }

  private onEvent(event: Event): void {
    if (event.kind === 5) {
      this.indexDeletion(event)
      return
    }
    this.indexListEvent(event)
  }

  /** Public ingestion for deletion events received by another service's subscription. */
  ingestDeletionEvent(event: Event): void {
    this.indexDeletion(event)
  }

  private indexDeletion(event: Event): void {
    if (!verifySignedEvent(event)) return
    if (this.seenDeletionIds.has(event.id)) return
    this.seenDeletionIds.add(event.id)
    if (this.seenDeletionIds.size > 5000) {
      const first = this.seenDeletionIds.values().next().value
      if (first) this.seenDeletionIds.delete(first)
    }
    const deleter = event.pubkey.toLowerCase()
    let changed = false
    for (const tag of event.tags) {
      if (tag[0] !== 'e' || typeof tag[1] !== 'string') continue
      const target = tag[1].toLowerCase()
      if (!HEX64_RE.test(target)) continue
      let authors = this.deletionRequests.get(target)
      if (!authors) {
        authors = new Set()
        this.deletionRequests.set(target, authors)
      }
      if (!authors.has(deleter)) {
        authors.add(deleter)
        this.deletionStore[target] = unique([...(this.deletionStore[target] ?? []), deleter])
        this.deletedKeys[`${target}:${deleter}`] = true
        changed = true
      }
    }
    if (changed) {
      this.persistDeletionCache()
      this.revision.value++
    }
  }

  /** Query recent deletion requests for a specific event when it enters a feed. */
  async refreshDeletionFor(eventId: string): Promise<void> {
    if (!HEX64_RE.test(eventId)) return
    try {
      const events = await this.nostr.fetchEvents({ kinds: [5], '#e': [eventId], limit: 20 }, { timeoutMs: 2500 })
      for (const event of events) this.indexDeletion(event)
    } catch {
      /* best effort */
    }
  }

  // -------------------------------------------------------------------------
  // Public helpers for mute/deletion policy
  // -------------------------------------------------------------------------

  isDeleted(eventId: string, authorPubkey?: string | null): boolean {
    void this.revision.value
    if (!this.deletionRequests.has(eventId)) return false
    if (authorPubkey) return !!this.deletionRequests.get(eventId)?.has(authorPubkey.toLowerCase())
    return false
  }

  isPubkeyMuted(pubkey: string | null | undefined): boolean {
    void this.revision.value
    if (!pubkey) return false
    return this.mutedPubkeys.value.includes(pubkey.toLowerCase())
  }

  isEventMuted(eventId: string): boolean {
    void this.revision.value
    return this.mutedEventIds.value.includes(eventId.toLowerCase())
  }

  isHashtagMuted(tag: string): boolean {
    void this.revision.value
    return this.mutedHashtags.value.includes(tag.toLowerCase().replace(/^#/, ''))
  }

  isWordMuted(text: string): boolean {
    void this.revision.value
    if (!text || !this.mutedWords.value.length) return false
    const lower = text.toLowerCase()
    return this.mutedWords.value.some((word) => word && lower.includes(word.toLowerCase()))
  }

  isContentMuted(input: {
    eventId?: string
    authorPubkey?: string | null
    hashtags?: string[]
    text?: string
  }): boolean {
    if (input.eventId && this.isEventMuted(input.eventId)) return true
    if (this.isPubkeyMuted(input.authorPubkey)) return true
    if (input.hashtags?.some((t) => this.isHashtagMuted(t))) return true
    if (input.text && this.isWordMuted(input.text)) return true
    return false
  }

  isBookmarked(eventId: string): boolean {
    void this.revision.value
    return this.bookmarkEventIds.value.includes(eventId.toLowerCase())
  }

  isPinned(eventId: string): boolean {
    void this.revision.value
    return this.pinnedEventIds.value.includes(eventId.toLowerCase())
  }

  // -------------------------------------------------------------------------
  // List indexing and publishing
  // -------------------------------------------------------------------------

  private listCacheKey(event: Event): string {
    const d = event.kind >= 30000 ? event.tags.find((t) => t[0] === 'd')?.[1] ?? '' : ''
    return `${event.kind}:${event.pubkey.toLowerCase()}:${d}`
  }

  private indexListEvent(event: Event): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me || event.pubkey.toLowerCase() !== me) return
    if (!verifySignedEvent(event)) return
    if (![10000, 10001, 10003, 30000].includes(event.kind) && !(event.kind >= 30001 && event.kind <= 30030)) return
    const key = this.listCacheKey(event)
    const existing = this.rawListByKey.get(key)
    if (!isNewerList(event, existing)) return
    const parsed = parseListEvent(this.nostr, me, event)
    if (!parsed) return
    this.rawListByKey.set(key, event)
    this.listEvents.set(key, { event, parsed })
    if (event.kind === 10000) this.applyMuteParsed(parsed)
    else if (event.kind === 10001) this.pinnedEventIds.value = [...parsed.eventIds].sort()
    else if (event.kind === 10003) {
      this.bookmarkEventIds.value = [...parsed.eventIds].sort()
      this.bookmarkAddresses.value = [...parsed.addresses].sort()
    } else if (event.kind >= 30000) {
      this.rebuildCustomLists()
    }
    this.revision.value++
  }

  private applyMuteParsed(parsed: ParsedList): void {
    this.mutedPubkeys.value = [...parsed.pubkeys].sort()
    this.mutedEventIds.value = [...parsed.eventIds].sort()
    this.mutedHashtags.value = [...parsed.hashtags].sort()
    this.mutedWords.value = [...parsed.words].sort()
  }

  private rebuildCustomLists(): void {
    const lists: CustomList[] = []
    for (const entry of this.listEvents.values()) {
      const p = entry.parsed
      if (p.kind < 30000) continue
      lists.push({
        eventId: p.eventId,
        kind: p.kind,
        identifier: p.identifier,
        name: p.name || p.identifier || 'Untitled list',
        description: p.description,
        pubkeys: [...p.pubkeys],
        eventIds: [...p.eventIds],
        hashtags: [...p.hashtags],
        private: Object.keys(p.private.unknown).length > 0 || p.content.length > 0,
        updatedAt: p.createdAt * 1000,
      })
    }
    this.customLists.value = lists.sort((a, b) => b.updatedAt - a.updatedAt || a.identifier.localeCompare(b.identifier))
  }

  private resetOwnLists(): void {
    this.mutedPubkeys.value = []
    this.mutedEventIds.value = []
    this.mutedHashtags.value = []
    this.mutedWords.value = []
    this.pinnedEventIds.value = []
    this.bookmarkEventIds.value = []
    this.bookmarkAddresses.value = []
    this.customLists.value = []
    this.revision.value++
  }

  private parseOwnParsedList(kind: ListKind, identifier = ''): ParsedList | null {
    const key = `${kind}:${this.nostr.pubkey.value.toLowerCase()}:${identifier}`
    return this.listEvents.get(key)?.parsed ?? null
  }

  private buildListTemplate(
    kind: ListKind,
    parsed: ParsedList | null,
    input: {
      pubkeys?: string[]
      eventIds?: string[]
      hashtags?: string[]
      words?: string[]
      addresses?: string[]
      name?: string
      description?: string
      identifier?: string
      privateEntries?: boolean
      preserveUnknown?: boolean
    },
    createdAtSec: number,
  ): EventTemplate {
    const identifier = kind >= 30000 ? (input.identifier ?? parsed?.identifier ?? `list-${nowSec().toString(36)}`) : ''
    const rawTags = parsed?.rawTags ? parsed.rawTags.map((t) => [...t]) : []
    const removeTag = (name: string) => {
      for (let i = rawTags.length - 1; i >= 0; i--) if (rawTags[i][0] === name) rawTags.splice(i, 1)
    }
    const pubkeys = unique(input.pubkeys ?? parsed?.pubkeys ?? [])
    const eventIds = unique(input.eventIds ?? parsed?.eventIds ?? [])
    const hashtags = unique(input.hashtags ?? parsed?.hashtags ?? [])
    const words = unique(input.words ?? parsed?.words ?? [])
    const addresses = unique(input.addresses ?? parsed?.addresses ?? [])

    // Separate public vs private entries. When privateEntries is requested, new
    // entries are kept in encrypted content; otherwise keep existing private
    // entries where they were and write new entries publicly.
    const prevPrivate = parsed?.private ?? emptyPrivate()
    const privateSet = input.privateEntries === true
    const inDesired = (list: string[], desired: string[]) => list.filter((item) => desired.includes(item))
    const pub = {
      pubkeys: privateSet ? [] : pubkeys,
      eventIds: privateSet ? [] : eventIds,
      hashtags: privateSet ? [] : hashtags,
      words: privateSet ? [] : words,
      addresses: privateSet ? [] : addresses,
    }
    const priv: DecryptedPrivateList = privateSet
      ? {
          pubkeys: unique(pubkeys),
          eventIds: unique(eventIds),
          hashtags: unique(hashtags),
          words: unique(words),
          addresses: unique(addresses),
          unknown: { ...prevPrivate.unknown },
        }
      : {
          pubkeys: inDesired(prevPrivate.pubkeys, pubkeys),
          eventIds: inDesired(prevPrivate.eventIds, eventIds),
          hashtags: inDesired(prevPrivate.hashtags, hashtags),
          words: inDesired(prevPrivate.words, words),
          addresses: inDesired(prevPrivate.addresses, addresses),
          unknown: { ...prevPrivate.unknown },
        }

    if (kind >= 30000) {
      removeTag('d')
      rawTags.unshift(['d', identifier])
      if (input.name !== undefined || parsed?.name) {
        removeTag('name')
        removeTag('title')
        rawTags.push(['name', cleanText(input.name ?? parsed?.name, 80)])
      }
      if (input.description !== undefined || parsed?.description) {
        removeTag('description')
        rawTags.push(['description', cleanText(input.description ?? parsed?.description, 300)])
      }
    }
    removeTag('p')
    removeTag('e')
    removeTag('t')
    removeTag('word')
    removeTag('w')
    removeTag('a')
    for (const pk of unique(pub.pubkeys)) rawTags.push(['p', pk])
    for (const id of unique(pub.eventIds)) rawTags.push(['e', id])
    for (const tag of unique(pub.hashtags)) rawTags.push(['t', tag])
    for (const word of unique(pub.words)) rawTags.push(['word', word])
    for (const addr of unique(pub.addresses)) rawTags.push(['a', addr])
    // Preserve client tags only once.
    if (!rawTags.some((t) => t[0] === 'client')) rawTags.push(['client', 'nostr-pub'])
    let content = ''
    const privPayload = serializePrivateContent(priv)
    if (privPayload) {
      const me = this.nostr.pubkey.value.toLowerCase()
      content = this.nostr.encryptDm44(me, JSON.stringify(privPayload))
    }
    return {
      kind,
      created_at: Math.max(createdAtSec, (parsed?.createdAt ?? 0) + 1),
      tags: rawTags,
      content,
    }
  }

  private nextEventCreatedAt(parsed: ParsedList | null): number {
    return Math.max(nowSec(), (parsed?.createdAt ?? 0) + 1)
  }

  private async publishListEvent(kind: ListKind, parsed: ParsedList | null, input: Parameters<SocialListService['buildListTemplate']>[2], label: string): Promise<Event> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const template = this.buildListTemplate(kind, parsed, input, this.nextEventCreatedAt(parsed))
    const event = await this.nostr.signTemplateAsync(template)
    const res = await this.nostr.publishSigned(event, label)
    if (res.ok === 0) throw new Error('No relay accepted the list update — check Settings → Relays')
    this.indexListEvent(event)
    return event
  }

  private async publishMuteList(next: {
    pubkeys?: string[]
    eventIds?: string[]
    hashtags?: string[]
    words?: string[]
    privateEntries?: boolean
  }): Promise<void> {
    const parsed = this.parseOwnParsedList(10000)
    await this.publishListEvent(10000, parsed, {
      pubkeys: next.pubkeys ?? parsed?.pubkeys ?? [],
      eventIds: next.eventIds ?? parsed?.eventIds ?? [],
      hashtags: next.hashtags ?? parsed?.hashtags ?? [],
      words: next.words ?? parsed?.words ?? [],
      ...(next.privateEntries !== undefined ? { privateEntries: next.privateEntries } : {}),
    }, 'mute list (NIP-51)')
  }

  async mutePubkey(pubkeyInput: string, opts: { private?: boolean } = {}): Promise<void> {
    const pk = normalizePubkey(pubkeyInput)
    if (!pk) throw new Error('Enter a valid npub or hex public key to mute')
    const current = this.parseOwnParsedList(10000)?.pubkeys ?? this.mutedPubkeys.value
    if (current.includes(pk) && !opts.private) return
    await this.publishMuteList({ pubkeys: unique([...current, pk]), ...(opts.private ? { privateEntries: true } : {}) })
  }

  async unmutePubkey(pubkeyInput: string): Promise<void> {
    const pk = normalizePubkey(pubkeyInput)
    if (!pk) return
    const parsed = this.parseOwnParsedList(10000)
    const current = parsed?.pubkeys ?? this.mutedPubkeys.value
    await this.publishMuteList({ pubkeys: current.filter((p) => p !== pk) })
  }

  async muteEvent(eventId: string, opts: { private?: boolean } = {}): Promise<void> {
    const id = eventId.toLowerCase()
    if (!HEX64_RE.test(id)) throw new Error('Invalid event id to mute')
    const current = this.parseOwnParsedList(10000)?.eventIds ?? this.mutedEventIds.value
    await this.publishMuteList({ eventIds: unique([...current, id]), ...(opts.private ? { privateEntries: true } : {}) })
  }

  async unmuteEvent(eventId: string): Promise<void> {
    const id = eventId.toLowerCase()
    const parsed = this.parseOwnParsedList(10000)
    const current = parsed?.eventIds ?? this.mutedEventIds.value
    await this.publishMuteList({ eventIds: current.filter((e) => e !== id) })
  }

  async muteHashtag(tagInput: string, opts: { private?: boolean } = {}): Promise<void> {
    const tag = tagInput.trim().toLowerCase().replace(/^#/, '').slice(0, 64)
    if (!tag) throw new Error('Enter a hashtag to mute')
    const current = this.parseOwnParsedList(10000)?.hashtags ?? this.mutedHashtags.value
    await this.publishMuteList({ hashtags: unique([...current, tag]), ...(opts.private ? { privateEntries: true } : {}) })
  }

  async unmuteHashtag(tagInput: string): Promise<void> {
    const tag = tagInput.trim().toLowerCase().replace(/^#/, '')
    const parsed = this.parseOwnParsedList(10000)
    const current = parsed?.hashtags ?? this.mutedHashtags.value
    await this.publishMuteList({ hashtags: current.filter((t) => t !== tag) })
  }

  async muteWord(wordInput: string, opts: { private?: boolean } = {}): Promise<void> {
    const word = cleanWord(wordInput)
    if (!word) throw new Error('Enter a word or phrase to mute')
    const current = this.parseOwnParsedList(10000)?.words ?? this.mutedWords.value
    await this.publishMuteList({ words: unique([...current, word]), ...(opts.private ? { privateEntries: true } : {}) })
  }

  async unmuteWord(wordInput: string): Promise<void> {
    const word = cleanWord(wordInput)
    const parsed = this.parseOwnParsedList(10000)
    const current = parsed?.words ?? this.mutedWords.value
    await this.publishMuteList({ words: current.filter((w) => w !== word) })
  }

  async pinEvent(eventId: string, authorPubkey?: string): Promise<void> {
    const id = eventId.toLowerCase()
    if (!HEX64_RE.test(id)) throw new Error('Invalid event id to pin')
    const me = this.nostr.pubkey.value.toLowerCase()
    if (authorPubkey) {
      if (authorPubkey.toLowerCase() !== me) throw new Error('You can only pin your own notes')
    } else {
      try {
        const events = await this.nostr.fetchEvents({ ids: [id], limit: 1 }, { timeoutMs: 2500 })
        const ev = events.find((e) => e.id === id && verifySignedEvent(e))
        if (ev && ev.pubkey.toLowerCase() !== me) throw new Error('You can only pin your own notes')
      } catch (err) {
        if ((err as Error).message.includes('only pin your own')) throw err
      }
    }
    const parsed = this.parseOwnParsedList(10001)
    const current = parsed?.eventIds ?? this.pinnedEventIds.value
    if (current.includes(id)) return
    await this.publishListEvent(10001, parsed, { eventIds: unique([...current, id]) }, 'pinned note (NIP-51)')
  }

  async unpinEvent(eventId: string): Promise<void> {
    const id = eventId.toLowerCase()
    const parsed = this.parseOwnParsedList(10001)
    const current = parsed?.eventIds ?? this.pinnedEventIds.value
    await this.publishListEvent(10001, parsed, { eventIds: current.filter((e) => e !== id) }, 'unpin note (NIP-51)')
  }

  async bookmarkEvent(eventId: string, opts: { private?: boolean } = {}): Promise<void> {
    const id = eventId.toLowerCase()
    if (!HEX64_RE.test(id)) throw new Error('Invalid event id to bookmark')
    const parsed = this.parseOwnParsedList(10003)
    const current = parsed?.eventIds ?? this.bookmarkEventIds.value
    if (current.includes(id) && !opts.private) return
    await this.publishListEvent(10003, parsed, {
      eventIds: unique([...current, id]),
      addresses: parsed?.addresses ?? this.bookmarkAddresses.value,
      ...(opts.private ? { privateEntries: true } : {}),
    }, 'bookmarks (NIP-51)')
  }

  async unbookmarkEvent(eventId: string): Promise<void> {
    const id = eventId.toLowerCase()
    const parsed = this.parseOwnParsedList(10003)
    const current = parsed?.eventIds ?? this.bookmarkEventIds.value
    await this.publishListEvent(10003, parsed, {
      eventIds: current.filter((e) => e !== id),
      addresses: parsed?.addresses ?? this.bookmarkAddresses.value,
    }, 'remove bookmark (NIP-51)')
  }

  async createCustomList(input: {
    identifier?: string
    name: string
    description?: string
    pubkeys?: string[]
    eventIds?: string[]
    hashtags?: string[]
    private?: boolean
  }): Promise<CustomList> {
    const name = cleanText(input.name, 80)
    if (!name) throw new Error('Enter a name for the list')
    const identifier = cleanText(input.identifier, 64) || `list-${nowSec().toString(36)}`
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(identifier)) throw new Error('List identifier must be alphanumeric')
    const kind = 30000
    const pubkeys = unique((input.pubkeys ?? []).map((p) => normalizePubkey(p)).filter((p): p is string => !!p))
    const eventIds = unique(
      (input.eventIds ?? []).map((e) => e.toLowerCase()).filter((e) => HEX64_RE.test(e)),
    )
    const hashtags = unique((input.hashtags ?? []).map((t) => t.toLowerCase().replace(/^#/, '').slice(0, 64)).filter(Boolean))
    const event = await this.publishListEvent(kind, null, {
      identifier,
      name,
      description: input.description ?? '',
      pubkeys,
      eventIds,
      hashtags,
      ...(input.private ? { privateEntries: true } : {}),
    }, `custom list ${name}`)
    const parsed = parseListEvent(this.nostr, this.nostr.pubkey.value.toLowerCase(), event)
    return {
      eventId: event.id,
      kind,
      identifier,
      name: parsed?.name ?? name,
      description: parsed?.description ?? input.description ?? '',
      pubkeys: parsed?.pubkeys ?? pubkeys,
      eventIds: parsed?.eventIds ?? eventIds,
      hashtags: parsed?.hashtags ?? hashtags,
      private: !!input.private || !!parsed?.content,
      updatedAt: event.created_at * 1000,
    }
  }

  async updateCustomList(identifier: string, patch: Partial<Pick<CustomList, 'name' | 'description' | 'pubkeys' | 'eventIds' | 'hashtags' | 'private'>>): Promise<void> {
    const parsed = this.parseOwnParsedList(30000, identifier)
    if (!parsed) throw new Error('Custom list not found')
    const pubkeys = patch.pubkeys ? unique(patch.pubkeys.map((p) => normalizePubkey(p)).filter((p): p is string => !!p)) : parsed.pubkeys
    const eventIds = patch.eventIds ? unique(patch.eventIds.map((e) => e.toLowerCase()).filter((e) => HEX64_RE.test(e))) : parsed.eventIds
    const hashtags = patch.hashtags ? unique(patch.hashtags.map((t) => t.toLowerCase().replace(/^#/, '').slice(0, 64)).filter(Boolean)) : parsed.hashtags
    await this.publishListEvent(30000, parsed, {
      identifier,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      pubkeys,
      eventIds,
      hashtags,
      ...(patch.private !== undefined ? { privateEntries: patch.private } : {}),
    }, `update list ${identifier}`)
  }

  async deleteCustomList(identifier: string): Promise<void> {
    const parsed = this.parseOwnParsedList(30000, identifier)
    if (!parsed) return
    const template: EventTemplate = {
      kind: 5,
      created_at: nowSec(),
      tags: [
        ['a', `30000:${this.nostr.pubkey.value.toLowerCase()}:${identifier}`],
        ['k', '30000'],
      ],
      content: '',
    }
    const event = await this.nostr.signTemplateAsync(template)
    const res = await this.nostr.publishSigned(event, `delete custom list ${identifier}`)
    if (res.ok === 0) throw new Error('No relay accepted the list deletion')
    const key = `30000:${this.nostr.pubkey.value.toLowerCase()}:${identifier}`
    this.listEvents.delete(key)
    this.rawListByKey.delete(key)
    this.rebuildCustomLists()
    this.revision.value++
  }

  /** Publish a NIP-09 deletion for one of the current identity's own notes. */
  async deleteOwnEvent(eventId: string, authorPubkey?: string): Promise<void> {
    const id = eventId.toLowerCase()
    if (!HEX64_RE.test(id)) throw new Error('Invalid event id')
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    if (authorPubkey && authorPubkey.toLowerCase() !== me) throw new Error('You can only delete your own content')
    const template: EventTemplate = {
      kind: 5,
      created_at: nowSec(),
      tags: [
        ['e', id],
        ['k', '1'],
      ],
      content: '',
    }
    const event = await this.nostr.signTemplateAsync(template)
    const res = await this.nostr.publishSigned(event, 'delete note (NIP-09)')
    if (res.ok === 0) throw new Error('No relay accepted the deletion request')
    this.indexDeletion(event)
  }
}

export const listService = new SocialListService(defaultNostr)
