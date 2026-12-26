<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Check, Coins, Copy, Crown, Eye, Gamepad2, LoaderCircle, Play, RotateCcw, Share2, ShieldCheck, UserPlus, Users,
} from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import { gamesService, type GameSummary } from '../lib/gamesService'
import { GAME_TYPE_INFO } from '../lib/gameRules'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{ game: GameSummary; compact?: boolean }>()
const emit = defineEmits<{
  (e: 'open', gameId: string): void
  (e: 'invite', gameId: string): void
  (e: 'profile', pubkey: string): void
  (e: 'changed'): void
}>()

const busy = ref(false)
const error = ref('')

const info = computed(() => GAME_TYPE_INFO[props.game.gameType])
const icon = computed(() => {
  switch (props.game.gameType) {
    case 'chess':
      return Crown
    case 'damas':
      return ShieldCheck
    case 'sueca':
      return Users
    default:
      return Coins
  }
})
const statusLabel = computed(() => {
  const map: Record<string, string> = {
    draft: 'Draft',
    waiting: 'Waiting',
    'invitation-pending': 'Invitation pending',
    ready: 'Ready',
    starting: 'Starting',
    active: 'Active',
    paused: 'Paused',
    final: 'Final stage',
    completed: 'Completed',
    cancelled: 'Cancelled',
  }
  return map[props.game.status] ?? props.game.status
})
const statusClass = computed(() => {
  if (props.game.status === 'active') return 'badge-green'
  if (props.game.status === 'final') return 'badge-violet'
  if (props.game.status === 'completed') return 'badge-violet'
  if (props.game.status === 'waiting' || props.game.status === 'ready' || props.game.status === 'invitation-pending') return 'badge-cyan'
  return ''
})
const createdLabel = computed(() => {
  try {
    return new Date(props.game.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
})
const REASON_LABELS: Record<string, string> = {
  checkmate: 'Checkmate',
  stalemate: 'Stalemate',
  threefold: 'Threefold repetition',
  'fifty-moves': 'Fifty-move rule',
  'insufficient-material': 'Insufficient material',
  agreement: 'Agreement',
  resignation: 'Resignation',
  'no-moves': 'No legal moves',
  'twenty-moves': 'Twenty-move rule',
  forcada: 'Forçada',
  partida: 'Partida',
  final: 'Final',
  'last-remaining': 'Last remaining',
  cancelled: 'Cancelled',
}

function formatReason(reason: string): string {
  return REASON_LABELS[reason] ?? reason.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

const resultLabel = computed(() => {
  const r = props.game.result
  if (!r) return ''
  if (r.outcome === 'draw') return `Draw · ${formatReason(r.reason)}`
  if (r.outcome === 'cancelled') return 'Cancelled'
  const names = r.winnerPubkeys.map((pk) => props.game.participants.find((p) => p.pubkey === pk)?.name || pk.slice(0, 8)).join(' & ')
  return `Winner: ${r.winnerTeam === 'team0' ? 'Team A' : r.winnerTeam === 'team1' ? 'Team B' : names || '—'}${r.reason ? ` · ${formatReason(r.reason)}` : ''}`
})

async function run(fn: () => Promise<unknown>, ok?: string) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await fn()
    if (ok) toast(ok, 'success')
    emit('changed')
  } catch (err) {
    error.value = describeError(err)
    toast(error.value, 'error')
  } finally {
    busy.value = false
  }
}

async function join() {
  await run(() => gamesService.joinGame(props.game.gameId), 'Joined game')
  emit('open', props.game.gameId)
}

async function watch() {
  await run(() => gamesService.watchGame(props.game.gameId))
  emit('open', props.game.gameId)
}

async function copyRef() {
  const uri = gamesService.shareReference(props.game.gameId)
  if (!uri) return
  try {
    await navigator.clipboard.writeText(uri)
    toast('Game reference copied', 'success')
  } catch {
    toast(uri, 'info')
  }
}

async function shareToSocial() {
  await run(() => gamesService.publishSocialShare(props.game.gameId), 'Posted game reference to Nostr Social')
}

async function rematch() {
  await run(async () => {
    const created = await gamesService.requestRematch(props.game.gameId)
    emit('open', created.gameId)
  }, 'Rematch created')
}
</script>

<template>
  <article class="game-card panel" :class="{ compact }" :data-game-id="game.gameId" :data-game-type="game.gameType" :data-game-status="game.status">
    <header class="card-head">
      <span class="game-icon"><component :is="icon" :size="20" /></span>
      <div class="card-title">
        <div class="title-row">
          <h3>{{ game.title }}</h3>
          <span class="badge">{{ game.gameTypeName }}</span>
          <span class="badge" :class="statusClass">{{ statusLabel }}</span>
          <span class="badge">{{ game.visibility === 'private' ? 'Private' : 'Public' }}</span>
        </div>
        <div class="creator-row">
          <button type="button" class="creator-btn" @click="emit('profile', game.creator)">
            <ProfileAvatar :pubkey="game.creator" :name="game.creatorName" size="sm" :link="false" />
            <span>{{ game.creatorName }}</span>
          </button>
          <span class="muted small">· {{ createdLabel }}</span>
        </div>
      </div>
    </header>

    <div class="card-meta">
      <span><Users :size="13" /> {{ game.participantCount }}/{{ game.maxPlayers }} players</span>
      <span v-if="game.availableSeats > 0" class="badge badge-green">{{ game.availableSeats }} seat{{ game.availableSeats === 1 ? '' : 's' }} open</span>
      <span>{{ game.ruleset }} v{{ game.rulesetVersion }}</span>
      <span>{{ game.spectatorsAllowed ? 'Spectators allowed' : 'No spectators' }}</span>
      <span>{{ game.phase }}</span>
      <span v-if="game.conflicts || game.rejectedActions" class="muted">{{ game.conflicts }} conflict{{ game.conflicts === 1 ? '' : 's' }}</span>
    </div>

    <p v-if="resultLabel" class="result-line" :class="{ draw: game.result?.outcome === 'draw' }">{{ resultLabel }}</p>

    <div v-if="!compact && game.participants.length" class="participants-line">
      <span v-for="p in game.participants.slice(0, 4)" :key="p.pubkey" class="mini-player">
        <ProfileAvatar :pubkey="p.pubkey" :name="p.name" size="sm" />
        <span>{{ p.name }}</span>
      </span>
      <span v-if="game.spectatorCount" class="muted small"><Eye :size="11" /> {{ game.spectatorCount }}</span>
    </div>

    <div v-if="error" class="banner banner-error">{{ error }}</div>

    <footer class="card-actions">
      <button v-if="!game.isParticipant && game.canJoin" type="button" class="btn btn-primary btn-sm" :data-testid="`game-join-${game.gameId}`" :disabled="busy" @click="join">
        <LoaderCircle v-if="busy" :size="13" class="spin" /><Play v-else :size="13" /> Join
      </button>
      <button v-if="!game.isParticipant && game.canSpectate" type="button" class="btn btn-outline btn-sm" :data-testid="`game-watch-${game.gameId}`" :disabled="busy" @click="watch">
        <Eye :size="13" /> {{ game.isWatched ? 'Open watched game' : 'Watch' }}
      </button>
      <button v-if="game.isParticipant || game.isWatched || game.isCreator" type="button" class="btn btn-outline btn-sm" :data-testid="`game-open-${game.gameId}`" @click="emit('open', game.gameId)">
        Open game
      </button>
      <button v-if="(game.isParticipant || game.isCreator) && !['completed', 'cancelled'].includes(game.status)" type="button" class="btn btn-ghost btn-sm" :data-testid="`game-invite-${game.gameId}`" @click="emit('invite', game.gameId)">
        <UserPlus :size="13" /> Invite
      </button>
      <button v-if="game.status === 'completed' && game.isParticipant" type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="rematch">
        <RotateCcw :size="13" /> Rematch
      </button>
      <button type="button" class="btn btn-ghost btn-sm" title="Copy Nostr game reference" @click="copyRef"><Copy :size="13" /> Share ref</button>
      <button v-if="game.visibility === 'public'" type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="shareToSocial"><Share2 :size="13" /> Post</button>
    </footer>
  </article>
</template>

<style scoped>
.game-card { padding: 13px 14px; display: flex; flex-direction: column; gap: 9px; min-width: 0; }
.card-head { display: flex; gap: 10px; align-items: flex-start; min-width: 0; }
.game-icon { width: 40px; height: 40px; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center; background: rgba(255,255,255,0.07); border: 1px solid var(--border); flex: none; }
.card-title { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
.title-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.title-row h3 { font-size: 15px; line-height: 1.25; overflow-wrap: anywhere; }
.title-row .badge { white-space: normal; line-height: 1.3; overflow-wrap: anywhere; }
.creator-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.creator-btn { display: inline-flex; align-items: center; gap: 5px; border: 0; background: transparent; color: var(--text-soft); padding: 0; font-size: 12px; font-weight: 600; }
.creator-btn:hover { color: var(--text); text-decoration: underline; }
.card-meta { display: flex; gap: 5px 10px; flex-wrap: wrap; align-items: center; font-size: 11.5px; color: var(--muted); }
.card-meta > span { display: inline-flex; align-items: center; gap: 4px; }
.result-line { font-size: 12.5px; font-weight: 650; color: var(--green); }
.result-line.draw { color: var(--amber); }
.participants-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.mini-player { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; padding: 2px 6px 2px 2px; border-radius: 99px; background: rgba(255,255,255,0.04); }
.card-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; padding-top: 3px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 520px) {
  .game-card { padding: 11px; }
}
</style>
