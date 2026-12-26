/**
 * Portuguese Sueca deterministic rules engine + private-hand commitment helpers.
 *
 * Selected variant: Portuguese Sueca, partida to 4 games (see gameRules.ts):
 * 40-card deck (A,7,K,J,Q,6,5,4,3,2 in 4 suits), 10 cards each, partners
 * opposite, trump = dealer's last card, anticlockwise deal/play starting to
 * dealer's right, follow-suit, highest trump else highest led suit, 120 points,
 * 61-90=1 game, 91-119=2, all 10 tricks=4 (bandeira), 120 with less than 10
 * tricks=2, 60-60 tie gives +1 carry to the next hand winner, first to 4 games.
 *
 * Hidden hands: the dealer shuffles and distributes each hand via NIP-59/NIP-44
 * gift wraps (see gamesService). The public deal action includes a Merkle root
 * per hand; each played card includes its salt + Merkle proof, so every client
 * can verify the card belonged to the committed hand. The dealer is trusted for
 * shuffle fairness and full-deck composition — this limitation is explicit in
 * the UI/docs (no trustless mental-poker claim).
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from './crypto'
import {
  GAMES_PROTOCOL_ID,
  newDealId,
  randomHex,
  sha256Hex,
  stableStringify,
  type EngineOutcome,
} from './gamesProtocol'

export type SuecaSuit = 'H' | 'D' | 'C' | 'S'
export type SuecaRank = 'A' | '7' | 'K' | 'J' | 'Q' | '6' | '5' | '4' | '3' | '2'

export const SUECA_SUITS: SuecaSuit[] = ['H', 'D', 'C', 'S']
export const SUECA_SUIT_NAMES: Record<SuecaSuit, string> = {
  H: 'Hearts',
  D: 'Diamonds',
  C: 'Clubs',
  S: 'Spades',
}
export const SUECA_SUIT_SYMBOLS: Record<SuecaSuit, string> = { H: '♥', D: '♦', C: '♣', S: '♠' }
export const SUECA_RANKS: SuecaRank[] = ['A', '7', 'K', 'J', 'Q', '6', '5', '4', '3', '2']

export const SUECA_RANK_STRENGTH: Record<SuecaRank, number> = {
  A: 10,
  '7': 9,
  K: 8,
  J: 7,
  Q: 6,
  '6': 5,
  '5': 4,
  '4': 3,
  '3': 2,
  '2': 1,
}

export const SUECA_RANK_POINTS: Record<SuecaRank, number> = {
  A: 11,
  '7': 10,
  K: 4,
  J: 3,
  Q: 2,
  '6': 0,
  '5': 0,
  '4': 0,
  '3': 0,
  '2': 0,
}

export interface SuecaCard {
  id: string
  suit: SuecaSuit
  rank: SuecaRank
  points: number
  strength: number
}

export interface SuecaHandCardSecret {
  id: string
  salt: string
}

export interface SuecaMerkleProofStep {
  hash: string
  side: 'left' | 'right'
}

export interface SuecaTrickCard {
  seat: number
  pubkey: string
  cardId: string
}

export interface SuecaTrick {
  trickNumber: number
  leaderSeat: number
  cards: SuecaTrickCard[]
  winnerSeat: number | null
  pointsTeam0: number
  pointsTeam1: number
}

export interface SuecaDealResult {
  dealNumber: number
  dealerSeat: number
  teamPoints: [number, number]
  gamesAwarded: [number, number]
  bandeiraTeam: 0 | 1 | null
  tie: boolean
  tricksWon: [number, number]
}

export interface SuecaGameState {
  phase: 'dealing' | 'playing' | 'completed'
  dealNumber: number
  dealerSeat: number
  dealId: string | null
  trumpSuit: SuecaSuit | null
  trumpCardId: string | null
  handRoots: string[]
  leadSeat: number | null
  turnSeat: number | null
  trickNumber: number
  currentTrick: SuecaTrick | null
  tricks: SuecaTrick[]
  playedCards: string[]
  handCounts: number[]
  teamTrickPoints: [number, number]
  teamGames: [number, number]
  tieCarry: number
  dealResults: SuecaDealResult[]
  lastTrickWinnerSeat: number | null
}

export interface SuecaDealtHand {
  seat: number
  cards: SuecaCard[]
  secrets: SuecaHandCardSecret[]
  root: string
}

export interface SuecaDealBundle {
  dealId: string
  dealNumber: number
  dealerSeat: number
  trumpSuit: SuecaSuit
  trumpCardId: string
  handRoots: string[]
  hands: SuecaDealtHand[]
}

const HEX64_RE = /^[0-9a-f]{64}$/
const SALT_RE = /^[0-9a-f]{32,128}$/
const ID_RE = /^[A-Za-z0-9_.:-]{4,128}$/

function cardIdOf(suit: SuecaSuit, rank: SuecaRank): string {
  return `${suit}-${rank}`
}

export const SUECA_DECK: SuecaCard[] = (() => {
  const out: SuecaCard[] = []
  for (const suit of SUECA_SUITS) {
    for (const rank of SUECA_RANKS) {
      out.push({
        id: cardIdOf(suit, rank),
        suit,
        rank,
        points: SUECA_RANK_POINTS[rank],
        strength: SUECA_RANK_STRENGTH[rank],
      })
    }
  }
  return out
})()

const CARD_BY_ID = new Map(SUECA_DECK.map((c) => [c.id, c]))

export function suecaCard(cardId: string): SuecaCard | null {
  return CARD_BY_ID.get(cardId) ?? null
}

export function suecaDeckPoints(): number {
  return SUECA_DECK.reduce((n, c) => n + c.points, 0)
}

export function createSuecaGameState(): SuecaGameState {
  return {
    phase: 'dealing',
    dealNumber: 1,
    dealerSeat: 0,
    dealId: null,
    trumpSuit: null,
    trumpCardId: null,
    handRoots: [],
    leadSeat: null,
    turnSeat: null,
    trickNumber: 0,
    currentTrick: null,
    tricks: [],
    playedCards: [],
    handCounts: [0, 0, 0, 0],
    teamTrickPoints: [0, 0],
    teamGames: [0, 0],
    tieCarry: 0,
    dealResults: [],
    lastTrickWinnerSeat: null,
  }
}

// ---------------------------------------------------------------------------
// Merkle helpers for committed private hands
// ---------------------------------------------------------------------------

function hashPair(left: string, right: string): string {
  return sha256Hex(`${GAMES_PROTOCOL_ID}|merkle|${left}|${right}`)
}

export function suecaHandLeaf(
  gameId: string,
  dealId: string,
  seat: number,
  cardId: string,
  salt: string,
): string {
  return sha256Hex(
    `${GAMES_PROTOCOL_ID}|sueca-hand-card|${gameId}|${dealId}|${seat}|${cardId}|${salt}`,
  )
}

export function merkleRoot(leaves: string[]): string {
  if (!leaves.length) throw new Error('Merkle tree requires at least one leaf')
  let level = [...leaves]
  while (level.length > 1) {
    const next: string[] = []
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) next.push(hashPair(level[i], level[i + 1]))
      else next.push(level[i])
    }
    level = next
  }
  return level[0]
}

export function merkleProof(leaves: string[], index: number): SuecaMerkleProofStep[] {
  if (index < 0 || index >= leaves.length) throw new Error('Merkle proof index out of range')
  let level = [...leaves]
  let idx = index
  const proof: SuecaMerkleProofStep[] = []
  while (level.length > 1) {
    if (idx % 2 === 1) {
      proof.push({ hash: level[idx - 1], side: 'left' })
    } else if (idx + 1 < level.length) {
      proof.push({ hash: level[idx + 1], side: 'right' })
    }
    const next: string[] = []
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) next.push(hashPair(level[i], level[i + 1]))
      else next.push(level[i])
    }
    level = next
    idx = Math.floor(idx / 2)
  }
  return proof
}

export function verifyMerkleProof(
  leaf: string,
  proof: SuecaMerkleProofStep[],
  root: string,
): boolean {
  if (!HEX64_RE.test(leaf) || !HEX64_RE.test(root) || !Array.isArray(proof)) return false
  let cur = leaf
  for (const step of proof) {
    if (
      !step ||
      typeof step !== 'object' ||
      typeof step.hash !== 'string' ||
      !HEX64_RE.test(step.hash) ||
      (step.side !== 'left' && step.side !== 'right')
    ) {
      return false
    }
    cur = step.side === 'left' ? hashPair(step.hash, cur) : hashPair(cur, step.hash)
  }
  return cur === root
}

export function suecaHandRootFromSecrets(
  gameId: string,
  dealId: string,
  seat: number,
  cards: SuecaHandCardSecret[],
): { root: string; leaves: string[] } {
  const leaves = cards.map((c) => suecaHandLeaf(gameId, dealId, seat, c.id, c.salt))
  return { root: merkleRoot(leaves), leaves }
}

// ---------------------------------------------------------------------------
// Deck shuffle/deal
// ---------------------------------------------------------------------------

export function shuffleDeckWithRng(rng: () => number): SuecaCard[] {
  const deck = [...SUECA_DECK]
  for (let i = deck.length - 1; i > 0; i--) {
    const r = Math.max(0, Math.min(0.999999999999, rng()))
    const j = Math.floor(r * (i + 1))
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  return deck
}

function secureRandomInt(maxExclusive: number): number {
  if (maxExclusive <= 0) throw new Error('Invalid random range')
  const limit = Math.floor(0x1_0000_0000 / maxExclusive) * maxExclusive
  const buf = new Uint32Array(1)
  for (let attempts = 0; attempts < 64; attempts++) {
    globalThis.crypto.getRandomValues(buf)
    if (buf[0] < limit) return buf[0] % maxExclusive
  }
  throw new Error('Secure random generation failed')
}

export function secureShuffleDeck(): SuecaCard[] {
  const deck = [...SUECA_DECK]
  for (let i = deck.length - 1; i > 0; i--) {
    const j = secureRandomInt(i + 1)
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  return deck
}

/**
 * Deal anticlockwise starting with the player to the dealer's right
 * ((dealerSeat + 1) % 4), one card at a time, 10 rounds. The last card goes
 * to the dealer and becomes the face-up trump card.
 */
export function dealSuecaHands(deck: SuecaCard[], dealerSeat: number): SuecaCard[][] {
  if (deck.length !== 40) throw new Error('Sueca deal requires exactly 40 cards')
  const hands: SuecaCard[][] = [[], [], [], []]
  for (let round = 0; round < 10; round++) {
    for (let offset = 1; offset <= 4; offset++) {
      const seat = (dealerSeat + offset) % 4
      hands[seat].push(deck[round * 4 + (offset - 1)])
    }
  }
  return hands
}

export function buildSuecaDeal(input: {
  gameId: string
  dealNumber: number
  dealerSeat: number
  dealId?: string
  deck?: SuecaCard[]
}): SuecaDealBundle {
  const dealId = input.dealId ?? newDealId()
  if (!ID_RE.test(dealId)) throw new Error('Invalid deal id')
  const deck = input.deck ? [...input.deck] : secureShuffleDeck()
  const handCards = dealSuecaHands(deck, input.dealerSeat)
  const trumpCard = deck[39]
  if (!trumpCard) throw new Error('Trump card missing')
  const hands: SuecaDealtHand[] = handCards.map((cards, seat) => {
    const secrets = cards.map((c) => ({ id: c.id, salt: randomHex(16) }))
    const { root } = suecaHandRootFromSecrets(input.gameId, dealId, seat, secrets)
    return { seat, cards, secrets, root }
  })
  return {
    dealId,
    dealNumber: input.dealNumber,
    dealerSeat: input.dealerSeat,
    trumpSuit: trumpCard.suit,
    trumpCardId: trumpCard.id,
    handRoots: hands.map((h) => h.root),
    hands,
  }
}

// ---------------------------------------------------------------------------
// Deterministic reducer functions
// ---------------------------------------------------------------------------

export function suecaBoardHash(state: SuecaGameState): string {
  return sha256Hex(
    `${GAMES_PROTOCOL_ID}|sueca|${stableStringify({
      phase: state.phase,
      dealNumber: state.dealNumber,
      dealerSeat: state.dealerSeat,
      dealId: state.dealId,
      trumpSuit: state.trumpSuit,
      trumpCardId: state.trumpCardId,
      handRoots: state.handRoots,
      leadSeat: state.leadSeat,
      turnSeat: state.turnSeat,
      trickNumber: state.trickNumber,
      currentTrick: state.currentTrick,
      tricks: state.tricks,
      playedCards: state.playedCards,
      handCounts: state.handCounts,
      teamTrickPoints: state.teamTrickPoints,
      teamGames: state.teamGames,
      tieCarry: state.tieCarry,
      dealResults: state.dealResults,
      lastTrickWinnerSeat: state.lastTrickWinnerSeat,
    })}`,
  )
}

export function scoreSuecaDeal(
  teamPoints: [number, number],
  tricksWon: [number, number],
  tieCarry = 0,
): { gamesAwarded: [number, number]; tie: boolean; bandeiraTeam: 0 | 1 | null; tieCarry: number } {
  if (teamPoints[0] + teamPoints[1] !== 120) throw new Error('Invalid Sueca point total')
  if (teamPoints[0] === 60 && teamPoints[1] === 60) {
    return { gamesAwarded: [0, 0], tie: true, bandeiraTeam: null, tieCarry: tieCarry + 1 }
  }
  const winnerTeam: 0 | 1 = teamPoints[0] > teamPoints[1] ? 0 : 1
  const wp = teamPoints[winnerTeam]
  const bandeira = wp === 120 && tricksWon[winnerTeam] === 10
  const baseGames = bandeira ? 4 : wp >= 91 ? 2 : 1
  const games = baseGames + tieCarry
  const gamesAwarded: [number, number] = [winnerTeam === 0 ? games : 0, winnerTeam === 1 ? games : 0]
  return {
    gamesAwarded,
    tie: false,
    bandeiraTeam: bandeira ? winnerTeam : null,
    tieCarry: 0,
  }
}

export function applySuecaDeal(
  state: SuecaGameState,
  payload: Record<string, unknown>,
  actorPubkey: string,
  seatPubkeys: string[],
): { state: SuecaGameState; boardHash: string } {
  if (state.phase !== 'dealing') throw new Error('Game is not awaiting a deal')
  const dealerPubkey = seatPubkeys[state.dealerSeat]
  if (!dealerPubkey || dealerPubkey.toLowerCase() !== actorPubkey.toLowerCase()) {
    throw new Error('Only the current dealer may deal')
  }
  const dealId = typeof payload.dealId === 'string' ? payload.dealId : ''
  if (!ID_RE.test(dealId)) throw new Error('Invalid deal id')
  if (payload.dealNumber !== state.dealNumber) throw new Error('Wrong deal number')
  if (payload.dealerSeat !== state.dealerSeat) throw new Error('Wrong dealer seat')
  const trumpCardId = typeof payload.trumpCardId === 'string' ? payload.trumpCardId : ''
  const card = suecaCard(trumpCardId)
  if (!card) throw new Error('Invalid trump card')
  if (payload.trumpSuit !== card.suit) throw new Error('Trump suit does not match trump card')
  if (!Array.isArray(payload.handRoots) || payload.handRoots.length !== 4) throw new Error('Four hand roots required')
  if (!payload.handRoots.every((r) => typeof r === 'string' && HEX64_RE.test(r))) throw new Error('Invalid hand root')
  const leader = (state.dealerSeat + 1) % 4
  const next: SuecaGameState = {
    ...state,
    phase: 'playing',
    dealId,
    trumpSuit: card.suit,
    trumpCardId,
    handRoots: [...(payload.handRoots as string[])],
    leadSeat: leader,
    turnSeat: leader,
    trickNumber: 1,
    currentTrick: {
      trickNumber: 1,
      leaderSeat: leader,
      cards: [],
      winnerSeat: null,
      pointsTeam0: 0,
      pointsTeam1: 0,
    },
    tricks: [],
    playedCards: [],
    handCounts: [10, 10, 10, 10],
    teamTrickPoints: [0, 0],
    lastTrickWinnerSeat: null,
  }
  return { state: next, boardHash: suecaBoardHash(next) }
}

export function trickWinnerSeat(cards: SuecaTrickCard[], trumpSuit: SuecaSuit): number {
  if (!cards.length) throw new Error('Empty trick')
  const led = suecaCard(cards[0].cardId)
  if (!led) throw new Error('Invalid card in trick')
  const trumps = cards.filter((c) => suecaCard(c.cardId)?.suit === trumpSuit)
  const pool = trumps.length ? trumps : cards.filter((c) => suecaCard(c.cardId)?.suit === led.suit)
  let best = pool[0]
  let bestStrength = suecaCard(best.cardId)?.strength ?? -1
  for (const c of pool) {
    const strength = suecaCard(c.cardId)?.strength ?? -1
    if (strength > bestStrength) {
      best = c
      bestStrength = strength
    }
  }
  return best.seat
}

export function suecaLegalCardIds(
  handCardIds: string[],
  state: SuecaGameState,
  seat: number,
): string[] {
  if (state.phase !== 'playing' || !state.currentTrick || state.turnSeat !== seat) return []
  const trick = state.currentTrick
  const valid = handCardIds.filter(
    (id) =>
      !!suecaCard(id) &&
      !state.playedCards.includes(id) &&
      !trick.cards.some((c) => c.cardId === id),
  )
  if (!valid.length) return []
  const cards = trick.cards
  if (!cards.length) return valid
  const ledSuit = suecaCard(cards[0].cardId)?.suit
  if (!ledSuit) return valid
  const following = valid.filter((id) => suecaCard(id)?.suit === ledSuit)
  return following.length ? following : valid
}

export function applySuecaPlay(
  state: SuecaGameState,
  payload: Record<string, unknown>,
  actorPubkey: string,
  seatPubkeys: string[],
  gameId: string,
  _eventId: string,
  _eventCreatedAtMs: number,
): { state: SuecaGameState; outcome: EngineOutcome | null; boardHash: string } {
  if (state.phase !== 'playing' || !state.dealId || !state.currentTrick || !state.trumpSuit) {
    throw new Error('No active Sueca trick')
  }
  if (state.turnSeat === null || state.turnSeat < 0 || state.turnSeat > 3) throw new Error('Invalid turn seat')
  const seat = state.turnSeat
  if ((seatPubkeys[seat] ?? '').toLowerCase() !== actorPubkey.toLowerCase()) throw new Error('Not your turn')
  if (payload.trickNumber !== state.trickNumber) throw new Error('Wrong trick number')
  const cardId = typeof payload.cardId === 'string' ? payload.cardId : ''
  if (!suecaCard(cardId)) throw new Error('Unknown Sueca card')
  if (state.playedCards.includes(cardId)) throw new Error('Card has already been played')
  if (state.currentTrick.cards.some((c) => c.cardId === cardId)) throw new Error('Duplicate card in trick')
  const salt = typeof payload.salt === 'string' ? payload.salt : ''
  if (!SALT_RE.test(salt)) throw new Error('Invalid card salt')
  const proof = Array.isArray(payload.proof) ? (payload.proof as SuecaMerkleProofStep[]) : []
  if (proof.length > 8) throw new Error('Invalid proof length')
  const root = state.handRoots[seat]
  if (!root) throw new Error('Missing hand commitment')
  const leaf = suecaHandLeaf(gameId, state.dealId, seat, cardId, salt)
  if (!verifyMerkleProof(leaf, proof, root)) {
    throw new Error('Card does not belong to the committed hand')
  }

  const trickCard: SuecaTrickCard = { seat, pubkey: actorPubkey.toLowerCase(), cardId }
  const currentTrick: SuecaTrick = {
    ...state.currentTrick,
    cards: [...state.currentTrick.cards, trickCard],
  }
  const handCounts = [...state.handCounts]
  handCounts[seat] = Math.max(0, (handCounts[seat] ?? 0) - 1)
  const playedCards = [...state.playedCards, cardId]

  if (currentTrick.cards.length < 4) {
    const next: SuecaGameState = {
      ...state,
      currentTrick,
      handCounts,
      playedCards,
      turnSeat: (seat + 1) % 4,
    }
    return { state: next, outcome: null, boardHash: suecaBoardHash(next) }
  }

  const winnerSeat = trickWinnerSeat(currentTrick.cards, state.trumpSuit)
  let points0 = 0
  let points1 = 0
  for (const c of currentTrick.cards) {
    const card = suecaCard(c.cardId)
    const pts = card?.points ?? 0
    if (c.seat % 2 === 0) points0 += pts
    else points1 += pts
  }
  const completedTrick: SuecaTrick = {
    ...currentTrick,
    winnerSeat,
    pointsTeam0: points0,
    pointsTeam1: points1,
  }
  const tricks = [...state.tricks, completedTrick]
  const teamTrickPoints: [number, number] = [
    state.teamTrickPoints[0] + points0,
    state.teamTrickPoints[1] + points1,
  ]
  let next: SuecaGameState = {
    ...state,
    currentTrick: null,
    tricks,
    handCounts,
    playedCards,
    teamTrickPoints,
    lastTrickWinnerSeat: winnerSeat,
  }
  let outcome: EngineOutcome | null = null

  if (tricks.length === 10) {
    const teamPoints: [number, number] = [teamTrickPoints[0], teamTrickPoints[1]]
    const tricksWon: [number, number] = [0, 0]
    for (const t of tricks) {
      if (t.winnerSeat !== null) tricksWon[t.winnerSeat % 2 === 0 ? 0 : 1]++
    }
    const scored = scoreSuecaDeal(teamPoints, tricksWon, state.tieCarry)
    const gamesAwarded = scored.gamesAwarded
    const tie = scored.tie
    const bandeiraTeam = scored.bandeiraTeam
    const tieCarry = scored.tieCarry
    const teamGames: [number, number] = [
      state.teamGames[0] + gamesAwarded[0],
      state.teamGames[1] + gamesAwarded[1],
    ]
    const dealResult: SuecaDealResult = {
      dealNumber: state.dealNumber,
      dealerSeat: state.dealerSeat,
      teamPoints,
      gamesAwarded,
      bandeiraTeam,
      tie,
      tricksWon,
    }
    const dealResults = [...state.dealResults, dealResult]
    if (teamGames[0] >= 4 || teamGames[1] >= 4) {
      const winnerTeam: 0 | 1 = teamGames[0] >= 4 ? 0 : 1
      outcome = {
        outcome: 'win',
        winnerTeam: winnerTeam === 0 ? 'team0' : 'team1',
        reason: bandeiraTeam !== null ? 'bandeira' : 'partida',
        detail: `Sueca ${teamGames[0]}–${teamGames[1]}`,
      }
      next = {
        ...next,
        phase: 'completed',
        teamGames,
        dealResults,
        tieCarry,
        turnSeat: null,
        leadSeat: null,
      }
    } else {
      next = {
        ...next,
        phase: 'dealing',
        dealNumber: state.dealNumber + 1,
        dealerSeat: (state.dealerSeat + 1) % 4,
        dealId: null,
        trumpSuit: null,
        trumpCardId: null,
        handRoots: [],
        leadSeat: null,
        turnSeat: null,
        trickNumber: 0,
        currentTrick: null,
        tricks: [],
        playedCards: [],
        handCounts: [0, 0, 0, 0],
        teamTrickPoints: [0, 0],
        teamGames,
        tieCarry,
        dealResults,
        lastTrickWinnerSeat: null,
      }
    }
  } else {
    const nextTrickNumber = tricks.length + 1
    next = {
      ...next,
      turnSeat: winnerSeat,
      leadSeat: winnerSeat,
      trickNumber: nextTrickNumber,
      currentTrick: {
        trickNumber: nextTrickNumber,
        leaderSeat: winnerSeat,
        cards: [],
        winnerSeat: null,
        pointsTeam0: 0,
        pointsTeam1: 0,
      },
    }
  }
  return { state: next, outcome, boardHash: suecaBoardHash(next) }
}

export function suecaResignOutcome(actorSeat: number): EngineOutcome {
  const winningTeam = actorSeat % 2 === 0 ? 'team1' : 'team0'
  return { outcome: 'win', winnerTeam: winningTeam, reason: 'resignation' }
}
