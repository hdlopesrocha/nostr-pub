<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  Check,
  CircleX,
  Clock,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  LogIn,
  MapPin,
  MessageSquare,
  MessagesSquare,
  Phone,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  Video,
  Mic,
} from '@lucide/vue'
import BaseModal from './BaseModal.vue'
import OsmMap from './OsmMap.vue'
import { app } from '../lib/app'
import {
  messengerService,
  type ContactRecord,
  type MessengerMessage,
} from '../lib/messengerService'
import { liveLocationManager } from '../lib/liveLocation'
import { formatCoords } from '../lib/geo'
import {
  contactNpub,
  generateStrongPassword,
  normalizePubkeyInput,
} from '../lib/messengerProtocol'
import { MODE_LABELS, type RoomMode } from '../lib/types'
import { LS_KEYS, loadStoredName } from '../lib/nostr'
import { shortNpub } from '../lib/protocol'
import { describeError, toast } from '../lib/ui'

function peerFromLocation(): string {
  try {
    const q = location.hash.indexOf('?')
    if (q < 0) return ''
    const params = new URLSearchParams(location.hash.slice(q + 1))
    return normalizePubkeyInput(params.get('peer') ?? '') ?? ''
  } catch {
    return ''
  }
}

function nameFromLocation(): string {
  try {
    const q = location.hash.indexOf('?')
    if (q < 0) return ''
    return new URLSearchParams(location.hash.slice(q + 1)).get('name') ?? ''
  } catch {
    return ''
  }
}

const contacts = computed(() => messengerService.contacts.value)
const conversations = computed(() => messengerService.conversations())
const loading = computed(() => messengerService.loading.value)

const activePeer = ref(peerFromLocation())
const draft = ref('')
const sending = ref(false)
const startingCall = ref(false)
const locationStarting = ref(false)
const threadEl = ref<HTMLElement | null>(null)
const peerActionError = ref('')

const contactInput = ref('')
const contactName = ref('')
const contactError = ref('')
const addingContact = ref(false)

const currentContact = computed(() => (activePeer.value ? messengerService.contactFor(activePeer.value) : undefined))
const activeNpub = computed(() => (activePeer.value ? contactNpub(activePeer.value) : ''))
const activeName = computed(() =>
  activePeer.value ? messengerService.contactDisplayName(activePeer.value) : '',
)
const threadMessages = computed(() => (activePeer.value ? messengerService.messagesFor(activePeer.value) : []))
const sharingLocation = computed(() => (activePeer.value ? liveLocationManager.isSharing(activePeer.value) : false))
const activeLocationShare = computed(() => (activePeer.value ? liveLocationManager.shareFor(activePeer.value) : null))

const joiningInviteId = ref('')

// Invite modal state
const showInvite = ref(false)
const inviteError = ref('')
const inviteSubmitting = ref(false)
const invitePasswordVisible = ref(true)
const inviteCopied = ref(false)
let copyTimer: number | null = null
const inviteForm = reactive({
  title: '',
  mode: 'duplex' as RoomMode,
  video: true,
  audio: true,
  data: true,
  poolSize: 2,
  password: '',
  hostName: '',
})
const activeHostRoom = computed(() => app.activeRoom.value)
const activeGuestSession = computed(() => app.activeSession.value)
const inviteReusesRoom = computed(() => !!activeHostRoom.value && activeHostRoom.value.state.isPrivate)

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

function initial(name: string): string {
  const trimmed = name.trim()
  return trimmed ? trimmed[0].toUpperCase() : '?'
}

function formatClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function formatLocationTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return ''
  }
}

function locationPoints(location: { lat: number; lng: number; label?: string }, fromMe: boolean) {
  return [
    {
      lat: location.lat,
      lng: location.lng,
      label: location.label || (fromMe ? 'Your live location' : 'Live location'),
      kind: fromMe ? ('user' as const) : ('primary' as const),
    },
  ]
}

function formatListTime(ts: number): string {
  try {
    const date = new Date(ts)
    const today = new Date()
    if (date.toDateString() === today.toDateString()) {
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    }
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
  } catch {
    return ''
  }
}

function previewFor(message: MessengerMessage): string {
  const body = message.kind === 'invite' ? message.text : message.text
  const prefix = message.fromMe ? 'You: ' : ''
  const clean = body.replace(/\s+/g, ' ').trim()
  return `${prefix}${clean.length > 54 ? `${clean.slice(0, 54)}…` : clean}`
}

function shortNpubLabel(npub: string): string {
  return shortNpub(npub, 14, 6)
}

function scrollThread(): void {
  void nextTick(() => {
    const el = threadEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function selectPeer(pubkey: string): void {
  const normalized = normalizePubkeyInput(pubkey)
  if (!normalized) return
  activePeer.value = normalized
  peerActionError.value = ''
}

function onHashChange(): void {
  const peer = peerFromLocation()
  if (!peer || peer === activePeer.value) return
  activePeer.value = peer
  const name = nameFromLocation()
  if (name) void messengerService.ensureContact(peer, name)
  peerActionError.value = ''
}

watch(
  [activePeer, () => threadMessages.value.length],
  () => {
    if (activePeer.value) messengerService.markRead(activePeer.value)
    scrollThread()
  },
  { immediate: true },
)

watch(
  () => activePeer.value,
  () => {
    peerActionError.value = ''
    draft.value = ''
  },
)

onMounted(() => {
  window.addEventListener('hashchange', onHashChange)
  const peer = peerFromLocation()
  const name = nameFromLocation()
  if (peer && name) void messengerService.ensureContact(peer, name)
  if (peer) activePeer.value = peer
})

onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange)
  if (copyTimer !== null) window.clearTimeout(copyTimer)
})

async function addContact(): Promise<void> {
  if (addingContact.value) return
  contactError.value = ''
  const raw = contactInput.value.trim()
  if (!raw) {
    contactError.value = 'Enter an npub1… or 64-character hex public key.'
    return
  }
  addingContact.value = true
  try {
    const contact = await messengerService.addContact(raw, contactName.value)
    contactInput.value = ''
    contactName.value = ''
    selectPeer(contact.pubkey)
    toast(`Added ${contact.name || shortNpubLabel(contact.npub)} to contacts`, 'success')
  } catch (err) {
    contactError.value = describeError(err)
  } finally {
    addingContact.value = false
  }
}

async function removeContact(contact: ContactRecord): Promise<void> {
  try {
    await messengerService.removeContact(contact.pubkey)
    toast('Contact removed', 'info')
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

async function addActiveToContacts(): Promise<void> {
  if (!activePeer.value) return
  try {
    await messengerService.addContact(activePeer.value)
    toast('Added to contacts', 'success')
  } catch (err) {
    toast(describeError(err), 'error')
  }
}

async function submitMessage(): Promise<void> {
  const peer = activePeer.value
  if (!peer || sending.value) return
  const text = draft.value.trim()
  if (!text) return
  peerActionError.value = ''
  draft.value = ''
  sending.value = true
  try {
    await messengerService.sendMessage(peer, text)
  } catch (err) {
    if (!draft.value) draft.value = text
    peerActionError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    sending.value = false
    scrollThread()
  }
}

async function startCall(media: 'audio' | 'video'): Promise<void> {
  const peer = activePeer.value
  if (!peer || startingCall.value) return
  peerActionError.value = ''
  startingCall.value = true
  try {
    await app.startCall(peer, { media })
  } catch (err) {
    peerActionError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    startingCall.value = false
  }
}

async function toggleLocationShare(): Promise<void> {
  const peer = activePeer.value
  if (!peer || locationStarting.value) return
  peerActionError.value = ''
  locationStarting.value = true
  try {
    if (liveLocationManager.isSharing(peer)) {
      await liveLocationManager.stop(peer)
      toast('Live location sharing stopped', 'info')
    } else {
      await liveLocationManager.start(peer)
      toast('Sharing your live location in this encrypted chat', 'success')
      scrollThread()
    }
  } catch (err) {
    peerActionError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    locationStarting.value = false
  }
}

function stopLocationShare(): void {
  if (!activePeer.value || locationStarting.value) return
  void toggleLocationShare()
}

function openInviteModal(): void {
  if (!activePeer.value) return
  inviteError.value = ''
  inviteCopied.value = false
  invitePasswordVisible.value = true
  const room = app.activeRoom.value
  if (room) {
    inviteForm.title = room.state.title
    inviteForm.hostName = room.state.hostName
    inviteForm.mode = room.state.mode
    inviteForm.video = room.state.caps.video
    inviteForm.audio = room.state.caps.audio
    inviteForm.data = room.state.caps.data
    inviteForm.poolSize = room.state.poolSize
    inviteForm.password = ''
  } else {
    const label = activeName.value
    inviteForm.title = `Private room with ${label}`.slice(0, 80)
    inviteForm.hostName = loadStoredName(LS_KEYS.hostName, 'Host') || 'Host'
    inviteForm.mode = 'duplex'
    inviteForm.video = true
    inviteForm.audio = true
    inviteForm.data = true
    inviteForm.poolSize = 2
    inviteForm.password = generateStrongPassword(24)
  }
  showInvite.value = true
}

function regenerateInvitePassword(): void {
  inviteForm.password = generateStrongPassword(24)
  invitePasswordVisible.value = true
  inviteCopied.value = false
}

async function copyInvitePassword(): Promise<void> {
  try {
    await navigator.clipboard.writeText(inviteForm.password)
    inviteCopied.value = true
    if (copyTimer !== null) window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => (inviteCopied.value = false), 1600)
    toast('Room password copied', 'success')
  } catch {
    toast('Copy failed — select the password manually', 'warning')
  }
}

async function submitInvite(): Promise<void> {
  const peer = activePeer.value
  if (!peer || inviteSubmitting.value) return
  inviteError.value = ''
  if (app.activeSession.value) {
    inviteError.value = 'Leave your current guest session before inviting someone to a room.'
    return
  }
  if (app.activeRoom.value && !app.activeRoom.value.state.isPrivate) {
    inviteError.value = 'Your current room is public. Close it to create a password-protected invite room.'
    return
  }
  if (!app.activeRoom.value) {
    if (!inviteForm.video && !inviteForm.audio && !inviteForm.data) {
      inviteError.value = 'Enable at least one capability — video, audio or data (chat + files).'
      return
    }
    if (inviteForm.password.trim().length < 8) {
      inviteError.value = 'Use a generated strong password of at least 8 characters.'
      return
    }
  }
  inviteSubmitting.value = true
  try {
    const reusing = !!app.activeRoom.value
    const created = await app.createRoomInvite(peer, {
      title: inviteForm.title,
      mode: inviteForm.mode,
      caps: { video: inviteForm.video, audio: inviteForm.audio, data: inviteForm.data },
      poolSize: inviteForm.poolSize,
      hostName: inviteForm.hostName,
      ...(reusing ? {} : { password: inviteForm.password.trim() }),
    })
    showInvite.value = false
    toast(
      created.reusedRoom
        ? 'Room invitation sent via encrypted DM'
        : 'Private room created & invitation sent via encrypted DM',
      'success',
    )
    scrollThread()
  } catch (err) {
    inviteError.value = describeError(err)
  } finally {
    inviteSubmitting.value = false
  }
}

async function joinInvite(message: MessengerMessage): Promise<void> {
  if (!message.invite || joiningInviteId.value) return
  joiningInviteId.value = message.id
  peerActionError.value = ''
  const invite = message.invite
  try {
    if (invite.purpose === 'call') {
      await app.joinCallFromInvite(invite, {
        name: loadStoredName(LS_KEYS.guestName, 'Guest') || 'Guest',
      })
      toast(`Joining call with ${invite.hostName || 'contact'}`, 'success')
      return
    }
    await app.acceptRoomInvite(invite, {
      name: loadStoredName(LS_KEYS.guestName, 'Guest') || 'Guest',
    })
    toast(`Joined “${invite.title}” via encrypted invitation`, 'success')
    location.hash = '#/'
  } catch (err) {
    peerActionError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    joiningInviteId.value = ''
  }
}
</script>

<template>
  <div class="messenger-view">
    <section class="messenger-page container">
      <div class="messenger-head">
        <div>
          <span class="eyebrow"><MessagesSquare :size="13" /> Nostr Messenger</span>
          <h1 class="page-title">Encrypted messages <span class="grad-text">&amp; room invites.</span></h1>
          <p class="page-lead">
            Direct messages are NIP-04 encrypted (kind 4) between Nostr public keys, with a contact list synced as a
            kind-3 event. Call a contact directly — a generated strong password and private call invite travel inside the
            encrypted DM and open their call screen when they are online — or invite buyers to a private WebRTC room.
          </p>
        </div>
        <div class="messenger-stats">
          <span class="stat-chip"><Users :size="13" /> <strong>{{ contacts.length }}</strong> contact{{ contacts.length === 1 ? '' : 's' }}</span>
          <span class="stat-chip"><MessageSquare :size="13" /> <strong>{{ conversations.length }}</strong> conversation{{ conversations.length === 1 ? '' : 's' }}</span>
          <span v-if="messengerService.totalUnread() > 0" class="stat-chip unread-chip">
            <span class="unread-dot"></span> {{ messengerService.totalUnread() }} unread
          </span>
        </div>
      </div>

      <div class="messenger-shell panel">
        <!-- Sidebar: contacts + conversations -->
        <aside class="sidebar">
          <form class="contact-form" @submit.prevent="addContact">
            <div class="section-title"><Users :size="15" /> Add contact</div>
            <input
              v-model="contactInput"
              id="contact-key-input"
              class="input contact-key-input"
              placeholder="npub1… or hex public key"
              autocomplete="off"
            />
            <input
              v-model="contactName"
              id="contact-name-input"
              class="input contact-name-input"
              placeholder="Name (optional)"
              maxlength="32"
              autocomplete="off"
            />
            <button type="submit" class="btn btn-primary btn-sm add-contact-btn" :disabled="addingContact">
              <LoaderCircle v-if="addingContact" :size="14" class="spin" />
              <UserPlus v-else :size="14" />
              Add contact
            </button>
            <p class="field-hint">Contacts are stored locally and published as your NIP-02 kind-3 contact list.</p>
            <div v-if="contactError" class="banner banner-error">
              <CircleX :size="15" />
              <span>{{ contactError }}</span>
            </div>
          </form>

          <div class="sidebar-section">
            <div class="section-title"><Users :size="15" /> Contacts <span class="count-pill">{{ contacts.length }}</span></div>
            <div v-if="!contacts.length" class="sidebar-empty">
              No contacts yet — add an npub above or message a seller from a store/cart.
            </div>
            <div v-else class="contact-list">
              <div v-for="contact in contacts" :key="contact.pubkey" class="contact-row">
                <button
                  type="button"
                  class="contact-item"
                  :class="{ active: activePeer === contact.pubkey }"
                  @click="selectPeer(contact.pubkey)"
                >
                  <span class="avatar" :style="{ background: avatarBg(contact.name || contact.npub) }">
                    {{ initial(contact.name || contact.npub) }}
                  </span>
                  <span class="item-text">
                    <strong>{{ contact.name || shortNpubLabel(contact.npub) }}</strong>
                    <small class="mono">{{ shortNpubLabel(contact.npub) }}</small>
                  </span>
                  <span v-if="messengerService.unreadFor(contact.pubkey) > 0" class="unread-badge">
                    {{ messengerService.unreadFor(contact.pubkey) }}
                  </span>
                </button>
                <button
                  type="button"
                  class="icon-btn contact-remove-btn"
                  :aria-label="`Remove contact ${contact.name || contact.npub}`"
                  title="Remove contact"
                  @click="removeContact(contact)"
                >
                  <Trash2 :size="14" />
                </button>
              </div>
            </div>
          </div>

          <div class="sidebar-section">
            <div class="section-title">
              <MessageSquare :size="15" /> Conversations <span class="count-pill">{{ conversations.length }}</span>
            </div>
            <div v-if="loading && conversations.length === 0" class="sidebar-empty">
              <LoaderCircle :size="14" class="spin" /> Listening for encrypted DMs…
            </div>
            <div v-else-if="!conversations.length" class="sidebar-empty">
              No conversations yet. Start a chat with a contact or send a message to a seller.
            </div>
            <div v-else class="conversation-list">
              <button
                v-for="conversation in conversations"
                :key="conversation.peerPubkey"
                type="button"
                class="conversation-item"
                :class="{ active: activePeer === conversation.peerPubkey }"
                @click="selectPeer(conversation.peerPubkey)"
              >
                <span class="avatar" :style="{ background: avatarBg(conversation.name) }">
                  {{ initial(conversation.name) }}
                </span>
                <span class="item-text">
                  <strong>{{ conversation.name }}</strong>
                  <small
                    :class="{
                      'invite-preview': conversation.lastMessage.kind === 'invite',
                      'location-preview': conversation.lastMessage.kind === 'location',
                    }"
                  >
                    <component
                      v-if="conversation.lastMessage.kind === 'invite'"
                      :is="conversation.lastMessage.invite?.purpose === 'call' ? Phone : LockKeyhole"
                      :size="11"
                    />
                    <MapPin v-if="conversation.lastMessage.kind === 'location'" :size="11" />
                    {{ previewFor(conversation.lastMessage) }}
                  </small>
                </span>
                <span class="item-side">
                  <time class="item-time">{{ formatListTime(conversation.lastTs) }}</time>
                  <span v-if="conversation.unread > 0" class="unread-badge">{{ conversation.unread }}</span>
                </span>
              </button>
            </div>
          </div>
        </aside>

        <!-- Thread -->
        <main class="thread">
          <template v-if="!activePeer">
            <div class="thread-empty">
              <span class="thread-empty-icon"><MessagesSquare :size="30" /></span>
              <h3>Select a contact or conversation</h3>
              <p>
                Messages are encrypted end-to-end between Nostr keys with NIP-04 and delivered through relays. Add a
                contact with their <code class="inline-code">npub</code> to start chatting, or open Messenger from a
                store order or the Cart.
              </p>
            </div>
          </template>

          <template v-else>
            <header class="thread-head">
              <div class="peer-info">
                <span class="avatar" :style="{ background: avatarBg(activeName) }">{{ initial(activeName) }}</span>
                <div class="peer-text">
                  <strong class="peer-name">{{ activeName }}</strong>
                  <span class="peer-npub mono">{{ activeNpub }}</span>
                </div>
                <span class="badge badge-green dm-badge"><ShieldCheck :size="12" /> NIP-04 encrypted</span>
              </div>
              <div class="thread-actions">
                <button
                  v-if="!currentContact"
                  type="button"
                  class="btn btn-outline btn-sm add-active-contact-btn"
                  @click="addActiveToContacts"
                >
                  <UserPlus :size="14" /> Add contact
                </button>
                <button
                  type="button"
                  class="btn btn-outline btn-sm call-audio-btn"
                  :disabled="startingCall"
                  title="Start an audio call (generated password sent via encrypted Nostr DM)"
                  @click="startCall('audio')"
                >
                  <Phone :size="14" /> Audio call
                </button>
                <button
                  type="button"
                  class="btn btn-soft btn-sm call-video-btn"
                  :disabled="startingCall"
                  title="Start a video call (generated password sent via encrypted Nostr DM)"
                  @click="startCall('video')"
                >
                  <Video :size="14" /> Video call
                </button>
                <button
                  type="button"
                  class="btn btn-sm share-location-btn"
                  :class="sharingLocation ? 'btn-primary is-on' : 'btn-soft'"
                  :disabled="locationStarting"
                  data-testid="share-location-btn"
                  :title="sharingLocation ? 'Stop sharing your live location' : 'Share your live location in real time (encrypted NIP-04 DM)'"
                  @click="toggleLocationShare"
                >
                  <LoaderCircle v-if="locationStarting" :size="14" class="spin" />
                  <MapPin v-else :size="14" />
                  {{ locationStarting ? 'Locating…' : sharingLocation ? 'Stop live location' : 'Share live location' }}
                </button>
                <button type="button" class="btn btn-soft btn-sm invite-btn" @click="openInviteModal">
                  <Radio :size="14" /> Invite to WebRTC room
                </button>
              </div>
            </header>

            <div v-if="peerActionError" class="banner banner-error peer-error">
              <CircleX :size="16" />
              <span>{{ peerActionError }}</span>
            </div>

            <div ref="threadEl" class="thread-messages">
              <div v-if="!threadMessages.length" class="thread-intro">
                <span class="thread-intro-icon"><KeyRound :size="22" /></span>
                <h4>No messages with {{ activeName }} yet</h4>
                <p>
                  Say hello, share your live location in real time, or invite them to a private WebRTC room — every
                  message and update travels encrypted inside NIP-04 DMs.
                </p>
              </div>
              <div
                v-for="message in threadMessages"
                :key="
                  message.kind === 'location' && message.location
                    ? `loc-${message.fromMe ? 'self' : 'peer'}-${message.location.sessionId}`
                    : message.id
                "
                class="msg-row"
                :class="{ self: message.fromMe }"
              >
                <span v-if="!message.fromMe" class="avatar msg-avatar" :style="{ background: avatarBg(activeName) }">
                  {{ initial(activeName) }}
                </span>
                <div class="msg-content">
                  <div class="msg-meta">
                    <span>{{ message.fromMe ? 'You' : activeName }}</span>
                    <span>{{ formatClock(message.ts) }}</span>
                    <span v-if="message.status !== 'sent'" class="msg-status" :class="message.status">
                      {{ message.status === 'sending' ? 'sending…' : 'failed' }}
                    </span>
                  </div>

                  <div v-if="message.kind === 'invite' && message.invite" class="invite-card">
                    <div class="invite-top">
                      <span class="invite-icon">
                        <component :is="message.invite.purpose === 'call' ? Phone : LockKeyhole" :size="16" />
                      </span>
                      <div>
                        <strong>{{ message.invite.purpose === 'call' ? 'WebRTC call' : 'WebRTC room invitation' }}</strong>
                        <span class="invite-sub">
                          {{ message.invite.purpose === 'call' ? 'Private call · strong password' : 'Private room · generated strong password' }}
                        </span>
                      </div>
                    </div>
                    <div class="invite-title">{{ message.invite.title }}</div>
                    <div class="invite-meta">
                      Host: {{ message.invite.hostName }}
                      <template v-if="message.invite.purpose === 'call'">
                        · {{ message.invite.media === 'audio' ? 'Audio' : 'Video' }} call
                      </template>
                      · <span class="mono">{{ message.invite.roomId }}</span>
                    </div>
                    <p class="invite-note">
                      <template v-if="message.invite.purpose === 'call'">
                        The generated call password is delivered inside this NIP-04 encrypted DM. If you were online,
                        the incoming call screen opened automatically; you can also join here while the private room is
                        still live.
                      </template>
                      <template v-else>
                        The room password is delivered inside this NIP-04 encrypted DM. Joining decrypts the host's offer
                        locally in your browser.
                      </template>
                    </p>
                    <div class="invite-actions">
                      <button
                        v-if="!message.fromMe"
                        type="button"
                        class="btn btn-primary btn-sm invite-join-btn"
                        :disabled="joiningInviteId === message.id"
                        @click="joinInvite(message)"
                      >
                        <LoaderCircle v-if="joiningInviteId === message.id" :size="14" class="spin" />
                        <LogIn v-else :size="14" />
                        {{
                          joiningInviteId === message.id
                            ? message.invite.purpose === 'call'
                              ? 'Joining call…'
                              : 'Joining private room…'
                            : message.invite.purpose === 'call'
                              ? 'Join call'
                              : 'Join private room'
                        }}
                      </button>
                      <span v-else class="badge badge-green">
                        <Check :size="12" />
                        {{ message.invite.purpose === 'call' ? 'Call invitation sent' : 'Invitation sent' }}
                      </span>
                    </div>
                  </div>

                  <div
                    v-else-if="message.kind === 'location' && message.location"
                    class="location-card"
                    :class="{ ended: !message.location.active, self: message.fromMe }"
                    data-testid="location-card"
                    :data-session-id="message.location.sessionId"
                    :data-active="String(message.location.active)"
                    :data-lat="message.location.lat"
                    :data-lng="message.location.lng"
                  >
                    <div class="location-card-head">
                      <span class="location-icon"><MapPin :size="16" /></span>
                      <div class="location-title">
                        <strong>
                          {{
                            message.location.active
                              ? message.fromMe
                                ? 'You are sharing live location'
                                : `${activeName} is sharing live location`
                              : 'Live location ended'
                          }}
                        </strong>
                        <span class="location-status">
                          <template v-if="message.location.active">
                            <span class="location-live-dot"></span> Live · updates in real time
                          </template>
                          <template v-else>Sharing stopped</template>
                          · {{ formatLocationTime(message.location.updatedAt) }}
                        </span>
                      </div>
                      <span v-if="message.location.active" class="badge badge-green">
                        <span class="location-live-dot"></span> Live
                      </span>
                      <span v-else class="badge">Ended</span>
                    </div>
                    <div class="location-map-holder" data-testid="location-map">
                      <OsmMap
                        :points="locationPoints(message.location, message.fromMe)"
                        :fit="true"
                        height="190px"
                        :aria-label="`OpenStreetMap live location shared by ${message.fromMe ? 'you' : activeName}`"
                      />
                    </div>
                    <div class="location-meta">
                      <span class="mono">{{ formatCoords(message.location) }}</span>
                      <span v-if="message.location.accuracy !== undefined" class="mono">
                        ±{{ Math.round(message.location.accuracy) }} m
                      </span>
                      <span v-if="message.location.label">{{ message.location.label }}</span>
                    </div>
                    <div v-if="message.fromMe && message.location.active" class="location-actions">
                      <button
                        type="button"
                        class="btn btn-outline btn-sm"
                        data-testid="location-card-stop-btn"
                        :disabled="locationStarting"
                        @click="stopLocationShare"
                      >
                        <CircleX :size="14" /> Stop sharing
                      </button>
                    </div>
                  </div>

                  <div v-else class="msg-bubble">{{ message.text }}</div>
                </div>
              </div>
            </div>

            <form class="composer" @submit.prevent="submitMessage">
              <textarea
                v-model="draft"
                class="textarea messenger-input"
                rows="1"
                maxlength="4000"
                placeholder="Write an encrypted Nostr DM…"
                aria-label="Message"
                @keydown.enter.exact.prevent="submitMessage"
              ></textarea>
              <button
                type="submit"
                class="btn btn-primary send-message-btn"
                :disabled="sending || !draft.trim()"
              >
                <LoaderCircle v-if="sending" :size="16" class="spin" />
                <Send v-else :size="16" />
                Send
              </button>
            </form>
          </template>
        </main>
      </div>
    </section>

    <BaseModal
      v-if="showInvite"
      title="Invite to a WebRTC room"
      :subtitle="`Send a private room invitation to ${activeName || 'this contact'} as an encrypted NIP-04 DM.`"
      size="lg"
      :close-disabled="inviteSubmitting"
      @close="showInvite = false"
    >
      <div v-if="activeGuestSession" class="banner banner-error">
        <CircleX :size="16" />
        <span>Leave your current guest session before inviting someone to a room.</span>
      </div>
      <template v-else-if="activeHostRoom">
        <div v-if="inviteReusesRoom" class="banner banner-info">
          <ShieldCheck :size="16" />
          <span>
            You are already hosting <strong>{{ activeHostRoom.state.title }}</strong>. This invitation reuses your
            active private room and its password.
          </span>
        </div>
        <div v-else class="banner banner-amber">
          <CircleX :size="16" />
          <span>
            Your current room is public. Close it to create a password-protected invite room, or share the public room
            from your store page.
          </span>
        </div>
      </template>
      <template v-else>
        <label class="field">
          <span class="field-label">Room title</span>
          <input v-model="inviteForm.title" class="input invite-title-input" maxlength="80" placeholder="Private room" />
        </label>

        <div class="form-grid two">
          <label class="field">
            <span class="field-label">Room mode</span>
            <select v-model="inviteForm.mode" class="input">
              <option value="duplex">{{ MODE_LABELS.duplex }} (duplex)</option>
              <option value="broadcast">{{ MODE_LABELS.broadcast }} (broadcast)</option>
              <option value="relay">{{ MODE_LABELS.relay }} (relay)</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">Your display name</span>
            <input v-model="inviteForm.hostName" class="input" maxlength="32" placeholder="Host" />
          </label>
        </div>

        <div class="field">
          <span class="field-label">Media capabilities</span>
          <div class="chips-row">
            <label class="check-chip"><input v-model="inviteForm.video" type="checkbox" /> <Video :size="14" /> Video</label>
            <label class="check-chip"><input v-model="inviteForm.audio" type="checkbox" /> <Mic :size="14" /> Audio</label>
            <label class="check-chip"><input v-model="inviteForm.data" type="checkbox" /> <MessageSquare :size="14" /> Data (chat + files)</label>
          </div>
        </div>

        <div class="field">
          <span class="field-label">Open offer slots</span>
          <div class="slots-row invite-slots">
            <button
              v-for="n in 6"
              :key="n"
              type="button"
              class="slot-btn"
              :class="{ active: inviteForm.poolSize === n }"
              @click="inviteForm.poolSize = n"
            >
              {{ n }}
            </button>
          </div>
        </div>

        <div class="field">
          <span class="field-label">Generated strong room password</span>
          <div class="invite-password-row">
            <div class="input-wrap">
              <input
                id="invite-password"
                v-model="inviteForm.password"
                class="input mono"
                :type="invitePasswordVisible ? 'text' : 'password'"
                autocomplete="off"
                spellcheck="false"
              />
              <button
                type="button"
                class="input-addon"
                :aria-label="invitePasswordVisible ? 'Hide password' : 'Show password'"
                @click="invitePasswordVisible = !invitePasswordVisible"
              >
                <component :is="invitePasswordVisible ? EyeOff : Eye" :size="16" />
              </button>
            </div>
            <button type="button" class="btn btn-outline btn-sm regen-password-btn" @click="regenerateInvitePassword">
              <RefreshCw :size="14" /> Regenerate
            </button>
            <button type="button" class="btn btn-outline btn-sm copy-password-btn" @click="copyInvitePassword">
              <component :is="inviteCopied ? Check : Copy" :size="14" /> Copy
            </button>
          </div>
          <p class="field-hint">
            Creates an invite-only private WebRTC room (never listed in WebRTC rooms): P2P offers, answers and signals are
            encrypted with AES-256-GCM using a key derived from this password (PBKDF2-SHA-256). Only the invitee
            receives the password, inside the NIP-04 encrypted DM.
          </p>
        </div>
      </template>

      <div v-if="inviteError" class="banner banner-error">
        <CircleX :size="16" />
        <span>{{ inviteError }}</span>
      </div>

      <template #footer>
        <button type="button" class="btn btn-ghost" :disabled="inviteSubmitting" @click="showInvite = false">
          Cancel
        </button>
        <button
          type="button"
          class="btn btn-primary send-invite-btn"
          :disabled="inviteSubmitting || !!activeGuestSession || (!!activeHostRoom && !inviteReusesRoom)"
          @click="submitInvite"
        >
          <LoaderCircle v-if="inviteSubmitting" :size="16" class="spin" />
          <Radio v-else :size="16" />
          <span>
            {{
              inviteSubmitting
                ? 'Creating room & sending…'
                : inviteReusesRoom
                  ? 'Send invitation'
                  : 'Create room & send invite'
            }}
          </span>
        </button>
      </template>
    </BaseModal>
  </div>
</template>

<style scoped>
.messenger-view {
  padding-bottom: 64px;
}
.messenger-page {
  padding-top: 30px;
}
.messenger-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
.page-title {
  margin-top: 10px;
  font-size: clamp(26px, 3.2vw, 38px);
  line-height: 1.1;
  letter-spacing: -0.03em;
  font-weight: 800;
}
.grad-text {
  background: var(--accent-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.page-lead {
  margin-top: 10px;
  max-width: 780px;
  color: var(--text-soft);
  font-size: 14px;
  line-height: 1.6;
}
.messenger-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.stat-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 99px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--muted);
  font-size: 12px;
}
.stat-chip strong {
  color: var(--text);
}
.unread-chip {
  border-color: rgba(139, 124, 255, 0.35);
  color: #dcd6ff;
}
.unread-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}
.messenger-shell {
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr);
  min-height: 560px;
  height: min(720px, calc(100vh - 235px));
  overflow: hidden;
  border-radius: 20px;
}
.sidebar {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px;
  border-right: 1px solid var(--border);
  overflow-y: auto;
  min-height: 0;
}
.section-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--text);
}
.section-title svg {
  color: var(--accent-2);
}
.count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 20px;
  padding: 0 6px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--muted);
  font-size: 11px;
  font-weight: 700;
}
.contact-form {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.025);
}
.contact-form .input {
  height: 36px;
  font-size: 12.5px;
}
.add-contact-btn {
  align-self: flex-start;
  margin-top: 2px;
}
.sidebar-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sidebar-empty {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 11px;
  border-radius: 11px;
  border: 1px dashed var(--border);
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}
.contact-list,
.conversation-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.contact-row {
  display: flex;
  align-items: center;
  gap: 2px;
}
.contact-item,
.conversation-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-width: 0;
  padding: 8px 9px;
  border-radius: 11px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  text-align: left;
  transition:
    background 0.14s ease,
    border-color 0.14s ease;
}
.contact-item {
  flex: 1;
}
.contact-item:hover,
.conversation-item:hover {
  background: rgba(255, 255, 255, 0.055);
}
.contact-item.active,
.conversation-item.active {
  background: rgba(139, 124, 255, 0.14);
  border-color: rgba(139, 124, 255, 0.3);
}
.contact-remove-btn {
  width: 28px;
  height: 28px;
  flex: none;
  opacity: 0.55;
}
.contact-remove-btn:hover {
  opacity: 1;
  color: var(--red);
}
.avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 11px;
  color: #07101f;
  font-size: 13px;
  font-weight: 800;
  flex: none;
}
.item-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
  gap: 1px;
}
.item-text strong {
  font-size: 12.5px;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item-text small {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item-text small.invite-preview {
  color: #c4b5fd;
}
.item-text small.location-preview {
  color: #99f6e4;
}
.item-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  flex: none;
}
.item-time {
  font-size: 10px;
  color: var(--faint);
  white-space: nowrap;
}
.unread-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 99px;
  background: var(--accent-grad);
  color: #07101f;
  font-size: 10.5px;
  font-weight: 800;
}

/* Thread */
.thread {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: rgba(5, 9, 17, 0.25);
}
.thread-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 10px;
  padding: 40px 28px;
  flex: 1;
}
.thread-empty-icon,
.thread-intro-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 60px;
  height: 60px;
  border-radius: 18px;
  background: rgba(139, 124, 255, 0.14);
  color: #cfc8ff;
}
.thread-empty h3 {
  font-size: 18px;
  font-weight: 700;
}
.thread-empty p,
.thread-intro p {
  max-width: 440px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}
.thread-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  flex: none;
}
.peer-info {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}
.peer-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.peer-name {
  font-size: 14px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.peer-npub {
  font-size: 10.5px;
  color: var(--faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 340px;
}
.dm-badge {
  flex: none;
}
.thread-actions {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}
.peer-error {
  margin: 10px 14px 0;
}
.thread-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 16px 10px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.thread-intro {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 8px;
  margin: auto 0;
  padding: 26px 12px;
}
.thread-intro-icon {
  width: 46px;
  height: 46px;
  border-radius: 14px;
}
.thread-intro h4 {
  font-size: 15px;
  font-weight: 700;
}
.msg-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  max-width: 82%;
}
.msg-row.self {
  align-self: flex-end;
  flex-direction: row-reverse;
}
.msg-avatar {
  width: 28px;
  height: 28px;
  border-radius: 9px;
  font-size: 11.5px;
  margin-bottom: 2px;
}
.msg-content {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.msg-row.self .msg-content {
  align-items: flex-end;
}
.msg-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 10.5px;
  color: var(--faint);
}
.msg-status.sending {
  color: var(--amber);
}
.msg-status.failed {
  color: var(--red);
}
.msg-bubble {
  padding: 9px 12px;
  border-radius: 14px 14px 14px 4px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.055);
  color: var(--text);
  font-size: 13.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.msg-row.self .msg-bubble {
  border-radius: 14px 14px 4px 14px;
  border-color: rgba(139, 124, 255, 0.34);
  background: rgba(139, 124, 255, 0.18);
  color: #f1efff;
}
.invite-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 340px;
  max-width: 100%;
  padding: 13px;
  border-radius: 15px;
  border: 1px solid rgba(139, 124, 255, 0.36);
  background:
    radial-gradient(120% 90% at 0% 0%, rgba(139, 124, 255, 0.16), transparent 55%),
    rgba(12, 20, 36, 0.85);
}
.invite-top {
  display: flex;
  align-items: center;
  gap: 9px;
}
.invite-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(139, 124, 255, 0.2);
  color: #d9d3ff;
  flex: none;
}
.invite-top > div {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.invite-top strong {
  font-size: 12.5px;
  font-weight: 700;
}
.invite-sub {
  font-size: 10.5px;
  color: var(--muted);
}
.invite-title {
  font-size: 15px;
  font-weight: 720;
  letter-spacing: -0.01em;
}
.invite-meta {
  font-size: 11px;
  color: var(--muted);
}
.invite-note {
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--muted);
}
.invite-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 3px;
}
.location-preview {
  color: #99f6e4;
}
.location-card {
  display: flex;
  flex-direction: column;
  gap: 9px;
  width: min(390px, 100%);
  padding: 12px;
  border-radius: 15px;
  border: 1px solid rgba(34, 211, 238, 0.32);
  background:
    radial-gradient(120% 90% at 0% 0%, rgba(34, 211, 238, 0.12), transparent 55%),
    rgba(12, 20, 36, 0.88);
}
.location-card.ended {
  border-color: var(--border);
  background: rgba(12, 20, 36, 0.72);
  opacity: 0.92;
}
.location-card-head {
  display: flex;
  align-items: center;
  gap: 9px;
}
.location-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(34, 211, 238, 0.16);
  color: #a5f3fc;
  flex: none;
}
.location-card.ended .location-icon {
  background: rgba(148, 163, 184, 0.12);
  color: var(--muted);
}
.location-title {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}
.location-title strong {
  font-size: 12.5px;
  font-weight: 700;
}
.location-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  font-size: 10.5px;
  color: var(--muted);
}
.location-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.16);
  display: inline-block;
  animation: locPulse 1.8s ease-in-out infinite;
}
@keyframes locPulse {
  50% {
    box-shadow: 0 0 0 5px rgba(52, 211, 153, 0.05);
  }
}
.location-map-holder {
  border-radius: 12px;
  overflow: hidden;
}
.location-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: var(--muted);
}
.location-actions {
  display: flex;
  justify-content: flex-end;
}
.share-location-btn.is-on {
  box-shadow: 0 0 0 2px rgba(52, 211, 153, 0.25);
}
.composer {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 12px 14px;
  border-top: 1px solid var(--border);
  flex: none;
}
.messenger-input {
  flex: 1;
  min-height: 40px;
  max-height: 130px;
  resize: none;
  font-size: 13.5px;
  line-height: 1.45;
  padding: 10px 12px;
}
.send-message-btn {
  flex: none;
  height: 40px;
}

/* Invite modal */
.form-grid.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.slots-row {
  display: flex;
  gap: 6px;
}
.slot-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 38px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-soft);
  font-size: 13px;
  font-weight: 700;
}
.slot-btn.active {
  border-color: rgba(139, 124, 255, 0.65);
  background: rgba(139, 124, 255, 0.2);
  color: #ebe7ff;
}
.invite-password-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.invite-password-row .input-wrap {
  flex: 1;
  min-width: 180px;
}
@media (max-width: 820px) {
  .messenger-shell {
    grid-template-columns: 1fr;
    height: auto;
    min-height: 0;
  }
  .sidebar {
    border-right: 0;
    border-bottom: 1px solid var(--border);
    max-height: 360px;
  }
  .thread {
    min-height: 480px;
  }
  .msg-row {
    max-width: 94%;
  }
  .form-grid.two {
    grid-template-columns: 1fr;
  }
}
</style>
