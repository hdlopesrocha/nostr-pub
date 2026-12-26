/**
 * Nostr-native games protocol (`nostr-pub-games/1`).
 *
 * - Kind 30100 (addressable, d = gameId): immutable lobby/ruleset metadata
 *   published by the creator. Roster and lifecycle are derived from signed
 *   action events, never mutated in place by the creator.
 * - Kind 1080 (regular, immutable): every game action/state transition
 *   (join, ready, learn, moves, card plays, coin commits/guesses/reveals,
 *   resign, draw, spectator entry, cancel). Each action carries a linear
 *   sequence/previous-event/previous-state-hash chain and resulting hashes.
 * - Kind 1081 / 1082 (rumors inside NIP-59 kind-13 seals + kind-1059 gift
 *   wraps): private invitations/responses (1081) and hidden game information
 *   such as Sueca hands (1082). Never published in clear.
 *
 * Public relays are the only transport/persistence layer. No server or
 * direct peer connection is used for game state.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { finalizeEvent, nip19, verifyEvent, type Event, type EventTemplate } from 'nostr-tools'
import { createRumor, createSeal, createWrap, unwrapEvent } from 'nostr-tools/nip59'
import { CLIENT_TAG, KINDS, verifySignedEvent } from './protocol'
import { bytesToHex, hexToBytes } from './crypto'
import { GAME_TYPE_INFO, isGameType, rulesetFor, type GameType } from './gameRules'

export const GAMES_PROTOCOL_ID = 'nostr-pub-games/1'
export const GAMES_PROTOCOL_VERSION = 1
export const GAME_MARKER = 'nostr-pub-games'
export const GAME_ACTION_MARKER = 'nostr-pub-game-action'
export const GAME_LOBBY_MARKER = 'nostr-pub-game-lobby'
export const GAME_INVITE_MARKER = 'nostr-pub-game-invite'
export const GAME_PRIVATE_MARKER = 'nostr-pub-game-private'

const HEX64_RE = /^[0-9a-f]{64}$/
export const HEX32_RE = /^[0-9a-f]{32,128}$/
const ID_RE = /^[A-Za-z0-9_.:-]{4,128}$/

export type GameVisibility = 'public' | 'private'
export type GameSpectatorPolicy = 'allowed' | 'none'
export type GameStatus =
  | 'draft'
  | 'waiting'
  | 'invitation-pending'
  | 'ready'
  | 'starting'
  | 'active'
  | 'paused'
  | 'final'
  | 'completed'
  | 'cancelled'

export interface TimeControl {
  initialMs: number
  incrementMs: number
}

export interface GameLobbyPayload {
  v: 1
  protocol: typeof GAMES_PROTOCOL_ID
  version: 1
  type: 'game-lobby'
  gameId: string
  gameType: GameType
  title: string
  creator: string
  ruleset: string
  rulesetVersion: number
  visibility: GameVisibility
  minPlayers: number
  maxPlayers: number
  spectatorPolicy: GameSpectatorPolicy
  timeControl: TimeControl | null
  rematchOf: string | null
  swapSides: boolean
  createdAt: number
  expiresAt: number | null
}

export interface GameLobbyRecord extends GameLobbyPayload {
  lobbyEventId: string
  eventCreatedAt: number
}

export interface GameActionContent {
  v: 1
  protocol: typeof GAMES_PROTOCOL_ID
  version: 1
  type: 'game-action'
  gameId: string
  gameType: GameType
  actionType: string
  actionId: string
  seq: number
  prevEventId: string
  prevStateHash: string
  actor: string
  payload: Record<string, unknown>
  stateHash: string
  boardHash: string
  createdAt: number
}

export interface ParsedGameAction {
  event: Event
  content: GameActionContent
}

export interface GameResult {
  outcome: 'win' | 'draw' | 'cancelled'
  winnerPubkeys: string[]
  winnerTeam?: 'team0' | 'team1' | null
  reason: string
  detail?: string
}

/** Engine-local outcome converted by the base reducer using seat pubkeys. */
export interface EngineOutcome {
  outcome: 'win' | 'draw' | 'cancelled'
  winnerSeat?: number | null
  winnerTeam?: 'team0' | 'team1' | null
  reason: string
  detail?: string
}

export interface GameInvitationPayload {
  v: 1
  protocol: typeof GAMES_PROTOCOL_ID
  version: 1
  type: 'game-invite'
  inviteId: string
  gameId: string
  lobbyEventId: string
  gameType: GameType
  title: string
  ruleset: string
  rulesetVersion: number
  visibility: GameVisibility
  inviter: string
  recipient: string
  minPlayers: number
  maxPlayers: number
  spectatorPolicy: GameSpectatorPolicy
  message: string
  createdAt: number
  expiresAt: number | null
}

export interface GameInviteResponsePayload {
  v: 1
  protocol: typeof GAMES_PROTOCOL_ID
  version: 1
  type: 'game-invite-response'
  responseId: string
  inviteId: string
  gameId: string
  gameType: GameType
  inviter: string
  responder: string
  status: 'accepted' | 'declined' | 'revoked'
  createdAt: number
}

export type GameInvitationRumor = GameInvitationPayload | GameInviteResponsePayload

export interface SuecaHandCardSecret {
  id: string
  salt: string
}

export interface SuecaHandRumor {
  v: 1
  protocol: typeof GAMES_PROTOCOL_ID
  version: 1
  type: 'sueca-hand'
  gameId: string
  dealId: string
  dealNumber: number
  seat: number
  pubkey: string
  handRoot: string
  cards: SuecaHandCardSecret[]
  dealer: string
  createdAt: number
}

export interface CoinSecretRumor {
  v: 1
  protocol: typeof GAMES_PROTOCOL_ID
  version: 1
  type: 'moedinha-coin-secret'
  gameId: string
  roundId: string
  roundNumber: number
  pubkey: string
  coins: number
  nonce: string
  commitment: string
  createdAt: number
}

export interface CoinGuessRumor {
  v: 1
  protocol: typeof GAMES_PROTOCOL_ID
  version: 1
  type: 'moedinha-guess'
  gameId: string
  roundId: string
  roundNumber: number
  pubkey: string
  guess: number
  nonce: string
  commitment: string
  createdAt: number
}

export interface CoinDisclosureRumor {
  v: 1
  protocol: typeof GAMES_PROTOCOL_ID
  version: 1
  type: 'moedinha-disclosure'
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
  createdAt: number
}

export type GamePrivateRumor = SuecaHandRumor | CoinSecretRumor | CoinGuessRumor | CoinDisclosureRumor

export function randomHex(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength)
  const cryptoObj = globalThis.crypto
  if (!cryptoObj?.getRandomValues) throw new Error('Secure random generator unavailable')
  cryptoObj.getRandomValues(bytes)
  return bytesToHex(bytes)
}

export function newGameId(): string {
  return `game-${randomHex(12)}`
}

export function newActionId(): string {
  return `act-${randomHex(10)}`
}

export function newInviteId(): string {
  return `inv-${randomHex(12)}`
}

export function newDealId(): string {
  return `deal-${randomHex(10)}`
}

/** Deterministic JSON serialization with sorted object keys. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`
}

export function sha256Hex(input: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(input)))
}

export function lobbyAddress(creator: string, gameId: string): string {
  return `${KINDS.GAME_LOBBY}:${creator.toLowerCase()}:${gameId}`
}

export function makeGameLobbyPayload(input: {
  gameId?: string
  gameType: GameType
  title: string
  creator: string
  ruleset?: string
  rulesetVersion?: number
  visibility?: GameVisibility
  minPlayers?: number
  maxPlayers?: number
  spectatorPolicy?: GameSpectatorPolicy
  timeControl?: TimeControl | null
  rematchOf?: string | null
  swapSides?: boolean
  createdAt?: number
  expiresAt?: number | null
}): GameLobbyPayload {
  const info = GAME_TYPE_INFO[input.gameType]
  const title = (input.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `${info.name} game`
  const minPlayers = Math.max(2, Math.floor(input.minPlayers ?? info.minPlayers))
  let maxPlayers = Math.max(minPlayers, Math.floor(input.maxPlayers ?? info.maxPlayers))
  maxPlayers = Math.min(maxPlayers, info.maxPlayers)
  maxPlayers = Math.max(maxPlayers, minPlayers)
  if (info.fixedPlayers) maxPlayers = info.maxPlayers
  const tc = input.timeControl
  const timeControl =
    input.gameType === 'chess' && tc && Number.isFinite(tc.initialMs) && tc.initialMs >= 30_000
      ? {
          initialMs: Math.min(6 * 60 * 60 * 1000, Math.floor(tc.initialMs)),
          incrementMs: Math.max(0, Math.min(60_000, Math.floor(tc.incrementMs || 0))),
        }
      : null
  const now = input.createdAt ?? Date.now()
  return {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    type: 'game-lobby',
    gameId: input.gameId ?? newGameId(),
    gameType: input.gameType,
    title,
    creator: input.creator.toLowerCase(),
    ruleset: input.ruleset ?? info.ruleset.id,
    rulesetVersion: input.rulesetVersion ?? info.ruleset.version,
    visibility: input.visibility === 'private' ? 'private' : 'public',
    minPlayers,
    maxPlayers,
    spectatorPolicy: input.spectatorPolicy === 'none' ? 'none' : 'allowed',
    timeControl,
    rematchOf: input.rematchOf && ID_RE.test(input.rematchOf) ? input.rematchOf : null,
    swapSides: input.swapSides === true,
    createdAt: Math.floor(now),
    expiresAt: typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt) ? Math.floor(input.expiresAt) : null,
  }
}

export function buildGameLobbyTemplate(payload: GameLobbyPayload): EventTemplate {
  return {
    kind: KINDS.GAME_LOBBY,
    created_at: Math.max(1, Math.floor(payload.createdAt / 1000)),
    tags: [
      ['d', payload.gameId],
      ['t', GAME_MARKER],
      ['t', GAME_LOBBY_MARKER],
      ['t', `game-${payload.gameType}`],
      ['p', payload.creator],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(payload),
  }
}

export function parseGameLobbyEvent(event: Event): GameLobbyRecord | null {
  if (!event || event.kind !== KINDS.GAME_LOBBY) return null
  try {
    if (!verifySignedEvent(event)) return null
  } catch {
    return null
  }
  const d = event.tags.find((t) => t[0] === 'd')?.[1]
  if (!d || !ID_RE.test(d)) return null
  if (!event.tags.some((t) => t[0] === 't' && t[1] === GAME_MARKER)) return null
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (rec.v !== 1 || rec.protocol !== GAMES_PROTOCOL_ID || rec.version !== 1 || rec.type !== 'game-lobby') return null
  if (rec.gameId !== d) return null
  if (!isGameType(rec.gameType)) return null
  if (typeof rec.creator !== 'string' || rec.creator.toLowerCase() !== event.pubkey.toLowerCase()) return null
  if (typeof rec.title !== 'string' || !rec.title.trim()) return null
  if (typeof rec.ruleset !== 'string' || !rec.ruleset) return null
  if (typeof rec.rulesetVersion !== 'number' || !Number.isFinite(rec.rulesetVersion)) return null
  if (rec.visibility !== 'public' && rec.visibility !== 'private') return null
  if (rec.spectatorPolicy !== 'allowed' && rec.spectatorPolicy !== 'none') return null
  if (typeof rec.minPlayers !== 'number' || typeof rec.maxPlayers !== 'number') return null
  const info = GAME_TYPE_INFO[rec.gameType]
  const minPlayers = Math.max(2, Math.floor(rec.minPlayers))
  const maxPlayers = Math.min(info.maxPlayers, Math.floor(rec.maxPlayers))
  if (minPlayers > maxPlayers || maxPlayers < info.minPlayers) return null
  if (rec.gameType !== 'moedinha' && maxPlayers !== info.maxPlayers) return null
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) return null
  let timeControl: TimeControl | null = null
  if (rec.gameType === 'chess' && rec.timeControl && typeof rec.timeControl === 'object') {
    const tc = rec.timeControl as Record<string, unknown>
    if (typeof tc.initialMs === 'number' && tc.initialMs >= 30_000 && typeof tc.incrementMs === 'number') {
      timeControl = { initialMs: Math.floor(tc.initialMs), incrementMs: Math.max(0, Math.floor(tc.incrementMs)) }
    }
  }
  const payload: GameLobbyPayload = {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    type: 'game-lobby',
    gameId: rec.gameId,
    gameType: rec.gameType,
    title: String(rec.title).slice(0, 80),
    creator: event.pubkey.toLowerCase(),
    ruleset: rec.ruleset.slice(0, 64),
    rulesetVersion: Math.floor(rec.rulesetVersion),
    visibility: rec.visibility,
    minPlayers,
    maxPlayers,
    spectatorPolicy: rec.spectatorPolicy,
    timeControl,
    rematchOf: typeof rec.rematchOf === 'string' && ID_RE.test(rec.rematchOf) ? rec.rematchOf : null,
    swapSides: rec.swapSides === true,
    createdAt: Math.floor(rec.createdAt),
    expiresAt: typeof rec.expiresAt === 'number' && Number.isFinite(rec.expiresAt) ? Math.floor(rec.expiresAt) : null,
  }
  return { ...payload, lobbyEventId: event.id, eventCreatedAt: event.created_at }
}

export function buildGameActionTemplate(content: GameActionContent, lobbyEventId: string): EventTemplate {
  return {
    kind: KINDS.GAME_ACTION,
    created_at: Math.max(1, Math.floor(content.createdAt / 1000)),
    tags: [
      ['g', content.gameId],
      ['e', lobbyEventId],
      ['t', GAME_MARKER],
      ['t', GAME_ACTION_MARKER],
      ['t', `game-${content.gameType}`],
      ['p', content.actor],
      ['client', CLIENT_TAG],
    ],
    content: JSON.stringify(content),
  }
}

export function parseGameActionEvent(event: Event): ParsedGameAction | null {
  if (!event || event.kind !== KINDS.GAME_ACTION) return null
  try {
    if (!verifySignedEvent(event)) return null
  } catch {
    return null
  }
  const g = event.tags.find((t) => t[0] === 'g')?.[1]
  if (!g || !event.tags.some((t) => t[0] === 't' && t[1] === GAME_MARKER)) return null
  if (!event.tags.some((t) => t[0] === 't' && t[1] === GAME_ACTION_MARKER)) return null
  let raw: unknown
  try {
    raw = JSON.parse(event.content)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (r.v !== 1 || r.protocol !== GAMES_PROTOCOL_ID || r.version !== 1 || r.type !== 'game-action') return null
  if (r.gameId !== g || !isGameType(r.gameType)) return null
  if (typeof r.actionType !== 'string' || !ID_RE.test(r.actionType)) return null
  if (typeof r.actionId !== 'string' || !ID_RE.test(r.actionId)) return null
  if (typeof r.seq !== 'number' || !Number.isInteger(r.seq) || r.seq < 1) return null
  if (typeof r.prevEventId !== 'string' || !r.prevEventId) return null
  if (typeof r.prevStateHash !== 'string' || !HEX64_RE.test(r.prevStateHash)) return null
  if (typeof r.actor !== 'string' || !HEX64_RE.test(r.actor) || r.actor.toLowerCase() !== event.pubkey.toLowerCase()) return null
  if (typeof r.stateHash !== 'string' || !HEX64_RE.test(r.stateHash)) return null
  if (typeof r.boardHash !== 'string' || !HEX64_RE.test(r.boardHash)) return null
  if (typeof r.payload !== 'object' || r.payload === null || Array.isArray(r.payload)) return null
  if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null
  if (Math.floor(r.createdAt / 1000) !== event.created_at) return null
  return {
    event,
    content: {
      v: 1,
      protocol: GAMES_PROTOCOL_ID,
      version: 1,
      type: 'game-action',
      gameId: r.gameId,
      gameType: r.gameType,
      actionType: r.actionType,
      actionId: r.actionId,
      seq: r.seq,
      prevEventId: r.prevEventId,
      prevStateHash: r.prevStateHash,
      actor: r.actor.toLowerCase(),
      payload: r.payload as Record<string, unknown>,
      stateHash: r.stateHash,
      boardHash: r.boardHash,
      createdAt: r.createdAt,
    },
  }
}

/** Build a tag helper for custom game address references in social/game notes. */
export function gameReferenceUri(game: Pick<GameLobbyRecord, 'gameId' | 'creator' | 'lobbyEventId'>, relays: string[] = []): string {
  try {
    return `nostr:${nip19.neventEncode({
      id: game.lobbyEventId,
      author: game.creator,
      kind: KINDS.GAME_LOBBY,
      relays: relays.slice(0, 4),
    })}`
  } catch {
    return `nostr-pub-games://${game.gameId}`
  }
}

export function makeGameInvitation(input: {
  game: GameLobbyRecord
  inviter: string
  recipient: string
  message?: string
  inviteId?: string
  createdAt?: number
  expiresAt?: number | null
}): GameInvitationPayload {
  const now = input.createdAt ?? Date.now()
  const info = GAME_TYPE_INFO[input.game.gameType]
  return {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    type: 'game-invite',
    inviteId: input.inviteId ?? newInviteId(),
    gameId: input.game.gameId,
    lobbyEventId: input.game.lobbyEventId,
    gameType: input.game.gameType,
    title: input.game.title,
    ruleset: input.game.ruleset,
    rulesetVersion: input.game.rulesetVersion,
    visibility: input.game.visibility,
    inviter: input.inviter.toLowerCase(),
    recipient: input.recipient.toLowerCase(),
    minPlayers: input.game.minPlayers,
    maxPlayers: input.game.maxPlayers,
    spectatorPolicy: input.game.spectatorPolicy,
    message: (input.message ?? '').replace(/\s+/g, ' ').trim().slice(0, 240),
    createdAt: Math.floor(now),
    expiresAt:
      typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt)
        ? Math.floor(input.expiresAt)
        : Math.floor(now + 7 * 24 * 60 * 60 * 1000),
  }
}

export function makeGameInviteResponse(input: {
  invite: GameInvitationPayload
  responder: string
  status: 'accepted' | 'declined' | 'revoked'
  createdAt?: number
}): GameInviteResponsePayload {
  return {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    type: 'game-invite-response',
    responseId: `resp-${randomHex(10)}`,
    inviteId: input.invite.inviteId,
    gameId: input.invite.gameId,
    gameType: input.invite.gameType,
    inviter: input.invite.inviter,
    responder: input.responder.toLowerCase(),
    status: input.status,
    createdAt: Math.floor(input.createdAt ?? Date.now()),
  }
}

export function parseGameInvitationRumor(value: unknown): GameInvitationRumor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  if (r.v !== 1 || r.protocol !== GAMES_PROTOCOL_ID || r.version !== 1) return null
  if (r.type === 'game-invite') {
    if (typeof r.inviteId !== 'string' || !ID_RE.test(r.inviteId)) return null
    if (typeof r.gameId !== 'string' || !ID_RE.test(r.gameId)) return null
    if (typeof r.lobbyEventId !== 'string' || !HEX64_RE.test(r.lobbyEventId)) return null
    if (!isGameType(r.gameType)) return null
    if (typeof r.title !== 'string' || typeof r.ruleset !== 'string') return null
    if (typeof r.rulesetVersion !== 'number' || !Number.isFinite(r.rulesetVersion)) return null
    if (r.visibility !== 'public' && r.visibility !== 'private') return null
    if (typeof r.inviter !== 'string' || !HEX64_RE.test(r.inviter.toLowerCase())) return null
    if (typeof r.recipient !== 'string' || !HEX64_RE.test(r.recipient.toLowerCase())) return null
    if (r.spectatorPolicy !== 'allowed' && r.spectatorPolicy !== 'none') return null
    if (typeof r.minPlayers !== 'number' || typeof r.maxPlayers !== 'number') return null
    if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null
    return {
      v: 1,
      protocol: GAMES_PROTOCOL_ID,
      version: 1,
      type: 'game-invite',
      inviteId: r.inviteId,
      gameId: r.gameId,
      lobbyEventId: r.lobbyEventId,
      gameType: r.gameType,
      title: String(r.title).slice(0, 80),
      ruleset: String(r.ruleset).slice(0, 64),
      rulesetVersion: Math.floor(r.rulesetVersion),
      visibility: r.visibility,
      inviter: r.inviter.toLowerCase(),
      recipient: r.recipient.toLowerCase(),
      minPlayers: Math.floor(r.minPlayers),
      maxPlayers: Math.floor(r.maxPlayers),
      spectatorPolicy: r.spectatorPolicy,
      message: typeof r.message === 'string' ? r.message.slice(0, 240) : '',
      createdAt: Math.floor(r.createdAt),
      expiresAt: typeof r.expiresAt === 'number' && Number.isFinite(r.expiresAt) ? Math.floor(r.expiresAt) : null,
    }
  }
  if (r.type === 'game-invite-response') {
    if (typeof r.responseId !== 'string' || typeof r.inviteId !== 'string' || typeof r.gameId !== 'string') return null
    if (!isGameType(r.gameType)) return null
    if (typeof r.inviter !== 'string' || typeof r.responder !== 'string') return null
    if (r.status !== 'accepted' && r.status !== 'declined' && r.status !== 'revoked') return null
    if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null
    return {
      v: 1,
      protocol: GAMES_PROTOCOL_ID,
      version: 1,
      type: 'game-invite-response',
      responseId: r.responseId,
      inviteId: r.inviteId,
      gameId: r.gameId,
      gameType: r.gameType,
      inviter: r.inviter.toLowerCase(),
      responder: r.responder.toLowerCase(),
      status: r.status,
      createdAt: Math.floor(r.createdAt),
    }
  }
  return null
}

export function parseSuecaHandRumor(value: unknown): SuecaHandRumor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  if (r.v !== 1 || r.protocol !== GAMES_PROTOCOL_ID || r.version !== 1 || r.type !== 'sueca-hand') return null
  if (typeof r.gameId !== 'string' || typeof r.dealId !== 'string') return null
  if (typeof r.dealNumber !== 'number' || !Number.isInteger(r.dealNumber) || r.dealNumber < 1) return null
  if (typeof r.seat !== 'number' || !Number.isInteger(r.seat) || r.seat < 0 || r.seat > 3) return null
  if (typeof r.pubkey !== 'string' || !HEX64_RE.test(r.pubkey.toLowerCase())) return null
  if (typeof r.dealer !== 'string' || !HEX64_RE.test(r.dealer.toLowerCase())) return null
  if (typeof r.handRoot !== 'string' || !HEX64_RE.test(r.handRoot)) return null
  if (!Array.isArray(r.cards) || r.cards.length !== 10) return null
  const cards: SuecaHandCardSecret[] = []
  for (const c of r.cards) {
    if (!c || typeof c !== 'object') return null
    const rec = c as Record<string, unknown>
    if (typeof rec.id !== 'string' || typeof rec.salt !== 'string' || !HEX32_RE.test(rec.salt)) return null
    cards.push({ id: rec.id, salt: rec.salt })
  }
  if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null
  return {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    type: 'sueca-hand',
    gameId: r.gameId,
    dealId: r.dealId,
    dealNumber: Math.floor(r.dealNumber),
    seat: r.seat,
    pubkey: r.pubkey.toLowerCase(),
    handRoot: r.handRoot,
    cards,
    dealer: r.dealer.toLowerCase(),
    createdAt: Math.floor(r.createdAt),
  }
}

function parseCoinBase(
  r: Record<string, unknown>,
  expectedType: string,
): { gameId: string; roundId: string; roundNumber: number; pubkey: string; createdAt: number } | null {
  if (r.v !== 1 || r.protocol !== GAMES_PROTOCOL_ID || r.version !== 1 || r.type !== expectedType) return null
  if (typeof r.gameId !== 'string' || !ID_RE.test(r.gameId)) return null
  if (typeof r.roundId !== 'string' || !ID_RE.test(r.roundId)) return null
  if (typeof r.roundNumber !== 'number' || !Number.isInteger(r.roundNumber) || r.roundNumber < 1) return null
  if (typeof r.pubkey !== 'string' || !HEX64_RE.test(r.pubkey.toLowerCase())) return null
  if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null
  return {
    gameId: r.gameId,
    roundId: r.roundId,
    roundNumber: r.roundNumber,
    pubkey: r.pubkey.toLowerCase(),
    createdAt: Math.floor(r.createdAt),
  }
}

function validCoinCount(value: unknown, roundNumber: number): number | null {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0 || n > 3) return null
  if (roundNumber === 1 && n < 1) return null
  return n
}

function validGuessValue(value: unknown): number | null {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0 || n > 18) return null
  return n
}

export function parseCoinSecretRumor(value: unknown): CoinSecretRumor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  const base = parseCoinBase(r, 'moedinha-coin-secret')
  if (!base) return null
  const coins = validCoinCount(r.coins, base.roundNumber)
  if (coins === null) return null
  if (typeof r.nonce !== 'string' || !HEX32_RE.test(r.nonce.toLowerCase())) return null
  if (typeof r.commitment !== 'string' || !HEX64_RE.test(r.commitment.toLowerCase())) return null
  return {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    type: 'moedinha-coin-secret',
    ...base,
    coins,
    nonce: r.nonce.toLowerCase(),
    commitment: r.commitment.toLowerCase(),
  }
}

export function parseCoinGuessRumor(value: unknown): CoinGuessRumor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  const base = parseCoinBase(r, 'moedinha-guess')
  if (!base) return null
  const guess = validGuessValue(r.guess)
  if (guess === null) return null
  if (typeof r.nonce !== 'string' || !HEX32_RE.test(r.nonce.toLowerCase())) return null
  if (typeof r.commitment !== 'string' || !HEX64_RE.test(r.commitment.toLowerCase())) return null
  return {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    type: 'moedinha-guess',
    ...base,
    guess,
    nonce: r.nonce.toLowerCase(),
    commitment: r.commitment.toLowerCase(),
  }
}

export function parseCoinDisclosureRumor(value: unknown): CoinDisclosureRumor | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const r = value as Record<string, unknown>
  const base = parseCoinBase(r, 'moedinha-disclosure')
  if (!base) return null
  const coins = validCoinCount(r.coins, base.roundNumber)
  if (coins === null) return null
  const guess = validGuessValue(r.guess)
  if (guess === null) return null
  if (typeof r.coinNonce !== 'string' || !HEX32_RE.test(r.coinNonce.toLowerCase())) return null
  if (typeof r.guessNonce !== 'string' || !HEX32_RE.test(r.guessNonce.toLowerCase())) return null
  if (typeof r.coinCommitment !== 'string' || !HEX64_RE.test(r.coinCommitment.toLowerCase())) return null
  if (typeof r.guessCommitment !== 'string' || !HEX64_RE.test(r.guessCommitment.toLowerCase())) return null
  return {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    type: 'moedinha-disclosure',
    ...base,
    coins,
    coinNonce: r.coinNonce.toLowerCase(),
    guess,
    guessNonce: r.guessNonce.toLowerCase(),
    coinCommitment: r.coinCommitment.toLowerCase(),
    guessCommitment: r.guessCommitment.toLowerCase(),
  }
}

/**
 * Create a NIP-59 gift wrap carrying a custom game rumor (kind 1081/1082) to
 * each recipient. The sender copy is optional and targeted to senderPubkey.
 */
export function createGamePrivateWraps(input: {
  senderPrivateKey: Uint8Array
  senderPubkey: string
  recipients: string[]
  rumorKind: typeof KINDS.GAME_INVITE_RUMOR | typeof KINDS.GAME_PRIVATE_RUMOR
  content: string
  tags?: string[][]
  createdAt?: number
  includeSenderCopy?: boolean
}): { rumorId: string; wraps: Event[] } {
  const sender = input.senderPubkey.toLowerCase()
  const recipients = [...new Set(input.recipients.map((p) => p.toLowerCase()).filter((p) => HEX64_RE.test(p)))]
  if (!recipients.length) throw new Error('At least one recipient is required')
  if (recipients.includes(sender) && !input.includeSenderCopy) {
    // Self-only wrap is valid (e.g. dealer's own Sueca hand copy)
  }
  const targets = [...recipients]
  if (input.includeSenderCopy && !targets.includes(sender)) targets.push(sender)
  const unsigned: Partial<Event> = {
    kind: input.rumorKind,
    created_at: Math.floor((input.createdAt ?? Date.now()) / 1000),
    tags: [...recipients.map((r) => ['p', r] as string[]), ...(input.tags ?? [])],
    content: input.content,
  }
  const rumor = createRumor(unsigned, input.senderPrivateKey)
  const wraps: Event[] = []
  for (const target of targets) {
    const seal = createSeal(rumor, input.senderPrivateKey, target)
    wraps.push(createWrap(seal, target))
  }
  return { rumorId: rumor.id, wraps }
}

export function unwrapGamePrivateRumor(
  wrap: Event,
  recipientPrivateKey: Uint8Array,
): { kind: number; pubkey: string; content: unknown; wrapId: string } | null {
  try {
    if (!wrap || wrap.kind !== KINDS.GIFT_WRAP) return null
    if (!verifyEvent(wrap)) return null
    const rumor = unwrapEvent(wrap, recipientPrivateKey) as unknown as {
      kind?: unknown
      pubkey?: unknown
      content?: unknown
      tags?: unknown
    }
    if (!rumor || typeof rumor !== 'object') return null
    if (rumor.kind !== KINDS.GAME_INVITE_RUMOR && rumor.kind !== KINDS.GAME_PRIVATE_RUMOR) return null
    if (typeof rumor.pubkey !== 'string' || !HEX64_RE.test(rumor.pubkey.toLowerCase())) return null
    if (typeof rumor.content !== 'string') return null
    let parsed: unknown
    try {
      parsed = JSON.parse(rumor.content)
    } catch {
      return null
    }
    return {
      kind: rumor.kind,
      pubkey: rumor.pubkey.toLowerCase(),
      content: parsed,
      wrapId: wrap.id,
    }
  } catch {
    return null
  }
}

export function deriveGameIdFromSeed(gameType: GameType, seed: string): string {
  return `game-${sha256Hex(`${GAMES_PROTOCOL_ID}|${gameType}|${seed}`).slice(0, 24)}`
}

export function rulesetForLobby(game: Pick<GameLobbyPayload, 'gameType'>): ReturnType<typeof rulesetFor> {
  return rulesetFor(game.gameType)
}

export function parseGameReferenceUri(uri: string): { gameId?: string; lobbyEventId?: string } | null {
  const raw = (uri ?? '').trim()
  if (!raw) return null
  if (raw.startsWith('nostr-pub-games://')) return { gameId: raw.slice('nostr-pub-games://'.length) }
  if (raw.startsWith('nostr:')) {
    try {
      const decoded = nip19.decode(raw.slice('nostr:'.length))
      if (decoded.type === 'nevent') return { lobbyEventId: decoded.data.id }
      if (decoded.type === 'naddr') return { lobbyEventId: undefined, gameId: decoded.data.identifier }
    } catch {
      return null
    }
  }
  return null
}

export function verifyFinalizedEvent(event: Event): boolean {
  try {
    return verifyEvent(event)
  } catch {
    return false
  }
}

export function signGameTemplate(template: EventTemplate, secretKey: Uint8Array): Event {
  return finalizeEvent(template, secretKey) as Event
}

export function hexToPrivateKey(hex: string): Uint8Array {
  if (!HEX64_RE.test(hex)) throw new Error('Invalid secret key')
  return hexToBytes(hex)
}
