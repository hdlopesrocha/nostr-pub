/**
 * NIP-65 relay lists (kind 10002) and NIP-17 DM relay lists (kind 10050).
 */
import { reactive, ref } from 'vue'
import type { Event, EventTemplate } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService, type RelayConfig } from './nostr'
import { CLIENT_TAG, KINDS, nowSec, verifySignedEvent } from './protocol'

const HEX64_RE = /^[0-9a-f]{64}$/
const RELAY_LIST_CACHE_PREFIX = 'nw.v1.relayList.'
const DM_RELAY_CACHE_PREFIX = 'nw.v1.dmRelays.'

export interface Nip65Relay {
  url: string
  read: boolean
  write: boolean
}

export interface Nip65List {
  pubkey: string
  relays: Nip65Relay[]
  updatedAt: number
  eventId: string
}

function normalizeWsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let url = raw.trim()
  if (!url) return null
  if (!/^wss?:\/\//i.test(url)) url = `wss://${url}`
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return null
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return null
  }
}

export function parseNip65Tags(tags: string[][]): Nip65Relay[] {
  const byUrl = new Map<string, Nip65Relay>()
  for (const tag of tags ?? []) {
    if (!Array.isArray(tag) || tag[0] !== 'r') continue
    const url = normalizeWsUrl(tag[1])
    if (!url) continue
    const marker = typeof tag[2] === 'string' ? tag[2].trim().toLowerCase() : ''
    if (marker === 'read') {
      const existing = byUrl.get(url)
      byUrl.set(url, { url, read: true, write: existing?.write ?? false })
    } else if (marker === 'write') {
      const existing = byUrl.get(url)
      byUrl.set(url, { url, read: existing?.read ?? false, write: true })
    } else {
      byUrl.set(url, { url, read: true, write: true })
    }
  }
  return [...byUrl.values()]
}

export function parseDmRelayTags(tags: string[][]): string[] {
  const out: string[] = []
  for (const tag of tags ?? []) {
    if (!Array.isArray(tag) || (tag[0] !== 'relay' && tag[0] !== 'r')) continue
    const url = normalizeWsUrl(tag[1])
    if (url && !out.includes(url)) out.push(url)
  }
  return out
}

function latestEvent(events: Event[], kind: number, pubkey?: string): Event | null {
  let best: Event | null = null
  for (const event of events) {
    if (event.kind !== kind) continue
    if (pubkey && event.pubkey.toLowerCase() !== pubkey.toLowerCase()) continue
    try {
      if (!verifySignedEvent(event)) continue
    } catch {
      continue
    }
    if (!best || event.created_at > best.created_at || (event.created_at === best.created_at && event.id < best.id)) {
      best = event
    }
  }
  return best
}

export class RelayListService {
  readonly lists = reactive<Record<string, Nip65List>>({})
  readonly dmRelays = reactive<Record<string, string[]>>({})
  readonly loading = ref(false)

  private readonly nostr: NostrService
  private inflight = new Map<string, Promise<Nip65List | null>>()
  private dmInflight = new Map<string, Promise<string[]>>()

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  private loadCache<T>(prefix: string, pubkey: string): T | null {
    try {
      if (typeof localStorage === 'undefined') return null
      const raw = localStorage.getItem(`${prefix}${pubkey}`)
      return raw ? (JSON.parse(raw) as T) : null
    } catch {
      return null
    }
  }

  private saveCache(prefix: string, pubkey: string, value: unknown): void {
    try {
      if (typeof localStorage === 'undefined') return
      localStorage.setItem(`${prefix}${pubkey}`, JSON.stringify(value))
    } catch {
      /* ignore */
    }
  }

  async getUserRelayList(pubkeyInput: string, opts: { force?: boolean } = {}): Promise<Nip65List | null> {
    const pk = pubkeyInput.toLowerCase()
    if (!HEX64_RE.test(pk)) return null
    if (!opts.force && this.lists[pk]) return this.lists[pk]
    if (!opts.force) {
      const cached = this.loadCache<Nip65List>(RELAY_LIST_CACHE_PREFIX, pk)
      if (cached && Array.isArray(cached.relays) && Date.now() - cached.updatedAt < 24 * 60 * 60 * 1000) {
        this.lists[pk] = cached
        return cached
      }
    }
    const existing = this.inflight.get(pk)
    if (existing) return await existing
    const task = (async () => {
      try {
        const events = await this.nostr.fetchEvents({ kinds: [KINDS.RELAY_LIST], authors: [pk], limit: 3 }, { timeoutMs: 3500 })
        const latest = latestEvent(events, KINDS.RELAY_LIST, pk)
        if (!latest) return this.lists[pk] ?? null
        const list: Nip65List = {
          pubkey: pk,
          relays: parseNip65Tags(latest.tags),
          updatedAt: latest.created_at * 1000,
          eventId: latest.id,
        }
        this.lists[pk] = list
        this.saveCache(RELAY_LIST_CACHE_PREFIX, pk, list)
        return list
      } catch {
        return this.lists[pk] ?? null
      } finally {
        this.inflight.delete(pk)
      }
    })()
    this.inflight.set(pk, task)
    return await task
  }

  async readRelaysFor(pubkey: string): Promise<string[]> {
    const list = await this.getUserRelayList(pubkey)
    return list ? list.relays.filter((r) => r.read).map((r) => r.url) : []
  }

  async writeRelaysFor(pubkey: string): Promise<string[]> {
    const list = await this.getUserRelayList(pubkey)
    return list ? list.relays.filter((r) => r.write).map((r) => r.url) : []
  }

  async discoverReadRelays(pubkeys: string[], limit = 8): Promise<string[]> {
    const out: string[] = []
    for (const pk of pubkeys.slice(0, limit)) {
      for (const url of await this.readRelaysFor(pk)) {
        if (!out.includes(url)) out.push(url)
      }
    }
    // Never route to relays disabled by the user.
    const configured = new Set(this.nostr.relays.value)
    return out.filter((url) => configured.size === 0 || configured.has(url) || url.startsWith('wss://'))
  }

  /** Publish the current identity's NIP-65 relay list from configured relay permissions. */
  async publishCurrentRelayList(configs?: RelayConfig[]): Promise<Event> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const list = (configs ?? this.nostr.getRelayConfigs()).filter((c) => c.enabled && (c.read || c.write))
    if (!list.length) throw new Error('Configure at least one enabled relay before publishing a NIP-65 relay list')
    // Preserve unknown tags from our current relay-list event if present.
    let baseTags: string[][] = []
    try {
      const existing = await this.nostr.fetchEvents({ kinds: [KINDS.RELAY_LIST], authors: [me], limit: 1 }, { timeoutMs: 2500 })
      const latest = latestEvent(existing, KINDS.RELAY_LIST, me)
      if (latest) baseTags = latest.tags.filter((t) => t[0] !== 'r' && t[0] !== 'client').map((t) => [...t])
    } catch {
      /* best effort */
    }
    const tags: string[][] = [...baseTags]
    for (const cfg of list) {
      if (cfg.read && cfg.write) tags.push(['r', cfg.url])
      else if (cfg.read) tags.push(['r', cfg.url, 'read'])
      else tags.push(['r', cfg.url, 'write'])
    }
    tags.push(['client', CLIENT_TAG])
    const template: EventTemplate = {
      kind: KINDS.RELAY_LIST,
      created_at: Math.max(nowSec(), (this.lists[me]?.updatedAt ?? 0) / 1000 + 1),
      tags,
      content: '',
    }
    const event = await this.nostr.signTemplateAsync(template)
    const res = await this.nostr.publishSigned(event, `relay list (${list.length})`)
    if (res.ok === 0) throw new Error('No relay accepted the relay list — check Settings → Relays')
    const record: Nip65List = {
      pubkey: me,
      relays: parseNip65Tags(tags),
      updatedAt: event.created_at * 1000,
      eventId: event.id,
    }
    this.lists[me] = record
    this.saveCache(RELAY_LIST_CACHE_PREFIX, me, record)
    return event
  }

  // -------------------------------------------------------------------------
  // NIP-17 DM relays (kind 10050)
  // -------------------------------------------------------------------------

  async getDmRelays(pubkeyInput: string, opts: { force?: boolean } = {}): Promise<string[]> {
    const pk = pubkeyInput.toLowerCase()
    if (!HEX64_RE.test(pk)) return []
    if (!opts.force && this.dmRelays[pk]) return this.dmRelays[pk]
    if (!opts.force) {
      const cached = this.loadCache<{ relays: string[]; updatedAt: number }>(DM_RELAY_CACHE_PREFIX, pk)
      if (cached && Array.isArray(cached.relays) && Date.now() - cached.updatedAt < 24 * 60 * 60 * 1000) {
        this.dmRelays[pk] = cached.relays
        return cached.relays
      }
    }
    const existing = this.dmInflight.get(pk)
    if (existing) return await existing
    const task = (async () => {
      try {
        const events = await this.nostr.fetchEvents({ kinds: [KINDS.DM_RELAYS], authors: [pk], limit: 3 }, { timeoutMs: 3500 })
        const latest = latestEvent(events, KINDS.DM_RELAYS, pk)
        const relays = latest ? parseDmRelayTags(latest.tags) : []
        this.dmRelays[pk] = relays
        this.saveCache(DM_RELAY_CACHE_PREFIX, pk, { relays, updatedAt: Date.now() })
        return relays
      } catch {
        return this.dmRelays[pk] ?? []
      } finally {
        this.dmInflight.delete(pk)
      }
    })()
    this.dmInflight.set(pk, task)
    return await task
  }

  async publishDmRelayList(urls: string[]): Promise<Event> {
    const me = this.nostr.pubkey.value?.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const clean: string[] = []
    for (const raw of urls) {
      const url = normalizeWsUrl(raw)
      if (url && !clean.includes(url)) clean.push(url)
    }
    if (!clean.length) throw new Error('Enter at least one DM relay URL')
    if (clean.length > 8) throw new Error('Keep the DM relay list small (max 8 relays)')
    const template: EventTemplate = {
      kind: KINDS.DM_RELAYS,
      created_at: nowSec(),
      tags: [...clean.map((url) => ['relay', url]), ['client', CLIENT_TAG]],
      content: '',
    }
    const event = await this.nostr.signTemplateAsync(template)
    const res = await this.nostr.publishSigned(event, `DM relay list (${clean.length})`, { relays: [clean[0], ...this.nostr.writeRelayUrls()] })
    if (res.ok === 0) throw new Error('No relay accepted the DM relay list')
    this.dmRelays[me] = clean
    this.saveCache(DM_RELAY_CACHE_PREFIX, me, { relays: clean, updatedAt: Date.now() })
    return event
  }

  /** Resolve relays for sending a NIP-17 gift wrap to a recipient: recipient 10050 + sender 10050; fallback configured write relays. */
  async dmDeliveryRelays(recipientPubkey: string): Promise<string[]> {
    const me = this.nostr.pubkey.value?.toLowerCase() ?? ''
    const [recipientRelays, ownRelays] = await Promise.all([
      this.getDmRelays(recipientPubkey).catch(() => []),
      me ? this.getDmRelays(me).catch(() => []) : Promise.resolve([]),
    ])
    const out = [...new Set([...recipientRelays, ...ownRelays])]
    if (out.length) return out
    return this.nostr.writeRelayUrls()
  }
}

export const relayListService = new RelayListService(defaultNostr)
