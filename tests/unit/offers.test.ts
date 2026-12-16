import { describe, expect, it } from 'vitest'
import type { Event } from 'nostr-tools'
import { groupOffersByRoom, offerRoomKey, roomIdFromOfferId } from '../../src/lib/offers'
import type { OfferSummary } from '../../src/lib/types'

const fakeEvent = { id: 'e'.repeat(64), kind: 30069 } as unknown as Event

function makeOffer(overrides: Partial<OfferSummary> = {}): OfferSummary {
  const offerId = overrides.offerId ?? 'roomA-s1'
  const roomId = overrides.roomId ?? roomIdFromOfferId(offerId)
  return {
    offerId,
    roomId,
    address: `30069:${overrides.pubkey ?? 'hostA'}:${offerId}`,
    eventId: `event-${offerId}`,
    pubkey: 'hostA',
    npub: 'npub1hosta',
    isMine: false,
    isPrivate: false,
    title: 'Standup',
    hostName: 'Alice',
    mode: 'duplex',
    caps: { audio: true, video: true, data: true },
    createdAt: 1_766_000_000_000,
    expiresAt: 1_766_000_150_000,
    event: fakeEvent,
    ...overrides,
  }
}

describe('room grouping helpers', () => {
  it('derives the room id from a slot offer id', () => {
    expect(roomIdFromOfferId('9f2c41ab77e0d3c5-s4')).toBe('9f2c41ab77e0d3c5')
    expect(roomIdFromOfferId('room-s12')).toBe('room')
    expect(roomIdFromOfferId('weird-offer-id')).toBe('weird-offer-id')
  })

  it('uses host, room id and privacy in the grouping key', () => {
    const base = makeOffer()
    expect(offerRoomKey(base)).toBe('hostA:roomA:public')
    expect(offerRoomKey(makeOffer({ isPrivate: true }))).toBe('hostA:roomA:private')
    expect(offerRoomKey(makeOffer({ pubkey: 'hostB' }))).toBe('hostB:roomA:public')
    expect(offerRoomKey({ ...base, roomId: 'roomB' })).toBe('hostA:roomB:public')
  })

  it('groups all open slots of one room into a single entry', () => {
    const offers = [
      makeOffer({ offerId: 'roomA-s1', expiresAt: 1_766_000_150_000, createdAt: 1_766_000_000_000 }),
      makeOffer({ offerId: 'roomA-s2', expiresAt: 1_766_000_152_000, createdAt: 1_766_000_001_000 }),
      makeOffer({ offerId: 'roomA-s3', expiresAt: 1_766_000_151_000, createdAt: 1_766_000_002_000 }),
    ]
    const groups = groupOffersByRoom(offers)
    expect(groups).toHaveLength(1)
    const room = groups[0]
    expect(room.key).toBe('hostA:roomA:public')
    expect(room.openSlots).toBe(3)
    expect(room.offers.map((o) => o.offerId)).toEqual(['roomA-s2', 'roomA-s3', 'roomA-s1']) // latest expiry first
    expect(room.primary.offerId).toBe('roomA-s2')
    expect(room.title).toBe('Standup')
    expect(room.createdAt).toBe(1_766_000_002_000) // newest slot update
    expect(room.expiresAt).toBe(1_766_000_152_000) // primary / latest expiry
  })

  it('breaks expiry ties by slot number and handles missing expirations', () => {
    const equal = groupOffersByRoom([
      makeOffer({ offerId: 'roomA-s3', expiresAt: 5000 }),
      makeOffer({ offerId: 'roomA-s1', expiresAt: 5000 }),
      makeOffer({ offerId: 'roomA-s2', expiresAt: 5000 }),
    ])[0]
    expect(equal.primary.offerId).toBe('roomA-s1')
    expect(equal.offers.map((o) => o.offerId)).toEqual(['roomA-s1', 'roomA-s2', 'roomA-s3'])

    const noExpiry = groupOffersByRoom([
      makeOffer({ offerId: 'roomA-s1', expiresAt: 5000 }),
      makeOffer({ offerId: 'roomA-s2', expiresAt: null }),
    ])[0]
    expect(noExpiry.primary.offerId).toBe('roomA-s2') // no-expiry slot ranks as latest
    expect(noExpiry.expiresAt).toBeNull()
  })

  it('keeps rooms separate across hosts, room ids and privacy, sorted newest first', () => {
    const groups = groupOffersByRoom([
      makeOffer({ offerId: 'roomA-s1', createdAt: 1000 }),
      makeOffer({ offerId: 'roomA-s2', createdAt: 1000 }),
      // Another host with the same room id and title -> separate group.
      makeOffer({ offerId: 'roomA-s1', pubkey: 'hostB', createdAt: 2000 }),
      // Same host, different room id, same title -> separate group.
      makeOffer({ offerId: 'roomB-s1', createdAt: 3000 }),
      // Same host and room id but private -> separate group.
      makeOffer({ offerId: 'roomA-s9', isPrivate: true, title: 'Private room', createdAt: 4000 }),
    ])
    expect(groups).toHaveLength(4)
    expect(groups.map((g) => g.key)).toEqual([
      'hostA:roomA:private',
      'hostA:roomB:public',
      'hostB:roomA:public',
      'hostA:roomA:public',
    ])
    const groupA = groups.find((g) => g.key === 'hostA:roomA:public')!
    expect(groupA.openSlots).toBe(2)
    expect(groupA.offers).toHaveLength(2)
    // Every slot of the original room is still available for joining.
    expect(groupA.offers.map((o) => o.offerId).sort()).toEqual(['roomA-s1', 'roomA-s2'])
  })

  it('returns no groups for an empty feed', () => {
    expect(groupOffersByRoom([])).toEqual([])
  })
})
