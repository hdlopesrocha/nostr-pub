<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  CircleX,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Layers,
  LoaderCircle,
  LockKeyhole,
  LogIn,
  MessageSquare,
  Mic,
  Radio,
  Repeat,
  UserRound,
  Video,
  Waypoints,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import { app } from '../lib/app'
import { LS_KEYS, loadStoredName, store } from '../lib/nostr'
import { MODE_LABELS, type RoomGroup, type RoomMode } from '../lib/types'
import { describeError } from '../lib/ui'

const props = defineProps<{ room: RoomGroup }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const form = reactive({
  name: loadStoredName(LS_KEYS.guestName, 'Guest'),
  password: '',
  mic: true,
  cam: true,
  screen: false,
})
const showPassword = ref(false)
const submitting = ref(false)
const error = ref('')

const modeIcon: Record<RoomMode, unknown> = {
  duplex: Repeat,
  broadcast: Radio,
  relay: Waypoints,
}

const isPrivate = computed(() => props.room.isPrivate)
const noMedia = computed(() => !!props.room.caps && !props.room.caps.audio && !props.room.caps.video)
const noData = computed(() => !!props.room.caps && !props.room.caps.data)
const modeLabel = computed(() => (props.room.mode ? MODE_LABELS[props.room.mode] : 'Encrypted Pub'))
const slotLabel = computed(() => `${props.room.openSlots} open slot${props.room.openSlots === 1 ? '' : 's'}`)

const sendNote = computed(() => {
  if (isPrivate.value) return 'Media options only apply if the Pub lets guests send after unlocking.'
  if (props.room.mode === 'broadcast') return 'Send-only Pub — you will receive the Pub Host’s media, Pub Chat and shared files.'
  if (noMedia.value) return 'Data-only Pub — talk with the Pub Host and download shared files, no audio or video.'
  if (noData.value) return 'Media-only Pub — Pub Chat and file sharing are disabled.'
  return 'You can change these later. Your answer is published to Nostr and deleted once connected.'
})

const canPickMic = computed(() => isPrivate.value || !!props.room.caps?.audio)
const canPickVideo = computed(() => isPrivate.value || !!props.room.caps?.video)
const showSendOptions = computed(
  () => isPrivate.value || (props.room.mode !== 'broadcast' && (!!props.room.caps?.audio || !!props.room.caps?.video)),
)

async function submit(): Promise<void> {
  if (submitting.value) return
  error.value = ''
  if (isPrivate.value && !form.password) {
    error.value = 'Enter the Pub password to decrypt this offer.'
    return
  }
  const name = form.name.trim().slice(0, 32) || 'Guest'
  submitting.value = true
  try {
    store(LS_KEYS.guestName, name)
    await app.joinRoom(props.room.key, {
      name,
      password: isPrivate.value ? form.password : undefined,
      tracks: { mic: form.mic, cam: form.cam, screen: form.screen },
    })
    emit('close')
  } catch (err) {
    const e = err as { name?: string; message?: string }
    error.value =
      e?.name === 'WrongPasswordError'
        ? 'Wrong password — the offer could not be decrypted. Check the password and try again.'
        : describeError(err)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <BaseModal
    :title="isPrivate ? 'Enter the Private Pub' : `Enter the Pub “${room.title}”`"
    :subtitle="isPrivate ? 'This Pub is password encrypted. Enter the password to unlock it.' : 'Pull up a seat — an answer will be published to Nostr and consumed by the Pub Host. If your slot was just taken, another open slot is tried automatically.'"
    :close-disabled="submitting"
    @close="emit('close')"
  >
    <div class="offer-summary">
      <div class="summary-row">
        <span class="badge badge-violet badge-lg">
          <component :is="isPrivate ? LockKeyhole : (room.mode ? modeIcon[room.mode] : Globe)" :size="13" />
          {{ modeLabel }}
        </span>
        <span v-if="isPrivate" class="badge badge-amber badge-lg"><LockKeyhole :size="12" /> Encrypted</span>
        <span v-else class="badge badge-cyan badge-lg"><Globe :size="12" /> Public</span>
        <template v-if="!isPrivate && room.caps">
          <span v-if="room.caps.video" class="badge badge-lg"><Video :size="12" /> Video</span>
          <span v-if="room.caps.audio" class="badge badge-lg"><Mic :size="12" /> Audio</span>
          <span v-if="room.caps.data" class="badge badge-lg"><MessageSquare :size="12" /> Data</span>
        </template>
      </div>
      <div class="host-line">
        <UserRound :size="14" />
        <span>Pub Host <strong>{{ isPrivate ? 'encrypted Pub Host' : room.hostName || 'Pub Host' }}</strong></span>
        <span class="mono host-npub">{{ room.npub.slice(0, 14) }}…{{ room.npub.slice(-6) }}</span>
        <span class="badge slot-badge"><Layers :size="11" /> {{ slotLabel }}</span>
      </div>
    </div>

    <div v-if="isPrivate" class="field">
      <label class="field-label" for="join-password"><span>Pub password</span></label>
      <div class="input-wrap">
        <input
          id="join-password"
          v-model="form.password"
          class="input"
          :type="showPassword ? 'text' : 'password'"
          placeholder="Enter password"
          autocomplete="off"
          autofocus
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
      <span class="field-hint">The password decrypts the offer locally. It is never sent anywhere.</span>
    </div>

    <label class="field">
      <span class="field-label">Your display name</span>
      <input v-model="form.name" class="input" maxlength="32" placeholder="Guest" />
    </label>

    <div v-if="showSendOptions" class="send-box">
      <div class="send-title"><KeyRound :size="14" /> What do you want to send?</div>
      <div class="chips-row">
        <label v-if="canPickMic" class="check-chip">
          <input v-model="form.mic" type="checkbox" />
          <Mic :size="15" /> Microphone
        </label>
        <label v-if="canPickVideo" class="check-chip">
          <input v-model="form.cam" type="checkbox" />
          <Video :size="15" /> Camera
        </label>
        <label v-if="canPickVideo" class="check-chip">
          <input v-model="form.screen" type="checkbox" />
          <Video :size="15" /> Screen
        </label>
      </div>
      <p class="field-hint">{{ sendNote }}</p>
    </div>
    <div v-else class="banner banner-info">
      <component :is="room.mode === 'broadcast' ? Radio : MessageSquare" :size="16" />
      <span>{{ sendNote }}</span>
    </div>

    <div v-if="error" class="banner banner-error">
      <CircleX :size="16" />
      <span>{{ error }}</span>
    </div>

    <template #footer>
      <button type="button" class="btn btn-ghost" :disabled="submitting" @click="emit('close')">Cancel</button>
      <button type="button" class="btn btn-primary" :disabled="submitting" @click="submit">
        <LoaderCircle v-if="submitting" :size="16" class="spin" />
        <LogIn v-else :size="16" />
        <span>{{ submitting ? 'Unlocking & stepping in…' : 'Enter the Pub' }}</span>
      </button>
    </template>
  </BaseModal>
</template>

<style scoped>
.offer-summary {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 14px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
}
.summary-row {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.host-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  font-size: 12.5px;
  color: var(--muted);
}
.host-line strong {
  color: var(--text-soft);
  font-weight: 600;
}
.host-npub {
  font-size: 11px;
  color: var(--faint);
}
.slot-badge {
  margin-left: auto;
}
.send-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 14px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.send-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-soft);
}
.chips-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.send-box .field-hint {
  margin: 0;
}
</style>
