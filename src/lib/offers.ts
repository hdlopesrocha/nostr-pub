/**
 * Offer grouping helpers.
 *
 * A hosted room keeps a pool of single-use offer slots open in parallel. Each
 * slot is a separate kind-30069 event with its own `d` tag (`<roomId>-s<seq>`),
 * but they all describe the same room. The feed groups slots by room so users
 * see one card per room instead of one card per slot.
 */
import type { OfferSummary, RoomGroup } from './types'

/** Extract the room id from a slot offer id (`<roomId>-s<seq>`). */
export function roomIdFromOfferId(offerId: string): string {
  const match = /^(.*)-s\d+$/.exec(offerId)
  return match ? match[1] : offerId
}

/** Grouping key: every slot of one room by one host shares this key. */
export function offerRoomKey(offer: Pick<OfferSummary, 'pubkey' | 'roomId' | 'isPrivate'>): string {
  return `${offer.pubkey}:${offer.roomId}:${offer.isPrivate ? 'private' : 'public'}`
}

function slotNumber(offerId: string): number {
  const match = /-s(\d+)$/.exec(offerId)
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
}

/** Collapse per-slot offers into one group per room, newest rooms first. */
export function groupOffersByRoom(offers: OfferSummary[]): RoomGroup[] {
  const buckets = new Map<string, OfferSummary[]>()
  for (const offer of offers) {
    const key = offerRoomKey(offer)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(offer)
    else buckets.set(key, [offer])
  }

  const groups: RoomGroup[] = []
  for (const [key, bucket] of buckets) {
    // Prefer the slot that expires last; break ties by slot number so the
    // chosen primary stays stable between renders.
    const sorted = [...bucket].sort((a, b) => {
      const expA = a.expiresAt ?? Number.POSITIVE_INFINITY
      const expB = b.expiresAt ?? Number.POSITIVE_INFINITY
      if (expA !== expB) return expB - expA
      return slotNumber(a.offerId) - slotNumber(b.offerId) || a.offerId.localeCompare(b.offerId)
    })
    const primary = sorted[0]
    const createdAt = bucket.reduce((max, offer) => Math.max(max, offer.createdAt), 0)
    const expiresAt = sorted[0].expiresAt
    groups.push({
      key,
      roomId: primary.roomId,
      pubkey: primary.pubkey,
      npub: primary.npub,
      isMine: primary.isMine,
      isPrivate: primary.isPrivate,
      title: primary.title,
      hostName: primary.hostName,
      mode: primary.mode,
      caps: primary.caps,
      storeId: primary.storeId ?? null,
      offers: sorted,
      primary,
      openSlots: sorted.length,
      createdAt,
      expiresAt,
    })
  }
  return groups.sort((a, b) => b.createdAt - a.createdAt || a.key.localeCompare(b.key))
}
