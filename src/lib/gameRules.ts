/**
 * Static game type metadata, rulesets and human-readable rules used by the
 * Games UI, public API and documentation. Implementation rules live in the
 * deterministic engines (chessEngine, damasEngine, suecaEngine, coinGameEngine).
 */
export type GameType = 'chess' | 'damas' | 'sueca' | 'moedinha'

export interface GameRuleset {
  id: string
  version: number
  name: string
  summary: string
  rules: string[]
  sources?: string[]
}

export interface GameTypeInfo {
  type: GameType
  name: string
  shortName: string
  tagline: string
  description: string
  minPlayers: number
  maxPlayers: number
  defaultMaxPlayers: number
  fixedPlayers: boolean
  ruleset: GameRuleset
}

export const GAME_TYPES: GameType[] = ['chess', 'damas', 'sueca', 'moedinha']

export const GAME_TYPE_INFO: Record<GameType, GameTypeInfo> = {
  chess: {
    type: 'chess',
    name: 'Chess',
    shortName: 'Chess',
    tagline: 'Classic 8×8 two-player duel',
    description:
      'Complete standard chess with castling, en passant, promotion, check, checkmate, stalemate, draws, move history and optional clocks.',
    minPlayers: 2,
    maxPlayers: 2,
    defaultMaxPlayers: 2,
    fixedPlayers: true,
    ruleset: {
      id: 'standard-chess',
      version: 1,
      name: 'Standard chess (FIDE-style rules)',
      summary:
        'Standard 8×8 chess for two players: all pawn and piece moves, castling, en passant, promotion, check/checkmate, stalemate, threefold repetition, fifty-move rule, insufficient material, draw by agreement and resignation. Optional clocks are display-only because trustless timeouts are impossible with relay timestamps alone.',
      rules: [
        'White (seat 0) moves first; players alternate one legal move per turn.',
        'Pawns move forward one square (or two from their starting rank), capture diagonally, promote on the last rank to queen, rook, bishop or knight, and may capture en passant.',
        'Castling is allowed only when neither king nor rook has moved, the king is not in check, and the path is empty and not attacked.',
        'Check, checkmate, stalemate, insufficient material, threefold repetition and the fifty-move rule are computed by the rules engine from the full move history.',
        'Draws may be offered and accepted by the opponent; either player may resign.',
        'Optional clocks use signed event timestamps for display only: no automatic timeout claim is accepted because clients cannot trust wall-clock deadlines in a serverless relay model.',
        'Rematches create a new game ID and a new signed event history; colour-swapped rematches give the requester the opposite colour.',
      ],
      sources: ['FIDE Laws of Chess (standard rules)'],
    },
  },
  damas: {
    type: 'damas',
    name: 'Portuguese Checkers (Damas)',
    shortName: 'Damas',
    tagline: 'Portuguese 8×8 flying kings',
    description:
      'Portuguese Damas on an 8×8 board: 12 men each, mandatory maximum captures, quality tie-break (kings before men), forward-only men captures, flying kings with long-range captures and traditional draw rules.',
    minPlayers: 2,
    maxPlayers: 2,
    defaultMaxPlayers: 2,
    fixedPlayers: true,
    ruleset: {
      id: 'portuguese-damas-fpd',
      version: 1,
      name: 'Portuguese Damas (FPD rules)',
      summary:
        'Selected variant: Portuguese Damas (Damas Portuguesas / Spanish-Portuguese 8×8 draughts) following the Federação Portuguesa de Damas rulebook. 8×8 board, playable dark squares, 12 men each on the three nearest rows, mandatory maximum capture (lei da quantidade), kings preferred on ties (lei da qualidade), men capture forward only, kings fly and capture along diagonals with at least one empty square between king and captured piece, captured pieces remain on the board until the full capture sequence ends.',
      rules: [
        'Board: 8×8 with 32 dark playable squares; 12 men per player on the three nearest rows; white moves first.',
        'Men move one square diagonally forward; men capture forward only by jumping an adjacent enemy into the empty square immediately beyond.',
        'Captures are mandatory. A man may make multiple forward captures in one turn, turning as needed; captured pieces are only removed after the complete sequence and cannot be jumped twice.',
        'A man reaching the opponent’s back row promotes to a king (dama) and the turn ends immediately, including during a capture sequence.',
        'A king moves any number of empty squares diagonally and captures in all four diagonal directions. Following the FPD rulebook, an enemy on an adjacent square cannot be captured: there must be at least one empty square before the enemy and at least one free landing square beyond it.',
        'Maximum capture law (lei da quantidade): if several capture sequences exist, the player must choose one capturing the largest number of pieces.',
        'Quality law (lei da qualidade): when capture counts tie, the sequence capturing the most kings (damas) is mandatory; remaining equal choices are free.',
        'Game ends when a player captures all enemy pieces or leaves the opponent with no legal move; resignation loses.',
        'Draws: agreement, threefold repetition of board + side to move, the FPD “rule of 20” (both sides have at most 4 pieces and at least one king each, 20 moves by each side without a man move or capture), and three kings (one on the long diagonal) against one king if no capture occurs within 12 moves by the stronger side.',
        'Rematches create a new game ID/history with reversed colours.',
      ],
      sources: [
        'Federação Portuguesa de Damas — Regras do Jogo de Damas Portuguesas (2025/2026)',
        'FMJD — Portuguese 64-square Damas rules',
      ],
    },
  },
  sueca: {
    type: 'sueca',
    name: 'Sueca',
    shortName: 'Sueca',
    tagline: 'Portuguese 4-player partnership trick game',
    description:
      'Traditional Portuguese Sueca with a 40-card deck, two partnerships, four players, trump from the dealer’s last card, ten tricks per deal, 120 card points and the classic partida to four games. Private hands are encrypted only for their owner.',
    minPlayers: 4,
    maxPlayers: 4,
    defaultMaxPlayers: 4,
    fixedPlayers: true,
    ruleset: {
      id: 'portuguese-sueca-partida-4',
      version: 1,
      name: 'Portuguese Sueca — partida to 4 games',
      summary:
        'Selected variant: standard Portuguese Sueca (40-card deck; ranks A > 7 > K > J > Q > 6 > 5 > 4 > 3 > 2; values 11/10/4/3/2; 120 points). Seats 1 & 3 form Team A and seats 2 & 4 form Team B. Dealer deals anticlockwise one card at a time starting with the player to the dealer’s right; the last card belongs to the dealer and its suit is trump. That player leads the first trick; winner leads the next. Follow suit if possible; otherwise play any card; highest trump wins, else highest card of the led suit. Scoring follows the common Portuguese partida to four games: 61–90 = 1 game, 91–119 = 2 games (capote), all 10 tricks = 4 games (bandeira), 120 points without all tricks = 2 games, 60–60 tie = no score and the next hand is worth one extra game. Deal rotates to the next seat after each hand.',
      rules: [
        'Four players only; partners sit opposite (seats 0 & 2 vs seats 1 & 3).',
        '40-card Portuguese deck (French suits) without 8s, 9s or 10s: Ace, 7, King, Jack, Queen, 6, 5, 4, 3, 2 in each suit.',
        'Ranking: A > 7 > K > J > Q > 6 > 5 > 4 > 3 > 2. Points: A=11, 7=10, K=4, J=3, Q=2, others=0 (120 per deck).',
        'Seat order is anticlockwise: dealing starts to the dealer’s right (next seat) and moves around; the dealer receives the last card, which is turned face up and sets the trump suit.',
        'The player to the dealer’s right leads the first trick. Players must follow the led suit when able; otherwise any card may be played (no obligation to trump or overtrump).',
        'Highest trump wins a trick; if no trump was played, the highest card of the led suit wins. The trick winner leads the next trick. Ten tricks complete a hand.',
        'Deal scoring: 61–90 points = 1 game; 91–119 = 2 games; winning all 10 tricks = 4 games (bandeira); 120 points without all 10 tricks = 2 games; 60–60 = tie (no games, +1 carry to next hand winner). First team to reach 4 games wins the partida immediately.',
        'Dealer rotates one seat anticlockwise after each hand; the next hand requires a fresh shuffle/deal by the new dealer.',
        'Private hands are delivered encrypted via NIP-44/NIP-59 gift wraps and never included in public state or action payloads. Public hand Merkle roots and per-card proofs prevent playing a card that was not in the committed hand; the dealer is trusted for shuffle fairness and full-deal composition (documented trust assumption).',
        'Resignation ends the match with the opposing team winning.',
      ],
      sources: [
        'Pagat — Sueca rules (Pagat.com)',
        'Wikipedia — Sueca (card game)',
        'Portuguese traditional Sueca scoring references (partida to four games)',
      ],
    },
  },
  moedinha: {
    type: 'moedinha',
    name: 'Coin Game (Jogo da Moedinha)',
    shortName: 'Moedinha',
    tagline: 'Hide coins, guess the total, earn your ranking',
    description:
      'Traditional Portuguese coin-guessing ranking game: every active player privately chooses coins, submits a unique private guess, and all choices are revealed atomically. Correct guessers secure the next ranking position and leave active play; the last two play a separate first-to-three-wins final duel for penultimate and last place.',
    minPlayers: 2,
    maxPlayers: 6,
    defaultMaxPlayers: 4,
    fixedPlayers: false,
    ruleset: {
      id: 'portuguese-moedinha-commit-reveal',
      version: 2,
      name: 'Portuguese Moedinha — private submissions, ranking & first-to-3 final duel',
      summary:
        '2–6 players on one shared Nostr game. The first round allows 1–3 coins per active player; every subsequent round (including final duel games) allows 0–3 coins. Coin choices and guesses are submitted privately with NIP-44/NIP-59 gift wraps to authorized active participants and bound by public salted SHA-256 commitments; public relays never see coin values or guessed numbers before reveal. Every active player must guess a unique total in the possible range; guesses cannot change after submission and the interface marks unavailable totals. Once all active players have submitted both commitments, a single atomic reveal action publishes all coins, guesses and nonces after verifying every commitment and uniqueness. Exact guessers immediately receive the next final ranking position (1st, 2nd, …), leave active play and remain visible as qualified spectators. Incorrect guessers continue; if nobody guesses correctly the round repeats. When two active players remain (or at game start with two players) a separate final duel begins: first player to win 3 individual games wins the series and finishes penultimate overall; the loser finishes last. Unresolved final games are recorded and replayed without changing the score. Full ranking and history are derived deterministically from signed events.',
      rules: [
        'First round of the game: each active player secretly chooses 1, 2 or 3 coins. All subsequent rounds: 0, 1, 2 or 3 coins. Zero is rejected in the first round.',
        'Private submissions use NIP-44/NIP-59 gift-wrapped game rumors: coin choices are self-wrapped only during selection; guesses travel only to active participants so everyone can enforce unique totals and mark unavailable numbers; spectators never receive either. Public actions carry only salted SHA-256 commitments.',
        'Guess selection starts after every active player has committed coins. Every active player must submit one integer guess in the possible total range (first round: activePlayers..3×activePlayers; later rounds: 0..3×activePlayers). Guesses must be unique across all active players and cannot be changed after submission.',
        'When every active player has submitted both coin and guess commitments, the reveal phase begins. Active players exchange NIP-44-encrypted disclosure wraps; once all disclosures are available any active client publishes one atomic reveal action containing all active players’ coin values, guesses and nonces. Every client validates the commitments, ranges and uniqueness before changing state. Reveal before submission completion or duplicate/incorrect reveals are rejected.',
        'Winning means leaving the active competition, not punishment: a player whose guess equals the revealed coin total immediately secures the next final ranking position (1st correct guesser = 1st place, next = 2nd, and so on), exits active play, and remains visible as a qualified spectator.',
        'Players who guess incorrectly stay active for the next round. If nobody guesses correctly, nobody exits and another round begins.',
        'When exactly two active players remain (or immediately for a two-player game), normal multiplayer rounds stop and a separate head-to-head final duel starts. Each final game uses the same hidden coin/guess flow; first player to win 3 individual games wins the series. Final games with no correct guess are recorded and replayed without changing the score.',
        'The final duel winner receives the penultimate ranking position and the final duel loser receives last place. Winning the final duel does not make a player first overall; earlier correct guessers keep positions 1..N-2.',
        'Full results display the complete ranking from first to last with player identity, final position, round secured, final head-to-head score where applicable, and complete round/game history.',
        'Disconnects pause the current phase deterministically without a central server timeout; a reconnecting player’s app recovers secrets from encrypted relay wraps and resumes. A player can only leave by signed resignation, which never mutates earlier validated rounds. No betting or real money is involved.',
      ],
      sources: [
        'Portuguese traditional “Jogo das Moedinhas” / “Moedas escondidas” rules (CIM-TTM; Portuguese porrinha/moedinha references)',
        'Nostr NIP-44/NIP-59 gift wrap private submissions and deterministic event replay in Nostr Pub Games',
      ],
    },
  },
}

export function isGameType(value: unknown): value is GameType {
  return typeof value === 'string' && (GAME_TYPES as string[]).includes(value)
}

export function gameTypeLabel(type: GameType): string {
  return GAME_TYPE_INFO[type]?.name ?? type
}

export function rulesetFor(type: GameType): GameRuleset {
  return GAME_TYPE_INFO[type].ruleset
}
