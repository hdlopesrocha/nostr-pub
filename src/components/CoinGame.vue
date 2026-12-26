<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  Check,
  Coins,
  Crown,
  Eye,
  Hand,
  ListOrdered,
  LoaderCircle,
  LockKeyhole,
  Share2,
  ShieldCheck,
  Sparkles,
  Trophy,
  Users,
} from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import { gamesService } from '../lib/gamesService'
import { describeError, toast } from '../lib/ui'
import {
  COIN_FINAL_TARGET,
  coinRoundBounds,
  type CoinRankingEntry,
  type CoinRoundHistory,
} from '../lib/coinGameEngine'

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
const coin = computed(() => state.value?.coin ?? null)
const me = computed(() => summary.value?.participants.find((p) => p.isMe)?.pubkey ?? '')
const myParticipant = computed(() => summary.value?.participants.find((p) => p.isMe) ?? null)
const activePubkeys = computed(() => (coin.value?.activePubkeys ?? []).map((p) => p.toLowerCase()))
const activeSet = computed(() => new Set(activePubkeys.value))
const isActive = computed(() => !!me.value && activeSet.value.has(me.value))
const isFinalist = computed(
  () =>
    !!coin.value?.final &&
    !!me.value &&
    Object.prototype.hasOwnProperty.call(coin.value.final.wins, me.value),
)
const bounds = computed(() =>
  coin.value
    ? coinRoundBounds(coin.value)
    : { minCoins: 1, maxCoins: 3, minGuess: 0, maxGuess: 0 },
)
const coinOptions = computed(() => {
  const out: number[] = []
  for (let n = bounds.value.minCoins; n <= bounds.value.maxCoins; n++) out.push(n)
  return out
})
const guessOptions = computed(() => {
  const out: number[] = []
  for (let n = bounds.value.minGuess; n <= bounds.value.maxGuess; n++) out.push(n)
  return out
})
const myChoice = computed(() => {
  void revision.value
  return gamesService.getMyCoinChoice(props.gameId)
})
const guessAvailability = computed(() => {
  void revision.value
  return gamesService.getCoinGuessAvailability(props.gameId)
})
const revealStatus = computed(() => {
  void revision.value
  return gamesService.getCoinRevealStatus(props.gameId)
})
const takenSet = computed(() => new Set(guessAvailability.value.taken))
const myCommitted = computed(() => !!coin.value?.round.commitments[me.value])
const myGuessCommitted = computed(() => !!coin.value?.round.guessCommitments[me.value])
const selectedCoins = ref(1)
const busy = ref(false)
const error = ref('')
const shareBusy = ref(false)
const shareError = ref('')

const activeCount = computed(() => activePubkeys.value.length)
const totalPlayers = computed(() => summary.value?.participants.length ?? 0)
const phaseText = computed(() => {
  switch (coin.value?.phase) {
    case 'committing':
      return 'Coin selection'
    case 'guessing':
      return 'Guess selection'
    case 'revealing':
      return 'Revealing'
    case 'completed':
      return 'Completed'
    default:
      return ''
  }
})

const statusText = computed(() => {
  if (!coin.value || !summary.value) return ''
  if (summary.value.result) {
    const r = summary.value.result
    if (r.outcome === 'draw') return `Draw · ${r.reason}`
    if (coin.value.final) {
      const winner = r.winnerPubkeys?.[0]
      const entry = coin.value.ranking.find((e) => e.pubkey === winner)
      const name = nameFor(winner ?? '')
      return `Final duel winner · ${name}${entry ? ` · ${ordinal(entry.position)} of ${totalPlayers.value}` : ''}${r.detail ? ` · ${r.detail}` : ''}`
    }
    const winner = summary.value.participants.find((p) => p.pubkey === r.winnerPubkeys?.[0])?.name || ''
    return `Winner · ${winner}${r.detail ? ` · ${r.detail}` : ''}`
  }
  if (coin.value.final?.active) {
    return `Final duel · first to ${coin.value.final.target || COIN_FINAL_TARGET} wins · Game ${coin.value.final.round} · ${phaseText.value}`
  }
  return `Round ${coin.value.roundNumber} · ${phaseText.value}`
})

const progress = computed(() => {
  const n = activeCount.value
  if (!coin.value) return { label: '', done: 0, total: n }
  if (coin.value.phase === 'committing') {
    return {
      label: 'Private coin submissions',
      done: Object.keys(coin.value.round.commitments).length,
      total: n,
    }
  }
  if (coin.value.phase === 'guessing') {
    return {
      label: 'Private unique guesses',
      done: Object.keys(coin.value.round.guessCommitments).length,
      total: n,
    }
  }
  if (coin.value.phase === 'revealing') {
    return { label: 'Atomic reveal in progress', done: n, total: n }
  }
  return { label: 'Game completed', done: n, total: n }
})

const missingActors = computed(() => {
  if (!coin.value) return []
  if (coin.value.phase === 'committing') {
    return coin.value.activePubkeys
      .filter((p) => !coin.value!.round.commitments[p])
      .map((p) => nameFor(p))
  }
  if (coin.value.phase === 'guessing') {
    return coin.value.activePubkeys
      .filter((p) => !coin.value!.round.guessCommitments[p])
      .map((p) => nameFor(p))
  }
  if (coin.value.phase === 'revealing') {
    return revealStatus.value.missing.map((p) => nameFor(p))
  }
  return []
})

const lastResolved = computed<CoinRoundHistory | null>(() => coin.value?.lastResolved ?? null)
const displayTotal = ref(0)
let totalTimer: ReturnType<typeof setTimeout> | null = null

function animateTotal(): void {
  if (totalTimer) {
    clearTimeout(totalTimer)
    totalTimer = null
  }
  const target = lastResolved.value?.total ?? 0
  if (!lastResolved.value) {
    displayTotal.value = 0
    return
  }
  const startedAt = Date.now()
  const duration = 520
  displayTotal.value = 0
  const step = () => {
    const progressRatio = Math.min(1, (Date.now() - startedAt) / duration)
    displayTotal.value = Math.round(target * progressRatio)
    if (progressRatio < 1) {
      totalTimer = setTimeout(step, 28)
    } else {
      displayTotal.value = target
      totalTimer = null
    }
  }
  step()
}

watch(
  () => lastResolved.value?.roundId,
  () => animateTotal(),
  { immediate: true },
)

watch(
  () => coin.value?.roundId,
  () => {
    const b = bounds.value
    selectedCoins.value = b.minCoins <= 1 && b.maxCoins >= 1 ? 1 : b.minCoins
  },
)

function ordinal(n: number): string {
  const abs = Math.abs(Math.floor(n))
  const mod100 = abs % 100
  const suffix = mod100 >= 11 && mod100 <= 13 ? 'th' : abs % 10 === 1 ? 'st' : abs % 10 === 2 ? 'nd' : abs % 10 === 3 ? 'rd' : 'th'
  return `${abs}${suffix}`
}

function nameFor(pubkey: string): string {
  if (!pubkey) return '—'
  return summary.value?.participants.find((p) => p.pubkey === pubkey)?.name || pubkey.slice(0, 8)
}

function playerFor(pubkey: string) {
  return summary.value?.participants.find((p) => p.pubkey === pubkey) ?? null
}

function exitInfo(pubkey: string) {
  return coin.value?.exited.find((e) => e.pubkey === pubkey) ?? null
}

function rankingEntryFor(pubkey: string): CoinRankingEntry | null {
  return coin.value?.ranking.find((e) => e.pubkey === pubkey) ?? null
}

function reasonLabel(entry: CoinRankingEntry): string {
  switch (entry.reason) {
    case 'correct':
      return `Qualified · round ${entry.roundNumber}`
    case 'final-winner':
      return `Final duel winner · penultimate${entry.finalScore ? ` · ${entry.finalScore}` : ''}`
    case 'final-loser':
      return `Final duel loser · last place${entry.finalScore ? ` · ${entry.finalScore}` : ''}`
    case 'resigned':
      return `Resigned · forfeited`
    case 'last-remaining':
      return `Last remaining`
    default:
      return entry.reason
  }
}

function statusLabelFor(pubkey: string): string {
  const entry = rankingEntryFor(pubkey)
  if (entry) return reasonLabel(entry)
  if (coin.value?.final?.active && Object.prototype.hasOwnProperty.call(coin.value.final.wins, pubkey)) {
    return `Finalist · ${coin.value.final.wins[pubkey] ?? 0} win${(coin.value.final.wins[pubkey] ?? 0) === 1 ? '' : 's'}`
  }
  if (activeSet.value.has(pubkey)) return 'Active'
  const p = playerFor(pubkey)
  if (p?.status === 'qualified') return 'Qualified spectator'
  if (p?.status === 'resigned') return 'Resigned'
  if (p?.status === 'completed') return 'Completed'
  return p?.status ?? 'Spectator'
}

function statusClassFor(pubkey: string): string {
  const entry = rankingEntryFor(pubkey)
  if (entry) return `rank-${entry.reason}`
  if (coin.value?.final?.active && Object.prototype.hasOwnProperty.call(coin.value.final.wins, pubkey)) return 'finalist'
  if (activeSet.value.has(pubkey)) return 'active'
  const p = playerFor(pubkey)
  if (p?.status === 'qualified') return 'qualified'
  if (p?.status === 'resigned') return 'resigned'
  return 'completed'
}

const rankingRows = computed(() => {
  if (!coin.value || !summary.value) return []
  const c = coin.value
  const rows = summary.value.participants.map((p) => {
    const entry = rankingEntryFor(p.pubkey)
    const historyForPlayer = c.history.filter((h) => c.history.length > 0 && h.coins && Object.prototype.hasOwnProperty.call(h.coins, p.pubkey))
    const roundsPlayed = historyForPlayer.length
    const successfulGuesses = c.history.filter((h) => h.correctPubkey === p.pubkey).length
    const roundWonLabel = entry
      ? entry.finalRound
        ? `Won in final duel game ${entry.finalRound} (round ${entry.roundNumber})`
        : `Won in round ${entry.roundNumber}`
      : '—'
    return {
      pubkey: p.pubkey,
      name: p.name,
      isMe: p.isMe,
      seat: p.seat,
      position: entry?.position ?? null,
      positionLabel: entry ? ordinal(entry.position) : '—',
      entry,
      roundsPlayed,
      successfulGuesses,
      statusLabel: statusLabelFor(p.pubkey),
      statusClass: statusClassFor(p.pubkey),
      roundWonLabel,
      finalScoreLabel: entry?.finalScore ?? null,
    }
  })
  return rows.sort((a, b) => {
    if (a.position !== null && b.position !== null) return a.position - b.position
    if (a.position !== null) return -1
    if (b.position !== null) return 1
    const af = a.statusClass === 'finalist' ? 0 : 1
    const bf = b.statusClass === 'finalist' ? 0 : 1
    return af - bf || a.seat - b.seat
  })
})

function displayParticipants() {
  return [...(summary.value?.participants ?? [])].sort((a, b) => a.seat - b.seat)
}

function handStateFor(pubkey: string): 'closed' | 'out' {
  const p = playerFor(pubkey)
  if (exitInfo(pubkey) || p?.status === 'qualified' || p?.status === 'resigned') return 'out'
  if (coin.value && coin.value.phase === 'completed') return 'out'
  return 'closed'
}

function handCaption(pubkey: string): string {
  if (!coin.value) return ''
  const p = playerFor(pubkey)
  if (p?.status === 'qualified') {
    const entry = rankingEntryFor(pubkey)
    return entry ? `Qualified · ${ordinal(entry.position)} place` : 'Qualified spectator'
  }
  if (p?.status === 'resigned') return 'Resigned spectator'
  if (coin.value.phase === 'completed') return 'Match completed'
  if (coin.value.phase === 'committing') {
    return coin.value.round.commitments[pubkey] ? 'Coin hand locked privately' : 'Choosing coins privately…'
  }
  if (coin.value.phase === 'guessing') {
    return coin.value.round.guessCommitments[pubkey] ? 'Guess locked privately' : 'Choosing secret guess…'
  }
  if (coin.value.phase === 'revealing') return 'Revealing disclosures…'
  return ''
}

function playerBadge(pubkey: string): string {
  if (!coin.value) return ''
  if (coin.value.phase === 'committing' && coin.value.round.commitments[pubkey]) return 'Coins locked'
  if (coin.value.phase === 'guessing' && coin.value.round.guessCommitments[pubkey]) return 'Guess locked'
  return ''
}

const finalScores = computed(() => {
  const f = coin.value?.final
  if (!f) return []
  const seatOrder = new Map((summary.value?.participants ?? []).map((p) => [p.pubkey, p.seat]))
  return Object.keys(f.wins)
    .map((pubkey) => {
      const entry = rankingEntryFor(pubkey)
      return {
        pubkey,
        name: nameFor(pubkey),
        isMe: pubkey === me.value,
        wins: f.wins[pubkey] ?? 0,
        needs: Math.max(0, (f.target || COIN_FINAL_TARGET) - (f.wins[pubkey] ?? 0)),
        seat: seatOrder.get(pubkey) ?? 99,
        resultLabel: entry?.reason === 'final-winner' ? 'Series winner · penultimate' : entry?.reason === 'final-loser' ? 'Series loser · last' : '',
      }
    })
    .sort((a, b) => a.seat - b.seat)
})

interface FinalGameRow extends CoinRoundHistory {
  running: Record<string, number>
  scoreLabel: string
  seriesDecided: boolean
}

const finalGames = computed<FinalGameRow[]>(() => {
  const f = coin.value?.final
  if (!f || !coin.value) return []
  const duellists = Object.keys(f.wins)
  const running: Record<string, number> = Object.fromEntries(duellists.map((p) => [p, 0]))
  return coin.value.history
    .filter((h) => h.finalRound !== null)
    .map((h) => {
      if (h.correctPubkey) running[h.correctPubkey] = (running[h.correctPubkey] ?? 0) + 1
      const scoreLabel = `${running[duellists[0]] ?? 0}–${running[duellists[1]] ?? 0}`
      return {
        ...h,
        running: { ...running },
        scoreLabel,
        seriesDecided: !!h.winnerPubkey && h.winnerPubkey === h.correctPubkey,
      }
    })
})

const lastResolvedRows = computed(() => {
  const r = lastResolved.value
  if (!r) return []
  return r.guesses.map((g) => ({
    pubkey: g.pubkey,
    name: nameFor(g.pubkey),
    guess: g.guess,
    coins: r.coins[g.pubkey] ?? 0,
    correct: r.correctPubkey === g.pubkey,
  }))
})

const resolvedTotalFormula = computed(() => {
  const r = lastResolved.value
  if (!r) return ''
  return r.guesses.map((g) => r.coins[g.pubkey] ?? 0).join(' + ')
})

function roundLabel(r: Pick<CoinRoundHistory, 'finalRound' | 'roundNumber'>): string {
  return r.finalRound !== null ? `Final duel game ${r.finalRound}` : `Round ${r.roundNumber}`
}

function formatHistoryCoins(r: CoinRoundHistory): string {
  return r.guesses
    .map((g) => `${nameFor(g.pubkey)}: ${r.coins[g.pubkey] ?? 0} coin${(r.coins[g.pubkey] ?? 0) === 1 ? '' : 's'} → guessed ${g.guess}`)
    .join(' · ')
}

async function lockCoins() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await gamesService.submitCoinCommit(props.gameId, selectedCoins.value)
  } catch (err) {
    error.value = describeError(err)
    toast(error.value, 'error')
  } finally {
    busy.value = false
  }
}

async function submitGuess(guess: number) {
  if (busy.value || takenSet.value.has(guess) || !guessAvailability.value.canGuess) return
  busy.value = true
  error.value = ''
  try {
    await gamesService.submitCoinGuess(props.gameId, guess)
  } catch (err) {
    error.value = describeError(err)
    toast(error.value, 'error')
  } finally {
    busy.value = false
  }
}

async function revealNow() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await gamesService.submitCoinReveal(props.gameId)
  } catch (err) {
    error.value = describeError(err)
    toast(error.value, 'error')
  } finally {
    busy.value = false
  }
}

async function shareResult() {
  if (shareBusy.value) return
  shareBusy.value = true
  shareError.value = ''
  try {
    await gamesService.shareResult(props.gameId)
    toast('Final result shared to Nostr Social', 'success')
  } catch (err) {
    shareError.value = describeError(err)
    toast(shareError.value, 'error')
  } finally {
    shareBusy.value = false
  }
}

onBeforeUnmount(() => {
  if (totalTimer) {
    clearTimeout(totalTimer)
    totalTimer = null
  }
})
</script>

<template>
  <div class="coin-game" data-testid="coin-game">
    <div v-if="!coin" class="panel game-loading"><LoaderCircle :size="18" class="spin" /> Loading Coin Game state…</div>
    <template v-else>
      <div class="game-toolbar">
        <div class="status-line" data-testid="coin-status">{{ statusText }}</div>
        <div class="toolbar-actions">
          <span class="badge badge-violet" data-testid="coin-active-count">{{ activeCount }} active</span>
          <span class="badge">{{ coin.phase === 'completed' ? 'Completed' : `Round ${coin.roundNumber}` }}</span>
          <span v-if="coin.final" class="badge badge-amber">Final · first to {{ coin.final.target || COIN_FINAL_TARGET }}</span>
        </div>
      </div>

      <!-- Dedicated final head-to-head duel screen -->
      <section v-if="coin.final" class="final-duel panel" data-testid="coin-final-duel">
        <header class="final-duel-head">
          <div>
            <h2><Crown :size="18" /> Final duel — first to {{ coin.final.target || COIN_FINAL_TARGET }} wins</h2>
            <p class="small muted">
              {{ coin.final.active ? `Game ${coin.final.round} · ${phaseText}` : 'Series completed' }}. The series winner finishes
              {{ ordinal(totalPlayers - 1) }} (penultimate); the loser finishes {{ ordinal(totalPlayers) }} (last). This series does not decide first place overall.
            </p>
          </div>
          <span class="badge" :class="coin.final.active ? 'badge-amber' : 'badge-green'">{{ coin.final.active ? 'Final duel active' : 'Final duel complete' }}</span>
        </header>
        <div class="final-scores" data-testid="coin-final-score">
          <div
            v-for="entry in finalScores"
            :key="entry.pubkey"
            class="final-score"
            :class="{ me: entry.isMe, leader: entry.wins > 0 && entry.wins >= Math.max(...finalScores.map((e) => e.wins)) }"
          >
            <ProfileAvatar :pubkey="entry.pubkey" :name="entry.name" size="sm" />
            <div class="final-player-copy">
              <strong>{{ entry.name }} <span v-if="entry.isMe" class="muted">(you)</span></strong>
              <span v-if="entry.resultLabel" class="small muted">{{ entry.resultLabel }}</span>
              <span v-else-if="coin.final.active" class="small muted">
                {{ entry.needs > 0 ? `Needs ${entry.needs} more win${entry.needs === 1 ? '' : 's'} to win the series` : 'Series reached — awaiting confirmation' }}
              </span>
            </div>
            <span class="score-dots" aria-label="Final series score">
              <span v-for="i in (coin.final.target || COIN_FINAL_TARGET)" :key="i" class="score-dot" :class="{ won: entry.wins >= i }"></span>
            </span>
            <strong class="final-wins mono">{{ entry.wins }}</strong>
          </div>
        </div>
        <div v-if="finalGames.length" class="final-games" data-testid="coin-final-history">
          <h3><ListOrdered :size="14" /> Individual final games</h3>
          <div v-for="g in finalGames" :key="g.roundId" class="final-game-row" data-testid="coin-final-game-row">
            <strong>Game {{ g.finalRound }}</strong>
            <span>total {{ g.total }}</span>
            <span>{{ g.correctPubkey ? `${nameFor(g.correctPubkey)} won` : 'No correct guess — replayed' }}</span>
            <span class="mono">{{ g.scoreLabel }}</span>
            <span v-if="g.seriesDecided" class="badge badge-green">Series won</span>
          </div>
        </div>
      </section>

      <div class="progress-panel panel">
        <div class="progress-steps">
          <span class="step" :class="{ active: coin.phase === 'committing', done: coin.phase !== 'committing' }">
            <LockKeyhole :size="13" /> 1. Coin selection
          </span>
          <span class="step" :class="{ active: coin.phase === 'guessing', done: ['revealing', 'completed'].includes(coin.phase) }">
            <Hand :size="13" /> 2. Secret unique guess
          </span>
          <span class="step" :class="{ active: coin.phase === 'revealing', done: coin.phase === 'completed' }">
            <Eye :size="13" /> 3. Simultaneous reveal
          </span>
        </div>
        <span class="small muted" data-testid="coin-progress">{{ progress.label }} · {{ progress.done }}/{{ progress.total }}</span>
      </div>

      <div class="coin-layout">
        <div class="coin-main">
          <!-- Final results: complete ranking + complete game history + share -->
          <section v-if="summary?.status === 'completed'" class="final-results panel" data-testid="coin-final-results">
            <header class="results-head">
              <div>
                <h2><Trophy :size="18" /> Final results</h2>
                <p class="small muted">Complete ranking from first to last with secured round, final-duel score and game history.</p>
              </div>
              <button type="button" class="btn btn-outline btn-sm" :disabled="shareBusy" data-testid="coin-share-result-btn" @click="shareResult">
                <LoaderCircle v-if="shareBusy" :size="13" class="spin" /><Share2 v-else :size="13" /> Share result
              </button>
            </header>
            <div v-if="shareError" class="banner banner-error">{{ shareError }}</div>
            <div class="final-results-list" data-testid="coin-complete-ranking">
              <div
                v-for="row in rankingRows"
                :key="`result-${row.pubkey}`"
                class="final-result-row"
                :class="[row.statusClass, { me: row.isMe }]"
                :data-final-position="row.position"
              >
                <span class="result-position">{{ row.position ? ordinal(row.position) : '—' }}</span>
                <ProfileAvatar :pubkey="row.pubkey" :name="row.name" size="sm" />
                <div class="result-copy">
                  <strong>{{ row.name }} <span v-if="row.isMe" class="muted">(you)</span></strong>
                  <span class="muted small">{{ row.roundWonLabel }}</span>
                  <span v-if="row.finalScoreLabel" class="muted small">Final head-to-head: {{ row.finalScoreLabel }}</span>
                </div>
                <span class="badge">{{ row.statusLabel }}</span>
              </div>
            </div>
            <div v-if="coin.history.length" class="complete-history" data-testid="coin-complete-history">
              <h3><ListOrdered :size="14" /> Complete game history</h3>
              <div v-for="r in coin.history" :key="`hist-${r.roundId}`" class="complete-history-row" data-testid="coin-history-row">
                <strong>{{ roundLabel(r) }}</strong>
                <span>Total {{ r.total }}</span>
                <span :class="{ 'correct-text': !!r.correctPubkey }">
                  {{ r.correctPubkey ? `${nameFor(r.correctPubkey)} guessed correctly${r.finalRound !== null ? ' (final game win)' : ` and secured ${ordinal(coin.ranking.find((e) => e.pubkey === r.correctPubkey)?.position ?? 0)} place`}` : 'No correct guess' }}
                </span>
                <span v-if="r.winnerPubkey" class="badge badge-green">{{ r.finalRound !== null ? 'Series won' : 'Qualified' }}</span>
                <span class="history-detail small muted">{{ formatHistoryCoins(r) }}</span>
              </div>
            </div>
          </section>

          <div class="players-table panel" data-testid="coin-table">
            <article
              v-for="p in displayParticipants()"
              :key="p.pubkey"
              class="player-hand"
              :class="{
                me: p.isMe,
                active: p.status === 'active',
                qualified: p.status === 'qualified',
                resigned: p.status === 'resigned',
                completed: p.status === 'completed',
                finalist: coin.final && Object.prototype.hasOwnProperty.call(coin.final.wins, p.pubkey),
              }"
              :data-pubkey="p.pubkey"
              :data-status="p.status"
            >
              <header>
                <ProfileAvatar :pubkey="p.pubkey" :name="p.name" size="sm" />
                <div class="player-meta">
                  <strong>{{ p.name }} <span v-if="p.isMe" class="muted">(you)</span></strong>
                  <span class="muted small">
                    Seat {{ p.seat + 1 }} · {{ rankingEntryFor(p.pubkey) ? reasonLabel(rankingEntryFor(p.pubkey)!) : coin.final && Object.prototype.hasOwnProperty.call(coin.final.wins, p.pubkey) ? 'Final duel finalist' : p.status === 'qualified' ? 'Qualified spectator' : p.status === 'resigned' ? 'Resigned spectator' : p.status === 'completed' ? 'Completed' : 'Active player' }}
                  </span>
                </div>
                <span v-if="playerBadge(p.pubkey) && p.status === 'active'" class="badge badge-green"><Check :size="11" /> {{ playerBadge(p.pubkey) }}</span>
                <span v-else-if="rankingEntryFor(p.pubkey)" class="badge badge-violet">{{ ordinal(rankingEntryFor(p.pubkey)!.position) }}</span>
                <span v-else-if="coin.final && Object.prototype.hasOwnProperty.call(coin.final.wins, p.pubkey)" class="badge badge-amber">Finalist</span>
              </header>
              <div class="hand-visual" :class="handStateFor(p.pubkey)">
                <template v-if="handStateFor(p.pubkey) === 'closed'">
                  <span class="fist" aria-label="Closed hand — coin choice hidden">✊</span>
                  <div class="hand-caption">
                    <strong>Closed hand</strong>
                    <span class="muted small">{{ handCaption(p.pubkey) }}</span>
                  </div>
                </template>
                <template v-else>
                  <span class="fist out" aria-label="Not competing in active rounds">👋</span>
                  <div class="hand-caption">
                    <strong>{{ handCaption(p.pubkey) }}</strong>
                    <span class="muted small">
                      {{ exitInfo(p.pubkey) ? `Left active play in round ${exitInfo(p.pubkey)!.roundNumber}` : coin.final && Object.prototype.hasOwnProperty.call(coin.final.wins, p.pubkey) ? 'Final duel completed' : 'Spectator' }}
                    </span>
                  </div>
                </template>
              </div>
              <div v-if="p.status === 'active' && coin.phase === 'committing'" class="commit-state">
                <span class="mono small">{{ coin.round.commitments[p.pubkey] ? `commitment ${coin.round.commitments[p.pubkey].slice(0, 14)}…` : 'No coin commitment yet' }}</span>
              </div>
              <div v-if="p.status === 'active' && coin.phase === 'guessing'" class="commit-state">
                <span class="mono small">{{ coin.round.guessCommitments[p.pubkey] ? `guess commitment ${coin.round.guessCommitments[p.pubkey].slice(0, 14)}…` : 'No guess commitment yet' }}</span>
              </div>
            </article>
          </div>

          <div v-if="lastResolved" :key="lastResolved.roundId" class="resolved-panel panel" data-testid="coin-last-resolved">
            <div class="resolved-head">
              <h3><Sparkles :size="15" /> {{ roundLabel(lastResolved) }} revealed</h3>
              <span class="badge badge-green">All commitments verified</span>
            </div>
            <div class="resolved-summary">
              <div class="total-box">
                <span class="field-label">Actual total</span>
                <strong class="total-big" data-testid="coin-total">{{ displayTotal }} <span class="small muted">coins</span></strong>
                <span class="mono small muted calc-line">{{ resolvedTotalFormula }} = {{ lastResolved.total }}</span>
              </div>
              <div v-if="lastResolved.correctPubkey" class="qualified-banner" data-testid="coin-round-qualifier">
                <Trophy :size="16" />
                <span v-if="lastResolved.finalRound !== null">
                  <strong>{{ nameFor(lastResolved.correctPubkey) }}</strong> won final duel game {{ lastResolved.finalRound }}
                  <template v-if="lastResolved.winnerPubkey === lastResolved.correctPubkey">
                    — series won {{ lastResolved.winnerPubkey ? ordinal(rankingEntryFor(lastResolved.winnerPubkey)?.position ?? totalPlayers - 1) : '' }} overall (penultimate)!
                  </template>
                  <template v-else> · series score now {{ finalGames.at(-1)?.scoreLabel ?? '' }}</template>
                </span>
                <span v-else>
                  <strong>{{ nameFor(lastResolved.correctPubkey) }}</strong> guessed {{ lastResolved.total }} exactly, secured
                  <strong>{{ ordinal(coin.ranking.find((e) => e.pubkey === lastResolved?.correctPubkey)?.position ?? 0) }} place</strong>
                  and left active play as a qualified spectator.
                </span>
              </div>
              <div v-else class="muted small">Nobody guessed {{ lastResolved.total }} — nobody leaves active play and another {{ lastResolved.finalRound !== null ? 'final game' : 'round' }} begins.</div>
            </div>
            <div class="revealed-hands">
              <div
                v-for="(row, idx) in lastResolvedRows"
                :key="row.pubkey"
                class="revealed-hand"
                :class="{ correct: row.correct }"
                :style="{ animationDelay: `${idx * 65}ms` }"
                data-testid="coin-revealed-hand"
              >
                <ProfileAvatar :pubkey="row.pubkey" :name="row.name" size="sm" />
                <strong>{{ row.name }}</strong>
                <span class="open-coins" aria-label="Revealed hand">
                  <span class="coin-token" v-for="i in row.coins" :key="i" aria-hidden="true"></span>
                  <span v-if="row.coins === 0" class="empty-hand-label">empty hand</span>
                  {{ row.coins }} coin{{ row.coins === 1 ? '' : 's' }}
                </span>
                <span class="revealed-guess mono" data-testid="coin-revealed-guess">guessed {{ row.guess }}</span>
                <span v-if="row.correct" class="badge badge-green"><Check :size="11" /> Exact guess</span>
              </div>
            </div>
            <div class="muted small">All coin and guess commitments were verified before this single simultaneous reveal. Total {{ lastResolved.total }}.</div>
          </div>
        </div>

        <aside class="coin-side">
          <section class="panel control-panel" data-testid="coin-controls">
            <h3><Coins :size="15" /> Your action</h3>

            <template v-if="!isActive">
              <div class="spectator-note" data-testid="coin-spectator-note">
                <Eye :size="15" />
                <span v-if="myParticipant?.status === 'qualified'">
                  <strong>You qualified{{ rankingEntryFor(myParticipant.pubkey) ? ` in ${ordinal(rankingEntryFor(myParticipant.pubkey)!.position)} place` : '' }} and left active play.</strong>
                  Your final position is secured; you remain in the room as a qualified spectator and cannot submit further actions.
                </span>
                <span v-else-if="myParticipant?.status === 'resigned'"><strong>You resigned.</strong> You remain in the room as a spectator.</span>
                <span v-else-if="coin.phase === 'completed' && rankingEntryFor(me)"><strong>Game completed.</strong> You finished {{ ordinal(rankingEntryFor(me)!.position) }} place.</span>
                <span v-else><strong>Spectator mode.</strong> You can watch public state and the simultaneous reveal but cannot submit coins, guesses, disclosures or reveals.</span>
              </div>
            </template>

            <template v-else-if="coin.phase === 'committing'">
              <p class="small muted rule-hint">
                {{ coin.roundNumber === 1 ? 'First round: choose 1, 2 or 3 coins.' : 'Subsequent round: choose 0, 1, 2 or 3 coins.' }}
                Only you can read your choice before reveal; other players see a closed hand and a salted commitment.
              </p>
              <div class="my-hand-preview" data-testid="coin-hand-preview">
                <span class="my-hand-label">Your hand</span>
                <div class="hand-tokens">
                  <template v-if="myCommitted">
                    <span v-for="i in myChoice.coins ?? 0" :key="i" class="coin-token big" aria-hidden="true"></span>
                    <span v-if="(myChoice.coins ?? 0) === 0" class="empty-hand-label">empty hand (0)</span>
                  </template>
                  <template v-else>
                    <span v-for="i in selectedCoins" :key="i" class="coin-token big" :class="{ ghost: selectedCoins === 0 }" aria-hidden="true"></span>
                    <span v-if="selectedCoins === 0" class="empty-hand-label">empty hand (0)</span>
                  </template>
                </div>
                <span class="small muted">{{ myCommitted ? `${myChoice.coins ?? 0} coin${(myChoice.coins ?? 0) === 1 ? '' : 's'} locked privately` : `${selectedCoins} coin${selectedCoins === 1 ? '' : 's'} selected` }}</span>
              </div>
              <p v-if="myCommitted" class="small success-note" data-testid="coin-committed-note">
                <LockKeyhole :size="13" /> Your coin hand is locked: <strong>{{ myChoice.coins ?? 0 }} coin{{ (myChoice.coins ?? 0) === 1 ? '' : 's' }}</strong> (hidden from other players).
              </p>
              <div v-if="!myCommitted" class="coin-choices">
                <button
                  v-for="n in coinOptions"
                  :key="n"
                  type="button"
                  class="btn coin-choice-btn"
                  :class="selectedCoins === n ? 'btn-primary' : 'btn-outline'"
                  :data-testid="`coin-choice-${n}`"
                  :aria-pressed="selectedCoins === n"
                  :disabled="busy"
                  @click="selectedCoins = n"
                >
                  <Coins :size="15" /> {{ n }}
                </button>
              </div>
              <button v-if="!myCommitted" type="button" class="btn btn-primary" data-testid="coin-commit-btn" :disabled="busy" @click="lockCoins">
                <LoaderCircle v-if="busy" :size="14" class="spin" /><LockKeyhole v-else :size="14" />
                Lock hand &amp; submit privately
              </button>
              <p class="muted small">A random 32-byte nonce is kept in an encrypted self-wrap and local encrypted storage until reveal. You cannot change a finalized submission.</p>
            </template>

            <template v-else-if="coin.phase === 'guessing'">
              <div v-if="myGuessCommitted || guessAvailability.myGuess !== null" class="small success-note" data-testid="coin-guess-locked">
                <Check :size="13" /> Your guess is locked: <strong>{{ guessAvailability.myGuess ?? myChoice.myGuess }}</strong>.
                It stays hidden from public relays/spectators until the simultaneous reveal. Waiting for remaining active players.
              </div>
              <template v-else-if="guessAvailability.canGuess">
                <p class="small">
                  Submit your <strong>unique secret guess</strong> for the total of {{ activeCount }} active hand{{ activeCount === 1 ? '' : 's' }}.
                  Possible totals: <strong>{{ bounds.minGuess }}–{{ bounds.maxGuess }}</strong>. You cannot change your guess after submitting.
                </p>
                <div class="taken-list" data-testid="coin-taken-guesses">
                  <span class="field-label">Unavailable totals</span>
                  <div v-if="guessAvailability.taken.length" class="taken-chips">
                    <span v-for="t in guessAvailability.taken" :key="t" class="taken-chip mono">{{ t }} taken</span>
                  </div>
                  <span v-else class="muted small">No totals are known to be taken yet. Taken numbers update from private submissions by active players.</span>
                </div>
                <div class="guess-choices">
                  <button
                    v-for="g in guessOptions"
                    :key="g"
                    type="button"
                    class="btn btn-outline btn-sm guess-choice-btn"
                    :class="{ unavailable: takenSet.has(g) }"
                    :data-testid="`coin-guess-${g}`"
                    :data-taken="takenSet.has(g) ? 'true' : 'false'"
                    :disabled="busy || takenSet.has(g)"
                    :aria-label="takenSet.has(g) ? `${g} (already taken)` : `Guess ${g}`"
                    @click="submitGuess(g)"
                  >
                    {{ g }}<span v-if="takenSet.has(g)" class="taken-mark" aria-hidden="true">×</span>
                  </button>
                </div>
                <p class="muted small">Guesses are sent encrypted only to active participants so uniqueness can be enforced without a server; public events contain only salted commitments. Other players’ guessed numbers are not displayed until reveal.</p>
              </template>
              <p v-else class="small muted">Waiting for your private submission state to sync from relays…</p>
            </template>

            <template v-else-if="coin.phase === 'revealing'">
              <div class="reveal-wait" data-testid="coin-reveal-wait">
                <p class="small">
                  <strong>All coin and guess commitments are submitted.</strong> Active players are exchanging encrypted reveal disclosures.
                  All hands, totals and guesses will be published together in one atomic reveal event.
                </p>
                <p v-if="revealStatus.missing.length" class="muted small">
                  Waiting for private reveal disclosure from: {{ revealStatus.missing.map((p) => nameFor(p)).join(', ') }}.
                  Missing players pause deterministically — no central timeout changes the rules; reconnecting publishes their disclosure, or they can sign a resignation.
                </p>
                <p v-else class="small success-note">All disclosures ready — publishing the simultaneous reveal automatically.</p>
              </div>
              <button type="button" class="btn btn-outline" data-testid="coin-reveal-btn" :disabled="busy" @click="revealNow">
                <LoaderCircle v-if="busy" :size="14" class="spin" /><Eye v-else :size="14" />
                Publish reveal now
              </button>
            </template>

            <template v-else>
              <div class="spectator-note">
                <Trophy :size="15" />
                <span><strong>Game completed.</strong> The complete ranking and history are shown above; you can share the final result through Nostr.</span>
              </div>
            </template>

            <div v-if="error" class="banner banner-error" data-testid="coin-error">{{ error }}</div>
            <p v-if="missingActors.length && coin.phase !== 'revealing'" class="muted small waiting-note" data-testid="coin-missing-actors">
              Waiting for: {{ missingActors.join(', ') }}. Rounds pause without a central server timeout — the player can reconnect (private submissions recover from encrypted relay wraps) or sign a resignation.
            </p>
          </section>

          <section class="panel side-panel ranking-panel" data-testid="coin-ranking">
            <h3><ListOrdered :size="15" /> Current ranking</h3>
            <div class="ranking-list">
              <div
                v-for="row in rankingRows"
                :key="`rank-${row.pubkey}`"
                class="ranking-row"
                :class="[row.statusClass, { me: row.isMe }]"
                :data-pubkey="row.pubkey"
                :data-status="row.statusClass"
              >
                <span class="rank-pos" :class="{ secured: row.position !== null }">{{ row.positionLabel }}</span>
                <ProfileAvatar :pubkey="row.pubkey" :name="row.name" size="sm" />
                <div class="ranking-copy">
                  <strong>{{ row.name }} <span v-if="row.isMe" class="muted">(you)</span></strong>
                  <span class="muted small">{{ row.roundsPlayed }} round{{ row.roundsPlayed === 1 ? '' : 's' }} played · {{ row.successfulGuesses }} correct guess{{ row.successfulGuesses === 1 ? '' : 'es' }}</span>
                  <span class="ranking-status small">{{ row.statusLabel }}</span>
                </div>
              </div>
            </div>
            <p class="muted small">Positions are secured in the order players guess the exact total. Qualified players leave active play; the last two contest a separate first-to-{{ COIN_FINAL_TARGET }} final duel.</p>
          </section>

          <section class="panel side-panel">
            <h3><Users :size="15" /> Spectators ({{ summary?.spectatorCount ?? 0 }})</h3>
            <div v-if="summary?.spectators.length" class="spectator-list">
              <div v-for="s in summary.spectators" :key="s.pubkey" class="spectator-row">
                <ProfileAvatar :pubkey="s.pubkey" :name="s.name" size="sm" />
                <strong>{{ s.name }}</strong>
                <span class="muted small">{{ s.kind }}</span>
              </div>
            </div>
            <p v-else class="muted small">No spectators yet.</p>
            <p class="muted small">Spectators never receive private coin/guess wraps or reveal disclosures; they see only public commitments and the final public reveal.</p>
          </section>

          <section v-if="coin.history.length && summary?.status !== 'completed'" class="panel side-panel">
            <h3><Sparkles :size="15" /> Round history</h3>
            <div class="round-history">
              <div v-for="r in [...coin.history].reverse()" :key="r.roundId" class="round-row">
                <strong>{{ roundLabel(r) }}</strong>
                <span>total {{ r.total }}</span>
                <span class="muted">{{ r.correctPubkey ? `${nameFor(r.correctPubkey)} correct` : 'no correct guess' }}</span>
              </div>
            </div>
          </section>

          <section class="panel side-panel">
            <h3><ShieldCheck :size="15" /> Rules &amp; privacy</h3>
            <ul class="tiny-list">
              <li>First round: 1–3 coins. Every subsequent round and final-duel game: 0–3 coins.</li>
              <li>Every active player submits a unique secret guess in the possible total range; guesses cannot be changed after submission.</li>
              <li>Coin choices are self-encrypted; guesses are encrypted only to active participants for uniqueness/availability; public events expose only salted commitments until one atomic reveal after all submissions.</li>
              <li>Exact guessers immediately secure the next ranking position (1st, 2nd, …), leave active play and remain qualified spectators. Incorrect guessers continue; no correct guess repeats the round.</li>
              <li>Last two active players enter a separate first-to-3-wins final duel: series winner finishes penultimate, loser finishes last.</li>
              <li>No central timeout: disconnected players pause the phase until reconnect or signed resignation. No betting or real money.</li>
            </ul>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>

<style scoped>
.coin-game { display: flex; flex-direction: column; gap: 12px; }
.game-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.status-line { font-size: 14px; font-weight: 700; }
.toolbar-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.btn.danger { color: var(--red); }
.final-duel { padding: 14px; display: flex; flex-direction: column; gap: 10px; border-color: rgba(250, 204, 21, 0.45); background: linear-gradient(135deg, rgba(250, 204, 21, 0.12), rgba(255, 255, 255, 0.025)); }
.final-duel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap; }
.final-duel-head h2 { font-size: 16px; display: flex; align-items: center; gap: 7px; color: var(--amber); }
.final-scores { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.final-score { display: flex; align-items: center; gap: 9px; padding: 10px; border-radius: 12px; border: 1px solid var(--border); background: rgba(9, 9, 11, 0.35); min-width: 0; }
.final-score.me { border-color: rgba(255, 255, 255, 0.5); }
.final-score.leader { border-color: rgba(250, 204, 21, 0.55); }
.final-player-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.final-player-copy strong { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.final-wins { font-size: 22px; }
.score-dots { display: inline-flex; gap: 4px; }
.score-dot { width: 11px; height: 11px; border-radius: 50%; border: 1px solid var(--muted); }
.score-dot.won { background: var(--amber); border-color: var(--amber); }
.final-games { display: flex; flex-direction: column; gap: 5px; border-top: 1px solid var(--border); padding-top: 8px; }
.final-games h3 { font-size: 12.5px; display: flex; align-items: center; gap: 5px; }
.final-game-row { display: grid; grid-template-columns: 78px 64px 1fr auto auto; gap: 7px; align-items: center; font-size: 11.5px; padding: 3px 0; }
.progress-panel { padding: 9px 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.progress-steps { display: flex; gap: 12px; flex-wrap: wrap; }
.step { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--faint); }
.step.active { color: var(--text); font-weight: 700; }
.step.done { color: var(--green); }
.coin-layout { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 14px; align-items: start; }
.coin-main { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.final-results { padding: 14px; display: flex; flex-direction: column; gap: 11px; border-color: rgba(134, 239, 172, 0.4); }
.results-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; flex-wrap: wrap; }
.results-head h2 { font-size: 16px; display: flex; align-items: center; gap: 7px; }
.final-results-list { display: flex; flex-direction: column; gap: 6px; }
.final-result-row { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 10px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.025); flex-wrap: wrap; }
.final-result-row.me { border-color: rgba(255, 255, 255, 0.42); background: rgba(255, 255, 255, 0.055); }
.final-result-row.rank-final-winner, .final-result-row.rank-final-loser { border-color: rgba(250, 204, 21, 0.4); }
.result-position { font-family: var(--font-mono); font-weight: 800; min-width: 34px; color: var(--amber); }
.result-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.result-copy strong { font-size: 12.5px; }
.complete-history { display: flex; flex-direction: column; gap: 5px; border-top: 1px solid var(--border); padding-top: 8px; }
.complete-history h3 { font-size: 12.5px; display: flex; align-items: center; gap: 5px; }
.complete-history-row { display: grid; grid-template-columns: 110px 62px 1fr auto; gap: 6px; align-items: baseline; font-size: 11.5px; padding: 4px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.05); }
.complete-history-row .history-detail { grid-column: 1 / -1; overflow-wrap: anywhere; }
.correct-text { color: var(--green); }
.players-table { padding: 12px; display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr)); gap: 10px; }
.player-hand { padding: 10px; border-radius: 13px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.025); display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.player-hand.me { border-color: rgba(255, 255, 255, 0.38); background: rgba(255, 255, 255, 0.055); }
.player-hand.qualified, .player-hand.resigned, .player-hand.completed { opacity: 0.82; }
.player-hand.finalist { border-color: rgba(250, 204, 21, 0.45); }
.player-hand header { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.player-meta { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.player-meta strong { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hand-visual { display: flex; align-items: center; gap: 10px; padding: 8px; border-radius: 11px; background: rgba(9, 9, 11, 0.25); }
.fist { font-size: 34px; line-height: 1; filter: drop-shadow(0 3px 5px rgba(0, 0, 0, 0.45)); }
.fist.out { filter: grayscale(0.4); }
.hand-caption { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.commit-state { font-size: 10.5px; color: var(--muted); overflow-wrap: anywhere; }
.resolved-panel, .side-panel, .control-panel { padding: 12px; display: flex; flex-direction: column; gap: 9px; }
.resolved-panel { animation: revealPop 0.4s ease both; border-color: rgba(134, 239, 172, 0.35); }
@keyframes revealPop { from { opacity: 0; transform: translateY(6px) scale(0.99); } }
.resolved-head { display: flex; justify-content: space-between; align-items: center; gap: 7px; flex-wrap: wrap; }
.resolved-panel h3, .side-panel h3, .control-panel h3 { font-size: 13px; display: flex; align-items: center; gap: 6px; }
.resolved-summary { display: flex; flex-direction: column; gap: 6px; }
.total-box { display: flex; flex-direction: column; gap: 1px; }
.total-big { font-size: 30px; font-family: var(--font-mono); display: block; animation: totalPop 0.55s ease both; }
.calc-line { overflow-wrap: anywhere; }
@keyframes totalPop { from { transform: scale(0.94); color: var(--amber); } 60% { transform: scale(1.06); } }
.qualified-banner { display: flex; align-items: flex-start; gap: 7px; padding: 8px 10px; border-radius: 10px; background: var(--green-soft); color: var(--green); font-size: 12.5px; line-height: 1.45; }
.qualified-banner svg { flex: none; margin-top: 2px; }
.revealed-hands { display: flex; flex-direction: column; gap: 6px; }
.revealed-hand { display: grid; grid-template-columns: auto 1fr auto auto auto; gap: 7px; align-items: center; font-size: 12px; padding: 6px; border-radius: 9px; border: 1px solid transparent; border-bottom: 1px solid rgba(255, 255, 255, 0.05); animation: handReveal 0.36s ease both; }
@keyframes handReveal { from { opacity: 0; transform: translateY(5px) scale(0.98); } }
.revealed-hand.correct { border-color: rgba(134, 239, 172, 0.55); background: var(--green-soft); }
.open-coins { font-weight: 700; display: inline-flex; align-items: center; gap: 3px; flex-wrap: wrap; }
.coin-token { display: inline-block; width: 12px; height: 12px; border-radius: 50%; background: radial-gradient(circle at 35% 30%, #fde68a, #d97706); border: 1px solid #b45309; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.3); flex: none; }
.coin-token.big { width: 22px; height: 22px; }
.coin-token.ghost { opacity: 0.25; }
.empty-hand-label { font-size: 11px; color: var(--muted); }
.revealed-guess { font-size: 13px; font-weight: 800; padding: 2px 8px; border-radius: 8px; background: rgba(255, 255, 255, 0.08); }
.coin-side { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.control-panel { border-color: rgba(255, 255, 255, 0.18); }
.spectator-note { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; padding: 9px; border-radius: 10px; background: var(--cyan-soft); color: var(--text-soft); line-height: 1.5; }
.spectator-note svg { color: var(--cyan); flex: none; margin-top: 2px; }
.rule-hint { line-height: 1.5; }
.my-hand-preview { display: flex; flex-direction: column; gap: 5px; padding: 9px; border-radius: 11px; border: 1px solid var(--border); background: rgba(9, 9, 11, 0.35); }
.my-hand-label { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); font-weight: 700; }
.hand-tokens { display: flex; align-items: center; gap: 6px; min-height: 26px; }
.success-note { display: flex; align-items: flex-start; gap: 5px; color: var(--green); line-height: 1.45; }
.success-note svg { flex: none; margin-top: 2px; }
.coin-choices { display: flex; gap: 8px; }
.coin-choice-btn { flex: 1; justify-content: center; padding: 10px 12px; font-size: 15px; }
.taken-list { display: flex; flex-direction: column; gap: 4px; }
.taken-chips { display: flex; gap: 5px; flex-wrap: wrap; }
.taken-chip { font-size: 10.5px; padding: 2px 7px; border-radius: 99px; border: 1px solid rgba(248, 113, 113, 0.45); color: var(--red); background: rgba(248, 113, 113, 0.08); }
.guess-choices { display: flex; gap: 6px; flex-wrap: wrap; }
.guess-choice-btn { min-width: 42px; font-family: var(--font-mono); font-weight: 700; position: relative; }
.guess-choice-btn.unavailable { opacity: 0.42; text-decoration: line-through; cursor: not-allowed; }
.taken-mark { margin-left: 3px; color: var(--red); }
.reveal-wait { display: flex; flex-direction: column; gap: 6px; line-height: 1.5; }
.waiting-note { line-height: 1.5; border-top: 1px solid var(--border); padding-top: 7px; }
.spectator-list { display: flex; flex-direction: column; gap: 5px; }
.spectator-row { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.ranking-panel { gap: 8px; }
.ranking-list { display: flex; flex-direction: column; gap: 6px; }
.ranking-row { display: grid; grid-template-columns: 34px auto 1fr; gap: 7px; align-items: center; padding: 6px; border-radius: 10px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); }
.ranking-row.me { border-color: rgba(255, 255, 255, 0.4); background: rgba(255, 255, 255, 0.05); }
.ranking-row.active { border-left: 3px solid var(--green); }
.ranking-row.finalist { border-color: rgba(250, 204, 21, 0.45); border-left: 3px solid var(--amber); }
.ranking-row.rank-correct, .ranking-row.rank-final-winner { border-left: 3px solid var(--cyan); }
.ranking-row.rank-final-loser, .ranking-row.rank-resigned { opacity: 0.75; }
.rank-pos { font-family: var(--font-mono); font-weight: 800; font-size: 12px; color: var(--muted); text-align: center; }
.rank-pos.secured { color: var(--amber); }
.ranking-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.ranking-copy strong { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ranking-status { color: var(--text-soft); line-height: 1.35; }
.round-history { display: flex; flex-direction: column; gap: 5px; }
.round-row { display: grid; grid-template-columns: 86px 60px 1fr; gap: 6px; font-size: 11.5px; align-items: baseline; }
.tiny-list { margin: 0; padding-left: 16px; color: var(--muted); font-size: 11.5px; display: flex; flex-direction: column; gap: 4px; }
.game-loading { padding: 18px; display: flex; align-items: center; gap: 8px; font-size: 13px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 980px) {
  .coin-layout { grid-template-columns: 1fr; }
  .coin-side { order: 2; }
}
@media (max-width: 640px) {
  .final-scores { grid-template-columns: 1fr; }
  .final-game-row { grid-template-columns: 68px 1fr; }
  .final-game-row > :nth-child(n + 3) { grid-column: 2; }
  .players-table { grid-template-columns: 1fr 1fr; }
  .revealed-hand { grid-template-columns: auto 1fr; }
  .revealed-hand > :nth-child(n + 3) { grid-column: 2; }
  .complete-history-row { grid-template-columns: 1fr 1fr; }
  .complete-history-row > :nth-child(n + 3) { grid-column: 1 / -1; }
  .round-row { grid-template-columns: 1fr; }
}
@media (max-width: 430px) {
  .players-table { grid-template-columns: 1fr; }
}
</style>
