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
import { catalogCategories, type CatalogProduct, type CatalogSort } from './catalog'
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
    price: entry.product.price,
    currency: entry.product.currency,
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
    ts: message.ts,
    status: message.status,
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
    matched: record.matched,
    sellerContractEventId: record.sellerContractEventId,
    buyerContractEventId: record.buyerContractEventId,
    status: state.status,
    state: {
      status: state.status,
      matched: state.matched,
      buyerSigned: state.buyerSigned,
      sellerSigned: state.sellerSigned,
      funded: state.funded,
      delivered: state.delivered,
      disputed: state.disputed,
      released: state.released,
      refunded: state.refunded,
      cancelled: state.cancelled,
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

function assertConfigEditable(): void {
  if (app.activeRoom.value || app.activeSession.value) {
    throw new Error('Leave your room or session before changing identity, relays or hashtag')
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
    list: () => storeService.stores.value.map(summarizeStore),
    refresh: (): void => storeService.refresh(),
    get: (address: string) => {
      const store = storeService.storeByAddress(address)
      return store ? summarizeStore(store) : null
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
      return store ? storeService.payloadFor(store) : null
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
    /** Lock one product (adds a kind-30072 order event with status "locked"). */
    lock: async (address: string, productId: string, buyerName = 'Buyer') => {
      const store = storeService.storeByAddress(address)
      if (!store) throw new Error('Store not found in the feed')
      const payload = storeService.payloadFor(store)
      if (!payload) throw new Error('Unlock this private store before locking a product')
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
    sendMessage: async (peerPubkeyOrNpub: string, text: string) =>
      summarizeMessage(await messengerService.sendMessage(peerPubkeyOrNpub, text)),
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

  /** Self-custodial 2-of-2 Bitcoin escrow integrated with store orders. */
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
    /** Seller accepts the buyer's latest escrow request by publishing the 2-of-2 contract event. */
    accept: async (orderId: string, options: AcceptEscrowOptions = {}) =>
      summarizeEscrowRecord(await escrowService.acceptEscrowRequest(orderId, options)),
    /** Buyer co-signs the seller-proposed contract with identical terms. */
    sign: async (orderId: string) => summarizeEscrowRecord(await escrowService.signEscrowContract(orderId)),
    /** Cancel an accepted but unfunded escrow (either party). */
    cancel: async (orderId: string, reason?: string) =>
      summarizeEscrowRecord(await escrowService.cancelEscrow(orderId, reason)),
    /** Flag a funded escrow as disputed (self escrow has no arbitrator; both parties must agree). */
    dispute: async (orderId: string, reason?: string) =>
      summarizeEscrowRecord(await escrowService.disputeEscrow(orderId, reason)),
    /** Buyer verifies the deposit via the Bitcoin API and publishes the funded action. */
    confirmFunding: async (orderId: string) =>
      summarizeEscrowRecord(await escrowService.confirmEscrowFunding(orderId)),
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
}

export type NostrWebRTCApi = typeof api

declare global {
  interface Window {
    NostrWebRTC: NostrWebRTCApi
    /** Alias for the renamed Nostr Hall app (same API object). */
    NostrHall: NostrWebRTCApi
  }
}
