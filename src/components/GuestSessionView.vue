<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  ArrowLeft,
  CircleCheck,
  CircleX,
  Clapperboard,
  Clock,
  FolderOpen,
  Globe,
  Hash,
  Info,
  LoaderCircle,
  LockKeyhole,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  Repeat,
  ScreenShare,
  ShieldCheck,
  UserRound,
  Video,
  VideoOff,
  Waypoints,
  WifiOff,
} from '@lucide/vue'
import ChatPanel from './ChatPanel.vue'
import FileExplorer from './FileExplorer.vue'
import MediaTile from './MediaTile.vue'
import type { GuestSession } from '../lib/guestSession'
import type { LocationShareData } from '../lib/geo'
import { shortNpub } from '../lib/protocol'
import { MODE_LABELS, type RoomMode, type SlotName } from '../lib/types'
import { toast } from '../lib/ui'

const props = defineProps<{ session: GuestSession }>()
const state = props.session.state

const now = ref(Date.now())
let ticker: number | null = null
onMounted(() => {
  ticker = window.setInterval(() => {
    now.value = Date.now()
  }, 500)
})
onBeforeUnmount(() => {
  if (ticker !== null) window.clearInterval(ticker)
})

const modeIcons: Record<RoomMode, unknown> = { duplex: Repeat, broadcast: Radio, relay: Waypoints }
const modeDescriptions: Record<RoomMode, string> = {
  duplex: 'Share media and Pub Chat with the Pub Host and other regulars.',
  broadcast: 'Send-only Pub: you receive the Pub Host’s media and chat.',
  relay: 'The Pub Host receives your media and redistributes it to the other regulars.',
}

const inProgress = computed(() => ['joining', 'waiting', 'connecting'].includes(state.status))
const failed = computed(() => state.status === 'failed')
const connected = computed(() => state.status === 'connected' || state.status === 'reconnecting')

const statusShort = computed(() => {
  switch (state.status) {
    case 'joining':
      return 'Stepping in'
    case 'waiting':
      return 'Waiting for Pub Host'
    case 'connecting':
      return 'Connecting'
    case 'connected':
      return 'Connected'
    case 'reconnecting':
      return 'Reconnecting'
    case 'failed':
      return 'Failed'
    default:
      return 'Left'
  }
})
const statusClass = computed(() => {
  if (state.status === 'connected') return 'badge-green'
  if (state.status === 'failed') return 'badge-red'
  return 'badge-amber'
})

const stepDone = computed<number>(() => {
  if (state.answerDeleted && connected.value) return 4
  if (state.status === 'joining') return 0
  if (state.status === 'waiting') return 2
  if (state.status === 'connecting') return 3
  if (connected.value) return 4
  return 0
})

const progressTitle = computed(() => {
  if (state.status === 'joining') return 'Pulling up a seat'
  if (state.status === 'waiting') return 'Answer published'
  return 'Welcome in!'
})
const progressText = computed(() => {
  if (state.status === 'joining') {
    return 'Checking the offer, attaching your media and gathering ICE candidates locally.'
  }
  if (state.status === 'waiting') {
    return `${state.hostName} hasn’t consumed your offer yet. Your answer stays on relays until the Pub Host picks it up — and is deleted automatically afterwards.`
  }
  return `The Pub Host consumed your offer. Establishing the peer-to-peer connection with ${state.hostName}…`
})

const allTiles = computed(() => [...state.localTiles, ...state.remoteTiles])
const emptyHint = computed(() => {
  if (state.mode === 'broadcast') {
    return 'The Pub Host hasn’t started sharing yet. Sit tight — media, Pub Chat and files will appear here.'
  }
  if (!state.caps.audio && !state.caps.video) {
    return 'This is a data-only Pub. Use Pub Chat and the files panels to communicate and download shared files.'
  }
  if (!state.caps.data) {
    return 'Media-only Pub. Turn on your microphone, camera or screen below, or wait for the Pub Host to start sharing.'
  }
  return 'Turn on your microphone, camera or screen below, or wait for the Pub Host to start sharing.'
})

const sharedFileCount = computed(() => state.sharedNodes.filter((n) => n.kind === 'file').length)
const filesDisabledReason = computed(() =>
  state.mode === 'broadcast'
    ? 'Connect to browse and download files. Pub Chat is Pub Host-only in send-only Pubs.'
    : 'Connect to the Pub Host to browse and download shared files.',
)
const roleLabel = computed(() => {
  if (state.canSend) return 'Send & receive'
  if (state.mode === 'broadcast') return 'Receive only'
  if (!state.caps.audio && !state.caps.video && state.caps.data) return 'Chat & files only'
  return 'Receive only'
})

function onDownloadFile(fileId: string): void {
  props.session.requestFile(fileId)
}

function onCancelDownload(): void {
  props.session.cancelDownload()
}

const chatDisabled = computed(() => !state.caps.data || state.mode === 'broadcast' || state.status !== 'connected')
const chatDisabledReason = computed(() => {
  if (!state.caps.data) return 'Pub Chat is disabled for this Pub.'
  if (state.mode === 'broadcast') return 'Send-only Pub: only the Pub Host can send messages.'
  if (state.status !== 'connected') {
    return state.status === 'reconnecting' ? 'Pub Chat reconnects with the session.' : 'Pub Chat is available once you are connected.'
  }
  return ''
})

const canToggle = computed(() => state.canSend && state.status === 'connected')
const connectedFor = computed(() => {
  if (!state.connectedAt) return '0:00'
  const total = Math.max(0, Math.floor((now.value - state.connectedAt) / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
})

function toggle(slot: SlotName): void {
  if (!canToggle.value) return
  const active = state.localTracks[slot].active
  void props.session.setTrack(slot, !active)
}

function sendChat(text: string): void {
  props.session.sendChat(text)
}

function sendLocation(location: LocationShareData): void {
  props.session.sendLocation(location)
}

function leave(): void {
  props.session.leave()
  toast('See you next time!', 'info', 2200)
}
</script>

<template>
  <div class="workspace container">
    <header class="ws-head">
      <div class="ws-head-main">
        <div class="ws-badges">
          <span class="badge badge-violet"><UserRound :size="12" /> Regular</span>
          <span class="badge badge-lg">
            <component :is="modeIcons[state.mode]" :size="12" /> {{ MODE_LABELS[state.mode] }}
          </span>
          <span v-if="state.isPrivate" class="badge badge-amber badge-lg"><LockKeyhole :size="12" /> Private Pub</span>
          <span v-else class="badge badge-cyan badge-lg"><Globe :size="12" /> Public Pub</span>
          <span class="badge"><Hash :size="12" /> {{ state.hashtag }}</span>
          <span class="badge" :class="statusClass" data-testid="guest-status">
            <LoaderCircle v-if="inProgress" :size="11" class="spin" />
            <CircleCheck v-else-if="state.status === 'connected'" :size="11" />
            <WifiOff v-else-if="state.status === 'reconnecting'" :size="11" />
            <CircleX v-else-if="state.status === 'failed'" :size="11" />
            {{ statusShort }}
          </span>
        </div>
        <h1 class="ws-title" data-testid="guest-title">{{ state.title }}</h1>
        <p class="ws-sub">
          Pub Host <strong>{{ state.hostName }}</strong>
          <span class="mono host-npub">{{ shortNpub(state.hostNpub, 14, 6) }}</span> · {{ modeDescriptions[state.mode] }}
        </p>
      </div>
      <div class="ws-stats">
        <div class="stat-box">
          <span class="stat-label"><ShieldCheck :size="11" /> Answer post</span>
          <span class="stat-value stat-value-sm" data-testid="guest-answer-state">
            {{ state.answerDeleted ? 'Deleted' : inProgress ? 'Pending' : '—' }}
          </span>
          <span class="stat-sub">{{ state.answerDeleted ? 'removed from relays' : 'cleaned up when consumed' }}</span>
        </div>
        <div v-if="state.connectedAt" class="stat-box">
          <span class="stat-label"><Clock :size="11" /> Connected for</span>
          <span class="stat-value">{{ connectedFor }}</span>
          <span class="stat-sub">{{ state.canSend ? 'send & receive' : 'receive' }}</span>
        </div>
      </div>
    </header>

    <div class="ws-grid">
      <main class="stage-col">
        <div class="stage panel">
          <div v-if="failed" class="stage-status" data-testid="guest-failed">
            <span class="status-icon error"><CircleX :size="26" /></span>
            <h3>Couldn’t connect</h3>
            <p>{{ state.error || 'The session ended unexpectedly.' }}</p>
            <p class="status-note">Any answer post was deleted so the offer can expire cleanly.</p>
            <button type="button" class="btn btn-primary" @click="leave">
              <ArrowLeft :size="16" /> Back to P2P
            </button>
          </div>

          <div v-else-if="inProgress" class="stage-status" data-testid="guest-progress">
            <span class="status-icon"><LoaderCircle :size="26" class="spin" /></span>
            <h3>{{ progressTitle }}</h3>
            <p>{{ progressText }}</p>
            <ol class="progress-steps">
              <li :class="{ done: stepDone >= 1, active: stepDone === 0 }"><span>1</span> Validate offer &amp; build answer</li>
              <li :class="{ done: stepDone >= 2, active: stepDone === 1 }">
                <span>2</span> Publish answer tagged #{{ state.hashtag }}
              </li>
              <li :class="{ done: stepDone >= 3, active: stepDone === 2 }">
                <span>3</span> Pub Host consumes the offer &amp; connects
              </li>
              <li :class="{ done: state.answerDeleted && stepDone >= 3, active: stepDone >= 3 && !state.answerDeleted }">
                <span>4</span> Answer post deleted automatically
              </li>
            </ol>
          </div>

          <template v-else>
            <div v-if="state.status === 'reconnecting'" class="banner banner-amber reconnect-banner">
              <WifiOff :size="16" /> Connection interrupted — trying to reconnect…
            </div>
            <div v-if="allTiles.length" class="tiles-grid">
              <MediaTile v-for="tile in allTiles" :key="tile.key" :tile="tile" />
            </div>
            <div v-else class="stage-empty">
              <span class="stage-empty-icon"><Clapperboard :size="26" /></span>
              <h3>Welcome in!</h3>
              <p>{{ emptyHint }}</p>
            </div>
          </template>
        </div>

        <div class="controls panel">
          <div class="controls-left">
            <template v-if="state.canSend && !failed && state.status !== 'left'">
              <button
                v-if="state.caps.audio"
                type="button"
                class="btn control-btn"
                :class="{ 'is-on': state.localTracks.mic.active }"
                :disabled="!canToggle || state.localTracks.mic.pending"
                data-testid="guest-mic"
                @click="toggle('mic')"
              >
                <LoaderCircle v-if="state.localTracks.mic.pending" :size="17" class="spin" />
                <component v-else :is="state.localTracks.mic.active ? Mic : MicOff" :size="17" />
                <span>{{ state.localTracks.mic.active ? 'Mic on' : 'Mic off' }}</span>
              </button>
              <button
                v-if="state.caps.video"
                type="button"
                class="btn control-btn"
                :class="{ 'is-on': state.localTracks.cam.active }"
                :disabled="!canToggle || state.localTracks.cam.pending"
                data-testid="guest-cam"
                @click="toggle('cam')"
              >
                <LoaderCircle v-if="state.localTracks.cam.pending" :size="17" class="spin" />
                <component v-else :is="state.localTracks.cam.active ? Video : VideoOff" :size="17" />
                <span>{{ state.localTracks.cam.active ? 'Camera on' : 'Camera off' }}</span>
              </button>
              <button
                v-if="state.caps.video"
                type="button"
                class="btn control-btn"
                :class="{ 'is-on': state.localTracks.screen.active }"
                :disabled="!canToggle || state.localTracks.screen.pending"
                data-testid="guest-screen"
                @click="toggle('screen')"
              >
                <LoaderCircle v-if="state.localTracks.screen.pending" :size="17" class="spin" />
                <ScreenShare v-else :size="17" />
                <span>{{ state.localTracks.screen.active ? 'Stop screen' : 'Share screen' }}</span>
              </button>
            </template>
            <span v-else-if="!state.canSend && !failed" class="badge badge-lg">
              <component :is="state.mode === 'broadcast' ? Radio : MessageSquare" :size="12" />
              {{ state.mode === 'broadcast' ? 'Send-only Pub — you receive' : 'Data-only Pub — Pub Chat & files only' }}
            </span>
          </div>
          <div class="controls-right">
            <button type="button" class="btn btn-danger" data-testid="guest-leave" @click="leave">
              <component :is="failed ? ArrowLeft : PhoneOff" :size="16" />
              {{ failed ? 'Back to P2P' : 'Leave the Pub' }}
            </button>
          </div>
        </div>
      </main>

      <aside class="side-col">
        <section class="panel info-box">
          <header class="side-head"><span class="side-title"><UserRound :size="15" /> Session</span></header>
          <dl class="info-list">
            <div class="kv"><dt>You</dt><dd>{{ state.name }}</dd></div>
            <div class="kv"><dt>Pub Host</dt><dd>{{ state.hostName }}</dd></div>
            <div class="kv"><dt>Your role</dt><dd>{{ roleLabel }}</dd></div>
            <div class="kv"><dt>Offer slot</dt><dd class="mono">{{ state.offerId }}</dd></div>
            <div class="kv"><dt>Answer post</dt><dd>{{ state.answerDeleted ? 'Deleted from relays' : inProgress ? 'Published / pending' : '—' }}</dd></div>
          </dl>
        </section>
        <section v-if="state.caps.data" class="panel files-box">
          <header class="side-head">
            <span class="side-title"><FolderOpen :size="15" /> Shared files</span>
            <span class="count-pill">{{ sharedFileCount }}</span>
          </header>
          <div class="files-box-body">
            <FileExplorer
              mode="guest"
              compact
              :nodes="state.sharedNodes"
              :incoming="state.incomingFile"
              :disabled="state.status !== 'connected'"
              :disabled-reason="filesDisabledReason"
              @download="onDownloadFile"
              @cancel-download="onCancelDownload"
            />
          </div>
        </section>

        <ChatPanel
          v-if="state.caps.data"
          :messages="state.messages"
          :disabled="chatDisabled"
          :disabled-reason="chatDisabledReason"
          @send="sendChat"
          @location="sendLocation"
        />

        <section v-else class="panel data-off">
          <Info :size="15" />
          <span>Data (Pub Chat + files) is disabled for this Pub.</span>
        </section>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.workspace {
  padding-top: 26px;
  padding-bottom: 40px;
}
.ws-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 22px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
.ws-head-main {
  min-width: 0;
  flex: 1;
}
.ws-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 10px;
}
.ws-title {
  font-size: clamp(24px, 3vw, 32px);
  font-weight: 780;
  letter-spacing: -0.03em;
  line-height: 1.15;
  overflow-wrap: anywhere;
}
.ws-sub {
  margin-top: 5px;
  color: var(--muted);
  font-size: 13.5px;
}
.ws-sub strong {
  color: var(--text-soft);
}
.host-npub {
  margin-left: 6px;
  font-size: 11.5px;
  color: var(--faint);
}
.ws-stats {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.stat-box {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 150px;
  padding: 10px 13px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: rgba(12, 19, 34, 0.65);
}
.stat-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--faint);
}
.stat-value {
  font-size: 22px;
  font-weight: 780;
  letter-spacing: -0.03em;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.stat-value-sm {
  font-size: 18px;
}
.stat-sub {
  font-size: 11px;
  color: var(--muted);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.ws-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 16px;
  align-items: start;
}
.stage-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.stage {
  padding: 14px;
  min-height: 320px;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.reconnect-banner {
  margin-bottom: 12px;
}
.tiles-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 12px;
}
.stage-empty,
.stage-status {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 9px;
  padding: 40px 22px;
  color: var(--muted);
}
.stage-empty-icon,
.status-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 58px;
  height: 58px;
  border-radius: 17px;
  background: rgba(212, 164, 95, 0.12);
  border: 1px solid rgba(212, 164, 95, 0.26);
  color: #f4e2c2;
  margin-bottom: 4px;
}
.status-icon.error {
  background: rgba(217, 122, 108, 0.12);
  border-color: rgba(217, 122, 108, 0.3);
  color: #f0c6bf;
}
.stage-empty h3,
.stage-status h3 {
  color: var(--text);
  font-size: 17px;
  font-weight: 700;
}
.stage-empty p,
.stage-status p {
  max-width: 460px;
  font-size: 13px;
  line-height: 1.6;
}
.status-note {
  font-size: 12px !important;
  color: var(--faint) !important;
}
.progress-steps {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
  text-align: left;
  width: min(430px, 100%);
}
.progress-steps li {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 10px;
  border-radius: 10px;
  border: 1px solid transparent;
  font-size: 12.5px;
  color: var(--faint);
  transition:
    background 0.2s ease,
    color 0.2s ease,
    border-color 0.2s ease;
}
.progress-steps li span {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: rgba(235, 213, 186, 0.12);
  font-size: 11px;
  font-weight: 700;
}
.progress-steps li.active {
  background: rgba(212, 164, 95, 0.1);
  border-color: rgba(212, 164, 95, 0.28);
  color: var(--text-soft);
}
.progress-steps li.active span {
  background: rgba(212, 164, 95, 0.3);
  color: #ece8ff;
}
.progress-steps li.done {
  color: var(--muted);
}
.progress-steps li.done span {
  background: rgba(143, 184, 138, 0.2);
  color: #d6e8d2;
}
.controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 12px;
}
.controls-left,
.controls-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.control-btn {
  min-width: 112px;
}
.side-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.info-box {
  padding: 4px 0 6px;
  flex: none;
}
.side-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
}
.side-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 700;
}
.info-list {
  margin: 0;
  padding: 6px 14px 8px;
}
.info-list .kv {
  font-size: 12.5px;
}
.info-list .kv dd {
  max-width: 190px;
}

.files-box {
  padding: 4px 0 0;
  flex: none;
  overflow: hidden;
}
.files-box-body {
  padding: 10px 11px 11px;
}
.data-off {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 12px 14px;
  font-size: 12.5px;
  color: var(--muted);
  line-height: 1.5;
}
.data-off svg {
  flex: none;
  margin-top: 2px;
  color: var(--accent-2);
}

@media (max-width: 980px) {
  .ws-grid {
    grid-template-columns: 1fr;
  }
  .side-col {
    min-height: 340px;
  }
}
@media (max-width: 640px) {
  .ws-stats {
    width: 100%;
  }
  .stat-box {
    flex: 1;
    min-width: 130px;
  }
  .controls-left,
  .controls-right {
    width: 100%;
  }
  .control-btn {
    flex: 1;
    min-width: 0;
  }
}
</style>
