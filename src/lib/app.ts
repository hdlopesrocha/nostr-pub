/**
 * Application controller: wires the Nostr layer, the live offer feed and the
 * single active hosted room / guest session. Used by both the Vue UI and the
 * `window.NostrWebRTC` API facade.
 */
import { shallowRef, watch } from 'vue'
import { Emitter } from './emitter'
import { OfferFeed } from './feed'
import { GuestSession } from './guestSession'
import { HostRoom } from './hostRoom'
import { localFs } from './localFs'
import { nostr, type LogEntry, type NostrService } from './nostr'
import { groupOffersByRoom, offerRoomKey } from './offers'
import type { CreateRoomOptions, JoinOptions, OfferSummary } from './types'

export interface AppEvents extends Record<string, (...args: any[]) => void> {
  offers: (offers: OfferSummary[]) => void
  room: (roomId: string | null) => void
  session: (offerId: string | null) => void
  identity: (pubkey: string) => void
  log: (entry: LogEntry) => void
}

export class AppController extends Emitter<AppEvents> {
  readonly nostr: NostrService = nostr
  readonly feed: OfferFeed
  readonly activeRoom = shallowRef<HostRoom | null>(null)
  readonly activeSession = shallowRef<GuestSession | null>(null)
  private started = false

  constructor() {
    super()
    this.feed = new OfferFeed(nostr)
  }

  /** Idempotent bootstrap (safe under HMR). */
  init(): void {
    if (this.started) return
    this.started = true
    this.nostr.init()
    localFs.init()
    this.feed.on('offers', (offers) => this.emit('offers', offers))
    this.feed.start()
    watch(
      () => this.nostr.pubkey.value,
      (pubkey) => this.emit('identity', pubkey),
    )
    watch(
      () => this.nostr.logs.value[0]?.id,
      () => {
        const entry = this.nostr.logs.value[0]
        if (entry) this.emit('log', entry)
      },
    )
  }

  async createRoom(options: CreateRoomOptions): Promise<HostRoom> {
    if (this.activeRoom.value) throw new Error('Close your current room before creating another one')
    if (this.activeSession.value) throw new Error('Leave the current session before hosting a room')
    const room = new HostRoom(this.nostr, options)
    this.activeRoom.value = room
    room.on('closed', () => {
      if (this.activeRoom.value === room) {
        this.activeRoom.value = null
        this.emit('room', null)
      }
    })
    this.emit('room', room.state.roomId)
    try {
      await room.start()
    } catch (err) {
      if (this.activeRoom.value === room) {
        this.activeRoom.value = null
        this.emit('room', null)
      }
      await room.close().catch(() => undefined)
      throw err
    }
    return room
  }

  async closeRoom(): Promise<void> {
    const room = this.activeRoom.value
    if (room) await room.close()
  }

  private assertCanJoin(): void {
    if (this.activeSession.value) throw new Error('Leave your current session before joining another offer')
    if (this.activeRoom.value) throw new Error('Close your hosted room before joining as a guest')
  }

  /** Join one specific single-use offer slot (by offerId or offer event id). */
  async joinOffer(offerIdOrEventId: string, options: JoinOptions): Promise<GuestSession> {
    this.assertCanJoin()
    const offer = this.feed.findByOfferId(offerIdOrEventId) ?? this.feed.findByEventId(offerIdOrEventId)
    if (!offer) throw new Error('This offer is no longer available')
    if (offer.isMine) throw new Error('You cannot join your own offer')
    return this.startGuestSession(offer, options)
  }

  /**
   * Join a room from the grouped feed: picks one of its currently open slots
   * and automatically retries another slot if another guest takes it first.
   */
  async joinRoom(roomKey: string, options: JoinOptions): Promise<GuestSession> {
    this.assertCanJoin()
    const group = groupOffersByRoom(this.feed.offers.value).find((candidate) => candidate.key === roomKey)
    if (!group) throw new Error('This room no longer has open offers')
    if (group.isMine) throw new Error('You cannot join your own room')
    const now = Date.now()
    const open = group.offers.filter((offer) => offer.expiresAt === null || offer.expiresAt > now)
    if (!open.length) throw new Error('This room no longer has open offers')
    // Random slot selection spreads simultaneous guests across the pool; if two
    // pick the same slot, the host rejects the second answer and it retries.
    const offer = open[Math.floor(Math.random() * open.length)]
    return this.startGuestSession(offer, options)
  }

  private async startGuestSession(offer: OfferSummary, options: JoinOptions): Promise<GuestSession> {
    const roomKey = offerRoomKey(offer)
    const session = await GuestSession.create(this.nostr, offer, options, () =>
      this.feed.offers.value.filter((candidate) => offerRoomKey(candidate) === roomKey),
    )
    this.activeSession.value = session
    session.on('closed', () => {
      if (this.activeSession.value === session) {
        this.activeSession.value = null
        this.emit('session', null)
      }
    })
    this.emit('session', offer.offerId)
    void session.start()
    return session
  }

  leaveSession(): void {
    const session = this.activeSession.value
    if (session) session.leave()
  }
}

export const app = new AppController()
