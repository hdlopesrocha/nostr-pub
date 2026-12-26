/**
 * Deterministic Nostr game reducer.
 *
 * Every client receives the same signed lobby (kind 30100) and action events
 * (kind 1080), verifies signatures/relationships and folds them into the same
 * game state. The chain is linear: action seq N references the previous
 * accepted event id and previous state hash. Conflicting valid actions for the
 * same next state are resolved deterministically by lowest event id; losers are
 * rejected. Any out-of-order/duplicate/conflicting delivery converges once the
 * same valid event set is available.
 */
import type { Event, EventTemplate } from 'nostr-tools'
import { KINDS, CLIENT_TAG } from './protocol'
import {
  GAMES_PROTOCOL_ID,
  GAMES_PROTOCOL_VERSION,
  GAME_MARKER,
  GAME_ACTION_MARKER,
  buildGameActionTemplate,
  newActionId,
  parseGameActionEvent,
  parseGameLobbyEvent,
  sha256Hex,
  stableStringify,
  type EngineOutcome,
  type GameActionContent,
  type GameLobbyRecord,
  type GameResult,
  type GameStatus,
  type ParsedGameAction,
  type TimeControl,
} from './gamesProtocol'
import {
  applyChessMove,
  chessBoardHash,
  chessDrawOutcome,
  chessResignOutcome,
  createChessGameState,
  replayChessMoves,
  type ChessColor,
  type ChessGameState,
} from './chessEngine'
import {
  applyDamasMove,
  damasBoardHash,
  damasDrawOutcome,
  damasResignOutcome,
  createDamasGameState,
  type DamasColor,
  type DamasGameState,
} from './damasEngine'
import {
  applySuecaDeal,
  applySuecaPlay,
  createSuecaGameState,
  suecaBoardHash,
  suecaResignOutcome,
  type SuecaGameState,
} from './suecaEngine'
import {
  applyCoinAction,
  coinResign,
  coinStatus,
  createCoinGameState,
  type CoinGameState,
} from './coinGameEngine'

export type ParticipantStatus =
  | 'joined'
  | 'ready'
  | 'active'
  | 'qualified'
  | 'eliminated'
  | 'resigned'
  | 'completed'

export interface GameParticipant {
  pubkey: string
  seat: number
  status: ParticipantStatus
  joinedAt: number
}

export interface GameSpectator {
  pubkey: string
  joinedAt: number
  kind: 'spectator' | 'qualified' | 'resigned'
}

export interface BaseGameState {
  protocol: typeof GAMES_PROTOCOL_ID
  version: 1
  gameId: string
  gameType: GameLobbyRecord['gameType']
  title: string
  creator: string
  ruleset: string
  rulesetVersion: number
  visibility: GameLobbyRecord['visibility']
  minPlayers: number
  maxPlayers: number
  spectatorPolicy: GameLobbyRecord['spectatorPolicy']
  timeControl: TimeControl | null
  rematchOf: string | null
  swapSides: boolean
  createdAt: number
  lobbyEventId: string
  status: GameStatus
  participants: GameParticipant[]
  seats: Array<string | null>
  readyPubkeys: string[]
  spectators: GameSpectator[]
  pendingDrawBy: string | null
  lastSeq: number
  lastEventId: string
  lastStateHash: string
  lastActionAt: number
  actionCount: number
  startedAt: number | null
  completedAt: number | null
  result: GameResult | null
  chess?: ChessGameState
  damas?: DamasGameState
  sueca?: SuecaGameState
  coin?: CoinGameState
}

export interface AcceptedGameAction {
  event: Event
  content: GameActionContent
  stateHash: string
  boardHash: string
}

export interface RejectedGameAction {
  eventId: string
  actor: string
  actionType: string
  seq: number
  reason: string
}

export interface ReducedGame {
  lobby: GameLobbyRecord
  state: BaseGameState
  accepted: AcceptedGameAction[]
  rejected: RejectedGameAction[]
  conflicts: number
}

export interface ApplyCoreResult {
  ok: boolean
  state?: BaseGameState
  error?: string
}

function hexHashFor(value: unknown, prefix: string): string {
  return sha256Hex(`${GAMES_PROTOCOL_ID}|${prefix}|${stableStringify(value)}`)
}

export function computeBoardHash(state: BaseGameState): string {
  if (state.chess) return chessBoardHash(state.chess.fen)
  if (state.damas) return damasBoardHash(state.damas.board, state.damas.turn)
  if (state.sueca) return suecaBoardHash(state.sueca)
  if (state.coin) return hexHashFor(state.coin, 'moedinha-board')
  return hexHashFor(
    {
      status: state.status,
      seats: state.seats,
      participants: state.participants.map((p) => `${p.pubkey}:${p.seat}:${p.status}`),
      ready: [...state.readyPubkeys].sort(),
    },
    'prestart',
  )
}

export function computeGameStateHash(state: BaseGameState): string {
  const { lastSeq: _s, lastEventId: _e, lastStateHash: _h, ...rest } = state
  return hexHashFor(rest, 'state')
}

export function createGenesisGameState(lobby: GameLobbyRecord): BaseGameState {
  const creatorSeat = lobby.swapSides && lobby.maxPlayers === 2 ? 1 : 0
  const seats: Array<string | null> = new Array(lobby.maxPlayers).fill(null)
  seats[creatorSeat] = lobby.creator
  const participants: GameParticipant[] = [
    {
      pubkey: lobby.creator,
      seat: creatorSeat,
      status: 'joined',
      joinedAt: lobby.createdAt,
    },
  ]
  const state: BaseGameState = {
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    gameId: lobby.gameId,
    gameType: lobby.gameType,
    title: lobby.title,
    creator: lobby.creator,
    ruleset: lobby.ruleset,
    rulesetVersion: lobby.rulesetVersion,
    visibility: lobby.visibility,
    minPlayers: lobby.minPlayers,
    maxPlayers: lobby.maxPlayers,
    spectatorPolicy: lobby.spectatorPolicy,
    timeControl: lobby.timeControl,
    rematchOf: lobby.rematchOf,
    swapSides: lobby.swapSides,
    createdAt: lobby.createdAt,
    lobbyEventId: lobby.lobbyEventId,
    status: lobby.visibility === 'private' ? 'invitation-pending' : 'waiting',
    participants,
    seats,
    readyPubkeys: [],
    spectators: [],
    pendingDrawBy: null,
    lastSeq: 0,
    lastEventId: lobby.lobbyEventId,
    lastStateHash: '',
    lastActionAt: lobby.createdAt,
    actionCount: 0,
    startedAt: null,
    completedAt: null,
    result: null,
  }
  state.lastStateHash = computeGameStateHash(state)
  return state
}

function sortedParticipants(participants: GameParticipant[]): GameParticipant[] {
  return [...participants].sort((a, b) => a.seat - b.seat || a.pubkey.localeCompare(b.pubkey))
}

function seatPubkeys(state: BaseGameState): string[] {
  return state.seats.map((s) => (s ? s.toLowerCase() : ''))
}

function activeParticipant(state: BaseGameState, actor: string): GameParticipant | null {
  const pk = actor.toLowerCase()
  return (
    state.participants.find(
      (p) => p.pubkey === pk && (p.status === 'active' || p.status === 'ready' || p.status === 'joined'),
    ) ?? null
  )
}

function outcomeToResult(outcome: EngineOutcome, state: BaseGameState): GameResult {
  const winners: string[] = []
  if (outcome.outcome === 'win') {
    if (outcome.winnerTeam) {
      const teamIdx = outcome.winnerTeam === 'team0' ? 0 : 1
      for (const p of state.participants) if (p.seat % 2 === teamIdx) winners.push(p.pubkey)
      // Team seats exist even if a participant already resigned/completed.
      for (const pubkey of state.seats) {
        if (pubkey && winners.length < 2 && !winners.includes(pubkey)) {
          const seat = state.seats.indexOf(pubkey)
          if (seat % 2 === teamIdx) winners.push(pubkey)
        }
      }
    } else if (typeof outcome.winnerSeat === 'number') {
      const pk = state.seats[outcome.winnerSeat]
      if (pk) winners.push(pk)
    }
  }
  return {
    outcome: outcome.outcome,
    winnerPubkeys: [...new Set(winners)],
    winnerTeam: outcome.winnerTeam ?? null,
    reason: outcome.reason,
    ...(outcome.detail ? { detail: outcome.detail } : {}),
  }
}

function markCompletedParticipants(state: BaseGameState, outcome?: EngineOutcome | null): GameParticipant[] {
  return state.participants.map((p) => {
    if (p.status === 'qualified' || p.status === 'resigned' || p.status === 'eliminated') return p
    if (outcome?.outcome === 'win' && outcome.winnerTeam) {
      const teamIdx = outcome.winnerTeam === 'team0' ? 0 : 1
      if (p.seat % 2 !== teamIdx && p.status === 'active') return { ...p, status: 'completed' as const }
    }
    if (p.status === 'active' || p.status === 'ready' || p.status === 'joined') {
      return { ...p, status: 'completed' as const }
    }
    return p
  })
}

function setLobbyReadyState(state: BaseGameState): GameStatus {
  const filled = state.participants.length
  if (filled >= state.maxPlayers) {
    return 'ready'
  }
  if (state.visibility === 'private' && filled <= 1) return 'invitation-pending'
  return 'waiting'
}

function syncCoinParticipants(state: BaseGameState): void {
  const coin = state.coin
  if (!coin) return
  const exitedByPubkey = new Map(coin.exited.map((e) => [e.pubkey, e]))
  const activeSet = new Set(coin.activePubkeys)
  state.participants = state.participants.map((p) => {
    const exited = exitedByPubkey.get(p.pubkey)
    if (exited?.reason === 'resigned') return { ...p, status: 'resigned' as const }
    if (exited?.reason === 'correct') return { ...p, status: 'qualified' as const }
    if (activeSet.has(p.pubkey)) {
      if (coin.winnerPubkey) return { ...p, status: 'completed' as const }
      return { ...p, status: 'active' as const }
    }
    if (coin.winnerPubkey) return { ...p, status: 'completed' as const }
    return p
  })
  for (const e of coin.exited) {
    if (state.spectators.some((s) => s.pubkey === e.pubkey)) continue
    state.spectators.push({
      pubkey: e.pubkey,
      joinedAt: state.lastActionAt,
      kind: e.reason === 'correct' ? 'qualified' : 'resigned',
    })
  }
}

function startGame(state: BaseGameState, lobby: GameLobbyRecord, startedAtMs: number): void {
  const pubkeys = seatPubkeys(state)
  if (pubkeys.some((p) => !p)) throw new Error('All seats must be filled before starting')
  state.startedAt = startedAtMs
  state.status = 'active'
  state.pendingDrawBy = null
  state.participants = state.participants.map((p) => ({ ...p, status: 'active' as const }))
  if (lobby.gameType === 'chess') {
    state.chess = createChessGameState(lobby.timeControl, startedAtMs)
  } else if (lobby.gameType === 'damas') {
    state.damas = createDamasGameState()
  } else if (lobby.gameType === 'sueca') {
    state.sueca = createSuecaGameState()
  } else if (lobby.gameType === 'moedinha') {
    state.coin = createCoinGameState(lobby.gameId, pubkeys, startedAtMs)
    state.status = coinStatus(state.coin)
  }
}

function activeSeatForActor(state: BaseGameState, actor: string): number {
  const pk = actor.toLowerCase()
  const p = state.participants.find((x) => x.pubkey === pk && x.status === 'active')
  if (!p) throw new Error('Actor is not an active player')
  return p.seat
}

function applyBaseAction(
  state: BaseGameState,
  lobby: GameLobbyRecord,
  content: GameActionContent,
): ApplyCoreResult {
  const actor = content.actor
  const payload = content.payload
  const eventMs = content.createdAt
  const actionType = content.actionType
  const next: BaseGameState = {
    ...state,
    participants: state.participants.map((p) => ({ ...p })),
    seats: [...state.seats],
    readyPubkeys: [...state.readyPubkeys],
    spectators: state.spectators.map((s) => ({ ...s })),
  }
  const preStart = ['waiting', 'ready', 'invitation-pending', 'draft'].includes(next.status)

  if (actionType === 'player-join') {
    if (!preStart) throw new Error('Game has already started')
    if (next.participants.some((p) => p.pubkey === actor)) throw new Error('Already a participant')
    if (next.participants.length >= next.maxPlayers) throw new Error('No available seats')
    if (next.visibility === 'private') {
      const inviteId = typeof payload.invitationId === 'string' ? payload.invitationId : ''
      if (!/^[A-Za-z0-9_.:-]{4,128}$/.test(inviteId)) throw new Error('Private game requires an invitation id')
    }
    const seatIndex = next.seats.findIndex((s) => s === null)
    if (seatIndex < 0) throw new Error('No available seats')
    next.seats[seatIndex] = actor
    next.participants = sortedParticipants([
      ...next.participants,
      { pubkey: actor, seat: seatIndex, status: 'joined', joinedAt: eventMs },
    ])
    next.status = setLobbyReadyState(next)
    return { ok: true, state: next }
  }

  if (actionType === 'player-ready') {
    if (!preStart) {
      if (next.status === 'active' || next.status === 'final') return { ok: true, state: next }
      throw new Error('Game cannot be readied')
    }
    const participant = next.participants.find((p) => p.pubkey === actor)
    if (!participant) throw new Error('Joiner must be a participant')
    if (!next.readyPubkeys.includes(actor)) next.readyPubkeys.push(actor)
    next.participants = next.participants.map((p) =>
      p.pubkey === actor ? { ...p, status: 'ready' as const } : p,
    )
    const filled = next.participants.length === next.maxPlayers
    const allReady = filled && next.participants.every((p) => next.readyPubkeys.includes(p.pubkey))
    if (allReady) {
      startGame(next, lobby, eventMs)
    } else {
      next.status = filled ? 'ready' : setLobbyReadyState(next)
    }
    return { ok: true, state: next }
  }

  if (actionType === 'player-unready') {
    if (!preStart) throw new Error('Game has already started')
    if (!next.participants.some((p) => p.pubkey === actor)) throw new Error('Not a participant')
    next.readyPubkeys = next.readyPubkeys.filter((p) => p !== actor)
    next.participants = next.participants.map((p) =>
      p.pubkey === actor ? { ...p, status: 'joined' as const } : p,
    )
    next.status = setLobbyReadyState(next)
    return { ok: true, state: next }
  }

  if (actionType === 'player-leave') {
    if (!preStart) throw new Error('Active players must resign instead of leaving')
    const participant = next.participants.find((p) => p.pubkey === actor)
    if (!participant) throw new Error('Not a participant')
    next.seats[participant.seat] = null
    next.participants = next.participants.filter((p) => p.pubkey !== actor)
    next.readyPubkeys = next.readyPubkeys.filter((p) => p !== actor)
    next.status = setLobbyReadyState(next)
    return { ok: true, state: next }
  }

  if (actionType === 'game-cancel') {
    if (!preStart) throw new Error('Only a game that has not started can be cancelled')
    if (actor !== lobby.creator) throw new Error('Only the creator can cancel before start')
    next.status = 'cancelled'
    next.completedAt = eventMs
    next.result = { outcome: 'cancelled', winnerPubkeys: [], reason: 'cancelled' }
    return { ok: true, state: next }
  }

  if (actionType === 'spectator-join') {
    if (next.spectatorPolicy === 'none') throw new Error('Spectators are not allowed in this game')
    if (next.participants.some((p) => p.pubkey === actor)) throw new Error('Players already participate in the room')
    if (next.spectators.some((s) => s.pubkey === actor)) throw new Error('Already a spectator')
    next.spectators.push({ pubkey: actor, joinedAt: eventMs, kind: 'spectator' })
    return { ok: true, state: next }
  }

  if (actionType === 'draw-offer' || actionType === 'draw-decline' || actionType === 'draw-accept') {
    if (lobby.gameType !== 'chess' && lobby.gameType !== 'damas') throw new Error('Draw offers are only supported in Chess and Damas')
    if (next.status !== 'active') throw new Error('Draw actions require an active game')
    const participant = activeSeatForActor(next, actor)
    if (actionType === 'draw-offer') {
      if (next.pendingDrawBy === actor) throw new Error('Draw already offered')
      next.pendingDrawBy = actor
      void participant
      return { ok: true, state: next }
    }
    if (!next.pendingDrawBy) throw new Error('No draw offer pending')
    if (next.pendingDrawBy === actor) throw new Error('Cannot respond to your own draw offer')
    const other = next.participants.find((p) => p.pubkey !== next.pendingDrawBy && p.status === 'active')
    if (!other || other.pubkey !== actor) throw new Error('Only the opponent can answer the draw offer')
    if (actionType === 'draw-decline') {
      next.pendingDrawBy = null
      return { ok: true, state: next }
    }
    const outcome = lobby.gameType === 'chess' ? chessDrawOutcome() : damasDrawOutcome()
    next.pendingDrawBy = null
    next.status = 'completed'
    next.completedAt = eventMs
    next.result = outcomeToResult(outcome, next)
    next.participants = markCompletedParticipants(next, outcome)
    return { ok: true, state: next }
  }

  if (actionType === 'player-resign') {
    if (next.status !== 'active' && next.status !== 'final') throw new Error('Cannot resign now')
    const seat = activeSeatForActor(next, actor)
    if (lobby.gameType === 'chess') {
      if (!next.chess) throw new Error('Chess game not initialized')
      const color: ChessColor = seat === 0 ? 'w' : 'b'
      const outcome = chessResignOutcome(color)
      next.participants = next.participants.map((p) =>
        p.pubkey === actor ? { ...p, status: 'resigned' as const } : p,
      )
      next.status = 'completed'
      next.completedAt = eventMs
      next.result = outcomeToResult(outcome, next)
      next.participants = markCompletedParticipants(next, outcome)
      next.pendingDrawBy = null
      return { ok: true, state: next }
    }
    if (lobby.gameType === 'damas') {
      if (!next.damas) throw new Error('Damas game not initialized')
      const color: DamasColor = seat === 0 ? 'w' : 'b'
      const outcome = damasResignOutcome(color)
      next.participants = next.participants.map((p) =>
        p.pubkey === actor ? { ...p, status: 'resigned' as const } : p,
      )
      next.status = 'completed'
      next.completedAt = eventMs
      next.result = outcomeToResult(outcome, next)
      next.participants = markCompletedParticipants(next, outcome)
      next.pendingDrawBy = null
      return { ok: true, state: next }
    }
    if (lobby.gameType === 'sueca') {
      if (!next.sueca) throw new Error('Sueca game not initialized')
      const outcome = suecaResignOutcome(seat)
      next.sueca = { ...next.sueca, phase: 'completed', turnSeat: null }
      next.participants = next.participants.map((p) =>
        p.pubkey === actor ? { ...p, status: 'resigned' as const } : p,
      )
      next.status = 'completed'
      next.completedAt = eventMs
      next.result = outcomeToResult(outcome, next)
      next.participants = markCompletedParticipants(next, outcome)
      return { ok: true, state: next }
    }
    if (lobby.gameType === 'moedinha') {
      if (!next.coin) throw new Error('Coin game not initialized')
      const res = coinResign(next.coin, actor, lobby.gameId, seatPubkeys(next), eventMs)
      next.coin = res.state
      next.status = res.status
      syncCoinParticipants(next)
      if (res.outcome) {
        next.status = 'completed'
        next.completedAt = eventMs
        next.result = outcomeToResult(res.outcome, next)
        next.participants = markCompletedParticipants(next, res.outcome)
        syncCoinParticipants(next)
      }
      return { ok: true, state: next }
    }
    throw new Error('Resignation unsupported for this game')
  }

  if (actionType === 'move') {
    const actorParticipant = next.participants.find((p) => p.pubkey === actor && p.status === 'active')
    if (!actorParticipant) throw new Error('Actor is not an active player')
    if (next.status !== 'active') throw new Error('Game is not active')
    if (lobby.gameType === 'chess') {
      if (!next.chess) throw new Error('Chess game not initialized')
      if (actorParticipant.seat !== 0 && actorParticipant.seat !== 1) throw new Error('Invalid chess seat')
      const color: ChessColor = actorParticipant.seat === 0 ? 'w' : 'b'
      if (typeof payload.moveNumber === 'number' && payload.moveNumber !== next.chess.moves.length + 1) {
        throw new Error('Move number mismatch')
      }
      const res = applyChessMove(
        next.chess,
        payload,
        actor,
        color,
        content.actionId,
        eventMs,
        lobby.timeControl,
      )
      next.chess = res.state
      next.pendingDrawBy = null
      if (res.outcome) {
        next.status = 'completed'
        next.completedAt = eventMs
        next.result = outcomeToResult(res.outcome, next)
        next.participants = markCompletedParticipants(next, res.outcome)
      }
      return { ok: true, state: next }
    }
    if (lobby.gameType === 'damas') {
      if (!next.damas) throw new Error('Damas game not initialized')
      if (actorParticipant.seat !== 0 && actorParticipant.seat !== 1) throw new Error('Invalid Damas seat')
      const color: DamasColor = actorParticipant.seat === 0 ? 'w' : 'b'
      if (typeof payload.moveNumber === 'number' && payload.moveNumber !== next.damas.moveNumber) {
        throw new Error('Move number mismatch')
      }
      const res = applyDamasMove(next.damas, payload, actor, color, content.actionId, eventMs)
      next.damas = res.state
      next.pendingDrawBy = null
      if (res.outcome) {
        next.status = 'completed'
        next.completedAt = eventMs
        next.result = outcomeToResult(res.outcome, next)
        next.participants = markCompletedParticipants(next, res.outcome)
      }
      return { ok: true, state: next }
    }
    throw new Error('Move action only applies to Chess and Damas')
  }

  if (actionType === 'deal') {
    if (lobby.gameType !== 'sueca') throw new Error('Deal action only applies to Sueca')
    const actorParticipant = next.participants.find((p) => p.pubkey === actor && p.status === 'active')
    if (!actorParticipant) throw new Error('Actor is not an active player')
    if (!next.sueca) throw new Error('Sueca game not initialized')
    if (next.status !== 'active') throw new Error('Game is not active')
    const res = applySuecaDeal(next.sueca, payload, actor, seatPubkeys(next))
    next.sueca = res.state
    return { ok: true, state: next }
  }

  if (actionType === 'play') {
    if (lobby.gameType !== 'sueca') throw new Error('Play action only applies to Sueca')
    const actorParticipant = next.participants.find((p) => p.pubkey === actor && p.status === 'active')
    if (!actorParticipant) throw new Error('Actor is not an active player')
    if (!next.sueca) throw new Error('Sueca game not initialized')
    if (next.status !== 'active') throw new Error('Game is not active')
    const res = applySuecaPlay(
      next.sueca,
      payload,
      actor,
      seatPubkeys(next),
      lobby.gameId,
      content.actionId,
      eventMs,
    )
    next.sueca = res.state
    if (res.outcome) {
      next.status = 'completed'
      next.completedAt = eventMs
      next.result = outcomeToResult(res.outcome, next)
      next.participants = markCompletedParticipants(next, res.outcome)
    }
    return { ok: true, state: next }
  }

  if (actionType === 'coin-commit' || actionType === 'coin-guess' || actionType === 'coin-reveal') {
    if (lobby.gameType !== 'moedinha') throw new Error('Coin action only applies to Moedinha')
    const actorParticipant = next.participants.find((p) => p.pubkey === actor && p.status === 'active')
    if (!actorParticipant) throw new Error('Actor is not an active player')
    if (!next.coin) throw new Error('Coin game not initialized')
    if (next.status !== 'active' && next.status !== 'final') throw new Error('Game is not active')
    const res = applyCoinAction(
      next.coin,
      payload,
      actionType,
      actor,
      lobby.gameId,
      seatPubkeys(next),
      eventMs,
    )
    next.coin = res.state
    next.status = res.status
    syncCoinParticipants(next)
    if (res.outcome) {
      next.status = 'completed'
      next.completedAt = eventMs
      next.result = outcomeToResult(res.outcome, next)
      next.participants = markCompletedParticipants(next, res.outcome)
      syncCoinParticipants(next)
    }
    return { ok: true, state: next }
  }

  throw new Error(`Unknown action type: ${actionType}`)
}

/** Apply an action payload to a state without chain bookkeeping (used by reducer and prepare). */
export function applyActionCore(
  lobby: GameLobbyRecord,
  state: BaseGameState,
  content: Pick<GameActionContent, 'actionType' | 'actor' | 'payload' | 'createdAt' | 'actionId' | 'seq' | 'gameId' | 'gameType'>,
): ApplyCoreResult {
  try {
    if (content.gameId !== lobby.gameId || content.gameType !== lobby.gameType) {
      return { ok: false, error: 'Game mismatch' }
    }
    if ((state.status === 'completed' || state.status === 'cancelled') && content.actionType !== 'spectator-join') {
      return { ok: false, error: 'Game is finished' }
    }
    const result = applyBaseAction(state, lobby, content as GameActionContent)
    if (!result.ok || !result.state) return result
    const next = result.state
    next.actionCount = state.actionCount + 1
    next.lastActionAt = content.createdAt
    return { ok: true, state: next }
  } catch (err) {
    return { ok: false, error: (err as Error)?.message ?? 'Invalid action' }
  }
}

export function prepareGameAction(
  lobby: GameLobbyRecord,
  state: BaseGameState,
  actionType: string,
  payload: Record<string, unknown>,
  actor: string,
  opts: { actionId?: string; createdAt?: number } = {},
): {
  content: GameActionContent
  template: EventTemplate
  stateAfter: BaseGameState
  boardHash: string
} {
  const createdAt = opts.createdAt ?? Date.now()
  const actionId = opts.actionId ?? newActionId()
  const base: GameActionContent = {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: GAMES_PROTOCOL_VERSION,
    type: 'game-action',
    gameId: lobby.gameId,
    gameType: lobby.gameType,
    actionType,
    actionId,
    seq: state.lastSeq + 1,
    prevEventId: state.lastEventId,
    prevStateHash: state.lastStateHash,
    actor: actor.toLowerCase(),
    payload: { ...payload },
    stateHash: '0'.repeat(64),
    boardHash: '0'.repeat(64),
    createdAt,
  }
  const core = applyActionCore(lobby, state, base)
  if (!core.ok || !core.state) throw new Error(core.error ?? 'Invalid game action')
  const stateHash = computeGameStateHash(core.state)
  const boardHash = computeBoardHash(core.state)
  const content: GameActionContent = { ...base, stateHash, boardHash }
  const template = buildGameActionTemplate(content, lobby.lobbyEventId)
  return {
    content,
    template,
    stateAfter: {
      ...core.state,
      lastSeq: content.seq,
      lastEventId: 'pending',
      lastStateHash: stateHash,
    },
    boardHash,
  }
}

/**
 * Deterministically reduce a lobby and any set of action events into a state.
 * Relay order never matters: candidates for the next sequence are validated
 * and the lexicographically smallest event id wins conflicts.
 */
export function reduceGame(lobby: GameLobbyRecord, events: Event[]): ReducedGame {
  const genesis = createGenesisGameState(lobby)
  let state = genesis
  const accepted: AcceptedGameAction[] = []
  const rejected: RejectedGameAction[] = []
  const acceptedEventIds = new Set<string>()
  const acceptedActionIds = new Set<string>()
  const parsedBySeq = new Map<number, ParsedGameAction[]>()
  let conflicts = 0

  const rawById = new Map<string, Event>()
  for (const event of events) {
    if (!event || event.kind !== KINDS.GAME_ACTION || rawById.has(event.id)) continue
    rawById.set(event.id, event)
    const parsed = parseGameActionEvent(event)
    if (!parsed) {
      rejected.push({
        eventId: event.id.slice(0, 64),
        actor: event.pubkey?.toLowerCase?.() ?? '',
        actionType: 'invalid',
        seq: 0,
        reason: 'Invalid signature, schema or game action format',
      })
      continue
    }
    if (parsed.content.gameId !== lobby.gameId || parsed.content.gameType !== lobby.gameType) {
      rejected.push({
        eventId: event.id,
        actor: parsed.content.actor,
        actionType: parsed.content.actionType,
        seq: parsed.content.seq,
        reason: 'Action belongs to another game',
      })
      continue
    }
    const list = parsedBySeq.get(parsed.content.seq) ?? []
    list.push(parsed)
    parsedBySeq.set(parsed.content.seq, list)
  }

  let guard = 0
  while (guard++ < 20_000) {
    const nextSeq = state.lastSeq + 1
    const candidates = (parsedBySeq.get(nextSeq) ?? [])
      .filter((c) => !acceptedEventIds.has(c.event.id))
      .filter((c) => c.content.prevEventId === state.lastEventId && c.content.prevStateHash === state.lastStateHash)
      .sort((a, b) => a.event.id.localeCompare(b.event.id))
    if (!candidates.length) break
    let applied = false
    for (const candidate of candidates) {
      if (acceptedActionIds.has(candidate.content.actionId)) {
        rejected.push({
          eventId: candidate.event.id,
          actor: candidate.content.actor,
          actionType: candidate.content.actionType,
          seq: candidate.content.seq,
          reason: 'Duplicate action id',
        })
        continue
      }
      const core = applyActionCore(lobby, state, candidate.content)
      if (!core.ok || !core.state) {
        rejected.push({
          eventId: candidate.event.id,
          actor: candidate.content.actor,
          actionType: candidate.content.actionType,
          seq: candidate.content.seq,
          reason: core.error ?? 'Invalid action',
        })
        continue
      }
      const expectedBoardHash = computeBoardHash(core.state)
      const expectedStateHash = computeGameStateHash(core.state)
      if (candidate.content.boardHash !== expectedBoardHash || candidate.content.stateHash !== expectedStateHash) {
        rejected.push({
          eventId: candidate.event.id,
          actor: candidate.content.actor,
          actionType: candidate.content.actionType,
          seq: candidate.content.seq,
          reason: 'State or board hash mismatch',
        })
        continue
      }
      const nextState: BaseGameState = {
        ...core.state,
        lastSeq: candidate.content.seq,
        lastEventId: candidate.event.id,
        lastStateHash: expectedStateHash,
      }
      state = nextState
      acceptedEventIds.add(candidate.event.id)
      acceptedActionIds.add(candidate.content.actionId)
      accepted.push({
        event: candidate.event,
        content: candidate.content,
        stateHash: expectedStateHash,
        boardHash: expectedBoardHash,
      })
      // Everything else at this sequence is a losing conflict (deterministic lowest event id wins).
      const competing = candidates.filter((c) => c.event.id !== candidate.event.id)
      if (competing.length) {
        conflicts += competing.length
        for (const c of competing) {
          rejected.push({
            eventId: c.event.id,
            actor: c.content.actor,
            actionType: c.content.actionType,
            seq: c.content.seq,
            reason: 'Conflicting action lost deterministic event-id tie-break',
          })
        }
      }
      applied = true
      break
    }
    if (!applied) break
  }
  for (const list of parsedBySeq.values()) {
    for (const c of list) {
      if (acceptedEventIds.has(c.event.id)) continue
      if (rejected.some((r) => r.eventId === c.event.id)) continue
      rejected.push({
        eventId: c.event.id,
        actor: c.content.actor,
        actionType: c.content.actionType,
        seq: c.content.seq,
        reason: c.content.seq <= state.lastSeq ? 'Stale or orphaned action' : 'Missing predecessor action',
      })
    }
  }
  return { lobby, state, accepted, rejected, conflicts }
}

export function parseLobbyFromEvent(event: Event): GameLobbyRecord | null {
  return parseGameLobbyEvent(event)
}

export function makeActionEventTemplateForTests(
  content: GameActionContent,
  lobbyEventId: string,
): EventTemplate {
  return {
    kind: KINDS.GAME_ACTION,
    created_at: Math.floor(content.createdAt / 1000),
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

export { buildGameActionTemplate }
