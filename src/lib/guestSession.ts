/**
 * GuestSession — joins one open offer from the feed.
 *
 * Flow
 *  1. Decrypt the offer payload (password for private rooms).
 *  2. Subscribe to ephemeral signals addressed to us BEFORE publishing anything.
 *  3. Create an RTCPeerConnection, apply the host's offer, attach local tracks to
 *     the ordered guest-send transceivers, create + publish an encrypted or
 *     plaintext answer event (kind 1069) referencing the offer.
 *  4. Delete our own answer (kind 5) as soon as the peer connection is connected
 *     (or when the session ends), because only the author may delete an event.
 *  5. Answer renegotiation offers (kind 20069) from the host; cache answers by
 *     renegId so host retries are answered idempotently.
 */
import { reactive } from 'vue'
import { nip19, type Event } from 'nostr-tools'
import { Emitter } from './emitter'
import type { NostrService } from './nostr'
import {
  KINDS,
  buildAnswerTemplate,
  buildSignalTemplate,
  normalizeHashtag,
  nowSec,
  parseOfferEvent,
  parseSignalEvent,
  randomId,
  signalFilter,
  type AnswerPayload,
  type AnswerRejectedPayload,
  type OfferPayload,
  type RenegAnswerPayload,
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
  type FsNode,
  type IncomingFileState,
  type JoinOptions,
  type LocalTracksState,
  type MediaTile,
  type OfferSummary,
  type RoomMode,
  type SlotName,
} from './types'
import { describeError, toast } from './ui'
import {
  FILE_CHUNK_SIZE,
  MAX_TRANSFER_BYTES,
  decodeFileChunk,
  formatBytes,
  normalizeFsNodes,
  randomTransferId,
  sanitizeFsName,
  sanitizeMime,
  triggerBrowserDownload,
} from './files'
import { acquireTrack, completeIce, makePeerConnection, stopTrack } from './webrtc'

export interface GuestSessionState {
  status: 'joining' | 'waiting' | 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'left'
  offerId: string
  roomId: string
  title: string
  mode: RoomMode
  caps: Caps
  isPrivate: boolean
  hashtag: string
  hostName: string
  hostPubkey: string
  hostNpub: string
  name: string
  canSend: boolean
  answerDeleted: boolean
  localTracks: LocalTracksState
  localTiles: MediaTile[]
  remoteTiles: MediaTile[]
  messages: ChatMessage[]
  /** Shared file tree announced by the host (metadata only, no bytes until requested). */
  sharedNodes: FsNode[]
  /** Progress of the download currently in flight, if any. */
  incomingFile: IncomingFileState | null
  error: string | null
  connectedAt: number | null
}

interface LocalTrack {
  track: MediaStreamTrack
  stream: MediaStream
}

interface RemoteTileEntry {
  key: string
  kind: 'video' | 'audio'
  label: string
  ownerName: string
  slot: string
  stream: MediaStream
  track: MediaStreamTrack
}

interface IncomingTransfer {
  transferId: number
  fileId: string
  name: string
  size: number
  mime: string
  chunks: Uint8Array[]
  received: number
  expectedSeq: number
  started: boolean
  lastUiAt: number
}

export interface GuestSessionEvents extends Record<string, (...args: any[]) => void> {
  connected: () => void
  chat: (message: ChatMessage) => void
  tracks: (tiles: MediaTile[]) => void
  files: (nodes: FsNode[]) => void
  transfer: (state: IncomingFileState | null) => void
  failed: (reason: string) => void
  closed: () => void
}

export class GuestSession extends Emitter<GuestSessionEvents> {
  readonly state: GuestSessionState

  private readonly nostr: NostrService
  private offerEvent: Event
  private payload: OfferPayload
  private readonly options: JoinOptions
  private readonly password: string
  /** Returns the currently open offers of this room so a rejected slot can be retried. */
  private readonly getRoomOffers: (() => OfferSummary[]) | null

  private pc: RTCPeerConnection | null = null
  private dc: RTCDataChannel | null = null
  private dcQueue: Record<string, unknown>[] = []
  private slotTx: Partial<Record<SlotName, RTCRtpTransceiver>> = {}
  private localTracks: Partial<Record<SlotName, LocalTrack>> = {}
  private remoteTiles = new Map<string, RemoteTileEntry>()
  private midMeta = new Map<string, TrackInfo>()
  private handledRenegs = new Map<string, RenegAnswerPayload>()
  private signalChain: Promise<void> = Promise.resolve()
  private sessionId: string | null = null
  private unsub: (() => void) | null = null
  private answerEventId: string | null = null
  private answerDeleted = false
  private answerTimer: number | null = null
  private disconnectTimer: number | null = null
  private closed = false
  private lastSignalSec = 0
  private incoming: IncomingTransfer | null = null
  private attemptSerial = 0
  private triedOfferIds = new Set<string>()
  private retryCount = 0

  /** Decrypt/validate the offer before creating the session. Throws on wrong password. */
  static async create(
    nostr: NostrService,
    offer: OfferSummary,
    options: JoinOptions,
    getRoomOffers: (() => OfferSummary[]) | null = null,
  ): Promise<GuestSession> {
    if (offer.expiresAt !== null && offer.expiresAt <= Date.now()) {
      throw new Error('This offer has expired')
    }
    const { payload, isPrivate } = await parseOfferEvent(offer.event, { password: options.password })
    if (offer.event.pubkey !== offer.pubkey) throw new Error('Offer author mismatch')
    return new GuestSession(nostr, offer.event, payload, isPrivate, options, getRoomOffers)
  }

  private constructor(
    nostr: NostrService,
    offerEvent: Event,
    payload: OfferPayload,
    isPrivate: boolean,
    options: JoinOptions,
    getRoomOffers: (() => OfferSummary[]) | null,
  ) {
    super()
    this.nostr = nostr
    this.offerEvent = offerEvent
    this.payload = payload
    this.options = options
    this.getRoomOffers = getRoomOffers
    this.triedOfferIds.add(payload.offerId)
    this.password = options.password ?? ''
    const name = (options.name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, LIMITS.maxNameLength) || 'Guest'
    const hashtag = normalizeHashtag(payload.hashtag)
    const canSend = payload.mode !== 'broadcast' && payload.guestSlots.length > 0

    this.state = reactive<GuestSessionState>({
      status: 'joining',
      offerId: payload.offerId,
      roomId: payload.roomId,
      title: payload.title,
      mode: payload.mode,
      caps: { ...payload.caps },
      isPrivate,
      hashtag,
      hostName: payload.hostName,
      hostPubkey: offerEvent.pubkey,
      hostNpub: nip19.npubEncode(offerEvent.pubkey),
      name,
      canSend,
      answerDeleted: false,
      localTracks: emptyLocalTracks(),
      localTiles: [],
      remoteTiles: [],
      messages: [],
      sharedNodes: [],
      incomingFile: null,
      error: null,
      connectedAt: null,
    })
  }

  // -------------------------------------------------------------------------
  // Join flow
  // -------------------------------------------------------------------------

  async start(): Promise<void> {
    if (this.closed || this.state.status !== 'joining') return
    const attempt = ++this.attemptSerial
    const stale = (): boolean => this.closed || this.attemptSerial !== attempt
    const nostr = this.nostr
    const me = nostr.pubkey.value
    const offerEvent = this.offerEvent
    const payload = this.payload

    // Signals are ephemeral: subscribe before our answer can trigger renegotiation
    // (or a rejection notice if another guest takes the slot first).
    if (this.unsub) {
      this.unsub()
      this.unsub = null
    }
    this.unsub = nostr.subscribe([signalFilter(this.state.hashtag, me)], {
      onevent: (event) => this.onSignalEvent(event),
      onclose: (reasons) => {
        if (!this.closed && this.attemptSerial === attempt && reasons.length) {
          this.nostr.log('warn', 'session', `Signal subscription closed on ${reasons.length} relay(s)`)
        }
      },
    })

    try {
      const pc = makePeerConnection(nostr.iceServers.value)
      this.pc = pc
      pc.ondatachannel = (ev) => {
        if (ev.channel.label !== 'chat') return
        this.attachDc(ev.channel)
      }
      pc.ontrack = (ev) => this.onRemoteTrack(ev)
      pc.onconnectionstatechange = () => this.onConnectionState()

      await pc.setRemoteDescription(payload.sdp)
      if (stale()) return

      // Map the host's ordered guest-send slots onto our transceivers.
      const slotNames = this.state.canSend ? payload.guestSlots : []
      if (slotNames.length) {
        const candidates = pc.getTransceivers().filter((t) => {
          const kind = t.receiver.track?.kind
          return kind === 'audio' || kind === 'video'
        })
        let cursor = 0
        for (const slot of slotNames) {
          const expected = slot === 'mic' ? 'audio' : 'video'
          while (cursor < candidates.length && candidates[cursor].receiver.track.kind !== expected) cursor++
          if (cursor >= candidates.length) break
          const tx = candidates[cursor++]
          tx.direction = 'sendonly'
          this.slotTx[slot] = tx
        }
      }

      // Acquire only media this room supports and the user asked for.
      const wanted: SlotName[] = []
      if (this.slotTx.mic && this.options.tracks.mic) wanted.push('mic')
      if (this.slotTx.cam && this.options.tracks.cam) wanted.push('cam')
      if (this.slotTx.screen && this.options.tracks.screen) wanted.push('screen')
      for (const slot of wanted) {
        await this.enableTrack(slot)
        if (stale()) return
      }

      await pc.setLocalDescription(await pc.createAnswer())
      await completeIce(pc, TIMINGS.iceGatherMs)
      if (stale()) return
      const local = pc.localDescription
      if (!local?.sdp) throw new Error('Could not create local SDP answer')

      const expirationSec = nowSec() + TIMINGS.answerTtlSec
      const answer: AnswerPayload = {
        v: 1,
        type: 'answer',
        offerId: this.state.offerId,
        roomId: this.state.roomId,
        hashtag: this.state.hashtag,
        name: this.state.name,
        sdp: { type: 'answer', sdp: local.sdp },
        createdAt: Date.now(),
      }
      const template = await buildAnswerTemplate(answer, {
        isPrivate: this.state.isPrivate,
        password: this.password,
        hostPubkey: this.state.hostPubkey,
        offerEventId: offerEvent.id,
        hashtag: this.state.hashtag,
        expirationSec,
      })
      if (stale()) return
      const event = nostr.sign(template)
      this.answerEventId = event.id
      if (this.state.status === 'joining') this.state.status = 'waiting'

      const { ok } = await nostr.publishSigned(event, `answer→${this.state.hostName}`)
      if (stale()) return
      if (ok === 0) {
        this.fail('Could not publish your answer to any relay — check Settings → Relays')
        return
      }
      nostr.log(
        'info',
        'session',
        `Answer published for slot ${this.state.offerId.split('-s').pop() ?? ''} · waiting for ${this.state.hostName} to pick it up`,
      )

      if (this.answerTimer !== null) window.clearTimeout(this.answerTimer)
      this.answerTimer = window.setTimeout(() => {
        this.answerTimer = null
        if (!this.closed && this.attemptSerial === attempt && !this.isConnected()) {
          this.fail('The host did not pick up your answer in time')
        }
      }, TIMINGS.answerWaitMs)
    } catch (err) {
      if (stale()) return
      this.fail(describeError(err))
    }
  }

  private isConnected(): boolean {
    return this.state.status === 'connected' || this.pc?.connectionState === 'connected'
  }

  private attachDc(dc: RTCDataChannel): void {
    this.dc = dc
    try {
      dc.binaryType = 'arraybuffer'
    } catch {
      /* ignore */
    }
    dc.onopen = () => {
      this.flushDcQueue()
      this.sendSlotsState()
      this.requestFilesList()
    }
    dc.onmessage = (ev) => this.onDcMessage(ev.data)
    dc.onclose = () => {
      /* connection state drives UI */
    }
    if (dc.readyState === 'open') {
      this.flushDcQueue()
      this.sendSlotsState()
      this.requestFilesList()
    }
  }

  /** Ask the host for the current shared file tree (metadata only). */
  private requestFilesList(): void {
    if (this.closed || !this.state.caps.data) return
    if (!this.dc || this.dc.readyState !== 'open') return
    try {
      this.dc.send(JSON.stringify({ v: 1, type: 'files-request' }))
    } catch {
      /* channel closing */
    }
  }

  /** Tell the host which guest-send slots currently carry local media. */
  private sendSlotsState(): void {
    if (this.closed || !this.dc || this.dc.readyState !== 'open') return
    try {
      this.dc.send(
        JSON.stringify({
          v: 1,
          type: 'slots',
          slots: {
            mic: !!this.localTracks.mic,
            cam: !!this.localTracks.cam,
            screen: !!this.localTracks.screen,
          },
        }),
      )
    } catch {
      /* channel closing */
    }
  }

  private onConnectionState(): void {
    if (this.closed || !this.pc) return
    const pcState = this.pc.connectionState
    if (pcState === 'connecting') {
      if (this.state.status === 'waiting') this.state.status = 'connecting'
    } else if (pcState === 'connected') {
      if (this.disconnectTimer !== null) {
        window.clearTimeout(this.disconnectTimer)
        this.disconnectTimer = null
      }
      const first = this.state.connectedAt === null
      if (this.answerTimer !== null) {
        window.clearTimeout(this.answerTimer)
        this.answerTimer = null
      }
      this.state.status = 'connected'
      if (first) {
        this.state.connectedAt = Date.now()
        this.addSystemMessage(`Connected to ${this.state.hostName}`)
        this.nostr.log('ok', 'session', `Connected to ${this.state.hostName}`)
        void this.deleteAnswer('Answer consumed — peer connected')
      } else {
        this.addSystemMessage('Connection restored')
      }
      this.emit('connected')
    } else if (pcState === 'disconnected') {
      if (this.state.status === 'connected') {
        this.state.status = 'reconnecting'
        this.addSystemMessage('Connection interrupted — trying to reconnect…')
        if (this.disconnectTimer === null) {
          this.disconnectTimer = window.setTimeout(() => {
            this.disconnectTimer = null
            if (!this.closed && this.pc && this.pc.connectionState !== 'connected') {
              this.fail('Connection to the host was lost')
            }
          }, TIMINGS.disconnectGraceMs)
        }
      }
    } else if (pcState === 'failed') {
      this.fail('Connection to the host failed')
    }
  }

  // -------------------------------------------------------------------------
  // Remote media
  // -------------------------------------------------------------------------

  private onRemoteTrack(ev: RTCTrackEvent): void {
    if (this.closed) return
    const mid = ev.transceiver.mid
    const meta = mid ? this.midMeta.get(mid) : undefined
    if (!meta) {
      this.nostr.log('warn', 'session', `Ignored remote track without metadata (mid=${mid}, known=${[...this.midMeta.keys()].join(',')})`)
      return
    }
    const track = ev.track
    const previous = this.remoteTiles.get(meta.key)
    if (previous && previous.track !== track) stopTrack(previous.track)
    this.remoteTiles.set(meta.key, {
      key: meta.key,
      kind: meta.kind,
      label: meta.label,
      ownerName: meta.owner,
      slot: meta.slot,
      stream: new MediaStream([track]),
      track,
    })
    const refresh = () => {
      if (!this.closed) {
        this.refreshRemoteTiles()
        this.emit('tracks', this.state.remoteTiles)
      }
    }
    track.addEventListener('mute', refresh)
    track.addEventListener('unmute', refresh)
    track.addEventListener('ended', refresh)
    this.nostr.log('info', 'session', `Incoming ${meta.kind} track: ${meta.label}`)
    refresh()
  }

  private refreshRemoteTiles(): void {
    const videos: MediaTile[] = []
    const audios: MediaTile[] = []
    for (const entry of this.remoteTiles.values()) {
      const tile: MediaTile = {
        key: entry.key,
        kind: entry.kind,
        label: entry.label,
        ownerName: entry.ownerName,
        slot: entry.slot,
        stream: entry.stream,
        local: false,
        trackMuted: entry.track.muted || entry.track.readyState !== 'live',
      }
      if (tile.kind === 'video') videos.push(tile)
      else audios.push(tile)
    }
    this.state.remoteTiles = [...videos, ...audios]
  }

  // -------------------------------------------------------------------------
  // Signals (renegotiation)
  // -------------------------------------------------------------------------

  private onSignalEvent(event: Event): void {
    if (this.closed) return
    if (event.pubkey !== this.state.hostPubkey) return
    if (nowSec() - event.created_at > 180) return
    this.signalChain = this.signalChain
      .then(() => this.processSignal(event))
      .catch((err) => {
        this.nostr.log('warn', 'session', `Signal error: ${describeError(err)}`)
      })
  }

  private async processSignal(event: Event): Promise<void> {
    if (this.closed) return
    let payload: SignalPayload
    try {
      payload = await parseSignalEvent(event, { password: this.password, isPrivate: this.state.isPrivate })
    } catch (err) {
      this.nostr.log('warn', 'session', `Ignored invalid signal: ${describeError(err)}`)
      return
    }
    if (payload.type === 'answer-rejected') {
      await this.handleAnswerRejected(payload)
      return
    }
    if (payload.type !== 'reneg-offer') return
    if (this.sessionId && payload.sessionId !== this.sessionId) return
    if (!this.sessionId) {
      this.sessionId = payload.sessionId
      this.nostr.log('info', 'session', `Session ${payload.sessionId} established with ${this.state.hostName}`)
    }
    if (this.closed || this.state.status === 'failed' || this.state.status === 'left') return

    const cached = this.handledRenegs.get(payload.renegId)
    if (cached) {
      // Host retry: republish the cached answer as a fresh ephemeral event.
      await this.publishSignal(cached, `reneg-answer(retry)→${this.state.hostName}`)
      return
    }

    const pc = this.pc
    if (!pc) return
    for (const info of payload.tracks) {
      if (info.mid) this.midMeta.set(info.mid, info)
    }
    try {
      await pc.setRemoteDescription(payload.sdp)
      await pc.setLocalDescription(await pc.createAnswer())
      await completeIce(pc, TIMINGS.iceGatherMs)
    } catch (err) {
      this.nostr.log('error', 'session', `Could not apply renegotiation offer: ${describeError(err)}`)
      return
    }
    if (this.closed || !this.pc) return
    const local = pc.localDescription
    if (!local?.sdp || !this.sessionId) return
    const answer: RenegAnswerPayload = {
      v: 1,
      type: 'reneg-answer',
      sessionId: this.sessionId,
      renegId: payload.renegId,
      sdp: { type: 'answer', sdp: local.sdp },
    }
    this.handledRenegs.set(payload.renegId, answer)
    if (this.handledRenegs.size > LIMITS.maxHandledRenegs) {
      const oldest = this.handledRenegs.keys().next().value
      if (oldest !== undefined) this.handledRenegs.delete(oldest)
    }
    this.nostr.log(
      'info',
      'signal',
      `Accepted renegotiation offer · ${payload.tracks.length} new track${payload.tracks.length === 1 ? '' : 's'}`,
    )
    await this.publishSignal(answer, `reneg-answer→${this.state.hostName}`)
  }

  private async publishSignal(payload: SignalPayload, label: string): Promise<void> {
    if (this.closed) return
    // Guarantee a fresh event id even for rapid retries in the same second.
    const createdAt = Math.max(nowSec(), this.lastSignalSec + 1)
    this.lastSignalSec = createdAt
    const template = await buildSignalTemplate(payload, {
      isPrivate: this.state.isPrivate,
      password: this.password,
      recipient: this.state.hostPubkey,
      hashtag: this.state.hashtag,
      createdAt,
    })
    if (this.closed) return
    const id = this.nostr.sign(template)
    await this.nostr.publishSigned(id, label)
  }

  // -------------------------------------------------------------------------
  // Slot collision recovery (host rejected our answer because the slot was taken)
  // -------------------------------------------------------------------------

  private async handleAnswerRejected(payload: AnswerRejectedPayload): Promise<void> {
    if (this.closed) return
    if (this.state.connectedAt !== null || this.isConnected()) return
    if (this.state.status === 'failed' || this.state.status === 'left') return
    if (payload.offerId !== this.state.offerId) return
    if (this.retryCount >= 5) {
      this.fail('That offer slot was already taken by another guest and no other slot could be secured')
      return
    }
    if (this.answerTimer !== null) {
      window.clearTimeout(this.answerTimer)
      this.answerTimer = null
    }
    // Close our competing peer connection immediately, before waiting for the
    // replacement offer. The host waits a brief grace period after consuming the
    // winning answer before starting ICE/DTLS; if our losing attempt stays alive
    // during that window both peers can answer the same offer's ICE credentials
    // and stall the winner's DTLS handshake.
    this.closeTransport()
    this.nostr.log(
      'warn',
      'session',
      `Slot ${payload.offerId.split('-s').pop() ?? payload.offerId} is no longer open (${payload.reason}); looking for another open slot of this room`,
    )
    if (!this.getRoomOffers) {
      this.fail('That offer slot was already taken by another guest — try joining again')
      return
    }
    const findCandidate = (): OfferSummary | null => {
      const now = Date.now()
      const candidates = (this.getRoomOffers?.() ?? []).filter(
        (offer) =>
          !this.triedOfferIds.has(offer.offerId) &&
          offer.pubkey === this.state.hostPubkey &&
          offer.roomId === this.state.roomId &&
          (offer.expiresAt === null || offer.expiresAt > now),
      )
      if (!candidates.length) return null
      return candidates[Math.floor(Math.random() * candidates.length)]
    }

    // The host publishes a replacement offer right after consuming a slot; give
    // the feed a short moment to receive it before giving up.
    let next = findCandidate()
    for (let i = 0; !next && i < 40; i++) {
      await new Promise((resolve) => window.setTimeout(resolve, 150))
      const statusNow: string = this.state.status
      if (this.closed || statusNow === 'failed' || statusNow === 'left') return
      if (this.state.offerId !== payload.offerId) return
      next = findCandidate()
    }
    if (this.closed) return
    if (!next) {
      this.fail('That offer slot was already taken and this room has no other open slot right now')
      return
    }

    let parsed: { payload: OfferPayload; isPrivate: boolean }
    try {
      parsed = await parseOfferEvent(next.event, { password: this.password })
    } catch (err) {
      this.fail(`Could not open another offer slot: ${describeError(err)}`)
      return
    }
    if (this.closed) return
    if (parsed.payload.roomId !== this.state.roomId || next.pubkey !== this.state.hostPubkey) {
      this.fail('Another open slot belonged to a different room')
      return
    }
    this.retryCount++
    this.triedOfferIds.add(next.offerId)
    this.nostr.log('info', 'session', `Retrying with another open slot (${next.offerId.split('-s').pop() ?? next.offerId})`)
    await this.restartAttempt(next, parsed.payload)
  }

  /** Tear down a pending join attempt and start over on another open offer slot. */
  private async restartAttempt(offer: OfferSummary, payload: OfferPayload): Promise<void> {
    if (this.closed) return
    const previousAnswerId = this.answerEventId
    const previousDeleted = this.answerDeleted
    if (previousAnswerId && !previousDeleted) {
      // Remove the answer that referenced the taken slot; only the author can delete it.
      void this.deleteAnswerPost(previousAnswerId, 'Offer slot was taken — retrying another slot')
    }
    this.clearTimers()
    this.closeTransport()
    this.dcQueue = []
    this.midMeta.clear()
    this.handledRenegs.clear()
    this.sessionId = null
    this.answerEventId = null
    this.answerDeleted = false
    this.offerEvent = offer.event
    this.payload = payload
    this.state.offerId = payload.offerId
    this.state.roomId = payload.roomId
    this.state.title = payload.title
    this.state.mode = payload.mode
    this.state.caps = { ...payload.caps }
    this.state.hashtag = normalizeHashtag(payload.hashtag)
    this.state.hostName = payload.hostName
    this.state.hostPubkey = offer.pubkey
    this.state.hostNpub = nip19.npubEncode(offer.pubkey)
    this.state.canSend = payload.mode !== 'broadcast' && payload.guestSlots.length > 0
    this.state.answerDeleted = false
    this.state.localTracks = emptyLocalTracks()
    this.state.localTiles = []
    this.state.remoteTiles = []
    this.state.messages = []
    this.state.incomingFile = null
    this.state.sharedNodes = []
    this.state.connectedAt = null
    this.state.error = null
    this.state.status = 'joining'
    await this.start()
  }

  // -------------------------------------------------------------------------
  // Data channel
  // -------------------------------------------------------------------------

  private flushDcQueue(): void {
    if (!this.dc || this.dc.readyState !== 'open') return
    for (const message of this.dcQueue.splice(0)) {
      try {
        this.dc.send(JSON.stringify(message))
      } catch {
        break
      }
    }
  }

  private onDcMessage(data: unknown): void {
    if (this.closed) return
    if (typeof data !== 'string') {
      this.onFileChunk(data)
      return
    }
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(data) as Record<string, unknown>
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    if (msg.type === 'system') {
      const text = String(msg.text ?? '').trim().slice(0, 200)
      if (text) {
        this.addSystemMessage(text)
        this.emit('chat', { id: randomId(4), from: 'System', text, ts: Date.now(), self: false, system: true })
      }
      return
    }
    if (msg.type === 'files') {
      if (!this.state.caps.data) return
      const nodes = normalizeFsNodes(msg.nodes, { onlyShared: true })
      this.state.sharedNodes = nodes
      this.emit('files', nodes)
      return
    }
    if (msg.type === 'file-start') {
      this.onFileStart(msg)
      return
    }
    if (msg.type === 'file-end') {
      this.onFileEnd(msg)
      return
    }
    if (msg.type === 'file-cancel') {
      const transferId = Number(msg.transferId) >>> 0
      if (this.incoming && this.incoming.transferId === transferId) {
        this.clearIncoming()
        toast('The Pub Host cancelled the download', 'warning')
      }
      return
    }
    if (msg.type === 'file-error') {
      const transferId = Number(msg.transferId) >>> 0
      if (!this.incoming || this.incoming.transferId === transferId) {
        this.clearIncoming()
        toast(String(msg.message || 'The download failed'), 'error')
      }
      return
    }
    if (msg.type === 'chat') {
      if (!this.state.caps.data) return
      const text = String(msg.text ?? '')
        .replace(/\r/g, '')
        .trim()
        .slice(0, LIMITS.maxChatLength)
      if (!text) return
      const from = String(msg.from ?? this.state.hostName).slice(0, LIMITS.maxNameLength) || this.state.hostName
      const chat: ChatMessage = {
        id: typeof msg.id === 'string' && msg.id ? msg.id.slice(0, 64) : randomId(6),
        from,
        text,
        ts: Date.now(),
        self: false,
      }
      this.pushMessage(chat)
      this.emit('chat', chat)
    } else if (msg.type === 'chat-location') {
      if (!this.state.caps.data) return
      const location = normalizeLocationShareData(msg)
      if (!location) return
      const from = String(msg.from ?? this.state.hostName).slice(0, LIMITS.maxNameLength) || this.state.hostName
      const chat: ChatMessage = {
        id: typeof msg.id === 'string' && msg.id ? msg.id.slice(0, 64) : randomId(6),
        from,
        text: locationShareText(location),
        ts: Date.now(),
        self: false,
        location,
      }
      const stored = this.upsertLocationMessage(chat)
      if (stored) this.emit('chat', stored)
    } else if (msg.type === 'track-removed') {
      const key = typeof msg.key === 'string' ? msg.key : ''
      if (!key) return
      const entry = this.remoteTiles.get(key)
      if (!entry) return
      this.remoteTiles.delete(key)
      stopTrack(entry.track)
      this.refreshRemoteTiles()
      this.emit('tracks', this.state.remoteTiles)
    }
  }

  sendChat(text: string): boolean {
    if (this.closed || this.state.status !== 'connected') return false
    if (!this.state.caps.data) {
      toast('Data (Pub Chat + files) is disabled for this Pub', 'warning')
      return false
    }
    if (this.state.mode === 'broadcast') {
      toast('This is a send-only Pub — only the Pub Host can chat', 'warning')
      return false
    }
    const clean = text.replace(/\r/g, '').trim().slice(0, LIMITS.maxChatLength)
    if (!clean) return false
    if (!this.dc || this.dc.readyState !== 'open') {
      const msg = { v: 1, type: 'chat', id: randomId(6), from: this.state.name, text: clean, ts: Date.now() }
      this.dcQueue.push(msg)
      toast('Pub Chat is still opening — message queued', 'info', 2500)
      const chat: ChatMessage = { id: msg.id, from: this.state.name, text: clean, ts: msg.ts, self: true }
      this.pushMessage(chat)
      this.emit('chat', chat)
      return true
    }
    const msg = { id: randomId(6), from: this.state.name, text: clean, ts: Date.now() }
    try {
      this.dc.send(JSON.stringify({ v: 1, type: 'chat', ...msg }))
    } catch {
      toast('Could not send the message', 'error')
      return false
    }
    const chat: ChatMessage = { ...msg, self: true }
    this.pushMessage(chat)
    this.emit('chat', chat)
    return true
  }

  /** Share a live location update with the host (and, via relay, other guests) in room chat. */
  sendLocation(input: LocationShareData): boolean {
    if (this.closed || this.state.status !== 'connected') return false
    if (!this.state.caps.data) {
      toast('Data (Pub Chat + files) is disabled for this Pub', 'warning')
      return false
    }
    if (this.state.mode === 'broadcast') {
      toast('This is a send-only Pub — only the Pub Host can share location', 'warning')
      return false
    }
    const location = normalizeLocationShareData(input)
    if (!location) return false
    const id = randomId(6)
    const frame = { v: 1, type: 'chat-location', id, from: this.state.name, ...location }
    if (!this.dc || this.dc.readyState !== 'open') {
      this.dcQueue.push(frame)
      const chat: ChatMessage = {
        id,
        from: this.state.name,
        text: locationShareText(location),
        ts: Date.now(),
        self: true,
        location,
      }
      this.upsertLocationMessage(chat)
      this.emit('chat', chat)
      return true
    }
    try {
      this.dc.send(JSON.stringify(frame))
    } catch {
      toast('Could not send the location update', 'error')
      return false
    }
    const chat: ChatMessage = {
      id,
      from: this.state.name,
      text: locationShareText(location),
      ts: Date.now(),
      self: true,
      location,
    }
    const stored = this.upsertLocationMessage(chat)
    if (stored) this.emit('chat', stored)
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
    this.pushMessage({ id: randomId(4), from: 'System', text, ts: Date.now(), self: false, system: true })
  }

  // -------------------------------------------------------------------------
  // File downloads (on request, over the data channel)
  // -------------------------------------------------------------------------

  /** Ask the host to stream one shared file. Returns false if the request was not sent. */
  requestFile(fileId: string): boolean {
    if (this.closed) return false
    if (!this.state.caps.data) {
      toast('Data (Pub Chat + files) is disabled for this Pub', 'warning')
      return false
    }
    if (this.state.status !== 'connected') {
      toast('Connect to the Pub Host before downloading files', 'warning')
      return false
    }
    if (!this.dc || this.dc.readyState !== 'open') {
      toast('Data channel is not open yet — try again in a moment', 'warning')
      return false
    }
    const meta = this.state.sharedNodes.find((n) => n.id === fileId && n.kind === 'file')
    if (!meta) {
      toast('That file is no longer shared by the Pub Host', 'warning')
      return false
    }
    if (this.incoming) {
      toast('A download is already in progress — cancel it first', 'warning')
      return false
    }
    if (meta.size > MAX_TRANSFER_BYTES) {
      toast('This file is too large to download', 'warning')
      return false
    }
    const transferId = randomTransferId()
    this.incoming = {
      transferId,
      fileId: meta.id,
      name: meta.name,
      size: meta.size,
      mime: meta.mime,
      chunks: [],
      received: 0,
      expectedSeq: 0,
      started: false,
      lastUiAt: 0,
    }
    this.publishIncoming()
    try {
      this.dc.send(JSON.stringify({ v: 1, type: 'file-request', fileId: meta.id, transferId }))
    } catch {
      this.clearIncoming()
      toast('Could not send the download request', 'error')
      return false
    }
    return true
  }

  /** Cancel the download currently in flight (if any). */
  cancelDownload(): void {
    const inc = this.incoming
    if (!inc) return
    this.clearIncoming()
    if (this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify({ v: 1, type: 'file-cancel', transferId: inc.transferId }))
      } catch {
        /* ignore */
      }
    }
    toast('Download cancelled', 'info', 2500)
  }

  private publishIncoming(): void {
    const inc = this.incoming
    if (!inc) {
      if (this.state.incomingFile !== null) {
        this.state.incomingFile = null
        this.emit('transfer', null)
      }
      return
    }
    const snapshot: IncomingFileState = {
      transferId: inc.transferId,
      fileId: inc.fileId,
      name: inc.name,
      size: inc.size,
      mime: inc.mime,
      received: inc.received,
      status: 'downloading',
      error: null,
    }
    this.state.incomingFile = snapshot
    this.emit('transfer', snapshot)
  }

  private clearIncoming(): void {
    const had = this.incoming !== null || this.state.incomingFile !== null
    this.incoming = null
    if (this.state.incomingFile !== null) this.state.incomingFile = null
    if (had) this.emit('transfer', null)
  }

  private onFileStart(msg: Record<string, unknown>): void {
    if (!this.state.caps.data) return
    const transferId = Number(msg.transferId) >>> 0
    const inc = this.incoming
    if (!inc || inc.transferId !== transferId) {
      // Unsolicited transfer: refuse it.
      if (this.dc && this.dc.readyState === 'open') {
        try {
          this.dc.send(JSON.stringify({ v: 1, type: 'file-cancel', transferId }))
        } catch {
          /* ignore */
        }
      }
      return
    }
    inc.name = sanitizeFsName(msg.name) || inc.name
    inc.mime = sanitizeMime(msg.mime)
    const size = Number(msg.size)
    if (Number.isFinite(size) && size >= 0 && size <= MAX_TRANSFER_BYTES) inc.size = Math.floor(size)
    inc.chunks = []
    inc.received = 0
    inc.expectedSeq = 0
    inc.started = true
    this.publishIncoming()
  }

  private onFileEnd(msg: Record<string, unknown>): void {
    const transferId = Number(msg.transferId) >>> 0
    const inc = this.incoming
    if (!inc || inc.transferId !== transferId) return
    if (!inc.started || inc.received !== inc.size) {
      this.abortIncoming(`Incomplete download (${formatBytes(inc.received)} of ${formatBytes(inc.size)})`, 'error', true)
      return
    }
    this.clearIncoming()
    try {
      const blob = new Blob(inc.chunks as BlobPart[], { type: inc.mime || 'application/octet-stream' })
      triggerBrowserDownload(blob, inc.name)
      toast(`Downloaded “${inc.name}” (${formatBytes(inc.size)})`, 'success', 3000)
      this.nostr.log('ok', 'files', `Downloaded “${inc.name}” (${formatBytes(inc.size)})`)
    } catch (err) {
      toast(`Could not save the file: ${describeError(err)}`, 'error')
    }
  }

  private onFileChunk(data: unknown): void {
    const inc = this.incoming
    if (!inc || !inc.started) return
    const frame = decodeFileChunk(data as ArrayBuffer | ArrayBufferView)
    if (!frame || frame.transferId !== inc.transferId) return
    if (frame.seq !== inc.expectedSeq) {
      this.abortIncoming('Transfer error: chunk order mismatch', 'error', true)
      return
    }
    const payload = frame.payload
    if (
      payload.byteLength === 0 ||
      payload.byteLength > FILE_CHUNK_SIZE ||
      inc.received + payload.byteLength > inc.size
    ) {
      this.abortIncoming('Transfer error: invalid chunk size', 'error', true)
      return
    }
    const copy = payload.slice()
    inc.chunks.push(copy)
    inc.received += copy.byteLength
    inc.expectedSeq++
    const now = Date.now()
    if (now - inc.lastUiAt >= 60 || inc.received >= inc.size) {
      inc.lastUiAt = now
      this.publishIncoming()
    }
  }

  private abortIncoming(message: string, level: 'error' | 'warning' = 'error', notifyHost = false): void {
    const inc = this.incoming
    this.clearIncoming()
    if (notifyHost && inc && this.dc && this.dc.readyState === 'open') {
      try {
        this.dc.send(JSON.stringify({ v: 1, type: 'file-cancel', transferId: inc.transferId }))
      } catch {
        /* ignore */
      }
    }
    toast(message, level)
  }

  // -------------------------------------------------------------------------
  // Local media
  // -------------------------------------------------------------------------

  async setTrack(slot: SlotName, enabled: boolean): Promise<void> {
    if (this.closed) return
    if (!this.slotTx[slot]) {
      toast(`${SLOT_LABELS[slot]} is not available in this Pub`, 'warning')
      return
    }
    if (enabled) await this.enableTrack(slot)
    else await this.disableTrack(slot)
  }

  private async enableTrack(slot: SlotName): Promise<void> {
    const st = this.state.localTracks[slot]
    const tx = this.slotTx[slot]
    if (!tx || this.localTracks[slot] || st.pending) return
    st.pending = true
    st.error = null
    try {
      const track = await acquireTrack(slot)
      if (this.closed) {
        stopTrack(track)
        return
      }
      await tx.sender.replaceTrack(track)
      const stream = new MediaStream([track])
      this.localTracks[slot] = { track, stream }
      if (slot === 'screen') {
        track.addEventListener('ended', () => {
          if (!this.closed && this.localTracks.screen?.track === track) void this.disableTrack('screen')
        })
      }
      st.active = true
      this.nostr.log('info', 'media', `${SLOT_LABELS[slot]} enabled`)
      this.refreshLocalTiles()
      this.sendSlotsState()
      this.emit('tracks', this.state.remoteTiles)
    } catch (err) {
      st.error = describeError(err)
      toast(`${SLOT_LABELS[slot]}: ${st.error}`, 'error')
    } finally {
      st.pending = false
    }
  }

  private async disableTrack(slot: SlotName): Promise<void> {
    const lt = this.localTracks[slot]
    delete this.localTracks[slot]
    const tx = this.slotTx[slot]
    if (tx) {
      try {
        await tx.sender.replaceTrack(null)
      } catch {
        /* ignore */
      }
    }
    if (lt) {
      stopTrack(lt.track)
      this.nostr.log('info', 'media', `${SLOT_LABELS[slot]} disabled`)
    }
    const st = this.state.localTracks[slot]
    st.active = false
    st.pending = false
    st.error = null
    this.refreshLocalTiles()
    this.sendSlotsState()
  }

  private refreshLocalTiles(): void {
    const tiles: MediaTile[] = []
    for (const slot of ['cam', 'screen'] as SlotName[]) {
      const lt = this.localTracks[slot]
      if (!lt) continue
      tiles.push({
        key: `local:${slot}`,
        kind: 'video',
        label: `${this.state.name} · ${SLOT_LABELS[slot]} (you)`,
        ownerName: this.state.name,
        slot,
        stream: lt.stream,
        local: true,
        trackMuted: lt.track.muted,
      })
    }
    this.state.localTiles = tiles
  }

  // -------------------------------------------------------------------------
  // Cleanup
  // -------------------------------------------------------------------------

  private async deleteAnswerPost(id: string, reason: string): Promise<void> {
    try {
      await this.nostr.deletePosts(
        { eventIds: [id], kinds: [KINDS.ANSWER], hashtag: this.state.hashtag, reason },
        'delete answer',
      )
    } catch (err) {
      this.nostr.log('warn', 'session', `Could not delete answer: ${describeError(err)}`)
    }
  }

  private async deleteAnswer(reason: string): Promise<void> {
    if (this.answerDeleted || !this.answerEventId) return
    this.answerDeleted = true
    this.state.answerDeleted = true
    await this.deleteAnswerPost(this.answerEventId, reason)
  }

  private clearTimers(): void {
    if (this.answerTimer !== null) {
      window.clearTimeout(this.answerTimer)
      this.answerTimer = null
    }
    if (this.disconnectTimer !== null) {
      window.clearTimeout(this.disconnectTimer)
      this.disconnectTimer = null
    }
  }

  private closeTransport(): void {
    if (this.unsub) {
      this.unsub()
      this.unsub = null
    }
    try {
      this.dc?.close()
    } catch {
      /* ignore */
    }
    this.dc = null
    if (this.pc) {
      this.pc.ontrack = null
      this.pc.ondatachannel = null
      this.pc.onconnectionstatechange = null
      try {
        this.pc.close()
      } catch {
        /* ignore */
      }
      this.pc = null
    }
    for (const slot of Object.keys(this.localTracks) as SlotName[]) {
      const lt = this.localTracks[slot]
      if (lt) stopTrack(lt.track)
      delete this.localTracks[slot]
      const st = this.state.localTracks[slot]
      st.active = false
      st.pending = false
    }
    for (const entry of this.remoteTiles.values()) stopTrack(entry.track)
    this.remoteTiles.clear()
    this.clearIncoming()
    this.state.sharedNodes = []
    this.slotTx = {}
    this.state.localTiles = []
    this.state.remoteTiles = []
  }

  private fail(reason: string): void {
    if (this.closed) return
    if (this.state.status === 'failed' || this.state.status === 'left') return
    this.state.status = 'failed'
    this.state.error = reason
    this.clearTimers()
    this.addSystemMessage(`Disconnected: ${reason}`)
    this.nostr.log('error', 'session', `Session failed: ${reason}`)
    void this.deleteAnswer('Session ended before connection')
    this.closeTransport()
    this.emit('failed', reason)
  }

  /** Tear down the session and delete any remaining answer post. */
  leave(): void {
    if (this.closed) return
    this.closed = true
    this.clearTimers()
    void this.deleteAnswer('Left session')
    this.closeTransport()
    this.state.status = 'left'
    this.emit('closed')
  }
}
