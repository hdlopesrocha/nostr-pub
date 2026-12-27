/**
 * Interoperable social feed service.
 *
 * - Subscriptions (following) is the default and also powers the Home preview;
 *   it uses the canonical NIP-02 kind-3 contact list, batches author filters,
 *   merges/deduplicates events and paginates independently.
 * - Global feed subscribes to public kind-1 notes without any application
 *   hashtag requirement only when explicitly selected, using bounded relay
 *   queries and pagination. No Global subscription/fetch runs in the background.
 * - Both feeds share a bounded local event cache, persistent seen/cursor state,
 *   live updates, NIP-09 deletion handling, NIP-51 mutes/words/hashtags and
 *   existing Nostr Pub platform moderation filters.
 */
import { computed, reactive, ref, watch } from 'vue'
import type { Event, Filter } from 'nostr-tools'
import { nostr as defaultNostr, loadStored, store, type NostrService } from './nostr'
import { KINDS, verifySignedEvent } from './protocol'
import {
  SOCIAL_MARKERS,
  parseSocialPostEvent,
  type SocialPostRecord,
} from './socialProtocol'
import { profileService } from './profileService'
import { platformModerationService } from './platformModerationService'
import { listService, type SocialListService } from './listService'
import { socialGraphService, type SocialGraphService } from './socialGraphService'
import { relayListService } from './relayListService'

export type FeedName = 'global' | 'following'

const CACHE_STORAGE = 'nw.v1.social.feed.cache.v1'
// v2 intentionally ignores legacy persisted `global` selections from v1.2 so
// upgraded clients always start on Subscriptions. Global remains explicit opt-in.
const ACTIVE_FEED_STORAGE = 'nw.v1.social.feed.active.v2'
const MAX_CACHE_EVENTS = 1200
const MAX_SEEN_EVENTS = 5000
const AUTHOR_BATCH_SIZE = 80
const MAX_AUTHOR_FILTERS = 24

function feedPageSize(): number {
  try {
    if (typeof location !== 'undefined') {
      const raw = new URLSearchParams(location.search).get('feedLimit')
      const n = raw ? Number(raw) : NaN
      if (Number.isFinite(n) && n >= 5 && n <= 200) return Math.floor(n)
    }
  } catch {
    /* ignore */
  }
  return 40
}

function isAnnouncement(event: Event): boolean {
  return event.tags.some(
    (t) =>
      t[0] === 't' &&
      (t[1] === SOCIAL_MARKERS.DISCUSSION || t[1] === SOCIAL_MARKERS.RADIO),
  )
}

function parseCachedEvents(raw: unknown): Event[] {
  if (!Array.isArray(raw)) return []
  const out: Event[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const e = item as Event
    if (e.kind !== KINDS.NOTE || typeof e.id !== 'string' || !Array.isArray(e.tags)) continue
    try {
      if (!verifySignedEvent(e)) continue
    } catch {
      continue
    }
    out.push(e)
  }
  return out
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

export class FeedService {
  // Default to the Subscriptions feed (NIP-02 kind-3 follows); Global is an explicit opt-in tab.
  readonly activeFeed = ref<FeedName>(
    loadStored<FeedName>(ACTIVE_FEED_STORAGE, 'following') === 'global' ? 'global' : 'following',
  )
  readonly posts = ref<SocialPostRecord[]>([])
  readonly globalPosts = ref<SocialPostRecord[]>([])
  readonly followingPosts = ref<SocialPostRecord[]>([])
  readonly loading = ref(true)
  readonly loadingGlobal = ref(true)
  readonly loadingFollowing = ref(false)
  readonly loadingOlderGlobal = ref(false)
  readonly loadingOlderFollowing = ref(false)
  readonly hasMoreGlobal = ref(true)
  readonly hasMoreFollowing = ref(true)
  readonly feedError = ref('')
  readonly relayFailures = reactive<Record<string, string>>({})
  readonly revision = ref(0)

  private readonly nostr: NostrService
  private readonly lists: SocialListService
  private readonly graph: SocialGraphService
  private readonly pageSize: number
  private postMap = new Map<string, SocialPostRecord>()
  private seen = new Map<string, number>()
  private cachedRaw = new Map<string, Event>()
  private cacheLoaded = false
  private started = false
  private globalUnsub: (() => void) | null = null
  private followingUnsub: (() => void) | null = null
  private stopGraphWatch: (() => void) | null = null
  private stopListsWatch: (() => void) | null = null
  private stopModerationWatch: (() => void) | null = null
  private stopRelaysWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private oldestGlobalSec = 0
  private oldestFollowingSec = 0
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private profileTimer: ReturnType<typeof setTimeout> | null = null
  private pendingProfilePks = new Set<string>()
  private followingSignature = ''
  private followingSetupSeq = 0
  private onRawEvent: ((event: Event) => void) | null = null
  private profilesEnabled: boolean

  constructor(
    nostr: NostrService = defaultNostr,
    opts: { lists?: SocialListService; graph?: SocialGraphService; profiles?: boolean; pageSize?: number } = {},
  ) {
    this.nostr = nostr
    this.lists = opts.lists ?? listService
    this.graph = opts.graph ?? socialGraphService
    this.profilesEnabled = opts.profiles ?? nostr === defaultNostr
    this.pageSize = Math.max(1, Math.floor(opts.pageSize ?? feedPageSize()))
  }

  setRawEventObserver(observer: ((event: Event) => void) | null): void {
    this.onRawEvent = observer
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.loadCache()
    this.refreshViews()
    this.setupSubscriptions()
    this.stopGraphWatch = watch(
      () => this.graph.followingPubkeys.value.slice().sort().join(','),
      () => {
        this.followingSignature = ''
        this.refreshViews()
        this.setupFollowingSubscription()
      },
    )
    this.stopListsWatch = watch(
      () => this.lists.revision.value,
      () => this.refreshViews(),
    )
    this.stopModerationWatch = watch(
      () => platformModerationService.moderationRevision.value,
      () => this.refreshViews(),
    )
    this.stopRelaysWatch = watch(
      () => this.nostr.relays.value.join(','),
      () => {
        // Keep cache/posts; restart subscriptions against the new relay set.
        this.setupSubscriptions()
      },
    )
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.followingSignature = ''
        this.setupFollowingSubscription()
        this.refreshViews()
      },
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.followingSetupSeq++
    this.globalUnsub?.()
    this.globalUnsub = null
    this.followingUnsub?.()
    this.followingUnsub = null
    this.stopGraphWatch?.()
    this.stopListsWatch?.()
    this.stopModerationWatch?.()
    this.stopRelaysWatch?.()
    this.stopIdentityWatch?.()
    this.stopGraphWatch = null
    this.stopListsWatch = null
    this.stopModerationWatch = null
    this.stopRelaysWatch = null
    this.stopIdentityWatch = null
    if (this.persistTimer) clearTimeout(this.persistTimer)
    if (this.profileTimer) clearTimeout(this.profileTimer)
  }

  refresh(): void {
    if (this.activeFeed.value === 'global') void this.refreshGlobal()
    else this.refreshFollowing()
  }

  refreshFollowing(): void {
    this.setupFollowingSubscription()
  }

  async refreshGlobal(): Promise<void> {
    this.feedError.value = ''
    if (this.activeFeed.value === 'global') this.setupGlobalSubscription()
    this.loadingGlobal.value = true
    try {
      const events = await this.nostr.fetchEvents(
        { kinds: [KINDS.NOTE], limit: this.pageSize },
        { timeoutMs: 5000 },
      )
      for (const event of events) this.ingestEvent(event)
      this.loadingGlobal.value = false
    } catch (err) {
      this.feedError.value = (err as Error)?.message ?? 'Could not refresh the global feed'
      this.loadingGlobal.value = false
    }
  }

  setActiveFeed(feed: FeedName): void {
    const next = feed === 'following' ? 'following' : 'global'
    const changed = this.activeFeed.value !== next
    this.activeFeed.value = next
    store(ACTIVE_FEED_STORAGE, next)
    if (!this.started) return
    if (next === 'global') {
      if (changed || !this.globalUnsub) void this.refreshGlobal()
      return
    }
    this.clearGlobalSubscription()
    this.setupFollowingSubscription()
  }

  private clearGlobalSubscription(): void {
    this.globalUnsub?.()
    this.globalUnsub = null
  }

  private loadCache(): void {
    if (this.cacheLoaded) return
    this.cacheLoaded = true
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(CACHE_STORAGE) : null
      if (!raw) return
      const parsed = JSON.parse(raw) as unknown
      for (const event of parseCachedEvents(parsed)) {
        // Let ingestEvent handle dedup/verification/indexing; pre-marking `seen`
        // here would make the cached post get skipped and disappear after reload.
        void this.ingestEvent(event, false)
      }
    } catch {
      /* corrupt cache is ignored */
    }
  }

  private schedulePersistCache(): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      try {
        if (typeof localStorage === 'undefined') return
        const events = [...this.cachedRaw.values()]
          .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
          .slice(0, MAX_CACHE_EVENTS)
        localStorage.setItem(CACHE_STORAGE, JSON.stringify(events))
      } catch {
        /* quota */
      }
    }, 150)
  }

  private rememberSeen(id: string, createdAt: number): void {
    this.seen.set(id, createdAt)
    if (this.seen.size > MAX_SEEN_EVENTS) {
      const first = this.seen.keys().next().value
      if (first !== undefined) this.seen.delete(first)
    }
  }

  private rememberRaw(event: Event): void {
    this.cachedRaw.set(event.id, event)
    if (this.cachedRaw.size > MAX_CACHE_EVENTS * 2) {
      const sorted = [...this.cachedRaw.values()].sort(
        (a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id),
      )
      for (const old of sorted.slice(0, sorted.length - MAX_CACHE_EVENTS)) {
        this.cachedRaw.delete(old.id)
      }
    }
  }

  private setupSubscriptions(): void {
    // Home and Social Subscriptions both stay live from the following graph.
    // Global relays are queried only when the user explicitly opens Global.
    this.setupFollowingSubscription()
    if (this.activeFeed.value === 'global') this.setupGlobalSubscription()
    else this.clearGlobalSubscription()
  }

  private setupGlobalSubscription(): void {
    this.globalUnsub?.()
    this.globalUnsub = null
    if (!this.started || this.activeFeed.value !== 'global') return
    this.loadingGlobal.value = this.postMap.size === 0
    const filter: Filter = { kinds: [KINDS.NOTE], limit: this.pageSize }
    const deletionFilter: Filter = { kinds: [5], limit: 100 }
    this.globalUnsub = this.nostr.subscribe([filter, deletionFilter], {
      onevent: (event) => {
        if (event.kind === 5) {
          this.lists.ingestDeletionEvent(event)
          return
        }
        this.ingestEvent(event, true)
      },
      oneose: () => {
        this.loadingGlobal.value = false
        this.loading.value = false
      },
      onclose: (reasons) => {
        this.loadingGlobal.value = false
        if (reasons.length) {
          for (const r of reasons) {
            this.relayFailures[r.url] = r.reason || 'Subscription closed'
          }
          if (this.postMap.size === 0) this.feedError.value = 'Relay connection lost — retrying with available relays.'
        }
      },
    }, { relays: this.readRelays() })
  }

  private readRelays(): string[] {
    const svc = this.nostr as unknown as { readRelayUrls?: () => string[]; relays: { value: string[] } }
    if (typeof svc.readRelayUrls === 'function') return svc.readRelayUrls()
    return [...(svc.relays?.value ?? [])]
  }

  private setupFollowingSubscription(): void {
    this.followingUnsub?.()
    this.followingUnsub = null
    const token = ++this.followingSetupSeq
    if (!this.started) return
    const authors = this.graph.followingPubkeys.value.slice().sort()
    const signature = authors.join(',')
    if (!authors.length) {
      this.followingSignature = ''
      this.loadingFollowing.value = false
      this.hasMoreFollowing.value = false
      this.refreshViews()
      return
    }
    this.followingSignature = signature
    this.loadingFollowing.value = this.followingPosts.value.length === 0
    this.hasMoreFollowing.value = true
    const batches = chunk(authors, AUTHOR_BATCH_SIZE).slice(0, MAX_AUTHOR_FILTERS)
    const filters: Filter[] = batches.map((batch) => ({
      kinds: [KINDS.NOTE],
      authors: batch,
      limit: Math.max(this.pageSize, 30),
    }))
    const subscribeWithRelays = (relays: string[]): void => {
      if (!this.started || token !== this.followingSetupSeq) return
      this.followingUnsub?.()
      this.followingUnsub = this.nostr.subscribe(filters, {
        onevent: (event) => {
          if (event.kind === 5) {
            this.lists.ingestDeletionEvent(event)
            return
          }
          this.ingestEvent(event, true)
        },
        oneose: () => {
          this.loadingFollowing.value = false
        },
        onclose: (reasons) => {
          this.loadingFollowing.value = false
          for (const r of reasons) this.relayFailures[r.url] = r.reason || 'Subscription closed'
        },
      }, { relays })
      void this.fetchInitialFollowing(batches, relays)
    }
    if (this.nostr !== defaultNostr) {
      subscribeWithRelays(this.readRelays())
      return
    }
    // Merge NIP-65 read relays discovered from a bounded prefix of followed
    // authors with configured read relays; fail open to configured relays.
    void Promise.race([
      relayListService.discoverReadRelays(authors, 6),
      new Promise<string[]>((resolve) => setTimeout(() => resolve([]), 1400)),
    ])
      .then((extra) => {
        const allowed = new Set(this.readRelays())
        const relayConfigs = this.nostr.relayConfigs?.value ?? []
        for (const url of extra) {
          const cfg = relayConfigs.find((c) => c.url === url)
          if (!cfg || cfg.enabled) allowed.add(url)
        }
        subscribeWithRelays([...allowed])
      })
      .catch(() => subscribeWithRelays(this.readRelays()))
  }

  private async fetchInitialFollowing(batches: string[][], relays?: string[]): Promise<void> {
    const timeoutMs = 4500
    const results = await Promise.allSettled(
      batches.slice(0, MAX_AUTHOR_FILTERS).map((batch) =>
        this.nostr.fetchEvents(
          { kinds: [KINDS.NOTE], authors: batch, limit: 50 },
          { timeoutMs, ...(relays?.length ? { relays } : {}) },
        ),
      ),
    )
    for (const result of results) {
      if (result.status === 'fulfilled') {
        for (const event of result.value) this.ingestEvent(event, true)
      }
    }
    this.loadingFollowing.value = false
  }

  private async ingestEvent(event: Event, live = false): Promise<void> {
    if (!event || event.kind !== KINDS.NOTE) return
    if (this.onRawEvent) {
      try {
        this.onRawEvent(event)
      } catch {
        /* listener must not break feed indexing */
      }
    }
    if (this.seen.has(event.id)) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    this.seen.set(event.id, event.created_at)
    if (this.seen.size > MAX_SEEN_EVENTS) {
      const first = this.seen.keys().next().value
      if (first !== undefined) this.seen.delete(first)
    }
    if (isAnnouncement(event)) return
    let record: SocialPostRecord
    try {
      const payload = parseSocialPostEvent(event)
      record = { id: event.id, eventId: event.id, event, payload }
    } catch {
      return
    }
    // NIP-09 author-verified deletion requests hide the event from cache views;
    // events are intentionally retained in the raw cache for audit/dedup.
    if (this.lists.isDeleted(record.eventId, record.payload.authorPubkey)) {
      // If the deletion arrived before the post, query once for older cached
      // events is unnecessary because the request is already known.
    }
    this.rememberRaw(event)
    this.cachedRaw.set(event.id, event)
    this.postMap.set(event.id, record)
    this.queueProfiles([record.payload.authorPubkey, ...(record.payload.mentions ?? [])])
    this.refreshViews()
    this.schedulePersistCache()
    void live
  }

  /** Public ingestion used by locally published events and tests. */
  ingestLocalEvent(event: Event): SocialPostRecord | null {
    void this.ingestEvent(event, true)
    return this.postMap.get(event.id) ?? null
  }

  async ingestEventAsync(event: Event, live = true): Promise<SocialPostRecord | null> {
    await this.ingestEvent(event, live)
    return this.postMap.get(event.id) ?? null
  }

  private queueProfiles(pubkeys: string[]): void {
    if (!this.profilesEnabled) return
    for (const pk of pubkeys) if (/^[0-9a-f]{64}$/.test(pk)) this.pendingProfilePks.add(pk)
    if (this.profileTimer) return
    this.profileTimer = setTimeout(() => {
      this.profileTimer = null
      const list = [...this.pendingProfilePks]
      this.pendingProfilePks.clear()
      if (list.length) profileService.ensureProfiles(list)
    }, 80)
  }

  private refreshViews(): void {
    const visible = [...this.postMap.values()].filter((post) => this.isVisible(post))
    visible.sort(
      (a, b) =>
        b.payload.createdAt - a.payload.createdAt ||
        b.eventId.localeCompare(a.eventId),
    )
    const following = new Set(this.graph.followingPubkeys.value)
    const followingVisible = visible.filter((post) => following.has(post.payload.authorPubkey))
    this.posts.value = visible
    this.globalPosts.value = visible
    this.followingPosts.value = followingVisible
    const globalOldest = visible.reduce((min, p) => Math.min(min, p.event.created_at), Number.POSITIVE_INFINITY)
    if (Number.isFinite(globalOldest)) this.oldestGlobalSec = Math.max(this.oldestGlobalSec, globalOldest)
    const followingOldest = followingVisible.reduce((min, p) => Math.min(min, p.event.created_at), Number.POSITIVE_INFINITY)
    if (Number.isFinite(followingOldest)) this.oldestFollowingSec = Math.max(this.oldestFollowingSec, followingOldest)
    this.loading.value = this.loadingGlobal.value && visible.length === 0
    this.revision.value++
  }

  private isVisible(post: SocialPostRecord): boolean {
    if (this.lists.isDeleted(post.eventId, post.payload.authorPubkey)) return false
    if (
      this.lists.isContentMuted({
        eventId: post.eventId,
        authorPubkey: post.payload.authorPubkey,
        hashtags: post.payload.hashtags,
        text: `${post.payload.title}\n${post.payload.body}`,
      })
    ) {
      return false
    }
    for (const mention of post.payload.mentions ?? []) {
      if (this.lists.isPubkeyMuted(mention)) return false
    }
    if (platformModerationService.isContentHidden('post', post.eventId)) return false
    if (platformModerationService.isProfileContentHidden(post.payload.authorPubkey)) return false
    return true
  }

  // -------------------------------------------------------------------------
  // Pagination
  // -------------------------------------------------------------------------

  async loadOlder(feed: FeedName = this.activeFeed.value): Promise<void> {
    if (feed === 'following') await this.loadOlderFollowing()
    else await this.loadOlderGlobal()
  }

  async loadOlderGlobal(): Promise<void> {
    if (this.loadingOlderGlobal.value || !this.hasMoreGlobal.value) return
    this.loadingOlderGlobal.value = true
    try {
      const visible = this.globalPosts.value
      const oldest = visible.length
        ? visible.reduce((min, p) => Math.min(min, p.event.created_at), Number.POSITIVE_INFINITY)
        : this.oldestGlobalSec
      if (!Number.isFinite(oldest) || oldest <= 0) {
        this.hasMoreGlobal.value = false
        return
      }
      const until = Math.max(0, Math.floor(oldest) - 1)
      const events = await this.nostr.fetchEvents(
        { kinds: [KINDS.NOTE], until, limit: this.pageSize },
        { timeoutMs: 5000 },
      )
      let fresh = 0
      for (const event of events) {
        if (!this.seen.has(event.id)) fresh++
        await this.ingestEvent(event, false)
      }
      this.oldestGlobalSec = until
      if (!events.length) this.hasMoreGlobal.value = false
      else if (until <= 1) this.hasMoreGlobal.value = false
      void fresh
    } catch (err) {
      this.feedError.value = (err as Error)?.message ?? 'Could not load older posts'
    } finally {
      this.loadingOlderGlobal.value = false
    }
  }

  async loadOlderFollowing(): Promise<void> {
    if (this.loadingOlderFollowing.value || !this.hasMoreFollowing.value) return
    const authors = this.graph.followingPubkeys.value.slice().sort()
    if (!authors.length) {
      this.hasMoreFollowing.value = false
      return
    }
    this.loadingOlderFollowing.value = true
    try {
      const visible = this.followingPosts.value
      const oldest = visible.length
        ? visible.reduce((min, p) => Math.min(min, p.event.created_at), Number.POSITIVE_INFINITY)
        : this.oldestFollowingSec
      if (!Number.isFinite(oldest) || oldest <= 0) {
        this.hasMoreFollowing.value = false
        return
      }
      const until = Math.max(0, Math.floor(oldest) - 1)
      const batches = chunk(authors, AUTHOR_BATCH_SIZE).slice(0, MAX_AUTHOR_FILTERS)
      const results = await Promise.allSettled(
        batches.map((batch) =>
          this.nostr.fetchEvents(
            { kinds: [KINDS.NOTE], authors: batch, until, limit: 30 },
            { timeoutMs: 4500 },
          ),
        ),
      )
      let total = 0
      for (const result of results) {
        if (result.status !== 'fulfilled') continue
        total += result.value.length
        for (const event of result.value) await this.ingestEvent(event, false)
      }
      this.oldestFollowingSec = until
      if (total === 0 || until <= 1) this.hasMoreFollowing.value = false
    } catch (err) {
      this.feedError.value = (err as Error)?.message ?? 'Could not load older following posts'
    } finally {
      this.loadingOlderFollowing.value = false
    }
  }

  // -------------------------------------------------------------------------
  // Lookup / thread helpers
  // -------------------------------------------------------------------------

  getPost(eventId: string): SocialPostRecord | undefined {
    return this.postMap.get(eventId)
  }

  allPosts(): SocialPostRecord[] {
    return [...this.postMap.values()].sort(
      (a, b) => b.payload.createdAt - a.payload.createdAt || a.eventId.localeCompare(b.eventId),
    )
  }

  rootIdFor(record: SocialPostRecord): string {
    const direct = record.payload.replyTo?.rootId ?? record.payload.replyTo?.eventId
    if (!record.payload.replyTo) return record.eventId
    const root = record.payload.replyTo.rootId ?? direct
    if (!root) return record.eventId
    // Resolve legacy single-parent chains when the parent is in cache.
    if (!record.payload.replyTo.rootId && direct) {
      let current = this.postMap.get(direct)
      const visited = new Set<string>()
      let resolved = direct
      while (current?.payload.replyTo && !visited.has(current.eventId)) {
        visited.add(current.eventId)
        const next = current.payload.replyTo.eventId
        resolved = next
        current = this.postMap.get(next)
      }
      return resolved
    }
    return root
  }

  rootPosts(): SocialPostRecord[] {
    return this.globalPosts.value.filter((post) => !post.payload.replyTo)
  }

  repliesFor(rootEventId: string): SocialPostRecord[] {
    return this.globalPosts.value
      .filter((post) => post.payload.replyTo && this.rootIdFor(post) === rootEventId)
      .sort((a, b) => a.payload.createdAt - b.payload.createdAt || a.eventId.localeCompare(b.eventId))
  }

  directRepliesFor(parentEventId: string): SocialPostRecord[] {
    return this.globalPosts.value
      .filter((post) => {
        const replyTo = post.payload.replyTo
        if (!replyTo) return false
        return replyTo.eventId === parentEventId || replyTo.rootId === parentEventId
      })
      .sort((a, b) => a.payload.createdAt - b.payload.createdAt || a.eventId.localeCompare(b.eventId))
  }

  async loadThread(rootEventId: string): Promise<void> {
    if (!/^[0-9a-f]{64}$/.test(rootEventId)) return
    try {
      if (!this.postMap.has(rootEventId)) {
        const roots = await this.nostr.fetchEvents({ ids: [rootEventId], limit: 1 }, { timeoutMs: 3500 })
        for (const event of roots) await this.ingestEvent(event, false)
      }
      const replies = await this.nostr.fetchEvents(
        { kinds: [KINDS.NOTE], '#e': [rootEventId], limit: 100 },
        { timeoutMs: 4500 },
      )
      for (const event of replies) await this.ingestEvent(event, false)
    } catch {
      /* best effort thread loading */
    }
  }

  activePosts(): SocialPostRecord[] {
    return this.activeFeed.value === 'following' ? this.followingPosts.value : this.globalPosts.value
  }

  /** Reload a cached event by id from relays (used by bookmarks/pinned links). */
  async loadEvent(eventId: string): Promise<SocialPostRecord | null> {
    if (this.postMap.has(eventId)) return this.postMap.get(eventId) ?? null
    try {
      const events = await this.nostr.fetchEvents({ ids: [eventId], limit: 1 }, { timeoutMs: 4000 })
      for (const event of events) await this.ingestEvent(event, false)
      return this.postMap.get(eventId) ?? null
    } catch {
      return null
    }
  }
}
