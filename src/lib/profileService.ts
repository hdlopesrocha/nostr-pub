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
  nip05: string
  updatedAt: number
}

function clean(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  return v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanPicture(v: unknown): string {
  if (typeof v !== 'string') return ''
  const url = v.trim()
  if (!url || url.length > 500) return ''
  if (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(url)) return url
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : ''
  } catch {
    return ''
  }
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
    nip05: clean(rec.nip05, 120),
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

  /** Publish this identity's kind-0 profile metadata (name, display name, about, picture, nip05). */
  async publishProfile(input: {
    name?: string
    displayName?: string
    about?: string
    picture?: string
    nip05?: string
  }): Promise<NostrProfile> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const name = clean(input.name, 60)
    const displayName = clean(input.displayName, 60) || name
    if (!name && !displayName) throw new Error('Enter a profile name')
    const picture = cleanPicture(input.picture)
    const about = clean(input.about, 400)
    const nip05 = clean(input.nip05, 120)
    const content = JSON.stringify({
      ...(name ? { name } : {}),
      ...(displayName ? { display_name: displayName } : {}),
      ...(about ? { about } : {}),
      ...(picture ? { picture } : {}),
      ...(nip05 ? { nip05 } : {}),
    })
    const template = {
      kind: 0,
      created_at: nowSec(),
      tags: [['client', CLIENT_TAG]],
      content,
    }
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `profile ${displayName.slice(0, 24)}`)
    if (res.ok === 0) throw new Error('No relay accepted the profile update — check Settings → Relays')
    const parsed = parseProfileMetadata(event)
    if (!parsed) throw new Error('Profile was published but could not be validated locally')
    this.profiles[me] = parsed
    this.requestedAt.set(me, Date.now())
    return parsed
  }
}

export const profileService = new ProfileService(defaultNostr)
