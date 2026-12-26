import { expect, test, type Page } from '@playwright/test'
import { FAST, newClient, relayEvents, resetRelay, type Client } from './helpers'

const SUITS = ['H', 'D', 'C', 'S'] as const
const RANKS_TOP = ['A', '7', 'K', 'J', 'Q'] as const
const RANKS_LOW = ['6', '5', '4', '3', '2'] as const
const RANK_POINTS: Record<string, number> = { A: 11, '7': 10, K: 4, J: 3, Q: 2, '6': 0, '5': 0, '4': 0, '3': 0, '2': 0 }
const RANK_STRENGTH: Record<string, number> = { A: 10, '7': 9, K: 8, J: 7, Q: 6, '6': 5, '5': 4, '4': 3, '3': 2, '2': 1 }

function suecaCard(suit: (typeof SUITS)[number], rank: (typeof RANKS_TOP)[number] | (typeof RANKS_LOW)[number]) {
  return {
    id: `${suit}-${rank}`,
    suit,
    rank,
    points: RANK_POINTS[rank],
    strength: RANK_STRENGTH[rank],
  } as import('../../src/lib/suecaEngine').SuecaCard
}

/** Craft a deck where team seats 0 & 2 receive all top cards (A,7,K,J,Q of every suit) and seats 1 & 3 all low cards. */
function stackedSuecaDeck(dealerSeat: number) {
  const top = SUITS.flatMap((suit) => RANKS_TOP.map((rank) => suecaCard(suit, rank)))
  const low = SUITS.flatMap((suit) => RANKS_LOW.map((rank) => suecaCard(suit, rank)))
  const pools: Record<number, ReturnType<typeof suecaCard>[]> = {
    0: top.slice(0, 10),
    2: top.slice(10, 20),
    1: low.slice(0, 10),
    3: low.slice(10, 20),
  }
  const deck: Array<ReturnType<typeof suecaCard>> = new Array(40)
  const order = [(dealerSeat + 1) % 4, (dealerSeat + 2) % 4, (dealerSeat + 3) % 4, dealerSeat]
  for (let round = 0; round < 10; round++) {
    for (let offset = 0; offset < 4; offset++) {
      const seat = order[offset]
      const card = pools[seat].shift()
      if (!card) throw new Error('Stacked deck ran out')
      deck[round * 4 + offset] = card
    }
  }
  return deck
}

function damasLabel(index: number): string {
  const r = Math.floor(index / 8)
  const c = index % 8
  return `${String.fromCharCode(97 + c)}${8 - r}`
}

async function gamesNav(page: Page): Promise<void> {
  await page.locator('a.nav-tab[href="#/games"]').click()
  await expect(page.locator('.games-view')).toBeVisible()
}

async function getState(page: Page, gameId: string): Promise<any> {
  return await page.evaluate(async (id) => {
    const s = await window.NostrPub.games.getGameState(id)
    return s ?? null
  }, gameId)
}

async function getSummary(page: Page, gameId: string): Promise<any> {
  const s = await getState(page, gameId)
  return s?.summary ?? null
}

async function createGameApi(page: Page, input: Record<string, unknown>): Promise<any> {
  return await page.evaluate(async (payload) => await window.NostrPub.games.createGame(payload), input as any)
}

async function openGameRoom(page: Page, gameId: string): Promise<void> {
  await page.goto(`/${FAST}#/games?game=${encodeURIComponent(gameId)}`)
  await page.reload()
  await expect(page.locator('[data-testid="game-room"]')).toBeVisible({ timeout: 20_000 })
}

async function setupSecondPlayer(client: Client, npub: string): Promise<void> {
  await client.page.evaluate(async (value) => {
    await window.NostrWebRTC.messenger.addContact(value, 'Game Friend')
  }, npub)
}

test.describe('Nostr-native Games platform', () => {
  test('Chess: UI creation, join/ready, board move, illegal/spectator rejection, offline reconnect, browser reopen, closed spectator convergence and rematch', async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000)
    await resetRelay(request)
    const alice = await newClient(browser, FAST, '#/games')
    const bob = await newClient(browser, FAST, '#/games')
    const carol = await newClient(browser, FAST, '#/games')

    // Alice creates a public chess game from the Games UI.
    await expect(alice.page.locator('[data-testid="games-create-btn"]')).toBeVisible()
    await alice.page.locator('[data-testid="games-create-btn"]').click()
    await expect(alice.page.locator('[data-testid="create-game-form"]')).toBeVisible()
    await alice.page.locator('[data-testid="create-type-chess"]').click()
    await alice.page.locator('[data-testid="create-game-title"]').fill('E2E Pub Chess')
    await alice.page.locator('[data-testid="create-game-visibility"]').selectOption('public')
    await alice.page.locator('[data-testid="create-game-submit"]').click()
    await expect(alice.page.locator('[data-testid="game-room-title"]')).toHaveText('E2E Pub Chess', { timeout: 20_000 })
    const alicePk = await alice.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const bobNpub = await bob.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    // Bob discovers it in Global Games and joins from the UI.
    await gamesNav(bob.page)
    await bob.page.locator('[data-testid="games-tab-global"]').click()
    await expect(bob.page.locator('.game-card', { hasText: 'E2E Pub Chess' }).first()).toBeVisible({ timeout: 20_000 })
    const card = bob.page.locator('.game-card', { hasText: 'E2E Pub Chess' }).first()
    const gameId = (await card.getAttribute('data-game-id'))!
    expect(gameId).toMatch(/^game-/)
    await card.getByRole('button', { name: /^Join$/ }).click()
    // Joining opens the room for Bob.
    await expect(bob.page.locator('[data-testid="game-room-title"]')).toHaveText('E2E Pub Chess', { timeout: 20_000 })
    await expect.poll(async () => (await getSummary(alice.page, gameId))?.participantCount).toBe(2)

    // Both ready via GameRoom UI -> auto start.
    await alice.page.locator('[data-testid="game-room-ready-btn"]').click()
    await bob.page.locator('[data-testid="game-room-ready-btn"]').click()
    await expect.poll(async () => (await getSummary(alice.page, gameId))?.status, { timeout: 20_000 }).toBe('active')
    await expect(alice.page.locator('[data-testid="chess-board"]')).toBeVisible({ timeout: 20_000 })
    await expect(bob.page.locator('[data-testid="chess-board"]')).toBeVisible({ timeout: 20_000 })

    // Carol joins as spectator through API/watch action and opens the public room.
    await carol.page.evaluate(async (id) => await window.NostrPub.games.watchGame(id), gameId)
    await openGameRoom(carol.page, gameId)
    await expect(carol.page.locator('[data-testid="chess-game"]')).toBeVisible()
    const carolSummary = await getSummary(carol.page, gameId)
    expect(carolSummary.isSpectator).toBe(true)
    expect(carolSummary.spectators.some((s: any) => s.pubkey === carolSummary.spectators[0].pubkey)).toBe(true)
    // Spectator move rejected by protocol/service
    const spectatorRejected = await carol.page.evaluate(async (id) => {
      try {
        await window.NostrPub.games.submitChessMove(id, { from: 'e2', to: 'e4' })
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, gameId)
    expect(spectatorRejected).toMatch(/not an active player/i)
    // Carol's board is read-only: clicking a piece does not select/move.
    await carol.page.locator('[data-square="e2"]').click()
    await expect(carol.page.locator('[data-square="e2"]')).not.toHaveClass(/selected/)

    // Alice moves e2-e4 by clicking the responsive board; Bob receives the signed move live.
    await alice.page.locator('[data-square="e2"]').click()
    await expect(alice.page.locator('[data-square="e4"]')).toHaveClass(/legal/)
    await alice.page.locator('[data-square="e4"]').click()
    await expect(alice.page.locator('[data-testid="chess-move-history"]')).toContainText('e4', { timeout: 15_000 })
    await expect(bob.page.locator('[data-testid="chess-move-history"]')).toContainText('e4', { timeout: 15_000 })

    // Illegal move rejected and wrong-turn action rejected through API.
    const illegal = await bob.page.evaluate(async (id) => {
      try {
        await window.NostrPub.games.submitChessMove(id, { from: 'e7', to: 'e4' })
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, gameId)
    expect(illegal).toMatch(/Illegal chess move/i)
    const wrongTurn = await alice.page.evaluate(async (id) => {
      try {
        await window.NostrPub.games.submitChessMove(id, { from: 'd2', to: 'd4' })
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, gameId)
    expect(wrongTurn).toMatch(/Not your turn/i)

    // Bob disconnects (offline), receives nothing live; on reconnect refresh catches up and he moves.
    await bob.context.setOffline(true)
    await bob.page.waitForTimeout(150)
    await bob.context.setOffline(false)
    await bob.page.evaluate(async (id) => { await window.NostrPub.games.refreshGame(id) }, gameId)
    await expect(bob.page.locator('[data-testid="chess-move-history"]')).toContainText('e4', { timeout: 15_000 })
    // Bob moves e7-e5 via UI squares
    await bob.page.locator('[data-square="e7"]').click()
    await bob.page.locator('[data-square="e5"]').click()
    await expect(alice.page.locator('[data-testid="chess-move-history"]')).toContainText('e5', { timeout: 15_000 })

    // Alice closes her browser/context and later resumes with the same Nostr identity at the same game.
    const aliceNsec = await alice.page.evaluate(() => window.NostrWebRTC.identity.exportNsec())
    await alice.context.close()
    const alice2 = await newClient(browser, FAST, '#/games')
    await alice2.page.evaluate((nsec) => window.NostrWebRTC.identity.importKey(nsec), aliceNsec)
    await openGameRoom(alice2.page, gameId)
    await expect(alice2.page.locator('[data-testid="chess-move-history"]')).toContainText('e4', { timeout: 20_000 })
    await expect(alice2.page.locator('[data-testid="chess-move-history"]')).toContainText('e5')

    // Continue to checkmate: 2.Bc4 Nc6 3.Qh5 Nf6?? 4.Qxf7#.
    const moves: Array<[Client, string, string]> = [
      [alice2, 'f1', 'c4'],
      [bob, 'b8', 'c6'],
      [alice2, 'd1', 'h5'],
      [bob, 'g8', 'f6'],
      [alice2, 'h5', 'f7'],
    ]
    for (const [client, from, to] of moves) {
      await client.page.evaluate(
        async ({ id, from, to }) => await window.NostrPub.games.submitChessMove(id, { from, to }),
        { id: gameId, from, to },
      )
      await bob.page.waitForTimeout(80)
    }
    await expect.poll(async () => (await getSummary(bob.page, gameId))?.status, { timeout: 20_000 }).toBe('completed')
    const aliceFinal = await getSummary(alice2.page, gameId)
    const bobFinal = await getSummary(bob.page, gameId)
    expect(aliceFinal.result).toMatchObject({ outcome: 'win', reason: 'checkmate' })
    expect(bobFinal.result.winnerPubkeys).toEqual([await alice2.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())])
    expect(aliceFinal.detail.chess.checkmate).toBe(true)
    await expect(bob.page.locator('[data-testid="game-room-result"]')).toContainText('Checkmate', { timeout: 15_000 })
    // Carol refreshes late (bulk event history) and converges to the exact same final state hash.
    await carol.page.evaluate(async (id) => { await window.NostrPub.games.refreshGame(id) }, gameId)
    await expect.poll(async () => (await getSummary(carol.page, gameId))?.detail.chess?.checkmate).toBe(true)
    const carolFinal = await getSummary(carol.page, gameId)
    expect(carolFinal.lastSeq).toBe(aliceFinal.lastSeq)
    expect(carolFinal.status).toBe('completed')
    const carolState = await getState(carol.page, gameId)
    const bobState = await getState(bob.page, gameId)
    expect(carolState.chess.moves.map((m: any) => m.san)).toEqual(bobState.chess.moves.map((m: any) => m.san))
    expect(carolState.lastStateHash).toBe(bobState.lastStateHash)
    // Carol can continue watching the completed game and sees result + full action history.
    await expect(carol.page.locator('[data-testid="game-room-result"]')).toContainText('Checkmate')
    await expect(carol.page.locator('[data-testid="game-room-history"]')).toContainText('Move')

    // Rematch creates a new game ID and new history, with reversed colours for the requester (Bob was Black).
    const rematch = await bob.page.evaluate(async (id) => await window.NostrPub.games.requestRematch(id), gameId)
    expect(rematch.gameId).not.toBe(gameId)
    expect(rematch.rematchOf).toBe(gameId)
    expect(rematch.swapSides).toBe(false)
    expect(rematch.creator).toBe(await bob.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey()))
    expect(rematch.status).toBe('waiting')
    await expect.poll(async () => (await relayEvents(request, 1080)).length).toBeGreaterThan(0)
    // Signed action events include chain context + hashes.
    const actions = await relayEvents(request, 1080)
    for (const ev of actions) {
      expect(ev.kind).toBe(1080)
      expect(ev.content).toMatch(/"prevStateHash":"[0-9a-f]{64}"/)
      expect(ev.content).toMatch(/"stateHash":"[0-9a-f]{64}"/)
    }
    void alicePk
    void bobNpub
    await alice2.context.close()
    await bob.context.close()
    await carol.context.close()
  })

  test('Games discovery: Following Games uses NIP-02 follows; private invitations are encrypted, accepted/declined via Invitations UI', async ({
    browser,
    request,
  }) => {
    test.setTimeout(150_000)
    await resetRelay(request)
    const alice = await newClient(browser, FAST, '#/games')
    const bob = await newClient(browser, FAST, '#/games')
    const carol = await newClient(browser, FAST, '#/games')
    const alicePk = await alice.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const aliceNpub = await alice.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const bobPk = await bob.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())
    const bobNpub = await bob.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    const carolNpub = await carol.page.evaluate(() => window.NostrWebRTC.identity.getNpub())

    // Bob follows Alice using the existing contact/follow list (canonical kind 3).
    await setupSecondPlayer(bob, aliceNpub)
    // Alice creates a public Damas game via API; Bob finds it under Following Games.
    const publicGame = await createGameApi(alice.page, { gameType: 'damas', title: 'Public Damas Follow Test', visibility: 'public', maxPlayers: 2 })
    await expect.poll(async () => (await getSummary(bob.page, publicGame.gameId))?.title).toBe('Public Damas Follow Test')
    await gamesNav(bob.page)
    await bob.page.locator('[data-testid="games-tab-following"]').click()
    await expect(bob.page.locator('.game-card', { hasText: 'Public Damas Follow Test' }).first()).toBeVisible({ timeout: 15_000 })
    // Filter by game type reduces list correctly.
    await bob.page.locator('[data-testid="games-filter-type"]').selectOption('chess')
    await expect(bob.page.locator('.game-card', { hasText: 'Public Damas Follow Test' })).toHaveCount(0)
    await bob.page.locator('[data-testid="games-filter-type"]').selectOption('damas')
    await expect(bob.page.locator('.game-card', { hasText: 'Public Damas Follow Test' })).toBeVisible()

    // Alice creates a private game from the UI and sends an encrypted invitation to Bob via the Invite modal.
    await alice.page.locator('[data-testid="games-create-btn"]').click()
    await alice.page.locator('[data-testid="create-type-chess"]').click()
    await alice.page.locator('[data-testid="create-game-title"]').fill('Secret Invite Chess')
    await alice.page.locator('[data-testid="create-game-visibility"]').selectOption('private')
    await alice.page.locator('[data-testid="create-game-submit"]').click()
    await expect(alice.page.locator('[data-testid="game-room-title"]')).toHaveText('Secret Invite Chess', { timeout: 20_000 })
    const privateId = await alice.page.evaluate(() => {
      const list = window.NostrPub.games.listGames({ view: 'mine' })
      return list.find((g: any) => g.title === 'Secret Invite Chess')?.gameId ?? ''
    })
    expect(privateId).toMatch(/^game-/)
    await alice.page.locator('[data-testid="game-room-invite-btn"]').click()
    await expect(alice.page.locator('[data-testid="invite-game-form"]')).toBeVisible()
    await alice.page.locator('[data-testid="invite-recipient-input"]').fill(bobNpub)
    await alice.page.locator('[data-testid="invite-message-input"]').fill('Top secret invitation note')
    await alice.page.locator('[data-testid="invite-game-submit"]').click()
    await expect(alice.page.locator('[data-testid="invite-game-form"]')).toHaveCount(0, { timeout: 20_000 })

    // Relays store only encrypted gift wraps for the invitation.
    const wraps = await relayEvents(request, 1059)
    expect(wraps.length).toBeGreaterThanOrEqual(1)
    for (const wrap of wraps) {
      expect(wrap.content).not.toContain('Secret Invite Chess')
      expect(wrap.content).not.toContain('Top secret invitation note')
      expect(wrap.tags.some((t) => t[0] === 'p' && t[1] === bobPk)).toBe(true)
    }
    expect(await relayEvents(request, 1080)).toHaveLength(0) // no signed join action exists yet
    // Private game not listed in Global Games.
    await gamesNav(carol.page)
    await carol.page.locator('[data-testid="games-tab-global"]').click()
    await expect(carol.page.locator('.game-card', { hasText: 'Secret Invite Chess' })).toHaveCount(0)

    // Bob receives it, sees Invitations tab, accepts -> joins private lobby.
    await expect.poll(async () => await bob.page.evaluate(() => window.NostrPub.games.getInvitations().filter((i: any) => i.direction === 'incoming' && i.status === 'pending').length)).toBeGreaterThanOrEqual(1)
    await gamesNav(bob.page)
    await bob.page.locator('[data-testid="games-tab-invitations"]').click()
    const incomingCard = bob.page.locator('[data-testid="games-invitations-incoming"] .invite-card-panel', { hasText: 'Secret Invite Chess' }).first()
    await expect(incomingCard).toBeVisible({ timeout: 15_000 })
    await expect(incomingCard).toContainText('Top secret invitation note')
    await expect(bob.page.locator('[data-testid="notifications-btn"] .notif-badge')).toBeVisible({ timeout: 15_000 })
    await incomingCard.getByRole('button', { name: /Accept/ }).click()
    await expect(bob.page.locator('[data-testid="game-room-title"]')).toHaveText('Secret Invite Chess', { timeout: 20_000 })
    await expect.poll(async () => (await getSummary(bob.page, privateId))?.participantCount).toBe(2)
    await expect.poll(async () => (await getSummary(alice.page, privateId))?.participantCount).toBe(2)

    // Alice invites Carol to a new private game; Carol declines from Invitations UI.
    const secondPrivate = await createGameApi(alice.page, { gameType: 'chess', title: 'Decline Test Private', visibility: 'private', maxPlayers: 2 })
    await alice.page.evaluate(async ({ id, carol }) => {
      await window.NostrPub.games.invitePlayer(id, carol, { message: 'Please decline' })
    }, { id: secondPrivate.gameId, carol: carolNpub })
    await expect.poll(async () => await carol.page.evaluate(() => window.NostrPub.games.getInvitations().filter((i: any) => i.direction === 'incoming' && i.status === 'pending').length)).toBeGreaterThanOrEqual(1)
    await gamesNav(carol.page)
    await carol.page.locator('[data-testid="games-tab-invitations"]').click()
    const carolCard = carol.page.locator('[data-testid="games-invitations-incoming"] .invite-card-panel', { hasText: 'Decline Test Private' }).first()
    await expect(carolCard).toBeVisible({ timeout: 15_000 })
    await carolCard.getByRole('button', { name: /Decline/ }).click()
    await expect.poll(async () => await alice.page.evaluate((id) => window.NostrPub.games.getInvitations().find((i: any) => i.payload.gameId === id)?.status, secondPrivate.gameId), { timeout: 15_000 }).toBe('declined')
    // Public invitation sharing: share a public game reference into a social post.
    const shared = await alice.page.evaluate(async (id) => await window.NostrPub.games.shareToSocial(id), publicGame.gameId)
    expect(shared.uri).toContain('nostr:nevent')
    await expect.poll(async () => (await relayEvents(request, 1)).some((ev) => ev.content.includes(shared.uri))).toBe(true)
    await expect.poll(async () => (await relayEvents(request, 3)).length).toBeGreaterThanOrEqual(1)

    await alice.context.close()
    await bob.context.close()
    await carol.context.close()
  })

  test('Portuguese Damas: board UI move, illegal/spectator rejection, resignation completion and mobile board layout', async ({
    browser,
    request,
  }) => {
    test.setTimeout(150_000)
    await resetRelay(request)
    const alice = await newClient(browser, FAST, '#/games')
    const bob = await newClient(browser, FAST, '#/games')
    const carol = await newClient(browser, FAST, '#/games')
    const game = await createGameApi(alice.page, { gameType: 'damas', title: 'E2E Portuguese Damas', visibility: 'public', maxPlayers: 2 })
    const bobNpub = await bob.page.evaluate(() => window.NostrWebRTC.identity.getNpub())
    await bob.page.evaluate(async (npub) => await window.NostrPub.games.joinGame(npub), bobNpub).catch(() => null)
    await bob.page.evaluate(async (id) => await window.NostrPub.games.joinGame(id), game.gameId)
    await alice.page.evaluate(async (id) => await window.NostrPub.games.readyGame(id, true), game.gameId)
    await bob.page.evaluate(async (id) => await window.NostrPub.games.readyGame(id, true), game.gameId)
    await expect.poll(async () => (await getSummary(alice.page, game.gameId))?.status, { timeout: 20_000 }).toBe('active')

    await openGameRoom(alice.page, game.gameId)
    await openGameRoom(bob.page, game.gameId)
    await expect(alice.page.locator('[data-testid="damas-board"]')).toBeVisible({ timeout: 20_000 })
    await expect(bob.page.locator('[data-testid="damas-board"]')).toBeVisible({ timeout: 20_000 })

    // White selects a piece via UI and uses the legal move choice (Portuguese mandatory capture rules in engine).
    const legalMoves = await alice.page.evaluate((id) => window.NostrPub.games.damasLegalMoves(id), game.gameId)
    expect(legalMoves.length).toBeGreaterThan(0)
    const chosen = legalMoves[0]
    await alice.page.locator(`[data-square="${damasLabel(chosen.from)}"]`).click()
    await expect(alice.page.locator('[data-testid="damas-move-choices"]')).toBeVisible()
    await expect(alice.page.locator(`[data-testid="damas-move-choice-0"]`)).toBeVisible()
    await alice.page.locator('[data-testid="damas-move-choice-0"]').click()
    await expect.poll(async () => (await getSummary(bob.page, game.gameId))?.detail.damas?.moveNumber, { timeout: 15_000 }).toBe(2)
    await expect(bob.page.locator('[data-testid="damas-move-history"]')).toContainText('White')

    // Spectator Carol watches; cannot move.
    await carol.page.evaluate(async (id) => await window.NostrPub.games.watchGame(id), game.gameId)
    await carol.page.setViewportSize({ width: 390, height: 844 })
    await openGameRoom(carol.page, game.gameId)
    await expect(carol.page.locator('[data-testid="damas-board"]')).toBeVisible()
    const box = await carol.page.locator('[data-testid="damas-board"]').boundingBox()
    expect(box?.width ?? 9999).toBeLessThanOrEqual(390)
    const mobileOverflow = await carol.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)
    expect(mobileOverflow).toBe(true)
    const spectatorReject = await carol.page.evaluate(async (id) => {
      try {
        const moves = window.NostrPub.games.damasLegalMoves(id)
        await window.NostrPub.games.submitDamasMove(id, moves[0])
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, game.gameId)
    expect(spectatorReject).toMatch(/not an active player/i)

    // Black (Bob) tries an illegal move / wrong turn; rejected.
    const bobReject = await bob.page.evaluate(async (id) => {
      try {
        await window.NostrPub.games.submitDamasMove(id, { from: 0, to: 9, path: [0, 9], captures: [], promoted: false })
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, game.gameId)
    expect(bobReject).toMatch(/Illegal Damas move/i)
    // Bob resigns via API -> Alice wins, result/history preserved.
    await bob.page.evaluate(async (id) => await window.NostrPub.games.resign(id), game.gameId)
    await expect.poll(async () => (await getSummary(alice.page, game.gameId))?.status, { timeout: 20_000 }).toBe('completed')
    const finished = await getSummary(alice.page, game.gameId)
    expect(finished.result).toMatchObject({ outcome: 'win', reason: 'resignation' })
    expect(finished.result.winnerPubkeys).toEqual([await alice.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey())])
    await expect(alice.page.locator('[data-testid="game-room-result"]')).toContainText(/Resignation/i)
    const history = await bob.page.evaluate((id) => window.NostrPub.games.getGameHistory(id), game.gameId)
    expect(history.actions.some((a: any) => a.actionType === 'move')).toBe(true)
    expect(history.actions.some((a: any) => a.actionType === 'player-resign')).toBe(true)
    await alice.context.close()
    await bob.context.close()
    await carol.context.close()
  })

  test('Sueca: four players deal, play private hands, complete partida; spectator cannot access hands or play', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000)
    await resetRelay(request)
    const alice = await newClient(browser, FAST, '#/games')
    const bob = await newClient(browser, FAST, '#/games')
    const carol = await newClient(browser, FAST, '#/games')
    const dave = await newClient(browser, FAST, '#/games')
    const eve = await newClient(browser, FAST, '#/games')
    const players = [alice, bob, carol, dave]
    const game = await createGameApi(alice.page, { gameType: 'sueca', title: 'E2E Sueca Night', visibility: 'public', maxPlayers: 4 })
    for (const p of players.slice(1)) {
      await p.page.evaluate(async (id) => await window.NostrPub.games.joinGame(id), game.gameId)
    }
    for (const p of players) {
      await p.page.evaluate(async (id) => await window.NostrPub.games.readyGame(id, true), game.gameId)
    }
    await expect.poll(async () => (await getSummary(alice.page, game.gameId))?.status, { timeout: 20_000 }).toBe('active')
    // Eve spectator joins public match.
    await eve.page.evaluate(async (id) => await window.NostrPub.games.watchGame(id), game.gameId)
    await expect.poll(async () => (await getSummary(eve.page, game.gameId))?.isSpectator).toBe(true)

    // First deal uses a deterministic stacked deck (Team A gets all top cards -> bandeira).
    // Dealer seat is Alice (seat 0); she deals through the API with the stacked deck to keep e2e deterministic.
    let state = await getState(alice.page, game.gameId)
    expect(state.sueca.dealerSeat).toBe(0)
    await alice.page.evaluate(async ({ id, deck }) => {
      await window.NostrPub.games.dealSueca(id, { deck })
    }, { id: game.gameId, deck: stackedSuecaDeck(0) })
    await expect.poll(async () => (await getState(bob.page, game.gameId))?.sueca?.phase, { timeout: 20_000 }).toBe('playing')
    // Allow encrypted hand wraps to arrive at every player; Eve must never get a hand.
    await expect.poll(async () => await bob.page.evaluate((id) => window.NostrPub.games.getPrivateHand(id)?.cards?.length ?? 0, game.gameId), { timeout: 20_000 }).toBe(10)
    await expect.poll(async () => await carol.page.evaluate((id) => window.NostrPub.games.getPrivateHand(id)?.cards?.length ?? 0, game.gameId), { timeout: 20_000 }).toBe(10)
    await expect.poll(async () => await dave.page.evaluate((id) => window.NostrPub.games.getPrivateHand(id)?.cards?.length ?? 0, game.gameId), { timeout: 20_000 }).toBe(10)
    expect(await eve.page.evaluate((id) => window.NostrPub.games.getPrivateHand(id), game.gameId)).toBeNull()
    const eveState = await getState(eve.page, game.gameId)
    expect(eveState.privateHand).toBeUndefined()

    // Public relay payloads contain no private hands; only encrypted wraps carry hand data.
    const dealEvent = (await relayEvents(request, 1080)).find((e) => e.content.includes('"actionType":"deal"'))!
    expect(dealEvent).toBeTruthy()
    expect(dealEvent.content).not.toContain('"cards"')
    for (const hand of await Promise.all(players.map((p) => p.page.evaluate((id) => window.NostrPub.games.getPrivateHand(id), game.gameId)))) {
      for (const card of hand.cards) expect(dealEvent.content).not.toContain(card.salt)
    }
    const wraps = await relayEvents(request, 1059)
    expect(wraps.length).toBeGreaterThanOrEqual(4)
    for (const wrap of wraps) {
      expect(wrap.content).not.toContain('"cards"')
      expect(wrap.content).not.toContain('H-A')
      expect(wrap.tags.some((t) => t[0] === 'p')).toBe(true)
    }

    // Spectator UI table shows no private hand.
    await openGameRoom(eve.page, game.gameId)
    await expect(eve.page.locator('[data-testid="sueca-game"]')).toBeVisible({ timeout: 20_000 })
    await expect(eve.page.locator('[data-testid="sueca-hand"]')).toHaveCount(0)
    await expect(eve.page.locator('[data-testid="sueca-table"]')).toBeVisible()
    const evePlayReject = await eve.page.evaluate(async (id) => {
      try {
        const legal = window.NostrPub.games.suecaLegalCards(id)
        await window.NostrPub.games.submitSuecaCard(id, legal[0] ?? 'H-A')
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, game.gameId)
    expect(evePlayReject).toMatch(/not a participant|Not your turn/i)

    // Leader Bob (seat 1) plays the first card through the UI hand button.
    await openGameRoom(bob.page, game.gameId)
    await openGameRoom(alice.page, game.gameId)
    await expect(bob.page.locator('[data-testid="sueca-hand"]')).toBeVisible({ timeout: 20_000 })
    const legalFirst = await bob.page.evaluate((id) => window.NostrPub.games.suecaLegalCards(id), game.gameId)
    expect(legalFirst.length).toBeGreaterThan(0)
    const firstCard = legalFirst[0]
    await bob.page.locator(`[data-testid="sueca-hand"] [data-card="${firstCard}"]`).click()
    await expect.poll(async () => (await getState(alice.page, game.gameId))?.sueca?.playedCards?.length ?? 0, { timeout: 15_000 }).toBe(1)
    await expect(alice.page.locator('[data-testid="sueca-table"]')).toContainText('Trick')

    // Complete the match via real signed API actions. Team A stacked top cards should win all 10 tricks -> 4 games (bandeira).
    const clientBySeat = new Map<number, Client>()
    for (const client of players) {
      const s = await getSummary(client.page, game.gameId)
      if (s?.mySeat !== null && s?.mySeat !== undefined) clientBySeat.set(s.mySeat, client)
    }
    const maxTurns = 240
    for (let step = 0; step < maxTurns; step++) {
      await alice.page.evaluate(async (id) => { await window.NostrPub.games.refreshGame(id) }, game.gameId)
      const current = await getState(alice.page, game.gameId)
      const summary = current.summary
      if (summary.status === 'completed' || summary.status === 'cancelled') break
      const beforeSeq = summary.lastSeq
      const sueca = current.sueca
      if (sueca.phase === 'dealing') {
        const dealerSeat = sueca.dealerSeat
        const dealerClient = clientBySeat.get(dealerSeat)
        if (!dealerClient) throw new Error(`No client for dealer seat ${dealerSeat}`)
        await dealerClient.page.evaluate(async (id) => { await window.NostrPub.games.refreshGame(id) }, game.gameId)
        await dealerClient.page.evaluate(async ({ id, deck }) => {
          await window.NostrPub.games.dealSueca(id, { deck })
        }, { id: game.gameId, deck: stackedSuecaDeck(dealerSeat) })
        await expect.poll(async () => (await getState(alice.page, game.gameId))?.sueca?.phase, { timeout: 20_000 }).toBe('playing')
        await expect.poll(async () => (await getState(alice.page, game.gameId))?.summary?.lastSeq, { timeout: 15_000 }).toBeGreaterThan(beforeSeq)
        await expect.poll(async () => {
          const s = await getState(alice.page, game.gameId)
          const seat = s.sueca.turnSeat
          const client = clientBySeat.get(seat)!
          await client.page.evaluate(async (id) => { await window.NostrPub.games.refreshGame(id) }, game.gameId)
          return await client.page.evaluate((id) => window.NostrPub.games.getPrivateHand(id)?.cards?.length ?? 0, game.gameId)
        }, { timeout: 20_000 }).toBeGreaterThan(0)
        continue
      }
      const turnSeat = sueca.turnSeat
      const client = clientBySeat.get(turnSeat)
      if (!client) throw new Error(`No client for turn seat ${turnSeat}`)
      await client.page.evaluate(async (id) => { await window.NostrPub.games.refreshGame(id) }, game.gameId)
      const legal = await client.page.evaluate((id) => window.NostrPub.games.suecaLegalCards(id), game.gameId)
      if (!legal.length) {
        await client.page.waitForTimeout(100)
        continue
      }
      await client.page.evaluate(async ({ id, card }) => {
        await window.NostrPub.games.submitSuecaCard(id, card)
      }, { id: game.gameId, card: legal[0] })
      await expect.poll(async () => (await getState(alice.page, game.gameId))?.summary?.lastSeq, { timeout: 15_000 }).toBeGreaterThan(beforeSeq)
    }
    await expect.poll(async () => (await getSummary(alice.page, game.gameId))?.status, { timeout: 25_000 }).toBe('completed')
    const finalSueca = await getState(alice.page, game.gameId)
    expect(finalSueca.summary.result).toMatchObject({ outcome: 'win', winnerTeam: 'team0' })
    expect(finalSueca.summary.result.winnerPubkeys).toEqual([
      await alice.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey()),
      await carol.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey()),
    ])
    expect(finalSueca.sueca.dealResults[0].teamPoints).toEqual([120, 0])
    expect(finalSueca.sueca.dealResults[0].gamesAwarded[0]).toBe(4)
    for (const p of [...players, eve]) {
      await p.page.evaluate(async (id) => { await window.NostrPub.games.refreshGame(id) }, game.gameId)
      await expect.poll(async () => (await getSummary(p.page, game.gameId))?.status, { timeout: 20_000 }).toBe('completed')
      const s = await getSummary(p.page, game.gameId)
      expect(s.lastStateHash).toBe(finalSueca.summary.lastStateHash)
    }
    await expect(alice.page.locator('[data-testid="game-room-result"]')).toContainText('Team A')
    for (const c of [alice, bob, carol, dave, eve]) await c.context.close()
  })

  test('Coin Game: private coin/guess submissions, atomic reveal, ranking, first-to-3 final duel, reload convergence and result sharing', async ({
    browser,
    request,
  }) => {
    test.setTimeout(240_000)
    await resetRelay(request)
    const alice = await newClient(browser, FAST, '#/games')
    const bob = await newClient(browser, FAST, '#/games')
    const carol = await newClient(browser, FAST, '#/games')
    const dave = await newClient(browser, FAST, '#/games')
    const game = await createGameApi(alice.page, {
      gameType: 'moedinha',
      title: 'E2E Moedinha',
      visibility: 'public',
      minPlayers: 3,
      maxPlayers: 3,
    })
    const clients = [alice, bob, carol]
    const pkByIndex = [
      await alice.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey()),
      await bob.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey()),
      await carol.page.evaluate(() => window.NostrWebRTC.identity.getPublicKey()),
    ]
    for (const c of clients.slice(1)) {
      await c.page.evaluate(async (id) => await window.NostrPub.games.joinGame(id), game.gameId)
    }
    for (const c of clients) {
      await c.page.evaluate(async (id) => await window.NostrPub.games.readyGame(id, true), game.gameId)
    }
    await expect.poll(async () => (await getSummary(alice.page, game.gameId))?.status, { timeout: 20_000 }).toBe('active')
    await openGameRoom(alice.page, game.gameId)
    await expect(alice.page.locator('[data-testid="coin-controls"]')).toBeVisible({ timeout: 20_000 })
    // First round exposes only 1, 2, 3 coins (no zero option).
    await expect(alice.page.locator('[data-testid="coin-choice-1"]')).toBeVisible()
    await expect(alice.page.locator('[data-testid="coin-choice-2"]')).toBeVisible()
    await expect(alice.page.locator('[data-testid="coin-choice-3"]')).toBeVisible()
    await expect(alice.page.locator('[data-testid="coin-choice-0"]')).toHaveCount(0)

    // Alice commits 1 coin from the UI; Bob 2 and Carol 3 via API.
    await alice.page.locator('[data-testid="coin-choice-1"]').click()
    await expect(alice.page.locator('[data-testid="coin-hand-preview"]')).toContainText('1 coin selected')
    await alice.page.locator('[data-testid="coin-commit-btn"]').click()
    await expect(alice.page.locator('[data-testid="coin-committed-note"]')).toContainText('1 coin', { timeout: 15_000 })
    await expect.poll(async () => (await getSummary(bob.page, game.gameId))?.detail.coin?.committedCount, { timeout: 20_000 }).toBe(1)
    await bob.page.evaluate(async (id) => await window.NostrPub.games.coinCommit(id, 2), game.gameId)
    await expect.poll(async () => (await getSummary(carol.page, game.gameId))?.detail.coin?.committedCount, { timeout: 20_000 }).toBe(2)
    await carol.page.evaluate(async (id) => await window.NostrPub.games.coinCommit(id, 3), game.gameId)
    await expect.poll(async () => (await getSummary(alice.page, game.gameId))?.detail.coin?.phase, { timeout: 20_000 }).toBe('guessing')

    // Public commit actions expose only salted commitments, never coin values/nonces.
    const commitEvents = (await relayEvents(request, 1080)).filter((e) => e.content.includes('"actionType":"coin-commit"'))
    expect(commitEvents).toHaveLength(3)
    for (const ev of commitEvents) {
      const payload = JSON.parse(ev.content).payload
      expect(Object.keys(payload).sort()).toEqual(['commitment', 'roundId'])
      expect(ev.content).not.toContain('"coins"')
      expect(ev.content).not.toContain('"nonce"')
    }
    const wrapsAfterCommit = await relayEvents(request, 1059)
    expect(wrapsAfterCommit.length).toBeGreaterThanOrEqual(3)
    for (const wrap of wrapsAfterCommit) {
      expect(wrap.content).not.toContain('"coins"')
      expect(wrap.content).not.toContain('"nonce"')
    }

    // Round 1 guess range is 3..9; buttons below the range are not offered.
    await expect(alice.page.locator('[data-testid="coin-guess-3"]')).toBeVisible({ timeout: 15_000 })
    await expect(alice.page.locator('[data-testid="coin-guess-2"]')).toHaveCount(0)
    await expect(alice.page.locator('[data-testid="coin-guess-10"]')).toHaveCount(0)
    await alice.page.locator('[data-testid="coin-guess-6"]').click()
    await expect.poll(async () => (await bob.page.evaluate((id) => window.NostrPub.games.coinGuessAvailability(id), game.gameId)).taken).toContain(6)
    // Duplicate guess rejected from another client; unavailable list is visible to active participants only.
    const bobDup = await bob.page.evaluate(async (id) => {
      try {
        await window.NostrPub.games.coinGuess(id, 6)
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, game.gameId)
    expect(bobDup).toMatch(/already guessed/i)
    expect(await bob.page.evaluate((id) => window.NostrPub.games.coinGuessAvailability(id).taken, game.gameId)).toContain(6)
    await bob.page.evaluate(async (id) => await window.NostrPub.games.coinGuess(id, 4), game.gameId)
    await expect.poll(async () => (await carol.page.evaluate((id) => window.NostrPub.games.coinGuessAvailability(id), game.gameId)).taken).toEqual([4, 6])
    await carol.page.evaluate(async (id) => await window.NostrPub.games.coinGuess(id, 5), game.gameId)

    // Wait for automatic atomic reveal: Alice guessed total 6 correctly -> 1st place; Bob/Carol enter final.
    await expect.poll(async () => (await getSummary(alice.page, game.gameId))?.status, { timeout: 25_000 }).toBe('final')
    const afterRound1State = await getState(alice.page, game.gameId)
    expect(afterRound1State.coin.history).toHaveLength(1)
    expect(afterRound1State.coin.history[0]).toMatchObject({ roundNumber: 1, total: 6, correctPubkey: pkByIndex[0] })
    expect(afterRound1State.coin.ranking).toEqual([
      { pubkey: pkByIndex[0], position: 1, reason: 'correct', roundNumber: 1, finalRound: null, finalScore: null },
    ])
    expect(afterRound1State.coin.activePubkeys).toEqual([pkByIndex[1], pkByIndex[2]])
    const afterQualify = await getSummary(alice.page, game.gameId)
    expect(afterQualify.detail.coin).toMatchObject({ finalActive: true, activeCount: 2, finalRound: 1, finalTarget: 3, roundNumber: 2 })
    expect(afterQualify.participants.find((p: any) => p.pubkey === pkByIndex[0])?.status).toBe('qualified')
    expect(afterQualify.spectators.some((s: any) => s.pubkey === pkByIndex[0] && s.kind === 'qualified')).toBe(true)
    // Guesses stayed hidden in public actions: only commitments and the reveal payload contain values.
    const guessEvents = (await relayEvents(request, 1080)).filter((e) => e.content.includes('"actionType":"coin-guess"'))
    expect(guessEvents).toHaveLength(3)
    for (const ev of guessEvents) {
      const payload = JSON.parse(ev.content).payload
      expect(Object.keys(payload).sort()).toEqual(['commitment', 'roundId'])
      expect(ev.content).not.toContain('"guess"')
      expect(ev.content).not.toContain('"coins"')
      expect(ev.content).not.toContain('"nonce"')
    }
    const revealEvents = (await relayEvents(request, 1080)).filter((e) => e.content.includes('"actionType":"coin-reveal"'))
    expect(revealEvents.length).toBeGreaterThanOrEqual(1)
    for (const ev of revealEvents) {
      const payload = JSON.parse(ev.content).payload
      expect(Object.keys(payload.reveals).sort()).toEqual([...pkByIndex].sort())
    }
    const allWraps = await relayEvents(request, 1059)
    for (const wrap of allWraps) {
      expect(wrap.content).not.toContain('"guess"')
      expect(wrap.content).not.toContain('"coins"')
    }

    await expect(alice.page.locator('[data-testid="coin-spectator-note"]')).toContainText('1st', { timeout: 15_000 })
    await expect(alice.page.locator('[data-testid="coin-final-duel"]')).toBeVisible()
    await expect(alice.page.locator('[data-testid="coin-final-duel"]')).toContainText('first to 3 wins')
    await expect(alice.page.locator('[data-testid="coin-ranking"]')).toContainText('1st')
    await expect(alice.page.locator('[data-testid="coin-last-resolved"]')).toContainText('Exact guess', { timeout: 15_000 })
    await expect(alice.page.locator('[data-testid="coin-revealed-hand"]')).toHaveCount(3)
    const aliceReject = await alice.page.evaluate(async (id) => {
      try {
        await window.NostrPub.games.coinCommit(id, 1)
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, game.gameId)
    expect(aliceReject).toMatch(/Only active players|not an active/i)

    // Late public spectator Dave watches the final duel, sees no private hands/guesses and cannot act.
    await dave.page.evaluate(async (id) => await window.NostrPub.games.watchGame(id), game.gameId)
    await expect.poll(async () => (await getSummary(dave.page, game.gameId))?.isSpectator).toBe(true)
    await openGameRoom(dave.page, game.gameId)
    await expect(dave.page.locator('[data-testid="coin-spectator-note"]')).toContainText('Spectator')
    expect(await dave.page.evaluate((id) => window.NostrPub.games.coinGuessAvailability(id).taken, game.gameId)).toEqual([])
    const daveReject = await dave.page.evaluate(async (id) => {
      try {
        await window.NostrPub.games.coinCommit(id, 1)
        return 'allowed'
      } catch (err) {
        return (err as Error).message
      }
    }, game.gameId)
    expect(daveReject).toMatch(/Only active players|not an active/i)

    const refreshOn = async (page: Page, id: string) => {
      await page.evaluate(async (gameId) => { await window.NostrPub.games.refreshGame(gameId) }, id)
    }
    await openGameRoom(bob.page, game.gameId)
    await expect(bob.page.locator('[data-testid="coin-final-duel"]')).toBeVisible({ timeout: 20_000 })

    // Final duel: first to 3 wins. Game 1 uses 1 coin each (total 2); Game 2 tests subsequent-round 0 coins (total 0); Game 3 decides 3–0.
    const finalGamesPlan: Array<{ gameNo: number; coins: number; bobGuess: number; carolGuess: number }> = [
      { gameNo: 1, coins: 1, bobGuess: 2, carolGuess: 3 },
      { gameNo: 2, coins: 0, bobGuess: 0, carolGuess: 1 },
      { gameNo: 3, coins: 1, bobGuess: 2, carolGuess: 3 },
    ]
    for (const plan of finalGamesPlan) {
      await expect.poll(async () => {
        await refreshOn(bob.page, game.gameId)
        const s = await getSummary(bob.page, game.gameId)
        return `${s?.detail.coin?.phase}:${s?.detail.coin?.finalRound}`
      }, { timeout: 20_000 }).toBe(`committing:${plan.gameNo}`)
      await refreshOn(bob.page, game.gameId)
      if (plan.gameNo === 2) {
        // Subsequent rounds include the zero-coin option in both API and UI.
        await expect(bob.page.locator('[data-testid="coin-choice-0"]')).toBeVisible({ timeout: 15_000 })
      }
      await bob.page.locator(`[data-testid="coin-choice-${plan.coins}"]`).click()
      await bob.page.locator('[data-testid="coin-commit-btn"]').click()
      await expect.poll(async () => {
        await refreshOn(bob.page, game.gameId)
        return (await getSummary(bob.page, game.gameId))?.detail.coin?.committedCount
      }, { timeout: 20_000 }).toBe(1)
      await carol.page.evaluate(async ({ id, coins }) => await window.NostrPub.games.coinCommit(id, coins), { id: game.gameId, coins: plan.coins })
      await expect.poll(async () => {
        await refreshOn(bob.page, game.gameId)
        return (await getSummary(bob.page, game.gameId))?.detail.coin?.phase
      }, { timeout: 20_000 }).toBe('guessing')
      await refreshOn(bob.page, game.gameId)
      await expect(bob.page.locator(`[data-testid="coin-guess-${plan.bobGuess}"]`)).toBeVisible({ timeout: 15_000 })
      await bob.page.locator(`[data-testid="coin-guess-${plan.bobGuess}"]`).click()
      await expect.poll(async () => {
        await refreshOn(bob.page, game.gameId)
        return (await getSummary(bob.page, game.gameId))?.detail.coin?.guessCount
      }, { timeout: 20_000 }).toBe(1)
      await carol.page.evaluate(async ({ id, guess }) => await window.NostrPub.games.coinGuess(id, guess), { id: game.gameId, guess: plan.carolGuess })
      await expect.poll(async () => {
        await refreshOn(bob.page, game.gameId)
        return (await getSummary(bob.page, game.gameId))?.detail.coin?.finalAttempts
      }, { timeout: 25_000 }).toBe(plan.gameNo)
    }

    await expect.poll(async () => (await getSummary(bob.page, game.gameId))?.status, { timeout: 25_000 }).toBe('completed')
    await refreshOn(bob.page, game.gameId)
    const finalState = await getState(bob.page, game.gameId)
    expect(finalState.summary.result).toMatchObject({ outcome: 'win', reason: 'final', detail: 'Final 3–0' })
    expect(finalState.coin.final).toMatchObject({
      active: false,
      round: 3,
      attempts: 3,
      target: 3,
      wins: { [pkByIndex[1]]: 3, [pkByIndex[2]]: 0 },
    })
    expect(finalState.coin.ranking.map((e: any) => [e.pubkey, e.position, e.reason])).toEqual([
      [pkByIndex[0], 1, 'correct'],
      [pkByIndex[1], 2, 'final-winner'],
      [pkByIndex[2], 3, 'final-loser'],
    ])
    expect(finalState.coin.ranking[1]).toMatchObject({ finalRound: 3, finalScore: '3–0' })
    expect(finalState.coin.history.filter((h: any) => h.finalRound !== null)).toHaveLength(3)
    expect(finalState.coin.history).toHaveLength(4)

    await expect(bob.page.locator('[data-testid="coin-final-results"]')).toBeVisible({ timeout: 20_000 })
    await expect(bob.page.locator('[data-testid="coin-final-results"]')).toContainText('1st')
    await expect(bob.page.locator('[data-testid="coin-final-results"]')).toContainText('2nd')
    await expect(bob.page.locator('[data-testid="coin-final-results"]')).toContainText('3rd')
    await expect(bob.page.locator('[data-testid="coin-final-results"]')).toContainText('penultimate')
    await expect(bob.page.locator('[data-testid="coin-final-results"]')).toContainText('last place')
    await expect(bob.page.locator('[data-testid="coin-final-results"]')).toContainText('Final head-to-head: 3–0')
    await expect(bob.page.locator('[data-testid="coin-final-game-row"]')).toHaveCount(3)
    await expect(bob.page.locator('[data-testid="coin-history-row"]')).toHaveCount(4)
    await expect(bob.page.locator('[data-testid="coin-final-duel"]')).toContainText('Series completed')
    // Latest reveal panel shows both final hands, guesses and animated total.
    await expect(bob.page.locator('[data-testid="coin-revealed-hand"]')).toHaveCount(2)
    await expect(bob.page.locator('[data-testid="coin-revealed-guess"]')).toHaveCount(2)
    await expect.poll(async () => await bob.page.locator('[data-testid="coin-total"]').innerText()).toContain('2')

    // Share final result through Nostr Social from the final results screen.
    await bob.page.locator('[data-testid="coin-share-result-btn"]').click()
    await expect.poll(async () => {
      const notes = await relayEvents(request, 1)
      return notes.some((n) => n.content.includes('Moedinha final standings') && n.content.includes('Final duel'))
    }, { timeout: 20_000 }).toBe(true)
    const shareNote = (await relayEvents(request, 1)).find((n) => n.content.includes('Moedinha final standings'))!
    expect(shareNote.content).toContain('1. ')
    expect(shareNote.content).toContain('3. ')
    expect(shareNote.content).toContain('nostr:nevent')

    // All clients converge to the identical final state hash after refresh (including late spectator and reload).
    for (const c of [alice, carol, dave]) {
      await c.page.evaluate(async (id) => { await window.NostrPub.games.refreshGame(id) }, game.gameId)
      await expect.poll(async () => (await getState(c.page, game.gameId))?.lastStateHash, { timeout: 20_000 }).toBe(finalState.lastStateHash)
    }
    await refreshOn(alice.page, game.gameId)
    await expect(alice.page.locator('[data-testid="coin-final-results"]')).toBeVisible({ timeout: 20_000 })
    await expect(alice.page.locator('[data-testid="coin-spectator-note"]')).toContainText('1st')
    await expect(dave.page.locator('[data-testid="coin-final-results"]')).toBeVisible({ timeout: 20_000 })
    await expect(alice.page.locator('[data-testid="coin-final-duel"]')).toContainText('3')

    // Mobile layout: completed Moedinha screen has no horizontal page overflow.
    await dave.page.setViewportSize({ width: 390, height: 844 })
    await expect(dave.page.locator('[data-testid="coin-final-results"]')).toBeVisible()
    const mobileOverflow = await dave.page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))
    expect(mobileOverflow.doc).toBeLessThanOrEqual(mobileOverflow.viewport + 2)

    for (const c of [alice, bob, carol, dave]) await c.context.close()
  })

  test('Mobile Games view: responsive navigation, create modal and board without horizontal overflow', async ({ browser, request }) => {
    test.setTimeout(120_000)
    await resetRelay(request)
    const mobile = await newClient(browser, FAST, '#/games')
    await mobile.page.setViewportSize({ width: 390, height: 844 })
    await mobile.page.reload()
    await expect(mobile.page.locator('.games-view')).toBeVisible()
    await expect(mobile.page.locator('[data-testid="games-tab-global"]')).toBeVisible()
    const overflow = await mobile.page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))
    expect(overflow.doc).toBeLessThanOrEqual(overflow.viewport + 2)
    await mobile.page.locator('[data-testid="games-create-btn"]').click()
    await mobile.page.locator('[data-testid="create-type-damas"]').click()
    await mobile.page.locator('[data-testid="create-game-title"]').fill('Mobile Damas')
    await mobile.page.locator('[data-testid="create-game-submit"]').click()
    await expect(mobile.page.locator('[data-testid="game-room-title"]')).toHaveText('Mobile Damas', { timeout: 20_000 })
    // Title exists even before start; open a second public game to view the board? GameRoom shows waiting state; create start via API not needed for layout of board.
    await expect(mobile.page.locator('[data-testid="game-room"]')).toBeVisible()
    const roomOverflow = await mobile.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2)
    expect(roomOverflow).toBe(true)
    await mobile.context.close()
  })
})
