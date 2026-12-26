/**
 * Nostr identity + relay access layer.
 *
 * - Each client owns a locally generated secp256k1 keypair (nsec) that is stored
 *   in localStorage and reused across sessions. Importing an nsec/hex key is supported.
 * - Relays, the app hashtag and ICE servers are persisted in localStorage.
 * - `SimplePool` from nostr-tools handles relay connections, publishing and
 *   subscriptions.
 */
import { reactive, ref } from 'vue'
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
import * as nip49 from 'nostr-tools/nip49'
import { bytesToHex, hexToBytes } from './crypto'
import { DEFAULT_HASHTAG, KINDS, buildDeleteTemplate, normalizeHashtag, nowSec, offerAddress, verifySignedEvent } from './protocol'
import type { PublicConfig } from './types'

export const LS_KEYS = {
  secretKey: 'nw.v1.secretKey',
  relays: 'nw.v1.relays',
  relayConfigs: 'nw.v1.relays.v2',
  hashtag: 'nw.v1.hashtag',
  iceServers: 'nw.v1.iceServers',
  hostName: 'nw.v1.hostName',
  guestName: 'nw.v1.guestName',
} as const

export interface RelayConfig {
  url: string
  read: boolean
  write: boolean
  enabled: boolean
}

export interface RelayInfo {
  name?: string
  description?: string
  banner?: string
  icon?: string
  pubkey?: string
  contact?: string
  supported_nips?: number[]
  software?: string
  version?: string
  limitation?: {
    max_message_length?: number
    max_subscriptions?: number
    max_filters?: number
    max_limit?: number
    max_subid_length?: number
    min_prefix?: number
    max_event_tags?: number
    max_content_length?: number
    min_pow_difficulty?: number
    auth_required?: boolean
    payment_required?: boolean
    restricted_writes?: boolean
    created_at_lower_limit?: number
    created_at_upper_limit?: number
  }
  retention?: unknown
  relay_countries?: string[]
  language_tags?: string[]
  tags?: string[]
  posting_policy?: string
  payments_url?: string
  fees?: unknown
}

export interface RelayRuntimeState {
  url: string
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  connected: boolean
  lastConnectedAt: number | null
  lastError: string
  latencyMs: number | null
  info: RelayInfo | null
  infoUpdatedAt: number | null
  authRequired: boolean
  authenticated: boolean
  lastEventAt: number | null
  lastNotice: string
}

export type SignerKind = 'local' | 'nip07'

function newRelayState(url: string): RelayRuntimeState {
  return {
    url,
    status: 'disconnected',
    connected: false,
    lastConnectedAt: null,
    lastError: '',
    latencyMs: null,
    info: null,
    infoUpdatedAt: null,
    authRequired: false,
    authenticated: false,
    lastEventAt: null,
    lastNotice: '',
  }
}

export function normalizeRelayConfigs(input: unknown): RelayConfig[] {
  const out: RelayConfig[] = []
  if (!Array.isArray(input)) return out
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue
    const rec = raw as Record<string, unknown>
    const urls = normalizeRelays([rec.url])
    if (!urls.length) continue
    const url = urls[0]
    if (out.some((r) => r.url === url)) continue
    out.push({
      url,
      read: rec.read !== false,
      write: rec.write !== false,
      enabled: rec.enabled !== false,
    })
  }
  return out
}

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
  readonly relayConfigs = ref<RelayConfig[]>([])
  readonly relayStates = reactive<Record<string, RelayRuntimeState>>({})
  readonly hashtag = ref<string>(DEFAULT_HASHTAG)
  readonly iceServers = ref<RTCIceServer[]>([])
  readonly pubkey = ref('')
  readonly npub = ref('')
  readonly logs = ref<LogEntry[]>([])
  readonly identityVersion = ref(0)
  readonly signerKind = ref<SignerKind>('local')
  readonly nip07Available = ref(false)

  private secretKeyHex = ''
  private localSecretKeyHex = ''
  private nip07Pubkey = ''
  private pool: SimplePool
  private logSeq = 0
  private initialized = false
  private relayLatencyProbe = new Map<string, number>()

  constructor() {
    this.pool = new SimplePool({
      enableReconnect: true,
      enablePing: true,
      automaticallyAuth: (url: string) => {
        const fn = (event: EventTemplate) => this.signAuthTemplate(event, url)
        return fn
      },
      onRelayConnectionSuccess: (url: string) => {
        this.markRelayConnected(url)
      },
      onRelayConnectionFailure: (url: string) => {
        this.markRelayFailure(url, 'Connection failed')
      },
      allowConnectingToRelay: (url: string, operation: ['read', Filter[]] | ['write', Event]) => {
        const cfg = this.relayConfigs.value.find((r) => r.url === url)
        if (!cfg) return true
        if (!cfg.enabled) return false
        return operation[0] === 'read' ? cfg.read : cfg.write
      },
    } as ConstructorParameters<typeof SimplePool>[0])
  }

  init(): void {
    if (this.initialized) return
    this.initialized = true

    this.loadRelayConfigs()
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
    this.nip07Available.value = this.hasNip07()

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

  private hasNip07(): boolean {
    return typeof window !== 'undefined' && !!(window as unknown as { nostr?: { getPublicKey?: unknown; signEvent?: unknown } }).nostr?.getPublicKey
  }

  private ensureRelayState(url: string): RelayRuntimeState {
    if (!this.relayStates[url]) this.relayStates[url] = newRelayState(url)
    return this.relayStates[url]
  }

  private markRelayConnected(url: string): void {
    const state = this.ensureRelayState(url)
    state.status = 'connected'
    state.connected = true
    state.lastConnectedAt = Date.now()
    state.lastError = ''
    const started = this.relayLatencyProbe.get(url)
    if (started) {
      state.latencyMs = Math.max(0, Date.now() - started)
      this.relayLatencyProbe.delete(url)
    }
  }

  private markRelayFailure(url: string, reason: string): void {
    const state = this.ensureRelayState(url)
    state.status = 'error'
    state.connected = false
    state.lastError = reason.slice(0, 400)
    this.relayLatencyProbe.delete(url)
  }

  private loadRelayConfigs(): void {
    let configs = normalizeRelayConfigs(loadStored(LS_KEYS.relayConfigs, []))
    if (!configs.length) {
      const legacy = normalizeRelays(loadStored(LS_KEYS.relays, DEFAULT_RELAYS))
      const urls = legacy.length ? legacy : [...DEFAULT_RELAYS]
      configs = urls.map((url) => ({ url, read: true, write: true, enabled: true }))
    }
    this.applyRelayConfigs(configs, false)
  }

  private applyRelayConfigs(configs: RelayConfig[], persist: boolean): void {
    this.relayConfigs.value = configs.map((c) => ({ ...c }))
    for (const cfg of configs) this.ensureRelayState(cfg.url)
    this.relays.value = configs.filter((c) => c.enabled).map((c) => c.url)
    if (persist) {
      store(LS_KEYS.relayConfigs, configs)
      // Keep legacy key in sync for older app versions and existing tests/API consumers.
      store(LS_KEYS.relays, this.relays.value)
    }
  }

  private applySecret(hex: string, persist: boolean): void {
    this.secretKeyHex = hex
    this.localSecretKeyHex = hex
    this.signerKind.value = 'local'
    this.nip07Pubkey = ''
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
    if (!this.secretKeyHex || this.signerKind.value !== 'local') {
      throw new Error('Exporting an nsec requires the local identity signer')
    }
    return nip19.nsecEncode(hexToBytes(this.secretKeyHex))
  }

  getSecretKeyHex(): string {
    return this.secretKeyHex
  }

  /** NIP-49 encrypted private key export (requires explicit password). */
  exportNcryptsec(password: string, logn = 16): string {
    if (!password) throw new Error('Enter a password to encrypt the key')
    if (!this.secretKeyHex || this.signerKind.value !== 'local') {
      throw new Error('Encrypted key export requires the local identity signer')
    }
    return nip49.encrypt(hexToBytes(this.secretKeyHex), password, Math.max(12, Math.min(18, Math.floor(logn))))
  }

  /** NIP-49 encrypted private key import. */
  importNcryptsec(ncryptsec: string, password: string): void {
    const raw = String(ncryptsec ?? '').trim()
    if (!raw.startsWith('ncryptsec1')) throw new Error('Enter a valid ncryptsec1… NIP-49 key')
    if (!password) throw new Error('Enter the password for this encrypted key')
    let secret: Uint8Array
    try {
      secret = nip49.decrypt(raw, password)
    } catch {
      throw new Error('Could not decrypt key: wrong password or corrupted NIP-49 data')
    }
    const hex = bytesToHex(secret)
    if (!isValidSecretHex(hex)) throw new Error('Decrypted key is invalid')
    this.applySecret(hex.toLowerCase(), true)
    this.log('ok', 'identity', `Imported NIP-49 encrypted identity ${this.npub.value.slice(0, 16)}…`)
  }

  /** Connect a NIP-07 browser extension signer. Requires an explicit user action. */
  async connectNip07(): Promise<{ pubkey: string; npub: string }> {
    if (!this.hasNip07()) throw new Error('No NIP-07 browser extension signer was found')
    const provider = (window as unknown as { nostr: { getPublicKey: () => Promise<string> } }).nostr
    const pk = (await provider.getPublicKey()).toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(pk)) throw new Error('NIP-07 extension returned an invalid public key')
    if (!this.localSecretKeyHex) {
      try {
        const stored = localStorage.getItem(LS_KEYS.secretKey)
        if (stored && isValidSecretHex(stored)) this.localSecretKeyHex = stored.toLowerCase()
      } catch {
        /* ignore */
      }
    }
    this.signerKind.value = 'nip07'
    this.nip07Pubkey = pk
    this.secretKeyHex = ''
    this.pubkey.value = pk
    this.npub.value = nip19.npubEncode(pk)
    this.nip07Available.value = true
    this.identityVersion.value++
    this.log('ok', 'identity', `Connected NIP-07 signer ${this.npub.value.slice(0, 16)}…`)
    return { pubkey: pk, npub: this.npub.value }
  }

  /** Switch back to the locally stored identity signer without discarding its key. */
  disconnectNip07(): void {
    if (this.signerKind.value !== 'nip07') return
    let local = this.localSecretKeyHex
    if (!local) {
      try {
        const stored = localStorage.getItem(LS_KEYS.secretKey)
        if (stored && isValidSecretHex(stored)) local = stored.toLowerCase()
      } catch {
        /* ignore */
      }
    }
    if (!local) throw new Error('No local identity is stored to restore')
    this.applySecret(local, false)
    this.log('info', 'identity', 'Switched back to local identity signer')
  }

  /** Sign a NIP-42 kind-22242 AUTH event for a relay challenge. */
  async signRelayAuth(url: string, challenge: string, createdAt?: number): Promise<Event> {
    const template: EventTemplate = {
      kind: KINDS.AUTH,
      created_at: createdAt ?? nowSec(),
      tags: [
        ['relay', normalizeRelays([url])[0] ?? url],
        ['challenge', challenge],
      ],
      content: '',
    }
    const state = this.ensureRelayState(normalizeRelays([url])[0] ?? url)
    state.authRequired = true
    try {
      const event = await this.signTemplateAsync(template)
      state.authenticated = true
      return event
    } catch (err) {
      state.lastError = `NIP-42 auth failed: ${(err as Error)?.message ?? err}`
      throw err
    }
  }

  private async signAuthTemplate(template: EventTemplate, url: string): Promise<Event> {
    const state = this.ensureRelayState(url)
    state.authRequired = true
    try {
      const event = await this.signTemplateAsync(template)
      state.authenticated = true
      return event
    } catch (err) {
      state.lastError = `NIP-42 auth failed: ${(err as Error)?.message ?? err}`
      throw err
    }
  }

  /** Async template signing supporting both the local key and NIP-07 extensions. */
  async signTemplateAsync(template: EventTemplate): Promise<Event> {
    if (this.signerKind.value === 'nip07') {
      const provider = (window as unknown as { nostr?: { signEvent?: (t: EventTemplate) => Promise<Event> } }).nostr
      if (!provider?.signEvent) throw new Error('NIP-07 signer is not available')
      const signed = await provider.signEvent({ ...template })
      if (!verifySignedEvent(signed)) throw new Error('NIP-07 signer returned an invalid event signature')
      if (signed.pubkey.toLowerCase() !== this.pubkey.value.toLowerCase()) {
        throw new Error('NIP-07 signer public key changed; reconnect the signer')
      }
      return signed
    }
    if (!this.secretKeyHex || !isValidSecretHex(this.secretKeyHex)) throw new Error('No Nostr identity available')
    return finalizeEvent(template, hexToBytes(this.secretKeyHex)) as Event
  }

  // -------------------------------------------------------------------------
  // Relay configuration, NIP-11 info, connection monitoring and routing
  // -------------------------------------------------------------------------

  getRelayConfigs(): RelayConfig[] {
    return this.relayConfigs.value.map((c) => ({ ...c }))
  }

  readRelayUrls(extra: string[] = []): string[] {
    const base = this.relayConfigs.value.filter((c) => c.enabled && c.read).map((c) => c.url)
    const fallback = base.length ? base : this.relays.value
    const out = [...fallback]
    for (const raw of extra) {
      const norm = normalizeRelays([raw])
      if (norm.length && !out.includes(norm[0])) out.push(norm[0])
    }
    return out
  }

  writeRelayUrls(extra: string[] = []): string[] {
    const base = this.relayConfigs.value.filter((c) => c.enabled && c.write).map((c) => c.url)
    const fallback = base.length ? base : this.relays.value
    const out = [...fallback]
    for (const raw of extra) {
      const norm = normalizeRelays([raw])
      if (norm.length && !out.includes(norm[0])) out.push(norm[0])
    }
    return out
  }

  setRelays(input: string[] | string): void {
    const list = normalizeRelays(Array.isArray(input) ? input : input.split(/[\s,]+/))
    if (!list.length) throw new Error('Add at least one valid ws:// or wss:// relay URL')
    const previous = new Map(this.relayConfigs.value.map((c) => [c.url, c]))
    const configs: RelayConfig[] = list.map((url) => {
      const old = previous.get(url)
      return old ? { ...old, enabled: true } : { url, read: true, write: true, enabled: true }
    })
    this.applyRelayConfigs(configs, true)
    this.log('info', 'config', `Relays updated (${list.length})`)
  }

  addRelay(rawUrl: string): RelayConfig {
    const normalized = normalizeRelays([rawUrl])
    if (!normalized.length) throw new Error('Enter a valid ws:// or wss:// relay URL')
    const url = normalized[0]
    const existing = this.relayConfigs.value.find((c) => c.url === url)
    if (existing) throw new Error('That relay is already configured')
    const config: RelayConfig = { url, read: true, write: true, enabled: true }
    this.applyRelayConfigs([...this.relayConfigs.value, config], true)
    this.log('info', 'config', `Relay added: ${url}`)
    return config
  }

  removeRelay(rawUrl: string): void {
    const normalized = normalizeRelays([rawUrl])
    if (!normalized.length) return
    const url = normalized[0]
    const next = this.relayConfigs.value.filter((c) => c.url !== url)
    if (next.length === this.relayConfigs.value.length) return
    try {
      this.pool.close([url])
    } catch {
      /* pool may not be connected */
    }
    this.applyRelayConfigs(next, true)
    delete this.relayStates[url]
    this.log('info', 'config', `Relay removed: ${url}`)
  }

  updateRelayConfig(rawUrl: string, patch: Partial<Pick<RelayConfig, 'read' | 'write' | 'enabled'>>): RelayConfig {
    const normalized = normalizeRelays([rawUrl])
    if (!normalized.length) throw new Error('Enter a valid ws:// or wss:// relay URL')
    const url = normalized[0]
    const index = this.relayConfigs.value.findIndex((c) => c.url === url)
    if (index < 0) throw new Error('Relay is not configured')
    const current = this.relayConfigs.value[index]
    let updated: RelayConfig = {
      ...current,
      ...(patch.read !== undefined ? { read: !!patch.read } : {}),
      ...(patch.write !== undefined ? { write: !!patch.write } : {}),
      ...(patch.enabled !== undefined ? { enabled: !!patch.enabled } : {}),
    }
    if (!updated.read && !updated.write) updated = { ...updated, enabled: false }
    else if (patch.enabled === true && updated.enabled === false && !updated.read && !updated.write) {
      updated = { ...updated, read: true, write: true }
    }
    const next = this.relayConfigs.value.map((c, i) => (i === index ? updated : c))
    this.applyRelayConfigs(next, true)
    if (!updated.enabled) {
      try {
        this.pool.close([url])
      } catch {
        /* ignore */
      }
    }
    return { ...updated }
  }

  async refreshRelayInfo(rawUrl: string, timeoutMs = 5000): Promise<RelayInfo | null> {
    const normalized = normalizeRelays([rawUrl])
    if (!normalized.length) return null
    const url = normalized[0]
    const state = this.ensureRelayState(url)
    const httpUrl = url.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:')
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const res = await fetch(httpUrl, {
        headers: { Accept: 'application/nostr+json' },
        signal: controller.signal,
      })
      clearTimeout(timer)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const raw = (await res.json()) as Record<string, unknown>
      const info: RelayInfo = {
        ...(typeof raw.name === 'string' ? { name: raw.name.slice(0, 120) } : {}),
        ...(typeof raw.description === 'string' ? { description: raw.description.slice(0, 500) } : {}),
        ...(typeof raw.banner === 'string' && /^https?:/i.test(raw.banner) ? { banner: raw.banner } : {}),
        ...(typeof raw.icon === 'string' && /^https?:/i.test(raw.icon) ? { icon: raw.icon } : {}),
        ...(typeof raw.pubkey === 'string' && /^[0-9a-f]{64}$/i.test(raw.pubkey) ? { pubkey: raw.pubkey.toLowerCase() } : {}),
        ...(typeof raw.contact === 'string' ? { contact: raw.contact.slice(0, 200) } : {}),
        ...(Array.isArray(raw.supported_nips)
          ? { supported_nips: raw.supported_nips.filter((n): n is number => typeof n === 'number' && Number.isInteger(n)) }
          : {}),
        ...(typeof raw.software === 'string' ? { software: raw.software.slice(0, 120) } : {}),
        ...(typeof raw.version === 'string' ? { version: raw.version.slice(0, 60) } : {}),
        ...(raw.limitation && typeof raw.limitation === 'object' ? { limitation: raw.limitation as RelayInfo['limitation'] } : {}),
        ...(Array.isArray(raw.language_tags) ? { language_tags: raw.language_tags.filter((x): x is string => typeof x === 'string').slice(0, 30) } : {}),
        ...(Array.isArray(raw.tags) ? { tags: raw.tags.filter((x): x is string => typeof x === 'string').slice(0, 30) } : {}),
        ...(typeof raw.posting_policy === 'string' ? { posting_policy: raw.posting_policy.slice(0, 300) } : {}),
      }
      state.info = info
      state.infoUpdatedAt = Date.now()
      return info
    } catch (err) {
      state.lastError = `NIP-11 info unavailable: ${(err as Error)?.message ?? err}`.slice(0, 400)
      return null
    }
  }

  async testRelay(rawUrl: string): Promise<{ url: string; ok: boolean; latencyMs: number | null; error: string; info: RelayInfo | null }> {
    const normalized = normalizeRelays([rawUrl])
    if (!normalized.length) return { url: '', ok: false, latencyMs: null, error: 'Invalid relay URL', info: null }
    const url = normalized[0]
    const state = this.ensureRelayState(url)
    state.status = 'connecting'
    state.lastError = ''
    const started = Date.now()
    this.relayLatencyProbe.set(url, started)
    try {
      await this.pool.ensureRelay(url, { connectionTimeout: 6000 })
      const latencyMs = Math.max(0, Date.now() - started)
      this.markRelayConnected(url)
      state.latencyMs = latencyMs
      const info = await this.refreshRelayInfo(url)
      return { url, ok: true, latencyMs, error: '', info }
    } catch (err) {
      const message = (err as Error)?.message ?? String(err)
      this.markRelayFailure(url, message)
      return { url, ok: false, latencyMs: null, error: message, info: null }
    }
  }

  async refreshAllRelayInfo(): Promise<void> {
    await Promise.allSettled(this.relays.value.map((url) => this.refreshRelayInfo(url)))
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

  /** One-shot bounded query (collect stored events until EOSE or timeout). */
  async fetchEvents(
    filter: Filter,
    opts: { timeoutMs?: number; relays?: string[] } = {},
  ): Promise<Event[]> {
    const relays = opts.relays?.length ? normalizeRelays(opts.relays) : this.readRelayUrls()
    if (!relays.length) return []
    try {
      for (const url of relays) {
        this.ensureRelayState(url).status = this.relayStates[url]?.connected ? 'connected' : 'connecting'
      }
      const events = await this.pool.querySync(relays, filter, { maxWait: opts.timeoutMs ?? 4000 })
      for (const url of relays) {
        if (!this.relayStates[url]?.connected) {
          // querySync not exposing per-relay EOSE; keep previous status unless a failure was recorded.
        }
      }
      return events
    } catch (err) {
      for (const url of relays) {
        if (!this.relayStates[url]?.connected) this.markRelayFailure(url, (err as Error)?.message ?? 'Query failed')
      }
      return []
    }
  }

  async publishSigned(
    event: Event,
    label: string,
    opts: { quiet?: boolean; relays?: string[] } = {},
  ): Promise<{ ok: number; total: number }> {
    const relays = opts.relays?.length ? normalizeRelays(opts.relays) : this.writeRelayUrls()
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
      const failures: string[] = []
      const finalize = () => {
        if (settled < total) return
        if (accepted === 0 && failures.length) {
          for (const url of relays) {
            if (!this.relayStates[url]?.connected) this.markRelayFailure(url, failures[0] ?? 'Publish failed')
          }
        }
        this.log(
          accepted > 0 ? 'ok' : 'error',
          'publish',
          `${label} · kind ${event.kind} · ${short}… → ${accepted}/${total} relay${total === 1 ? '' : 's'}`,
        )
      }
      relays.forEach((url, index) => {
        Promise.resolve(promises[index]).then(
          () => {
            accepted++
            settled++
            this.markRelayConnected(url)
            if (!resolved) {
              resolved = true
              resolve({ ok: accepted, total })
            }
            finalize()
          },
          (reason) => {
            const msg = typeof reason === 'string' ? reason : ((reason as Error)?.message ?? 'Publish rejected')
            failures.push(msg)
            const state = this.ensureRelayState(url)
            state.lastError = msg.slice(0, 400)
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
      })
    })
  }

  /** Sign (local or NIP-07) and publish a template. */
  async publishTemplate(
    template: EventTemplate,
    label: string,
    opts: { quiet?: boolean; relays?: string[] } = {},
  ): Promise<{ event: Event; ok: number; total: number }> {
    const event = await this.signTemplateAsync(template)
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
  subscribe(
    filters: Filter[],
    handlers: SubscribeHandlers,
    opts: { relays?: string[] } = {},
  ): () => void {
    const relays = opts.relays?.length ? normalizeRelays(opts.relays) : this.readRelayUrls()
    if (!relays.length || !filters.length) {
      return () => {}
    }
    for (const url of relays) {
      const state = this.ensureRelayState(url)
      if (state.status === 'disconnected' || state.status === 'error') state.status = 'connecting'
    }
    const requests = relays.flatMap((url) => filters.map((filter) => ({ url, filter })))
    let closed = false
    const sub = this.pool.subscribeMap(requests, {
      onevent: (event) => {
        if (closed) return
        const state = this.relayStates[event.pubkey] // no-op read; relay URL is not exposed by handler
        void state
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
        for (const reason of reasons) {
          const state = this.ensureRelayState(reason.url)
          state.lastError = reason.reason.slice(0, 400)
          if (!state.connected) state.status = 'error'
        }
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
