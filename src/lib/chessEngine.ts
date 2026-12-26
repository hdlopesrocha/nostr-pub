/**
 * Deterministic standard chess rules wrapper around chess.js.
 * Pure functions only — no Vue or Nostr dependencies.
 */
import { Chess, type Square } from 'chess.js'
import { sha256Hex, type EngineOutcome, type TimeControl } from './gamesProtocol'

export type ChessColor = 'w' | 'b'

export interface ChessMoveRecord {
  actionId: string
  actor: string
  color: ChessColor
  from: string
  to: string
  promotion?: 'q' | 'r' | 'b' | 'n'
  san: string
  fen: string
  moveNumber: number
  createdAt: number
}

export interface ChessLastMove {
  from: string
  to: string
  promotion?: 'q' | 'r' | 'b' | 'n'
  san: string
  color: ChessColor
}

export interface ChessGameState {
  fen: string
  turn: ChessColor
  moves: ChessMoveRecord[]
  lastMove: ChessLastMove | null
  inCheck: boolean
  checkmate: boolean
  stalemate: boolean
  threefold: boolean
  fiftyMoves: boolean
  insufficientMaterial: boolean
  clocks: { wMs: number; bMs: number } | null
  moveNumber: number
  startedAt: number
  lastMoveAt: number
}

export interface ChessLegalMove {
  from: string
  to: string
  promotion?: 'q' | 'r' | 'b' | 'n'
  san: string
  flags: string
  piece: string
  captured?: string
}

const PROMOTIONS = new Set(['q', 'r', 'b', 'n'])

function normalizePromotion(value: unknown): 'q' | 'r' | 'b' | 'n' | undefined {
  if (typeof value !== 'string') return undefined
  const p = value.toLowerCase()
  return PROMOTIONS.has(p) ? (p as 'q' | 'r' | 'b' | 'n') : undefined
}

export function createChessGameState(timeControl: TimeControl | null, startedAt: number): ChessGameState {
  return {
    fen: new Chess().fen(),
    turn: 'w',
    moves: [],
    lastMove: null,
    inCheck: false,
    checkmate: false,
    stalemate: false,
    threefold: false,
    fiftyMoves: false,
    insufficientMaterial: false,
    clocks: timeControl ? { wMs: timeControl.initialMs, bMs: timeControl.initialMs } : null,
    moveNumber: 1,
    startedAt,
    lastMoveAt: startedAt,
  }
}

/** Replay a move history into a fresh chess.js instance (also preserves repetition history). */
export function replayChessMoves(moves: Array<{ from: string; to: string; promotion?: string }>): Chess {
  const chess = new Chess()
  for (const move of moves) {
    const promotion = normalizePromotion(move.promotion)
    const applied = chess.move({
      from: move.from as Square,
      to: move.to as Square,
      ...(promotion ? { promotion } : {}),
    })
    if (!applied) throw new Error('Invalid stored chess move history')
  }
  return chess
}

export function getChessLegalMoves(fen: string, from?: string): ChessLegalMove[] {
  const chess = new Chess(fen)
  const verbose = from
    ? chess.moves({ square: from as Square, verbose: true })
    : chess.moves({ verbose: true })
  return verbose.map((m: any) => ({
    from: String(m.from),
    to: String(m.to),
    ...(m.promotion && PROMOTIONS.has(String(m.promotion)) ? { promotion: m.promotion as 'q' | 'r' | 'b' | 'n' } : {}),
    san: String(m.san),
    flags: String(m.flags ?? ''),
    piece: String(m.piece),
    ...(m.captured ? { captured: String(m.captured) } : {}),
  }))
}

export function chessBoardHash(fen: string): string {
  return sha256Hex(`nostr-pub-games/1|chess|${fen}`)
}

export function applyChessMove(
  state: ChessGameState,
  payload: Record<string, unknown>,
  actor: string,
  actorColor: ChessColor,
  actionId: string,
  eventCreatedAtMs: number,
  timeControl: TimeControl | null,
): { state: ChessGameState; outcome: EngineOutcome | null; boardHash: string } {
  if (state.checkmate || state.stalemate || state.threefold || state.fiftyMoves || state.insufficientMaterial) {
    throw new Error('Game is already finished')
  }
  const from = typeof payload.from === 'string' ? payload.from.toLowerCase() : ''
  const to = typeof payload.to === 'string' ? payload.to.toLowerCase() : ''
  if (!/^[a-h][1-8]$/.test(from) || !/^[a-h][1-8]$/.test(to)) throw new Error('Invalid chess square')
  const promotion = normalizePromotion(payload.promotion)
  const chess = replayChessMoves(state.moves)
  if (chess.turn() !== actorColor) throw new Error('Not your turn')
  const needsPromotion = chess
    .moves({ verbose: true })
    .some((m: any) => String(m.from) === from && String(m.to) === to && !!m.promotion)
  if (needsPromotion && !promotion) throw new Error('Promotion piece required (q, r, b or n)')
  let move: any
  try {
    move = chess.move({ from: from as Square, to: to as Square, ...(promotion ? { promotion } : {}) })
  } catch {
    move = null
  }
  if (!move) throw new Error('Illegal chess move')
  if (move.promotion && !promotion) {
    // chess.js defaults promotion to queen; require explicit promotion choice if needed for clarity.
    // The applied move carries the actual chosen piece; server clients validate it.
  }
  const color = actorColor
  const realPromotion = normalizePromotion(move.promotion)
  const fen = chess.fen()
  const turn = chess.turn() as ChessColor
  const checkmate = chess.isCheckmate()
  const stalemate = chess.isStalemate()
  const threefold = chess.isThreefoldRepetition()
  const fiftyMoves = chess.isDrawByFiftyMoves()
  const insufficientMaterial = chess.isInsufficientMaterial()
  const inCheck = chess.inCheck()

  let clocks = state.clocks
  if (clocks && timeControl) {
    const elapsed = Math.max(0, eventCreatedAtMs - state.lastMoveAt)
    const key = color === 'w' ? 'wMs' : 'bMs'
    const remaining = Math.max(0, clocks[key] - elapsed) + timeControl.incrementMs
    clocks = { ...clocks, [key]: remaining }
  }

  const record: ChessMoveRecord = {
    actionId,
    actor: actor.toLowerCase(),
    color,
    from: String(move.from),
    to: String(move.to),
    ...(realPromotion ? { promotion: realPromotion } : {}),
    san: String(move.san),
    fen,
    moveNumber: state.moves.length + 1,
    createdAt: eventCreatedAtMs,
  }
  const next: ChessGameState = {
    ...state,
    fen,
    turn,
    moves: [...state.moves, record],
    lastMove: {
      from: record.from,
      to: record.to,
      ...(record.promotion ? { promotion: record.promotion } : {}),
      san: record.san,
      color,
    },
    inCheck,
    checkmate,
    stalemate,
    threefold,
    fiftyMoves,
    insufficientMaterial,
    clocks,
    moveNumber: Math.floor(state.moves.length / 2) + 1,
    lastMoveAt: eventCreatedAtMs,
  }
  let outcome: EngineOutcome | null = null
  if (checkmate) {
    outcome = { outcome: 'win', winnerSeat: color === 'w' ? 0 : 1, reason: 'checkmate' }
  } else if (stalemate) {
    outcome = { outcome: 'draw', reason: 'stalemate' }
  } else if (insufficientMaterial) {
    outcome = { outcome: 'draw', reason: 'insufficient-material' }
  } else if (threefold) {
    outcome = { outcome: 'draw', reason: 'threefold-repetition' }
  } else if (fiftyMoves) {
    outcome = { outcome: 'draw', reason: 'fifty-move-rule' }
  }
  return { state: next, outcome, boardHash: chessBoardHash(fen) }
}

export function chessResignOutcome(actorColor: ChessColor): EngineOutcome {
  return { outcome: 'win', winnerSeat: actorColor === 'w' ? 1 : 0, reason: 'resignation' }
}

export function chessDrawOutcome(): EngineOutcome {
  return { outcome: 'draw', reason: 'agreement' }
}

export function chessStatusText(state: ChessGameState): string {
  if (state.checkmate) return `Checkmate — ${state.turn === 'w' ? 'Black' : 'White'} wins`
  if (state.stalemate) return 'Draw by stalemate'
  if (state.threefold) return 'Draw by threefold repetition'
  if (state.fiftyMoves) return 'Draw by fifty-move rule'
  if (state.insufficientMaterial) return 'Draw by insufficient material'
  if (state.inCheck) return `${state.turn === 'w' ? 'White' : 'Black'} is in check`
  return `${state.turn === 'w' ? 'White' : 'Black'} to move`
}

export function formatChessPgn(moves: ChessMoveRecord[]): string {
  let out = ''
  moves.forEach((m, idx) => {
    if (m.color === 'w') out += `${Math.floor(idx / 2) + 1}. ${m.san} `
    else out += `${m.san} `
  })
  return out.trim()
}

export function evaluateChessFlags(fen: string): {
  inCheck: boolean
  checkmate: boolean
  stalemate: boolean
  insufficientMaterial: boolean
  fiftyMoves: boolean
} {
  const chess = new Chess(fen)
  return {
    inCheck: chess.inCheck(),
    checkmate: chess.isCheckmate(),
    stalemate: chess.isStalemate(),
    insufficientMaterial: chess.isInsufficientMaterial(),
    fiftyMoves: chess.isDrawByFiftyMoves(),
  }
}
