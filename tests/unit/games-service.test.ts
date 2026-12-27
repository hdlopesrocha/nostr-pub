import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools'
import { GamesService } from '../../src/lib/gamesService'
import { RelayListService } from '../../src/lib/relayListService'
import { SocialGraphService } from '../../src/lib/socialGraphService'
import { FakeRelayHub, createFakeNostrClient, flush, makeMemoryStorage, type FakeNostrClient } from './socialTestUtils'
import { KINDS } from '../../src/lib/protocol'
import { resetNotificationsForTests, notifications } from '../../src/lib/notifications'
import {
  buildGameLobbyTemplate,
  makeGameLobbyPayload,
  unwrapGamePrivateRumor,
} from '../../src/lib/gamesProtocol'

let prevStorage: unknown
beforeEach(() => {
  prevStorage = (globalThis as { localStorage?: unknown }).localStorage
  ;(globalThis as { localStorage?: unknown }).localStorage = makeMemoryStorage()
  resetNotificationsForTests()
})
afterEach(() => {
  if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage
  else (globalThis as { localStorage?: unknown }).localStorage = prevStorage
  resetNotificationsForTests()
})

interface Harness {
  client: FakeNostrClient
  service: GamesService
  relays: RelayListService
  graph: SocialGraphService
  stop: () => void
}

function makeHarness(hub: FakeRelayHub): Harness {
  const client = createFakeNostrClient(hub)
  const relays = new RelayListService(client.nostr)
  const graph = new SocialGraphService(client.nostr)
  graph.start()
  const service = new GamesService(client.nostr, {
    relayLists: relays,
    socialGraph: graph,
    actionsWaitMs: 5,
  })
  service.start()
  return {
    client,
    service,
    relays,
    graph,
    stop: () => {
      service.stop()
      graph.stop()
    },
  }
}

// Note: makeMemoryStorage is module-global; each test resets it. Services store per-pubkey keys.
async function setupClients(n: number): Promise<{ hub: FakeRelayHub; clients: Harness[] }> {
  const hub = new FakeRelayHub()
  const clients = Array.from({ length: n }, () => makeHarness(hub))
  await flush(25)
  return { hub, clients }
}

async function joinReadyAll(clients: Harness[], gameId: string, first: Harness): Promise<void> {
  for (const c of clients.slice(1)) {
    await c.service.joinGame(gameId)
  }
  for (const c of clients) {
    await c.service.readyGame(gameId, true)
  }
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 6000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await flush(25)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`)
}

function reloadHarness(harness: Harness): Harness {
  const relays = new RelayListService(harness.client.nostr)
  const graph = new SocialGraphService(harness.client.nostr)
  graph.start()
  const service = new GamesService(harness.client.nostr, {
    relayLists: relays,
    socialGraph: graph,
    actionsWaitMs: 5,
  })
  service.start()
  return {
    client: harness.client,
    service,
    relays,
    graph,
    stop: () => {
      service.stop()
      graph.stop()
    },
  }
}

describe('GamesService multi-client Nostr protocol', () => {
  it('shows cached signed events during an all-relay timeout and auto-retries until the subscription recovers', async () => {
    const hub = new FakeRelayHub()
    const client = createFakeNostrClient(hub)
    const relays = new RelayListService(client.nostr)
    const graph = new SocialGraphService(client.nostr)
    graph.start()
    const cachedPayload = makeGameLobbyPayload({
      gameType: 'chess',
      title: 'Cached Chess Lobby',
      creator: client.pk,
      visibility: 'public',
      minPlayers: 2,
      maxPlayers: 2,
      spectatorPolicy: 'allowed',
      timeControl: null,
      rematchOf: null,
      swapSides: false,
      createdAt: Date.now(),
    })
    const cachedLobby = client.signTemplate(buildGameLobbyTemplate(cachedPayload))
    localStorage.setItem(
      'nw.v1.games.cache.v1',
      JSON.stringify({ v: 1, savedAt: Date.now(), lobbies: [cachedLobby], actions: [] }),
    )

    let handlers: any = null
    let subscribeCount = 0
    ;(client.nostr as any).subscribe = (_filters: unknown, nextHandlers: any) => {
      subscribeCount++
      handlers = nextHandlers
      return () => {}
    }
    ;(client.nostr as any).fetchEvents = async () => []
    const service = new GamesService(client.nostr, {
      relayLists: relays,
      socialGraph: graph,
      actionsWaitMs: 5,
      syncRetryDelaysMs: [20],
    })
    service.start()
    try {
      await flush(15)
      expect(service.getGameSummary(cachedPayload.gameId)?.title).toBe('Cached Chess Lobby')
      const firstSubscribeCount = subscribeCount

      // All configured relays fail to connect: cached signed events stay visible,
      // the raw nostr-tools timeout becomes a clear status, and retry is scheduled.
      handlers?.onclose?.([{ url: 'wss://mock-relay', reason: 'connection timed out' }])
      expect(service.syncError.value).toBe('Relay connection timed out')
      expect(service.syncRetrying.value).toBe(true)
      expect(service.loading.value).toBe(false)
      expect(service.getGameSummary(cachedPayload.gameId)?.title).toBe('Cached Chess Lobby')

      // Automatic backoff resubscribes without user action.
      await flush(40)
      expect(subscribeCount).toBeGreaterThan(firstSubscribeCount)
      expect(service.syncRetrying.value).toBe(true)

      // A successful EOSE clears the timeout status and stops retries.
      handlers?.oneose?.()
      expect(service.syncError.value).toBe('')
      expect(service.syncRetrying.value).toBe(false)
      expect(service.loading.value).toBe(false)
      expect(service.lastSyncAt.value).toBeGreaterThan(0)
    } finally {
      service.stop()
      graph.stop()
    }
  })

  it('runs a complete chess game between independent identities with convergence, rejection and reload recovery', async () => {
    const { clients } = await setupClients(3)
    const [alice, bob, carol] = clients
    try {
      const game = await alice.service.createGame({ gameType: 'chess', title: 'Friday Chess' })
      expect(game.status).toBe('waiting')
      await flush(20)
      expect(bob.service.listGames({ view: 'global' }).some((g) => g.gameId === game.gameId)).toBe(true)

      await bob.service.joinGame(game.gameId)
      await flush(20)
      // Alice (creator) receives a player-joined notification (live, after baseline)
      expect(notifications.value.some((n) => n.kind === 'game' && /Player joined/i.test(n.title))).toBe(true)
      await alice.service.readyGame(game.gameId, true)
      await bob.service.readyGame(game.gameId, true)
      await flush(30)
      for (const c of [alice, bob]) {
        const s = c.service.getGameSummary(game.gameId)!
        expect(s.status).toBe('active')
        expect(s.participantCount).toBe(2)
        expect(s.detail.chess?.turn).toBe('w')
      }

      // Spectator joins by signed action, sees game, cannot move.
      await carol.service.watchGame(game.gameId)
      await flush(20)
      const carolSummary = carol.service.getGameSummary(game.gameId)!
      expect(carolSummary.isSpectator).toBe(true)
      expect(carolSummary.spectators.map((s) => s.pubkey)).toContain(carol.client.pk)
      await expect(carol.service.submitChessMove(game.gameId, { from: 'e2', to: 'e4' })).rejects.toThrow(/not an active player/i)

      // Wrong turn rejected
      await expect(bob.service.submitChessMove(game.gameId, { from: 'e7', to: 'e5' })).rejects.toThrow(/Not your turn/i)
      // Illegal move rejected
      await expect(alice.service.submitChessMove(game.gameId, { from: 'e2', to: 'e5' })).rejects.toThrow(/Illegal chess move/i)

      // Complete Fool's mate through real signed events.
      for (const [client, from, to] of [
        [alice, 'f2', 'f3'],
        [bob, 'e7', 'e5'],
        [alice, 'g2', 'g4'],
        [bob, 'd8', 'h4'],
      ] as Array<[Harness, string, string]>) {
        await client.service.submitChessMove(game.gameId, { from, to })
        await flush(15)
      }
      await flush(30)
      const aState = alice.service.getGameState(game.gameId)!
      const bState = bob.service.getGameState(game.gameId)!
      const cState = carol.service.getGameState(game.gameId)!
      expect((aState.chess as any).checkmate).toBe(true)
      expect((bState.chess as any).moves.map((m: any) => m.san)).toEqual(['f3', 'e5', 'g4', 'Qh4#'])
      expect((aState.summary as any).result).toMatchObject({ outcome: 'win', reason: 'checkmate' })
      expect((aState.summary as any).result.winnerPubkeys).toEqual([bob.client.pk])
      expect((aState.summary as any).lastStateHash).toBe((bState.summary as any).lastStateHash)
      expect((bState.summary as any).lastStateHash).toBe((cState.summary as any).lastStateHash)
      const publicView = (state: any) => {
        const { summary: _summary, privateHand: _hand, ...rest } = state
        return rest
      }
      expect(publicView(aState)).toEqual(publicView(bState))
      expect(publicView(bState)).toEqual(publicView(cState))

      // Rematch creates a new game id/history and swaps colours for the requester.
      const rematch = await bob.service.requestRematch(game.gameId)
      expect(rematch.gameId).not.toBe(game.gameId)
      expect(rematch.rematchOf).toBe(game.gameId)
      expect(rematch.swapSides).toBe(false) // bob was seat1 (black); as new creator he takes seat0 (white) = reversed colour with swapSides false
      // Note: bob is original joiner (seat 1, black), so new creator takes seat 0 (white) = reversed colour; swapSides stays false.

      // Reload recovery: stop Alice, recreate service with same client identity/cache and refresh from relays.
      alice.stop()
      const reloadedGraph = new SocialGraphService(alice.client.nostr)
      const reloaded = new GamesService(alice.client.nostr, {
        relayLists: new RelayListService(alice.client.nostr),
        socialGraph: reloadedGraph,
        actionsWaitMs: 5,
      })
      reloaded.start()
      await flush(30)
      await reloaded.refreshGame(game.gameId)
      const recovered = reloaded.getGameSummary(game.gameId)!
      expect(recovered.status).toBe('completed')
      expect(recovered.detail.chess?.checkmate).toBe(true)
      expect(recovered.acceptedActions).toBe(8) // 3 join/ready + 4 moves + 1 spectator entry
      expect(recovered.lastSeq).toBe(8)
      reloaded.stop()
    } finally {
      for (const c of clients) c.stop()
    }
  })

  it('sends encrypted private invitations, receives them, accepts/declines, and notifies the inviter', async () => {
    const { hub, clients } = await setupClients(4)
    const [alice, bob, carol, dave] = clients
    try {
      const game = await alice.service.createGame({
        gameType: 'damas',
        title: 'Secret Damas Table',
        visibility: 'private',
        maxPlayers: 2,
      })
      expect(game.visibility).toBe('private')
      expect(game.status).toBe('invitation-pending')
      expect(bob.service.listGames({ view: 'global' }).some((g) => g.gameId === game.gameId)).toBe(false)

      const incoming = await alice.service.invitePlayer(game.gameId, bob.client.pk, {
        message: 'Only for you — secret invite message',
      })
      expect(incoming.direction).toBe('outgoing')
      expect(incoming.status).toBe('pending')
      await flush(20)

      const wraps = hub.events.filter((e) => e.kind === KINDS.GIFT_WRAP)
      expect(wraps.length).toBeGreaterThanOrEqual(1)
      for (const wrap of wraps) {
        expect(wrap.content).not.toContain('Secret Damas Table')
        expect(wrap.content).not.toContain('secret invite message')
        expect(wrap.tags.some((t) => t[0] === 'p' && t[1] === bob.client.pk)).toBe(true)
      }
      // Bob received and decrypted invitation locally; others did not.
      const bobInvites = bob.service.getInvitations()
      expect(bobInvites.some((i) => i.direction === 'incoming' && i.status === 'pending' && i.payload.gameId === game.gameId)).toBe(true)
      expect(carol.service.getInvitations()).toHaveLength(0)
      expect(dave.service.getInvitations()).toHaveLength(0)
      expect(notifications.value.some((n) => n.kind === 'game' && /New game invitation/i.test(n.title))).toBe(true)

      // Accepting publishes a signed join action; inviter sees acceptance + join.
      const accepted = await bob.service.acceptInvitation(game.gameId)
      expect(accepted.isParticipant).toBe(true)
      expect(accepted.mySeat).toBe(1)
      await flush(30)
      const aliceInvites = alice.service.getInvitations()
      expect(aliceInvites.find((i) => i.inviteId === incoming.inviteId)?.status).toBe('accepted')
      expect(alice.service.getGameSummary(game.gameId)?.participantCount).toBe(2)

      // Decline path with Carol on another private game.
      const game2 = await alice.service.createGame({ gameType: 'chess', title: 'Declined', visibility: 'private' })
      await alice.service.invitePlayer(game2.gameId, carol.client.pk)
      await flush(15)
      const declined = await carol.service.declineInvitation(game2.gameId)
      expect(declined.status).toBe('declined')
      await flush(20)
      expect(alice.service.getInvitations().find((i) => i.payload.gameId === game2.gameId)?.status).toBe('declined')

      // Revoke path with Dave on a third private game.
      const game3 = await alice.service.createGame({ gameType: 'chess', title: 'Revoked', visibility: 'private' })
      await alice.service.invitePlayer(game3.gameId, dave.client.pk)
      await flush(15)
      const revoked = await alice.service.revokeInvitation(game3.gameId)
      expect(revoked.status).toBe('revoked')
      await flush(20)
      expect(dave.service.getInvitations().find((i) => i.payload.gameId === game3.gameId)?.status).toBe('revoked')
    } finally {
      for (const c of clients) c.stop()
    }
  })

  it('plays Sueca with encrypted hands: only each player decrypts their own hand; spectator never gets hands or card-play rights', async () => {
    const { hub, clients } = await setupClients(5)
    const [alice, bob, carol, dave, eve] = clients
    try {
      const game = await alice.service.createGame({ gameType: 'sueca', title: 'Sueca Night', maxPlayers: 4 })
      await joinReadyAll(clients.slice(0, 4), game.gameId, alice)
      await flush(30)
      for (const c of clients.slice(0, 4)) {
        expect(c.service.getGameSummary(game.gameId)?.status).toBe('active')
        expect(c.service.getGameSummary(game.gameId)?.detail.sueca?.phase).toBe('dealing')
      }
      await alice.service.dealSuecaHand(game.gameId)
      await flush(80)
      const players = [alice, bob, carol, dave]
      const hands = players.map((p) => p.service.getPrivateHand(game.gameId))
      for (const hand of hands) {
        expect(hand).not.toBeNull()
        expect(hand?.cards).toHaveLength(10)
      }
      const allCards = hands.flatMap((h) => h!.cards.map((c) => c.id))
      expect(new Set(allCards).size).toBe(40)
      // Private hand rumors must be encrypted inside kind-1059 wraps; public action events contain only roots.
      const actionEvents = hub.events.filter((e) => e.kind === KINDS.GAME_ACTION)
      const dealAction = actionEvents.find((e) => e.content.includes('"actionType":"deal"'))!
      expect(dealAction).toBeTruthy()
      expect(dealAction.content).not.toContain('"cards"')
      for (const hand of hands) {
        for (const card of hand!.cards) {
          expect(dealAction.content).not.toContain(card.salt)
        }
      }
      const wraps = hub.events.filter((e) => e.kind === KINDS.GIFT_WRAP)
      expect(wraps.length).toBeGreaterThanOrEqual(4)
      for (const cardId of ['H-A', 'S-7', 'D-K']) {
        for (const wrap of wraps) expect(wrap.content).not.toContain(`"${cardId}"`)
      }
      // Eve spectator joins and never gets private hand
      const watched = await eve.service.watchGame(game.gameId)
      expect(watched?.isSpectator).toBe(true)
      await flush(20)
      expect(eve.service.getPrivateHand(game.gameId)).toBeNull()
      const eveState = eve.service.getGameState(game.gameId) as any
      expect(eveState.privateHand).toBeUndefined()
      await expect(eve.service.submitSuecaCard(game.gameId, 'H-A')).rejects.toThrow(/not a participant|Not your turn/i)

      // Turn player (seat 1 = bob) has legal cards and can play one; public play event reveals only played card/proof.
      const bobState = bob.service.getGameSummary(game.gameId)!
      expect(bobState.turnSeat).toBe(1)
      const legal = bob.service.getSuecaLegalCards(game.gameId)
      expect(legal.length).toBeGreaterThan(0)
      const cardToPlay = legal[0]
      await bob.service.submitSuecaCard(game.gameId, cardToPlay)
      await flush(40)
      const playAction = hub.events
        .filter((e) => e.kind === KINDS.GAME_ACTION && e.content.includes('"actionType":"play"'))
        .at(-1)!
      expect(playAction.content).toContain(cardToPlay)
      const bobHand = bob.service.getPrivateHand(game.gameId)!
      for (const card of bobHand.cards) {
        if (card.id === cardToPlay) continue
        expect(playAction.content).not.toContain(card.salt)
      }
      for (const c of players) {
        expect(c.service.getGameSummary(game.gameId)?.detail.sueca?.trickNumber).toBe(1)
        expect(c.service.getGameSummary(game.gameId)?.detail.sueca?.handCounts[1]).toBe(9)
      }
      // Illegal: playing out of turn (alice, seat 0; it is carol's turn)
      await expect(alice.service.submitSuecaCard(game.gameId, 'H-A')).rejects.toThrow(/Not your turn/i)
      // Resignation ends match with opposing team win
      await alice.service.resign(game.gameId)
      await flush(20)
      expect(alice.service.getGameSummary(game.gameId)?.status).toBe('completed')
      expect(alice.service.getGameSummary(game.gameId)?.result).toMatchObject({
        outcome: 'win',
        winnerTeam: 'team1',
        reason: 'resignation',
      })
    } finally {
      for (const c of clients) c.stop()
    }
  })

  it('plays Moedinha with private coin/guess wraps, atomic reveals, ordered rankings and a first-to-three final duel', async () => {
    const { hub, clients } = await setupClients(5)
    const [alice, bob, carol, dave, eve] = clients
    const players = [alice, bob, carol, dave]
    const extra: Harness[] = []
    try {
      const game = await alice.service.createGame({
        gameType: 'moedinha',
        title: 'Moedinha Table',
        minPlayers: 4,
        maxPlayers: 4,
      })
      await joinReadyAll(players, game.gameId, alice)
      await flush(30)
      const startSummary = alice.service.getGameSummary(game.gameId)!
      expect(startSummary.status).toBe('active')
      expect(startSummary.detail.coin).toMatchObject({
        phase: 'committing',
        roundNumber: 1,
        minCoins: 1,
        maxCoins: 3,
        minGuess: 4,
        maxGuess: 12,
        finalActive: false,
        finalTarget: 3,
      })

      // First-round coin bounds: 0 and 4 rejected; 1..3 accepted.
      await expect(alice.service.submitCoinCommit(game.gameId, 0)).rejects.toThrow(/First round requires 1, 2 or 3 coins/)
      await expect(alice.service.submitCoinCommit(game.gameId, 4)).rejects.toThrow(/First round requires 1, 2 or 3 coins/)
      await alice.service.submitCoinCommit(game.gameId, 1)
      await expect(alice.service.submitCoinCommit(game.gameId, 2)).rejects.toThrow(/already committed/i)
      await bob.service.submitCoinCommit(game.gameId, 2)
      await carol.service.submitCoinCommit(game.gameId, 1)
      await dave.service.submitCoinCommit(game.gameId, 2)
      await flush(30)
      for (const [c, coins] of [[alice, 1], [bob, 2], [carol, 1], [dave, 2]] as Array<[Harness, number]>) {
        expect(c.service.getMyCoinChoice(game.gameId).coins).toBe(coins)
        expect(c.service.getGameSummary(game.gameId)?.detail.coin?.phase).toBe('guessing')
      }
      const commits = hub.events.filter(
        (e) => e.kind === KINDS.GAME_ACTION && e.content.includes('"actionType":"coin-commit"'),
      )
      expect(commits).toHaveLength(4)
      for (const commit of commits) {
        const content = JSON.parse(commit.content)
        expect(Object.keys(content.payload).sort()).toEqual(['commitment', 'roundId'])
        expect(commit.content).not.toContain('"coins"')
        expect(commit.content).not.toContain('"nonce"')
      }
      // Coin choices are self-wrapped only: exactly one wrap per committer, undecryptable by a spectator.
      const coinSecretWraps = hub.events.filter((e) => e.kind === KINDS.GIFT_WRAP)
      expect(coinSecretWraps).toHaveLength(4)
      for (const wrap of coinSecretWraps) {
        expect(wrap.tags.filter((t) => t[0] === 'p')).toHaveLength(1)
        expect(unwrapGamePrivateRumor(wrap, eve.client.sk)).toBeNull()
      }
      // Public state exposes only commitments; spectator/private APIs never reveal choices.
      const publicBeforeReveal = JSON.stringify(eve.service.getGameState(game.gameId))
      expect(publicBeforeReveal).not.toContain('"coins":1')
      expect(publicBeforeReveal).not.toContain('"coins":2')
      expect(eve.service.getMyCoinChoice(game.gameId).coins).toBeNull()
      expect(eve.service.getCoinGuessAvailability(game.gameId)).toMatchObject({ taken: [], canGuess: false })

      // Guess phase: possible range 4..12, unique totals enforced via private wraps.
      await expect(bob.service.submitCoinGuess(game.gameId, 1)).rejects.toThrow(/between 4 and 12/i)
      await alice.service.submitCoinGuess(game.gameId, 6)
      await expect(alice.service.submitCoinGuess(game.gameId, 7)).rejects.toThrow(/already submitted a guess/i)
      await flush(20)
      expect(bob.service.getCoinGuessAvailability(game.gameId).taken).toContain(6)
      await expect(bob.service.submitCoinGuess(game.gameId, 6)).rejects.toThrow(/already guessed/i)
      await bob.service.submitCoinGuess(game.gameId, 5)
      await carol.service.submitCoinGuess(game.gameId, 7)
      await dave.service.submitCoinGuess(game.gameId, 8)
      await flush(15)
      const guessActions = hub.events.filter(
        (e) => e.kind === KINDS.GAME_ACTION && e.content.includes('"actionType":"coin-guess"'),
      )
      expect(guessActions).toHaveLength(4)
      for (const g of guessActions) {
        const content = JSON.parse(g.content)
        expect(Object.keys(content.payload).sort()).toEqual(['commitment', 'roundId'])
        expect(content.payload).not.toHaveProperty('guess')
        expect(g.content).not.toContain('"guess"')
        expect(g.content).not.toContain('"coins"')
        expect(g.content).not.toContain('"nonce"')
      }
      // The 4 initial self-wraps + private guess wraps to active recipients are all undecryptable by the spectator.
      for (const wrap of hub.events.filter((e) => e.kind === KINDS.GIFT_WRAP)) {
        expect(unwrapGamePrivateRumor(wrap, eve.client.sk)).toBeNull()
      }
      // Auto reveal publishes exactly one atomic reveal after all coin + guess commitments exist.
      await waitFor(() => {
        const c = (alice.service.getGameState(game.gameId)?.coin as any) ?? null
        return !!c && c.history.length === 1 && c.roundNumber === 2
      })
      const revealActions = hub.events.filter(
        (e) => e.kind === KINDS.GAME_ACTION && e.content.includes('"actionType":"coin-reveal"'),
      )
      expect(revealActions).toHaveLength(1)
      const revealPayload = JSON.parse(revealActions[0].content).payload
      expect(Object.keys(revealPayload.reveals)).toHaveLength(4)
      const afterRound1 = alice.service.getGameSummary(game.gameId)!
      expect(afterRound1.status).toBe('active')
      expect(afterRound1.detail.coin).toMatchObject({ roundNumber: 2, minCoins: 0, maxCoins: 3, activeCount: 3 })
      const coinAfter1 = (alice.service.getGameState(game.gameId)?.coin as any)
      expect(coinAfter1.history[0]).toMatchObject({ roundNumber: 1, total: 6, correctPubkey: alice.client.pk })
      expect(coinAfter1.ranking).toEqual([
        { pubkey: alice.client.pk, position: 1, reason: 'correct', roundNumber: 1, finalRound: null, finalScore: null },
      ])
      expect(coinAfter1.activePubkeys).toEqual([bob.client.pk, carol.client.pk, dave.client.pk])
      expect(alice.service.getGameSummary(game.gameId)?.participants.find((p) => p.pubkey === alice.client.pk)?.status).toBe('qualified')
      expect(alice.service.getGameSummary(game.gameId)?.spectators.some((s) => s.pubkey === alice.client.pk && s.kind === 'qualified')).toBe(true)
      expect(notifications.value.some((n) => n.kind === 'game' && /Correct guess|Player qualified|secured/i.test(`${n.title} ${n.body}`))).toBe(true)
      await expect(alice.service.submitCoinCommit(game.gameId, 1)).rejects.toThrow(/Only active players/i)
      await expect(alice.service.submitCoinGuess(game.gameId, 4)).rejects.toThrow(/Not in guess selection phase/i)
      expect(alice.service.getCoinGuessAvailability(game.gameId).taken).toEqual([])

      // Round 2: subsequent rounds accept 0..3; Carol secures 2nd place; two remain -> final duel.
      await bob.service.submitCoinCommit(game.gameId, 0)
      await carol.service.submitCoinCommit(game.gameId, 1)
      await dave.service.submitCoinCommit(game.gameId, 2)
      await flush(20)
      expect(alice.service.getGameSummary(game.gameId)?.detail.coin?.phase).toBe('guessing')
      await bob.service.submitCoinGuess(game.gameId, 0)
      await carol.service.submitCoinGuess(game.gameId, 3)
      await dave.service.submitCoinGuess(game.gameId, 1)
      await waitFor(() => (alice.service.getGameSummary(game.gameId)?.detail.coin?.roundNumber ?? 0) >= 3)
      const afterRound2 = alice.service.getGameSummary(game.gameId)!
      expect(afterRound2.status).toBe('final')
      expect(afterRound2.detail.coin).toMatchObject({ finalActive: true, finalRound: 1, activeCount: 2 })
      const coinAfter2 = (alice.service.getGameState(game.gameId)?.coin as any)
      expect(coinAfter2.ranking.map((e: any) => [e.pubkey, e.position])).toEqual([
        [alice.client.pk, 1],
        [carol.client.pk, 2],
      ])
      expect(coinAfter2.activePubkeys).toEqual([bob.client.pk, dave.client.pk])
      // Spectator watches the final duel and cannot act.
      const watched = await eve.service.watchGame(game.gameId)
      expect(watched?.status).toBe('final')
      await expect(eve.service.submitCoinCommit(game.gameId, 1)).rejects.toThrow(/Only active players/i)
      expect(eve.service.getCoinGuessAvailability(game.gameId).taken).toEqual([])
      expect(notifications.value.some((n) => n.kind === 'game' && /Final duel started/i.test(n.title))).toBe(true)

      // Final duel game 1: Bob wins 1–0.
      await bob.service.submitCoinCommit(game.gameId, 1)
      await dave.service.submitCoinCommit(game.gameId, 1)
      await flush(20)
      await bob.service.submitCoinGuess(game.gameId, 2)
      await dave.service.submitCoinGuess(game.gameId, 3)
      await waitFor(() => (alice.service.getGameSummary(game.gameId)?.detail.coin?.finalWins?.[bob.client.pk] ?? 0) === 1)
      expect(alice.service.getGameSummary(game.gameId)?.detail.coin).toMatchObject({
        phase: 'committing',
        finalActive: true,
        finalRound: 2,
        finalAttempts: 1,
        finalWins: { [bob.client.pk]: 1, [dave.client.pk]: 0 },
      })

      // Reload Dave during the final duel from relays only (local storage cleared).
      dave.stop()
      ;(globalThis as { localStorage?: Storage }).localStorage?.clear()
      const dave2 = reloadHarness(dave)
      extra.push(dave2)
      await flush(50)
      await dave2.service.refreshGame(game.gameId)
      expect(dave2.service.getGameSummary(game.gameId)?.status).toBe('final')
      expect(dave2.service.getGameSummary(game.gameId)?.detail.coin?.finalWins).toEqual({
        [bob.client.pk]: 1,
        [dave.client.pk]: 0,
      })
      expect((dave2.service.getGameState(game.gameId)?.coin as any).history).toHaveLength(3)

      // Games 2 and 3: Bob wins both -> first to 3 wins the series 3–0.
      for (const gameNumber of [2, 3]) {
        await bob.service.submitCoinCommit(game.gameId, 1)
        await dave2.service.submitCoinCommit(game.gameId, 1)
        await flush(20)
        await bob.service.submitCoinGuess(game.gameId, 2)
        await dave2.service.submitCoinGuess(game.gameId, 3)
        await waitFor(() => (alice.service.getGameSummary(game.gameId)?.detail.coin?.finalAttempts ?? 0) >= gameNumber)
      }
      await waitFor(() => eve.service.getGameSummary(game.gameId)?.status === 'completed')
      const completed = alice.service.getGameSummary(game.gameId)!
      expect(completed.result).toMatchObject({ outcome: 'win', reason: 'final', detail: 'Final 3–0' })
      expect(completed.result?.winnerPubkeys).toEqual([bob.client.pk])
      const finalCoin = (alice.service.getGameState(game.gameId)?.coin as any)
      expect(finalCoin.phase).toBe('completed')
      expect(finalCoin.final).toMatchObject({
        active: false,
        round: 3,
        attempts: 3,
        target: 3,
        wins: { [bob.client.pk]: 3, [dave.client.pk]: 0 },
      })
      expect(finalCoin.ranking.map((e: any) => [e.pubkey, e.position, e.reason])).toEqual([
        [alice.client.pk, 1, 'correct'],
        [carol.client.pk, 2, 'correct'],
        [bob.client.pk, 3, 'final-winner'],
        [dave.client.pk, 4, 'final-loser'],
      ])
      expect(finalCoin.history).toHaveLength(5)
      // Spectator converges to identical final state/hash and never sees private reveal data in public snapshot.
      await eve.service.refreshGame(game.gameId)
      expect(eve.service.getGameState(game.gameId)?.lastStateHash).toBe(alice.service.getGameState(game.gameId)?.lastStateHash)
      expect((eve.service.getGameState(game.gameId) as any).privateHand).toBeUndefined()
      expect(eve.service.getCoinGuessAvailability(game.gameId).taken).toEqual([])
      expect((alice.service.getGameState(game.gameId)?.coin as any).lastResolved.total).toBe(2)

      // Reload after completion from relays only reconstructs identical final ranking/history/final score.
      bob.stop()
      ;(globalThis as { localStorage?: Storage }).localStorage?.clear()
      const bob2 = reloadHarness(bob)
      extra.push(bob2)
      await flush(50)
      await bob2.service.refreshGame(game.gameId)
      const reloaded = bob2.service.getGameSummary(game.gameId)!
      expect(reloaded.status).toBe('completed')
      expect(bob2.service.getGameState(game.gameId)?.lastStateHash).toBe(alice.service.getGameState(game.gameId)?.lastStateHash)
      expect(reloaded.detail.coin?.finalWins).toEqual({ [bob.client.pk]: 3, [dave.client.pk]: 0 })
      expect((bob2.service.getGameState(game.gameId)?.coin as any).ranking.map((e: any) => [e.pubkey, e.position])).toEqual([
        [alice.client.pk, 1],
        [carol.client.pk, 2],
        [bob.client.pk, 3],
        [dave.client.pk, 4],
      ])
    } finally {
      for (const c of extra) c.stop()
      for (const c of clients) c.stop()
    }
  }, 30_000)

  it('recovers mid-round coin choices from self-wraps, pauses for disconnected players and reconstructs a 2–2 final duel before game 5', async () => {
    const { hub, clients } = await setupClients(4)
    const [alice, bob, carol, eve] = clients
    const extra: Harness[] = []
    try {
      const game = await alice.service.createGame({
        gameType: 'moedinha',
        title: 'Recovery Moedinha',
        minPlayers: 3,
        maxPlayers: 3,
      })
      await joinReadyAll([alice, bob, carol], game.gameId, alice)
      await flush(30)

      // Alice submits her private coin choice, then reloads from relays only (localStorage cleared).
      await alice.service.submitCoinCommit(game.gameId, 1)
      await flush(30)
      expect(bob.service.getGameSummary(game.gameId)?.detail.coin?.committedCount).toBe(1)
      expect(bob.service.getGameSummary(game.gameId)?.detail.coin?.phase).toBe('committing')
      alice.stop()
      ;(globalThis as { localStorage?: Storage }).localStorage?.clear()
      const alice2 = reloadHarness(alice)
      extra.push(alice2)
      await flush(50)
      await alice2.service.refreshGame(game.gameId)
      expect(alice2.service.getMyCoinChoice(game.gameId).coins).toBe(1)
      expect(alice2.service.getMyCoinChoice(game.gameId).committed).toBe(true)
      expect(JSON.stringify(alice2.service.getGameState(game.gameId)?.coin)).not.toContain('"coins":1')

      // Bob disconnects (stops service) before committing; game pauses deterministically without advancing.
      bob.stop()
      await flush(40)
      expect(alice2.service.getGameSummary(game.gameId)?.detail.coin?.phase).toBe('committing')
      expect(alice2.service.getGameSummary(game.gameId)?.detail.coin?.committedCount).toBe(1)
      const bob2 = reloadHarness(bob)
      extra.push(bob2)
      await flush(40)
      await bob2.service.refreshGame(game.gameId)
      await bob2.service.submitCoinCommit(game.gameId, 2)
      await carol.service.submitCoinCommit(game.gameId, 3)
      await flush(20)
      expect(alice2.service.getGameSummary(game.gameId)?.detail.coin?.phase).toBe('guessing')

      // Carol disconnects during guessing (after committing her coins); partial guesses pause the round.
      carol.stop()
      await flush(30)
      await alice2.service.submitCoinGuess(game.gameId, 4)
      await bob2.service.submitCoinGuess(game.gameId, 5)
      await flush(80)
      expect(alice2.service.getGameSummary(game.gameId)?.detail.coin).toMatchObject({ phase: 'guessing', guessCount: 2 })
      expect(hub.events.filter((e) => e.kind === KINDS.GAME_ACTION && e.content.includes('"actionType":"coin-reveal"'))).toHaveLength(0)
      // Reconnect Carol from relays only (localStorage cleared): own coin secret recovers; she submits the final room guess.
      ;(globalThis as { localStorage?: Storage }).localStorage?.clear()
      const carolGuess2 = reloadHarness(carol)
      extra.push(carolGuess2)
      await flush(50)
      await carolGuess2.service.refreshGame(game.gameId)
      expect(carolGuess2.service.getMyCoinChoice(game.gameId).coins).toBe(3)
      expect(carolGuess2.service.getMyCoinChoice(game.gameId).committed).toBe(true)
      // Round 1 total 6; nobody guesses correctly (4, 5, 7) -> nobody leaves, next round starts.
      await carolGuess2.service.submitCoinGuess(game.gameId, 7)
      await waitFor(() => (alice2.service.getGameSummary(game.gameId)?.detail.coin?.roundNumber ?? 0) === 2)
      const afterNoCorrect = (alice2.service.getGameState(game.gameId)?.coin as any)
      expect(afterNoCorrect.history[0]).toMatchObject({ total: 6, correctPubkey: null, winnerPubkey: null })
      expect(afterNoCorrect.ranking).toEqual([])
      expect(afterNoCorrect.activePubkeys).toEqual([alice.client.pk, bob.client.pk, carol.client.pk])
      expect(afterNoCorrect.lastResolved.correctPubkey).toBeNull()

      // Round 2 (0..3 coins): total 3, Alice guesses correctly -> 1st place; Bob/Carol enter final duel.
      await alice2.service.submitCoinCommit(game.gameId, 0)
      await bob2.service.submitCoinCommit(game.gameId, 1)
      await carolGuess2.service.submitCoinCommit(game.gameId, 2)
      await flush(20)
      await alice2.service.submitCoinGuess(game.gameId, 3)
      await bob2.service.submitCoinGuess(game.gameId, 0)
      await carolGuess2.service.submitCoinGuess(game.gameId, 1)
      await waitFor(() => alice2.service.getGameSummary(game.gameId)?.status === 'final')
      const finalCoin = (alice2.service.getGameState(game.gameId)?.coin as any)
      expect(finalCoin.ranking).toEqual([
        { pubkey: alice.client.pk, position: 1, reason: 'correct', roundNumber: 2, finalRound: null, finalScore: null },
      ])
      expect(finalCoin.activePubkeys).toEqual([bob.client.pk, carol.client.pk])
      expect(finalCoin.final).toMatchObject({ active: true, round: 1, attempts: 0, target: 3, wins: { [bob.client.pk]: 0, [carol.client.pk]: 0 } })

      const playFinal = async (
        bobCoins: number,
        carolCoins: number,
        bobGuess: number,
        carolGuess: number,
        expectAttempt: number,
      ): Promise<void> => {
        await bob2.service.submitCoinCommit(game.gameId, bobCoins)
        await carolGuess2.service.submitCoinCommit(game.gameId, carolCoins)
        await flush(20)
        await bob2.service.submitCoinGuess(game.gameId, bobGuess)
        await carolGuess2.service.submitCoinGuess(game.gameId, carolGuess)
        await waitFor(() => (alice2.service.getGameSummary(game.gameId)?.detail.coin?.finalAttempts ?? 0) >= expectAttempt)
      }

      // Game 1: Bob wins 1–0.
      await playFinal(1, 1, 2, 3, 1)
      // Game 2: Carol wins 1–1.
      await playFinal(0, 0, 1, 0, 2)
      // Game 3: Bob wins 2–1.
      await playFinal(1, 0, 1, 2, 3)
      // Game 4: Carol wins 2–2.
      await playFinal(0, 1, 0, 1, 4)
      expect(alice2.service.getGameSummary(game.gameId)?.detail.coin?.finalWins).toEqual({
        [bob.client.pk]: 2,
        [carol.client.pk]: 2,
      })
      expect(alice2.service.getGameSummary(game.gameId)?.detail.coin).toMatchObject({
        finalActive: true,
        finalRound: 5,
        finalAttempts: 4,
      })

      // Carol reloads again at 2–2 from relays only; her client reconstructs the final score and can finish game 5.
      carolGuess2.stop()
      ;(globalThis as { localStorage?: Storage }).localStorage?.clear()
      const carol2 = reloadHarness(carolGuess2)
      extra.push(carol2)
      await flush(50)
      await carol2.service.refreshGame(game.gameId)
      expect(carol2.service.getGameSummary(game.gameId)?.detail.coin).toMatchObject({
        finalActive: true,
        finalRound: 5,
        finalAttempts: 4,
        finalWins: { [bob.client.pk]: 2, [carol.client.pk]: 2 },
      })
      // Game 5: Bob wins 3–2 -> series winner penultimate (2nd of 3); Carol last (3rd).
      await bob2.service.submitCoinCommit(game.gameId, 1)
      await carol2.service.submitCoinCommit(game.gameId, 1)
      await flush(20)
      await bob2.service.submitCoinGuess(game.gameId, 2)
      await carol2.service.submitCoinGuess(game.gameId, 3)
      await waitFor(() => alice2.service.getGameSummary(game.gameId)?.status === 'completed')
      const completed = alice2.service.getGameSummary(game.gameId)!
      expect(completed.result).toMatchObject({ outcome: 'win', reason: 'final', detail: 'Final 3–2' })
      expect(completed.result?.winnerPubkeys).toEqual([bob.client.pk])
      const completedCoin = (alice2.service.getGameState(game.gameId)?.coin as any)
      expect(completedCoin.final).toMatchObject({
        active: false,
        round: 5,
        attempts: 5,
        wins: { [bob.client.pk]: 3, [carol.client.pk]: 2 },
      })
      expect(completedCoin.ranking.map((e: any) => [e.pubkey, e.position, e.reason])).toEqual([
        [alice.client.pk, 1, 'correct'],
        [bob.client.pk, 2, 'final-winner'],
        [carol.client.pk, 3, 'final-loser'],
      ])
      expect(completedCoin.history.filter((h: any) => h.finalRound !== null)).toHaveLength(5)
      expect(completedCoin.history.filter((h: any) => h.finalRound !== null).map((h: any) => h.finalRound)).toEqual([1, 2, 3, 4, 5])

      // Eve spectator converges and never receives private wraps/secrets.
      await eve.service.refreshGame(game.gameId)
      expect(eve.service.getGameState(game.gameId)?.lastStateHash).toBe(alice2.service.getGameState(game.gameId)?.lastStateHash)
      expect(eve.service.getMyCoinChoice(game.gameId).coins).toBeNull()
      expect(eve.service.getCoinGuessAvailability(game.gameId).taken).toEqual([])
      for (const wrap of hub.events.filter((e) => e.kind === KINDS.GIFT_WRAP)) {
        expect(unwrapGamePrivateRumor(wrap, eve.client.sk)).toBeNull()
      }
    } finally {
      for (const c of extra) c.stop()
      for (const c of clients) c.stop()
    }
  }, 30_000)
})
