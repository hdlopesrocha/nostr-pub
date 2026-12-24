/**
 * Arbitrator discovery and reputation service.
 *
 * Profiles/reviews are public signed Nostr events (kind 30075 / 30076);
 * identity is verified by checking the event signer matches the profile's
 * declared pubkey and d tag. Private dispute evidence never goes through this
 * service.
 */
import { ref, watch } from 'vue'
import type { Event } from 'nostr-tools'
import { nip19 } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag } from './protocol'
import { normalizePubkeyInput } from './messengerProtocol'
import {
  aggregateArbitratorReputation,
  buildArbitratorProfileTemplate,
  buildArbitratorReviewTemplate,
  parseArbitratorProfileEvent,
  parseArbitratorReviewEvent,
  type ArbitratorProfile,
  type ArbitratorReputation,
  type ArbitratorReview,
} from './arbitratorProtocol'
import { deriveIdentityEscrowWallet } from './escrowBitcoin'
import { describeError } from './ui'

export interface ArbitratorListing {
  profile: ArbitratorProfile
  npub: string
  reputation: ArbitratorReputation | null
  eventId: string
  createdAt: number
}

export class ArbitratorService {
  readonly profiles = ref<Record<string, ArbitratorProfile>>({})
  readonly reviews = ref<ArbitratorReview[]>([])
  readonly loading = ref(false)
  readonly events = new Map<string, { eventId: string; createdAt: number }>()

  private readonly nostr: NostrService
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private started = false
  private hashtag = ''

  constructor(nostr: NostrService) {
    this.nostr = nostr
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
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.stopWatch?.()
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    if (!this.started) return
    const hashtag = this.hashtag
    this.unsub = this.nostr.subscribe(
      [{ kinds: [KINDS.ARBITRATOR, KINDS.ARBITRATOR_REVIEW], '#t': [hashtag] }],
      {
        onevent: (event) => this.onEvent(event),
        oneose: () => {
          this.loading.value = false
        },
      },
    )
  }

  private onEvent(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    if (event.kind === KINDS.ARBITRATOR) this.indexProfile(event)
    else if (event.kind === KINDS.ARBITRATOR_REVIEW) this.indexReview(event)
  }

  private indexProfile(event: Event): void {
    try {
      const profile = parseArbitratorProfileEvent(event)
      const existing = this.nostrAndEvent(profile.pubkey)
      if (existing && (existing.createdAt > event.created_at || (existing.createdAt === event.created_at && existing.eventId <= event.id))) {
        return
      }
      this.profiles.value = { ...this.profiles.value, [profile.pubkey]: profile }
      this.events.set(profile.pubkey, { eventId: event.id, createdAt: event.created_at })
    } catch (err) {
      this.nostr.log('warn', 'arbitrator', `Ignored invalid arbitrator profile: ${describeError(err)}`)
    }
  }

  private nostrAndEvent(pubkey: string): { eventId: string; createdAt: number } | undefined {
    return this.events.get(pubkey)
  }

  private indexReview(event: Event): void {
    try {
      const review = parseArbitratorReviewEvent(event)
      if (this.reviews.value.some((r) => r.reviewerPubkey === review.reviewerPubkey && r.orderId === review.orderId && r.arbitratorPubkey === review.arbitratorPubkey)) {
        return
      }
      this.reviews.value = [...this.reviews.value, review]
    } catch (err) {
      this.nostr.log('warn', 'arbitrator', `Ignored invalid arbitrator review: ${describeError(err)}`)
    }
  }

  refresh(): void {
    this.resubscribe()
  }

  reputation(): ArbitratorReputation[] {
    return aggregateArbitratorReputation(this.reviews.value)
  }

  reputationFor(pubkey: string): ArbitratorReputation | null {
    return this.reputation().find((r) => r.arbitratorPubkey === pubkey.toLowerCase()) ?? null
  }

  get(pubkey: string): ArbitratorProfile | null {
    return this.profiles.value[pubkey.toLowerCase()] ?? null
  }

  list(): ArbitratorListing[] {
    const reps = new Map(this.reputation().map((r) => [r.arbitratorPubkey, r]))
    return Object.values(this.profiles.value)
      .map((profile) => ({
        profile,
        npub: nip19.npubEncode(profile.pubkey),
        reputation: reps.get(profile.pubkey) ?? null,
        eventId: this.events.get(profile.pubkey)?.eventId ?? '',
        createdAt: this.events.get(profile.pubkey)?.createdAt ?? 0,
      }))
      .sort((a, b) => {
        const ra = a.reputation?.averageRating ?? 0
        const rb = b.reputation?.averageRating ?? 0
        return rb - ra || (b.reputation?.reviewCount ?? 0) - (a.reputation?.reviewCount ?? 0) || a.profile.name.localeCompare(b.profile.name)
      })
  }

  /** Fetch the latest profile for a pubkey/npub from relays (verifying signature/identity). */
  async fetchProfile(input: string): Promise<ArbitratorProfile> {
    const pubkey = normalizePubkeyInput(input)
    if (!pubkey) throw new Error('Enter a valid arbitrator npub or hex public key')
    const events = await this.nostr.fetchEvents(
      { kinds: [KINDS.ARBITRATOR], authors: [pubkey], '#t': [this.hashtag] },
      { timeoutMs: 5000 },
    )
    events.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
    for (const event of events) {
      if (event.pubkey !== pubkey) continue
      try {
        const profile = parseArbitratorProfileEvent(event)
        this.indexProfile(event)
        return profile
      } catch {
        /* skip invalid event */
      }
    }
    throw new Error('No valid arbitrator profile found for this public key')
  }

  /** Publish or replace this identity's arbitrator profile. */
  async publishProfile(input: {
    name: string
    description: string
    payoutAddress: string
    feePolicy: ArbitratorProfile['feePolicy']
    networks?: ArbitratorProfile['networks']
    languages?: string[]
    contact?: string
    bitcoinPubkey?: string
  }): Promise<ArbitratorProfile> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const secret = this.nostr.getSecretKeyHex()
    const requestedNetworks = input.networks?.length ? input.networks : (['mainnet'] as const)
    const network = requestedNetworks[0] ?? 'mainnet'
    const wallet = deriveIdentityEscrowWallet(secret, me, network)
    let payoutAddress = input.payoutAddress?.trim() || wallet.address
    // A single payout address is only valid on matching networks (mainnet vs testnet
    // prefixes differ). If no explicit address was supplied, keep only networks where
    // the key-derived address is valid; if an explicit address is invalid the profile
    // validator below reports a clear error.
    const networks = input.payoutAddress?.trim()
      ? [...requestedNetworks]
      : requestedNetworks.filter((candidate) => {
          try {
            deriveIdentityEscrowWallet(secret, me, candidate)
            return candidate === network
          } catch {
            return false
          }
        })
    const profile: ArbitratorProfile = {
      v: 1,
      type: 'arbitrator-profile',
      pubkey: me,
      name: input.name,
      description: input.description,
      bitcoinPubkey: input.bitcoinPubkey ?? wallet.publicKey,
      payoutAddress,
      networks: networks.length ? networks : [network],
      feePolicy: input.feePolicy,
      languages: input.languages ?? [],
      ...(input.contact ? { contact: input.contact } : {}),
      updatedAt: Date.now(),
    }
    const template = buildArbitratorProfileTemplate(profile, { hashtag: this.nostr.hashtag.value })
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `arbitrator profile ${profile.name.slice(0, 20)}`)
    if (res.ok === 0) throw new Error('No relay accepted the arbitrator profile')
    this.indexProfile(event)
    return parseArbitratorProfileEvent(event)
  }

  async submitReview(input: {
    arbitratorPubkey: string
    orderId: string
    rating: number
    outcome?: ArbitratorReview['outcome']
    comment?: string
  }): Promise<ArbitratorReview> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const review: ArbitratorReview = {
      v: 1,
      type: 'arbitrator-review',
      arbitratorPubkey: input.arbitratorPubkey.toLowerCase(),
      orderId: input.orderId,
      reviewerPubkey: me,
      rating: input.rating,
      ...(input.outcome ? { outcome: input.outcome } : {}),
      ...(input.comment ? { comment: input.comment } : {}),
      createdAt: Date.now(),
    }
    const template = buildArbitratorReviewTemplate(review, { hashtag: this.nostr.hashtag.value })
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `arbitrator review ${input.orderId}`)
    if (res.ok === 0) throw new Error('No relay accepted the arbitrator review')
    this.indexReview(event)
    return parseArbitratorReviewEvent(event)
  }
}

export const arbitratorService = new ArbitratorService(defaultNostr)
