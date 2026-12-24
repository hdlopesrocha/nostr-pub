<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  ChevronLeft,
  ChevronRight,
  Headphones,
  Mic,
  MicOff,
  MonitorUp,
  Radio,
  ShieldCheck,
  UserMinus,
  Users,
  Video,
  Volume2,
} from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import type { AudioSessionParticipant } from '../lib/audioRoomSession'
import type { AudioRole } from '../lib/audioProtocol'

const props = withDefaults(
  defineProps<{
    participants: AudioSessionParticipant[]
    displayName: (pubkey: string, fallback?: string) => string
    canModerate?: boolean
    hasActiveSpeakerGrant?: (pubkey: string) => boolean
    moderationBusy?: string
    pageSize?: number
  }>(),
  { canModerate: false, hasActiveSpeakerGrant: () => false, moderationBusy: '', pageSize: 12 },
)

const emit = defineEmits<{
  (e: 'revoke', pubkey: string): void
  (e: 'remove', pubkey: string): void
}>()

const page = ref(1)
const pageCount = computed(() => Math.max(1, Math.ceil(props.participants.length / props.pageSize)))
const activeSpeakers = computed(() => props.participants.filter((p) => p.speaking))
const directPeers = computed(() => props.participants.filter((p) => p.connection === 'direct').length)
const paged = computed(() => {
  const safePage = Math.min(page.value, pageCount.value)
  const start = (safePage - 1) * props.pageSize
  return props.participants.slice(start, start + props.pageSize)
})
const rangeStart = computed(() => (props.participants.length ? (Math.min(page.value, pageCount.value) - 1) * props.pageSize + 1 : 0))
const rangeEnd = computed(() => Math.min(props.participants.length, Math.min(page.value, pageCount.value) * props.pageSize))

watch(
  () => props.participants.length,
  () => {
    if (page.value > pageCount.value) page.value = pageCount.value
  },
)

function roleLabel(role: AudioRole): string {
  if (role === 'creator') return 'Creator'
  if (role === 'moderator') return 'Moderator'
  if (role === 'speaker') return 'Speaker'
  return 'Listener'
}

function roleIcon(role: AudioRole): unknown {
  if (role === 'creator') return ShieldCheck
  if (role === 'moderator') return Radio
  if (role === 'speaker') return Mic
  return Headphones
}

function micLabel(p: AudioSessionParticipant): string {
  if (p.speaking) return 'Active speaker'
  if (p.micEnabled && p.transmitting) return 'Mic on · transmitting'
  if (p.micEnabled) return 'Mic on · idle'
  return p.role === 'listener' ? 'Mic off · listening' : 'Mic off'
}

function connectionLabel(p: AudioSessionParticipant): string {
  if (p.connection === 'local') return 'This device'
  if (p.connection === 'direct') return 'Direct P2P link'
  return 'Relay tree'
}

function connectionTitle(p: AudioSessionParticipant): string {
  if (p.connection === 'local') return 'Your own microphone and playback'
  if (p.connection === 'direct') return 'Connected to you over a direct encrypted WebRTC data channel'
  return 'Reachable through the P2P relay tree (audio is forwarded encrypted)'
}

function levelPercent(levelDb: number): number {
  if (!Number.isFinite(levelDb)) return 0
  return Math.max(0, Math.min(100, Math.round(((levelDb + 60) / 60) * 100)))
}

function goToPage(next: number): void {
  page.value = Math.max(1, Math.min(pageCount.value, next))
}
</script>

<template>
  <div class="participant-view" data-testid="participant-view">
    <div class="pv-summary">
      <span class="pv-summary-item"><Users :size="12" /> <strong>{{ participants.length }}</strong> connected</span>
      <span class="pv-summary-item" :class="{ live: activeSpeakers.length > 0 }">
        <Volume2 :size="12" /> <strong>{{ activeSpeakers.length }}</strong> active {{ activeSpeakers.length === 1 ? 'speaker' : 'speakers' }}
      </span>
      <span class="pv-summary-item"><Radio :size="12" /> <strong>{{ directPeers }}</strong> direct {{ directPeers === 1 ? 'link' : 'links' }}</span>
      <span v-if="activeSpeakers.length" class="pv-active-names">
        {{ activeSpeakers.map((p) => displayName(p.pubkey, p.name)).join(' · ') }}
      </span>
    </div>

    <div v-if="!participants.length" class="pv-empty">
      <Users :size="20" />
      <span>Waiting for participants to join this audio conversation…</span>
    </div>

    <ul v-else class="audio-participants pv-grid" data-testid="audio-participants">
      <li
        v-for="participant in paged"
        :key="participant.pubkey"
        class="audio-participant pv-card"
        :class="[`role-${participant.role}`, { speaking: participant.speaking, self: participant.self }]"
        :data-pubkey="participant.pubkey"
        :data-role="participant.role"
        :data-speaking="participant.speaking ? 'true' : 'false'"
        :data-mic="participant.micEnabled ? (participant.transmitting ? 'transmitting' : 'on') : 'off'"
        :data-camera="participant.cameraEnabled ? 'true' : 'false'"
        :data-screen="participant.screenSharing ? 'true' : 'false'"
        :data-connection="participant.connection"
      >
        <div class="pv-card-top">
          <div class="pv-avatar-wrap" :class="{ speaking: participant.speaking }">
            <ProfileAvatar :pubkey="participant.pubkey" :name="displayName(participant.pubkey, participant.name)" size="md" />
            <span v-if="participant.speaking" class="pv-speaker-ring" aria-hidden="true"></span>
          </div>
          <div class="pv-identity">
            <strong class="pv-name" :title="displayName(participant.pubkey, participant.name)">
              {{ displayName(participant.pubkey, participant.name) }}
              <span v-if="participant.self" class="you-tag">you</span>
            </strong>
            <div class="pv-badges">
              <span
                class="badge pv-role-badge"
                :class="participant.role === 'creator' ? 'badge-amber' : participant.role === 'moderator' ? 'badge-cyan' : participant.role === 'speaker' ? 'badge-green' : ''"
              >
                <component :is="roleIcon(participant.role)" :size="10" /> {{ roleLabel(participant.role) }}
              </span>
              <span v-if="participant.cameraEnabled" class="pv-media-badge camera" title="Camera is on">
                <Video :size="10" /> Camera
              </span>
              <span v-if="participant.screenSharing" class="pv-media-badge screen" title="Sharing screen">
                <MonitorUp :size="10" /> Screen
              </span>
              <span class="pv-connection" :data-connection="participant.connection" :title="connectionTitle(participant)">
                {{ connectionLabel(participant) }}
              </span>
            </div>
          </div>
        </div>

        <div class="pv-state-row">
          <span class="pv-mic-state" :class="{ on: participant.micEnabled, speaking: participant.speaking }">
            <component :is="participant.micEnabled ? Mic : MicOff" :size="12" />
            {{ micLabel(participant) }}
          </span>
          <span v-if="participant.speaking" class="speaking-indicator pv-speaking-pill">
            <span class="pv-eq" aria-hidden="true"><i></i><i></i><i></i></span>
            Speaking
          </span>
        </div>

        <div class="pv-level" :aria-label="`${displayName(participant.pubkey, participant.name)} audio level`">
          <span class="pv-level-fill" :class="{ speaking: participant.speaking }" :style="{ width: `${levelPercent(participant.levelDb)}%` }"></span>
        </div>

        <div v-if="canModerate" class="ap-actions pv-actions">
          <button
            v-if="canModerate && participant.role === 'speaker' && hasActiveSpeakerGrant(participant.pubkey)"
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="moderationBusy === `revoke:${participant.pubkey}`"
            @click="emit('revoke', participant.pubkey)"
          >
            Revoke
          </button>
          <button
            v-if="canModerate && !participant.self && participant.role !== 'creator'"
            type="button"
            class="btn btn-ghost btn-sm danger-text"
            :disabled="moderationBusy === `remove:${participant.pubkey}`"
            :aria-label="`Remove ${displayName(participant.pubkey, participant.name)}`"
            @click="emit('remove', participant.pubkey)"
          >
            <UserMinus :size="13" />
          </button>
        </div>
      </li>
    </ul>

    <div v-if="pageCount > 1" class="pv-pager" data-testid="participant-pager">
      <span class="muted small">Showing {{ rangeStart }}–{{ rangeEnd }} of {{ participants.length }}</span>
      <div class="pv-pager-buttons">
        <button type="button" class="btn btn-ghost btn-sm" :disabled="page <= 1" aria-label="Previous participants page" @click="goToPage(page - 1)">
          <ChevronLeft :size="13" />
        </button>
        <span class="pv-page-label">Page {{ Math.min(page, pageCount) }} / {{ pageCount }}</span>
        <button type="button" class="btn btn-ghost btn-sm" :disabled="page >= pageCount" aria-label="Next participants page" @click="goToPage(page + 1)">
          <ChevronRight :size="13" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.participant-view { display: flex; flex-direction: column; gap: 9px; }
.pv-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 11.5px; color: var(--muted); }
.pv-summary-item { display: inline-flex; align-items: center; gap: 4px; }
.pv-summary-item strong { color: var(--text); }
.pv-summary-item.live { color: var(--amber); }
.pv-summary-item.live strong { color: var(--amber); }
.pv-active-names { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--amber); font-weight: 600; }
.pv-empty { display: flex; align-items: center; gap: 8px; padding: 14px; border: 1px dashed var(--border); border-radius: 12px; color: var(--faint); font-size: 12.5px; }
.pv-grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(215px, 1fr)); gap: 8px; }
.pv-card { position: relative; display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255,255,255,0.022); transition: border-color .14s ease, background .14s ease, box-shadow .14s ease; min-width: 0; }
.pv-card.self { background: rgba(255,255,255,0.035); }
.pv-card.speaking { border-color: rgba(212, 164, 95, 0.55); background: var(--amber-soft); box-shadow: 0 0 0 1px rgba(212, 164, 95, 0.14); }
.pv-card.role-creator { border-left: 3px solid rgba(224, 179, 109, 0.85); }
.pv-card.role-moderator { border-left: 3px solid rgba(127, 168, 160, 0.8); }
.pv-card.role-speaker { border-left: 3px solid rgba(143, 184, 138, 0.7); }
.pv-card.role-listener { border-left: 3px solid rgba(235, 213, 186, 0.16); }
.pv-card-top { display: flex; align-items: center; gap: 9px; min-width: 0; }
.pv-avatar-wrap { position: relative; flex: none; display: inline-flex; }
.pv-speaker-ring { position: absolute; inset: -3px; border-radius: 50%; border: 2px solid var(--amber); animation: pv-pulse 1.25s ease-in-out infinite; pointer-events: none; }
@keyframes pv-pulse { 0%, 100% { opacity: 0.45; transform: scale(0.96); } 50% { opacity: 1; transform: scale(1.03); } }
.pv-identity { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.pv-name { font-size: 12.5px; display: flex; align-items: center; gap: 5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you-tag { font-size: 9.5px; text-transform: uppercase; color: var(--amber); border: 1px solid rgba(212,164,95,0.35); border-radius: 99px; padding: 0 4px; flex: none; }
.pv-badges { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.pv-role-badge { font-size: 10px; padding: 1px 6px; }
.pv-media-badge { display: inline-flex; align-items: center; gap: 3px; font-size: 9.5px; font-weight: 700; padding: 1px 5px; border-radius: 99px; border: 1px solid var(--border); white-space: nowrap; }
.pv-media-badge.camera { color: #a9d3a1; border-color: rgba(143,184,138,0.4); background: rgba(143,184,138,0.08); }
.pv-media-badge.screen { color: #f3d59f; border-color: rgba(224,179,109,0.42); background: rgba(224,179,109,0.08); }
.pv-connection { display: inline-flex; align-items: center; gap: 3px; font-size: 10px; color: var(--faint); white-space: nowrap; }
.pv-connection[data-connection='direct'] { color: var(--accent-2); }
.pv-connection[data-connection='local'] { color: var(--green); }
.pv-state-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.pv-mic-state { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--faint); }
.pv-mic-state.on { color: var(--green); }
.pv-mic-state.speaking { color: var(--amber); font-weight: 700; }
.speaking-indicator { display: inline-flex; align-items: center; gap: 4px; color: var(--amber); font-size: 10.5px; font-weight: 700; }
.pv-speaking-pill { padding: 2px 6px; border-radius: 99px; background: rgba(212,164,95,0.14); border: 1px solid rgba(212,164,95,0.32); }
.pv-eq { display: inline-flex; align-items: flex-end; gap: 2px; height: 11px; }
.pv-eq i { display: block; width: 2px; border-radius: 1px; background: currentColor; animation: pv-bar 0.7s ease-in-out infinite alternate; }
.pv-eq i:nth-child(1) { height: 5px; animation-delay: 0s; }
.pv-eq i:nth-child(2) { height: 10px; animation-delay: 0.15s; }
.pv-eq i:nth-child(3) { height: 7px; animation-delay: 0.3s; }
@keyframes pv-bar { from { transform: scaleY(0.4); } to { transform: scaleY(1); } }
.pv-level { height: 4px; border-radius: 99px; background: rgba(255,255,255,0.07); overflow: hidden; }
.pv-level-fill { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, rgba(127,168,160,0.7), var(--amber)); transition: width .09s linear; opacity: 0.55; }
.pv-level-fill.speaking { opacity: 1; }
.pv-actions { display: flex; gap: 4px; justify-content: flex-end; flex-wrap: wrap; min-height: 0; }
.pv-actions:empty { display: none; }
.danger-text { color: var(--red); }
.pv-pager { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding-top: 2px; }
.pv-pager-buttons { display: inline-flex; align-items: center; gap: 5px; }
.pv-page-label { font-size: 11px; color: var(--muted); min-width: 58px; text-align: center; }
.muted { color: var(--faint); }
.small { font-size: 11px; }
@media (prefers-reduced-motion: reduce) {
  .pv-speaker-ring, .pv-eq i { animation: none; }
}
@media (max-width: 540px) {
  .pv-grid { grid-template-columns: 1fr; }
}
</style>
