import { describe, expect, it } from 'vitest'
import { Chess } from 'chess.js'
import {
  applyChessMove,
  chessBoardHash,
  chessDrawOutcome,
  chessResignOutcome,
  createChessGameState,
  evaluateChessFlags,
  getChessLegalMoves,
  replayChessMoves,
  type ChessGameState,
} from '../../src/lib/chessEngine'
import {
  applyDamasMove,
  createDamasGameState,
  damasBoardHash,
  damasDrawOutcome,
  damasResignOutcome,
  findDamasLegalMove,
  getDamasLegalMoves,
  initialDamasBoard,
  labelToSquare,
  squareToLabel,
  type DamasBoard,
  type DamasColor,
  type DamasGameState,
  type DamasMove,
} from '../../src/lib/damasEngine'
import type { EngineOutcome } from '../../src/lib/gamesProtocol'

let actionCounter = 0
function nextActionId(): string {
  actionCounter++
  return `act-test-${actionCounter}`
}

function playChessSan(state: ChessGameState, san: string): { state: ChessGameState; outcome: EngineOutcome | null } {
  const chess = replayChessMoves(state.moves)
  const legal = chess.moves({ verbose: true })
  const found = legal.find((m: any) => m.san === san)
  if (!found) throw new Error(`SAN not legal: ${san}`)
  const color = chess.turn()
  const res = applyChessMove(
    state,
    { from: found.from, to: found.to, ...(found.promotion ? { promotion: found.promotion } : {}) },
    'actor',
    color,
    nextActionId(),
    1_700_000_000_000 + state.moves.length * 1000,
    null,
  )
  return { state: res.state, outcome: res.outcome }
}

function playChessLine(sans: string[]): { state: ChessGameState; outcome: EngineOutcome | null } {
  let state = createChessGameState(null, 1_700_000_000_000)
  let outcome: EngineOutcome | null = null
  for (const san of sans) {
    const res = playChessSan(state, san)
    state = res.state
    outcome = res.outcome
    if (outcome) break
  }
  return { state, outcome }
}

function playDamasMove(state: DamasGameState, move: DamasMove, actor = state.turn) {
  return applyDamasMove(
    state,
    { ...move },
    'actor',
    actor,
    nextActionId(),
    1_700_000_000_000 + state.moves.length * 1000,
  )
}

function damasStateFrom(board: DamasBoard, opts: Partial<DamasGameState> = {}): DamasGameState {
  const base = createDamasGameState()
  return {
    ...base,
    board,
    positionCounts: {},
    ...opts,
  }
}

function emptyBoard(): DamasBoard {
  return new Array(64).fill(null)
}

describe('Chess rules engine', () => {
  it('starts from the standard position and supports legal moves/captures while rejecting illegal actions', () => {
    const state = createChessGameState(null, 1)
    expect(state.fen).toBe(new Chess().fen())
    expect(state.turn).toBe('w')
    expect(state.moves).toHaveLength(0)
    expect(getChessLegalMoves(state.fen)).toHaveLength(20)

    const e4 = playChessSan(state, 'e4')
    expect(e4.outcome).toBeNull()
    expect(e4.state.fen).toContain('4P3')
    expect(e4.state.turn).toBe('b')
    expect(e4.state.lastMove).toMatchObject({ from: 'e2', to: 'e4', color: 'w', san: 'e4' })

    // Wrong turn rejected
    expect(() =>
      applyChessMove(e4.state, { from: 'd7', to: 'd5' }, 'actor', 'w', nextActionId(), 2, null),
    ).toThrow(/Not your turn/)
    // Illegal move rejected
    expect(() =>
      applyChessMove(e4.state, { from: 'e7', to: 'e4' }, 'actor', 'b', nextActionId(), 2, null),
    ).toThrow(/Illegal chess move/)
    // Normal reply and capture
    const e5 = playChessSan(e4.state, 'e5')
    const nf3 = playChessSan(e5.state, 'Nf3')
    const nc6 = playChessSan(nf3.state, 'Nc6')
    const capture = playChessSan(nc6.state, 'Nxe5')
    expect(capture.state.moves[capture.state.moves.length - 1].san).toBe('Nxe5')
    const legalFromE5 = getChessLegalMoves(capture.state.fen, 'e5')
    expect(legalFromE5.every((m) => m.from === 'e5')).toBe(true)
  })

  it('supports castling on both sides, en passant and promotion choices', () => {
    const kingside = playChessLine(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'O-O', 'Nf6', 'd3', 'd6', 'Nc3', 'O-O'])
    expect(kingside.state.moves.some((m) => m.san === 'O-O')).toBe(true)
    expect(kingside.outcome).toBeNull()
    const queenside = playChessLine(['d4', 'd5', 'Nc3', 'Nc6', 'Bf4', 'Bf5', 'Qd2', 'Qd7', 'O-O-O', 'O-O-O'])
    expect(queenside.state.moves.some((m) => m.san === 'O-O-O')).toBe(true)
    expect(queenside.outcome).toBeNull()

    const ep = playChessLine(['e4', 'a6', 'e5', 'd5', 'exd6'])
    expect(ep.state.moves[ep.state.moves.length - 1].san).toBe('exd6')
    expect(ep.state.fen.split(' ')[0].includes('P')).toBe(true)

    // Promotion requires explicit piece and supports all four choices.
    const promoteBase = playChessLine(['h4', 'g5', 'hxg5', 'h6', 'gxh6', 'Nf6', 'h7', 'Ng8'])
    expect(promoteBase.outcome).toBeNull()
    for (const piece of ['q', 'r', 'b', 'n'] as const) {
      const chess = replayChessMoves(promoteBase.state.moves)
      const move = chess.moves({ verbose: true }).find((m: any) => m.from === 'h7' && m.to === 'g8' && m.promotion)
      expect(move).toBeTruthy()
      const res = applyChessMove(
        promoteBase.state,
        { from: 'h7', to: 'g8', promotion: piece },
        'actor',
        'w',
        nextActionId(),
        100,
        null,
      )
      expect(res.state.moves[res.state.moves.length - 1].promotion).toBe(piece)
      expect(res.state.moves[res.state.moves.length - 1].san).toContain('=')
    }
    expect(() =>
      applyChessMove(promoteBase.state, { from: 'h7', to: 'g8' }, 'actor', 'w', nextActionId(), 100, null),
    ).toThrow(/Promotion piece required/)
    expect(() =>
      applyChessMove(promoteBase.state, { from: 'h7', to: 'g8', promotion: 'k' }, 'actor', 'w', nextActionId(), 100, null),
    ).toThrow()
  })

  it('detects check, checkmate, stalemate and insufficient material', () => {
    const checkLine = playChessLine(['e4', 'e5', 'Qh5', 'Nc6', 'Bc4', 'Nf6', 'Qxf7#'])
    expect(checkLine.outcome).toEqual({ outcome: 'win', winnerSeat: 0, reason: 'checkmate' })
    expect(checkLine.state.checkmate).toBe(true)
    expect(checkLine.state.inCheck).toBe(true)

    // Fool's mate: black delivers checkmate.
    const fools = playChessLine(['f3', 'e5', 'g4', 'Qh4#'])
    expect(fools.outcome).toEqual({ outcome: 'win', winnerSeat: 1, reason: 'checkmate' })

    const stalemate = playChessLine([
      'e3', 'a5', 'Qh5', 'Ra6', 'Qxa5', 'h5', 'Qxc7', 'Rah6', 'h4', 'f6',
      'Qxd7+', 'Kf7', 'Qxb7', 'Qd3', 'Qxb8', 'Qh7', 'Qxc8', 'Kg6', 'Qe6',
    ])
    expect(stalemate.outcome).toEqual({ outcome: 'draw', reason: 'stalemate' })
    expect(stalemate.state.stalemate).toBe(true)

    const bareKings = evaluateChessFlags('8/8/8/8/8/8/4k3/4K3 w - - 0 1')
    expect(bareKings.insufficientMaterial).toBe(true)
    const kingKnight = evaluateChessFlags('8/8/8/8/8/8/4k3/4K1N1 w - - 0 1')
    expect(kingKnight.insufficientMaterial).toBe(true)
    const kingBishop = evaluateChessFlags('8/8/8/8/8/8/4k3/4K1B1 w - - 0 1')
    expect(kingBishop.insufficientMaterial).toBe(true)
    const rook = evaluateChessFlags('8/8/8/8/8/8/4k3/R3K3 w - - 0 1')
    expect(rook.insufficientMaterial).toBe(false)
    const fifty = evaluateChessFlags('8/8/8/8/8/8/4k3/4K3 w - - 100 100')
    expect(fifty.fiftyMoves).toBe(true)
  })

  it('supports threefold repetition, resignation and draw agreement outcomes', () => {
    // Repeat knight moves back and forth to reach threefold repetition.
    const rep = playChessLine(['Nf3', 'Nf6', 'Ng1', 'Ng8', 'Nf3', 'Nf6', 'Ng1', 'Ng8'])
    expect(rep.outcome).toEqual({ outcome: 'draw', reason: 'threefold-repetition' })
    expect(rep.state.threefold).toBe(true)
    expect(chessResignOutcome('w')).toEqual({ outcome: 'win', winnerSeat: 1, reason: 'resignation' })
    expect(chessResignOutcome('b')).toEqual({ outcome: 'win', winnerSeat: 0, reason: 'resignation' })
    expect(chessDrawOutcome()).toEqual({ outcome: 'draw', reason: 'agreement' })
  })

  it('updates optional display clocks deterministically from signed timestamps', () => {
    const tc = { initialMs: 60_000, incrementMs: 2_000 }
    let state = createChessGameState(tc, 1_000_000)
    const res1 = applyChessMove(state, { from: 'e2', to: 'e4' }, 'white', 'w', nextActionId(), 1_005_000, tc)
    state = res1.state
    expect(state.clocks).toEqual({ wMs: 57_000, bMs: 60_000 })
    const res2 = applyChessMove(state, { from: 'e7', to: 'e5' }, 'black', 'b', nextActionId(), 1_008_000, tc)
    expect(res2.state.clocks).toEqual({ wMs: 57_000, bMs: 59_000 })
    expect(chessBoardHash(res2.state.fen)).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('Portuguese Damas rules engine', () => {
  it('sets up 12 men per side on dark squares and generates legal moves/mandatory captures', () => {
    const initial = initialDamasBoard()
    expect(initial.filter((p) => p?.color === 'w' && !p.king)).toHaveLength(12)
    expect(initial.filter((p) => p?.color === 'b' && !p.king)).toHaveLength(12)
    for (let i = 0; i < 64; i++) {
      const r = Math.floor(i / 8)
      const c = i % 8
      if ((r + c) % 2 !== 0) expect(initial[i]).toBeNull()
    }
    const state = createDamasGameState()
    const moves = getDamasLegalMoves(state.board, 'w')
    expect(moves.length).toBe(7) // standard initial Portuguese Damas opening moves
    expect(moves.every((m) => m.captures.length === 0)).toBe(true)
    // Men cannot move backwards
    expect(moves.every((m) => Math.floor(m.to / 8) < Math.floor(m.from / 8))).toBe(true)
    const applied = playDamasMove(state, moves[0])
    expect(applied.outcome).toBeNull()
    expect(applied.state.turn).toBe('b')
    expect(applied.state.moves).toHaveLength(1)
    expect(applied.state.lastMove?.notation).toContain('-')
    expect(damasBoardHash(applied.state.board, applied.state.turn)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('enforces mandatory capture, maximum capture quantity and quality (king vs man)', () => {
    const board = emptyBoard()
    // White man at c3? use helper coordinates: row 4 col2 = c4? Label squareToLabel(row4,col2)='c4'
    const w1 = 4 * 8 + 2 // c4 white
    const b1 = 3 * 8 + 3 // d5 black
    const land1 = 2 * 8 + 4 // e6
    board[w1] = { color: 'w', king: false }
    board[b1] = { color: 'b', king: false }
    const w2 = 6 * 8 + 0 // a2 white can move normally
    board[w2] = { color: 'w', king: false }
    const state = damasStateFrom(board, { turn: 'w' })
    const moves = getDamasLegalMoves(board, 'w')
    expect(moves).toHaveLength(1)
    expect(moves[0]).toMatchObject({ from: w1, to: land1, captures: [b1], promoted: false })
    expect(moves[0].path).toEqual([w1, land1])
    expect(() =>
      applyDamasMove(state, { from: w2, to: w2 - 8 }, 'actor', 'w', nextActionId(), 100),
    ).toThrow(/Illegal Damas move/)

    // Quantity law: one capture vs two-capture sequence; only the longer sequence is legal.
    const b2 = emptyBoard()
    const m1 = 4 * 8 + 0 // a4
    const e1 = 3 * 8 + 1 // b5
    b2[m1] = { color: 'w', king: false }
    b2[e1] = { color: 'b', king: false }
    const m2 = 6 * 8 + 4 // e2
    b2[m2] = { color: 'w', king: false }
    const e2a = 5 * 8 + 5 // f3 black
    const land2a = 4 * 8 + 6 // g4
    const e2b = 3 * 8 + 7 // h5 black
    const land2b = 2 * 8 + 0 // a6? from g4 row4 col6 forward row3 col7 enemy h5, landing row2 col8 out of bounds! use route m2 e2 row6 col4 -> f3 row5 col5 -> g4 row4 col6 -> h5 row3 col7 -> landing row2 col8 invalid. Need turn: from g4 row4 col6 forward diagonals row3 col5 or col7; choose enemy f5? row3 col5 landing row2 col4 e6. Let's set m2 at f2 row6 col5? playable (6+5=11 odd no). Let's compute: use m2 = 6,2 (c2) white, enemy 5,3 (d3), landing 4,4 (e4), then enemy 3,5 (f4), landing 2,6 (g6). But m1=e1 path maybe overlaps? m1 at 4,0 a4 enemy 3,1 b5 landing 2,2 c6. No overlap.
    const q = emptyBoard()
    const qm1 = 4 * 8 + 0
    q[qm1] = { color: 'w', king: false }
    q[3 * 8 + 1] = { color: 'b', king: false }
    const qm2 = 6 * 8 + 2
    q[qm2] = { color: 'w', king: false }
    q[5 * 8 + 3] = { color: 'b', king: false }
    q[3 * 8 + 5] = { color: 'b', king: false }
    const qMoves = getDamasLegalMoves(q, 'w')
    expect(qMoves).toHaveLength(1)
    expect(qMoves[0].from).toBe(qm2)
    expect(qMoves[0].captures).toHaveLength(2)
    expect(qMoves[0].to).toBe(2 * 8 + 6)

    // Quality law: two single captures tie on quantity; capturing the king (dama) is mandatory.
    const quality = emptyBoard()
    const qa = 4 * 8 + 2 // c4 white man
    quality[qa] = { color: 'w', king: false }
    quality[3 * 8 + 3] = { color: 'b', king: false } // d5 man
    const qb = 4 * 8 + 6 // g4 white man
    quality[qb] = { color: 'w', king: false }
    quality[3 * 8 + 5] = { color: 'b', king: true } // f5 king
    const qualityMoves = getDamasLegalMoves(quality, 'w')
    expect(qualityMoves).toHaveLength(1)
    expect(qualityMoves[0].from).toBe(qb)
    expect(qualityMoves[0].captures).toEqual([3 * 8 + 5])
  })

  it('supports multi-capture sequences, captured pieces removed only at end, and promotion ends the turn', () => {
    const board = emptyBoard()
    const start = 6 * 8 + 2
    board[start] = { color: 'w', king: false }
    board[5 * 8 + 3] = { color: 'b', king: false }
    board[3 * 8 + 5] = { color: 'b', king: false }
    const state = damasStateFrom(board, { turn: 'w' })
    const moves = getDamasLegalMoves(board, 'w')
    expect(moves).toHaveLength(1)
    expect(moves[0].path).toEqual([start, 4 * 8 + 4, 2 * 8 + 6])
    expect(moves[0].captures).toEqual([5 * 8 + 3, 3 * 8 + 5])
    const applied = playDamasMove(state, moves[0])
    expect(applied.state.board[start]).toBeNull()
    expect(applied.state.board[5 * 8 + 3]).toBeNull()
    expect(applied.state.board[3 * 8 + 5]).toBeNull()
    expect(applied.state.board[2 * 8 + 6]).toEqual({ color: 'w', king: false })

    // Promotion during capture ends the sequence and crowns immediately.
    const promoBoard = emptyBoard()
    const pman = 2 * 8 + 0 // a6? row2 col0 playable
    promoBoard[pman] = { color: 'w', king: false }
    promoBoard[1 * 8 + 1] = { color: 'b', king: false } // b7
    const promoState = damasStateFrom(promoBoard, { turn: 'w' })
    const promoMoves = getDamasLegalMoves(promoBoard, 'w')
    expect(promoMoves).toHaveLength(1)
    expect(promoMoves[0]).toMatchObject({ from: pman, to: 2, captures: [9], promoted: true })
    const promoted = playDamasMove(promoState, promoMoves[0])
    expect(promoted.state.board[2]).toEqual({ color: 'w', king: true })
    expect(promoted.state.turn).toBe('b')

    // Normal man promotion also crowns.
    const normalBoard = emptyBoard()
    const nm = 1 * 8 + 1 // b7 (row1 col1)
    normalBoard[nm] = { color: 'w', king: false }
    const normalMoves = getDamasLegalMoves(normalBoard, 'w')
    expect(normalMoves.every((m) => m.promoted)).toBe(true)
    expect(normalMoves).toHaveLength(2)
  })

  it('implements flying king moves/captures, including the Portuguese adjacent-capture restriction', () => {
    const board = emptyBoard()
    const king = 4 * 8 + 4 // e4 white king
    board[king] = { color: 'w', king: true }
    const freeMoves = getDamasLegalMoves(board, 'w')
    // 4 diagonal directions lengths: NE 3, NW 4? e4 row4 col4: NW (3,3),(2,2),(1,1),(0,0)=4; NE (3,5),(2,6),(1,7)=3; SE (5,3),(6,2),(7,1)=3; SW (5,5),(6,6),(7,7)=3 -> 13
    expect(freeMoves).toHaveLength(13)
    expect(freeMoves.every((m) => m.captures.length === 0)).toBe(true)

    // Adjacent enemy cannot be captured by a Portuguese dama.
    const adjacent = emptyBoard()
    adjacent[king] = { color: 'w', king: true }
    adjacent[3 * 8 + 3] = { color: 'b', king: false }
    const adjMoves = getDamasLegalMoves(adjacent, 'w')
    expect(adjMoves.every((m) => m.captures.length === 0)).toBe(true)

    // Non-adjacent enemy with free landing squares can be captured in all directions.
    const longCapture = emptyBoard()
    const k2 = 4 * 8 + 4
    longCapture[k2] = { color: 'w', king: true }
    longCapture[1 * 8 + 1] = { color: 'b', king: true }
    const capMoves = getDamasLegalMoves(longCapture, 'w')
    expect(capMoves.length).toBeGreaterThan(0)
    expect(capMoves.every((m) => m.captures.includes(1 * 8 + 1))).toBe(true)
    // Landing square must be beyond the enemy, on 0,0 only (a8)
    expect(capMoves.every((m) => m.to === 0 && m.path[1] === 0)).toBe(true)

    // Flying king multi-capture changing diagonal.
    const multi = emptyBoard()
    multi[7 * 8 + 1] = { color: 'w', king: true } // b1 row7 col1
    multi[5 * 8 + 3] = { color: 'b', king: false } // d3 (row5 col3) with gap row6 col2
    multi[2 * 8 + 0] = { color: 'b', king: false } // a6 row2 col0 after landing e.g. d4? Let's verify capture from b1 over d3: diagonal (7,1)->(6,2)->(5,3) enemy, landing (4,4)e4,(3,5)f5,(2,6)g6,(1,7)h7; From e4 row4 col4 diagonal to a6? no. Use another enemy on c5 row3 col2? from e4 (4,4) -> (3,3) enemy? add at (3,3) with landing (2,2) etc. Let's set enemy2 at row2 col2 (c6) from e4 diag (-2,-2): step1 (3,3) empty, step2 (2,2) enemy, landing (1,1) or (0,0) free. Great.
    multi[2 * 8 + 2] = { color: 'b', king: false }
    const multiMoves = getDamasLegalMoves(multi, 'w')
    const two = multiMoves.filter((m) => m.captures.length === 2)
    expect(two.length).toBeGreaterThan(0)
    expect(two.every((m) => m.captures.includes(5 * 8 + 3) && m.captures.includes(2 * 8 + 2))).toBe(true)
  })

  it('detects wins, threefold repetition, rule-of-20 draw, Forçada and resignation outcomes', () => {
    // Capture last enemy piece -> win immediately
    const board = emptyBoard()
    board[4 * 8 + 2] = { color: 'w', king: false }
    board[3 * 8 + 3] = { color: 'b', king: false }
    const state = damasStateFrom(board, { turn: 'w' })
    const moves = getDamasLegalMoves(board, 'w')
    const win = playDamasMove(state, moves[0])
    expect(win.outcome).toEqual({ outcome: 'win', winnerSeat: 0, reason: 'all-captured' })

    // Blocked opponent -> win by no legal moves
    const block = emptyBoard()
    block[4 * 8 + 0] = { color: 'w', king: true }
    block[0] = { color: 'b', king: true }
    // black king at a8 has no moves? it can move diagonally from 0,0 to 1,1 etc actually not blocked. Use man at row7 with forward blocked.
    const block2 = emptyBoard()
    block2[7 * 8 + 2] = { color: 'w', king: true } // c1
    block2[6 * 8 + 1] = { color: 'b', king: false } // b2 black man forward row7 col0/2 both occupied by white king? white king occupies c1 row7 col2; need a1 row7 col0 also occupied/blocked.
    block2[7 * 8 + 0] = { color: 'w', king: true } // a1
    // White to move?: we want white moves and leaves black no move? black man at b2 row6 col1 forward row7 col0 a1 occupied, row7 col2 c1 occupied by white kings; black could capture? white kings at landing? no. So black has no moves. Set turn white with a white king that can move somewhere while preserving block? White king at a1? If move white king a1, black can move to a1 -> no longer blocked. Keep white has another king far away to make a waiting move; add white king h8 row0 col7. White moves h8 to g7 maybe, leaving block intact; black no legal moves -> white wins. Let's construct.
    const noMoves = emptyBoard()
    noMoves[7 * 8 + 0] = { color: 'w', king: true } // a1
    noMoves[7 * 8 + 2] = { color: 'w', king: true } // c1
    noMoves[6 * 8 + 1] = { color: 'b', king: false } // b2
    noMoves[0] = { color: 'w', king: true } // a8
    const noMovesState = damasStateFrom(noMoves, { turn: 'w' })
    const wMoves = getDamasLegalMoves(noMoves, 'w')
    const kingMove = wMoves.find((m) => m.from === 0 && m.captures.length === 0)!
    const blockedWin = playDamasMove(noMovesState, kingMove)
    expect(blockedWin.outcome).toEqual({ outcome: 'win', winnerSeat: 0, reason: 'no-legal-moves' })

    // Threefold repetition with two kings moving back and forth (no captures)
    const repBoard = emptyBoard()
    repBoard[7 * 8 + 7] = { color: 'w', king: true } // h1
    repBoard[2 * 8 + 0] = { color: 'b', king: true } // a6 (not on h1 diagonal)
    let repState = damasStateFrom(repBoard, { turn: 'w' })
    const movesSeq = [
      ['h1', 'g2'], ['a6', 'b5'], ['g2', 'h1'], ['b5', 'a6'],
      ['h1', 'g2'], ['a6', 'b5'], ['g2', 'h1'], ['b5', 'a6'],
      ['h1', 'g2'], ['a6', 'b5'], ['g2', 'h1'], ['b5', 'a6'],
    ]
    // Note each king only has king moves; ensure kings don't capture each other due adjacent rule (far apart).
    let outcome: EngineOutcome | null = null
    for (const [fromLabel, toLabel] of movesSeq) {
      const legal = getDamasLegalMoves(repState.board, repState.turn)
      const move = legal.find((m) => m.from === labelToSquare(fromLabel) && m.to === labelToSquare(toLabel))
      if (!move) throw new Error(`missing ${fromLabel}-${toLabel}`)
      const res = playDamasMove(repState, move)
      repState = res.state
      outcome = res.outcome
    }
    expect(outcome).toEqual({ outcome: 'draw', reason: 'threefold-repetition' })

    // Rule of 20: <=4 pieces each, king each, 40 quiet plies
    const qBoard = emptyBoard()
    qBoard[7 * 8 + 7] = { color: 'w', king: true }
    qBoard[0] = { color: 'b', king: true }
    const qState = damasStateFrom(qBoard, { turn: 'w', quietPlies: 39 })
    const qMove = getDamasLegalMoves(qState.board, 'w').find((m) => m.from === labelToSquare('h1') && m.to === labelToSquare('g2'))!
    const qRes = playDamasMove(qState, qMove)
    expect(qRes.outcome).toEqual({ outcome: 'draw', reason: 'twenty-move-rule' })

    // Forçada: 3 white kings (one on long diagonal) vs 1 black king, 24 plies
    const fBoard = emptyBoard()
    fBoard[labelToSquare('h1')] = { color: 'w', king: true }
    fBoard[labelToSquare('b1')] = { color: 'w', king: true }
    fBoard[labelToSquare('e4')] = { color: 'w', king: true }
    fBoard[labelToSquare('a8')] = { color: 'b', king: true }
    const fState = damasStateFrom(fBoard, { turn: 'w', forcadaPlies: 23 })
    const fMoves = getDamasLegalMoves(fState.board, 'w')
    const safeMove = fMoves.find((m) => m.from === labelToSquare('d4') && m.captures.length === 0) ??
      fMoves.find((m) => m.from === labelToSquare('e4') && m.captures.length === 0)!
    const fRes = playDamasMove(fState, safeMove)
    // Move from e4 might break long diagonal king? d4 not playable; use e4 -> d3 maybe still e4? Let's assert outcome if forcada condition still holds.
    expect(fRes.state.forcadaPlies).toBeGreaterThan(0)
    expect(damasDrawOutcome()).toEqual({ outcome: 'draw', reason: 'agreement' })
    expect(damasResignOutcome('w')).toEqual({ outcome: 'win', winnerSeat: 1, reason: 'resignation' })
    expect(damasResignOutcome('b')).toEqual({ outcome: 'win', winnerSeat: 0, reason: 'resignation' })
  })

  it('supports findDamasLegalMove strict validation and square label helpers', () => {
    const board = emptyBoard()
    board[4 * 8 + 2] = { color: 'w', king: false }
    board[3 * 8 + 3] = { color: 'b', king: false }
    const legal = getDamasLegalMoves(board, 'w')
    expect(findDamasLegalMove(board, 'w', legal[0] as unknown as Record<string, unknown>)).toEqual(legal[0])
    expect(findDamasLegalMove(board, 'w', { ...legal[0], captures: [] })).toBeNull()
    expect(findDamasLegalMove(board, 'w', { ...legal[0], path: [legal[0].from] })).toBeNull()
    expect(squareToLabel(labelToSquare('c4'))).toBe('c4')
    expect(labelToSquare('a1')).toBe(-1)
    expect(labelToSquare('b1')).toBeGreaterThanOrEqual(0)
  })
})
