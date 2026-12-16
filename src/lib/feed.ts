/**
 * Live feed of open offers for the configured hashtag.
 *
 * Subscribes to kind-30069 offer events and kind-5 deletion events carrying the
 * app hashtag. Applies NIP-01 replaceable-event semantics (newest created_at per
 * (kind, pubkey, d) wins), honours NIP-09 deletions from the offer author, and
 * prunes offers whose NIP-40 `expiration` passed locally.
 *
 * Only PUBLIC offers are exposed in `offers` (the WebRTC rooms feed/API).
 * Private (password-encrypted) rooms are tracked internally so invitation
 * acceptance and direct key+password joins can resolve them, but they are never
 * shown in WebRTC rooms, `offers.list()` or `offers.rooms()`.
 */
import { ref, watch } from 'vue'
import { nip19, type Event } from 'nostr-tools'
import { Emitter } from './emitter'
import type { NostrService } from './nostr'
import { groupOffersByRoom, offerRoomKey, roomIdFromOfferId } from './offers'
import {
  KINDS,
  deletionFeedFilter,
  hasHashtag,
  normalizeOfferPayload,
  offerAddress,
  offerFeedFilter,
  parseOfferAddress,
  parseOfferSummaryFields,
  ProtocolError,
  tagValues,
} from './protocol'
import { TIMINGS } from './timings'
import type { OfferSummary, RoomGroup } from './types'

export class OfferFeed extends Emitter<{ offers: (offers: OfferSummary[]) => void }> {
  readonly offers = ref<OfferSummary[]>([])
  readonly loading = ref(true)
  readonly eoseSeen = ref(false)

  private byAddress = new Map<string, OfferSummary>()
  /** All event ids seen per address (for deletion matching). */
  private versions = new Map<string, Set<string>>()
  /** eventId -> author pubkey of a kind-5 e-tag deletion. */
  private deletedIds = new Map<string, string>()
  /** address -> created_at of an author-signed kind-5 a-tag deletion. */
  private deletedAddresses = new Map<string, number>()
  private unsub: (() => void) | null = null
  private pruneTimer: number | null = null
  private stopWatch: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private started = false
  private hashtag = ''

  constructor(private readonly nostr: NostrService) {
    super()
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.hashtag = this.nostr.hashtag.value
    this.resubscribe()
    this.stopWatch = watch(
      () => `${this.nostr.hashtag.value}|${this.nostr.relays.value.join(',')}`,
      () => {
        this.hashtag = this.nostr.hashtag.value
        this.resubscribe()
      },
    )
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        let changed = false
        for (const offer of this.byAddress.values()) {
          const mine = offer.pubkey === this.nostr.pubkey.value
          if (offer.isMine !== mine) {
            offer.isMine = mine
            changed = true
          }
        }
        if (changed) this.publish()
      },
    )
    this.pruneTimer = window.setInterval(() => this.pruneExpired(), TIMINGS.feedPruneMs)
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopWatch?.()
    this.stopIdentityWatch?.()
    if (this.pruneTimer !== null) window.clearInterval(this.pruneTimer)
    this.pruneTimer = null
  }

  /** Force a fresh relay subscription (clears the local cache). */
  refresh(): void {
    this.resubscribe()
  }

  findByOfferId(offerId: string): OfferSummary | undefined {
    return this.offers.value.find((o) => o.offerId === offerId)
  }

  findByEventId(eventId: string): OfferSummary | undefined {
    return this.offers.value.find((o) => o.eventId === eventId)
  }

  /**
   * Resolve a room group by key, including hidden private rooms. Used by room
   * keys / invitations; the public feed (`offers`) never lists private rooms.
   */
  roomGroup(roomKey: string): RoomGroup | null {
    const publicGroup = groupOffersByRoom(this.offers.value).find((candidate) => candidate.key === roomKey)
    if (publicGroup) return publicGroup
    const privateOffers = [...this.byAddress.values()].filter(
      (offer) => offer.isPrivate && offerRoomKey(offer) === roomKey,
    )
    return privateOffers.length ? groupOffersByRoom(privateOffers)[0] ?? null : null
  }

  /** All live offers of a room (public or invite-only private) for join retries. */
  offersForRoom(roomKey: string): OfferSummary[] {
    return [...this.byAddress.values()].filter((offer) => offerRoomKey(offer) === roomKey)
  }

  private reset(): void {
    this.byAddress.clear()
    this.versions.clear()
    this.deletedIds.clear()
    this.deletedAddresses.clear()
    this.offers.value = []
    this.loading.value = true
    this.eoseSeen.value = false
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.reset()
    if (!this.started) return
    const hashtag = this.hashtag
    this.nostr.log('info', 'feed', `Subscribing to #${hashtag} offers on ${this.nostr.relays.value.length} relay(s)`)
    this.unsub = this.nostr.subscribe([offerFeedFilter(hashtag), deletionFeedFilter(hashtag)], {
      onevent: (event) => this.onEvent(event),
      oneose: () => {
        this.loading.value = false
        this.eoseSeen.value = true
        this.publish()
      },
      onclose: (reasons) => {
        // All relay subscriptions ended (e.g. every relay is unreachable).
        this.loading.value = false
        if (reasons.length) {
          this.nostr.log('warn', 'feed', `Feed subscription closed on ${reasons.length} relay(s) — press Refresh to retry`)
        }
        this.publish()
      },
    })
  }

  private onEvent(event: Event): void {
    try {
      if (event.kind === KINDS.OFFER) this.onOffer(event)
      else if (event.kind === KINDS.DELETE) this.onDelete(event)
    } catch (err) {
      this.nostr.log('warn', 'feed', `Ignored malformed ${event.kind} event: ${(err as Error)?.message ?? err}`)
    }
  }

  private onOffer(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    const fields = parseOfferSummaryFields(event)
    const address = offerAddress(event.pubkey, fields.offerId)

    let versions = this.versions.get(address)
    if (!versions) {
      versions = new Set()
      this.versions.set(address, versions)
    }
    versions.add(event.id)

    // Deleted by an author-signed deletion request (e-tag or a-tag)?
    if (this.deletedIds.get(event.id) === event.pubkey) return
    const deletedAt = this.deletedAddresses.get(address)
    if (deletedAt !== undefined && event.created_at <= deletedAt) return

    const expiresAt = fields.expirationSec !== null ? fields.expirationSec * 1000 : null
    if (expiresAt !== null && expiresAt <= Date.now()) return

    const existing = this.byAddress.get(address)
    if (existing) {
      // NIP-01 replaceable semantics: newest created_at wins; ties keep the lowest id.
      if (existing.createdAt > event.created_at * 1000) return
      if (existing.createdAt === event.created_at * 1000 && existing.eventId <= event.id) return
    }

    let summary: OfferSummary
    if (fields.isPrivate) {
      summary = {
        offerId: fields.offerId,
        roomId: roomIdFromOfferId(fields.offerId),
        address,
        eventId: event.id,
        pubkey: event.pubkey,
        npub: nip19.npubEncode(event.pubkey),
        isMine: event.pubkey === this.nostr.pubkey.value,
        isPrivate: true,
        title: 'Private room',
        hostName: null,
        mode: null,
        caps: null,
        storeId: null,
        createdAt: event.created_at * 1000,
        expiresAt,
        event,
      }
    } else {
      let payload
      try {
        payload = normalizeOfferPayload(JSON.parse(event.content))
      } catch {
        throw new ProtocolError('Public offer content is not a valid offer payload')
      }
      summary = {
        offerId: fields.offerId,
        roomId: payload.roomId,
        address,
        eventId: event.id,
        pubkey: event.pubkey,
        npub: nip19.npubEncode(event.pubkey),
        isMine: event.pubkey === this.nostr.pubkey.value,
        isPrivate: false,
        title: payload.title,
        hostName: payload.hostName,
        mode: payload.mode,
        caps: payload.caps,
        storeId: payload.storeId ?? null,
        createdAt: event.created_at * 1000,
        expiresAt,
        event,
      }
    }
    this.byAddress.set(address, summary)
    this.publish()
  }

  private onDelete(event: Event): void {
    if (event.kind !== KINDS.DELETE) return
    if (!hasHashtag(event, this.hashtag)) return
    let changed = false

    for (const id of tagValues(event, 'e')) {
      this.deletedIds.set(id, event.pubkey)
      for (const [address, summary] of this.byAddress) {
        if (summary.eventId === id && summary.pubkey === event.pubkey) {
          this.removeOffer(address)
          changed = true
        }
      }
    }

    for (const rawAddress of tagValues(event, 'a')) {
      const parsed = parseOfferAddress(rawAddress)
      if (!parsed || parsed.pubkey !== event.pubkey) continue
      const prev = this.deletedAddresses.get(rawAddress)
      if (prev === undefined || event.created_at > prev) this.deletedAddresses.set(rawAddress, event.created_at)
      const summary = this.byAddress.get(rawAddress)
      if (summary && summary.pubkey === event.pubkey && summary.event.created_at <= event.created_at) {
        this.removeOffer(rawAddress)
        changed = true
      }
    }

    if (changed) this.publish()
  }

  private removeOffer(address: string): void {
    this.byAddress.delete(address)
  }

  private pruneExpired(): void {
    const now = Date.now()
    let changed = false
    for (const [address, offer] of this.byAddress) {
      if (offer.expiresAt !== null && offer.expiresAt <= now) {
        this.byAddress.delete(address)
        changed = true
      }
    }
    if (changed) this.publish()
  }

  private publish(): void {
    // Private rooms are invite-only and must never appear in the WebRTC rooms
    // feed/API; they remain in `byAddress` for invitation resolution.
    const list = [...this.byAddress.values()]
      .filter((offer) => !offer.isPrivate)
      .sort((a, b) => b.createdAt - a.createdAt || a.offerId.localeCompare(b.offerId))
    this.offers.value = list
    this.emit('offers', list)
  }
}
