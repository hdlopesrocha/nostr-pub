/**
 * Canonical NIP-02 social graph (kind 3).
 *
 * **Kind 3 is the single source of truth for all social Following relationships.**
 * This service is shared by the Social Subscriptions/Following feed, public profiles,
 * search following status, Messenger contacts and Games following views. There is no
 * separate Following database, collection or custom follow event.
 *
 * Kind-3 events are read without requiring the application hashtag; unknown tags,
 * relay-map `content` and p-tag metadata (relay hint + petname + extra fields) are
 * preserved on updates. Replaceable-event resolution uses newest `created_at`, then
 * lowest event id (NIP-01). Followers are indexed from verified kind-3 events that
 * p-tag the target identity.
 */
import { computed, ref, watch } from 'vue'
import type { Event, EventTemplate } from 'nostr-tools'
import { nip19 } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { CLIENT_TAG, KINDS, nowSec, verifySignedEvent } from './protocol'
import { cleanContactName, normalizePubkeyInput } from './messengerProtocol'

const HEX64_RE = /^[0-9a-f]{64}$/
const PROFILE_GRAPH_CACHE_MS = 60_000

export interface GraphContact {
  pubkey: string
  npub: string
  name: string
}

export interface SocialCounts {
  following: number
  followers: number
  loadedAt: number
}

export interface ProfileGraphState {
  following: GraphContact[]
  followers: Array<{ pubkey: string; npub: string }>
  counts: SocialCounts | null
  loading: boolean
  loaded: boolean
  hasEvent: boolean
  error: string
}

interface ProfileWatchEntry {
  token: number
  refs: number
  unsub: (() => void) | null
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error'
}

/** Parse valid kind-3 p tags, deduplicating contacts by normalized public key. */
export function parseKind3Contacts(event: Event): GraphContact[] {
  const out: GraphContact[] = []
  for (const tag of event.tags ?? []) {
    if (!Array.isArray(tag) || tag[0] !== 'p' || typeof tag[1] !== 'string') continue
    const pk = normalizePubkeyInput(tag[1])
    if (!pk || out.some((c) => c.pubkey === pk)) continue
    out.push({ pubkey: pk, npub: nip19.npubEncode(pk), name: cleanContactName(tag[3]) })
  }
  return out
}

/** NIP-01 replaceable-event ordering for kind 3: newest created_at, tie-break lowest id. */
export function isNewerContactListEvent(candidate: Event, current: Event | null | undefined): boolean {
  if (!current) return true
  if (candidate.id === current.id) return false
  if (candidate.created_at !== current.created_at) return candidate.created_at > current.created_at
  return candidate.id < current.id
}

/** Pick the latest valid kind-3 event for an author, deduplicating copies from multiple relays. */
export function chooseLatestContactList(events: Event[], author?: string): Event | null {
  let best: Event | null = null
  const expected = author?.toLowerCase()
  for (const event of events) {
    if (!event || event.kind !== KINDS.CONTACTS) continue
    if (expected && event.pubkey.toLowerCase() !== expected) continue
    try {
      if (!verifySignedEvent(event)) continue
    } catch {
      continue
    }
    if (isNewerContactListEvent(event, best)) best = event
  }
  return best
}

async function signEvent(nostr: NostrService, template: EventTemplate): Promise<Event> {
  if (typeof nostr.signTemplateAsync === 'function') return await nostr.signTemplateAsync(template)
  return nostr.sign(template)
}

export class SocialGraphService {
  readonly following = ref<GraphContact[]>([])
  readonly followers = ref<Array<{ pubkey: string; npub: string }>>([])
  readonly followersByPubkey = ref<Record<string, Array<{ pubkey: string; npub: string }>>>({})
  readonly followingByPubkey = ref<Record<string, GraphContact[]>>({})
  readonly countsByPubkey = ref<Record<string, SocialCounts>>({})
  readonly profileGraphLoading = ref<Record<string, boolean>>({})
  readonly profileGraphLoaded = ref<Record<string, boolean>>({})
  readonly profileGraphHasEvent = ref<Record<string, boolean>>({})
  readonly profileGraphErrors = ref<Record<string, string>>({})
  readonly loading = ref(false)
  readonly ready = ref(false)
  readonly lastPublishError = ref('')
  readonly followingPubkeys = computed(() => this.following.value.map((c) => c.pubkey))

  private readonly nostr: NostrService
  private started = false
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private ownRawEvent: Event | null = null
  private ownCreatedAtSec = 0
  private followerRaw = new Map<string, Event>()
  /** Latest verified kind-3 event cache for other profiles (null = fetch succeeded, no event). */
  private followingCache = new Map<string, Event | null>()
  private profileLoadSeq = new Map<string, number>()
  private profileWatches = new Map<string, ProfileWatchEntry>()
  private profileWatchToken = 0
  private mutationChain: Promise<unknown> = Promise.resolve()
  private mutationInFlight = false
  private bufferedOwnEvents: Event[] = []

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.loadLocalCache()
    this.resubscribe()
    this.stopWatch = watch(
      () => `${this.nostr.hashtag.value}|${this.nostr.relays.value.join(',')}`,
      () => this.resubscribe(),
    )
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.ownRawEvent = null
        this.ownCreatedAtSec = 0
        this.followerRaw.clear()
        this.followers.value = []
        this.profileGraphErrors.value = {}
        this.profileGraphLoading.value = {}
        this.profileGraphLoaded.value = {}
        this.profileGraphHasEvent.value = {}
        this.followingByPubkey.value = {}
        this.countsByPubkey.value = {}
        this.loadLocalCache()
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
    this.stopWatch = null
    this.stopIdentityWatch?.()
    this.stopIdentityWatch = null
    for (const entry of this.profileWatches.values()) entry.unsub?.()
    this.profileWatches.clear()
  }

  refresh(): void {
    this.resubscribe()
  }

  private storageKey(kind: 'following' | 'followers', pubkey: string): string {
    return `nw.v1.socialGraph.${kind}.${pubkey}`
  }

  private loadLocalCache(): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) {
      this.following.value = []
      this.followers.value = []
      return
    }
    let contacts: GraphContact[] = []
    let followerList: Array<{ pubkey: string; npub: string }> = []
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(this.storageKey('following', me))
        if (raw) {
          const parsed = JSON.parse(raw) as unknown
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (!item || typeof item !== 'object') continue
              const rec = item as Record<string, unknown>
              const pk = normalizePubkeyInput(String(rec.pubkey ?? ''))
              if (!pk || contacts.some((c) => c.pubkey === pk)) continue
              contacts.push({ pubkey: pk, npub: nip19.npubEncode(pk), name: cleanContactName(rec.name) })
            }
          }
        }
        const rawFollowers = localStorage.getItem(this.storageKey('followers', me))
        if (rawFollowers) {
          const parsed = JSON.parse(rawFollowers) as unknown
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (!item || typeof item !== 'object') continue
              const pk = normalizePubkeyInput(String((item as Record<string, unknown>).pubkey ?? ''))
              if (pk && !followerList.some((f) => f.pubkey === pk)) followerList.push({ pubkey: pk, npub: nip19.npubEncode(pk) })
            }
          }
        }
      }
    } catch {
      /* ignore corrupt cache */
    }
    this.following.value = contacts
    this.followers.value = followerList
  }

  private persistCache(): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    try {
      if (typeof localStorage === 'undefined') return
      localStorage.setItem(
        this.storageKey('following', me),
        JSON.stringify(this.following.value.map((c) => ({ pubkey: c.pubkey, name: c.name }))),
      )
      localStorage.setItem(
        this.storageKey('followers', me),
        JSON.stringify(this.followers.value.map((f) => ({ pubkey: f.pubkey }))),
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
    this.unsub = this.nostr.subscribe(
      [
        { kinds: [KINDS.CONTACTS], authors: [me], limit: 5 },
        { kinds: [KINDS.CONTACTS], '#p': [me], limit: 500 },
      ],
      {
        onevent: (event) => this.onEvent(event),
        oneose: () => {
          this.loading.value = false
          this.ready.value = true
          void this.fetchInitial()
        },
        onclose: () => {
          this.loading.value = false
        },
      },
    )
    this.reopenProfileWatches()
  }

  private async fetchInitial(): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    try {
      const own = await this.queryKind3Events(me, 4000)
      const latest = chooseLatestContactList(own, me)
      if (latest) this.applyOwnContactEvent(latest)
      else {
        this.profileGraphHasEvent.value = { ...this.profileGraphHasEvent.value, [me]: !!this.ownRawEvent }
      }
      this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [me]: '' }
      this.profileGraphLoaded.value = { ...this.profileGraphLoaded.value, [me]: true }
    } catch (err) {
      this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [me]: errorMessage(err) }
      this.profileGraphLoaded.value = { ...this.profileGraphLoaded.value, [me]: !!(this.ownRawEvent || this.following.value.length) }
    }
    try {
      const followerEvents = await this.nostr.fetchEvents(
        { kinds: [KINDS.CONTACTS], '#p': [me], limit: 500 },
        { timeoutMs: 5000 },
      )
      for (const event of followerEvents) this.indexFollowerEvent(event)
      this.publishView()
    } catch {
      /* best effort */
    }
  }

  private async onEvent(event: Event): Promise<void> {
    if (event.kind !== KINDS.CONTACTS) return
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    if (event.pubkey.toLowerCase() === me) {
      if (this.mutationInFlight) {
        if (!this.bufferedOwnEvents.some((e) => e.id === event.id)) this.bufferedOwnEvents.push(event)
        return
      }
      this.applyOwnContactEvent(event)
    }
    if (event.tags.some((t) => t[0] === 'p' && t[1]?.toLowerCase() === me)) this.indexFollowerEvent(event)
  }

  private applyOwnContactEvent(event: Event): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me || event.kind !== KINDS.CONTACTS || event.pubkey.toLowerCase() !== me) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    if (this.ownRawEvent && !isNewerContactListEvent(event, this.ownRawEvent)) return
    this.ownRawEvent = event
    this.ownCreatedAtSec = Math.max(this.ownCreatedAtSec, event.created_at)
    this.following.value = parseKind3Contacts(event)
    this.profileGraphHasEvent.value = { ...this.profileGraphHasEvent.value, [me]: true }
    this.profileGraphLoaded.value = { ...this.profileGraphLoaded.value, [me]: true }
    this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [me]: '' }
    this.updateOwnCounts()
    this.persistCache()
  }

  private indexFollowerEvent(event: Event): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me || event.kind !== KINDS.CONTACTS) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    const author = event.pubkey.toLowerCase()
    if (author === me) return
    if (!event.tags.some((t) => t[0] === 'p' && t[1]?.toLowerCase() === me)) return
    const existing = this.followerRaw.get(author)
    if (existing && !isNewerContactListEvent(event, existing)) return
    this.followerRaw.set(author, event)
    this.publishView()
  }

  private publishView(): void {
    this.followers.value = [...this.followerRaw.keys()]
      .sort()
      .map((pk) => ({ pubkey: pk, npub: nip19.npubEncode(pk) }))
    this.updateOwnCounts()
    this.persistCache()
  }

  private updateOwnCounts(): void {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) return
    this.countsByPubkey.value = {
      ...this.countsByPubkey.value,
      [me]: {
        following: this.following.value.length,
        followers: this.followers.value.length,
        loadedAt: Date.now(),
      },
    }
  }

  /** Seed legacy locally stored messenger contacts when no canonical kind-3 exists yet. */
  migrateLocalContacts(contacts: Array<{ pubkey: string; name?: string }>): void {
    if (this.ownRawEvent || this.following.value.length) return
    const out: GraphContact[] = []
    for (const raw of contacts) {
      const pk = normalizePubkeyInput(raw.pubkey)
      if (!pk || out.some((c) => c.pubkey === pk)) continue
      out.push({ pubkey: pk, npub: nip19.npubEncode(pk), name: cleanContactName(raw.name ?? '') })
    }
    if (!out.length) return
    this.following.value = out
    this.updateOwnCounts()
    this.persistCache()
  }

  isFollowing(pubkeyInput: string | null | undefined): boolean {
    const pk = normalizePubkeyInput(pubkeyInput ?? '')
    if (!pk) return false
    return this.following.value.some((c) => c.pubkey === pk)
  }

  mutualFollows(pubkeyInput: string | null | undefined): boolean {
    const pk = normalizePubkeyInput(pubkeyInput ?? '')
    if (!pk) return false
    return this.isFollowing(pk) && this.followers.value.some((f) => f.pubkey === pk)
  }

  contactFor(pubkey: string): GraphContact | undefined {
    return this.following.value.find((c) => c.pubkey === pubkey.toLowerCase())
  }

  private buildContactListTemplate(contacts: GraphContact[], createdAtSec: number): EventTemplate {
    const baseTags = this.ownRawEvent ? this.ownRawEvent.tags.map((t) => [...t]) : []
    const previousP = new Map<string, string[]>()
    for (const tag of baseTags) {
      if (tag[0] === 'p' && typeof tag[1] === 'string') {
        const pk = normalizePubkeyInput(tag[1])
        if (pk) previousP.set(pk, tag)
      }
    }
    const tags: string[][] = baseTags.filter((t) => t[0] !== 'p')
    for (const contact of contacts) {
      const prev = previousP.get(contact.pubkey)
      const name = cleanContactName(contact.name)
      if (prev) {
        const next = [...prev]
        if (name) {
          next[2] = next[2] ?? ''
          next[3] = name
        } else if (next.length > 3) {
          next.splice(3, 1)
        }
        tags.push(next)
      } else if (name) {
        tags.push(['p', contact.pubkey, '', name])
      } else {
        tags.push(['p', contact.pubkey])
      }
    }
    if (!tags.some((t) => t[0] === 'client')) tags.push(['client', CLIENT_TAG])
    // Preserve the legacy app hashtag tag for Nostr Pub clients; standard
    // parsing never requires it and other clients simply ignore it.
    if (!tags.some((t) => t[0] === 't')) tags.push(['t', this.nostr.hashtag.value])
    return {
      kind: KINDS.CONTACTS,
      created_at: createdAtSec,
      tags,
      content: this.ownRawEvent?.content ?? '',
    }
  }

  private flushBufferedOwnEvents(): void {
    const events = this.bufferedOwnEvents.splice(0)
    for (const event of events) this.applyOwnContactEvent(event)
  }

  /** Bounded kind-3 query with an explicit unavailable/error result when relays are down. */
  private async queryKind3Events(authorPubkey: string, timeoutMs: number): Promise<Event[]> {
    const svc = this.nostr as unknown as {
      readRelayUrls?: () => string[]
      relays?: { value?: string[] }
      relayStates?: Record<string, { connected?: boolean; status?: string }>
    }
    const relays = typeof svc.readRelayUrls === 'function' ? svc.readRelayUrls() : [...(svc.relays?.value ?? [])]
    if (!relays.length) throw new Error('No relays configured to retrieve the Kind 3 contact list')
    let events: Event[]
    try {
      events = await this.nostr.fetchEvents(
        { kinds: [KINDS.CONTACTS], authors: [authorPubkey], limit: 5 },
        { timeoutMs },
      )
    } catch (err) {
      throw new Error(`Could not retrieve the Kind 3 contact list from relays: ${errorMessage(err)}`)
    }
    if (!events.length && svc.relayStates) {
      const unavailable = relays.every((url) => {
        const state = svc.relayStates?.[url]
        return !!state && state.connected === false && state.status !== 'connecting'
      })
      if (unavailable) throw new Error('Relays are unavailable — could not retrieve the Kind 3 contact list')
    }
    return events
  }

  /** Fetch the newest kind-3 event from relays before mutating to avoid overwriting newer remote lists. */
  private async refreshLatestOwnContacts(): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    let latest: Event | null
    try {
      const events = await this.queryKind3Events(me, 4000)
      latest = chooseLatestContactList(events, me)
    } catch (err) {
      const msg = errorMessage(err)
      this.lastPublishError.value = msg
      throw new Error(msg)
    }
    if (latest) this.applyOwnContactEvent(latest)
  }

  private enqueueOwnMutation<T>(work: () => Promise<T>): Promise<T> {
    const execute = async (): Promise<T> => {
      this.mutationInFlight = true
      this.bufferedOwnEvents = []
      this.lastPublishError.value = ''
      try {
        await this.refreshLatestOwnContacts()
        return await work()
      } finally {
        this.mutationInFlight = false
        this.flushBufferedOwnEvents()
      }
    }
    const run = this.mutationChain.then(execute, execute)
    this.mutationChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  private restoreAfterFailure(previous: GraphContact[], message: string): never {
    this.following.value = previous
    this.persistCache()
    this.lastPublishError.value = message
    throw new Error(message)
  }

  private async publishContacts(previous: GraphContact[]): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) this.restoreAfterFailure(previous, 'No Nostr identity available')
    const createdAt = Math.max(nowSec(), this.ownCreatedAtSec + 1, (this.ownRawEvent?.created_at ?? 0) + 1)
    const template = this.buildContactListTemplate(this.following.value, createdAt)
    this.lastPublishError.value = ''
    let event: Event
    try {
      event = await signEvent(this.nostr, template)
      if (
        !event ||
        event.kind !== KINDS.CONTACTS ||
        event.pubkey.toLowerCase() !== me ||
        !verifySignedEvent(event)
      ) {
        throw new Error('Signer did not produce a valid Kind 3 event for the active identity')
      }
    } catch (err) {
      this.restoreAfterFailure(previous, `Could not sign the Kind 3 contact list: ${errorMessage(err)}`)
    }
    let res: { ok: number; total: number }
    try {
      res = await this.nostr.publishSigned(event, `contact list (${this.following.value.length})`)
    } catch (err) {
      this.restoreAfterFailure(previous, `Could not publish the Kind 3 contact list: ${errorMessage(err)}`)
    }
    if (res.ok === 0) {
      this.restoreAfterFailure(previous, 'No relay accepted the contact list — check Settings → Relays')
    }
    this.ownRawEvent = event
    this.ownCreatedAtSec = Math.max(this.ownCreatedAtSec, createdAt)
    this.following.value = parseKind3Contacts(event)
    this.lastPublishError.value = ''
    this.updateOwnCounts()
    this.persistCache()
  }

  /** Follow a pubkey by updating and publishing the canonical NIP-02 kind-3 list. */
  async follow(input: string, name?: string): Promise<GraphContact> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) throw new Error('Enter a valid npub1… or 64-character hex public key')
    if (me && pubkey === me) throw new Error('You cannot follow your own identity')
    return await this.enqueueOwnMutation(async () => {
      const existing = this.contactFor(pubkey)
      const clean = cleanContactName(name)
      if (existing) {
        if (clean && clean !== existing.name) {
          const previous = [...this.following.value]
          this.following.value = this.following.value.map((c) => (c.pubkey === pubkey ? { ...c, name: clean } : c))
          await this.publishContacts(previous)
        }
        return this.contactFor(pubkey) ?? { ...existing, name: existing.name || clean }
      }
      const previous = [...this.following.value]
      const contact: GraphContact = { pubkey, npub: nip19.npubEncode(pubkey), name: clean }
      this.following.value = [...this.following.value, contact]
      await this.publishContacts(previous)
      return this.contactFor(pubkey) ?? contact
    })
  }

  /** Unfollow a pubkey by removing only its p tag from the canonical kind-3 list. */
  async unfollow(input: string): Promise<void> {
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) throw new Error('Enter a valid npub1… or 64-character hex public key')
    await this.enqueueOwnMutation(async () => {
      if (!this.isFollowing(pubkey)) return
      const previous = [...this.following.value]
      this.following.value = this.following.value.filter((c) => c.pubkey !== pubkey)
      await this.publishContacts(previous)
    })
  }

  /** Add or update a petname while preserving the rest of the kind-3 tags and metadata. */
  async setPetname(input: string, name: string): Promise<void> {
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) throw new Error('Invalid public key')
    await this.enqueueOwnMutation(async () => {
      const existing = this.contactFor(pubkey)
      const clean = cleanContactName(name)
      if (!existing) {
        const previous = [...this.following.value]
        this.following.value = [...this.following.value, { pubkey, npub: nip19.npubEncode(pubkey), name: clean }]
        await this.publishContacts(previous)
        return
      }
      if (existing.name === clean) return
      const previous = [...this.following.value]
      this.following.value = this.following.value.map((c) => (c.pubkey === pubkey ? { ...c, name: clean } : c))
      await this.publishContacts(previous)
    })
  }

  private applyProfileContactEvent(pk: string, event: Event): boolean {
    if (!event || event.kind !== KINDS.CONTACTS || event.pubkey.toLowerCase() !== pk) return false
    try {
      if (!verifySignedEvent(event)) return false
    } catch {
      return false
    }
    const previous = this.followingCache.get(pk) ?? null
    if (previous && !isNewerContactListEvent(event, previous)) return false
    this.followingCache.set(pk, event)
    const contacts = parseKind3Contacts(event)
    this.followingByPubkey.value = { ...this.followingByPubkey.value, [pk]: contacts }
    this.profileGraphHasEvent.value = { ...this.profileGraphHasEvent.value, [pk]: true }
    const existingFollowers = this.followersByPubkey.value[pk]?.length ?? this.countsByPubkey.value[pk]?.followers ?? 0
    this.countsByPubkey.value = {
      ...this.countsByPubkey.value,
      [pk]: { following: contacts.length, followers: existingFollowers, loadedAt: Date.now() },
    }
    return true
  }

  /** Subscribe to live kind-3 updates for a profile currently being viewed. Returns cleanup. */
  watchProfile(pubkeyInput: string): () => void {
    const pk = normalizePubkeyInput(pubkeyInput)
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!pk || pk === me) return () => undefined
    const existing = this.profileWatches.get(pk)
    if (existing) {
      existing.refs++
      const token = existing.token
      return () => this.releaseProfileWatch(pk, token)
    }
    const entry: ProfileWatchEntry = { token: ++this.profileWatchToken, refs: 1, unsub: null }
    this.profileWatches.set(pk, entry)
    this.subscribeProfileWatch(pk, entry)
    const token = entry.token
    return () => this.releaseProfileWatch(pk, token)
  }

  private subscribeProfileWatch(pk: string, entry: ProfileWatchEntry): void {
    if (!this.started) return
    entry.unsub?.()
    entry.unsub = this.nostr.subscribe(
      [{ kinds: [KINDS.CONTACTS], authors: [pk], limit: 5 }],
      {
        onevent: (event) => {
          if (event.kind !== KINDS.CONTACTS || event.pubkey.toLowerCase() !== pk) return
          if (this.applyProfileContactEvent(pk, event)) {
            this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [pk]: '' }
            this.profileGraphLoaded.value = { ...this.profileGraphLoaded.value, [pk]: true }
          }
        },
        oneose: () => undefined,
        onclose: () => undefined,
      },
    )
  }

  private reopenProfileWatches(): void {
    for (const [pk, entry] of this.profileWatches) this.subscribeProfileWatch(pk, entry)
  }

  private releaseProfileWatch(pk: string, token: number): void {
    const entry = this.profileWatches.get(pk)
    if (!entry || entry.token !== token) return
    entry.refs--
    if (entry.refs > 0) return
    entry.unsub?.()
    this.profileWatches.delete(pk)
  }

  /** Fetch and cache the social graph for another profile (kind 3 + followers). */
  async loadProfileGraph(pubkeyInput: string, opts: { force?: boolean } = {}): Promise<SocialCounts> {
    const pk = normalizePubkeyInput(pubkeyInput)
    if (!pk) return { following: 0, followers: 0, loadedAt: 0 }
    const me = this.nostr.pubkey.value?.toLowerCase()
    const cached = this.countsByPubkey.value[pk]
    if (pk === me) {
      if (!opts.force && this.profileGraphLoaded.value[pk] && this.countsByPubkey.value[pk] && Date.now() - this.countsByPubkey.value[pk].loadedAt < PROFILE_GRAPH_CACHE_MS) {
        return { following: this.following.value.length, followers: this.followers.value.length, loadedAt: Date.now() }
      }
      const seq = (this.profileLoadSeq.get(pk) ?? 0) + 1
      this.profileLoadSeq.set(pk, seq)
      this.profileGraphLoading.value = { ...this.profileGraphLoading.value, [pk]: true }
      this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [pk]: '' }
      try {
        const events = await this.queryKind3Events(pk, 3500)
        const latest = chooseLatestContactList(events, pk)
        if (latest) this.applyOwnContactEvent(latest)
        if (this.profileLoadSeq.get(pk) === seq) {
          this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [pk]: '' }
          this.profileGraphLoaded.value = { ...this.profileGraphLoaded.value, [pk]: true }
          this.updateOwnCounts()
        }
      } catch (err) {
        if (this.profileLoadSeq.get(pk) === seq) {
          this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [pk]: errorMessage(err) }
          this.profileGraphLoaded.value = { ...this.profileGraphLoaded.value, [pk]: !!(this.ownRawEvent || this.following.value.length) }
        }
      } finally {
        if (this.profileLoadSeq.get(pk) === seq) {
          this.profileGraphLoading.value = { ...this.profileGraphLoading.value, [pk]: false }
        }
      }
      return { following: this.following.value.length, followers: this.followers.value.length, loadedAt: Date.now() }
    }
    if (
      cached &&
      !opts.force &&
      this.profileGraphLoaded.value[pk] &&
      !this.profileGraphErrors.value[pk] &&
      Date.now() - cached.loadedAt < PROFILE_GRAPH_CACHE_MS
    ) {
      return cached
    }
    const seq = (this.profileLoadSeq.get(pk) ?? 0) + 1
    this.profileLoadSeq.set(pk, seq)
    this.profileGraphLoading.value = { ...this.profileGraphLoading.value, [pk]: true }
    this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [pk]: '' }
    let followingError = ''
    try {
      try {
        const events = await this.queryKind3Events(pk, 3500)
        const latest = chooseLatestContactList(events, pk)
        if (latest) {
          this.applyProfileContactEvent(pk, latest)
        } else if (!this.followingCache.has(pk) || this.followingCache.get(pk) === null) {
          this.followingCache.set(pk, null)
          this.followingByPubkey.value = { ...this.followingByPubkey.value, [pk]: [] }
          this.profileGraphHasEvent.value = { ...this.profileGraphHasEvent.value, [pk]: false }
        }
      } catch (err) {
        followingError = errorMessage(err)
      }
      if (this.profileLoadSeq.get(pk) !== seq) {
        return this.countsByPubkey.value[pk] ?? cached ?? { following: this.followingListFor(pk).length, followers: 0, loadedAt: Date.now() }
      }
      if (followingError) {
        this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [pk]: followingError }
        this.profileGraphLoaded.value = {
          ...this.profileGraphLoaded.value,
          [pk]: !!this.followingCache.get(pk),
        }
      } else {
        this.profileGraphErrors.value = { ...this.profileGraphErrors.value, [pk]: '' }
        this.profileGraphLoaded.value = { ...this.profileGraphLoaded.value, [pk]: true }
      }
      if (opts.force || !cached || !this.followersByPubkey.value[pk]) {
        try {
          const followerEvents = await this.nostr.fetchEvents(
            { kinds: [KINDS.CONTACTS], '#p': [pk], limit: 500 },
            { timeoutMs: 3500 },
          )
          if (this.profileLoadSeq.get(pk) === seq) {
            const authors = new Set<string>()
            for (const event of followerEvents) {
              if (!event || event.kind !== KINDS.CONTACTS) continue
              if (event.pubkey.toLowerCase() === pk) continue
              try {
                if (!verifySignedEvent(event)) continue
              } catch {
                continue
              }
              if (event.tags.some((t) => t[0] === 'p' && t[1]?.toLowerCase() === pk)) authors.add(event.pubkey.toLowerCase())
            }
            const list = [...authors]
              .sort()
              .map((author) => ({ pubkey: author, npub: nip19.npubEncode(author) }))
            this.followersByPubkey.value = { ...this.followersByPubkey.value, [pk]: list }
          }
        } catch {
          /* follower count failure does not make the Following list unavailable */
        }
      }
      if (this.profileLoadSeq.get(pk) !== seq) {
        return this.countsByPubkey.value[pk] ?? cached ?? { following: this.followingListFor(pk).length, followers: 0, loadedAt: Date.now() }
      }
      const following = this.followingListFor(pk).length
      const followers = this.followersByPubkey.value[pk]?.length ?? cached?.followers ?? 0
      const counts: SocialCounts = { following, followers, loadedAt: Date.now() }
      this.countsByPubkey.value = { ...this.countsByPubkey.value, [pk]: counts }
      return counts
    } finally {
      if (this.profileLoadSeq.get(pk) === seq) {
        this.profileGraphLoading.value = { ...this.profileGraphLoading.value, [pk]: false }
      }
    }
  }

  profileGraphStateFor(pubkeyInput: string | null | undefined): ProfileGraphState {
    const pk = normalizePubkeyInput(pubkeyInput ?? '')
    if (!pk) {
      return {
        following: [],
        followers: [],
        counts: null,
        loading: false,
        loaded: false,
        hasEvent: false,
        error: '',
      }
    }
    const me = this.nostr.pubkey.value?.toLowerCase()
    const own = pk === me
    return {
      following: this.followingListFor(pk),
      followers: this.followersListFor(pk),
      counts: this.countsFor(pk),
      loading: !!this.profileGraphLoading.value[pk],
      loaded: own ? !!this.profileGraphLoaded.value[pk] || !!this.ownRawEvent || this.following.value.length > 0 : !!this.profileGraphLoaded.value[pk],
      hasEvent: own ? !!this.ownRawEvent : !!this.profileGraphHasEvent.value[pk],
      error: this.profileGraphErrors.value[pk] ?? '',
    }
  }

  countsFor(pubkey: string | null | undefined): SocialCounts | null {
    if (!pubkey) return null
    const pk = pubkey.toLowerCase()
    if (pk === this.nostr.pubkey.value?.toLowerCase()) {
      return { following: this.following.value.length, followers: this.followers.value.length, loadedAt: Date.now() }
    }
    return this.countsByPubkey.value[pk] ?? null
  }

  followingListFor(pubkey: string): GraphContact[] {
    const pk = pubkey.toLowerCase()
    if (pk === this.nostr.pubkey.value?.toLowerCase()) return this.following.value
    if (HEX64_RE.test(pk) && this.followingByPubkey.value[pk]) return this.followingByPubkey.value[pk]
    const raw = this.followingCache.get(pk)
    return raw ? parseKind3Contacts(raw) : []
  }

  followersListFor(pubkey: string): Array<{ pubkey: string; npub: string }> {
    const pk = pubkey.toLowerCase()
    if (pk === this.nostr.pubkey.value?.toLowerCase()) return this.followers.value
    return this.followersByPubkey.value[pk] ?? []
  }
}

export const socialGraphService = new SocialGraphService(defaultNostr)
