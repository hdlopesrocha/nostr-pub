/**
 * Unified search and discovery: NIP-19/NIP-21 entities, NIP-05 profiles,
 * NIP-50 capability-aware relay search and local cache fallback.
 */
import { reactive, ref } from 'vue'
import type { Event, Filter } from 'nostr-tools'
import { nip19 } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, verifySignedEvent } from './protocol'
import { profileService, parseProfileMetadata, type NostrProfile } from './profileService'
import { nip05Service } from './nip05Service'
import { articleService, parseArticleEvent, type ArticleRecord } from './articleService'
import { parseSocialPostEvent, type SocialPostRecord } from './socialProtocol'
import { listService, type SocialListService } from './listService'
import { parseNostrEntity, looksLikeSecret, type NostrEntity } from './nostrEntities'
import type { FeedService } from './feedService'
import { socialService } from './socialService'

const HEX64_RE = /^[0-9a-f]{64}$/
const MAX_RESULTS = 60

export interface SearchUserResult {
  pubkey: string
  npub: string
  profile: NostrProfile | null
  verifiedNip05: boolean
}

export interface SearchResponse {
  query: string
  empty: boolean
  posts: SocialPostRecord[]
  articles: ArticleRecord[]
  users: SearchUserResult[]
  entities: NostrEntity[]
  sources: { local: boolean; nip50: boolean; entity: boolean; nip05: boolean }
  warnings: string[]
  tookMs: number
}

function emptyResponse(query: string, warnings: string[] = []): SearchResponse {
  return {
    query,
    empty: true,
    posts: [],
    articles: [],
    users: [],
    entities: [],
    sources: { local: false, nip50: false, entity: false, nip05: false },
    warnings,
    tookMs: 0,
  }
}

export class SearchService {
  readonly results = ref<SearchResponse>(emptyResponse(''))
  readonly loading = ref(false)
  readonly recentQueries = ref<string[]>([])

  private readonly nostr: NostrService
  private readonly feed: FeedService
  private readonly lists: SocialListService

  constructor(nostr: NostrService = defaultNostr, opts: { feed: FeedService; lists?: SocialListService }) {
    this.nostr = nostr
    this.feed = opts.feed
    this.lists = opts.lists ?? listService
  }

  private async nip50Relays(): Promise<string[]> {
    const readUrls = typeof this.nostr.readRelayUrls === 'function' ? this.nostr.readRelayUrls() : [...this.nostr.relays.value]
    const missingInfo = readUrls.filter((url) => !this.nostr.relayStates?.[url]?.info && this.nostr.relayStates?.[url]?.info !== null)
    if (missingInfo.length && typeof this.nostr.refreshRelayInfo === 'function') {
      await Promise.allSettled(missingInfo.slice(0, 8).map((url) => this.nostr.refreshRelayInfo(url, 2500)))
    }
    return readUrls.filter((url) => {
      const info = this.nostr.relayStates?.[url]?.info
      return Array.isArray(info?.supported_nips) && info.supported_nips.includes(50)
    })
  }

  private parseEventToPost(event: Event): SocialPostRecord | null {
    if (event.kind !== KINDS.NOTE) return null
    try {
      if (!verifySignedEvent(event)) return null
    } catch {
      return null
    }
    try {
      const payload = parseSocialPostEvent(event)
      if (this.lists.isDeleted(event.id, payload.authorPubkey)) return null
      if (
        this.lists.isContentMuted({
          eventId: event.id,
          authorPubkey: payload.authorPubkey,
          hashtags: payload.hashtags,
          text: `${payload.title}\n${payload.body}`,
        })
      ) {
        return null
      }
      return { id: event.id, eventId: event.id, event, payload }
    } catch {
      return null
    }
  }

  private async loadProfileEvents(pubkeys: string[]): Promise<void> {
    const missing = pubkeys.filter((pk) => HEX64_RE.test(pk) && !profileService.get(pk))
    if (missing.length) profileService.ensureProfiles(missing)
  }

  private async fetchProfile(pubkey: string): Promise<NostrProfile | null> {
    const pk = pubkey.toLowerCase()
    let profile = profileService.get(pk)
    if (profile) return profile
    try {
      const events = await this.nostr.fetchEvents({ kinds: [0], authors: [pk], limit: 2 }, { timeoutMs: 3500 })
      let best: NostrProfile | null = null
      for (const event of events) {
        const parsed = profileService.ingestEvent(event)
        if (parsed && parsed.pubkey === pk && (!best || parsed.updatedAt > best.updatedAt)) best = parsed
      }
      if (best) profile = best
    } catch {
      /* best effort */
    }
    return profile ?? profileService.get(pk)
  }

  async search(queryInput: string, opts: { limit?: number } = {}): Promise<SearchResponse> {
    const started = Date.now()
    const query = (queryInput ?? '').trim()
    if (!query) {
      this.results.value = emptyResponse('')
      return this.results.value
    }
    if (looksLikeSecret(query)) {
      const response = emptyResponse(query, ['Secret keys (nsec/ncryptsec) are never searched, displayed or shared.'])
      this.results.value = response
      return response
    }
    this.loading.value = true
    const limit = Math.max(1, Math.min(opts.limit ?? 30, MAX_RESULTS))
    const warnings: string[] = []
    const posts = new Map<string, SocialPostRecord>()
    const articles = new Map<string, ArticleRecord>()
    const users = new Map<string, SearchUserResult>()
    const entities: NostrEntity[] = []
    const sources = { local: false, nip50: false, entity: false, nip05: false }

    try {
      const entity = parseNostrEntity(query)
      if (entity) entities.push(entity)
      if (entity && (entity.type === 'npub' || entity.type === 'nprofile' || entity.type === 'hex')) {
        sources.entity = true
        const pk = entity.pubkey
        if (!users.has(pk)) users.set(pk, { pubkey: pk, npub: nip19.npubEncode(pk), profile: null, verifiedNip05: false })
        const evalEntity = async () => {
          const [profile, events] = await Promise.all([
            this.fetchProfile(pk),
            this.nostr.fetchEvents({ kinds: [KINDS.NOTE, KINDS.ARTICLE], authors: [pk], limit: 30 }, { timeoutMs: 4000 }).catch(() => [] as Event[]),
          ])
          const user = users.get(pk)
          if (user) user.profile = profile
          if (profile?.nip05) {
            const res = await nip05Service.verify(profile.nip05, pk)
            if (user) user.verifiedNip05 = res.status === 'verified'
          }
          for (const event of events) {
            const post = this.parseEventToPost(event)
            if (post) posts.set(post.eventId, post)
            const article = parseArticleEvent(event)
            if (article) articles.set(article.eventId, article)
          }
        }
        await evalEntity()
      } else if (entity && entity.type === 'nip05') {
        sources.nip05 = true
        // Resolve the domain mapping first, then verify it through the cached NIP-05 service.
        try {
          const [name, domain] = entity.identifier.split('@')
          const res = await fetch(`https://${domain}/.well-known/nostr.json?name=${encodeURIComponent(name)}`, {
            headers: { Accept: 'application/json' },
          })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const data = (await res.json()) as { names?: Record<string, unknown> }
          const pk = typeof data.names?.[name] === 'string' ? (data.names[name] as string).toLowerCase() : null
          if (pk && HEX64_RE.test(pk)) {
            const verification = await nip05Service.verify(entity.identifier, pk)
            if (verification.status !== 'verified') throw new Error(verification.error || 'NIP-05 mapping validation failed')
            const profile = await this.fetchProfile(pk)
            users.set(pk, {
              pubkey: pk,
              npub: nip19.npubEncode(pk),
              profile,
              verifiedNip05: true,
            })
            const events = await this.nostr.fetchEvents(
              { kinds: [KINDS.NOTE, KINDS.ARTICLE], authors: [pk], limit: 20 },
              { timeoutMs: 3500 },
            ).catch(() => [] as Event[])
            for (const event of events) {
              const post = this.parseEventToPost(event)
              if (post) posts.set(post.eventId, post)
              const article = parseArticleEvent(event)
              if (article) articles.set(article.eventId, article)
            }
          } else {
            warnings.push('NIP-05 identifier did not resolve to a valid public key')
          }
        } catch (err) {
          warnings.push(`NIP-05 lookup failed: ${(err as Error)?.message ?? 'unavailable'}`)
        }
      } else if (entity && (entity.type === 'note' || entity.type === 'nevent')) {
        sources.entity = true
        try {
          const events = await this.nostr.fetchEvents({ ids: [entity.eventId], limit: 1 }, { timeoutMs: 4000 })
          for (const event of events) {
            const post = this.parseEventToPost(event)
            if (post) posts.set(post.eventId, post)
            const article = parseArticleEvent(event)
            if (article) articles.set(article.eventId, article)
          }
          if (!posts.size && !articles.size) warnings.push('Referenced event was not found on the configured read relays')
        } catch {
          warnings.push('Could not fetch the referenced event')
        }
      } else if (entity && entity.type === 'naddr') {
        sources.entity = true
        if (entity.kind === KINDS.ARTICLE) {
          const article = await articleService.fetchArticle(entity.pubkey, entity.identifier)
          if (article) {
            articles.set(article.eventId, article)
            users.set(article.authorPubkey, {
              pubkey: article.authorPubkey,
              npub: nip19.npubEncode(article.authorPubkey),
              profile: profileService.get(article.authorPubkey),
              verifiedNip05: false,
            })
          } else warnings.push('Article not found on the configured read relays')
        } else {
          try {
            const events = await this.nostr.fetchEvents(
              { kinds: [entity.kind], authors: [entity.pubkey], '#d': [entity.identifier], limit: 2 },
              { timeoutMs: 4000 },
            )
            for (const event of events) {
              const article = parseArticleEvent(event)
              if (article) articles.set(article.eventId, article)
            }
          } catch {
            warnings.push('Addressable event was not found')
          }
        }
      } else {
        // Local cached search (mutes/deletions already applied to feed posts).
        sources.local = true
        const term = entity?.type === 'hashtag' ? `#${entity.tag}` : query
        const lower = query.toLowerCase()
        const tagTerm = entity?.type === 'hashtag' ? entity.tag.toLowerCase() : null
        const localPosts = this.feed.globalPosts.value.filter((post) => {
          const hay = `${post.payload.title}\n${post.payload.body}\n${post.payload.hashtags.map((t) => `#${t}`).join(' ')}`.toLowerCase()
          if (tagTerm) return post.payload.hashtags.includes(tagTerm) || hay.includes(`#${tagTerm}`)
          return hay.includes(lower)
        })
        for (const post of localPosts.slice(0, limit)) posts.set(post.eventId, post)
        const localArticles = Object.values(articleService.byAddress).filter((article) => {
          const hay = `${article.title}\n${article.summary}\n${article.content}\n${article.hashtags.map((t) => `#${t}`).join(' ')}`.toLowerCase()
          if (tagTerm) return article.hashtags.includes(tagTerm) || hay.includes(`#${tagTerm}`)
          return hay.includes(lower)
        })
        for (const article of localArticles.slice(0, 10)) articles.set(article.eventId, article)
        // Local cached profile name search (case-insensitive substring).
        if (!tagTerm) {
          for (const profile of Object.values(profileService.profiles)) {
            if (users.size >= 20) break
            if (
              profile.displayName.toLowerCase().includes(lower) ||
              profile.name.toLowerCase().includes(lower) ||
              profile.nip05.toLowerCase().includes(lower)
            ) {
              users.set(profile.pubkey, {
                pubkey: profile.pubkey,
                npub: nip19.npubEncode(profile.pubkey),
                profile,
                verifiedNip05: !!profile.nip05 && nip05Service.isVerified(profile.nip05, profile.pubkey),
              })
            }
          }
        }

        // NIP-50 search only on relays that advertised support via NIP-11.
        const nip50 = await this.nip50Relays()
        if (nip50.length) {
          sources.nip50 = true
          const rawQuery = entity?.type === 'hashtag' ? `#${entity.tag}` : query
          const filter = { kinds: [KINDS.NOTE, KINDS.ARTICLE, 0], search: rawQuery, limit: Math.min(limit, 40) } as Filter & { search: string }
          try {
            const events = await this.nostr.fetchEvents(filter, { relays: nip50, timeoutMs: 5000 })
            for (const event of events) {
              if (event.kind === 0) {
                const profile = parseProfileMetadata(event)
                if (profile && !users.has(profile.pubkey)) {
                  users.set(profile.pubkey, {
                    pubkey: profile.pubkey,
                    npub: nip19.npubEncode(profile.pubkey),
                    profile,
                    verifiedNip05: false,
                  })
                }
              } else {
                const post = this.parseEventToPost(event)
                if (post) posts.set(post.eventId, post)
                const article = parseArticleEvent(event)
                if (article) articles.set(article.eventId, article)
              }
            }
          } catch {
            warnings.push('NIP-50 relay search failed; showing local cached results')
          }
        } else {
          // Hashtag fallback on any read relay (bounded); text query stays local.
          if (entity?.type === 'hashtag') {
            try {
              const events = await this.nostr.fetchEvents(
                { kinds: [KINDS.NOTE, KINDS.ARTICLE], '#t': [entity.tag], limit: Math.min(limit, 40) },
                { timeoutMs: 4500 },
              )
              for (const event of events) {
                const post = this.parseEventToPost(event)
                if (post) posts.set(post.eventId, post)
                const article = parseArticleEvent(event)
                if (article) articles.set(article.eventId, article)
              }
            } catch {
              /* local fallback only */
            }
          }
          warnings.push('No configured relay advertised NIP-50; showing local and hashtag results where available')
        }
      }
    } catch (err) {
      warnings.push((err as Error)?.message ?? 'Search failed')
    }

    await this.loadProfileEvents([...users.keys()])
    const sortedPosts = [...posts.values()]
      .sort((a, b) => b.payload.createdAt - a.payload.createdAt || a.eventId.localeCompare(b.eventId))
      .slice(0, limit)
    const sortedArticles = [...articles.values()]
      .sort((a, b) => b.publishedAt - a.publishedAt)
      .slice(0, Math.min(limit, 20))
    const sortedUsers = [...users.values()]
      .sort((a, b) => (b.profile?.displayName ?? '').localeCompare(a.profile?.displayName ?? ''))
      .slice(0, Math.min(limit, 20))
    const response: SearchResponse = {
      query,
      empty: !sortedPosts.length && !sortedArticles.length && !sortedUsers.length,
      posts: sortedPosts,
      articles: sortedArticles,
      users: sortedUsers,
      entities,
      sources,
      warnings,
      tookMs: Date.now() - started,
    }
    this.results.value = response
    if (query.length >= 2) {
      this.recentQueries.value = [query, ...this.recentQueries.value.filter((q) => q !== query)].slice(0, 8)
    }
    this.loading.value = false
    return response
  }

  clear(): void {
    this.results.value = emptyResponse('')
  }
}

export const searchService = new SearchService(defaultNostr, {
  feed: socialService.feed,
  lists: listService,
})
