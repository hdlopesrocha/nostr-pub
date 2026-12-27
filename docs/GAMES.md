# Nostr Pub Games Platform (`nostr-pub-games/1`)

Nostr Pub ships a complete, relay-only games platform with four fully playable games:

1. **Chess** — standard 8×8 chess (`chess.js`).
2. **Portuguese Damas** — 8×8 Portuguese draughts following the FPD variant.
3. **Sueca** — Portuguese four-player partnership trick game (partida to four games).
4. **Coin Game (Jogo da Moedinha)** — private hidden-coin/guess game with ordered ranking and a first-to-three-wins final duel.

There is **no game server, central database, WebSocket backend or peer-to-peer game-state channel**. Lobby metadata,
player actions, card plays, public coin/guess commitments and atomic reveals, spectator entries, resignations and results are signed
Nostr events stored by relays. Private invitations, Sueca hands and hidden Coin Game secrets travel only in existing
NIP-44 / NIP-59 gift wraps. The same `src/` web app is bundled into both the browser app and the Android WebView APK.

Protocol identifier: **`nostr-pub-games/1`**, version **1**. Client tag: `nostr-webrtc-vue/1.0.0`.

## 1. Event kinds

New kinds are registered in `src/lib/protocol.ts` (`KINDS`):

| Kind | Name | Relay behaviour | Author | Purpose |
| --- | --- | --- | --- | --- |
| `30100` | Game lobby | Addressable (`d = gameId`) | Game creator | Immutable core metadata: type, title, visibility, min/max players, ruleset, spectator policy, optional chess time control, rematch link, timestamps, optional expiry. Markers `nostr-pub-games`, `nostr-pub-game-lobby`, `game-<type>`. |
| `1080` | Game action | Regular, stored (immutable) | Acting identity | Every state transition: join/leave/ready/unready/cancel/resign, spectator-join, moves, Sueca deal/play, Coin Game commit/guess/reveal, draw offer/accept/decline. Markers `nostr-pub-games`, `nostr-pub-game-action`, `g <gameId>`, `e <lobbyEventId>`, `game-<type>`. |
| `1081` | Game invitation rumor | Inner unsigned rumor inside NIP-59 kind-13 seal + kind-1059 gift wrap | Inviter / responder | `game-invite` payload (game metadata, inviter, recipient, optional encrypted message, expiry) and `game-invite-response` (accepted/declined/revoked). Never published in clear. |
| `1082` | Game private rumor | Inner unsigned rumor inside NIP-59 kind-13 seal + kind-1059 gift wrap | Dealer (Sueca) / active Coin players | `sueca-hand` (10-card hand + salts/root for one seat) and Moedinha private rumors: `moedinha-coin-secret` (self-wrapped coin choice/nonce), `moedinha-guess` (guess/nonce sent only to active participants for uniqueness), `moedinha-disclosure` (coin/guess reveal factors sent only to active participants after all commitments). Never published in clear. |
| `1059` / `13` | NIP-59 gift wrap / seal | Standard regular stored wrap / inner sealed event | Ephemeral wrap key | Existing NIP-44/NIP-59 transport carrying kinds `1081` and `1082` addressed to each recipient's `p` tag. |

### 1.1 Lobby event (`kind 30100`)

Tags:

```json
[
  ["d", "game-<24 hex>"],
  ["t", "nostr-pub-games"],
  ["t", "nostr-pub-game-lobby"],
  ["t", "game-chess"],
  ["p", "<creator pubkey>"],
  ["client", "nostr-webrtc-vue/1.0.0"]
]
```

Content (`GameLobbyPayload`):

```json
{
  "v": 1,
  "protocol": "nostr-pub-games/1",
  "version": 1,
  "type": "game-lobby",
  "gameId": "game-…",
  "gameType": "chess | damas | sueca | moedinha",
  "title": "Friday chess",
  "creator": "<64-hex pubkey>",
  "ruleset": "standard-chess | portuguese-damas-fpd | portuguese-sueca-partida-4 | portuguese-moedinha-commit-reveal",
  "rulesetVersion": 1,
  "visibility": "public | private",
  "minPlayers": 2,
  "maxPlayers": 2,
  "spectatorPolicy": "allowed | none",
  "timeControl": { "initialMs": 300000, "incrementMs": 0 },
  "rematchOf": null,
  "swapSides": false,
  "createdAt": 1766000000000,
  "expiresAt": null
}
```

- Regular `parseGameLobbyEvent` validation checks kind, signature, `d == gameId`, markers, schema, author == creator,
  player counts for each game type and chess time control bounds.
- The lobby is **immutable core metadata**. The creator never updates roster/lifecycle fields by replacing it; all
  mutable game state is derived from signed kind-1080 actions.
- Chess/Damas are fixed at 2 players, Sueca at 4, Coin Game is configurable 2–6 players (default 4).
- Private lobbies are still public addressable events (so invited players can fetch them by ID/reference) but are hidden
  from Global/Following discovery unless the viewer is involved/invited. Their private details are delivered through
  encrypted invitations.

### 1.2 Action event (`kind 1080`)

Tags:

```json
[
  ["g", "<gameId>"],
  ["e", "<lobbyEventId>"],
  ["t", "nostr-pub-games"],
  ["t", "nostr-pub-game-action"],
  ["t", "game-<type>"],
  ["p", "<actor pubkey>"],
  ["client", "nostr-webrtc-vue/1.0.0"]
]
```

Content (`GameActionContent`):

```json
{
  "v": 1,
  "protocol": "nostr-pub-games/1",
  "version": 1,
  "type": "game-action",
  "gameId": "game-…",
  "gameType": "chess",
  "actionType": "move",
  "actionId": "act-…",
  "seq": 3,
  "prevEventId": "<event id of previous accepted action, or lobby event id at seq 1>",
  "prevStateHash": "<64-hex hash of previous state>",
  "actor": "<64-hex pubkey, equals event.pubkey>",
  "payload": { "from": "e2", "to": "e4", "moveNumber": 1 },
  "stateHash": "<64-hex hash after applying this action>",
  "boardHash": "<64-hex board/hidden-safe state hash after applying>",
  "createdAt": 1766000001234
}
```

Validation rules:

- Event signature verified; `event.pubkey == actor`; `createdAt` seconds must equal `event.created_at`.
- `seq` starts at 1, increments by 1. `prevEventId` and `prevStateHash` must match the current chain head.
- `actionId` must be unique in the game history. Action IDs (not event IDs) are stored in game history entries to avoid
  circular hashing while building the event.
- The action is re-executed by the deterministic rules engine. The declared `boardHash` and `stateHash` must match
  the freshly computed hashes; any mismatch is rejected.
- Actor role/turn/legality is checked by the reducer/engine: spectators and inactive/resigned players cannot submit
  moves/plays/coin actions; non-active identities cannot join a started game; only the creator can cancel before start;
  only the current dealer can deal Sueca; only the current turn player can play/move/guess as appropriate.
- `prepareGameAction(lobby, state, actionType, payload, actor, opts)` applies an action locally before signing and returns
  the expected `content`, unsigned `template`, `stateAfter` and `boardHash`. Only accepted signed events advance state.

### 1.3 Deterministic replay and conflict policy

`reduceGame(lobby, events)` is a pure deterministic fold independent of relay arrival order:

1. Parse/validate every kind-1080 event for the lobby's `gameId`/`gameType`; invalid signatures/schemas are recorded as
   rejected.
2. Group candidates by `seq`. Starting from genesis (`lastSeq = 0`, `lastEventId = lobbyEventId`, `lastStateHash` of
   genesis), consider only candidates whose `prevEventId` and `prevStateHash` equal the current chain head.
3. Sort valid candidates lexicographically by **event ID**. The lexicographically smallest event ID that is valid and
   not a duplicate `actionId` wins the sequence slot and advances the chain.
4. Other competing candidates at that sequence are rejected as deterministic conflicts (count reported in game summary).
   Invalid/illegal actions at the sequence are rejected and the next candidate is tried.
5. Stale events (`seq <= lastSeq`), orphaned/missing-predecessor events and hash mismatches remain rejected and never
   mutate state. A late-arriving earlier action can complete a previously orphaned chain when relays deliver the whole
   history; live clients resubscribe and refetch on reconnect.

`GamesService.performAction` signs and publishes the action, optimistically ingests it, waits briefly, and if its event
lost a conflict, retries with a fresh chain head using the same `actionId` (up to a bounded number of attempts).
`stateHash` hashes the full public deterministic game state (without transient local metadata); `boardHash` hashes the
game-specific public board/trick/coin state used for quick integrity comparisons and action validation.

### 1.4 Action types and payloads

| Action | Actor | Payload / notes |
| --- | --- | --- |
| `player-join` | New player | `{ invitationId? }` — private games require a valid invitation ID matching the lobby. |
| `player-leave` | Participant before start | Frees the seat. Active players must resign instead. |
| `player-ready` / `player-unready` | Participant before start | When all seats are filled and all ready, the game auto-starts (`status: active` or `final` for 2-player Coin Game). |
| `game-cancel` | Creator before start | Sets status `cancelled` and result `{ outcome: 'cancelled' }`. |
| `spectator-join` | Any non-participant | Rejected if `spectatorPolicy === 'none'`. Spectators receive public state only and cannot act. |
| `draw-offer` / `draw-decline` / `draw-accept` | Active Chess/Damas player | Offer sets pending draw author; opponent may accept (draw by agreement) or decline. Moves clear pending offers. |
| `player-resign` | Active player | Ends game as win for opponent/opposing team; also used for Coin Game exit (last remaining wins, or two remaining enter final). |
| `move` | Active Chess/Damas player | Chess: `{ from, to, promotion? }`. Damas: `{ from, to, path, captures, promoted }` (int board indices). |
| `deal` | Current Sueca dealer | `{ dealId, dealNumber, dealerSeat, trumpSuit, trumpCardId, handRoots }` — public hand commitments only. |
| `play` | Current Sueca turn player | `{ cardId, salt, proof, trickNumber }` — Merkle proof that the card belongs to that seat's committed hand. |
| `coin-commit` | Active Coin player | `{ roundId, commitment }` — public salted SHA-256 `coinCommitHash`; never the coin count/nonce. Private `moedinha-coin-secret` rumor is self-wrapped (NIP-59) for recovery; other players never receive the coin choice before reveal. First round validates 1–3 coins, later rounds 0–3 at reveal. |
| `coin-guess` | Active Coin player during guessing phase | `{ roundId, commitment }` — public salted SHA-256 `coinGuessCommitHash`; the guessed number/nonce are sent only in NIP-44/NIP-59 `moedinha-guess` wraps to active participants (never spectators) so uniqueness and unavailable totals can be enforced. Guesses cannot change after commitment; public events expose no guessed value. |
| `coin-reveal` | Any active Coin player | `{ roundId, reveals: { [pubkey]: { coins, coinNonce, guess, guessNonce } } }` — single atomic reveal after ALL active players submitted coin and guess commitments. Validates exact active set, coin/guess ranges, both salted commitments and unique guesses; resolves ranking/final in one deterministic step. Partial/premature reveal or tampering rejected. |

Statuses defined by the protocol schema: `draft`, `waiting`, `invitation-pending`, `ready`, `starting`, `active`,
`paused`, `final`, `completed`, `cancelled`. The current implementation derives `waiting`/`invitation-pending`,
`ready`, `active`, `final` (Coin first-to-3 final duel), `completed` and `cancelled`; draft/starting are reserved and missing
actions deterministically pause progress within the current phase rather than inventing server-side timeout states.

## 2. Game rules and implementations

Rules metadata shown in the UI/API lives in `src/lib/gameRules.ts`; deterministic engines live beside it.

### 2.1 Chess (`src/lib/chessEngine.ts`, `chess.js@1.4.0`)

- Standard FIDE-style 8×8 chess: all piece moves, castling rights, en passant, promotion (q/r/b/n), check, checkmate,
  stalemate, threefold repetition, fifty-move rule, insufficient material, resignation and draw by agreement.
- White is seat 0 and moves first; Black is seat 1.
- Optional clocks are computed from signed action timestamps and increments for **display only**. No automatic timeout
  claim is accepted because wall-clock timeouts cannot be trusted with relays alone; abandonment is handled by signed
  resignation.
- Move input validation happens in `chessEngine` before signing; illegal moves or wrong-turn moves are rejected both
  locally and by every client reducing the action.

### 2.2 Portuguese Damas (`src/lib/damasEngine.ts`)

Selected variant: **Portuguese Damas (FPD)**.

- 8×8 board, 32 dark playable squares; 12 men each on the three nearest rows; white (seat 0) moves first.
- Men move one square diagonally forward; men capture forward only by jumping an adjacent enemy into the empty square
  immediately beyond.
- Captures are mandatory. A man may make multiple forward captures in one turn, turning as needed; captured pieces are
  removed only after the complete sequence and cannot be captured twice in the sequence.
- A man reaching the opponent's back row promotes to a king (dama) and the turn ends immediately, even mid-capture.
- Kings move any number of empty squares diagonally and capture in all four diagonal directions. Following the FPD
  rulebook, an enemy on an adjacent square cannot be captured: there must be at least one empty square before the enemy
  and at least one free landing square beyond it; kings may not jump over their own pieces.
- **Lei da quantidade**: if multiple capture sequences exist, the maximum number of captured pieces is mandatory.
- **Lei da qualidade**: when capture counts tie, the sequence capturing the most kings is mandatory; remaining equal
  choices are free.
- Game ends when a player captures all enemy pieces or leaves the opponent with no legal move; resignation loses.
- Draws: agreement, threefold repetition of board + side to move, the FPD “rule of 20” (both sides ≤ 4 pieces, at least
  one king each, 20 moves by each side without a man move/capture), and three kings (one on the long diagonal) against
  one king if no capture occurs within 12 moves by the stronger side.
- The UI lets the player select a piece and choose among legal move paths when multiple max-capture sequences exist.

### 2.3 Sueca (`src/lib/suecaEngine.ts`)

Selected variant: **Portuguese Sueca, partida to 4 games**.

- 4 players only; seats 0 & 2 are Team A (Nós), seats 1 & 3 are Team B (Eles).
- 40-card Portuguese deck (French suits) without 8s, 9s or 10s: A, 7, K, J, Q, 6, 5, 4, 3, 2 in each suit.
- Strength: `A > 7 > K > J > Q > 6 > 5 > 4 > 3 > 2`. Points: A=11, 7=10, K=4, J=3, Q=2, others 0 (120 per deck).
- Dealer deals anticlockwise starting to the dealer's right (next seat), one card at a time, 10 cards each. The
  dealer's last card sets the trump suit. The player to the dealer's right leads the first trick.
- Follow the led suit if able; otherwise any card may be played (no obligation to trump/overtrump). Highest trump wins
  a trick; otherwise highest card of the led suit wins. Trick winner leads the next trick. 10 tricks complete a hand.
- Scoring per hand: 61–90 = 1 game; 91–119 = 2 games; all 10 tricks (bandeira) = 4 games; 120 points without all 10
  tricks = 2 games; 60–60 tie = no games and +1 carry game to the next hand winner. First team to 4 games wins the
  partida immediately. Dealer rotates one seat anticlockwise after each hand.
- Resignation ends the match with the opposing team winning.
- **Private hands:** the dealer locally shuffles/deals and publishes only public hand Merkle roots in the `deal` action;
  each player receives their own 10-card hand (card IDs + random salts) inside a NIP-44/NIP-59 gift wrap (kind 1082
  rumor inside kind-1059). Played cards publish the salt and a Merkle proof that the card belongs to that seat's
  committed hand. Hidden hands never appear in public actions, logs, UI state for other identities or spectators.
- **Trust limitation:** the dealer is trusted for shuffle fairness and full deck composition (a malicious dealer could
  choose an unfavorable deck and publish consistent roots). Merkle proofs prove hand membership, not shuffle randomness.
  Follow-suit is enforced by honest clients because other players cannot inspect a hidden hand; a modified client could
  attempt an off-suit play, which honest clients can only detect if they know the hand — this is documented in the UI and
  docs and is not trustless mental poker.

### 2.4 Coin Game / Jogo da Moedinha (`src/lib/coinGameEngine.ts`)

Selected variant: **Portuguese Moedinha — private submissions, ranking by correct-guess order, and a first-to-three-wins final duel** (ruleset v2).

- **Players:** 2–6 active players (configurable at lobby creation). Every player uses their Nostr identity; joins/leaves happen only before start and the participant list is fixed once the game starts. The UI shows participants, ready state, active status, ranking and remaining players.
- **Coins:** the **first round** of the game requires each active player to choose **1, 2 or 3 coins**. **Every subsequent round and every final-duel game** allows **0, 1, 2 or 3 coins**. Public `coin-commit` contains only
  `SHA-256("nostr-pub-games/1|moedinha-commit|" + gameId + "|" + roundId + "|" + pubkey + "|" + coins + "|" + nonce)`.
  The coin count + random 32-byte nonce are stored in a self-addressed NIP-44/NIP-59 `moedinha-coin-secret` wrap and encrypted local storage; **no other player can see another player's choice before the reveal phase**.
- **Guesses:** after every active player has committed coins, the guessing phase starts. Every active player must submit a
  guess; no guess order restriction (all active players may submit concurrently). A guess must be an integer in the possible
  range (`activePlayers..3×activePlayers` in round 1; `0..3×activePlayers` in subsequent rounds) and **must be unique among
  active players in that round**. Players cannot change a submitted guess. Public `coin-guess` contains only a salted
  `coinGuessCommitHash` commitment; the actual guess + nonce travel in NIP-44/NIP-59 `moedinha-guess` wraps only to active
  participants (never spectators), and clients use them to mark unavailable guesses without displaying other players' values
  before reveal. Duplicate/unavailable guesses are rejected by clients and a duplicate appearing in a reveal is rejected by
  every validator.
- **Reveal phase:** once every active player has submitted both commitments, phase becomes `revealing`. Active players send
  a NIP-44/NIP-59 `moedinha-disclosure` wrap (coins + coinNonce + guess + guessNonce) to active participants. When all
  disclosures are available any active client publishes **one atomic `coin-reveal` action** containing every active
  player's factors. The deterministic engine verifies the exact active pubkey set, first/subsequent coin bounds, guess bounds,
  unique guesses, both salted commitments and hashes before changing state. All hands, totals and guesses are revealed
  simultaneously; invalid/partial/premature/duplicate/tampered reveals are rejected. The UI animates hands opening, total
  calculation, all guesses and the exact correct guess.
- **Winner/ranking:** the actual total is the sum of active coins. A player whose guess equals the total receives the next
  final ranking position immediately (first correct guesser = 1st place, second = 2nd, etc.), exits active play and remains
  visible as a qualified spectator; winners cannot submit in later rounds. Players who guessed incorrectly remain active. If
  nobody guesses correctly, nobody leaves active play and another round begins (starter rotates deterministically for display
  order/round identity).
- **Final duel:** when exactly two active players remain (or immediately when a two-player lobby starts), normal rounds stop
  and a separate **head-to-head final duel** starts. Each individual final game uses the same private coin/guess/reveal flow
  and exact-guess winner rule. The series is **first to 3 individual game wins** (`COIN_FINAL_TARGET = 3`). Final games with
  no correct guess are recorded and replayed without changing the score; a 2–2 score continues to the next game. The UI shows
  both finalists, wins, target of 3, remaining wins needed and the history of individual final games.
- **Final rankings:** the final-duel winner receives the **penultimate** overall ranking position (N−1) and the final-duel
  loser receives **last place** (N). Winning the final series does not make that player first overall; earlier correct
  guessers keep positions `1..N−2`. The complete ranking from first to last includes player identity, final position, round
  or final game secured, final-duel score where applicable, and complete round/game history; it can be shared as a signed
  kind-1 Nostr post via `shareResult(gameId)` / the **Share result** button.
- **Resignation/disconnections:** signed resignation removes an active player (during final the opponent wins the series;
  otherwise if two remain the final starts and if one remains that player wins). Disconnected players pause the phase
  deterministically; there is no central-server timeout or fabricated deadline. Reconnecting clients recover public chain
  state from kind-30100/1080 events and own/active private NIP-59 wraps from relays. No betting, real money, or financial
  stakes are involved.

## 3. Platform UI and actions

Route `#/games` (`GamesView.vue` + `GameRoom.vue`) matches the shared minimalist dark design and works in desktop and
Android WebView:

- **Discover** — game type cards (rules, create), public games open now, global stats.
- **Global Games** — every public lobby (`kind 30100`), no follow required, with type/status/ruleset/available-seat
  filters.
- **Following Games** — public lobbies created by or involving identities in the canonical NIP-02 kind-3 follow graph
  (`SocialGraphService`); own games remain visible.
- **My Games** — created/joined/awaiting/active/completed/cancelled/watched sub-filters.
- **Invitations** — incoming pending invitations (accept/decline), outgoing pending invitations (revoke), and invitation
  history with expiry/status. Private invitation notes/messages are shown only to the recipient.
- **Active Games** — current participant or watched games for quick resume after reopen/reconnect.
- **Spectating** — games watched by this identity. Spectators see public state and signed action history, never private
  hands/hidden coin choices, and their actions are rejected by the protocol/service.
- **Game History** — completed and cancelled games with final result and complete signed action history.
- **GameRoom** — create/join/watch/unwatch/invite/ready/leave/cancel/resign/rematch/share-reference/post-to-social,
  players/teams/seats, spectators, local invitation status, rules and protocol metadata, result, sync indicator,
  conflict/rejected counts, signed action timeline. Polling refresh and live relay subscriptions converge after
  reconnect or late arrival.
- **Modals** — create game (type, title, visibility, player count for Coin Game, spectator policy, optional chess time
  control, optional invitees + encrypted note), invite player (npub/hex or contact picker, encrypted note), rules/fairness
  modal with trust limitations.
- **Integration** — top-nav Games icon (`data-testid="nav-games"`), footer link, HomeView Games button/stats/preview
  panel, NotificationsModal game kind icon/text with game notifications, the shared public profile (`#/profile/...`, `PublicProfileContent`) “Invite to game” and active
  games links.
- **Coin Game UI** — dedicated active screen with round/active count, coin hand selection visualized with coin tokens (1–3 first round; 0–3 later), unavailable-guess buttons/list during guessing, submission status per player, missing-actor/connection pause notice, animated simultaneous reveal with hand openings/total calculation/all guesses/correct highlight, always-visible ranking table (position, avatar, name, rounds played, correct guesses, status with distinct active/finalist/qualified/resigned states), dedicated final-duel score/target/history screen, complete final-results ranking + history + Share result button, and spectator/qualified views that never expose hidden choices.
- **Rematch** creates a new game ID and fresh signed history; for Chess/Damas the new creator gets the opposite colour
  (`swapSides` set when the previous creator had seat 0) and prior players are invited.
- **Share** copies a `nostr:nevent` game lobby reference (or `nostr-pub-games://<gameId>` fallback) and optional public
  social post sharing publishes a standard kind-1 note containing the reference.
- **Notifications** use existing local `pushNotification` (`kind: 'game'`) for invitations, ready/turn changes, results
  and related updates; they are not OS push notifications.

## 4. Privacy, persistence and recovery

- **NIP-44/NIP-59 wrappers:** `createGamePrivateWraps()` builds unsigned kind-1081/1082 rumors, seals them (kind 13) and
  wraps them (kind 1059) per recipient using NIP-44. `unwrapGamePrivateRumor()` verifies wrap signature, unwraps and
  validates rumor kind/schema. Wraps are published to recipient DM relays/configured relays; relays see only ciphertext
  and `p` recipient tags.
- **Private invitations:** creator invites by npub/hex. Invitation payload includes game ID/lobby event ID, type, title,
  ruleset/version, visibility, inviter, recipient, min/max players, optional encrypted message and expiry (default 7
  days). Accept/decline/revoke responses travel as encrypted kind-1081 rumors. Private game joins require the invitation
  ID in the join action; the invitation is verified locally against the recipient identity.
- **Private local storage:** public lobbies/actions are cached (bounded) in `nw.v1.games.cache.v1`; watched IDs and
  invitation summaries in `nw.v1.games.watched.<pubkey>` / `nw.v1.games.invitations.<pubkey>`. Private hands, coin
  secrets and local private records are persisted only in `nw.v1.games.private.<pubkey>` encrypted to self with NIP-44.
  Secret keys are never published, logged or included in notifications/snapshots.
- **Coin Game private submissions:** public `coin-commit`/`coin-guess` actions contain only salted SHA-256 commitments;
  no public event contains coin values or guessed numbers before reveal. Coin choices are self-wrapped (`moedinha-coin-secret`)
  so other players/relays/spectators cannot read them. Guesses are encrypted only to active participants (`moedinha-guess`)
  for uniqueness/unavailable-number enforcement; spectators never receive them. During `revealing`, active participants
  exchange `moedinha-disclosure` wraps and any active client publishes one atomic `coin-reveal` action only after every
  active player submitted both commitments; validation verifies all commitments, bounds and unique guesses. Local
  encrypted storage `nw.v1.games.private.<pubkey>` keeps coin/guess/disclosure records bounded for recovery; relays retain
  the self/recipient wraps as the primary recovery source.
- **No hidden data in public events/snapshots:** coin public state before reveal contains only commitments/statuses;
  `coin-reveal` publishes all active players' coin/guess factors only in the atomic post-submission reveal; Sueca `deal`
  contains Merkle roots; `play` contains a card salt+proof; spectators and service snapshots do not include other players'
  hands or unrevealed coin choices. Tests inspect relay payloads and wraps for absence of private cards/coins/guesses/nonces.
- **Recovery/reconnect:** clients subscribe to kind 30100 and kind 1080 (`#g`/`#t`), plus their gift wraps; on reconnect,
  reload, identity/relay change, `online` or manual refresh they refetch from relays, merge deduplicated events and
  replay deterministically. Local cache never overrides signed relay history. The three bounded refresh queries run
  concurrently (one worst-case relay timeout instead of three sequential waits). If **all** relays fail/close, cached
  signed events stay visible with a friendly status (`Relay connection timed out` / `Relay connection failed`),
  the UI shows that it is retrying automatically, and the client resubscribes with bounded backoff (2.5s, 5s, 10s,
  20s, 30s); any received event or EOSE clears the warning immediately, and manual refresh/`online` reconnects and
  resets backoff.
  Out-of-order/missing predecessor events are kept pending until the chain fills; conflicting valid actions converge
  to the same winner by event-ID tie-break.
- **Spectator updates:** action events are public and live subscriptions push new events to players and spectators;
  watchers joined via `spectator-join` (or local watch list) get the same reconstructed public state and history.

## 5. JavaScript API (`window.NostrPub.games`, aliases `NostrHall`/`NostrWebRTC`)

`src/lib/api.ts` exposes plain JSON-safe clones of service results:

| Method | Description |
| --- | --- |
| `listGames(filter?)` | List local indexed games. Filter `{ view?: 'discover' \| 'global' \| 'following' \| 'mine' \| 'invitations' \| 'active' \| 'spectating' \| 'history', gameType?, status?, ruleset?, availableOnly?, includePrivate? }`. |
| `getGame(gameId)` | Refresh from relays and return the game summary or `null`. |
| `createGame(input)` | Publish kind-30100 lobby (`gameType, title?, visibility?, minPlayers?, maxPlayers?, spectatorPolicy?, timeControl?, invitees?, inviteMessage?, rematchOf?, swapSides?`) and optionally send encrypted invitees. |
| `joinGame(gameId, { invitationId? }?)` / `leaveGame(gameId)` / `readyGame(gameId, ready?)` / `cancelGame(gameId)` | Lobby lifecycle actions. |
| `invitePlayer(gameId, recipient, { message? }?)` | Send NIP-44/NIP-59 encrypted kind-1081 invitation. |
| `acceptInvitation(idOrGameId)` / `declineInvitation(idOrGameId)` / `revokeInvitation(idOrGameId)` | Respond to/revoke encrypted invitations. |
| `getInvitations()` | Decrypted local invitation records (pending/history, direction, payload status). |
| `getGameState(gameId)` | Full deterministic state + summary + accepted/rejected action metadata + optional own `privateHand` (never other hands). |
| `getGameHistory(gameId)` | Summary + accepted signed actions + rejected actions + conflict count. |
| `watchGame(gameId)` / `unwatchGame(gameId)` | Enter/leave spectator mode (respects spectator policy). |
| `resign(gameId)` / `drawOffer(gameId)` / `drawAccept(gameId)` / `drawDecline(gameId)` | Resign or Chess/Damas draw actions. |
| `requestRematch(gameId)` | Create a new rematch lobby with fresh ID/history, reversed Chess/Damas sides and invitations to previous players. |
| `getAvailableGameTypes()` / `getRules(gameType)` / `types()` | Static game metadata/rulesets. |
| `refresh()` / `refreshGame(gameId)` | Resync all games or one game from relays (also re-subscribes if the live relay subscription had closed; automatic backoff retry runs otherwise). |
| `shareReference(gameId)` / `shareToSocial(gameId)` / `shareResult(gameId)` | Copyable `nostr:nevent` reference / publish public kind-1 share note / publish completed game result (for Moedinha includes complete first-to-last standings, final-duel score and game reference). |
| `submitChessMove(gameId, { from, to, promotion? })` / `chessLegalMoves(gameId, from?)` | Submit/query Chess moves. |
| `submitDamasMove(gameId, move)` / `damasLegalMoves(gameId)` | Submit/query Damas legal moves (max capture + quality rules). |
| `dealSueca(gameId, { deck? }?)` / `suecaLegalCards(gameId)` / `getPrivateHand(gameId)` / `submitSuecaCard(gameId, cardId)` | Dealer deal (optional deterministic test deck), own hand/legal cards and play. |
| `coinCommit(gameId, coins)` / `coinGuess(gameId, guess)` / `coinReveal(gameId)` / `getMyCoinChoice(gameId)` | Moedinha phases: first-round 1–3/subsequent 0–3 private coin commit (self wrap), unique private guess commit (active-participant wraps, unavailable totals), best-effort/trigger atomic reveal; `getMyCoinChoice` returns only caller's own coins/guess and status. |
| `coinGuessAvailability(gameId)` / `coinRevealStatus(gameId)` | For an active participant: `{ minGuess, maxGuess, taken[], myGuess, canGuess }` unavailable totals derived from private wraps (empty for spectators); reveal disclosure readiness `{ ready, missing[] }` for the active caller. |

Low-level deterministic helpers are also exported from `gamesProtocol.ts`, `gamesReducer.ts`, engines and
`gamesService.ts` for third-party clients/tests (`makeGameLobbyPayload`, `buildGameLobbyTemplate`,
`parseGameLobbyEvent`, `buildGameActionTemplate`, `parseGameActionEvent`, `prepareGameAction`, `reduceGame`,
`createGamePrivateWraps`, `unwrapGamePrivateRumor`).

## 6. Verification and limitations

- Unit tests: `tests/unit/games-chess-damas.test.ts`, `games-sueca-coin.test.ts`, `games-protocol.test.ts`,
  `games-service.test.ts` cover engines, hashes/lobby/action/private-wrap validation, deterministic chain/conflicts,
  private invite acceptance/decline, Sueca hand privacy, Moedinha first/subsequent coin bounds, unique private guesses, tampered/partial/duplicate reveal rejection, ranking order, first-to-3 final with 2–2 and replayed games, resignation, atomic-reveal privacy, reload recovery and spectator rejections.
- Playwright e2e: `tests/e2e/games.spec.ts` covers real multi-context UI/API play for all four games, following-graph
  discovery, encrypted private invitations accept/decline, spectator read-only/private-hand privacy, illegal/wrong-turn
  rejection, offline reconnect, browser reopen with same identity, late/closed spectator convergence, rematch, Coin
  private coin/guess submissions, unavailable-total enforcement, atomic reveal animation, 1st-place qualification, first-to-3 final duel with penultimate/last ranking, result sharing, late spectator convergence and mobile layout without horizontal overflow.
- Honest limitations: relays can censor/drop events, observe metadata (pubkeys, timings, kinds, wrap volume/recipient
  `p` tags), and there is no trustless wall-clock timeout; missing players pause the game until reconnect/resignation.
  Sueca dealer shuffle fairness is trusted and follow-suit is honest-client enforced; Coin Game needs local identity key
  for private coin/guess/disclosure wraps (self/active participants), pauses if a player disappears, and active participants can decrypt guess submissions by design to enforce uniqueness (spectators/public relays cannot); private invitations require local NIP-44/NIP-59 key support
  (NIP-07-only public signing cannot encrypt/decrypt them). Public game actions/results are visible to relays and
  spectators by design. Not independently security-audited; no real-money wagering is supported.
