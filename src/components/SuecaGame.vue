<script setup lang="ts">
import { computed, ref } from 'vue'
import { Coins, Crown, LoaderCircle, Play, RefreshCw, ShieldCheck, Spade } from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import { gamesService } from '../lib/gamesService'
import { describeError, toast } from '../lib/ui'
import {
  SUECA_SUIT_NAMES,
  SUECA_SUIT_SYMBOLS,
  suecaCard,
  type SuecaCard,
  type SuecaTrick,
  type SuecaTrickCard,
} from '../lib/suecaEngine'

const props = defineProps<{ gameId: string }>()
const revision = computed(() => gamesService.revision.value)
const summary = computed(() => {
  void revision.value
  return gamesService.getGameSummary(props.gameId)
})
const state = computed(() => {
  void revision.value
  return gamesService.getReducedGame(props.gameId)?.state ?? null
})
const sueca = computed(() => state.value?.sueca ?? null)
const me = computed(() => summary.value?.participants.find((p) => p.isMe)?.pubkey ?? '')
const mySeat = computed(() => summary.value?.mySeat ?? null)
const isActive = computed(() => !!summary.value?.isActivePlayer)
const bottomSeat = computed(() => mySeat.value ?? 0)
const busy = ref(false)
const dealing = ref(false)
const error = ref('')

const handRecord = computed(() => {
  void revision.value
  return gamesService.getPrivateHand(props.gameId)
})
const myCards = computed(() => {
  const hand = handRecord.value
  if (!hand) return []
  const played = new Set(sueca.value?.playedCards ?? [])
  return hand.cards
    .filter((c) => !played.has(c.id))
    .map((c) => ({ secret: c, card: suecaCard(c.id) }))
    .filter((x): x is { secret: { id: string; salt: string }; card: SuecaCard } => !!x.card)
})
const legalIds = computed(() => {
  void revision.value
  return new Set(gamesService.getSuecaLegalCards(props.gameId))
})
const isMyTurn = computed(
  () =>
    isActive.value &&
    sueca.value?.phase === 'playing' &&
    mySeat.value !== null &&
    sueca.value?.turnSeat === mySeat.value,
)
const isMyDeal = computed(
  () =>
    isActive.value &&
    sueca.value?.phase === 'dealing' &&
    mySeat.value !== null &&
    sueca.value?.dealerSeat === mySeat.value,
)
const trumpCard = computed(() => (sueca.value?.trumpCardId ? suecaCard(sueca.value.trumpCardId) : null))

function relativePosition(seat: number): number {
  return (seat - bottomSeat.value + 4) % 4
}

function playerForSeat(seat: number) {
  return summary.value?.participants.find((p) => p.seat === seat) ?? null
}

function playerName(seat: number): string {
  const p = playerForSeat(seat)
  return p?.name || `Seat ${seat + 1}`
}

function teamOfSeat(seat: number): 'A' | 'B' {
  return seat % 2 === 0 ? 'A' : 'B'
}

function teamLabel(seat: number): string {
  return teamOfSeat(seat) === 'A' ? 'Team A (Nós)' : 'Team B (Eles)'
}

function cardPoints(card: SuecaCard): number {
  return card.points
}

function trickCardForSeat(trick: SuecaTrick | null, seat: number) {
  return trick?.cards.find((c) => c.seat === seat) ?? null
}

const currentTrick = computed(() => sueca.value?.currentTrick ?? null)
const lastDealResult = computed(() => sueca.value?.dealResults.at(-1) ?? null)
const tricksWon = computed(() => {
  const out: [number, number] = [0, 0]
  for (const t of sueca.value?.tricks ?? []) {
    if (t.winnerSeat !== null) out[t.winnerSeat % 2 === 0 ? 0 : 1]++
  }
  return out
})
const statusText = computed(() => {
  if (!sueca.value || !summary.value) return ''
  if (summary.value.result) {
    const r = summary.value.result
    if (r.outcome === 'draw') return `Draw · ${r.reason}`
    const winners = r.winnerPubkeys?.map((pk) => summary.value!.participants.find((p) => p.pubkey === pk)?.name || pk.slice(0, 8)).join(' & ')
    return `${r.winnerTeam === 'team0' ? 'Team A (Nós)' : 'Team B (Eles)'} wins${r.detail ? ` · ${r.detail}` : ''}${winners ? ` · ${winners}` : ''}`
  }
  if (sueca.value.phase === 'dealing') {
    return `Deal ${sueca.value.dealNumber} · waiting for ${playerName(sueca.value.dealerSeat)} to shuffle and deal`
  }
  if (sueca.value.phase === 'playing') {
    return `Deal ${sueca.value.dealNumber} · Trick ${sueca.value.trickNumber} · ${playerName(sueca.value.turnSeat ?? 0)} to play${sueca.value.turnSeat === sueca.value.leadSeat ? ' (leads)' : ''}`
  }
  return 'Completed'
})

async function dealCards() {
  if (dealing.value) return
  dealing.value = true
  error.value = ''
  try {
    await gamesService.dealSuecaHand(props.gameId)
  } catch (err) {
    error.value = describeError(err)
    toast(error.value, 'error')
  } finally {
    dealing.value = false
  }
}

async function playCard(cardId: string) {
  if (busy.value) return
  if (!isMyTurn.value) return
  if (!legalIds.value.has(cardId)) {
    const led = trickCardForSeat(currentTrick.value, currentTrick.value?.leaderSeat ?? 0)
    const ledCard = led ? suecaCard(led.cardId) : null
    error.value = ledCard
      ? `You must follow the led suit (${SUECA_SUIT_NAMES[ledCard.suit]}) if you have it.`
      : 'That card is not legal right now.'
    return
  }
  busy.value = true
  error.value = ''
  try {
    await gamesService.submitSuecaCard(props.gameId, cardId)
  } catch (err) {
    error.value = describeError(err)
    toast(error.value, 'error')
  } finally {
    busy.value = false
  }
}

async function refreshHands() {
  await gamesService.refreshGame(props.gameId)
}

function cardColor(card: SuecaCard): string {
  return card.suit === 'H' || card.suit === 'D' ? 'red' : 'black'
}

function trickSlots(): Array<{ pos: number; seat: number; card: SuecaTrickCard | null }> {
  const base = bottomSeat.value
  const seats = [0, 1, 2, 3].map((pos) => ({ pos, seat: (base + pos) % 4 }))
  return seats.map(({ pos, seat }) => ({
    pos,
    seat,
    card: trickCardForSeat(currentTrick.value, seat),
  }))
}
</script>

<template>
  <div class="sueca-game" data-testid="sueca-game">
    <div v-if="!sueca" class="panel game-loading"><LoaderCircle :size="18" class="spin" /> Loading Sueca state…</div>
    <template v-else>
      <div class="game-toolbar">
        <div class="status-line" data-testid="sueca-status">{{ statusText }}</div>
        <div class="toolbar-actions">
          <button type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="refreshHands"><RefreshCw :size="13" /> Refresh hand</button>
          <span v-if="sueca.trumpSuit" class="badge badge-violet" data-testid="sueca-trump">
            Trump: {{ SUECA_SUIT_SYMBOLS[sueca.trumpSuit] }} {{ SUECA_SUIT_NAMES[sueca.trumpSuit] }}
          </span>
          <span class="badge">Deal {{ sueca.dealNumber }}</span>
        </div>
      </div>

      <div class="sueca-fairness panel">
        <ShieldCheck :size="14" />
        <span>
          <strong>Private hands:</strong> each hand is delivered NIP-44/NIP-59 encrypted only to its owner and never appears in public events.
          The dealer is trusted for shuffle fairness and full-deck composition; Merkle hand roots + per-card proofs prevent playing cards outside your dealt hand.
          Follow-suit is enforced by honest clients because other players cannot inspect your hidden hand.
        </span>
      </div>

      <div class="sueca-layout">
        <section class="table-panel panel">
          <div class="table-grid" data-testid="sueca-table">
            <div
              v-for="slot in trickSlots()"
              :key="slot.pos"
              class="seat-card"
              :class="[
                `pos-${slot.pos}`,
                {
                  active: sueca.phase === 'playing' && sueca.turnSeat === slot.seat,
                  dealer: sueca.dealerSeat === slot.seat,
                  local: slot.seat === mySeat,
                },
              ]"
            >
              <div class="seat-head">
                <ProfileAvatar :pubkey="playerForSeat(slot.seat)?.pubkey ?? ''" :name="playerForSeat(slot.seat)?.name" size="sm" />
                <div class="seat-copy">
                  <strong>{{ playerName(slot.seat) }}</strong>
                  <span class="muted small">{{ teamLabel(slot.seat) }} · {{ sueca.handCounts[slot.seat] ?? 0 }} cards</span>
                </div>
                <span v-if="sueca.dealerSeat === slot.seat" class="badge">Dealer</span>
                <span v-if="sueca.phase === 'playing' && sueca.turnSeat === slot.seat" class="turn-dot" title="Current player" />
              </div>
              <div v-if="trickCardForSeat(currentTrick, slot.seat)" class="played-card">
                <div v-if="suecaCard(trickCardForSeat(currentTrick, slot.seat)!.cardId)" class="playing-card small" :class="cardColor(suecaCard(trickCardForSeat(currentTrick, slot.seat)!.cardId)!)">
                  <span class="rank">{{ suecaCard(trickCardForSeat(currentTrick, slot.seat)!.cardId)!.rank }}</span>
                  <span class="suit">{{ SUECA_SUIT_SYMBOLS[suecaCard(trickCardForSeat(currentTrick, slot.seat)!.cardId)!.suit] }}</span>
                </div>
                <span v-else class="muted small">{{ trickCardForSeat(currentTrick, slot.seat)!.cardId }}</span>
                <span v-if="suecaCard(trickCardForSeat(currentTrick, slot.seat)!.cardId)?.points" class="badge badge-violet">{{ suecaCard(trickCardForSeat(currentTrick, slot.seat)!.cardId)!.points }} pts</span>
              </div>
              <div v-else class="empty-trick muted small">{{ sueca.handCounts[slot.seat] === 0 ? 'No cards' : 'Waiting…' }}</div>
            </div>

            <div class="table-center">
              <div class="trump-box">
                <span class="field-label">Trump</span>
                <template v-if="trumpCard">
                  <div class="playing-card small" :class="cardColor(trumpCard)" data-testid="sueca-trump-card">
                    <span class="rank">{{ trumpCard.rank }}</span>
                    <span class="suit">{{ SUECA_SUIT_SYMBOLS[trumpCard.suit] }}</span>
                  </div>
                  <span class="muted small">{{ SUECA_SUIT_NAMES[trumpCard.suit] }}</span>
                </template>
                <span v-else class="muted small">Not dealt yet</span>
              </div>
              <div class="scoreboard">
                <div class="score-row">
                  <span>Team A (Nós)</span>
                  <strong>{{ sueca.teamTrickPoints[0] }} pts</strong>
                  <em>{{ sueca.teamGames[0] }} games</em>
                </div>
                <div class="score-row">
                  <span>Team B (Eles)</span>
                  <strong>{{ sueca.teamTrickPoints[1] }} pts</strong>
                  <em>{{ sueca.teamGames[1] }} games</em>
                </div>
                <div class="muted small">Tricks {{ tricksWon[0] }}–{{ tricksWon[1] }} · first to {{ 4 }} games{{ sueca.tieCarry ? ` · next hand +${sueca.tieCarry}` : '' }}</div>
              </div>
            </div>
          </div>
        </section>

        <aside class="sueca-side">
          <section class="panel side-panel">
            <h3><Spade :size="15" /> Deal status</h3>
            <p v-if="sueca.phase === 'dealing'" class="small muted">
              {{ isMyDeal ? 'You are the dealer for this hand. Shuffle securely, deal 10 cards to each player anticlockwise, turn the dealer’s last card face up as trump, and send each hand encrypted to its owner.' : `${playerName(sueca.dealerSeat)} must shuffle and deal. If the dealer is offline, the table waits; any player may refresh from relays.` }}
            </p>
            <button v-if="isMyDeal" type="button" class="btn btn-primary" data-testid="sueca-deal-btn" :disabled="dealing" @click="dealCards">
              <LoaderCircle v-if="dealing" :size="14" class="spin" /><Play v-else :size="14" />
              {{ dealing ? 'Shuffling & dealing…' : 'Shuffle & deal 10 cards each' }}
            </button>
            <p v-if="sueca.phase === 'playing'" class="small muted">
              Follow the led suit when possible. Highest trump wins; otherwise highest card of the led suit.
            </p>
            <div v-if="lastDealResult" class="deal-result" data-testid="sueca-last-deal">
              <strong>Deal {{ lastDealResult.dealNumber }}</strong>
              <span class="small">Team A {{ lastDealResult.teamPoints[0] }} · Team B {{ lastDealResult.teamPoints[1] }}{{ lastDealResult.tie ? ' · tie (same +1 carry)' : '' }}</span>
              <span class="small muted">Games awarded: {{ lastDealResult.gamesAwarded[0] }}–{{ lastDealResult.gamesAwarded[1] }}{{ lastDealResult.bandeiraTeam !== null ? ' · Bandeira!' : '' }}</span>
            </div>
            <ul class="tiny-list">
              <li>40-card deck: A,7,K,J,Q,6,5,4,3,2; points 11/10/4/3/2; 120 total.</li>
              <li>61–90 = 1 game · 91–119 = 2 · all 10 tricks = 4 (bandeira) · 60–60 tie carries +1 game.</li>
              <li>Dealer rotates one seat after each hand; first to 4 games wins the partida.</li>
            </ul>
          </section>
          <section class="panel side-panel">
            <h3><Coins :size="15" /> Hand & stray cards</h3>
            <p v-if="!isActive && !summary?.isParticipant" class="small muted">Spectator view: only played cards and public scores are visible; private hands are encrypted for their owners only.</p>
            <p v-else-if="!isActive" class="small muted">You are no longer active in this match. Public played cards and scores remain visible.</p>
            <p v-else-if="!handRecord" class="small muted">Waiting for your encrypted hand from the dealer. If the deal is committed and the hand did not arrive, press Refresh hand or check relays.</p>
            <ul v-else class="tiny-list">
              <li>Your private hand is decrypted locally and cached encrypted to your own key.</li>
              <li>{{ myCards.length }} card{{ myCards.length === 1 ? '' : 's' }} remaining in your hand.</li>
              <li>{{ isMyTurn ? 'Your turn — play a highlighted legal card.' : 'Wait for your turn.' }}</li>
            </ul>
          </section>
        </aside>
      </div>

      <section v-if="isActive && sueca.phase === 'playing'" class="hand-panel panel">
        <div class="hand-head">
          <h3><Crown :size="15" /> Your hand <span class="muted small">— only you can see these cards</span></h3>
          <span class="badge" :class="{ 'badge-green': isMyTurn }">{{ isMyTurn ? 'Your turn' : `Waiting for ${playerName(sueca.turnSeat ?? 0)}` }}</span>
        </div>
        <div v-if="myCards.length" class="hand-cards" data-testid="sueca-hand">
          <button
            v-for="item in myCards"
            :key="item.secret.id"
            type="button"
            class="playing-card hand-card"
            :class="[
              cardColor(item.card),
              {
                legal: isMyTurn && legalIds.has(item.card.id),
                illegal: isMyTurn && !legalIds.has(item.card.id),
                disabled: !isMyTurn || busy,
              },
            ]"
            :disabled="!isMyTurn || busy || !legalIds.has(item.card.id)"
            :data-card="item.card.id"
            :aria-label="`${item.card.rank} of ${SUECA_SUIT_NAMES[item.card.suit]} (${item.card.points} points)`"
            @click="playCard(item.card.id)"
          >
            <span class="rank">{{ item.card.rank }}</span>
            <span class="suit">{{ SUECA_SUIT_SYMBOLS[item.card.suit] }}</span>
            <span v-if="item.card.points" class="points">{{ item.card.points }}</span>
          </button>
        </div>
        <p v-else class="muted small">No cards in hand.</p>
        <div v-if="error" class="banner banner-error" data-testid="sueca-error">{{ error }}</div>
        <p v-if="isMyTurn && myCards.length" class="muted small">Cards you must follow with are enabled; others are dimmed. Following-suit is enforced by the play client and honest clients validate card ownership by Merkle proof.</p>
      </section>
      <section v-else-if="sueca.phase === 'dealing' && !isMyDeal && isActive" class="hand-panel panel">
        <p class="muted small"><LoaderCircle :size="14" class="spin" /> Waiting for {{ playerName(sueca.dealerSeat) }} to deal…</p>
      </section>
      <section v-else-if="sueca.phase === 'completed' && lastDealResult" class="hand-panel panel">
        <h3><Crown :size="15" /> Match completed</h3>
        <p class="small">Team A {{ sueca.teamGames[0] }} — {{ sueca.teamGames[1] }} Team B</p>
      </section>

      <section v-if="sueca.dealResults.length > 1" class="panel history-panel">
        <h3>Deal history</h3>
        <div class="deal-history">
          <div v-for="deal in sueca.dealResults" :key="deal.dealNumber" class="deal-row">
            <strong>Deal {{ deal.dealNumber }}</strong>
            <span>A {{ deal.teamPoints[0] }} : {{ deal.teamPoints[1] }} B</span>
            <span class="muted">Games {{ deal.gamesAwarded[0] }}–{{ deal.gamesAwarded[1] }}{{ deal.tie ? ' · tie' : '' }}{{ deal.bandeiraTeam !== null ? ' · bandeira' : '' }}</span>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.sueca-game { display: flex; flex-direction: column; gap: 12px; }
.game-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.status-line { font-size: 14px; font-weight: 700; }
.toolbar-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.sueca-fairness { display: flex; align-items: flex-start; gap: 8px; padding: 9px 12px; font-size: 11.5px; color: var(--text-soft); line-height: 1.5; }
.sueca-fairness svg { color: var(--amber); flex: none; margin-top: 2px; }
.sueca-layout { display: grid; grid-template-columns: minmax(0, 1fr) 290px; gap: 14px; align-items: start; }
.table-panel { padding: 12px; }
.table-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr) minmax(0, 1fr); grid-template-rows: auto auto auto; gap: 10px; align-items: stretch; min-height: 420px; }
.seat-card { padding: 8px 10px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.seat-card.pos-2 { grid-column: 2; grid-row: 1; }
.seat-card.pos-1 { grid-column: 1; grid-row: 2; align-self: center; }
.seat-card.pos-3 { grid-column: 3; grid-row: 2; align-self: center; }
.seat-card.pos-0 { grid-column: 2; grid-row: 3; }
.seat-card.active { border-color: rgba(250, 204, 21, 0.65); background: rgba(250, 204, 21, 0.07); }
.seat-card.dealer { box-shadow: inset 0 0 0 1px rgba(103, 232, 249, 0.3); }
.seat-card.local { background: rgba(255,255,255,0.055); }
.seat-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
.seat-copy { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.seat-copy strong { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.turn-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--amber); flex: none; }
.played-card { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-height: 58px; }
.empty-trick { min-height: 58px; display: flex; align-items: center; }
.table-center { grid-column: 2; grid-row: 2; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 8px; border-radius: 14px; border: 1px dashed var(--border); background: rgba(9, 9, 11, 0.4); text-align: center; }
.trump-box { display: flex; flex-direction: column; align-items: center; gap: 4px; }
.scoreboard { width: 100%; display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
.score-row { display: grid; grid-template-columns: 1fr auto auto; gap: 6px; align-items: baseline; text-align: left; padding: 4px 6px; border-radius: 8px; background: rgba(255,255,255,0.035); }
.score-row em { color: var(--muted); font-style: normal; font-size: 11px; }
.playing-card { position: relative; width: 50px; height: 70px; border-radius: 8px; background: #fafafa; border: 1px solid #d4d4d8; box-shadow: 0 3px 8px rgba(0, 0, 0, 0.35); display: inline-flex; flex-direction: column; align-items: center; justify-content: center; gap: 0; font-weight: 800; flex: none; user-select: none; }
.playing-card.red { color: #dc2626; }
.playing-card.black { color: #18181b; }
.playing-card .rank { font-size: 17px; line-height: 1; }
.playing-card .suit { font-size: 20px; line-height: 1; }
.playing-card .points { position: absolute; top: 3px; right: 4px; font-size: 9px; font-weight: 700; opacity: 0.7; }
.playing-card.small { width: 42px; height: 58px; border-radius: 7px; }
.playing-card.small .rank { font-size: 14px; }
.playing-card.small .suit { font-size: 16px; }
.sueca-side { display: flex; flex-direction: column; gap: 12px; }
.side-panel { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.side-panel h3 { font-size: 13px; display: flex; align-items: center; gap: 6px; }
.deal-result { display: flex; flex-direction: column; gap: 2px; padding: 8px; border-radius: 9px; background: rgba(255,255,255,0.04); }
.tiny-list { margin: 0; padding-left: 16px; color: var(--muted); font-size: 11.5px; display: flex; flex-direction: column; gap: 4px; }
.hand-panel { padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.hand-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.hand-head h3 { font-size: 13px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.hand-cards { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.hand-card { width: clamp(48px, 10vw, 64px); height: clamp(68px, 14vw, 90px); cursor: pointer; transition: transform 0.12s ease, opacity 0.12s ease; }
.hand-card .rank { font-size: clamp(17px, 4vw, 22px); }
.hand-card .suit { font-size: clamp(20px, 4.5vw, 26px); }
.hand-card.legal { box-shadow: 0 0 0 2px var(--amber), 0 4px 10px rgba(0,0,0,0.4); transform: translateY(-3px); }
.hand-card.legal:hover { transform: translateY(-7px); }
.hand-card.illegal, .hand-card.disabled { opacity: 0.38; cursor: not-allowed; transform: none; }
.history-panel { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.deal-history { display: flex; flex-direction: column; gap: 5px; }
.deal-row { display: grid; grid-template-columns: 70px 100px 1fr; gap: 8px; font-size: 12px; align-items: baseline; }
.game-loading { padding: 18px; display: flex; align-items: center; gap: 8px; font-size: 13px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 920px) {
  .sueca-layout { grid-template-columns: 1fr; }
  .sueca-side { order: 2; }
}
@media (max-width: 620px) {
  .table-grid { grid-template-columns: 1fr; grid-template-rows: auto; min-height: 0; }
  .seat-card.pos-0, .seat-card.pos-1, .seat-card.pos-2, .seat-card.pos-3, .table-center { grid-column: 1; grid-row: auto; }
  .table-center { order: 2; }
  .seat-card.pos-0 { order: 5; }
  .seat-card.pos-1 { order: 1; }
  .seat-card.pos-2 { order: 0; }
  .seat-card.pos-3 { order: 3; }
  .deal-row { grid-template-columns: 1fr; gap: 2px; }
  .playing-card.small { width: 36px; height: 50px; }
}
</style>
