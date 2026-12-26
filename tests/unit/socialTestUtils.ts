import { reactive, ref } from 'vue'
import { finalizeEvent, generateSecretKey, getPublicKey, nip04, nip44, verifyEvent, type Event, type EventTemplate, type Filter } from 'nostr-tools'
import type { NostrService, SubscribeHandlers } from '../../src/lib/nostr'
import { bytesToHex, hexToBytes } from '../../src/lib/crypto'

function eventMatchesFilter(filter: Filter, event: Event): boolean {
  if (Array.isArray(filter.ids) && !filter.ids.map((x) => x.toLowerCase()).includes(event.id.toLowerCase())) return false
  if (Array.isArray(filter.authors) && !filter.authors.map((x) => x.toLowerCase()).includes(event.pubkey.toLowerCase())) return false
  if (Array.isArray(filter.kinds) && !filter.kinds.includes(event.kind)) return false
  if (typeof filter.since === 'number' && event.created_at < filter.since) return false
  if (typeof filter.until === 'number' && event.created_at > filter.until) return false
  const search = (filter as Filter & { search?: string }).search
  if (typeof search === 'string' && search.trim()) {
    const hay = `${event.content}\n${JSON.stringify(event.tags)}`.toLowerCase()
    if (!hay.includes(search.trim().toLowerCase().replace(/^#/, ''))) return false
  }
  for (const [key, value] of Object.entries(filter)) {
    if (!key.startsWith('#') || key.length < 2) continue
    const name = key.slice(1)
    const wanted = Array.isArray(value) ? value.map((x) => String(x).toLowerCase()) : []
    if (!wanted.length) continue
    if (!event.tags.some((t) => t[0] === name && wanted.includes(String(t[1]).toLowerCase()))) return false
  }
  return true
}

function eventMatchesAny(filters: Filter[], event: Event): boolean {
  return filters.some((f) => eventMatchesFilter(f, event))
}

export class FakeRelayHub {
  events: Event[] = []
  subscribers = new Set<{ filters: Filter[]; handlers: SubscribeHandlers }>()

  publish(event: Event): void {
    if (this.events.some((e) => e.id === event.id)) return
    this.events.push(event)
    for (const sub of [...this.subscribers]) {
      if (eventMatchesAny(sub.filters, event)) sub.handlers.onevent(event)
    }
  }

  query(filters: Filter[]): Event[] {
    const out = new Map<string, Event>()
    for (const filter of filters) {
      let list = this.events.filter((event) => eventMatchesFilter(filter, event))
      list.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
      if (typeof filter.limit === 'number') list = list.slice(0, filter.limit)
      for (const event of list) out.set(event.id, event)
    }
    return [...out.values()].sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id))
  }

  subscribe(filters: Filter[], handlers: SubscribeHandlers): () => void {
    const sub = { filters, handlers }
    this.subscribers.add(sub)
    queueMicrotask(() => {
      if (!this.subscribers.has(sub)) return
      for (const event of this.query(filters)) handlers.onevent(event)
      handlers.oneose?.()
    })
    return () => {
      this.subscribers.delete(sub)
    }
  }
}

export interface FakeNostrClient {
  nostr: NostrService
  sk: Uint8Array
  pk: string
  hub: FakeRelayHub
  published: Event[]
  signTemplate(template: EventTemplate): Event
  publishRaw(event: Event): void
  setRelayInfo(url: string, info: Record<string, unknown>): void
}

export function createFakeNostrClient(hub: FakeRelayHub, opts: { sk?: Uint8Array; pk?: string } = {}): FakeNostrClient {
  const sk = opts.sk ?? generateSecretKey()
  const pk = getPublicKey(sk)
  const published: Event[] = []
  const relayConfigs = ref([{ url: 'wss://mock-relay', read: true, write: true, enabled: true }])
  const relayStates = reactive<Record<string, any>>({
    'wss://mock-relay': {
      url: 'wss://mock-relay',
      status: 'connected',
      connected: true,
      lastConnectedAt: Date.now(),
      lastError: '',
      latencyMs: 5,
      info: { name: 'Mock', supported_nips: [1, 2, 9, 11, 17, 25, 50, 51, 57, 65, 92] },
      infoUpdatedAt: Date.now(),
      authRequired: false,
      authenticated: false,
      lastEventAt: null,
      lastNotice: '',
    },
  })
  const pubkey = ref(pk)
  const npub = ref(`npub1mock${pk.slice(0, 8)}`)
  const hashtag = ref('nostr-pub')
  const relays = ref(['wss://mock-relay'])
  const raw: any = {
    pubkey,
    npub,
    hashtag,
    relays,
    relayConfigs,
    relayStates,
    signerKind: ref('local'),
    nip07Available: ref(false),
    identityVersion: ref(0),
    logs: ref([]),
    sign: (template: EventTemplate) => finalizeEvent(template, sk) as Event,
    signTemplateAsync: async (template: EventTemplate) => finalizeEvent(template, sk) as Event,
    publishSigned: async (event: Event, _label?: string) => {
      if (!verifyEvent(event)) throw new Error('bad signature')
      published.push(event)
      hub.publish(event)
      return { ok: 1, total: 1 }
    },
    fetchEvents: async (filter: Filter, options?: { timeoutMs?: number; relays?: string[] }) => {
      void options
      const list = hub.query([filter])
      if (Array.isArray(filter.authors) && filter.authors.length === 0) return []
      return list
    },
    subscribe: (filters: Filter[], handlers: SubscribeHandlers, _opts?: { relays?: string[] }) => hub.subscribe(filters, handlers),
    log: () => {},
    getSecretKeyHex: () => bytesToHex(sk),
    encryptDm: (peer: string, text: string) => nip04.encrypt(bytesToHex(sk), peer, text),
    decryptDm: (peer: string, cipher: string) => nip04.decrypt(bytesToHex(sk), peer, cipher),
    nip44ConversationKey: (peer: string) => nip44.getConversationKey(sk, peer),
    encryptDm44: (peer: string, text: string) => nip44.encrypt(text, nip44.getConversationKey(sk, peer)),
    decryptDm44: (peer: string, cipher: string) => nip44.decrypt(cipher, nip44.getConversationKey(sk, peer)),
    decryptAnyDm: (peer: string, cipher: string) => {
      if (cipher.includes('?iv=')) return nip04.decrypt(bytesToHex(sk), peer, cipher)
      return nip44.decrypt(cipher, nip44.getConversationKey(sk, peer))
    },
    readRelayUrls: () => ['wss://mock-relay'],
    writeRelayUrls: () => ['wss://mock-relay'],
    getRelayConfigs: () => relayConfigs.value.map((c: any) => ({ ...c })),
    addRelay: () => { throw new Error('not implemented in fake') },
    testRelay: async () => ({ ok: true, latencyMs: 5, error: '', info: relayStates['wss://mock-relay']?.info ?? null }),
    refreshRelayInfo: async (url: string) => relayStates[url]?.info ?? null,
    refreshAllRelayInfo: async () => {},
  }
  const nostr = raw as NostrService
  return {
    nostr,
    sk,
    pk,
    hub,
    published,
    signTemplate: (template: EventTemplate) => finalizeEvent(template, sk) as Event,
    publishRaw: (event: Event) => {
      if (!verifyEvent(event)) throw new Error('bad signature')
      hub.publish(event)
    },
    setRelayInfo: (url: string, info: Record<string, unknown>) => {
      relayConfigs.value = [...relayConfigs.value, { url, read: true, write: true, enabled: true }] as any
      relays.value = [...relays.value, url]
      relayStates[url] = { ...relayStates['wss://mock-relay'], url, info }
    },
  }
}

export async function flush(ms = 20): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

export function makeMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => void map.set(key, String(value)),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
}
