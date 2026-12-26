/**
 * NIP-23 long-form content (kind 30023 addressable articles).
 */
import { reactive, ref } from 'vue'
import type { Event, EventTemplate } from 'nostr-tools'
import { nip19 } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { CLIENT_TAG, KINDS, cleanText, nowSec, verifySignedEvent } from './protocol'
import { safeStandardMediaUrl } from './socialProtocol'

const HEX64_RE = /^[0-9a-f]{64}$/

export interface ArticleRecord {
  id: string
  eventId: string
  event: Event
  authorPubkey: string
  identifier: string
  title: string
  summary: string
  image: string
  publishedAt: number
  hashtags: string[]
  content: string
  updatedAt: number
}

function cleanBody(value: unknown, max = 200_000): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max)
}

export function articleAddress(pubkey: string, identifier: string): string {
  return `${KINDS.ARTICLE}:${pubkey.toLowerCase()}:${identifier}`
}

export function parseArticleEvent(event: Event): ArticleRecord | null {
  if (event.kind !== KINDS.ARTICLE) return null
  try {
    if (!verifySignedEvent(event)) return null
  } catch {
    return null
  }
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (!d || !/^[A-Za-z0-9_.:-]{1,128}$/.test(d)) return null
  const title = cleanText(event.tags.find((t) => t[0] === 'title')?.[1] ?? '', 160)
  const summary = cleanText(event.tags.find((t) => t[0] === 'summary')?.[1] ?? '', 500)
  const image = safeStandardMediaUrl(event.tags.find((t) => t[0] === 'image')?.[1] ?? '') ?? ''
  const publishedRaw = event.tags.find((t) => t[0] === 'published_at')?.[1]
  const publishedAt = publishedRaw && /^\d+$/.test(publishedRaw) ? Number(publishedRaw) * 1000 : event.created_at * 1000
  const hashtags = [
    ...new Set(
      event.tags
        .filter((t) => t[0] === 't' && typeof t[1] === 'string')
        .map((t) => t[1].toLowerCase().replace(/^#/, '').slice(0, 64))
        .filter(Boolean),
    ),
  ]
  const content = cleanBody(event.content)
  if (!title && !content) return null
  return {
    id: event.id,
    eventId: event.id,
    event,
    authorPubkey: event.pubkey.toLowerCase(),
    identifier: d,
    title: title || 'Untitled article',
    summary,
    image,
    publishedAt,
    hashtags,
    content,
    updatedAt: event.created_at * 1000,
  }
}

export class ArticleService {
  readonly articles = reactive<Record<string, ArticleRecord>>({})
  readonly byAddress = reactive<Record<string, ArticleRecord>>({})
  readonly loading = ref(false)

  private readonly nostr: NostrService

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  private index(event: Event): ArticleRecord | null {
    const parsed = parseArticleEvent(event)
    if (!parsed) return null
    const existing = this.byAddress[articleAddress(parsed.authorPubkey, parsed.identifier)]
    if (existing && existing.updatedAt > parsed.updatedAt) return existing
    this.articles[parsed.eventId] = parsed
    this.byAddress[articleAddress(parsed.authorPubkey, parsed.identifier)] = parsed
    return parsed
  }

  async publishArticle(input: {
    identifier?: string
    title: string
    summary?: string
    image?: string
    content: string
    hashtags?: string[]
    publishedAt?: number
  }): Promise<ArticleRecord> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const title = cleanText(input.title, 160)
    const content = cleanBody(input.content)
    if (!title) throw new Error('Enter an article title')
    if (!content) throw new Error('Write article content')
    const identifier =
      input.identifier?.trim() ||
      `article-${cleanText(title, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || nowSec()}`
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(identifier)) throw new Error('Invalid article identifier')
    const summary = cleanText(input.summary ?? '', 500)
    const image = safeStandardMediaUrl(input.image ?? '') ?? ''
    const hashtags = [
      ...new Set(
        (input.hashtags ?? [])
          .map((t) => t.toLowerCase().replace(/^#/, '').trim().slice(0, 64))
          .filter(Boolean),
      ),
    ]
    const tags: string[][] = [
      ['d', identifier],
      ['title', title],
      ...(summary ? [['summary', summary]] : []),
      ...(image ? [['image', image]] : []),
      ['published_at', String(Math.floor((input.publishedAt ?? Date.now()) / 1000))],
      ...hashtags.map((tag) => ['t', tag]),
      ['client', CLIENT_TAG],
    ]
    const existingForAddress = this.byAddress[articleAddress(me, identifier)]
    const template: EventTemplate = {
      kind: KINDS.ARTICLE,
      created_at: Math.max(nowSec(), Math.floor((existingForAddress?.updatedAt ?? 0) / 1000) + 1),
      tags,
      content,
    }
    const event = await this.nostr.signTemplateAsync(template)
    const res = await this.nostr.publishSigned(event, `article ${title.slice(0, 32)}`)
    if (res.ok === 0) throw new Error('No relay accepted the article — check Settings → Relays')
    const parsed = this.index(event)
    if (!parsed) throw new Error('Published article could not be parsed')
    return parsed
  }

  async deleteArticle(identifier: string): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(identifier)) throw new Error('Invalid article identifier')
    const addr = articleAddress(me, identifier)
    const template: EventTemplate = {
      kind: 5,
      created_at: nowSec(),
      tags: [['a', addr], ['k', String(KINDS.ARTICLE)]],
      content: '',
    }
    const event = await this.nostr.signTemplateAsync(template)
    const res = await this.nostr.publishSigned(event, `delete article ${identifier}`)
    if (res.ok === 0) throw new Error('No relay accepted the article deletion')
    delete this.byAddress[addr]
  }

  async fetchArticle(pubkey: string, identifier: string): Promise<ArticleRecord | null> {
    const pk = pubkey.toLowerCase()
    if (!HEX64_RE.test(pk)) return null
    const key = articleAddress(pk, identifier)
    if (this.byAddress[key]) return this.byAddress[key]
    try {
      const events = await this.nostr.fetchEvents(
        { kinds: [KINDS.ARTICLE], authors: [pk], '#d': [identifier], limit: 2 },
        { timeoutMs: 4500 },
      )
      let best: ArticleRecord | null = null
      for (const event of events) {
        const parsed = this.index(event)
        if (parsed && (!best || parsed.updatedAt > best.updatedAt)) best = parsed
      }
      return best ?? this.byAddress[key] ?? null
    } catch {
      return null
    }
  }

  async fetchByEventId(eventId: string): Promise<ArticleRecord | null> {
    if (!HEX64_RE.test(eventId.toLowerCase())) return null
    if (this.articles[eventId.toLowerCase()]) return this.articles[eventId.toLowerCase()]
    try {
      const events = await this.nostr.fetchEvents({ ids: [eventId.toLowerCase()], limit: 1 }, { timeoutMs: 4000 })
      let found: ArticleRecord | null = null
      for (const event of events) found = this.index(event) ?? found
      return found
    } catch {
      return null
    }
  }

  parseNaddrOrNevent(input: string): { pubkey?: string; identifier?: string; eventId?: string } | null {
    try {
      const decoded = nip19.decode(input.trim())
      if (decoded.type === 'naddr' && decoded.data.kind === KINDS.ARTICLE) {
        return { pubkey: decoded.data.pubkey, identifier: decoded.data.identifier }
      }
      if (decoded.type === 'nevent') return { eventId: decoded.data.id }
      if (decoded.type === 'note') return { eventId: decoded.data }
    } catch {
      /* ignore */
    }
    return null
  }

  async listAuthorArticles(pubkeyInput: string): Promise<ArticleRecord[]> {
    const pk = pubkeyInput.toLowerCase()
    if (!HEX64_RE.test(pk)) return []
    this.loading.value = true
    try {
      const events = await this.nostr.fetchEvents(
        { kinds: [KINDS.ARTICLE], authors: [pk], limit: 30 },
        { timeoutMs: 4500 },
      )
      const bestByAddress = new Map<string, ArticleRecord>()
      for (const event of events) {
        const parsed = this.index(event)
        if (!parsed) continue
        const addr = articleAddress(parsed.authorPubkey, parsed.identifier)
        const existing = bestByAddress.get(addr)
        if (!existing || parsed.updatedAt > existing.updatedAt) bestByAddress.set(addr, parsed)
      }
      return [...bestByAddress.values()].sort((a, b) => b.publishedAt - a.publishedAt)
    } catch {
      return []
    } finally {
      this.loading.value = false
    }
  }

  cachedArticlesFor(pubkey: string): ArticleRecord[] {
    const pk = pubkey.toLowerCase()
    return Object.values(this.byAddress)
      .filter((a) => a.authorPubkey === pk)
      .sort((a, b) => b.publishedAt - a.publishedAt)
  }
}

export const articleService = new ArticleService(defaultNostr)
