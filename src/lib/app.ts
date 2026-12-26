/**
 * Application controller: wires the Nostr layer, the live offer feed and the
 * single active hosted room / guest session. Used by both the Vue UI and the
 * `window.NostrWebRTC` API facade.
 */
import { ref, shallowRef, watch } from 'vue'
import { Emitter } from './emitter'
import { OfferFeed } from './feed'
import { GuestSession } from './guestSession'
import { HostRoom } from './hostRoom'
import { localFs } from './localFs'
import { LS_KEYS, loadStoredName, nostr, type LogEntry, type NostrService } from './nostr'
import { groupOffersByRoom, offerRoomKey } from './offers'
import { loadStoreDraft, storeService, type StoreSummary } from './storeService'
import { escrowService } from './escrowService'
import { reportService } from './reportService'
import { messengerService } from './messengerService'
import { cartService } from './cartService'
import { paymentTracker } from './paymentTracker'
import { orderService } from './orderService'
import { arbitratorService } from './arbitratorService'
import { disputeService } from './disputeService'
import { socialService } from './socialService'
import { audioService } from './audioService'
import { donationService } from './donationService'
import { datingService } from './datingService'
import { platformModerationService } from './platformModerationService'
import { anonymousGovernanceService } from './anonymousGovernanceService'
import { listService } from './listService'
import { socialGraphService } from './socialGraphService'
import { socialInteractionService } from './socialInteractionService'
import { zapService } from './zapService'
import { socialNotificationService } from './socialNotificationService'
import { gamesService } from './gamesService'
import { startNotificationWatchers } from './notificationWatchers'
import {
  buildRoomInvite,
  contactNpub,
  generateStrongPassword,
  normalizePubkeyInput,
  normalizeRoomInvite,
  type CallMedia,
  type CallSignalStatus,
  type RoomInvite,
} from './messengerProtocol'
import { startFx } from './fx'
import { TIMINGS } from './timings'
import { describeError, toast } from './ui'
import type { CreateRoomOptions, JoinOptions, OfferSummary, RoomGroup, RoomMode } from './types'

export interface AppEvents extends Record<string, (...args: any[]) => void> {
  offers: (offers: OfferSummary[]) => void
  room: (roomId: string | null) => void
  session: (offerId: string | null) => void
  identity: (pubkey: string) => void
  log: (entry: LogEntry) => void
  call: (call: CallSnapshot | null) => void
}

export type CallPhase = 'incoming' | 'outgoing' | 'connecting' | 'connected' | 'ended'
export type CallDirection = 'incoming' | 'outgoing'

export interface ActiveCall {
  id: string
  roomId: string
  roomKey: string
  peerPubkey: string
  peerNpub: string
  peerName: string
  direction: CallDirection
  phase: CallPhase
  media: CallMedia
  title: string
  hostName: string
  createdAt: number
  connectedAt: number | null
  error: string | null
  invite: RoomInvite | null
}

export interface CallSnapshot {
  id: string
  roomId: string
  roomKey: string
  peerPubkey: string
  peerNpub: string
  peerName: string
  direction: CallDirection
  phase: CallPhase
  media: CallMedia
  title: string
  hostName: string
  createdAt: number
  connectedAt: number | null
  error: string | null
  invite: RoomInvite | null
}

export interface StartCallOptions {
  media?: CallMedia
  title?: string
  hostName?: string
}

export interface AcceptCallOptions {
  name?: string
  tracks?: JoinOptions['tracks']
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
  /** Active 1:1 call: outgoing host call, incoming ring, connecting or connected. */
  readonly call = ref<ActiveCall | null>(null)
  /** Password of the active private room (used to build invitations for it). */
  private activeRoomPassword = ''
  private started = false
  private callRingTimer: number | null = null
  private callEndTimer: number | null = null
  private handledCallInviteIds = new Set<string>()
  private processedCallSignalIds = new Set<string>()
  private nativeCallId: string | null = null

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
    platformModerationService.start()
    anonymousGovernanceService.start()
    this.feed.start()
    cartService.start()
    paymentTracker.start()
    listService.start()
    socialGraphService.start()
    storeService.start()
    socialService.start()
    socialInteractionService.start()
    messengerService.start()
    zapService.start()
    socialNotificationService.start()
    gamesService.start()
    orderService.start()
    arbitratorService.start()
    escrowService.start()
    disputeService.start()
    donationService.start()
    audioService.start()
    datingService.start()
    reportService.start()
    startNotificationWatchers()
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
    watch(
      this.call,
      (value) => {
        this.emit('call', value ? this.summarizeCall(value) : null)
        this.syncNativeCall(value)
      },
      { deep: true },
    )
    if (typeof window !== 'undefined') {
      window.__nostrHallNativeCallAction = (action, callId) => this.handleNativeCallAction(action, callId)
    }
    this.setupCallWatchers()
  }

  /** Keep the Android native incoming-call notification/ringtone in sync with the active call. */
  private syncNativeCall(call: ActiveCall | null): void {
    if (typeof window === 'undefined') return
    const bridge = window.NostrHallAndroid
    if (!bridge) return
    const incoming =
      call && call.direction === 'incoming' && call.phase === 'incoming' ? call : null
    if (incoming) {
      if (this.nativeCallId !== incoming.id) {
        this.nativeCallId = incoming.id
        try {
          bridge.showIncomingCall?.(incoming.id, incoming.peerName, incoming.media)
        } catch {
          /* native bridge unavailable */
        }
      }
      return
    }
    if (this.nativeCallId) {
      const cancelId = this.nativeCallId
      this.nativeCallId = null
      try {
        bridge.cancelIncomingCall?.(cancelId)
      } catch {
        /* native bridge unavailable */
      }
    }
  }

  /** Handle Android notification Accept/Decline actions (called by the native shell). */
  private handleNativeCallAction(action: 'accept' | 'decline', callId?: string): boolean {
    const current = this.call.value
    if (!current || current.direction !== 'incoming' || current.phase !== 'incoming') return false
    if (callId && callId !== current.id && callId !== current.roomId) return false
    if (action === 'accept') {
      void this.acceptIncomingCall().catch((err) => toast(describeError(err), 'error'))
      return true
    }
    if (action === 'decline') {
      void this.declineIncomingCall().catch((err) => toast(describeError(err), 'error'))
      return true
    }
    return false
  }

  async createRoom(options: CreateRoomOptions): Promise<HostRoom> {
    if (this.activeRoom.value) throw new Error('Leave the current Pub before opening another one')
    if (this.activeSession.value) throw new Error('Leave the current session before opening a Pub')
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
    if (!group) throw new Error('This Pub no longer has open offers')
    if (group.isMine) throw new Error('You cannot enter your own Pub')
    const now = Date.now()
    const open = group.offers.filter((offer) => offer.expiresAt === null || offer.expiresAt > now)
    if (!open.length) throw new Error('This Pub no longer has open offers')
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
    if (!store.isMine) throw new Error('Only the store owner can open its Public Pub')
    const payload = storeService.payloadFor(store) ?? loadStoreDraft(store.pubkey)?.payload ?? null
    const sellerName = (payload?.name ?? store.name).trim().slice(0, 32) || 'Seller'
    const title =
      (options.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `${sellerName} · Public Pub`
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
    if (!room) throw new Error('This seller has no live Public Pub right now')
    if (room.isMine) throw new Error('You cannot enter your own Public Pub')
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
    if (peer === hostPubkey) throw new Error('You cannot invite yourself to a Pub')
    if (this.activeSession.value) {
      throw new Error('Leave your current guest session before inviting someone to a Pub')
    }

    let invite: RoomInvite
    let reusedRoom = false
    if (this.activeRoom.value) {
      const room = this.activeRoom.value
      if (!room.state.isPrivate || !this.activeRoomPassword) {
        throw new Error('Your current Pub is public. Leave it to create a password-protected Private Pub.')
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
      const title = (options.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Private Pub'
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
      throw new Error('Pub offers are not live yet — ask the seller to keep the Pub open and try again')
    }
    if (group.isMine) throw new Error('You cannot enter your own invited Pub')
    const name =
      (options.name ?? '').trim().slice(0, 32) || loadStoredName(LS_KEYS.guestName, 'Guest') || 'Guest'
    return this.joinRoom(invite.roomKey, {
      name,
      password: invite.password,
      tracks: options.tracks ?? { mic: false, cam: false, screen: false },
    })
  }

  // -------------------------------------------------------------------------
  // Call mode (1:1 private WebRTC calls over Nostr)
  // -------------------------------------------------------------------------

  private summarizeCall(call: ActiveCall): CallSnapshot {
    return {
      id: call.id,
      roomId: call.roomId,
      roomKey: call.roomKey,
      peerPubkey: call.peerPubkey,
      peerNpub: call.peerNpub,
      peerName: call.peerName,
      direction: call.direction,
      phase: call.phase,
      media: call.media,
      title: call.title,
      hostName: call.hostName,
      createdAt: call.createdAt,
      connectedAt: call.connectedAt,
      error: call.error,
      invite: call.invite ? { ...call.invite } : null,
    }
  }

  /** Plain snapshot of the current/ended/incoming call, or null. */
  currentCallSnapshot(): CallSnapshot | null {
    return this.call.value ? this.summarizeCall(this.call.value) : null
  }

  private setupCallWatchers(): void {
    watch(
      () => messengerService.messages.value.length,
      () => this.scanIncomingCalls(),
      { immediate: true },
    )
    watch(
      () => messengerService.callSignals.value.length,
      () => this.processIncomingCallSignals(),
      { immediate: true },
    )
    watch(
      () => {
        const room = this.activeRoom.value
        return room
          ? {
              status: room.state.status,
              connectedPeers: room.state.peers.filter((p) => p.state === 'connected').length,
              peers: room.state.peers.length,
            }
          : null
      },
      (value) => this.syncOutgoingCall(value),
      { immediate: true },
    )
    watch(
      () => {
        const session = this.activeSession.value
        return session ? { status: session.state.status, error: session.state.error } : null
      },
      (value) => this.syncIncomingCall(value),
      { immediate: true },
    )
  }

  private callPeerDisplayName(pubkey: string, fallback = ''): string {
    return messengerService.contactFor(pubkey)?.name || fallback || messengerService.contactDisplayName(pubkey)
  }

  private clearCallRingTimer(): void {
    if (this.callRingTimer !== null) {
      window.clearTimeout(this.callRingTimer)
      this.callRingTimer = null
    }
  }

  private clearCallEndTimer(): void {
    if (this.callEndTimer !== null) {
      window.clearTimeout(this.callEndTimer)
      this.callEndTimer = null
    }
  }

  private clearCallTimers(): void {
    this.clearCallRingTimer()
    this.clearCallEndTimer()
  }

  private async sendCallSignalSafe(
    peerPubkey: string,
    callId: string,
    roomId: string,
    status: CallSignalStatus,
  ): Promise<void> {
    try {
      await messengerService.sendCallSignal(peerPubkey, {
        v: 1,
        type: 'call-signal',
        callId,
        roomId,
        status,
        createdAt: Date.now(),
      })
    } catch (err) {
      this.nostr.log('warn', 'call', `Could not send ${status} signal: ${describeError(err)}`)
    }
  }

  private armCallEndClear(ms = 4000): void {
    this.clearCallEndTimer()
    this.callEndTimer = window.setTimeout(() => {
      this.callEndTimer = null
      if (this.call.value?.phase === 'ended') this.call.value = null
    }, ms)
  }

  /** Show an ended call screen briefly with the reason (declined/busy/no answer). */
  private setCallEnded(message: string): void {
    const current = this.call.value
    if (!current) return
    if (current.phase === 'ended') return
    this.clearCallRingTimer()
    current.phase = 'ended'
    current.error = message
    this.nostr.log('info', 'call', `Call ended: ${message}`)
    this.armCallEndClear(4000)
  }

  private armCallRingTimer(): void {
    this.clearCallRingTimer()
    const call = this.call.value
    if (!call) return
    this.callRingTimer = window.setTimeout(() => {
      this.callRingTimer = null
      const current = this.call.value
      if (!current) return
      if (current.phase === 'incoming') {
        this.call.value = null
        toast(`Missed call from ${current.peerName}`, 'info')
        this.nostr.log('info', 'call', `Missed call from ${current.peerName}`)
      } else if (current.phase === 'outgoing') {
        this.setCallEnded('No answer')
        void this.sendCallSignalSafe(current.peerPubkey, current.roomId, current.roomId, 'cancelled')
        if (this.activeRoom.value) void this.closeRoom()
        this.nostr.log('info', 'call', `No answer from ${current.peerName}`)
      }
    }, TIMINGS.callRingTimeoutMs)
  }

  /**
   * Start a 1:1 call to a Nostr contact: generates a strong password, creates a
   * private WebRTC room (poolSize 1), sends a call-invite DM over NIP-04 and
   * shows the outgoing call screen. Online recipients get the incoming call
   * screen automatically.
   */
  async startCall(peerInput: string, options: StartCallOptions = {}): Promise<CallSnapshot> {
    const me = this.nostr.pubkey.value
    if (!me) throw new Error('No Nostr identity available')
    const peer = normalizePubkeyInput(peerInput)
    if (!peer) throw new Error('Enter a valid npub1… or hex public key to call')
    if (peer === me) throw new Error('You cannot call yourself')
    if (this.call.value && this.call.value.phase === 'ended') this.dismissCall()
    if (this.call.value) throw new Error('Finish the current call before starting another one')
    if (this.activeSession.value) throw new Error('Leave your current session before starting a call')
    if (this.activeRoom.value) throw new Error('Leave the current Pub before starting a call')

    const media: CallMedia = options.media === 'audio' ? 'audio' : 'video'
    const hostName =
      (options.hostName ?? '').replace(/\s+/g, ' ').trim().slice(0, 32) ||
      loadStoredName(LS_KEYS.hostName, 'Host') ||
      'Host'
    const title = (options.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Nostr call'
    const password = generateStrongPassword(24)
    const room = await this.createRoom({
      title,
      mode: 'duplex',
      caps: { audio: true, video: media === 'video', data: true },
      isPrivate: true,
      password,
      poolSize: 1,
      hostName,
    })
    const invite = buildRoomInvite({
      roomId: room.state.roomId,
      hostPubkey: me,
      hostName: room.state.hostName,
      title: room.state.title,
      password,
      purpose: 'call',
      media,
    })
    const active: ActiveCall = {
      id: room.state.roomId,
      roomId: room.state.roomId,
      roomKey: invite.roomKey,
      peerPubkey: peer,
      peerNpub: contactNpub(peer),
      peerName: this.callPeerDisplayName(peer),
      direction: 'outgoing',
      phase: 'outgoing',
      media,
      title: room.state.title,
      hostName: room.state.hostName,
      createdAt: invite.createdAt,
      connectedAt: null,
      error: null,
      invite: { ...invite },
    }
    // Register the call before publishing the invite so a very fast busy/decline
    // signal from the recipient is matched to this call instead of being dropped.
    this.call.value = active
    // Read back the reactive proxy Vue stores in the ref; use it for identity/mutations.
    const registered = this.call.value as ActiveCall
    this.armCallRingTimer()
    try {
      await messengerService.sendInvite(peer, invite)
    } catch (err) {
      if (this.call.value === registered) {
        this.clearCallTimers()
        this.call.value = null
      }
      await this.closeRoom().catch(() => undefined)
      throw err
    }
    if (this.call.value === registered && registered.phase !== 'ended') {
      this.nostr.log('info', 'call', `Calling ${registered.peerName} (${media}) · strong password sent via encrypted DM`)
      // Acquire local media in the background so ringing is not blocked by permission prompts.
      void room.setLocalTrack('mic', true)
      if (media === 'video') void room.setLocalTrack('cam', true)
    }
    return this.summarizeCall(registered)
  }

  private async acceptCallInvite(current: ActiveCall, options: AcceptCallOptions = {}): Promise<GuestSession> {
    if (!current.invite) throw new Error('Call invitation is missing')
    try {
      const session = await this.acceptRoomInvite(current.invite, {
        name: options.name,
        tracks: options.tracks ?? { mic: true, cam: current.media === 'video', screen: false },
      })
      this.nostr.log('info', 'call', `Accepted call from ${current.peerName}`)
      return session
    } catch (err) {
      if (this.call.value === current) this.call.value = null
      this.clearCallTimers()
      void this.sendCallSignalSafe(current.peerPubkey, current.roomId, current.roomId, 'declined')
      throw err
    }
  }

  /** Accept the current incoming call, join the hidden private room and show the call screen. */
  async acceptIncomingCall(options: AcceptCallOptions = {}): Promise<GuestSession> {
    const current = this.call.value
    if (!current || current.direction !== 'incoming' || current.phase !== 'incoming' || !current.invite) {
      throw new Error('There is no incoming call to accept')
    }
    this.clearCallRingTimer()
    current.phase = 'connecting'
    return this.acceptCallInvite(current, options)
  }

  /** Join a call directly from a call invitation card (e.g. ringing timed out or offline). */
  async joinCallFromInvite(inviteInput: RoomInvite, options: AcceptCallOptions = {}): Promise<GuestSession> {
    const invite = normalizeRoomInvite(inviteInput)
    if (invite.purpose !== 'call') throw new Error('This invitation is not a call invitation')
    if (this.call.value && this.call.value.phase === 'ended') this.dismissCall()
    if (this.call.value) throw new Error('Finish the current call before joining another one')
    if (this.activeSession.value) throw new Error('Leave your current session before joining a call')
    if (this.activeRoom.value) throw new Error('Leave the current Pub before joining a call')
    const host = invite.hostPubkey
    const active: ActiveCall = {
      id: invite.roomId,
      roomId: invite.roomId,
      roomKey: invite.roomKey,
      peerPubkey: host,
      peerNpub: contactNpub(host),
      peerName: this.callPeerDisplayName(host, invite.hostName),
      direction: 'incoming',
      phase: 'connecting',
      media: invite.media === 'audio' ? 'audio' : 'video',
      title: invite.title,
      hostName: invite.hostName,
      createdAt: invite.createdAt,
      connectedAt: null,
      error: null,
      invite,
    }
    this.call.value = active
    return this.acceptCallInvite(this.call.value as ActiveCall, options)
  }

  async declineIncomingCall(): Promise<void> {
    const current = this.call.value
    if (!current || current.direction !== 'incoming' || current.phase !== 'incoming') return
    this.clearCallTimers()
    this.call.value = null
    this.nostr.log('info', 'call', `Declined call from ${current.peerName}`)
    await this.sendCallSignalSafe(current.peerPubkey, current.roomId, current.roomId, 'declined')
  }

  /** Cancel an outgoing ring, or hang up a connecting/connected call. */
  async hangupCall(): Promise<void> {
    const current = this.call.value
    if (!current) return
    if (current.phase === 'incoming') {
      await this.declineIncomingCall()
      return
    }
    if (current.phase === 'ended') {
      this.dismissCall()
      return
    }
    this.clearCallTimers()
    this.call.value = null
    if (current.direction === 'outgoing') {
      const status: CallSignalStatus = current.phase === 'connected' ? 'ended' : 'cancelled'
      const signalPromise = this.sendCallSignalSafe(current.peerPubkey, current.roomId, current.roomId, status)
      if (this.activeRoom.value) await this.closeRoom()
      await signalPromise
      this.nostr.log('info', 'call', `Call with ${current.peerName} ended`)
    } else {
      const signalPromise = this.sendCallSignalSafe(current.peerPubkey, current.roomId, current.roomId, 'ended')
      if (this.activeSession.value) this.leaveSession()
      await signalPromise
      this.nostr.log('info', 'call', `Call with ${current.peerName} ended`)
    }
  }

  /** Close the ended-call screen. */
  dismissCall(): void {
    if (!this.call.value || this.call.value.phase !== 'ended') return
    this.clearCallTimers()
    this.call.value = null
  }

  private syncOutgoingCall(value: { status: string; connectedPeers: number; peers: number } | null): void {
    const current = this.call.value
    if (!current || current.direction !== 'outgoing' || current.phase === 'ended') return
    if (!value) {
      if (!this.activeRoom.value) {
        this.clearCallTimers()
        this.call.value = null
        toast('Call ended', 'info')
      }
      return
    }
    if (value.connectedPeers > 0) {
      if (current.phase !== 'connected') {
        this.clearCallRingTimer()
        current.phase = 'connected'
        current.connectedAt = Date.now()
        this.nostr.log('ok', 'call', `Call connected with ${current.peerName}`)
      }
    } else if (current.phase === 'connected' && value.peers === 0) {
      this.clearCallTimers()
      this.call.value = null
      if (this.activeRoom.value) void this.closeRoom()
      toast('Call ended', 'info')
      this.nostr.log('info', 'call', `Call with ${current.peerName} ended`)
    }
  }

  private syncIncomingCall(value: { status: string; error: string | null } | null): void {
    const current = this.call.value
    if (!current || current.direction !== 'incoming' || current.phase === 'incoming' || current.phase === 'ended') return
    if (!value) {
      this.clearCallTimers()
      this.call.value = null
      toast('Call ended', 'info')
      return
    }
    if (value.status === 'connected') {
      if (current.phase !== 'connected') {
        this.clearCallRingTimer()
        current.phase = 'connected'
        current.connectedAt = Date.now()
        this.nostr.log('ok', 'call', `Call connected with ${current.peerName}`)
      }
    } else if (value.status === 'failed') {
      const message = value.error || 'Call failed'
      this.leaveSession()
      this.setCallEnded(message)
    }
  }

  private endOutgoingFromSignal(message: string): void {
    const current = this.call.value
    if (!current || current.direction !== 'outgoing' || current.phase === 'ended') return
    this.setCallEnded(message)
    if (this.activeRoom.value) void this.closeRoom()
    toast(message, 'info')
  }

  private handleRemoteCallEnded(status: CallSignalStatus): void {
    const current = this.call.value
    if (!current || current.phase === 'ended') return
    this.clearCallTimers()
    if (current.direction === 'incoming' && current.phase === 'incoming') {
      this.call.value = null
      toast(status === 'cancelled' ? `${current.peerName} cancelled the call` : `Missed call from ${current.peerName}`, 'info')
      this.nostr.log('info', 'call', `Missed call from ${current.peerName}`)
      return
    }
    this.call.value = null
    if (current.direction === 'outgoing') {
      if (this.activeRoom.value) void this.closeRoom()
    } else if (this.activeSession.value) {
      this.leaveSession()
    }
    toast('Call ended', 'info')
    this.nostr.log('info', 'call', `Call with ${current.peerName} ended`)
  }

  private processIncomingCallSignals(): void {
    for (const record of messengerService.callSignals.value) {
      if (this.processedCallSignalIds.has(record.id)) continue
      this.processedCallSignalIds.add(record.id)
      if (record.fromMe) continue
      const current = this.call.value
      if (!current) continue
      if (record.peerPubkey !== current.peerPubkey) continue
      if (record.signal.roomId !== current.roomId && record.signal.callId !== current.roomId) continue
      const status = record.signal.status
      if (status === 'declined' || status === 'busy') {
        if (current.direction === 'outgoing' && current.phase !== 'ended') {
          this.endOutgoingFromSignal(status === 'busy' ? 'Contact is busy' : 'Call declined')
        }
        continue
      }
      if (status === 'cancelled' || status === 'ended') {
        this.handleRemoteCallEnded(status)
      }
    }
  }

  private scanIncomingCalls(): void {
    if (!this.started) return
    for (const message of messengerService.messages.value) {
      if (message.fromMe || message.kind !== 'invite' || !message.invite) continue
      if (message.invite.purpose !== 'call') continue
      if (this.handledCallInviteIds.has(message.id)) continue
      this.handledCallInviteIds.add(message.id)
      const invite = message.invite
      const callerName = this.callPeerDisplayName(invite.hostPubkey, invite.hostName || 'Contact')
      const created = invite.createdAt || message.ts
      if (Date.now() - created > TIMINGS.callRingTimeoutMs) {
        this.nostr.log('info', 'call', `Ignored stale call invitation from ${callerName}`)
        continue
      }
      const cancelled = messengerService.callSignals.value.some(
        (s) =>
          !s.fromMe &&
          s.peerPubkey === invite.hostPubkey &&
          s.signal.roomId === invite.roomId &&
          (s.signal.status === 'cancelled' || s.signal.status === 'ended'),
      )
      if (cancelled) continue
      if (this.call.value?.phase === 'ended') this.dismissCall()
      if (this.call.value || this.activeRoom.value || this.activeSession.value) {
        void this.sendCallSignalSafe(invite.hostPubkey, invite.roomId, invite.roomId, 'busy')
        toast(`Incoming call from ${callerName} — you are busy`, 'info')
        this.nostr.log('info', 'call', `Missed call from ${callerName} (busy)`)
        continue
      }
      const media: CallMedia = invite.media === 'audio' ? 'audio' : 'video'
      this.call.value = {
        id: invite.roomId,
        roomId: invite.roomId,
        roomKey: invite.roomKey,
        peerPubkey: invite.hostPubkey,
        peerNpub: contactNpub(invite.hostPubkey),
        peerName: callerName,
        direction: 'incoming',
        phase: 'incoming',
        media,
        title: invite.title,
        hostName: invite.hostName,
        createdAt: created,
        connectedAt: null,
        error: null,
        invite: { ...invite },
      }
      this.armCallRingTimer()
      this.nostr.log('info', 'call', `Incoming ${media} call from ${callerName} — call screen opened`)
      break
    }
  }
}

export const app = new AppController()
