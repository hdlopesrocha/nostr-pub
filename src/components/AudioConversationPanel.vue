<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Camera,
  CameraOff,
  Check,
  CircleX,
  Clock,
  Download,
  Headphones,
  Info,
  LoaderCircle,
  LockKeyhole,
  Mic,
  MicOff,
  MonitorUp,
  Play,
  Radio,
  Send,
  Share2,
  ShieldCheck,
  Square,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Video,
  Volume2,
  X,
} from '@lucide/vue'
import ProfileAvatar from './ProfileAvatar.vue'
import ParticipantView from './ParticipantView.vue'
import ConversationVideoStage from './ConversationVideoStage.vue'
import { audioService } from '../lib/audioService'
import type { AudioRoomSession } from '../lib/audioRoomSession'
import {
  RECORDING_POLICIES,
  RECORDING_POLICY_LABELS,
  SPEAKING_POLICIES,
  SPEAKING_POLICY_LABELS,
  policyRequiresPassword,
  type AudioRole,
  type RecordingPolicy,
  type SpeakingPolicy,
} from '../lib/audioProtocol'
import {
  ConversationRecorder,
  formatRecordingDuration,
  pickSupportedMp4MimeType,
  type RecordingComposition,
  type RecordingResult,
} from '../lib/recording'
import { formatBytes, triggerBrowserDownload } from '../lib/files'
import { APP_VERSION } from '../lib/version'
import { donationService } from '../lib/donationService'
import { profileService } from '../lib/profileService'
import type { SocialPostRecord } from '../lib/socialProtocol'
import { nostr, LS_KEYS, loadStoredName } from '../lib/nostr'
import { normalizePubkeyInput } from '../lib/messengerProtocol'
import { shortNpub } from '../lib/protocol'
import { describeError, toast } from '../lib/ui'

const props = defineProps<{ post: SocialPostRecord }>()

const me = computed(() => nostr.pubkey.value)
const isPostAuthor = computed(() => props.post.payload.authorPubkey.toLowerCase() === me.value.toLowerCase())
const rooms = computed(() => audioService.roomsForPost(props.post.eventId, { includeEnded: true }))
const room = computed(() => rooms.value.find((entry) => entry.live) ?? null)
const activeSession = audioService.activeSession
const session = computed(() => {
  const active = activeSession.value
  if (!active || !room.value) return null
  return active.state.conversationId === room.value.conversationId ? active : null
})
const sessionState = computed(() => session.value?.state ?? null)

const startTitle = ref('')
const startPolicy = ref<SpeakingPolicy>('moderator')
const startPassword = ref('')
const startRecordingPolicy = ref<RecordingPolicy>('host-and-moderators')
const startBusy = ref(false)

const joinName = ref(loadStoredName(LS_KEYS.guestName, 'Listener') || 'Listener')
const joinBusy = ref(false)
const roomError = ref('')

const requestPassword = ref('')
const requestBusy = ref(false)
const requestMessage = ref('')

const policyDraft = ref<SpeakingPolicy>('moderator')
const recordingPolicyDraft = ref<RecordingPolicy>('host-and-moderators')
const newPassword = ref('')
const policyBusy = ref(false)
const policyError = ref('')

// Conversation recording (local mix of all local + decrypted remote PCM into a real MP4)
const recorder = shallowRef<ConversationRecorder | null>(null)
const recordingTapUnsub = shallowRef<(() => void) | null>(null)
const sessionNotifyUnsub = shallowRef<(() => void) | null>(null)
const previewRecordingId = ref<string | null>(null)
const recordingSupported = computed(() => !!pickSupportedMp4MimeType())

const moderatorInput = ref('')
const moderationBusy = ref('')
const cameraBusy = ref(false)
const screenBusy = ref(false)

let pttActive = false

const canModerate = computed(() => {
  const state = sessionState.value
  return !!state && (state.myRole === 'creator' || state.myRole === 'moderator')
})
const needsPassword = computed(() => policyRequiresPassword(room.value?.policy ?? 'open'))
const canRequestSpeak = computed(() => {
  const state = sessionState.value
  if (!state || state.canSpeak) return false
  if (state.request?.status === 'pending') return false
  const status = state.request?.status
  return status !== 'approved'
})
const pendingRequestForMe = computed(() => {
  const req = sessionState.value?.request
  return req?.status === 'pending' ? req : null
})
const speakers = computed(() => sessionState.value?.participants.filter((p) => p.role !== 'listener') ?? [])
const listeners = computed(() => sessionState.value?.participants.filter((p) => p.role === 'listener') ?? [])
const activeGrantParticipants = computed(() =>
  session.value
    ? (sessionState.value?.participants ?? []).filter((p) => p.role === 'speaker' && session.value?.hasActiveSpeakerGrant(p.pubkey))
    : [],
)
const donationSummary = computed(() => donationService.summaryFor(props.post.eventId))

const micStatusText = computed(() => {
  const state = sessionState.value
  if (!state) return ''
  if (!state.canSpeak) return 'Speaking permission unavailable — request to speak first.'
  if (state.micPermission === 'denied') return 'Microphone permission denied — allow access in browser/app settings and try again.'
  if (state.micPermission === 'unavailable' && state.micError) return state.micError
  if (!state.micEnabled) return 'Microphone disabled — no audio is captured or transmitted.'
  if (state.transmitting) return 'Transmitting audio over the encrypted P2P audio tree.'
  if (state.voiceActivityDetected) return 'Voice activity detected locally — waiting for transmission threshold.'
  return 'Microphone locally active — not transmitting until push-to-talk or voice detection.'
})
const micStatusTone = computed(() => {
  const state = sessionState.value
  if (!state) return 'off'
  if (state.micPermission === 'denied' || (state.micPermission === 'unavailable' && !state.canSpeak)) return 'error'
  if (state.transmitting) return 'live'
  if (state.voiceActivityDetected) return 'voice'
  if (state.micEnabled) return 'ready'
  return 'off'
})

const recorderState = computed(() => recorder.value?.state ?? null)
const activeRecording = computed(() => sessionState.value?.recording ?? null)
const activeRecordingIsMine = computed(
  () => !!activeRecording.value && activeRecording.value.recorderPubkey === me.value.toLowerCase(),
)
const recorderBusy = computed(() => {
  const status = recorderState.value?.status
  return status === 'requesting_permissions' || status === 'recording' || status === 'stopping' || status === 'processing'
})
const canRecord = computed(() => {
  const state = sessionState.value
  const roomMeta = room.value
  if (!state || !roomMeta) return false
  if (roomMeta.recordingPolicy === 'disabled') return false
  if (state.myRole === 'creator') return true
  return roomMeta.recordingPolicy === 'host-and-moderators' && state.myRole === 'moderator'
})
const recordingIndicatorText = computed(() => {
  const rec = recorderState.value
  if (rec && recorderBusy.value) {
    if (rec.status === 'requesting_permissions') return 'Starting recording…'
    if (rec.status === 'stopping' || rec.status === 'processing') return 'Finalizing MP4…'
    return `REC ${formatRecordingDuration(rec.durationMs)}`
  }
  const active = activeRecording.value
  if (active) {
    const name = displayName(active.recorderPubkey)
    return activeRecordingIsMine.value ? `REC ${formatRecordingDuration(Date.now() - active.startedAt)}` : `REC · ${name} is recording`
  }
  return ''
})
const shownRecording = computed<RecordingResult | null>(() => {
  const state = recorderState.value
  if (!state) return null
  if (state.result && !previewRecordingId.value) return state.result
  const id = previewRecordingId.value ?? state.result?.id ?? null
  return id ? state.history.find((item) => item.id === id) ?? state.result ?? null : null
})
const recordingPolicyHint = computed(() => {
  const policy = room.value?.recordingPolicy ?? 'host-and-moderators'
  if (policy === 'disabled') return 'Recording is disabled for this audio conversation by the room settings.'
  if (policy === 'host-only') return 'Only the conversation creator can record under this room policy.'
  if (!canRecord.value) return 'Only the creator and moderators can record under this room policy.'
  return ''
})

watch(
  () => room.value?.policy,
  (policy) => {
    if (policy) policyDraft.value = policy
  },
  { immediate: true },
)
watch(
  () => room.value?.recordingPolicy,
  (policy) => {
    if (policy) recordingPolicyDraft.value = policy
  },
  { immediate: true },
)

watch(
  () => {
    const ids = [props.post.payload.authorPubkey, room.value?.hostPubkey ?? '']
    for (const p of sessionState.value?.participants ?? []) ids.push(p.pubkey)
    for (const p of sessionState.value?.pendingRequests ?? []) ids.push(p.requesterPubkey)
    return ids.filter(Boolean)
  },
  (ids) => profileService.ensureProfiles(ids),
  { immediate: true },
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

function displayName(pubkey: string, fallback = ''): string {
  return profileService.displayName(pubkey, fallback || shortNpub(pubkey, 12, 4))
}

function formatWhen(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

async function startConversation(): Promise<void> {
  if (startBusy.value) return
  roomError.value = ''
  if (policyRequiresPassword(startPolicy.value) && startPassword.value.trim().length < 8) {
    roomError.value = 'Speaking password must be at least 8 characters'
    return
  }
  startBusy.value = true
  try {
    const hostName = loadStoredName(LS_KEYS.hostName, 'Pub Host') || 'Pub Host'
    const metadata = await audioService.createRoom({
      postEventId: props.post.eventId,
      title: startTitle.value.trim() || undefined,
      hostName,
      policy: startPolicy.value,
      recordingPolicy: startRecordingPolicy.value,
      ...(policyRequiresPassword(startPolicy.value) ? { password: startPassword.value } : {}),
    })
    startPassword.value = ''
    await audioService.join(metadata.conversationId, { name: hostName })
    toast('Audio conversation started — microphone stays off until you enable it', 'success')
  } catch (err) {
    roomError.value = describeError(err)
    toast(roomError.value, 'error')
  } finally {
    startBusy.value = false
  }
}

async function joinAsListener(): Promise<void> {
  if (!room.value || joinBusy.value) return
  roomError.value = ''
  joinBusy.value = true
  try {
    const cleanName = joinName.value.trim() || 'Listener'
    await audioService.join(room.value.conversationId, { name: cleanName })
    toast(`You joined “${room.value.title}” as a listener — microphone is off`, 'success')
  } catch (err) {
    roomError.value = describeError(err)
    toast(roomError.value, 'error')
  } finally {
    joinBusy.value = false
  }
}

async function stopRecordingIfActive(): Promise<void> {
  const rec = recorder.value
  if (!rec) return
  if (rec.state.status === 'recording') {
    await stopRecording().catch(() => undefined)
  } else if (rec.active) {
    rec.abort()
  }
}

async function leaveConversation(): Promise<void> {
  releasePushToTalk()
  await stopRecordingIfActive()
  await audioService.leave()
}

async function endConversation(): Promise<void> {
  if (!room.value) return
  roomError.value = ''
  try {
    await stopRecordingIfActive()
    await audioService.endRoom(room.value.conversationId)
    toast('Audio conversation ended', 'info')
  } catch (err) {
    roomError.value = describeError(err)
    toast(roomError.value, 'error')
  }
}

async function requestToSpeak(): Promise<void> {
  if (!session.value || requestBusy.value) return
  requestBusy.value = true
  requestMessage.value = ''
  try {
    await session.value.requestToSpeak(needsPassword.value ? requestPassword.value : undefined)
    requestPassword.value = ''
    requestMessage.value = needsPassword.value
      ? 'Request sent with a password proof — waiting for approval.'
      : 'Request sent — waiting for moderator approval.'
  } catch (err) {
    requestMessage.value = describeError(err)
  } finally {
    requestBusy.value = false
  }
}

async function cancelRequest(): Promise<void> {
  if (!session.value) return
  try {
    await session.value.cancelSpeakRequest()
    requestMessage.value = 'Speaking request cancelled.'
  } catch (err) {
    requestMessage.value = describeError(err)
  }
}

async function approve(requestId: string): Promise<void> {
  if (!session.value) return
  moderationBusy.value = requestId
  roomError.value = ''
  try {
    await session.value.approveSpeak(requestId)
  } catch (err) {
    roomError.value = describeError(err)
    toast(roomError.value, 'error')
  } finally {
    moderationBusy.value = ''
  }
}

async function reject(requestId: string): Promise<void> {
  if (!session.value) return
  moderationBusy.value = requestId
  roomError.value = ''
  try {
    await session.value.rejectSpeak(requestId)
  } catch (err) {
    roomError.value = describeError(err)
  } finally {
    moderationBusy.value = ''
  }
}

async function revoke(pubkey: string): Promise<void> {
  if (!session.value) return
  moderationBusy.value = `revoke:${pubkey}`
  roomError.value = ''
  try {
    await session.value.revokeSpeaker(pubkey)
  } catch (err) {
    roomError.value = describeError(err)
  } finally {
    moderationBusy.value = ''
  }
}

async function removeParticipant(pubkey: string): Promise<void> {
  if (!session.value) return
  moderationBusy.value = `remove:${pubkey}`
  roomError.value = ''
  try {
    await session.value.removeParticipant(pubkey)
  } catch (err) {
    roomError.value = describeError(err)
  } finally {
    moderationBusy.value = ''
  }
}

async function updatePolicy(): Promise<void> {
  if (!room.value || policyBusy.value) return
  policyBusy.value = true
  policyError.value = ''
  try {
    if (policyRequiresPassword(policyDraft.value) && newPassword.value.trim().length < 8) {
      throw new Error('Enter a new speaking password of at least 8 characters')
    }
    await audioService.updateRoom(room.value.conversationId, {
      policy: policyDraft.value,
      recordingPolicy: recordingPolicyDraft.value,
      ...(policyRequiresPassword(policyDraft.value) ? { password: newPassword.value } : {}),
    })
    newPassword.value = ''
    toast('Audio room policy updated', 'success')
  } catch (err) {
    policyError.value = describeError(err)
    toast(policyError.value, 'error')
  } finally {
    policyBusy.value = false
  }
}

async function addModerator(): Promise<void> {
  if (!session.value || moderationBusy.value) return
  moderationBusy.value = 'add-mod'
  roomError.value = ''
  try {
    const pk = normalizePubkeyInput(moderatorInput.value)
    if (!pk) throw new Error('Enter a valid npub1… or hex public key')
    await session.value.addModerator(pk)
    moderatorInput.value = ''
  } catch (err) {
    roomError.value = describeError(err)
  } finally {
    moderationBusy.value = ''
  }
}

async function removeModerator(pubkey: string): Promise<void> {
  if (!session.value) return
  moderationBusy.value = `mod:${pubkey}`
  roomError.value = ''
  try {
    await session.value.removeModerator(pubkey)
  } catch (err) {
    roomError.value = describeError(err)
  } finally {
    moderationBusy.value = ''
  }
}

async function toggleMicrophone(): Promise<void> {
  if (!session.value) return
  roomError.value = ''
  try {
    if (session.value.state.micEnabled) session.value.disableMicrophone()
    else await session.value.enableMicrophone()
  } catch (err) {
    roomError.value = describeError(err)
  }
}

async function enableVad(): Promise<void> {
  if (!session.value) return
  roomError.value = ''
  try {
    await session.value.enableVoiceDetection()
  } catch (err) {
    roomError.value = describeError(err)
  }
}

function disableVad(): void {
  session.value?.disableVoiceDetection()
}

function releasePushToTalk(): void {
  if (!pttActive) return
  pttActive = false
  session.value?.stopPushToTalk()
}

async function onPttDown(ev: PointerEvent): Promise<void> {
  if (ev.button !== undefined && ev.button !== 0) return
  ev.preventDefault()
  const target = ev.currentTarget as HTMLElement | null
  try {
    target?.setPointerCapture?.(ev.pointerId)
  } catch {
    /* ignore */
  }
  pttActive = true
  roomError.value = ''
  try {
    await session.value?.startPushToTalk()
    if (!pttActive) session.value?.stopPushToTalk()
  } catch (err) {
    pttActive = false
    roomError.value = describeError(err)
  }
}

function onPttUp(ev?: PointerEvent): void {
  const target = ev?.currentTarget as HTMLElement | null
  try {
    if (target && ev && target.hasPointerCapture?.(ev.pointerId)) target.releasePointerCapture(ev.pointerId)
  } catch {
    /* ignore */
  }
  releasePushToTalk()
}

async function toggleCamera(): Promise<void> {
  if (!session.value || cameraBusy.value) return
  cameraBusy.value = true
  try {
    if (session.value.state.cameraEnabled) session.value.disableCamera()
    else await session.value.enableCamera()
  } catch (err) {
    toast(describeError(err), 'error')
  } finally {
    cameraBusy.value = false
  }
}

async function toggleScreenShare(): Promise<void> {
  if (!session.value || screenBusy.value) return
  screenBusy.value = true
  try {
    if (session.value.state.screenSharing) session.value.disableScreenShare()
    else await session.value.enableScreenShare()
  } catch (err) {
    toast(describeError(err), 'error')
  } finally {
    screenBusy.value = false
  }
}

function currentComposition(): RecordingComposition {
  const state = sessionState.value
  return {
    conversationId: room.value?.conversationId ?? state?.conversationId ?? '',
    title: room.value?.title ?? state?.title ?? 'Audio conversation',
    hostName: room.value ? displayName(room.value.hostPubkey, room.value.hostName) : '',
    participants: (state?.participants ?? []).map((participant) => {
      const snapshot = session.value?.getVideoSnapshot(participant.pubkey)
      return {
        pubkey: participant.pubkey,
        name: displayName(participant.pubkey, participant.name),
        role: participant.role,
        self: participant.self,
        speaking: participant.speaking,
        micEnabled: participant.micEnabled,
        transmitting: participant.transmitting,
        connection: participant.connection,
        video:
          snapshot && snapshot.loaded
            ? { image: snapshot.image, width: snapshot.width, height: snapshot.height, kind: snapshot.kind }
            : null,
      }
    }),
  }
}

function hasActiveGrant(pubkey: string): boolean {
  return !!session.value?.hasActiveSpeakerGrant(pubkey)
}

async function startRecording(): Promise<void> {
  const sess = session.value
  const rec = recorder.value
  if (!sess || !rec) return
  roomError.value = ''
  if (recorderBusy.value) return
  if (activeRecording.value) {
    roomError.value = 'A recording is already in progress in this conversation.'
    toast(roomError.value, 'warning')
    return
  }
  if (!sess.canRecord()) {
    roomError.value = 'You are not allowed to record this conversation under the current room policy.'
    toast(roomError.value, 'error')
    return
  }
  previewRecordingId.value = null
  try {
    const recordingId = await rec.start()
    try {
      await sess.startRecordingAnnouncement(recordingId)
    } catch (announceErr) {
      rec.abort()
      throw new Error(`Recording could not be announced to the conversation: ${describeError(announceErr)}`)
    }
    toast('Recording started — every participant can see the recording indicator', 'info')
  } catch (err) {
    roomError.value = describeError(err)
    toast(roomError.value, 'error')
  }
}

async function stopRecording(): Promise<void> {
  const sess = session.value
  const rec = recorder.value
  if (!rec || rec.state.status !== 'recording') return
  const recordingId = rec.state.recordingId
  roomError.value = ''
  try {
    const result = await rec.stop()
    if (sess && recordingId && sess.state.status === 'live') {
      try {
        await sess.stopRecordingAnnouncement(recordingId)
      } catch (err) {
        rec.state.warning = `Saved locally as MP4, but the stop notice could not be announced: ${describeError(err)}`
      }
    }
    if (result) {
      toast('Recording saved as a real MP4 video', 'success')
    } else if (rec.state.error) {
      toast(rec.state.error, 'error')
    }
  } catch (err) {
    roomError.value = describeError(err)
    toast(roomError.value, 'error')
  }
}

async function stopRecordingByModerator(): Promise<void> {
  const sess = session.value
  const active = activeRecording.value
  if (!sess || !active || active.recorderPubkey === me.value.toLowerCase()) return
  roomError.value = ''
  try {
    await sess.stopRecordingAnnouncement(active.recordingId, 'Stopped by a moderator')
    toast('Recording stopped for the conversation', 'info')
  } catch (err) {
    roomError.value = describeError(err)
    toast(roomError.value, 'error')
  }
}

function downloadRecording(result: RecordingResult): void {
  try {
    triggerBrowserDownload(result.blob, result.name)
    toast('MP4 download started', 'success')
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

async function shareRecording(result: RecordingResult): Promise<void> {
  if (!recorder.value) return
  try {
    const shared = await recorder.value.share(result)
    if (!shared) toast('Sharing files is not available in this browser — use Download instead.', 'warning')
  } catch (err) {
    const name = (err as { name?: string })?.name
    if (name === 'AbortError') return
    toast(describeError(err), 'error')
  }
}

function previewRecording(result: RecordingResult): void {
  previewRecordingId.value = result.id
}

function closePreview(): void {
  previewRecordingId.value = null
}

function deleteRecording(id: string): void {
  const rec = recorder.value
  if (!rec) return
  if (previewRecordingId.value === id) previewRecordingId.value = null
  if (rec.deleteRecording(id)) toast('Recording deleted from this device', 'info')
}

function resetRecordingError(): void {
  recorder.value?.resetForRetry()
}

function attachRecorder(sess: AudioRoomSession | null): void {
  recordingTapUnsub.value?.()
  recordingTapUnsub.value = null
  sessionNotifyUnsub.value?.()
  sessionNotifyUnsub.value = null
  const previous = recorder.value
  if (previous) {
    previous.dispose()
    recorder.value = null
  }
  previewRecordingId.value = null
  if (!sess) return
  const rec = new ConversationRecorder(currentComposition, APP_VERSION)
  recorder.value = rec
  void rec.loadStoredHistory().catch(() => undefined)
  recordingTapUnsub.value = sess.onAudioFrame((streamId, pcm) => rec.pushFrame(streamId, pcm))
  sessionNotifyUnsub.value = sess.on('notification', (input) => {
    toast(`${input.title}: ${input.body}`, input.kind === 'moderation' ? 'warning' : 'info')
  })
}

function onKeyDown(ev: KeyboardEvent): void {
  if (ev.repeat) return
  if (ev.code === 'Space' || ev.code === 'KeyM') {
    if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement) return
    ev.preventDefault()
    if (pttActive) return
    pttActive = true
    void session.value?.startPushToTalk().then(() => {
      if (!pttActive) session.value?.stopPushToTalk()
    }).catch((err) => {
      pttActive = false
      roomError.value = describeError(err)
    })
  }
}

function onKeyUp(ev: KeyboardEvent): void {
  if (ev.code === 'Space' || ev.code === 'KeyM') releasePushToTalk()
}

function onWindowBlur(): void {
  releasePushToTalk()
}

function onVisibility(): void {
  if (document.visibilityState !== 'visible') releasePushToTalk()
}

watch(
  session,
  (sess) => {
    attachRecorder(sess ?? null)
  },
  { immediate: true },
)

// If a moderator stops the announced recording, stop the local encoder too (and save the partial MP4).
watch(
  () => activeRecording.value?.recordingId ?? null,
  (newId, oldId) => {
    const rec = recorder.value
    if (!rec || !oldId || newId === oldId) return
    if (rec.state.status === 'recording' && rec.state.recordingId === oldId) {
      toast('Recording was stopped by a moderator — finalizing MP4', 'warning')
      void rec
        .stop({ warning: 'Recording was stopped by a moderator.' })
        .then((result) => {
          if (result) toast('Recording saved as MP4', 'success')
        })
        .catch(() => undefined)
    }
  },
)

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onWindowBlur)
  document.addEventListener('visibilitychange', onVisibility)
})

onBeforeUnmount(() => {
  releasePushToTalk()
  recordingTapUnsub.value?.()
  recordingTapUnsub.value = null
  sessionNotifyUnsub.value?.()
  sessionNotifyUnsub.value = null
  recorder.value?.dispose()
  recorder.value = null
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', onWindowBlur)
  document.removeEventListener('visibilitychange', onVisibility)
})
</script>

<template>
  <section class="audio-panel panel" data-testid="post-audio-panel" :data-conversation-id="room?.conversationId ?? ''">
    <header class="audio-head">
      <div class="audio-title-row">
        <span class="audio-icon"><Radio :size="16" /></span>
        <div>
          <h3>{{ room ? room.title : 'Live audio conversation' }}</h3>
          <p v-if="room" class="audio-sub">
            With <strong>{{ displayName(room.hostPubkey, room.hostName) }}</strong> · associated with this post
          </p>
          <p v-else class="audio-sub">Join as a listener without a microphone, or request permission to speak.</p>
        </div>
      </div>
      <div v-if="room" class="audio-head-badges">
        <span v-if="room.live" class="badge badge-red"><span class="pulse-dot"></span> LIVE</span>
        <span v-else class="badge">Ended</span>
        <span v-if="recorderBusy || activeRecording" class="badge badge-red" data-testid="audio-recording-header-indicator">
          <span class="pulse-dot"></span> {{ recorderBusy ? 'REC' : 'Recording' }}
        </span>
        <span class="badge"><LockKeyhole :size="11" /> {{ SPEAKING_POLICY_LABELS[room.policy].split(' — ')[0] }}</span>
      </div>
    </header>

    <div v-if="roomError" class="banner banner-error" role="alert">
      <CircleX :size="15" /><span>{{ roomError }}</span>
    </div>

    <!-- No live conversation yet -->
    <template v-if="!room">
      <div v-if="isPostAuthor" class="audio-start-card" data-testid="audio-start-card">
        <p class="audio-hint">
          Start a live audio conversation for this post. Listeners can join without a password; speaking permissions are
          enforced cryptographically and every audio packet is end-to-end encrypted across the P2P relay tree.
        </p>
        <div class="audio-form-grid">
          <label class="field">
            <span class="field-label">Conversation title</span>
            <input v-model="startTitle" class="input" maxlength="120" :placeholder="`Audio · ${(post.payload.title || post.payload.body).slice(0, 40)}`" data-testid="audio-start-title" />
          </label>
          <label class="field">
            <span class="field-label">Speaking permission policy</span>
            <select v-model="startPolicy" class="input" data-testid="audio-start-policy">
              <option v-for="policy in SPEAKING_POLICIES" :key="policy" :value="policy">{{ SPEAKING_POLICY_LABELS[policy] }}</option>
            </select>
          </label>
          <label v-if="policyRequiresPassword(startPolicy)" class="field audio-password-field">
            <span class="field-label">Speaking password</span>
            <input v-model="startPassword" class="input" type="password" autocomplete="new-password" placeholder="Minimum 8 characters" data-testid="audio-start-password" />
            <span class="field-hint">Only a PBKDF2-derived public key is published — the password is never stored in plaintext or sent to relays.</span>
          </label>
          <label class="field">
            <span class="field-label">Recording permission</span>
            <select v-model="startRecordingPolicy" class="input" data-testid="audio-start-recording-policy">
              <option v-for="policy in RECORDING_POLICIES" :key="policy" :value="policy">{{ RECORDING_POLICY_LABELS[policy] }}</option>
            </select>
            <span class="field-hint">Recording is a local, optional client capability; every participant sees an indicator while it is active.</span>
          </label>
        </div>
        <button type="button" class="btn btn-primary" data-testid="audio-start-btn" :disabled="startBusy" @click="startConversation">
          <LoaderCircle v-if="startBusy" :size="14" class="spin" />
          <Radio v-else :size="14" />
          Start audio conversation
        </button>
      </div>
      <p v-else class="audio-hint">No live audio conversation for this post yet. The post creator can start one.</p>
    </template>

    <!-- Metadata exists but not joined -->
    <template v-else-if="!session">
      <div v-if="room.live" class="audio-join-card">
        <p class="audio-hint">
          You can listen immediately. Your microphone stays off and can only be enabled after speaking permission is granted.
        </p>
        <div class="audio-join-row">
          <input v-model="joinName" class="input audio-name-input" maxlength="60" placeholder="Your display name" aria-label="Display name for audio conversation" />
          <button type="button" class="btn btn-primary" data-testid="audio-join-listener-btn" :disabled="joinBusy" @click="joinAsListener">
            <LoaderCircle v-if="joinBusy" :size="14" class="spin" />
            <Headphones v-else :size="14" />
            Listen in
          </button>
        </div>
      </div>
      <div v-else class="audio-join-card">
        <p class="audio-hint">This audio conversation has ended.</p>
      </div>
    </template>

    <!-- Joined session -->
    <template v-else>
      <div class="audio-stats-row">
        <span class="audio-stat"><Users :size="13" /> <strong>{{ sessionState?.participants.length ?? 0 }}</strong> in the room</span>
        <span class="audio-stat"><Mic :size="13" /> <strong>{{ sessionState?.speakers ?? 0 }}</strong> speaker(s)</span>
        <span class="audio-stat"><Headphones :size="13" /> <strong>{{ sessionState?.listeners ?? 0 }}</strong> listener(s)</span>
        <span v-if="sessionState" class="badge" :class="sessionState.myRole === 'listener' ? '' : 'badge-amber'">
          <component :is="roleIcon(sessionState.myRole)" :size="11" /> You: {{ roleLabel(sessionState.myRole) }}
        </span>
      </div>

      <div class="audio-grid">
        <div class="audio-col">
          <!-- Camera & screen share controls + live encrypted video stage -->
          <div class="audio-block video-block" data-testid="audio-video-controls">
            <div class="audio-block-head">
              <strong><Video :size="14" /> Camera &amp; screen sharing</strong>
              <span class="badge"><LockKeyhole :size="11" /> Encrypted P2P frames</span>
            </div>
            <p class="audio-hint">
              Share your camera or screen with everyone in the conversation. Frames are compressed JPEG chunks encrypted
              end-to-end with the conversation media key and relayed through the same P2P tree as audio.
            </p>
            <div v-if="!sessionState?.canSpeak" class="banner banner-amber">
              <Info :size="14" /> Speaking permission is required to share your camera or screen. Request to speak first.
            </div>
            <div class="video-control-row">
              <button
                type="button"
                class="btn btn-outline btn-sm"
                :class="{ 'is-on-green': sessionState?.cameraEnabled }"
                data-testid="audio-toggle-camera"
                :aria-pressed="!!sessionState?.cameraEnabled"
                :disabled="!sessionState?.canSpeak || cameraBusy"
                @click="toggleCamera"
              >
                <LoaderCircle v-if="cameraBusy" :size="14" class="spin" />
                <component v-else :is="sessionState?.cameraEnabled ? CameraOff : Camera" :size="14" />
                {{ cameraBusy ? 'Starting camera…' : sessionState?.cameraEnabled ? 'Stop camera' : 'Enable camera' }}
              </button>
              <button
                type="button"
                class="btn btn-outline btn-sm"
                :class="{ 'is-on-green': sessionState?.screenSharing }"
                data-testid="audio-toggle-screen"
                :aria-pressed="!!sessionState?.screenSharing"
                :disabled="!sessionState?.canSpeak || screenBusy"
                @click="toggleScreenShare"
              >
                <LoaderCircle v-if="screenBusy" :size="14" class="spin" />
                <MonitorUp v-else :size="14" />
                {{ screenBusy ? 'Starting screen share…' : sessionState?.screenSharing ? 'Stop screen share' : 'Share screen' }}
              </button>
              <span class="muted small">Only speakers can share; everyone can watch.</span>
            </div>
            <div v-if="sessionState?.cameraError" class="banner banner-amber" role="status" data-testid="audio-camera-error">
              <Info :size="14" /><span>{{ sessionState.cameraError }}</span>
            </div>
            <div v-if="sessionState?.screenError" class="banner banner-amber" role="status" data-testid="audio-screen-error">
              <Info :size="14" /><span>{{ sessionState.screenError }}</span>
            </div>
            <ConversationVideoStage
              :session="session"
              :participants="sessionState?.participants ?? []"
              :display-name="displayName"
            />
          </div>

          <!-- Dedicated live participant view -->
          <div class="audio-block">
            <div class="audio-block-head">
              <strong><Users :size="14" /> Live participant view</strong>
              <span class="muted small">{{ sessionState?.participants.length ?? 0 }} connected</span>
            </div>
            <ParticipantView
              :participants="sessionState?.participants ?? []"
              :display-name="displayName"
              :can-moderate="canModerate"
              :has-active-speaker-grant="hasActiveGrant"
              :moderation-busy="moderationBusy"
              @revoke="revoke"
              @remove="removeParticipant"
            />
          </div>

          <!-- Request to speak -->
          <div class="audio-block request-block" data-testid="audio-speak-request">
            <div class="audio-block-head">
              <strong><Mic :size="14" /> Request to Speak</strong>
              <span v-if="sessionState?.request" class="badge" :class="sessionState.request.status === 'approved' ? 'badge-green' : sessionState.request.status === 'pending' ? 'badge-amber' : sessionState.request.status === 'rejected' ? 'badge-red' : ''">
                {{ sessionState.request.status }}
              </span>
            </div>
            <template v-if="sessionState?.canSpeak">
              <p class="audio-hint">You are authorized to speak. Enable the microphone below when you want to participate.</p>
            </template>
            <template v-else>
              <p class="audio-hint">
                Listeners cannot transmit audio. Request permission from the creator or a moderator.
                <template v-if="needsPassword"> A speaking password is required.</template>
              </p>
              <div v-if="needsPassword && canRequestSpeak" class="request-password-row">
                <input
                  v-model="requestPassword"
                  class="input"
                  type="password"
                  autocomplete="off"
                  placeholder="Speaking password"
                  data-testid="audio-request-password"
                />
              </div>
              <div class="request-actions">
                <button
                  v-if="canRequestSpeak"
                  type="button"
                  class="btn btn-primary btn-sm"
                  data-testid="audio-request-speak-btn"
                  :disabled="requestBusy"
                  @click="requestToSpeak"
                >
                  <LoaderCircle v-if="requestBusy" :size="13" class="spin" />
                  <Send v-else :size="13" />
                  Request to Speak
                </button>
                <button
                  v-if="pendingRequestForMe"
                  type="button"
                  class="btn btn-outline btn-sm"
                  data-testid="audio-cancel-request-btn"
                  @click="cancelRequest"
                >
                  <X :size="13" /> Cancel request
                </button>
                <span v-if="pendingRequestForMe" class="pending-note">
                  <LoaderCircle :size="12" class="spin" /> Waiting for moderator approval…
                </span>
              </div>
              <p v-if="requestMessage" class="audio-hint" data-testid="audio-request-message">{{ requestMessage }}</p>
            </template>
          </div>

          <!-- Microphone + PTT/VAD -->
          <div class="audio-block mic-block" data-testid="audio-mic-controls">
            <div class="audio-block-head">
              <strong><Mic :size="14" /> Microphone</strong>
              <span class="mic-status-badge" :class="`mic-${micStatusTone}`" data-testid="audio-mic-status">{{ micStatusText }}</span>
            </div>
            <div v-if="sessionState?.micError" class="banner banner-amber" role="status" data-testid="audio-mic-error">
              <Info :size="14" /><span>{{ sessionState.micError }}</span>
            </div>
            <p class="audio-hint">The microphone starts inactive on join. Nothing is captured or transmitted until you explicitly enable it.</p>
            <div class="mic-controls-main">
              <button
                type="button"
                class="btn btn-outline"
                :class="{ 'is-on-green': sessionState?.micEnabled }"
                :disabled="!sessionState?.canSpeak || sessionState?.transmitting"
                data-testid="audio-enable-mic"
                :aria-pressed="!!sessionState?.micEnabled"
                @click="toggleMicrophone"
              >
                <component :is="sessionState?.micEnabled ? Mic : MicOff" :size="15" />
                {{ sessionState?.micEnabled ? 'Microphone active — click to disable' : 'Enable microphone' }}
              </button>
              <div class="audio-mode-tabs" role="group" aria-label="Audio transmission mode">
                <button
                  type="button"
                  class="mode-tab"
                  :class="{ active: sessionState?.audioMode === 'ptt' && !sessionState?.vadEnabled }"
                  data-testid="audio-mode-ptt"
                  @click="session?.setPushToTalkMode()"
                >
                  Push-to-talk
                </button>
                <button
                  type="button"
                  class="mode-tab"
                  :class="{ active: sessionState?.vadEnabled }"
                  data-testid="audio-mode-vad"
                  @click="sessionState?.vadEnabled ? disableVad() : enableVad()"
                >
                  <Volume2 :size="13" /> Automatic voice detection
                </button>
              </div>
            </div>

            <div class="ptt-row">
              <button
                type="button"
                class="ptt-btn"
                :class="{ active: sessionState?.pttHeld, transmitting: sessionState?.transmitting, 'pressed-key': sessionState?.pttHeld }"
                :disabled="!sessionState?.canSpeak"
                data-testid="audio-ptt-btn"
                aria-label="Push to talk — hold to transmit"
                :aria-pressed="!!sessionState?.pttHeld"
                @pointerdown="onPttDown"
                @pointerup="onPttUp"
                @pointercancel="onPttUp"
                @pointerleave="onPttUp"
                @lostpointercapture="onPttUp"
                @contextmenu.prevent
              >
                <Mic :size="17" />
                <span>{{ sessionState?.pttHeld ? 'Transmitting — release to stop' : 'Hold to talk' }}</span>
              </button>
              <div class="mic-indicators" aria-live="polite">
                <span class="indicator" :class="{ on: sessionState?.micEnabled }"><i class="dot"></i> Mic {{ sessionState?.micEnabled ? 'local' : 'disabled' }}</span>
                <span class="indicator" :class="{ on: sessionState?.voiceActivityDetected }"><i class="dot"></i> Voice {{ sessionState?.voiceActivityDetected ? 'detected' : 'quiet' }}</span>
                <span class="indicator tx" :class="{ on: sessionState?.transmitting }"><i class="dot"></i> {{ sessionState?.transmitting ? 'Transmitting' : 'Not transmitting' }}</span>
              </div>
            </div>
          </div>

          <!-- Conversation recording (mixed local + remote PCM → real MP4) -->
          <div class="audio-block recording-block" data-testid="audio-recording" :data-recording-status="recorderState?.status ?? 'idle'">
            <div class="audio-block-head">
              <strong><Video :size="14" /> Conversation recording</strong>
              <span class="badge" :class="recorderBusy ? 'badge-red' : ''">
                <component :is="recorderBusy ? Square : Video" :size="11" />
                {{ recorderBusy ? 'Recording' : 'MP4 video' }}
              </span>
            </div>

            <div v-if="recordingIndicatorText" class="recording-indicator" data-testid="audio-recording-indicator" role="status" aria-live="polite">
              <span class="rec-dot" aria-hidden="true"></span>
              <strong class="rec-label">{{ recordingIndicatorText }}</strong>
              <span class="rec-note">
                Visible to every participant. This device mixes local microphone + all decrypted remote conversation audio locally.
              </span>
              <button
                v-if="recorderState?.status === 'recording' && activeRecordingIsMine"
                type="button"
                class="btn btn-danger btn-sm"
                data-testid="audio-record-stop-btn"
                @click="stopRecording"
              >
                <Square :size="12" /> Stop recording
              </button>
              <button
                v-else-if="activeRecording && !activeRecordingIsMine && canModerate && recorderState?.status !== 'recording'"
                type="button"
                class="btn btn-outline btn-sm"
                data-testid="audio-record-force-stop-btn"
                @click="stopRecordingByModerator"
              >
                <Square :size="12" /> Stop recording
              </button>
            </div>

            <p v-if="recordingPolicyHint" class="audio-hint" data-testid="audio-recording-policy-hint">{{ recordingPolicyHint }}</p>
            <p v-else-if="!recorderBusy && !activeRecording" class="audio-hint">
              Records the whole conversation — every remote speaker plus your own microphone — into a synchronized MP4 video
              (1280×720 branded participant composition, H.264 + Opus where supported by the browser). Only record with every
              participant's consent: recording is announced via kind-1075 events and every participant sees the indicator.
              Recording stays on this device and is saved to local history; nothing is uploaded to relays.
            </p>

            <div v-if="!recordingSupported" class="banner banner-amber" data-testid="audio-recording-unsupported">
              <Info :size="14" />
              <span>This browser cannot encode MP4 video with MediaRecorder. Use Chrome, Edge or the bundled Android app — WebM is never renamed as MP4.</span>
            </div>
            <div v-if="recorderState?.error" class="banner banner-error" role="alert" data-testid="audio-recording-error">
              <CircleX :size="14" />
              <span>{{ recorderState.error }}</span>
              <button type="button" class="btn btn-ghost btn-sm" @click="resetRecordingError">Dismiss</button>
            </div>
            <div v-if="recorderState?.warning" class="banner banner-amber" role="status" data-testid="audio-recording-warning">
              <Info :size="14" /><span>{{ recorderState.warning }}</span>
            </div>

            <div class="recording-actions">
              <button
                v-if="!recorderBusy && !activeRecording"
                type="button"
                class="btn btn-primary btn-sm"
                data-testid="audio-record-btn"
                :disabled="!canRecord || !recordingSupported || !recorder"
                @click="startRecording"
              >
                <Video :size="14" /> Record conversation
              </button>
              <button
                v-if="recorderState?.status === 'recording'"
                type="button"
                class="btn btn-danger btn-sm"
                data-testid="audio-record-stop-btn-2"
                @click="stopRecording"
              >
                <Square :size="13" /> Stop
              </button>
              <span v-if="recordingIndicatorText" class="muted small">
                <Clock :size="11" /> {{ formatRecordingDuration(recorderState?.durationMs ?? 0) }} elapsed on this device
              </span>
            </div>

            <!-- Latest or previewed result with real MP4 preview/download/share/delete -->
            <div v-if="shownRecording" class="recording-result" data-testid="audio-recording-result" :data-recording-id="shownRecording.id">
              <div class="recording-result-head">
                <div class="recording-result-title">
                  <strong>{{ shownRecording.name }}</strong>
                  <span class="muted small">
                    {{ formatRecordingDuration(shownRecording.durationMs) }} · {{ formatBytes(shownRecording.sizeBytes) }} · {{ shownRecording.mimeType }}
                  </span>
                  <span class="muted small" data-testid="audio-recording-persist-note">
                    {{ shownRecording.persistedLocally ? 'Saved in local recording history' : 'Kept for this session — local history storage unavailable' }}
                  </span>
                </div>
                <button
                  v-if="previewRecordingId"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  @click="closePreview"
                >
                  <X :size="12" /> Close preview
                </button>
              </div>
              <video
                class="recording-video"
                controls
                playsinline
                preload="metadata"
                :src="shownRecording.url"
                data-testid="audio-recording-preview"
              ></video>
              <div class="recording-result-actions">
                <button type="button" class="btn btn-primary btn-sm" data-testid="audio-recording-download" @click="downloadRecording(shownRecording)">
                  <Download :size="13" /> Download MP4
                </button>
                <button type="button" class="btn btn-outline btn-sm" data-testid="audio-recording-share" @click="shareRecording(shownRecording)">
                  <Share2 :size="13" /> Share
                </button>
                <button type="button" class="btn btn-ghost btn-sm danger-text" data-testid="audio-recording-delete" @click="deleteRecording(shownRecording.id)">
                  <Trash2 :size="13" /> Delete
                </button>
              </div>
            </div>

            <!-- Local recording history (IndexedDB blobs, survives reloads) -->
            <div v-if="recorderState?.history.length" class="recording-history" data-testid="audio-recording-history">
              <span class="field-label"><Clock :size="11" /> Local recording history · {{ recorderState.history.length }}</span>
              <ul class="recording-history-list">
                <li v-for="item in recorderState.history" :key="item.id" class="recording-history-item" :data-recording-id="item.id">
                  <div class="rec-history-copy">
                    <strong>{{ item.name }}</strong>
                    <span class="muted small">
                      {{ formatRecordingDuration(item.durationMs) }} · {{ formatBytes(item.sizeBytes) }} · {{ new Date(item.createdAt).toLocaleString() }}
                    </span>
                  </div>
                  <div class="rec-history-actions">
                    <button type="button" class="btn btn-ghost btn-sm" :aria-label="`Preview ${item.name}`" @click="previewRecording(item)">
                      <Play :size="12" /> Preview
                    </button>
                    <button type="button" class="btn btn-ghost btn-sm" :aria-label="`Download ${item.name}`" @click="downloadRecording(item)">
                      <Download :size="12" />
                    </button>
                    <button type="button" class="btn btn-ghost btn-sm" :aria-label="`Share ${item.name}`" @click="shareRecording(item)">
                      <Share2 :size="12" />
                    </button>
                    <button type="button" class="btn btn-ghost btn-sm danger-text" :aria-label="`Delete ${item.name}`" @click="deleteRecording(item.id)">
                      <Trash2 :size="12" />
                    </button>
                  </div>
                </li>
              </ul>
            </div>
          </div>
        </div>

        <div class="audio-col">
          <!-- Moderation -->
          <div v-if="canModerate" class="audio-block moderation-block" data-testid="audio-moderation">
            <div class="audio-block-head">
              <strong><ShieldCheck :size="14" /> Moderation</strong>
              <span class="badge">{{ sessionState?.pendingRequests.length ?? 0 }} pending</span>
            </div>
            <div v-if="!sessionState?.pendingRequests.length" class="muted small">No pending speaking requests.</div>
            <ul v-else class="request-list">
              <li v-for="req in sessionState?.pendingRequests ?? []" :key="req.requestId" class="request-item" :data-request-id="req.requestId">
                <ProfileAvatar :pubkey="req.requesterPubkey" :name="displayName(req.requesterPubkey)" size="sm" />
                <div class="request-info">
                  <strong>{{ displayName(req.requesterPubkey) }}</strong>
                  <span class="mono small muted">{{ shortNpub(req.requesterPubkey, 14, 5) }} · {{ formatWhen(req.requestedAt) }}</span>
                </div>
                <div class="request-item-actions">
                  <button type="button" class="btn btn-primary btn-sm" data-testid="audio-approve-request-btn" :disabled="!!moderationBusy" @click="approve(req.requestId)">
                    <Check :size="13" /> Approve
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm" data-testid="audio-reject-request-btn" :disabled="!!moderationBusy" @click="reject(req.requestId)">
                    <X :size="13" /> Reject
                  </button>
                </div>
              </li>
            </ul>
            <div v-if="activeGrantParticipants.length" class="speaker-revoke-list">
              <span class="field-label">Authorized speakers</span>
              <div v-for="p in activeGrantParticipants" :key="p.pubkey" class="speaker-revoke-row">
                <span>{{ displayName(p.pubkey, p.name) }}</span>
                <button type="button" class="btn btn-ghost btn-sm" :disabled="moderationBusy === `revoke:${p.pubkey}`" @click="revoke(p.pubkey)">Revoke</button>
              </div>
            </div>
          </div>

          <!-- Host policy settings -->
          <div v-if="sessionState?.myRole === 'creator' && room" class="audio-block policy-block" data-testid="audio-policy-settings">
            <div class="audio-block-head">
              <strong><LockKeyhole :size="14" /> Speaking permission policy</strong>
            </div>
            <label class="field">
              <span class="field-label">Policy</span>
              <select v-model="policyDraft" class="input" data-testid="audio-policy-select">
                <option v-for="policy in SPEAKING_POLICIES" :key="policy" :value="policy">{{ SPEAKING_POLICY_LABELS[policy] }}</option>
              </select>
            </label>
            <label v-if="policyRequiresPassword(policyDraft)" class="field">
              <span class="field-label">{{ needsPassword ? 'Change speaking password' : 'Set speaking password' }}</span>
              <input v-model="newPassword" class="input" type="password" autocomplete="new-password" placeholder="Minimum 8 characters" data-testid="audio-policy-password" />
            </label>
            <label class="field">
              <span class="field-label">Who can record conversations</span>
              <select v-model="recordingPolicyDraft" class="input" data-testid="audio-policy-recording">
                <option v-for="policy in RECORDING_POLICIES" :key="policy" :value="policy">{{ RECORDING_POLICY_LABELS[policy] }}</option>
              </select>
            </label>
            <p class="audio-hint">
              Changing policy or password increments the authorization version and immediately revokes all existing speaker grants.
              Only a salted PBKDF2 public key is published; no password or reusable secret is exposed.
            </p>
            <button type="button" class="btn btn-outline btn-sm" data-testid="audio-update-policy-btn" :disabled="policyBusy" @click="updatePolicy">
              <LoaderCircle v-if="policyBusy" :size="13" class="spin" />
              Update speaking policy
            </button>
            <div v-if="policyError" class="banner banner-error"><CircleX :size="13" /><span>{{ policyError }}</span></div>

            <div class="host-mod-row">
              <span class="field-label">Moderators</span>
              <div v-if="room.moderators.length" class="moderator-list">
                <span v-for="mod in room.moderators" :key="mod" class="moderator-chip">
                  {{ displayName(mod) }}
                  <button type="button" aria-label="Remove moderator" @click="removeModerator(mod)"><X :size="11" /></button>
                </span>
              </div>
              <div class="add-mod-row">
                <input v-model="moderatorInput" class="input" placeholder="Moderator npub1… or hex key" data-testid="audio-moderator-input" />
                <button type="button" class="btn btn-ghost btn-sm" data-testid="audio-add-moderator-btn" :disabled="moderationBusy === 'add-mod'" @click="addModerator">
                  <UserPlus :size="13" /> Add
                </button>
              </div>
            </div>
          </div>

          <!-- P2P audio network status -->
          <div class="audio-block network-block" data-testid="audio-p2p-status">
            <div class="audio-block-head">
              <strong><Radio :size="14" /> Decentralized P2P audio tree</strong>
              <span class="badge" :class="sessionState?.topology.healthy ? 'badge-green' : 'badge-amber'">
                {{ sessionState?.topology.connections ?? 0 }} peer connection(s)
              </span>
            </div>
            <dl class="network-grid">
              <div><dt>Root</dt><dd>{{ sessionState?.topology.rootId ? displayName(sessionState.topology.rootId) : '—' }}</dd></div>
              <div><dt>Upstream</dt><dd>{{ sessionState?.topology.parentId ? displayName(sessionState.topology.parentId) : 'none (root)' }}</dd></div>
              <div><dt>Downstream</dt><dd>{{ sessionState?.topology.childrenIds.length ?? 0 }}</dd></div>
              <div><dt>Tree depth</dt><dd>{{ sessionState?.topology.depth ?? 0 }}</dd></div>
              <div><dt>Forwarding</dt><dd>{{ sessionState?.topology.forwardingStreams.length ?? 0 }} stream(s)</dd></div>
              <div><dt>Media key</dt><dd>{{ sessionState?.mediaKeyReady ? 'ready (E2E)' : 'waiting…' }}</dd></div>
            </dl>
            <p class="audio-hint">
              Audio travels over encrypted WebRTC data channels in a dynamically balanced relay tree — not a full mesh.
              Relay peers forward ciphertext without decrypting it; failures trigger automatic parent reassignment.
            </p>
          </div>

          <!-- Donation activity -->
          <div class="audio-block donation-mini-block">
            <div class="audio-block-head">
              <strong><ArrowDownToLine :size="14" /> Community support</strong>
              <span class="badge badge-amber">{{ donationSummary.totalSats.toLocaleString('en-US') }} sats confirmed</span>
            </div>
            <div v-if="!donationSummary.recent.length" class="muted small">No confirmed Bitcoin donations yet.</div>
            <ul v-else class="mini-donations">
              <li v-for="d in donationSummary.recent" :key="d.payload.donationId">
                {{ d.payload.donorName }} · <strong>{{ d.payload.amountSats.toLocaleString('en-US') }} sats</strong>
              </li>
            </ul>
          </div>

          <div class="audio-footer-actions">
            <button type="button" class="btn btn-danger" data-testid="audio-leave-btn" @click="leaveConversation">
              <ArrowUpFromLine :size="15" /> Leave the audio room
            </button>
            <button v-if="sessionState?.myRole === 'creator'" type="button" class="btn btn-ghost" data-testid="audio-end-btn" @click="endConversation">
              End conversation
            </button>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.audio-panel {
  border-radius: 18px;
  padding: 15px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  background: var(--panel);
}
.audio-head { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: flex-start; }
.audio-title-row { display: flex; gap: 10px; align-items: flex-start; }
.audio-icon { width: 34px; height: 34px; border-radius: 10px; background: var(--amber-soft); color: var(--amber); display: inline-flex; align-items: center; justify-content: center; flex: none; }
.audio-title-row h3 { font-size: 16px; font-weight: 760; }
.audio-sub { margin-top: 2px; color: var(--muted); font-size: 12.5px; }
.audio-head-badges { display: flex; gap: 6px; flex-wrap: wrap; }
.pulse-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--red); display: inline-block; }
.audio-hint { color: var(--muted); font-size: 12.5px; line-height: 1.55; }
.audio-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.audio-password-field { grid-column: 1 / -1; }
.audio-start-card, .audio-join-card { display: flex; flex-direction: column; gap: 11px; padding: 12px; border-radius: 13px; border: 1px solid var(--border); background: var(--panel-soft); }
.audio-start-card > .btn { align-self: flex-start; }
.audio-join-row { display: flex; gap: 8px; flex-wrap: wrap; }
.audio-name-input { flex: 1; min-width: 180px; }
.audio-stats-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.audio-stat { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted); }
.audio-stat strong { color: var(--text); }
.audio-grid { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr); gap: 12px; align-items: start; }
.audio-col { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.audio-block { display: flex; flex-direction: column; gap: 9px; padding: 12px; border-radius: 13px; border: 1px solid var(--border); background: rgba(255,255,255,0.022); }
.audio-block-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.audio-block-head strong { display: inline-flex; align-items: center; gap: 6px; font-size: 13.5px; }
.audio-participants { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.audio-participant { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 10px; border: 1px solid transparent; }
.audio-participant.speaking { border-color: rgba(255,255,255, 0.4); background: var(--amber-soft); }
.audio-participant.self { background: rgba(255,255,255,0.025); }
.ap-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ap-info strong { font-size: 12.5px; display: inline-flex; align-items: center; gap: 5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.you-tag { font-size: 9.5px; text-transform: uppercase; color: var(--amber); border: 1px solid rgba(255,255,255,0.35); border-radius: 99px; padding: 0 4px; }
.ap-meta { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; }
.ap-actions { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
.speaking-indicator { display: inline-flex; align-items: center; gap: 3px; color: var(--amber); font-size: 10.5px; font-weight: 700; }
.danger-text { color: var(--red); }
.request-actions { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
.request-password-row { display: flex; }
.pending-note { display: inline-flex; align-items: center; gap: 5px; color: var(--amber); font-size: 12px; }
.request-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.request-item { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 7px; border-radius: 10px; border: 1px solid var(--border); }
.request-info { flex: 1; min-width: 120px; display: flex; flex-direction: column; }
.request-info strong { font-size: 12.5px; }
.request-item-actions { display: flex; gap: 5px; flex-wrap: wrap; }
.speaker-revoke-list { display: flex; flex-direction: column; gap: 5px; padding-top: 6px; border-top: 1px solid var(--border); }
.speaker-revoke-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12px; }
.mic-controls-main { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.audio-mode-tabs { display: inline-flex; gap: 4px; padding: 3px; border-radius: 10px; border: 1px solid var(--border); background: var(--panel-soft); }
.mode-tab { border: 0; background: transparent; color: var(--muted); padding: 6px 9px; border-radius: 7px; font-size: 11.5px; font-weight: 650; display: inline-flex; align-items: center; gap: 4px; }
.mode-tab.active { background: var(--amber-soft); color: var(--text); box-shadow: inset 0 0 0 1px rgba(255,255,255,0.35); }
.ptt-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.ptt-btn { touch-action: none; user-select: none; display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 48px; padding: 0 18px; border-radius: 14px; border: 1px solid rgba(255,255,255,0.45); background: var(--panel-strong); color: var(--text); font-weight: 750; font-size: 13.5px; transition: background .12s ease, transform .08s ease; }
.ptt-btn:not(:disabled):hover { background: rgba(255,255,255,0.12); }
.ptt-btn.active, .ptt-btn.transmitting { background: var(--amber); color: #0c0c0f; transform: scale(0.985); }
.ptt-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.ptt-btn:focus-visible { outline: 2px solid var(--amber); outline-offset: 2px; }
.mic-indicators { display: flex; gap: 8px; flex-wrap: wrap; }
.indicator { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; color: var(--muted); }
.indicator .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--faint); display: inline-block; }
.indicator.on { color: var(--text-soft); }
.indicator.on .dot { background: var(--amber); }
.indicator.tx.on { color: var(--amber); font-weight: 700; }
.indicator.tx.on .dot { background: var(--amber); box-shadow: 0 0 0 3px rgba(255,255,255,0.18); }
.mic-status-badge { font-size: 11.5px; color: var(--muted); font-weight: 600; }
.mic-status-badge.mic-live { color: var(--amber); }
.mic-status-badge.mic-voice { color: var(--accent-2); }
.mic-status-badge.mic-error { color: var(--red); }
.mic-status-badge.mic-ready { color: var(--green); }
.network-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px 10px; margin: 0; }
.network-grid div { display: flex; flex-direction: column; gap: 1px; }
.network-grid dt { font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--faint); }
.network-grid dd { margin: 0; font-size: 11.5px; color: var(--text-soft); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mini-donations { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
.mini-donations strong { color: var(--amber); }
.host-mod-row { display: flex; flex-direction: column; gap: 5px; padding-top: 8px; border-top: 1px solid var(--border); }
.moderator-list { display: flex; gap: 5px; flex-wrap: wrap; }
.moderator-chip { display: inline-flex; align-items: center; gap: 4px; padding: 3px 6px; border-radius: 99px; border: 1px solid var(--border); font-size: 11px; }
.moderator-chip button { border: 0; background: transparent; color: var(--muted); cursor: pointer; padding: 0; display: inline-flex; }
.add-mod-row { display: flex; gap: 6px; }
.add-mod-row .input { flex: 1; }
.audio-footer-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.video-block { gap: 9px; }
.video-control-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.video-block .spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.recording-block { gap: 9px; }
.recording-indicator { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 9px 10px; border-radius: 11px; border: 1px solid rgba(248,113,113,0.45); background: rgba(248,113,113,0.09); }
.rec-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--red); flex: none; box-shadow: 0 0 0 4px rgba(248,113,113,0.16); animation: rec-pulse 1.2s ease-in-out infinite; }
@keyframes rec-pulse { 0%, 100% { opacity: 0.5; } 50% { opacity: 1; } }
.rec-label { font-size: 12.5px; color: #fca5a5; font-variant-numeric: tabular-nums; }
.rec-note { flex: 1 1 190px; font-size: 11px; color: var(--muted); line-height: 1.45; }
.recording-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.recording-result { display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 12px; border: 1px solid var(--border); background: var(--panel-soft); }
.recording-result-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
.recording-result-title { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.recording-result-title strong { font-size: 12.5px; overflow-wrap: anywhere; }
.recording-video { width: 100%; max-height: 240px; aspect-ratio: 16 / 9; border-radius: 10px; background: #09090b; border: 1px solid var(--border); }
.recording-result-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.recording-history { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px solid var(--border); }
.recording-history .field-label { display: inline-flex; align-items: center; gap: 4px; }
.recording-history-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; max-height: 210px; overflow-y: auto; }
.recording-history-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; padding: 6px 7px; border-radius: 9px; border: 1px solid var(--border); background: rgba(255,255,255,0.02); }
.rec-history-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.rec-history-copy strong { font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
.rec-history-actions { display: flex; gap: 2px; flex-wrap: wrap; }
.muted { color: var(--faint); }
.small { font-size: 11px; }
.danger-text { color: var(--red); }
@media (prefers-reduced-motion: reduce) { .rec-dot { animation: none; } }
@media (max-width: 820px) {
  .audio-grid { grid-template-columns: 1fr; }
  .audio-form-grid { grid-template-columns: 1fr; }
  .network-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
