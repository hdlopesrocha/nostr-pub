<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  Bitcoin,
  Check,
  CircleCheck,
  CircleX,
  Copy,
  Flag,
  Heart,
  Image as ImageIcon,
  LoaderCircle,
  MessageSquare,
  Mic,
  Music,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Users,
  Wallet,
  X,
} from '@lucide/vue'
import AudioConversationPanel from './AudioConversationPanel.vue'
import ProfileAvatar from './ProfileAvatar.vue'
import SocialMediaAttachment from './SocialMediaAttachment.vue'
import PlatformReportModal from './PlatformReportModal.vue'
import { app } from '../lib/app'
import { audioService } from '../lib/audioService'
import { donationService, type DonationRecord } from '../lib/donationService'
import { formatDonationBtc, formatDonationSats, type DonationStatus } from '../lib/donationProtocol'
import { profileService } from '../lib/profileService'
import { socialService, type SocialMediaUploadInput } from '../lib/socialService'
import type { SocialPostRecord, SocialRadioInfo } from '../lib/socialProtocol'
import { buildRoomInvite } from '../lib/messengerProtocol'
import { nostr, LS_KEYS, loadStoredName } from '../lib/nostr'
import { deriveIdentityEscrowWallet, isValidBitcoinAddress, type EscrowNetwork } from '../lib/escrowBitcoin'
import { shortNpub } from '../lib/protocol'
import { describeError, toast } from '../lib/ui'

const me = computed(() => nostr.pubkey.value)
const myNpub = computed(() => nostr.npub.value)
const posts = computed(() => socialService.rootPosts())
const radioStations = computed(() => socialService.radioStations())
const loading = computed(() => socialService.loading.value)

const activeReplyId = ref('')
const replyText = ref('')
const replyImages = ref<SocialMediaUploadInput[]>([])
const replyBusy = ref('')

const title = ref('')
const body = ref('')
const hashtagsInput = ref('')
const postImages = ref<SocialMediaUploadInput[]>([])
const postMusic = ref<SocialMediaUploadInput | null>(null)
const musicTitle = ref('')
const musicArtist = ref('')
const publishing = ref(false)
const composerError = ref('')
const acceptDonations = ref(false)
const donationNetwork = ref<EscrowNetwork>('mainnet')
const donationAddress = ref('')

const radioTitle = ref('')
const radioDescription = ref('')
const radioBusy = ref(false)
const activeRadio = ref<SocialRadioInfo | null>(null)
const joiningRoomKey = ref('')
const expandedAudioPostId = ref('')
const platformReportTarget = ref<{
  targetType: 'post' | 'profile'
  targetId: string
  targetPubkey?: string
  targetLabel: string
} | null>(null)

function openPlatformReport(post: SocialPostRecord): void {
  platformReportTarget.value = {
    targetType: 'post',
    targetId: post.eventId,
    targetPubkey: post.payload.authorPubkey,
    targetLabel: post.payload.title || post.payload.body.slice(0, 60) || 'post',
  }
}

function openPlatformProfileReport(post: SocialPostRecord): void {
  const pk = post.payload.authorPubkey
  platformReportTarget.value = {
    targetType: 'profile',
    targetId: pk,
    targetPubkey: pk,
    targetLabel: `profile ${displayName(pk)}`,
  }
}

const donationFormPostId = ref('')
const donationAmount = ref('1000')
const donationDonorName = ref('')
const donationBusyPostId = ref('')
const donationErrors = reactive<Record<string, string>>({})
const txidInputs = reactive<Record<string, string>>({})
const copiedValue = ref('')
const donationOnlyFilter = reactive<Record<string, boolean>>({})
const replyCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const post of socialService.posts.value) {
    if (post.payload.replyTo) {
      const rootId = socialService.rootIdFor(post)
      counts.set(rootId, (counts.get(rootId) ?? 0) + 1)
    }
  }
  return counts
})

const derivedDonationAddress = computed(() => {
  if (!me.value) return ''
  try {
    return deriveIdentityEscrowWallet(nostr.getSecretKeyHex(), me.value, donationNetwork.value).address
  } catch {
    return ''
  }
})

watch(
  derivedDonationAddress,
  (address) => {
    if (address && !donationAddress.value) donationAddress.value = address
  },
  { immediate: true },
)

watch(
  () => donationNetwork.value,
  () => {
    // Recompute the default self-custodial address when the donor enables a testnet/local address.
    if (acceptDonations.value && derivedDonationAddress.value) donationAddress.value = derivedDonationAddress.value
  },
)

watch(
  () => {
    const ids = [me.value]
    for (const post of socialService.rootPosts()) {
      ids.push(post.payload.authorPubkey)
      for (const reply of socialService.repliesFor(post.eventId)) ids.push(reply.payload.authorPubkey)
      for (const d of donationService.donationsFor(post.eventId)) ids.push(d.payload.donorPubkey)
    }
    return ids.filter(Boolean)
  },
  (ids) => profileService.ensureProfiles(ids),
  { immediate: true },
)

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
    reader.readAsDataURL(file)
  })
}

async function fileToUpload(file: File, type: 'image' | 'audio'): Promise<SocialMediaUploadInput> {
  const max = type === 'image' ? 2_500_000 : 4_000_000
  if (file.size > max) {
    throw new Error(`“${file.name}” is too large (max ${(max / 1_000_000).toFixed(1)} MB for Nostr relay chunks)`)
  }
  if (type === 'image' && !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
    throw new Error('Only PNG, JPEG, WebP or GIF images are supported')
  }
  if (type === 'audio' && !/^audio\/(mpeg|ogg|wav|mp4|webm|aac|flac)$/.test(file.type)) {
    throw new Error('Only MP3, OGG, WAV, MP4/M4A, WebM, AAC or FLAC audio are supported')
  }
  const dataUrl = await readFileAsDataUrl(file)
  return { dataUrl, name: file.name, mime: file.type, size: file.size, type }
}

async function onPickImages(event: Event, target: 'post' | 'reply'): Promise<void> {
  composerError.value = ''
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  try {
    for (const file of files.slice(0, 6)) {
      const upload = await fileToUpload(file, 'image')
      if (target === 'post') {
        if (postImages.value.length < 6) postImages.value.push(upload)
      } else if (replyImages.value.length < 6) {
        replyImages.value.push(upload)
      }
    }
  } catch (err) {
    composerError.value = describeError(err)
  }
  input.value = ''
}

async function onPickMusic(event: Event): Promise<void> {
  composerError.value = ''
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) {
    try {
      postMusic.value = await fileToUpload(file, 'audio')
    } catch (err) {
      composerError.value = describeError(err)
    }
  }
  input.value = ''
}

function parseHashtags(): string[] {
  return hashtagsInput.value
    .split(/[\s,]+/)
    .map((tag) => tag.replace(/^#/, '').toLowerCase())
    .filter((tag) => /^[a-z0-9_-]{1,32}$/.test(tag))
    .slice(0, 10)
}

async function publishPost(): Promise<void> {
  if (publishing.value) return
  composerError.value = ''
  if (!body.value.trim() && !postImages.value.length && !postMusic.value) {
    composerError.value = 'Write something, add images, or attach music'
    return
  }
  if (acceptDonations.value && !isValidBitcoinAddress(donationAddress.value.trim(), donationNetwork.value)) {
    composerError.value = `Enter a valid ${donationNetwork.value} Bitcoin donation address`
    return
  }
  publishing.value = true
  try {
    await socialService.publishPost({
      title: title.value,
      body: body.value,
      hashtags: parseHashtags(),
      images: postImages.value,
      ...(postMusic.value
        ? { music: postMusic.value, musicTitle: musicTitle.value, musicArtist: musicArtist.value }
        : {}),
      ...(acceptDonations.value
        ? { donation: { address: donationAddress.value.trim(), network: donationNetwork.value } }
        : {}),
    })
    title.value = ''
    body.value = ''
    hashtagsInput.value = ''
    postImages.value = []
    postMusic.value = null
    musicTitle.value = ''
    musicArtist.value = ''
    acceptDonations.value = false
    toast('Post published to Nostr relays', 'success')
  } catch (err) {
    composerError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    publishing.value = false
  }
}

async function publishReply(parent: SocialPostRecord): Promise<void> {
  if (replyBusy.value) return
  composerError.value = ''
  if (!replyText.value.trim() && !replyImages.value.length) {
    composerError.value = 'Write a reply or attach an image'
    return
  }
  replyBusy.value = parent.eventId
  try {
    await socialService.publishReply(parent, { body: replyText.value, images: replyImages.value })
    replyText.value = ''
    replyImages.value = []
    activeReplyId.value = ''
    toast('Reply published to Nostr', 'success')
  } catch (err) {
    composerError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    replyBusy.value = ''
  }
}

function openReply(post: SocialPostRecord): void {
  activeReplyId.value = activeReplyId.value === post.eventId ? '' : post.eventId
  replyText.value = ''
  replyImages.value = []
}

function formatWhen(ts: number): string {
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function displayName(pubkey: string, fallback = ''): string {
  return profileService.displayName(pubkey, fallback || shortNpub(pubkey, 12, 5))
}

function hasAudioConversation(post: SocialPostRecord): boolean {
  return audioService.roomsForPost(post.eventId, { includeEnded: false }).length > 0
}

function latestAudioEnded(post: SocialPostRecord): boolean {
  const all = audioService.roomsForPost(post.eventId, { includeEnded: true })
  return all.length > 0 && !all.some((r) => r.live)
}

function donationConfigFor(post: SocialPostRecord) {
  return donationService.configFor(post.eventId)
}

function donationStatusLabel(status: DonationStatus): string {
  if (status === 'confirmed') return 'Confirmed'
  if (status === 'detected') return 'Payment detected'
  if (status === 'confirming') return 'Confirming'
  if (status === 'failed') return 'Failed'
  if (status === 'expired') return 'Expired'
  return 'Awaiting payment'
}

function donationStatusClass(status: DonationStatus): string {
  if (status === 'confirmed') return 'badge-green'
  if (status === 'failed') return 'badge-red'
  if (status === 'expired') return 'badge'
  if (status === 'pending') return 'badge-amber'
  return 'badge-cyan'
}

function toggleDonationFilter(post: SocialPostRecord): void {
  donationOnlyFilter[post.eventId] = !donationOnlyFilter[post.eventId]
}

function openDonationForm(post: SocialPostRecord): void {
  const id = post.eventId
  donationErrors[id] = ''
  if (donationFormPostId.value === id) {
    donationFormPostId.value = ''
    return
  }
  donationFormPostId.value = id
  donationAmount.value = donationAmount.value || '1000'
  donationDonorName.value = post.payload.authorPubkey === me.value ? (loadStoredName(LS_KEYS.hostName, '') || '') : (loadStoredName(LS_KEYS.guestName, '') || '')
}

async function enableDonations(post: SocialPostRecord): Promise<void> {
  const id = post.eventId
  donationErrors[id] = ''
  try {
    const address = donationAddress.value.trim() || derivedDonationAddress.value
    const network = donationNetwork.value
    if (!isValidBitcoinAddress(address, network)) throw new Error(`Enter a valid ${network} Bitcoin donation address`)
    await donationService.setPostDonationConfig(id, { address, network })
    toast('Bitcoin donations enabled for this post', 'success')
  } catch (err) {
    donationErrors[id] = describeError(err)
    toast(donationErrors[id], 'error')
  }
}

async function createDonation(post: SocialPostRecord): Promise<void> {
  const id = post.eventId
  if (donationBusyPostId.value) return
  donationErrors[id] = ''
  const amount = Number(donationAmount.value)
  if (!Number.isInteger(amount) || amount <= 0) {
    donationErrors[id] = 'Enter a positive whole number of satoshis'
    return
  }
  donationBusyPostId.value = id
  try {
    const record = await donationService.createDonation({
      postEventId: id,
      amountSats: amount,
      donorName: donationDonorName.value || undefined,
    })
    donationFormPostId.value = ''
    toast(`Donation request created — send ${formatDonationSats(record.payload.amountSats)} to the shown address`, 'success')
  } catch (err) {
    donationErrors[id] = describeError(err)
    toast(donationErrors[id], 'error')
  } finally {
    donationBusyPostId.value = ''
  }
}

async function submitDonationTx(record: DonationRecord): Promise<void> {
  const id = record.payload.donationId
  donationErrors[id] = ''
  const txid = (txidInputs[id] ?? '').trim()
  if (!/^[0-9a-fA-F]{64}$/.test(txid)) {
    donationErrors[id] = 'Enter a valid 64-character Bitcoin transaction id'
    return
  }
  try {
    await donationService.attachPayment(id, txid)
    txidInputs[id] = ''
    const updated = donationService.get(id)
    if (updated?.status === 'confirmed') toast('Bitcoin donation confirmed on-chain', 'success')
    else if (updated?.status === 'failed') toast(updated.error || 'Payment verification failed', 'error')
    else toast(updated?.error || 'Payment transaction saved — verification pending', 'info')
  } catch (err) {
    donationErrors[id] = describeError(err)
    toast(donationErrors[id], 'error')
  }
}

async function verifyDonation(record: DonationRecord): Promise<void> {
  const id = record.payload.donationId
  donationErrors[id] = ''
  try {
    const updated = await donationService.verifyDonation(id)
    if (updated?.status === 'confirmed') toast('Bitcoin donation confirmed on-chain', 'success')
  } catch (err) {
    donationErrors[id] = describeError(err)
  }
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    copiedValue.value = text
    setTimeout(() => {
      if (copiedValue.value === text) copiedValue.value = ''
    }, 1500)
  } catch {
    toast('Could not copy — select the text manually', 'warning')
  }
}

function timelineFor(post: SocialPostRecord): Array<{ kind: 'reply'; ts: number; reply: SocialPostRecord } | { kind: 'donation'; ts: number; donation: DonationRecord }> {
  const replies = socialService.repliesFor(post.eventId).map((reply) => ({
    kind: 'reply' as const,
    ts: reply.payload.createdAt,
    reply,
  }))
  const donations = donationService.donationsFor(post.eventId).map((donation) => ({
    kind: 'donation' as const,
    ts: donation.payload.createdAt,
    donation,
  }))
  const combined = [...replies, ...donations].sort((a, b) => a.ts - b.ts || a.kind.localeCompare(b.kind))
  return donationOnlyFilter[post.eventId] ? combined.filter((event) => event.kind === 'donation') : combined
}

async function goLiveRadio(): Promise<void> {
  if (radioBusy.value) return
  composerError.value = ''
  if (!radioTitle.value.trim()) {
    composerError.value = 'Enter a radio station / podcast title'
    return
  }
  radioBusy.value = true
  try {
    const hostName = loadStoredName(LS_KEYS.hostName, 'Pub Host') || 'Pub Host'
    const room = await app.createRoom({
      title: radioTitle.value.trim().slice(0, 80),
      mode: 'broadcast',
      caps: { audio: true, video: false, data: true },
      isPrivate: false,
      poolSize: 8,
      hostName,
    })
    await room.setLocalTrack('mic', true)
    const info: SocialRadioInfo = {
      roomKey: `${me.value}:${room.state.roomId}:public`,
      roomId: room.state.roomId,
      hostPubkey: me.value,
      hostName,
      title: room.state.title,
      ...(radioDescription.value.trim() ? { description: radioDescription.value.trim().slice(0, 400) } : {}),
      isPrivate: false,
      live: true,
      createdAt: Date.now(),
    }
    await socialService.publishRadio(info, radioDescription.value.trim() || undefined)
    activeRadio.value = info
    toast('Radio station is live — microphone streaming via WebRTC broadcast Pub', 'success')
    location.hash = '#/p2p'
  } catch (err) {
    composerError.value = describeError(err)
    toast(describeError(err), 'error')
  } finally {
    radioBusy.value = false
  }
}

async function endRadio(): Promise<void> {
  if (activeRadio.value) {
    await socialService.endRadio(activeRadio.value).catch(() => undefined)
    activeRadio.value = null
  }
  await app.closeRoom().catch(() => undefined)
  toast('Radio stream ended', 'info')
}

async function listenToRadio(info: SocialRadioInfo): Promise<void> {
  if (joiningRoomKey.value) return
  joiningRoomKey.value = `radio:${info.roomKey}`
  composerError.value = ''
  try {
    const name = loadStoredName(LS_KEYS.guestName, 'Listener') || 'Listener'
    if (info.isPrivate && info.password) {
      const invite = buildRoomInvite({
        roomId: info.roomId,
        hostPubkey: info.hostPubkey,
        hostName: info.hostName,
        title: info.title,
        password: info.password,
        createdAt: info.createdAt,
      })
      await app.acceptRoomInvite(invite, { name, tracks: { mic: false, cam: false, screen: false } })
    } else {
      await app.joinRoom(info.roomKey, {
        name,
        tracks: { mic: false, cam: false, screen: false },
      })
    }
    toast(`Joined radio: ${info.title}`, 'success')
    location.hash = '#/p2p'
  } catch (err) {
    composerError.value = describeError(err)
    toast(composerError.value, 'error')
  } finally {
    joiningRoomKey.value = ''
  }
}

watch(
  () => app.activeRoom.value,
  (room) => {
    if (!room && activeRadio.value) activeRadio.value = null
  },
)

onMounted(() => {
  socialService.refresh()
})
</script>

<template>
  <div class="social-view">
    <section class="social-page container">
      <header class="social-head">
        <div>
          <span class="eyebrow"><MessageSquare :size="13" /> The Pub social room</span>
          <h1 class="page-title">Pull up a chair. <span class="grad-text">Join the conversation.</span></h1>
          <p class="page-lead">
            Share a note, follow its discussion, tip the creator in Bitcoin and join the live audio conversation attached
            to every post. No central server, no accounts — just Nostr and encrypted P2P audio.
          </p>
        </div>
        <button type="button" class="btn btn-outline" :disabled="loading" @click="socialService.refresh()">
          <RefreshCw :size="15" :class="{ spin: loading }" /> Refresh feed
        </button>
      </header>

      <div v-if="composerError" class="banner banner-error" data-testid="social-error">
        <CircleX :size="15" /><span>{{ composerError }}</span>
      </div>

      <div class="social-layout">
        <div class="social-main">
          <!-- Composer -->
          <section class="post-composer panel" data-testid="social-composer">
            <div class="composer-head">
              <ProfileAvatar :pubkey="me" size="md" />
              <div>
                <h2>Start a Conversation</h2>
                <p class="muted small">Signed as {{ myNpub.slice(0, 18) }}… · compatible with other Nostr clients</p>
              </div>
            </div>
            <input v-model="title" class="input" maxlength="120" placeholder="Title (optional)" data-testid="social-post-title" />
            <textarea
              v-model="body"
              class="textarea"
              rows="4"
              maxlength="8000"
              placeholder="What's on your mind? Ask a question, share a story, invite people to a table…"
              data-testid="social-post-body"
            ></textarea>
            <input v-model="hashtagsInput" class="input" placeholder="Hashtags separated by spaces (optional)" data-testid="social-post-hashtags" />
            <div class="composer-row">
              <label class="btn btn-outline btn-sm upload-label">
                <ImageIcon :size="14" /> Add images
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple class="hidden-file" data-testid="social-post-images" @change="onPickImages($event, 'post')" />
              </label>
              <label class="btn btn-outline btn-sm upload-label">
                <Music :size="14" /> Attach music / podcast
                <input type="file" accept="audio/mpeg,audio/ogg,audio/wav,audio/mp4,audio/webm,audio/aac,audio/flac" class="hidden-file" data-testid="social-post-music" @change="onPickMusic" />
              </label>
              <span class="muted small">{{ postImages.length }} image(s){{ postMusic ? ` · song: ${postMusic.name}` : '' }}</span>
            </div>
            <div v-if="postMusic" class="music-meta-row">
              <input v-model="musicTitle" class="input" maxlength="120" :placeholder="postMusic.name || 'Track title'" />
              <input v-model="musicArtist" class="input" maxlength="120" placeholder="Artist (optional)" />
              <button type="button" class="btn btn-ghost btn-sm" @click="postMusic = null">Remove music</button>
            </div>
            <div v-if="postImages.length" class="composer-previews">
              <div v-for="(img, index) in postImages" :key="index" class="preview-chip">
                <img :src="img.dataUrl" :alt="img.name" />
                <span>{{ img.name }}</span>
                <button type="button" aria-label="Remove image" @click="postImages.splice(index, 1)">×</button>
              </div>
            </div>

            <div class="composer-donation-box">
              <label class="checkbox-row">
                <input v-model="acceptDonations" type="checkbox" data-testid="composer-enable-donations" />
                <span><Bitcoin :size="13" /> Accept Bitcoin donations on this post</span>
              </label>
              <template v-if="acceptDonations">
                <div class="composer-donation-fields">
                  <label class="field">
                    <span class="field-label">Network</span>
                    <select v-model="donationNetwork" class="input" data-testid="composer-donation-network">
                      <option value="mainnet">Bitcoin mainnet</option>
                      <option value="testnet">Bitcoin testnet</option>
                    </select>
                  </label>
                  <label class="field">
                    <span class="field-label">Your Bitcoin donation address</span>
                    <input v-model="donationAddress" class="input mono" placeholder="bc1q…" data-testid="composer-donation-address" />
                  </label>
                </div>
                <span class="field-hint">
                  Prefilled with your self-custodial identity wallet; replace it with any external address you control.
                  Donations appear in the discussion only after on-chain confirmation.
                </span>
              </template>
            </div>

            <button type="button" class="btn btn-primary publish-post-btn" data-testid="social-publish-post-btn" :disabled="publishing" @click="publishPost">
              <LoaderCircle v-if="publishing" :size="15" class="spin" />
              <Send v-else :size="15" />
              {{ publishing ? 'Publishing to relays…' : 'Publish post' }}
            </button>
          </section>

          <!-- Feed -->
          <div v-if="loading && !posts.length" class="panel feed-empty">Loading conversations from relays…</div>
          <div v-else-if="!posts.length" class="panel feed-empty">
            <MessageSquare :size="28" />
            <h3>The Pub is quiet right now</h3>
            <p class="muted">Start the first conversation — share a note, add music or invite people to a live audio chat.</p>
          </div>

          <section v-else class="posts-feed" data-testid="social-feed">
            <article
              v-for="post in posts"
              :key="post.eventId"
              class="social-post panel"
              :data-event-id="post.eventId"
              :data-author="post.payload.authorPubkey"
            >
              <header class="post-head">
                <div class="post-author">
                  <ProfileAvatar :pubkey="post.payload.authorPubkey" :name="displayName(post.payload.authorPubkey)" />
                  <div class="post-author-text">
                    <strong>{{ displayName(post.payload.authorPubkey) }}</strong>
                    <span class="muted small">{{ shortNpub(post.payload.authorPubkey, 14, 5) }} · {{ formatWhen(post.payload.createdAt) }}</span>
                  </div>
                </div>
                <div class="post-head-actions">
                  <span v-if="hasAudioConversation(post)" class="badge badge-red"><span class="pulse-dot"></span> Live audio</span>
                  <a v-if="post.payload.authorPubkey !== me" class="btn btn-ghost btn-sm" :href="`#/messenger?peer=${post.payload.authorPubkey}`">
                    <MessageSquare :size="13" /> Message
                  </a>
                </div>
              </header>

              <h3 v-if="post.payload.title" class="post-title">{{ post.payload.title }}</h3>
              <p v-if="post.payload.body" class="post-body">{{ post.payload.body }}</p>

              <div v-if="post.payload.media.length" class="post-media-list">
                <SocialMediaAttachment v-for="media in post.payload.media" :key="media.id" :post="post" :media="media" />
              </div>

              <div v-if="post.payload.hashtags.length" class="post-tags">
                <span v-for="tag in post.payload.hashtags" :key="tag" class="badge">#{{ tag }}</span>
              </div>

              <!-- Donation summary -->
              <div class="donation-summary" data-testid="post-donation-summary">
                <div class="donation-summary-main">
                  <span class="donation-icon"><Bitcoin :size="15" /></span>
                  <div>
                    <strong>{{ formatDonationSats(donationService.summaryFor(post.eventId).totalSats) }} confirmed</strong>
                    <span class="muted small">
                      {{ donationService.summaryFor(post.eventId).count }} confirmed donation(s)
                      <template v-if="donationService.summaryFor(post.eventId).pendingCount"> · {{ donationService.summaryFor(post.eventId).pendingCount }} pending</template>
                    </span>
                  </div>
                </div>
                <div class="donation-summary-actions">
                  <button
                    v-if="donationConfigFor(post)"
                    type="button"
                    class="btn btn-soft btn-sm donate-toggle-btn"
                    data-testid="post-donate-btn"
                    @click="openDonationForm(post)"
                  >
                    <Heart :size="13" /> {{ donationFormPostId === post.eventId ? 'Close donation' : 'Donate sats' }}
                  </button>
                  <button
                    v-else-if="post.payload.authorPubkey === me"
                    type="button"
                    class="btn btn-outline btn-sm"
                    data-testid="post-enable-donations-btn"
                    @click="enableDonations(post)"
                  >
                    <Bitcoin :size="13" /> Enable donations
                  </button>
                  <span v-else class="muted small">Creator hasn't enabled Bitcoin donations</span>
                </div>
              </div>
              <div v-if="donationErrors[post.eventId]" class="banner banner-error"><CircleX :size="14" /><span>{{ donationErrors[post.eventId] }}</span></div>

              <div v-if="donationFormPostId === post.eventId && donationConfigFor(post)" class="donation-form" data-testid="donation-form">
                <div class="donation-form-row">
                  <label class="field">
                    <span class="field-label">Amount (sats)</span>
                    <input v-model="donationAmount" class="input mono" type="number" min="1" step="1" data-testid="donation-amount-input" />
                  </label>
                  <label class="field">
                    <span class="field-label">Shown as</span>
                    <input v-model="donationDonorName" class="input" maxlength="60" placeholder="Bitcoin supporter" data-testid="donation-name-input" />
                  </label>
                </div>
                <div class="donation-address-preview">
                  <span class="field-label">Send to</span>
                  <code class="mono">{{ donationConfigFor(post)?.address }}</code>
                  <span class="badge">{{ donationConfigFor(post)?.network }}</span>
                </div>
                <p class="field-hint">
                  The donation event stays pending until a Bitcoin transaction paying this address is verified on-chain.
                  Only confirmed donations count toward the total.
                </p>
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  data-testid="donation-create-btn"
                  :disabled="donationBusyPostId === post.eventId"
                  @click="createDonation(post)"
                >
                  <LoaderCircle v-if="donationBusyPostId === post.eventId" :size="13" class="spin" />
                  <Bitcoin v-else :size="13" />
                  Create donation request
                </button>
              </div>

              <!-- Post actions -->
              <div class="post-actions">
                <button type="button" class="btn btn-ghost btn-sm reply-toggle-btn" data-testid="social-reply-btn" @click="openReply(post)">
                  <MessageSquare :size="14" /> Reply{{ replyCounts.get(post.eventId) ? ` (${replyCounts.get(post.eventId)})` : '' }}
                </button>
                <button
                  v-if="post.payload.authorPubkey === me || hasAudioConversation(post) || latestAudioEnded(post)"
                  type="button"
                  class="btn btn-ghost btn-sm audio-toggle-btn"
                  data-testid="post-audio-toggle-btn"
                  @click="expandedAudioPostId = expandedAudioPostId === post.eventId ? '' : post.eventId"
                >
                  <Mic :size="14" /> {{ hasAudioConversation(post) ? 'Audio conversation' : 'Audio room' }}
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  data-testid="discussion-filter-donations"
                  :class="{ 'is-on': donationOnlyFilter[post.eventId] }"
                  @click="toggleDonationFilter(post)"
                >
                  <Bitcoin :size="13" /> {{ donationOnlyFilter[post.eventId] ? 'Show all discussion' : 'Donations only' }}
                </button>
                <button
                  v-if="post.payload.authorPubkey !== me"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  data-testid="social-report-post-btn"
                  @click="openPlatformReport(post)"
                >
                  <Flag :size="13" /> Report post
                </button>
                <button
                  v-if="post.payload.authorPubkey !== me"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  data-testid="social-report-profile-btn"
                  @click="openPlatformProfileReport(post)"
                >
                  <Flag :size="13" /> Report author
                </button>
              </div>

              <!-- Integrated audio conversation -->
              <AudioConversationPanel
                v-if="hasAudioConversation(post) || post.payload.authorPubkey === me || expandedAudioPostId === post.eventId"
                :post="post"
              />

              <!-- Discussion timeline: replies + donation events -->
              <div v-if="timelineFor(post).length || activeReplyId === post.eventId" class="discussion-thread" data-testid="post-discussion">
                <div class="discussion-title-row">
                  <strong>Discussion</strong>
                  <span class="muted small">{{ replyCounts.get(post.eventId) ?? 0 }} replies · {{ donationService.summaryFor(post.eventId).count }} confirmed donations</span>
                </div>

                <template v-for="item in timelineFor(post)" :key="item.kind === 'reply' ? `r:${item.reply.eventId}` : `d:${item.donation.payload.donationId}`">
                  <!-- Reply -->
                  <article
                    v-if="item.kind === 'reply'"
                    class="social-reply"
                    :data-reply-id="item.reply.eventId"
                  >
                    <header class="post-head">
                      <div class="post-author">
                        <ProfileAvatar :pubkey="item.reply.payload.authorPubkey" :name="displayName(item.reply.payload.authorPubkey)" size="sm" />
                        <div>
                          <strong>{{ displayName(item.reply.payload.authorPubkey) }}</strong>
                          <span class="muted small">
                            replying to {{ displayName(item.reply.payload.replyTo?.authorPubkey ?? post.payload.authorPubkey) }} ·
                            {{ formatWhen(item.reply.payload.createdAt) }}
                          </span>
                        </div>
                      </div>
                    </header>
                    <p v-if="item.reply.payload.body" class="post-body">{{ item.reply.payload.body }}</p>
                    <div v-if="item.reply.payload.media.length" class="post-media-list">
                      <SocialMediaAttachment v-for="media in item.reply.payload.media" :key="media.id" :post="item.reply" :media="media" />
                    </div>
                    <div class="post-actions">
                      <button type="button" class="btn btn-ghost btn-sm" @click="openReply(item.reply)"><MessageSquare :size="13" /> Reply</button>
                    </div>
                    <div v-if="activeReplyId === item.reply.eventId" class="reply-composer">
                      <textarea v-model="replyText" class="textarea" rows="2" maxlength="4000" placeholder="Write a reply…" data-testid="social-reply-body"></textarea>
                      <div class="composer-row">
                        <label class="btn btn-ghost btn-sm upload-label">
                          <ImageIcon :size="13" /> Image
                          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple class="hidden-file" @change="onPickImages($event, 'reply')" />
                        </label>
                        <span class="muted small">{{ replyImages.length }} image(s)</span>
                        <button type="button" class="btn btn-primary btn-sm" data-testid="social-reply-submit" :disabled="replyBusy === item.reply.eventId" @click="publishReply(item.reply)">
                          <Send :size="13" /> Publish reply
                        </button>
                      </div>
                    </div>
                  </article>

                  <!-- Donation system event -->
                  <article
                    v-else
                    class="donation-event"
                    :class="`donation-${item.donation.status}`"
                    :data-donation-id="item.donation.payload.donationId"
                    :data-donation-status="item.donation.status"
                    data-testid="donation-event"
                  >
                    <div class="donation-event-main">
                      <ProfileAvatar :pubkey="item.donation.payload.donorPubkey" :name="item.donation.payload.donorName" size="sm" />
                      <div>
                        <strong>
                          {{ displayName(item.donation.payload.donorPubkey, item.donation.payload.donorName) }}
                          donated {{ formatDonationSats(item.donation.payload.amountSats) }}
                        </strong>
                        <span class="muted small">
                          {{ formatDonationBtc(item.donation.payload.amountSats) }} · {{ formatWhen(item.donation.payload.createdAt) }}
                        </span>
                      </div>
                    </div>
                    <span class="badge" :class="donationStatusClass(item.donation.status)" data-testid="donation-status">
                      <CircleCheck v-if="item.donation.status === 'confirmed'" :size="11" />
                      <LoaderCircle v-else-if="['pending', 'detected', 'confirming'].includes(item.donation.status)" :size="11" :class="{ spin: item.donation.status !== 'pending' }" />
                      <CircleX v-else :size="11" />
                      {{ donationStatusLabel(item.donation.status) }}
                    </span>
                    <p v-if="item.donation.error" class="donation-error-note">{{ item.donation.error }}</p>

                    <template v-if="item.donation.payload.donorPubkey === me && !item.donation.payload.txid">
                      <div class="donation-pay-row">
                        <code class="mono donation-address">{{ item.donation.payload.address }}</code>
                        <button type="button" class="btn btn-outline btn-sm" @click="copyText(item.donation.payload.address)">
                          <component :is="copiedValue === item.donation.payload.address ? Check : Copy" :size="13" />
                          {{ copiedValue === item.donation.payload.address ? 'Copied' : 'Copy' }}
                        </button>
                      </div>
                      <div class="donation-tx-row">
                        <input
                          v-model="txidInputs[item.donation.payload.donationId]"
                          class="input mono"
                          placeholder="Paste the 64-char Bitcoin transaction id after sending"
                          data-testid="donation-txid-input"
                        />
                        <button type="button" class="btn btn-primary btn-sm" data-testid="donation-verify-btn" @click="submitDonationTx(item.donation)">
                          Verify payment
                        </button>
                      </div>
                    </template>
                    <template v-else-if="item.donation.payload.txid">
                      <div class="donation-tx-row">
                        <span class="mono small muted">tx {{ item.donation.payload.txid.slice(0, 20) }}…</span>
                        <a v-if="item.donation.explorerTxUrl" class="text-link small" :href="item.donation.explorerTxUrl" target="_blank" rel="noopener">View on explorer</a>
                        <button
                          v-if="item.donation.payload.donorPubkey === me && item.donation.status !== 'confirmed'"
                          type="button"
                          class="btn btn-ghost btn-sm"
                          @click="verifyDonation(item.donation)"
                        >
                          Refresh status
                        </button>
                      </div>
                    </template>
                  </article>
                </template>

                <p v-if="donationOnlyFilter[post.eventId] && !donationService.donationsFor(post.eventId).length" class="muted small">
                  No donations in this discussion yet.
                </p>

                <div v-if="activeReplyId === post.eventId" class="reply-composer main">
                  <textarea v-model="replyText" class="textarea" rows="3" maxlength="4000" placeholder="Write a reply to this post…" data-testid="social-reply-body"></textarea>
                  <div class="composer-row">
                    <label class="btn btn-ghost btn-sm upload-label">
                      <ImageIcon :size="13" /> Image
                      <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple class="hidden-file" @change="onPickImages($event, 'reply')" />
                    </label>
                    <span class="muted small">{{ replyImages.length }} image(s)</span>
                    <button type="button" class="btn btn-primary btn-sm" data-testid="social-reply-submit" :disabled="replyBusy === post.eventId" @click="publishReply(post)">
                      <LoaderCircle v-if="replyBusy === post.eventId" :size="13" class="spin" />
                      <Send v-else :size="13" />
                      Publish reply
                    </button>
                  </div>
                </div>
              </div>
            </article>
          </section>
        </div>

        <!-- Sidebar -->
        <aside class="social-side">
          <section class="radio-panel panel" data-testid="radio-panel">
            <h2><Radio :size="17" /> Radio Station / Podcast</h2>
            <p class="muted small">
              Stream your microphone live as a broadcast Pub. Listeners join from the live announcement; no media server.
            </p>
            <div v-if="app.activeRoom.value && activeRadio" class="radio-live-card">
              <span class="badge badge-red"><Mic :size="11" /> YOU ARE LIVE</span>
              <strong>{{ activeRadio.title }}</strong>
              <div class="radio-live-actions">
                <a class="btn btn-primary btn-sm" href="#/p2p">Open studio</a>
                <button type="button" class="btn btn-ghost btn-sm" @click="endRadio">End radio</button>
              </div>
            </div>
            <template v-else>
              <input v-model="radioTitle" class="input" maxlength="80" placeholder="Station / podcast title" data-testid="radio-title-input" />
              <input v-model="radioDescription" class="input" maxlength="400" placeholder="Description (optional)" />
              <button type="button" class="btn btn-primary btn-sm radio-start-btn" data-testid="radio-go-live-btn" :disabled="radioBusy" @click="goLiveRadio">
                <LoaderCircle v-if="radioBusy" :size="14" class="spin" />
                <Mic v-else :size="14" />
                {{ radioBusy ? 'Starting microphone…' : 'Go live with microphone' }}
              </button>
            </template>

            <div class="radio-list">
              <span class="field-label">Live stations</span>
              <div v-if="!radioStations.length" class="muted small">No live radio stations announced yet.</div>
              <article v-for="station in radioStations" :key="station.roomKey" class="radio-card">
                <div class="radio-card-top">
                  <strong><Radio :size="13" /> {{ station.title }}</strong>
                  <span class="badge badge-red">LIVE</span>
                </div>
                <span class="muted small">{{ displayName(station.hostPubkey, station.hostName) }} · {{ shortNpub(station.hostPubkey, 16, 6) }}</span>
                <span v-if="station.description" class="small">{{ station.description }}</span>
                <button
                  type="button"
                  class="btn btn-outline btn-sm radio-listen-btn"
                  data-testid="radio-listen-btn"
                  :disabled="station.hostPubkey === me || joiningRoomKey === `radio:${station.roomKey}`"
                  @click="listenToRadio(station)"
                >
                  <LoaderCircle v-if="joiningRoomKey === `radio:${station.roomKey}`" :size="13" class="spin" />
                  <Radio v-else :size="13" />
                  {{ station.hostPubkey === me ? 'Your station' : 'Listen' }}
                </button>
              </article>
            </div>
            <p class="muted small">
              <ShieldCheck :size="12" /> Podcasts can also be uploaded as audio attachments to posts (chunked across
              kind-30077 events and hash-verified on playback).
            </p>
          </section>

          <section class="sidebar-note panel">
            <h2><Users :size="16" /> How the Pub works</h2>
            <ul>
              <li>Posts and replies are signed kind-1 Nostr notes.</li>
              <li>Each post can host a live encrypted audio tree — listeners join without a mic.</li>
              <li>Speaking permission is enforced cryptographically, not just hidden buttons.</li>
              <li>Bitcoin donations are shown only after on-chain verification.</li>
            </ul>
          </section>
        </aside>
      </div>
    </section>

    <PlatformReportModal
      v-if="platformReportTarget"
      :target-type="platformReportTarget.targetType"
      :target-id="platformReportTarget.targetId"
      :target-pubkey="platformReportTarget.targetPubkey"
      :target-label="platformReportTarget.targetLabel"
      @close="platformReportTarget = null"
      @submitted="platformReportTarget = null"
    />
  </div>
</template>

<style scoped>
.social-view { padding-bottom: 72px; }
.social-page { padding-top: 26px; display: flex; flex-direction: column; gap: 16px; }
.social-head { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; align-items: flex-end; }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--accent-2); }
.page-title { margin-top: 8px; font-size: clamp(28px, 3.6vw, 42px); font-weight: 800; letter-spacing: -0.03em; font-family: var(--font-display); }
.grad-text { color: var(--text); }
.page-lead { margin-top: 10px; max-width: 760px; color: var(--text-soft); font-size: 14px; line-height: 1.6; }
.social-layout { display: grid; grid-template-columns: minmax(0, 1fr) 332px; gap: 16px; align-items: start; }
.social-main { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.post-composer { display: flex; flex-direction: column; gap: 10px; padding: 16px; }
.composer-head { display: flex; align-items: center; gap: 10px; }
.composer-head h2 { font-size: 17px; font-weight: 750; }
.composer-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.hidden-file { display: none; }
.upload-label { cursor: pointer; }
.music-meta-row { display: flex; gap: 7px; flex-wrap: wrap; }
.music-meta-row .input { flex: 1; min-width: 130px; }
.composer-previews { display: flex; gap: 8px; flex-wrap: wrap; }
.preview-chip { display: inline-flex; align-items: center; gap: 5px; padding: 4px 6px; border-radius: 9px; border: 1px solid var(--border); font-size: 11px; }
.preview-chip img { width: 32px; height: 32px; object-fit: cover; border-radius: 6px; }
.preview-chip button { border: 0; background: transparent; color: var(--muted); cursor: pointer; }
.composer-donation-box { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--border); background: var(--panel-soft); }
.composer-donation-fields { display: grid; grid-template-columns: 180px minmax(0, 1fr); gap: 9px; }
.checkbox-row { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--text-soft); }
.checkbox-row input { accent-color: var(--accent); }
.checkbox-row span { display: inline-flex; align-items: center; gap: 5px; }
.publish-post-btn { align-self: flex-end; }
.posts-feed { display: flex; flex-direction: column; gap: 14px; }
.social-post { display: flex; flex-direction: column; gap: 10px; padding: 16px; }
.post-head { display: flex; justify-content: space-between; gap: 8px; align-items: center; flex-wrap: wrap; }
.post-author { display: flex; align-items: center; gap: 9px; }
.post-author > div { display: flex; flex-direction: column; }
.post-author-text strong { font-size: 13.5px; }
.post-head-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.pulse-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--red); display: inline-block; margin-right: 3px; }
.post-title { font-size: 19px; font-weight: 770; letter-spacing: -0.015em; font-family: var(--font-display); }
.post-body { white-space: pre-wrap; color: var(--text-soft); font-size: 14px; line-height: 1.65; overflow-wrap: anywhere; }
.post-media-list { display: flex; flex-direction: column; gap: 8px; }
.post-tags { display: flex; gap: 5px; flex-wrap: wrap; }
.donation-summary { display: flex; justify-content: space-between; gap: 10px; align-items: center; flex-wrap: wrap; padding: 9px 10px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.22); background: rgba(255,255,255,0.055); }
.donation-summary-main { display: flex; align-items: center; gap: 8px; }
.donation-summary-main > div { display: flex; flex-direction: column; }
.donation-summary-main strong { font-size: 12.5px; color: var(--amber); }
.donation-icon { width: 30px; height: 30px; border-radius: 9px; background: var(--amber-soft); color: var(--amber); display: inline-flex; align-items: center; justify-content: center; flex: none; }
.donation-summary-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.donation-form { display: flex; flex-direction: column; gap: 8px; padding: 11px; border-radius: 12px; border: 1px solid var(--border); background: var(--panel-soft); }
.donation-form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.donation-address-preview { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.donation-address-preview code { font-size: 11px; overflow-wrap: anywhere; color: var(--text-soft); }
.post-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 8px; border-top: 1px solid var(--border); }
.discussion-thread { display: flex; flex-direction: column; gap: 9px; padding-top: 4px; }
.discussion-title-row { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.discussion-title-row strong { font-size: 13.5px; }
.social-reply { display: flex; flex-direction: column; gap: 8px; padding: 11px 12px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255,255,255,0.018); margin-left: 10px; border-left: 2px solid rgba(255,255,255,0.32); }
.reply-composer { display: flex; flex-direction: column; gap: 7px; padding: 10px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255,255,255,0.025); }
.reply-composer.main { margin-top: 3px; }
.donation-event { display: flex; flex-direction: column; gap: 7px; padding: 10px 12px; border-radius: 12px; border: 1px dashed rgba(255,255,255,0.34); background: rgba(255,255,255,0.045); }
.donation-event.donation-confirmed { border-style: solid; border-color: rgba(134,239,172,0.35); background: rgba(134,239,172,0.055); }
.donation-event.donation-failed { border-color: rgba(248,113,113,0.35); background: rgba(248,113,113,0.055); }
.donation-event-main { display: flex; align-items: center; gap: 8px; }
.donation-event-main > div { display: flex; flex-direction: column; }
.donation-event-main strong { font-size: 13px; }
.donation-event > .badge { align-self: flex-start; }
.donation-error-note { color: var(--red); font-size: 11.5px; }
.donation-pay-row, .donation-tx-row { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
.donation-address { flex: 1; min-width: 180px; font-size: 11px; overflow-wrap: anywhere; color: var(--text-soft); }
.donation-tx-row .input { flex: 1; min-width: 190px; }
.social-side { position: sticky; top: 78px; display: flex; flex-direction: column; gap: 14px; }
.radio-panel { display: flex; flex-direction: column; gap: 9px; padding: 15px; }
.radio-panel h2, .sidebar-note h2 { display: inline-flex; align-items: center; gap: 7px; font-size: 15.5px; font-weight: 740; font-family: var(--font-display); }
.radio-start-btn { align-self: flex-start; }
.radio-live-card { display: flex; flex-direction: column; gap: 6px; padding: 10px; border-radius: 12px; border: 1px solid rgba(248,113,113,0.35); background: rgba(248,113,113,0.07); }
.radio-live-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.radio-list { display: flex; flex-direction: column; gap: 7px; padding-top: 8px; border-top: 1px solid var(--border); }
.radio-card { display: flex; flex-direction: column; gap: 4px; padding: 10px; border-radius: 11px; border: 1px solid var(--border); background: rgba(255,255,255,0.022); }
.radio-card-top { display: flex; justify-content: space-between; gap: 6px; align-items: center; }
.radio-card-top strong { display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; }
.radio-listen-btn { align-self: flex-start; }
.sidebar-note { padding: 15px; display: flex; flex-direction: column; gap: 8px; }
.sidebar-note ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
.muted { color: var(--faint); }
.small { font-size: 11.5px; }
.feed-empty { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 36px; text-align: center; color: var(--faint); }
.feed-empty h3 { color: var(--text); font-family: var(--font-display); }
@media (max-width: 980px) {
  .social-layout { grid-template-columns: 1fr; }
  .social-side { position: static; }
}
@media (max-width: 620px) {
  .composer-donation-fields, .donation-form-row { grid-template-columns: 1fr; }
  .social-post { padding: 13px; }
  .social-reply { margin-left: 0; }
  .btn { min-height: 40px; }
}
</style>
