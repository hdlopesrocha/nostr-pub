/** Shared domain types for the Nostr WebRTC app + protocol. */
import type { LocationShareData } from './geo'

export type RoomMode = 'duplex' | 'relay' | 'broadcast'
export type SlotName = 'mic' | 'cam' | 'screen'

export interface Caps {
  audio: boolean
  video: boolean
  data: boolean
}

export const MODE_LABELS: Record<RoomMode, string> = {
  duplex: 'Send & receive',
  broadcast: 'Send only',
  relay: 'Receive & redistribute',
}

export const MODE_SHORT: Record<RoomMode, string> = {
  duplex: 'Duplex',
  broadcast: 'Broadcast',
  relay: 'Relay',
}

export const SLOT_LABELS: Record<SlotName, string> = {
  mic: 'Microphone',
  cam: 'Camera',
  screen: 'Screen',
}

export function slotKind(slot: SlotName): 'audio' | 'video' {
  return slot === 'mic' ? 'audio' : 'video'
}

export function isSlotName(v: unknown): v is SlotName {
  return v === 'mic' || v === 'cam' || v === 'screen'
}

export function isRoomMode(v: unknown): v is RoomMode {
  return v === 'duplex' || v === 'relay' || v === 'broadcast'
}

/** A media track rendered as a tile in a room workspace. */
export interface MediaTile {
  /** Stable identifier, e.g. `local:cam` or `<sessionId>:cam`. */
  key: string
  kind: 'video' | 'audio'
  label: string
  ownerName: string
  slot: string
  stream: MediaStream
  /** True for local previews (muted to avoid echo). */
  local: boolean
  /** True when the underlying remote track is currently muted (no media arriving). */
  trackMuted: boolean
}

export interface ChatMessage {
  id: string
  from: string
  text: string
  ts: number
  self: boolean
  system?: boolean
  /** Live location update card rendered inside room chat (host + guests can share). */
  location?: LocationShareData
}

export interface LocalTrackState {
  active: boolean
  pending: boolean
  error: string | null
}

export type LocalTracksState = Record<SlotName, LocalTrackState>

/** A node of the host's locally persisted virtual file system (tree + metadata). */
export interface FsNode {
  id: string
  parentId: string | null
  kind: 'folder' | 'file'
  name: string
  /** Whether this node is shared with guests (effective visibility also needs all ancestors shared). */
  shared: boolean
  /** Byte length for files, 0 for folders. */
  size: number
  /** MIME type for files, empty string for folders. */
  mime: string
  createdAt: number
  updatedAt: number
}

/** Progress of an in-flight host -> guest file transfer. */
export interface HostTransferInfo {
  transferId: number
  fileId: string
  name: string
  size: number
  sent: number
  peerSessionId: string
  peerName: string
}

/** Progress of an in-flight guest download. */
export interface IncomingFileState {
  transferId: number
  fileId: string
  name: string
  size: number
  mime: string
  received: number
  status: 'downloading' | 'assembling' | 'error' | 'cancelled'
  error: string | null
}

export function emptyLocalTracks(): LocalTracksState {
  return {
    mic: { active: false, pending: false, error: null },
    cam: { active: false, pending: false, error: null },
    screen: { active: false, pending: false, error: null },
  }
}

export interface PeerSummary {
  sessionId: string
  name: string
  pubkey: string
  npub: string
  state: 'connecting' | 'connected'
  joinedAt: number
  sending: Record<SlotName, boolean>
}

/** Offer summary shown in the public feed. */
export interface OfferSummary {
  offerId: string
  /** Room identifier shared by all single-use offer slots of one hosted room. */
  roomId: string
  address: string
  eventId: string
  pubkey: string
  npub: string
  isMine: boolean
  isPrivate: boolean
  /** Public title, or "Private room" for encrypted offers. */
  title: string
  hostName: string | null
  mode: RoomMode | null
  caps: Caps | null
  /** Store id for public rooms published under a seller's store (kind 30069 `store` tag). */
  storeId?: string | null
  createdAt: number
  expiresAt: number | null
  event: import('nostr-tools').Event
}

/** One card in the UI feed: all currently open offer slots of a single hosted room. */
export interface RoomGroup {
  /** Stable grouping key: pubkey + roomId + privacy. */
  key: string
  roomId: string
  pubkey: string
  npub: string
  isMine: boolean
  isPrivate: boolean
  title: string
  hostName: string | null
  mode: RoomMode | null
  caps: Caps | null
  /** Store id when the room belongs to a published seller store. */
  storeId?: string | null
  /** All open single-use slots of this room, best slot first. */
  offers: OfferSummary[]
  /** The slot proposed when joining (latest expiry first). */
  primary: OfferSummary
  openSlots: number
  /** Most recent update across all slots (ms). */
  createdAt: number
  expiresAt: number | null
}

export type OfferFormat = 'video' | 'audio' | 'data'

export function offerFormat(caps: Caps | null): OfferFormat | 'unknown' {
  if (!caps) return 'unknown'
  if (caps.video) return 'video'
  if (caps.audio) return 'audio'
  return 'data'
}

export interface CreateRoomOptions {
  title: string
  mode: RoomMode
  /** `data` enables chat + file sharing and defaults to true when omitted. */
  caps: { audio: boolean; video: boolean; data?: boolean }
  isPrivate: boolean
  password?: string
  poolSize?: number
  hostName: string
  /** Attach the public room to a seller store (published in plaintext offer tags/payload). */
  storeId?: string
}

export interface JoinOptions {
  name: string
  password?: string
  tracks: { mic: boolean; cam: boolean; screen: boolean }
}

export interface PublicConfig {
  relays: string[]
  hashtag: string
  iceServers: RTCIceServer[]
}
