<script setup lang="ts">
import { computed, ref } from 'vue'
import { Chess } from 'chess.js'
import { Crown, FlipVertical2, LoaderCircle, RotateCcw } from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import { gamesService } from '../lib/gamesService'
import { describeError, toast } from '../lib/ui'
import { shortNpub } from '../lib/protocol'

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
const chessState = computed(() => state.value?.chess ?? null)
const flipped = ref(false)
const selected = ref('')
const pendingPromotion = ref<{ from: string; to: string; options: Array<'q' | 'r' | 'b' | 'n'> } | null>(null)
const busy = ref(false)
const moveError = ref('')

const mySeat = computed(() => summary.value?.mySeat ?? null)
const myColor = computed<'w' | 'b' | null>(() => (mySeat.value === 0 ? 'w' : mySeat.value === 1 ? 'b' : null))
const isMyTurn = computed(
  () =>
    !!summary.value &&
    summary.value.status === 'active' &&
    summary.value.isActivePlayer &&
    chessState.value?.turn === myColor.value,
)
const board = computed(() => {
  if (!chessState.value) return []
  const chess = new Chess(chessState.value.fen)
  return chess.board()
})
const displayRows = computed(() => {
  const rows = board.value.map((row, ri) =>
    row.map((cell, ci) => {
      const actualRow = flipped.value ? 7 - ri : ri
      const actualCol = flipped.value ? 7 - ci : ci
      return { cell, row: ri, col: ci, square: `${'abcdefgh'[actualCol]}${8 - actualRow}` }
    }),
  )
  const ordered = flipped.value ? [...rows].reverse().map((r) => [...r].reverse()) : rows
  return ordered
})
const cells = computed(() => displayRows.value.flat())
const legalMoves = computed(() => {
  void revision.value
  return gamesService.getChessLegalMoves(props.gameId)
})
const selectedMoves = computed(() =>
  selected.value ? legalMoves.value.filter((m) => m.from === selected.value) : [],
)
const legalTargets = computed(() => new Set(selectedMoves.value.map((m) => m.to)))
const lastMoveSquares = computed(() => {
  const lm = chessState.value?.lastMove
  return lm ? new Set([lm.from, lm.to]) : new Set<string>()
})
const checkSquare = computed(() => {
  if (!chessState.value?.inCheck) return ''
  const chess = new Chess(chessState.value.fen)
  const color = chessState.value.turn
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell && cell.type === 'k' && cell.color === color) return cell.square
    }
  }
  return ''
})
const statusText = computed(() => {
  const s = chessState.value
  if (!s) return ''
  if (summary.value?.result) {
    const r = summary.value.result
    if (r.outcome === 'draw') return `Draw · ${r.reason}`
    const winner = r.winnerPubkeys?.[0]
    const winnerName = summary.value.participants.find((p) => p.pubkey === winner)?.name
    return `${r.reason === 'checkmate' ? 'Checkmate' : 'Win'} · ${winnerName || shortNpub(winner || '', 10, 4)}${r.reason !== 'checkmate' ? ` (${r.reason})` : ''}`
  }
  if (s.checkmate) return `Checkmate — ${s.turn === 'w' ? 'Black' : 'White'} wins`
  if (s.stalemate) return 'Draw by stalemate'
  if (s.threefold) return 'Draw by threefold repetition'
  if (s.fiftyMoves) return 'Draw by fifty-move rule'
  if (s.insufficientMaterial) return 'Draw by insufficient material'
  if (s.inCheck) return `${s.turn === 'w' ? 'White' : 'Black'} is in check`
  return `${s.turn === 'w' ? 'White' : 'Black'} to move`
})
const pendingDrawBy = computed(() => state.value?.pendingDrawBy ?? null)
const drawPendingFromMe = computed(() => {
  const mePk = summary.value?.participants.find((p) => p.isMe)?.pubkey
  return !!pendingDrawBy.value && pendingDrawBy.value === mePk
})

const PIECES: Record<string, string> = {
  wk: '♔',
  wq: '♕',
  wr: '♖',
  wb: '♗',
  wn: '♘',
  wp: '♙',
  bk: '♚',
  bq: '♛',
  br: '♜',
  bb: '♝',
  bn: '♞',
  bp: '♟',
}

function pieceGlyph(cell: { type: string; color: string } | null): string {
  if (!cell) return ''
  return PIECES[`${cell.color}${cell.type}`] ?? ''
}

function pieceLabel(cell: { type: string; color: string } | null): string {
  if (!cell) return 'empty'
  const names: Record<string, string> = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' }
  return `${cell.color === 'w' ? 'white' : 'black'} ${names[cell.type] ?? cell.type}`
}

function playerForSeat(seat: number) {
  return summary.value?.participants.find((p) => p.seat === seat) ?? null
}

const whitePlayer = computed(() => playerForSeat(0))
const blackPlayer = computed(() => playerForSeat(1))

function formatMs(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

async function submitMove(from: string, to: string, promotion?: 'q' | 'r' | 'b' | 'n') {
  if (busy.value) return
  busy.value = true
  moveError.value = ''
  try {
    await gamesService.submitChessMove(props.gameId, { from, to, ...(promotion ? { promotion } : {}) })
    selected.value = ''
    pendingPromotion.value = null
  } catch (err) {
    moveError.value = describeError(err)
    toast(moveError.value, 'error')
  } finally {
    busy.value = false
  }
}

function selectSquare(square: string, cell: { type: string; color: string } | null) {
  if (!isMyTurn.value) return
  moveError.value = ''
  if (selected.value) {
    if (square === selected.value) {
      selected.value = ''
      return
    }
    const candidates = selectedMoves.value.filter((m) => m.to === square)
    if (candidates.length) {
      if (candidates.some((m) => m.promotion)) {
        pendingPromotion.value = {
          from: selected.value,
          to: square,
          options: [...new Set(candidates.map((m) => m.promotion).filter(Boolean))] as Array<'q' | 'r' | 'b' | 'n'>,
        }
        return
      }
      void submitMove(selected.value, square)
      return
    }
  }
  if (cell && cell.color === myColor.value) {
    selected.value = square
  } else {
    selected.value = ''
  }
}

function choosePromotion(piece: 'q' | 'r' | 'b' | 'n') {
  const p = pendingPromotion.value
  if (!p) return
  void submitMove(p.from, p.to, piece)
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
  <div class="chess-game" data-testid="chess-game">
    <div v-if="!chessState" class="panel game-loading"><LoaderCircle :size="18" class="spin" /> Loading chess state…</div>
    <template v-else>
      <div class="game-toolbar">
        <div class="status-line" data-testid="chess-status">{{ statusText }}</div>
        <div class="toolbar-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-testid="chess-flip-btn" @click="flipped = !flipped">
            <FlipVertical2 :size="14" /> Flip board
          </button>
          <button v-if="summary?.status === 'active' && summary.isActivePlayer && !pendingDrawBy" type="button" class="btn btn-outline btn-sm" data-testid="chess-offer-draw-btn" @click="drawAction('offer')">
            Offer draw
          </button>
          <template v-if="drawPendingFromMe">
            <span class="badge">Draw offer pending</span>
          </template>
          <template v-else-if="pendingDrawBy && summary?.isActivePlayer && summary.status === 'active'">
            <button type="button" class="btn btn-outline btn-sm" data-testid="chess-accept-draw-btn" @click="drawAction('accept')">Accept draw</button>
            <button type="button" class="btn btn-ghost btn-sm" data-testid="chess-decline-draw-btn" @click="drawAction('decline')">Decline</button>
          </template>
          <button v-if="summary?.status === 'active' && summary.isActivePlayer" type="button" class="btn btn-ghost btn-sm danger" data-testid="chess-resign-btn" :disabled="busy" @click="resign">
            Resign
          </button>
        </div>
      </div>

      <div class="chess-layout">
        <div class="board-column">
          <div class="player-strip top" :class="{ active: chessState.turn === (flipped ? 'w' : 'b') }">
            <ProfileAvatar :pubkey="flipped ? whitePlayer?.pubkey ?? '' : blackPlayer?.pubkey ?? ''" :name="flipped ? whitePlayer?.name : blackPlayer?.name" size="sm" />
            <div class="player-copy">
              <strong>{{ flipped ? whitePlayer?.name || 'White' : blackPlayer?.name || 'Black' }} <span class="muted">· {{ flipped ? 'White' : 'Black' }}</span></strong>
              <span class="muted small">{{ shortNpub((flipped ? whitePlayer?.pubkey : blackPlayer?.pubkey) || '', 12, 4) }}</span>
            </div>
            <span v-if="chessState.clocks" class="clock" data-testid="chess-clock-black">{{ formatMs(flipped ? chessState.clocks.wMs : chessState.clocks.bMs) }}</span>
          </div>
          <div class="board-wrap">
            <div class="chess-board" data-testid="chess-board" :aria-busy="busy">
              <button
                v-for="cellInfo in cells"
                :key="cellInfo.square"
                type="button"
                class="square"
                :class="{
                  dark: (cellInfo.row + cellInfo.col) % 2 === 1,
                  light: (cellInfo.row + cellInfo.col) % 2 === 0,
                  selected: cellInfo.square === selected,
                  legal: legalTargets.has(cellInfo.square),
                  'last-move': lastMoveSquares.has(cellInfo.square),
                  check: checkSquare === cellInfo.square,
                  clickable: isMyTurn,
                }"
                :data-square="cellInfo.square"
                :aria-label="`${cellInfo.square} ${pieceLabel(cellInfo.cell)}`"
                @click="selectSquare(cellInfo.square, cellInfo.cell)"
              >
                <span v-if="cellInfo.cell" class="piece" :class="cellInfo.cell.color">{{ pieceGlyph(cellInfo.cell) }}</span>
                <span v-if="cellInfo.col === (flipped ? 7 : 0)" class="coord rank">{{ cellInfo.square[1] }}</span>
                <span v-if="cellInfo.row === (flipped ? 0 : 7)" class="coord file">{{ cellInfo.square[0] }}</span>
              </button>
            </div>
            <div v-if="pendingPromotion" class="promotion-panel panel" data-testid="chess-promotion">
              <strong>Promote pawn to</strong>
              <div class="promotion-options">
                <button v-for="p in pendingPromotion.options" :key="p" type="button" class="btn btn-outline" :data-testid="`promotion-${p}`" @click="choosePromotion(p)">
                  {{ p === 'q' ? '♕ Queen' : p === 'r' ? '♖ Rook' : p === 'b' ? '♗ Bishop' : '♘ Knight' }}
                </button>
                <button type="button" class="btn btn-ghost btn-sm" @click="pendingPromotion = null">Cancel</button>
              </div>
            </div>
            <div v-if="busy" class="board-busy"><LoaderCircle :size="18" class="spin" /> Publishing move…</div>
          </div>
          <div class="player-strip bottom" :class="{ active: chessState.turn === (flipped ? 'b' : 'w') }">
            <ProfileAvatar :pubkey="flipped ? blackPlayer?.pubkey ?? '' : whitePlayer?.pubkey ?? ''" :name="flipped ? blackPlayer?.name : whitePlayer?.name" size="sm" />
            <div class="player-copy">
              <strong>{{ flipped ? blackPlayer?.name || 'Black' : whitePlayer?.name || 'White' }} <span class="muted">· {{ flipped ? 'Black' : 'White' }}</span></strong>
              <span class="muted small">{{ shortNpub((flipped ? blackPlayer?.pubkey : whitePlayer?.pubkey) || '', 12, 4) }}</span>
            </div>
            <span v-if="chessState.clocks" class="clock" data-testid="chess-clock-white">{{ formatMs(flipped ? chessState.clocks.bMs : chessState.clocks.wMs) }}</span>
          </div>
          <p v-if="summary?.timeControl" class="clock-note">
            Clock display only ({{ Math.round(summary.timeControl.initialMs / 60000) }}+{{ Math.round(summary.timeControl.incrementMs / 1000) }}):
            remaining time is updated from signed event timestamps; no automatic timeout is enforced because wall-clock claims cannot be trusted in a serverless relay model.
          </p>
          <p v-if="summary?.isActivePlayer && summary.status === 'active' && !isMyTurn" class="muted small wait-note">
            Waiting for {{ chessState.turn === 'w' ? 'White' : 'Black' }} to move…
          </p>
          <p v-if="summary?.isParticipant && !summary.isActivePlayer && summary.status === 'active'" class="muted small wait-note">
            Spectator view — you remain in the room but cannot move pieces.
          </p>
          <div v-if="moveError" class="banner banner-error">{{ moveError }}</div>
          <details v-if="checkSquare" class="panel mini-details">
            <summary><Crown :size="13" /> Check / king status</summary>
            <p class="small muted">The king in check is highlighted on the board. Only legal replies are accepted by every client’s rules engine.</p>
          </details>
        </div>

        <aside class="chess-side">
          <section class="panel side-panel">
            <h3><RotateCcw :size="15" /> Move history</h3>
            <div v-if="chessState.moves.length" class="move-list" data-testid="chess-move-history">
              <div v-for="move in chessState.moves" :key="move.actionId" class="move-row" :class="move.color">
                <span class="move-num">{{ move.moveNumber }}.</span>
                <span class="move-color">{{ move.color === 'w' ? 'White' : 'Black' }}</span>
                <strong>{{ move.san }}</strong>
                <span class="muted small">{{ new Date(move.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }}</span>
              </div>
            </div>
            <p v-else class="muted small">No moves yet. White moves first.</p>
          </section>
          <section class="panel side-panel">
            <h3>Board rules</h3>
            <ul class="tiny-list">
              <li>Full standard chess: castling, en passant, promotion, check, checkmate, stalemate.</li>
              <li>Draws: agreement, threefold repetition, fifty-move rule, insufficient material.</li>
              <li>Every move is a signed immutable Nostr event validated by all clients.</li>
            </ul>
          </section>
        </aside>
      </div>
    </template>
  </div>
</template>

<style scoped>
.chess-game { display: flex; flex-direction: column; gap: 12px; }
.game-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.status-line { font-size: 14px; font-weight: 700; color: var(--text); }
.toolbar-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.btn.danger { color: var(--red); }
.chess-layout { display: grid; grid-template-columns: minmax(0, 1fr) 290px; gap: 16px; align-items: start; }
.board-column { display: flex; flex-direction: column; gap: 8px; align-items: center; min-width: 0; }
.board-wrap { position: relative; width: min(100%, 560px); }
.chess-board { display: grid; grid-template-columns: repeat(8, 1fr); width: 100%; aspect-ratio: 1; border-radius: 12px; overflow: hidden; border: 1px solid var(--border-strong); box-shadow: var(--shadow-lg); }
.square { position: relative; display: flex; align-items: center; justify-content: center; border: 0; padding: 0; aspect-ratio: 1; min-width: 0; }
.square.light { background: #d4d4d8; color: #18181b; }
.square.dark { background: #52525b; color: #fafafa; }
.square.selected { box-shadow: inset 0 0 0 4px #facc15; }
.square.legal::after { content: ''; position: absolute; width: 22%; height: 22%; border-radius: 50%; background: rgba(250, 204, 21, 0.75); }
.square.legal:has(.piece)::after { width: 80%; height: 80%; background: transparent; border: 4px solid rgba(250, 204, 21, 0.8); box-sizing: border-box; }
.square.last-move { box-shadow: inset 0 0 0 3px rgba(103, 232, 249, 0.5); }
.square.check { box-shadow: inset 0 0 0 4px rgba(248, 113, 113, 0.9); background: #7f1d1d; }
.square.clickable { cursor: pointer; }
.piece { font-size: clamp(24px, 6.2vw, 46px); line-height: 1; user-select: none; filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.35)); }
.piece.w { color: #fafafa; text-shadow: 0 0 1px #18181b, 0 1px 2px rgba(0, 0, 0, 0.6); }
.piece.b { color: #18181b; text-shadow: 0 0 1px rgba(255, 255, 255, 0.35); }
.coord { position: absolute; font-size: 9px; font-weight: 700; opacity: 0.75; pointer-events: none; }
.coord.rank { top: 2px; left: 3px; }
.coord.file { bottom: 2px; right: 3px; }
.player-strip { width: min(100%, 560px); display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.025); }
.player-strip.active { border-color: rgba(250, 250, 250, 0.55); background: rgba(255, 255, 255, 0.08); }
.player-copy { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.player-copy strong { font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.clock { font-family: var(--font-mono); font-size: 14px; font-weight: 700; padding: 3px 8px; border-radius: 8px; background: rgba(255, 255, 255, 0.08); }
.clock-note, .wait-note { width: min(100%, 560px); text-align: center; }
.promotion-panel { position: absolute; inset: auto 12px 12px 12px; padding: 12px; z-index: 5; display: flex; flex-direction: column; gap: 8px; align-items: center; }
.promotion-options { display: flex; gap: 6px; flex-wrap: wrap; justify-content: center; }
.board-busy { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 8px; border-radius: 12px; background: rgba(9, 9, 11, 0.6); font-size: 13px; }
.chess-side { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.side-panel { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.side-panel h3 { font-size: 13px; display: flex; align-items: center; gap: 6px; }
.move-list { display: flex; flex-direction: column; gap: 4px; max-height: 300px; overflow: auto; }
.move-row { display: grid; grid-template-columns: 26px 42px 52px 1fr; align-items: baseline; gap: 5px; font-size: 12px; padding: 3px 0; border-bottom: 1px solid rgba(255,255,255,0.05); }
.move-row .move-color { color: var(--muted); font-size: 10.5px; }
.move-row .move-num { color: var(--faint); font-family: var(--font-mono); }
.tiny-list { margin: 0; padding-left: 16px; color: var(--muted); font-size: 11.5px; display: flex; flex-direction: column; gap: 4px; }
.mini-details { padding: 10px; width: min(100%, 560px); }
.mini-details summary { cursor: pointer; font-size: 12px; font-weight: 600; display: flex; align-items: center; gap: 5px; }
.game-loading { padding: 18px; display: flex; align-items: center; gap: 8px; font-size: 13px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 900px) {
  .chess-layout { grid-template-columns: 1fr; }
  .chess-side { order: 2; }
  .board-wrap { width: min(100%, 480px); }
  .player-strip { width: min(100%, 480px); }
}
@media (max-width: 520px) {
  .square { min-height: 0; }
  .piece { font-size: clamp(22px, 11vw, 40px); }
}
</style>
