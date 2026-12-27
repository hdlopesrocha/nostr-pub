<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ArrowLeft, Check, CircleX, Copy, Crown, Eye, Flag, Gamepad2, LoaderCircle, LogOut, Play, RefreshCw, RotateCcw, Share2, ShieldCheck, Trash2, UserPlus, Users, Wifi, WifiOff, X,
} from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import ChessGame from './ChessGame.vue'
import DamasGame from './DamasGame.vue'
import SuecaGame from './SuecaGame.vue'
import CoinGame from './CoinGame.vue'
import { gamesService } from '../lib/gamesService'
import { GAME_TYPE_INFO } from '../lib/gameRules'
import { describeError, toast } from '../lib/ui'
import { shortNpub } from '../lib/protocol'
import { profileHref } from '../lib/profileNavigation'

const props = defineProps<{ gameId: string }>()
const emit = defineEmits<{
  (e: 'back'): void
  (e: 'open-game', gameId: string): void
  (e: 'invite', gameId: string): void
}>()

const revision = computed(() => gamesService.revision.value)
const summary = computed(() => {
  void revision.value
  return gamesService.getGameSummary(props.gameId)
})
const reduced = computed(() => {
  void revision.value
  return gamesService.getReducedGame(props.gameId)
})
const state = computed(() => reduced.value?.state ?? null)
const info = computed(() => (summary.value ? GAME_TYPE_INFO[summary.value.gameType] : null))
const busy = ref(false)
const error = ref('')
const localInvitations = computed(() => {
  void revision.value
  return gamesService.getInvitations().filter((i) => i.payload.gameId === props.gameId)
})
const loading = computed(() => !!gamesService.loadingGame[props.gameId] || (!summary.value && !gamesService.gameErrors[props.gameId]))
const gameError = computed(() => gamesService.gameErrors[props.gameId] || '')
const syncError = computed(() => gamesService.syncError.value)
const syncing = computed(() => gamesService.syncing.value || loading.value)
let refreshTimer: number | null = null

const typeIcon = computed(() => {
  switch (summary.value?.gameType) {
    case 'chess':
      return Crown
    case 'damas':
      return ShieldCheck
    case 'sueca':
      return Users
    case 'moedinha':
      return Gamepad2
    default:
      return Gamepad2
  }
})

const statusLabel = computed(() => {
  const s = summary.value?.status
  if (!s) return ''
  const map: Record<string, string> = {
    draft: 'Draft',
    waiting: 'Waiting for players',
    'invitation-pending': 'Invitation pending',
    ready: 'Ready to start',
    starting: 'Starting',
    active: 'Active',
    paused: 'Paused',
    final: 'Final stage',
    completed: 'Completed',
    cancelled: 'Cancelled',
  }
  return map[s] ?? s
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
  'forcada': 'Forçada',
  'twenty-moves-forcada': 'Twenty-move / Forçada draw',
  partida: 'Partida',
  final: 'Final',
  'last-remaining': 'Last remaining',
  cancelled: 'Cancelled',
}

function formatReason(reason: string): string {
  return REASON_LABELS[reason] ?? reason.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

const resultText = computed(() => {
  const s = summary.value
  if (!s?.result) return ''
  if (s.result.outcome === 'cancelled') return 'Game cancelled'
  if (s.result.outcome === 'draw') return `Draw · ${formatReason(s.result.reason)}`
  const winners = s.result.winnerPubkeys.map((pk) => s.participants.find((p) => p.pubkey === pk)?.name || shortNpub(pk, 12, 4))
  const team = s.result.winnerTeam === 'team0' ? 'Team A (Nós)' : s.result.winnerTeam === 'team1' ? 'Team B (Eles)' : ''
  return `${team ? `${team} wins` : 'Winner'} · ${winners.join(' & ') || '—'}${s.result.detail ? ` · ${s.result.detail}` : ''} · ${formatReason(s.result.reason)}`
})

const durationText = computed(() => {
  const s = state.value
  if (!s?.startedAt) return ''
  const end = s.completedAt ?? (s.status === 'active' || s.status === 'final' ? Date.now() : null)
  if (!end) return ''
  const sec = Math.max(0, Math.round((end - s.startedAt) / 1000))
  const m = Math.floor(sec / 60)
  const r = sec % 60
  return `${m}m ${r}s`
})

const isParticipant = computed(() => !!summary.value?.isParticipant)
const isCreator = computed(() => !!summary.value?.isCreator)
const isActivePlayer = computed(() => !!summary.value?.isActivePlayer)
const isWatching = computed(() => !!summary.value?.isWatched)
const preStart = computed(() => ['waiting', 'ready', 'invitation-pending'].includes(summary.value?.status ?? ''))
const isReady = computed(() => {
  const pk = summary.value?.participants.find((p) => p.isMe)?.pubkey
  return !!pk && !!state.value?.readyPubkeys.includes(pk)
})
const myTurn = computed(() => !!summary.value?.turnPubkey && summary.value.participants.some((p) => p.isMe && p.pubkey === summary.value?.turnPubkey))

const actionLabels: Record<string, string> = {
  'player-join': 'Joined game',
  'player-leave': 'Left game',
  'player-ready': 'Ready',
  'player-unready': 'Not ready',
  'player-resign': 'Resigned',
  'game-cancel': 'Cancelled game',
  'spectator-join': 'Entered as spectator',
  move: 'Move',
  deal: 'Dealt cards',
  play: 'Played card',
  'coin-commit': 'Committed coins',
  'coin-guess': 'Guessed total',
  'coin-reveal': 'Revealed coins',
  'draw-offer': 'Offered draw',
  'draw-accept': 'Accepted draw',
  'draw-decline': 'Declined draw',
}

const historyActions = computed(() => {
  void revision.value
  return gamesService.getGameHistory(props.gameId).actions
})

function actorName(pubkey: string): string {
  return summary.value?.participants.find((p) => p.pubkey === pubkey)?.name || shortNpub(pubkey, 12, 4)
}

function summarizePayload(action: { actionType: string; payload: Record<string, unknown> }): string {
  const p = action.payload
  if (action.actionType === 'move') {
    if (summary.value?.gameType === 'chess') {
      return `${p.from} → ${p.to}${p.promotion ? ` =${String(p.promotion).toUpperCase()}` : ''}`
    }
    return `${p.from} → ${p.to}${Array.isArray(p.captures) && p.captures.length ? ` ×${p.captures.length}` : ''}${p.promoted ? ' =Dama' : ''}`
  }
  if (action.actionType === 'deal') return `Deal ${p.dealNumber} · trump ${p.trumpSuit} (${p.trumpCardId})`
  if (action.actionType === 'play') return `Card ${p.cardId}`
  if (action.actionType === 'coin-commit') return `commitment ${String(p.commitment ?? '').slice(0, 12)}…`
  if (action.actionType === 'coin-guess') return `guess ${p.guess}`
  if (action.actionType === 'coin-reveal') return `${p.coins} coin${p.coins === 1 ? '' : 's'}`
  return ''
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return ''
  }
}

function formatSync(): string {
  if (syncing.value) return 'Syncing from Nostr relays…'
  if (gamesService.syncError.value) {
    return `Relay issue: ${gamesService.syncError.value}${gamesService.syncRetrying.value ? ' (retrying automatically)' : ''}`
  }
  if (!gamesService.lastSyncAt.value) return 'Waiting for relays'
  const sec = Math.round((Date.now() - gamesService.lastSyncAt.value) / 1000)
  return sec < 5 ? 'Synced just now' : `Synced ${sec}s ago`
}

async function run(fn: () => Promise<unknown>, okMessage?: string) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await fn()
    if (okMessage) toast(okMessage, 'success')
  } catch (err) {
    error.value = describeError(err)
    toast(error.value, 'error')
  } finally {
    busy.value = false
  }
}

async function refresh() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await gamesService.refreshGame(props.gameId)
  } catch (err) {
    error.value = describeError(err)
  } finally {
    busy.value = false
  }
}

async function join() {
  await run(() => gamesService.joinGame(props.gameId), 'Joined game')
}

async function toggleReady() {
  await run(() => gamesService.readyGame(props.gameId, !isReady.value))
}

async function leave() {
  await run(async () => {
    const res = await gamesService.leaveGame(props.gameId)
    if (res?.status === 'completed' || res?.status === 'cancelled') return
  }, 'Left game')
}

async function cancelGame() {
  await run(() => gamesService.cancelGame(props.gameId), 'Game cancelled')
}

async function resign() {
  await run(() => gamesService.resign(props.gameId), 'Resigned from game')
}

async function watchAction() {
  await run(() => gamesService.watchGame(props.gameId))
}

function unwatch() {
  gamesService.unwatchGame(props.gameId)
  toast('Stopped watching game', 'info')
}

async function rematch() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const created = await gamesService.requestRematch(props.gameId)
    toast('Rematch created — invitations sent to previous players', 'success')
    emit('open-game', created.gameId)
  } catch (err) {
    error.value = describeError(err)
    toast(error.value, 'error')
  } finally {
    busy.value = false
  }
}

async function copyReference() {
  const uri = gamesService.shareReference(props.gameId)
  if (!uri) return
  try {
    await navigator.clipboard.writeText(uri)
    toast('Game reference copied', 'success')
  } catch {
    toast(uri, 'info')
  }
}

async function shareToSocial() {
  await run(() => gamesService.publishSocialShare(props.gameId), 'Posted game reference to Nostr Social')
}

async function shareResult() {
  await run(() => gamesService.shareResult(props.gameId), 'Shared final result to Nostr Social')
}

async function revokeInvite(inviteId: string) {
  await run(() => gamesService.revokeInvitation(inviteId), 'Invitation revoked')
}

onMounted(() => {
  void refresh()
  refreshTimer = window.setInterval(() => {
    if (!busy.value && document.visibilityState === 'visible') void refresh()
  }, 15_000)
})

onBeforeUnmount(() => {
  if (refreshTimer !== null) window.clearInterval(refreshTimer)
})

watch(
  () => props.gameId,
  () => {
    error.value = ''
    void refresh()
  },
)
</script>

<template>
  <div class="game-room" data-testid="game-room">
    <div class="room-top">
      <button type="button" class="btn btn-ghost btn-sm" data-testid="game-room-back-btn" @click="emit('back')">
        <ArrowLeft :size="15" /> All games
      </button>
      <div class="room-sync" :class="{ warn: !!syncError || !!gameError }">
        <component :is="syncError || gameError ? WifiOff : Wifi" :size="13" />
        <span>{{ gameError || formatSync() }}</span>
      </div>
      <button type="button" class="btn btn-outline btn-sm" :disabled="busy" data-testid="game-room-refresh-btn" @click="refresh">
        <RefreshCw :size="13" :class="{ spin: busy || syncing }" /> Refresh
      </button>
    </div>

    <div v-if="loading && !summary" class="panel room-empty" data-testid="game-room-loading">
      <LoaderCircle :size="22" class="spin" />
      <strong>Loading game from Nostr relays…</strong>
      <span class="muted small">Reconstructing state from signed lobby and action events.</span>
    </div>
    <div v-else-if="!summary || !state || !info" class="panel room-empty" data-testid="game-room-missing">
      <CircleX :size="22" />
      <strong>Game not found</strong>
      <span class="muted small">{{ gameError || 'The game lobby is not available on the configured relays yet.' }}</span>
      <div class="empty-actions">
        <button type="button" class="btn btn-outline btn-sm" :disabled="busy" @click="refresh">Retry sync</button>
        <button type="button" class="btn btn-ghost btn-sm" @click="emit('back')">Back to games</button>
      </div>
    </div>

    <template v-else>
      <header class="room-header panel">
        <div class="room-title-row">
          <span class="type-mark"><component :is="typeIcon" :size="22" /></span>
          <div class="room-title-copy">
            <h2 data-testid="game-room-title">{{ summary.title }}</h2>
            <div class="room-meta">
              <span class="badge">{{ summary.gameTypeName }}</span>
              <span class="badge" :class="{ 'badge-green': summary.status === 'active' || summary.status === 'final', 'badge-violet': summary.status === 'completed' }">{{ statusLabel }}</span>
              <span class="badge">{{ summary.visibility === 'private' ? 'Private' : 'Public' }}</span>
              <span class="muted small">{{ info.ruleset.name }} v{{ summary.rulesetVersion }}</span>
              <span v-if="summary.rematchOf" class="badge">Rematch</span>
              <span v-if="isWatching && !isParticipant" class="badge badge-green"><Eye :size="11" /> Watching</span>
              <span v-if="isParticipant && !isActivePlayer && summary.status === 'active'" class="badge badge-green"><Eye :size="11" /> Spectator</span>
              <span v-if="myTurn && summary.status === 'active'" class="badge badge-green">Your turn</span>
            </div>
            <span class="muted small room-sub">{{ summary.phase }}</span>
          </div>
        </div>
        <div class="room-actions">
          <button v-if="!isParticipant && summary.canJoin" type="button" class="btn btn-primary btn-sm" data-testid="game-room-join-btn" :disabled="busy" @click="join">
            <Play :size="14" /> Join game
          </button>
          <template v-if="isParticipant && preStart">
            <button type="button" class="btn btn-sm" :class="isReady ? 'btn-outline' : 'btn-primary'" data-testid="game-room-ready-btn" :disabled="busy" @click="toggleReady">
              <Check :size="14" /> {{ isReady ? 'Ready ✓ (cancel)' : 'I am ready' }}
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-testid="game-room-leave-btn" :disabled="busy" @click="leave">
              <LogOut :size="14" /> Leave
            </button>
            <button v-if="isCreator" type="button" class="btn btn-ghost btn-sm danger" data-testid="game-room-cancel-btn" :disabled="busy" @click="cancelGame">
              <X :size="14" /> Cancel game
            </button>
          </template>
          <button v-if="!isParticipant && !isWatching && summary.canSpectate" type="button" class="btn btn-outline btn-sm" data-testid="game-room-watch-btn" :disabled="busy" @click="watchAction">
            <Eye :size="14" /> Watch / Spectate
          </button>
          <button v-if="!isParticipant && isWatching" type="button" class="btn btn-ghost btn-sm" data-testid="game-room-unwatch-btn" @click="unwatch">
            <Eye :size="14" /> Stop watching
          </button>
          <button v-if="(isParticipant || isCreator) && summary.status !== 'completed' && summary.status !== 'cancelled'" type="button" class="btn btn-outline btn-sm" data-testid="game-room-invite-btn" @click="emit('invite', summary.gameId)">
            <UserPlus :size="14" /> Invite player
          </button>
          <button v-if="isActivePlayer && (summary.gameType === 'sueca' || summary.gameType === 'moedinha') && (summary.status === 'active' || summary.status === 'final')" type="button" class="btn btn-ghost btn-sm danger" data-testid="game-room-resign-btn" :disabled="busy" @click="resign">
            <Flag :size="14" /> Resign
          </button>
          <button v-if="summary.status === 'completed' && isParticipant" type="button" class="btn btn-primary btn-sm" data-testid="game-room-rematch-btn" :disabled="busy" @click="rematch">
            <RotateCcw :size="14" /> Rematch
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-testid="game-room-copy-ref-btn" @click="copyReference">
            <Copy :size="14" /> Copy reference
          </button>
          <button v-if="summary.visibility === 'public' && summary.status === 'completed'" type="button" class="btn btn-ghost btn-sm" data-testid="game-room-share-result-btn" :disabled="busy" @click="shareResult">
            <Share2 :size="14" /> Share result
          </button>
          <button v-if="summary.visibility === 'public'" type="button" class="btn btn-ghost btn-sm" data-testid="game-room-share-social-btn" :disabled="busy" @click="shareToSocial">
            <Share2 :size="14" /> Post to Social
          </button>
        </div>
      </header>

      <div v-if="error" class="banner banner-error" data-testid="game-room-error">{{ error }}</div>
      <div v-if="summary.result" class="result-banner panel" :class="summary.result.outcome" data-testid="game-room-result">
        <div>
          <span class="field-label">Match result</span>
          <strong>{{ resultText }}</strong>
          <span v-if="durationText" class="muted small"> · Duration {{ durationText }}</span>
        </div>
        <span class="badge" :class="summary.result.outcome === 'win' ? 'badge-green' : 'badge-violet'">{{ summary.result.outcome }}</span>
      </div>

      <div class="room-layout">
        <div class="room-main">
          <ChessGame v-if="summary.gameType === 'chess'" :game-id="summary.gameId" />
          <DamasGame v-else-if="summary.gameType === 'damas'" :game-id="summary.gameId" />
          <SuecaGame v-else-if="summary.gameType === 'sueca'" :game-id="summary.gameId" />
          <CoinGame v-else-if="summary.gameType === 'moedinha'" :game-id="summary.gameId" />

          <section class="panel history-panel" data-testid="game-room-history">
            <h3><RefreshCw :size="14" /> Signed action history <span class="muted small">· {{ historyActions.length }} accepted</span></h3>
            <div v-if="historyActions.length" class="action-list">
              <div v-for="a in [...historyActions].reverse()" :key="a.eventId" class="action-row" :data-action-type="a.actionType">
                <span class="seq">#{{ a.seq }}</span>
                <span class="action-type">{{ actionLabels[a.actionType] ?? a.actionType }}</span>
                <strong class="actor">{{ actorName(a.actor) }}</strong>
                <span class="action-detail">{{ summarizePayload(a) }}</span>
                <span class="muted small time">{{ formatTime(a.createdAt) }}</span>
              </div>
            </div>
            <p v-else class="muted small">No signed actions yet.</p>
            <details v-if="summary.conflicts || summary.rejectedActions" class="details-row">
              <summary>{{ summary.conflicts }} conflict{{ summary.conflicts === 1 ? '' : 's' }} · {{ summary.rejectedActions }} rejected event{{ summary.rejectedActions === 1 ? '' : 's' }} (deterministic resolution)</summary>
              <p class="muted small">Every client validates signatures, turn/role, move/card legality, sequence/predecessor references and state/board hashes. Conflicting valid actions at the same sequence are resolved deterministically by lowest event id; duplicate/invalid/stale events are ignored.</p>
            </details>
          </section>
        </div>

        <aside class="room-side">
          <section class="panel side-panel">
            <h3><Users :size="15" /> Players <span class="muted small">· {{ summary.participantCount }}/{{ summary.maxPlayers }}</span></h3>
            <div class="participant-list">
              <div v-for="p in summary.participants" :key="p.pubkey" class="participant-row" :class="{ me: p.isMe, active: p.status === 'active' }">
                <ProfileAvatar :pubkey="p.pubkey" :name="p.name" size="sm" />
                <div class="participant-copy">
                  <a :href="profileHref(p.pubkey)" class="participant-name" :title="`Open ${p.name}'s Nostr profile`">{{ p.name }}<span v-if="p.isMe" class="muted"> (you)</span></a>
                  <span class="muted small">Seat {{ p.seat + 1 }}{{ summary.gameType === 'sueca' ? ` · ${p.seat % 2 === 0 ? 'Team A (Nós)' : 'Team B (Eles)'}` : '' }} · {{ p.status }}</span>
                </div>
                <span v-if="p.status === 'active' && summary.turnPubkey === p.pubkey && (summary.status === 'active' || summary.status === 'final')" class="badge badge-green">Turn</span>
                <span v-else-if="p.status === 'ready'" class="badge"><Check :size="11" /> Ready</span>
                <span v-else-if="p.status === 'qualified'" class="badge badge-green">Spectator</span>
                <span v-else-if="p.status === 'resigned'" class="badge">Resigned</span>
                <span v-else-if="p.status === 'waiting' || p.status === 'joined'" class="badge">Waiting</span>
              </div>
            </div>
            <div v-if="summary.availableSeats > 0 && preStart" class="invite-hint">
              <span class="muted small">{{ summary.availableSeats }} seat{{ summary.availableSeats === 1 ? '' : 's' }} left.</span>
              <button type="button" class="btn btn-outline btn-sm" @click="emit('invite', summary.gameId)"><UserPlus :size="13" /> Invite a Nostr player</button>
            </div>
          </section>

          <section class="panel side-panel">
            <h3><Eye :size="15" /> Spectators <span class="muted small">· {{ summary.spectatorCount }}</span></h3>
            <div v-if="summary.spectators.length" class="spectator-list">
              <div v-for="s in summary.spectators" :key="s.pubkey" class="spectator-row">
                <ProfileAvatar :pubkey="s.pubkey" :name="s.name" size="sm" />
                <a :href="profileHref(s.pubkey)">{{ s.name }}</a>
                <span class="muted small">{{ s.kind }}</span>
              </div>
            </div>
            <p v-else class="muted small">No spectators yet.</p>
            <p class="muted small">Spectators receive the public state and move history, can follow players and share the game reference, but cannot submit actions.</p>
          </section>

          <section v-if="localInvitations.length" class="panel side-panel" data-testid="game-room-invitations">
            <h3><UserPlus :size="15" /> Invitations for this game</h3>
            <div v-for="inv in localInvitations" :key="inv.inviteId" class="invite-row">
              <div>
                <strong>{{ inv.direction === 'outgoing' ? 'To' : 'From' }} {{ inv.direction === 'outgoing' ? shortNpub(inv.payload.recipient, 12, 4) : shortNpub(inv.payload.inviter, 12, 4) }}</strong>
                <span class="muted small"> · {{ inv.status }}</span>
              </div>
              <button v-if="inv.direction === 'outgoing' && inv.status === 'pending'" type="button" class="btn btn-ghost btn-sm danger" :disabled="busy" @click="revokeInvite(inv.inviteId)">
                <Trash2 :size="12" /> Revoke
              </button>
            </div>
          </section>

          <details class="panel side-panel rules-details">
            <summary><ShieldCheck :size="15" /> Rules & protocol details</summary>
            <p class="small"><strong>{{ info.ruleset.name }} v{{ info.ruleset.version }}</strong></p>
            <p class="small muted">{{ info.ruleset.summary }}</p>
            <ul class="tiny-list">
              <li v-for="r in info.ruleset.rules" :key="r">{{ r }}</li>
            </ul>
            <p v-if="info.ruleset.sources?.length" class="small muted">Sources: {{ info.ruleset.sources.join(' · ') }}</p>
            <div class="protocol-meta">
              <span class="muted small">Game ID <code>{{ summary.gameId }}</code></span>
              <span class="muted small">Lobby event <code>{{ summary.lobbyEventId.slice(0, 16) }}…</code></span>
              <span class="muted small">Last state hash <code>{{ state.lastStateHash.slice(0, 16) }}…</code></span>
              <span class="muted small">Protocol nostr-pub-games/1 · signed actions kind 1080 · lobby kind 30100</span>
            </div>
          </details>
        </aside>
      </div>
    </template>
  </div>
</template>

<style scoped>
.game-room { display: flex; flex-direction: column; gap: 12px; }
.room-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.room-sync { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--muted); margin-left: auto; }
.room-sync.warn { color: var(--amber); }
.room-empty { padding: 28px 18px; display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; }
.empty-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
.room-header { padding: 14px 16px; display: flex; justify-content: space-between; gap: 14px; flex-wrap: wrap; align-items: flex-start; }
.room-title-row { display: flex; gap: 10px; align-items: flex-start; min-width: 0; }
.type-mark { width: 44px; height: 44px; border-radius: 13px; display: inline-flex; align-items: center; justify-content: center; background: rgba(255,255,255,0.08); border: 1px solid var(--border); flex: none; }
.room-title-copy { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.room-title-copy h2 { font-size: 20px; line-height: 1.2; overflow-wrap: anywhere; }
.room-meta { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.room-meta .badge { white-space: normal; line-height: 1.3; overflow-wrap: anywhere; }
.room-sub { line-height: 1.4; }
.room-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; align-items: center; }
.btn.danger { color: var(--red); }
.result-banner { padding: 12px 14px; display: flex; align-items: center; justify-content: space-between; gap: 10px; border-color: rgba(134, 239, 172, 0.4); background: rgba(134, 239, 172, 0.07); }
.result-banner.draw { border-color: rgba(250, 204, 21, 0.4); background: rgba(250, 204, 21, 0.07); }
.result-banner > div { display: flex; flex-direction: column; gap: 2px; }
.result-banner strong { font-size: 14px; }
.room-layout { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 14px; align-items: start; }
.room-main { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.room-side { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.side-panel { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.side-panel h3 { font-size: 13px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.participant-list, .spectator-list { display: flex; flex-direction: column; gap: 6px; }
.participant-row, .spectator-row { display: flex; align-items: center; gap: 7px; padding: 5px 6px; border-radius: 9px; border: 1px solid transparent; }
.participant-row.me { border-color: rgba(255,255,255,0.28); background: rgba(255,255,255,0.045); }
.participant-row.active { background: rgba(255,255,255,0.03); }
.participant-copy { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.participant-name { font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.participant-name:hover, .spectator-row a:hover { text-decoration: underline; }
.spectator-row a { font-size: 12px; font-weight: 600; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.invite-hint { display: flex; flex-direction: column; gap: 6px; padding-top: 6px; border-top: 1px solid var(--border); }
.history-panel { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.history-panel h3 { font-size: 13px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.action-list { display: flex; flex-direction: column; gap: 3px; max-height: 260px; overflow: auto; }
.action-row { display: grid; grid-template-columns: 34px 118px 120px 1fr auto; gap: 6px; align-items: baseline; font-size: 11.5px; padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.05); }
.action-row .seq { color: var(--faint); font-family: var(--font-mono); }
.action-row .action-type { color: var(--text-soft); }
.action-row .actor { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.action-row .action-detail { color: var(--muted); overflow-wrap: anywhere; }
.action-row .time { white-space: nowrap; }
.details-row summary { cursor: pointer; font-size: 11.5px; color: var(--muted); }
.invite-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; }
.rules-details summary { cursor: pointer; font-size: 13px; font-weight: 650; display: flex; align-items: center; gap: 6px; }
.tiny-list { margin: 0; padding-left: 16px; color: var(--muted); font-size: 11.5px; display: flex; flex-direction: column; gap: 4px; }
.protocol-meta { display: flex; flex-direction: column; gap: 4px; border-top: 1px solid var(--border); padding-top: 7px; overflow-wrap: anywhere; }
.protocol-meta code { font-size: 10px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 960px) {
  .room-layout { grid-template-columns: 1fr; }
  .room-side { order: 2; }
}
@media (max-width: 640px) {
  .action-row { grid-template-columns: 30px 1fr; }
  .action-row .action-type, .action-row .actor, .action-row .action-detail, .action-row .time { grid-column: 2; }
  .room-actions { justify-content: flex-start; }
}
</style>
