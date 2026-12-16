<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  CircleX,
  Eye,
  EyeOff,
  LoaderCircle,
  LockKeyhole,
  MessageSquare,
  Mic,
  Plus,
  Radio,
  Repeat,
  Server,
  Video,
  Waypoints,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { app } from '../lib/app'
import { LS_KEYS, loadStoredName, store } from '../lib/nostr'
import { TIMINGS } from '../lib/timings'
import type { RoomMode } from '../lib/types'
import { describeError } from '../lib/ui'

const emit = defineEmits<{ (e: 'close'): void }>()

const form = reactive({
  title: '',
  hostName: loadStoredName(LS_KEYS.hostName, 'Host'),
  mode: 'duplex' as RoomMode,
  video: true,
  audio: true,
  data: true,
  isPrivate: false,
  password: '',
  poolSize: 3,
})

const submitting = ref(false)
const showPassword = ref(false)
const error = ref('')

const modeOptions = [
  {
    value: 'duplex' as RoomMode,
    title: 'Send & receive',
    tag: 'Duplex',
    description: 'Host and guests share both ways. The host redistributes guest streams so everyone sees and hears everyone.',
    icon: Repeat,
  },
  {
    value: 'broadcast' as RoomMode,
    title: 'Send only',
    tag: 'Broadcast',
    description: 'Only the host sends media and chat; guests receive. Classic one-to-many broadcast.',
    icon: Radio,
  },
  {
    value: 'relay' as RoomMode,
    title: 'Receive & redistribute',
    tag: 'Relay',
    description: 'The host receives streams from guests and forwards them to every other guest. It can still share its own media.',
    icon: Waypoints,
  },
]

const relayCount = computed(() => app.nostr.relays.value.length)
const hashtag = computed(() => app.nostr.hashtag.value)
const renewEvery = computed(() => {
  const ms = TIMINGS.renewMs
  return ms >= 60000 ? `${(ms / 60000).toFixed(0)} min` : `${Math.round(ms / 1000)} s`
})
const ttlLabel = computed(() => {
  const sec = TIMINGS.offerTtlSec
  return sec >= 60 ? `${Math.round(sec / 60)} min` : `${sec} s`
})

async function submit(): Promise<void> {
  if (submitting.value) return
  error.value = ''
  if (!form.video && !form.audio && !form.data) {
    error.value = 'Enable at least one capability — video, audio or data (chat + files).'
    return
  }
  if (form.isPrivate && form.password.length < 4) {
    error.value = 'Choose a password with at least 4 characters for a private room.'
    return
  }
  const hostName = form.hostName.trim().slice(0, 32) || 'Host'
  submitting.value = true
  try {
    store(LS_KEYS.hostName, hostName)
    await app.createRoom({
      title: form.title.trim().slice(0, 80) || 'Untitled room',
      mode: form.mode,
      caps: { audio: form.audio, video: form.video, data: form.data },
      isPrivate: form.isPrivate,
      password: form.isPrivate ? form.password : undefined,
      poolSize: form.poolSize,
      hostName,
    })
    emit('close')
  } catch (err) {
    error.value = describeError(err)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseModal
    title="Create a room"
    subtitle="Your browser becomes the server: it publishes single-use P2P WebRTC slots to Nostr and keeps them alive for guests."
    size="lg"
    :close-disabled="submitting"
    @close="emit('close')"
  >
    <div class="form-grid two">
      <label class="field">
        <span class="field-label">Room title</span>
        <input v-model="form.title" class="input" maxlength="80" placeholder="Friday demo" autofocus />
      </label>
      <label class="field">
        <span class="field-label">Your display name</span>
        <input v-model="form.hostName" class="input" maxlength="32" placeholder="Host" />
      </label>
    </div>

    <div class="field">
      <span class="field-label">Room mode</span>
      <div class="mode-grid">
        <button
          v-for="m in modeOptions"
          :key="m.value"
          type="button"
          class="mode-card"
          :class="{ active: form.mode === m.value }"
          @click="form.mode = m.value"
        >
          <span class="mode-top">
            <span class="mode-icon"><component :is="m.icon" :size="17" /></span>
            <span class="mode-name">{{ m.title }}</span>
          </span>
          <span class="mode-tag">{{ m.tag }}</span>
          <span class="mode-desc">{{ m.description }}</span>
        </button>
      </div>
    </div>

    <div class="form-grid two">
      <div class="field">
        <span class="field-label">Media capabilities</span>
        <div class="chips-row">
          <label class="check-chip">
            <input v-model="form.video" type="checkbox" />
            <Video :size="15" /> Video
          </label>
          <label class="check-chip">
            <input v-model="form.audio" type="checkbox" />
            <Mic :size="15" /> Audio
          </label>
          <label class="check-chip" title="Data channel: chat + file sharing">
            <input v-model="form.data" type="checkbox" />
            <MessageSquare :size="15" /> Data (chat + files)
          </label>
        </div>
        <span class="field-hint">Combine video, audio and data (chat + files) freely. At least one capability is required.</span>
      </div>
      <div class="field">
        <span class="field-label">Open offer slots</span>
        <div class="slots-row" role="group" aria-label="Number of open offer slots">
          <button
            v-for="n in 6"
            :key="n"
            type="button"
            class="slot-btn"
            :class="{ active: form.poolSize === n }"
            @click="form.poolSize = n"
          >
            {{ n }}
          </button>
        </div>
        <span class="field-hint">Single-use P2P slots kept open in parallel. A consumed slot is re-issued immediately.</span>
      </div>
    </div>

    <div class="private-box" :class="{ on: form.isPrivate }">
      <label class="switch">
        <input v-model="form.isPrivate" type="checkbox" />
        <span class="switch-track"></span>
        <span class="switch-label"><LockKeyhole :size="15" /> Private room (password encrypted)</span>
      </label>
      <div v-if="form.isPrivate" class="field">
        <div class="input-wrap">
          <input
            v-model="form.password"
            class="input"
            :type="showPassword ? 'text' : 'password'"
            placeholder="Room password"
            autocomplete="new-password"
            @keydown.enter="submit"
          />
          <button
            type="button"
            class="input-addon"
            :aria-label="showPassword ? 'Hide password' : 'Show password'"
            @click="showPassword = !showPassword"
          >
            <component :is="showPassword ? EyeOff : Eye" :size="16" />
          </button>
        </div>
        <span class="field-hint">
          P2P offers, answers and signals are encrypted with AES-256-GCM using a key derived from this password
          (PBKDF2-SHA-256). The password is never published and the offer hides its title and capabilities.
        </span>
      </div>
      <p v-else class="field-hint">
        Public offers expose their title, mode and capabilities in the event payload so anyone watching the feed can
        browse them.
      </p>
    </div>

    <div v-if="error" class="banner banner-error">
      <CircleX :size="16" />
      <span>{{ error }}</span>
    </div>

    <div class="publish-note">
      <Server :size="15" />
      <span>
        Publishes <strong>{{ form.poolSize }}</strong> offer{{ form.poolSize === 1 ? '' : 's' }} to
        <strong>{{ relayCount }}</strong> relay{{ relayCount === 1 ? '' : 's' }} tagged
        <code>#{{ hashtag }}</code>, renewed every {{ renewEvery }}, expires after {{ ttlLabel }} without renewal and is
        deleted when consumed or when you close the room.
      </span>
    </div>

    <template #footer>
      <button type="button" class="btn btn-ghost" :disabled="submitting" @click="emit('close')">Cancel</button>
      <button type="button" class="btn btn-primary" :disabled="submitting" @click="submit">
        <LoaderCircle v-if="submitting" :size="16" class="spin" />
        <Plus v-else :size="16" />
        <span>{{ submitting ? 'Publishing P2P slots…' : 'Create & publish' }}</span>
      </button>
    </template>
  </BaseModal>
</template>

<style scoped>
.form-grid.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.mode-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.mode-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  padding: 12px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  text-align: left;
  color: var(--text-soft);
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    box-shadow 0.15s ease;
}
.mode-card:hover {
  border-color: var(--border-strong);
  background: rgba(255, 255, 255, 0.05);
}
.mode-card.active {
  border-color: rgba(139, 124, 255, 0.65);
  background: rgba(139, 124, 255, 0.12);
  box-shadow: inset 0 0 0 1px rgba(139, 124, 255, 0.2);
  color: var(--text);
}
.mode-top {
  display: flex;
  align-items: center;
  gap: 8px;
}
.mode-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: rgba(139, 124, 255, 0.16);
  color: #d6d0ff;
  flex: none;
}
.mode-name {
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.25;
}
.mode-tag {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  color: var(--accent-2);
}
.mode-desc {
  font-size: 12px;
  line-height: 1.45;
  color: var(--muted);
}
.mode-card.active .mode-desc {
  color: var(--text-soft);
}
.chips-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.slots-row {
  display: flex;
  gap: 6px;
}
.slot-btn {
  width: 38px;
  height: 38px;
  border-radius: 11px;
  border: 1px solid var(--border-strong);
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-soft);
  font-weight: 700;
  font-size: 13.5px;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    color 0.15s ease;
}
.slot-btn:hover {
  background: rgba(255, 255, 255, 0.07);
}
.slot-btn.active {
  border-color: rgba(139, 124, 255, 0.7);
  background: rgba(139, 124, 255, 0.2);
  color: #ebe7ff;
}
.private-box {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
  transition:
    border-color 0.15s ease,
    background 0.15s ease;
}
.private-box.on {
  border-color: rgba(139, 124, 255, 0.36);
  background: rgba(139, 124, 255, 0.07);
}
.switch-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
}
.private-box .field-hint {
  margin: 0;
}
.publish-note {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--muted);
}
.publish-note svg {
  flex: none;
  margin-top: 2px;
  color: var(--accent-2);
}
.publish-note strong {
  color: var(--text-soft);
}
.publish-note code {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: #cfc8ff;
}
@media (max-width: 620px) {
  .form-grid.two,
  .mode-grid {
    grid-template-columns: 1fr;
  }
}
</style>
