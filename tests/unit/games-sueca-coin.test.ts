import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  SUECA_DECK,
  SUECA_RANKS,
  SUECA_SUITS,
  SUECA_SUIT_NAMES,
  applySuecaDeal,
  applySuecaPlay,
  buildSuecaDeal,
  createSuecaGameState,
  dealSuecaHands,
  merkleProof,
  merkleRoot,
  scoreSuecaDeal,
  shuffleDeckWithRng,
  suecaCard,
  suecaDeckPoints,
  suecaHandLeaf,
  suecaHandRootFromSecrets,
  suecaLegalCardIds,
  trickWinnerSeat,
  verifyMerkleProof,
  type SuecaGameState,
  type SuecaTrickCard,
} from '../../src/lib/suecaEngine'
import {
  COIN_FINAL_TARGET,
  applyCoinAction,
  coinCommitHash,
  coinGuessCommitHash,
  coinGuessOrder,
  coinResign,
  coinRoundBounds,
  createCoinGameState,
  makeCoinRoundId,
  nextActiveStarter,
  type CoinGameState,
} from '../../src/lib/coinGameEngine'
import type { EngineOutcome } from '../../src/lib/gamesProtocol'

function keys(n: number): string[] {
  return Array.from({ length: n }, () => getPublicKey(generateSecretKey()))
}

function nonceFor(seed: number): string {
  return seed.toString(16).padStart(64, '0')
}

function playSuecaPayload(
  state: SuecaGameState,
  bundle: ReturnType<typeof buildSuecaDeal>,
  gameId: string,
): { state: SuecaGameState; outcome: EngineOutcome | null; bundle: ReturnType<typeof buildSuecaDeal> } {
  const seat = state.turnSeat!
  const hand = bundle.hands[seat]
  const remaining = hand.secrets.filter((c) => !state.playedCards.includes(c.id))
  const legal = suecaLegalCardIds(remaining.map((c) => c.id), state, seat)
  const cardId = legal[0]
  const index = hand.cards.findIndex((c) => c.id === cardId)
  const secret = hand.secrets[index]
  const { leaves } = suecaHandRootFromSecrets(gameId, bundle.dealId, seat, hand.secrets)
  const proof = merkleProof(leaves, index)
  const actor = seatKeys[seat]
  const res = applySuecaPlay(
    state,
    { cardId, salt: secret.salt, proof, trickNumber: state.trickNumber },
    actor,
    seatKeys,
    gameId,
    `act-${state.playedCards.length}`,
    1_700_000_000_000 + state.playedCards.length * 1000,
  )
  return { state: res.state, outcome: res.outcome, bundle }
}

const seatKeys = keys(4)
const coinKeys = keys(6)
let genCounter = 0
function nextNonce(): string {
  genCounter++
  return nonceFor(genCounter)
}

function commitCoin(state: CoinGameState, gameId: string, actor: string, coins: number, nonce: string): CoinGameState {
  const commitment = coinCommitHash(gameId, state.roundId, actor, coins, nonce)
  return applyCoinAction(state, { commitment }, 'coin-commit', actor, gameId, coinKeys, 1000).state
}

function guessCoin(state: CoinGameState, gameId: string, actor: string, guess: number): CoinGameState {
  return applyCoinAction(state, { guess }, 'coin-guess', actor, gameId, coinKeys, 2000).state
}

function revealCoin(state: CoinGameState, gameId: string, actor: string, coins: number, nonce: string): CoinGameState {
  return applyCoinAction(state, { coins, nonce }, 'coin-reveal', actor, gameId, coinKeys, 3000).state
}

describe('Sueca rules engine', () => {
  it('builds the correct 40-card Portuguese deck, ranking, points and 120 total', () => {
    expect(SUECA_DECK).toHaveLength(40)
    expect(SUECA_SUITS).toEqual(['H', 'D', 'C', 'S'])
    expect(SUECA_RANKS).toEqual(['A', '7', 'K', 'J', 'Q', '6', '5', '4', '3', '2'])
    for (const suit of SUECA_SUITS) {
      expect(SUECA_DECK.filter((c) => c.suit === suit)).toHaveLength(10)
    }
    expect(suecaDeckPoints()).toBe(120)
    expect(suecaCard('H-A')).toMatchObject({ points: 11, strength: 10 })
    expect(suecaCard('H-7')).toMatchObject({ points: 10, strength: 9 })
    expect(suecaCard('H-K')).toMatchObject({ points: 4, strength: 8 })
    expect(suecaCard('H-J')).toMatchObject({ points: 3, strength: 7 })
    expect(suecaCard('H-Q')).toMatchObject({ points: 2, strength: 6 })
    expect(suecaCard('H-6')).toMatchObject({ points: 0, strength: 5 })
    expect(suecaCard('H-2')).toMatchObject({ points: 0, strength: 1 })
    expect(suecaCard('X-A')).toBeNull()
    expect(new Set(SUECA_DECK.map((c) => c.id)).size).toBe(40)
    expect(SUECA_SUIT_NAMES.H).toBe('Hearts')
  })

  it('shuffles deterministically with a seeded RNG and deals 10 cards anticlockwise with last card as trump', () => {
    let seed = 123456789
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 0x1_0000_0000
    }
    const d1 = shuffleDeckWithRng(rng)
    let seed2 = 123456789
    const rng2 = () => {
      seed2 = (seed2 * 1664525 + 1013904223) >>> 0
      return seed2 / 0x1_0000_0000
    }
    const d2 = shuffleDeckWithRng(rng2)
    expect(d1.map((c) => c.id)).toEqual(d2.map((c) => c.id))
    expect(new Set(d1.map((c) => c.id)).size).toBe(40)

    const hands = dealSuecaHands(SUECA_DECK, 0)
    expect(hands.map((h) => h.length)).toEqual([10, 10, 10, 10])
    const all = hands.flat().map((c) => c.id)
    expect(new Set(all).size).toBe(40)
    // Dealer seat 0 receives the 40th card (last index 39); first card goes to dealer's right seat 1.
    expect(hands[1][0].id).toBe(SUECA_DECK[0].id)
    expect(hands[0][9].id).toBe(SUECA_DECK[39].id)

    const bundle = buildSuecaDeal({
      gameId: 'game-sueca-test',
      dealNumber: 1,
      dealerSeat: 0,
      dealId: 'deal-test-1',
      deck: SUECA_DECK,
    })
    expect(bundle.trumpCardId).toBe(SUECA_DECK[39].id)
    expect(bundle.trumpSuit).toBe(SUECA_DECK[39].suit)
    expect(bundle.handRoots).toHaveLength(4)
    for (const hand of bundle.hands) {
      expect(hand.secrets).toHaveLength(10)
      const { root } = suecaHandRootFromSecrets('game-sueca-test', bundle.dealId, hand.seat, hand.secrets)
      expect(root).toBe(hand.root)
    }
  })

  it('verifies Merkle hand membership proofs and rejects tampered proofs/cards', () => {
    const leaves = Array.from({ length: 10 }, (_, i) =>
      suecaHandLeaf('game-1', 'deal-1', 0, SUECA_DECK[i].id, nonceFor(i + 1)),
    )
    const root = merkleRoot(leaves)
    for (let i = 0; i < leaves.length; i++) {
      const proof = merkleProof(leaves, i)
      expect(verifyMerkleProof(leaves[i], proof, root)).toBe(true)
      expect(verifyMerkleProof(suecaHandLeaf('game-1', 'deal-1', 0, 'H-A', 'tamper'), proof, root)).toBe(false)
      const bad = proof.map((p, idx) => (idx === 0 ? { ...p, hash: '0'.repeat(64) } : p))
      expect(verifyMerkleProof(leaves[i], bad, root)).toBe(false)
    }
    expect(leaves[0]).not.toBe(suecaHandLeaf('game-2', 'deal-1', 0, SUECA_DECK[0].id, nonceFor(1)))
    expect(leaves[0]).not.toBe(suecaHandLeaf('game-1', 'deal-1', 1, SUECA_DECK[0].id, nonceFor(1)))
  })

  it('enforces turn order, legal card possession, follow-suit helper and determines trick winners', () => {
    const gameId = 'game-sueca-tricks'
    const bundle = buildSuecaDeal({
      gameId,
      dealNumber: 1,
      dealerSeat: 0,
      dealId: 'deal-tricks-1',
      deck: SUECA_DECK,
    })
    let state = createSuecaGameState()
    state = applySuecaDeal(
      state,
      {
        dealId: bundle.dealId,
        dealNumber: bundle.dealNumber,
        dealerSeat: bundle.dealerSeat,
        trumpSuit: bundle.trumpSuit,
        trumpCardId: bundle.trumpCardId,
        handRoots: bundle.handRoots,
      },
      seatKeys[0],
      seatKeys,
    ).state
    expect(state.phase).toBe('playing')
    expect(state.turnSeat).toBe(1) // player to dealer's right leads
    expect(state.handCounts).toEqual([10, 10, 10, 10])
    expect(state.trumpCardId).toBe(bundle.trumpCardId)

    // Wrong player rejected
    const seat1Hand = bundle.hands[1]
    const firstId = seat1Hand.secrets[0].id
    const firstIndex = 0
    const { leaves: leaves1 } = suecaHandRootFromSecrets(gameId, bundle.dealId, 1, seat1Hand.secrets)
    const firstPayload = {
      cardId: firstId,
      salt: seat1Hand.secrets[firstIndex].salt,
      proof: merkleProof(leaves1, firstIndex),
      trickNumber: 1,
    }
    expect(() =>
      applySuecaPlay(state, firstPayload, seatKeys[2], seatKeys, gameId, 'bad', 1),
    ).toThrow(/Not your turn/)
    // Card not in hand / bad proof rejected
    expect(() =>
      applySuecaPlay(
        state,
        { ...firstPayload, salt: nonceFor(999) },
        seatKeys[1],
        seatKeys,
        gameId,
        'bad2',
        2,
      ),
    ).toThrow(/does not belong/)

    // Follow-suit legal helper: with led suit cards, only those are legal
    const hand1Ids = seat1Hand.secrets.map((c) => c.id)
    const ledCard = suecaCard(firstId)!
    const sameSuit = hand1Ids.filter((id) => suecaCard(id)?.suit === ledCard.suit)
    expect(suecaLegalCardIds(hand1Ids, state, 1)).toEqual(hand1Ids) // leader can play any card
    const afterLead = applySuecaPlay(state, firstPayload, seatKeys[1], seatKeys, gameId, 'p1', 1000).state
    const hand2Ids = bundle.hands[2].secrets.map((c) => c.id)
    const legal2 = suecaLegalCardIds(hand2Ids, afterLead, 2)
    const same2 = hand2Ids.filter((id) => suecaCard(id)?.suit === ledCard.suit)
    if (same2.length) expect(legal2.sort()).toEqual(same2.sort())
    else expect(legal2.sort()).toEqual([...hand2Ids].sort())

    // Trick winner rules
    const cards: SuecaTrickCard[] = [
      { seat: 0, pubkey: seatKeys[0], cardId: 'H-6' },
      { seat: 1, pubkey: seatKeys[1], cardId: 'H-A' },
      { seat: 2, pubkey: seatKeys[2], cardId: 'S-2' },
      { seat: 3, pubkey: seatKeys[3], cardId: 'S-7' },
    ]
    expect(trickWinnerSeat(cards, 'S')).toBe(3) // highest trump S-7 beats S-2
    expect(trickWinnerSeat(cards, 'D')).toBe(1) // no trump -> highest hearts A
    const offSuit: SuecaTrickCard[] = [
      { seat: 0, pubkey: seatKeys[0], cardId: 'H-2' },
      { seat: 1, pubkey: seatKeys[1], cardId: 'D-A' },
      { seat: 2, pubkey: seatKeys[2], cardId: 'C-7' },
      { seat: 3, pubkey: seatKeys[3], cardId: 'H-3' },
    ]
    expect(trickWinnerSeat(offSuit, 'S')).toBe(3) // only hearts count; H-3 beats H-2, D-A off-suit does not win
  })

  it('plays a complete deal with private hand proofs, 120 points and deterministic deal scoring', () => {
    const gameId = 'game-sueca-full'
    let bundle = buildSuecaDeal({
      gameId,
      dealNumber: 1,
      dealerSeat: 0,
      dealId: 'deal-full-1',
      deck: SUECA_DECK,
    })
    let state = createSuecaGameState()
    state = applySuecaDeal(
      state,
      {
        dealId: bundle.dealId,
        dealNumber: bundle.dealNumber,
        dealerSeat: bundle.dealerSeat,
        trumpSuit: bundle.trumpSuit,
        trumpCardId: bundle.trumpCardId,
        handRoots: bundle.handRoots,
      },
      seatKeys[0],
      seatKeys,
    ).state
    let outcome: EngineOutcome | null = null
    while (state.phase === 'playing') {
      const res = playSuecaPayload(state, bundle, gameId)
      state = res.state
      outcome = res.outcome
    }
    expect(state.dealResults).toHaveLength(1)
    const deal = state.dealResults[0]
    expect(deal.teamPoints[0] + deal.teamPoints[1]).toBe(120)
    expect(deal.tricksWon[0] + deal.tricksWon[1]).toBe(10)
    expect(state.teamGames[0]).toBe(deal.gamesAwarded[0])
    expect(state.teamGames[1]).toBe(deal.gamesAwarded[1])
    expect(state.dealResults[0].dealNumber).toBe(1)
    if (outcome) {
      expect(outcome.outcome).toBe('win')
      expect(['team0', 'team1']).toContain(outcome.winnerTeam)
    } else {
      expect(state.phase).toBe('dealing')
      expect(state.dealNumber).toBe(2)
      expect(state.dealerSeat).toBe(1)
    }

    // Scoring rules
    expect(scoreSuecaDeal([61, 59], [6, 4], 0)).toEqual({
      gamesAwarded: [1, 0],
      tie: false,
      bandeiraTeam: null,
      tieCarry: 0,
    })
    expect(scoreSuecaDeal([90, 30], [7, 3], 0)).toEqual({
      gamesAwarded: [1, 0],
      tie: false,
      bandeiraTeam: null,
      tieCarry: 0,
    })
    expect(scoreSuecaDeal([91, 29], [7, 3], 0)).toEqual({
      gamesAwarded: [2, 0],
      tie: false,
      bandeiraTeam: null,
      tieCarry: 0,
    })
    expect(scoreSuecaDeal([120, 0], [10, 0], 0)).toEqual({
      gamesAwarded: [4, 0],
      tie: false,
      bandeiraTeam: 0,
      tieCarry: 0,
    })
    // 120 points but lost a worthless trick -> 2 games, not bandeira
    expect(scoreSuecaDeal([120, 0], [9, 1], 0)).toEqual({
      gamesAwarded: [2, 0],
      tie: false,
      bandeiraTeam: null,
      tieCarry: 0,
    })
    expect(scoreSuecaDeal([60, 60], [5, 5], 0)).toEqual({
      gamesAwarded: [0, 0],
      tie: true,
      bandeiraTeam: null,
      tieCarry: 1,
    })
    expect(scoreSuecaDeal([70, 50], [6, 4], 1)).toEqual({
      gamesAwarded: [2, 0],
      tie: false,
      bandeiraTeam: null,
      tieCarry: 0,
    })
  })

  it('rejects illegal deal actions and wrong dealer/trick number, and advances dealer after a deal', () => {
    const base = createSuecaGameState()
    expect(() =>
      applySuecaDeal(
        base,
        { dealId: 'deal-1', dealNumber: 1, dealerSeat: 0, trumpSuit: 'H', trumpCardId: 'H-A', handRoots: Array(4).fill('a'.repeat(64)) },
        seatKeys[1],
        seatKeys,
      ),
    ).toThrow(/Only the current dealer/)
    expect(() =>
      applySuecaDeal(
        base,
        { dealId: 'deal-1', dealNumber: 1, dealerSeat: 0, trumpSuit: 'D', trumpCardId: 'H-A', handRoots: Array(4).fill('a'.repeat(64)) },
        seatKeys[0],
        seatKeys,
      ),
    ).toThrow(/Trump suit/)
    expect(() =>
      applySuecaDeal(
        base,
        { dealId: 'deal-1', dealNumber: 2, dealerSeat: 0, trumpSuit: 'H', trumpCardId: 'H-A', handRoots: Array(4).fill('a'.repeat(64)) },
        seatKeys[0],
        seatKeys,
      ),
    ).toThrow(/Wrong deal number/)
    const badRoots = applySuecaDeal(
      base,
      { dealId: 'deal-1', dealNumber: 1, dealerSeat: 0, trumpSuit: 'H', trumpCardId: 'H-A', handRoots: Array(4).fill('a'.repeat(64)) },
      seatKeys[0],
      seatKeys,
    ).state
    expect(() =>
      applySuecaPlay(
        badRoots,
        { cardId: 'H-A', salt: nonceFor(1), proof: [], trickNumber: 1 },
        seatKeys[1],
        seatKeys,
        'game-x',
        'e',
        1,
      ),
    ).toThrow(/does not belong/)
    expect(() =>
      applySuecaDeal(
        badRoots,
        { dealId: 'deal-2', dealNumber: 1, dealerSeat: 0, trumpSuit: 'H', trumpCardId: 'H-A', handRoots: Array(4).fill('a'.repeat(64)) },
        seatKeys[0],
        seatKeys,
      ),
    ).toThrow(/not awaiting a deal/)
  })
})

describe('Coin Game (Moedinha) engine', () => {
  const gameId = 'game-coin-test'

  function setup3(): CoinGameState {
    return createCoinGameState(gameId, [coinKeys[0], coinKeys[1], coinKeys[2]], 1)
  }

  function playCoinRound(
    state: CoinGameState,
    seats: string[],
    plays: Array<{ actor: string; coins: number; guess: number }>,
    opts: { trigger?: string; now?: number } = {},
  ): {
    state: CoinGameState
    outcome: ReturnType<typeof applyCoinAction>['outcome']
    status: ReturnType<typeof applyCoinAction>['status']
    nonces: Record<string, { coinNonce: string; guessNonce: string }>
  } {
    let current = state
    const roundId = current.roundId
    const nonces: Record<string, { coinNonce: string; guessNonce: string }> = {}
    for (const play of plays) {
      const coinNonce = nextNonce()
      nonces[play.actor] = { coinNonce, guessNonce: '' }
      const commitment = coinCommitHash(gameId, roundId, play.actor, play.coins, coinNonce)
      current = applyCoinAction(
        current,
        { roundId, commitment },
        'coin-commit',
        play.actor,
        gameId,
        seats,
        1000,
      ).state
    }
    for (const play of plays) {
      const guessNonce = nextNonce()
      nonces[play.actor].guessNonce = guessNonce
      const commitment = coinGuessCommitHash(gameId, roundId, play.actor, play.guess, guessNonce)
      current = applyCoinAction(
        current,
        { roundId, commitment },
        'coin-guess',
        play.actor,
        gameId,
        seats,
        2000,
      ).state
    }
    expect(current.phase).toBe('revealing')
    const reveals: Record<string, { coins: number; coinNonce: string; guess: number; guessNonce: string }> = {}
    for (const play of plays) {
      reveals[play.actor] = {
        coins: play.coins,
        coinNonce: nonces[play.actor].coinNonce,
        guess: play.guess,
        guessNonce: nonces[play.actor].guessNonce,
      }
    }
    const res = applyCoinAction(
      current,
      { roundId, reveals },
      'coin-reveal',
      opts.trigger ?? plays[0].actor,
      gameId,
      seats,
      opts.now ?? 3000,
    )
    return { ...res, nonces }
  }

  it('generates distinct salted coin/guess commitments and validates round bounds', () => {
    const hash1 = coinCommitHash(gameId, 'round-x', coinKeys[0], 2, nonceFor(7))
    expect(hash1).toMatch(/^[0-9a-f]{64}$/)
    expect(hash1).not.toBe(coinCommitHash(gameId, 'round-x', coinKeys[0], 3, nonceFor(7)))
    expect(hash1).not.toBe(coinCommitHash(gameId, 'round-x', coinKeys[0], 2, nonceFor(8)))
    expect(hash1).not.toBe(coinCommitHash(gameId, 'other-round', coinKeys[0], 2, nonceFor(7)))
    expect(hash1).not.toBe(coinCommitHash(gameId, 'round-x', coinKeys[1], 2, nonceFor(7)))
    const guessHash = coinGuessCommitHash(gameId, 'round-x', coinKeys[0], 3, nonceFor(9))
    expect(guessHash).toMatch(/^[0-9a-f]{64}$/)
    expect(guessHash).not.toBe(coinGuessCommitHash(gameId, 'round-x', coinKeys[0], 4, nonceFor(9)))
    const tamperedGuessHash = `${guessHash[0] === '0' ? '1' : '0'}${guessHash.slice(1)}`
    expect(guessHash).not.toBe(tamperedGuessHash)

    let state = setup3()
    expect(state.phase).toBe('committing')
    expect(state.activePubkeys).toEqual([coinKeys[0], coinKeys[1], coinKeys[2]])
    expect(coinRoundBounds(state)).toMatchObject({ minCoins: 1, maxCoins: 3, minGuess: 3, maxGuess: 9 })
    expect(() =>
      applyCoinAction(state, { roundId: state.roundId, commitment: 'a'.repeat(64) }, 'coin-guess', coinKeys[0], gameId, coinKeys, 1),
    ).toThrow(/guessing phase/i)
    expect(() =>
      applyCoinAction(state, { roundId: state.roundId, reveals: {} }, 'coin-reveal', coinKeys[0], gameId, coinKeys, 1),
    ).toThrow(/reveal phase/i)
  })

  it('first round accepts only 1, 2 or 3 coins; subsequent rounds accept 0, 1, 2 or 3', () => {
    let state = setup3()
    // First round: zero coin is rejected at reveal validation.
    expect(() =>
      playCoinRound(state, coinKeys.slice(0, 3), [
        { actor: coinKeys[0], coins: 0, guess: 1 },
        { actor: coinKeys[1], coins: 1, guess: 2 },
        { actor: coinKeys[2], coins: 1, guess: 3 },
      ]),
    ).toThrow(/First round coins must be 1, 2 or 3/)
    // First round: 1, 2 and 3 all accepted.
    const round1 = playCoinRound(state, coinKeys.slice(0, 3), [
      { actor: coinKeys[0], coins: 1, guess: 4 },
      { actor: coinKeys[1], coins: 2, guess: 5 },
      { actor: coinKeys[2], coins: 3, guess: 6 }, // total 6 -> correct; qualifies and leaves active
    ])
    expect(round1.state.lastResolved).toMatchObject({ total: 6, correctPubkey: coinKeys[2] })
    expect(round1.state.ranking[0]).toMatchObject({ pubkey: coinKeys[2], position: 1, reason: 'correct', roundNumber: 1 })
    expect(round1.state.activePubkeys).toEqual([coinKeys[0], coinKeys[1]])
    expect(round1.state.final).toMatchObject({ active: true, round: 1, target: COIN_FINAL_TARGET })
    expect(round1.state.roundNumber).toBe(2)
    expect(coinRoundBounds(round1.state)).toMatchObject({ minCoins: 0, maxCoins: 3, minGuess: 0, maxGuess: 6 })

    // Subsequent rounds accept 0, 1, 2 and 3 coins. Use a 4-player game so it stays in normal rounds.
    let multi = createCoinGameState(gameId, coinKeys.slice(0, 4), 1)
    const first = playCoinRound(multi, coinKeys.slice(0, 4), [
      { actor: coinKeys[0], coins: 1, guess: 5 },
      { actor: coinKeys[1], coins: 1, guess: 6 },
      { actor: coinKeys[2], coins: 1, guess: 7 },
      { actor: coinKeys[3], coins: 1, guess: 8 }, // total 4 -> no correct
    ])
    multi = first.state
    expect(multi.roundNumber).toBe(2)
    expect(multi.activePubkeys).toHaveLength(4)
    const second = playCoinRound(multi, coinKeys.slice(0, 4), [
      { actor: coinKeys[0], coins: 0, guess: 4 },
      { actor: coinKeys[1], coins: 1, guess: 5 },
      { actor: coinKeys[2], coins: 2, guess: 6 },
      { actor: coinKeys[3], coins: 3, guess: 7 }, // total 6 -> key2 correct
    ])
    expect(second.state.lastResolved).toMatchObject({ total: 6, correctPubkey: coinKeys[2] })
    expect(second.state.lastResolved?.guesses).toHaveLength(4)
    expect(second.state.ranking[0]).toMatchObject({ pubkey: coinKeys[2], position: 1, reason: 'correct' })
    state = round1.state
    void state
  })

  it('rejects out-of-range guesses, duplicate guesses, tampering and wrong round transitions', () => {
    let state = setup3()
    const seats = coinKeys.slice(0, 3)
    const roundId = state.roundId
    // Wrong round id on coin commit
    expect(() =>
      applyCoinAction(state, { roundId: 'wrong-round', commitment: 'a'.repeat(64) }, 'coin-commit', coinKeys[0], gameId, seats, 1),
    ).toThrow(/Wrong coin round/)
    expect(() =>
      applyCoinAction(state, { roundId, commitment: 'bad' }, 'coin-commit', coinKeys[0], gameId, seats, 1),
    ).toThrow(/Invalid commitment/)
    const cNonces = [nextNonce(), nextNonce(), nextNonce()]
    for (let i = 0; i < 3; i++) {
      const commitment = coinCommitHash(gameId, roundId, seats[i], 1, cNonces[i])
      state = applyCoinAction(state, { roundId, commitment }, 'coin-commit', seats[i], gameId, seats, 1000 + i).state
    }
    expect(state.phase).toBe('guessing')
    expect(() =>
      applyCoinAction(state, { roundId, commitment: 'a'.repeat(64) }, 'coin-commit', seats[0], gameId, seats, 2),
    ).toThrow(/coin commit phase/)
    // Wrong round id and duplicate guess commitment
    expect(() =>
      applyCoinAction(state, { roundId: 'old-round', commitment: 'a'.repeat(64) }, 'coin-guess', seats[0], gameId, seats, 2),
    ).toThrow(/Wrong coin round/)
    expect(() =>
      applyCoinAction(state, { roundId, commitment: 'bad' }, 'coin-guess', seats[0], gameId, seats, 2),
    ).toThrow(/Invalid guess commitment/)
    const gNonces = [nextNonce(), nextNonce(), nextNonce()]
    const g0 = coinGuessCommitHash(gameId, roundId, seats[0], 4, gNonces[0])
    state = applyCoinAction(state, { roundId, commitment: g0 }, 'coin-guess', seats[0], gameId, seats, 2000).state
    expect(() =>
      applyCoinAction(state, { roundId, commitment: g0 }, 'coin-guess', seats[0], gameId, seats, 2001),
    ).toThrow(/Guess already submitted/)
    // Reveal before all guesses rejected
    expect(() =>
      applyCoinAction(
        state,
        { roundId, reveals: {} },
        'coin-reveal',
        seats[0],
        gameId,
        seats,
        2002,
      ),
    ).toThrow(/coin reveal phase/)
    // Commit identical guess for player 1 (duplicate guess) and different guess for player 2.
    const g1Same = coinGuessCommitHash(gameId, roundId, seats[1], 4, gNonces[1])
    const g2 = coinGuessCommitHash(gameId, roundId, seats[2], 5, gNonces[2])
    state = applyCoinAction(state, { roundId, commitment: g1Same }, 'coin-guess', seats[1], gameId, seats, 2003).state
    state = applyCoinAction(state, { roundId, commitment: g2 }, 'coin-guess', seats[2], gameId, seats, 2004).state
    expect(state.phase).toBe('revealing')
    const reveals = {
      [seats[0]]: { coins: 1, coinNonce: cNonces[0], guess: 4, guessNonce: gNonces[0] },
      [seats[1]]: { coins: 1, coinNonce: cNonces[1], guess: 4, guessNonce: gNonces[1] },
      [seats[2]]: { coins: 1, coinNonce: cNonces[2], guess: 5, guessNonce: gNonces[2] },
    }
    // Duplicate guesses rejected in reveal validation.
    expect(() =>
      applyCoinAction(state, { roundId, reveals }, 'coin-reveal', seats[0], gameId, seats, 3000),
    ).toThrow(/Duplicate guess/)
    // Wrong nonce, modified coins, extra/missing reveals rejected.
    expect(() =>
      applyCoinAction(
        state,
        {
          roundId,
          reveals: {
            ...reveals,
            [seats[1]]: { ...reveals[seats[1]], guess: 5, guessNonce: gNonces[1] },
          },
        },
        'coin-reveal',
        seats[0],
        gameId,
        seats,
        3001,
      ),
    ).toThrow(/Guess reveal does not match commitment/)
    expect(() =>
      applyCoinAction(
        state,
        {
          roundId,
          reveals: {
            ...reveals,
            [seats[1]]: { ...reveals[seats[1]], coins: 2 },
          },
        },
        'coin-reveal',
        seats[0],
        gameId,
        seats,
        3002,
      ),
    ).toThrow(/Coin reveal does not match commitment/)
    expect(() =>
      applyCoinAction(
        state,
        { roundId, reveals: { [seats[0]]: reveals[seats[0]] } },
        'coin-reveal',
        seats[0],
        gameId,
        seats,
        3003,
      ),
    ).toThrow(/all active players exactly/)
    // Non-active / unknown actor rejected.
    const outsider = coinKeys[5]
    expect(() =>
      applyCoinAction(state, { roundId, reveals }, 'coin-reveal', outsider, gameId, seats, 3004),
    ).toThrow(/Only active players/)
  })

  it('assigns ranking positions in correct-guess order, winners leave active play, and final positions are penultimate/last', () => {
    const seats = coinKeys.slice(0, 4)
    let state = createCoinGameState(gameId, seats, 1)

    // Round 1: total 4; key1 guesses 4 exactly -> 1st place, exits active play.
    let r = playCoinRound(state, seats, [
      { actor: seats[0], coins: 1, guess: 5 },
      { actor: seats[1], coins: 1, guess: 4 },
      { actor: seats[2], coins: 1, guess: 6 },
      { actor: seats[3], coins: 1, guess: 7 },
    ])
    state = r.state
    expect(state.ranking).toEqual([
      { pubkey: seats[1], position: 1, reason: 'correct', roundNumber: 1, finalRound: null, finalScore: null },
    ])
    expect(state.activePubkeys).toEqual([seats[0], seats[2], seats[3]])
    expect(state.final).toBeNull()
    // Qualified/winner cannot participate in subsequent rounds.
    expect(() =>
      applyCoinAction(
        state,
        { roundId: state.roundId, commitment: 'a'.repeat(64) },
        'coin-commit',
        seats[1],
        gameId,
        seats,
        1500,
      ),
    ).toThrow(/Only active players/)

    // Round 2: 3 active; total 0; key0 guesses 0 exactly -> 2nd place; two players remain -> final duel.
    r = playCoinRound(state, seats, [
      { actor: seats[0], coins: 0, guess: 0 },
      { actor: seats[2], coins: 0, guess: 1 },
      { actor: seats[3], coins: 0, guess: 2 },
    ])
    state = r.state
    expect(state.ranking.map((e) => [e.pubkey, e.position, e.reason])).toEqual([
      [seats[1], 1, 'correct'],
      [seats[0], 2, 'correct'],
    ])
    expect(state.activePubkeys).toEqual([seats[2], seats[3]])
    expect(state.final).toMatchObject({ active: true, round: 1, attempts: 0, target: COIN_FINAL_TARGET })
    expect(state.roundNumber).toBe(3)
    expect(state.roundId).toBe(makeCoinRoundId(gameId, 3, 1))

    // Final games: 3 consecutive individual wins for seat2 -> first to 3, series ends.
    for (let game = 1; game <= 3; game++) {
      r = playCoinRound(state, seats, [
        { actor: seats[2], coins: 1, guess: 2 },
        { actor: seats[3], coins: 1, guess: 3 },
      ])
      state = r.state
      expect(state.final?.wins[seats[2]]).toBe(game)
      if (game < 3) {
            expect(state.final).toMatchObject({ active: true, round: game + 1, attempts: game })
        expect(r.status).toBe('final')
      }
    }
    expect(r.status).toBe('completed')
    expect(r.outcome).toEqual({ outcome: 'win', winnerSeat: 2, reason: 'final', detail: 'Final 3–0' })
    expect(state.phase).toBe('completed')
    expect(state.winnerPubkey).toBe(seats[2])
    expect(state.final).toMatchObject({ active: false, round: 3, attempts: 3, wins: { [seats[2]]: 3, [seats[3]]: 0 } })
    expect(state.ranking.map((e) => [e.pubkey, e.position, e.reason])).toEqual([
      [seats[1], 1, 'correct'],
      [seats[0], 2, 'correct'],
      [seats[2], 3, 'final-winner'],
      [seats[3], 4, 'final-loser'],
    ])
    expect(state.ranking[2]).toMatchObject({ finalRound: 3, finalScore: '3–0' })
    expect(state.ranking[3]).toMatchObject({ finalRound: 3, finalScore: '3–0' })
    // Attempts to act/participate after completion are rejected.
    expect(() =>
      applyCoinAction(
        state,
        { roundId: state.roundId, commitment: 'a'.repeat(64) },
        'coin-commit',
        seats[3],
        gameId,
        seats,
        9000,
      ),
    ).toThrow(/already completed/)
  })

  it('handles first-to-three final series including 2–2, unresolved replayed games and deterministic recovery', () => {
    const duellists = [coinKeys[0], coinKeys[1]]
    let state = createCoinGameState(gameId, duellists, 1)
    expect(state.final).toMatchObject({ active: true, round: 1, target: COIN_FINAL_TARGET })
    expect(coinGuessOrder(state, duellists)).toEqual(duellists)
    expect(nextActiveStarter(duellists, duellists[1], duellists)).toBe(duellists[0])

    // Game 1: total 2, p0 guesses 2 -> 1–0
    let r = playCoinRound(state, duellists, [
      { actor: duellists[0], coins: 1, guess: 2 },
      { actor: duellists[1], coins: 1, guess: 3 },
    ])
    state = r.state
    expect(state.final).toMatchObject({ active: true, round: 2, attempts: 1, wins: { [duellists[0]]: 1, [duellists[1]]: 0 } })
    // Game 2: total 0, p1 guesses 0 -> 1–1
    r = playCoinRound(state, duellists, [
      { actor: duellists[0], coins: 0, guess: 1 },
      { actor: duellists[1], coins: 0, guess: 0 },
    ])
    state = r.state
    expect(state.final?.wins).toEqual({ [duellists[0]]: 1, [duellists[1]]: 1 })
    // Game 3: total 1, p0 guesses 1 -> 2–1
    r = playCoinRound(state, duellists, [
      { actor: duellists[0], coins: 1, guess: 1 },
      { actor: duellists[1], coins: 0, guess: 2 },
    ])
    state = r.state
    expect(state.final?.wins).toEqual({ [duellists[0]]: 2, [duellists[1]]: 1 })
    // Game 4: total 1, p1 guesses 1 -> 2–2
    r = playCoinRound(state, duellists, [
      { actor: duellists[0], coins: 0, guess: 0 },
      { actor: duellists[1], coins: 1, guess: 1 },
    ])
    state = r.state
    expect(state.final).toMatchObject({ active: true, round: 5, attempts: 4, wins: { [duellists[0]]: 2, [duellists[1]]: 2 } })
    expect(state.history.filter((h) => h.finalRound !== null)).toHaveLength(4)
    // Game 5 at 2–2: nobody guesses correctly (total 0, guesses 1 and 2) -> replayed, score stays 2–2.
    r = playCoinRound(state, duellists, [
      { actor: duellists[0], coins: 0, guess: 1 },
      { actor: duellists[1], coins: 0, guess: 2 },
    ])
    state = r.state
    expect(r.status).toBe('final')
    expect(state.final).toMatchObject({ active: true, round: 6, attempts: 5, wins: { [duellists[0]]: 2, [duellists[1]]: 2 } })
    expect(state.lastResolved).toMatchObject({ finalRound: 5, total: 0, correctPubkey: null })
    expect(state.history.filter((h) => h.finalRound !== null)).toHaveLength(5)
    // Game 6: p1 guesses total 2 correctly -> wins series 3–2 (first to three).
    r = playCoinRound(state, duellists, [
      { actor: duellists[0], coins: 1, guess: 3 },
      { actor: duellists[1], coins: 1, guess: 2 },
    ])
    state = r.state
    expect(r.status).toBe('completed')
    expect(r.outcome).toEqual({ outcome: 'win', winnerSeat: 1, reason: 'final', detail: 'Final 3–2' })
    expect(state.winnerPubkey).toBe(duellists[1])
    expect(state.final).toMatchObject({ active: false, round: 6, attempts: 6, wins: { [duellists[0]]: 2, [duellists[1]]: 3 } })
    // For a two-player game, series winner is penultimate (1st of 2) and loser last (2nd of 2).
    expect(state.ranking.map((e) => [e.pubkey, e.position, e.reason])).toEqual([
      [duellists[1], 1, 'final-winner'],
      [duellists[0], 2, 'final-loser'],
    ])
  })

  it('handles resignation from multiplayer/final, inactive actors and validates first-round 0 service bounds', () => {
    let state = setup3()
    const seats = coinKeys.slice(0, 3)
    const roundId = state.roundId
    const nonce = nextNonce()
    const commitment = coinCommitHash(gameId, roundId, seats[0], 1, nonce)
    state = applyCoinAction(state, { roundId, commitment }, 'coin-commit', seats[0], gameId, seats, 1000).state
    const res1 = coinResign(state, seats[0], gameId, seats, 1005)
    expect(res1.outcome).toBeNull()
    expect(res1.state.activePubkeys).toEqual([seats[1], seats[2]])
    expect(res1.state.final?.active).toBe(true)
    expect(res1.state.exited[0]).toMatchObject({ pubkey: seats[0], reason: 'resigned', roundNumber: 1 })
    expect(res1.status).toBe('final')
    // A qualified/winner or inactive actor cannot submit after exit.
    expect(() =>
      applyCoinAction(
        res1.state,
        { roundId: res1.state.roundId, commitment: 'a'.repeat(64) },
        'coin-commit',
        seats[0],
        gameId,
        seats,
        1010,
      ),
    ).toThrow(/Only active players/)

    // Resignation during final awards opponent the series; winner penultimate, resigner last.
    const res2 = coinResign(res1.state, seats[1], gameId, seats, 1020)
    expect(res2.status).toBe('completed')
    expect(res2.outcome).toMatchObject({ outcome: 'win', reason: 'resignation' })
    expect(res2.state.winnerPubkey).toBe(seats[2])
    const ranking = res2.state.ranking
    expect(ranking.find((e) => e.pubkey === seats[2])).toMatchObject({ position: 2, reason: 'final-winner' })
    expect(ranking.find((e) => e.pubkey === seats[1])).toMatchObject({ position: 3, reason: 'final-loser' })

    // Two-player lobby starts directly in the final duel; its first game still uses 1–3 coins.
    const two = createCoinGameState(gameId, [coinKeys[0], coinKeys[1]], 1)
    expect(two.final?.active).toBe(true)
    expect(two.final?.round).toBe(1)
    expect(coinRoundBounds(two)).toMatchObject({ minCoins: 1, maxCoins: 3, minGuess: 2, maxGuess: 6 })
  })
})
