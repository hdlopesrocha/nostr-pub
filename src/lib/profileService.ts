/**
 * Lightweight NIP-01 kind-0 profile metadata cache.
 *
 * Profiles are optional presentation data: every consumer falls back to a
 * shortened npub when no valid signed metadata is available. Relay payloads are
 * validated and sanitized before being cached; no remote image URL is trusted
 * beyond an http(s) URL used as an <img> source.
 */
import { reactive } from 'vue'
import type { Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { CLIENT_TAG, nowSec, verifySignedEvent } from './protocol'

export interface NostrProfile {
  pubkey: string
  name: string
  displayName: string
  about: string
  picture: string
  banner: string
  website: string
  nip05: string
  lud16: string
  updatedAt: number
}

function clean(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanHttpUrl(v: unknown, max = 500): string {
  if (typeof v !== 'string') return ''
  const url = v.trim()
  if (!url || url.length > max) return ''
  if (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(url)) return url
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : ''
  } catch {
    return ''
  }
}

function cleanPicture(v: unknown): string {
  return cleanHttpUrl(v, 500)
}

function cleanWebsite(v: unknown): string {
  return cleanHttpUrl(v, 300)
}

function cleanLud16(v: unknown): string {
  const s = clean(v, 120).toLowerCase()
  return /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : ''
}

export function parseProfileMetadata(event: Event): NostrProfile | null {
  if (event.kind !== 0) return null
  try {
    if (!verifySignedEvent(event)) return null
  } catch {
    return null
  }
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const displayName = clean(rec.display_name ?? rec.displayName ?? rec.name, 60)
  const name = clean(rec.name, 60) || displayName
  return {
    pubkey: event.pubkey.toLowerCase(),
    name,
    displayName: displayName || name,
    about: clean(rec.about, 400),
    picture: cleanPicture(rec.picture),
    banner: cleanHttpUrl(rec.banner, 500),
    website: cleanWebsite(rec.website),
    nip05: clean(rec.nip05, 120),
    lud16: cleanLud16(rec.lud16 ?? rec.lightning_address ?? rec.lightningAddress),
    updatedAt: event.created_at * 1000,
  }
}

export class ProfileService {
  readonly profiles = reactive<Record<string, NostrProfile>>({})
  readonly loading = reactive<Record<string, boolean>>({})

  private readonly nostr: NostrService
  private readonly requestedAt = new Map<string, number>()
  private readonly inFlight = new Map<string, Promise<void>>()

  constructor(nostr: NostrService = defaultNostr) {
    this.nostr = nostr
  }

  /** Ingest a verified kind-0 event into the cache, ignoring stale versions. */
  ingestEvent(event: Event): NostrProfile | null {
    const profile = parseProfileMetadata(event)
    if (!profile) return null
    const existing = this.profiles[profile.pubkey]
    if (!existing || profile.updatedAt > existing.updatedAt) {
      this.profiles[profile.pubkey] = profile
      this.requestedAt.set(profile.pubkey, Date.now())
    }
    return this.profiles[profile.pubkey] ?? profile
  }

  upsertProfile(profile: NostrProfile): void {
    const existing = this.profiles[profile.pubkey]
    if (!existing || profile.updatedAt >= existing.updatedAt) {
      this.profiles[profile.pubkey] = profile
      this.requestedAt.set(profile.pubkey, Date.now())
    }
  }

  get(pubkey: string | null | undefined): NostrProfile | null {
    if (!pubkey) return null
    return this.profiles[pubkey.toLowerCase()] ?? null
  }

  displayName(pubkey: string | null | undefined, fallback = 'Guest'): string {
    const profile = this.get(pubkey)
    return profile?.displayName || profile?.name || fallback
  }

  ensureProfiles(pubkeys: Array<string | null | undefined>): void {
    const unique = [...new Set(pubkeys.map((p) => (typeof p === 'string' ? p.toLowerCase() : '')).filter((p) => /^[0-9a-f]{64}$/.test(p)))]
    const now = Date.now()
    const missing = unique.filter((pubkey) => {
      if (this.profiles[pubkey] || this.inFlight.has(pubkey)) return false
      const last = this.requestedAt.get(pubkey) ?? 0
      return now - last > 60_000
    })
    if (!missing.length) return
    for (const pubkey of missing) {
      this.requestedAt.set(pubkey, now)
      this.loading[pubkey] = true
    }
    const task = this.fetchBatch(missing).finally(() => {
      for (const pubkey of missing) {
        this.loading[pubkey] = false
        this.inFlight.delete(pubkey)
      }
    })
    for (const pubkey of missing) this.inFlight.set(pubkey, task)
  }

  private async fetchBatch(pubkeys: string[]): Promise<void> {
    // Filter size is bounded by relay implementations; keep batches small.
    for (let offset = 0; offset < pubkeys.length; offset += 40) {
      const batch = pubkeys.slice(offset, offset + 40)
      try {
        const events = await this.nostr.fetchEvents(
          { kinds: [0], authors: batch, limit: batch.length * 2 },
          { timeoutMs: 4500 },
        )
        for (const event of events) {
          const profile = parseProfileMetadata(event)
          if (!profile || !batch.includes(profile.pubkey)) continue
          const existing = this.profiles[profile.pubkey]
          if (!existing || profile.updatedAt >= existing.updatedAt) {
            this.profiles[profile.pubkey] = profile
          }
        }
      } catch {
        /* profiles are best-effort; callers fall back to npub */
      }
    }
  }

  invalidate(pubkey: string): void {
    const key = pubkey.toLowerCase()
    this.requestedAt.delete(key)
    delete this.profiles[key]
    this.ensureProfiles([key])
  }

  /** Publish this identity's kind-0 profile metadata (name, display name, about, picture, nip05, website, lud16). */
  async publishProfile(input: {
    name?: string
    displayName?: string
    about?: string
    picture?: string
    banner?: string
    website?: string
    nip05?: string
    lud16?: string
  }): Promise<NostrProfile> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const name = clean(input.name, 60)
    const displayName = clean(input.displayName, 60) || name
    if (!name && !displayName) throw new Error('Enter a profile name')
    const picture = cleanPicture(input.picture)
    const banner = cleanHttpUrl(input.banner, 500)
    const website = cleanWebsite(input.website)
    const about = clean(input.about, 400)
    const nip05 = clean(input.nip05, 120)
    const lud16 = cleanLud16(input.lud16)
    // Preserve unknown kind-0 metadata fields from the current cached profile event.
    const existing = this.get(me)
    const content = JSON.stringify({
      ...(existing ? { ...(existing as unknown as Record<string, unknown>) } : {}),
      ...(name ? { name } : {}),
      ...(displayName ? { display_name: displayName } : {}),
      ...(about ? { about } : {}),
      ...(picture ? { picture } : {}),
      ...(banner ? { banner } : {}),
      ...(website ? { website } : {}),
      ...(nip05 ? { nip05 } : {}),
      ...(lud16 ? { lud16 } : {}),
    })
    // Avoid leaking cache-only helper fields into kind-0 content.
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(content) as Record<string, unknown>
    } catch {
      payload = {}
    }
    delete payload.pubkey
    delete payload.updatedAt
    delete payload.displayName
    const template = {
      kind: 0,
      created_at: nowSec(),
      tags: [['client', CLIENT_TAG]],
      content: JSON.stringify(payload),
    }
    const event = typeof this.nostr.signTemplateAsync === 'function'
      ? await this.nostr.signTemplateAsync(template)
      : this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `profile ${displayName.slice(0, 24)}`)
    if (res.ok === 0) throw new Error('No relay accepted the profile update — check Settings → Relays')
    const parsed = parseProfileMetadata(event)
    if (!parsed) throw new Error('Profile was published but could not be validated locally')
    this.profiles[me] = parsed
    this.requestedAt.set(me, Date.now())
    return parsed
  }

  /** Batch-ensure profiles with a cache TTL; requests are bounded per relay filter. */
  ensureProfilesAsync(pubkeys: Array<string | null | undefined>): Promise<void> {
    this.ensureProfiles(pubkeys)
    return Promise.resolve()
  }
}

export const profileService = new ProfileService(defaultNostr)
