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

  async joinOffer(offerIdOrEventId: string, options: JoinOptions): Promise<GuestSession> {
    if (this.activeSession.value) throw new Error('Leave your current session before joining another offer')
    if (this.activeRoom.value) throw new Error('Close your hosted room before joining as a guest')
    const offer = this.feed.findByOfferId(offerIdOrEventId) ?? this.feed.findByEventId(offerIdOrEventId)
    if (!offer) throw new Error('This offer is no longer available')
    if (offer.isMine) throw new Error('You cannot join your own offer')
    const session = await GuestSession.create(this.nostr, offer, options)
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
