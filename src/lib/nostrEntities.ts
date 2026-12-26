/**
 * NIP-19 / NIP-21 entity parsing and validation utilities.
 *
 * Secret entities (nsec / ncryptsec) are explicitly rejected so public search,
 * link handling and profile views can never display or expose secret material.
 */
import { nip19 } from 'nostr-tools'

const HEX64_RE = /^[0-9a-f]{64}$/

export type NostrEntity =
  | { type: 'npub'; pubkey: string; raw: string }
  | { type: 'nprofile'; pubkey: string; relays: string[]; raw: string }
  | { type: 'note'; eventId: string; raw: string }
  | { type: 'nevent'; eventId: string; relays: string[]; author?: string; kind?: number; raw: string }
  | { type: 'naddr'; identifier: string; pubkey: string; kind: number; relays: string[]; raw: string }
  | { type: 'nip05'; identifier: string; raw: string }
  | { type: 'hex'; pubkey: string; raw: string }
  | { type: 'hashtag'; tag: string; raw: string }
  | { type: 'text'; text: string; raw: string }

export function stripNostrUri(input: string): string {
  let raw = (input ?? '').trim()
  if (/^nostr:/i.test(raw)) raw = raw.slice(raw.indexOf(':') + 1)
  return raw
}

export function parseNostrEntity(input: string): NostrEntity | null {
  const rawInput = (input ?? '').trim()
  if (!rawInput) return null
  const stripped = stripNostrUri(rawInput)
  if (!stripped) return null
  if (/^ncryptsec1/i.test(stripped) || /^nsec1/i.test(stripped)) return null
  if (HEX64_RE.test(stripped.toLowerCase())) {
    return { type: 'hex', pubkey: stripped.toLowerCase(), raw: rawInput }
  }
  if (stripped.startsWith('#') && /^#[A-Za-z0-9_-]{1,64}$/.test(stripped)) {
    return { type: 'hashtag', tag: stripped.slice(1).toLowerCase(), raw: rawInput }
  }
  const nip05 = /^([a-z0-9._+-]{1,64})@([a-z0-9.-]+\.[a-z]{2,63})$/i.exec(stripped)
  if (nip05) {
    return { type: 'nip05', identifier: `${nip05[1].toLowerCase()}@${nip05[2].toLowerCase()}`, raw: rawInput }
  }
  if (stripped.startsWith('npub1') || stripped.startsWith('nprofile1') || stripped.startsWith('note1') || stripped.startsWith('nevent1') || stripped.startsWith('naddr1')) {
    try {
      const decoded = nip19.decode(stripped)
      if (decoded.type === 'npub' && typeof decoded.data === 'string' && HEX64_RE.test(decoded.data)) {
        return { type: 'npub', pubkey: decoded.data, raw: rawInput }
      }
      if (decoded.type === 'nprofile' && decoded.data && typeof decoded.data.pubkey === 'string' && HEX64_RE.test(decoded.data.pubkey)) {
        return {
          type: 'nprofile',
          pubkey: decoded.data.pubkey,
          relays: (decoded.data.relays ?? []).filter((r): r is string => typeof r === 'string' && /^wss?:\/\//i.test(r)),
          raw: rawInput,
        }
      }
      if (decoded.type === 'note' && typeof decoded.data === 'string' && HEX64_RE.test(decoded.data)) {
        return { type: 'note', eventId: decoded.data, raw: rawInput }
      }
      if (decoded.type === 'nevent' && decoded.data && typeof decoded.data.id === 'string' && HEX64_RE.test(decoded.data.id)) {
        return {
          type: 'nevent',
          eventId: decoded.data.id,
          relays: (decoded.data.relays ?? []).filter((r): r is string => typeof r === 'string' && /^wss?:\/\//i.test(r)),
          ...(decoded.data.author && HEX64_RE.test(decoded.data.author) ? { author: decoded.data.author } : {}),
          ...(typeof decoded.data.kind === 'number' ? { kind: decoded.data.kind } : {}),
          raw: rawInput,
        }
      }
      if (decoded.type === 'naddr' && decoded.data && typeof decoded.data.pubkey === 'string' && typeof decoded.data.identifier === 'string') {
        return {
          type: 'naddr',
          pubkey: decoded.data.pubkey.toLowerCase(),
          identifier: decoded.data.identifier,
          kind: typeof decoded.data.kind === 'number' ? decoded.data.kind : 30023,
          relays: (decoded.data.relays ?? []).filter((r): r is string => typeof r === 'string' && /^wss?:\/\//i.test(r)),
          raw: rawInput,
        }
      }
    } catch {
      return null
    }
    return null
  }
  return { type: 'text', text: rawInput.slice(0, 500), raw: rawInput }
}

export function publicNostrEntity(entity: NostrEntity): boolean {
  return entity.type === 'npub' || entity.type === 'nprofile' || entity.type === 'note' || entity.type === 'nevent' || entity.type === 'naddr' || entity.type === 'nip05'
}

export function normalizeNostrPubkey(input: string): string | null {
  const e = parseNostrEntity(input)
  if (!e) return null
  if (e.type === 'npub' || e.type === 'nprofile' || e.type === 'hex') return e.pubkey
  if (e.type === 'nip05') return null
  return null
}

export function profileShareUri(pubkey: string): string {
  if (!HEX64_RE.test(pubkey.toLowerCase())) return ''
  return `nostr:${nip19.npubEncode(pubkey.toLowerCase())}`
}

export function eventShareUri(eventId: string, opts: { author?: string; kind?: number; relays?: string[] } = {}): string {
  if (!HEX64_RE.test(eventId.toLowerCase())) return ''
  try {
    return `nostr:${nip19.neventEncode({
      id: eventId.toLowerCase(),
      ...(opts.author ? { author: opts.author.toLowerCase() } : {}),
      ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
      ...(opts.relays?.length ? { relays: opts.relays.slice(0, 4) } : {}),
    })}`
  } catch {
    return ''
  }
}

export function articleShareUri(pubkey: string, identifier: string, kind = 30023, relays: string[] = []): string {
  try {
    return `nostr:${nip19.naddrEncode({
      kind,
      pubkey: pubkey.toLowerCase(),
      identifier,
      ...(relays.length ? { relays: relays.slice(0, 4) } : {}),
    })}`
  } catch {
    return ''
  }
}

export function looksLikeSecret(input: string): boolean {
  const raw = stripNostrUri(input)
  return /^(nsec1|ncryptsec1)/i.test(raw)
}
