/**
 * `window.NostrWebRTC` — programmatic browser API.
 *
 * The Vue UI and external scripts share the same controller (`app`), so a room
 * created through the API is immediately visible in the UI and vice versa.
 * The API & Protocol page documents this surface.
 */
import { app, type AcceptCallOptions, type StartCallOptions } from './app'
import type { GuestSessionEvents, GuestSessionState } from './guestSession'
import type { HostRoomEvents, HostRoomState } from './hostRoom'
import { FS_LIMIT_BYTES, effectiveSharedNodes, localFs } from './localFs'
import { nostr } from './nostr'
import { groupOffersByRoom } from './offers'
import { KINDS, PROTOCOL_ID, PROTOCOL_VERSION, randomId } from './protocol'
import {
  storeService,
  type CartItem,
  type OrderRecord,
  type SaveStoreInput,
  type StoreSummary,
} from './storeService'
import {
  storeAddress,
  storeIdForPubkey,
  type OrderStatus,
  type StorePayload,
} from './storeProtocol'
import { messengerService, type MessengerMessage } from './messengerService'
import {
  buildLiveLocationShare,
  contactNpub,
  generateStrongPassword,
  normalizePubkeyInput,
  normalizeRoomInvite,
  type RoomInvite,
} from './messengerProtocol'
import { liveLocationManager, type StartLiveLocationOptions } from './liveLocation'
import { normalizeGeoPoint, type GeoPoint, type LocationShareData } from './geo'
import { catalogCategories, catalogCategoryFacets, type CatalogProduct, type CatalogSort } from './catalog'
import {
  BANNED_WORDS,
  bannedWordsByLanguage,
  findBannedWords,
  productBannedMatches,
  scanProductsForBannedWords,
} from './moderation'
import { categoryRegistry, type CategoryDefinition } from './categories'
import { cartService, type CartService } from './cartService'
import { orderService } from './orderService'
import { paymentTracker } from './paymentTracker'
import { arbitratorService } from './arbitratorService'
import { disputeService } from './disputeService'
import { socialService } from './socialService'
import { profileService, parseProfileMetadata } from './profileService'
import { audioService } from './audioService'
import { donationService } from './donationService'
import { datingService } from './datingService'
import { platformModerationService } from './platformModerationService'
import { anonymousGovernanceService } from './anonymousGovernanceService'
import { requiredApprovalsFor } from './anonymousGovernanceProtocol'
import { isGovernanceRevokedAt } from './governanceGate'
import { calculateQuorumThreshold } from './datingGovernance'
import { socialGraphService } from './socialGraphService'
import { listService } from './listService'
import { socialInteractionService } from './socialInteractionService'
import { zapService } from './zapService'
import { blossomService } from './blossomService'
import { articleService } from './articleService'
import { nip05Service } from './nip05Service'
import { relayListService } from './relayListService'
import { searchService } from './searchService'
import { socialNotificationService } from './socialNotificationService'
import { gamesService } from './gamesService'
import { GAME_TYPE_INFO, type GameType } from './gameRules'
import { parseNostrEntity } from './nostrEntities'
import type { StandardMediaAttachment } from './socialProtocol'
import { PLATFORM_REPORT_CATEGORIES, PLATFORM_REPORT_CATEGORY_LABELS, type PlatformReportCategory } from './platformModerationProtocol'
import type { DatingPrivateProfile, DatingPhotoEntry, DatingPreferences, DatingSettings, DatingVisibility } from './datingProtocol'
import {
  normalizeOrderSnapshotMessage,
  normalizeOrderUpdateMessage,
  type OrderSnapshotMessage,
} from './messengerProtocol'
import { buildOrderSnapshot, normalizeOrderSnapshot, type OrderRecordV2, type OrderSnapshot } from './orderProtocol'
import {
  normalizeArbitratorFeePolicy,
  normalizeArbitratorProfile,
  arbitratorFeeSatsFor,
  type ArbitratorProfile,
} from './arbitratorProtocol'
import { isDisputeReason, type DisputeReason, type DisputeAttachment } from './disputeProtocol'
import type { SocialPostRecord, SocialMediaRef } from './socialProtocol'
import { reportService } from './reportService'
import {
  REPORT_CATEGORIES,
  REPORT_CATEGORY_LABELS,
  type MarketReportRecord,
  type ReportCategory,
} from './reportProtocol'
import { TIMINGS } from './timings'
import { APP_VERSION } from './version'
import {
  escrowService,
  type AcceptEscrowOptions,
  type EscrowContractRecord,
  type RequestEscrowOptions,
  type EscrowNetwork,
  type EscrowWallet,
} from './escrowService'
import type { EscrowRequestRecord } from './messengerService'
import type { EscrowActionRecordLike } from './escrowProtocol'
import {
  btcAmount,
  formatBtc,
  formatFiat,
  formatSats,
  fx,
  refreshRates,
  satsAmount,
  type FiatCurrency,
} from './fx'
import type {
  CreateRoomOptions,
  FsNode,
  HostTransferInfo,
  IncomingFileState,
  JoinOptions,
  OfferSummary,
  PublicConfig,
  RoomGroup,
  RoomMode,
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

  /** Share a live location update in room chat (renders/updates an OSM map card for peers). */
  sendLocation(location: LocationShareData): boolean {
    return this.room.sendLocation(location)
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

  /** Share a live location update in room chat (host relays it to other guests). */
  sendLocation(location: LocationShareData): boolean {
    return this.session.sendLocation(location)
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
    storeId: offer.storeId ?? null,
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
    storeId: group.storeId ?? null,
    openSlots: group.openSlots,
    createdAt: group.createdAt,
    expiresAt: group.expiresAt,
    offerIds: group.offers.map((offer) => offer.offerId),
    offers: group.offers.map(summarizeOffer),
  }
}

export function summarizeStore(store: StoreSummary) {
  const payload = storeService.payloadFor(store)
  return {
    address: store.address,
    storeId: store.storeId,
    pubkey: store.pubkey,
    npub: store.npub,
    isMine: store.isMine,
    isPrivate: store.isPrivate,
    name: payload?.name ?? store.name,
    description: payload?.description ?? store.description,
    location: payload?.location ? { ...payload.location } : null,
    productCount: payload ? payload.products.length : store.productCount,
    unlocked: !!payload,
    localOnly: store.localOnly === true,
    payload: payload ? JSON.parse(JSON.stringify(payload)) : null,
    eventId: store.eventId,
    createdAt: store.createdAt,
    updatedAt: store.updatedAt,
    hiddenByReports: reportService.isStoreHidden(store),
    event: store.event,
  }
}

export function summarizeOrder(order: OrderRecord) {
  return {
    address: order.address,
    orderId: order.orderId,
    storeId: order.storeId,
    storePubkey: order.storePubkey,
    productId: order.productId,
    status: order.status,
    buyerName: order.buyerName,
    buyerPubkey: order.buyerPubkey,
    buyerNpub: order.buyerNpub,
    isMine: order.isMine,
    eventId: order.eventId,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    event: order.event,
  }
}

export function summarizeCartItem(item: CartItem) {
  return {
    order: summarizeOrder(item.order),
    storeName: item.storeName,
    storeNpub: item.storeNpub,
    productId: item.productId,
    productName: item.productName,
    productDescription: item.productDescription,
    price: item.price,
    currency: item.currency,
    payment: item.payment ? { ...item.payment } : null,
    image: item.image ?? null,
    payloadUnlocked: item.payloadUnlocked,
  }
}

export function summarizeCatalogProduct(entry: CatalogProduct) {
  return {
    key: entry.key,
    productId: entry.product.id,
    name: entry.product.name,
    description: entry.product.description,
    category: entry.category,
    categoryIds: [...entry.categoryIds],
    categoryLabels: [...entry.categoryLabels],
    price: entry.product.price,
    currency: entry.product.currency,
    availability: entry.product.availability ?? 'in_stock',
    stock: entry.product.stock ?? null,
    variants: entry.product.variants ? entry.product.variants.map((v) => ({ ...v })) : [],
    shippingMinor: entry.product.shippingMinor ?? 0,
    productVersion: entry.productVersion,
    schemaVersion: entry.product.schemaVersion ?? 1,
    status: entry.product.status ?? 'active',
    deprecated: entry.deprecated,
    createdAt: entry.product.createdAt,
    images: entry.product.images.map((img) => ({ ...img })),
    storeAddress: entry.storeAddress,
    storeId: entry.storeId,
    storePubkey: entry.storePubkey,
    storeNpub: entry.storeNpub,
    storeName: entry.storeName,
    isMine: entry.isMine,
    isPrivate: entry.isPrivate,
    storeLocation: entry.storeLocation ? { ...entry.storeLocation } : null,
    distanceKm: entry.distanceKm,
    addedAt: entry.addedAt,
    image: entry.image ?? null,
  }
}

export function summarizeMarketplaceOrder(record: OrderRecordV2) {
  const active = orderService.get(record.snapshot.orderId)
  const target = active ?? record
  return {
    orderId: target.snapshot.orderId,
    role: target.role,
    state: paymentTracker.get(target.snapshot.orderId)?.state ?? target.state,
    snapshot: JSON.parse(JSON.stringify(target.snapshot)),
    negotiatedEscrow: target.negotiatedEscrow ? JSON.parse(JSON.stringify(target.negotiatedEscrow)) : null,
    timeline: target.timeline.map((event) => ({ ...event })),
    createdAt: target.createdAt,
    updatedAt: target.updatedAt,
    payment: paymentTracker.get(target.snapshot.orderId)
      ? paymentTracker.snapshot(paymentTracker.get(target.snapshot.orderId)!)
      : null,
  }
}

export function summarizeMarketReport(record: MarketReportRecord) {
  return {
    id: record.id,
    reporterPubkey: record.reporterPubkey,
    reporterNpub: contactNpub(record.reporterPubkey),
    category: record.category,
    categoryLabel: REPORT_CATEGORY_LABELS[record.category],
    note: record.note,
    storeAddress: record.storeAddress,
    storeId: record.storeId,
    storePubkey: record.storePubkey,
    storeEventId: record.storeEventId,
    productId: record.productId,
    ts: record.ts,
  }
}

export function summarizeMessage(message: MessengerMessage) {
  return {
    id: message.id,
    peerPubkey: message.peerPubkey,
    peerNpub: message.peerNpub,
    fromMe: message.fromMe,
    kind: message.kind,
    text: message.text,
    ...(message.invite ? { invite: { ...message.invite } } : {}),
    ...(message.location ? { location: { ...message.location } } : {}),
    ...(message.attachments ? { attachments: JSON.parse(JSON.stringify(message.attachments)) } : {}),
    ...(message.replyTo ? { replyTo: message.replyTo } : {}),
    ...(message.subject ? { subject: message.subject } : {}),
    ...(message.transport ? { transport: message.transport } : {}),
    ts: message.ts,
    status: message.status,
  }
}

export function summarizeSocialPost(record: SocialPostRecord) {
  return {
    id: record.id,
    eventId: record.eventId,
    authorPubkey: record.payload.authorPubkey,
    authorNpub: contactNpub(record.payload.authorPubkey),
    post: JSON.parse(JSON.stringify(record.payload)),
    event: record.event,
  }
}

export interface SaveStoreApiInput {
  payload: StorePayload
  images: Record<string, { mime: string; dataUrl: string }>
  isPrivate: boolean
  password: string
  publishedImageIds?: string[]
}

export interface CreateInviteApiOptions {
  title?: string
  mode?: RoomMode
  caps?: { audio?: boolean; video?: boolean; data?: boolean }
  poolSize?: number
  hostName?: string
  password?: string
}

export function summarizeEscrowAction(record: EscrowActionRecordLike) {
  const withEvent = record as EscrowActionRecordLike & { event?: { id?: string } }
  return {
    id: record.id,
    eventId: withEvent.event?.id ?? record.id,
    actorPubkey: record.actorPubkey,
    action: record.payload.action,
    data: { ...record.payload.data },
    createdAt: record.payload.createdAt,
    eventCreatedAt: record.eventCreatedAt,
  }
}

export function summarizeEscrowRecord(record: EscrowContractRecord) {
  const state = record.state
  return {
    orderId: record.orderId,
    contract: record.contract ? JSON.parse(JSON.stringify(record.contract)) : null,
    sellerSigned: record.sellerSigned,
    buyerSigned: record.buyerSigned,
    arbitratorSigned: record.arbitratorSigned,
    matched: record.matched,
    sellerContractEventId: record.sellerContractEventId,
    buyerContractEventId: record.buyerContractEventId,
    arbitratorContractEventId: record.arbitratorContractEventId,
    status: state.status,
    state: {
      status: state.status,
      matched: state.matched,
      buyerSigned: state.buyerSigned,
      sellerSigned: state.sellerSigned,
      arbitratorSigned: state.arbitratorSigned,
      funded: state.funded,
      delivered: state.delivered,
      disputed: state.disputed,
      arbitrationAccepted: state.arbitrationAccepted,
      arbitrationDecision: state.arbitrationDecision,
      released: state.released,
      refunded: state.refunded,
      cancelled: state.cancelled,
      arbitrationAcceptedAction: state.arbitrationAcceptedAction
        ? summarizeEscrowAction(state.arbitrationAcceptedAction)
        : null,
      arbitrationDecisionAction: state.arbitrationDecisionAction
        ? summarizeEscrowAction(state.arbitrationDecisionAction)
        : null,
      funding: state.funding ? summarizeEscrowAction(state.funding) : null,
      delivery: state.delivery ? summarizeEscrowAction(state.delivery) : null,
      releasePsbt: state.releasePsbt ? summarizeEscrowAction(state.releasePsbt) : null,
      releasedAction: state.releasedAction ? summarizeEscrowAction(state.releasedAction) : null,
      refundPsbt: state.refundPsbt ? summarizeEscrowAction(state.refundPsbt) : null,
      refundedAction: state.refundedAction ? summarizeEscrowAction(state.refundedAction) : null,
      cancelledAction: state.cancelledAction ? summarizeEscrowAction(state.cancelledAction) : null,
      disputedAction: state.disputedAction ? summarizeEscrowAction(state.disputedAction) : null,
    },
    actions: record.actions.map(summarizeEscrowAction),
    updatedAt: record.updatedAt,
  }
}

export function summarizeEscrowRequest(record: EscrowRequestRecord) {
  return {
    id: record.id,
    peerPubkey: record.peerPubkey,
    peerNpub: record.peerNpub,
    fromMe: record.fromMe,
    request: JSON.parse(JSON.stringify(record.request)),
    ts: record.ts,
  }
}

function summarizeAudioRoom(meta: import('./audioProtocol').AudioRoomMetadata) {
  return JSON.parse(JSON.stringify(meta))
}

function summarizeAudioSession(session: import('./audioRoomSession').AudioRoomSession) {
  return session.snapshot()
}

function summarizeDonationRecord(record: import('./donationService').DonationRecord) {
  return JSON.parse(JSON.stringify(record))
}

function assertConfigEditable(): void {
  if (app.activeRoom.value || app.activeSession.value) {
    throw new Error('Leave the Pub or session before changing identity, relays or hashtag')
  }
}

function summarizeDatingProfile(profile: DatingPrivateProfile | null) {
  if (!profile) return null
  return {
    profileId: profile.profileId,
    displayName: profile.displayName,
    age: profile.age,
    bio: profile.bio,
    locationLabel: profile.locationLabel,
    approxLocation: profile.approxLocation ? { ...profile.approxLocation } : null,
    languages: [...profile.languages],
    interests: [...profile.interests],
    hobbies: [...profile.hobbies],
    lifestyle: [...profile.lifestyle],
    occupation: profile.occupation,
    personalInfo: profile.personalInfo,
    visibility: profile.visibility,
    fieldVisibility: { ...profile.fieldVisibility },
    photos: profile.photos.map(summarizeDatingPhoto),
    ageProofValid: true,
    hasAgeCredential: !!profile.ageCredential,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  }
}

function summarizeDatingPhoto(photo: DatingPhotoEntry) {
  return {
    id: photo.id,
    main: photo.main,
    order: photo.order,
    visibility: photo.visibility,
    width: photo.width,
    height: photo.height,
    mime: photo.mime,
    size: photo.size,
    sha256: photo.sha256,
    createdAt: photo.createdAt,
    caption: photo.caption ?? '',
    blobId: photo.blobRef.blobId,
    chunkCount: photo.blobRef.chunkCount,
  }
}

export const api = {
  version: APP_VERSION,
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
    /** NIP-49 encrypted key export (requires explicit password). */
    exportNcryptsec: (password: string, logn?: number): string => {
      assertConfigEditable()
      return nostr.exportNcryptsec(password, logn)
    },
    /** NIP-49 encrypted key import. */
    importNcryptsec: (ncryptsec: string, password: string): string => {
      assertConfigEditable()
      nostr.importNcryptsec(ncryptsec, password)
      return nostr.npub.value
    },
    /** Connect a NIP-07 extension signer (explicit user action). */
    connectNip07: async () => await nostr.connectNip07(),
    disconnectNip07: () => nostr.disconnectNip07(),
    signerKind: () => nostr.signerKind.value,
    nip07Available: () => nostr.nip07Available.value,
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

  /** Relay configuration, connection monitoring, NIP-11 information and NIP-65/NIP-17 relay lists. */
  relays: {
    list: () =>
      nostr.getRelayConfigs().map((cfg) => ({
        ...cfg,
        state: JSON.parse(JSON.stringify(nostr.relayStates[cfg.url] ?? null)),
      })),
    add: (url: string) => ({ ...nostr.addRelay(url) }),
    remove: (url: string) => nostr.removeRelay(url),
    update: (url: string, patch: Partial<Pick<import('./nostr').RelayConfig, 'read' | 'write' | 'enabled'>>) =>
      ({ ...nostr.updateRelayConfig(url, patch) }),
    test: async (url: string) => JSON.parse(JSON.stringify(await nostr.testRelay(url))),
    refreshInfo: async (url?: string) => {
      if (url) {
        const info = await nostr.refreshRelayInfo(url)
        return info ? JSON.parse(JSON.stringify(info)) : null
      }
      await nostr.refreshAllRelayInfo()
      return Object.fromEntries(
        Object.entries(nostr.relayStates).map(([u, s]) => [u, s.info ? JSON.parse(JSON.stringify(s.info)) : null]),
      )
    },
    state: (url?: string) =>
      url
        ? JSON.parse(JSON.stringify(nostr.relayStates[url] ?? null))
        : JSON.parse(JSON.stringify(nostr.relayStates)),
    nip65: {
      get: async (pubkey: string) => JSON.parse(JSON.stringify(await relayListService.getUserRelayList(pubkey))),
      publish: async () => JSON.parse(JSON.stringify(await relayListService.publishCurrentRelayList())),
    },
    dm: {
      get: async (pubkey: string) => await relayListService.getDmRelays(pubkey),
      publish: async (urls: string[]) => JSON.parse(JSON.stringify(await relayListService.publishDmRelayList(urls))),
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

  /** App-level events: 'room' (roomId|null), 'session' (offerId|null), 'identity' (pubkey), 'log' (entry), 'call' (CallSnapshot|null). */
  on<K extends 'room' | 'session' | 'identity' | 'log' | 'call'>(
    event: K,
    cb: (...args: any[]) => void,
  ): () => void {
    return app.on(event as any, cb as any)
  },

  logs: {
    /** Recent relay / protocol log entries, newest first. */
    list: () => nostr.logs.value.map((entry) => ({ ...entry })),
  },

  /** BTC/fiat reference rates (EUR, USD, GBP, CHF). Transfers always settle in BTC. */
  fx: {
    get: () => ({
      rates: { ...fx.rates },
      source: fx.source,
      updatedAt: fx.updatedAt,
      loading: fx.loading,
      currencies: ['EUR', 'USD', 'GBP', 'CHF'] as FiatCurrency[],
    }),
    refresh: (): Promise<void> => refreshRates(),
    convert: (amount: number, currency: FiatCurrency) => ({
      amount,
      currency,
      btc: btcAmount(amount, currency),
      sats: satsAmount(amount, currency),
      fiatLabel: formatFiat(amount, currency),
      btcLabel: formatBtc(amount, currency),
      satsLabel: formatSats(amount, currency),
    }),
  },

  /** Nostr marketplace: public or password-encrypted stores, product images, orders/locks. */
  stores: {
    list: () => storeService.stores.value
      .filter((store) => {
        if (platformModerationService.isContentHidden('store', store.address)) return false
        if (platformModerationService.isProfileContentHidden(store.pubkey)) return false
        if (platformModerationService.storeBanFor(store.address, store.pubkey) && !store.isMine) return false
        return true
      })
      .map(summarizeStore),
    refresh: (): void => storeService.refresh(),
    get: (address: string) => {
      const store = storeService.storeByAddress(address)
      if (!store) return null
      if (platformModerationService.isContentHidden('store', store.address)) return null
      if (platformModerationService.isProfileContentHidden(store.pubkey)) return null
      if (platformModerationService.storeBanFor(store.address, store.pubkey) && !store.isMine) return null
      return summarizeStore(store)
    },
    /** Cross-store product search/catalog with category filter, recent or distance sorting. */
    products: (
      options: {
        query?: string
        category?: string
        sort?: CatalogSort
        lat?: number
        lng?: number
        near?: GeoPoint | null
      } = {},
    ) => {
      const near =
        normalizeGeoPoint(options.near) ??
        (typeof options.lat === 'number' && typeof options.lng === 'number'
          ? normalizeGeoPoint({ lat: options.lat, lng: options.lng })
          : null)
      return storeService
        .catalog({
          query: options.query,
          category: options.category,
          sort: options.sort ?? 'recent',
          near,
        })
        .filter((entry) => {
          const store = storeService.storeByAddress(entry.storeAddress)
          return !store || !reportService.isProductBlocked(store, entry.product.id)
        })
        .map(summarizeCatalogProduct)
    },
    /** Category counts across all visible searchable products (optionally filtered by a search query). */
    categories: (query = '') =>
      catalogCategories(
        storeService.catalog({ query }).filter((entry) => {
          const store = storeService.storeByAddress(entry.storeAddress)
          return !store || !reportService.isProductBlocked(store, entry.product.id)
        }),
      ),
    payload: (address: string): StorePayload | null => {
      const store = storeService.storeByAddress(address)
      if (!store) return null
      if (platformModerationService.isContentHidden('store', store.address)) return null
      if (platformModerationService.isProfileContentHidden(store.pubkey)) return null
      if (platformModerationService.storeBanFor(store.address, store.pubkey) && !store.isMine) return null
      return storeService.payloadFor(store)
    },
    /** Decrypt a private store locally with its password; rejects on wrong password. */
    unlock: async (address: string, password: string): Promise<StorePayload> => {
      const store = storeService.storeByAddress(address)
      if (!store) throw new Error('Store not found in the feed')
      return storeService.unlockStore(store, password)
    },
    /** Publish (or replace) this identity's store, uploading referenced images as kind 30071. */
    save: async (input: SaveStoreApiInput) => {
      const event = await storeService.saveStore({
        payload: input.payload,
        images: input.images,
        isPrivate: input.isPrivate,
        password: input.password,
        publishedImageIds: input.publishedImageIds ?? [],
      })
      const address = storeAddress(nostr.pubkey.value, storeIdForPubkey(nostr.pubkey.value))
      const store = storeService.storeByAddress(address)
      return { eventId: event.id, address, store: store ? summarizeStore(store) : null }
    },
    remove: async (address: string): Promise<void> => {
      const store = storeService.storeByAddress(address)
      if (!store) throw new Error('Store not found in the feed')
      await storeService.deleteOwnStore(store)
    },
    orders: () => storeService.orders.value.map(summarizeOrder),
    cart: () => storeService.cartItems().map(summarizeCartItem),
    /** Add one product to this identity's cart (publishes a kind-30072 order event with status "locked"). */
    lock: async (address: string, productId: string, buyerName = 'Buyer') => {
      const store = storeService.storeByAddress(address)
      if (!store) throw new Error('Store not found in the feed')
      const payload = storeService.payloadFor(store)
      if (!payload) throw new Error('Unlock this private store before adding a product to your cart')
      const product = payload.products.find((p) => p.id === productId)
      if (!product) throw new Error('Product not found in this store')
      const order = await storeService.lockProduct(store, product, buyerName)
      return summarizeOrder(order)
    },
    setOrderStatus: async (orderId: string, status: OrderStatus) => {
      const order = storeService.orders.value.find((o) => o.orderId === orderId && o.isMine)
      if (!order) throw new Error('Order not found among your own orders')
      return summarizeOrder(await storeService.setOrderStatus(order, status))
    },
    removeOrder: async (orderId: string): Promise<void> => {
      const order = storeService.orders.value.find((o) => o.orderId === orderId && o.isMine)
      if (!order) throw new Error('Order not found among your own orders')
      await storeService.removeOrder(order)
    },
    /** Live public room for a seller store, if the seller published one. */
    publicRoom: (address: string) => {
      const store = storeService.storeByAddress(address)
      if (!store) return null
      const room = app.publicRoomForStore(store)
      return room ? summarizeRoom(room) : null
    },
    publishPublicRoom: async (address: string, options: CreateInviteApiOptions = {}): Promise<RoomHandle> => {
      const room = await app.publishStorePublicRoom(address, options)
      return new RoomHandle(room)
    },
    joinPublicRoom: async (address: string, options: JoinOptions): Promise<SessionHandle> => {
      const session = await app.joinPublicRoom(address, options)
      return new SessionHandle(session)
    },
    /** Hierarchical category definitions (stable ids, parent/child, translations). */
    categoryTree: () => categoryRegistry.flat().map((node) => ({ ...node })),
    categoryFacets: (query = '') =>
      catalogCategoryFacets(
        storeService.catalog({ query }).filter((entry) => {
          const store = storeService.storeByAddress(entry.storeAddress)
          return !store || !reportService.isProductBlocked(store, entry.product.id)
        }),
      ),
    deprecatedProducts: (address: string) => {
      const store = storeService.storeByAddress(address)
      return store ? storeService.deprecatedProducts(store).map((product) => JSON.parse(JSON.stringify(product))) : []
    },
    legacyProducts: (address: string) => {
      const store = storeService.storeByAddress(address)
      return store ? storeService.legacyProducts(store).map((product) => JSON.parse(JSON.stringify(product))) : []
    },
    /** Remove deprecated/legacy products and request NIP-09 deletion of superseded store events. */
    pruneDeprecated: async (address: string, options: { includeLegacy?: boolean; productIds?: string[]; reason?: string } = {}) => {
      const store = storeService.storeByAddress(address)
      if (!store) throw new Error('Store not found in the feed')
      return storeService.pruneDeprecatedProducts(store, options)
    },
    setProductStatus: async (address: string, productId: string, status: 'active' | 'deprecated') => {
      const store = storeService.storeByAddress(address)
      if (!store) throw new Error('Store not found in the feed')
      const event = await storeService.setProductStatus(store, productId, status)
      return { eventId: event.id }
    },
    isLocalOnly: (address: string) => storeService.isLocalOnlyStore(address),
  },

  /** Persistent multi-seller shopping cart with encrypted cross-device sync. */
  cart: {
    items: () => JSON.parse(JSON.stringify(cartService.items.value)),
    count: () => cartService.itemCount(),
    add: (input: {
      storeAddress: string
      productId: string
      quantity?: number
      variantId?: string
    }) => {
      const store = storeService.storeByAddress(input.storeAddress)
      if (!store) throw new Error('Store not found in the feed')
      const payload = storeService.payloadFor(store)
      if (!payload) throw new Error('Unlock this private store before adding products')
      const product = payload.products.find((entry) => entry.id === input.productId)
      if (!product) throw new Error('Product not found in this store')
      const item = cartService.addProduct({
        storeAddress: store.address,
        storeId: store.storeId,
        storePubkey: store.pubkey,
        storeName: payload.name || store.name,
        storeNpub: store.npub,
        product,
        quantity: input.quantity ?? 1,
        ...(input.variantId ? { variantId: input.variantId } : {}),
      })
      return JSON.parse(JSON.stringify(item))
    },
    setQuantity: (lineId: string, quantity: number) => cartService.setQuantity(lineId, quantity),
    remove: (lineId: string) => cartService.removeItem(lineId),
    clear: () => cartService.clear(),
    totals: () => cartService.totals(),
    validate: () =>
      cartService.validate((item) => {
        const store = storeService.storeByAddress(item.storeAddress)
        if (!store) return { product: null }
        const payload = storeService.payloadFor(store)
        if (!payload) return { product: null, storeLocked: store.isPrivate }
        return { product: payload.products.find((entry) => entry.id === item.productId) ?? null }
      }),
    syncNow: () => cartService.syncNow(),
    loadRemote: () => cartService.loadRemote(),
    lastSyncAt: () => cartService.lastSyncAt.value,
  },

  /** Immutable order snapshots, checkout and buyer/seller dashboards. */
  orders: {
    list: () => orderService.orders.value.map(summarizeMarketplaceOrder),
    buyer: () => orderService.buyerOrders().map(summarizeMarketplaceOrder),
    seller: () => orderService.sellerOrders().map(summarizeMarketplaceOrder),
    get: (orderId: string) => {
      const record = orderService.get(orderId)
      return record ? summarizeMarketplaceOrder(record) : null
    },
    buildSnapshot: (input: Omit<OrderSnapshot, 'v' | 'schemaVersion' | 'type' | 'termsHash'>) =>
      buildOrderSnapshot(input),
    normalizeSnapshot: (input: unknown) => normalizeOrderSnapshot(input),
    checkout: async (params: import('./orderService').CheckoutParams) => {
      const result = await orderService.checkout(params)
      return { orders: result.orders.map(summarizeMarketplaceOrder), totalSats: result.totalSats }
    },
    markShipped: async (orderId: string, shipping: { carrier?: string; trackingNumber?: string }) =>
      summarizeMarketplaceOrder(await orderService.markShipped(orderId, shipping)),
    validateSnapshotMessage: (input: unknown) => normalizeOrderSnapshotMessage(input),
    validateUpdateMessage: (input: unknown) => normalizeOrderUpdateMessage(input),
    publishUpdate: async (
      orderId: string,
      status: OrderRecordV2['state'],
      options: { note?: string; shipping?: { carrier?: string; trackingNumber?: string }; txid?: string } = {},
    ) => summarizeMarketplaceOrder(await orderService.publishOrderUpdate(orderId, status, options)),
  },

  /** Real-time Bitcoin payment tracker (blockchain is the source of truth). */
  payments: {
    list: () => paymentTracker.records.value.map((record) => paymentTracker.snapshot(record)),
    get: (orderId: string) => {
      const record = paymentTracker.get(orderId)
      return record ? paymentTracker.snapshot(record) : null
    },
    refresh: async (orderId: string) => {
      const record = await paymentTracker.refreshOrder(orderId)
      return record ? paymentTracker.snapshot(record) : null
    },
    pollAll: () => paymentTracker.pollAll(true),
    register: (input: import('./paymentTracker').RegisterPaymentInput) => {
      const record = paymentTracker.register(input)
      return paymentTracker.snapshot(record)
    },
  },

  /** Independent arbitrator directory, profiles, fees and reputation. */
  arbitrators: {
    list: () =>
      arbitratorService.list().map((entry) => ({
        profile: JSON.parse(JSON.stringify(entry.profile)),
        npub: entry.npub,
        reputation: entry.reputation,
        eventId: entry.eventId,
        createdAt: entry.createdAt,
      })),
    get: (pubkey: string) => {
      const profile = arbitratorService.get(pubkey)
      return profile ? JSON.parse(JSON.stringify(profile)) : null
    },
    refresh: () => arbitratorService.refresh(),
    fetchProfile: async (input: string) => JSON.parse(JSON.stringify(await arbitratorService.fetchProfile(input))),
    publishProfile: async (input: Parameters<typeof arbitratorService.publishProfile>[0]) =>
      JSON.parse(JSON.stringify(await arbitratorService.publishProfile(input))),
    submitReview: async (input: Parameters<typeof arbitratorService.submitReview>[0]) =>
      JSON.parse(JSON.stringify(await arbitratorService.submitReview(input))),
    reputation: () => arbitratorService.reputation(),
    feeFor: (profileInput: unknown, escrowAmountSats: number) => {
      const profile = normalizeArbitratorProfile(profileInput)
      return arbitratorFeeSatsFor(profile.feePolicy, escrowAmountSats)
    },
    validateProfile: (input: unknown) => normalizeArbitratorProfile(input),
    validateFeePolicy: (input: unknown) => normalizeArbitratorFeePolicy(input),
  },

  /** Encrypted dispute evidence and arbitration workflow. */
  disputes: {
    list: () => JSON.parse(JSON.stringify(disputeService.records.value)),
    get: (disputeId: string) => {
      const record = disputeService.get(disputeId)
      return record ? JSON.parse(JSON.stringify(record)) : null
    },
    forOrder: (orderId: string) => {
      const record = disputeService.forOrder(orderId)
      return record ? JSON.parse(JSON.stringify(record)) : null
    },
    open: async (orderId: string, reason: DisputeReason, description = '') => {
      if (!isDisputeReason(reason)) throw new Error('Invalid dispute reason')
      return JSON.parse(JSON.stringify(await disputeService.openDispute(orderId, reason, description)))
    },
    evidence: async (
      orderId: string,
      text: string,
      attachments: Array<{ name: string; mime: string; size: number; dataUrl: string }> = [],
    ) => JSON.parse(JSON.stringify(await disputeService.submitEvidence(orderId, text, attachments))),
    message: async (orderId: string, text: string) =>
      JSON.parse(JSON.stringify(await disputeService.sendDisputeMessage(orderId, text))),
    accept: async (orderId: string) => JSON.parse(JSON.stringify(await disputeService.acceptArbitration(orderId))),
    decide: async (orderId: string, decision: 'release' | 'refund', reason = '') =>
      JSON.parse(JSON.stringify(await disputeService.decideDispute(orderId, decision, reason))),
    /** Ceil(N/2) moderator quorum status for a dispute/escrow decision (separate from 1-of-N content moderation). */
    quorum: (orderId: string, targetType: 'dispute' | 'escrow' = 'dispute') =>
      JSON.parse(JSON.stringify(platformModerationService.disputeQuorum(targetType, orderId))),
    approveQuorum: async (orderId: string, decision: 'release' | 'refund', reason = '') => {
      const contract = escrowService.recordFor(orderId)?.contract
      const conflictPubkeys = contract
        ? [contract.buyerPubkey, contract.sellerPubkey, ...(contract.arbitratorPubkey ? [contract.arbitratorPubkey] : [])]
        : []
      return JSON.parse(
        JSON.stringify(await platformModerationService.approveDisputeDecision(orderId, decision, reason, { conflictPubkeys })),
      )
    },
  },

  /** Nostr social posts, replies, chunked media, discussion groups and radio/podcast. */
  social: {
    posts: () => socialService.posts.value.map(summarizeSocialPost),
    rootPosts: () => socialService.rootPosts().map(summarizeSocialPost),
    replies: (rootEventId: string) => socialService.repliesFor(rootEventId).map(summarizeSocialPost),
    globalFeed: () => socialService.feed.globalPosts.value.map(summarizeSocialPost),
    followingFeed: () => socialService.feed.followingPosts.value.map(summarizeSocialPost),
    activeFeed: () => socialService.feed.activeFeed.value,
    setActiveFeed: (feed: 'global' | 'following') => socialService.feed.setActiveFeed(feed),
    feedState: () => ({
      active: socialService.feed.activeFeed.value,
      loadingGlobal: socialService.feed.loadingGlobal.value,
      loadingFollowing: socialService.feed.loadingFollowing.value,
      loadingOlderGlobal: socialService.feed.loadingOlderGlobal.value,
      loadingOlderFollowing: socialService.feed.loadingOlderFollowing.value,
      hasMoreGlobal: socialService.feed.hasMoreGlobal.value,
      hasMoreFollowing: socialService.feed.hasMoreFollowing.value,
      feedError: socialService.feed.feedError.value,
      globalCount: socialService.feed.globalPosts.value.length,
      followingCount: socialService.feed.followingPosts.value.length,
    }),
    loadOlder: async (feed?: 'global' | 'following') => await socialService.feed.loadOlder(feed),
    refreshGlobal: async () => await socialService.feed.refreshGlobal(),
    refreshFollowing: () => socialService.feed.refreshFollowing(),
    thread: async (eventId: string) => {
      await socialService.feed.loadThread(eventId)
      return socialService.repliesFor(eventId).map(summarizeSocialPost)
    },
    loadEvent: async (eventId: string) => {
      const post = await socialService.feed.loadEvent(eventId)
      return post ? summarizeSocialPost(post) : null
    },
    announcements: () => JSON.parse(JSON.stringify(socialService.announcements.value)),
    radioStations: () => JSON.parse(JSON.stringify(socialService.radioStations())),
    discussionFor: (postId: string) => {
      const info = socialService.discussionFor(postId)
      return info ? JSON.parse(JSON.stringify(info)) : null
    },
    publish: async (input: import('./socialService').PublishPostInput) =>
      summarizeSocialPost(await socialService.publishPost(input)),
    reply: async (parentEventId: string, input: Parameters<typeof socialService.publishReply>[1]) => {
      const parent = socialService.getPost(parentEventId)
      if (!parent) throw new Error('Parent post not found in the feed')
      return summarizeSocialPost(await socialService.publishReply(parent, input))
    },
    fetchMedia: async (eventId: string, mediaId: string): Promise<string> => {
      const post = socialService.getPost(eventId)
      if (!post) throw new Error('Post not found in the feed')
      const media = post.payload.media.find((entry) => entry.id === mediaId)
      if (!media) throw new Error('Media reference not found on this post')
      return socialService.fetchMedia(post, media)
    },
    publishDiscussion: async (postId: string, info: Parameters<typeof socialService.publishDiscussion>[1]) =>
      JSON.parse(JSON.stringify(await socialService.publishDiscussion(postId, info))),
    publishRadio: async (info: Parameters<typeof socialService.publishRadio>[0], text?: string) =>
      JSON.parse(JSON.stringify(await socialService.publishRadio(info, text))),
    endRadio: async (info: Parameters<typeof socialService.endRadio>[0]) => socialService.endRadio(info),
    refresh: () => socialService.refresh(),
    react: async (eventId: string, content = '+', opts: { targetAuthor?: string; targetKind?: number } = {}) =>
      JSON.parse(JSON.stringify(await socialInteractionService.react(eventId, content, opts))),
    removeReaction: async (eventId: string) => { await socialInteractionService.removeReaction(eventId) },
    reactionSummary: (eventId: string) => JSON.parse(JSON.stringify(socialInteractionService.reactionSummaryFor(eventId))),
    reactions: (eventId: string) => JSON.parse(JSON.stringify(socialInteractionService.reactionsFor(eventId))),
    repost: async (eventId: string, opts: { authorPubkey?: string; kind?: number } = {}) =>
      JSON.parse(JSON.stringify(await socialInteractionService.repost({ eventId, ...opts }))),
    unrepost: async (eventId: string) => { await socialInteractionService.unrepost(eventId) },
    repostSummary: (eventId: string) => JSON.parse(JSON.stringify(socialInteractionService.repostSummaryFor(eventId))),
    reportsBy: (pubkey: string) => JSON.parse(JSON.stringify(socialInteractionService.repostsForAuthor(pubkey))),
    nip56Report: async (input: Parameters<typeof socialInteractionService.publishNip56Report>[0]) =>
      JSON.parse(JSON.stringify(await socialInteractionService.publishNip56Report(input))),
  },

  /** Public profile metadata, NIP-05 verification, follows and profile sharing. */
  profile: {
    get: (pubkey: string) => JSON.parse(JSON.stringify(profileService.get(pubkey))),
    displayName: (pubkey: string, fallback?: string) => profileService.displayName(pubkey, fallback),
    ensure: (pubkeys: string[]) => { profileService.ensureProfiles(pubkeys) },
    fetch: async (pubkey: string) => {
      profileService.ensureProfiles([pubkey])
      const events = await nostr.fetchEvents({ kinds: [0], authors: [pubkey.toLowerCase()], limit: 2 }, { timeoutMs: 3500 })
      let found = profileService.get(pubkey)
      for (const event of events) {
        const parsed = parseProfileMetadata(event)
        if (parsed && parsed.pubkey === pubkey.toLowerCase() && (!found || parsed.updatedAt > found.updatedAt)) found = parsed
      }
      return found ? JSON.parse(JSON.stringify(found)) : null
    },
    publish: async (input: Parameters<typeof profileService.publishProfile>[0]) =>
      JSON.parse(JSON.stringify(await profileService.publishProfile(input))),
    verifyNip05: async (identifier: string, pubkey: string) =>
      JSON.parse(JSON.stringify(await nip05Service.verify(identifier, pubkey))),
    nip05Result: (identifier: string, pubkey: string) => JSON.parse(JSON.stringify(nip05Service.peek(identifier, pubkey))),
    nip05Verified: (identifier: string, pubkey: string) => nip05Service.isVerified(identifier, pubkey),
    followers: (pubkey?: string) => {
      const pk = (pubkey ?? nostr.pubkey.value).toLowerCase()
      return socialGraphService.followersListFor(pk).map((f) => ({ ...f }))
    },
    following: (pubkey?: string) => {
      const pk = (pubkey ?? nostr.pubkey.value).toLowerCase()
      return socialGraphService.followingListFor(pk).map((c) => ({ ...c }))
    },
    counts: (pubkey: string) => JSON.parse(JSON.stringify(socialGraphService.countsFor(pubkey))),
    graphState: (pubkey?: string) =>
      JSON.parse(JSON.stringify(socialGraphService.profileGraphStateFor(pubkey ?? nostr.pubkey.value))),
    loadGraph: async (pubkey: string, force = false) => JSON.parse(JSON.stringify(await socialGraphService.loadProfileGraph(pubkey, { force }))),
    isFollowing: (pubkey: string) => socialGraphService.isFollowing(pubkey),
    mutual: (pubkey: string) => socialGraphService.mutualFollows(pubkey),
    follow: async (pubkey: string, petname?: string) => ({ ...(await socialGraphService.follow(pubkey, petname)) }),
    unfollow: async (pubkey: string) => { await socialGraphService.unfollow(pubkey) },
    setPetname: async (pubkey: string, name: string) => { await socialGraphService.setPetname(pubkey, name) },
    shareUri: (pubkey: string) => {
      const pk = normalizePubkeyInput(pubkey)
      return pk ? `nostr:${contactNpub(pk)}` : ''
    },
    resolve: (entity: string) => JSON.parse(JSON.stringify(parseNostrEntity(entity))),
  },

  /** NIP-51 lists: bookmarks, pinned notes, mute list and custom lists. */
  lists: {
    status: () => ({
      mutedPubkeys: [...listService.mutedPubkeys.value],
      mutedEventIds: [...listService.mutedEventIds.value],
      mutedHashtags: [...listService.mutedHashtags.value],
      mutedWords: [...listService.mutedWords.value],
      pinnedEventIds: [...listService.pinnedEventIds.value],
      bookmarkEventIds: [...listService.bookmarkEventIds.value],
      bookmarkAddresses: [...listService.bookmarkAddresses.value],
      customLists: JSON.parse(JSON.stringify(listService.customLists.value)),
      mutes: listService.mutedPubkeys.value,
      bookmarks: listService.bookmarkEventIds.value,
      pinned: listService.pinnedEventIds.value,
    }),
    mutedPubkeys: () => [...listService.mutedPubkeys.value],
    mutedHashtags: () => [...listService.mutedHashtags.value],
    mutedWords: () => [...listService.mutedWords.value],
    isMuted: (pubkey: string) => listService.isPubkeyMuted(pubkey),
    isEventMuted: (eventId: string) => listService.isEventMuted(eventId),
    isDeleted: (eventId: string, author?: string) => listService.isDeleted(eventId, author),
    mutePubkey: async (pubkey: string, opts?: { private?: boolean }) => { await listService.mutePubkey(pubkey, opts) },
    unmutePubkey: async (pubkey: string) => { await listService.unmutePubkey(pubkey) },
    muteEvent: async (eventId: string, opts?: { private?: boolean }) => { await listService.muteEvent(eventId, opts) },
    unmuteEvent: async (eventId: string) => { await listService.unmuteEvent(eventId) },
    muteHashtag: async (tag: string, opts?: { private?: boolean }) => { await listService.muteHashtag(tag, opts) },
    unmuteHashtag: async (tag: string) => { await listService.unmuteHashtag(tag) },
    muteWord: async (word: string, opts?: { private?: boolean }) => { await listService.muteWord(word, opts) },
    unmuteWord: async (word: string) => { await listService.unmuteWord(word) },
    bookmarks: () => [...listService.bookmarkEventIds.value],
    bookmarkAddresses: () => [...listService.bookmarkAddresses.value],
    isBookmarked: (eventId: string) => listService.isBookmarked(eventId),
    bookmark: async (eventId: string, opts?: { private?: boolean }) => { await listService.bookmarkEvent(eventId, opts) },
    unbookmark: async (eventId: string) => { await listService.unbookmarkEvent(eventId) },
    pinned: () => [...listService.pinnedEventIds.value],
    isPinned: (eventId: string) => listService.isPinned(eventId),
    pin: async (eventId: string, authorPubkey?: string) => { await listService.pinEvent(eventId, authorPubkey) },
    unpin: async (eventId: string) => { await listService.unpinEvent(eventId) },
    customLists: () => JSON.parse(JSON.stringify(listService.customLists.value)),
    createCustomList: async (input: Parameters<typeof listService.createCustomList>[0]) =>
      JSON.parse(JSON.stringify(await listService.createCustomList(input))),
    updateCustomList: async (identifier: string, patch: Parameters<typeof listService.updateCustomList>[1]) => {
      await listService.updateCustomList(identifier, patch)
    },
    deleteCustomList: async (identifier: string) => { await listService.deleteCustomList(identifier) },
    deleteOwnEvent: async (eventId: string) => { await listService.deleteOwnEvent(eventId) },
    refresh: () => listService.refresh(),
  },

  /** NIP-23 long-form articles (kind 30023). */
  articles: {
    publish: async (input: Parameters<typeof articleService.publishArticle>[0]) =>
      JSON.parse(JSON.stringify(await articleService.publishArticle(input))),
    get: async (pubkey: string, identifier: string) => {
      const a = await articleService.fetchArticle(pubkey, identifier)
      return a ? JSON.parse(JSON.stringify(a)) : null
    },
    getByEventId: async (eventId: string) => {
      const a = await articleService.fetchByEventId(eventId)
      return a ? JSON.parse(JSON.stringify(a)) : null
    },
    byAuthor: async (pubkey: string) => JSON.parse(JSON.stringify(await articleService.listAuthorArticles(pubkey))),
    delete: async (identifier: string) => { await articleService.deleteArticle(identifier) },
    resolve: (uri: string) => JSON.parse(JSON.stringify(articleService.parseNaddrOrNevent(uri))),
  },

  /** NIP-57 Lightning Zaps (separate from on-chain Bitcoin donations). */
  zaps: {
    resolveLnurl: async (pubkey: string) => JSON.parse(JSON.stringify(await zapService.resolveLnurl(pubkey))),
    createInvoice: async (input: Parameters<typeof zapService.createZapInvoice>[0]) =>
      JSON.parse(JSON.stringify(await zapService.createZapInvoice(input))),
    payWithWebLn: async (invoice: string) => await zapService.payWithWebLn(invoice),
    receiptsForEvent: async (eventId: string) => JSON.parse(JSON.stringify(await zapService.fetchReceiptsForEvent(eventId))),
    receiptsForProfile: async (pubkey: string) => JSON.parse(JSON.stringify(await zapService.fetchReceiptsForProfile(pubkey))),
    summaryForEvent: (eventId: string) => JSON.parse(JSON.stringify(zapService.summaryForEvent(eventId))),
    summaryForProfile: (pubkey: string) => JSON.parse(JSON.stringify(zapService.summaryForProfile(pubkey))),
    verifyReceipt: async (receipt: Parameters<typeof zapService.verifyReceiptWithEndpoint>[0], recipient: string) =>
      await zapService.verifyReceiptWithEndpoint(receipt, recipient),
  },

  /** Blossom media servers (NIP-B7) with NIP-98 authenticated uploads. */
  blossom: {
    servers: () => blossomService.getServers(),
    addServer: (url: string) => blossomService.addServer(url),
    removeServer: (url: string) => blossomService.removeServer(url),
    setServers: (servers: string[]) => blossomService.setServers(servers),
    uploadDataUrl: async (dataUrl: string, opts: Parameters<typeof blossomService.uploadDataUrl>[1] = {}) =>
      JSON.parse(JSON.stringify(await blossomService.uploadDataUrl(dataUrl, opts))),
    uploadFile: async (file: File, opts: Parameters<typeof blossomService.uploadFile>[1] = {}) =>
      JSON.parse(JSON.stringify(await blossomService.uploadFile(file, opts))),
  },

  /** NIP-50-aware search with local cache and NIP-19/NIP-05 fallback. */
  search: {
    query: async (query: string, opts?: { limit?: number }) => JSON.parse(JSON.stringify(await searchService.search(query, opts))),
    results: () => JSON.parse(JSON.stringify(searchService.results.value)),
    clear: () => searchService.clear(),
    resolve: (input: string) => JSON.parse(JSON.stringify(parseNostrEntity(input))),
  },

  /** Centralized social notifications. */
  socialNotifications: {
    list: () => JSON.parse(JSON.stringify(socialNotificationService.visibleItems)),
    unread: () => socialNotificationService.unreadCount,
    markRead: (id: string) => socialNotificationService.markRead(id),
    markAllRead: () => socialNotificationService.markAllRead(),
    clear: () => socialNotificationService.clear(),
  },

  /** Nostr-native games platform (nostr-pub-games/1): lobbies, actions, invites, spectators & four games. */
  games: {
    listGames: (filter?: Parameters<typeof gamesService.listGames>[0]) =>
      gamesService.listGames(filter).map((g) => JSON.parse(JSON.stringify(g))),
    getGame: async (gameId: string) => {
      await gamesService.refreshGame(gameId)
      const summary = gamesService.getGameSummary(gameId)
      return summary ? JSON.parse(JSON.stringify(summary)) : null
    },
    createGame: async (input: Parameters<typeof gamesService.createGame>[0]) =>
      JSON.parse(JSON.stringify(await gamesService.createGame(input))),
    joinGame: async (gameId: string, opts?: { invitationId?: string }) =>
      JSON.parse(JSON.stringify(await gamesService.joinGame(gameId, opts))),
    leaveGame: async (gameId: string) => {
      const res = await gamesService.leaveGame(gameId)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    readyGame: async (gameId: string, ready = true) => {
      const res = await gamesService.readyGame(gameId, ready)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    cancelGame: async (gameId: string) => {
      const res = await gamesService.cancelGame(gameId)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    invitePlayer: async (gameId: string, recipient: string, opts?: { message?: string }) =>
      JSON.parse(JSON.stringify(await gamesService.invitePlayer(gameId, recipient, opts))),
    acceptInvitation: async (invitationIdOrGameId: string) =>
      JSON.parse(JSON.stringify(await gamesService.acceptInvitation(invitationIdOrGameId))),
    declineInvitation: async (invitationIdOrGameId: string) =>
      JSON.parse(JSON.stringify(await gamesService.declineInvitation(invitationIdOrGameId))),
    revokeInvitation: async (invitationIdOrGameId: string) =>
      JSON.parse(JSON.stringify(await gamesService.revokeInvitation(invitationIdOrGameId))),
    getInvitations: () => JSON.parse(JSON.stringify(gamesService.getInvitations())),
    getGameState: async (gameId: string) => {
      if (!gamesService.getGameSummary(gameId)) await gamesService.refreshGame(gameId)
      const state = gamesService.getGameState(gameId)
      return state ? JSON.parse(JSON.stringify(state)) : null
    },
    getGameHistory: (gameId: string) => JSON.parse(JSON.stringify(gamesService.getGameHistory(gameId))),
    watchGame: async (gameId: string) => {
      const res = await gamesService.watchGame(gameId)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    unwatchGame: (gameId: string) => gamesService.unwatchGame(gameId),
    resign: async (gameId: string) => {
      const res = await gamesService.resign(gameId)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    requestRematch: async (gameId: string) =>
      JSON.parse(JSON.stringify(await gamesService.requestRematch(gameId))),
    getAvailableGameTypes: () => JSON.parse(JSON.stringify(gamesService.getAvailableGameTypes())),
    getRules: (gameType: GameType | string) => JSON.parse(JSON.stringify(gamesService.getRules(gameType))),
    refresh: async () => { await gamesService.refreshAll() },
    refreshGame: async (gameId: string) => {
      const res = await gamesService.refreshGame(gameId)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    shareReference: (gameId: string) => gamesService.shareReference(gameId),
    shareToSocial: async (gameId: string) => JSON.parse(JSON.stringify(await gamesService.publishSocialShare(gameId))),
    shareResult: async (gameId: string) => JSON.parse(JSON.stringify(await gamesService.shareResult(gameId))),
    coinGuessAvailability: (gameId: string) => JSON.parse(JSON.stringify(gamesService.getCoinGuessAvailability(gameId))),
    coinRevealStatus: (gameId: string) => JSON.parse(JSON.stringify(gamesService.getCoinRevealStatus(gameId))),
    submitChessMove: async (gameId: string, move: { from: string; to: string; promotion?: 'q' | 'r' | 'b' | 'n' }) => {
      const res = await gamesService.submitChessMove(gameId, move)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    chessLegalMoves: (gameId: string, from?: string) => JSON.parse(JSON.stringify(gamesService.getChessLegalMoves(gameId, from))),
    submitDamasMove: async (gameId: string, move: { from: number; to: number; path?: number[]; captures?: number[]; promoted?: boolean }) => {
      const res = await gamesService.submitDamasMove(gameId, move)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    damasLegalMoves: (gameId: string) => JSON.parse(JSON.stringify(gamesService.getDamasLegalMoves(gameId))),
    dealSueca: async (gameId: string, opts?: { deck?: import('./suecaEngine').SuecaCard[] }) => {
      const res = await gamesService.dealSuecaHand(gameId, opts)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    suecaLegalCards: (gameId: string) => gamesService.getSuecaLegalCards(gameId),
    getPrivateHand: (gameId: string) => JSON.parse(JSON.stringify(gamesService.getPrivateHand(gameId))),
    submitSuecaCard: async (gameId: string, cardId: string) => {
      const res = await gamesService.submitSuecaCard(gameId, cardId)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    coinCommit: async (gameId: string, coins: number) => {
      const res = await gamesService.submitCoinCommit(gameId, coins)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    coinGuess: async (gameId: string, guess: number) => {
      const res = await gamesService.submitCoinGuess(gameId, guess)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    coinReveal: async (gameId: string) => {
      const res = await gamesService.submitCoinReveal(gameId)
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    getMyCoinChoice: (gameId: string) => JSON.parse(JSON.stringify(gamesService.getMyCoinChoice(gameId))),
    drawOffer: async (gameId: string) => {
      const res = await gamesService.drawAction(gameId, 'offer')
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    drawAccept: async (gameId: string) => {
      const res = await gamesService.drawAction(gameId, 'accept')
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    drawDecline: async (gameId: string) => {
      const res = await gamesService.drawAction(gameId, 'decline')
      return res ? JSON.parse(JSON.stringify(res)) : null
    },
    /** Static ruleset info for all four games. */
    types: () => JSON.parse(JSON.stringify(GAME_TYPE_INFO)),
  },

  /** Post-linked Bitcoin donations: request events (kind 30080) + chain-verified status/totals. */
  donations: {
    list: (postEventId?: string) =>
      donationService.donations.value
        .filter((record) => !postEventId || record.payload.postEventId === postEventId)
        .map(summarizeDonationRecord),
    forPost: (postEventId: string) => donationService.donationsFor(postEventId).map(summarizeDonationRecord),
    summary: (postEventId: string) => JSON.parse(JSON.stringify(donationService.summaryFor(postEventId))),
    config: (postEventId: string) => {
      const config = donationService.configFor(postEventId)
      return config ? JSON.parse(JSON.stringify(config)) : null
    },
    setConfig: async (postEventId: string, input: { address: string; network: import('./escrowBitcoin').EscrowNetwork }) =>
      JSON.parse(JSON.stringify(await donationService.setPostDonationConfig(postEventId, input))),
    create: async (input: { postEventId: string; amountSats: number; donorName?: string }) =>
      summarizeDonationRecord(await donationService.createDonation(input)),
    attachPayment: async (donationId: string, txid: string) =>
      summarizeDonationRecord(await donationService.attachPayment(donationId, txid)),
    verify: async (donationId: string) => {
      const record = await donationService.verifyDonation(donationId)
      return record ? summarizeDonationRecord(record) : null
    },
    recentConfirmed: (limit = 5) => donationService.recentConfirmedDonations(limit).map(summarizeDonationRecord),
    refresh: () => donationService.refresh(),
  },

  /** Post-linked live audio conversations: metadata, permissions, PTT/VAD, moderation + P2P audio tree. */
  audio: {
    rooms: () => audioService.rooms.value.map(summarizeAudioRoom),
    liveRooms: () => audioService.liveRooms().map(summarizeAudioRoom),
    room: (conversationId: string) => {
      const room = audioService.getRoom(conversationId)
      return room ? summarizeAudioRoom(room) : null
    },
    roomsForPost: (postEventId: string, includeEnded = false) =>
      audioService.roomsForPost(postEventId, { includeEnded }).map(summarizeAudioRoom),
    createRoom: async (input: import('./audioService').CreateAudioRoomInput) =>
      summarizeAudioRoom(await audioService.createRoom(input)),
    updateRoom: async (conversationId: string, patch: import('./audioService').UpdateAudioRoomInput) =>
      summarizeAudioRoom(await audioService.updateRoom(conversationId, patch)),
    endRoom: (conversationId: string) => audioService.endRoom(conversationId),
    join: async (conversationId: string, options: { name?: string } = {}) => {
      const session = await audioService.join(conversationId, options)
      return summarizeAudioSession(session)
    },
    leave: () => audioService.leave(),
    current: () => {
      const session = audioService.activeSession.value
      return session ? summarizeAudioSession(session) : null
    },
    requestToSpeak: async (password?: string) => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      return JSON.parse(JSON.stringify(await session.requestToSpeak(password)))
    },
    cancelSpeakRequest: async () => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.cancelSpeakRequest()
    },
    approveSpeak: async (requestId: string) => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.approveSpeak(requestId)
    },
    rejectSpeak: async (requestId: string, reason = '') => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.rejectSpeak(requestId, reason)
    },
    revokeSpeaker: async (pubkey: string, reason = '') => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.revokeSpeaker(pubkey, reason)
    },
    removeParticipant: async (pubkey: string, reason = '') => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.removeParticipant(pubkey, reason)
    },
    addModerator: async (pubkey: string) => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.addModerator(pubkey)
    },
    removeModerator: async (pubkey: string) => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.removeModerator(pubkey)
    },
    enableMicrophone: async () => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.enableMicrophone()
    },
    disableMicrophone: () => audioService.activeSession.value?.disableMicrophone(),
    enableCamera: async () => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.enableCamera()
    },
    disableCamera: () => audioService.activeSession.value?.disableCamera(),
    enableScreenShare: async () => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.enableScreenShare()
    },
    disableScreenShare: () => audioService.activeSession.value?.disableScreenShare(),
    pushToTalkStart: async () => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.startPushToTalk()
    },
    pushToTalkStop: () => audioService.activeSession.value?.stopPushToTalk(),
    enableVoiceDetection: async () => {
      const session = audioService.activeSession.value
      if (!session) throw new Error('Join an audio conversation first')
      await session.enableVoiceDetection()
    },
    disableVoiceDetection: () => audioService.activeSession.value?.disableVoiceDetection(),
    refresh: () => audioService.refresh(),
  },

  /** Unified platform moderation, governance, reports and product text scanning. Ordinary moderation is 1-of-N; escrow/dispute quorum is ceil(N/2). */
  moderation: {
    // Existing product text scanner (compatibility preserved).
    bannedWords: () => BANNED_WORDS.map((entry) => ({ ...entry })),
    bannedWordsByLanguage: () => bannedWordsByLanguage(),
    scanText: (text: string) => findBannedWords(text),
    scanProduct: (product: Parameters<typeof productBannedMatches>[0]) => productBannedMatches(product),
    scanProducts: (products: Parameters<typeof scanProductsForBannedWords>[0]) => scanProductsForBannedWords(products),

    // --- Governance / authoritative moderator status ---
    status: () => {
      const g = platformModerationService.governanceStatus()
      const me = nostr.pubkey.value?.toLowerCase() ?? ''
      return {
        ...JSON.parse(JSON.stringify(g)),
        isModerator: platformModerationService.isModeratorNow(me),
        myScopes: platformModerationService.moderatorScopesFor(me),
        trustedRoots: [...platformModerationService.trustedRoots.value],
        enforcement: JSON.parse(JSON.stringify(platformModerationService.profileEnforcement(me))),
        storeBans: JSON.parse(JSON.stringify(platformModerationService.storeBansFor(me))),
        countingRule: 'ordinary-content-moderation=1-of-N; escrow-dispute=ceil(N/2)',
      }
    },
    configureGovernanceRoots: (roots: string[]) => {
      const normalized = platformModerationService.configureGovernanceRoots(roots)
      // Keep the Dating-specific governance view synchronized through the same shared config event.
      datingService.configureGovernanceRoots(normalized)
      return normalized
    },
    bootstrapFirstModerator: async (pubkey?: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.bootstrapFirstModerator(pubkey))),
    activeModerators: (scopes?: import('./datingProtocol').ModeratorScope[]) =>
      platformModerationService.activeModerators(scopes),
    moderatorScopes: (pubkey?: string) => platformModerationService.moderatorScopesFor(pubkey),
    isModerator: (pubkey?: string, scope?: import('./datingProtocol').ModeratorScope) =>
      platformModerationService.isModeratorNow(pubkey ?? nostr.pubkey.value, scope),
    addModerator: async (pubkey: string, scopes?: import('./datingProtocol').ModeratorScope[]) =>
      JSON.parse(JSON.stringify(await platformModerationService.addModerator(pubkey, scopes))),
    removeModerator: async (pubkey: string, reason?: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.removeModerator(pubkey, reason))),
    suspendModerator: async (pubkey: string, durationHoursOrUntil: number, reason?: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.suspendModerator(pubkey, durationHoursOrUntil, reason))),
    restoreModerator: async (pubkey: string, reason?: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.restoreModerator(pubkey, reason))),

    // --- Reports / cases / evidence ---
    reportCategories: (): Array<{ category: PlatformReportCategory; label: string }> =>
      PLATFORM_REPORT_CATEGORIES.map((category) => ({ category, label: PLATFORM_REPORT_CATEGORY_LABELS[category] })),
    prepareEvidenceUpload: (file: File) => platformModerationService.prepareEvidenceUpload(file),
    submitReport: async (input: Parameters<typeof platformModerationService.submitReport>[0]) =>
      await platformModerationService.submitReport(input),
    myReports: () => JSON.parse(JSON.stringify(platformModerationService.myReports())),
    submitAppeal: (input: Parameters<typeof platformModerationService.submitAppeal>[0]) =>
      platformModerationService.submitAppeal(input),
    myDecisions: (pubkey?: string) => JSON.parse(JSON.stringify(platformModerationService.myDecisions(pubkey))),
    cases: (filter: Parameters<typeof platformModerationService.listCases>[0] = {}) =>
      JSON.parse(JSON.stringify(platformModerationService.listCases(filter))),
    refresh: () => platformModerationService.refreshCases(),
    casesForTarget: (targetType: import('./platformModerationProtocol').PlatformReportTargetType | 'dating', targetId: string) =>
      JSON.parse(JSON.stringify(platformModerationService.casesForTarget(targetType, targetId))),
    addNote: (reportId: string, text: string) => platformModerationService.addModerationNote(reportId, text),
    evidence: (reportId: string, fileId: string) => platformModerationService.getEvidenceDataUrl(reportId, fileId),
    evidenceAccessLog: (reportId?: string) =>
      JSON.parse(JSON.stringify(platformModerationService.evidenceAccessHistory(reportId))),

    // --- Ordinary moderation (1-of-N) ---
    moderate: async (input: Parameters<typeof platformModerationService.moderate>[0]) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate(input))),
    approvePost: async (eventId: string, reason = 'Approved by moderator') =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'approve', targetType: 'post', targetId: eventId, reason }))),
    rejectPost: async (eventId: string, reason: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'reject', targetType: 'post', targetId: eventId, reason }))),
    removePost: async (eventId: string, reason: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'remove', targetType: 'post', targetId: eventId, reason }))),
    restorePost: async (eventId: string, reason: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'restore', targetType: 'post', targetId: eventId, reason }))),
    approveStore: async (storeAddress: string, reason = 'Approved by moderator') =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'approve', targetType: 'store', targetId: storeAddress, storeAddress, reason }))),
    rejectStore: async (storeAddress: string, reason: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'reject', targetType: 'store', targetId: storeAddress, storeAddress, reason }))),
    removeStore: async (storeAddress: string, reason: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'remove', targetType: 'store', targetId: storeAddress, storeAddress, reason }))),
    restoreStore: async (storeAddress: string, reason: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'restore', targetType: 'store', targetId: storeAddress, storeAddress, reason }))),
    approveProduct: async (storeAddress: string, productId: string, reason = 'Approved by moderator') =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'approve', targetType: 'product', storeAddress, productId, reason }))),
    rejectProduct: async (storeAddress: string, productId: string, reason: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'reject', targetType: 'product', storeAddress, productId, reason }))),
    removeProduct: async (storeAddress: string, productId: string, reason: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'remove', targetType: 'product', storeAddress, productId, reason }))),
    restoreProduct: async (storeAddress: string, productId: string, reason: string) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'restore', targetType: 'product', storeAddress, productId, reason }))),
    editProduct: async (
      storeAddress: string,
      productId: string,
      edits: import('./datingProtocol').ProductModerationEdits,
      reason: string,
    ) => JSON.parse(JSON.stringify(await platformModerationService.moderate({ action: 'edit', targetType: 'product', storeAddress, productId, edits, reason }))),
    banStorePublisher: async (
      targetPubkey: string,
      storeAddress: string,
      options: { reason: string; durationHours?: number; expiresAt?: number },
    ) =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({
        action: 'store-ban',
        targetType: 'store-publish',
        targetPubkey,
        storeAddress,
        reason: options.reason,
        ...(options.durationHours !== undefined ? { durationHours: options.durationHours } : {}),
        ...(options.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {}),
      }))),
    unbanStorePublisher: async (targetPubkey: string, storeAddress: string, reason = 'Store publishing ban lifted') =>
      JSON.parse(JSON.stringify(await platformModerationService.moderate({
        action: 'store-unban',
        targetType: 'store-publish',
        targetPubkey,
        storeAddress,
        reason,
      }))),
    storeBans: (pubkey?: string) => JSON.parse(JSON.stringify(platformModerationService.storeBansFor(pubkey ?? nostr.pubkey.value))),
    profileEnforcement: (pubkey?: string) => JSON.parse(JSON.stringify(platformModerationService.profileEnforcement(pubkey ?? nostr.pubkey.value))),
    restrictions: (pubkey?: string) => JSON.parse(JSON.stringify(platformModerationService.restrictionsFor(pubkey))),
    checkStorePublish: (storeAddress: string, pubkey?: string) => {
      const pk = (pubkey ?? nostr.pubkey.value).toLowerCase()
      const ban = platformModerationService.storeBanFor(storeAddress, pk)
      const enforcement = platformModerationService.profileEnforcement(pk)
      return {
        allowed: !ban && !(enforcement.removed || enforcement.suspended || enforcement.restricted),
        storeBan: ban ? JSON.parse(JSON.stringify(ban)) : null,
        profileEnforcement: JSON.parse(JSON.stringify(enforcement)),
      }
    },

    // --- Escrow / dispute quorum (ceil(N/2)) ---
    quorumThreshold: (eligibleCount: number) => calculateQuorumThreshold(eligibleCount),
    disputeQuorum: (orderId: string, targetType: 'dispute' | 'escrow' = 'dispute') =>
      JSON.parse(JSON.stringify(platformModerationService.disputeQuorum(targetType, orderId))),
    approveDispute: async (orderId: string, decision: 'release' | 'refund', reason = '') => {
      const contract = escrowService.recordFor(orderId)?.contract
      const conflictPubkeys = contract
        ? [contract.buyerPubkey, contract.sellerPubkey, ...(contract.arbitratorPubkey ? [contract.arbitratorPubkey] : [])]
        : []
      return JSON.parse(
        JSON.stringify(await platformModerationService.approveDisputeDecision(orderId, decision, reason, { conflictPubkeys })),
      )
    },

    // --- Audit ---
    auditLog: (filter?: { targetType?: string; targetId?: string; action?: string }) =>
      JSON.parse(JSON.stringify(platformModerationService.auditLog(filter ?? {}))),
    governanceAuditLog: () => JSON.parse(JSON.stringify(platformModerationService.governanceAuditEntries())),

    // --- Anonymous moderator governance (no public election/roster) ---
    privateGovernanceStatus: () => JSON.parse(JSON.stringify(anonymousGovernanceService.status())),
    createModeratorActivation: () =>
      JSON.parse(JSON.stringify(anonymousGovernanceService.createActivationToken())),
    importModeratorActivation: (token: import('./anonymousGovernanceProtocol').GovActivationRecord) =>
      JSON.parse(JSON.stringify(anonymousGovernanceService.importActivationToken(token))),
    bootstrapAnonymousGovernance: async (
      target?: string,
      activation?: import('./anonymousGovernanceProtocol').GovActivationRecord,
    ) => JSON.parse(JSON.stringify(await anonymousGovernanceService.bootstrapFirstModerator(target, activation))),
    proposeModeratorAdmission: async (
      npub: string,
      activation: import('./anonymousGovernanceProtocol').GovActivationRecord,
    ) => await anonymousGovernanceService.proposeAdmission(npub, activation),
    proposeModeratorRemoval: async (npub: string) => await anonymousGovernanceService.proposeRemoval(npub),
    approveGovernanceDecision: async (decisionId: string) =>
      await anonymousGovernanceService.approveDecision(decisionId),
    rejectGovernanceDecision: async (decisionId: string) =>
      await anonymousGovernanceService.rejectDecision(decisionId),
    pendingGovernanceDecisions: () =>
      JSON.parse(JSON.stringify(anonymousGovernanceService.pendingDecisionSummaries())),
  },

  /**
   * Anonymous moderator governance API. Admission and removal are private,
   * continuous strict-majority consensus over Semaphore membership proofs.
   * There is no public roster, election, candidate list or vote page.
   */
  governance: {
    status: () => JSON.parse(JSON.stringify(anonymousGovernanceService.status())),
    majorityThreshold: (eligibleCount: number) => requiredApprovalsFor(eligibleCount),
    createActivationToken: (opts?: { createdAt?: number; salt?: string }) =>
      JSON.parse(JSON.stringify(anonymousGovernanceService.createActivationToken(opts))),
    importActivationToken: (token: import('./anonymousGovernanceProtocol').GovActivationRecord) =>
      JSON.parse(JSON.stringify(anonymousGovernanceService.importActivationToken(token))),
    activationTokens: () => JSON.parse(JSON.stringify(anonymousGovernanceService.localActivationTokens())),
    bootstrap: async (
      target?: string,
      activation?: import('./anonymousGovernanceProtocol').GovActivationRecord,
      opts?: { createdAt?: number },
    ) => JSON.parse(JSON.stringify(await anonymousGovernanceService.bootstrapFirstModerator(target, activation, opts))),
    bootstrapFirstModerator: async (
      target?: string,
      activation?: import('./anonymousGovernanceProtocol').GovActivationRecord,
      opts?: { createdAt?: number },
    ) => JSON.parse(JSON.stringify(await anonymousGovernanceService.bootstrapFirstModerator(target, activation, opts))),
    proposeAdmission: async (
      npub: string,
      activation: import('./anonymousGovernanceProtocol').GovActivationRecord,
    ) => await anonymousGovernanceService.proposeAdmission(npub, activation),
    proposeRemoval: async (npub: string) => await anonymousGovernanceService.proposeRemoval(npub),
    approve: async (decisionId: string) => await anonymousGovernanceService.approveDecision(decisionId),
    reject: async (decisionId: string) => await anonymousGovernanceService.rejectDecision(decisionId),
    pendingDecisions: () => JSON.parse(JSON.stringify(anonymousGovernanceService.pendingDecisionSummaries())),
    pendingDecision: (decisionId: string) =>
      JSON.parse(JSON.stringify(anonymousGovernanceService.pendingDecision(decisionId))),
    myVote: (decisionId: string) => anonymousGovernanceService.myVoteFor(decisionId),
    outcomes: () => JSON.parse(JSON.stringify(anonymousGovernanceService.outcomes())),
    /** Refuses roster enumeration by design. */
    roster: (): never => anonymousGovernanceService.roster(),
    isModerator: (pubkey?: string) => {
      const pk = (pubkey ?? nostr.pubkey.value).toLowerCase()
      if (pk === (nostr.pubkey.value ?? '').toLowerCase()) return anonymousGovernanceService.isModerator.value
      return false
    },
    isRevoked: (pubkey?: string) => isGovernanceRevokedAt(pubkey ?? nostr.pubkey.value, Date.now()),
    debugPublicState: () => JSON.parse(JSON.stringify(anonymousGovernanceService.debugPublicState())),
  },

  /** NIP-04 encrypted direct messages, contacts and private WebRTC room invitations. */
  messenger: {
    contacts: () => messengerService.contacts.value.map((contact) => ({ ...contact })),
    addContact: async (pubkeyOrNpub: string, name?: string) => ({ ...(await messengerService.addContact(pubkeyOrNpub, name)) }),
    removeContact: (pubkeyOrNpub: string): Promise<void> => messengerService.removeContact(pubkeyOrNpub),
    conversations: () =>
      messengerService.conversations().map((conversation) => ({
        peerPubkey: conversation.peerPubkey,
        peerNpub: conversation.peerNpub,
        name: conversation.name,
        lastMessage: summarizeMessage(conversation.lastMessage),
        lastTs: conversation.lastTs,
        unread: conversation.unread,
      })),
    messages: (peerPubkeyOrNpub: string) => {
      const peer = normalizePubkeyInput(peerPubkeyOrNpub)
      if (!peer) return []
      return messengerService.messagesFor(peer).map(summarizeMessage)
    },
    sendMessage: async (
      peerPubkeyOrNpub: string,
      text: string,
      opts?: { replyTo?: string; subject?: string; transport?: 'nip17' | 'nip4' },
    ) => summarizeMessage(await messengerService.sendMessage(peerPubkeyOrNpub, text, opts)),
    sendFileMessage: async (
      peerPubkeyOrNpub: string,
      attachment: import('./nip17Protocol').Nip17FileAttachment,
      opts?: { text?: string; replyTo?: string; subject?: string },
    ) => summarizeMessage(await messengerService.sendFileMessage(peerPubkeyOrNpub, attachment, opts)),
    loadOlder: async (peerPubkeyOrNpub: string, limit?: number) => { await messengerService.loadOlderMessages(peerPubkeyOrNpub, limit) },
    sendInvite: async (peerPubkeyOrNpub: string, invite: RoomInvite) =>
      summarizeMessage(await messengerService.sendInvite(peerPubkeyOrNpub, normalizeRoomInvite(invite))),
    /** Send one encrypted real-time location update (active or stop) as a NIP-04 DM. */
    sendLocation: async (
      peerPubkeyOrNpub: string,
      input: {
        lat: number
        lng: number
        sessionId?: string
        accuracy?: number
        label?: string
        active?: boolean
        updatedAt?: number
      },
    ) =>
      summarizeMessage(
        await messengerService.sendLocationShare(
          peerPubkeyOrNpub,
          buildLiveLocationShare({
            sessionId: input.sessionId ?? `loc-${randomId(8)}`,
            lat: input.lat,
            lng: input.lng,
            accuracy: input.accuracy,
            label: input.label,
            active: input.active !== false,
            updatedAt: input.updatedAt ?? Date.now(),
          }),
        ),
      ),
    /** Stop an outgoing live location session by sending an encrypted active:false update. */
    stopLocation: async (peerPubkeyOrNpub: string, sessionId?: string) => {
      const peer = normalizePubkeyInput(peerPubkeyOrNpub)
      if (!peer) throw new Error('Enter a valid npub1… or hex public key for the recipient')
      const latest = messengerService.latestLocationMessage(peer, {
        fromMe: true,
        ...(sessionId ? { sessionId } : {}),
      })
      if (!latest?.location) throw new Error('No outgoing live location share found for this contact')
      return summarizeMessage(
        await messengerService.sendLocationShare(
          peer,
          buildLiveLocationShare({
            ...latest.location,
            active: false,
            updatedAt: Date.now(),
          }),
        ),
      )
    },
    /** Create/reuse a private room with a generated strong password and send the invite via NIP-04 DM. */
    inviteToRoom: async (peerPubkeyOrNpub: string, options: CreateInviteApiOptions = {}) => {
      const created = await app.createRoomInvite(peerPubkeyOrNpub, options)
      return { invite: { ...created.invite }, reusedRoom: created.reusedRoom }
    },
    /** Join the private room contained in a received invitation. */
    acceptInvite: async (
      invite: RoomInvite,
      options: { name?: string; tracks?: JoinOptions['tracks'] } = {},
    ): Promise<SessionHandle> => new SessionHandle(await app.acceptRoomInvite(invite, options)),
    generatePassword: (length?: number): string => generateStrongPassword(length),
  },

  /** Community moderation: NIP-56 marketplace reports and hide rules for spam/unavailable/stale listings. */
  reports: {
    /** Reports from relays, optionally filtered by store address / product id (null = store-level). */
    list: (filter: { storeAddress?: string; productId?: string | null } = {}) =>
      reportService.reports.value
        .filter((report) => {
          if (filter.storeAddress && report.storeAddress !== filter.storeAddress) return false
          if (filter.productId !== undefined && report.productId !== filter.productId) return false
          return true
        })
        .map(summarizeMarketReport),
    categories: () =>
      REPORT_CATEGORIES.map((category) => ({
        category,
        label: REPORT_CATEGORY_LABELS[category],
      })),
    config: () => ({
      reportThreshold: TIMINGS.reportThreshold,
      staleDays: TIMINGS.reportStaleDays,
    }),
    /** Publish a signed kind-1984 report for a store (and optional productId). */
    submit: async (
      storeAddress: string,
      options: { category: ReportCategory; productId?: string; note?: string },
    ) => {
      const store = storeService.storeByAddress(storeAddress)
      if (!store) throw new Error('Store not found in the feed')
      let product = null
      if (options.productId) {
        const payload = storeService.payloadFor(store)
        if (!payload) throw new Error('Unlock this private store before reporting one of its products')
        product = payload.products.find((entry) => entry.id === options.productId) ?? null
        if (!product) throw new Error('Product not found in this store')
      }
      const record = await reportService.submitReport(store, product, options.category, options.note ?? '')
      return summarizeMarketReport(record)
    },
    isStoreHidden: (storeAddress: string) => {
      const store = storeService.storeByAddress(storeAddress)
      return store ? reportService.isStoreHidden(store) : false
    },
    isProductHidden: (storeAddress: string, productId: string) => {
      const store = storeService.storeByAddress(storeAddress)
      return store ? reportService.isProductHidden(store, productId) : false
    },
    hiddenStores: () =>
      storeService.stores.value.filter((store) => reportService.isStoreHidden(store)).map(summarizeStore),
    reportCount: (storeAddress: string, productId: string | null = null) =>
      reportService.reportCount(storeAddress, productId),
  },

  /** Self-custodial Bitcoin escrow: marketplace 2-of-3 (buyer/seller/arbitrator) + legacy 2-of-2. */
  escrow: {
    /** All escrow contract/action records from relays. */
    records: () => escrowService.records.value.map(summarizeEscrowRecord),
    /** Escrow record for one order id, or null. */
    get: (orderId: string) => {
      const record = escrowService.recordFor(orderId)
      return record ? summarizeEscrowRecord(record) : null
    },
    /** Encrypted escrow-request DM records (buyer outgoing and seller incoming). */
    requests: () => messengerService.escrowRequests.value.map(summarizeEscrowRequest),
    /** This identity's self-custodial Bitcoin payout/refund wallet (derived from its Nostr key). */
    wallet: (network?: EscrowNetwork): EscrowWallet => escrowService.currentWallet(network),
    /** Buyer starts escrow for a locked order by sending an encrypted escrow-request DM. */
    request: async (orderId: string, options: RequestEscrowOptions = {}) =>
      summarizeEscrowRequest(await escrowService.requestEscrow(orderId, options)),
    /** Seller accepts the buyer's latest escrow request (v2 2-of-3 or legacy 2-of-2). */
    accept: async (orderId: string, options: AcceptEscrowOptions = {}) =>
      summarizeEscrowRecord(await escrowService.acceptEscrowRequest(orderId, options)),
    /** Seller accepts an immutable marketplace order snapshot and proposes a 2-of-3 contract. */
    acceptOrder: async (orderId: string, options: import('./escrowService').AcceptOrderOptions = {}) =>
      summarizeEscrowRecord(await escrowService.acceptOrder(orderId, options)),
    /** Buyer, seller or arbitrator co-signs the escrow contract with identical terms. */
    sign: async (orderId: string) => summarizeEscrowRecord(await escrowService.signEscrowContract(orderId)),
    /** Arbitrator accepts an open dispute. */
    acceptArbitration: async (orderId: string) =>
      summarizeEscrowRecord(await escrowService.acceptArbitration(orderId)),
    /** Arbitrator records a release/refund decision (still needs a second 2-of-3 signature on-chain). */
    decideArbitration: async (orderId: string, decision: 'release' | 'refund', reason = '') =>
      summarizeEscrowRecord(await escrowService.decideArbitration(orderId, decision, reason)),
    /** Read-only chain verification of the escrow deposit and confirmations (either party). */
    verifyDeposit: async (orderId: string) => escrowService.verifyEscrowDeposit(orderId),
    /** Verify the confirmed deposit on-chain and publish the funded action. */
    confirmFunding: async (orderId: string) =>
      summarizeEscrowRecord(await escrowService.confirmEscrowFunding(orderId)),
    /** Cancel an accepted but unfunded escrow (either party). */
    cancel: async (orderId: string, reason?: string) =>
      summarizeEscrowRecord(await escrowService.cancelEscrow(orderId, reason)),
    /** Flag a funded escrow as disputed (self escrow has no arbitrator; both parties must agree). */
    dispute: async (orderId: string, reason?: string) =>
      summarizeEscrowRecord(await escrowService.disputeEscrow(orderId, reason)),
    /** Seller marks a funded escrow order delivered. */
    markDelivered: async (orderId: string) =>
      summarizeEscrowRecord(await escrowService.markDelivered(orderId)),
    /** Buyer signs a release PSBT paying the seller (requires delivered state). */
    createRelease: async (orderId: string) =>
      summarizeEscrowRecord(await escrowService.createReleasePsbt(orderId)),
    /** Seller validates, co-signs, finalizes and broadcasts the release PSBT, publishing released. */
    finalizeRelease: async (orderId: string) =>
      summarizeEscrowRecord(await escrowService.finalizeRelease(orderId)),
    /** Buyer or seller starts a refund PSBT back to the buyer's refund address. */
    requestRefund: async (orderId: string) =>
      summarizeEscrowRecord(await escrowService.requestRefund(orderId)),
    /** Counterparty co-signs, finalizes and broadcasts the refund PSBT, publishing refunded. */
    finalizeRefund: async (orderId: string) =>
      summarizeEscrowRecord(await escrowService.finalizeRefund(orderId)),
  },

  /** Browser geolocation live sharing in Messenger chats (both peers can share at once). */
  location: {
    /** Active outgoing live-location sessions. */
    sharing: () => Object.values(liveLocationManager.shares).map((session) => ({ ...session })),
    /** Start watching browser geolocation and streaming encrypted updates to a contact. */
    start: async (peerPubkeyOrNpub: string, options: StartLiveLocationOptions = {}) => ({
      ...(await liveLocationManager.start(peerPubkeyOrNpub, options)),
    }),
    /** Stop sharing with a contact and send an active:false update. */
    stop: (peerPubkeyOrNpub: string): Promise<boolean> => liveLocationManager.stop(peerPubkeyOrNpub),
  },

  /** 1:1 call mode: private WebRTC call + generated password delivered via encrypted Nostr DM. */
  calls: {
    /** Current incoming/outgoing/connecting/connected/ended call snapshot, or null. */
    current: () => app.currentCallSnapshot(),
    /** Create a private room, send a call invitation DM and enter the outgoing call screen. */
    start: (peerPubkeyOrNpub: string, options: StartCallOptions = {}) => app.startCall(peerPubkeyOrNpub, options),
    /** Accept the current incoming call; joins the hidden private room and returns the session handle. */
    accept: async (options: AcceptCallOptions = {}): Promise<SessionHandle> => {
      const session = await app.acceptIncomingCall(options)
      return new SessionHandle(session)
    },
    /** Join a call directly from a call invitation card (e.g. after the ring screen timed out). */
    joinInvite: async (invite: RoomInvite, options: AcceptCallOptions = {}): Promise<SessionHandle> => {
      const session = await app.joinCallFromInvite(invite, options)
      return new SessionHandle(session)
    },
    /** Decline the current incoming call (sends an encrypted declined signal to the caller). */
    decline: (): Promise<void> => app.declineIncomingCall(),
    /** Cancel an outgoing ring or hang up a connecting/connected call. */
    hangup: (): Promise<void> => app.hangupCall(),
    /** Close an ended-call screen immediately. */
    dismiss: (): void => app.dismissCall(),
  },

  /** Privacy-first decentralized Dating: profiles, encrypted discovery, likes/matches, NIP-44 messages, reports, moderation and appeals. */
  dating: {
    status: () => ({
      loading: datingService.loading.value,
      ready: datingService.ready.value,
      isModerator: datingService.isModeratorNow(),
      trustedRoots: [...datingService.trustedRoots.value],
      ageIssuers: [...datingService.trustedAgeIssuers.value],
      profile: summarizeDatingProfile(datingService.profile.value),
      enforcement: JSON.parse(JSON.stringify(datingService.myEnforcement())),
      governance: datingService.governance.value ? JSON.parse(JSON.stringify(datingService.governance.value.payload)) : null,
      blocked: [...datingService.blocked.value],
      matches: datingService.matches.value.length,
      outgoingLoves: datingService.outgoingLoves().length,
      cards: Object.keys(datingService.cards.value).length,
    }),
    configureGovernanceRoots: (roots: string[]) => datingService.configureGovernanceRoots(roots),
    configureAgeIssuers: (issuers: string[]) => datingService.configureAgeIssuers(issuers),
    profile: () => summarizeDatingProfile(datingService.profile.value),
    saveProfile: async (input: import('./datingService').DatingProfileInput) =>
      summarizeDatingProfile(await datingService.saveProfile(input)),
    setVisibility: async (visibility: DatingVisibility) =>
      summarizeDatingProfile(await datingService.setVisibility(visibility)),
    deactivateProfile: () => datingService.deactivateProfile(),
    deleteProfile: () => datingService.deleteProfile(),
    addPhoto: async (file: File, visibility?: import('./datingProtocol').DatingPhotoVisibility) =>
      summarizeDatingPhoto(await datingService.addPhoto(file, visibility)),
    updatePhoto: async (photoId: string, patch: { visibility?: import('./datingProtocol').DatingPhotoVisibility; caption?: string }) =>
      (await datingService.updatePhoto(photoId, patch)).map(summarizeDatingPhoto),
    setMainPhoto: async (photoId: string) => (await datingService.setMainPhoto(photoId)).map(summarizeDatingPhoto),
    reorderPhotos: async (ids: string[]) => (await datingService.reorderPhotos(ids)).map(summarizeDatingPhoto),
    deletePhoto: async (photoId: string) => (await datingService.deletePhoto(photoId)).map(summarizeDatingPhoto),
    photoUrl: (ownerPubkey: string, photoId: string, variant: 'preview' | 'thumb' = 'thumb') =>
      datingService.photoDataUrlFor(ownerPubkey, photoId, variant),
    discover: (options: { query?: string; limit?: number; offset?: number; preferences?: Partial<DatingPreferences> } = {}) =>
      JSON.parse(JSON.stringify(datingService.discover(options))),
    card: (pubkey: string) => {
      const card = datingService.getCard(pubkey)
      return card ? JSON.parse(JSON.stringify(card)) : null
    },
    fetchCard: async (pubkey: string) => {
      const card = await datingService.fetchProfileCard(pubkey)
      return card ? JSON.parse(JSON.stringify(card)) : null
    },
    incomingLikes: () => JSON.parse(JSON.stringify(datingService.incomingLikeList())),
    receivedLoves: () => JSON.parse(JSON.stringify(datingService.receivedLoves())),
    receivedLovesCount: () => datingService.receivedLovesCount(),
    outgoingLoves: () => JSON.parse(JSON.stringify(datingService.outgoingLoves())),
    loveState: (pubkey: string) => JSON.parse(JSON.stringify(datingService.loveState(pubkey))),
    like: async (pubkey: string) => {
      const res = await datingService.like(pubkey)
      return JSON.parse(JSON.stringify(res))
    },
    unlike: (pubkey: string) => datingService.unlike(pubkey),
    pass: (pubkey: string) => datingService.pass(pubkey),
    block: (pubkey: string) => datingService.block(pubkey),
    unblock: (pubkey: string) => datingService.unblock(pubkey),
    dismissIncomingLike: (pubkey: string) => datingService.dismissIncomingLike(pubkey),
    matches: () =>
      datingService.matches.value.map((m) => {
        const view = datingService.matchView(m.matchId)
        return view ? JSON.parse(JSON.stringify(view)) : null
      }).filter(Boolean),
    match: (matchId: string) => {
      const view = datingService.matchView(matchId)
      return view ? JSON.parse(JSON.stringify(view)) : null
    },
    messages: (matchId: string) => JSON.parse(JSON.stringify(datingService.messagesForMatch(matchId))),
    sendMessage: async (
      matchId: string,
      text: string,
      attachment?: { name: string; mime: string; dataUrl: string; width?: number; height?: number },
    ) => JSON.parse(JSON.stringify(await datingService.sendMessage(matchId, text, attachment))),
    markMatchRead: (matchId: string) => datingService.markMatchRead(matchId),
    unmatch: (matchId: string) => datingService.unmatch(matchId),
    rotateMatchKey: (matchId: string) => datingService.rotateMatchKey(matchId),
    preferences: () => JSON.parse(JSON.stringify(datingService.preferences.value)),
    updatePreferences: async (patch: Partial<DatingPreferences>) =>
      JSON.parse(JSON.stringify(await datingService.updatePreferences(patch))),
    settings: () => JSON.parse(JSON.stringify(datingService.settings.value)),
    updateSettings: async (patch: Partial<DatingSettings>) =>
      JSON.parse(JSON.stringify(await datingService.updateSettings(patch))),
    enforcement: (pubkey: string) => JSON.parse(JSON.stringify(datingService.enforcementFor(pubkey))),
    myDecisions: () => JSON.parse(JSON.stringify(datingService.myModerationDecisions())),
    submitReport: (input: import('./datingService').DatingReportInput) => datingService.submitReport(input),
    myReports: () => JSON.parse(JSON.stringify(datingService.myReports())),
    myAppeals: () => JSON.parse(JSON.stringify(datingService.myAppeals())),
    submitAppeal: (input: { targetDecisionEventId: string; explanation: string; evidenceFiles?: import('./datingService').DatingReportInput['evidenceFiles'] }) =>
      datingService.submitAppeal(input),
    prepareEvidenceUpload: (file: File) => datingService.prepareEvidenceUpload(file),
    prepareMessageImage: (file: File) => datingService.prepareMessageImage(file),
    moderation: {
      isModerator: () => datingService.isModeratorNow(),
      activeModerators: () => datingService.activeModerators(),
      auditLog: () => JSON.parse(JSON.stringify(datingService.moderationAuditLog())),
      cases: async (filter?: Parameters<typeof datingService.moderationCases>[0]) =>
        JSON.parse(JSON.stringify(await datingService.moderationCases(filter ?? {}))),
      appeals: async () => {
        await datingService.refreshModerationData()
        return JSON.parse(JSON.stringify(datingService.appealsForModeration()))
      },
      addNote: (reportId: string, text: string) => datingService.addModerationNote(reportId, text),
      moderate: (input: import('./datingService').DatingModerationActionInput) => datingService.moderateReport(input),
      claimAppeal: (appealId: string, assignTo?: string) => datingService.claimAppeal(appealId, assignTo),
      reviewAppeal: (input: { appealId: string; decision: 'upheld' | 'overturned' | 'modified'; reason: string; expiresAt?: number }) =>
        datingService.reviewAppeal(input),
      evidence: (reportId: string, fileId: string) => datingService.getEvidenceDataUrl(reportId, fileId),
      publishModerators: (moderators: string[]) => datingService.publishGovernanceModerators(moderators),
      addModerator: (pubkey: string) => datingService.addModerator(pubkey),
      removeModerator: (pubkey: string) => datingService.removeModerator(pubkey),
    },
  },
}

export type NostrWebRTCApi = typeof api

declare global {
  interface Window {
    /** Canonical Nostr Pub API object. */
    NostrPub: NostrWebRTCApi
    /** Backwards-compatible aliases pointing at the exact same API object. */
    NostrWebRTC: NostrWebRTCApi
    NostrHall: NostrWebRTCApi
  }
}
