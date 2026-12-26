import { nip19 } from 'nostr-tools'
import { normalizePubkeyInput } from './messengerProtocol'

export interface ProfileLocation {
  pubkey: string | null
  rawParam: string
  tab: string | null
}

export function profileHref(pubkey: string, tab?: string): string {
  const pk = pubkey.toLowerCase()
  let identifier = pk
  try {
    identifier = nip19.npubEncode(pk)
  } catch {
    /* fall back to hex when not a valid 32-byte pubkey */
  }
  return `#/profile/${encodeURIComponent(identifier)}${tab ? `?tab=${encodeURIComponent(tab)}` : ''}`
}

export function parseProfileLocation(hash = typeof location !== 'undefined' ? location.hash : ''): ProfileLocation {
  const raw = String(hash || '')
  const match = /^#\/profile\/([^?]+)(?:\?(.*))?$/.exec(raw) ?? /^#\/profile(?:\?(.*))?$/.exec(raw)
  if (!match) return { pubkey: null, rawParam: '', tab: null }
  let rawParam = ''
  let query = ''
  if (match.length === 3) {
    rawParam = decodeURIComponent(match[1] ?? '')
    query = match[2] ?? ''
  } else {
    query = match[1] ?? ''
  }
  const params = new URLSearchParams(query)
  const tab = params.get('tab')
  let pubkey = rawParam ? normalizePubkeyInput(rawParam) : null
  if (!pubkey && params.get('pubkey')) pubkey = normalizePubkeyInput(params.get('pubkey') ?? '')
  return { pubkey, rawParam, tab }
}

export function navigateToProfile(pubkey: string, tab?: string): void {
  const target = profileHref(pubkey, tab)
  if (typeof location !== 'undefined' && location.hash === target) {
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      } catch {
        /* ignore older environments */
      }
    }
    return
  }
  if (typeof location !== 'undefined') location.hash = target
}

export function shareProfileUri(pubkey: string): string {
  try {
    return `nostr:${nip19.npubEncode(pubkey.toLowerCase())}`
  } catch {
    return pubkey
  }
}
