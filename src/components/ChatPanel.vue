<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MapPin, MessageSquare, Send } from '@lucide/vue'
import OsmMap from './OsmMap.vue'
import type { ChatMessage } from '../lib/types'
import { haversineKm, type LocationShareData } from '../lib/geo'
import { TIMINGS } from '../lib/timings'
import { randomId } from '../lib/protocol'

const props = withDefaults(
  defineProps<{
    messages: ChatMessage[]
    disabled?: boolean
    disabledReason?: string
    placeholder?: string
  }>(),
  { disabled: false, disabledReason: '', placeholder: 'Write a message…' },
)

const emit = defineEmits<{
  (e: 'send', text: string): void
  (e: 'location', location: LocationShareData): void
}>()

const draft = ref('')
const scrollEl = ref<HTMLElement | null>(null)
const inputEl = ref<HTMLTextAreaElement | null>(null)
const sharingLocation = ref(false)
const locationError = ref('')
let locationWatchId: number | null = null
let locationTimer: number | null = null
let locationSessionId = ''
let locationLastPos: { lat: number; lng: number; accuracy?: number } | null = null
let locationLastSentAt = 0

function clearLocationWatchers(): void {
  if (locationWatchId !== null) {
    try {
      navigator.geolocation.clearWatch(locationWatchId)
    } catch {
      /* ignore */
    }
    locationWatchId = null
  }
  if (locationTimer !== null) {
    window.clearInterval(locationTimer)
    locationTimer = null
  }
}

function stopSharing(sendStop = true): void {
  const sid = locationSessionId
  const last = locationLastPos
  clearLocationWatchers()
  locationSessionId = ''
  sharingLocation.value = false
  locationLastPos = null
  locationLastSentAt = 0
  if (sendStop && sid && last) {
    emit('location', {
      sessionId: sid,
      lat: last.lat,
      lng: last.lng,
      ...(last.accuracy !== undefined ? { accuracy: last.accuracy } : {}),
      active: false,
      updatedAt: Date.now(),
    })
  }
}

function geoErrorMessage(err: GeolocationPositionError): string {
  if (err.code === 1) return 'Location permission denied — allow geolocation to share your live position.'
  if (err.code === 2) return 'Your current location is unavailable.'
  if (err.code === 3) return 'Getting your location timed out.'
  return err.message || 'Could not determine your current location.'
}

function toggleLocation(): void {
  if (props.disabled) return
  locationError.value = ''
  if (locationSessionId || sharingLocation.value) {
    stopSharing(true)
    return
  }
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    locationError.value = 'Geolocation is not supported by this browser.'
    return
  }
  const sid = `loc-${randomId(8)}`
  locationSessionId = sid
  locationLastPos = null
  locationLastSentAt = 0
  let initialized = false

  const sendUpdate = (force: boolean): void => {
    if (locationSessionId !== sid || !locationLastPos) return
    const now = Date.now()
    if (!force && now - locationLastSentAt < TIMINGS.locationIntervalMs) return
    emit('location', {
      sessionId: sid,
      lat: locationLastPos.lat,
      lng: locationLastPos.lng,
      ...(locationLastPos.accuracy !== undefined ? { accuracy: locationLastPos.accuracy } : {}),
      active: true,
      updatedAt: now,
    })
    locationLastSentAt = now
  }

  try {
    locationWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (locationSessionId !== sid) return
        const lat = pos.coords.latitude
        const lng = pos.coords.longitude
        const accuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : undefined
        const previous = locationLastPos
        locationLastPos = { lat, lng, ...(accuracy !== undefined ? { accuracy } : {}) }
        if (!initialized) {
          initialized = true
          sharingLocation.value = true
          sendUpdate(true)
          locationTimer = window.setInterval(() => {
            if (locationSessionId !== sid) return
            sendUpdate(true)
          }, TIMINGS.locationIntervalMs)
          return
        }
        const movedMeters = previous ? haversineKm(previous, { lat, lng }) * 1000 : Infinity
        if (movedMeters >= 15 || Date.now() - locationLastSentAt >= TIMINGS.locationIntervalMs) sendUpdate(false)
      },
      (err) => {
        if (locationSessionId !== sid) return
        const message = geoErrorMessage(err)
        locationError.value = message
        if (!initialized) stopSharing(false)
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20_000 },
    )
  } catch (err) {
    locationError.value = err instanceof Error ? err.message : 'Could not start sharing your location.'
    stopSharing(false)
  }
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function initial(name: string): string {
  const trimmed = name.trim()
  return trimmed ? trimmed[0].toUpperCase() : '?'
}

const avatarPalette = [
  'linear-gradient(135deg,#8b7cff,#5b8cff)',
  'linear-gradient(135deg,#22d3ee,#3b82f6)',
  'linear-gradient(135deg,#34d399,#0ea5e9)',
  'linear-gradient(135deg,#fbbf24,#f97316)',
  'linear-gradient(135deg,#fb7185,#a855f7)',
  'linear-gradient(135deg,#a78bfa,#ec4899)',
]

function avatarBg(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  return avatarPalette[hash % avatarPalette.length]
}

async function scrollToBottom(): Promise<void> {
  await nextTick()
  const el = scrollEl.value
  if (el) el.scrollTop = el.scrollHeight
}

function autoGrow(): void {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(110, el.scrollHeight)}px`
}

function submit(): void {
  if (props.disabled) return
  const text = draft.value.trim()
  if (!text) return
  emit('send', text)
  draft.value = ''
  void nextTick(autoGrow)
}

watch(
  () => props.messages.length,
  () => {
    void scrollToBottom()
  },
)

onMounted(() => {
  void scrollToBottom()
})

onBeforeUnmount(() => {
  clearLocationWatchers()
  locationSessionId = ''
  sharingLocation.value = false
})
</script>

<template>
  <section class="chat panel">
    <header class="chat-head">
      <span class="chat-title"><MessageSquare :size="16" /> Chat</span>
      <div class="chat-head-actions">
        <button
          type="button"
          class="chat-loc-btn"
          :class="{ active: sharingLocation }"
          :disabled="disabled"
          data-testid="room-share-location-btn"
          :title="sharingLocation ? 'Stop sharing your live location' : 'Share your current location in real time in room chat'"
          @click="toggleLocation"
        >
          <MapPin :size="13" />
          {{ sharingLocation ? 'Stop location' : 'Share location' }}
        </button>
        <span class="chat-count">{{ messages.filter((m) => !m.system).length }}</span>
      </div>
    </header>
    <div v-if="locationError" class="chat-location-error">{{ locationError }}</div>

    <div ref="scrollEl" class="chat-messages">
      <div v-if="!messages.length" class="chat-empty">
        <MessageSquare :size="20" />
        <span>No messages yet. Say hello!</span>
      </div>
      <template v-for="m in messages" :key="m.id">
        <div v-if="m.system" class="chat-system">
          <span>{{ m.text }}</span>
        </div>
        <div v-else class="chat-row" :class="{ self: m.self }">
          <span v-if="!m.self" class="chat-avatar" :style="{ background: avatarBg(m.from) }">{{ initial(m.from) }}</span>
          <div class="chat-bubble-wrap">
            <div class="chat-meta">
              <span class="chat-from">{{ m.self ? 'You' : m.from }}</span>
              <span class="chat-time">{{ formatTime(m.ts) }}</span>
            </div>
            <div
              v-if="m.location"
              class="chat-location-card"
              :class="{ ended: !m.location.active, self: m.self }"
              data-testid="room-location-card"
              :data-session-id="m.location.sessionId"
              :data-active="String(m.location.active)"
              :data-lat="m.location.lat"
              :data-lng="m.location.lng"
              :data-from="m.from"
            >
              <div class="chat-loc-head">
                <MapPin :size="14" />
                <strong>{{ m.self ? 'You' : m.from }} · {{ m.location.active ? 'Live location' : 'Location ended' }}</strong>
                <span v-if="m.location.active" class="chat-loc-live"><span></span> Live</span>
                <span v-else class="chat-loc-ended">Ended</span>
              </div>
              <OsmMap
                :points="[
                  {
                    lat: m.location.lat,
                    lng: m.location.lng,
                    label: m.location.label || (m.self ? 'Your live location' : m.from),
                    kind: m.self ? 'user' : 'primary',
                  },
                ]"
                :fit="true"
                height="160px"
                :aria-label="`OpenStreetMap live location shared by ${m.self ? 'you' : m.from}`"
              />
              <div class="chat-loc-meta mono">
                {{ m.location.lat.toFixed(5) }}, {{ m.location.lng.toFixed(5) }}
                <template v-if="m.location.accuracy !== undefined"> · ±{{ Math.round(m.location.accuracy) }} m</template>
                <template v-if="m.location.label"> · {{ m.location.label }}</template>
              </div>
            </div>
            <div v-else class="chat-bubble">{{ m.text }}</div>
          </div>
        </div>
      </template>
    </div>

    <form class="chat-form" @submit.prevent="submit">
      <textarea
        ref="inputEl"
        v-model="draft"
        class="chat-input"
        rows="1"
        maxlength="4000"
        :placeholder="disabled ? disabledReason || 'Chat is unavailable' : placeholder"
        :disabled="disabled"
        @input="autoGrow"
        @keydown.enter.exact.prevent="submit"
      ></textarea>
      <button
        type="submit"
        class="btn btn-primary btn-icon chat-send"
        :disabled="disabled || !draft.trim()"
        aria-label="Send message"
      >
        <Send :size="17" />
      </button>
    </form>
    <p v-if="disabled && disabledReason" class="chat-note">{{ disabledReason }}</p>
  </section>
</template>

<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  min-height: 280px;
  flex: 1;
  overflow: hidden;
}
.chat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border);
  flex: none;
}
.chat-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: 0.01em;
}
.chat-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.chat-loc-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--text-soft);
  font-size: 11px;
  font-weight: 650;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.chat-loc-btn:hover:not(:disabled) {
  color: var(--text);
  border-color: rgba(34, 211, 238, 0.38);
  background: rgba(34, 211, 238, 0.08);
}
.chat-loc-btn.active {
  color: #fecdd3;
  border-color: rgba(251, 113, 133, 0.45);
  background: rgba(251, 113, 133, 0.12);
}
.chat-loc-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.chat-location-error {
  padding: 7px 14px;
  font-size: 11.5px;
  color: var(--red);
  border-bottom: 1px solid var(--border);
}
.chat-location-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  width: 310px;
  max-width: 100%;
  padding: 9px;
  border-radius: 13px;
  border: 1px solid rgba(34, 211, 238, 0.3);
  background: rgba(12, 20, 36, 0.86);
}
.chat-location-card.ended {
  border-color: var(--border);
  opacity: 0.92;
}
.chat-location-card.self {
  border-color: rgba(139, 124, 255, 0.36);
}
.chat-loc-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 11.5px;
}
.chat-loc-head svg {
  color: var(--accent-2);
}
.chat-loc-head strong {
  font-size: 11.5px;
  font-weight: 700;
}
.chat-loc-live {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  padding: 2px 7px;
  border-radius: 99px;
  background: rgba(52, 211, 153, 0.14);
  color: #a7f3d0;
  font-size: 10px;
  font-weight: 700;
}
.chat-loc-live span {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--green);
  display: inline-block;
}
.chat-loc-ended {
  margin-left: auto;
  font-size: 10px;
  color: var(--muted);
  font-weight: 600;
}
.chat-loc-meta {
  font-size: 10.5px;
  color: var(--muted);
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.chat-count {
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
.chat-messages {
  flex: 1;
  min-height: 160px;
  overflow-y: auto;
  padding: 14px 14px 8px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  scroll-behavior: smooth;
}
.chat-empty {
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px 10px;
  color: var(--faint);
  font-size: 12.5px;
  text-align: center;
}
.chat-system {
  display: flex;
  justify-content: center;
  text-align: center;
}
.chat-system span {
  max-width: 92%;
  padding: 4px 10px;
  border-radius: 99px;
  background: rgba(148, 163, 184, 0.08);
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.45;
}
.chat-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  max-width: 92%;
}
.chat-row.self {
  align-self: flex-end;
  flex-direction: row-reverse;
}
.chat-avatar {
  flex: none;
  width: 26px;
  height: 26px;
  margin-top: 16px;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11.5px;
  font-weight: 700;
  color: #06111f;
}
.chat-bubble-wrap {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.chat-row.self .chat-bubble-wrap {
  align-items: flex-end;
}
.chat-meta {
  display: flex;
  align-items: baseline;
  gap: 7px;
  padding: 0 3px;
  font-size: 11px;
}
.chat-from {
  font-weight: 700;
  color: var(--text-soft);
}
.chat-time {
  color: var(--faint);
}
.chat-bubble {
  padding: 8px 11px;
  border-radius: 13px;
  border-top-left-radius: 4px;
  background: rgba(148, 163, 184, 0.11);
  border: 1px solid rgba(148, 163, 184, 0.1);
  color: var(--text);
  font-size: 13.5px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
}
.chat-row.self .chat-bubble {
  border-top-left-radius: 13px;
  border-top-right-radius: 4px;
  background: linear-gradient(135deg, rgba(139, 124, 255, 0.28), rgba(34, 211, 238, 0.18));
  border-color: rgba(139, 124, 255, 0.3);
  color: #f2f0ff;
  text-align: left;
}
.chat-form {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--border);
  flex: none;
}
.chat-input {
  flex: 1;
  min-height: 40px;
  max-height: 110px;
  resize: none;
  padding: 9px 12px;
  border-radius: 12px;
  border: 1px solid var(--border-strong);
  background: rgba(6, 10, 19, 0.65);
  color: var(--text);
  font-size: 13.5px;
  line-height: 1.45;
  outline: none;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}
.chat-input:focus {
  border-color: rgba(139, 124, 255, 0.7);
  box-shadow: 0 0 0 3px rgba(139, 124, 255, 0.16);
}
.chat-input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.chat-input::placeholder {
  color: var(--faint);
}
.chat-send {
  flex: none;
  border-radius: 12px;
}
.chat-note {
  padding: 0 14px 11px;
  font-size: 11.5px;
  color: var(--muted);
  line-height: 1.4;
  flex: none;
}
</style>
