/**
 * Portuguese Coin Game (Jogo da Moedinha) engine — private commit-reveal
 * ranking game with a first-to-three-wins final duel.
 *
 * Rules implemented here (see gameRules.ts):
 * - 2-6 players; every active player secretly chooses a coin count.
 * - Round 1: coins must be 1, 2 or 3. All subsequent rounds: 0, 1, 2 or 3.
 * - After every active player publishes a public commitment, players submit
 *   private guesses (committed publicly with a salted hash). Guesses must be
 *   unique across active players and within the possible total range.
 * - Once all active players have submitted both commitments, the reveal phase
 *   starts. A single atomic reveal action contains every seed/guess, verifies
 *   all commitments, sums the coins and resolves the round.
 * - A correct guesser immediately receives the next ranking position (1st,
 *   2nd, ...), leaves the active game and remains as a qualified spectator.
 * - If nobody guesses correctly, all active players continue; the starter
 *   rotates deterministically.
 * - When two active players remain (or at game start with two players), a
 *   separate first-to-three-wins final series begins. The series winner is
 *   penultimate overall; the loser is last. Final games with no correct guess
 *   are recorded and replayed without changing the score.
 * - No central timeout: missing submissions pause deterministically until the
 *   player reconnects or signs a resignation.
 */
import {
  GAMES_PROTOCOL_ID,
  sha256Hex,
  type EngineOutcome,
} from './gamesProtocol'

export const COIN_FINAL_TARGET = 3
export const COIN_MIN_PLAYERS = 2
export const COIN_MAX_PLAYERS = 6

export type CoinPhase = 'committing' | 'guessing' | 'revealing' | 'completed'

export interface CoinGuessEntry {
  pubkey: string
  guess: number
}

export interface CoinRevealEntry {
  coins: number
  coinNonce: string
  guess: number
  guessNonce: string
}

export interface CoinRoundHistory {
  roundId: string
  roundNumber: number
  finalRound: number | null
  total: number
  coins: Record<string, number>
  guesses: CoinGuessEntry[]
  correctPubkey: string | null
  /** Normal round: the qualified player. Final series: winner once the series is decided, else null. */
  winnerPubkey: string | null
  createdAt: number
}

export interface CoinFinalState {
  active: boolean
  /** Current individual final game number while active (attempts + 1). */
  round: number
  wins: Record<string, number>
  attempts: number
  target: number
}

export interface CoinExitedEntry {
  pubkey: string
  seat: number
  roundNumber: number
  reason: 'correct' | 'resigned'
}

export interface CoinRankingEntry {
  pubkey: string
  position: number
  reason: 'correct' | 'resigned' | 'final-winner' | 'final-loser' | 'last-remaining'
  roundNumber: number
  finalRound: number | null
  finalScore: string | null
}

export interface CoinGameState {
  phase: CoinPhase
  roundNumber: number
  roundId: string
  starterPubkey: string
  activePubkeys: string[]
  exited: CoinExitedEntry[]
  final: CoinFinalState | null
  round: {
    commitments: Record<string, string>
    guessCommitments: Record<string, string>
  }
  ranking: CoinRankingEntry[]
  history: CoinRoundHistory[]
  lastResolved: CoinRoundHistory | null
  winnerPubkey: string | null
}

export interface CoinApplyResult {
  state: CoinGameState
  outcome: EngineOutcome | null
  status: 'active' | 'final' | 'completed'
}

const HEX64_RE = /^[0-9a-f]{64}$/
const NONCE_RE = /^[0-9a-f]{32,128}$/
const MAX_COINS = 3

export function coinChoiceBoundsForRound(roundNumber: number): { minCoins: number; maxCoins: number } {
  return roundNumber === 1 ? { minCoins: 1, maxCoins: MAX_COINS } : { minCoins: 0, maxCoins: MAX_COINS }
}

export function coinGuessBounds(activeCount: number, roundNumber: number): { minGuess: number; maxGuess: number } {
  const { minCoins, maxCoins } = coinChoiceBoundsForRound(roundNumber)
  return { minGuess: activeCount * minCoins, maxGuess: activeCount * maxCoins }
}

export function coinRoundBounds(state: Pick<CoinGameState, 'roundNumber' | 'activePubkeys'>): {
  minCoins: number
  maxCoins: number
  minGuess: number
  maxGuess: number
} {
  const choice = coinChoiceBoundsForRound(state.roundNumber)
  const guess = coinGuessBounds(state.activePubkeys.length, state.roundNumber)
  return { ...choice, ...guess }
}

export function coinCommitHash(
  gameId: string,
  roundId: string,
  pubkey: string,
  coins: number,
  nonce: string,
): string {
  return sha256Hex(
    `${GAMES_PROTOCOL_ID}|moedinha-commit|${gameId}|${roundId}|${pubkey.toLowerCase()}|${coins}|${nonce}`,
  )
}

export function coinGuessCommitHash(
  gameId: string,
  roundId: string,
  pubkey: string,
  guess: number,
  nonce: string,
): string {
  return sha256Hex(
    `${GAMES_PROTOCOL_ID}|moedinha-guess|${gameId}|${roundId}|${pubkey.toLowerCase()}|${guess}|${nonce}`,
  )
}

export function makeCoinRoundId(
  gameId: string,
  roundNumber: number,
  finalRound: number | null,
): string {
  return `coin-${gameId.slice(-8)}-r${roundNumber}${finalRound ? `-f${finalRound}` : ''}`
}

function sameSeatOrder(pubkeys: string[], seatPubkeys: string[]): string[] {
  const order = new Map(seatPubkeys.map((pk, idx) => [pk.toLowerCase(), idx]))
  return [...pubkeys].sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99))
}

export function nextActiveStarter(
  activePubkeys: string[],
  previousStarter: string,
  seatPubkeys: string[],
): string {
  if (!activePubkeys.length) return ''
  const active = new Set(activePubkeys.map((p) => p.toLowerCase()))
  const seats = seatPubkeys.map((p) => p.toLowerCase())
  const prevSeat = seats.indexOf(previousStarter.toLowerCase())
  if (prevSeat < 0) return sameSeatOrder(activePubkeys, seatPubkeys)[0]
  for (let step = 1; step <= seats.length; step++) {
    const cand = seats[(prevSeat + step) % seats.length]
    if (active.has(cand)) return cand
  }
  return sameSeatOrder(activePubkeys, seatPubkeys)[0]
}

/** Deterministic display order for active players from the rotating starter. Guesses themselves are not turn-gated. */
export function coinGuessOrder(
  state: Pick<CoinGameState, 'activePubkeys' | 'starterPubkey'>,
  seatPubkeys: string[],
): string[] {
  const activeSet = new Set(state.activePubkeys.map((p) => p.toLowerCase()))
  const seats = seatPubkeys.map((p) => p.toLowerCase())
  const startSeat = Math.max(0, seats.indexOf(state.starterPubkey.toLowerCase()))
  const out: string[] = []
  for (let step = 0; step < seats.length; step++) {
    const cand = seats[(startSeat + step) % seats.length]
    if (activeSet.has(cand) && !out.includes(cand)) out.push(cand)
  }
  return out
}

function finalStateFor(activePubkeys: string[], round = 1, attempts = 0): CoinFinalState {
  return {
    active: true,
    round,
    wins: Object.fromEntries(activePubkeys.map((p) => [p, 0])),
    attempts,
    target: COIN_FINAL_TARGET,
  }
}

function newRound(
  gameId: string,
  roundNumber: number,
  activePubkeys: string[],
  starterPubkey: string,
  final: CoinFinalState | null,
): Pick<CoinGameState, 'phase' | 'roundNumber' | 'roundId' | 'starterPubkey' | 'activePubkeys' | 'final' | 'round'> {
  const finalRound = final?.active ? final.round : null
  return {
    phase: 'committing',
    roundNumber,
    roundId: makeCoinRoundId(gameId, roundNumber, finalRound),
    starterPubkey,
    activePubkeys: [...activePubkeys],
    final: final ? { ...final, wins: { ...final.wins }, target: COIN_FINAL_TARGET } : null,
    round: { commitments: {}, guessCommitments: {} },
  }
}

export function createCoinGameState(
  gameId: string,
  seatPubkeys: string[],
  _startedAt?: number,
): CoinGameState {
  const active = [...new Set(seatPubkeys.map((p) => p.toLowerCase()))]
  if (active.length < COIN_MIN_PLAYERS) throw new Error('Coin Game requires at least two players')
  if (active.length > COIN_MAX_PLAYERS) throw new Error('Coin Game supports at most six players')
  const isFinal = active.length === 2
  const final: CoinFinalState | null = isFinal ? finalStateFor(active) : null
  return {
    ...newRound(gameId, 1, active, active[0], final),
    exited: [],
    ranking: [],
    history: [],
    lastResolved: null,
    winnerPubkey: null,
  }
}

export function coinStatus(state: CoinGameState): 'active' | 'final' | 'completed' {
  if (state.phase === 'completed' || state.winnerPubkey) return 'completed'
  if (state.final?.active) return 'final'
  return 'active'
}

function completedRanking(
  state: CoinGameState,
  seatPubkeys: string[],
  opts: {
    finalWinner?: string | null
    finalLoser?: string | null
    lastRemaining?: string | null
    roundNumber: number
    finalRound?: number | null
    finalScore?: string | null
  },
): CoinRankingEntry[] {
  const entries: CoinRankingEntry[] = state.ranking.map((e) => ({ ...e }))
  const included = new Set(entries.map((e) => e.pubkey))
  const exempt = new Set([opts.finalWinner, opts.finalLoser, opts.lastRemaining].filter(Boolean) as string[])

  for (const exit of state.exited) {
    if (exit.reason !== 'resigned') continue
    if (included.has(exit.pubkey) || exempt.has(exit.pubkey)) continue
    entries.push({
      pubkey: exit.pubkey,
      position: entries.length + 1,
      reason: 'resigned',
      roundNumber: exit.roundNumber,
      finalRound: null,
      finalScore: null,
    })
    included.add(exit.pubkey)
  }

  if (opts.finalWinner && opts.finalLoser) {
    const totalSeats = seatPubkeys.length
    // Preserve the invariant: final winner is penultimate (N-1) and loser is last (N).
    const beforeFinal = totalSeats - 2
    for (const e of entries) {
      if (e.position > beforeFinal) {
        // Defensive normalization for malformed legacy state; normally entries already fit 1..N-2.
        e.position = Math.min(e.position, beforeFinal)
      }
    }
    entries.push({
      pubkey: opts.finalWinner,
      position: totalSeats - 1,
      reason: 'final-winner',
      roundNumber: opts.roundNumber,
      finalRound: opts.finalRound ?? null,
      finalScore: opts.finalScore ?? null,
    })
    included.add(opts.finalWinner)
    entries.push({
      pubkey: opts.finalLoser,
      position: totalSeats,
      reason: 'final-loser',
      roundNumber: opts.roundNumber,
      finalRound: opts.finalRound ?? null,
      finalScore: opts.finalScore ?? null,
    })
    included.add(opts.finalLoser)
  } else if (opts.lastRemaining) {
    if (!included.has(opts.lastRemaining)) {
      entries.push({
        pubkey: opts.lastRemaining,
        position: entries.length + 1,
        reason: 'last-remaining',
        roundNumber: opts.roundNumber,
        finalRound: null,
        finalScore: null,
      })
      included.add(opts.lastRemaining)
    }
  }

  return entries.sort((a, b) => a.position - b.position)
}

function parseRevealEntries(
  payload: Record<string, unknown>,
  active: string[],
  state: CoinGameState,
  gameId: string,
): Record<string, CoinRevealEntry> {
  const raw = payload.reveals
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Missing reveal entries')
  const obj = raw as Record<string, unknown>
  const activeSet = new Set(active)
  const keys = Object.keys(obj)
  if (keys.length !== active.length || keys.some((k) => !activeSet.has(k.toLowerCase()))) {
    throw new Error('Reveal entries must match all active players exactly')
  }
  const { minCoins, maxCoins, minGuess, maxGuess } = coinRoundBounds(state)
  const out: Record<string, CoinRevealEntry> = {}
  const seenGuesses = new Set<number>()
  for (const pubkey of active) {
    const entryRaw = obj[pubkey] ?? obj[pubkey.toUpperCase()] ?? obj[pubkey.toLowerCase()]
    if (!entryRaw || typeof entryRaw !== 'object' || Array.isArray(entryRaw)) {
      throw new Error(`Missing reveal for ${pubkey.slice(0, 8)}…`)
    }
    const e = entryRaw as Record<string, unknown>
    const coins = Number(e.coins)
    if (!Number.isInteger(coins) || coins < minCoins || coins > maxCoins) {
      throw new Error(
        state.roundNumber === 1
          ? 'First round coins must be 1, 2 or 3'
          : 'Subsequent round coins must be 0, 1, 2 or 3',
      )
    }
    const coinNonce = typeof e.coinNonce === 'string' ? e.coinNonce.toLowerCase() : ''
    if (!NONCE_RE.test(coinNonce)) throw new Error('Invalid coin reveal nonce')
    const coinCommitment = state.round.commitments[pubkey]
    if (!coinCommitment) throw new Error('Missing public coin commitment')
    if (coinCommitHash(gameId, state.roundId, pubkey, coins, coinNonce) !== coinCommitment) {
      throw new Error('Coin reveal does not match commitment')
    }
    const guess = Number(e.guess)
    if (!Number.isInteger(guess) || guess < minGuess || guess > maxGuess) {
      throw new Error(`Guess must be between ${minGuess} and ${maxGuess}`)
    }
    const guessNonce = typeof e.guessNonce === 'string' ? e.guessNonce.toLowerCase() : ''
    if (!NONCE_RE.test(guessNonce)) throw new Error('Invalid guess reveal nonce')
    const guessCommitment = state.round.guessCommitments[pubkey]
    if (!guessCommitment) throw new Error('Missing public guess commitment')
    if (coinGuessCommitHash(gameId, state.roundId, pubkey, guess, guessNonce) !== guessCommitment) {
      throw new Error('Guess reveal does not match commitment')
    }
    if (seenGuesses.has(guess)) throw new Error('Duplicate guess in reveal is not allowed')
    seenGuesses.add(guess)
    out[pubkey] = { coins, coinNonce, guess, guessNonce }
  }
  return out
}

function applyResignState(
  state: CoinGameState,
  actor: string,
  gameId: string,
  seatPubkeys: string[],
  createdAt: number,
): CoinApplyResult {
  const pk = actor.toLowerCase()
  if (!state.activePubkeys.includes(pk)) throw new Error('Only an active player can resign')
  const exited: CoinExitedEntry[] = [
    ...state.exited,
    {
      pubkey: pk,
      seat: Math.max(0, seatPubkeys.findIndex((p) => p.toLowerCase() === pk)),
      roundNumber: state.roundNumber,
      reason: 'resigned',
    },
  ]
  const active = state.activePubkeys.filter((p) => p !== pk)

  if (state.final?.active) {
    const opponent = active[0]
    if (!opponent) {
      const ranking = completedRanking(state, seatPubkeys, {
        roundNumber: state.roundNumber,
        finalRound: state.final.round,
      })
      const next: CoinGameState = {
        ...state,
        phase: 'completed',
        activePubkeys: [],
        exited,
        ranking,
        winnerPubkey: null,
        final: { ...state.final, active: false },
        lastResolved: null,
      }
      return { state: next, outcome: { outcome: 'draw', reason: 'all-resigned' }, status: 'completed' }
    }
    const wins = { ...state.final.wins }
    const finalScore = `${wins[opponent] ?? 0}–${wins[pk] ?? 0}`
    const ranking = completedRanking(state, seatPubkeys, {
      finalWinner: opponent,
      finalLoser: pk,
      roundNumber: state.roundNumber,
      finalRound: state.final.round,
      finalScore: `${finalScore} · resignation`,
    })
    const next: CoinGameState = {
      ...state,
      phase: 'completed',
      activePubkeys: [opponent],
      exited,
      ranking,
      winnerPubkey: opponent,
      final: { ...state.final, active: false, wins },
      lastResolved: state.lastResolved,
    }
    return {
      state: next,
      outcome: {
        outcome: 'win',
        winnerSeat: seatPubkeys.findIndex((p) => p.toLowerCase() === opponent),
        reason: 'resignation',
        detail: `Final ${finalScore} · resignation`,
      },
      status: 'completed',
    }
  }

  if (active.length === 0) {
    const ranking = completedRanking(state, seatPubkeys, { roundNumber: state.roundNumber })
    const next: CoinGameState = {
      ...state,
      phase: 'completed',
      activePubkeys: [],
      exited,
      ranking,
      winnerPubkey: null,
      final: null,
      lastResolved: state.lastResolved,
    }
    void createdAt
    return { state: next, outcome: { outcome: 'draw', reason: 'all-resigned' }, status: 'completed' }
  }

  if (active.length === 1) {
    const winner = active[0]
    const ranking = completedRanking(state, seatPubkeys, {
      lastRemaining: winner,
      roundNumber: state.roundNumber,
    })
    const next: CoinGameState = {
      ...state,
      phase: 'completed',
      activePubkeys: active,
      exited,
      ranking,
      winnerPubkey: winner,
      final: null,
      lastResolved: state.lastResolved,
    }
    return {
      state: next,
      outcome: {
        outcome: 'win',
        winnerSeat: seatPubkeys.findIndex((p) => p.toLowerCase() === winner),
        reason: 'last-remaining',
      },
      status: 'completed',
    }
  }

  const sortedActive = sameSeatOrder(active, seatPubkeys)
  let final: CoinFinalState | null = state.final
  if (sortedActive.length === 2) {
    final = finalStateFor(sortedActive)
  }
  const starter = nextActiveStarter(sortedActive, state.starterPubkey, seatPubkeys)
  const next: CoinGameState = {
    ...state,
    ...newRound(gameId, state.roundNumber + 1, sortedActive, starter, final),
    exited,
    ranking: state.ranking,
    lastResolved: state.lastResolved,
    winnerPubkey: null,
  }
  return { state: next, outcome: null, status: coinStatus(next) }
}

export function coinResign(
  state: CoinGameState,
  actorPubkey: string,
  gameId: string,
  seatPubkeys: string[],
  createdAt: number,
): CoinApplyResult {
  return applyResignState(state, actorPubkey.toLowerCase(), gameId, seatPubkeys, createdAt)
}

export function applyCoinAction(
  state: CoinGameState,
  payload: Record<string, unknown>,
  actionType: string,
  actorPubkey: string,
  gameId: string,
  seatPubkeys: string[],
  eventCreatedAtMs: number,
): CoinApplyResult {
  if (state.phase === 'completed' || state.winnerPubkey) throw new Error('Game is already completed')
  const actor = actorPubkey.toLowerCase()
  const active = state.activePubkeys
  if (!active.includes(actor)) throw new Error('Only active players can act')
  const nowMs = eventCreatedAtMs
  const payloadRoundId = typeof payload.roundId === 'string' ? payload.roundId : ''

  if (actionType === 'coin-commit') {
    if (state.phase !== 'committing') throw new Error('Not in coin commit phase')
    if (payloadRoundId !== state.roundId) throw new Error('Wrong coin round')
    if (state.round.commitments[actor]) throw new Error('Coin choice already committed this round')
    const commitment = typeof payload.commitment === 'string' ? payload.commitment.toLowerCase() : ''
    if (!HEX64_RE.test(commitment)) throw new Error('Invalid commitment hash')
    const commitments = { ...state.round.commitments, [actor]: commitment }
    const allCommitted = active.every((p) => !!commitments[p])
    const next: CoinGameState = {
      ...state,
      phase: allCommitted ? 'guessing' : 'committing',
      round: { ...state.round, commitments },
    }
    return { state: next, outcome: null, status: coinStatus(next) }
  }

  if (actionType === 'coin-guess') {
    if (state.phase !== 'guessing') throw new Error('Not in coin guessing phase')
    if (payloadRoundId !== state.roundId) throw new Error('Wrong coin round')
    if (state.round.guessCommitments[actor]) throw new Error('Guess already submitted this round')
    const commitment = typeof payload.commitment === 'string' ? payload.commitment.toLowerCase() : ''
    if (!HEX64_RE.test(commitment)) throw new Error('Invalid guess commitment hash')
    const guessCommitments = { ...state.round.guessCommitments, [actor]: commitment }
    const allGuessed = active.every((p) => !!guessCommitments[p])
    const next: CoinGameState = {
      ...state,
      phase: allGuessed ? 'revealing' : 'guessing',
      round: { ...state.round, guessCommitments },
    }
    return { state: next, outcome: null, status: coinStatus(next) }
  }

  if (actionType === 'coin-reveal') {
    if (state.phase !== 'revealing') throw new Error('Not in coin reveal phase')
    if (payloadRoundId !== state.roundId) throw new Error('Wrong coin round')
    const reveals = parseRevealEntries(payload, active, state, gameId)
    const coinCounts: Record<string, number> = {}
    const guesses: CoinGuessEntry[] = []
    let total = 0
    for (const p of active) {
      const r = reveals[p]
      coinCounts[p] = r.coins
      total += r.coins
      guesses.push({ pubkey: p, guess: r.guess })
    }
    const correctEntry = guesses.find((g) => g.guess === total) ?? null
    const correctPubkey = correctEntry?.pubkey ?? null

    if (state.final?.active) {
      const currentFinalRound = state.final.round
      const wins = { ...state.final.wins }
      const attempts = state.final.attempts + 1
      if (correctPubkey) wins[correctPubkey] = (wins[correctPubkey] ?? 0) + 1
      const seriesWinner =
        correctPubkey && (wins[correctPubkey] ?? 0) >= COIN_FINAL_TARGET ? correctPubkey : null
      const historyEntry: CoinRoundHistory = {
        roundId: state.roundId,
        roundNumber: state.roundNumber,
        finalRound: currentFinalRound,
        total,
        coins: coinCounts,
        guesses,
        correctPubkey,
        winnerPubkey: seriesWinner,
        createdAt: nowMs,
      }
      const history = [...state.history, historyEntry]
      if (seriesWinner) {
        const loser = active.find((p) => p !== seriesWinner)!
        const finalScore = `${wins[seriesWinner] ?? 0}–${wins[loser] ?? 0}`
        const ranking = completedRanking(state, seatPubkeys, {
          finalWinner: seriesWinner,
          finalLoser: loser,
          roundNumber: state.roundNumber,
          finalRound: currentFinalRound,
          finalScore,
        })
        const next: CoinGameState = {
          ...state,
          phase: 'completed',
          activePubkeys: active,
          final: { active: false, round: currentFinalRound, wins, attempts, target: COIN_FINAL_TARGET },
          ranking,
          history,
          lastResolved: historyEntry,
          winnerPubkey: seriesWinner,
        }
        return {
          state: next,
          outcome: {
            outcome: 'win',
            winnerSeat: seatPubkeys.findIndex((p) => p.toLowerCase() === seriesWinner),
            reason: 'final',
            detail: `Final ${finalScore}`,
          },
          status: 'completed',
        }
      }
      const nextFinal: CoinFinalState = {
        active: true,
        round: currentFinalRound + 1,
        wins,
        attempts,
        target: COIN_FINAL_TARGET,
      }
      const starter = nextActiveStarter(active, state.starterPubkey, seatPubkeys)
      const next: CoinGameState = {
        ...state,
        ...newRound(gameId, state.roundNumber + 1, active, starter, nextFinal),
        ranking: state.ranking,
        history,
        lastResolved: historyEntry,
        winnerPubkey: null,
      }
      return { state: next, outcome: null, status: 'final' }
    }

    // Normal multiplayer round
    const historyEntry: CoinRoundHistory = {
      roundId: state.roundId,
      roundNumber: state.roundNumber,
      finalRound: null,
      total,
      coins: coinCounts,
      guesses,
      correctPubkey,
      winnerPubkey: correctPubkey,
      createdAt: nowMs,
    }
    const history = [...state.history, historyEntry]
    let exited = state.exited
    let ranking = state.ranking
    let nextActive = active
    if (correctPubkey) {
      exited = [
        ...state.exited,
        {
          pubkey: correctPubkey,
          seat: Math.max(0, seatPubkeys.findIndex((p) => p.toLowerCase() === correctPubkey)),
          roundNumber: state.roundNumber,
          reason: 'correct',
        },
      ]
      nextActive = active.filter((p) => p !== correctPubkey)
      ranking = [
        ...state.ranking,
        {
          pubkey: correctPubkey,
          position: state.ranking.length + 1,
          reason: 'correct',
          roundNumber: state.roundNumber,
          finalRound: null,
          finalScore: null,
        },
      ]
      historyEntry.winnerPubkey = correctPubkey
    }

    if (nextActive.length === 1) {
      const winner = nextActive[0]
      const finalRanking = completedRanking(
        { ...state, exited, ranking },
        seatPubkeys,
        { lastRemaining: winner, roundNumber: state.roundNumber },
      )
      const next: CoinGameState = {
        ...state,
        phase: 'completed',
        activePubkeys: nextActive,
        exited,
        ranking: finalRanking,
        history,
        lastResolved: historyEntry,
        winnerPubkey: winner,
      }
      return {
        state: next,
        outcome: {
          outcome: 'win',
          winnerSeat: seatPubkeys.findIndex((p) => p.toLowerCase() === winner),
          reason: 'last-remaining',
        },
        status: 'completed',
      }
    }

    const sortedActive = sameSeatOrder(nextActive, seatPubkeys)
    const nextFinal = sortedActive.length === 2 ? finalStateFor(sortedActive) : null
    const starter = nextActiveStarter(sortedActive, state.starterPubkey, seatPubkeys)
    const next: CoinGameState = {
      ...state,
      ...newRound(gameId, state.roundNumber + 1, sortedActive, starter, nextFinal),
      exited,
      ranking,
      history,
      lastResolved: historyEntry,
      winnerPubkey: null,
    }
    return { state: next, outcome: null, status: coinStatus(next) }
  }

  throw new Error(`Unknown Coin Game action ${actionType}`)
}
