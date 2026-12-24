/**
 * Nostr identity + relay access layer.
 *
 * - Each client owns a locally generated secp256k1 keypair (nsec) that is stored
 *   in localStorage and reused across sessions. Importing an nsec/hex key is supported.
 * - Relays, the app hashtag and ICE servers are persisted in localStorage.
 * - `SimplePool` from nostr-tools handles relay connections, publishing and
 *   subscriptions.
 */
import { ref } from 'vue'
import {
  SimplePool,
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  nip04,
  nip19,
  nip44,
  type Event,
  type EventTemplate,
  type Filter,
} from 'nostr-tools'
import { bytesToHex, hexToBytes } from './crypto'
import { DEFAULT_HASHTAG, KINDS, buildDeleteTemplate, normalizeHashtag, offerAddress } from './protocol'
import type { PublicConfig } from './types'

export const LS_KEYS = {
  secretKey: 'nw.v1.secretKey',
  relays: 'nw.v1.relays',
  hashtag: 'nw.v1.hashtag',
  iceServers: 'nw.v1.iceServers',
  hostName: 'nw.v1.hostName',
  guestName: 'nw.v1.guestName',
} as const

export const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.band',
  'wss://relay.snort.social',
]

export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
]

export function loadStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function store(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage may be unavailable (private mode / quota) */
  }
}

export function loadStoredName(key: string, fallback: string): string {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'string' && parsed.trim()) return parsed.trim().slice(0, 32)
  } catch {
    /* ignore */
  }
  return fallback
}

function isValidSecretHex(value: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(value)
}

export function normalizeRelays(input: unknown): string[] {
  const list = Array.isArray(input) ? input : []
  const out: string[] = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    let url = raw.trim()
    if (!url) continue
    if (!/^wss?:\/\//i.test(url)) url = `wss://${url}`
    if (!/^wss?:\/\/[^\s/]+/i.test(url)) continue
    try {
      // Validate with the URL parser.
      const parsed = new URL(url)
      if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') continue
      const normalized = parsed.toString().replace(/\/$/, '')
      if (!out.includes(normalized)) out.push(normalized)
    } catch {
      /* skip invalid */
    }
  }
  return out
}

export function normalizeIceServers(input: unknown): RTCIceServer[] {
  if (!Array.isArray(input)) return []
  const out: RTCIceServer[] = []
  for (const item of input) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const urls = rec.urls
    const validUrls =
      typeof urls === 'string'
        ? urls
        : Array.isArray(urls)
          ? urls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
          : null
    if (!validUrls || (Array.isArray(validUrls) && validUrls.length === 0)) continue
    const server: RTCIceServer = { urls: validUrls as string | string[] }
    if (typeof rec.username === 'string' && rec.username) server.username = rec.username
    if (typeof rec.credential === 'string' && rec.credential) server.credential = rec.credential
    out.push(server)
  }
  return out
}

export interface LogEntry {
  id: number
  ts: number
  level: 'info' | 'ok' | 'warn' | 'error'
  scope: string
  text: string
}

export interface SubscribeHandlers {
  onevent: (event: Event) => void
  oneose?: () => void
  onclose?: (reasons: { url: string; reason: string }[]) => void
}

export class NostrService {
  readonly relays = ref<string[]>([])
  readonly hashtag = ref<string>(DEFAULT_HASHTAG)
  readonly iceServers = ref<RTCIceServer[]>([])
  readonly pubkey = ref('')
  readonly npub = ref('')
  readonly logs = ref<LogEntry[]>([])
  readonly identityVersion = ref(0)

  private secretKeyHex = ''
  private pool = new SimplePool({ enableReconnect: true, enablePing: true })
  private logSeq = 0
  private initialized = false

  init(): void {
    if (this.initialized) return
    this.initialized = true

    const relays = normalizeRelays(loadStored(LS_KEYS.relays, DEFAULT_RELAYS))
    this.relays.value = relays.length ? relays : [...DEFAULT_RELAYS]
    const tag = loadStored<string>(LS_KEYS.hashtag, DEFAULT_HASHTAG)
    const normalizedTag = normalizeHashtag(typeof tag === 'string' ? tag : DEFAULT_HASHTAG)
    if (normalizedTag === 'nostr-webrtc') {
      // Previous built-in default hashtag: migrate persisted config to the current default.
      this.hashtag.value = DEFAULT_HASHTAG
      store(LS_KEYS.hashtag, DEFAULT_HASHTAG)
    } else {
      this.hashtag.value = normalizedTag
    }
    const ice = normalizeIceServers(loadStored(LS_KEYS.iceServers, DEFAULT_ICE_SERVERS))
    this.iceServers.value = ice

    let stored: string | null = null
    try {
      stored = localStorage.getItem(LS_KEYS.secretKey)
    } catch {
      stored = null
    }
    if (stored && isValidSecretHex(stored)) {
      this.applySecret(stored.toLowerCase(), false)
      this.log('info', 'identity', `Loaded identity ${this.npub.value.slice(0, 16)}… from localStorage`)
    } else {
      const hex = bytesToHex(generateSecretKey())
      this.applySecret(hex, true)
      this.log('ok', 'identity', `Generated new identity ${this.npub.value.slice(0, 16)}… and saved it to localStorage`)
    }
  }

  private applySecret(hex: string, persist: boolean): void {
    this.secretKeyHex = hex
    this.pubkey.value = getPublicKey(hexToBytes(hex))
    this.npub.value = nip19.npubEncode(this.pubkey.value)
    if (persist) {
      try {
        localStorage.setItem(LS_KEYS.secretKey, hex)
      } catch {
        /* storage unavailable: identity lives for this page view only */
      }
    }
    this.identityVersion.value++
  }

  /** Import an `nsec1…` or 64-character hex secret key. */
  importIdentity(input: string): void {
    const trimmed = input.trim()
    if (!trimmed) throw new Error('Paste an nsec1… or 64-character hex secret key')
    let hex: string
    if (trimmed.startsWith('nsec1')) {
      let decoded: ReturnType<typeof nip19.decode>
      try {
        decoded = nip19.decode(trimmed)
      } catch {
        throw new Error('Invalid nsec key (checksum mismatch)')
      }
      if (decoded.type !== 'nsec') throw new Error('Expected an nsec secret key')
      hex = bytesToHex(decoded.data as Uint8Array)
    } else if (isValidSecretHex(trimmed)) {
      hex = trimmed.toLowerCase()
    } else {
      throw new Error('Enter a valid nsec1… key or 64-character hex secret key')
    }
    this.applySecret(hex, true)
    this.log('ok', 'identity', `Imported identity ${this.npub.value.slice(0, 16)}… and saved it to localStorage`)
  }

  exportNsec(): string {
    return nip19.nsecEncode(hexToBytes(this.secretKeyHex))
  }

  getSecretKeyHex(): string {
    return this.secretKeyHex
  }

  setRelays(input: string[] | string): void {
    const list = normalizeRelays(Array.isArray(input) ? input : input.split(/[\s,]+/))
    if (!list.length) throw new Error('Add at least one valid ws:// or wss:// relay URL')
    this.relays.value = list
    store(LS_KEYS.relays, list)
    this.log('info', 'config', `Relays updated (${list.length})`)
  }

  setHashtag(raw: string): string {
    const tag = normalizeHashtag(raw)
    this.hashtag.value = tag
    store(LS_KEYS.hashtag, tag)
    this.log('info', 'config', `Hashtag updated to #${tag}`)
    return tag
  }

  setIceServers(servers: RTCIceServer[]): void {
    this.iceServers.value = normalizeIceServers(servers)
    store(LS_KEYS.iceServers, this.iceServers.value)
    this.log('info', 'config', `ICE servers updated (${this.iceServers.value.length})`)
  }

  getConfig(): PublicConfig {
    return {
      relays: [...this.relays.value],
      hashtag: this.hashtag.value,
      iceServers: this.iceServers.value.map((s) => ({ ...s })),
    }
  }

  log(level: LogEntry['level'], scope: string, text: string): void {
    const entry: LogEntry = { id: ++this.logSeq, ts: Date.now(), level, scope, text }
    const next = [entry, ...this.logs.value]
    if (next.length > 150) next.length = 150
    this.logs.value = next
  }

  sign(template: EventTemplate): Event {
    return finalizeEvent(template, hexToBytes(this.secretKeyHex)) as Event
  }

  /**
   * Publish an already signed event to every configured relay.
   * Resolves as soon as one relay accepts (or all reject), so a single slow or
   * offline relay never blocks signaling. Final delivery counts are logged once
   * every relay has responded.
   */
  /** NIP-04 encrypt a direct message to a peer public key (hex). */
  encryptDm(peerPubkey: string, plaintext: string): string {
    return nip04.encrypt(this.secretKeyHex, peerPubkey, plaintext)
  }

  /** NIP-04 decrypt a direct message from a peer public key (hex). */
  decryptDm(peerPubkey: string, content: string): string {
    return nip04.decrypt(this.secretKeyHex, peerPubkey, content)
  }

  /** NIP-44 conversation key (secp256k1 ECDH + HKDF) with a peer or self. */
  nip44ConversationKey(peerPubkey: string): Uint8Array {
    if (!isValidSecretHex(this.secretKeyHex)) throw new Error('No Nostr identity available')
    return nip44.getConversationKey(hexToBytes(this.secretKeyHex.toLowerCase()), peerPubkey.toLowerCase())
  }

  /** NIP-44 v2 encrypted DM ciphertext (authenticated ChaCha20 + HMAC). */
  encryptDm44(peerPubkey: string, plaintext: string): string {
    return nip44.encrypt(plaintext, this.nip44ConversationKey(peerPubkey))
  }

  /** NIP-44 v2 decrypt; peer is the sender for incoming events or recipient for our own sent copies. */
  decryptDm44(peerPubkey: string, content: string): string {
    return nip44.decrypt(content, this.nip44ConversationKey(peerPubkey))
  }

  /** Decrypt either legacy NIP-04 (`?iv=`) or NIP-44 ciphertext. */
  decryptAnyDm(peerPubkey: string, content: string): string {
    if (typeof content === 'string' && content.includes('?iv=')) return this.decryptDm(peerPubkey, content)
    return this.decryptDm44(peerPubkey, content)
  }

  /** Deterministic AES-GCM key derived from the local identity secret (used only for owner-private data). */
  deriveSelfKey(label: string): Promise<CryptoKey> {
    if (!isValidSecretHex(this.secretKeyHex)) return Promise.reject(new Error('No Nostr identity available'))
    const material = new TextEncoder().encode(`${label}|${this.secretKeyHex.toLowerCase()}`)
    return crypto.subtle.digest('SHA-256', material).then((digest) =>
      crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']),
    )
  }

  /** One-shot query (collect stored events until EOSE or timeout). */
  async fetchEvents(filter: Filter, opts: { timeoutMs?: number } = {}): Promise<Event[]> {
    const relays = [...this.relays.value]
    if (!relays.length) return []
    try {
      return await this.pool.querySync(relays, filter, { maxWait: opts.timeoutMs ?? 4000 })
    } catch {
      return []
    }
  }

  async publishSigned(event: Event, label: string, _opts: { quiet?: boolean } = {}): Promise<{ ok: number; total: number }> {
    const relays = [...this.relays.value]
    const total = relays.length
    if (!total) return { ok: 0, total: 0 }
    const short = event.id.slice(0, 10)

    let promises: Promise<string>[]
    try {
      promises = this.pool.publish(relays, event)
    } catch (err) {
      this.log('error', 'publish', `${label} · publish error: ${(err as Error)?.message ?? err}`)
      return { ok: 0, total }
    }

    return await new Promise<{ ok: number; total: number }>((resolve) => {
      let settled = 0
      let accepted = 0
      let resolved = false
      const finalize = () => {
        if (settled < total) return
        this.log(
          accepted > 0 ? 'ok' : 'error',
          'publish',
          `${label} · kind ${event.kind} · ${short}… → ${accepted}/${total} relay${total === 1 ? '' : 's'}`,
        )
      }
      for (const promise of promises) {
        Promise.resolve(promise).then(
          () => {
            accepted++
            settled++
            if (!resolved) {
              resolved = true
              resolve({ ok: accepted, total })
            }
            finalize()
          },
          () => {
            settled++
            if (settled === total) {
              if (!resolved) {
                resolved = true
                resolve({ ok: 0, total })
              }
              finalize()
            }
          },
        )
      }
    })
  }

  /** Sign and publish a template. */
  async publishTemplate(
    template: EventTemplate,
    label: string,
    opts: { quiet?: boolean } = {},
  ): Promise<{ event: Event; ok: number; total: number }> {
    const event = this.sign(template)
    const { ok, total } = await this.publishSigned(event, label, opts)
    return { event, ok, total }
  }

  /**
   * Publish a NIP-09 deletion request for events/addresses authored by this identity.
   * Used for consumed offers, answers and closed rooms.
   */
  async deletePosts(
    opts: {
      eventIds?: string[]
      addresses?: string[]
      kinds?: number[]
      hashtag?: string
      reason: string
    },
    label = 'delete',
  ): Promise<Event | null> {
    const ids = (opts.eventIds ?? []).filter(Boolean)
    const addresses = (opts.addresses ?? []).filter(Boolean)
    if (!ids.length && !addresses.length) return null
    const template = buildDeleteTemplate({
      eventIds: ids,
      addresses,
      kinds: opts.kinds?.length ? opts.kinds : [KINDS.OFFER],
      hashtag: opts.hashtag ?? this.hashtag.value,
      reason: opts.reason,
    })
    const { event } = await this.publishTemplate(template, label)
    return event
  }

  /** Publish a deletion request for one of our own replaceable offer slots. */
  async deleteOfferSlot(offerId: string, eventIds: string[], hashtag: string, reason: string): Promise<Event | null> {
    return this.deletePosts(
      {
        eventIds,
        addresses: [offerAddress(this.pubkey.value, offerId)],
        kinds: [KINDS.OFFER],
        hashtag,
        reason,
      },
      `delete offer ${offerId}`,
    )
  }

  /**
   * Subscribe to one or more filters on all configured relays. Each relay gets
   * every filter in a single REQ. Duplicate events across relays are de-duplicated.
   */
  subscribe(filters: Filter[], handlers: SubscribeHandlers): () => void {
    const relays = [...this.relays.value]
    if (!relays.length || !filters.length) {
      return () => {}
    }
    const requests = relays.flatMap((url) => filters.map((filter) => ({ url, filter })))
    let closed = false
    const sub = this.pool.subscribeMap(requests, {
      onevent: (event) => {
        if (closed) return
        try {
          handlers.onevent(event)
        } catch (err) {
          console.error('[nostr] subscription handler error', err)
        }
      },
      oneose: () => {
        if (closed) return
        handlers.oneose?.()
      },
      onclose: (reasons) => {
        if (closed) return
        handlers.onclose?.(reasons)
      },
      maxWait: 6000,
    })
    return () => {
      if (closed) return
      closed = true
      try {
        void sub.close()
      } catch {
        /* already closed */
      }
    }
  }
}

export const nostr = new NostrService()
