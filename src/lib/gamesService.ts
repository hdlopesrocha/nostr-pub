/**
 * Reactive games service: Nostr subscriptions/persistence, deterministic
 * state reconstruction, invitations/private hands, actions with conflict
 * retry, notifications and social/profile integration.
 *
 * All state lives in signed Nostr events; localStorage is only a bounded cache
 * and per-identity storage for decrypted invitations/hands/coin secrets.
 */
import { reactive, ref, watch } from 'vue'
import type { Event, EventTemplate, Filter } from 'nostr-tools'
import { nostr as defaultNostr, type NostrService } from './nostr'
import { KINDS, shortNpub } from './protocol'
import { profileService } from './profileService'
import { relayListService, type RelayListService } from './relayListService'
import { socialGraphService, type SocialGraphService } from './socialGraphService'
import { normalizePubkeyInput } from './messengerProtocol'
import { pushNotification } from './notifications'
import {
  GAME_MARKER,
  GAMES_PROTOCOL_ID,
  createGamePrivateWraps,
  buildGameLobbyTemplate,
  gameReferenceUri,
  hexToPrivateKey,
  makeGameInvitation,
  makeGameInviteResponse,
  makeGameLobbyPayload,
  newActionId,
  parseGameInvitationRumor,
  parseGameLobbyEvent,
  parseGameActionEvent,
  parseSuecaHandRumor,
  parseCoinSecretRumor,
  parseCoinGuessRumor,
  parseCoinDisclosureRumor,
  unwrapGamePrivateRumor,
  sha256Hex,
  type CoinSecretRumor,
  type CoinGuessRumor,
  type CoinDisclosureRumor,
  type GameActionContent,
  type GameInvitationPayload,
  type GameInviteResponsePayload,
  type GameLobbyPayload,
  type GameLobbyRecord,
  type SuecaHandRumor,
  type TimeControl,
} from './gamesProtocol'
import {
  GAME_TYPES,
  GAME_TYPE_INFO,
  gameTypeLabel,
  isGameType,
  type GameType,
  type GameTypeInfo,
} from './gameRules'
import {
  prepareGameAction,
  reduceGame,
  type BaseGameState,
  type ReducedGame,
} from './gamesReducer'
import {
  getChessLegalMoves as chessLegalMovesForFen,
  type ChessLegalMove,
} from './chessEngine'
import {
  findDamasLegalMove,
  getDamasLegalMoves as damasLegalMovesForBoard,
  type DamasMove,
} from './damasEngine'
import {
  buildSuecaDeal,
  merkleProof,
  suecaLegalCardIds,
  suecaHandLeaf,
  suecaHandRootFromSecrets,
  type SuecaHandCardSecret,
} from './suecaEngine'
import {
  COIN_FINAL_TARGET,
  coinChoiceBoundsForRound,
  coinCommitHash,
  coinGuessBounds,
  coinGuessCommitHash,
  coinRoundBounds,
  type CoinGameState,
  type CoinRevealEntry,
} from './coinGameEngine'

const CACHE_STORAGE = 'nw.v1.games.cache.v1'
const MAX_CACHED_LOBBIES = 300
const MAX_CACHED_ACTIONS = 2500
const ACTION_RETRY_ATTEMPTS = 4
const ACTION_CONFLICT_WAIT_MS = 45
const DEFAULT_SYNC_RETRY_DELAYS_MS = [2500, 5000, 10000, 20000, 30000]

export interface GameInvitationRecord {
  inviteId: string
  direction: 'incoming' | 'outgoing'
  status: 'pending' | 'accepted' | 'declined' | 'revoked' | 'expired'
  payload: GameInvitationPayload
  wrapEventId: string
  createdAt: number
  updatedAt: number
  error?: string
}

export interface GameParticipantSummary {
  pubkey: string
  seat: number
  status: string
  name: string
  isMe: boolean
}

export interface GameSpectatorSummary {
  pubkey: string
  joinedAt: number
  kind: string
  name: string
}

export interface GameSummary {
  gameId: string
  gameType: GameType
  gameTypeName: string
  title: string
  creator: string
  creatorName: string
  ruleset: string
  rulesetVersion: number
  visibility: 'public' | 'private'
  minPlayers: number
  maxPlayers: number
  participantCount: number
  availableSeats: number
  participants: GameParticipantSummary[]
  spectators: GameSpectatorSummary[]
  spectatorCount: number
  spectatorsAllowed: boolean
  status: BaseGameState['status']
  phase: string
  createdAt: number
  expiresAt: number | null
  lobbyEventId: string
  rematchOf: string | null
  swapSides: boolean
  timeControl: TimeControl | null
  result: BaseGameState['result']
  isCreator: boolean
  isParticipant: boolean
  isActivePlayer: boolean
  isSpectator: boolean
  isWatched: boolean
  isInvitedTo: boolean
  canJoin: boolean
  canSpectate: boolean
  mySeat: number | null
  turnPubkey: string | null
  turnSeat: number | null
  lastActionAt: number
  lastSeq: number
  actionCount: number
  acceptedActions: number
  rejectedActions: number
  conflicts: number
  updatedAt: number
  detail: {
    chess?: {
      fen: string
      turn: 'w' | 'b'
      moveCount: number
      inCheck: boolean
      checkmate: boolean
      stalemate: boolean
      clocks: { wMs: number; bMs: number } | null
    }
    damas?: {
      turn: 'w' | 'b'
      moveNumber: number
      pieces: { w: number; b: number }
      quietPlies: number
    }
    sueca?: {
      phase: string
      dealNumber: number
      dealerSeat: number
      trumpSuit: string | null
      trumpCardId: string | null
      turnSeat: number | null
      trickNumber: number
      handCounts: number[]
      teamTrickPoints: [number, number]
      teamGames: [number, number]
      tieCarry: number
      dealId: string | null
    }
    coin?: {
      phase: string
      roundNumber: number
      roundId: string
      starterPubkey: string
      activeCount: number
      finalActive: boolean
      finalRound: number | null
      finalWins: Record<string, number> | null
      minCoins: number
      maxCoins: number
      minGuess: number
      maxGuess: number
      finalAttempts: number
      finalTarget: number
      committedCount: number
      guessCount: number
      qualifiedCount: number
      rankingCount: number
    }
  }
}

export interface GameHistoryRecord {
  gameId: string
  summary: GameSummary | null
  actions: Array<{
    eventId: string
    actionId: string
    seq: number
    actionType: string
    actor: string
    createdAt: number
    payload: Record<string, unknown>
    stateHash: string
    boardHash: string
  }>
  rejected: Array<{ eventId: string; actor: string; actionType: string; seq: number; reason: string }>
  conflicts: number
}

interface CoinSecretRecord {
  gameId: string
  roundId: string
  roundNumber: number
  pubkey: string
  coins: number
  nonce: string
  commitment: string
}

interface CoinGuessRecord {
  gameId: string
  roundId: string
  roundNumber: number
  pubkey: string
  guess: number
  nonce: string
  commitment: string
}

interface CoinDisclosureRecord {
  gameId: string
  roundId: string
  roundNumber: number
  pubkey: string
  coins: number
  coinNonce: string
  guess: number
  guessNonce: string
  coinCommitment: string
  guessCommitment: string
}

type PendingCoinRumor =
  | { kind: 'secret'; sender: string; wrapId: string; payload: CoinSecretRumor }
  | { kind: 'guess'; sender: string; wrapId: string; payload: CoinGuessRumor }
  | { kind: 'disclosure'; sender: string; wrapId: string; payload: CoinDisclosureRumor }

interface StoredHandRecord {
  gameId: string
  dealId: string
  dealNumber: number
  seat: number
  handRoot: string
  cards: SuecaHandCardSecret[]
}

export interface GamesServiceOptions {
  relayLists?: RelayListService
  socialGraph?: SocialGraphService
  actionsWaitMs?: number
  /** Backoff schedule for automatic relay resubscription after all relays fail. */
  syncRetryDelaysMs?: number[]
}

export interface CreateGameInput {
  gameType: GameType
  title?: string
  visibility?: 'public' | 'private'
  minPlayers?: number
  maxPlayers?: number
  spectatorPolicy?: 'allowed' | 'none'
  timeControl?: TimeControl | null
  invitees?: string[]
  inviteMessage?: string
  rematchOf?: string | null
  swapSides?: boolean
}

export class GamesService {
  readonly revision = ref(0)
  readonly loading = ref(true)
  readonly syncing = ref(false)
  readonly lastSyncAt = ref(0)
  readonly syncError = ref('')
  readonly syncRetrying = ref(false)
  readonly loadingGame = reactive<Record<string, boolean>>({})
  readonly gameErrors = reactive<Record<string, string>>({})

  private readonly nostr: NostrService
  private readonly relayLists: RelayListService
  private readonly socialGraph: SocialGraphService
  private readonly push = pushNotification
  private readonly actionsWaitMs: number
  private readonly syncRetryDelaysMs: number[]

  private started = false
  private unsub: (() => void) | null = null
  private stopIdentityWatch: (() => void) | null = null
  private stopRelayWatch: (() => void) | null = null
  private onlineHandler: (() => void) | null = null
  private baselineDone = false
  private suppressNotifications = true
  private cacheLoaded = false
  private cachePersistTimer: ReturnType<typeof setTimeout> | null = null
  private syncRetryTimer: ReturnType<typeof setTimeout> | null = null
  private syncRetryAttempt = 0
  private subscriptionClosed = false

  private lobbies = new Map<string, GameLobbyRecord>()
  private lobbyEvents = new Map<string, Event>()
  private actionEvents = new Map<string, Map<string, Event>>()
  private orphanActions = new Map<string, Map<string, Event>>()
  private reduced = new Map<string, ReducedGame>()
  private seenGiftWraps = new Set<string>()

  private watchedIds: string[] = []
  private invitations = new Map<string, GameInvitationRecord>()
  private coinSecrets = new Map<string, CoinSecretRecord>()
  private coinGuesses = new Map<string, CoinGuessRecord>()
  private coinDisclosures = new Map<string, CoinDisclosureRecord>()
  private pendingCoinRumors = new Map<string, PendingCoinRumor>()
  private coinRevealTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private coinDisclosureSent = new Set<string>()
  private hands = new Map<string, StoredHandRecord>()
  private pendingHandWraps = new Map<string, SuecaHandRumor>()

  constructor(nostr: NostrService = defaultNostr, opts: GamesServiceOptions = {}) {
    this.nostr = nostr
    this.relayLists = opts.relayLists ?? relayListService
    this.socialGraph = opts.socialGraph ?? socialGraphService
    this.actionsWaitMs = Math.max(5, opts.actionsWaitMs ?? ACTION_CONFLICT_WAIT_MS)
    this.syncRetryDelaysMs = (opts.syncRetryDelaysMs?.length ? opts.syncRetryDelaysMs : DEFAULT_SYNC_RETRY_DELAYS_MS)
      .map((delay) => Math.max(10, Math.floor(delay)))
    this.push = (input) => pushNotification(input)
  }

  private clearSyncRetryTimer(): void {
    if (this.syncRetryTimer) clearTimeout(this.syncRetryTimer)
    this.syncRetryTimer = null
  }

  private markSyncHealthy(): void {
    this.syncError.value = ''
    this.syncRetrying.value = false
    this.syncRetryAttempt = 0
  }

  private scheduleSyncRetry(): void {
    if (!this.started || this.syncRetryTimer) return
    const index = Math.min(this.syncRetryAttempt, this.syncRetryDelaysMs.length - 1)
    const delay = this.syncRetryDelaysMs[index] ?? DEFAULT_SYNC_RETRY_DELAYS_MS[DEFAULT_SYNC_RETRY_DELAYS_MS.length - 1]
    this.syncRetryAttempt++
    this.syncRetrying.value = true
    this.syncRetryTimer = setTimeout(() => {
      this.syncRetryTimer = null
      if (!this.started) return
      this.resubscribe(true)
    }, delay)
  }

  private describeSyncError(reason: unknown): string {
    const raw = typeof reason === 'string'
      ? reason.trim()
      : ((reason as { message?: string } | null)?.message ?? '').trim()
    const lower = raw.toLowerCase()
    if (lower.includes('timed out')) return 'Relay connection timed out'
    if (lower.includes('connection') || lower.includes('websocket')) return 'Relay connection failed'
    return raw.slice(0, 200) || 'Relay subscription closed'
  }

  start(): void {
    if (this.started) return
    this.started = true
    this.loadPublicCache()
    this.loadIdentityLocal()
    this.resubscribe()
    void this.refreshAll()
    this.stopIdentityWatch = watch(
      () => this.nostr.pubkey.value,
      () => {
        this.baselineDone = false
        this.suppressNotifications = true
        this.invitations.clear()
        this.watchedIds = []
        this.clearCoinRevealTimers()
        this.coinSecrets.clear()
        this.coinGuesses.clear()
        this.coinDisclosures.clear()
        this.pendingCoinRumors.clear()
        this.coinDisclosureSent.clear()
        this.hands.clear()
        this.pendingHandWraps.clear()
        this.loadIdentityLocal()
        this.resubscribe()
        void this.refreshAll()
        this.revision.value++
      },
    )
    this.stopRelayWatch = watch(
      () => this.nostr.relays.value.join(','),
      () => {
        if (!this.started) return
        this.resubscribe()
        void this.refreshAll()
      },
    )
    if (typeof window !== 'undefined') {
      this.onlineHandler = () => {
        if (!this.started) return
        this.syncRetryAttempt = 0
        this.resubscribe()
        void this.refreshAll()
      }
      window.addEventListener('online', this.onlineHandler)
    }
  }

  stop(): void {
    if (!this.started) return
    this.started = false
    this.unsub?.()
    this.unsub = null
    this.clearSyncRetryTimer()
    this.syncRetryAttempt = 0
    this.syncRetrying.value = false
    this.subscriptionClosed = false
    this.stopIdentityWatch?.()
    this.stopRelayWatch?.()
    this.stopIdentityWatch = null
    this.stopRelayWatch = null
    if (this.cachePersistTimer) clearTimeout(this.cachePersistTimer)
    this.cachePersistTimer = null
    this.clearCoinRevealTimers()
    if (typeof window !== 'undefined' && this.onlineHandler) {
      window.removeEventListener('online', this.onlineHandler)
    }
    this.onlineHandler = null
  }

  private me(): string {
    return (this.nostr.pubkey.value ?? '').toLowerCase()
  }

  private displayName(pubkey: string): string {
    return profileService.displayName(pubkey, shortNpub(pubkey, 12, 5))
  }

  private ensureProfiles(pubkeys: Array<string | null | undefined>): void {
    if (this.nostr !== defaultNostr) return
    const ids = [...new Set(pubkeys.filter((p): p is string => !!p && /^[0-9a-f]{64}$/i.test(p)))]
    if (ids.length) profileService.ensureProfiles(ids)
  }

  private async signGameEvent(template: EventTemplate): Promise<Event> {
    if (typeof this.nostr.signTemplateAsync === 'function') return await this.nostr.signTemplateAsync(template)
    return this.nostr.sign(template)
  }

  // -------------------------------------------------------------------------
  // Subscriptions, fetching and cache
  // -------------------------------------------------------------------------

  private resubscribe(keepRetryBackoff = false): void {
    this.unsub?.()
    this.unsub = null
    this.clearSyncRetryTimer()
    if (!keepRetryBackoff) {
      this.syncRetryAttempt = 0
      this.syncRetrying.value = false
    }
    if (!this.started) return
    this.subscriptionClosed = false
    const me = this.me()
    const filters: Filter[] = [
      { kinds: [KINDS.GAME_LOBBY], '#t': [GAME_MARKER], limit: 500 },
      { kinds: [KINDS.GAME_ACTION], '#t': [GAME_MARKER], limit: 1500 },
    ]
    if (me) filters.push({ kinds: [KINDS.GIFT_WRAP], '#p': [me], limit: 300 })
    this.loading.value = true
    this.unsub = this.nostr.subscribe(filters, {
      onevent: (event) => {
        this.markSyncHealthy()
        if (event.kind === KINDS.GAME_LOBBY) this.ingestLobbyEvent(event, !this.suppressNotifications)
        else if (event.kind === KINDS.GAME_ACTION) this.ingestActionEvent(event, !this.suppressNotifications)
        else if (event.kind === KINDS.GIFT_WRAP) this.handleGiftWrap(event)
      },
      oneose: () => {
        this.loading.value = false
        this.syncing.value = false
        this.lastSyncAt.value = Date.now()
        this.markSyncHealthy()
        this.suppressNotifications = false
        this.baselineDone = true
        this.revision.value++
      },
      onclose: (reasons) => {
        this.loading.value = false
        if (!this.started) return
        this.subscriptionClosed = true
        const reason = reasons.find((r) => r?.reason && r.reason !== 'closed by caller')?.reason ?? reasons[0]?.reason
        this.syncError.value = this.describeSyncError(reason || 'Relay subscription closed')
        this.scheduleSyncRetry()
        this.revision.value++
      },
    })
  }

  async refreshAll(): Promise<void> {
    if (this.syncing.value) return
    if (this.subscriptionClosed) this.resubscribe()
    this.syncing.value = true
    this.syncError.value = ''
    const prevSuppress = this.suppressNotifications
    this.suppressNotifications = true
    try {
      const me = this.me()
      const filters: Filter[] = [
        { kinds: [KINDS.GAME_LOBBY], '#t': [GAME_MARKER], limit: 500 },
        { kinds: [KINDS.GAME_ACTION], '#t': [GAME_MARKER], limit: 1500 },
      ]
      if (me) filters.push({ kinds: [KINDS.GIFT_WRAP], '#p': [me], limit: 300 })
      // Run the three bounded queries concurrently; worst-case sync latency is one
      // relay timeout instead of three sequential ones.
      const resultSets = await Promise.all(
        filters.map((filter) => this.nostr.fetchEvents(filter, { timeoutMs: 5500 })),
      )
      for (const events of resultSets) {
        for (const event of events) {
          if (event.kind === KINDS.GAME_LOBBY) this.ingestLobbyEvent(event, false)
          else if (event.kind === KINDS.GAME_ACTION) this.ingestActionEvent(event, false)
          else if (event.kind === KINDS.GIFT_WRAP) this.handleGiftWrap(event)
        }
      }
      if (!this.syncError.value) this.lastSyncAt.value = Date.now()
    } catch (err) {
      this.syncError.value = this.describeSyncError(err)
    } finally {
      this.syncing.value = false
      this.revision.value++
      // Once the initial subscription baseline is done (or this is a refresh), allow live notifications again.
      this.suppressNotifications = prevSuppress && !this.baselineDone
    }
  }

  async refreshGame(gameId: string): Promise<GameSummary | null> {
    const id = String(gameId ?? '').trim()
    if (!id) return null
    this.loadingGame[id] = true
    this.gameErrors[id] = ''
    try {
      const filter: Filter = { kinds: [KINDS.GAME_ACTION], '#g': [id], limit: 1500 } as Filter
      const events = await this.nostr.fetchEvents(filter, { timeoutMs: 5000 })
      for (const event of events) this.ingestActionEvent(event, false)
      if (!this.lobbies.has(id)) {
        const lobbies = await this.nostr.fetchEvents(
          { kinds: [KINDS.GAME_LOBBY], '#d': [id], limit: 5 } as Filter,
          { timeoutMs: 3500 },
        )
        for (const event of lobbies) this.ingestLobbyEvent(event, false)
      }
      // Gift wraps can deliver pending hands/invitations after relay reconnect.
      const me = this.me()
      if (me) {
        const wraps = await this.nostr.fetchEvents(
          { kinds: [KINDS.GIFT_WRAP], '#p': [me], limit: 250 } as Filter,
          { timeoutMs: 3500 },
        )
        for (const wrap of wraps) this.handleGiftWrap(wrap)
      }
      this.revision.value++
      return this.summaryFor(id)
    } catch (err) {
      this.gameErrors[id] = (err as Error)?.message ?? 'Could not refresh game'
      return this.summaryFor(id)
    } finally {
      this.loadingGame[id] = false
    }
  }

  private loadPublicCache(): void {
    if (this.cacheLoaded) return
    this.cacheLoaded = true
    this.suppressNotifications = true
    try {
      if (typeof localStorage === 'undefined') return
      const raw = localStorage.getItem(CACHE_STORAGE)
      if (!raw) return
      const parsed = JSON.parse(raw) as { lobbies?: Event[]; actions?: Event[] }
      for (const event of parsed.lobbies ?? []) this.ingestLobbyEvent(event, false)
      for (const event of parsed.actions ?? []) this.ingestActionEvent(event, false)
    } catch {
      /* ignore corrupt cache */
    }
  }

  private scheduleCachePersist(): void {
    if (this.cachePersistTimer) return
    this.cachePersistTimer = setTimeout(() => {
      this.cachePersistTimer = null
      this.persistPublicCache()
    }, 120)
  }

  private persistPublicCache(): void {
    try {
      if (typeof localStorage === 'undefined') return
      const lobbies = [...this.lobbyEvents.values()].slice(-MAX_CACHED_LOBBIES)
      const actions: Event[] = []
      for (const map of this.actionEvents.values()) {
        for (const event of map.values()) actions.push(event)
      }
      for (const map of this.orphanActions.values()) {
        for (const event of map.values()) actions.push(event)
      }
      const unique = [...new Map(actions.map((e) => [e.id, e])).values()]
        .sort((a, b) => b.created_at - a.created_at)
        .slice(0, MAX_CACHED_ACTIONS)
      localStorage.setItem(CACHE_STORAGE, JSON.stringify({ v: 1, savedAt: Date.now(), lobbies, actions: unique }))
    } catch {
      /* quota */
    }
  }

  private clearCoinRevealTimers(): void {
    for (const timer of this.coinRevealTimers.values()) clearTimeout(timer)
    this.coinRevealTimers.clear()
  }

  private privateStorageKey(me: string): string {
    return `nw.v1.games.private.${me}`
  }

  private loadIdentityLocal(): void {
    const me = this.me()
    if (!me) return
    try {
      if (typeof localStorage === 'undefined') return
      const watchedRaw = localStorage.getItem(`nw.v1.games.watched.${me}`)
      if (watchedRaw) {
        const list = JSON.parse(watchedRaw)
        if (Array.isArray(list)) this.watchedIds = list.filter((x): x is string => typeof x === 'string')
      }
      const invitesRaw = localStorage.getItem(`nw.v1.games.invitations.${me}`)
      if (invitesRaw) {
        const list = JSON.parse(invitesRaw)
        if (Array.isArray(list)) {
          for (const item of list) {
            if (!item || typeof item !== 'object') continue
            const rec = item as GameInvitationRecord
            if (typeof rec.inviteId === 'string' && rec.payload && typeof rec.payload === 'object') {
              this.invitations.set(rec.inviteId, rec)
            }
          }
        }
      }
      const privateRaw = localStorage.getItem(this.privateStorageKey(me))
      if (privateRaw && this.hasLocalSecret()) {
        const decrypted = this.nostr.decryptDm44(me, privateRaw)
        const data = JSON.parse(decrypted) as {
          coinSecrets?: CoinSecretRecord[]
          coinGuesses?: CoinGuessRecord[]
          coinDisclosures?: CoinDisclosureRecord[]
          hands?: StoredHandRecord[]
        }
        for (const s of data.coinSecrets ?? []) {
          if (
            s &&
            typeof s.gameId === 'string' &&
            typeof s.roundId === 'string' &&
            typeof s.roundNumber === 'number' &&
            typeof s.pubkey === 'string' &&
            typeof s.nonce === 'string' &&
            typeof s.coins === 'number' &&
            typeof s.commitment === 'string'
          ) {
            this.coinSecrets.set(`${s.gameId}:${s.roundId}:${s.pubkey.toLowerCase()}`, { ...s, pubkey: s.pubkey.toLowerCase() })
          }
        }
        for (const g of data.coinGuesses ?? []) {
          if (
            g &&
            typeof g.gameId === 'string' &&
            typeof g.roundId === 'string' &&
            typeof g.roundNumber === 'number' &&
            typeof g.pubkey === 'string' &&
            typeof g.nonce === 'string' &&
            typeof g.guess === 'number' &&
            typeof g.commitment === 'string'
          ) {
            this.coinGuesses.set(`${g.gameId}:${g.roundId}:${g.pubkey.toLowerCase()}`, { ...g, pubkey: g.pubkey.toLowerCase() })
          }
        }
        for (const d of data.coinDisclosures ?? []) {
          if (
            d &&
            typeof d.gameId === 'string' &&
            typeof d.roundId === 'string' &&
            typeof d.roundNumber === 'number' &&
            typeof d.pubkey === 'string' &&
            typeof d.coins === 'number' &&
            typeof d.guess === 'number' &&
            typeof d.coinNonce === 'string' &&
            typeof d.guessNonce === 'string' &&
            typeof d.coinCommitment === 'string' &&
            typeof d.guessCommitment === 'string'
          ) {
            this.coinDisclosures.set(`${d.gameId}:${d.roundId}:${d.pubkey.toLowerCase()}`, { ...d, pubkey: d.pubkey.toLowerCase() })
          }
        }
        for (const h of data.hands ?? []) {
          if (
            h &&
            typeof h.gameId === 'string' &&
            typeof h.dealId === 'string' &&
            typeof h.seat === 'number' &&
            typeof h.handRoot === 'string' &&
            Array.isArray(h.cards)
          ) {
            this.hands.set(`${h.gameId}:${h.dealId}:${h.seat}:${me}`, h)
          }
        }
      }
    } catch {
      /* ignore corrupt local state; never log private contents */
    }
    this.expireInvitations()
  }

  private hasLocalSecret(): boolean {
    const secret = this.nostr.getSecretKeyHex?.() ?? ''
    return /^[0-9a-f]{64}$/i.test(secret)
  }

  private persistWatched(): void {
    const me = this.me()
    if (!me) return
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(`nw.v1.games.watched.${me}`, JSON.stringify(this.watchedIds))
      }
    } catch {
      /* ignore */
    }
  }

  private persistInvitations(): void {
    const me = this.me()
    if (!me) return
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(
          `nw.v1.games.invitations.${me}`,
          JSON.stringify([...this.invitations.values()].slice(-200)),
        )
      }
    } catch {
      /* ignore */
    }
  }

  private persistPrivateLocal(): void {
    const me = this.me()
    if (!me || !this.hasLocalSecret()) return
    try {
      if (typeof localStorage === 'undefined') return
      const payload = JSON.stringify({
        v: 1,
        coinSecrets: [...this.coinSecrets.values()].slice(-120),
        coinGuesses: [...this.coinGuesses.values()].slice(-240),
        coinDisclosures: [...this.coinDisclosures.values()].slice(-240),
        hands: [...this.hands.values()].slice(-60),
      })
      const cipher = this.nostr.encryptDm44(me, payload)
      localStorage.setItem(this.privateStorageKey(me), cipher)
    } catch {
      /* never log secret contents */
    }
  }

  // -------------------------------------------------------------------------
  // Event ingestion and deterministic reduction
  // -------------------------------------------------------------------------

  private ingestLobbyEvent(event: Event, notify: boolean): boolean {
    const parsed = parseGameLobbyEvent(event)
    if (!parsed) return false
    const existing = this.lobbies.get(parsed.gameId)
    if (existing) {
      if (existing.lobbyEventId === parsed.lobbyEventId) return false
      // Lobby core config is immutable; if a malicious creator republishes the
      // same d tag, every client deterministically keeps the earliest event.
      const existingKey = `${String(existing.createdAt).padStart(16, '0')}|${existing.lobbyEventId}`
      const nextKey = `${String(parsed.createdAt).padStart(16, '0')}|${parsed.lobbyEventId}`
      if (nextKey >= existingKey) return false
    }
    this.lobbies.set(parsed.gameId, parsed)
    this.lobbyEvents.set(parsed.lobbyEventId, event)
    const orphans = this.orphanActions.get(parsed.gameId)
    if (orphans) {
      const map = this.actionEvents.get(parsed.gameId) ?? new Map<string, Event>()
      for (const [id, ev] of orphans) map.set(id, ev)
      this.actionEvents.set(parsed.gameId, map)
      this.orphanActions.delete(parsed.gameId)
    }
    this.recomputeGame(parsed.gameId, notify)
    this.scheduleCachePersist()
    return true
  }

  private ingestActionEvent(event: Event, notify: boolean): boolean {
    const parsed = parseGameActionEvent(event)
    if (!parsed) return false
    const gameId = parsed.content.gameId
    const target = this.lobbies.has(gameId)
      ? (this.actionEvents.get(gameId) ?? new Map<string, Event>())
      : (this.orphanActions.get(gameId) ?? new Map<string, Event>())
    if (target.has(event.id)) return false
    target.set(event.id, event)
    if (target.size > 2500) {
      const oldest = [...target.values()].sort((a, b) => a.created_at - b.created_at)[0]
      if (oldest) target.delete(oldest.id)
    }
    if (this.lobbies.has(gameId)) {
      this.actionEvents.set(gameId, target)
      this.recomputeGame(gameId, notify)
    } else {
      this.orphanActions.set(gameId, target)
    }
    this.scheduleCachePersist()
    return true
  }

  private recomputeGame(gameId: string, notify: boolean): void {
    const lobby = this.lobbies.get(gameId)
    if (!lobby) return
    const prev = this.reduced.get(gameId)
    const map = this.actionEvents.get(gameId) ?? new Map<string, Event>()
    const next = reduceGame(lobby, [...map.values()])
    this.reduced.set(gameId, next)
    this.ensureProfiles([
      lobby.creator,
      ...next.state.participants.map((p) => p.pubkey),
      ...next.state.spectators.map((s) => s.pubkey),
    ])
    this.applyPendingHands()
    this.applyPendingCoinRumors()
    this.syncCoinAutoReveal(gameId)
    if (notify && this.baselineDone && !this.suppressNotifications && prev) {
      this.notifyTransitions(prev, next)
    }
    this.revision.value++
  }

  private handleGiftWrap(event: Event): void {
    const me = this.me()
    if (!me) return
    if (this.seenGiftWraps.has(event.id)) return
    this.seenGiftWraps.add(event.id)
    if (this.seenGiftWraps.size > 3000) {
      const first = this.seenGiftWraps.values().next().value
      if (first) this.seenGiftWraps.delete(first)
    }
    const secret = this.nostr.getSecretKeyHex?.() ?? ''
    if (!/^[0-9a-f]{64}$/i.test(secret)) return
    let unwrapped: ReturnType<typeof unwrapGamePrivateRumor>
    try {
      unwrapped = unwrapGamePrivateRumor(event, hexToPrivateKey(secret.toLowerCase()))
    } catch {
      return
    }
    if (!unwrapped) return
    if (unwrapped.kind === KINDS.GAME_INVITE_RUMOR) {
      const parsed = parseGameInvitationRumor(unwrapped.content)
      if (!parsed) return
      if (parsed.type === 'game-invite') this.handleIncomingInvitation(parsed, event.id)
      else this.handleInviteResponse(parsed)
    } else if (unwrapped.kind === KINDS.GAME_PRIVATE_RUMOR) {
      const rawType =
        unwrapped.content && typeof unwrapped.content === 'object'
          ? (unwrapped.content as { type?: unknown }).type
          : null
      if (rawType === 'sueca-hand') {
        const hand = parseSuecaHandRumor(unwrapped.content)
        if (hand) this.handleSuecaHandRumor(hand, unwrapped.pubkey)
      } else if (rawType === 'moedinha-coin-secret') {
        const rumor = parseCoinSecretRumor(unwrapped.content)
        if (rumor) this.handleCoinSecretRumor(rumor, unwrapped.pubkey, event.id)
      } else if (rawType === 'moedinha-guess') {
        const rumor = parseCoinGuessRumor(unwrapped.content)
        if (rumor) this.handleCoinGuessRumor(rumor, unwrapped.pubkey, event.id)
      } else if (rawType === 'moedinha-disclosure') {
        const rumor = parseCoinDisclosureRumor(unwrapped.content)
        if (rumor) this.handleCoinDisclosureRumor(rumor, unwrapped.pubkey, event.id)
      }
    }
  }

  private handleIncomingInvitation(invite: GameInvitationPayload, wrapId: string): void {
    const me = this.me()
    if (!me || invite.recipient !== me) return
    if (invite.inviter === me) return
    const existing = this.invitations.get(invite.inviteId)
    if (existing) {
      if (existing.wrapEventId === wrapId) return
      if (existing.direction === 'incoming') return
    }
    const expired = typeof invite.expiresAt === 'number' && invite.expiresAt < Date.now()
    const record: GameInvitationRecord = {
      inviteId: invite.inviteId,
      direction: 'incoming',
      status: expired ? 'expired' : 'pending',
      payload: invite,
      wrapEventId: wrapId,
      createdAt: invite.createdAt,
      updatedAt: Date.now(),
    }
    this.invitations.set(invite.inviteId, record)
    this.persistInvitations()
    if (!expired) {
      this.ensureProfiles([invite.inviter])
      const label = gameTypeLabel(invite.gameType)
      const title = invite.visibility === 'private' ? 'Private game' : invite.title
      this.push({
        id: `game-invite:${invite.inviteId}`,
        kind: 'game',
        title: 'New game invitation',
        body: `${this.displayName(invite.inviter)} invited you to a ${label} game${title ? ` · ${title}` : ''}`,
        href: '#/games?tab=invitations',
      })
    }
    this.revision.value++
  }

  private handleInviteResponse(response: GameInviteResponsePayload): void {
    const me = this.me()
    if (!me) return
    if (response.status === 'revoked') {
      const incoming = this.invitations.get(response.inviteId)
      if (incoming && incoming.direction === 'incoming' && incoming.payload.recipient === me) {
        incoming.status = 'revoked'
        incoming.updatedAt = Date.now()
        this.persistInvitations()
        this.push({
          id: `game-invite-revoked:${response.responseId}`,
          kind: 'game',
          title: 'Game invitation revoked',
          body: `${this.displayName(response.inviter)} revoked the ${gameTypeLabel(response.gameType)} invitation`,
          href: '#/games?tab=invitations',
        })
        this.revision.value++
      }
      return
    }
    const outgoing = this.invitations.get(response.inviteId)
    if (!outgoing || outgoing.direction !== 'outgoing' || outgoing.payload.inviter !== me) return
    outgoing.status = response.status === 'accepted' ? 'accepted' : response.status === 'declined' ? 'declined' : outgoing.status
    outgoing.updatedAt = Date.now()
    this.persistInvitations()
    this.ensureProfiles([response.responder])
    this.push({
      id: `game-invite-${response.status}:${response.responseId}`,
      kind: 'game',
      title: response.status === 'accepted' ? 'Invitation accepted' : 'Invitation declined',
      body: `${this.displayName(response.responder)} ${response.status} your ${gameTypeLabel(response.gameType)} invitation`,
      href: `#/games?game=${encodeURIComponent(response.gameId)}`,
    })
    this.revision.value++
  }

  private handleSuecaHandRumor(hand: SuecaHandRumor, senderPubkey: string): void {
    const me = this.me()
    if (!me || hand.pubkey !== me) return
    if (senderPubkey !== hand.dealer) return
    // Validate the committed hand tree locally before accepting.
    const { root } = suecaHandRootFromSecrets(hand.gameId, hand.dealId, hand.seat, hand.cards)
    if (root !== hand.handRoot) return
    const uniqueIds = new Set(hand.cards.map((c) => c.id))
    if (uniqueIds.size !== 10) return
    for (const c of hand.cards) {
      if (!/^[HDCS]-(A|7|K|J|Q|6|5|4|3|2)$/.test(c.id)) return
    }
    const reduced = this.reduced.get(hand.gameId)
    if (!reduced || !reduced.state.sueca) {
      this.pendingHandWraps.set(`${hand.gameId}:${hand.dealId}:${hand.seat}`, hand)
      return
    }
    this.acceptHandAgainstState(hand, reduced.state)
  }

  private acceptHandAgainstState(hand: SuecaHandRumor, state: BaseGameState): boolean {
    const sueca = state.sueca
    if (!sueca || state.gameType !== 'sueca') return false
    const dealerPubkey = state.seats[sueca.dealerSeat]
    if (!dealerPubkey || dealerPubkey.toLowerCase() !== hand.dealer) return false
    if (hand.dealId !== sueca.dealId || hand.dealNumber !== sueca.dealNumber) return false
    if (sueca.handRoots[hand.seat] !== hand.handRoot) return false
    const seatPubkey = state.seats[hand.seat]
    if (!seatPubkey || seatPubkey.toLowerCase() !== hand.pubkey) return false
    const { root } = suecaHandRootFromSecrets(hand.gameId, hand.dealId, hand.seat, hand.cards)
    if (root !== hand.handRoot) return false
    const me = this.me()
    const record: StoredHandRecord = {
      gameId: hand.gameId,
      dealId: hand.dealId,
      dealNumber: hand.dealNumber,
      seat: hand.seat,
      handRoot: hand.handRoot,
      cards: hand.cards.map((c) => ({ id: c.id, salt: c.salt })),
    }
    this.hands.set(`${hand.gameId}:${hand.dealId}:${hand.seat}:${me}`, record)
    this.persistPrivateLocal()
    // Clean old deals for this game (keep current only)
    for (const key of [...this.hands.keys()]) {
      if (key.startsWith(`${hand.gameId}:`) && !key.startsWith(`${hand.gameId}:${hand.dealId}:`)) {
        this.hands.delete(key)
      }
    }
    this.revision.value++
    return true
  }

  private applyPendingHands(): void {
    for (const [key, hand] of [...this.pendingHandWraps]) {
      const reduced = this.reduced.get(hand.gameId)
      if (!reduced) continue
      if (reduced.state.sueca?.dealId === hand.dealId) {
        if (this.acceptHandAgainstState(hand, reduced.state)) this.pendingHandWraps.delete(key)
      } else if (reduced.state.sueca?.dealId && reduced.state.sueca.dealId !== hand.dealId) {
        this.pendingHandWraps.delete(key)
      }
    }
  }

  private coinSecretKey(gameId: string, roundId: string, pubkey: string): string {
    return `${gameId}:${roundId}:${pubkey.toLowerCase()}`
  }

  private queuePendingCoinRumor(key: string, entry: PendingCoinRumor): void {
    this.pendingCoinRumors.set(key, entry)
    if (this.pendingCoinRumors.size > 1200) {
      const first = this.pendingCoinRumors.keys().next().value
      if (first) this.pendingCoinRumors.delete(first)
    }
  }

  private basicCoinRumorCheck(
    kind: 'secret' | 'guess' | 'disclosure',
    rumor: CoinSecretRumor | CoinGuessRumor | CoinDisclosureRumor,
    sender: string,
  ): boolean {
    const me = this.me()
    if (!me || sender.toLowerCase() !== rumor.pubkey) return false
    if (kind === 'secret' && (rumor.pubkey !== me || sender.toLowerCase() !== me)) return false
    if (kind === 'guess') {
      const guess = (rumor as CoinGuessRumor).guess
      if (coinGuessCommitHash(rumor.gameId, rumor.roundId, rumor.pubkey, guess, (rumor as CoinGuessRumor).nonce) !== (rumor as CoinGuessRumor).commitment) {
        return false
      }
    }
    if (kind === 'secret') {
      const r = rumor as CoinSecretRumor
      if (coinCommitHash(r.gameId, r.roundId, r.pubkey, r.coins, r.nonce) !== r.commitment) return false
    }
    if (kind === 'disclosure') {
      const r = rumor as CoinDisclosureRumor
      if (coinCommitHash(r.gameId, r.roundId, r.pubkey, r.coins, r.coinNonce) !== r.coinCommitment) return false
      if (coinGuessCommitHash(r.gameId, r.roundId, r.pubkey, r.guess, r.guessNonce) !== r.guessCommitment) return false
    }
    return true
  }

  private tryApplyCoinRumor(
    kind: 'secret' | 'guess' | 'disclosure',
    rumor: CoinSecretRumor | CoinGuessRumor | CoinDisclosureRumor,
  ): 'stored' | 'pending' | 'ignored' {
    const reduced = this.reduced.get(rumor.gameId)
    if (!reduced) return 'pending'
    const state = reduced.state
    if (state.gameType !== 'moedinha' || !state.coin) return 'ignored'
    const coin = state.coin
    if (coin.roundId !== rumor.roundId || coin.roundNumber !== rumor.roundNumber) return 'ignored'
    if (!coin.activePubkeys.includes(rumor.pubkey)) return 'ignored'
    const key = this.coinSecretKey(rumor.gameId, rumor.roundId, rumor.pubkey)
    const bounds = coinRoundBounds(coin)
    if (rumor.pubkey === this.me() && key) {
      // continue
    }

    if (kind === 'secret') {
      const r = rumor as CoinSecretRumor
      if (r.coins < bounds.minCoins || r.coins > bounds.maxCoins) return 'ignored'
      if (!coin.round.commitments[r.pubkey]) return 'pending'
      if (coin.round.commitments[r.pubkey] !== r.commitment) return 'ignored'
      if (this.coinSecrets.has(key)) return 'stored'
      this.coinSecrets.set(key, {
        gameId: r.gameId,
        roundId: r.roundId,
        roundNumber: r.roundNumber,
        pubkey: r.pubkey,
        coins: r.coins,
        nonce: r.nonce,
        commitment: r.commitment,
      })
      this.persistPrivateLocal()
      this.revision.value++
      return 'stored'
    }

    if (kind === 'guess') {
      const r = rumor as CoinGuessRumor
      if (r.guess < bounds.minGuess || r.guess > bounds.maxGuess) return 'ignored'
      if (coin.phase === 'committing') return 'pending'
      if (!coin.round.guessCommitments[r.pubkey]) return 'pending'
      if (coin.round.guessCommitments[r.pubkey] !== r.commitment) return 'ignored'
      if (this.coinGuesses.has(key)) return 'stored'
      this.coinGuesses.set(key, {
        gameId: r.gameId,
        roundId: r.roundId,
        roundNumber: r.roundNumber,
        pubkey: r.pubkey,
        guess: r.guess,
        nonce: r.nonce,
        commitment: r.commitment,
      })
      this.persistPrivateLocal()
      this.revision.value++
      return 'stored'
    }

    const r = rumor as CoinDisclosureRumor
    if (coin.phase !== 'revealing') return 'pending'
    if (r.coins < bounds.minCoins || r.coins > bounds.maxCoins) return 'ignored'
    if (r.guess < bounds.minGuess || r.guess > bounds.maxGuess) return 'ignored'
    if (coin.round.commitments[r.pubkey] !== r.coinCommitment) return 'ignored'
    if (coin.round.guessCommitments[r.pubkey] !== r.guessCommitment) return 'ignored'
    if (this.coinDisclosures.has(key)) return 'stored'
    this.coinDisclosures.set(key, {
      gameId: r.gameId,
      roundId: r.roundId,
      roundNumber: r.roundNumber,
      pubkey: r.pubkey,
      coins: r.coins,
      coinNonce: r.coinNonce,
      guess: r.guess,
      guessNonce: r.guessNonce,
      coinCommitment: r.coinCommitment,
      guessCommitment: r.guessCommitment,
    })
    this.persistPrivateLocal()
    this.revision.value++
    return 'stored'
  }

  private ingestCoinRumor(
    kind: 'secret' | 'guess' | 'disclosure',
    rumor: CoinSecretRumor | CoinGuessRumor | CoinDisclosureRumor,
    sender: string,
    wrapId: string,
  ): void {
    if (!this.basicCoinRumorCheck(kind, rumor, sender)) return
    const pendingKey = `${kind}:${rumor.gameId}:${rumor.roundId}:${rumor.pubkey}`
    const result = this.tryApplyCoinRumor(kind, rumor)
    if (result === 'pending') {
      this.queuePendingCoinRumor(pendingKey, { kind, sender, wrapId, payload: rumor } as PendingCoinRumor)
      return
    }
    if (result === 'stored') {
      this.pendingCoinRumors.delete(pendingKey)
      this.syncCoinAutoReveal(rumor.gameId)
    }
  }

  private handleCoinSecretRumor(rumor: CoinSecretRumor, sender: string, wrapId: string): void {
    this.ingestCoinRumor('secret', rumor, sender, wrapId)
  }

  private handleCoinGuessRumor(rumor: CoinGuessRumor, sender: string, wrapId: string): void {
    this.ingestCoinRumor('guess', rumor, sender, wrapId)
  }

  private handleCoinDisclosureRumor(rumor: CoinDisclosureRumor, sender: string, wrapId: string): void {
    this.ingestCoinRumor('disclosure', rumor, sender, wrapId)
  }

  private applyPendingCoinRumors(): void {
    for (const [key, entry] of [...this.pendingCoinRumors]) {
      const rumor = entry.payload
      const reduced = this.reduced.get(rumor.gameId)
      if (!reduced || !reduced.state.coin) continue
      const current = reduced.state.coin
      if (current.roundId !== rumor.roundId || current.roundNumber !== rumor.roundNumber) {
        this.pendingCoinRumors.delete(key)
        continue
      }
      const result = this.tryApplyCoinRumor(entry.kind, rumor)
      if (result === 'stored') {
        this.pendingCoinRumors.delete(key)
        this.syncCoinAutoReveal(rumor.gameId)
      } else if (result === 'ignored') {
        this.pendingCoinRumors.delete(key)
      }
    }
  }

  private async sendCoinPrivateRumor(
    rumorType: 'moedinha-coin-secret' | 'moedinha-guess' | 'moedinha-disclosure',
    payload: CoinSecretRumor | CoinGuessRumor | CoinDisclosureRumor,
    recipients: string[],
    label: string,
  ): Promise<Event[]> {
    const me = this.me()
    const secret = this.nostr.getSecretKeyHex?.() ?? ''
    if (!me || !/^[0-9a-f]{64}$/i.test(secret)) {
      throw new Error('Private coin submissions require the local identity key for NIP-44/NIP-59 encryption')
    }
    const { wraps } = createGamePrivateWraps({
      senderPrivateKey: hexToPrivateKey(secret.toLowerCase()),
      senderPubkey: me,
      recipients: [...new Set(recipients.map((r) => r.toLowerCase()))],
      rumorKind: KINDS.GAME_PRIVATE_RUMOR,
      content: JSON.stringify({ ...payload, type: rumorType }),
      tags: [
        ['game', payload.gameId],
        ['round', payload.roundId],
      ],
      createdAt: Date.now(),
    })
    for (const wrap of wraps) await this.publishEvent(wrap, label)
    return wraps
  }

  private storeOwnCoinDisclosure(rumor: CoinDisclosureRumor): void {
    const key = this.coinSecretKey(rumor.gameId, rumor.roundId, rumor.pubkey)
    if (!this.coinDisclosures.has(key)) {
      this.coinDisclosures.set(key, {
        gameId: rumor.gameId,
        roundId: rumor.roundId,
        roundNumber: rumor.roundNumber,
        pubkey: rumor.pubkey,
        coins: rumor.coins,
        coinNonce: rumor.coinNonce,
        guess: rumor.guess,
        guessNonce: rumor.guessNonce,
        coinCommitment: rumor.coinCommitment,
        guessCommitment: rumor.guessCommitment,
      })
      this.persistPrivateLocal()
      this.revision.value++
    }
  }

  private async publishCoinDisclosure(gameId: string, roundId: string): Promise<void> {
    const me = this.me()
    if (!me) return
    const state = this.getReduced(gameId)?.state
    const coin = state?.coin
    if (!coin || coin.phase !== 'revealing' || coin.roundId !== roundId) return
    if (!coin.activePubkeys.includes(me)) return
    const key = this.coinSecretKey(gameId, roundId, me)
    const coinSecret = this.coinSecrets.get(key)
    const guessSecret = this.coinGuesses.get(key)
    if (!coinSecret || !guessSecret) return
    const roundKey = `${gameId}:${roundId}`
    if (this.coinDisclosureSent.has(roundKey)) return
    this.coinDisclosureSent.add(roundKey)
    const rumor: CoinDisclosureRumor = {
      v: 1,
      protocol: GAMES_PROTOCOL_ID,
      version: 1,
      type: 'moedinha-disclosure',
      gameId,
      roundId,
      roundNumber: coin.roundNumber,
      pubkey: me,
      coins: coinSecret.coins,
      coinNonce: coinSecret.nonce,
      guess: guessSecret.guess,
      guessNonce: guessSecret.nonce,
      coinCommitment: coinSecret.commitment,
      guessCommitment: guessSecret.commitment,
      createdAt: Date.now(),
    }
    // Store locally before network publish so the reveal builder can proceed immediately.
    this.storeOwnCoinDisclosure(rumor)
    try {
      await this.sendCoinPrivateRumor(
        'moedinha-disclosure',
        rumor,
        coin.activePubkeys,
        `coin disclosure ${gameId.slice(0, 14)} r${coin.roundNumber}`,
      )
    } catch (err) {
      this.coinDisclosureSent.delete(roundKey)
      this.nostr.log?.('warn', 'games', `Could not publish coin reveal disclosure: ${(err as Error)?.message ?? err}`)
    }
  }

  private collectCoinReveal(
    gameId: string,
  ): { payload: { roundId: string; reveals: Record<string, CoinRevealEntry> } | null; missing: string[] } {
    const reduced = this.getReduced(gameId)
    const coin = reduced?.state.coin
    if (!coin || coin.phase !== 'revealing') return { payload: null, missing: coin?.activePubkeys ?? [] }
    const me = this.me()
    const reveals: Record<string, CoinRevealEntry> = {}
    const missing: string[] = []
    for (const pubkey of coin.activePubkeys) {
      const key = this.coinSecretKey(gameId, coin.roundId, pubkey)
      const disclosure = this.coinDisclosures.get(key)
      if (disclosure) {
        if (
          disclosure.coinCommitment !== coin.round.commitments[pubkey] ||
          disclosure.guessCommitment !== coin.round.guessCommitments[pubkey]
        ) {
          missing.push(pubkey)
          continue
        }
        reveals[pubkey] = {
          coins: disclosure.coins,
          coinNonce: disclosure.coinNonce,
          guess: disclosure.guess,
          guessNonce: disclosure.guessNonce,
        }
        continue
      }
      if (pubkey === me) {
        const ownCoin = this.coinSecrets.get(key)
        const ownGuess = this.coinGuesses.get(key)
        if (
          ownCoin &&
          ownGuess &&
          ownCoin.commitment === coin.round.commitments[pubkey] &&
          ownGuess.commitment === coin.round.guessCommitments[pubkey]
        ) {
          reveals[pubkey] = {
            coins: ownCoin.coins,
            coinNonce: ownCoin.nonce,
            guess: ownGuess.guess,
            guessNonce: ownGuess.nonce,
          }
          continue
        }
      }
      missing.push(pubkey)
    }
    if (missing.length) return { payload: null, missing }
    return { payload: { roundId: coin.roundId, reveals }, missing: [] }
  }

  private syncCoinAutoReveal(gameId: string): void {
    const reduced = this.reduced.get(gameId)
    const coin = reduced?.state.coin
    const me = this.me()
    if (!reduced || !coin || !me) return
    if (coin.phase !== 'revealing') {
      for (const [key, timer] of [...this.coinRevealTimers]) {
        if (key.startsWith(`${gameId}:`)) {
          clearTimeout(timer)
          this.coinRevealTimers.delete(key)
        }
      }
      return
    }
    if (!coin.activePubkeys.includes(me)) return
    const key = this.coinSecretKey(gameId, coin.roundId, me)
    if (!this.coinSecrets.has(key) || !this.coinGuesses.has(key)) return
    void this.publishCoinDisclosure(gameId, coin.roundId)
    const roundKey = `${gameId}:${coin.roundId}`
    if (this.coinRevealTimers.has(roundKey)) return
    const index = Math.max(0, coin.activePubkeys.indexOf(me))
    const delay = 120 + index * 120
    const timer = setTimeout(() => {
      this.coinRevealTimers.delete(roundKey)
      const current = this.reduced.get(gameId)?.state.coin
      if (!current || current.phase !== 'revealing' || current.roundId !== coin.roundId) return
      const collected = this.collectCoinReveal(gameId)
      if (!collected.payload) return
      void this.performAction(gameId, 'coin-reveal', collected.payload).catch((err) => {
        this.nostr.log?.('warn', 'games', `Coin reveal publish skipped: ${(err as Error)?.message ?? err}`)
      })
    }, delay)
    this.coinRevealTimers.set(roundKey, timer)
  }

  // -------------------------------------------------------------------------
  // Notifications
  // -------------------------------------------------------------------------

  private turnPubkey(state: BaseGameState): string | null {
    if (state.status !== 'active' && state.status !== 'final') return null
    if (state.chess) {
      const seat = state.chess.turn === 'w' ? 0 : 1
      return state.seats[seat]?.toLowerCase() ?? null
    }
    if (state.damas) {
      const seat = state.damas.turn === 'w' ? 0 : 1
      return state.seats[seat]?.toLowerCase() ?? null
    }
    if (state.sueca && state.sueca.phase === 'playing' && state.sueca.turnSeat !== null) {
      return state.seats[state.sueca.turnSeat]?.toLowerCase() ?? null
    }
    return null
  }

  private notifyTransitions(prev: ReducedGame, next: ReducedGame): void {
    const me = this.me()
    if (!me) return
    const prevState = prev.state
    const state = next.state
    const prevIds = new Set(prev.accepted.map((a) => a.event.id))
    const newActions = next.accepted.filter((a) => !prevIds.has(a.event.id))
    const label = gameTypeLabel(state.gameType)
    const isParticipant = state.participants.some((p) => p.pubkey === me)
    const isPlayer = state.participants.some((p) => p.pubkey === me && p.status === 'active')
    const href = `#/games?game=${encodeURIComponent(state.gameId)}`

    for (const action of newActions) {
      const a = action.content
      const actor = a.actor
      if (actor === me) {
        if (a.actionType === 'coin-reveal' || a.actionType === 'coin-guess') {
          // handled by transition below
        }
        continue
      }
      if (a.actionType === 'player-join' && (isParticipant || state.creator === me)) {
        this.push({
          id: `game:${state.gameId}:join:${action.event.id}`,
          kind: 'game',
          title: 'Player joined your game',
          body: `${this.displayName(actor)} joined ${state.title}`,
          href,
        })
      }
      if (a.actionType === 'player-resign' && (isParticipant || state.spectators.some((s) => s.pubkey === me))) {
        this.push({
          id: `game:${state.gameId}:resign:${action.event.id}`,
          kind: 'game',
          title: 'Player resigned',
          body: `${this.displayName(actor)} resigned from ${state.title}`,
          href,
        })
      }
      if (a.actionType === 'spectator-join' && state.creator === me) {
        // keep spectator entry quiet (no notification spam)
      }
    }

    if (prevState.status !== state.status) {
      if (state.status === 'active' && ['waiting', 'ready', 'invitation-pending'].includes(prevState.status) && isParticipant) {
        this.push({
          id: `game:${state.gameId}:started:${state.lastSeq}`,
          kind: 'game',
          title: 'Game started',
          body: `${state.title} · ${label}`,
          href,
        })
      }
      if (state.status === 'final' && prevState.status !== 'final' && isParticipant) {
        this.push({
          id: `game:${state.gameId}:final:${state.lastSeq}`,
          kind: 'game',
          title: state.coin ? 'Final duel started' : 'Final stage started',
          body: state.coin
            ? `${state.title} — head-to-head final, first to ${COIN_FINAL_TARGET} wins`
            : `${state.title} — final stage`,
          href,
        })
      }
      if (state.status === 'completed') {
        const winnerNames = state.result?.winnerPubkeys?.map((p) => this.displayName(p)).join(' & ')
        let body = `${state.title} — ${state.result?.outcome === 'draw' ? 'Draw' : winnerNames ? `${winnerNames} won` : 'Finished'}`
        if (state.coin && state.result?.reason === 'final') {
          const winner = state.result.winnerPubkeys?.[0]
          const pos = state.coin.ranking.find((r) => r.pubkey === winner)?.position
          body = `${state.title} — ${winnerNames || 'Winner'} won the final duel${pos ? ` and finished ${ordinalNumber(pos)} of ${state.participants.length}` : ''}${state.result.detail ? ` · ${state.result.detail}` : ''}`
        }
        if (isParticipant || state.spectators.some((s) => s.pubkey === me) || this.watchedIds.includes(state.gameId)) {
          this.push({
            id: `game:${state.gameId}:completed:${actionKeyForState(state)}`,
            kind: 'game',
            title: 'Game completed',
            body,
            href,
          })
        }
      }
      if (state.status === 'cancelled' && prevState.status !== 'cancelled' && isParticipant) {
        this.push({
          id: `game:${state.gameId}:cancelled:${state.lastSeq}`,
          kind: 'game',
          title: 'Game cancelled',
          body: `${state.title} was cancelled before start`,
          href,
        })
      }
    }

    // Coin qualification / spectator transition
    if (state.coin && prevState.coin) {
      const prevExited = new Map(prevState.coin.exited.map((e) => [e.pubkey, e]))
      for (const exit of state.coin.exited) {
        if (prevExited.has(exit.pubkey)) continue
        if (!isParticipant && !this.watchedIds.includes(state.gameId)) continue
        const rank = state.coin.ranking.find((r) => r.pubkey === exit.pubkey && r.reason === 'correct')
        const place = rank ? `${ordinalNumber(rank.position)} place` : exit.reason === 'correct' ? 'a secured ranking' : ''
        if (exit.pubkey === me) {
          this.push({
            id: `game:${state.gameId}:qualified:${exit.pubkey}:${exit.roundNumber}`,
            kind: 'game',
            title: exit.reason === 'correct' ? `Correct guess — you secured ${place}` : 'You resigned',
            body:
              exit.reason === 'correct'
                ? `You left the active competition with ${place} and remain in the room as a qualified spectator.`
                : `You left ${state.title}; you can keep watching as a spectator.`,
            href,
          })
        } else if (exit.reason === 'correct') {
          this.push({
            id: `game:${state.gameId}:qualified:${exit.pubkey}:${exit.roundNumber}`,
            kind: 'game',
            title: 'Player qualified',
            body: `${this.displayName(exit.pubkey)} guessed correctly, secured ${place} and moved to qualified spectator mode`,
            href,
          })
        }
      }
    }

    // Your turn prompt (only when the turn became mine and I did not just act)
    const nextTurn = this.turnPubkey(state)
    const prevTurn = this.turnPubkey(prevState)
    const lastActor = newActions[newActions.length - 1]?.content.actor
    if (
      isPlayer &&
      nextTurn === me &&
      prevTurn !== me &&
      lastActor !== me &&
      (state.status === 'active' || state.status === 'final')
    ) {
      this.push({
        id: `game:${state.gameId}:turn:${state.lastSeq}`,
        kind: 'game',
        title: 'Your turn',
        body: `${state.title} · ${label}`,
        href,
      })
    }
    if (state.coin && state.coin.phase === 'guessing' && prevState.coin?.phase === 'committing' && isPlayer) {
      this.push({
        id: `game:${state.gameId}:guess-start:${state.coin.roundId}`,
        kind: 'game',
        title: state.coin.final?.active ? 'Final duel guessing started' : 'Guess selection started',
        body: `All coin choices are committed. Choose your secret guess in ${state.title}.`,
        href,
      })
    }
  }

  private expireInvitations(): void {
    const now = Date.now()
    for (const rec of this.invitations.values()) {
      if (rec.status === 'pending' && typeof rec.payload.expiresAt === 'number' && rec.payload.expiresAt < now) {
        rec.status = 'expired'
        rec.updatedAt = now
      }
    }
    this.persistInvitations()
  }

  // -------------------------------------------------------------------------
  // Summaries and queries
  // -------------------------------------------------------------------------

  private getReduced(gameId: string): ReducedGame | null {
    return this.reduced.get(String(gameId ?? '')) ?? null
  }

  private phaseLabel(state: BaseGameState): string {
    if (state.sueca) {
      if (state.sueca.phase === 'dealing') return `Deal ${state.sueca.dealNumber} — awaiting dealer`
      if (state.sueca.phase === 'playing') return `Deal ${state.sueca.dealNumber} · Trick ${state.sueca.trickNumber}`
      return 'Completed'
    }
    if (state.coin) {
      if (state.coin.phase === 'completed') return state.coin.final ? 'Final duel completed' : 'Completed'
      const prefix = state.coin.final?.active
        ? `Final duel · Game ${state.coin.final.round}`
        : `Round ${state.coin.roundNumber}`
      const phaseText =
        state.coin.phase === 'committing'
          ? 'coin selection'
          : state.coin.phase === 'guessing'
            ? 'secret guesses'
            : 'revealing'
      return `${prefix} · ${phaseText}`
    }
    if (state.chess) return state.chess.turn === 'w' ? 'White to move' : 'Black to move'
    if (state.damas) return state.damas.turn === 'w' ? 'White to move' : 'Black to move'
    return state.status
  }

  summaryFor(gameId: string): GameSummary | null {
    void this.revision.value
    const reduced = this.getReduced(gameId)
    if (!reduced) return null
    const lobby = reduced.lobby
    const state = reduced.state
    const me = this.me()
    const isParticipant = state.participants.some((p) => p.pubkey === me)
    const myParticipant = state.participants.find((p) => p.pubkey === me)
    const isActivePlayer = myParticipant?.status === 'active'
    const isWatched = this.watchedIds.includes(state.gameId)
    const isSpectatorEntry = state.spectators.some((s) => s.pubkey === me)
    const isSpectator = !isParticipant && (isSpectatorEntry || isWatched)
    const isInvitedTo = [...this.invitations.values()].some(
      (i) => i.direction === 'incoming' && i.status === 'pending' && i.payload.gameId === state.gameId,
    )
    const filledSeats = state.participants.length
    const availableSeats = state.status === 'waiting' || state.status === 'ready' || state.status === 'invitation-pending' ? Math.max(0, state.maxPlayers - filledSeats) : 0
    const preStart = ['waiting', 'ready', 'invitation-pending'].includes(state.status)
    const canJoin = !isParticipant && preStart && availableSeats > 0 && (state.visibility === 'public' || isInvitedTo)
    const canSpectate =
      !isParticipant &&
      state.spectatorPolicy === 'allowed' &&
      state.status !== 'cancelled' &&
      (state.status === 'waiting' || state.status === 'ready' || state.status === 'invitation-pending' || state.status === 'active' || state.status === 'final' || state.status === 'completed')
    const turnPubkey = this.turnPubkey(state)
    const turnSeat = turnPubkey ? state.seats.findIndex((s) => s?.toLowerCase() === turnPubkey) : null
    const detail: GameSummary['detail'] = {}
    if (state.chess) {
      detail.chess = {
        fen: state.chess.fen,
        turn: state.chess.turn,
        moveCount: state.chess.moves.length,
        inCheck: state.chess.inCheck,
        checkmate: state.chess.checkmate,
        stalemate: state.chess.stalemate,
        clocks: state.chess.clocks,
      }
    }
    if (state.damas) {
      let w = 0
      let b = 0
      for (const p of state.damas.board) {
        if (!p) continue
        if (p.color === 'w') w++
        else b++
      }
      detail.damas = {
        turn: state.damas.turn,
        moveNumber: state.damas.moveNumber,
        pieces: { w, b },
        quietPlies: state.damas.quietPlies,
      }
    }
    if (state.sueca) {
      detail.sueca = {
        phase: state.sueca.phase,
        dealNumber: state.sueca.dealNumber,
        dealerSeat: state.sueca.dealerSeat,
        trumpSuit: state.sueca.trumpSuit,
        trumpCardId: state.sueca.trumpCardId,
        turnSeat: state.sueca.turnSeat,
        trickNumber: state.sueca.trickNumber,
        handCounts: [...state.sueca.handCounts],
        teamTrickPoints: [...state.sueca.teamTrickPoints] as [number, number],
        teamGames: [...state.sueca.teamGames] as [number, number],
        tieCarry: state.sueca.tieCarry,
        dealId: state.sueca.dealId,
      }
    }
    if (state.coin) {
      const bounds = coinRoundBounds(state.coin)
      detail.coin = {
        phase: state.coin.phase,
        roundNumber: state.coin.roundNumber,
        roundId: state.coin.roundId,
        starterPubkey: state.coin.starterPubkey,
        activeCount: state.coin.activePubkeys.length,
        minCoins: bounds.minCoins,
        maxCoins: bounds.maxCoins,
        minGuess: bounds.minGuess,
        maxGuess: bounds.maxGuess,
        finalActive: !!state.coin.final?.active,
        finalRound: state.coin.final?.round ?? null,
        finalWins: state.coin.final ? { ...state.coin.final.wins } : null,
        finalAttempts: state.coin.final?.attempts ?? 0,
        finalTarget: state.coin.final?.target ?? COIN_FINAL_TARGET,
        committedCount: Object.keys(state.coin.round.commitments).length,
        guessCount: Object.keys(state.coin.round.guessCommitments).length,
        qualifiedCount: state.coin.ranking.filter((r) => r.reason === 'correct').length,
        rankingCount: state.coin.ranking.length,
      }
    }
    const now = Date.now()
    return {
      gameId: state.gameId,
      gameType: state.gameType,
      gameTypeName: gameTypeLabel(state.gameType),
      title: state.title,
      creator: state.creator,
      creatorName: this.displayName(state.creator),
      ruleset: state.ruleset,
      rulesetVersion: state.rulesetVersion,
      visibility: state.visibility,
      minPlayers: state.minPlayers,
      maxPlayers: state.maxPlayers,
      participantCount: state.participants.length,
      availableSeats,
      participants: state.participants.map((p) => ({
        pubkey: p.pubkey,
        seat: p.seat,
        status: p.status,
        name: this.displayName(p.pubkey),
        isMe: p.pubkey === me,
      })),
      spectators: state.spectators.map((s) => ({
        pubkey: s.pubkey,
        joinedAt: s.joinedAt,
        kind: s.kind,
        name: this.displayName(s.pubkey),
      })),
      spectatorCount: state.spectators.length,
      spectatorsAllowed: state.spectatorPolicy === 'allowed',
      status: state.status,
      phase: this.phaseLabel(state),
      createdAt: state.createdAt,
      expiresAt: lobby.expiresAt,
      lobbyEventId: lobby.lobbyEventId,
      rematchOf: state.rematchOf,
      swapSides: state.swapSides,
      timeControl: state.timeControl,
      result: state.result ? { ...state.result, winnerPubkeys: [...state.result.winnerPubkeys] } : null,
      isCreator: state.creator === me,
      isParticipant,
      isActivePlayer,
      isSpectator,
      isWatched,
      isInvitedTo,
      canJoin,
      canSpectate,
      mySeat: myParticipant?.seat ?? null,
      turnPubkey,
      turnSeat: turnSeat ?? null,
      lastActionAt: state.lastActionAt,
      lastSeq: state.lastSeq,
      actionCount: state.actionCount,
      acceptedActions: reduced.accepted.length,
      rejectedActions: reduced.rejected.length,
      conflicts: reduced.conflicts,
      updatedAt: Math.max(state.lastActionAt, lobby.createdAt),
      detail,
    }
  }

  private statusRank(status: BaseGameState['status']): number {
    if (status === 'active' || status === 'final' || status === 'ready') return 0
    if (status === 'waiting' || status === 'invitation-pending' || status === 'draft') return 1
    if (status === 'completed') return 2
    return 3
  }

  listGames(filter: {
    view?: 'discover' | 'global' | 'following' | 'mine' | 'invitations' | 'active' | 'spectating' | 'history'
    gameType?: GameType | ''
    status?: string
    ruleset?: string
    availableOnly?: boolean
    includePrivate?: boolean
  } = {}): GameSummary[] {
    void this.revision.value
    const me = this.me()
    const view = filter.view ?? 'global'
    const following = new Set(this.socialGraph.followingPubkeys.value.map((p) => p.toLowerCase()))
    const items: GameSummary[] = []
    for (const gameId of this.reduced.keys()) {
      const summary = this.summaryFor(gameId)
      if (!summary) continue
      const state = this.reduced.get(gameId)!.state
      if (summary.visibility === 'private' && !filter.includePrivate) {
        const involved =
          summary.isParticipant ||
          summary.isSpectator ||
          summary.isInvitedTo ||
          [...this.invitations.values()].some((i) => i.payload.gameId === gameId && (i.payload.inviter === me || i.payload.recipient === me))
        if (!involved) continue
      }
      if (filter.gameType && summary.gameType !== filter.gameType) continue
      if (filter.status && state.status !== filter.status) continue
      if (filter.ruleset && summary.ruleset !== filter.ruleset) continue
      if (filter.availableOnly && summary.availableSeats <= 0) continue

      if (view === 'global' || view === 'discover') {
        if (summary.visibility !== 'public') continue
        if (view === 'discover' && !['waiting', 'ready', 'active', 'final'].includes(state.status)) continue
      } else if (view === 'following') {
        if (summary.visibility !== 'public') continue
        const involvedFollowed =
          following.has(summary.creator) ||
          summary.participants.some((p) => following.has(p.pubkey))
        if (!involvedFollowed && summary.creator !== me) continue
      } else if (view === 'mine') {
        if (!summary.isParticipant && !summary.isCreator && !summary.isWatched) continue
      } else if (view === 'invitations') {
        // invitations view shows invited games as well as invitation records; UI combines.
        if (!summary.isInvitedTo && !summary.canJoin) continue
      } else if (view === 'active') {
        if (!summary.isParticipant && !summary.isWatched) continue
        if (!['active', 'final', 'ready', 'waiting', 'invitation-pending'].includes(state.status)) continue
        if (state.status === 'completed' || state.status === 'cancelled') continue
      } else if (view === 'spectating') {
        if (!summary.isSpectator && !summary.isWatched) continue
      } else if (view === 'history') {
        if (!['completed', 'cancelled'].includes(state.status)) continue
      }
      items.push(summary)
    }
    return items.sort(
      (a, b) =>
        this.statusRank(a.status) - this.statusRank(b.status) ||
        b.updatedAt - a.updatedAt ||
        b.lastActionAt - a.lastActionAt ||
        a.gameId.localeCompare(b.gameId),
    )
  }

  getGameSummary(gameId: string): GameSummary | null {
    return this.summaryFor(gameId)
  }

  getReducedGame(gameId: string): ReducedGame | null {
    void this.revision.value
    return this.getReduced(gameId)
  }

  getGameState(gameId: string): Record<string, unknown> | null {
    void this.revision.value
    const reduced = this.getReduced(gameId)
    if (!reduced) return null
    const state = reduced.state
    const me = this.me()
    const summary = this.summaryFor(gameId)
    const publicState = JSON.parse(
      JSON.stringify({
        ...state,
        lastStateHash: state.lastStateHash,
      }),
    ) as BaseGameState
    // Never expose private hands in public state: attach only the local user's
    // own decrypted Sueca hand when available and authorized.
    const result: Record<string, unknown> = {
      ...publicState,
      summary,
      acceptedActions: reduced.accepted.map((a) => ({
        eventId: a.event.id,
        actionId: a.content.actionId,
        seq: a.content.seq,
        actionType: a.content.actionType,
        actor: a.content.actor,
        createdAt: a.content.createdAt,
        payload: a.content.payload,
        stateHash: a.stateHash,
        boardHash: a.boardHash,
      })),
      rejectedActions: reduced.rejected,
      conflicts: reduced.conflicts,
    }
    const myHand = this.getPrivateHand(gameId)
    if (myHand && me) {
      result.privateHand = {
        gameId: myHand.gameId,
        dealId: myHand.dealId,
        dealNumber: myHand.dealNumber,
        seat: myHand.seat,
        cards: myHand.cards.map((c) => c.id),
      }
    }
    return result
  }

  getGameHistory(gameId: string): GameHistoryRecord {
    void this.revision.value
    const reduced = this.getReduced(gameId)
    if (!reduced) return { gameId, summary: null, actions: [], rejected: [], conflicts: 0 }
    return {
      gameId,
      summary: this.summaryFor(gameId),
      actions: reduced.accepted.map((a) => ({
        eventId: a.event.id,
        actionId: a.content.actionId,
        seq: a.content.seq,
        actionType: a.content.actionType,
        actor: a.content.actor,
        createdAt: a.content.createdAt,
        payload: a.content.payload,
        stateHash: a.stateHash,
        boardHash: a.boardHash,
      })),
      rejected: reduced.rejected,
      conflicts: reduced.conflicts,
    }
  }

  getAvailableGameTypes(): GameTypeInfo[] {
    return GAME_TYPES.map((type) => JSON.parse(JSON.stringify(GAME_TYPE_INFO[type])) as GameTypeInfo)
  }

  getRules(gameType: GameType | string): GameTypeInfo['ruleset'] | null {
    if (!isGameType(gameType)) return null
    return JSON.parse(JSON.stringify(GAME_TYPE_INFO[gameType].ruleset)) as GameTypeInfo['ruleset']
  }

  // -------------------------------------------------------------------------
  // Relay publishing helpers
  // -------------------------------------------------------------------------

  private async dmRelaysFor(pubkey?: string): Promise<string[] | undefined> {
    if (!pubkey) return undefined
    try {
      const relays = await this.relayLists.dmDeliveryRelays(pubkey)
      return relays.length ? relays : undefined
    } catch {
      return undefined
    }
  }

  private async publishEvent(event: Event, label: string, relays?: string[]): Promise<void> {
    const res = await this.nostr.publishSigned(
      event,
      label,
      relays?.length ? { relays } : undefined,
    )
    if (!res || res.ok === 0) throw new Error('No relay accepted the game event — check Settings → Relays')
  }

  // -------------------------------------------------------------------------
  // Creation, joining, lifecycle actions
  // -------------------------------------------------------------------------

  async createGame(input: CreateGameInput): Promise<GameSummary> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    if (!isGameType(input.gameType)) throw new Error('Unknown game type')
    const info = GAME_TYPE_INFO[input.gameType]
    const payload = makeGameLobbyPayload({
      gameType: input.gameType,
      title: input.title || `${info.name} game`,
      creator: me,
      visibility: input.visibility,
      minPlayers: input.minPlayers ?? info.minPlayers,
      maxPlayers: input.maxPlayers ?? info.defaultMaxPlayers,
      spectatorPolicy: input.spectatorPolicy,
      timeControl: input.gameType === 'chess' ? input.timeControl ?? null : null,
      rematchOf: input.rematchOf ?? null,
      swapSides: input.swapSides === true,
      createdAt: Date.now(),
    })
    const template = buildGameLobbyTemplate(payload)
    const event = await this.signGameEvent(template)
    await this.publishEvent(event, `game lobby ${payload.gameType} ${payload.title}`)
    this.ingestLobbyEvent(event, false)
    if (input.invitees?.length) {
      for (const invitee of input.invitees) {
        try {
          await this.invitePlayer(payload.gameId, invitee, { message: input.inviteMessage })
        } catch (err) {
          const message = (err as Error)?.message ?? 'Invitation failed'
          this.nostr.log('warn', 'games', message)
        }
      }
    }
    const summary = this.summaryFor(payload.gameId)
    if (!summary) throw new Error('Game creation did not index locally')
    return summary
  }

  private actionStillSatisfied(gameId: string, actionType: string, payload: Record<string, unknown>, actor: string): boolean {
    const reduced = this.getReduced(gameId)
    if (!reduced) return false
    const state = reduced.state
    if (actionType === 'player-join') return state.participants.some((p) => p.pubkey === actor)
    if (actionType === 'player-ready') {
      return (
        ['active', 'final', 'completed'].includes(state.status) ||
        state.readyPubkeys.includes(actor)
      )
    }
    if (actionType === 'player-unready') return !state.readyPubkeys.includes(actor)
    if (actionType === 'player-leave') return !state.participants.some((p) => p.pubkey === actor)
    if (actionType === 'spectator-join') return state.spectators.some((s) => s.pubkey === actor)
    if (actionType === 'game-cancel') return state.status === 'cancelled'
    if (actionType === 'player-resign') return state.participants.find((p) => p.pubkey === actor)?.status === 'resigned'
    if (actionType === 'deal') return !!state.sueca?.dealId
    if (actionType === 'coin-commit') {
      const rid = typeof payload.roundId === 'string' ? payload.roundId : ''
      if (!state.coin) return false
      if (rid && state.coin.history.some((h) => h.roundId === rid)) return true
      return (!rid || state.coin.roundId === rid) && !!state.coin.round.commitments[actor]
    }
    if (actionType === 'coin-guess') {
      const rid = typeof payload.roundId === 'string' ? payload.roundId : ''
      if (!state.coin) return false
      if (rid && state.coin.history.some((h) => h.roundId === rid)) return true
      return (!rid || state.coin.roundId === rid) && !!state.coin.round.guessCommitments[actor]
    }
    if (actionType === 'coin-reveal') {
      const rid = typeof payload.roundId === 'string' ? payload.roundId : ''
      return !!rid && !!state.coin?.history.some((h) => h.roundId === rid)
    }
    if (actionType === 'move' && state.chess) {
      const last = state.chess.moves[state.chess.moves.length - 1]
      return !!last && last.actor === actor && last.from === payload.from && last.to === payload.to
    }
    if (actionType === 'move' && state.damas) {
      const last = state.damas.lastMove
      return !!last && last.actor === actor && last.from === payload.from && last.to === payload.to
    }
    return false
  }

  async performAction(
    gameId: string,
    actionType: string,
    payload: Record<string, unknown> = {},
    opts: { actionId?: string; skipRetry?: boolean } = {},
  ): Promise<{ event: Event; content: GameActionContent; summary: GameSummary | null }> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    if (!this.lobbies.has(gameId)) await this.refreshGame(gameId)
    const lobby = this.lobbies.get(gameId)
    if (!lobby) throw new Error('Game not found')
    const actionId = opts.actionId ?? newActionId()
    let lastError: Error | null = null
    for (let attempt = 0; attempt < ACTION_RETRY_ATTEMPTS; attempt++) {
      const reduced = this.getReduced(gameId)
      if (!reduced) {
        if (attempt === 0) await this.refreshGame(gameId)
        const again = this.getReduced(gameId)
        if (!again) throw new Error('Game state unavailable')
      }
      const current = this.getReduced(gameId)!
      if (attempt > 0 && this.actionStillSatisfied(gameId, actionType, payload, me)) {
        const existing = [...this.actionEvents.get(gameId)?.values() ?? []]
          .filter((e) => parseGameActionEvent(e)?.content.actionId === actionId)
          .sort((a, b) => b.created_at - a.created_at)[0]
        if (existing) {
          const parsed = parseGameActionEvent(existing)!
          return { event: existing, content: parsed.content, summary: this.summaryFor(gameId) }
        }
        // Find last accepted action with same action type by me for return convenience.
        const accepted = [...current.accepted].reverse().find((a) => a.content.actor === me && a.content.actionType === actionType)
        if (accepted) return { event: accepted.event, content: accepted.content, summary: this.summaryFor(gameId) }
        throw new Error('Action already satisfied but event not found')
      }
      let prepared: ReturnType<typeof prepareGameAction>
      try {
        prepared = prepareGameAction(lobby, current.state, actionType, payload, me, {
          actionId,
          createdAt: Date.now() + attempt,
        })
      } catch (err) {
        lastError = new Error((err as Error)?.message ?? 'Invalid game action')
        break
      }
      let event: Event
      try {
        event = await this.signGameEvent(prepared.template)
      } catch (err) {
        throw new Error(`Could not sign game action: ${(err as Error)?.message ?? err}`)
      }
      try {
        await this.publishEvent(event, `game ${actionType} ${gameId.slice(0, 14)}`)
      } catch (err) {
        lastError = new Error((err as Error)?.message ?? 'Publish failed')
        break
      }
      // Optimistic local ingest; reducer will verify chain/hash.
      this.ingestActionEvent(event, true)
      await sleep(this.actionsWaitMs)
      const after = this.getReduced(gameId)
      if (after?.accepted.some((a) => a.event.id === event.id)) {
        return { event, content: prepared.content, summary: this.summaryFor(gameId) }
      }
      // Another valid action may have won the deterministic conflict tie-break; retry with fresh chain head.
      const reason = after?.rejected.find((r) => r.eventId === event.id)?.reason
      lastError = new Error(reason || 'Game action was not accepted (stale state or conflict)')
      if (opts.skipRetry) break
    }
    throw lastError ?? new Error('Game action failed')
  }

  async joinGame(gameId: string, opts: { invitationId?: string } = {}): Promise<GameSummary> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    if (!this.lobbies.has(gameId)) await this.refreshGame(gameId)
    const lobby = this.lobbies.get(gameId)
    if (!lobby) throw new Error('Game not found')
    const reduced = this.getReduced(gameId)!
    if (reduced.state.participants.some((p) => p.pubkey === me)) return this.summaryFor(gameId)!
    let invitationId = opts.invitationId
    if (lobby.visibility === 'private' && !invitationId) {
      const incoming = [...this.invitations.values()].find(
        (i) => i.direction === 'incoming' && i.status === 'pending' && i.payload.gameId === gameId,
      )
      invitationId = incoming?.inviteId
    }
    if (lobby.visibility === 'private' && !invitationId) throw new Error('Private games require an invitation')
    await this.performAction(gameId, 'player-join', invitationId ? { invitationId } : {})
    return this.summaryFor(gameId)!
  }

  async leaveGame(gameId: string): Promise<GameSummary | null> {
    const reduced = this.getReduced(gameId)
    if (!reduced) await this.refreshGame(gameId)
    const state = this.getReduced(gameId)?.state
    if (!state) throw new Error('Game not found')
    if (state.status === 'active' || state.status === 'final') return await this.resign(gameId)
    await this.performAction(gameId, 'player-leave')
    return this.summaryFor(gameId)
  }

  async readyGame(gameId: string, ready = true): Promise<GameSummary | null> {
    await this.performAction(gameId, ready ? 'player-ready' : 'player-unready')
    return this.summaryFor(gameId)
  }

  async cancelGame(gameId: string): Promise<GameSummary | null> {
    await this.performAction(gameId, 'game-cancel')
    return this.summaryFor(gameId)
  }

  async resign(gameId: string): Promise<GameSummary | null> {
    await this.performAction(gameId, 'player-resign')
    return this.summaryFor(gameId)
  }

  async drawAction(gameId: string, action: 'offer' | 'accept' | 'decline'): Promise<GameSummary | null> {
    await this.performAction(gameId, `draw-${action}`)
    return this.summaryFor(gameId)
  }

  // -------------------------------------------------------------------------
  // Game-specific actions
  // -------------------------------------------------------------------------

  getChessLegalMoves(gameId: string, from?: string): ChessLegalMove[] {
    const state = this.getReduced(gameId)?.state
    if (!state?.chess) return []
    return chessLegalMovesForFen(state.chess.fen, from)
  }

  async submitChessMove(
    gameId: string,
    input: { from: string; to: string; promotion?: 'q' | 'r' | 'b' | 'n' },
  ): Promise<GameSummary | null> {
    const state = this.getReduced(gameId)?.state
    if (!state?.chess) throw new Error('Chess game not initialized')
    const payload: Record<string, unknown> = {
      from: input.from,
      to: input.to,
      ...(input.promotion ? { promotion: input.promotion } : {}),
      moveNumber: state.chess.moves.length + 1,
    }
    await this.performAction(gameId, 'move', payload)
    return this.summaryFor(gameId)
  }

  getDamasLegalMoves(gameId: string): DamasMove[] {
    const state = this.getReduced(gameId)?.state
    if (!state?.damas) return []
    return damasLegalMovesForBoard(state.damas.board, state.damas.turn)
  }

  async submitDamasMove(
    gameId: string,
    input: { from: number; to: number; path?: number[]; captures?: number[]; promoted?: boolean },
  ): Promise<GameSummary | null> {
    const state = this.getReduced(gameId)?.state
    if (!state?.damas) throw new Error('Damas game not initialized')
    let move = findDamasLegalMove(state.damas.board, state.damas.turn, input)
    if (!move && input.path === undefined && input.captures === undefined) {
      const candidates = damasLegalMovesForBoard(state.damas.board, state.damas.turn).filter(
        (m) => m.from === input.from && m.to === input.to,
      )
      if (candidates.length === 1) move = candidates[0]
      else if (candidates.length > 1) throw new Error('Multiple legal capture paths lead to that destination; specify path and captures')
    }
    if (!move) throw new Error('Illegal Damas move')
    await this.performAction(gameId, 'move', {
      from: move.from,
      to: move.to,
      path: move.path,
      captures: move.captures,
      promoted: move.promoted,
      moveNumber: state.damas.moveNumber,
    })
    return this.summaryFor(gameId)
  }

  getPrivateHand(gameId: string): StoredHandRecord | null {
    const me = this.me()
    const state = this.getReduced(gameId)?.state
    if (!me || !state?.sueca?.dealId) return null
    const seat = state.seats.findIndex((s) => s?.toLowerCase() === me)
    if (seat < 0) return null
    const hand = this.hands.get(`${gameId}:${state.sueca.dealId}:${seat}:${me}`)
    if (!hand) return null
    if (hand.handRoot !== state.sueca.handRoots[seat]) return null
    return hand
  }

  getSuecaLegalCards(gameId: string): string[] {
    const state = this.getReduced(gameId)?.state
    if (!state?.sueca) return []
    const me = this.me()
    const seat = state.seats.findIndex((s) => s?.toLowerCase() === me)
    if (seat < 0) return []
    const hand = this.getPrivateHand(gameId)
    if (!hand || hand.seat !== seat) return []
    return suecaLegalCardIds(hand.cards.map((c) => c.id), state.sueca, seat)
  }

  async dealSuecaHand(gameId: string, opts: { deck?: ReturnType<typeof buildSuecaDeal>['hands'][0]['cards'] } = {}): Promise<GameSummary | null> {
    const me = this.me()
    const reduced = this.getReduced(gameId)
    const suecaState = reduced?.state.sueca
    if (!me || !reduced || !suecaState) throw new Error('Sueca game not initialized')
    const state = reduced.state
    const dealerSeat = suecaState.dealerSeat
    if (state.seats[dealerSeat]?.toLowerCase() !== me) throw new Error('Only the current dealer can deal the Sueca cards')
    if (suecaState.phase !== 'dealing') throw new Error('Sueca is not awaiting a deal')
    const secret = this.nostr.getSecretKeyHex?.() ?? ''
    if (!/^[0-9a-f]{64}$/i.test(secret)) {
      throw new Error('Dealing Sueca private hands requires the local identity key (NIP-07 cannot encrypt hands)')
    }
    const bundle = buildSuecaDeal({
      gameId,
      dealNumber: suecaState.dealNumber,
      dealerSeat,
      ...(opts.deck ? { deck: opts.deck } : {}),
    })
    const payload = {
      dealId: bundle.dealId,
      dealNumber: bundle.dealNumber,
      dealerSeat: bundle.dealerSeat,
      trumpSuit: bundle.trumpSuit,
      trumpCardId: bundle.trumpCardId,
      handRoots: bundle.handRoots,
    }
    await this.performAction(gameId, 'deal', payload)
    // Deliver private hands only after the deal commitment is accepted/public.
    const senderKey = hexToPrivateKey(secret.toLowerCase())
    const basePayload = {
      v: 1 as const,
      protocol: GAMES_PROTOCOL_ID as typeof GAMES_PROTOCOL_ID,
      version: 1 as const,
      type: 'sueca-hand' as const,
      gameId,
      dealId: bundle.dealId,
      dealNumber: bundle.dealNumber,
      dealer: me,
      createdAt: Date.now(),
    }
    for (const hand of bundle.hands) {
      const seatPubkey = state.seats[hand.seat]?.toLowerCase()
      if (!seatPubkey) continue
      const rumor: SuecaHandRumor = {
        ...basePayload,
        seat: hand.seat,
        pubkey: seatPubkey,
        handRoot: hand.root,
        cards: hand.secrets.map((c) => ({ id: c.id, salt: c.salt })),
      }
      // Store own hand locally immediately (encrypted at rest in localStorage).
      if (seatPubkey === me) {
        const stored: StoredHandRecord = {
          gameId,
          dealId: bundle.dealId,
          dealNumber: bundle.dealNumber,
          seat: hand.seat,
          handRoot: hand.root,
          cards: rumor.cards,
        }
        this.hands.set(`${gameId}:${bundle.dealId}:${hand.seat}:${me}`, stored)
        this.persistPrivateLocal()
      }
      const { wraps } = createGamePrivateWraps({
        senderPrivateKey: senderKey,
        senderPubkey: me,
        recipients: [seatPubkey],
        rumorKind: KINDS.GAME_PRIVATE_RUMOR,
        content: JSON.stringify(rumor),
        createdAt: Date.now(),
      })
      for (const wrap of wraps) {
        try {
          await this.publishEvent(wrap, `Sueca hand deal ${bundle.dealNumber} → seat ${hand.seat + 1}`)
        } catch (err) {
          this.nostr.log?.('warn', 'games', `Could not publish Sueca hand wrap: ${(err as Error)?.message ?? err}`)
        }
      }
    }
    this.revision.value++
    return this.summaryFor(gameId)
  }

  async submitSuecaCard(gameId: string, cardId: string): Promise<GameSummary | null> {
    const reduced = this.getReduced(gameId)
    const state = reduced?.state
    if (!state?.sueca || state.sueca.phase !== 'playing') throw new Error('Sueca trick play is not active')
    const me = this.me()
    const seat = state.seats.findIndex((s) => s?.toLowerCase() === me)
    if (seat < 0) throw new Error('You are not a participant')
    if (state.sueca.turnSeat !== seat) throw new Error('Not your turn')
    const hand = this.getPrivateHand(gameId)
    if (!hand || hand.seat !== seat) throw new Error('Private hand not available yet — wait for the dealer or refresh relays')
    const legal = this.getSuecaLegalCards(gameId)
    if (!legal.includes(cardId)) throw new Error('Card is not in your hand or you must follow the led suit')
    const index = hand.cards.findIndex((c) => c.id === cardId)
    if (index < 0) throw new Error('Card not in hand')
    const { leaves } = suecaHandRootFromSecrets(gameId, hand.dealId, seat, hand.cards)
    const leaf = suecaHandLeaf(gameId, hand.dealId, seat, cardId, hand.cards[index].salt)
    if (leaves[index] !== leaf) throw new Error('Hand leaf mismatch')
    const proof = merkleProof(leaves, index)
    await this.performAction(gameId, 'play', {
      cardId,
      salt: hand.cards[index].salt,
      proof,
      trickNumber: state.sueca.trickNumber,
    })
    return this.summaryFor(gameId)
  }

  // -------------------------------------------------------------------------
  // Coin Game private secrets and actions
  // -------------------------------------------------------------------------

  async submitCoinCommit(gameId: string, coins: number): Promise<GameSummary | null> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    if (!this.hasLocalSecret()) throw new Error('Coin commitments require the local identity key for NIP-44/NIP-59 private submissions')
    const state = this.getReduced(gameId)?.state
    if (!state?.coin) throw new Error('Coin game not initialized')
    const coin = state.coin
    if (coin.phase !== 'committing') throw new Error('Not in coin selection phase')
    if (!coin.activePubkeys.includes(me)) throw new Error('Only active players can choose coins')
    if (coin.round.commitments[me]) throw new Error('You already committed this round')
    const value = Number(coins)
    const { minCoins, maxCoins } = coinRoundBounds(coin)
    if (!Number.isInteger(value)) throw new Error('Coins must be a whole number')
    if (value < minCoins || value > maxCoins) {
      throw new Error(
        coin.roundNumber === 1
          ? 'First round requires 1, 2 or 3 coins'
          : 'Subsequent rounds accept 0, 1, 2 or 3 coins',
      )
    }
    const roundId = coin.roundId
    const nonce = randomNonceHex()
    const commitment = coinCommitHash(gameId, roundId, me, value, nonce)
    const record: CoinSecretRecord = {
      gameId,
      roundId,
      roundNumber: coin.roundNumber,
      pubkey: me,
      coins: value,
      nonce,
      commitment,
    }
    const rumor: CoinSecretRumor = {
      v: 1,
      protocol: GAMES_PROTOCOL_ID,
      version: 1,
      type: 'moedinha-coin-secret',
      gameId,
      roundId,
      roundNumber: coin.roundNumber,
      pubkey: me,
      coins: value,
      nonce,
      commitment,
      createdAt: Date.now(),
    }
    // Coin choices are self-wrapped only during selection; other players never
    // receive the value before the reveal phase.
    await this.sendCoinPrivateRumor(
      'moedinha-coin-secret',
      rumor,
      [me],
      `coin secret ${gameId.slice(0, 14)} r${coin.roundNumber}`,
    )
    await this.performAction(gameId, 'coin-commit', { roundId, commitment })
    this.coinSecrets.set(this.coinSecretKey(gameId, roundId, me), record)
    this.persistPrivateLocal()
    return this.summaryFor(gameId)
  }

  async submitCoinGuess(gameId: string, guess: number): Promise<GameSummary | null> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    if (!this.hasLocalSecret()) throw new Error('Private guesses require the local identity key for NIP-44/NIP-59 private submissions')
    const state = this.getReduced(gameId)?.state
    if (!state?.coin) throw new Error('Coin game not initialized')
    const coin = state.coin
    if (coin.phase !== 'guessing') throw new Error('Not in guess selection phase')
    if (!coin.activePubkeys.includes(me)) throw new Error('Only active players can guess')
    if (coin.round.guessCommitments[me]) throw new Error('You already submitted a guess this round')
    const value = Number(guess)
    if (!Number.isInteger(value)) throw new Error('Enter a whole number guess')
    const { minGuess, maxGuess } = coinRoundBounds(coin)
    if (value < minGuess || value > maxGuess) throw new Error(`Guess must be between ${minGuess} and ${maxGuess}`)
    const roundId = coin.roundId
    for (const pubkey of coin.activePubkeys) {
      const known = this.coinGuesses.get(this.coinSecretKey(gameId, roundId, pubkey))
      if (known && known.guess === value) throw new Error('That total was already guessed')
    }
    const nonce = randomNonceHex()
    const commitment = coinGuessCommitHash(gameId, roundId, me, value, nonce)
    const record: CoinGuessRecord = {
      gameId,
      roundId,
      roundNumber: coin.roundNumber,
      pubkey: me,
      guess: value,
      nonce,
      commitment,
    }
    const rumor: CoinGuessRumor = {
      v: 1,
      protocol: GAMES_PROTOCOL_ID,
      version: 1,
      type: 'moedinha-guess',
      gameId,
      roundId,
      roundNumber: coin.roundNumber,
      pubkey: me,
      guess: value,
      nonce,
      commitment,
      createdAt: Date.now(),
    }
    // Guesses are sent privately to all active participants so they can enforce
    // uniqueness and mark unavailable totals; only a salted commitment is public.
    await this.sendCoinPrivateRumor(
      'moedinha-guess',
      rumor,
      coin.activePubkeys,
      `private coin guess ${gameId.slice(0, 14)} r${coin.roundNumber}`,
    )
    await this.performAction(gameId, 'coin-guess', { roundId, commitment })
    this.coinGuesses.set(this.coinSecretKey(gameId, roundId, me), record)
    this.persistPrivateLocal()
    this.syncCoinAutoReveal(gameId)
    return this.summaryFor(gameId)
  }

  async submitCoinReveal(gameId: string): Promise<GameSummary | null> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    const state = this.getReduced(gameId)?.state
    if (!state?.coin) throw new Error('Coin game not initialized')
    if (state.coin.phase !== 'revealing') throw new Error('Not in coin reveal phase')
    if (!state.coin.activePubkeys.includes(me)) throw new Error('Only active players can reveal')
    const roundId = state.coin.roundId
    const coinKey = this.coinSecretKey(gameId, roundId, me)
    if (!this.coinSecrets.has(coinKey) || !this.coinGuesses.has(coinKey)) {
      throw new Error('Missing your private coin or guess submission for this round')
    }
    await this.publishCoinDisclosure(gameId, roundId)
    const collected = this.collectCoinReveal(gameId)
    if (!collected.payload) {
      // Other active players' disclosures have not arrived yet; the automatic
      // reveal flow will publish as soon as every disclosure is available.
      return this.summaryFor(gameId)
    }
    await this.performAction(gameId, 'coin-reveal', collected.payload)
    return this.summaryFor(gameId)
  }

  /** Local-only private view of this player's coin choice/guess status (never other players' secrets). */
  getMyCoinChoice(gameId: string): {
    coins: number | null
    committed: boolean
    guessCommitted: boolean
    revealed: boolean
    myGuess: number | null
  } {
    const me = this.me()
    const state = this.getReduced(gameId)?.state
    if (!me || !state?.coin) {
      return { coins: null, committed: false, guessCommitted: false, revealed: false, myGuess: null }
    }
    const coin = state.coin
    const roundId = coin.roundId
    const secret = this.coinSecrets.get(this.coinSecretKey(gameId, roundId, me))
    const guessSecret = this.coinGuesses.get(this.coinSecretKey(gameId, roundId, me))
    const revealed =
      !!coin.lastResolved &&
      coin.lastResolved.roundId !== roundId &&
      coin.lastResolved.coins[me] !== undefined
    return {
      coins: secret?.coins ?? null,
      committed: !!coin.round.commitments[me],
      guessCommitted: !!coin.round.guessCommitments[me],
      revealed,
      myGuess: guessSecret?.guess ?? null,
    }
  }

  getCoinRevealStatus(gameId: string): { ready: boolean; missing: string[] } {
    const me = this.me()
    const state = this.getReduced(gameId)?.state
    const coin = state?.coin
    if (!me || !coin || !coin.activePubkeys.includes(me)) return { ready: false, missing: [] }
    if (coin.phase !== 'revealing') return { ready: false, missing: [] }
    const collected = this.collectCoinReveal(gameId)
    return { ready: !!collected.payload, missing: collected.missing }
  }

  /**
   * Unavailable guess numbers for the local active participant only. Values come
   * from private NIP-59 guess submissions received from other active players;
   * spectators/observers get an empty list and public state never contains them.
   */
  getCoinGuessAvailability(gameId: string): {
    minGuess: number
    maxGuess: number
    taken: number[]
    myGuess: number | null
    canGuess: boolean
  } {
    const me = this.me()
    const state = this.getReduced(gameId)?.state
    if (!me || !state?.coin) {
      return { minGuess: 0, maxGuess: 0, taken: [], myGuess: null, canGuess: false }
    }
    const coin = state.coin
    const { minGuess, maxGuess } = coinRoundBounds(coin)
    if (!coin.activePubkeys.includes(me)) {
      return { minGuess, maxGuess, taken: [], myGuess: null, canGuess: false }
    }
    const taken = new Set<number>()
    for (const pubkey of coin.activePubkeys) {
      const record = this.coinGuesses.get(this.coinSecretKey(gameId, coin.roundId, pubkey))
      if (record) taken.add(record.guess)
    }
    const mine = this.coinGuesses.get(this.coinSecretKey(gameId, coin.roundId, me))
    return {
      minGuess,
      maxGuess,
      taken: [...taken].sort((a, b) => a - b),
      myGuess: mine?.guess ?? null,
      canGuess: coin.phase === 'guessing' && !coin.round.guessCommitments[me],
    }
  }

  // -------------------------------------------------------------------------
  // Invitations
  // -------------------------------------------------------------------------

  private async sendRumorWrap(
    recipient: string,
    rumorKind: typeof KINDS.GAME_INVITE_RUMOR,
    payload: GameInvitationPayload | GameInviteResponsePayload,
    label: string,
  ): Promise<Event[]> {
    const me = this.me()
    const secret = this.nostr.getSecretKeyHex?.() ?? ''
    if (!me || !/^[0-9a-f]{64}$/i.test(secret)) {
      throw new Error('Private game invitations require the local identity key for NIP-44/NIP-59 encryption (NIP-07 cannot encrypt private invitations)')
    }
    const { wraps } = createGamePrivateWraps({
      senderPrivateKey: hexToPrivateKey(secret.toLowerCase()),
      senderPubkey: me,
      recipients: [recipient],
      rumorKind,
      content: JSON.stringify(payload),
      includeSenderCopy: false,
      createdAt: Date.now(),
    })
    const relays = await this.dmRelaysFor(recipient)
    for (const wrap of wraps) await this.publishEvent(wrap, label, relays)
    return wraps
  }

  async invitePlayer(
    gameId: string,
    recipientInput: string,
    opts: { message?: string } = {},
  ): Promise<GameInvitationRecord> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    const recipient = normalizePubkeyInput(recipientInput)
    if (!recipient) throw new Error('Enter a valid npub or 64-character hex public key')
    if (recipient === me) throw new Error('You cannot invite yourself')
    if (!this.lobbies.has(gameId)) await this.refreshGame(gameId)
    const lobby = this.lobbies.get(gameId)
    if (!lobby) throw new Error('Game not found')
    const state = this.getReduced(gameId)?.state
    if (!state) throw new Error('Game state unavailable')
    if (state.participants.some((p) => p.pubkey === recipient)) throw new Error('That player is already in this game')
    if (state.status === 'completed' || state.status === 'cancelled') throw new Error('Game is already finished')
    const invite = makeGameInvitation({
      game: lobby,
      inviter: me,
      recipient,
      message: opts.message,
      createdAt: Date.now(),
    })
    const wraps = await this.sendRumorWrap(recipient, KINDS.GAME_INVITE_RUMOR, invite, `game invite ${invite.gameType} → ${recipient.slice(0, 8)}…`)
    const record: GameInvitationRecord = {
      inviteId: invite.inviteId,
      direction: 'outgoing',
      status: 'pending',
      payload: invite,
      wrapEventId: wraps[0]?.id ?? '',
      createdAt: invite.createdAt,
      updatedAt: Date.now(),
    }
    this.invitations.set(invite.inviteId, record)
    this.persistInvitations()
    this.revision.value++
    return { ...record }
  }

  getInvitations(): GameInvitationRecord[] {
    void this.revision.value
    this.expireInvitations()
    return [...this.invitations.values()]
      .map((r) => ({
        ...r,
        payload: { ...r.payload },
      }))
      .sort((a, b) => {
        const rank = (s: string) => (s === 'pending' ? 0 : s === 'accepted' ? 1 : 2)
        return rank(a.status) - rank(b.status) || b.createdAt - a.createdAt
      })
  }

  private findInvitation(idOrGame: string, direction: 'incoming' | 'outgoing'): GameInvitationRecord | null {
    const key = String(idOrGame ?? '').trim()
    const byId = this.invitations.get(key)
    if (byId && byId.direction === direction) return byId
    const list = [...this.invitations.values()].filter(
      (r) => r.direction === direction && r.payload.gameId === key && (r.status === 'pending' || r.status === 'accepted'),
    )
    return list.sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
  }

  async acceptInvitation(inviteIdOrGameId: string): Promise<GameSummary> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    const rec = this.findInvitation(inviteIdOrGameId, 'incoming')
    if (!rec) throw new Error('Invitation not found')
    if (rec.status === 'expired' || (rec.payload.expiresAt && rec.payload.expiresAt < Date.now())) {
      rec.status = 'expired'
      rec.updatedAt = Date.now()
      this.persistInvitations()
      throw new Error('Invitation has expired')
    }
    if (rec.status !== 'pending' && rec.status !== 'accepted') throw new Error(`Invitation is ${rec.status}`)
    const invite = rec.payload
    if (invite.recipient !== me) throw new Error('Invitation is for another identity')
    if (!this.lobbies.has(invite.gameId)) {
      const fetched = await this.nostr.fetchEvents(
        { ids: [invite.lobbyEventId], limit: 5 } as Filter,
        { timeoutMs: 4000 },
      )
      for (const event of fetched) this.ingestLobbyEvent(event, false)
      if (!this.lobbies.has(invite.gameId)) {
        const byD = await this.nostr.fetchEvents(
          { kinds: [KINDS.GAME_LOBBY], '#d': [invite.gameId], limit: 5 } as Filter,
          { timeoutMs: 3500 },
        )
        for (const event of byD) this.ingestLobbyEvent(event, false)
      }
    }
    if (!this.lobbies.has(invite.gameId)) throw new Error('Game lobby was not found on the configured relays')
    await this.refreshGame(invite.gameId)
    const state = this.getReduced(invite.gameId)?.state
    if (!state) throw new Error('Game state unavailable')
    if (state.status === 'completed' || state.status === 'cancelled') {
      throw new Error('Game has already finished')
    }
    const response = makeGameInviteResponse({
      invite,
      responder: me,
      status: 'accepted',
    })
    try {
      await this.sendRumorWrap(invite.inviter, KINDS.GAME_INVITE_RUMOR, response, `game invite accepted → ${invite.inviter.slice(0, 8)}…`)
    } catch {
      /* best effort response; join action is the authoritative acceptance */
    }
    const preStart = ['waiting', 'ready', 'invitation-pending'].includes(state.status)
    if (preStart || !state.participants.some((p) => p.pubkey === me)) {
      if (preStart) {
        await this.joinGame(invite.gameId, { invitationId: invite.inviteId })
      } else {
        await this.watchGame(invite.gameId)
      }
    }
    rec.status = 'accepted'
    rec.updatedAt = Date.now()
    this.persistInvitations()
    const summary = this.summaryFor(invite.gameId)
    if (!summary) throw new Error('Game unavailable after accepting invitation')
    return summary
  }

  async declineInvitation(inviteIdOrGameId: string): Promise<GameInvitationRecord> {
    const me = this.me()
    const rec = this.findInvitation(inviteIdOrGameId, 'incoming')
    if (!rec) throw new Error('Invitation not found')
    if (rec.status !== 'pending') throw new Error(`Invitation is ${rec.status}`)
    const response = makeGameInviteResponse({ invite: rec.payload, responder: me, status: 'declined' })
    try {
      await this.sendRumorWrap(rec.payload.inviter, KINDS.GAME_INVITE_RUMOR, response, `game invite declined → ${rec.payload.inviter.slice(0, 8)}…`)
    } catch {
      /* local decline still recorded; response is best effort if no local key */
    }
    rec.status = 'declined'
    rec.updatedAt = Date.now()
    this.persistInvitations()
    this.revision.value++
    return { ...rec }
  }

  async revokeInvitation(inviteIdOrGameId: string): Promise<GameInvitationRecord> {
    const me = this.me()
    const rec = this.findInvitation(inviteIdOrGameId, 'outgoing')
    if (!rec) throw new Error('Invitation not found')
    if (rec.status !== 'pending') throw new Error(`Invitation is ${rec.status}`)
    const response: GameInviteResponsePayload = {
      v: 1,
      protocol: GAMES_PROTOCOL_ID,
      version: 1,
      type: 'game-invite-response',
      responseId: `resp-${randomHexLocal(10)}`,
      inviteId: rec.payload.inviteId,
      gameId: rec.payload.gameId,
      gameType: rec.payload.gameType,
      inviter: me,
      responder: rec.payload.recipient,
      status: 'revoked',
      createdAt: Date.now(),
    }
    try {
      await this.sendRumorWrap(rec.payload.recipient, KINDS.GAME_INVITE_RUMOR, response, `game invite revoked → ${rec.payload.recipient.slice(0, 8)}…`)
    } catch {
      /* local revoke still recorded */
    }
    rec.status = 'revoked'
    rec.updatedAt = Date.now()
    this.persistInvitations()
    this.revision.value++
    return { ...rec }
  }

  // -------------------------------------------------------------------------
  // Watching, rematch, sharing
  // -------------------------------------------------------------------------

  async watchGame(gameId: string): Promise<GameSummary | null> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    if (!this.lobbies.has(gameId)) await this.refreshGame(gameId)
    const reduced = this.getReduced(gameId)
    if (!reduced) throw new Error('Game not found')
    if (!this.watchedIds.includes(gameId)) this.watchedIds.push(gameId)
    this.persistWatched()
    const state = reduced.state
    const isParticipant = state.participants.some((p) => p.pubkey === me)
    const isSpectator = state.spectators.some((s) => s.pubkey === me)
    if (!isParticipant && !isSpectator) {
      if (state.spectatorPolicy === 'none') {
        this.watchedIds = this.watchedIds.filter((id) => id !== gameId)
        this.persistWatched()
        throw new Error('Spectators are not allowed in this game')
      }
      if (state.status === 'cancelled') {
        this.watchedIds = this.watchedIds.filter((id) => id !== gameId)
        this.persistWatched()
        throw new Error('Game was cancelled')
      }
      await this.performAction(gameId, 'spectator-join')
    }
    await this.refreshGame(gameId)
    return this.summaryFor(gameId)
  }

  unwatchGame(gameId: string): void {
    this.watchedIds = this.watchedIds.filter((id) => id !== gameId)
    this.persistWatched()
    this.revision.value++
  }

  async requestRematch(gameId: string): Promise<GameSummary> {
    const me = this.me()
    if (!me) throw new Error('No Nostr identity available')
    const reduced = this.getReduced(gameId)
    if (!reduced) throw new Error('Game not found')
    if (reduced.state.status !== 'completed') throw new Error('Rematch is only available after the game is completed')
    const mySeat = reduced.state.seats.findIndex((s) => s?.toLowerCase() === me)
    if (mySeat < 0) throw new Error('Only participants can request a rematch')
    const oldLobby = reduced.lobby
    const newLobby = await this.createGame({
      gameType: oldLobby.gameType,
      title: `${oldLobby.title.replace(/\s*·\s*Rematch$/i, '').slice(0, 64)} · Rematch`,
      visibility: oldLobby.visibility,
      minPlayers: oldLobby.minPlayers,
      maxPlayers: oldLobby.maxPlayers,
      spectatorPolicy: oldLobby.spectatorPolicy,
      timeControl: oldLobby.timeControl,
      rematchOf: gameId,
      swapSides: oldLobby.gameType === 'chess' || oldLobby.gameType === 'damas' ? mySeat === 0 : false,
    })
    const previousPlayers = reduced.state.seats
      .filter((p): p is string => !!p && p.toLowerCase() !== me)
      .map((p) => p.toLowerCase())
    for (const player of previousPlayers) {
      try {
        await this.invitePlayer(newLobby.gameId, player, {
          message: `Rematch of ${oldLobby.title}`,
        })
      } catch {
        /* public rematch lobby remains discoverable even if invite fails */
      }
    }
    return this.summaryFor(newLobby.gameId) ?? newLobby
  }

  shareReference(gameId: string): string {
    const lobby = this.lobbies.get(gameId)
    if (!lobby) return ''
    return gameReferenceUri(lobby, this.nostr.relays?.value ?? [])
  }

  async shareResult(gameId: string): Promise<{ eventId: string; uri: string }> {
    const lobby = this.lobbies.get(gameId)
    if (!lobby) throw new Error('Game not found')
    if (lobby.visibility !== 'public') throw new Error('Only public games can be shared in the public social feed')
    const reduced = this.getReduced(gameId)
    if (!reduced || reduced.state.status !== 'completed') throw new Error('Only completed games can share final results')
    const state = reduced.state
    const uri = this.shareReference(gameId)
    let title = `${gameTypeLabel(lobby.gameType)} result: ${lobby.title}`
    let body = `Final result of ${lobby.title} on Nostr Pub: ${uri}`
    if (state.coin) {
      const ranking = [...state.coin.ranking].sort((a, b) => a.position - b.position)
      const lines = ranking.map((entry) => {
        const name = this.displayName(entry.pubkey)
        const suffix =
          entry.reason === 'final-winner' || entry.reason === 'final-loser'
            ? `Final duel${entry.finalScore ? ` ${entry.finalScore}` : ''} · game ${entry.finalRound ?? '—'}`
            : `${entry.reason} · round ${entry.roundNumber}`
        return `${entry.position}. ${name} — ${suffix}`
      })
      title = `${lobby.title} — Moedinha final standings`
      body = [
        `Moedinha final standings for “${lobby.title}” on Nostr Pub:`,
        ...lines,
        `Completed rounds/games: ${state.coin.history.length}`,
        uri,
      ].join('\n')
    } else if (state.result) {
      const winners = state.result.winnerPubkeys.map((pk) => this.displayName(pk)).join(' & ')
      body = `${lobby.title} finished on Nostr Pub — ${state.result.outcome === 'draw' ? 'Draw' : `${winners} won`} (${state.result.reason}) · ${uri}`
    }
    const { socialService } = await import('./socialService')
    const post = await socialService.publishPost({
      title,
      body,
      hashtags: ['games', 'nostr', 'moedinha'],
    })
    return { eventId: post.eventId, uri }
  }

  async publishSocialShare(gameId: string): Promise<{ eventId: string; uri: string }> {
    const lobby = this.lobbies.get(gameId)
    if (!lobby) throw new Error('Game not found')
    if (lobby.visibility !== 'public') throw new Error('Only public games can be shared in the public social feed')
    const uri = this.shareReference(gameId)
    const { socialService } = await import('./socialService')
    const post = await socialService.publishPost({
      title: `${gameTypeLabel(lobby.gameType)} game: ${lobby.title}`,
      body: `Join this public ${gameTypeLabel(lobby.gameType)} game on Nostr Pub: ${uri}`,
      hashtags: ['games', 'nostr'],
    })
    return { eventId: post.eventId, uri }
  }

  /** Look up or fetch a lobby event by id (used by API/deep links). */
  async loadGameByLobbyEvent(eventId: string): Promise<GameSummary | null> {
    for (const lobby of this.lobbies.values()) {
      if (lobby.lobbyEventId === eventId) return this.summaryFor(lobby.gameId)
    }
    const events = await this.nostr.fetchEvents({ ids: [eventId], limit: 5 } as Filter, { timeoutMs: 4000 })
    for (const event of events) this.ingestLobbyEvent(event, false)
    for (const lobby of this.lobbies.values()) {
      if (lobby.lobbyEventId === eventId) return this.summaryFor(lobby.gameId)
    }
    return null
  }
}

function ordinalNumber(n: number): string {
  const abs = Math.abs(Math.floor(n))
  const mod100 = abs % 100
  const suffix = mod100 >= 11 && mod100 <= 13 ? 'th' : abs % 10 === 1 ? 'st' : abs % 10 === 2 ? 'nd' : abs % 10 === 3 ? 'rd' : 'th'
  return `${abs}${suffix}`
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function randomNonceHex(): string {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

function randomHexLocal(byteLength: number): string {
  const bytes = new Uint8Array(byteLength)
  globalThis.crypto.getRandomValues(bytes)
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

function actionKeyForState(state: BaseGameState): string {
  return `${state.lastSeq}:${state.lastStateHash.slice(0, 12)}`
}

export const gamesService = new GamesService()
