<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  Antenna,
  ArrowRight,
  BookOpen,
  Clock,
  Globe,
  Hash,
  Layers,
  LockKeyhole,
  MessageSquare,
  Mic,
  Plus,
  Radio,
  RefreshCw,
  Repeat,
  Search,
  Server,
  Sparkles,
  Trash2,
  UserRound,
  Video,
  Waypoints,
  Wifi,
} from '@lucide/vue'
import { groupOffersByRoom } from '../lib/offers'
import { MODE_LABELS, type OfferSummary, type RoomGroup, type RoomMode } from '../lib/types'
import { shortNpub } from '../lib/protocol'

const props = defineProps<{
  offers: OfferSummary[]
  loading: boolean
  hashtag: string
  relayCount: number
}>()

const emit = defineEmits<{
  (e: 'create'): void
  (e: 'join', room: RoomGroup): void
  (e: 'refresh'): void
}>()

const now = ref(Date.now())
const search = ref('')
const formatFilter = ref<'all' | 'video' | 'audio' | 'data'>('all')
const spinning = ref(false)
let ticker: number | null = null
let spinTimer: number | null = null

onMounted(() => {
  ticker = window.setInterval(() => {
    now.value = Date.now()
  }, 1000)
})
onBeforeUnmount(() => {
  if (ticker !== null) window.clearInterval(ticker)
  if (spinTimer !== null) window.clearTimeout(spinTimer)
})

const formatFilters: { value: typeof formatFilter.value; label: string; icon: unknown }[] = [
  { value: 'all', label: 'All P2P', icon: Sparkles },
  { value: 'video', label: 'Video', icon: Video },
  { value: 'audio', label: 'Audio', icon: Mic },
  { value: 'data', label: 'Data only', icon: MessageSquare },
]

const modeIcons: Record<RoomMode, unknown> = { duplex: Repeat, broadcast: Radio, relay: Waypoints }
const modeBadgeClass: Record<RoomMode, string> = {
  duplex: 'badge-violet',
  broadcast: 'badge-amber',
  relay: 'badge-cyan',
}

// WebRTC rooms lists PUBLIC rooms only. Private/password rooms are invite-only
// (delivered through Messenger) and are never shown here.
const rooms = computed(() => groupOffersByRoom(props.offers).filter((room) => !room.isPrivate))

const filteredRooms = computed(() => {
  const q = search.value.trim().toLowerCase()
  return rooms.value.filter((room) => {
    if (formatFilter.value !== 'all') {
      if (!room.caps) return false
      if (formatFilter.value === 'video' && !room.caps.video) return false
      if (formatFilter.value === 'audio' && !room.caps.audio) return false
      if (formatFilter.value === 'data' && (room.caps.video || room.caps.audio || !room.caps.data)) return false
    }
    if (!q) return true
    const haystack = [
      room.title,
      room.hostName ?? '',
      room.roomId,
      room.npub,
      room.pubkey,
      room.mode ?? '',
      'public',
      ...room.offers.map((offer) => offer.offerId),
    ]
      .join(' ')
      .toLowerCase()
    return haystack.includes(q)
  })
})

function slotLabel(room: RoomGroup): string {
  return `${room.openSlots} open slot${room.openSlots === 1 ? '' : 's'}`
}

function refresh(): void {
  spinning.value = true
  emit('refresh')
  if (spinTimer !== null) window.clearTimeout(spinTimer)
  spinTimer = window.setTimeout(() => (spinning.value = false), 900)
}

function clearFilters(): void {
  formatFilter.value = 'all'
  search.value = ''
}

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  if (total >= 3600) return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m`
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function expiryText(room: RoomGroup): string {
  if (room.expiresAt === null) return 'No expiry set'
  const left = room.expiresAt - now.value
  if (left <= 0) return 'Expired'
  return `Expires in ${formatCountdown(left)}`
}

function expiryUrgent(room: RoomGroup): boolean {
  return room.expiresAt !== null && room.expiresAt - now.value < 30_000
}

function timeAgo(ts: number): string {
  const s = Math.max(0, Math.floor((now.value - ts) / 1000))
  if (s < 5) return 'updated just now'
  if (s < 60) return `updated ${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `updated ${m}m ago`
  return `updated ${Math.floor(m / 60)}h ago`
}

function hostInitial(room: RoomGroup): string {
  const source = room.isPrivate ? 'P' : room.hostName || 'H'
  return source.trim().charAt(0).toUpperCase() || 'H'
}
</script>

<template>
  <div class="offers-view">
    <!-- Hero -->
    <section class="hero container">
      <div class="hero-copy">
        <span class="eyebrow"><Sparkles :size="13" /> Pubs open on Nostr</span>
        <h1 class="hero-title">
          Find your people.<br />
          <span class="grad-text">Pull up a seat.</span>
        </h1>
        <p class="hero-lead">
          Find your people. Open a Pub or join one that's already open. Public P2P Pubs live entirely on Nostr relays;
          private Pubs are password-protected and invite-only via Messenger, never listed here. P2P offers are
          single-use, auto-renewed and deleted when consumed. Share camera, microphone, screen, files — or just talk.
        </p>
        <div class="hero-actions">
          <button type="button" class="btn btn-primary btn-lg" @click="emit('create')">
            <Plus :size="18" /> Open a Pub
          </button>
          <a class="btn btn-outline btn-lg" href="#/api">
            <BookOpen :size="17" /> API &amp; protocol
          </a>
        </div>
        <div class="hero-stats">
          <span class="stat-chip"><Wifi :size="13" /> <strong>{{ relayCount }}</strong> relay{{ relayCount === 1 ? '' : 's' }}</span>
          <span class="stat-chip"><Hash :size="13" /> #{{ hashtag }}</span>
          <span class="stat-chip">
            <Antenna :size="13" /> <strong>{{ rooms.length }}</strong> Pub{{ rooms.length === 1 ? '' : 's' }} open now
            <template v-if="offers.length > rooms.length"> · {{ offers.length }} slots</template>
          </span>
        </div>
      </div>

      <div class="hero-visual" aria-hidden="true">
        <div class="visual-glow"></div>
        <div class="visual-card">
          <div class="visual-head">
            <span class="visual-dots"><i></i><i></i><i></i></span>
            <span class="mono visual-kind">kind 30069 · offer pool</span>
            <span class="badge badge-green"><span class="live-dot"></span> live</span>
          </div>
          <div class="slot-row slot-open">
            <span class="slot-name mono">a1f3…-s4</span>
            <span class="slot-track"><i class="pulse-bar"></i></span>
            <span class="slot-status"><Clock :size="12" /> renews in 0:18</span>
          </div>
          <div class="slot-row slot-consumed">
            <span class="slot-name mono">a1f3…-s3</span>
            <span class="slot-track"><i></i></span>
            <span class="slot-status"><Trash2 :size="12" /> answered → deleted</span>
          </div>
          <div class="slot-row slot-new">
            <span class="slot-name mono">a1f3…-s5</span>
            <span class="slot-track"><i class="pulse-bar"></i></span>
            <span class="slot-status"><RefreshCw :size="12" /> re-issued</span>
          </div>
          <div class="visual-flow">
            <span class="flow-node"><Server :size="13" /> Host</span>
            <span class="flow-line"><i></i></span>
            <span class="flow-tag mono">kind 1069 ← answer</span>
            <span class="flow-line"><i></i></span>
            <span class="flow-node"><UserRound :size="13" /> Guest</span>
          </div>
          <div class="visual-foot">
            <span class="mono">#{{ hashtag }}</span>
            <span class="visual-foot-dot"></span>
            <span>AES-256-GCM when private</span>
          </div>
        </div>
      </div>
    </section>

    <!-- Feed -->
    <section class="feed container">
      <div class="feed-head">
        <div>
          <h2 class="feed-title">Pubs Open Now</h2>
          <p class="feed-sub">
            Live public Pubs from relays tagged <code class="inline-code">#{{ hashtag }}</code
            >. One card per Pub — each keeps single-use offer slots open, renews them and re-issues consumed slots.
            Private Pubs are invite-only via Messenger and never listed here.
          </p>
        </div>
        <button type="button" class="btn btn-outline btn-sm" @click="refresh">
          <RefreshCw :size="14" :class="{ spin: spinning }" /> Refresh
        </button>
      </div>

      <div class="feed-toolbar">
        <div class="filter-row" role="group" aria-label="Filter rooms">
          <button
            v-for="f in formatFilters"
            :key="f.value"
            type="button"
            class="filter-chip"
            :class="{ active: formatFilter === f.value }"
            @click="formatFilter = f.value"
          >
            <component :is="f.icon" :size="14" /> {{ f.label }}
          </button>
        </div>
        <div class="search-wrap">
          <Search :size="15" class="search-icon" />
          <input v-model="search" class="input search-input" placeholder="Search Pub, Pub Host or offer id…" />
        </div>
      </div>

      <p class="filter-note">
        <LockKeyhole :size="13" />
        Only public P2P Pubs appear in WebRTC rooms. Password-encrypted Private Pubs are invite-only — mates join
        them from encrypted Messenger invitations, and seller public Pubs appear under the seller's store name.
      </p>

      <!-- Loading skeleton -->
      <div v-if="loading && rooms.length === 0" class="offers-grid">
        <div v-for="n in 3" :key="n" class="offer-card skeleton">
          <div class="sk sk-badge"></div>
          <div class="sk sk-title"></div>
          <div class="sk sk-line"></div>
          <div class="sk sk-line short"></div>
          <div class="sk sk-foot"></div>
        </div>
      </div>

      <!-- Empty: no offers at all -->
      <div v-else-if="rooms.length === 0" class="empty-card panel">
        <span class="empty-icon"><Antenna :size="26" /></span>
        <h3>{{ loading ? 'Listening for Pubs…' : "It's quiet in here. Why not open the first Pub?" }}</h3>
        <p>
          Be the first: open a public Pub on <code class="inline-code">#{{ hashtag }}</code> and your browser will
          publish its single-use offer slots straight to Nostr relays. Your Pub appears here once, with every open slot
          bundled into one card. Private Pubs stay hidden — invite your mates from Messenger instead.
        </p>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary" @click="emit('create')"><Plus :size="16" /> Open a Pub</button>
          <button type="button" class="btn btn-outline" @click="refresh">
            <RefreshCw :size="15" :class="{ spin: spinning }" /> Refresh feed
          </button>
        </div>
        <p class="empty-hint">
          Relays unreachable? Open <strong>Settings</strong> from the identity button in the top bar. Local development:
          run <code class="inline-code">npm run relay</code> and add <code class="inline-code">ws://127.0.0.1:7777</code>.
        </p>
      </div>

      <!-- Empty: filters exclude everything -->
      <div v-else-if="filteredRooms.length === 0" class="empty-card panel">
        <span class="empty-icon"><Search :size="24" /></span>
        <h3>No Pubs match your filters</h3>
        <p>Try clearing the search or choosing another media type.</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-outline" @click="clearFilters">Clear filters</button>
        </div>
      </div>

      <!-- Room grid (one card per room, grouping its open offer slots) -->
      <div v-else class="offers-grid">
        <article
          v-for="room in filteredRooms"
          :key="room.key"
          class="offer-card fade-up"
          :class="{ 'is-private': room.isPrivate, 'is-mine': room.isMine }"
          :data-room-id="room.roomId"
          :data-slots="room.openSlots"
        >
          <div class="card-top">
            <span v-if="room.isPrivate" class="badge badge-amber">
              <LockKeyhole :size="12" /> Encrypted
            </span>
            <span v-else-if="room.mode" class="badge" :class="modeBadgeClass[room.mode]">
              <component :is="modeIcons[room.mode]" :size="12" /> {{ MODE_LABELS[room.mode] }}
            </span>
            <span v-if="room.isPrivate" class="badge"><LockKeyhole :size="12" /> Private Pub</span>
            <span v-else class="badge badge-green"><Globe :size="12" /> Public Pub</span>
            <span class="slot-pill" :title="`${slotLabel(room)} · each slot is a separate single-use WebRTC offer`">
              <Layers :size="11" /> {{ slotLabel(room) }}
            </span>
          </div>

          <h3 class="card-title">
            <LockKeyhole v-if="room.isPrivate" :size="17" class="title-lock" />
            <span class="truncate">{{ room.title }}</span>
          </h3>

          <div class="card-host">
            <span class="host-avatar" :class="{ private: room.isPrivate }">{{ hostInitial(room) }}</span>
            <div class="host-text">
              <div class="host-name">
                {{ room.isPrivate ? 'Encrypted Pub Host' : room.hostName || 'Pub Host' }}
                <span v-if="room.isMine" class="mine-tag">You</span>
              </div>
              <div class="host-npub mono">{{ shortNpub(room.npub, 14, 6) }}</div>
            </div>
          </div>

          <div class="card-caps">
            <template v-if="room.isPrivate">
              <span class="cap-chip"><LockKeyhole :size="12" /> Title &amp; media encrypted</span>
            </template>
            <template v-else-if="room.caps">
              <template v-if="room.caps.video"><span class="cap-chip"><Video :size="12" /> Video</span></template>
              <template v-if="room.caps.audio"><span class="cap-chip"><Mic :size="12" /> Audio</span></template>
              <span
                v-if="room.caps.data && (room.caps.video || room.caps.audio)"
                class="cap-chip"
              ><MessageSquare :size="12" /> Data</span>
              <span v-if="room.caps.data && !room.caps.video && !room.caps.audio" class="cap-chip">Data only</span>
            </template>
          </div>

          <div class="card-foot">
            <div class="card-meta">
              <span :class="{ urgent: expiryUrgent(room) }"><Clock :size="12" /> {{ expiryText(room) }}</span>
              <span class="meta-sep">·</span>
              <span>{{ timeAgo(room.createdAt) }}</span>
            </div>
            <span v-if="room.isMine" class="btn btn-outline btn-sm mine-btn"><UserRound :size="14" /> Your Pub</span>
            <button v-else type="button" class="btn btn-soft btn-sm join-btn" @click="emit('join', room)">
              <component :is="room.isPrivate ? LockKeyhole : ArrowRight" :size="14" />
              {{ room.isPrivate ? 'Unlock & enter' : 'Enter the Pub' }}
            </button>
          </div>
        </article>
      </div>
    </section>

    <!-- How it works -->
    <section class="how container">
      <div class="how-grid">
        <div class="how-card panel">
          <span class="how-num">01</span>
          <h3><Server :size="16" /> Pub Host opens P2P slots</h3>
          <p>
            Your browser opens one <code class="inline-code">RTCPeerConnection</code> per slot and publishes the SDP as
            a replaceable <code class="inline-code">kind 30069</code> event. The Pub card bundles all open slots; they
            renew before they expire and are deleted the moment a regular enters.
          </p>
        </div>
        <div class="how-card panel">
          <span class="how-num">02</span>
          <h3><ArrowRight :size="16" /> Pull up a seat</h3>
          <p>
            Entering consumes one slot: the guest posts a <code class="inline-code">kind 1069</code> answer referencing
            the offer, then deletes its own answer once the peer connection is live. A fresh slot is issued right away —
            if two regulars pick the same slot, the Pub Host rejects the second answer and that guest retries another
            slot.
          </p>
        </div>
        <div class="how-card panel">
          <span class="how-num">03</span>
          <h3><Waypoints :size="16" /> Pub Host relays if needed</h3>
          <p>
            In duplex and relay modes the Pub Host forwards guest tracks to every other regular over ephemeral
            <code class="inline-code">kind 20069</code> renegotiations — multi-party Pubs with no media server. File
            sharing uses the same data channel: guests see a folder tree and request downloads on demand.
          </p>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.offers-view {
  padding-bottom: 72px;
}

/* Hero */
.hero {
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr);
  align-items: center;
  gap: 44px;
  padding-top: 48px;
  padding-bottom: 40px;
}
.hero-title {
  margin-top: 14px;
  font-size: clamp(36px, 4.6vw, 56px);
  line-height: 1.04;
  letter-spacing: -0.035em;
  font-weight: 800;
}
.grad-text {
  background: var(--accent-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.hero-lead {
  margin-top: 18px;
  max-width: 560px;
  color: var(--text-soft);
  font-size: 16px;
  line-height: 1.62;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 26px;
}
.hero-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 24px;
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
  font-size: 12.5px;
}
.stat-chip strong {
  color: var(--text);
  font-weight: 700;
}

.hero-visual {
  position: relative;
  min-width: 0;
}
.visual-glow {
  position: absolute;
  inset: 8% 4%;
  background: radial-gradient(closest-side, rgba(212, 164, 95, 0.4), transparent);
  filter: blur(42px);
  z-index: 0;
}
.visual-card {
  position: relative;
  z-index: 1;
  border-radius: 20px;
  border: 1px solid rgba(235, 213, 186, 0.2);
  background:
    radial-gradient(120% 80% at 100% 0%, rgba(127, 168, 160, 0.1), transparent 55%),
    linear-gradient(165deg, rgba(38, 29, 24, 0.92), rgba(22, 17, 14, 0.94));
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  transform: rotate(-1.2deg);
  transition: transform 0.35s ease;
}
.hero-visual:hover .visual-card {
  transform: rotate(0deg) translateY(-2px);
}
.visual-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 4px 10px;
  border-bottom: 1px solid var(--border);
}
.visual-dots {
  display: inline-flex;
  gap: 4px;
}
.visual-dots i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: rgba(235, 213, 186, 0.3);
}
.visual-dots i:nth-child(1) {
  background: rgba(217, 122, 108, 0.7);
}
.visual-dots i:nth-child(2) {
  background: rgba(224, 179, 109, 0.7);
}
.visual-dots i:nth-child(3) {
  background: rgba(143, 184, 138, 0.7);
}
.visual-kind {
  font-size: 11.5px;
  color: var(--muted);
  flex: 1;
}
.live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 0 3px rgba(143, 184, 138, 0.18);
  animation: pulseDot 1.8s ease-in-out infinite;
}
@keyframes pulseDot {
  50% {
    box-shadow: 0 0 0 5px rgba(143, 184, 138, 0.05);
  }
}
.slot-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 12px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  font-size: 12px;
}
.slot-name {
  font-size: 12px;
  color: var(--text-soft);
  font-weight: 600;
}
.slot-track {
  flex: 1;
  height: 5px;
  border-radius: 99px;
  background: rgba(235, 213, 186, 0.16);
  overflow: hidden;
  position: relative;
}
.slot-track i {
  position: absolute;
  inset: 0 auto 0 0;
  width: 38%;
  border-radius: 99px;
  background: var(--accent-grad);
}
.slot-track i.pulse-bar {
  width: 72%;
  animation: slideBar 3.2s ease-in-out infinite alternate;
}
@keyframes slideBar {
  from {
    width: 42%;
  }
  to {
    width: 74%;
  }
}
.slot-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--muted);
  font-size: 11.5px;
  white-space: nowrap;
}
.slot-consumed {
  opacity: 0.72;
}
.slot-consumed .slot-track i {
  width: 100%;
  background: rgba(235, 213, 186, 0.3);
}
.slot-consumed .slot-name {
  text-decoration: line-through;
}
.slot-new {
  border-color: rgba(143, 184, 138, 0.28);
  background: rgba(143, 184, 138, 0.06);
}
.slot-new .slot-status {
  color: #d6e8d2;
}
.visual-flow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
  padding: 9px 6px 2px;
}
.flow-node {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  border-radius: 9px;
  border: 1px solid var(--border-strong);
  background: rgba(255, 255, 255, 0.04);
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}
.flow-line {
  flex: 1;
  height: 1px;
  background: linear-gradient(90deg, rgba(212, 164, 95, 0.5), rgba(127, 168, 160, 0.5));
  position: relative;
  min-width: 14px;
}
.flow-line i {
  position: absolute;
  top: -2px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--accent-2);
  animation: flowDot 2.4s linear infinite;
}
@keyframes flowDot {
  from {
    left: 0;
    opacity: 0;
  }
  20% {
    opacity: 1;
  }
  80% {
    opacity: 1;
  }
  to {
    left: calc(100% - 5px);
    opacity: 0;
  }
}
.flow-tag {
  font-size: 10px;
  color: var(--muted);
  white-space: nowrap;
}
.visual-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 4px 0;
  border-top: 1px solid var(--border);
  font-size: 11.5px;
  color: var(--muted);
}
.visual-foot .mono {
  color: #f4e2c2;
}
.visual-foot-dot {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--faint);
}

/* Feed */
.feed {
  padding-top: 14px;
}
.feed-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}
.feed-title {
  font-size: 24px;
  font-weight: 750;
  letter-spacing: -0.025em;
}
.feed-sub {
  margin-top: 4px;
  color: var(--muted);
  font-size: 13.5px;
}
.inline-code {
  font-family: var(--font-mono);
  font-size: 0.9em;
  color: #f4e2c2;
  background: rgba(212, 164, 95, 0.12);
  border: 1px solid rgba(212, 164, 95, 0.18);
  padding: 1px 5px;
  border-radius: 6px;
}
.feed-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.filter-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  padding: 4px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: rgba(10, 16, 30, 0.6);
}
.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 600;
  transition:
    background 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}
.filter-chip:hover {
  color: var(--text);
  background: rgba(255, 255, 255, 0.05);
}
.filter-chip.active {
  background: rgba(212, 164, 95, 0.18);
  border-color: rgba(212, 164, 95, 0.4);
  color: #f6ead8;
}
.search-wrap {
  position: relative;
  flex: 1;
  min-width: 220px;
  max-width: 340px;
}
.search-icon {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--faint);
  pointer-events: none;
}
.search-input {
  padding-left: 35px;
  height: 40px;
}
.filter-note {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: -4px 0 14px;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.5;
}
.filter-note svg {
  flex: none;
  margin-top: 2px;
  color: var(--amber);
}

.offers-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 16px;
}
.offer-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 17px;
  border-radius: 18px;
  border: 1px solid var(--border);
  background:
    radial-gradient(120% 90% at 100% 0%, rgba(212, 164, 95, 0.09), transparent 52%),
    var(--panel);
  backdrop-filter: blur(12px);
  transition:
    transform 0.18s ease,
    border-color 0.18s ease,
    box-shadow 0.18s ease;
  overflow: hidden;
}
.offer-card::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 2px;
  background: var(--accent-grad);
  opacity: 0.65;
}
.offer-card:hover {
  transform: translateY(-2px);
  border-color: rgba(235, 213, 186, 0.3);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.45);
}
.offer-card.is-private::before {
  background: linear-gradient(90deg, #e0b36d, #d97a6c);
}
.offer-card.is-mine {
  border-color: rgba(143, 184, 138, 0.3);
}
.card-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.slot-pill {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}
.card-title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 17.5px;
  font-weight: 700;
  letter-spacing: -0.015em;
  min-width: 0;
}
.title-lock {
  flex: none;
  color: var(--amber);
}
.card-host {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.host-avatar {
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, rgba(212, 164, 95, 0.9), rgba(127, 168, 160, 0.8));
  color: #1a120c;
  font-size: 13px;
  font-weight: 800;
}
.host-avatar.private {
  background: linear-gradient(135deg, rgba(224, 179, 109, 0.85), rgba(217, 122, 108, 0.85));
}
.host-text {
  min-width: 0;
}
.host-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-soft);
}
.mine-tag {
  padding: 1px 6px;
  border-radius: 99px;
  background: var(--green-soft);
  border: 1px solid rgba(143, 184, 138, 0.3);
  color: #d6e8d2;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.host-npub {
  font-size: 10.5px;
  color: var(--faint);
}
.card-caps {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-height: 26px;
}
.cap-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 25px;
  padding: 0 8px;
  border-radius: 8px;
  background: rgba(235, 213, 186, 0.09);
  border: 1px solid rgba(235, 213, 186, 0.1);
  color: var(--text-soft);
  font-size: 11.5px;
  font-weight: 600;
}
.card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
  margin-top: auto;
}
.card-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 11.5px;
  color: var(--muted);
  min-width: 0;
}
.card-meta span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.card-meta .urgent {
  color: var(--amber);
}
.meta-sep {
  color: var(--faint);
}
.join-btn {
  flex: none;
}
.mine-btn {
  flex: none;
  opacity: 0.8;
  cursor: default;
}

/* Empty & skeleton */
.empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 44px 24px;
}
.empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 60px;
  height: 60px;
  border-radius: 18px;
  background: rgba(212, 164, 95, 0.12);
  border: 1px solid rgba(212, 164, 95, 0.26);
  color: #f4e2c2;
  margin-bottom: 4px;
}
.empty-card h3 {
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.empty-card p {
  max-width: 520px;
  color: var(--muted);
  font-size: 13.5px;
  line-height: 1.6;
}
.empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
  margin-top: 8px;
}
.empty-hint {
  margin-top: 6px;
  font-size: 12px !important;
  color: var(--faint) !important;
}
.skeleton {
  pointer-events: none;
  gap: 14px;
}
.sk {
  border-radius: 8px;
  background: linear-gradient(90deg, rgba(235, 213, 186, 0.08), rgba(235, 213, 186, 0.18), rgba(235, 213, 186, 0.08));
  background-size: 200% 100%;
  animation: shimmer 1.4s linear infinite;
}
.sk-badge {
  width: 96px;
  height: 24px;
  border-radius: 99px;
}
.sk-title {
  width: 70%;
  height: 22px;
}
.sk-line {
  width: 90%;
  height: 12px;
}
.sk-line.short {
  width: 55%;
}
.sk-foot {
  width: 100%;
  height: 32px;
  margin-top: 8px;
}
@keyframes shimmer {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: -200% 0;
  }
}

/* How it works */
.how {
  margin-top: 44px;
}
.how-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 14px;
}
.how-card {
  position: relative;
  padding: 18px 18px 16px;
  overflow: hidden;
}
.how-num {
  position: absolute;
  top: 10px;
  right: 14px;
  font-family: var(--font-mono);
  font-size: 26px;
  font-weight: 700;
  color: rgba(235, 213, 186, 0.12);
  letter-spacing: -0.04em;
}
.how-card h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14.5px;
  font-weight: 700;
  margin-bottom: 7px;
}
.how-card h3 svg {
  color: var(--accent-2);
}
.how-card p {
  font-size: 12.8px;
  line-height: 1.65;
  color: var(--muted);
}

@media (max-width: 980px) {
  .hero {
    grid-template-columns: 1fr;
    gap: 32px;
    padding-top: 32px;
  }
  .hero-visual {
    max-width: 540px;
  }
  .how-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 640px) {
  .hero {
    padding-top: 24px;
  }
  .hero-visual {
    display: none;
  }
  .feed-head {
    flex-direction: column;
    align-items: flex-start;
  }
  .search-wrap {
    max-width: none;
  }
  .flow-tag {
    display: none;
  }
}
</style>
