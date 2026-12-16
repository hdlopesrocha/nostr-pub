/**
 * `window.NostrWebRTC` — programmatic browser API.
 *
 * The Vue UI and external scripts share the same controller (`app`), so a room
 * created through the API is immediately visible in the UI and vice versa.
 * The API & Protocol page documents this surface.
 */
import { app } from './app'
import type { GuestSessionEvents, GuestSessionState } from './guestSession'
import type { HostRoomEvents, HostRoomState } from './hostRoom'
import { FS_LIMIT_BYTES, effectiveSharedNodes, localFs } from './localFs'
import { nostr } from './nostr'
import { groupOffersByRoom } from './offers'
import { KINDS, PROTOCOL_ID, PROTOCOL_VERSION } from './protocol'
import type {
  CreateRoomOptions,
  FsNode,
  HostTransferInfo,
  IncomingFileState,
  JoinOptions,
  OfferSummary,
  PublicConfig,
  RoomGroup,
  SlotName,
} from './types'

export interface RoomSnapshot {
  roomId: string
  title: string
  mode: HostRoomState['mode']
  caps: HostRoomState['caps']
  isPrivate: boolean
  hashtag: string
  hostName: string
  poolSize: number
  status: HostRoomState['status']
  openOffers: number
  publishingOffers: number
  peers: HostRoomState['peers']
  localTracks: Record<SlotName, { active: boolean; pending: boolean; error: string | null }>
  messages: HostRoomState['messages']
  transfers: HostTransferInfo[]
  filesystem: {
    nodes: FsNode[]
    sharedNodes: FsNode[]
    usedBytes: number
    limitBytes: number
  }
}

export interface SessionSnapshot {
  offerId: string
  title: string
  mode: GuestSessionState['mode']
  caps: GuestSessionState['caps']
  isPrivate: boolean
  hashtag: string
  hostName: string
  hostPubkey: string
  name: string
  canSend: boolean
  status: GuestSessionState['status']
  answerDeleted: boolean
  error: string | null
  connectedAt: number | null
  localTracks: Record<SlotName, { active: boolean; pending: boolean; error: string | null }>
  remoteTracks: { key: string; kind: string; label: string; trackMuted: boolean }[]
  messages: GuestSessionState['messages']
  sharedNodes: FsNode[]
  incomingFile: IncomingFileState | null
}

export class RoomHandle {
  constructor(readonly room: import('./hostRoom').HostRoom) {}

  get roomId(): string {
    return this.room.state.roomId
  }

  /** Reactive room state (read-only use recommended). */
  get state(): HostRoomState {
    return this.room.state
  }

  /** Share a local media slot with every connected guest. */
  share(slot: SlotName): Promise<void> {
    return this.room.setLocalTrack(slot, true)
  }

  /** Stop sharing a local media slot. */
  unshare(slot: SlotName): Promise<void> {
    return this.room.setLocalTrack(slot, false)
  }

  /** Send a chat message to every connected guest. */
  sendChat(text: string): boolean {
    return this.room.sendChat(text)
  }

  /** Republish all open offers immediately with a fresh expiration. */
  renew(): Promise<void> {
    return this.room.renewNow()
  }

  /** Upload files into the localStorage-backed file system (shared by default). */
  addFiles(
    files: File[],
    parentId: string | null = null,
  ): Promise<{ accepted: FsNode[]; rejected: { name: string; reason: string }[] }> {
    return this.room.addFiles(files, parentId)
  }

  createFolder(parentId: string | null, name: string): FsNode | null {
    return this.room.createFolder(parentId, name)
  }

  renameNode(id: string, name: string): boolean {
    return this.room.renameNode(id, name)
  }

  moveNode(id: string, newParentId: string | null): boolean {
    return this.room.moveNode(id, newParentId)
  }

  deleteNode(id: string): boolean {
    return this.room.deleteNode(id)
  }

  setNodeShared(id: string, shared: boolean): boolean {
    return this.room.setNodeShared(id, shared)
  }

  setAllShared(shared: boolean): boolean {
    return this.room.setAllShared(shared)
  }

  /** Close the room: disconnects peers, deletes open offers and stops renewing. */
  close(): Promise<void> {
    return this.room.close()
  }

  /** Plain-object snapshot safe for console.log / JSON.stringify. */
  snapshot(): RoomSnapshot {
    const s = this.room.state
    return {
      roomId: s.roomId,
      title: s.title,
      mode: s.mode,
      caps: { ...s.caps },
      isPrivate: s.isPrivate,
      hashtag: s.hashtag,
      hostName: s.hostName,
      poolSize: s.poolSize,
      status: s.status,
      openOffers: s.openOffers,
      publishingOffers: s.publishingOffers,
      peers: s.peers.map((p) => ({ ...p, sending: { ...p.sending } })),
      localTracks: {
        mic: { ...s.localTracks.mic },
        cam: { ...s.localTracks.cam },
        screen: { ...s.localTracks.screen },
      },
      messages: s.messages.map((m) => ({ ...m })),
      transfers: s.transfers.map((t) => ({ ...t })),
      filesystem: {
        nodes: localFs.nodes.value.map((n) => ({ ...n })),
        sharedNodes: effectiveSharedNodes(localFs.nodes.value).map((n) => ({ ...n })),
        usedBytes: localFs.usedBytes.value,
        limitBytes: FS_LIMIT_BYTES,
      },
    }
  }

  on<K extends keyof HostRoomEvents>(event: K, cb: HostRoomEvents[K]): () => void {
    return this.room.on(event, cb)
  }
}

export class SessionHandle {
  constructor(readonly session: import('./guestSession').GuestSession) {}

  get offerId(): string {
    return this.session.state.offerId
  }

  /** Reactive session state (read-only use recommended). */
  get state(): GuestSessionState {
    return this.session.state
  }

  /** Enable/disable a local media slot (only available when `state.canSend`). */
  setTrack(slot: SlotName, enabled: boolean): Promise<void> {
    return this.session.setTrack(slot, enabled)
  }

  /** Send a chat message to the host (host relays it to other guests). */
  sendChat(text: string): boolean {
    return this.session.sendChat(text)
  }

  /** Request one shared file; the host streams it over the data channel and the browser saves it. */
  requestFile(fileId: string): boolean {
    return this.session.requestFile(fileId)
  }

  /** Cancel the download currently in progress (if any). */
  cancelDownload(): void {
    this.session.cancelDownload()
  }

  /** Leave the session and delete our answer post. */
  leave(): void {
    this.session.leave()
  }

  snapshot(): SessionSnapshot {
    const s = this.session.state
    return {
      offerId: s.offerId,
      title: s.title,
      mode: s.mode,
      caps: { ...s.caps },
      isPrivate: s.isPrivate,
      hashtag: s.hashtag,
      hostName: s.hostName,
      hostPubkey: s.hostPubkey,
      name: s.name,
      canSend: s.canSend,
      status: s.status,
      answerDeleted: s.answerDeleted,
      error: s.error,
      connectedAt: s.connectedAt,
      localTracks: {
        mic: { ...s.localTracks.mic },
        cam: { ...s.localTracks.cam },
        screen: { ...s.localTracks.screen },
      },
      remoteTracks: s.remoteTiles.map((t) => ({
        key: t.key,
        kind: t.kind,
        label: t.label,
        trackMuted: t.trackMuted,
      })),
      messages: s.messages.map((m) => ({ ...m })),
      sharedNodes: s.sharedNodes.map((n) => ({ ...n })),
      incomingFile: s.incomingFile ? { ...s.incomingFile } : null,
    }
  }

  on<K extends keyof GuestSessionEvents>(event: K, cb: GuestSessionEvents[K]): () => void {
    return this.session.on(event, cb)
  }
}

export function summarizeOffer(offer: OfferSummary) {
  return {
    offerId: offer.offerId,
    roomId: offer.roomId,
    address: offer.address,
    eventId: offer.eventId,
    pubkey: offer.pubkey,
    npub: offer.npub,
    isMine: offer.isMine,
    isPrivate: offer.isPrivate,
    title: offer.title,
    hostName: offer.hostName,
    mode: offer.mode,
    caps: offer.caps ? { ...offer.caps } : null,
    createdAt: offer.createdAt,
    expiresAt: offer.expiresAt,
    event: offer.event,
  }
}

export function summarizeRoom(group: RoomGroup) {
  return {
    key: group.key,
    roomId: group.roomId,
    pubkey: group.pubkey,
    npub: group.npub,
    isMine: group.isMine,
    isPrivate: group.isPrivate,
    title: group.title,
    hostName: group.hostName,
    mode: group.mode,
    caps: group.caps ? { ...group.caps } : null,
    openSlots: group.openSlots,
    createdAt: group.createdAt,
    expiresAt: group.expiresAt,
    offerIds: group.offers.map((offer) => offer.offerId),
    offers: group.offers.map(summarizeOffer),
  }
}

function assertConfigEditable(): void {
  if (app.activeRoom.value || app.activeSession.value) {
    throw new Error('Leave your room or session before changing identity, relays or hashtag')
  }
}

export const api = {
  version: '1.0.0',
  protocol: PROTOCOL_ID,
  protocolVersion: PROTOCOL_VERSION,
  kinds: { ...KINDS },

  identity: {
    /** Hex public key (npub decoded). */
    getPublicKey: (): string => nostr.pubkey.value,
    /** Bech32 npub. */
    getNpub: (): string => nostr.npub.value,
    /** Export the local secret key as nsec1… (handle with care). */
    exportNsec: (): string => nostr.exportNsec(),
    /** Import an nsec1… or 64-char hex secret key; persists to localStorage. */
    importKey: (key: string): string => {
      assertConfigEditable()
      nostr.importIdentity(key)
      return nostr.npub.value
    },
  },

  config: {
    get: (): PublicConfig => nostr.getConfig(),
    set: (patch: Partial<PublicConfig>): PublicConfig => {
      if ((patch.relays !== undefined || patch.hashtag !== undefined) && (app.activeRoom.value || app.activeSession.value)) {
        assertConfigEditable()
      }
      if (patch.relays !== undefined) nostr.setRelays(patch.relays)
      if (patch.hashtag !== undefined) nostr.setHashtag(patch.hashtag)
      if (patch.iceServers !== undefined) nostr.setIceServers(patch.iceServers)
      return nostr.getConfig()
    },
  },

  offers: {
    /** Currently open single-use offers (one entry per slot) in the live feed. */
    list: () => app.feed.offers.value.map(summarizeOffer),
    /** Rooms grouped from their open offer slots (one entry per room). */
    rooms: () => groupOffersByRoom(app.feed.offers.value).map(summarizeRoom),
    /** Subscribe to feed updates. Returns an unsubscribe function. */
    subscribe: (cb: (offers: ReturnType<typeof summarizeOffer>[]) => void): (() => void) =>
      app.feed.on('offers', (offers) => cb(offers.map(summarizeOffer))),
    /** Clear the local cache and re-query relays. */
    refresh: (): void => app.feed.refresh(),
  },

  room: {
    /** Create and start hosting a room. Resolves once offers are published. */
    create: async (options: CreateRoomOptions): Promise<RoomHandle> => {
      const room = await app.createRoom(options)
      return new RoomHandle(room)
    },
    /** Handle for the currently hosted room, if any. */
    current: (): RoomHandle | null => (app.activeRoom.value ? new RoomHandle(app.activeRoom.value) : null),
  },

  /** Join a grouped room from `offers.rooms()` (picks an open slot and retries if it is taken). */
  joinRoom: async (roomKey: string, options: JoinOptions): Promise<SessionHandle> => {
    const session = await app.joinRoom(roomKey, options)
    return new SessionHandle(session)
  },

  /** Join one specific open slot (pass an offerId or event id from `offers.list()`). */
  join: async (offerId: string, options: JoinOptions): Promise<SessionHandle> => {
    const session = await app.joinOffer(offerId, options)
    return new SessionHandle(session)
  },

  session: {
    /** Handle for the current guest session, if any. */
    current: (): SessionHandle | null =>
      app.activeSession.value ? new SessionHandle(app.activeSession.value) : null,
  },

  /** App-level events: 'room' (roomId|null), 'session' (offerId|null), 'identity' (pubkey), 'log' (entry). */
  on<K extends 'room' | 'session' | 'identity' | 'log'>(
    event: K,
    cb: (...args: any[]) => void,
  ): () => void {
    return app.on(event as any, cb as any)
  },

  logs: {
    /** Recent relay / protocol log entries, newest first. */
    list: () => nostr.logs.value.map((entry) => ({ ...entry })),
  },
}

export type NostrWebRTCApi = typeof api

declare global {
  interface Window {
    NostrWebRTC: NostrWebRTCApi
  }
}
