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
import { LS_KEYS, loadStoredName, nostr, type LogEntry, type NostrService } from './nostr'
import { groupOffersByRoom, offerRoomKey } from './offers'
import { loadStoreDraft, storeService, type StoreSummary } from './storeService'
import { messengerService } from './messengerService'
import {
  buildRoomInvite,
  generateStrongPassword,
  normalizePubkeyInput,
  normalizeRoomInvite,
  type RoomInvite,
} from './messengerProtocol'
import { startFx } from './fx'
import type { CreateRoomOptions, JoinOptions, OfferSummary, RoomGroup, RoomMode } from './types'

export interface AppEvents extends Record<string, (...args: any[]) => void> {
  offers: (offers: OfferSummary[]) => void
  room: (roomId: string | null) => void
  session: (offerId: string | null) => void
  identity: (pubkey: string) => void
  log: (entry: LogEntry) => void
}

export interface CreateInviteOptions {
  title?: string
  mode?: RoomMode
  caps?: { audio?: boolean; video?: boolean; data?: boolean }
  poolSize?: number
  hostName?: string
  password?: string
}

export interface PublishStorePublicRoomOptions {
  title?: string
  mode?: RoomMode
  caps?: { audio?: boolean; video?: boolean; data?: boolean }
  poolSize?: number
}

export interface CreatedInvite {
  invite: RoomInvite
  /** True when the invitation reuses the currently hosted private room. */
  reusedRoom: boolean
}

export class AppController extends Emitter<AppEvents> {
  readonly nostr: NostrService = nostr
  readonly feed: OfferFeed
  readonly activeRoom = shallowRef<HostRoom | null>(null)
  readonly activeSession = shallowRef<GuestSession | null>(null)
  /** Password of the active private room (used to build invitations for it). */
  private activeRoomPassword = ''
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
    if (typeof window !== 'undefined') startFx()
    this.feed.on('offers', (offers) => this.emit('offers', offers))
    this.feed.start()
    storeService.start()
    messengerService.start()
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
    this.activeRoomPassword = options.isPrivate ? options.password ?? '' : ''
    room.on('closed', () => {
      if (this.activeRoom.value === room) {
        this.activeRoom.value = null
        this.activeRoomPassword = ''
        this.emit('room', null)
      }
    })
    this.emit('room', room.state.roomId)
    try {
      await room.start()
    } catch (err) {
      if (this.activeRoom.value === room) {
        this.activeRoom.value = null
        this.activeRoomPassword = ''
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
   * Wait briefly for a room group to be available. Covers the window when the
   * host just consumed its last open slot and is still issuing a replacement
   * (or a private invite's offers are in flight).
   */
  private async waitForRoomGroup(roomKey: string, timeoutMs: number): Promise<RoomGroup | null> {
    let group = this.feed.roomGroup(roomKey)
    if (group) return group
    const deadline = Date.now() + timeoutMs
    while (!group && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 60))
      group = this.feed.roomGroup(roomKey)
    }
    return group
  }

  /**
   * Join a room from the grouped feed: picks one of its currently open slots
   * and automatically retries another slot if another guest takes it first.
   * Also resolves invite-only private rooms by their private room key.
   */
  async joinRoom(roomKey: string, options: JoinOptions): Promise<GuestSession> {
    this.assertCanJoin()
    const group = await this.waitForRoomGroup(roomKey, 4000)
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
      this.feed.offersForRoom(roomKey),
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

  // -------------------------------------------------------------------------
  // Store public rooms
  // -------------------------------------------------------------------------

  /** Open public room currently live for a seller store (published under the store name). */
  publicRoomForStore(store: Pick<StoreSummary, 'pubkey' | 'storeId'>): RoomGroup | null {
    const group = groupOffersByRoom(this.feed.offers.value).find(
      (candidate) =>
        candidate.pubkey === store.pubkey && !candidate.isPrivate && candidate.storeId === store.storeId,
    )
    return group ?? null
  }

  /** Publish a public room under the seller's store name; viewers can join it from the store. */
  async publishStorePublicRoom(
    storeAddress: string,
    options: PublishStorePublicRoomOptions = {},
  ): Promise<HostRoom> {
    const store = storeService.storeByAddress(storeAddress)
    if (!store) throw new Error('Store not found in the feed')
    if (!store.isMine) throw new Error('Only the store owner can publish its public room')
    const payload = storeService.payloadFor(store) ?? loadStoreDraft(store.pubkey)?.payload ?? null
    const sellerName = (payload?.name ?? store.name).trim().slice(0, 32) || 'Seller'
    const title =
      (options.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `${sellerName} · Public room`
    const caps = {
      audio: options.caps?.audio !== false,
      video: options.caps?.video !== false,
      data: options.caps?.data !== false,
    }
    return this.createRoom({
      title,
      mode: options.mode ?? 'duplex',
      caps,
      isPrivate: false,
      poolSize: Math.min(6, Math.max(1, Math.floor(Number(options.poolSize) || 3))),
      hostName: sellerName,
      storeId: store.storeId,
    })
  }

  /** Join the live public room of a seller store (no password). */
  async joinPublicRoom(storeAddress: string, options: JoinOptions): Promise<GuestSession> {
    this.assertCanJoin()
    const store = storeService.storeByAddress(storeAddress)
    if (!store) throw new Error('Store not found in the feed')
    const room = this.publicRoomForStore(store)
    if (!room) throw new Error('This seller has no live public room right now')
    if (room.isMine) throw new Error('You cannot join your own public room')
    return this.joinRoom(room.key, options)
  }

  // -------------------------------------------------------------------------
  // Messenger room invitations
  // -------------------------------------------------------------------------

  /**
   * Invite a buyer/peer to a private WebRTC room via an encrypted Nostr DM.
   * Reuses the currently hosted private room, or creates a new private room
   * with a generated strong password when idle.
   */
  async createRoomInvite(peerInput: string, options: CreateInviteOptions = {}): Promise<CreatedInvite> {
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid buyer npub1… or hex public key')
    const hostPubkey = this.nostr.pubkey.value
    if (!hostPubkey) throw new Error('No Nostr identity available')
    if (peer === hostPubkey) throw new Error('You cannot invite yourself to a room')
    if (this.activeSession.value) {
      throw new Error('Leave your current guest session before inviting someone to a room')
    }

    let invite: RoomInvite
    let reusedRoom = false
    if (this.activeRoom.value) {
      const room = this.activeRoom.value
      if (!room.state.isPrivate || !this.activeRoomPassword) {
        throw new Error('Your current room is public. Close it to create a password-protected invite room.')
      }
      reusedRoom = true
      invite = buildRoomInvite({
        roomId: room.state.roomId,
        hostPubkey,
        hostName: room.state.hostName,
        title: room.state.title,
        password: this.activeRoomPassword,
      })
    } else {
      const caps = {
        audio: options.caps?.audio !== false,
        video: options.caps?.video !== false,
        data: options.caps?.data !== false,
      }
      if (!caps.audio && !caps.video && !caps.data) {
        throw new Error('Enable at least one capability — video, audio or data (chat + files)')
      }
      const password =
        typeof options.password === 'string' && options.password.trim().length >= 8
          ? options.password.trim()
          : generateStrongPassword()
      const hostName =
        (options.hostName ?? '').trim().slice(0, 32) || loadStoredName(LS_KEYS.hostName, 'Host') || 'Host'
      const title = (options.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Private room'
      const room = await this.createRoom({
        title,
        mode: options.mode ?? 'duplex',
        caps,
        isPrivate: true,
        password,
        poolSize: Math.min(6, Math.max(1, Math.floor(Number(options.poolSize) || 2))),
        hostName,
      })
      invite = buildRoomInvite({
        roomId: room.state.roomId,
        hostPubkey,
        hostName: room.state.hostName,
        title: room.state.title,
        password,
      })
    }

    try {
      await messengerService.sendInvite(peer, invite)
    } catch (err) {
      if (!reusedRoom) await this.closeRoom().catch(() => undefined)
      throw err
    }
    return { invite, reusedRoom }
  }

  /**
   * Join a private room from a received invitation. Waits briefly for the
   * host's open offer slots to arrive in the live feed, then joins with the
   * invitation password.
   */
  async acceptRoomInvite(
    inviteInput: RoomInvite,
    options: { name?: string; tracks?: JoinOptions['tracks'] } = {},
  ): Promise<GuestSession> {
    const invite = normalizeRoomInvite(inviteInput)
    this.assertCanJoin()
    const group = await this.waitForRoomGroup(invite.roomKey, 5000)
    if (!group) {
      throw new Error('Room offers are not live yet — ask the seller to keep the room open and try again')
    }
    if (group.isMine) throw new Error('You cannot join your own invited room')
    const name =
      (options.name ?? '').trim().slice(0, 32) || loadStoredName(LS_KEYS.guestName, 'Guest') || 'Guest'
    return this.joinRoom(invite.roomKey, {
      name,
      password: invite.password,
      tracks: options.tracks ?? { mic: false, cam: false, screen: false },
    })
  }
}

export const app = new AppController()
