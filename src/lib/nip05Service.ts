/**
 * NIP-05 DNS-based Nostr identity verification with bounded caching.
 *
 * A profile's kind-0 `nip05` string is never treated as verified until the
 * domain's /.well-known/nostr.json resource actually returns the expected
 * public key for that local part. Network/CORS failures are cached briefly and
 * rendered as unverified.
 */
import { reactive } from 'vue'

export interface Nip05Result {
  identifier: string
  name: string
  domain: string
  pubkey: string | null
  status: 'verified' | 'failed'
  checkedAt: number
  expiresAt: number
  error: string
}

const STORAGE_KEY = 'nw.v1.nip05.cache.v1'
const VERIFIED_TTL_MS = 24 * 60 * 60 * 1000
const FAILED_TTL_MS = 10 * 60 * 1000
const MAX_CACHE = 300

export function parseNip05Identifier(input: string): { name: string; domain: string } | null {
  const raw = (input ?? '').trim().toLowerCase()
  if (!raw || raw.length > 160) return null
  const at = raw.lastIndexOf('@')
  if (at <= 0 || at === raw.length - 1) return null
  const name = raw.slice(0, at)
  const domain = raw.slice(at + 1)
  if (!/^[a-z0-9._+-]{1,64}$/.test(name)) return null
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) return null
  if (domain.endsWith('.local')) return null
  return { name, domain }
}

function loadCache(): Record<string, Nip05Result> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, Nip05Result> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const r = value as Partial<Nip05Result>
      if (
        typeof r.identifier === 'string' &&
        (r.status === 'verified' || r.status === 'failed') &&
        typeof r.checkedAt === 'number' &&
        typeof r.expiresAt === 'number'
      ) {
        out[key] = {
          identifier: r.identifier,
          name: typeof r.name === 'string' ? r.name : '',
          domain: typeof r.domain === 'string' ? r.domain : '',
          pubkey: typeof r.pubkey === 'string' ? r.pubkey : null,
          status: r.status,
          checkedAt: r.checkedAt,
          expiresAt: r.expiresAt,
          error: typeof r.error === 'string' ? r.error : '',
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

function persistCache(cache: Record<string, Nip05Result>): void {
  try {
    if (typeof localStorage === 'undefined') return
    const entries = Object.entries(cache)
      .sort((a, b) => b[1].checkedAt - a[1].checkedAt)
      .slice(0, MAX_CACHE)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    /* cache best effort */
  }
}

export class Nip05Service {
  readonly cache = reactive<Record<string, Nip05Result>>(loadCache())
  private inflight = new Map<string, Promise<Nip05Result>>()

  cacheKey(identifier: string, expectedPubkey: string): string {
    return `${identifier.trim().toLowerCase()}|${expectedPubkey.toLowerCase()}`
  }

  peek(identifier: string, expectedPubkey: string): Nip05Result | null {
    const key = this.cacheKey(identifier, expectedPubkey)
    const entry = this.cache[key]
    if (!entry) return null
    if (entry.expiresAt <= Date.now()) return null
    return entry
  }

  isVerified(identifier: string, expectedPubkey: string): boolean {
    const result = this.peek(identifier, expectedPubkey)
    return !!result && result.status === 'verified' && result.pubkey === expectedPubkey.toLowerCase()
  }

  async verify(identifierInput: string, expectedPubkey: string, opts: { force?: boolean } = {}): Promise<Nip05Result> {
    const identifier = (identifierInput ?? '').trim().toLowerCase()
    const expected = expectedPubkey.toLowerCase()
    const parsed = parseNip05Identifier(identifier)
    if (!parsed) {
      const failed: Nip05Result = {
        identifier,
        name: '',
        domain: '',
        pubkey: null,
        status: 'failed',
        checkedAt: Date.now(),
        expiresAt: Date.now() + FAILED_TTL_MS,
        error: 'Invalid NIP-05 identifier',
      }
      this.cache[this.cacheKey(identifier, expected)] = failed
      return failed
    }
    const key = this.cacheKey(identifier, expected)
    if (!opts.force) {
      const cached = this.peek(identifier, expected)
      if (cached) return cached
    }
    const pending = this.inflight.get(key)
    if (pending) return await pending
    const task = (async (): Promise<Nip05Result> => {
      const checkedAt = Date.now()
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 5500)
        const url = `https://${parsed.domain}/.well-known/nostr.json?name=${encodeURIComponent(parsed.name)}`
        const res = await fetch(url, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        })
        clearTimeout(timer)
        if (!res.ok) throw new Error(`DNS identity endpoint returned HTTP ${res.status}`)
        const data = (await res.json()) as { names?: Record<string, unknown> }
        if (!data || typeof data !== 'object' || !data.names || typeof data.names !== 'object') {
          throw new Error('NIP-05 response is missing names mapping')
        }
        const raw = data.names[parsed.name]
        if (typeof raw !== 'string' || !/^[0-9a-f]{64}$/i.test(raw)) {
          throw new Error('NIP-05 name is not mapped to a valid public key')
        }
        const returned = raw.toLowerCase()
        if (returned !== expected) throw new Error('NIP-05 mapping does not match this profile public key')
        const result: Nip05Result = {
          identifier,
          name: parsed.name,
          domain: parsed.domain,
          pubkey: returned,
          status: 'verified',
          checkedAt,
          expiresAt: checkedAt + VERIFIED_TTL_MS,
          error: '',
        }
        this.cache[key] = result
        persistCache(this.cache)
        return result
      } catch (err) {
        const result: Nip05Result = {
          identifier,
          name: parsed.name,
          domain: parsed.domain,
          pubkey: null,
          status: 'failed',
          checkedAt,
          expiresAt: checkedAt + FAILED_TTL_MS,
          error: (err as Error)?.name === 'AbortError' ? 'NIP-05 lookup timed out' : ((err as Error)?.message ?? 'NIP-05 lookup failed'),
        }
        this.cache[key] = result
        persistCache(this.cache)
        return result
      } finally {
        this.inflight.delete(key)
      }
    })()
    this.inflight.set(key, task)
    return await task
  }

  invalidate(identifier: string, expectedPubkey: string): void {
    delete this.cache[this.cacheKey(identifier, expectedPubkey)]
    persistCache(this.cache)
  }
}

export const nip05Service = new Nip05Service()
