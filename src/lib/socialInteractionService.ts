/**
 * Standard social interactions: NIP-25 reactions (kind 7), NIP-18 reposts
 * (kind 6 / generic kind 16), NIP-10 targets and NIP-56 reports (kind 1984).
 */
import { reactive, ref, watch } from 'vue'
import type { Event, EventTemplate } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { CLIENT_TAG, KINDS, cleanText, nowSec, verifySignedEvent } from './protocol'
import { listService, type SocialListService } from './listService'

const HEX64_RE = /^[0-9a-f]{64}$/
const MAX_SEEN = 6000

export interface ReactionRecord {
  id: string
  targetId: string
  targetAuthor: string | null
  author: string
  content: string
  createdAt: number
  isOwn: boolean
}

export interface ReactionSummary {
  targetId: string
  total: number
  counts: Record<string, number>
  myReaction: string | null
  myReactionEventId: string | null
}

export interface RepostRecord {
  id: string
  targetId: string
  targetAuthor: string | null
  targetKind: number
  author: string
  createdAt: number
  isOwn: boolean
}

export interface RepostSummary {
  targetId: string
  count: number
  authors: string[]
  myRepostEventId: string | null
}

export const NIP56_REPORT_TYPES = [
  'spam',
  'nudity',
  'malware',
  'illegal',
  'profanity',
  'impersonation',
  'other',
] as const
export type Nip56ReportType = (typeof NIP56_REPORT_TYPES)[number]

export function buildNip56ReportTemplate(input: {
  targetPubkey: string
  eventId?: string
  report: Nip56ReportType
  note?: string
  createdAt?: number
}): EventTemplate {
  const target = input.targetPubkey.toLowerCase()
  if (!HEX64_RE.test(target)) throw new Error('NIP-56 report requires a valid target public key')
  if (!NIP56_REPORT_TYPES.includes(input.report)) throw new Error('Invalid NIP-56 report type')
  const tags: string[][] = [['p', target]]
  if (input.eventId) {
    if (!HEX64_RE.test(input.eventId.toLowerCase())) throw new Error('Invalid NIP-56 event id')
    tags.push(['e', input.eventId.toLowerCase()])
  }
  tags.push(['report', input.report])
  tags.push(['client', CLIENT_TAG])
  return {
    kind: KINDS.REPORT,
    created_at: input.createdAt ?? nowSec(),
    tags,
    content: cleanText(input.note ?? '', 1000),
  }
}

function commentContent(input: unknown): string {
  const text = typeof input === 'string' ? input.trim() : '+'
  if (!text) return '+'
  if (text === '+' || text === '-') return text
  return text.slice(0, 64)
}

export class SocialInteractionService {
  readonly reactions = reactive<Record<string, ReactionRecord[]>>({})
  readonly reposts = reactive<Record<string, RepostRecord[]>>({})
  readonly loading = ref(false)
  readonly ready = ref(false)
  readonly revision = ref(0)

  private readonly nostr: NostrService
  private readonly lists: SocialListService
  private started = false
  private unsub: (() => void) | null = null
  private stopRelaysWatch: (() => void) | null = null
  private seen = new Set<string>()
  private reactionById = new Map<string, ReactionRecord>()
  private repostById = new Map<string, RepostRecord>()
  private loadedTargets = new Set<string>()
  private myDeletedEvents = new Set<string>()
  private lastCreatedAtSec = 0

  constructor(nostr: NostrService = defaultNostr, lists: SocialListService = listService) {
    this.nostr = nostr
    this.lists = lists
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.resubscribe()
    this.stopRelaysWatch = watch(
      () => this.nostr.relays.value.join(','),
      () => this.resubscribe(),
    )
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopRelaysWatch?.()
    this.stopRelaysWatch = null
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.loading.value = true
    this.unsub = this.nostr.subscribe(
      [{ kinds: [KINDS.REACTION, KINDS.REPOST, KINDS.GENERIC_REPOST], limit: 250 }],
      {
        onevent: (event) => this.indexEvent(event),
        oneose: () => {
          this.loading.value = false
          this.ready.value = true
        },
        onclose: () => {
          this.loading.value = false
        },
      },
    )
  }

  private nextCreatedAt(): number {
    const now = nowSec()
    this.lastCreatedAtSec = Math.max(now, this.lastCreatedAtSec + 1)
    return this.lastCreatedAtSec
  }

  private remember(id: string): boolean {
    if (this.seen.has(id)) return false
    this.seen.add(id)
    if (this.seen.size > MAX_SEEN) {
      const first = this.seen.values().next().value
      if (first) this.seen.delete(first)
    }
    return true
  }

  private async signTemplate(template: EventTemplate): Promise<Event> {
    if (typeof this.nostr.signTemplateAsync === 'function') return await this.nostr.signTemplateAsync(template)
    return this.nostr.sign(template)
  }

  private indexEvent(event: Event): void {
    if (!event || !([KINDS.REACTION, KINDS.REPOST, KINDS.GENERIC_REPOST] as number[]).includes(event.kind)) return
    if (!this.remember(event.id)) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    if (event.kind === KINDS.REACTION) this.indexReaction(event)
    else this.indexRepost(event)
  }

  private indexReaction(event: Event): void {
    const eTags = event.tags.filter((t) => t[0] === 'e' && typeof t[1] === 'string' && HEX64_RE.test(t[1].toLowerCase()))
    const targetTag = eTags[eTags.length - 1]
    if (!targetTag) return
    const targetId = targetTag[1].toLowerCase()
    const pTags = event.tags.filter((t) => t[0] === 'p' && typeof t[1] === 'string' && HEX64_RE.test(t[1].toLowerCase()))
    const targetAuthor = pTags[pTags.length - 1]?.[1]?.toLowerCase() ?? null
    const author = event.pubkey.toLowerCase()
    const record: ReactionRecord = {
      id: event.id,
      targetId,
      targetAuthor,
      author,
      content: commentContent(event.content),
      createdAt: event.created_at,
      isOwn: author === this.nostr.pubkey.value?.toLowerCase(),
    }
    this.reactionById.set(record.id, record)
    const list = this.reactions[targetId] ?? []
    if (!list.some((r) => r.id === record.id)) list.push(record)
    this.reactions[targetId] = list
    this.revision.value++
  }

  private indexRepost(event: Event): void {
    const eTags = event.tags.filter((t) => t[0] === 'e' && typeof t[1] === 'string' && HEX64_RE.test(t[1].toLowerCase()))
    const targetTag = eTags[0]
    if (!targetTag) return
    const targetId = targetTag[1].toLowerCase()
    const pTags = event.tags.filter((t) => t[0] === 'p' && typeof t[1] === 'string' && HEX64_RE.test(t[1].toLowerCase()))
    const targetAuthor = pTags[0]?.[1]?.toLowerCase() ?? null
    const kTag = event.tags.find((t) => t[0] === 'k' && /^\d+$/.test(t[1] ?? ''))
    const targetKind = kTag ? Number(kTag[1]) : event.kind === KINDS.REPOST ? 1 : 1
    const author = event.pubkey.toLowerCase()
    const record: RepostRecord = {
      id: event.id,
      targetId,
      targetAuthor,
      targetKind,
      author,
      createdAt: event.created_at,
      isOwn: author === this.nostr.pubkey.value?.toLowerCase(),
    }
    this.repostById.set(record.id, record)
    const list = this.reposts[targetId] ?? []
    if (!list.some((r) => r.id === record.id)) list.push(record)
    this.reposts[targetId] = list
    this.revision.value++
  }

  /** Load interaction events for a bounded set of target ids. */
  async ensureForEvents(eventIds: string[]): Promise<void> {
    const ids = [...new Set(eventIds.map((id) => id.toLowerCase()).filter((id) => HEX64_RE.test(id)))]
      .filter((id) => !this.loadedTargets.has(id))
      .slice(0, 40)
    if (!ids.length) return
    for (const id of ids) this.loadedTargets.add(id)
    try {
      const events = await this.nostr.fetchEvents(
        { kinds: [KINDS.REACTION, KINDS.REPOST, KINDS.GENERIC_REPOST], '#e': ids, limit: 300 },
        { timeoutMs: 4000 },
      )
      for (const event of events) this.indexEvent(event)
    } catch {
      for (const id of ids) this.loadedTargets.delete(id)
    }
  }

  private isReactionActive(record: ReactionRecord): boolean {
    if (this.myDeletedEvents.has(record.id)) return false
    return !this.lists.isDeleted(record.id, record.author)
  }

  private effectiveReactions(targetId: string): ReactionRecord[] {
    const list = (this.reactions[targetId.toLowerCase()] ?? []).filter((r) => this.isReactionActive(r))
    const latestByAuthor = new Map<string, ReactionRecord>()
    for (const record of list) {
      const existing = latestByAuthor.get(record.author)
      if (
        !existing ||
        record.createdAt > existing.createdAt ||
        (record.createdAt === existing.createdAt && record.id < existing.id)
      ) {
        latestByAuthor.set(record.author, record)
      }
    }
    return [...latestByAuthor.values()]
  }

  reactionSummaryFor(targetId: string): ReactionSummary {
    void this.revision.value
    void this.lists.revision.value
    const id = targetId.toLowerCase()
    const effective = this.effectiveReactions(id)
    const counts: Record<string, number> = {}
    for (const r of effective) counts[r.content] = (counts[r.content] ?? 0) + 1
    const me = this.nostr.pubkey.value?.toLowerCase()
    const mine = effective.find((r) => r.author === me) ?? null
    return {
      targetId: id,
      total: effective.length,
      counts,
      myReaction: mine?.content ?? null,
      myReactionEventId: mine?.id ?? null,
    }
  }

  reactionsFor(targetId: string): ReactionRecord[] {
    void this.revision.value
    return this.effectiveReactions(targetId.toLowerCase())
  }

  async react(targetEventId: string, content = '+', opts: { targetAuthor?: string; targetKind?: number } = {}): Promise<ReactionRecord> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const targetId = targetEventId.toLowerCase()
    if (!HEX64_RE.test(targetId)) throw new Error('Invalid reaction target event id')
    const reaction = commentContent(content)
    const current = this.reactionSummaryFor(targetId)
    if (current.myReaction === reaction && current.myReactionEventId) {
      await this.removeReaction(targetId)
      const remaining = this.reactionSummaryFor(targetId)
      return {
        id: current.myReactionEventId,
        targetId,
        targetAuthor: opts.targetAuthor?.toLowerCase() ?? null,
        author: me,
        content: reaction,
        createdAt: Math.floor(Date.now() / 1000),
        isOwn: true,
      }
    }
    const template: EventTemplate = {
      kind: KINDS.REACTION,
      created_at: this.nextCreatedAt(),
      tags: [
        ['e', targetId],
        ...(opts.targetAuthor?.toLowerCase() && HEX64_RE.test(opts.targetAuthor.toLowerCase())
          ? [['p', opts.targetAuthor.toLowerCase()]]
          : []),
        ...(opts.targetKind ? [['k', String(opts.targetKind)]] : [['k', '1']]),
        ['client', CLIENT_TAG],
      ],
      content: reaction,
    }
    const event = await this.signTemplate(template)
    const res = await this.nostr.publishSigned(event, `reaction ${reaction} → ${targetId.slice(0, 10)}…`)
    if (res.ok === 0) throw new Error('No relay accepted the reaction — check Settings → Relays')
    this.remember(event.id)
    this.indexReaction(event)
    return this.reactionById.get(event.id)!
  }

  async removeReaction(targetEventId: string): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const targetId = targetEventId.toLowerCase()
    const summary = this.reactionSummaryFor(targetId)
    if (!summary.myReactionEventId) return
    let currentId: string | null = summary.myReactionEventId
    const mine = (this.reactions[targetId] ?? []).filter((r) => r.author === me && this.isReactionActive(r))
    for (const record of mine) {
      this.myDeletedEvents.add(record.id)
      currentId = record.id
      const template: EventTemplate = {
        kind: 5,
        created_at: this.nextCreatedAt(),
        tags: [['e', record.id], ['k', String(KINDS.REACTION)]],
        content: '',
      }
      const event = await this.signTemplate(template)
      await this.nostr.publishSigned(event, `remove reaction ${record.id.slice(0, 10)}…`)
    }
    void currentId
    this.revision.value++
  }

  private activeReposts(targetId: string): RepostRecord[] {
    const list = (this.reposts[targetId.toLowerCase()] ?? []).filter(
      (r) => !this.myDeletedEvents.has(r.id) && !this.lists.isDeleted(r.id, r.author),
    )
    const latestByAuthor = new Map<string, RepostRecord>()
    for (const record of list) {
      const existing = latestByAuthor.get(record.author)
      if (
        !existing ||
        record.createdAt > existing.createdAt ||
        (record.createdAt === existing.createdAt && record.id < existing.id)
      ) {
        latestByAuthor.set(record.author, record)
      }
    }
    return [...latestByAuthor.values()]
  }

  repostSummaryFor(targetId: string): RepostSummary {
    void this.revision.value
    void this.lists.revision.value
    const id = targetId.toLowerCase()
    const active = this.activeReposts(id)
    const me = this.nostr.pubkey.value?.toLowerCase()
    const mine = active.find((r) => r.author === me) ?? null
    return {
      targetId: id,
      count: active.length,
      authors: active.map((r) => r.author).sort(),
      myRepostEventId: mine?.id ?? null,
    }
  }

  repostsForAuthor(pubkey: string): RepostRecord[] {
    void this.revision.value
    const pk = pubkey.toLowerCase()
    return [...this.repostById.values()]
      .filter((r) => r.author === pk && !this.myDeletedEvents.has(r.id) && !this.lists.isDeleted(r.id, pk))
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
  }

  async repost(input: { eventId: string; authorPubkey?: string; kind?: number }): Promise<RepostRecord> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const targetId = input.eventId.toLowerCase()
    if (!HEX64_RE.test(targetId)) throw new Error('Invalid repost target event id')
    const existing = this.repostSummaryFor(targetId)
    if (existing.myRepostEventId) throw new Error('You already reposted this note')
    const targetKind = input.kind ?? 1
    const generic = targetKind !== 1
    const tags: string[][] = [
      ['e', targetId],
      ...(input.authorPubkey?.toLowerCase() && HEX64_RE.test(input.authorPubkey.toLowerCase())
        ? [['p', input.authorPubkey.toLowerCase()]]
        : []),
      ['k', String(targetKind)],
      ['client', CLIENT_TAG],
    ]
    const template: EventTemplate = {
      kind: generic ? KINDS.GENERIC_REPOST : KINDS.REPOST,
      created_at: this.nextCreatedAt(),
      tags,
      content: '',
    }
    const event = await this.signTemplate(template)
    const res = await this.nostr.publishSigned(event, `${generic ? 'generic repost' : 'repost'} → ${targetId.slice(0, 10)}…`)
    if (res.ok === 0) throw new Error('No relay accepted the repost — check Settings → Relays')
    this.remember(event.id)
    this.indexRepost(event)
    return this.repostById.get(event.id)!
  }

  async unrepost(targetEventId: string): Promise<void> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const summary = this.repostSummaryFor(targetEventId)
    if (!summary.myRepostEventId) return
    const record = this.repostById.get(summary.myRepostEventId)
    if (!record) return
    const template: EventTemplate = {
      kind: 5,
      created_at: this.nextCreatedAt(),
      tags: [['e', record.id], ['k', String(record.targetKind === 1 ? KINDS.REPOST : KINDS.GENERIC_REPOST)]],
      content: '',
    }
    const event = await this.signTemplate(template)
    await this.nostr.publishSigned(event, `remove repost ${record.id.slice(0, 10)}…`)
    this.myDeletedEvents.add(record.id)
    this.revision.value++
  }

  /** Publish an interoperable NIP-56 report (separate from platform moderation). */
  async publishNip56Report(input: {
    targetPubkey: string
    eventId?: string
    report: Nip56ReportType
    note?: string
  }): Promise<Event> {
    if (!this.nostr.pubkey.value) throw new Error('No Nostr identity available')
    const template = buildNip56ReportTemplate(input)
    const event = await this.signTemplate(template)
    const res = await this.nostr.publishSigned(event, `NIP-56 report ${input.report} ${input.targetPubkey.slice(0, 8)}…`)
    if (res.ok === 0) throw new Error('No relay accepted the NIP-56 report')
    return event
  }
}

export const socialInteractionService = new SocialInteractionService(defaultNostr)
