/**
 * Post audio conversation service: publishes/searches room metadata (kind
 * 30079), manages the single active AudioRoomSession and updates speaking
 * policy/password verifier metadata. Live audio and signaling live in
 * audioRoomSession.ts, reusing the existing Nostr relay/identity layer and the
 * existing ephemeral WebRTC signal kind (20069).
 */
import { ref, shallowRef, watch } from 'vue'
import type { Event } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, hasHashtag, normalizeHashtag, nowSec, verifySignedEvent } from './protocol'
import { describeError } from './ui'
import { socialService } from './socialService'
import { donationService } from './donationService'
import { isValidBitcoinAddress, type EscrowNetwork } from './escrowBitcoin'
import {
  buildAudioRoomTemplate,
  createSpeakingPasswordConfig,
  newAudioConversationId,
  normalizeAudioRoomMetadata,
  parseAudioRoomEvent,
  policyRequiresPassword,
  type AudioRoomMetadata,
  type RecordingPolicy,
  type SpeakingPasswordConfig,
  type SpeakingPolicy,
} from './audioProtocol'
import { AudioRoomSession } from './audioRoomSession'

export interface CreateAudioRoomInput {
  postEventId: string
  title?: string
  hostName?: string
  policy?: SpeakingPolicy
  password?: string
  moderators?: string[]
  recordingPolicy?: RecordingPolicy
  donationAddress?: string
  donationNetwork?: EscrowNetwork
}

export interface UpdateAudioRoomInput {
  policy?: SpeakingPolicy
  password?: string
  title?: string
  hostName?: string
  moderators?: string[]
  recordingPolicy?: RecordingPolicy
  donationAddress?: string
  donationNetwork?: EscrowNetwork
}

const HEX64_RE = /^[0-9a-f]{64}$/

export class AudioService {
  readonly rooms = ref<AudioRoomMetadata[]>([])
  readonly activeSession = shallowRef<AudioRoomSession | null>(null)
  readonly loading = ref(true)
  readonly error = ref('')

  private readonly nostr: NostrService
  private map = new Map<string, AudioRoomMetadata>()
  private lastPublishedSec = new Map<string, number>()
  private seenEvents = new Set<string>()
  private unsub: (() => void) | null = null
  private stopWatch: (() => void) | null = null
  private started = false
  private hashtag = ''
  private stopSessionListener: (() => void) | null = null

  constructor(nostr: NostrService = defaultNostr) {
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
    this.stopWatch = null
    if (this.activeSession.value) void this.activeSession.value.leave()
  }

  refresh(): void {
    this.resubscribe()
  }

  private resubscribe(): void {
    this.unsub?.()
    this.unsub = null
    this.seenEvents.clear()
    this.loading.value = true
    if (!this.started) return
    const hashtag = this.hashtag
    this.unsub = this.nostr.subscribe(
      [{ kinds: [KINDS.AUDIO_ROOM], '#t': [hashtag] }],
      {
        onevent: (event) => this.onEvent(event),
        oneose: () => {
          this.loading.value = false
        },
        onclose: () => {
          this.loading.value = false
        },
      },
    )
  }

  private onEvent(event: Event): void {
    if (!hasHashtag(event, this.hashtag)) return
    if (this.seenEvents.has(event.id)) return
    try {
      if (!verifySignedEvent(event)) return
    } catch {
      return
    }
    this.seenEvents.add(event.id)
    this.indexEvent(event)
  }

  private indexEvent(event: Event): void {
    const metadata = parseAudioRoomEvent(event)
    if (!metadata) return
    const existing = this.map.get(metadata.conversationId)
    if (existing && metadata.updatedAt < existing.updatedAt) return
    if (existing && metadata.updatedAt === existing.updatedAt && event.created_at * 1000 < existing.updatedAt) return
    this.map.set(metadata.conversationId, metadata)
    this.publish()
    const active = this.activeSession.value
    if (active && active.state.conversationId === metadata.conversationId) {
      active.applyMetadata(metadata)
    }
  }

  private publish(): void {
    this.rooms.value = [...this.map.values()]
      .sort((a, b) => Number(b.live) - Number(a.live) || b.updatedAt - a.updatedAt || a.conversationId.localeCompare(b.conversationId))
      .map((meta) => ({ ...meta, moderators: [...meta.moderators], password: meta.password ? { ...meta.password } : undefined }))
  }

  getRoom(conversationId: string): AudioRoomMetadata | null {
    const meta = this.map.get(conversationId)
    return meta ? normalizeAudioRoomMetadata(JSON.parse(JSON.stringify(meta))) : null
  }

  roomsForPost(postEventId: string, opts: { includeEnded?: boolean } = {}): AudioRoomMetadata[] {
    void this.rooms.value
    return this.rooms.value
      .filter((room) => room.postEventId === postEventId && (opts.includeEnded || room.live))
      .map((room) => JSON.parse(JSON.stringify(room)))
  }

  activeRoomForPost(postEventId: string): AudioRoomMetadata | null {
    const room = this.roomsForPost(postEventId)[0] ?? null
    return room
  }

  liveRooms(): AudioRoomMetadata[] {
    void this.rooms.value
    return this.rooms.value
      .filter((room) => room.live)
      .map((room) => JSON.parse(JSON.stringify(room)))
  }

  private async publishMetadata(metadata: AudioRoomMetadata, label: string): Promise<AudioRoomMetadata> {
    const normalized = normalizeAudioRoomMetadata(metadata)
    const template = buildAudioRoomTemplate(
      {
        conversationId: normalized.conversationId,
        postEventId: normalized.postEventId,
        postAuthorPubkey: normalized.postAuthorPubkey,
        hostPubkey: normalized.hostPubkey,
        hostName: normalized.hostName,
        title: normalized.title,
        policy: normalized.policy,
        ...(normalized.password ? { password: normalized.password } : {}),
        authVersion: normalized.authVersion,
        moderators: normalized.moderators,
        recordingPolicy: normalized.recordingPolicy,
        ...(normalized.donationAddress ? { donationAddress: normalized.donationAddress } : {}),
        ...(normalized.donationNetwork ? { donationNetwork: normalized.donationNetwork } : {}),
        live: normalized.live,
        createdAt: normalized.createdAt,
        updatedAt: normalized.updatedAt,
        expiresAt: normalized.expiresAt,
      },
      { hashtag: normalizeHashtag(this.nostr.hashtag.value) },
    )
    const nextSec = Math.max(nowSec(), (this.lastPublishedSec.get(normalized.conversationId) ?? 0) + 1)
    template.created_at = nextSec
    this.lastPublishedSec.set(normalized.conversationId, nextSec)
    const event = this.nostr.sign(template)
    const res = await this.nostr.publishSigned(event, label)
    if (res.ok === 0) throw new Error('No relay accepted the audio conversation metadata')
    this.seenEvents.add(event.id)
    this.indexEvent(event)
    const stored = this.map.get(normalized.conversationId)
    return stored ? JSON.parse(JSON.stringify(stored)) : normalized
  }

  async createRoom(input: CreateAudioRoomInput): Promise<AudioRoomMetadata> {
    const me = this.nostr.pubkey.value.toLowerCase()
    if (!me) throw new Error('No Nostr identity available')
    const post = socialService.getPost(input.postEventId)
    if (!post) throw new Error('Post not found in the feed')
    if (post.payload.authorPubkey.toLowerCase() !== me) {
      throw new Error('Only the post creator can start its audio conversation')
    }
    const existing = this.roomsForPost(input.postEventId)[0]
    if (existing && existing.hostPubkey === me) return existing
    if (existing && existing.live) throw new Error('This post already has a live audio conversation')
    const policy: SpeakingPolicy = input.policy ?? 'moderator'
    let password: SpeakingPasswordConfig | undefined
    if (policyRequiresPassword(policy)) {
      if (!input.password) throw new Error('Enter a speaking password for this policy')
      password = await createSpeakingPasswordConfig(input.password)
    }
    const moderators = (input.moderators ?? [])
      .map((pk) => pk.toLowerCase())
      .filter((pk): pk is string => HEX64_RE.test(pk) && pk !== me)
    const postTitle = (post.payload.title || post.payload.body || 'Post').replace(/\s+/g, ' ').trim().slice(0, 60)
    const hostName =
      (input.hostName ?? '').trim().slice(0, 60) || this.nostr.npub.value.slice(0, 14) + '…'
    let donationAddress = input.donationAddress?.trim()
    let donationNetwork = input.donationNetwork
    if (!donationAddress) {
      const existingConfig = donationService.configFor(input.postEventId)
      if (existingConfig) {
        donationAddress = existingConfig.address
        donationNetwork = existingConfig.network
      } else if (post.payload.donation) {
        donationAddress = post.payload.donation.address
        donationNetwork = post.payload.donation.network
      }
    }
    if (donationAddress && !donationNetwork) throw new Error('Choose the donation Bitcoin network')
    if (donationAddress && donationNetwork && !isValidBitcoinAddress(donationAddress, donationNetwork)) {
      throw new Error(`Invalid ${donationNetwork} donation address`)
    }
    const now = Date.now()
    const metadata: AudioRoomMetadata = {
      v: 1,
      type: 'audio-room',
      conversationId: newAudioConversationId(),
      postEventId: input.postEventId,
      postAuthorPubkey: me,
      hostPubkey: me,
      hostName,
      title: (input.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || `Audio · ${postTitle}`,
      policy,
      ...(password ? { password } : {}),
      authVersion: 1,
      moderators,
      recordingPolicy: input.recordingPolicy ?? 'host-and-moderators',
      ...(donationAddress && donationNetwork ? { donationAddress, donationNetwork } : {}),
      live: true,
      createdAt: now,
      updatedAt: now,
      expiresAt: null,
    }
    return this.publishMetadata(metadata, `audio room ${metadata.title.slice(0, 24)}`)
  }

  async updateRoom(conversationId: string, patch: UpdateAudioRoomInput): Promise<AudioRoomMetadata> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const existing = this.map.get(conversationId)
    if (!existing) throw new Error('Audio conversation not found')
    if (existing.hostPubkey !== me) throw new Error('Only the post creator can change audio room settings')
    const nextPolicy = patch.policy ?? existing.policy
    let nextPassword = existing.password
    let passwordChanged = false
    if (policyRequiresPassword(nextPolicy)) {
      if (patch.password) {
        if (patch.password.length < 8) throw new Error('Speaking password must be at least 8 characters')
        nextPassword = await createSpeakingPasswordConfig(patch.password)
        passwordChanged = true
      } else if (!nextPassword) {
        throw new Error('Enter a speaking password for this policy')
      }
    } else {
      if (nextPassword) passwordChanged = true
      nextPassword = undefined
    }
    const policyChanged = nextPolicy !== existing.policy
    const authVersion = policyChanged || passwordChanged ? existing.authVersion + 1 : existing.authVersion
    const now = Math.max(Date.now(), existing.updatedAt + 1)
    const moderators = patch.moderators
      ? [...new Set(patch.moderators.map((pk) => pk.toLowerCase()).filter((pk) => HEX64_RE.test(pk) && pk !== existing.hostPubkey))].slice(0, 32)
      : existing.moderators
    let donationAddress = existing.donationAddress
    let donationNetwork = existing.donationNetwork
    if (patch.donationAddress !== undefined) {
      const trimmed = patch.donationAddress.trim()
      const network = patch.donationNetwork ?? existing.donationNetwork ?? 'mainnet'
      if (trimmed && !isValidBitcoinAddress(trimmed, network)) throw new Error(`Invalid ${network} donation address`)
      donationAddress = trimmed || undefined
      donationNetwork = trimmed ? network : undefined
    }
    const metadata: AudioRoomMetadata = {
      ...existing,
      title: patch.title?.replace(/\s+/g, ' ').trim().slice(0, 120) || existing.title,
      hostName: patch.hostName?.trim().slice(0, 60) || existing.hostName,
      policy: nextPolicy,
      ...(nextPassword ? { password: nextPassword } : {}),
      authVersion,
      moderators,
      recordingPolicy: patch.recordingPolicy ?? existing.recordingPolicy,
      ...(donationAddress && donationNetwork ? { donationAddress, donationNetwork } : {}),
      updatedAt: now,
    }
    if (!nextPassword) delete metadata.password
    return this.publishMetadata(metadata, `audio settings ${conversationId.slice(0, 12)}…`)
  }

  async endRoom(conversationId: string): Promise<void> {
    const me = this.nostr.pubkey.value.toLowerCase()
    const existing = this.map.get(conversationId)
    if (!existing) return
    if (existing.hostPubkey !== me) throw new Error('Only the post creator can end this audio conversation')
    const updated = { ...existing, live: false, updatedAt: Math.max(Date.now(), existing.updatedAt + 1) }
    await this.publishMetadata(updated, `end audio conversation ${existing.title.slice(0, 20)}`)
    const active = this.activeSession.value
    if (active && active.state.conversationId === conversationId) await this.leave()
  }

  async join(conversationId: string, options: { name?: string } = {}): Promise<AudioRoomSession> {
    if (this.activeSession.value) {
      if (this.activeSession.value.state.conversationId === conversationId) return this.activeSession.value
      throw new Error('Leave the current audio conversation before joining another one')
    }
    const metadata = this.map.get(conversationId)
    if (!metadata) throw new Error('Audio conversation not found in the feed')
    if (!metadata.live) throw new Error('This audio conversation has ended')
    const name =
      options.name?.trim() ||
      (typeof localStorage !== 'undefined' ? localStorage.getItem('nw.v1.hostName') : '') ||
      'Listener'
    const cleanName = name.replace(/^"|"$/g, '').trim().slice(0, 60) || 'Listener'
    const session = await AudioRoomSession.create(this.nostr, metadata, { name: cleanName })
    this.activeSession.value = session
    this.stopSessionListener = session.on('closed', () => {
      if (this.activeSession.value === session) this.activeSession.value = null
    })
    try {
      await session.start()
    } catch (err) {
      this.stopSessionListener?.()
      this.stopSessionListener = null
      if (this.activeSession.value === session) this.activeSession.value = null
      await session.leave(false).catch(() => undefined)
      throw err
    }
    return session
  }

  async leave(): Promise<void> {
    const session = this.activeSession.value
    if (!session) return
    this.stopSessionListener?.()
    this.stopSessionListener = null
    if (this.activeSession.value === session) this.activeSession.value = null
    await session.leave()
  }
}

export const audioService = new AudioService(defaultNostr)
void describeError
