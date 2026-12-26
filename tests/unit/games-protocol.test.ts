import { describe, expect, it } from 'vitest'
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools'
import {
  GAMES_PROTOCOL_ID,
  buildGameLobbyTemplate,
  createGamePrivateWraps,
  makeGameLobbyPayload,
  parseGameActionEvent,
  parseGameLobbyEvent,
  parseGameInvitationRumor,
  parseSuecaHandRumor,
  parseCoinSecretRumor,
  parseCoinGuessRumor,
  parseCoinDisclosureRumor,
  unwrapGamePrivateRumor,
  type GameLobbyRecord,
} from '../../src/lib/gamesProtocol'
import {
  computeBoardHash,
  computeGameStateHash,
  createGenesisGameState,
  prepareGameAction,
  reduceGame,
  type BaseGameState,
} from '../../src/lib/gamesReducer'
import { KINDS } from '../../src/lib/protocol'

function makeLobby(opts: { maxPlayers?: number; gameType?: 'chess' | 'damas' | 'sueca' | 'moedinha'; visibility?: 'public' | 'private'; creatorSk?: Uint8Array; createdAt?: number } = {}): {
  lobby: GameLobbyRecord
  event: Event
} {
  const sk = opts.creatorSk ?? generateSecretKey()
  const creator = getPublicKey(sk)
  const payload = makeGameLobbyPayload({
    gameType: opts.gameType ?? 'chess',
    title: 'Test game',
    creator,
    visibility: opts.visibility ?? 'public',
    maxPlayers: opts.maxPlayers,
    createdAt: opts.createdAt ?? 1_700_000_000_000,
  })
  const event = finalizeEvent(buildGameLobbyTemplate(payload), sk)
  const lobby = parseGameLobbyEvent(event)
  if (!lobby) throw new Error('Lobby parse failed')
  return { lobby, event }
}

function signAction(
  lobby: GameLobbyRecord,
  chainState: BaseGameState,
  actionType: string,
  payload: Record<string, unknown>,
  sk: Uint8Array,
  opts: { actionId?: string; createdAt?: number } = {},
): { event: Event; content: ReturnType<typeof prepareGameAction>['content']; state: BaseGameState } {
  const actor = getPublicKey(sk)
  const createdAt = opts.createdAt ?? Math.floor(Date.now() / 1000) * 1000 + chainState.actionCount * 1000 + 1000
  const prep = prepareGameAction(lobby, chainState, actionType, payload, actor, {
    actionId: opts.actionId,
    createdAt,
  })
  const event = finalizeEvent(prep.template, sk)
  return {
    event,
    content: prep.content,
    state: {
      ...prep.stateAfter,
      lastEventId: event.id,
      lastStateHash: prep.content.stateHash,
    },
  }
}

function signUncheckedAction(
  lobby: GameLobbyRecord,
  chainState: BaseGameState,
  actionType: string,
  payload: Record<string, unknown>,
  sk: Uint8Array,
  overrides: { seq?: number; prevEventId?: string; prevStateHash?: string } = {},
): { event: Event } {
  const createdAt = Math.floor(Date.now() / 1000) * 1000 + chainState.actionCount * 1000 + 5555
  const content = {
    v: 1,
    protocol: GAMES_PROTOCOL_ID,
    version: 1,
    type: 'game-action',
    gameId: lobby.gameId,
    gameType: lobby.gameType,
    actionType,
    actionId: `act-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`,
    seq: overrides.seq ?? chainState.lastSeq + 1,
    prevEventId: overrides.prevEventId ?? chainState.lastEventId,
    prevStateHash: overrides.prevStateHash ?? chainState.lastStateHash,
    actor: getPublicKey(sk).toLowerCase(),
    payload,
    stateHash: '0'.repeat(64),
    boardHash: '0'.repeat(64),
    createdAt,
  }
  return {
    event: finalizeEvent(
      {
        kind: KINDS.GAME_ACTION,
        created_at: Math.floor(createdAt / 1000),
        tags: [
          ['g', lobby.gameId],
          ['e', lobby.lobbyEventId],
          ['t', 'nostr-pub-games'],
          ['t', 'nostr-pub-game-action'],
          ['t', `game-${lobby.gameType}`],
          ['p', getPublicKey(sk).toLowerCase()],
          ['client', 'nostr-webrtc-vue/1.0.0'],
        ],
        content: JSON.stringify(content),
      },
      sk,
    ),
  }
}

function flowToChessStart(): {
  lobby: GameLobbyRecord
  lobbyEvent: Event
  creatorSk: Uint8Array
  joinerSk: Uint8Array
  events: Event[]
  state: BaseGameState
} {
  const creatorSk = generateSecretKey()
  const joinerSk = generateSecretKey()
  const { lobby, event: lobbyEvent } = makeLobby({ creatorSk })
  let state = createGenesisGameState(lobby)
  const events: Event[] = []
  const push = (actionType: string, payload: Record<string, unknown>, sk: Uint8Array) => {
    const built = signAction(lobby, state, actionType, payload, sk)
    events.push(built.event)
    state = built.state
  }
  push('player-join', {}, joinerSk)
  push('player-ready', {}, creatorSk)
  push('player-ready', {}, joinerSk)
  expect(state.status).toBe('active')
  return { lobby, lobbyEvent, creatorSk, joinerSk, events, state }
}

describe('Games protocol lobby and action validation', () => {
  it('builds/parses signed lobbies and rejects tampered or mismatched lobby events', () => {
    const { lobby, event } = makeLobby({ gameType: 'damas', createdAt: 1_700_000_000_000 })
    expect(lobby).toMatchObject({
      protocol: GAMES_PROTOCOL_ID,
      version: 1,
      type: 'game-lobby',
      gameType: 'damas',
      ruleset: 'portuguese-damas-fpd',
      minPlayers: 2,
      maxPlayers: 2,
    })
    expect(event.kind).toBe(KINDS.GAME_LOBBY)
    expect(parseGameLobbyEvent(event)?.gameId).toBe(lobby.gameId)
    // Tampered content invalidates signature
    expect(parseGameLobbyEvent({ ...event, content: event.content.replace('Test game', 'Evil game') })).toBeNull()
    // Wrong kind/tags rejected
    expect(parseGameLobbyEvent({ ...event, kind: 1 })).toBeNull()
    expect(parseGameLobbyEvent({ ...event, tags: event.tags.filter((t) => t[1] !== 'nostr-pub-games') })).toBeNull()

    // Same gameId requires deterministic earliest-event resolution when ingested through reducer
    const genesis = createGenesisGameState(lobby)
    expect(genesis.creator).toBe(lobby.creator)
    expect(genesis.status).toBe('waiting')
    expect(genesis.lastEventId).toBe(lobby.lobbyEventId)
    expect(genesis.lastStateHash).toBe(computeGameStateHash(genesis))
  })

  it('matches the deterministic genesis state hash and resolves duplicate/out-of-order event delivery identically', () => {
    const { lobby, lobbyEvent, creatorSk, joinerSk, events } = flowToChessStart()
    const whiteMove = signAction(lobby, flowState(lobby, events), 'move', { from: 'e2', to: 'e4', moveNumber: 1 }, creatorSk)
    const blackMove = signAction(
      lobby,
      whiteMove.state,
      'move',
      { from: 'e7', to: 'e5', moveNumber: 2 },
      joinerSk,
    )
    const all = [...events, whiteMove.event, blackMove.event]
    const reverse = reduceGame(lobby, [...all].reverse())
    const shuffled = reduceGame(lobby, [all[3], all[0], all[5], all[1], all[4], all[2], all[5], all[0]])
    expect(reverse.state.lastStateHash).toBe(shuffled.state.lastStateHash)
    expect(reverse.state.lastStateHash).toBe(blackMove.state.lastStateHash)
    expect(reverse.state.chess?.moves.map((m) => m.san)).toEqual(['e4', 'e5'])
    expect(shuffled.state.chess?.moves.map((m) => m.san)).toEqual(['e4', 'e5'])
    expect(reverse.accepted).toHaveLength(5)
    expect(shuffled.accepted).toHaveLength(5)
    expect(reverse.conflicts).toBe(0)
    expect(reverse.state.lastStateHash).toBe(computeGameStateHash(reverse.state))
    expect(computeBoardHash(reverse.state)).toBe(blackMove.content.boardHash)
    expect(parseGameActionEvent(blackMove.event)?.content.actionId).toBe(blackMove.content.actionId)
    expect(lobbyEvent.kind).toBe(KINDS.GAME_LOBBY)
  })

  it('rejects invalid signatures, wrong authors, illegal moves, wrong turns, replay and state-hash mismatch', () => {
    const { lobby, creatorSk, joinerSk, events } = flowToChessStart()
    let state = flowState(lobby, events)

    // Invalid signature event is rejected by parser.
    const whiteMove = signAction(lobby, state, 'move', { from: 'e2', to: 'e4', moveNumber: 1 }, creatorSk)
    const badSig = { ...(JSON.parse(JSON.stringify(whiteMove.event)) as Event), sig: '0'.repeat(128) }
    expect(parseGameActionEvent(badSig)).toBeNull()
    const reducedBadSig = reduceGame(lobby, [...events, badSig])
    expect(reducedBadSig.accepted).toHaveLength(events.length)
    expect(reducedBadSig.rejected.some((r) => r.reason === 'Invalid signature, schema or game action format')).toBe(true)

    // Wrong author: event signed by joiner claiming actor = creator.
    const forgedTemplate = buildTamperedAction(whiteMove.event, { actor: getPublicKey(creatorSk), createdAt: whiteMove.content.createdAt }, joinerSk)
    expect(parseGameActionEvent(forgedTemplate)).toBeNull()

    // Illegal move signed correctly by the turn player.
    const illegal = signUncheckedAction(lobby, state, 'move', { from: 'e2', to: 'e5', moveNumber: 1 }, creatorSk)
    const reducedIllegal = reduceGame(lobby, [...events, illegal.event])
    expect(reducedIllegal.accepted).toHaveLength(events.length)
    expect(reducedIllegal.rejected.some((r) => /Illegal chess move/i.test(r.reason))).toBe(true)

    // Wrong turn (black tries to move on white's turn)
    const wrongTurn = signUncheckedAction(lobby, state, 'move', { from: 'e7', to: 'e5', moveNumber: 1 }, joinerSk)
    const reducedWrongTurn = reduceGame(lobby, [...events, wrongTurn.event])
    expect(reducedWrongTurn.accepted).toHaveLength(events.length)
    expect(reducedWrongTurn.rejected.some((r) => /Not your turn/i.test(r.reason))).toBe(true)

    // Stale action with a wrong predecessor reference is rejected after the chain advances.
    const stale = signUncheckedAction(
      lobby,
      state,
      'spectator-join',
      {},
      generateSecretKey(),
      { prevEventId: '0'.repeat(64) },
    )
    const reducedStale = reduceGame(lobby, [...events, whiteMove.event, stale.event])
    expect(reducedStale.accepted).toHaveLength(events.length + 1)
    expect(reducedStale.rejected.some((r) => r.eventId === stale.event.id)).toBe(true)
    // A second legal white move referencing same previous state is a conflict; only deterministic winner accepted.
    const conflictA = signAction(lobby, state, 'move', { from: 'e2', to: 'e4', moveNumber: 1 }, creatorSk)
    const conflictB = signAction(lobby, state, 'move', { from: 'd2', to: 'd4', moveNumber: 1 }, creatorSk)
    const winner = conflictA.event.id < conflictB.event.id ? conflictA : conflictB
    const loser = winner === conflictA ? conflictB : conflictA
    const reducedConflict = reduceGame(lobby, [...events, loser.event, winner.event])
    expect(reducedConflict.accepted).toHaveLength(events.length + 1)
    expect(reducedConflict.accepted[reducedConflict.accepted.length - 1].event.id).toBe(winner.event.id)
    expect(reducedConflict.conflicts).toBe(1)
    expect(reducedConflict.state.chess?.moves).toHaveLength(1)
    expect(reducedConflict.state.chess?.moves[0].actionId).toBe(winner.content.actionId)
    expect(reducedConflict.state.lastStateHash).toBe(winner.content.stateHash)

    // Multi-step chain with missing middle event cannot advance prematurely; fills in when delivered.
    const blackMove = signAction(lobby, whiteMove.state, 'move', { from: 'e7', to: 'e5', moveNumber: 2 }, joinerSk)
    const white2 = signAction(lobby, blackMove.state, 'move', { from: 'g1', to: 'f3', moveNumber: 3 }, creatorSk)
    const gap = reduceGame(lobby, [...events, whiteMove.event, white2.event])
    expect(gap.accepted).toHaveLength(events.length + 1)
    expect(gap.state.chess?.moves).toHaveLength(1)
    expect(gap.rejected.some((r) => r.eventId === white2.event.id && /predecessor/i.test(r.reason))).toBe(true)
    const filled = reduceGame(lobby, [...events, whiteMove.event, white2.event, blackMove.event])
    expect(filled.state.chess?.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3'])
    expect(filled.state.lastStateHash).toBe(white2.content.stateHash)
  })

  it('rejects actions with mismatched state/board hashes and accepts them identically after correction', () => {
    const { lobby, creatorSk, events } = flowToChessStart()
    const state = flowState(lobby, events)
    const prep = prepareGameAction(lobby, state, 'move', { from: 'e2', to: 'e4', moveNumber: 1 }, getPublicKey(creatorSk), {
      createdAt: 1_700_000_100_000,
    })
    const tamperedContent = { ...prep.content, stateHash: 'f'.repeat(64) }
    const tampered = finalizeEvent(
      { ...prep.template, content: JSON.stringify(tamperedContent) },
      creatorSk,
    )
    const expected = finalizeEvent(prep.template, creatorSk)
    const bad = reduceGame(lobby, [...events, tampered])
    expect(bad.accepted).toHaveLength(events.length)
    expect(bad.rejected.some((r) => r.eventId === tampered.id && /hash mismatch/i.test(r.reason))).toBe(true)
    const good = reduceGame(lobby, [...events, expected])
    expect(good.accepted).toHaveLength(events.length + 1)
    expect(good.state.chess?.moves[0].san).toBe('e4')
  })

  it('handles spectators: allowed entry is a signed action; spectators cannot move or join as players; disallowed spectators rejected', () => {
    const { lobby, creatorSk, joinerSk, events, state } = flowToChessStart()
    const spectatorSk = generateSecretKey()
    const spectatorPk = getPublicKey(spectatorSk)
    const spectatorJoin = signAction(lobby, state, 'spectator-join', {}, spectatorSk)
    const withSpectator = reduceGame(lobby, [...events, spectatorJoin.event])
    expect(withSpectator.state.spectators.map((s) => s.pubkey)).toContain(spectatorPk)
    expect(withSpectator.accepted).toHaveLength(events.length + 1)
    // Spectator attempt to move rejected
    const spectatorMove = signUncheckedAction(lobby, withSpectator.state, 'move', { from: 'e2', to: 'e4', moveNumber: 1 }, spectatorSk)
    const afterMove = reduceGame(lobby, [...events, spectatorJoin.event, spectatorMove.event])
    expect(afterMove.state.chess?.moves).toHaveLength(0)
    expect(afterMove.accepted).toHaveLength(events.length + 1)
    expect(afterMove.rejected.some((r) => r.eventId === spectatorMove.event.id && /not an active player/i.test(r.reason))).toBe(true)

    // Spectator policy none rejects spectator-join
    const creatorSk2 = generateSecretKey()
    const joinerSk2 = generateSecretKey()
    const payload = makeGameLobbyPayload({
      gameType: 'chess',
      title: 'No watchers',
      creator: getPublicKey(creatorSk2),
      spectatorPolicy: 'none',
      createdAt: 1_700_000_000_000,
    })
    const event = finalizeEvent(buildGameLobbyTemplate(payload), creatorSk2)
    const noSpecLobby = parseGameLobbyEvent(event)!
    let st = createGenesisGameState(noSpecLobby)
    const evs: Event[] = []
    for (const [type, sk] of [
      ['player-join', joinerSk2],
      ['player-ready', creatorSk2],
      ['player-ready', joinerSk2],
    ] as Array<[string, Uint8Array]>) {
      const built = signAction(noSpecLobby, st, type, {}, sk)
      evs.push(built.event)
      st = built.state
    }
    const spec2 = signUncheckedAction(noSpecLobby, st, 'spectator-join', {}, generateSecretKey())
    const red = reduceGame(noSpecLobby, [...evs, spec2.event])
    expect(red.state.spectators).toHaveLength(0)
    expect(red.rejected.some((r) => r.eventId === spec2.event.id && /Spectators are not allowed/i.test(r.reason))).toBe(true)
    void creatorSk
    void joinerSk
  })

  it('requires invitation id to join private games and allows cancel only by creator before start', () => {
    const creatorSk = generateSecretKey()
    const joinerSk = generateSecretKey()
    const { lobby } = makeLobby({ visibility: 'private', creatorSk })
    let state = createGenesisGameState(lobby)
    const noInvite = signUncheckedAction(lobby, state, 'player-join', {}, joinerSk)
    const red1 = reduceGame(lobby, [noInvite.event])
    expect(red1.state.participants).toHaveLength(1)
    expect(red1.rejected.some((r) => /invitation id/i.test(r.reason))).toBe(true)
    const withInvite = signAction(lobby, state, 'player-join', { invitationId: 'inv-123456' }, joinerSk)
    const red2 = reduceGame(lobby, [withInvite.event])
    expect(red2.state.participants).toHaveLength(2)
    state = red2.state
    const cancelByOther = signAction(lobby, state, 'player-leave', {}, joinerSk)
    const red3 = reduceGame(lobby, [withInvite.event, cancelByOther.event])
    expect(red3.state.participants).toHaveLength(1)
    const cancelByCreator = signAction(lobby, state, 'game-cancel', {}, creatorSk)
    const red4 = reduceGame(lobby, [withInvite.event, cancelByCreator.event])
    expect(red4.state.status).toBe('cancelled')
    expect(red4.state.result).toMatchObject({ outcome: 'cancelled' })
  })

  it('rejects actions for another game id and rejects actions after completion', () => {
    const { lobby, creatorSk, joinerSk, events } = flowToChessStart()
    const state = flowState(lobby, events)
    // Move action forged with another gameId in content but signed; parser accepts schema then reducer rejects game mismatch.
    const prep = prepareGameAction(lobby, state, 'move', { from: 'e2', to: 'e4', moveNumber: 1 }, getPublicKey(creatorSk), {
      createdAt: 1_700_000_100_000,
    })
    const wrongGame = finalizeEvent(
      { ...prep.template, content: JSON.stringify({ ...prep.content, gameId: 'other-game' }) },
      creatorSk,
    )
    const red = reduceGame(lobby, [...events, wrongGame])
    expect(red.accepted).toHaveLength(events.length)
    expect(red.rejected.some((r) => r.eventId === wrongGame.id && /Invalid signature|another game/i.test(r.reason))).toBe(true)

    // Finish via resignation then reject further move/action
    const resign = signAction(lobby, state, 'player-resign', {}, joinerSk)
    const afterResign = reduceGame(lobby, [...events, resign.event])
    expect(afterResign.state.status).toBe('completed')
    expect(afterResign.state.result).toMatchObject({ outcome: 'win', reason: 'resignation' })
    expect(afterResign.state.result?.winnerPubkeys).toContain(getPublicKey(creatorSk))
    const moveAfter = signUncheckedAction(lobby, afterResign.state, 'move', { from: 'e2', to: 'e4', moveNumber: 1 }, creatorSk)
    const redAfter = reduceGame(lobby, [...events, resign.event, moveAfter.event])
    expect(redAfter.accepted).toHaveLength(events.length + 1)
    expect(redAfter.rejected.some((r) => r.eventId === moveAfter.event.id && /finished/i.test(r.reason))).toBe(true)
  })

  it('completes checkmate (Fool’s mate) deterministically and records move history/result', () => {
    const { lobby, creatorSk, joinerSk, events } = flowToChessStart()
    let state = flowState(lobby, events)
    const all = [...events]
    const moves: Array<[string, string, Uint8Array]> = [
      ['f2', 'f3', creatorSk],
      ['e7', 'e5', joinerSk],
      ['g2', 'g4', creatorSk],
      ['d8', 'h4', joinerSk],
    ]
    for (const [from, to, sk] of moves) {
      const built = signAction(lobby, state, 'move', { from, to, moveNumber: state.chess!.moves.length + 1 }, sk)
      all.push(built.event)
      state = built.state
    }
    expect(state.status).toBe('completed')
    expect(state.result).toMatchObject({ outcome: 'win', reason: 'checkmate' })
    expect(state.result?.winnerPubkeys).toEqual([getPublicKey(joinerSk)])
    const reduced = reduceGame(lobby, all)
    expect(reduced.state.lastStateHash).toBe(state.lastStateHash)
    expect(reduced.state.chess?.moves.map((m) => m.san)).toEqual(['f3', 'e5', 'g4', 'Qh4#'])
    expect(reduced.state.chess?.checkmate).toBe(true)
  })
})

describe('Game private NIP-59 envelopes (invitations and Sueca hands)', () => {
  it('encrypts invitations for the recipient only, validates the rumor and rejects wrong recipients/tampering', () => {
    const aliceSk = generateSecretKey()
    const alicePk = getPublicKey(aliceSk)
    const bobSk = generateSecretKey()
    const bobPk = getPublicKey(bobSk)
    const carolSk = generateSecretKey()
    const { lobby } = makeLobby({ creatorSk: aliceSk, visibility: 'private' })
    const invite = {
      v: 1 as const,
      protocol: GAMES_PROTOCOL_ID,
      version: 1 as const,
      type: 'game-invite' as const,
      inviteId: 'inv-abcdef123456',
      gameId: lobby.gameId,
      lobbyEventId: lobby.lobbyEventId,
      gameType: lobby.gameType,
      title: lobby.title,
      ruleset: lobby.ruleset,
      rulesetVersion: lobby.rulesetVersion,
      visibility: 'private' as const,
      inviter: alicePk,
      recipient: bobPk,
      minPlayers: 2,
      maxPlayers: 2,
      spectatorPolicy: 'allowed' as const,
      message: 'secret table message',
      createdAt: 1_700_000_000_000,
      expiresAt: 1_800_000_000_000,
    }
    const { wraps } = createGamePrivateWraps({
      senderPrivateKey: aliceSk,
      senderPubkey: alicePk,
      recipients: [bobPk],
      rumorKind: KINDS.GAME_INVITE_RUMOR,
      content: JSON.stringify(invite),
      includeSenderCopy: true,
      createdAt: 1_700_000_000_000,
    })
    expect(wraps).toHaveLength(2)
    for (const wrap of wraps) {
      expect(wrap.kind).toBe(KINDS.GIFT_WRAP)
      expect(verifyEvent(wrap)).toBe(true)
      expect(wrap.content).not.toContain('secret table message')
      expect(wrap.content).not.toContain(bobPk)
      expect(wrap.tags).toContainEqual(['p', expect.stringMatching(/^[0-9a-f]{64}$/)])
    }
    const toBob = wraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bobPk))!
    const unwrapped = unwrapGamePrivateRumor(toBob, bobSk)!
    expect(unwrapped.kind).toBe(KINDS.GAME_INVITE_RUMOR)
    expect(unwrapped.pubkey).toBe(alicePk)
    const parsedInvite = parseGameInvitationRumor(unwrapped.content)!
    expect(parsedInvite).toMatchObject({ type: 'game-invite', inviteId: invite.inviteId, recipient: bobPk, inviter: alicePk })
    expect(parseGameInvitationRumor({ ...invite, visibility: 'weird' })).toBeNull()
    // Carol cannot decrypt Bob's wrap
    expect(unwrapGamePrivateRumor(toBob, carolSk)).toBeNull()
    // Tampered wrap rejected
    expect(unwrapGamePrivateRumor({ ...toBob, content: toBob.content.slice(0, -4) + 'AAAA' }, bobSk)).toBeNull()
  })

  it('validates Sueca hand rumors and wrapped hand contents', () => {
    const dealerSk = generateSecretKey()
    const dealerPk = getPublicKey(dealerSk)
    const recipientSk = generateSecretKey()
    const recipientPk = getPublicKey(recipientSk)
    const hand = {
      v: 1 as const,
      protocol: GAMES_PROTOCOL_ID,
      version: 1 as const,
      type: 'sueca-hand' as const,
      gameId: 'game-sueca-1',
      dealId: 'deal-123456',
      dealNumber: 1,
      seat: 1,
      pubkey: recipientPk,
      handRoot: 'a'.repeat(64),
      cards: Array.from({ length: 10 }, (_, i) => ({ id: `H-${['A', '7', 'K', 'J', 'Q', '6', '5', '4', '3', '2'][i]}`, salt: i.toString(16).padStart(32, '0') })),
      dealer: dealerPk,
      createdAt: 1_700_000_000_000,
    }
    expect(parseSuecaHandRumor(hand)?.cards).toHaveLength(10)
    expect(parseSuecaHandRumor({ ...hand, cards: hand.cards.slice(0, 9) })).toBeNull()
    const { wraps } = createGamePrivateWraps({
      senderPrivateKey: dealerSk,
      senderPubkey: dealerPk,
      recipients: [recipientPk],
      rumorKind: KINDS.GAME_PRIVATE_RUMOR,
      content: JSON.stringify(hand),
    })
    const unwrapped = unwrapGamePrivateRumor(wraps[0], recipientSk)!
    expect(unwrapped.kind).toBe(KINDS.GAME_PRIVATE_RUMOR)
    expect(parseSuecaHandRumor(unwrapped.content)?.cards[0].id).toBe('H-A')
  })

  it('wraps private Moedinha coin choices, guesses and reveal disclosures only for authorized recipients', () => {
    const aliceSk = generateSecretKey()
    const alicePk = getPublicKey(aliceSk)
    const bobSk = generateSecretKey()
    const bobPk = getPublicKey(bobSk)
    const eveSk = generateSecretKey()
    const nonce = 'b'.repeat(64)
    const coinSecret = {
      v: 1 as const,
      protocol: GAMES_PROTOCOL_ID,
      version: 1 as const,
      type: 'moedinha-coin-secret' as const,
      gameId: 'game-coin-1',
      roundId: 'coin-coin-1-r1',
      roundNumber: 1,
      pubkey: alicePk,
      coins: 2,
      nonce,
      commitment: 'c'.repeat(64),
      createdAt: 1_700_000_000_000,
    }
    expect(parseCoinSecretRumor(coinSecret)).toMatchObject({ type: 'moedinha-coin-secret', coins: 2 })
    // First round rejects zero in private rumor schema too.
    expect(parseCoinSecretRumor({ ...coinSecret, coins: 0 })).toBeNull()
    expect(parseCoinSecretRumor({ ...coinSecret, coins: 4 })).toBeNull()
    expect(parseCoinSecretRumor({ ...coinSecret, nonce: 'short' })).toBeNull()
    // Subsequent rounds permit 0.
    expect(parseCoinSecretRumor({ ...coinSecret, roundNumber: 2, roundId: 'coin-coin-1-r2', coins: 0 })).not.toBeNull()

    const selfWrap = createGamePrivateWraps({
      senderPrivateKey: aliceSk,
      senderPubkey: alicePk,
      recipients: [alicePk],
      rumorKind: KINDS.GAME_PRIVATE_RUMOR,
      content: JSON.stringify(coinSecret),
      createdAt: 1_700_000_000_000,
    }).wraps[0]
    expect(selfWrap.kind).toBe(KINDS.GIFT_WRAP)
    expect(selfWrap.content).not.toContain('"coins":2')
    expect(selfWrap.tags.filter((t) => t[0] === 'p')).toEqual([['p', alicePk]])
    const aliceUnwrapped = unwrapGamePrivateRumor(selfWrap, aliceSk)!
    expect(parseCoinSecretRumor(aliceUnwrapped.content)).toEqual(coinSecret)
    // Bob (another active player) and Eve (spectator) cannot decrypt Alice's self-wrapped choice.
    expect(unwrapGamePrivateRumor(selfWrap, bobSk)).toBeNull()
    expect(unwrapGamePrivateRumor(selfWrap, eveSk)).toBeNull()

    const guess = {
      v: 1 as const,
      protocol: GAMES_PROTOCOL_ID,
      version: 1 as const,
      type: 'moedinha-guess' as const,
      gameId: 'game-coin-1',
      roundId: 'coin-coin-1-r1',
      roundNumber: 1,
      pubkey: alicePk,
      guess: 6,
      nonce,
      commitment: 'd'.repeat(64),
      createdAt: 1_700_000_000_000,
    }
    expect(parseCoinGuessRumor(guess)?.guess).toBe(6)
    expect(parseCoinGuessRumor({ ...guess, guess: -1 })).toBeNull()
    const guessWraps = createGamePrivateWraps({
      senderPrivateKey: aliceSk,
      senderPubkey: alicePk,
      recipients: [alicePk, bobPk],
      rumorKind: KINDS.GAME_PRIVATE_RUMOR,
      content: JSON.stringify(guess),
      createdAt: 1_700_000_000_000,
    }).wraps
    expect(guessWraps).toHaveLength(2)
    for (const wrap of guessWraps) expect(wrap.content).not.toContain('"guess":6')
    const toBob = guessWraps.find((w) => w.tags.some((t) => t[0] === 'p' && t[1] === bobPk))!
    expect(parseCoinGuessRumor(unwrapGamePrivateRumor(toBob, bobSk)!.content)).toEqual(guess)
    expect(unwrapGamePrivateRumor(toBob, eveSk)).toBeNull()

    const disclosure = {
      v: 1 as const,
      protocol: GAMES_PROTOCOL_ID,
      version: 1 as const,
      type: 'moedinha-disclosure' as const,
      gameId: 'game-coin-1',
      roundId: 'coin-coin-1-r1',
      roundNumber: 1,
      pubkey: alicePk,
      coins: 2,
      coinNonce: nonce,
      guess: 6,
      guessNonce: nonce,
      coinCommitment: 'c'.repeat(64),
      guessCommitment: 'd'.repeat(64),
      createdAt: 1_700_000_000_000,
    }
    expect(parseCoinDisclosureRumor(disclosure)).toEqual(disclosure)
    expect(parseCoinDisclosureRumor({ ...disclosure, guess: 19 })).toBeNull()
    expect(parseCoinDisclosureRumor({ ...disclosure, coinCommitment: 'bad' })).toBeNull()
  })
})

function flowState(lobby: GameLobbyRecord, events: Event[]): BaseGameState {
  const reduced = reduceGame(lobby, events)
  return reduced.state
}

function buildTamperedAction(original: Event, contentOverride: Record<string, unknown>, signerSk: Uint8Array): Event {
  const parsed = JSON.parse(original.content) as Record<string, unknown>
  const content = { ...parsed, ...contentOverride }
  return finalizeEvent(
    {
      kind: original.kind,
      created_at: Math.max(1, Math.floor(Number(content.createdAt ?? original.created_at * 1000) / 1000)),
      tags: original.tags,
      content: JSON.stringify(content),
    },
    signerSk,
  )
}
