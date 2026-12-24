<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  Check,
  Clapperboard,
  Clock,
  Copy,
  FileText,
  FolderOpen,
  Globe,
  HardDrive,
  Hash,
  Info,
  LoaderCircle,
  LockKeyhole,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  RefreshCw,
  Repeat,
  ScreenShare,
  Server,
  Upload,
  Users,
  Video,
  VideoOff,
  Waypoints,
} from '@lucide/vue'
import ChatPanel from './ChatPanel.vue'
import FileManagerModal from './FileManagerModal.vue'
import MediaTile from './MediaTile.vue'
import { formatBytes, percentOf } from '../lib/files'
import type { HostRoom } from '../lib/hostRoom'
import type { LocationShareData } from '../lib/geo'
import { FS_LIMIT_BYTES, effectiveSharedNodes, localFs } from '../lib/localFs'
import { shortNpub } from '../lib/protocol'
import { MODE_LABELS, type RoomMode, type SlotName } from '../lib/types'
import { toast } from '../lib/ui'

const props = defineProps<{ room: HostRoom }>()
const state = props.room.state

const now = ref(Date.now())
let ticker: number | null = null
let copyTimer: number | null = null
const copied = ref(false)

onMounted(() => {
  ticker = window.setInterval(() => {
    now.value = Date.now()
  }, 500)
})
onBeforeUnmount(() => {
  if (ticker !== null) window.clearInterval(ticker)
  if (copyTimer !== null) window.clearTimeout(copyTimer)
})

const modeIcons: Record<RoomMode, unknown> = { duplex: Repeat, broadcast: Radio, relay: Waypoints }
const modeDescriptions: Record<RoomMode, string> = {
  duplex: 'Everyone shares. As Pub Host you relay guest streams so all regulars can see and hear each other.',
  broadcast: 'Send-only Pub. You broadcast media and Pub Chat; guests receive.',
  relay: 'Receive & redistribute. Guest streams are forwarded to other regulars; you can also share your own.',
}

const allTiles = computed(() => [...state.localTiles, ...state.tiles])
const renewIn = computed(() => (state.nextRenewAt ? formatCountdown(state.nextRenewAt - now.value) : '—'))
const ttlLeft = computed(() => (state.earliestExpiry ? formatCountdown(state.earliestExpiry - now.value) : '—'))

const emptyHint = computed(() => {
  if (!state.caps.audio && !state.caps.video) {
    return state.caps.data
      ? 'This is a data-only Pub. Use Pub Chat and the files panels to talk and share files with your regulars.'
      : 'There are no media capabilities enabled for this Pub.'
  }
  if (state.mode === 'relay') {
    return 'Regulars’ cameras and microphones will appear here when they pull up a seat and share. You can also share your own camera or screen below.'
  }
  if (state.mode === 'broadcast') {
    return 'Start sharing below. Your camera, microphone and screen are broadcast to everyone in the Pub.'
  }
  return 'Turn on your camera, microphone or screen share below. Regulars’ media appears here as they join.'
})

const canToggle = computed(() => state.status === 'live')

const showFileManager = ref(false)
const fsNodes = computed(() => localFs.nodes.value)
const sharedNodes = computed(() => effectiveSharedNodes(localFs.nodes.value))
const sharedFileCount = computed(() => sharedNodes.value.filter((n) => n.kind === 'file').length)
const sharedFolderCount = computed(() => sharedNodes.value.filter((n) => n.kind === 'folder').length)
const hiddenCount = computed(() => fsNodes.value.length - sharedNodes.value.length)
const fsUsed = computed(() => localFs.usedBytes.value)
const fsPct = computed(() => percentOf(fsUsed.value, FS_LIMIT_BYTES))

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?'
}

function toggle(slot: SlotName): void {
  if (!canToggle.value) return
  const active = state.localTracks[slot].active
  void props.room.setLocalTrack(slot, !active)
}

function sendChat(text: string): void {
  props.room.sendChat(text)
}

function sendLocation(location: LocationShareData): void {
  props.room.sendLocation(location)
}

async function closeRoom(): Promise<void> {
  await props.room.close()
}

async function copyInvite(): Promise<void> {
  const text = `Join my Pub “${state.title}” on Nostr Pub — look for #${state.hashtag} (Pub ${state.roomId}).${state.isPrivate ? ' Ask me for the password.' : ''}`
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    toast('Could not copy to clipboard', 'warning')
    return
  }
  copied.value = true
  toast('Invite copied — send it to your mates', 'success', 2500)
  if (copyTimer !== null) window.clearTimeout(copyTimer)
  copyTimer = window.setTimeout(() => (copied.value = false), 1600)
}
</script>

<template>
  <div class="workspace container">
    <header class="ws-head">
      <div class="ws-head-main">
        <div class="ws-badges">
          <span class="badge badge-violet"><Server :size="12" /> Pub Host</span>
          <span class="badge badge-lg"><component :is="modeIcons[state.mode]" :size="12" /> {{ MODE_LABELS[state.mode] }}</span>
          <span v-if="state.isPrivate" class="badge badge-amber badge-lg"><LockKeyhole :size="12" /> Private Pub</span>
          <span v-else class="badge badge-cyan badge-lg"><Globe :size="12" /> Public Pub</span>
          <span class="badge"><Hash :size="12" /> {{ state.hashtag }}</span>
          <span v-if="state.status === 'live'" class="badge badge-green"><i class="live-dot"></i> Live</span>
          <span v-else-if="state.status === 'starting'" class="badge badge-amber"><LoaderCircle :size="11" class="spin" /> Starting</span>
        </div>
        <h1 class="ws-title">{{ state.title }}</h1>
        <p class="ws-sub">{{ modeDescriptions[state.mode] }}</p>
      </div>

      <div class="ws-stats">
        <div class="stat-box">
          <span class="stat-label"><RefreshCw :size="11" /> Open P2P slots</span>
          <span class="stat-value" data-testid="host-open-offers">{{ state.openOffers }}<small>/{{ state.poolSize }}</small></span>
          <span class="stat-sub">
            <LoaderCircle v-if="state.publishingOffers > 0" :size="10" class="spin" />
            {{ state.publishingOffers > 0 ? `publishing ${state.publishingOffers} P2P…` : 'single-use slots' }}
          </span>
        </div>
        <div class="stat-box">
          <span class="stat-label"><Clock :size="11" /> Next renewal</span>
          <span class="stat-value">{{ renewIn }}</span>
          <span class="stat-sub">offer expires in {{ ttlLeft }}</span>
        </div>
        <div class="stat-box">
          <span class="stat-label"><Users :size="11" /> Regulars</span>
          <span class="stat-value" data-testid="host-peers">{{ state.peers.length }}</span>
          <span class="stat-sub">{{ state.peers.length === 1 ? 'regular in the Pub' : 'regulars in the Pub' }}</span>
        </div>
      </div>
    </header>

    <div v-if="state.status === 'starting'" class="banner banner-info">
      <LoaderCircle :size="16" class="spin" />
      <span>Opening your Pub — publishing your first P2P slots to Nostr relays. This usually takes a couple of seconds…</span>
    </div>

    <div class="ws-grid">
      <main class="stage-col">
        <div class="stage panel">
          <div v-if="allTiles.length" class="tiles-grid">
            <MediaTile v-for="tile in allTiles" :key="tile.key" :tile="tile" />
          </div>
          <div v-else class="stage-empty">
            <span class="stage-empty-icon"><Clapperboard :size="26" /></span>
            <h3>Your Pub is open!</h3>
            <p>{{ emptyHint }}</p>
          </div>
        </div>

        <div class="controls panel">
          <div class="controls-left">
            <button
              v-if="state.caps.audio"
              type="button"
              class="btn control-btn"
              :class="{ 'is-on': state.localTracks.mic.active }"
              :disabled="state.localTracks.mic.pending || !canToggle"
              data-testid="host-mic"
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
              :disabled="state.localTracks.cam.pending || !canToggle"
              data-testid="host-cam"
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
              :disabled="state.localTracks.screen.pending || !canToggle"
              data-testid="host-screen"
              @click="toggle('screen')"
            >
              <LoaderCircle v-if="state.localTracks.screen.pending" :size="17" class="spin" />
              <ScreenShare v-else :size="17" />
              <span>{{ state.localTracks.screen.active ? 'Stop screen' : 'Share screen' }}</span>
            </button>
            <span v-if="!state.caps.audio && !state.caps.video" class="badge badge-lg">
              <MessageSquare :size="12" /> Data-only Pub
            </span>
          </div>
          <div class="controls-right">
            <button type="button" class="btn btn-outline" @click="copyInvite">
              <component :is="copied ? Check : Copy" :size="15" />
              <span>{{ copied ? 'Copied' : 'Invite your mates' }}</span>
            </button>
            <button type="button" class="btn btn-danger" data-testid="host-close" @click="closeRoom">
              <PhoneOff :size="16" /> Leave the Pub
            </button>
          </div>
        </div>
      </main>

      <aside class="side-col">
        <section class="panel peers-box">
          <header class="side-head">
            <span class="side-title"><Users :size="15" /> Regulars</span>
            <span class="count-pill">{{ state.peers.length }}</span>
          </header>
          <div v-if="!state.peers.length" class="peers-empty">
            Looks like you're the first one here. Invite your mates! Your Pub slots are listed under
            <code class="inline-code">#{{ state.hashtag }}</code> and renew automatically.
          </div>
          <ul v-else class="peers-list">
            <li v-for="p in state.peers" :key="p.sessionId" class="peer-row">
              <span class="peer-avatar">{{ initial(p.name) }}</span>
              <div class="peer-info">
                <span class="peer-name truncate">{{ p.name }}</span>
                <span class="peer-sub mono">{{ shortNpub(p.npub, 10, 4) }}</span>
              </div>
              <div class="peer-badges">
                <span class="mini-on" :class="{ on: p.sending.mic }" title="Microphone"><Mic :size="11" /></span>
                <span class="mini-on" :class="{ on: p.sending.cam }" title="Camera"><Video :size="11" /></span>
                <span class="mini-on" :class="{ on: p.sending.screen }" title="Screen"><ScreenShare :size="11" /></span>
                <span class="peer-dot" :class="p.state" :title="p.state"></span>
              </div>
            </li>
          </ul>
        </section>

        <section v-if="state.caps.data" class="panel files-summary">
          <header class="side-head">
            <span class="side-title"><FolderOpen :size="15" /> Files</span>
            <span class="count-pill">{{ sharedFileCount }}</span>
          </header>
          <div class="files-summary-body">
            <div class="fs-usage">
              <span class="fs-usage-label"><HardDrive :size="12" /> localStorage</span>
              <span class="fs-usage-bytes mono">{{ formatBytes(fsUsed) }} / {{ formatBytes(FS_LIMIT_BYTES) }}</span>
            </div>
            <div class="fs-bar"><i :style="{ width: fsPct + '%' }"></i></div>
            <p class="files-summary-text">
              {{ sharedFileCount }} shared file{{ sharedFileCount === 1 ? '' : 's' }}
              <template v-if="sharedFolderCount"> · {{ sharedFolderCount }} folder{{ sharedFolderCount === 1 ? '' : 's' }}</template>
              <template v-if="hiddenCount > 0"> · {{ hiddenCount }} hidden</template>
              <template v-if="fsNodes.length === 0"> · nothing stored yet</template>
            </p>
            <div v-if="state.transfers.length" class="fs-transfers">
              <div v-for="t in state.transfers" :key="t.transferId" class="fs-transfer">
                <div class="fs-transfer-top">
                  <span class="truncate"><Upload :size="11" /> {{ t.name }} → {{ t.peerName }}</span>
                  <span class="mono">{{ percentOf(t.sent, t.size) }}%</span>
                </div>
                <div class="fs-bar"><i :style="{ width: percentOf(t.sent, t.size) + '%' }"></i></div>
              </div>
            </div>
            <button type="button" class="btn btn-soft btn-block" data-testid="host-files-open" @click="showFileManager = true">
              <FolderOpen :size="15" /> Open file manager
            </button>
            <p class="files-summary-hint">
              <FileText :size="11" /> Guests see only shared items and download on request.
            </p>
          </div>
        </section>

        <ChatPanel v-if="state.caps.data" :messages="state.messages" @send="sendChat" @location="sendLocation" />

        <section v-else class="panel data-off">
          <Info :size="15" />
          <span>Data (Pub Chat + files) is disabled for this Pub.</span>
        </section>
      </aside>
    </div>
  </div>

  <FileManagerModal v-if="showFileManager" :room="room" @close="showFileManager = false" />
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
.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(143, 184, 138, 0.18);
  animation: livePulse 1.8s ease-in-out infinite;
}
@keyframes livePulse {
  50% {
    box-shadow: 0 0 0 5px rgba(143, 184, 138, 0.05);
  }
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
.ws-stats {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}
.stat-box {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 118px;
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
.stat-value small {
  font-size: 13px;
  font-weight: 600;
  color: var(--muted);
}
.stat-sub {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--muted);
}

.ws-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 16px;
  align-items: start;
  margin-top: 14px;
}
.stage-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.stage {
  padding: 14px;
  min-height: 300px;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.tiles-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  gap: 12px;
}
.stage-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 8px;
  padding: 46px 22px;
  color: var(--muted);
}
.stage-empty-icon {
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
.stage-empty h3 {
  color: var(--text);
  font-size: 16.5px;
  font-weight: 700;
}
.stage-empty p {
  max-width: 440px;
  font-size: 13px;
  line-height: 1.6;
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
.peers-box {
  padding: 4px 0 2px;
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
.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 22px;
  padding: 0 7px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
}
.peers-empty {
  padding: 13px 14px 14px;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.55;
}
.inline-code {
  font-family: var(--font-mono);
  font-size: 0.9em;
  color: #f4e2c2;
  background: rgba(212, 164, 95, 0.12);
  padding: 1px 5px;
  border-radius: 6px;
}
.peers-list {
  list-style: none;
  margin: 0;
  padding: 6px 8px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 190px;
  overflow-y: auto;
}
.peer-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 6px;
  border-radius: 10px;
}
.peer-row:hover {
  background: rgba(255, 255, 255, 0.035);
}
.peer-avatar {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, rgba(212, 164, 95, 0.85), rgba(127, 168, 160, 0.75));
  color: #1a120c;
  font-size: 12.5px;
  font-weight: 800;
}
.peer-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.peer-name {
  font-size: 13px;
  font-weight: 600;
}
.peer-sub {
  font-size: 10.5px;
  color: var(--faint);
}
.peer-badges {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.mini-on {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: rgba(235, 213, 186, 0.08);
  color: var(--faint);
}
.mini-on.on {
  background: rgba(143, 184, 138, 0.14);
  color: #a9c9a4;
}
.peer-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--amber);
  margin-left: 2px;
}
.peer-dot.connected {
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(143, 184, 138, 0.14);
}

.files-summary {
  padding: 4px 0 0;
  flex: none;
  overflow: hidden;
}
.files-summary-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 14px 13px;
}
.fs-usage {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--muted);
}
.fs-usage-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 600;
}
.fs-usage-label svg {
  color: var(--accent-2);
}
.fs-usage-bytes {
  font-size: 11px;
  color: var(--muted);
}
.fs-bar {
  height: 5px;
  border-radius: 99px;
  background: rgba(235, 213, 186, 0.16);
  overflow: hidden;
}
.fs-bar i {
  display: block;
  height: 100%;
  border-radius: 99px;
  background: var(--accent-grad);
  transition: width 0.15s linear;
}
.files-summary-text {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-soft);
}
.fs-transfers {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 8px 9px;
  border-radius: 10px;
  border: 1px solid rgba(143, 184, 138, 0.26);
  background: rgba(143, 184, 138, 0.06);
}
.fs-transfer {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.fs-transfer-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-soft);
}
.fs-transfer-top span:first-child {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.fs-transfer-top .mono {
  flex: none;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--muted);
}
.files-summary-hint {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--faint);
}
.files-summary-hint svg {
  flex: none;
  margin-top: 2px;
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
    min-height: 360px;
  }
}
@media (max-width: 640px) {
  .ws-stats {
    width: 100%;
  }
  .stat-box {
    flex: 1;
    min-width: 100px;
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
