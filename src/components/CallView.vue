<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  CircleCheck,
  LoaderCircle,
  LockKeyhole,
  Mic,
  MicOff,
  Phone,
  PhoneIncoming,
  PhoneOff,
  PhoneOutgoing,
  ShieldCheck,
  Video,
  VideoOff,
} from '@lucide/vue'
import MediaTile from './MediaTile.vue'
import { app, type ActiveCall } from '../lib/app'
import type { MediaTile as MediaTileType } from '../lib/types'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{ call: ActiveCall }>()

const acceptBusy = ref(false)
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

const isHost = computed(() => props.call.direction === 'outgoing')

const tiles = computed<MediaTileType[]>(() => {
  if (isHost.value) {
    const state = app.activeRoom.value?.state
    return state ? [...state.localTiles, ...state.tiles] : []
  }
  const state = app.activeSession.value?.state
  return state ? [...state.localTiles, ...state.remoteTiles] : []
})

const localTrackState = computed(() => {
  if (isHost.value) return app.activeRoom.value?.state.localTracks ?? null
  return app.activeSession.value?.state.localTracks ?? null
})

const micActive = computed(() => !!localTrackState.value?.mic.active)
const micPending = computed(() => !!localTrackState.value?.mic.pending)
const camActive = computed(() => !!localTrackState.value?.cam.active)
const camPending = computed(() => !!localTrackState.value?.cam.pending)

const canToggle = computed(() => {
  if (props.call.phase !== 'connected') return false
  if (isHost.value) return app.activeRoom.value?.state.status === 'live'
  return app.activeSession.value?.state.status === 'connected'
})

const connectedClock = computed(() => {
  if (!props.call.connectedAt) return '0:00'
  const total = Math.max(0, Math.floor((now.value - props.call.connectedAt) / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
})

const mediaWord = computed(() => (props.call.media === 'audio' ? 'audio' : 'video'))
const avatarInitial = computed(() => props.call.peerName.trim().charAt(0).toUpperCase() || '?')

function toggleMic(): void {
  if (!canToggle.value) return
  const next = !micActive.value
  if (isHost.value) void app.activeRoom.value?.setLocalTrack('mic', next)
  else void app.activeSession.value?.setTrack('mic', next)
}

function toggleCam(): void {
  if (!canToggle.value || props.call.media !== 'video') return
  const next = !camActive.value
  if (isHost.value) void app.activeRoom.value?.setLocalTrack('cam', next)
  else void app.activeSession.value?.setTrack('cam', next)
}

async function accept(): Promise<void> {
  if (acceptBusy.value) return
  acceptBusy.value = true
  try {
    await app.acceptIncomingCall()
  } catch (err) {
    toast(describeError(err), 'error')
  } finally {
    acceptBusy.value = false
  }
}

async function decline(): Promise<void> {
  try {
    await app.declineIncomingCall()
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

async function hangup(): Promise<void> {
  try {
    await app.hangupCall()
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

function dismiss(): void {
  app.dismissCall()
}
</script>

<template>
  <div
    class="call-view"
    data-testid="call-view"
    :data-call-phase="call.phase"
    :data-call-direction="call.direction"
    :data-call-media="call.media"
  >
    <!-- Incoming call screen (shown automatically when a contact calls while online) -->
    <div v-if="call.phase === 'incoming'" class="call-card panel incoming-card" data-testid="incoming-call-screen">
      <div class="avatar-ring incoming-ring">
        <span class="call-avatar">{{ avatarInitial }}</span>
      </div>
      <span class="call-eyebrow"><PhoneIncoming :size="14" /> Incoming {{ mediaWord }} call via Nostr</span>
      <h1 class="call-name">{{ call.peerName }}</h1>
      <p class="call-sub">
        {{ call.title }} · password-protected private WebRTC call. The generated strong password and invite were
        delivered inside an encrypted NIP-04 DM.
      </p>
      <div class="call-badges">
        <span class="badge badge-amber"><LockKeyhole :size="12" /> Password-protected room</span>
        <span class="badge badge-violet">
          <component :is="call.media === 'audio' ? Phone : Video" :size="12" /> {{ call.media === 'audio' ? 'Audio' : 'Video' }} call
        </span>
        <span class="badge badge-cyan"><ShieldCheck :size="12" /> NIP-04 invite</span>
      </div>
      <div class="call-actions">
        <button
          type="button"
          class="btn btn-danger btn-lg decline-call-btn"
          data-testid="decline-call-btn"
          @click="decline"
        >
          <PhoneOff :size="18" /> Decline
        </button>
        <button
          type="button"
          class="btn btn-primary btn-lg accept-call-btn"
          data-testid="accept-call-btn"
          :disabled="acceptBusy"
          @click="accept"
        >
          <LoaderCircle v-if="acceptBusy" :size="18" class="spin" />
          <Phone v-else :size="18" />
          {{ acceptBusy ? 'Joining call…' : 'Accept call' }}
        </button>
      </div>
      <p class="call-foot-note">Accepting joins a hidden invite-only private room — it is never listed in WebRTC rooms.</p>
    </div>

    <!-- Outgoing ringing screen -->
    <div v-else-if="call.phase === 'outgoing'" class="call-card panel ringing-card" data-testid="outgoing-call-screen">
      <div class="avatar-ring outgoing-ring">
        <span class="call-avatar">{{ avatarInitial }}</span>
      </div>
      <span class="call-eyebrow"><PhoneOutgoing :size="14" /> Calling via Nostr</span>
      <h1 class="call-name">{{ call.peerName }}</h1>
      <p class="call-sub">
        Ringing securely — a fresh strong password and private WebRTC room invite were sent to
        {{ call.peerName }} in an encrypted NIP-04 DM. Their incoming call screen opens when they are online.
      </p>
      <div class="call-badges">
        <span class="badge badge-amber"><LockKeyhole :size="12" /> Password-protected room</span>
        <span class="badge badge-violet">
          <component :is="call.media === 'audio' ? Phone : Video" :size="12" /> {{ call.media === 'audio' ? 'Audio' : 'Video' }} call
        </span>
        <span class="badge"><LoaderCircle :size="11" class="spin" /> Ringing…</span>
      </div>
      <div class="call-actions">
        <button
          type="button"
          class="btn btn-danger btn-lg cancel-call-btn"
          data-testid="cancel-call-btn"
          @click="hangup"
        >
          <PhoneOff :size="18" /> Cancel call
        </button>
      </div>
    </div>

    <!-- Ended screen (declined / busy / no answer) -->
    <div v-else-if="call.phase === 'ended'" class="call-card panel ended-card" data-testid="call-ended-screen">
      <span class="ended-icon"><PhoneOff :size="26" /></span>
      <span class="call-eyebrow">Call ended</span>
      <h1 class="call-name">{{ call.error || 'Call ended' }}</h1>
      <p class="call-sub">
        The private room was closed. You can call {{ call.peerName }} again from the Messenger tab at any time.
      </p>
      <div class="call-actions">
        <button type="button" class="btn btn-outline btn-lg close-call-btn" data-testid="close-call-btn" @click="dismiss">
          Close
        </button>
      </div>
    </div>

    <!-- Connecting / connected active call -->
    <div v-else class="call-active">
      <header class="call-top panel">
        <div class="call-top-peer">
          <span class="call-avatar small">{{ avatarInitial }}</span>
          <div class="call-top-text">
            <strong>{{ call.peerName }}</strong>
            <span class="call-top-sub">
              {{ call.phase === 'connected' ? `Connected · ${connectedClock}` : 'Establishing encrypted call…' }}
            </span>
          </div>
        </div>
        <div class="call-badges">
          <span class="badge badge-violet">
            <component :is="call.media === 'audio' ? Phone : Video" :size="12" /> {{ call.media === 'audio' ? 'Audio call' : 'Video call' }}
          </span>
          <span v-if="call.phase === 'connected'" class="badge badge-green">
            <CircleCheck :size="12" /> Connected
          </span>
          <span v-else class="badge badge-amber"><LoaderCircle :size="11" class="spin" /> Connecting…</span>
          <span class="badge badge-amber"><LockKeyhole :size="12" /> Private</span>
        </div>
      </header>

      <div class="call-stage panel">
        <div v-if="tiles.length" class="call-tiles">
          <MediaTile v-for="tile in tiles" :key="tile.key" :tile="tile" />
        </div>
        <div v-else class="call-stage-empty">
          <span class="call-stage-icon"><LoaderCircle :size="26" class="spin" /></span>
          <h3>{{ call.phase === 'connected' ? 'Connected — media is starting' : 'Connecting your call' }}</h3>
          <p>
            {{ call.phase === 'connected'
              ? 'Turn on your camera or microphone below if you haven’t already.'
              : 'The private offer is being decrypted locally with the invitation password and the peer connection is being established over WebRTC.' }}
          </p>
        </div>
      </div>

      <div class="call-controls panel">
        <div class="call-controls-left">
          <button
            type="button"
            class="btn call-control-btn"
            :class="{ 'is-on': micActive }"
            :disabled="!canToggle || micPending"
            data-testid="call-mic-btn"
            @click="toggleMic"
          >
            <LoaderCircle v-if="micPending" :size="17" class="spin" />
            <component v-else :is="micActive ? Mic : MicOff" :size="17" />
            <span>{{ micActive ? 'Mic on' : 'Mic off' }}</span>
          </button>
          <button
            v-if="call.media === 'video'"
            type="button"
            class="btn call-control-btn"
            :class="{ 'is-on': camActive }"
            :disabled="!canToggle || camPending"
            data-testid="call-cam-btn"
            @click="toggleCam"
          >
            <LoaderCircle v-if="camPending" :size="17" class="spin" />
            <component v-else :is="camActive ? Video : VideoOff" :size="17" />
            <span>{{ camActive ? 'Camera on' : 'Camera off' }}</span>
          </button>
        </div>
        <button
          type="button"
          class="btn btn-danger btn-lg call-hangup-btn"
          data-testid="hangup-call-btn"
          @click="hangup"
        >
          <PhoneOff :size="18" /> Hang up
        </button>
      </div>
      <p class="call-foot-note">
        <ShieldCheck :size="12" /> DTLS-SRTP media · private room password generated locally and delivered via Nostr
      </p>
    </div>
  </div>
</template>

<style scoped>
.call-view {
  min-height: 70vh;
  padding: 34px 0 56px;
  display: flex;
  align-items: flex-start;
  justify-content: center;
}
.call-view > * {
  width: 100%;
  max-width: 1040px;
  margin: 0 auto;
  padding: 0 24px;
}
.call-card {
  max-width: 560px !important;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 12px;
  padding: 34px 28px 30px !important;
  border-radius: 24px;
  background:
    radial-gradient(120% 90% at 50% 0%, rgba(139, 124, 255, 0.16), transparent 55%),
    radial-gradient(100% 80% at 50% 100%, rgba(34, 211, 238, 0.08), transparent 60%),
    var(--panel-strong);
  box-shadow: var(--shadow-lg);
}
.avatar-ring {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 112px;
  height: 112px;
  border-radius: 50%;
  margin-bottom: 6px;
}
.avatar-ring::before,
.avatar-ring::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 1px solid rgba(139, 124, 255, 0.5);
  animation: callPulse 2s ease-out infinite;
}
.avatar-ring::after {
  animation-delay: 0.9s;
}
.outgoing-ring::before,
.outgoing-ring::after {
  border-color: rgba(34, 211, 238, 0.45);
}
@keyframes callPulse {
  0% {
    transform: scale(0.92);
    opacity: 0.9;
  }
  100% {
    transform: scale(1.45);
    opacity: 0;
  }
}
.call-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 86px;
  height: 86px;
  border-radius: 50%;
  background: linear-gradient(135deg, #9b8cff, #6aa8ff 55%, #22d3ee);
  color: #07101f;
  font-size: 34px;
  font-weight: 850;
  box-shadow: 0 12px 34px rgba(102, 126, 255, 0.35);
  position: relative;
  z-index: 1;
}
.call-avatar.small {
  width: 44px;
  height: 44px;
  font-size: 17px;
  box-shadow: none;
}
.call-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  font-weight: 750;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--accent-2);
}
.call-name {
  font-size: clamp(25px, 3.6vw, 34px);
  font-weight: 820;
  letter-spacing: -0.025em;
  line-height: 1.1;
  overflow-wrap: anywhere;
}
.ended-card .call-name {
  font-size: 25px;
}
.call-sub {
  max-width: 440px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}
.call-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: center;
}
.call-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 8px;
}
.call-foot-note {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--faint);
  font-size: 11px;
  line-height: 1.5;
  text-align: center;
}
.ended-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 60px;
  height: 60px;
  border-radius: 18px;
  background: var(--red-soft);
  color: var(--red);
  margin-bottom: 4px;
}
.call-active {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.call-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  padding: 13px 16px;
  border-radius: 17px;
}
.call-top-peer {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
.call-top-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.call-top-text strong {
  font-size: 15px;
  font-weight: 720;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.call-top-sub {
  font-size: 11.5px;
  color: var(--muted);
}
.call-stage {
  min-height: 320px;
  padding: 16px;
  border-radius: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.call-tiles {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px;
  align-items: start;
}
.call-stage-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  padding: 36px 18px;
}
.call-stage-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 58px;
  height: 58px;
  border-radius: 18px;
  background: rgba(139, 124, 255, 0.14);
  color: #cfc8ff;
}
.call-stage-empty h3 {
  font-size: 16px;
  font-weight: 700;
}
.call-stage-empty p {
  max-width: 460px;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.55;
}
.call-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 13px 15px;
  border-radius: 17px;
}
.call-controls-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.call-control-btn {
  background: rgba(255, 255, 255, 0.04);
  border-color: var(--border-strong);
}
.call-control-btn.is-on {
  background: rgba(139, 124, 255, 0.18);
  border-color: rgba(139, 124, 255, 0.55);
  color: #e4dfff;
}
.call-hangup-btn {
  min-width: 130px;
}
@media (max-width: 640px) {
  .call-view > * {
    padding: 0 16px;
  }
  .call-card {
    padding: 28px 18px 24px !important;
  }
  .call-tiles {
    grid-template-columns: 1fr;
  }
  .call-controls {
    justify-content: center;
  }
}
</style>
