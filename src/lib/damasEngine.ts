/**
 * Portuguese Damas (Damas Portuguesas / Spanish-Portuguese 8×8 draughts).
 *
 * Selected variant: FPD Portuguese rules — 8×8 dark squares, 12 men each,
 * men move/capture forward only, flying kings (long diagonal moves; capture
 * requires at least one empty square before the enemy and at least one free
 * landing square beyond), captured pieces removed only after the complete
 * sequence, mandatory maximum capture (quantity), then maximum captured kings
 * (quality), promotion ends the move, no double jump over the same piece.
 * Draws: agreement, threefold repetition, FPD rule of 20 (<=4 pieces each
 * with a king on both sides, 20 moves each without man move/capture), and
 * Forçada (3 kings incl. one on the long diagonal vs 1 king, 12 moves by the
 * stronger side without capture).
 *
 * Pure deterministic rules engine independent of Vue/Nostr.
 */
import { sha256Hex, type EngineOutcome } from './gamesProtocol'

export type DamasColor = 'w' | 'b'

export interface DamasPiece {
  color: DamasColor
  king: boolean
}

export type DamasBoard = Array<DamasPiece | null>

export interface DamasMove {
  from: number
  to: number
  path: number[]
  captures: number[]
  promoted: boolean
}

export interface DamasMoveRecord extends DamasMove {
  actionId: string
  actor: string
  color: DamasColor
  moveNumber: number
  notation: string
  createdAt: number
}

export interface DamasGameState {
  board: DamasBoard
  turn: DamasColor
  moveNumber: number
  moves: DamasMoveRecord[]
  lastMove: DamasMoveRecord | null
  quietPlies: number
  forcadaPlies: number
  positionCounts: Record<string, number>
}

const FORWARD_ROW: Record<DamasColor, number> = { w: -1, b: 1 }
const PROMOTION_ROW: Record<DamasColor, number> = { w: 0, b: 7 }
const DIAGONALS: Array<[number, number]> = [
  [-1, -1],
  [-1, 1],
  [1, -1],
  [1, 1],
]

export function isPlayableSquare(index: number): boolean {
  if (!Number.isInteger(index) || index < 0 || index > 63) return false
  const r = Math.floor(index / 8)
  const c = index % 8
  return (r + c) % 2 === 0
}

export function squareToLabel(index: number): string {
  const r = Math.floor(index / 8)
  const c = index % 8
  return `${String.fromCharCode(97 + c)}${8 - r}`
}

export function labelToSquare(label: string): number {
  const m = /^([a-h])([1-8])$/i.exec(String(label ?? '').trim())
  if (!m) return -1
  const c = m[1].toLowerCase().charCodeAt(0) - 97
  const r = 8 - Number(m[2])
  const idx = r * 8 + c
  return isPlayableSquare(idx) ? idx : -1
}

export function initialDamasBoard(): DamasBoard {
  const board: DamasBoard = new Array(64).fill(null)
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const idx = r * 8 + c
      if (!isPlayableSquare(idx)) continue
      if (r <= 2) board[idx] = { color: 'b', king: false }
      else if (r >= 5) board[idx] = { color: 'w', king: false }
    }
  }
  return board
}

export function cloneDamasBoard(board: DamasBoard): DamasBoard {
  return board.map((p) => (p ? { color: p.color, king: p.king } : null))
}

function boardPositionKey(board: DamasBoard, turn: DamasColor): string {
  const cells = board
    .map((p) => (p ? `${p.color}${p.king ? 'K' : 'M'}` : '.'))
    .join('')
  return `${cells}|${turn}`
}

export function damasBoardHash(board: DamasBoard, turn: DamasColor): string {
  return sha256Hex(`nostr-pub-games/1|damas|${boardPositionKey(board, turn)}`)
}

export function createDamasGameState(): DamasGameState {
  const board = initialDamasBoard()
  const key = boardPositionKey(board, 'w')
  return {
    board,
    turn: 'w',
    moveNumber: 1,
    moves: [],
    lastMove: null,
    quietPlies: 0,
    forcadaPlies: 0,
    positionCounts: { [key]: 1 },
  }
}

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < 8 && c >= 0 && c < 8
}

function moveKey(m: DamasMove): string {
  return `${m.from}>${m.to}|${m.path.join('-')}|${[...m.captures].sort((a, b) => a - b).join(',')}`
}

interface CaptureDraft {
  start: number
  pos: number
  path: number[]
  captures: number[]
}

function completeManCaptures(
  board: DamasBoard,
  color: DamasColor,
  draft: CaptureDraft,
  captured: Set<number>,
): DamasMove[] {
  const r = Math.floor(draft.pos / 8)
  const c = draft.pos % 8
  const dr = FORWARD_ROW[color]
  const options: Array<{ enemy: number; landing: number; dc: number }> = []
  for (const dc of [-1, 1]) {
    const er = r + dr
    const ec = c + dc
    if (!inBounds(er, ec)) continue
    const enemyIdx = er * 8 + ec
    if (!isPlayableSquare(enemyIdx)) continue
    const enemy = board[enemyIdx]
    if (!enemy || enemy.color === color) continue
    if (captured.has(enemyIdx)) continue
    const lr = r + dr * 2
    const lc = c + dc * 2
    if (!inBounds(lr, lc)) continue
    const landing = lr * 8 + lc
    if (!isPlayableSquare(landing) || board[landing]) continue
    options.push({ enemy: enemyIdx, landing, dc })
  }
  if (!options.length) {
    return [
      {
        from: draft.start,
        to: draft.pos,
        path: [...draft.path],
        captures: [...draft.captures],
        promoted: r === PROMOTION_ROW[color],
      },
    ]
  }
  const results: DamasMove[] = []
  for (const opt of options) {
    const lr = Math.floor(opt.landing / 8)
    // Reaching the promotion row ends the turn immediately (no continued capture).
    if (lr === PROMOTION_ROW[color]) {
      results.push({
        from: draft.start,
        to: opt.landing,
        path: [...draft.path, opt.landing],
        captures: [...draft.captures, opt.enemy],
        promoted: true,
      })
      continue
    }
    const nextCaptured = new Set(captured)
    nextCaptured.add(opt.enemy)
    const extended = completeManCaptures(
      board,
      color,
      {
        start: draft.start,
        pos: opt.landing,
        path: [...draft.path, opt.landing],
        captures: [...draft.captures, opt.enemy],
      },
      nextCaptured,
    )
    results.push(...extended)
  }
  return results
}

function completeKingCaptures(
  board: DamasBoard,
  color: DamasColor,
  draft: CaptureDraft,
  captured: Set<number>,
): DamasMove[] {
  const r = Math.floor(draft.pos / 8)
  const c = draft.pos % 8
  const branches: Array<{ enemy: number; landingOptions: number[] }> = []
  for (const [dr, dc] of DIAGONALS) {
    let step = 1
    let enemyIdx = -1
    let enemyStep = 0
    while (true) {
      const nr = r + dr * step
      const nc = c + dc * step
      if (!inBounds(nr, nc)) break
      const idx = nr * 8 + nc
      if (board[idx]) {
        enemyIdx = idx
        enemyStep = step
        break
      }
      step++
    }
    if (enemyIdx < 0) continue
    const enemy = board[enemyIdx]
    if (!enemy || enemy.color === color) continue
    // FPD: an adjacent enemy piece cannot be captured by a king.
    if (enemyStep < 2) continue
    if (captured.has(enemyIdx)) continue
    const landingOptions: number[] = []
    for (let landStep = enemyStep + 1; ; landStep++) {
      const lr = r + dr * landStep
      const lc = c + dc * landStep
      if (!inBounds(lr, lc)) break
      const idx = lr * 8 + lc
      if (board[idx]) break
      landingOptions.push(idx)
    }
    if (landingOptions.length) branches.push({ enemy: enemyIdx, landingOptions })
  }
  if (!branches.length) {
    return [
      {
        from: draft.start,
        to: draft.pos,
        path: [...draft.path],
        captures: [...draft.captures],
        promoted: false,
      },
    ]
  }
  const results: DamasMove[] = []
  for (const branch of branches) {
    for (const landing of branch.landingOptions) {
      const nextCaptured = new Set(captured)
      nextCaptured.add(branch.enemy)
      const extended = completeKingCaptures(
        board,
        color,
        {
          start: draft.start,
          pos: landing,
          path: [...draft.path, landing],
          captures: [...draft.captures, branch.enemy],
        },
        nextCaptured,
      )
      results.push(...extended)
    }
  }
  return results
}

function dedupeMoves(moves: DamasMove[]): DamasMove[] {
  const seen = new Set<string>()
  const out: DamasMove[] = []
  for (const m of moves) {
    const k = moveKey(m)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(m)
  }
  return out
}

export function getDamasLegalMoves(board: DamasBoard, color: DamasColor): DamasMove[] {
  const captures: DamasMove[] = []
  const normal: DamasMove[] = []
  for (let idx = 0; idx < 64; idx++) {
    const piece = board[idx]
    if (!piece || piece.color !== color) continue
    const r = Math.floor(idx / 8)
    const c = idx % 8
    if (piece.king) {
      // Flying king captures (completeKingCaptures returns an empty-capture draft when none exist)
      captures.push(
        ...completeKingCaptures(board, color, { start: idx, pos: idx, path: [idx], captures: [] }, new Set()).filter(
          (m) => m.captures.length > 0,
        ),
      )
      // Flying king non-captures
      for (const [dr, dc] of DIAGONALS) {
        for (let step = 1; ; step++) {
          const nr = r + dr * step
          const nc = c + dc * step
          if (!inBounds(nr, nc)) break
          const to = nr * 8 + nc
          if (board[to]) break
          normal.push({ from: idx, to, path: [idx, to], captures: [], promoted: false })
        }
      }
    } else {
      // Men captures (forward only)
      const forwardCaptures = completeManCaptures(
        board,
        color,
        { start: idx, pos: idx, path: [idx], captures: [] },
        new Set(),
      ).filter((m) => m.captures.length > 0)
      captures.push(...forwardCaptures)
      // Men non-captures (forward one square)
      const dr = FORWARD_ROW[color]
      for (const dc of [-1, 1]) {
        const nr = r + dr
        const nc = c + dc
        if (!inBounds(nr, nc)) continue
        const to = nr * 8 + nc
        if (!isPlayableSquare(to) || board[to]) continue
        normal.push({
          from: idx,
          to,
          path: [idx, to],
          captures: [],
          promoted: nr === PROMOTION_ROW[color],
        })
      }
    }
  }
  if (captures.length) {
    const maxPieces = Math.max(...captures.map((m) => m.captures.length))
    const most = captures.filter((m) => m.captures.length === maxPieces)
    const maxKings = Math.max(
      ...most.map((m) => m.captures.reduce((n, sq) => n + (board[sq]?.king ? 1 : 0), 0)),
    )
    return dedupeMoves(
      most.filter(
        (m) => m.captures.reduce((n, sq) => n + (board[sq]?.king ? 1 : 0), 0) === maxKings,
      ),
    ).sort((a, b) => a.from - b.from || a.to - b.to || a.path.join(',').localeCompare(b.path.join(',')))
  }
  return dedupeMoves(normal).sort((a, b) => a.from - b.from || a.to - b.to)
}

function matchesLegalMove(candidate: Record<string, unknown>, legal: DamasMove): boolean {
  if (typeof candidate.from !== 'number' || candidate.from !== legal.from) return false
  if (typeof candidate.to !== 'number' || candidate.to !== legal.to) return false
  if (!Array.isArray(candidate.path) || candidate.path.length !== legal.path.length) return false
  if (!candidate.path.every((v, i) => v === legal.path[i])) return false
  if (!Array.isArray(candidate.captures) || candidate.captures.length !== legal.captures.length) return false
  if (!candidate.captures.every((v, i) => v === legal.captures[i])) return false
  if (candidate.promoted !== undefined && candidate.promoted !== legal.promoted) return false
  return true
}

export function findDamasLegalMove(board: DamasBoard, color: DamasColor, candidate: Record<string, unknown>): DamasMove | null {
  for (const legal of getDamasLegalMoves(board, color)) {
    if (matchesLegalMove(candidate, legal)) return legal
  }
  return null
}

export function damasMoveNotation(board: DamasBoard, move: DamasMove): string {
  const sep = move.captures.length ? 'x' : '-'
  const path = move.path.map((s) => {
    const p = board[s]
    return `${squareToLabel(s)}${p?.king ? 'D' : ''}`
  })
  return `${path.join(sep)}${move.promoted ? '=D' : ''}`
}

function countMaterial(board: DamasBoard) {
  let menW = 0
  let menB = 0
  let kingsW = 0
  let kingsB = 0
  for (const p of board) {
    if (!p) continue
    if (p.color === 'w') {
      if (p.king) kingsW++
      else menW++
    } else if (p.king) kingsB++
    else menB++
  }
  return { menW, menB, kingsW, kingsB }
}

function isForcadaPosition(board: DamasBoard): { active: boolean; dominant: DamasColor | null; onRio: boolean } {
  const mat = countMaterial(board)
  if (mat.menW > 0 || mat.menB > 0) return { active: false, dominant: null, onRio: false }
  if (mat.kingsW === 3 && mat.kingsB === 1) {
    for (let idx = 0; idx < 64; idx++) {
      const p = board[idx]
      if (!p || p.color !== 'w' || !p.king) continue
      const r = Math.floor(idx / 8)
      const c = idx % 8
      if (r === c) return { active: true, dominant: 'w', onRio: true }
    }
    return { active: false, dominant: 'w', onRio: false }
  }
  if (mat.kingsB === 3 && mat.kingsW === 1) {
    for (let idx = 0; idx < 64; idx++) {
      const p = board[idx]
      if (!p || p.color !== 'b' || !p.king) continue
      const r = Math.floor(idx / 8)
      const c = idx % 8
      if (r === c) return { active: true, dominant: 'b', onRio: true }
    }
    return { active: false, dominant: 'b', onRio: false }
  }
  return { active: false, dominant: null, onRio: false }
}

export function applyDamasMove(
  state: DamasGameState,
  payload: Record<string, unknown>,
  actor: string,
  actorColor: DamasColor,
  actionId: string,
  eventCreatedAtMs: number,
): { state: DamasGameState; outcome: EngineOutcome | null; boardHash: string } {
  if (state.turn !== actorColor) throw new Error('Not your turn')
  const legal = findDamasLegalMove(state.board, actorColor, payload)
  if (!legal) throw new Error('Illegal Damas move')
  const sourcePiece = state.board[legal.from]
  if (!sourcePiece) throw new Error('No piece at origin')
  const notation = damasMoveNotation(state.board, legal)
  const nextBoard = cloneDamasBoard(state.board)
  // Captured pieces remain until the complete sequence; remove them now as a batch.
  for (const cap of legal.captures) nextBoard[cap] = null
  const moving: DamasPiece = {
    color: sourcePiece.color,
    king: sourcePiece.king || legal.promoted,
  }
  nextBoard[legal.from] = null
  nextBoard[legal.to] = moving

  const nextTurn: DamasColor = actorColor === 'w' ? 'b' : 'w'
  const movedMan = !sourcePiece.king
  const quietPlies = legal.captures.length > 0 || movedMan ? 0 : state.quietPlies + 1

  const key = boardPositionKey(nextBoard, nextTurn)
  const positionCounts = { ...state.positionCounts, [key]: (state.positionCounts[key] ?? 0) + 1 }
  const forcada = isForcadaPosition(nextBoard)
  const forcadaPlies = forcada.active ? state.forcadaPlies + 1 : 0

  const record: DamasMoveRecord = {
    ...legal,
    actionId,
    actor: actor.toLowerCase(),
    color: actorColor,
    moveNumber: state.moveNumber,
    notation,
    createdAt: eventCreatedAtMs,
  }
  const next: DamasGameState = {
    board: nextBoard,
    turn: nextTurn,
    moveNumber: state.moveNumber + 1,
    moves: [...state.moves, record],
    lastMove: record,
    quietPlies,
    forcadaPlies,
    positionCounts,
  }

  const opponentMoves = getDamasLegalMoves(nextBoard, nextTurn)
  const mat = countMaterial(nextBoard)
  let outcome: EngineOutcome | null = null
  if (opponentMoves.length === 0) {
    const opponentPieces = nextTurn === 'w' ? mat.menW + mat.kingsW : mat.menB + mat.kingsB
    outcome = {
      outcome: 'win',
      winnerSeat: actorColor === 'w' ? 0 : 1,
      reason: opponentPieces === 0 ? 'all-captured' : 'no-legal-moves',
    }
  } else if ((positionCounts[key] ?? 0) >= 3) {
    outcome = { outcome: 'draw', reason: 'threefold-repetition' }
  } else if (
    quietPlies >= 40 &&
    mat.menW + mat.kingsW <= 4 &&
    mat.menB + mat.kingsB <= 4 &&
    mat.kingsW > 0 &&
    mat.kingsB > 0
  ) {
    outcome = { outcome: 'draw', reason: 'twenty-move-rule' }
  } else if (forcada.active && forcadaPlies >= 24) {
    outcome = { outcome: 'draw', reason: 'forcada' }
  }
  return { state: next, outcome, boardHash: damasBoardHash(nextBoard, nextTurn) }
}

export function damasResignOutcome(actorColor: DamasColor): EngineOutcome {
  return { outcome: 'win', winnerSeat: actorColor === 'w' ? 1 : 0, reason: 'resignation' }
}

export function damasDrawOutcome(): EngineOutcome {
  return { outcome: 'draw', reason: 'agreement' }
}

export function damasPieceCounts(board: DamasBoard): { w: number; b: number } {
  let w = 0
  let b = 0
  for (const p of board) {
    if (!p) continue
    if (p.color === 'w') w++
    else b++
  }
  return { w, b }
}
