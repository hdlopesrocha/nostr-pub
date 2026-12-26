<script setup lang="ts">
import { computed, ref } from 'vue'
import { Crown, LoaderCircle, RotateCcw, Swords } from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import { gamesService } from '../lib/gamesService'
import { describeError, toast } from '../lib/ui'
import { shortNpub } from '../lib/protocol'
import {
  damasMoveNotation,
  squareToLabel,
  type DamasMove,
} from '../lib/damasEngine'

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
const damas = computed(() => state.value?.damas ?? null)
const selected = ref<number | null>(null)
const busy = ref(false)
const moveError = ref('')

const mySeat = computed(() => summary.value?.mySeat ?? null)
const myColor = computed<'w' | 'b' | null>(() => (mySeat.value === 0 ? 'w' : mySeat.value === 1 ? 'b' : null))
const isMyTurn = computed(
  () =>
    !!summary.value &&
    summary.value.status === 'active' &&
    summary.value.isActivePlayer &&
    damas.value?.turn === myColor.value,
)
const legalMoves = computed(() => {
  void revision.value
  return gamesService.getDamasLegalMoves(props.gameId)
})
const selectedMoves = computed(() =>
  selected.value === null ? [] : legalMoves.value.filter((m) => m.from === selected.value),
)
const legalTargets = computed(() => new Set(selectedMoves.value.map((m) => m.to)))
const legalPaths = computed(() => {
  const set = new Set<number>()
  for (const m of selectedMoves.value) for (const sq of m.path.slice(1)) set.add(sq)
  return set
})
const lastPath = computed(() => new Set(damas.value?.lastMove?.path ?? []))
const material = computed(() => {
  let w = 0
  let b = 0
  let wk = 0
  let bk = 0
  for (const p of damas.value?.board ?? []) {
    if (!p) continue
    if (p.color === 'w') {
      w++
      if (p.king) wk++
    } else {
      b++
      if (p.king) bk++
    }
  }
  return { w, b, wk, bk }
})
const cells = computed(() => {
  const out: Array<{ index: number; playable: boolean; piece: { color: 'w' | 'b'; king: boolean } | null }> = []
  for (let index = 0; index < 64; index++) {
    const r = Math.floor(index / 8)
    const c = index % 8
    out.push({
      index,
      playable: (r + c) % 2 === 0,
      piece: damas.value?.board[index] ?? null,
    })
  }
  return out
})
const statusText = computed(() => {
  const s = damas.value
  if (!s || !summary.value) return ''
  if (summary.value.result) {
    const r = summary.value.result
    if (r.outcome === 'draw') return `Draw · ${r.reason}`
    const winner = summary.value.participants.find((p) => p.pubkey === r.winnerPubkeys?.[0])
    return `Win · ${winner?.name || shortNpub(r.winnerPubkeys?.[0] || '', 10, 4)} (${r.reason})`
  }
  return `${s.turn === 'w' ? 'White' : 'Black'} to move · move ${s.moveNumber}`
})
const whitePlayer = computed(() => summary.value?.participants.find((p) => p.seat === 0) ?? null)
const blackPlayer = computed(() => summary.value?.participants.find((p) => p.seat === 1) ?? null)
const pendingDrawBy = computed(() => state.value?.pendingDrawBy ?? null)
const myPubkey = computed(() => summary.value?.participants.find((p) => p.isMe)?.pubkey ?? '')
const drawPendingFromMe = computed(() => !!pendingDrawBy.value && pendingDrawBy.value === myPubkey.value)
const lastPromoted = computed(() => damas.value?.lastMove?.promoted ?? false)

function pieceLabel(piece: { color: 'w' | 'b'; king: boolean } | null): string {
  if (!piece) return 'empty'
  return `${piece.color === 'w' ? 'white' : 'black'} ${piece.king ? 'dama (king)' : 'peão (man)'}`
}

async function submitMove(move: DamasMove) {
  if (busy.value) return
  busy.value = true
  moveError.value = ''
  try {
    await gamesService.submitDamasMove(props.gameId, {
      from: move.from,
      to: move.to,
      path: move.path,
      captures: move.captures,
      promoted: move.promoted,
    })
    selected.value = null
  } catch (err) {
    moveError.value = describeError(err)
    toast(moveError.value, 'error')
  } finally {
    busy.value = false
  }
}

function clickSquare(index: number, piece: { color: 'w' | 'b'; king: boolean } | null) {
  if (!isMyTurn.value) return
  moveError.value = ''
  if (selected.value !== null) {
    if (index === selected.value) {
      selected.value = null
      return
    }
    const matching = selectedMoves.value.filter((m) => m.to === index)
    if (matching.length) {
      void submitMove(matching[0])
      return
    }
  }
  if (piece && piece.color === myColor.value) {
    selected.value = index
  } else {
    selected.value = null
  }
}

function notationFor(move: DamasMove): string {
  return damasMoveNotation(damas.value?.board ?? [], move)
}

async function drawAction(action: 'offer' | 'accept' | 'decline') {
  try {
    await gamesService.drawAction(props.gameId, action)
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

async function resign() {
  if (busy.value) return
  busy.value = true
  try {
    await gamesService.resign(props.gameId)
  } catch (err) {
    toast(describeError(err), 'error')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="damas-game" data-testid="damas-game">
    <div v-if="!damas" class="panel game-loading"><LoaderCircle :size="18" class="spin" /> Loading Damas state…</div>
    <template v-else>
      <div class="game-toolbar">
        <div class="status-line" data-testid="damas-status">{{ statusText }}</div>
        <div class="toolbar-actions">
          <span v-if="lastPromoted" class="badge badge-violet" data-testid="damas-promotion-badge"><Crown :size="11" /> Promoted to Dama!</span>
          <button v-if="summary?.status === 'active' && summary.isActivePlayer && !pendingDrawBy" type="button" class="btn btn-outline btn-sm" data-testid="damas-offer-draw-btn" @click="drawAction('offer')">Offer draw</button>
          <template v-if="drawPendingFromMe">
            <span class="badge">Draw offer pending</span>
          </template>
          <template v-else-if="pendingDrawBy && summary?.isActivePlayer && summary.status === 'active'">
            <button type="button" class="btn btn-outline btn-sm" data-testid="damas-accept-draw-btn" @click="drawAction('accept')">Accept draw</button>
            <button type="button" class="btn btn-ghost btn-sm" data-testid="damas-decline-draw-btn" @click="drawAction('decline')">Decline</button>
          </template>
          <button v-if="summary?.status === 'active' && summary.isActivePlayer" type="button" class="btn btn-ghost btn-sm danger" data-testid="damas-resign-btn" :disabled="busy" @click="resign">Resign</button>
        </div>
      </div>

      <div class="damas-layout">
        <div class="board-column">
          <div class="player-strip" :class="{ active: damas.turn === 'b' }">
            <ProfileAvatar :pubkey="blackPlayer?.pubkey ?? ''" :name="blackPlayer?.name" size="sm" />
            <div class="player-copy">
              <strong>{{ blackPlayer?.name || 'Black' }} <span class="muted">· Black</span></strong>
              <span class="muted small">{{ material.b }} pieces · {{ material.bk }} dama{{ material.bk === 1 ? '' : 's' }}</span>
            </div>
            <span v-if="damas.turn === 'b'" class="turn-chip">To move</span>
          </div>
          <div class="board-wrap">
            <div class="damas-board" data-testid="damas-board">
              <button
                v-for="cell in cells"
                :key="cell.index"
                type="button"
                class="damas-square"
                :class="{
                  dark: cell.playable,
                  light: !cell.playable,
                  selected: selected === cell.index,
                  legal: legalTargets.has(cell.index),
                  'legal-path': legalPaths.has(cell.index) && !legalTargets.has(cell.index),
                  'last-move': lastPath.has(cell.index),
                  clickable: isMyTurn && (cell.playable || !!cell.piece),
                }"
                :disabled="!cell.playable"
                :data-square="squareToLabel(cell.index)"
                :aria-label="`${squareToLabel(cell.index)} ${pieceLabel(cell.piece)}`"
                @click="cell.playable && clickSquare(cell.index, cell.piece)"
              >
                <span
                  v-if="cell.piece"
                  class="damas-piece"
                  :class="[cell.piece.color, { king: cell.piece.king }]"
                >
                  <span v-if="cell.piece.king" class="crown">♛</span>
                </span>
                <span v-if="cell.index % 8 === 0 && cell.playable" class="coord rank">{{ squareToLabel(cell.index)[1] }}</span>
                <span v-if="Math.floor(cell.index / 8) === 7 && cell.playable" class="coord file">{{ squareToLabel(cell.index)[0] }}</span>
              </button>
            </div>
            <div v-if="busy" class="board-busy"><LoaderCircle :size="18" class="spin" /> Publishing move…</div>
          </div>
          <div class="player-strip" :class="{ active: damas.turn === 'w' }">
            <ProfileAvatar :pubkey="whitePlayer?.pubkey ?? ''" :name="whitePlayer?.name" size="sm" />
            <div class="player-copy">
              <strong>{{ whitePlayer?.name || 'White' }} <span class="muted">· White</span></strong>
              <span class="muted small">{{ material.w }} pieces · {{ material.wk }} dama{{ material.wk === 1 ? '' : 's' }}</span>
            </div>
            <span v-if="damas.turn === 'w'" class="turn-chip">To move</span>
          </div>

          <div v-if="selected !== null && selectedMoves.length" class="move-choices panel" data-testid="damas-move-choices">
            <span class="field-label">Legal Portuguese Damas move{{ selectedMoves.length === 1 ? '' : 's' }}:</span>
            <div class="choice-row">
              <button
                v-for="(m, idx) in selectedMoves"
                :key="`${m.to}-${idx}`"
                type="button"
                class="btn btn-outline btn-sm move-choice"
                :data-testid="`damas-move-choice-${idx}`"
                :disabled="busy"
                @click="submitMove(m)"
              >
                <Swords v-if="m.captures.length" :size="12" />
                {{ notationFor(m) }}
                <span v-if="m.promoted" class="badge badge-violet">=Dama</span>
              </button>
            </div>
          </div>
          <p v-if="summary?.isActivePlayer && summary.status === 'active' && !isMyTurn" class="muted small wait-note">
            Waiting for {{ damas.turn === 'w' ? 'White' : 'Black' }} to move…
          </p>
          <p v-if="summary?.isParticipant && !summary.isActivePlayer && summary.status === 'active'" class="muted small wait-note">
            Spectator view — you remain in the room but cannot move pieces.
          </p>
          <div v-if="moveError" class="banner banner-error">{{ moveError }}</div>
        </div>

        <aside class="damas-side">
          <section class="panel side-panel">
            <h3><RotateCcw :size="15" /> Move history</h3>
            <div v-if="damas.moves.length" class="move-list" data-testid="damas-move-history">
              <div v-for="move in damas.moves" :key="move.actionId" class="move-row" :class="move.color">
                <span class="move-num">{{ move.moveNumber }}.</span>
                <span class="move-color">{{ move.color === 'w' ? 'White' : 'Black' }}</span>
                <strong>{{ move.notation }}</strong>
                <span class="muted small">{{ new Date(move.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }}</span>
              </div>
            </div>
            <p v-else class="muted small">No moves yet. White moves first.</p>
          </section>
          <section class="panel side-panel">
            <h3><Crown :size="14" /> Portuguese Damas (FPD)</h3>
            <ul class="tiny-list">
              <li>8×8 board, 12 men each, white moves first.</li>
              <li>Men move/capture forward only; mandatory maximum capture (lei da quantidade), then most captured kings (lei da qualidade).</li>
              <li>Kings (damas) fly along diagonals and capture at distance; an adjacent enemy cannot be captured by a king.</li>
              <li>Captured pieces remain until the whole capture sequence ends; promotion ends the move.</li>
              <li>Draws: agreement, threefold repetition, 20-move rule, Forçada (3 kings vs 1).</li>
            </ul>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>

<style scoped>
.damas-game { display: flex; flex-direction: column; gap: 12px; }
.game-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.status-line { font-size: 14px; font-weight: 700; }
.toolbar-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.btn.danger { color: var(--red); }
.damas-layout { display: grid; grid-template-columns: minmax(0, 1fr) 290px; gap: 16px; align-items: start; }
.board-column { display: flex; flex-direction: column; gap: 8px; align-items: center; min-width: 0; }
.board-wrap { position: relative; width: min(100%, 560px); }
.damas-board { display: grid; grid-template-columns: repeat(8, 1fr); width: 100%; aspect-ratio: 1; border-radius: 12px; overflow: hidden; border: 1px solid var(--border-strong); box-shadow: var(--shadow-lg); }
.damas-square { position: relative; display: flex; align-items: center; justify-content: center; border: 0; padding: 0; aspect-ratio: 1; min-width: 0; }
.damas-square.light { background: #27272a; cursor: default; }
.damas-square.dark { background: #52525b; }
.damas-square.dark:nth-child(2n) { background: #3f3f46; }
.damas-square.selected { box-shadow: inset 0 0 0 4px #facc15; }
.damas-square.legal::after { content: ''; position: absolute; width: 26%; height: 26%; border-radius: 50%; background: rgba(250, 204, 21, 0.85); }
.damas-square.legal-path { box-shadow: inset 0 0 0 3px rgba(248, 113, 113, 0.65); }
.damas-square.last-move { box-shadow: inset 0 0 0 3px rgba(103, 232, 249, 0.5); }
.damas-square.clickable { cursor: pointer; }
.damas-piece { width: 66%; height: 66%; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; border: 2px solid; box-shadow: 0 3px 6px rgba(0, 0, 0, 0.45); user-select: none; }
.damas-piece.w { background: radial-gradient(circle at 35% 30%, #ffffff, #d4d4d8 65%, #71717a); border-color: #fafafa; color: #18181b; }
.damas-piece.b { background: radial-gradient(circle at 35% 30%, #3f3f46, #18181b 70%, #09090b); border-color: #71717a; color: #fafafa; }
.damas-piece.king { border-width: 3px; box-shadow: 0 0 0 2px rgba(250, 204, 21, 0.55), 0 3px 6px rgba(0, 0, 0, 0.45); }
.damas-piece .crown { font-size: clamp(12px, 3.4vw, 24px); line-height: 1; }
.coord { position: absolute; font-size: 9px; font-weight: 700; opacity: 0.55; pointer-events: none; color: #fafafa; }
.coord.rank { top: 2px; left: 3px; }
.coord.file { bottom: 2px; right: 3px; }
.player-strip { width: min(100%, 560px); display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.025); }
.player-strip.active { border-color: rgba(250, 250, 250, 0.55); background: rgba(255, 255, 255, 0.08); }
.player-copy { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.player-copy strong { font-size: 12.5px; }
.turn-chip { font-size: 10px; font-weight: 700; padding: 2px 7px; border-radius: 99px; background: var(--text); color: var(--bg); }
.move-choices { padding: 10px; width: min(100%, 560px); display: flex; flex-direction: column; gap: 7px; }
.choice-row { display: flex; gap: 6px; flex-wrap: wrap; }
.move-choice { font-family: var(--font-mono); font-size: 11px; }
.board-busy { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 8px; border-radius: 12px; background: rgba(9, 9, 11, 0.6); font-size: 13px; }
.damas-side { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.side-panel { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.side-panel h3 { font-size: 13px; display: flex; align-items: center; gap: 6px; }
.move-list { display: flex; flex-direction: column; gap: 4px; max-height: 300px; overflow: auto; }
.move-row { display: grid; grid-template-columns: 26px 42px 1fr; gap: 5px; font-size: 12px; padding: 3px 0; border-bottom: 1px solid rgba(255,255,255,0.05); }
.move-row .move-color { color: var(--muted); font-size: 10.5px; }
.move-row .move-num { color: var(--faint); font-family: var(--font-mono); }
.move-row .small { grid-column: 1 / -1; }
.tiny-list { margin: 0; padding-left: 16px; color: var(--muted); font-size: 11.5px; display: flex; flex-direction: column; gap: 4px; }
.game-loading { padding: 18px; display: flex; align-items: center; gap: 8px; font-size: 13px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 900px) {
  .damas-layout { grid-template-columns: 1fr; }
  .damas-side { order: 2; }
  .board-wrap, .player-strip, .move-choices { width: min(100%, 480px); }
}
</style>
