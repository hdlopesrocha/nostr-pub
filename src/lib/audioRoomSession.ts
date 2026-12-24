/**
 * One joined post audio conversation.
 *
 * - Nostr (existing relay/identity layer) carries room metadata, permission
 *   events, presence and encrypted WebRTC signaling (kind 20069).
 * - WebRTC data channels carry application-level AES-GCM encrypted PCM audio
 *   packets in a dynamic relay tree (parent/children assigned by
 *   audioTopology.ts). Relays forward ciphertext without decrypting it.
 * - Microphone capture starts only after an explicit enable/PTT action and
 *   audio is transmitted only when the participant has a valid speaker grant
 *   and push-to-talk / VAD decides to speak.
 */
import { reactive } from 'vue'
import type { Event } from 'nostr-tools'
import type { NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag, randomId, verifySignedEvent } from './protocol'
import { TIMINGS } from './timings'
import { completeIce, makePeerConnection } from './webrtc'
import {
  AUDIO_MARKERS,
  activeAudioRecording,
  activeGrantFor,
  applyAudioControlEvent,
  canRecordAudioRoom,
  buildAudioControlTemplate,
  buildAudioPresenceTemplate,
  buildAudioSignalTemplate,
  canTransmitAudio,
  createAudioControlState,
  isAudioPolicyAutoGrant,
  isParticipantRemoved,
  newAudioGrantId,
  newAudioRequestId,
  normalizeAudioRoomMetadata,
  normalizeAudioSignalPayload,
  parseAudioControlEvent,
  parseAudioPresenceEvent,
  parseAudioRoomEvent,
  parseAudioSignalEvent,
  pendingRequestsFor,
  policyRequiresPassword,
  requestProofIsValid,
  requestStatusForPubkey,
  roleForAudioPubkey,
  signSpeakingProof,
  speakingProofMessage,
  type AudioControlPayload,
  type AudioControlState,
  type AudioPresencePayload,
  type AudioRecordingState,
  type AudioRole,
  type AudioRoomMetadata,
  type AudioSignalPayload,
  type AudioSpeakRequest,
  type SpeakingPolicy,
} from './audioProtocol'
import {
  AUDIO_SAMPLE_RATE,
  AudioPacketDeduper,
  forwardAudioPacket,
  generateAudioMediaKey,
  importAudioMediaKeyHex,
  openAudioPacket,
  packAudioPacket,
  parseAudioPacketHeader,
  type AudioMediaKey,
} from './audioPackets'
import {
  VIDEO_MAX_CHUNKS,
  VIDEO_MAX_FRAME_BYTES,
  VideoPacketDeduper,
  concatVideoChunks,
  forwardVideoPacket,
  isVideoPacket,
  openVideoChunk,
  packVideoChunk,
  parseVideoPacketHeader,
  splitVideoFrame,
  type VideoFrameSnapshot,
  type VideoKind,
} from './videoFrames'
import { VideoCapturePipeline, describeVideoError } from './videoMedia'
import {
  localAudioTopology,
  planAudioTopology,
  type AudioTopologyAssignment,
  type AudioTopologyPlan,
} from './audioTopology'
import { AudioCapturePipeline, AudioPlaybackPipeline, describeMicrophoneError } from './audioMedia'
import { SpeakerActivityTracker, rmsDbFromPcm16 } from './audioActivity'
import { VoiceActivityDetector } from './vad'
import { pushNotification } from './notifications'
import { describeError } from './ui'

export type AudioParticipantConnection = 'local' | 'direct' | 'online'
export type AudioPcmFrameListener = (streamId: string, pcm: Int16Array, source: 'local' | 'remote') => void

export interface AudioSessionParticipant {
  pubkey: string
  name: string
  role: AudioRole
  self: boolean
  online: boolean
  /** Active speaker detected from real PCM audio energy (RMS + smoothing), never mic state alone. */
  speaking: boolean
  /** Latest measured audio level in dBFS (used by the live participant view meter). */
  levelDb: number
  micEnabled: boolean
  transmitting: boolean
  cameraEnabled: boolean
  screenSharing: boolean
  connection: AudioParticipantConnection
  parentId: string | null
  childrenIds: string[]
  depth: number
  health: number
  load: number
}

export interface AudioSessionTopology {
  rootId: string | null
  selfId: string
  parentId: string | null
  childrenIds: string[]
  neighborIds: string[]
  depth: number
  connections: number
  assignmentCount: number
  unassignedCount: number
  forwardingStreams: string[]
  healthy: boolean
}

export type AudioMicPermission = 'unknown' | 'granted' | 'denied' | 'unavailable'

export interface AudioSessionState {
  status: 'joining' | 'live' | 'left' | 'error'
  conversationId: string
  postEventId: string
  title: string
  hostPubkey: string
  policy: SpeakingPolicy
  metadata: AudioRoomMetadata
  myRole: AudioRole
  canSpeak: boolean
  request: AudioSpeakRequest | null
  participants: AudioSessionParticipant[]
  listeners: number
  speakers: number
  pendingRequests: AudioSpeakRequest[]
  micPermission: AudioMicPermission
  micEnabled: boolean
  micError: string | null
  audioMode: 'ptt' | 'vad'
  vadEnabled: boolean
  voiceActivityDetected: boolean
  transmitting: boolean
  pttHeld: boolean
  cameraEnabled: boolean
  cameraError: string | null
  screenSharing: boolean
  screenError: string | null
  mediaKeyReady: boolean
  topology: AudioSessionTopology
  recording: AudioRecordingState | null
  canRecord: boolean
  error: string | null
  joinedAt: number | null
}

export interface AudioSessionSnapshot {
  status: AudioSessionState['status']
  conversationId: string
  postEventId: string
  policy: SpeakingPolicy
  myRole: AudioRole
  canSpeak: boolean
  request: AudioSpeakRequest | null
  participants: AudioSessionParticipant[]
  listeners: number
  speakers: number
  pendingRequests: AudioSpeakRequest[]
  micPermission: AudioMicPermission
  micEnabled: boolean
  micError: string | null
  audioMode: 'ptt' | 'vad'
  vadEnabled: boolean
  voiceActivityDetected: boolean
  transmitting: boolean
  pttHeld: boolean
  cameraEnabled: boolean
  cameraError: string | null
  screenSharing: boolean
  screenError: string | null
  mediaKeyReady: boolean
  topology: AudioSessionTopology
  recording: AudioRecordingState | null
  canRecord: boolean
  connections: number
  error: string | null
}

export interface AudioSessionEvents extends Record<string, (...args: any[]) => void> {
  closed: () => void
  notification: (input: { title: string; body: string; kind?: 'speaking' | 'moderation' }) => void
  'video-frame': (frame: VideoFrameSnapshot) => void
}

interface ReassemblyEntry {
  chunks: Map<number, Uint8Array>
  chunkCount: number
  timestampMs: number
  updatedAt: number
}

interface PresenceEntry {
  payload: AudioPresencePayload
  eventCreatedAt: number
  lastSeenAt: number
}

interface PeerEntry {
  pubkey: string
  pc: RTCPeerConnection | null
  audioDc: RTCDataChannel | null
  controlDc: RTCDataChannel | null
  initiator: boolean
  connected: boolean
  createdAt: number
  lastOfferAt: number
  rttMs: number | null
  closed: boolean
}

const AUDIO_NAMESPACE = 'audio'

/** Audio duration represented by one PCM frame (16 kHz mono Int16). */
function audioFrameDurationMs(pcm: Int16Array): number {
  return pcm.length > 0 ? (pcm.length * 1000) / AUDIO_SAMPLE_RATE : 0
}

export class AudioRoomSession {
  readonly state: AudioSessionState
  private readonly nostr: NostrService
  private readonly hashtag: string
  private readonly name: string
  private metadata: AudioRoomMetadata
  private controlState: AudioControlState
  private readonly me: string
  private readonly isHost: boolean
  private mediaKey: AudioMediaKey | null = null
  private readonly packetDeduper = new AudioPacketDeduper()
  private readonly videoDeduper = new VideoPacketDeduper()
  private readonly videoReassembly = new Map<string, ReassemblyEntry>()
  private readonly videoSnapshots = new Map<string, VideoFrameSnapshot>()
  private readonly snapshotRevokeTimers = new Set<number>()
  private readonly pendingRevokeUrls = new Map<number, string>()
  private readonly remoteLastVideoAt = new Map<string, number>()
  private cameraPipeline: VideoCapturePipeline | null = null
  private screenPipeline: VideoCapturePipeline | null = null
  private cameraEnabled = false
  private screenSharing = false
  private cameraError: string | null = null
  private screenError: string | null = null
  private videoSeq = 0
  private readonly vad = new VoiceActivityDetector({ attackMs: 60, hangoverMs: 320 })
  private readonly activity = new SpeakerActivityTracker({
    activationDb: -42,
    releaseDb: -50,
    attackMs: 80,
    releaseMs: 450,
    smoothing: 0.35,
  })
  private readonly audioFrameListeners = new Set<AudioPcmFrameListener>()
  private readonly captureRef: { current: AudioCapturePipeline | null } = { current: null }
  private playback: AudioPlaybackPipeline | null = null
  private unsub: (() => void) | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null
  private refreshTimer: ReturnType<typeof setInterval> | null = null
  private readonly presence = new Map<string, PresenceEntry>()
  private readonly peers = new Map<string, PeerEntry>()
  private readonly seenEventIds = new Set<string>()
  private readonly remoteLastPacketAt = new Map<string, number>()
  private readonly keyOfferedTo = new Map<string, number>()
  private readonly keyRequestedAt = new Map<string, number>()
  private readonly autoGrantInFlight = new Set<string>()
  private readonly signalDedupe = new Set<string>()
  private lastPlan: AudioTopologyPlan | null = null
  private selfPresence: AudioPresencePayload
  private presenceSeq = 0
  private txSeq = 0
  private micEnabled = false
  private micPermission: AudioMicPermission = 'unknown'
  private micError: string | null = null
  private audioMode: 'ptt' | 'vad' = 'ptt'
  private vadEnabled = false
  private vadSpeaking = false
  private pttHeld = false
  private pttGeneration = 0
  private transmitting = false
  private joinedAt: number | null = null
  private closed = false
  private listeners = new Set<{ event: keyof AudioSessionEvents; cb: (...args: any[]) => void }>()
  private lastPresencePublishAt = 0
  private noKeyWarned = false
  private failureCount = 0

  private constructor(
    nostr: NostrService,
    metadata: AudioRoomMetadata,
    name: string,
    initialMediaKey?: AudioMediaKey,
  ) {
    this.nostr = nostr
    this.metadata = normalizeAudioRoomMetadata(metadata)
    this.controlState = createAudioControlState(this.metadata)
    this.me = nostr.pubkey.value.toLowerCase()
    this.isHost = this.me === this.metadata.hostPubkey
    this.hashtag = normalizeHashtag(nostr.hashtag.value)
    this.name = (name || 'Listener').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) || 'Listener'
    this.mediaKey = initialMediaKey ?? null
    this.selfPresence = {
      v: 1,
      type: 'audio-presence',
      conversationId: this.metadata.conversationId,
      pubkey: this.me,
      name: this.name,
      online: true,
      ts: Date.now(),
      seq: 0,
      maxChildren: this.initialMaxChildren(),
      load: 0,
      health: 1,
      parentId: null,
      depth: 0,
      micEnabled: false,
      transmitting: false,
      cameraEnabled: false,
      screenSharing: false,
    }
    this.state = reactive<AudioSessionState>({
      status: 'joining',
      conversationId: this.metadata.conversationId,
      postEventId: this.metadata.postEventId,
      title: this.metadata.title,
      hostPubkey: this.metadata.hostPubkey,
      policy: this.metadata.policy,
      metadata: this.metadata,
      myRole: roleForAudioPubkey(this.controlState, this.metadata, this.me),
      canSpeak: canTransmitAudio(this.controlState, this.metadata, this.me),
      request: null,
      participants: [],
      listeners: 0,
      speakers: 0,
      pendingRequests: [],
      micPermission: 'unknown',
      micEnabled: false,
      micError: null,
      audioMode: 'ptt',
      vadEnabled: false,
      voiceActivityDetected: false,
      transmitting: false,
      pttHeld: false,
      cameraEnabled: false,
      cameraError: null,
      screenSharing: false,
      screenError: null,
      mediaKeyReady: !!initialMediaKey,
      topology: {
        rootId: null,
        selfId: this.me,
        parentId: null,
        childrenIds: [],
        neighborIds: [],
        depth: 0,
        connections: 0,
        assignmentCount: 0,
        unassignedCount: 0,
        forwardingStreams: [],
        healthy: true,
      },
      recording: null,
      canRecord: false,
      error: null,
      joinedAt: null,
    })
  }

  static async create(
    nostr: NostrService,
    metadataInput: AudioRoomMetadata,
    options: { name?: string; initialMediaKey?: AudioMediaKey } = {},
  ): Promise<AudioRoomSession> {
    const metadata = normalizeAudioRoomMetadata(metadataInput)
    const me = nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    if (!metadata.live) throw new Error('This audio conversation has ended')
    if (isParticipantRemoved(createAudioControlState(metadata), me)) throw new Error('You were removed from this audio conversation')
    // Host creates the conversation media key; listeners obtain it through the
    // encrypted audio-signal key exchange from any participant who already has it.
    let initialKey = options.initialMediaKey
    if (me === metadata.hostPubkey && !initialKey) initialKey = await generateAudioMediaKey()
    return new AudioRoomSession(nostr, metadata, options.name?.trim() || 'Listener', initialKey)
  }

  on<K extends keyof AudioSessionEvents>(event: K, cb: AudioSessionEvents[K]): () => void {
    const entry = { event, cb: cb as (...args: any[]) => void }
    this.listeners.add(entry)
    return () => this.listeners.delete(entry)
  }

  emit<K extends keyof AudioSessionEvents>(event: K, ...args: Parameters<AudioSessionEvents[K]>): void {
    for (const entry of [...this.listeners]) {
      if (entry.event !== event) continue
      try {
        entry.cb(...args)
      } catch {
        /* listener failure must not break audio session */
      }
    }
  }

  private initialMaxChildren(): number {
    const isRoot = this.me === this.metadata.hostPubkey
    return isRoot ? 5 : 4
  }

  get metadataSnapshot(): AudioRoomMetadata {
    return JSON.parse(JSON.stringify(this.metadata))
  }

  get controlSnapshot(): AudioControlState {
    return JSON.parse(JSON.stringify(this.controlState))
  }

  async start(): Promise<void> {
    if (this.closed) return
    this.state.status = 'joining'
    this.state.error = null
    try {
      this.playback = new AudioPlaybackPipeline()
      void this.playback.ensure()
      this.unsub = this.nostr.subscribe(
        [
          { kinds: [KINDS.AUDIO_ROOM], authors: [this.metadata.hostPubkey], '#d': [this.metadata.conversationId], '#t': [this.hashtag] },
          { kinds: [KINDS.AUDIO_CONTROL], '#t': [this.hashtag], '#conv': [this.metadata.conversationId] },
          { kinds: [KINDS.AUDIO_PRESENCE], '#t': [this.hashtag], '#conv': [this.metadata.conversationId] },
          { kinds: [KINDS.SIGNAL], '#p': [this.me], '#t': [this.hashtag] },
        ],
        {
          onevent: (event) => {
            void this.onNostrEvent(event)
          },
          onclose: (reasons) => {
            if (!this.closed && reasons.length) this.nostr.log('warn', AUDIO_NAMESPACE, `Audio subscription closed on ${reasons.length} relay(s)`)
          },
        },
      )
      this.joinedAt = Date.now()
      this.state.joinedAt = this.joinedAt
      this.state.status = 'live'
      await this.publishPresence(true)
      if (!this.isHost && !this.mediaKey) this.scheduleKeyRequest()
      this.heartbeatTimer = setInterval(() => {
        void this.heartbeat()
      }, TIMINGS.audioHeartbeatMs)
      this.maintenanceTimer = setInterval(() => {
        this.maintenance()
      }, TIMINGS.audioMaintenanceMs)
      this.refreshTimer = setInterval(() => {
        this.refreshParticipants()
      }, 400)
      this.refreshState()
      this.nostr.log('info', AUDIO_NAMESPACE, `Joined audio conversation "${this.metadata.title}" as ${this.state.myRole}`)
    } catch (err) {
      this.state.status = 'error'
      this.state.error = describeError(err)
      await this.leave(false).catch(() => undefined)
      throw err
    }
  }

  private async onNostrEvent(event: Event): Promise<void> {
    if (this.closed) return
    if (this.seenEventIds.has(event.id)) return
    if (!hasHashtag(event, this.hashtag) && event.kind !== KINDS.SIGNAL) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    this.seenEventIds.add(event.id)
    if (this.seenEventIds.size > 1200) {
      const first = this.seenEventIds.values().next().value
      if (first !== undefined) this.seenEventIds.delete(first)
    }
    if (event.kind === KINDS.AUDIO_ROOM) {
      const meta = parseAudioRoomEvent(event)
      if (!meta || meta.conversationId !== this.metadata.conversationId) return
      this.applyMetadata(meta)
      return
    }
    if (event.kind === KINDS.AUDIO_CONTROL) {
      const record = parseAudioControlEvent(event)
      if (!record || record.payload.conversationId !== this.metadata.conversationId) return
      if (applyAudioControlEvent(this.controlState, record, this.metadata)) this.onControlApplied(record)
      return
    }
    if (event.kind === KINDS.AUDIO_PRESENCE) {
      const payload = parseAudioPresenceEvent(event)
      if (!payload || payload.conversationId !== this.metadata.conversationId) return
      if (payload.pubkey === this.me) return
      this.onPresence(payload, event.created_at * 1000)
      return
    }
    if (event.kind === KINDS.SIGNAL) {
      const signal = parseAudioSignalEvent(event)
      if (!signal || signal.recipient !== this.me) return
      const ageMs = Math.abs(Date.now() - event.created_at * 1000)
      if (ageMs > 180_000) return
      if (this.signalDedupe.has(event.id)) return
      this.signalDedupe.add(event.id)
      if (this.signalDedupe.size > 600) {
        const first = this.signalDedupe.values().next().value
        if (first !== undefined) this.signalDedupe.delete(first)
      }
      try {
        const plaintext = this.nostr.decryptDm(event.pubkey, signal.ciphertext)
        const payload = normalizeAudioSignalPayload(JSON.parse(plaintext))
        if (payload.senderPubkey !== event.pubkey.toLowerCase()) return
        if (payload.recipientPubkey !== this.me) return
        if (payload.conversationId !== this.metadata.conversationId) return
        if (Math.abs(Date.now() - payload.at) > 180_000) return
        await this.handleSignal(payload)
      } catch (err) {
        this.nostr.log('warn', AUDIO_NAMESPACE, `Ignored invalid encrypted audio signal: ${describeError(err)}`)
      }
    }
  }

  applyMetadata(input: AudioRoomMetadata): void {
    const incoming = normalizeAudioRoomMetadata(input)
    if (incoming.conversationId !== this.metadata.conversationId) return
    if (incoming.updatedAt < this.metadata.updatedAt) return
    const authChanged = incoming.authVersion !== this.metadata.authVersion || incoming.policy !== this.metadata.policy
    const wasLive = this.metadata.live
    this.metadata = incoming
    this.state.metadata = incoming
    this.state.policy = incoming.policy
    this.state.title = incoming.title
    if (authChanged) {
      const seen = { ...this.controlState.seenEventIds }
      this.controlState = createAudioControlState(incoming)
      this.controlState.seenEventIds = seen
      this.autoGrantInFlight.clear()
    } else if (JSON.stringify(incoming.moderators) !== JSON.stringify(this.controlState.moderators)) {
      this.controlState.moderators = [...incoming.moderators]
    }
    this.refreshState()
    if (!incoming.live && wasLive && !this.isHost) {
      this.notify('Audio conversation ended', 'The Pub Host ended this audio conversation.', 'speaking')
      void this.leave()
    }
  }

  private onPresence(payload: AudioPresencePayload, eventCreatedAt: number): void {
    const pubkey = payload.pubkey.toLowerCase()
    if (isParticipantRemoved(this.controlState, pubkey)) {
      this.presence.delete(pubkey)
      return
    }
    const existing = this.presence.get(pubkey)
    if (existing && (payload.seq < existing.payload.seq || (payload.seq === existing.payload.seq && eventCreatedAt <= existing.eventCreatedAt))) {
      return
    }
    if (!payload.online) {
      this.presence.delete(pubkey)
      this.activity.clear(pubkey)
      this.clearVideoForStream(pubkey)
      const peer = this.peers.get(pubkey)
      if (peer) this.closePeer(pubkey, 'peer left')
      this.recomputeTopology()
      this.refreshParticipants()
      return
    }
    this.presence.set(pubkey, { payload, eventCreatedAt, lastSeenAt: Date.now() })
    if (!existing) {
      this.nostr.log('info', AUDIO_NAMESPACE, `${payload.name} joined the audio conversation`)
      if (this.mediaKey) void this.sendKeyOfferIfNeeded(pubkey)
      else if (!this.isHost) this.scheduleKeyRequest()
      // Ephemeral presence is not stored by relays: announce ourselves so the newcomer learns about us too.
      void this.publishPresence(true)
    }
    this.recomputeTopology()
    this.refreshParticipants()
  }

  private notify(title: string, body: string, kind: 'speaking' | 'moderation' = 'speaking'): void {
    this.emit('notification', { title, body, kind })
  }

  private onControlApplied(record: { eventId: string; eventCreatedAt: number; payload: AudioControlPayload }): void {
    const action = record.payload.action
    const actor = record.payload.actorPubkey
    const target = record.payload.targetPubkey?.toLowerCase() ?? actor
    const actorName = this.displayNameFor(actor)
    if (action === 'speak-request') {
      if (this.isModerator()) {
        this.notify('Speaking request', `${actorName} requested to speak.`, 'speaking')
        pushNotification({
          id: `audio-req:${record.payload.requestId}`,
          kind: 'speaking',
          title: 'Request to speak',
          body: `${actorName} asked to speak in “${this.metadata.title}”.`,
          href: '#/social',
        })
        if (isAudioPolicyAutoGrant(this.metadata.policy) && record.payload.requestId) {
          void this.autoGrantRequest(record.payload.requestId)
        }
      }
    } else if (action === 'speak-grant') {
      if (target === this.me) {
        this.notify('You can speak now', `Your speaking request in “${this.metadata.title}” was approved.`, 'speaking')
        pushNotification({
          id: `audio-grant:${record.payload.grantId}`,
          kind: 'speaking',
          title: 'Request to speak approved',
          body: `You can now enable your microphone in “${this.metadata.title}”.`,
          href: '#/social',
        })
      } else if (this.isModerator()) {
        this.notify('Speaker approved', `${this.displayNameFor(target)} can now speak.`, 'moderation')
      }
    } else if (action === 'speak-reject') {
      if (target === this.me) {
        this.notify('Speaking request declined', record.payload.reason || 'The moderator declined your request to speak.', 'speaking')
        pushNotification({
          id: `audio-reject:${record.payload.requestId}`,
          kind: 'speaking',
          title: 'Request to speak declined',
          body: record.payload.reason || `Your request in “${this.metadata.title}” was declined.`,
          href: '#/social',
        })
      }
    } else if (action === 'speak-revoke') {
      if (target === this.me) {
        this.notify('Speaking permission revoked', 'Your permission to transmit audio was revoked. Microphone stopped.', 'moderation')
        pushNotification({
          id: `audio-revoke:${record.eventId}`,
          kind: 'moderation',
          title: 'Speaking permission revoked',
          body: `Your microphone was stopped in “${this.metadata.title}”.`,
          href: '#/social',
        })
      } else if (this.isModerator()) {
        this.notify('Speaker revoked', `${this.displayNameFor(target)} can no longer speak.`, 'moderation')
      }
    } else if (action === 'participant-remove') {
      if (target === this.me) {
        pushNotification({
          id: `audio-remove:${record.eventId}`,
          kind: 'moderation',
          title: 'Removed from audio conversation',
          body: `A moderator removed you from “${this.metadata.title}”.`,
          href: '#/social',
        })
        this.state.error = 'A moderator removed you from this audio conversation.'
        void this.leave()
        return
      } else if (this.isModerator()) {
        this.notify('Participant removed', `${this.displayNameFor(target)} was removed from the audio conversation.`, 'moderation')
      }
    } else if (action === 'recording-start') {
      if (actor !== this.me) {
        this.notify('Recording started', `${actorName} started recording “${this.metadata.title}”. Everyone in the conversation can see the recording indicator.`, 'moderation')
        pushNotification({
          id: `audio-rec-start:${record.payload.recordingId}`,
          kind: 'moderation',
          title: 'Conversation recording started',
          body: `${actorName} started recording “${this.metadata.title}”.`,
          href: '#/social',
        })
      }
    } else if (action === 'recording-stop') {
      const rec = this.controlState.recording
      const stopperName = rec ? this.displayNameFor(rec.stoppedBy ?? actor) : actorName
      if (actor !== this.me) {
        this.notify('Recording stopped', `${stopperName} stopped recording “${this.metadata.title}”.`, 'moderation')
      }
    }
    this.refreshState()
  }

  private async autoGrantRequest(requestId: string): Promise<void> {
    if (this.autoGrantInFlight.has(requestId) || !this.isModerator()) return
    const req = this.controlState.requests[requestId]
    if (!req || req.status !== 'pending') return
    if (policyRequiresPassword(this.metadata.policy) && !requestProofIsValid(req, this.metadata)) return
    this.autoGrantInFlight.add(requestId)
    try {
      await this.approveSpeak(requestId)
    } catch {
      /* another moderator may have approved first; refresh state reflects it */
    } finally {
      this.autoGrantInFlight.delete(requestId)
    }
  }

  private displayNameFor(pubkey: string): string {
    const pk = pubkey.toLowerCase()
    if (pk === this.me) return this.name
    return this.presence.get(pk)?.payload.name || `${pk.slice(0, 8)}…`
  }

  private isModerator(): boolean {
    return this.me === this.metadata.hostPubkey || this.controlState.moderators.includes(this.me)
  }

  private canSpeakNow(): boolean {
    return canTransmitAudio(this.controlState, this.metadata, this.me)
  }

  private isOnlineParticipant(pubkey: string): boolean {
    const pk = pubkey.toLowerCase()
    if (pk === this.me) return true
    return this.presence.has(pk) || pk === this.metadata.hostPubkey
  }

  private refreshState(): void {
    const canSpeak = this.canSpeakNow()
    const role = roleForAudioPubkey(this.controlState, this.metadata, this.me)
    this.state.policy = this.metadata.policy
    this.state.metadata = this.metadata
    this.state.myRole = role
    this.state.canSpeak = canSpeak
    this.state.request = requestStatusForPubkey(this.controlState, this.me)
    this.state.pendingRequests = pendingRequestsFor(this.controlState, this.metadata).map((r) => ({ ...r }))
    this.state.mediaKeyReady = !!this.mediaKey
    const activeRecording = activeAudioRecording(this.controlState)
    this.state.recording = activeRecording ? { ...activeRecording } : null
    this.state.canRecord = this.canRecord()
    if (!canSpeak && (this.transmitting || this.pttHeld || this.vadEnabled || this.micEnabled)) {
      this.pttHeld = false
      this.vadEnabled = false
      this.vadSpeaking = false
      this.stopCapture()
      this.stopTransmitting()
    }
    if (!canSpeak && (this.cameraEnabled || this.screenSharing || this.cameraPipeline || this.screenPipeline)) {
      this.stopVideoCapture()
    }
    this.refreshParticipants()
  }

  private refreshParticipants(): void {
    const now = Date.now()
    const list: AudioSessionParticipant[] = []
    const seen = new Set<string>()
    const add = (pubkey: string, name: string, health: number, load: number) => {
      const pk = pubkey.toLowerCase()
      if (seen.has(pk)) return
      if (isParticipantRemoved(this.controlState, pk)) return
      seen.add(pk)
      const assignment = this.lastPlan?.assignments[pk]
      const role = roleForAudioPubkey(this.controlState, this.metadata, pk, now)
      const activity = this.activity.snapshot(pk, now)
      const presence = this.presence.get(pk)?.payload
      const micEnabled = pk === this.me ? this.micEnabled : presence?.micEnabled === true
      const transmitting = pk === this.me ? this.transmitting : presence?.transmitting === true
      const cameraEnabled = pk === this.me ? this.cameraEnabled : presence?.cameraEnabled === true
      const screenSharing = pk === this.me ? this.screenSharing : presence?.screenSharing === true
      // For the local participant, audio energy only counts as active speaking
      // while they are actually transmitting (or authorized to transmit right now).
      const localActive = pk !== this.me || this.transmitting || this.shouldTransmitNow()
      const speaking = activity.speaking && localActive
      const connection: AudioParticipantConnection =
        pk === this.me ? 'local' : this.peers.get(pk)?.connected ? 'direct' : 'online'
      list.push({
        pubkey: pk,
        name,
        role,
        self: pk === this.me,
        online: true,
        speaking,
        levelDb: activity.levelDb,
        micEnabled,
        transmitting,
        cameraEnabled,
        screenSharing,
        connection,
        parentId: assignment?.parentId ?? null,
        childrenIds: assignment ? assignment.children.filter((c) => this.isOnlineParticipant(c) || c === this.me) : [],
        depth: assignment?.depth ?? 0,
        health,
        load,
      })
    }
    add(this.me, this.name, this.selfPresence.health, this.selfPresence.load)
    for (const [pubkey, entry] of this.presence) {
      if (now - entry.lastSeenAt > TIMINGS.audioPresenceTtlMs) continue
      add(pubkey, entry.payload.name, entry.payload.health, entry.payload.load)
    }
    list.sort((a, b) => {
      const rank = (role: AudioRole) => (role === 'creator' ? 0 : role === 'moderator' ? 1 : role === 'speaker' ? 2 : 3)
      return rank(a.role) - rank(b.role) || Number(b.self) - Number(a.self) || a.pubkey.localeCompare(b.pubkey)
    })
    this.state.participants = list
    this.state.listeners = list.filter((p) => p.role === 'listener').length
    this.state.speakers = list.filter((p) => p.role !== 'listener').length
    this.state.pendingRequests = pendingRequestsFor(this.controlState, this.metadata).map((r) => ({ ...r }))
  }

  private computeHealth(): number {
    // Stable coarse metric for deterministic topology consensus across peers:
    // healthy peers advertise 1; repeated connection failures lower capacity in steps.
    const connected = [...this.peers.values()].filter((p) => p.connected)
    const rtts = connected.map((p) => p.rttMs).filter((v): v is number => typeof v === 'number')
    const avgRtt = rtts.length ? rtts.reduce((a, b) => a + b, 0) / rtts.length : 0
    let health = Math.max(0.35, 1 - Math.min(3, this.failureCount) * 0.2)
    if (avgRtt > 600) health = Math.min(health, 0.7)
    return health
  }

  private activeForwardedStreams(): string[] {
    const now = Date.now()
    const list: string[] = []
    for (const [pubkey, ts] of this.remoteLastPacketAt) {
      if (now - ts < 1500 && pubkey !== this.me) list.push(pubkey)
    }
    for (const [key, ts] of this.remoteLastVideoAt) {
      if (now - ts < 2500 && !key.startsWith(`${this.me}:`)) list.push(key)
    }
    return [...new Set(list)].sort()
  }

  private async publishPresence(force = false): Promise<void> {
    if (this.closed || this.state.status !== 'live') return
    const now = Date.now()
    if (!force && now - this.lastPresencePublishAt < Math.min(1500, TIMINGS.audioHeartbeatMs / 2)) return
    this.lastPresencePublishAt = now
    const local = this.lastPlan ? localAudioTopology(this.lastPlan, this.me) : null
    const forwarding = this.activeForwardedStreams()
    this.selfPresence = {
      v: 1,
      type: 'audio-presence',
      conversationId: this.metadata.conversationId,
      pubkey: this.me,
      name: this.name,
      online: true,
      ts: now,
      seq: ++this.presenceSeq,
      maxChildren: this.initialMaxChildren(),
      load: Math.min(32, forwarding.length),
      health: this.computeHealth(),
      parentId: local?.parentId ?? null,
      depth: local?.depth ?? 0,
      micEnabled: this.micEnabled,
      transmitting: this.transmitting,
      cameraEnabled: this.cameraEnabled,
      screenSharing: this.screenSharing,
    }
    const template = buildAudioPresenceTemplate(
      {
        conversationId: this.selfPresence.conversationId,
        pubkey: this.selfPresence.pubkey,
        name: this.selfPresence.name,
        online: true,
        ts: this.selfPresence.ts,
        seq: this.selfPresence.seq,
        maxChildren: this.selfPresence.maxChildren,
        load: this.selfPresence.load,
        health: this.selfPresence.health,
        parentId: this.selfPresence.parentId,
        depth: this.selfPresence.depth,
        micEnabled: this.selfPresence.micEnabled,
        transmitting: this.selfPresence.transmitting,
        cameraEnabled: this.selfPresence.cameraEnabled,
        screenSharing: this.selfPresence.screenSharing,
      },
      { hashtag: this.hashtag },
    )
    const event = this.nostr.sign(template)
    this.seenEventIds.add(event.id)
    const res = await this.nostr.publishSigned(event, `audio presence ${this.metadata.title.slice(0, 24)}`)
    if (res.ok === 0) this.nostr.log('warn', AUDIO_NAMESPACE, 'No relay accepted audio presence')
  }

  private scheduleKeyRequest(): void {
    if (this.closed || this.mediaKey) return
    const candidates = [...this.presence.keys()].sort((a, b) => {
      if (a === this.metadata.hostPubkey) return -1
      if (b === this.metadata.hostPubkey) return 1
      return a.localeCompare(b)
    })
    const target = candidates[0]
    if (!target) return
    const last = this.keyRequestedAt.get(target) ?? 0
    if (Date.now() - last < 2500) return
    this.keyRequestedAt.set(target, Date.now())
    void this.sendSignal(target, { kind: 'key-request' }).catch(() => undefined)
  }

  private async sendKeyOfferIfNeeded(pubkey: string): Promise<void> {
    if (!this.mediaKey || this.closed) return
    const target = pubkey.toLowerCase()
    if (target === this.me || isParticipantRemoved(this.controlState, target)) return
    if (!this.isOnlineParticipant(target)) return
    const last = this.keyOfferedTo.get(target) ?? 0
    if (Date.now() - last < 3000) return
    this.keyOfferedTo.set(target, Date.now())
    try {
      await this.sendSignal(target, { kind: 'key-offer', mediaKey: this.rawMediaKeyHex() })
    } catch {
      /* best effort; target can request the key again */
    }
  }

  private rawMediaKeyHex(): string {
    if (!this.mediaKey) return ''
    let out = ''
    for (const b of this.mediaKey.raw) out += b.toString(16).padStart(2, '0')
    return out
  }

  private async sendSignal(
    recipient: string,
    fields: { kind: AudioSignalPayload['kind']; sdp?: AudioSignalPayload['sdp']; mediaKey?: string },
  ): Promise<void> {
    if (this.closed) return
    const now = Date.now()
    const payload = normalizeAudioSignalPayload({
      v: 1,
      type: 'audio-signal',
      conversationId: this.metadata.conversationId,
      kind: fields.kind,
      senderPubkey: this.me,
      recipientPubkey: recipient,
      ...(fields.sdp ? { sdp: fields.sdp } : {}),
      ...(fields.mediaKey ? { mediaKey: fields.mediaKey } : {}),
      at: now,
      nonce: `sig_${randomId(6)}`,
    })
    const ciphertext = this.nostr.encryptDm(recipient, JSON.stringify(payload))
    const template = buildAudioSignalTemplate(ciphertext, {
      recipient,
      hashtag: this.hashtag,
      conversationId: this.metadata.conversationId,
    })
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `audio ${fields.kind}→${recipient.slice(0, 8)}…`)
    if (res.ok === 0) throw new Error('No relay accepted the audio signaling message')
  }

  private async handleSignal(payload: AudioSignalPayload): Promise<void> {
    const from = payload.senderPubkey.toLowerCase()
    if (from === this.me) return
    if (isParticipantRemoved(this.controlState, from)) return
    if (!this.isOnlineParticipant(from)) return
    if (payload.kind === 'key-request') {
      await this.sendKeyOfferIfNeeded(from)
      return
    }
    if (payload.kind === 'key-offer') {
      if (!payload.mediaKey) return
      if (this.mediaKey) {
        if (this.rawMediaKeyHex() === payload.mediaKey) return
        if (from !== this.metadata.hostPubkey) return
      }
      try {
        this.mediaKey = await importAudioMediaKeyHex(payload.mediaKey)
        this.state.mediaKeyReady = true
        this.state.micError = null
        this.noKeyWarned = false
        this.nostr.log('ok', AUDIO_NAMESPACE, 'Received end-to-end audio media key via encrypted Nostr signal')
      } catch {
        /* invalid key ignored */
      }
      return
    }
    if (payload.kind === 'offer') {
      if (!payload.sdp) return
      const existing = this.peers.get(from)
      if (existing && (existing.connected || (existing.createdAt && !existing.closed && this.me < from))) {
        // Deterministic initiator is the lower pubkey; ignore colliding offers.
        return
      }
      if (existing?.pc) this.closePeer(from, 'replaced by incoming offer')
      const entry = this.createPeerEntry(from, false)
      try {
        const pc = entry.pc as RTCPeerConnection
        await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp.sdp })
        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        await completeIce(pc, TIMINGS.iceGatherMs)
        if (entry.closed || !pc.localDescription?.sdp) return
        await this.sendSignal(from, { kind: 'answer', sdp: { type: 'answer', sdp: pc.localDescription.sdp } })
      } catch (err) {
        this.nostr.log('warn', AUDIO_NAMESPACE, `Could not answer audio peer ${from.slice(0, 8)}…: ${describeError(err)}`)
        this.closePeer(from, 'answer failed')
      }
      return
    }
    if (payload.kind === 'answer') {
      if (!payload.sdp) return
      const entry = this.peers.get(from)
      if (!entry?.pc || entry.closed || entry.pc.remoteDescription) return
      try {
        await entry.pc.setRemoteDescription({ type: 'answer', sdp: payload.sdp.sdp })
      } catch (err) {
        this.nostr.log('warn', AUDIO_NAMESPACE, `Could not apply audio answer from ${from.slice(0, 8)}…: ${describeError(err)}`)
        this.closePeer(from, 'invalid answer')
      }
    }
  }

  private createPeerEntry(pubkey: string, initiator: boolean): PeerEntry {
    const normalized = pubkey.toLowerCase()
    const pc = makePeerConnection(this.nostr.iceServers.value)
    const entry: PeerEntry = {
      pubkey: normalized,
      pc,
      audioDc: null,
      controlDc: null,
      initiator,
      connected: false,
      createdAt: Date.now(),
      lastOfferAt: 0,
      rttMs: null,
      closed: false,
    }
    this.peers.set(normalized, entry)
    pc.ondatachannel = (ev) => {
      if (entry.closed) return
      if (ev.channel.label === 'npub-audio') this.attachAudioDc(entry, ev.channel)
      else if (ev.channel.label === 'npub-control') this.attachControlDc(entry, ev.channel)
    }
    pc.onconnectionstatechange = () => {
      if (entry.closed || this.closed) return
      const cs = pc.connectionState
      if (cs === 'connected') {
        if (!entry.connected) {
          entry.connected = true
          this.nostr.log('info', AUDIO_NAMESPACE, `Audio tree peer connected: ${this.displayNameFor(normalized)} (${initiator ? 'out' : 'in'})`)
          this.sendControl(entry, { v: 1, type: 'ping', ts: Date.now() })
          this.updateTopologyConnections()
          this.refreshParticipants()
          this.recomputeTopology()
        }
      } else if (cs === 'failed' || cs === 'closed') {
        this.closePeer(normalized, cs)
      } else if (cs === 'disconnected') {
        // Allow a brief grace period, then close and let failover re-route.
        setTimeout(() => {
          if (!entry.closed && pc.connectionState !== 'connected') this.closePeer(normalized, 'disconnected')
        }, 2500)
      }
    }
    if (initiator) {
      const audioDc = pc.createDataChannel('npub-audio', { ordered: false, maxRetransmits: 0 })
      const controlDc = pc.createDataChannel('npub-control', { ordered: true })
      this.attachAudioDc(entry, audioDc)
      this.attachControlDc(entry, controlDc)
    }
    return entry
  }

  private attachAudioDc(entry: PeerEntry, dc: RTCDataChannel): void {
    entry.audioDc = dc
    try {
      dc.binaryType = 'arraybuffer'
    } catch {
      /* ignore */
    }
    dc.onmessage = (ev) => {
      if (entry.closed || this.closed) return
      if (ev.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(ev.data)
        if (isVideoPacket(bytes)) this.onVideoPacket(entry.pubkey, bytes)
        else this.onAudioPacket(entry.pubkey, bytes)
      }
    }
    dc.onclose = () => {
      if (!entry.closed && entry.connected) this.closePeer(entry.pubkey, 'audio channel closed')
    }
  }

  private attachControlDc(entry: PeerEntry, dc: RTCDataChannel): void {
    entry.controlDc = dc
    dc.onopen = () => {
      this.sendControl(entry, { v: 1, type: 'ping', ts: Date.now() })
    }
    dc.onmessage = (ev) => {
      if (entry.closed || this.closed || typeof ev.data !== 'string') return
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(ev.data) as Record<string, unknown>
      } catch {
        return
      }
      if (msg.type === 'ping' && typeof msg.ts === 'number') {
        this.sendControl(entry, { v: 1, type: 'pong', ts: msg.ts })
      } else if (msg.type === 'pong' && typeof msg.ts === 'number') {
        const rtt = Math.max(0, Date.now() - msg.ts)
        entry.rttMs = entry.rttMs === null ? rtt : Math.round(entry.rttMs * 0.7 + rtt * 0.3)
      }
    }
    dc.onclose = () => {
      if (!entry.closed && entry.connected) this.closePeer(entry.pubkey, 'control channel closed')
    }
  }

  private sendControl(entry: PeerEntry, message: Record<string, unknown>): void {
    if (entry.closed || !entry.controlDc || entry.controlDc.readyState !== 'open') return
    try {
      entry.controlDc.send(JSON.stringify(message))
    } catch {
      /* best effort */
    }
  }

  private closePeer(pubkey: string, reason = 'closed'): void {
    const key = pubkey.toLowerCase()
    const entry = this.peers.get(key)
    if (!entry) return
    if (!['topology changed', 'peer left', 'presence expired', 'leaving', 'replaced by incoming offer'].includes(reason)) {
      this.failureCount = Math.min(5, this.failureCount + 1)
    }
    entry.closed = true
    entry.connected = false
    this.peers.delete(key)
    try {
      entry.audioDc?.close()
    } catch {
      /* ignore */
    }
    try {
      entry.controlDc?.close()
    } catch {
      /* ignore */
    }
    try {
      entry.pc?.close()
    } catch {
      /* ignore */
    }
    this.updateTopologyConnections()
    if (!this.closed && this.state.status === 'live') {
      this.nostr.log('info', AUDIO_NAMESPACE, `Audio peer ${key.slice(0, 8)}… closed (${reason})`)
      this.recomputeTopology()
    }
  }

  private updateTopologyConnections(): void {
    const connections = [...this.peers.values()].filter((p) => p.connected).length
    this.state.topology.connections = connections
    this.state.topology.forwardingStreams = this.activeForwardedStreams()
  }

  private recomputeTopology(): void {
    if (this.closed) return
    const now = Date.now()
    for (const [pubkey, entry] of [...this.presence]) {
      if (now - entry.lastSeenAt > TIMINGS.audioPresenceTtlMs) {
        this.presence.delete(pubkey)
        this.clearVideoForStream(pubkey)
        const peer = this.peers.get(pubkey)
        if (peer) this.closePeer(pubkey, 'presence expired')
      }
    }
    const nodes = [
      {
        pubkey: this.me,
        online: true,
        health: this.selfPresence.health,
        load: this.selfPresence.load,
        maxChildren: this.selfPresence.maxChildren,
      },
      ...[...this.presence.values()]
        .filter((entry) => now - entry.lastSeenAt <= TIMINGS.audioPresenceTtlMs && !isParticipantRemoved(this.controlState, entry.payload.pubkey))
        .map((entry) => ({
          pubkey: entry.payload.pubkey,
          online: true,
          health: entry.payload.health,
          load: entry.payload.load,
          maxChildren: entry.payload.maxChildren,
        })),
    ]
    const plan = planAudioTopology(nodes, {
      hostPubkey: this.metadata.hostPubkey,
      maxDepth: 8,
      defaultMaxChildren: 4,
    })
    this.lastPlan = plan
    const local = localAudioTopology(plan, this.me)
    const desired = new Set(local.neighborIds)
    for (const [pubkey, entry] of [...this.peers]) {
      if (!desired.has(pubkey)) this.closePeer(pubkey, 'topology changed')
      if (!entry.closed && !this.presence.has(pubkey) && pubkey !== this.me) this.closePeer(pubkey, 'not online')
    }
    this.state.topology = {
      rootId: local.rootId,
      selfId: this.me,
      parentId: local.parentId,
      childrenIds: local.childrenIds,
      neighborIds: local.neighborIds,
      depth: local.depth,
      connections: [...this.peers.values()].filter((p) => p.connected).length,
      assignmentCount: local.assignmentCount,
      unassignedCount: local.unassignedCount,
      forwardingStreams: this.activeForwardedStreams(),
      healthy: this.computeHealth() > 0.35,
    }
    for (const neighbor of local.neighborIds) {
      if (!this.presence.has(neighbor)) continue
      const existing = this.peers.get(neighbor)
      if (existing && !existing.closed) continue
      if (this.me < neighbor) {
        void this.initiateAudioOffer(neighbor)
      }
      // The lexicographically higher peer waits for the offer; maintenance retries/re-initiates after failures.
    }
    this.refreshParticipants()
  }

  private async initiateAudioOffer(pubkey: string): Promise<void> {
    if (this.closed || isParticipantRemoved(this.controlState, pubkey)) return
    const existing = this.peers.get(pubkey)
    if (existing && !existing.closed) return
    const entry = this.createPeerEntry(pubkey, true)
    try {
      const pc = entry.pc as RTCPeerConnection
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      await completeIce(pc, TIMINGS.iceGatherMs)
      if (entry.closed || this.closed) return
      if (!pc.localDescription?.sdp) throw new Error('No local audio SDP offer')
      entry.lastOfferAt = Date.now()
      await this.sendSignal(pubkey, { kind: 'offer', sdp: { type: 'offer', sdp: pc.localDescription.sdp } })
    } catch (err) {
      this.nostr.log('warn', AUDIO_NAMESPACE, `Could not offer audio connection to ${pubkey.slice(0, 8)}…: ${describeError(err)}`)
      this.closePeer(pubkey, 'offer failed')
    }
  }

  private maintenance(): void {
    if (this.closed || this.state.status !== 'live') return
    const now = Date.now()
    // Presence TTL + automatic failover/rebalancing when peers disappear.
    let presenceChanged = false
    for (const [pubkey, entry] of [...this.presence]) {
      if (now - entry.lastSeenAt > TIMINGS.audioPresenceTtlMs) {
        this.presence.delete(pubkey)
        this.clearVideoForStream(pubkey)
        this.closePeer(pubkey, 'presence expired')
        presenceChanged = true
      }
    }
    this.cleanupVideoReassembly()
    if (presenceChanged) this.recomputeTopology()
    // Retry connections that never established.
    if (this.lastPlan) {
      const local = localAudioTopology(this.lastPlan, this.me)
      for (const neighbor of local.neighborIds) {
        const entry = this.peers.get(neighbor)
        if (entry && !entry.closed) {
          if (!entry.connected && now - entry.createdAt > TIMINGS.audioConnectTimeoutMs) {
            this.closePeer(neighbor, 'connection timeout')
            if (this.me < neighbor) void this.initiateAudioOffer(neighbor)
          }
        } else if (this.me < neighbor && this.presence.has(neighbor)) {
          void this.initiateAudioOffer(neighbor)
        }
      }
    }
    if (!this.mediaKey && !this.isHost) this.scheduleKeyRequest()
    this.updateTopologyConnections()
    this.refreshParticipants()
  }

  private async heartbeat(): Promise<void> {
    if (this.closed || this.state.status !== 'live') return
    await this.publishPresence(true).catch(() => undefined)
  }

  private onAudioPacket(fromPubkey: string, bytes: Uint8Array): void {
    if (this.closed) return
    const header = parseAudioPacketHeader(bytes)
    if (!header) return
    const streamId = header.streamId
    if (streamId === this.me) return // own echo / routing loop
    if (!this.isAuthorizedStream(streamId)) return
    if (!this.isOnlineParticipant(streamId) && streamId !== fromPubkey) return
    if (!this.packetDeduper.accept(streamId, header.seq)) return
    this.remoteLastPacketAt.set(streamId, Date.now())
    // Forward ciphertext only; relay never needs the media decryption key here.
    const forwarded = forwardAudioPacket(bytes)
    if (forwarded) {
      for (const peer of this.peers.values()) {
        if (!peer.connected || peer.closed) continue
        if (peer.pubkey === fromPubkey || peer.pubkey === streamId) continue
        const dc = peer.audioDc
        if (!dc || dc.readyState !== 'open') continue
        try {
          dc.send(forwarded.slice().buffer)
        } catch {
          /* channel closing */
        }
      }
    }
    const key = this.mediaKey
    if (!key) {
      if (!this.noKeyWarned && !this.isHost) {
        this.noKeyWarned = true
        this.state.micError = 'Waiting for the end-to-end audio key from another participant…'
      }
      return
    }
    void openAudioPacket(bytes, key.cryptoKey).then((opened) => {
      if (!opened || this.closed) return
      const now = Date.now()
      this.activity.noteFrame(opened.streamId, rmsDbFromPcm16(opened.pcm), now, audioFrameDurationMs(opened.pcm))
      this.emitAudioFrame(opened.streamId, opened.pcm, 'remote')
      this.playback?.push(opened.streamId, opened.pcm, opened.timestampMs)
    })
  }

  private emitAudioFrame(streamId: string, pcm: Int16Array, source: 'local' | 'remote'): void {
    for (const listener of [...this.audioFrameListeners]) {
      try {
        listener(streamId.toLowerCase(), pcm, source)
      } catch {
        /* a recording tap must not break live audio */
      }
    }
  }

  /**
   * Subscribe to every local captured frame and decrypted remote PCM frame.
   * Used by the optional conversation recorder; never affects live audio.
   */
  onAudioFrame(listener: AudioPcmFrameListener): () => void {
    this.audioFrameListeners.add(listener)
    return () => this.audioFrameListeners.delete(listener)
  }

  private scheduleUrlRevoke(url: string): void {
    if (!url) return
    const timer = window.setTimeout(() => {
      this.snapshotRevokeTimers.delete(timer)
      this.pendingRevokeUrls.delete(timer)
      try {
        URL.revokeObjectURL(url)
      } catch {
        /* ignore */
      }
    }, 2000)
    this.snapshotRevokeTimers.add(timer)
    this.pendingRevokeUrls.set(timer, url)
  }

  private async installVideoSnapshot(
    streamId: string,
    kind: VideoKind,
    seq: number,
    timestampMs: number,
    blob: Blob,
  ): Promise<VideoFrameSnapshot | null> {
    const stream = streamId.toLowerCase()
    const key = `${stream}:${kind}`
    const current = this.videoSnapshots.get(key)
    if (current && (current.timestampMs > timestampMs || (current.timestampMs === timestampMs && current.seq >= seq))) {
      return null
    }
    let url = ''
    try {
      url = URL.createObjectURL(blob)
      const image = new Image()
      image.src = url
      await new Promise<void>((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          resolve()
        }
        image.onload = finish
        image.onerror = finish
        if (image.complete) finish()
      })
      if (this.closed || !image.naturalWidth || !image.naturalHeight) {
        URL.revokeObjectURL(url)
        return null
      }
      const latest = this.videoSnapshots.get(key)
      if (latest && (latest.timestampMs > timestampMs || (latest.timestampMs === timestampMs && latest.seq >= seq))) {
        URL.revokeObjectURL(url)
        return null
      }
      const snapshot: VideoFrameSnapshot = {
        streamId: stream,
        kind,
        seq,
        timestampMs,
        blob,
        url,
        width: image.naturalWidth,
        height: image.naturalHeight,
        image,
        loaded: true,
      }
      this.videoSnapshots.set(key, snapshot)
      if (latest) this.scheduleUrlRevoke(latest.url)
      return snapshot
    } catch {
      if (url) {
        try {
          URL.revokeObjectURL(url)
        } catch {
          /* ignore */
        }
      }
      return null
    }
  }

  private async installVideoSnapshotFromBytes(
    streamId: string,
    kind: VideoKind,
    seq: number,
    timestampMs: number,
    bytes: Uint8Array,
  ): Promise<VideoFrameSnapshot | null> {
    const blob = new Blob([bytes.slice()], { type: 'image/jpeg' })
    return this.installVideoSnapshot(streamId, kind, seq, timestampMs, blob)
  }

  private clearVideoForStream(pubkey: string, kind?: VideoKind): void {
    const pk = pubkey.toLowerCase()
    for (const [key, snapshot] of [...this.videoSnapshots]) {
      if (key === `${pk}:${kind}` || (!kind && key.startsWith(`${pk}:`))) {
        this.videoSnapshots.delete(key)
        this.scheduleUrlRevoke(snapshot.url)
      }
    }
    for (const key of [...this.videoReassembly.keys()]) {
      if (kind ? key.startsWith(`${pk}:${kind}:`) : key.startsWith(`${pk}:`)) this.videoReassembly.delete(key)
    }
    for (const key of [...this.remoteLastVideoAt.keys()]) {
      if (kind ? key === `${pk}:${kind}` : key.startsWith(`${pk}:`)) this.remoteLastVideoAt.delete(key)
    }
  }

  private cleanupVideoReassembly(force = false): void {
    const now = Date.now()
    for (const [key, entry] of [...this.videoReassembly]) {
      if (now - entry.updatedAt > 5000) this.videoReassembly.delete(key)
    }
    if (force || this.videoReassembly.size > 96) {
      while (this.videoReassembly.size > 96) {
        const first = this.videoReassembly.keys().next().value
        if (first === undefined) break
        this.videoReassembly.delete(first)
      }
    }
  }

  private disposeAllVideo(): void {
    for (const timer of this.snapshotRevokeTimers) window.clearTimeout(timer)
    this.snapshotRevokeTimers.clear()
    for (const url of this.pendingRevokeUrls.values()) {
      try {
        URL.revokeObjectURL(url)
      } catch {
        /* ignore */
      }
    }
    this.pendingRevokeUrls.clear()
    for (const snapshot of this.videoSnapshots.values()) {
      try {
        URL.revokeObjectURL(snapshot.url)
      } catch {
        /* ignore */
      }
    }
    this.videoSnapshots.clear()
    this.videoReassembly.clear()
    this.remoteLastVideoAt.clear()
    this.videoDeduper.clear()
    this.cameraEnabled = false
    this.screenSharing = false
    this.cameraError = null
    this.screenError = null
    this.state.cameraEnabled = false
    this.state.screenSharing = false
    this.state.cameraError = null
    this.state.screenError = null
  }

  private async onLocalVideoFrame(kind: VideoKind, bytes: Uint8Array): Promise<void> {
    if (this.closed) return
    if (kind === 'camera' ? !this.cameraEnabled : !this.screenSharing) return
    if (!this.canSpeakNow()) return
    const key = this.mediaKey
    if (!key) return
    const seq = (this.videoSeq = (this.videoSeq + 1) >>> 0)
    const timestampMs = Date.now()
    void this.installVideoSnapshotFromBytes(this.me, kind, seq, timestampMs, bytes)
    let chunks: Uint8Array[]
    try {
      chunks = splitVideoFrame(bytes)
    } catch {
      return
    }
    if (!chunks.length || chunks.length > VIDEO_MAX_CHUNKS) return
    const packets: Uint8Array[] = []
    try {
      for (let index = 0; index < chunks.length; index++) {
        packets.push(
          await packVideoChunk({
            streamId: this.me,
            kind,
            seq,
            timestampMs,
            chunkIndex: index,
            chunkCount: chunks.length,
            chunk: chunks[index],
            ttl: TIMINGS.audioPacketTtl,
            key: key.cryptoKey,
          }),
        )
      }
    } catch {
      return
    }
    if (this.closed || !(kind === 'camera' ? this.cameraEnabled : this.screenSharing) || !this.canSpeakNow()) return
    for (const peer of this.peers.values()) {
      if (!peer.connected || peer.closed) continue
      const dc = peer.audioDc
      if (!dc || dc.readyState !== 'open') continue
      for (const packet of packets) {
        if (dc.bufferedAmount > 768_000) break
        try {
          dc.send(packet.slice().buffer)
        } catch {
          break
        }
      }
    }
  }

  private onVideoPacket(fromPubkey: string, bytes: Uint8Array): void {
    if (this.closed) return
    const header = parseVideoPacketHeader(bytes)
    if (!header) return
    const streamId = header.streamId
    if (streamId === this.me) return // own echo / routing loop
    if (!this.isAuthorizedStream(streamId)) return
    if (!this.isOnlineParticipant(streamId) && streamId !== fromPubkey) return
    if (!this.videoDeduper.accept(streamId, header.kind, header.seq, header.chunkIndex)) return
    this.remoteLastVideoAt.set(`${streamId}:${header.kind}`, Date.now())
    // Forward ciphertext only; relay never needs the media decryption key.
    const forwarded = forwardVideoPacket(bytes)
    if (forwarded) {
      for (const peer of this.peers.values()) {
        if (!peer.connected || peer.closed) continue
        if (peer.pubkey === fromPubkey || peer.pubkey === streamId) continue
        const dc = peer.audioDc
        if (!dc || dc.readyState !== 'open') continue
        if (dc.bufferedAmount > 768_000) continue
        try {
          dc.send(forwarded.slice().buffer)
        } catch {
          /* channel closing */
        }
      }
    }
    const key = this.mediaKey
    if (!key) return
    const frameKey = `${streamId}:${header.kind}:${header.seq}`
    let entry = this.videoReassembly.get(frameKey)
    if (!entry) {
      if (this.videoReassembly.size >= 96) this.cleanupVideoReassembly(true)
      entry = { chunks: new Map(), chunkCount: header.chunkCount, timestampMs: header.timestampMs, updatedAt: Date.now() }
      this.videoReassembly.set(frameKey, entry)
    } else {
      if (entry.chunkCount !== header.chunkCount) return
      entry.updatedAt = Date.now()
    }
    if (entry.chunks.has(header.chunkIndex)) return
    entry.chunks.set(header.chunkIndex, bytes)
    if (entry.chunks.size < entry.chunkCount) return
    if (entry.chunks.size !== entry.chunkCount) return
    const ordered = [...entry.chunks.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])
    this.videoReassembly.delete(frameKey)
    void this.finishVideoFrame(streamId, header.kind, header.seq, header.timestampMs, ordered, key.cryptoKey)
  }

  private async finishVideoFrame(
    streamId: string,
    kind: VideoKind,
    seq: number,
    timestampMs: number,
    rawChunks: Uint8Array[],
    key: CryptoKey,
  ): Promise<void> {
    const decrypted: Uint8Array[] = []
    let total = 0
    for (let index = 0; index < rawChunks.length; index++) {
      const opened = await openVideoChunk(rawChunks[index], key)
      if (this.closed) return
      if (
        !opened ||
        opened.header.streamId !== streamId ||
        opened.header.kind !== kind ||
        opened.header.seq !== seq ||
        opened.header.chunkIndex !== index ||
        opened.header.chunkCount !== rawChunks.length
      ) {
        return
      }
      total += opened.chunk.length
      if (total > VIDEO_MAX_FRAME_BYTES) return
      decrypted.push(opened.chunk)
    }
    if (!this.isAuthorizedStream(streamId)) return
    const bytes = concatVideoChunks(decrypted)
    const snapshot = await this.installVideoSnapshotFromBytes(streamId, kind, seq, timestampMs, bytes)
    if (snapshot) this.emit('video-frame', snapshot)
  }

  /** Latest decoded camera/screen snapshot for a participant (used by the recorder composition). */
  getVideoSnapshot(streamId: string, kind?: VideoKind): VideoFrameSnapshot | null {
    const pk = streamId.toLowerCase()
    if (kind) return this.videoSnapshots.get(`${pk}:${kind}`) ?? null
    const presence = this.presence.get(pk)?.payload
    const order: VideoKind[] = presence?.screenSharing ? ['screen', 'camera'] : ['camera', 'screen']
    for (const candidate of order) {
      const snapshot = this.videoSnapshots.get(`${pk}:${candidate}`)
      if (snapshot) return snapshot
    }
    return null
  }

  /** Live local MediaStream for self-preview (camera or screen); never sent directly to peers. */
  getLocalVideoPreview(kind: VideoKind): MediaStream | null {
    const pipeline = kind === 'camera' ? this.cameraPipeline : this.screenPipeline
    return pipeline?.previewStream ?? null
  }

  private isAuthorizedStream(streamId: string): boolean {
    const role = roleForAudioPubkey(this.controlState, this.metadata, streamId, Date.now())
    if (role === 'listener') return false
    return !isParticipantRemoved(this.controlState, streamId)
  }

  private shouldTransmitNow(): boolean {
    if (!this.micEnabled || !this.canSpeakNow()) return false
    if (this.audioMode === 'ptt') return this.pttHeld
    return this.vadEnabled && this.vadSpeaking
  }

  private setTransmitting(value: boolean): void {
    if (this.transmitting === value) return
    this.transmitting = value
    this.state.transmitting = value
    if (!this.closed && this.state.status === 'live') void this.publishPresence(true).catch(() => undefined)
    this.refreshParticipants()
  }

  private stopTransmitting(): void {
    this.setTransmitting(false)
  }

  private stopCapture(): void {
    this.captureRef.current?.stop()
    this.captureRef.current = null
    this.micEnabled = false
    this.micError = null
    this.micPermission = this.micPermission === 'denied' ? 'denied' : 'unknown'
    this.pttHeld = false
    this.vadEnabled = false
    this.vadSpeaking = false
    this.state.micEnabled = false
    this.state.micPermission = this.micPermission
    this.state.micError = null
    this.state.pttHeld = false
    this.state.vadEnabled = false
    this.state.voiceActivityDetected = false
    this.activity.noteInactive(this.me)
    this.setTransmitting(false)
    if (!this.closed && this.state.status === 'live') void this.publishPresence(true).catch(() => undefined)
  }

  async enableMicrophone(): Promise<void> {
    if (this.closed || this.state.status !== 'live') throw new Error('Join an audio conversation first')
    if (!this.canSpeakNow()) {
      this.micError = 'Speaking permission is required before enabling the microphone. Request to speak first.'
      this.state.micError = this.micError
      this.state.micPermission = 'unavailable'
      this.micPermission = 'unavailable'
      throw new Error(this.micError)
    }
    if (this.captureRef.current?.active) return
    this.micError = null
    this.state.micError = null
    const capture = new AudioCapturePipeline((pcm, float, rmsDb) => {
      this.onCaptureFrame(pcm, float, rmsDb)
    })
    try {
      await this.playback?.ensure()
      await capture.start()
    } catch (err) {
      capture.stop()
      this.captureRef.current = null
      this.micEnabled = false
      this.micPermission = /permission|denied/i.test(describeError(err)) ? 'denied' : 'unavailable'
      this.micError = describeMicrophoneError(err)
      this.state.micPermission = this.micPermission
      this.state.micError = this.micError
      this.state.micEnabled = false
      throw new Error(this.micError)
    }
    if (this.closed || !this.canSpeakNow()) {
      capture.stop()
      throw new Error('Speaking permission unavailable')
    }
    this.captureRef.current = capture
    this.micEnabled = true
    this.micPermission = 'granted'
    this.state.micEnabled = true
    this.state.micPermission = 'granted'
    this.state.micError = null
    if (!this.closed && this.state.status === 'live') void this.publishPresence(true).catch(() => undefined)
    this.refreshParticipants()
    this.nostr.log('info', AUDIO_NAMESPACE, 'Microphone active locally (not transmitting until push-to-talk or voice detection)')
  }

  disableMicrophone(): void {
    this.stopCapture()
  }

  setPushToTalkMode(): void {
    this.audioMode = 'ptt'
    this.vadEnabled = false
    this.vadSpeaking = false
    this.state.audioMode = 'ptt'
    this.state.vadEnabled = false
    if (!this.pttHeld) this.stopTransmitting()
  }

  async enableVoiceDetection(): Promise<void> {
    if (!this.canSpeakNow()) {
      this.micError = 'Speaking permission is required before enabling voice detection. Request to speak first.'
      this.state.micError = this.micError
      this.state.micPermission = 'unavailable'
      this.micPermission = 'unavailable'
      throw new Error(this.micError)
    }
    if (!this.micEnabled) await this.enableMicrophone()
    this.audioMode = 'vad'
    this.vadEnabled = true
    this.vadSpeaking = false
    this.vad.reset()
    this.state.audioMode = 'vad'
    this.state.vadEnabled = true
  }

  disableVoiceDetection(): void {
    this.vadEnabled = false
    this.vadSpeaking = false
    this.state.vadEnabled = false
    this.state.voiceActivityDetected = false
    this.stopTransmitting()
  }

  private stopVideoKind(kind: VideoKind): void {
    if (kind === 'camera') {
      this.cameraPipeline?.stop()
      this.cameraPipeline = null
      this.cameraEnabled = false
      this.state.cameraEnabled = false
    } else {
      this.screenPipeline?.stop()
      this.screenPipeline = null
      this.screenSharing = false
      this.state.screenSharing = false
    }
    this.clearVideoForStream(this.me, kind)
  }

  private stopVideoCapture(publish = true): void {
    const had = this.cameraEnabled || this.screenSharing || !!this.cameraPipeline || !!this.screenPipeline
    if (this.cameraPipeline || this.cameraEnabled) this.stopVideoKind('camera')
    if (this.screenPipeline || this.screenSharing) this.stopVideoKind('screen')
    if (!had) return
    if (publish && !this.closed && this.state.status === 'live') void this.publishPresence(true).catch(() => undefined)
    this.refreshParticipants()
  }

  private handleVideoEnded(kind: VideoKind): void {
    if (this.closed) return
    this.stopVideoKind(kind)
    if (this.state.status === 'live') void this.publishPresence(true).catch(() => undefined)
    this.refreshParticipants()
  }

  async enableCamera(): Promise<void> {
    if (this.closed || this.state.status !== 'live') throw new Error('Join an audio conversation first')
    if (!this.canSpeakNow()) {
      this.cameraError = 'Speaking permission is required before sharing your camera. Request to speak first.'
      this.state.cameraError = this.cameraError
      throw new Error(this.cameraError)
    }
    if (this.cameraEnabled || this.cameraPipeline?.active) return
    this.cameraError = null
    this.state.cameraError = null
    const pipeline = new VideoCapturePipeline({
      kind: 'camera',
      onFrame: (frame) => this.onLocalVideoFrame('camera', frame.bytes),
      onEnded: () => this.handleVideoEnded('camera'),
    })
    try {
      await pipeline.start()
    } catch (err) {
      pipeline.stop()
      this.cameraError = describeVideoError(err, 'camera')
      this.state.cameraError = this.cameraError
      throw new Error(this.cameraError)
    }
    if (this.closed || !this.canSpeakNow()) {
      pipeline.stop()
      throw new Error('Speaking permission unavailable')
    }
    this.cameraPipeline = pipeline
    this.cameraEnabled = true
    this.state.cameraEnabled = true
    this.state.cameraError = null
    if (this.state.status === 'live') void this.publishPresence(true).catch(() => undefined)
    this.refreshParticipants()
    this.nostr.log('info', AUDIO_NAMESPACE, 'Camera active locally — encrypted video frames shared with the conversation')
  }

  disableCamera(): void {
    if (!this.cameraEnabled && !this.cameraPipeline) return
    this.stopVideoKind('camera')
    if (!this.closed && this.state.status === 'live') void this.publishPresence(true).catch(() => undefined)
    this.refreshParticipants()
  }

  async enableScreenShare(): Promise<void> {
    if (this.closed || this.state.status !== 'live') throw new Error('Join an audio conversation first')
    if (!this.canSpeakNow()) {
      this.screenError = 'Speaking permission is required before sharing your screen. Request to speak first.'
      this.state.screenError = this.screenError
      throw new Error(this.screenError)
    }
    if (this.screenSharing || this.screenPipeline?.active) return
    this.screenError = null
    this.state.screenError = null
    const pipeline = new VideoCapturePipeline({
      kind: 'screen',
      onFrame: (frame) => this.onLocalVideoFrame('screen', frame.bytes),
      onEnded: () => this.handleVideoEnded('screen'),
    })
    try {
      await pipeline.start()
    } catch (err) {
      pipeline.stop()
      this.screenError = describeVideoError(err, 'screen')
      this.state.screenError = this.screenError
      throw new Error(this.screenError)
    }
    if (this.closed || !this.canSpeakNow()) {
      pipeline.stop()
      throw new Error('Speaking permission unavailable')
    }
    this.screenPipeline = pipeline
    this.screenSharing = true
    this.state.screenSharing = true
    this.state.screenError = null
    if (this.state.status === 'live') void this.publishPresence(true).catch(() => undefined)
    this.refreshParticipants()
    this.nostr.log('info', AUDIO_NAMESPACE, 'Screen sharing active locally — encrypted video frames shared with the conversation')
  }

  disableScreenShare(): void {
    if (!this.screenSharing && !this.screenPipeline) return
    this.stopVideoKind('screen')
    if (!this.closed && this.state.status === 'live') void this.publishPresence(true).catch(() => undefined)
    this.refreshParticipants()
  }

  async startPushToTalk(): Promise<void> {
    if (this.closed) return
    if (!this.canSpeakNow()) {
      this.micError = 'Speaking permission unavailable — request to speak first.'
      this.state.micError = this.micError
      this.state.micPermission = 'unavailable'
      this.micPermission = 'unavailable'
      throw new Error(this.micError)
    }
    const generation = ++this.pttGeneration
    if (!this.micEnabled) await this.enableMicrophone()
    // Release/focus-loss/unmount/revocation may have happened while permission started.
    if (this.closed || generation !== this.pttGeneration || !this.canSpeakNow()) return
    this.audioMode = 'ptt'
    this.vadEnabled = false
    this.vadSpeaking = false
    this.pttHeld = true
    this.state.audioMode = 'ptt'
    this.state.vadEnabled = false
    this.state.pttHeld = true
    this.state.voiceActivityDetected = false
    if (this.shouldTransmitNow()) this.setTransmitting(true)
  }

  stopPushToTalk(): void {
    this.pttGeneration++
    this.pttHeld = false
    this.state.pttHeld = false
    if (this.audioMode === 'ptt') {
      this.stopTransmitting()
      this.state.voiceActivityDetected = false
    }
  }

  private onCaptureFrame(pcm: Int16Array, float: Float32Array, rmsDb: number): void {
    if (!this.micEnabled || this.closed) return
    const now = Date.now()
    this.activity.noteFrame(this.me, rmsDb <= -100 ? rmsDbFromPcm16(pcm) : rmsDb, now, audioFrameDurationMs(pcm))
    this.emitAudioFrame(this.me, pcm, 'local')
    const result = this.vad.process(float, now)
    this.vadSpeaking = result.speaking
    this.state.voiceActivityDetected = result.voiceDetected
    if (this.audioMode === 'vad') {
      const should = this.vadEnabled && result.speaking && this.canSpeakNow()
      this.setTransmitting(should)
      if (!should) return
    } else if (!this.pttHeld || !this.canSpeakNow()) {
      this.setTransmitting(false)
      return
    } else {
      this.state.voiceActivityDetected = false
    }
    if (!this.shouldTransmitNow()) return
    if (!this.mediaKey) {
      if (!this.noKeyWarned && !this.isHost) {
        this.noKeyWarned = true
        this.micError = 'Audio is capturing locally but cannot be encrypted yet — waiting for the media key from another participant.'
        this.state.micError = this.micError
        this.scheduleKeyRequest()
      }
      return
    }
    const seq = this.txSeq++ >>> 0
    this.packetDeduper.accept(this.me, seq)
    const key = this.mediaKey
    const timestampMs = Date.now()
    void packAudioPacket({
      streamId: this.me,
      seq,
      timestampMs,
      ttl: TIMINGS.audioPacketTtl,
      pcm,
      key: key.cryptoKey,
    })
      .then((packet) => {
        if (this.closed || !this.shouldTransmitNow()) return
        this.setTransmitting(true)
        for (const peer of this.peers.values()) {
          if (!peer.connected || peer.closed) continue
          const dc = peer.audioDc
          if (!dc || dc.readyState !== 'open') continue
          try {
            dc.send(packet.slice().buffer)
          } catch {
            /* channel closing */
          }
        }
      })
      .catch(() => undefined)
  }

  /** Publish a signed audio control event; local state updates only after a relay accepts it. */
  private async publishControl(
    fields: Pick<AudioControlPayload, 'action' | 'targetPubkey' | 'requestId' | 'grantId' | 'recordingId' | 'proof' | 'reason'>,
  ): Promise<void> {
    if (this.closed) throw new Error('Audio conversation is closed')
    const issuedAt = Date.now()
    const template = buildAudioControlTemplate(
      {
        action: fields.action,
        conversationId: this.metadata.conversationId,
        actorPubkey: this.me,
        ...(fields.targetPubkey ? { targetPubkey: fields.targetPubkey.toLowerCase() } : {}),
        ...(fields.requestId ? { requestId: fields.requestId } : {}),
        ...(fields.grantId ? { grantId: fields.grantId } : {}),
        ...(fields.recordingId ? { recordingId: fields.recordingId } : {}),
        ...(fields.proof ? { proof: fields.proof } : {}),
        ...(fields.reason ? { reason: fields.reason } : {}),
        issuedAt,
        authVersion: this.metadata.authVersion,
      },
      { hashtag: this.hashtag },
    )
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `audio control ${fields.action}`)
    if (res.ok === 0) throw new Error('No relay accepted the audio control event')
    await this.onNostrEvent(event)
  }

  async requestToSpeak(password?: string): Promise<AudioSpeakRequest> {
    if (this.closed || this.state.status !== 'live') throw new Error('Join the audio conversation first')
    if (this.canSpeakNow()) throw new Error('You already have permission to speak')
    if (isParticipantRemoved(this.controlState, this.me)) throw new Error('You were removed from this audio conversation')
    const pending = requestStatusForPubkey(this.controlState, this.me)
    if (pending?.status === 'pending') return pending
    const requestId = newAudioRequestId()
    const issuedAt = Date.now()
    let proof: string | undefined
    if (policyRequiresPassword(this.metadata.policy)) {
      if (!this.metadata.password) throw new Error('Speaking password configuration is missing')
      if (!password) throw new Error('Enter the speaking password')
      const message = speakingProofMessage({
        conversationId: this.metadata.conversationId,
        requestId,
        requesterPubkey: this.me,
        issuedAt,
      })
      proof = await signSpeakingProof(password, this.metadata.password, message)
    }
    const template = buildAudioControlTemplate(
      {
        action: 'speak-request',
        conversationId: this.metadata.conversationId,
        actorPubkey: this.me,
        targetPubkey: this.me,
        requestId,
        ...(proof ? { proof } : {}),
        issuedAt,
        authVersion: this.metadata.authVersion,
      },
      { hashtag: this.hashtag },
    )
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, `audio speak request`)
    if (res.ok === 0) throw new Error('No relay accepted your request to speak')
    await this.onNostrEvent(event)
    return this.controlState.requests[requestId]
  }

  async cancelSpeakRequest(): Promise<void> {
    const request = requestStatusForPubkey(this.controlState, this.me)
    if (!request || request.status !== 'pending') throw new Error('You do not have a pending request to speak')
    await this.publishControl({ action: 'speak-cancel', requestId: request.requestId, targetPubkey: this.me })
  }

  async approveSpeak(requestId: string): Promise<void> {
    if (!this.isModerator()) throw new Error('Only the creator or a moderator can approve speaking requests')
    const req = this.controlState.requests[requestId]
    if (!req || req.status !== 'pending') throw new Error('This speaking request is no longer pending')
    if (policyRequiresPassword(this.metadata.policy) && !requestProofIsValid(req, this.metadata)) {
      throw new Error('The speaking password proof is invalid — reject or ask the listener to retry')
    }
    await this.publishControl({
      action: 'speak-grant',
      requestId,
      grantId: newAudioGrantId(),
      targetPubkey: req.requesterPubkey,
    })
  }

  async rejectSpeak(requestId: string, reason = ''): Promise<void> {
    if (!this.isModerator()) throw new Error('Only the creator or a moderator can reject speaking requests')
    const req = this.controlState.requests[requestId]
    if (!req || req.status !== 'pending') throw new Error('This speaking request is no longer pending')
    await this.publishControl({
      action: 'speak-reject',
      requestId,
      targetPubkey: req.requesterPubkey,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    })
  }

  async revokeSpeaker(pubkey: string, reason = ''): Promise<void> {
    if (!this.isModerator()) throw new Error('Only the creator or a moderator can revoke speaking permissions')
    const target = pubkey.toLowerCase()
    if (target === this.metadata.hostPubkey) throw new Error('The creator always has speaking permission')
    if (!activeGrantFor(this.controlState, this.metadata, target)) throw new Error('This participant is not an authorized speaker')
    await this.publishControl({
      action: 'speak-revoke',
      targetPubkey: target,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    })
  }

  async removeParticipant(pubkey: string, reason = ''): Promise<void> {
    if (!this.isModerator()) throw new Error('Only the creator or a moderator can remove participants')
    const target = pubkey.toLowerCase()
    if (target === this.metadata.hostPubkey || target === this.me) throw new Error('You cannot remove this participant')
    await this.publishControl({
      action: 'participant-remove',
      targetPubkey: target,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    })
  }

  async addModerator(pubkey: string): Promise<void> {
    if (this.me !== this.metadata.hostPubkey) throw new Error('Only the conversation creator can add moderators')
    const target = pubkey.trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(target)) throw new Error('Enter a valid hex public key for the moderator')
    if (target === this.me) throw new Error('The creator is already the owner')
    await this.publishControl({ action: 'moderator-add', targetPubkey: target })
  }

  async removeModerator(pubkey: string): Promise<void> {
    if (this.me !== this.metadata.hostPubkey) throw new Error('Only the conversation creator can remove moderators')
    const target = pubkey.trim().toLowerCase()
    await this.publishControl({ action: 'moderator-remove', targetPubkey: target })
  }

  /** Whether the local participant may start an announced conversation recording under the room policy. */
  canRecord(): boolean {
    return canRecordAudioRoom(this.metadata, this.controlState, this.me)
  }

  activeRecording(): AudioRecordingState | null {
    const rec = activeAudioRecording(this.controlState)
    return rec ? { ...rec } : null
  }

  /** Announce a recording start so every participant sees the indicator and receives a notification. */
  async startRecordingAnnouncement(recordingId: string): Promise<void> {
    if (this.closed || this.state.status !== 'live') throw new Error('Join the audio conversation first')
    if (!this.canRecord()) {
      const policy = this.metadata.recordingPolicy
      if (policy === 'disabled') throw new Error('Recording is disabled for this audio conversation')
      if (policy === 'host-only') throw new Error('Only the conversation creator can record under the current room policy')
      throw new Error('Only the creator or a moderator can record under the current room policy')
    }
    const active = activeAudioRecording(this.controlState)
    if (active) throw new Error('A recording is already in progress for this conversation')
    await this.publishControl({ action: 'recording-start', recordingId })
  }

  async stopRecordingAnnouncement(recordingId: string, reason = ''): Promise<void> {
    if (this.closed || this.state.status !== 'live') throw new Error('Join the audio conversation first')
    const active = activeAudioRecording(this.controlState)
    if (!active || active.recordingId !== recordingId) {
      throw new Error('This recording is not active in the conversation')
    }
    if (active.recorderPubkey !== this.me && !this.isModerator()) {
      throw new Error('Only the recorder or a moderator can stop this recording')
    }
    await this.publishControl({
      action: 'recording-stop',
      recordingId,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    })
  }

  /** Utility for UI: current active grant for a participant (used to show revoke button). */
  hasActiveSpeakerGrant(pubkey: string): boolean {
    return !!activeGrantFor(this.controlState, this.metadata, pubkey)
  }

  snapshot(): AudioSessionSnapshot {
    return JSON.parse(
      JSON.stringify({
        status: this.state.status,
        conversationId: this.state.conversationId,
        postEventId: this.state.postEventId,
        policy: this.state.policy,
        myRole: this.state.myRole,
        canSpeak: this.state.canSpeak,
        request: this.state.request,
        participants: this.state.participants,
        listeners: this.state.listeners,
        speakers: this.state.speakers,
        pendingRequests: this.state.pendingRequests,
        micPermission: this.state.micPermission,
        micEnabled: this.state.micEnabled,
        micError: this.state.micError,
        audioMode: this.state.audioMode,
        vadEnabled: this.state.vadEnabled,
        voiceActivityDetected: this.state.voiceActivityDetected,
        transmitting: this.state.transmitting,
        pttHeld: this.state.pttHeld,
        cameraEnabled: this.state.cameraEnabled,
        cameraError: this.state.cameraError,
        screenSharing: this.state.screenSharing,
        screenError: this.state.screenError,
        mediaKeyReady: this.state.mediaKeyReady,
        topology: this.state.topology,
        recording: this.state.recording ? { ...this.state.recording } : null,
        canRecord: this.state.canRecord,
        connections: [...this.peers.values()].filter((p) => p.connected).length,
        error: this.state.error,
      }),
    ) as AudioSessionSnapshot
  }

  async leave(publishLeave = true): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer)
    if (this.refreshTimer) clearInterval(this.refreshTimer)
    this.heartbeatTimer = null
    this.maintenanceTimer = null
    this.refreshTimer = null
    this.pttGeneration++
    this.pttHeld = false
    this.vadEnabled = false
    this.vadSpeaking = false
    this.stopTransmitting()
    this.stopCapture()
    this.stopVideoCapture(false)
    this.playback?.stop()
    this.playback = null
    for (const pubkey of [...this.peers.keys()]) this.closePeer(pubkey, 'leaving')
    if (publishLeave && this.state.status === 'live' && !isParticipantRemoved(this.controlState, this.me)) {
      try {
        const template = buildAudioPresenceTemplate(
          {
            conversationId: this.metadata.conversationId,
            pubkey: this.me,
            name: this.name,
            online: false,
            ts: Date.now(),
            seq: ++this.presenceSeq,
            maxChildren: this.initialMaxChildren(),
            load: 0,
            health: 1,
            parentId: null,
            depth: 0,
          },
          { hashtag: this.hashtag },
        )
        const event = this.nostr.sign(template)
        void this.nostr.publishSigned(event, `audio leave ${this.metadata.title.slice(0, 20)}`)
      } catch {
        /* best effort */
      }
    }
    this.unsub?.()
    this.unsub = null
    this.presence.clear()
    this.remoteLastPacketAt.clear()
    this.activity.reset()
    this.audioFrameListeners.clear()
    this.disposeAllVideo()
    this.state.recording = null
    this.state.status = 'left'
    this.state.transmitting = false
    this.state.pttHeld = false
    this.state.micEnabled = false
    this.state.vadEnabled = false
    this.state.cameraEnabled = false
    this.state.screenSharing = false
    this.state.topology.connections = 0
    this.emit('closed')
    this.listeners.clear()
  }

  /** Used by tests/UI diagnostics without exposing private key material. */
  get hasMediaKey(): boolean {
    return !!this.mediaKey
  }
}
