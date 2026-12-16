/**
 * HostRoom — a client that creates offers and therefore acts as a server.
 *
 * - Maintains a pool of single-use, parameterized-replaceable offer events
 *   (kind 30069, d = offerId), each backed by its own RTCPeerConnection.
 * - Republishes every open offer with a fresh NIP-40 expiration ("renewal").
 * - Consumes answers (kind 1069), deletes the consumed offer, establishes the
 *   peer connection and immediately issues a replacement offer.
 * - Renegotiates each peer connection through ephemeral kind-20069 signal events
 *   whenever outbound tracks change (host media toggles, new relayed tracks).
 * - In `duplex` and `relay` modes, forwards media received from one guest to
 *   every other guest (redistribution), and forwards chat messages.
 */
import { reactive } from 'vue'
import { nip19, type Event } from 'nostr-tools'
import { Emitter } from './emitter'
import type { NostrService } from './nostr'
import {
  KINDS,
  PasswordRequiredError,
  answerFilter,
  answerOfferIdFromTags,
  buildOfferTemplate,
  buildSignalTemplate,
  normalizeHashtag,
  nowSec,
  offerAddress,
  parseAnswerEvent,
  parseSignalEvent,
  randomId,
  signalFilter,
  type AnswerPayload,
  type AnswerRejectedPayload,
  type OfferPayload,
  type RenegOfferPayload,
  type SignalPayload,
  type TrackInfo,
} from './protocol'
import { LIMITS, TIMINGS } from './timings'
import { locationShareText, normalizeLocationShareData, type LocationShareData } from './geo'
import {
  SLOT_LABELS,
  emptyLocalTracks,
  type Caps,
  type ChatMessage,
  type CreateRoomOptions,
  type FsNode,
  type HostTransferInfo,
  type LocalTracksState,
  type MediaTile,
  type PeerSummary,
  type RoomMode,
  type SlotName,
} from './types'
import {
  FILE_BUFFER_HIGH,
  FILE_CHUNK_SIZE,
  encodeFileChunk,
  formatBytes,
} from './files'
import { effectiveSharedNodes, localFs } from './localFs'
import { describeError, toast } from './ui'
import { acquireTrack, completeIce, makePeerConnection, stopTrack } from './webrtc'

export interface HostRoomState {
  status: 'starting' | 'live' | 'closed' | 'error'
  roomId: string
  title: string
  mode: RoomMode
  caps: Caps
  isPrivate: boolean
  hashtag: string
  hostName: string
  poolSize: number
  openOffers: number
  publishingOffers: number
  lastRenewAt: number | null
  nextRenewAt: number | null
  earliestExpiry: number | null
  localTracks: LocalTracksState
  localTiles: MediaTile[]
  tiles: MediaTile[]
  messages: ChatMessage[]
  peers: PeerSummary[]
  /** In-flight host -> guest file transfers. */
  transfers: HostTransferInfo[]
  error: string | null
}

interface GuestSlot {
  slot: SlotName
  transceiver: RTCRtpTransceiver
}

interface PoolSlot {
  offerId: string
  pc: RTCPeerConnection
  dc: RTCDataChannel
  guestSlots: GuestSlot[]
  guestSlotNames: SlotName[]
  payload: OfferPayload | null
  status: 'publishing' | 'open' | 'consuming' | 'consumed' | 'closed'
  eventIds: string[]
  lastCreatedAt: number
  expiresAt: number | null
  renewing: boolean
}

interface LocalTrack {
  track: MediaStreamTrack
  stream: MediaStream
}

interface OutboundEntry {
  key: string
  sender: RTCRtpSender
  transceiver: RTCRtpTransceiver
  track: MediaStreamTrack
  cloned: boolean
}

interface InboundEntry {
  slot: SlotName
  track: MediaStreamTrack
  stream: MediaStream
}

interface PendingReneg {
  renegId: string
  finished: boolean
  timers: number[]
  hardTimer: number | null
  resolve: (sdp: RTCSessionDescriptionInit) => void
  reject: (err: Error) => void
}

interface OutgoingFileTransfer {
  transferId: number
  fileId: string
  name: string
  size: number
  sent: number
  cancelled: boolean
  /** True when the host aborted (file hidden/deleted/replaced) so the guest is notified. */
  hostCancelled: boolean
  done: Promise<void> | null
  lastProgressAt: number
}

interface HostPeer {
  sessionId: string
  pubkey: string
  npub: string
  name: string
  pc: RTCPeerConnection
  dc: RTCDataChannel | null
  dcQueue: Record<string, unknown>[]
  guestSlots: GuestSlot[]
  joinedAt: number
  state: 'connecting' | 'connected'
  closed: boolean
  outbound: Map<string, OutboundEntry>
  /** Slots currently being sent, as announced by the guest over the data channel. */
  activeSlots: Set<SlotName>
  inbound: Map<SlotName, InboundEntry>
  reneg: { running: boolean; needsSync: boolean; inFlight: PendingReneg | null }
  disconnectTimer: number | null
  fileTransfer: OutgoingFileTransfer | null
}

interface DesiredOutbound {
  key: string
  track: MediaStreamTrack
  cloned: boolean
  label: string
  owner: string
  slot: SlotName
  source: 'local' | 'relay'
}

interface RelaySource {
  key: string
  ownerSessionId: string
  slot: SlotName
  track: MediaStreamTrack
  ownerName: string
}

export interface HostRoomEvents extends Record<string, (...args: any[]) => void> {
  peer: (peer: PeerSummary) => void
  chat: (message: ChatMessage) => void
  track: (tiles: MediaTile[]) => void
  files: (nodes: FsNode[]) => void
  offers: () => void
  renew: () => void
  closed: () => void
  error: (message: string) => void
}

export class HostRoom extends Emitter<HostRoomEvents> {
  readonly state: HostRoomState

  private readonly nostr: NostrService
  private readonly password: string
  private readonly hashtag: string
  private readonly roomId: string
  private readonly poolSize: number
  private readonly storeId: string | undefined

  private pool = new Map<string, PoolSlot>()
  private peers = new Map<string, HostPeer>()
  private localTracks: Partial<Record<SlotName, LocalTrack>> = {}
  private relayTracks = new Map<string, RelaySource>()
  private unsubs: (() => void)[] = []
  private renewTimer: number | null = null
  private retryTimer: number | null = null
  private slotSeq = 0
  private lastSlotEventSec = 0
  private lastRejectSignalSec = 0
  private closed = false
  private warnedNoRelays = false

  constructor(nostr: NostrService, options: CreateRoomOptions) {
    super()
    this.nostr = nostr
    const password = options.password ?? ''
    if (options.isPrivate && !password) throw new Error('A password is required for private rooms')
    const poolSize = Math.min(
      LIMITS.maxPoolSize,
      Math.max(1, Math.floor(Number(options.poolSize) || LIMITS.defaultPoolSize)),
    )
    const title = (options.title || '').trim().slice(0, 80) || 'Untitled room'
    const hostName = (options.hostName || '').trim().slice(0, LIMITS.maxNameLength) || 'Host'
    const caps: Caps = {
      audio: !!options.caps?.audio,
      video: !!options.caps?.video,
      data: options.caps?.data !== false,
    }
    if (!caps.audio && !caps.video && !caps.data) {
      throw new Error('Enable at least one capability — video, audio or data (chat + files)')
    }
    this.password = password
    this.hashtag = normalizeHashtag(nostr.hashtag.value)
    this.roomId = randomId(8)
    this.poolSize = poolSize
    let storeId: string | undefined
    if (typeof options.storeId === 'string' && /^[A-Za-z0-9_-]{3,64}$/.test(options.storeId)) {
      storeId = options.storeId
    }
    this.storeId = storeId

    this.state = reactive<HostRoomState>({
      status: 'starting',
      roomId: this.roomId,
      title,
      mode: options.mode,
      caps,
      isPrivate: !!options.isPrivate,
      hashtag: this.hashtag,
      hostName,
      poolSize,
      openOffers: 0,
      publishingOffers: 0,
      lastRenewAt: null,
      nextRenewAt: null,
      earliestExpiry: null,
      localTracks: emptyLocalTracks(),
      localTiles: [],
      tiles: [],
      messages: [],
      peers: [],
      transfers: [],
      error: null,
    })
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  async start(): Promise<void> {
    if (this.closed || this.state.status !== 'starting') return
    const me = this.nostr.pubkey.value
    this.unsubs.push(
      this.nostr.subscribe([answerFilter(this.hashtag, me), signalFilter(this.hashtag, me)], {
        onevent: (event) => this.onEvent(event),
        onclose: (reasons) => {
          if (!this.closed && reasons.length) {
            this.nostr.log('warn', 'room', `Room subscription closed on ${reasons.length} relay(s)`)
          }
        },
      }),
    )
    this.state.nextRenewAt = Date.now() + TIMINGS.renewMs
    await this.ensurePool()
    if (this.closed) return
    this.renewTimer = window.setInterval(() => {
      void this.renewNow()
    }, TIMINGS.renewMs)
    this.state.status = 'live'
    this.nostr.log(
      'ok',
      'room',
      `Room "${this.state.title}" live · mode ${this.state.mode} · ${this.poolSize} slot(s) · #${this.hashtag}`,
    )
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.renewTimer !== null) {
      window.clearInterval(this.renewTimer)
      this.renewTimer = null
    }
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer)
      this.retryTimer = null
    }

    const ids: string[] = []
    const addresses: string[] = []
    for (const slot of this.pool.values()) {
      if (slot.status === 'open' || slot.status === 'consuming') {
        ids.push(...slot.eventIds)
        addresses.push(offerAddress(this.nostr.pubkey.value, slot.offerId))
      }
      slot.status = 'closed'
      try {
        slot.pc.close()
      } catch {
        /* ignore */
      }
    }
    this.pool.clear()

    for (const peer of this.peers.values()) {
      peer.closed = true
      if (peer.fileTransfer) {
        peer.fileTransfer.cancelled = true
        peer.fileTransfer = null
      }
      if (peer.disconnectTimer !== null) window.clearTimeout(peer.disconnectTimer)
      if (peer.reneg.inFlight) this.failPending(peer.reneg.inFlight, new Error('Room closed'))
      try {
        peer.dc?.close()
      } catch {
        /* ignore */
      }
      try {
        peer.pc.close()
      } catch {
        /* ignore */
      }
    }
    this.peers.clear()
    this.relayTracks.clear()

    for (const slot of Object.keys(this.localTracks) as SlotName[]) {
      const lt = this.localTracks[slot]
      if (lt) stopTrack(lt.track)
      delete this.localTracks[slot]
      const st = this.state.localTracks[slot]
      st.active = false
      st.pending = false
    }

    for (const unsub of this.unsubs) unsub()
    this.unsubs = []

    this.state.status = 'closed'
    this.state.localTiles = []
    this.state.tiles = []
    this.state.peers = []
    this.state.transfers = []
    this.updatePoolState()
    this.state.nextRenewAt = null
    this.emit('closed')

    if (ids.length || addresses.length) {
      try {
        await this.nostr.deletePosts(
          {
            eventIds: ids,
            addresses,
            kinds: [KINDS.OFFER],
            hashtag: this.hashtag,
            reason: 'Room closed',
          },
          `close room ${this.roomId}`,
        )
      } catch (err) {
        this.nostr.log('warn', 'room', `Could not publish room deletion: ${describeError(err)}`)
      }
    }
  }

  // -------------------------------------------------------------------------
  // Offer pool
  // -------------------------------------------------------------------------

  private async ensurePool(): Promise<void> {
    if (this.closed) return
    let active = 0
    for (const slot of this.pool.values()) {
      if (slot.status === 'open' || slot.status === 'publishing' || slot.status === 'consuming') active++
    }
    const need = Math.max(0, this.poolSize - active)
    const tasks: Promise<void>[] = []
    for (let i = 0; i < need; i++) tasks.push(this.createPoolOffer())
    this.updatePoolState()
    await Promise.allSettled(tasks)
  }

  private async createPoolOffer(): Promise<void> {
    if (this.closed) return
    const seq = ++this.slotSeq
    const offerId = `${this.roomId}-s${seq}`
    const guestSlotNames: SlotName[] =
      this.state.mode === 'broadcast'
        ? []
        : [
            ...(this.state.caps.audio ? (['mic'] as SlotName[]) : []),
            ...(this.state.caps.video ? (['cam', 'screen'] as SlotName[]) : []),
          ]

    const slot: PoolSlot = {
      offerId,
      pc: null as unknown as RTCPeerConnection,
      dc: null as unknown as RTCDataChannel,
      guestSlots: [],
      guestSlotNames,
      payload: null,
      status: 'publishing',
      eventIds: [],
      lastCreatedAt: 0,
      expiresAt: null,
      renewing: false,
    }
    this.pool.set(offerId, slot)
    this.updatePoolState()

    try {
      const pc = makePeerConnection(this.nostr.iceServers.value)
      slot.pc = pc
      const guestSlots: GuestSlot[] = []
      for (const name of guestSlotNames) {
        const kind = name === 'mic' ? 'audio' : 'video'
        const transceiver = pc.addTransceiver(kind, { direction: 'recvonly' })
        guestSlots.push({ slot: name, transceiver })
      }
      slot.guestSlots = guestSlots
      const dc = pc.createDataChannel('chat', { ordered: true })
      slot.dc = dc

      await pc.setLocalDescription(await pc.createOffer())
      await completeIce(pc, TIMINGS.iceGatherMs)
      if (this.closed || slot.status !== 'publishing' || this.pool.get(offerId) !== slot) return
      const local = pc.localDescription
      if (!local?.sdp) throw new Error('Could not create local SDP offer')

      const createdAt = Math.max(nowSec(), this.lastSlotEventSec + 1)
      this.lastSlotEventSec = createdAt
      const expirationSec = nowSec() + TIMINGS.offerTtlSec
      const payload: OfferPayload = {
        v: 1,
        type: 'offer',
        offerId,
        roomId: this.roomId,
        title: this.state.title,
        mode: this.state.mode,
        hashtag: this.hashtag,
        hostName: this.state.hostName,
        caps: { ...this.state.caps },
        ...(this.storeId ? { storeId: this.storeId } : {}),
        guestSlots: [...guestSlotNames],
        sdp: { type: 'offer', sdp: local.sdp },
        createdAt: Date.now(),
      }
      const template = await buildOfferTemplate(payload, {
        isPrivate: this.state.isPrivate,
        password: this.password,
        expirationSec,
        createdAt,
      })
      const event = this.nostr.sign(template)
      slot.payload = payload
      slot.eventIds.push(event.id)
      slot.lastCreatedAt = createdAt
      slot.expiresAt = expirationSec * 1000
      if (this.closed || slot.status !== 'publishing' || this.pool.get(offerId) !== slot) {
        this.updatePoolState()
        return
      }

      const { ok } = await this.nostr.publishSigned(event, `offer ${offerId}`)
      const statusAfter: string = slot.status
      if (this.closed || statusAfter !== 'publishing' || this.pool.get(offerId) !== slot) {
        // Room closed or slot consumed while publishing: remove the event again.
        if (this.closed || statusAfter === 'consumed' || statusAfter === 'closed') {
          void this.nostr.deleteOfferSlot(offerId, [event.id], this.hashtag, 'Offer no longer available')
        }
        return
      }
      if (ok === 0 && !this.warnedNoRelays) {
        this.warnedNoRelays = true
        this.nostr.log('warn', 'room', `Offer ${offerId} reached 0 relays; renewal will retry`)
        toast('No relay accepted your offer — check Settings → Relays', 'warning')
      }
      slot.status = 'open'
      this.updatePoolState()
      this.emit('offers')
    } catch (err) {
      this.nostr.log('error', 'room', `Could not publish offer ${offerId}: ${describeError(err)}`)
      if (slot.pc) {
        try {
          slot.pc.close()
        } catch {
          /* ignore */
        }
      }
      if (this.pool.get(offerId) === slot) this.pool.delete(offerId)
      this.updatePoolState()
      this.schedulePoolRetry()
    }
  }

  private schedulePoolRetry(): void {
    if (this.closed || this.retryTimer !== null) return
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null
      if (!this.closed) void this.ensurePool()
    }, 2500)
  }

  private updatePoolState(): void {
    let open = 0
    let publishing = 0
    let earliest: number | null = null
    for (const slot of this.pool.values()) {
      if (slot.status === 'open') {
        open++
        if (slot.expiresAt !== null && (earliest === null || slot.expiresAt < earliest)) earliest = slot.expiresAt
      } else if (slot.status === 'publishing') {
        publishing++
      }
    }
    this.state.openOffers = open
    this.state.publishingOffers = publishing
    this.state.earliestExpiry = earliest
  }

  /** Renew all open offers immediately (also called periodically). */
  async renewNow(): Promise<void> {
    if (this.closed) return
    const now = Date.now()
    this.state.lastRenewAt = now
    this.state.nextRenewAt = now + TIMINGS.renewMs
    const slots = [...this.pool.values()].filter((s) => s.status === 'open')
    await Promise.allSettled(slots.map((slot) => this.renewSlot(slot)))
    if (this.closed) return
    this.updatePoolState()
    this.emit('offers')
    this.emit('renew')
  }

  private async renewSlot(slot: PoolSlot): Promise<void> {
    if (slot.renewing || slot.status !== 'open' || !slot.payload) return
    slot.renewing = true
    try {
      const createdAt = Math.max(nowSec(), slot.lastCreatedAt + 1)
      const expirationSec = Math.max(nowSec(), createdAt) + TIMINGS.offerTtlSec
      const template = await buildOfferTemplate(slot.payload, {
        isPrivate: this.state.isPrivate,
        password: this.password,
        expirationSec,
        createdAt,
      })
      if (this.closed || slot.status !== 'open' || this.pool.get(slot.offerId) !== slot) return
      const event = this.nostr.sign(template)
      slot.eventIds.push(event.id)
      if (slot.eventIds.length > LIMITS.maxEventIdsPerSlot) {
        slot.eventIds.splice(0, slot.eventIds.length - LIMITS.maxEventIdsPerSlot)
      }
      slot.lastCreatedAt = createdAt
      slot.expiresAt = expirationSec * 1000
      await this.nostr.publishSigned(event, `renew offer ${slot.offerId}`)
      if (this.closed || slot.status !== 'open' || this.pool.get(slot.offerId) !== slot) {
        void this.nostr.deleteOfferSlot(slot.offerId, [event.id], this.hashtag, 'Offer no longer available')
      }
    } catch (err) {
      this.nostr.log('error', 'room', `Renewal failed for ${slot.offerId}: ${describeError(err)}`)
    } finally {
      slot.renewing = false
      this.updatePoolState()
    }
  }

  // -------------------------------------------------------------------------
  // Incoming events
  // -------------------------------------------------------------------------

  private onEvent(event: Event): void {
    if (this.closed) return
    if (event.pubkey === this.nostr.pubkey.value) return
    if (event.kind === KINDS.ANSWER) {
      void this.handleAnswer(event)
    } else if (event.kind === KINDS.SIGNAL) {
      void this.handleSignal(event)
    }
  }

  private async handleAnswer(event: Event): Promise<void> {
    if (this.closed) return
    const offerId = answerOfferIdFromTags(event)
    if (!offerId) return

    // Claim a free slot synchronously so two near-simultaneous answers cannot
    // both consume the same single-use offer.
    const current = this.pool.get(offerId)
    const claimedSlot = current && current.status === 'open' ? current : null
    if (claimedSlot) {
      claimedSlot.status = 'consuming'
      this.updatePoolState()
    }
    const releaseClaim = (): void => {
      if (claimedSlot && claimedSlot.status === 'consuming' && this.pool.get(offerId) === claimedSlot) {
        claimedSlot.status = 'open'
        this.updatePoolState()
      }
    }

    let parsed: { payload: AnswerPayload; isPrivate: boolean }
    try {
      parsed = await parseAnswerEvent(event, { password: this.password, fromPubkey: this.nostr.pubkey.value })
    } catch (err) {
      const msg = err instanceof PasswordRequiredError ? 'Password required' : describeError(err)
      this.nostr.log('warn', 'room', `Ignored invalid answer for ${offerId}: ${msg}`)
      releaseClaim()
      return
    }
    if (this.closed) return

    const matchesRoom = parsed.payload.offerId === offerId && parsed.payload.roomId === this.roomId
    const slot = this.pool.get(offerId)
    const consumed: PoolSlot | null =
      matchesRoom && claimedSlot && slot === claimedSlot && slot.status === 'consuming' ? slot : null
    if (!consumed) {
      releaseClaim()
      if (matchesRoom) {
        // A valid answer for this room, but its single-use slot is no longer
        // open (usually another guest consumed it first). Tell the guest so it
        // can retry with another open slot of the same room.
        const reason: 'taken' | 'unavailable' = slot ? 'taken' : 'unavailable'
        this.nostr.log(
          'info',
          'room',
          `Offer ${offerId} is no longer open; rejecting answer from ${event.pubkey.slice(0, 8)}… (${reason})`,
        )
        void this.rejectAnswer(event.pubkey, offerId, reason)
      } else {
        this.nostr.log('warn', 'room', `Ignored mismatched answer for ${offerId}`)
      }
      return
    }

    // Consume the single-use offer slot.
    consumed.status = 'consumed'
    this.pool.delete(offerId)
    this.updatePoolState()
    void this.nostr.deleteOfferSlot(offerId, consumed.eventIds, this.hashtag, 'Offer consumed').catch(() => undefined)

    // If another guest answered the same slot a moment later, the host rejects
    // that answer with an ephemeral answer-rejected signal. Give that guest a
    // brief moment to receive the rejection and close its peer connection
    // before we start ICE/DTLS with the winner: overlapping ICE agents that
    // both answer the same offer can otherwise collide on the same remote
    // credentials and stall the DTLS handshake.
    await new Promise((resolve) => window.setTimeout(resolve, TIMINGS.collisionGraceMs))
    if (this.closed) return
    try {
      await this.attachPeerFromSlot(consumed, event, parsed.payload)
    } catch (err) {
      this.nostr.log('error', 'room', `Could not establish peer from ${offerId}: ${describeError(err)}`)
      try {
        consumed.pc.close()
      } catch {
        /* ignore */
      }
    }
    if (!this.closed) void this.ensurePool()
  }

  /** Notify a guest via an ephemeral p-tagged signal that its chosen slot is gone. */
  private async rejectAnswer(guestPubkey: string, offerId: string, reason: 'taken' | 'unavailable'): Promise<void> {
    if (this.closed) return
    const payload: AnswerRejectedPayload = { v: 1, type: 'answer-rejected', offerId, reason }
    const send = async (): Promise<void> => {
      if (this.closed) return
      try {
        // Fresh created_at guarantees a fresh event id (relays dedupe ephemeral events by id).
        const createdAt = Math.max(nowSec(), this.lastRejectSignalSec + 1)
        this.lastRejectSignalSec = createdAt
        const template = await buildSignalTemplate(payload, {
          isPrivate: this.state.isPrivate,
          password: this.password,
          recipient: guestPubkey,
          hashtag: this.hashtag,
          createdAt,
        })
        if (this.closed) return
        const event = this.nostr.sign(template)
        await this.nostr.publishSigned(event, `answer-rejected→${guestPubkey.slice(0, 8)}`)
      } catch (err) {
        this.nostr.log('warn', 'room', `Could not notify guest about a rejected answer: ${describeError(err)}`)
      }
    }
    await send()
    // Ephemeral signals are best-effort: repeat once shortly after so a guest whose
    // signal subscription was still settling cannot get stuck waiting for the host.
    window.setTimeout(() => {
      if (!this.closed) void send()
    }, 350)
  }

  private async attachPeerFromSlot(slot: PoolSlot, answerEvent: Event, payload: AnswerPayload): Promise<void> {
    const pc = slot.pc
    const dc = slot.dc
    const sessionId = randomId(6)
    const peer: HostPeer = {
      sessionId,
      pubkey: answerEvent.pubkey,
      npub: nip19.npubEncode(answerEvent.pubkey),
      name: payload.name,
      pc,
      dc,
      dcQueue: [],
      guestSlots: slot.guestSlots,
      joinedAt: Date.now(),
      state: 'connecting',
      closed: false,
      outbound: new Map(),
      activeSlots: new Set(),
      inbound: new Map(),
      reneg: { running: false, needsSync: false, inFlight: null },
      disconnectTimer: null,
      fileTransfer: null,
    }
    this.peers.set(sessionId, peer)

    pc.ontrack = (ev) => this.onHostTrack(peer, ev)
    pc.onconnectionstatechange = () => this.onHostConnectionState(peer)
    try {
      dc.binaryType = 'arraybuffer'
    } catch {
      /* ignore */
    }
    dc.onopen = () => {
      if (peer.closed) return
      this.flushDcQueue(peer)
      this.sendFilesToPeer(peer)
    }
    dc.onmessage = (ev) => this.onDcMessage(peer, ev.data)
    dc.onclose = () => {
      /* handled through connection state */
    }

    try {
      await pc.setRemoteDescription(payload.sdp)
    } catch (err) {
      this.peers.delete(sessionId)
      peer.closed = true
      try {
        pc.close()
      } catch {
        /* ignore */
      }
      throw err
    }

    this.nostr.log('info', 'peer', `${peer.name} answered offer ${slot.offerId} (session ${sessionId})`)
    this.addSystemMessage(`${peer.name} joined the room`)
    this.refreshTiles()
    this.refreshPeers()
    this.emit('peer', this.summarizePeer(peer))
    this.emitTiles()
    this.scheduleSync(peer)
  }

  private async handleSignal(event: Event): Promise<void> {
    if (this.closed) return
    if (nowSec() - event.created_at > 180) return
    let payload: SignalPayload
    try {
      payload = await parseSignalEvent(event, { password: this.password, isPrivate: this.state.isPrivate })
    } catch (err) {
      this.nostr.log('warn', 'signal', `Ignored invalid signal: ${describeError(err)}`)
      return
    }
    if (payload.type !== 'reneg-answer') return
    const peer = this.peers.get(payload.sessionId)
    if (!peer || peer.closed || peer.pubkey !== event.pubkey) return
    const pending = peer.reneg.inFlight
    if (!pending || pending.finished || pending.renegId !== payload.renegId) return
    this.nostr.log('info', 'signal', `Renegotiation answer from ${peer.name}`)
    this.finishPending(pending)
    pending.resolve(payload.sdp)
  }

  // -------------------------------------------------------------------------
  // Peer connection handling
  // -------------------------------------------------------------------------

  private onHostConnectionState(peer: HostPeer): void {
    if (peer.closed || this.closed) return
    const state = peer.pc.connectionState
    if (state === 'connected') {
      if (peer.disconnectTimer !== null) {
        window.clearTimeout(peer.disconnectTimer)
        peer.disconnectTimer = null
      }
      if (peer.state !== 'connected') {
        peer.state = 'connected'
        this.nostr.log('ok', 'peer', `${peer.name} connected (session ${peer.sessionId})`)
        this.refreshPeers()
        this.emit('peer', this.summarizePeer(peer))
      }
    } else if (state === 'disconnected') {
      if (peer.disconnectTimer === null) {
        peer.disconnectTimer = window.setTimeout(() => {
          peer.disconnectTimer = null
          if (!peer.closed && peer.pc.connectionState !== 'connected') {
            this.dropPeer(peer, 'Connection lost')
          }
        }, TIMINGS.disconnectGraceMs)
      }
    } else if (state === 'failed') {
      this.dropPeer(peer, 'Connection failed')
    }
  }

  private onHostTrack(peer: HostPeer, ev: RTCTrackEvent): void {
    if (peer.closed) return
    const guestSlot = peer.guestSlots.find((g) => g.transceiver === ev.transceiver)
    if (!guestSlot) return
    const slot = guestSlot.slot
    const track = ev.track
    const existing = peer.inbound.get(slot)
    if (existing && existing.track === track) return
    if (existing) this.unregisterRelay(peer, slot)

    // A receiver track exists for every guest-send slot, even slots the guest
    // never uses, so the guest announces its active slots over the data channel
    // ("slots" message). Only announced slots become tiles / relay sources.
    const entry: InboundEntry = { slot, track, stream: new MediaStream([track]) }
    peer.inbound.set(slot, entry)
    this.nostr.log('info', 'peer', `Incoming ${track.kind} slot from ${peer.name} (${slot})`)

    const refresh = () => {
      if (!peer.closed) {
        this.refreshTiles()
        this.emitTiles()
        this.refreshPeers()
      }
    }
    track.addEventListener('mute', refresh)
    track.addEventListener('unmute', refresh)
    track.addEventListener('ended', () => {
      if (peer.inbound.get(slot) === entry) {
        peer.inbound.delete(slot)
        peer.activeSlots.delete(slot)
        this.unregisterRelay(peer, slot)
        refresh()
      }
    })

    if (peer.activeSlots.has(slot) && this.state.mode !== 'broadcast') {
      this.registerRelay(peer, slot, track)
    }
    refresh()
  }

  /** Handle the guest's `slots` control message: which media slots it is sending. */
  private onSlotsAnnouncement(peer: HostPeer, rawSlots: unknown): void {
    const rec = rawSlots && typeof rawSlots === 'object' ? (rawSlots as Record<string, unknown>) : {}
    const next = new Set<SlotName>()
    for (const gs of peer.guestSlots) {
      if (rec[gs.slot] === true) next.add(gs.slot)
    }
    peer.activeSlots = next
    if (this.state.mode !== 'broadcast') {
      for (const slot of ['mic', 'cam', 'screen'] as SlotName[]) {
        const inbound = peer.inbound.get(slot)
        if (next.has(slot) && inbound) this.registerRelay(peer, slot, inbound.track)
        else this.unregisterRelay(peer, slot)
      }
    }
    this.refreshTiles()
    this.refreshPeers()
    this.emitTiles()
  }

  private registerRelay(peer: HostPeer, slot: SlotName, track: MediaStreamTrack): void {
    const key = `${peer.sessionId}:${slot}`
    const existing = this.relayTracks.get(key)
    if (existing && existing.track === track) return
    this.relayTracks.set(key, {
      key,
      ownerSessionId: peer.sessionId,
      slot,
      track,
      ownerName: peer.name,
    })
    for (const other of this.peers.values()) {
      if (other !== peer && !other.closed) this.scheduleSync(other)
    }
  }

  private unregisterRelay(peer: HostPeer, slot: SlotName): void {
    const key = `${peer.sessionId}:${slot}`
    if (!this.relayTracks.delete(key)) return
    for (const other of this.peers.values()) {
      if (other !== peer && !other.closed) this.scheduleSync(other)
    }
  }

  private desiredOutbound(peer: HostPeer): Map<string, DesiredOutbound> {
    const desired = new Map<string, DesiredOutbound>()
    for (const slot of ['mic', 'cam', 'screen'] as SlotName[]) {
      const lt = this.localTracks[slot]
      if (!lt) continue
      if (slot === 'mic' && !this.state.caps.audio) continue
      if (slot !== 'mic' && !this.state.caps.video) continue
      const key = `local:${slot}`
      desired.set(key, {
        key,
        track: lt.track,
        cloned: false,
        label: `${this.state.hostName} · ${SLOT_LABELS[slot]}`,
        owner: this.state.hostName,
        slot,
        source: 'local',
      })
    }
    if (this.state.mode !== 'broadcast') {
      for (const [key, rel] of this.relayTracks) {
        if (rel.ownerSessionId === peer.sessionId) continue
        desired.set(key, {
          key,
          track: rel.track,
          cloned: true,
          label: `${rel.ownerName} · ${SLOT_LABELS[rel.slot]}`,
          owner: rel.ownerName,
          slot: rel.slot,
          source: 'relay',
        })
      }
    }
    return desired
  }

  private scheduleSync(peer: HostPeer): void {
    if (this.closed || peer.closed) return
    peer.reneg.needsSync = true
    if (peer.reneg.running) return
    peer.reneg.running = true
    void this.runSync(peer)
  }

  private async runSync(peer: HostPeer): Promise<void> {
    try {
      while (!this.closed && !peer.closed && peer.reneg.needsSync) {
        peer.reneg.needsSync = false
        const desired = this.desiredOutbound(peer)

        // Removals: stop sending media that is no longer available.
        for (const [key, entry] of [...peer.outbound]) {
          if (desired.has(key)) continue
          try {
            await entry.sender.replaceTrack(null)
          } catch {
            /* sender may be closed */
          }
          if (entry.cloned) stopTrack(entry.track)
          peer.outbound.delete(key)
          this.sendDC(peer, { v: 1, type: 'track-removed', key })
        }
        if (peer.closed || this.closed) break

        // Additions: attach new tracks and renegotiate in one offer.
        const additions: { entry: OutboundEntry; info: DesiredOutbound }[] = []
        for (const [key, info] of desired) {
          if (peer.outbound.has(key)) continue
          let sendTrack: MediaStreamTrack
          try {
            sendTrack = info.cloned ? info.track.clone() : info.track
          } catch {
            continue
          }
          // Use addTransceiver (not addTrack): addTrack may reuse an existing
          // recvonly guest-send transceiver instead of adding a new m-line, which
          // would collide with the guest's own send slot. New transceivers are
          // always appended and get fresh mids.
          let transceiver: RTCRtpTransceiver
          try {
            transceiver = peer.pc.addTransceiver(sendTrack, {
              direction: 'sendonly',
              streams: [new MediaStream([sendTrack])],
            })
          } catch {
            if (info.cloned) stopTrack(sendTrack)
            continue
          }
          const entry: OutboundEntry = {
            key,
            sender: transceiver.sender,
            transceiver,
            track: sendTrack,
            cloned: info.cloned,
          }
          peer.outbound.set(key, entry)
          additions.push({ entry, info })
        }
        if (additions.length) {
          await this.negotiateOutbound(peer, additions)
        }
      }
    } catch (err) {
      if (!this.closed && !peer.closed) {
        this.nostr.log('error', 'peer', `Media negotiation with ${peer.name} failed: ${describeError(err)}`)
        this.dropPeer(peer, 'Renegotiation failed')
      }
    } finally {
      peer.reneg.running = false
      if (!this.closed && !peer.closed && peer.reneg.needsSync) this.scheduleSync(peer)
    }
  }

  private async negotiateOutbound(
    peer: HostPeer,
    additions: { entry: OutboundEntry; info: DesiredOutbound }[],
  ): Promise<void> {
    const renegId = randomId(4)
    let resolveAnswer!: (sdp: RTCSessionDescriptionInit) => void
    let rejectAnswer!: (err: Error) => void
    const answerPromise = new Promise<RTCSessionDescriptionInit>((resolve, reject) => {
      resolveAnswer = resolve
      rejectAnswer = reject
    })
    void answerPromise.catch(() => undefined)
    const pending: PendingReneg = {
      renegId,
      finished: false,
      timers: [],
      hardTimer: null,
      resolve: resolveAnswer,
      reject: rejectAnswer,
    }
    peer.reneg.inFlight = pending

    try {
      await peer.pc.setLocalDescription(await peer.pc.createOffer())
      await completeIce(peer.pc, TIMINGS.iceGatherMs)
      if (peer.closed || this.closed) throw new Error('Peer closed during negotiation')
      const local = peer.pc.localDescription
      if (!local?.sdp) throw new Error('Missing local renegotiation SDP')

      const tracks: TrackInfo[] = additions.map(({ entry, info }) => ({
        key: info.key,
        mid: entry.transceiver.mid ?? '',
        kind: entry.track.kind === 'audio' ? 'audio' : 'video',
        label: info.label,
        owner: info.owner,
        slot: info.slot,
        source: info.source,
      }))
      if (tracks.some((t) => !t.mid)) throw new Error('New transceiver is missing its mid')

      const payload: RenegOfferPayload = {
        v: 1,
        type: 'reneg-offer',
        sessionId: peer.sessionId,
        renegId,
        sdp: { type: 'offer', sdp: local.sdp },
        tracks,
      }
      this.nostr.log(
        'ok',
        'peer',
        `Media updated for ${peer.name} · ${additions.length} new track${additions.length === 1 ? '' : 's'}`,
      )

      const baseCreatedAt = nowSec()
      let lastCreatedAt = baseCreatedAt
      // Every attempt uses a fresh event id (fresh signature) because relays and
      // nostr-tools subscriptions de-duplicate events by id.
      const attemptPublish = async (attempt: number): Promise<void> => {
        const createdAt = attempt === 0 ? baseCreatedAt : Math.max(nowSec(), lastCreatedAt + 1)
        lastCreatedAt = createdAt
        const template = await buildSignalTemplate(payload, {
          isPrivate: this.state.isPrivate,
          password: this.password,
          recipient: peer.pubkey,
          hashtag: this.hashtag,
          createdAt,
        })
        if (pending.finished || peer.closed || this.closed) return
        const event = this.nostr.sign(template)
        if (pending.finished || peer.closed || this.closed) return
        await this.nostr.publishSigned(event, `signal→${peer.name}`)
      }

      await attemptPublish(0)
      if (!pending.finished) {
        for (const frac of TIMINGS.renegRetryFractions) {
          const delay = Math.round(TIMINGS.renegTimeoutMs * frac)
          const timer = window.setTimeout(() => {
            if (!pending.finished && !peer.closed && !this.closed) {
              void attemptPublish(1).catch(() => undefined)
            }
          }, delay)
          pending.timers.push(timer)
        }
        pending.hardTimer = window.setTimeout(() => {
          if (!pending.finished) {
            this.nostr.log('warn', 'signal', `Renegotiation with ${peer.name} timed out`)
            this.failPending(pending, new Error('Renegotiation timed out'))
          }
        }, TIMINGS.renegTimeoutMs)
      }

      const answerSdp = await answerPromise
      if (peer.closed || this.closed) throw new Error('Peer closed during negotiation')
      await peer.pc.setRemoteDescription(answerSdp)
      this.nostr.log(
        'ok',
        'peer',
        `Media updated for ${peer.name} · ${additions.length} new track${additions.length === 1 ? '' : 's'}`,
      )
    } finally {
      this.finishPending(pending)
      if (peer.reneg.inFlight === pending) peer.reneg.inFlight = null
    }
  }

  private finishPending(pending: PendingReneg): void {
    if (pending.finished) return
    pending.finished = true
    for (const timer of pending.timers) window.clearTimeout(timer)
    pending.timers = []
    if (pending.hardTimer !== null) {
      window.clearTimeout(pending.hardTimer)
      pending.hardTimer = null
    }
  }

  private failPending(pending: PendingReneg, err: Error): void {
    if (pending.finished) return
    this.finishPending(pending)
    pending.reject(err)
  }

  private dropPeer(peer: HostPeer, reason: string): void {
    if (peer.closed) return
    peer.closed = true
    if (peer.fileTransfer) {
      peer.fileTransfer.cancelled = true
      peer.fileTransfer = null
    }
    if (peer.disconnectTimer !== null) {
      window.clearTimeout(peer.disconnectTimer)
      peer.disconnectTimer = null
    }
    if (peer.reneg.inFlight) this.failPending(peer.reneg.inFlight, new Error(reason))
    this.peers.delete(peer.sessionId)

    try {
      peer.dc?.close()
    } catch {
      /* ignore */
    }
    try {
      peer.pc.close()
    } catch {
      /* ignore */
    }
    for (const [key, rel] of [...this.relayTracks]) {
      if (rel.ownerSessionId === peer.sessionId) this.relayTracks.delete(key)
    }
    peer.inbound.clear()
    peer.outbound.clear()

    for (const other of this.peers.values()) {
      if (!other.closed) this.scheduleSync(other)
    }
    this.addSystemMessage(
      reason === 'Connection lost' || reason === 'Connection failed' || reason === 'Renegotiation failed'
        ? `${peer.name} lost connection`
        : `${peer.name} left the room`,
    )
    this.refreshTiles()
    this.refreshPeers()
    this.refreshTransfers()
    this.emitTiles()
    this.nostr.log('info', 'peer', `${peer.name} removed (${reason})`)
  }

  // -------------------------------------------------------------------------
  // Data channel (chat + track control messages)
  // -------------------------------------------------------------------------

  private sendDC(peer: HostPeer, message: Record<string, unknown>): void {
    if (peer.closed) return
    if (peer.dc && peer.dc.readyState === 'open') {
      try {
        peer.dc.send(JSON.stringify(message))
        return
      } catch {
        /* fall through to queue */
      }
    }
    peer.dcQueue.push(message)
    if (peer.dcQueue.length > 100) peer.dcQueue.splice(0, peer.dcQueue.length - 100)
  }

  private flushDcQueue(peer: HostPeer): void {
    if (!peer.dc || peer.dc.readyState !== 'open') return
    const queue = peer.dcQueue.splice(0)
    for (const message of queue) {
      try {
        peer.dc.send(JSON.stringify(message))
      } catch {
        break
      }
    }
  }

  private onDcMessage(peer: HostPeer, raw: unknown): void {
    if (peer.closed || typeof raw !== 'string') return
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'slots') {
      this.onSlotsAnnouncement(peer, msg.slots)
      return
    }
    if (msg.type === 'files-request') {
      if (this.state.caps.data) this.sendFilesToPeer(peer)
      return
    }
    if (msg.type === 'file-request') {
      if (this.state.caps.data) void this.handleFileRequest(peer, msg)
      return
    }
    if (msg.type === 'file-cancel') {
      this.handleFileCancel(peer, msg)
      return
    }
    if (msg.type === 'chat') {
      if (!this.state.caps.data) return
      const text = String(msg.text ?? '')
        .replace(/\r/g, '')
        .trim()
        .slice(0, LIMITS.maxChatLength)
      if (!text) return
      const id = typeof msg.id === 'string' && msg.id ? msg.id.slice(0, 64) : randomId(6)
      const chat: ChatMessage = { id, from: peer.name, text, ts: Date.now(), self: false }
      this.pushMessage(chat)
      if (this.state.mode !== 'broadcast') {
        for (const other of this.peers.values()) {
          if (other !== peer && !other.closed) {
            this.sendDC(other, { v: 1, type: 'chat', id, from: peer.name, text, ts: chat.ts })
          }
        }
      }
      this.emit('chat', chat)
      return
    }
    if (msg.type === 'chat-location') {
      if (!this.state.caps.data) return
      const location = normalizeLocationShareData(msg)
      if (!location) return
      const id = typeof msg.id === 'string' && msg.id ? msg.id.slice(0, 64) : randomId(6)
      const chat: ChatMessage = {
        id,
        from: peer.name,
        text: locationShareText(location),
        ts: Date.now(),
        self: false,
        location,
      }
      const stored = this.upsertLocationMessage(chat)
      if (!stored) return
      if (this.state.mode !== 'broadcast') {
        for (const other of this.peers.values()) {
          if (other !== peer && !other.closed) {
            this.sendDC(other, { v: 1, type: 'chat-location', id: stored.id, from: peer.name, ...location })
          }
        }
      }
      this.emit('chat', stored)
    }
  }

  sendChat(text: string): boolean {
    if (this.closed || this.state.status !== 'live') return false
    if (!this.state.caps.data) return false
    const clean = text.replace(/\r/g, '').trim().slice(0, LIMITS.maxChatLength)
    if (!clean) return false
    const chat: ChatMessage = { id: randomId(6), from: this.state.hostName, text: clean, ts: Date.now(), self: true }
    this.pushMessage(chat)
    for (const peer of this.peers.values()) {
      if (!peer.closed) this.sendDC(peer, { v: 1, type: 'chat', ...chat })
    }
    this.emit('chat', chat)
    return true
  }

  /** Share a live location update with every connected guest (rendered as an updating map card). */
  sendLocation(input: LocationShareData): boolean {
    if (this.closed || this.state.status !== 'live') return false
    if (!this.state.caps.data) return false
    const location = normalizeLocationShareData(input)
    if (!location) return false
    const chat: ChatMessage = {
      id: randomId(6),
      from: this.state.hostName,
      text: locationShareText(location),
      ts: Date.now(),
      self: true,
      location,
    }
    const stored = this.upsertLocationMessage(chat)
    if (!stored) return false
    for (const peer of this.peers.values()) {
      if (!peer.closed) {
        this.sendDC(peer, { v: 1, type: 'chat-location', id: stored.id, from: this.state.hostName, ...location })
      }
    }
    this.emit('chat', stored)
    return true
  }

  private upsertLocationMessage(message: ChatMessage): ChatMessage | null {
    const location = message.location
    if (!location) return null
    const index = this.state.messages.findIndex(
      (m) => !!m.location && m.from === message.from && m.location.sessionId === location.sessionId,
    )
    if (index >= 0) {
      const existing = this.state.messages[index]
      if (existing.location && existing.location.updatedAt > location.updatedAt) return null
      const next = [...this.state.messages]
      const stored: ChatMessage = { ...message, id: existing.id }
      next[index] = stored
      this.state.messages = next
      return stored
    }
    this.pushMessage(message)
    return message
  }

  private pushMessage(message: ChatMessage): void {
    const next = [...this.state.messages, message]
    if (next.length > LIMITS.maxMessages) next.splice(0, next.length - LIMITS.maxMessages)
    this.state.messages = next
  }

  private addSystemMessage(text: string): void {
    const ts = Date.now()
    const id = randomId(4)
    this.pushMessage({ id, from: 'System', text, ts, self: false, system: true })
    for (const peer of this.peers.values()) {
      if (!peer.closed) this.sendDC(peer, { v: 1, type: 'system', id, text, ts })
    }
  }

  // -------------------------------------------------------------------------
  // Shared file system (localStorage) & on-demand file transfers
  // -------------------------------------------------------------------------

  private fsGate(): boolean {
    if (this.closed) return false
    if (!this.state.caps.data) {
      toast('Data (chat + files) is disabled for this room', 'warning')
      return false
    }
    return true
  }

  /** Create a folder in the host's localStorage-backed file system. */
  createFolder(parentId: string | null, name: string): FsNode | null {
    if (!this.fsGate()) return null
    const result = localFs.createFolder(parentId ?? null, name)
    if (!result.ok) {
      toast(result.error, 'warning')
      return null
    }
    this.nostr.log('info', 'files', `Created folder “${result.value.name}”`)
    this.afterFsChange()
    return result.value
  }

  /** Store files in localStorage and publish updated metadata to all guests (bytes stay local). */
  async addFiles(
    files: File[],
    parentId: string | null = null,
  ): Promise<{ accepted: FsNode[]; rejected: { name: string; reason: string }[] }> {
    if (!this.fsGate()) return { accepted: [], rejected: [] }
    const result = await localFs.addFiles(files, parentId ?? null)
    for (const rejection of result.rejected) {
      toast(`“${rejection.name}”: ${rejection.reason}`, 'warning', 5000)
    }
    if (result.accepted.length) {
      const bytes = result.accepted.reduce((sum, node) => sum + node.size, 0)
      this.nostr.log(
        'info',
        'files',
        `Stored ${result.accepted.length} file(s) in localStorage (${formatBytes(bytes)}); guests only receive metadata until they request a download`,
      )
      this.afterFsChange()
    }
    return result
  }

  renameNode(id: string, name: string): boolean {
    if (!this.fsGate()) return false
    const result = localFs.renameNode(id, name)
    if (!result.ok) {
      toast(result.error, 'warning')
      return false
    }
    this.afterFsChange()
    return true
  }

  moveNode(id: string, newParentId: string | null): boolean {
    if (!this.fsGate()) return false
    const result = localFs.moveNode(id, newParentId ?? null)
    if (!result.ok) {
      toast(result.error, 'warning')
      return false
    }
    this.afterFsChange()
    return true
  }

  deleteNode(id: string): boolean {
    if (!this.fsGate()) return false
    const result = localFs.deleteNode(id)
    if (!result.ok) {
      toast(result.error, 'warning')
      return false
    }
    this.nostr.log('info', 'files', `Deleted ${result.value.removedIds.length} item(s) from the local file system`)
    this.afterFsChange()
    return true
  }

  setNodeShared(id: string, shared: boolean): boolean {
    if (!this.fsGate()) return false
    const result = localFs.setShared(id, shared)
    if (!result.ok) {
      toast(result.error, 'warning')
      return false
    }
    this.afterFsChange()
    return true
  }

  /** Share or hide every item in the file system at once. */
  setAllShared(shared: boolean): boolean {
    if (!this.fsGate()) return false
    const result = localFs.setAllShared(shared)
    if (!result.ok) {
      toast(result.error, 'warning')
      return false
    }
    this.afterFsChange()
    return true
  }

  /** Re-broadcast the shared tree after any FS change and abort transfers that are no longer shared. */
  private afterFsChange(): void {
    if (this.closed) return
    const shared = effectiveSharedNodes(localFs.nodes.value)
    const sharedFileIds = new Set(shared.filter((n) => n.kind === 'file').map((n) => n.id))
    for (const peer of this.peers.values()) {
      if (peer.closed) continue
      const transfer = peer.fileTransfer
      if (transfer && !transfer.cancelled && !sharedFileIds.has(transfer.fileId)) {
        transfer.hostCancelled = true
        transfer.cancelled = true
      }
      this.sendFilesToPeer(peer)
    }
    this.emit('files', localFs.nodes.value.map((n) => ({ ...n })))
  }

  /** Send the shared tree (metadata only — never bytes) to one peer. */
  private sendFilesToPeer(peer: HostPeer): void {
    if (peer.closed || !this.state.caps.data) return
    if (!peer.dc || peer.dc.readyState !== 'open') return
    try {
      peer.dc.send(JSON.stringify({ v: 1, type: 'files', nodes: effectiveSharedNodes(localFs.nodes.value) }))
    } catch {
      /* channel closing */
    }
  }

  private refreshTransfers(): void {
    const list: HostTransferInfo[] = []
    for (const peer of this.peers.values()) {
      const transfer = peer.fileTransfer
      if (peer.closed || !transfer) continue
      list.push({
        transferId: transfer.transferId,
        fileId: transfer.fileId,
        name: transfer.name,
        size: transfer.size,
        sent: transfer.sent,
        peerSessionId: peer.sessionId,
        peerName: peer.name,
      })
    }
    this.state.transfers = list
  }

  private handleFileCancel(peer: HostPeer, msg: Record<string, unknown>): void {
    const transferId = Number(msg.transferId) >>> 0
    const transfer = peer.fileTransfer
    if (transfer && transfer.transferId === transferId && !transfer.cancelled) {
      transfer.cancelled = true
      transfer.hostCancelled = false
      this.nostr.log('info', 'files', `${peer.name} cancelled the download of “${transfer.name}”`)
    }
  }

  private async handleFileRequest(peer: HostPeer, msg: Record<string, unknown>): Promise<void> {
    const fileId = typeof msg.fileId === 'string' ? msg.fileId : ''
    const transferId = Number(msg.transferId) >>> 0
    if (!fileId || !transferId) return
    // Only one outgoing transfer per peer: stop a previous one and wait for its loop to exit.
    const existing = peer.fileTransfer
    if (existing) {
      existing.cancelled = true
      existing.hostCancelled = false
      if (existing.done) await existing.done.catch(() => undefined)
    }
    if (this.closed || peer.closed || !this.state.caps.data) return
    const node = localFs.getNode(fileId)
    const bytes = localFs.getBytes(fileId)
    const stillShared =
      !!node && node.kind === 'file' && effectiveSharedNodes(localFs.nodes.value).some((n) => n.id === fileId)
    if (!node || node.kind !== 'file' || !bytes || !stillShared) {
      this.sendDC(peer, { v: 1, type: 'file-error', transferId, message: 'File is no longer available' })
      return
    }
    if (!peer.dc || peer.dc.readyState !== 'open') return
    const transfer: OutgoingFileTransfer = {
      transferId,
      fileId,
      name: node.name,
      size: bytes.byteLength,
      sent: 0,
      cancelled: false,
      hostCancelled: false,
      done: null,
      lastProgressAt: 0,
    }
    peer.fileTransfer = transfer
    this.refreshTransfers()
    this.nostr.log('info', 'files', `${peer.name} requested “${node.name}” (${formatBytes(bytes.byteLength)})`)
    const meta = { id: node.id, name: node.name, size: bytes.byteLength, mime: node.mime || 'application/octet-stream' }
    transfer.done = this.streamFile(peer, bytes, meta, transfer).finally(() => {
      if (peer.fileTransfer === transfer) peer.fileTransfer = null
      this.refreshTransfers()
    })
    await transfer.done.catch(() => undefined)
  }

  private async streamFile(
    peer: HostPeer,
    bytes: Uint8Array,
    meta: { id: string; name: string; size: number; mime: string },
    transfer: OutgoingFileTransfer,
  ): Promise<void> {
    const transferId = transfer.transferId
    const sendControl = (message: Record<string, unknown>): void => {
      if (peer.closed || !peer.dc || peer.dc.readyState !== 'open') return
      try {
        peer.dc.send(JSON.stringify(message))
      } catch {
        /* channel closing */
      }
    }
    sendControl({
      v: 1,
      type: 'file-start',
      transferId,
      fileId: meta.id,
      name: meta.name,
      size: meta.size,
      mime: meta.mime,
      chunkSize: FILE_CHUNK_SIZE,
    })
    try {
      let offset = 0
      let seq = 0
      while (offset < bytes.byteLength && !transfer.cancelled && !this.closed && !peer.closed) {
        const dc = peer.dc
        if (!dc || dc.readyState !== 'open') {
          transfer.cancelled = true
          break
        }
        // Backpressure: pause while the data channel buffer is above the high-water mark.
        if (dc.bufferedAmount > FILE_BUFFER_HIGH) {
          await new Promise((resolve) => window.setTimeout(resolve, 10))
          continue
        }
        const payload = bytes.subarray(offset, offset + FILE_CHUNK_SIZE)
        dc.send(encodeFileChunk(transferId, seq, payload))
        offset += payload.byteLength
        seq++
        transfer.sent = offset
        if (TIMINGS.fileChunkDelayMs > 0) {
          await new Promise((resolve) => window.setTimeout(resolve, TIMINGS.fileChunkDelayMs))
        }
        const now = Date.now()
        if (now - transfer.lastProgressAt >= 80) {
          transfer.lastProgressAt = now
          if (!this.closed) this.refreshTransfers()
        }
      }
      if (transfer.cancelled) {
        if (transfer.hostCancelled) {
          sendControl({ v: 1, type: 'file-cancel', transferId })
          this.nostr.log('info', 'files', `Transfer of “${meta.name}” to ${peer.name} cancelled`)
        }
        return
      }
      if (offset < bytes.byteLength) return
      sendControl({ v: 1, type: 'file-end', transferId })
      transfer.sent = bytes.byteLength
      this.nostr.log('ok', 'files', `Sent “${meta.name}” (${formatBytes(bytes.byteLength)}) to ${peer.name}`)
    } catch (err) {
      this.nostr.log('warn', 'files', `File transfer to ${peer.name} failed: ${describeError(err)}`)
      if (transfer.hostCancelled) sendControl({ v: 1, type: 'file-cancel', transferId })
    }
  }

  // -------------------------------------------------------------------------
  // Local media
  // -------------------------------------------------------------------------

  async setLocalTrack(slot: SlotName, enabled: boolean): Promise<void> {
    if (this.closed) return
    if (!this.capsAllows(slot)) {
      toast(`${SLOT_LABELS[slot]} is disabled for this room`, 'warning')
      return
    }
    const st = this.state.localTracks[slot]
    if (enabled) {
      if (this.localTracks[slot] || st.pending) return
      st.pending = true
      st.error = null
      try {
        const track = await acquireTrack(slot)
        if (this.closed) {
          stopTrack(track)
          return
        }
        const stream = new MediaStream([track])
        this.localTracks[slot] = { track, stream }
        if (slot === 'screen') {
          track.addEventListener('ended', () => {
            if (!this.closed && this.localTracks[slot]?.track === track) void this.setLocalTrack(slot, false)
          })
        }
        st.active = true
        this.nostr.log('info', 'media', `${SLOT_LABELS[slot]} enabled`)
        this.refreshLocalTiles()
        for (const peer of this.peers.values()) {
          if (!peer.closed) this.scheduleSync(peer)
        }
        this.emitTiles()
      } catch (err) {
        st.error = describeError(err)
        toast(`${SLOT_LABELS[slot]}: ${st.error}`, 'error')
      } finally {
        st.pending = false
      }
    } else {
      const lt = this.localTracks[slot]
      delete this.localTracks[slot]
      if (lt) {
        stopTrack(lt.track)
        this.nostr.log('info', 'media', `${SLOT_LABELS[slot]} disabled`)
      }
      st.active = false
      st.pending = false
      st.error = null
      this.refreshLocalTiles()
      for (const peer of this.peers.values()) {
        if (!peer.closed) this.scheduleSync(peer)
      }
      this.emitTiles()
    }
  }

  private capsAllows(slot: SlotName): boolean {
    return slot === 'mic' ? this.state.caps.audio : this.state.caps.video
  }

  private refreshLocalTiles(): void {
    const tiles: MediaTile[] = []
    for (const slot of ['cam', 'screen'] as SlotName[]) {
      const lt = this.localTracks[slot]
      if (!lt) continue
      tiles.push({
        key: `local:${slot}`,
        kind: 'video',
        label: `${this.state.hostName} · ${SLOT_LABELS[slot]} (you)`,
        ownerName: this.state.hostName,
        slot,
        stream: lt.stream,
        local: true,
        trackMuted: lt.track.muted,
      })
    }
    this.state.localTiles = tiles
  }

  // -------------------------------------------------------------------------
  // Derived UI state
  // -------------------------------------------------------------------------

  private refreshTiles(): void {
    const video: MediaTile[] = []
    const audio: MediaTile[] = []
    for (const peer of this.peers.values()) {
      if (peer.closed) continue
      for (const slot of ['cam', 'screen', 'mic'] as SlotName[]) {
        if (!peer.activeSlots.has(slot)) continue
        const inbound = peer.inbound.get(slot)
        if (!inbound) continue
        const tile: MediaTile = {
          key: `${peer.sessionId}:${slot}`,
          kind: slot === 'mic' ? 'audio' : 'video',
          label: `${peer.name} · ${SLOT_LABELS[slot]}`,
          ownerName: peer.name,
          slot,
          stream: inbound.stream,
          local: false,
          trackMuted: inbound.track.muted || inbound.track.readyState !== 'live',
        }
        if (tile.kind === 'video') video.push(tile)
        else audio.push(tile)
      }
    }
    this.state.tiles = [...video, ...audio]
  }

  private refreshPeers(): void {
    const list: PeerSummary[] = []
    for (const peer of this.peers.values()) {
      if (peer.closed) continue
      list.push(this.summarizePeer(peer))
    }
    this.state.peers = list
  }

  private summarizePeer(peer: HostPeer): PeerSummary {
    const sending: Record<SlotName, boolean> = { mic: false, cam: false, screen: false }
    for (const slot of ['mic', 'cam', 'screen'] as SlotName[]) {
      const inbound = peer.inbound.get(slot)
      sending[slot] =
        peer.activeSlots.has(slot) && !!inbound && !inbound.track.muted && inbound.track.readyState === 'live'
    }
    return {
      sessionId: peer.sessionId,
      name: peer.name,
      pubkey: peer.pubkey,
      npub: peer.npub,
      state: peer.state,
      joinedAt: peer.joinedAt,
      sending,
    }
  }

  private emitTiles(): void {
    this.emit('track', this.state.tiles)
  }
}
