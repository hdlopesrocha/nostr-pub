<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  Activity,
  ArrowRight,
  Beer,
  BookOpen,
  Braces,
  CircleCheck,
  Clapperboard,
  Clock,
  Code,
  Download,
  ExternalLink,
  FileCode2,
  Gamepad2,
  Gauge,
  Heart,
  Info,
  KeyRound,
  Layers,
  LockKeyhole,
  Mic,
  MonitorUp,
  Network,
  Play,
  Radio,
  Route,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  TriangleExclamationPoint,
  Users,
  Video,
  Volume2,
  Waypoints,
} from '@lucide/vue'
import CodeBlock from './CodeBlock.vue'
import { APP_VERSION } from '../lib/version'
import { GITHUB_REPO_URL } from '../lib/appLinks'

interface TocItem {
  id: string
  label: string
  group: string
  icon: unknown
  summary: string
  keywords: string[]
}

const toc: TocItem[] = [
  {
    id: 'overview',
    label: 'Architecture overview',
    group: 'Foundations',
    icon: Layers,
    summary: 'Serverless architecture where Nostr coordinates metadata, permissions, presence and signaling while live audio travels only over encrypted WebRTC data channels.',
    keywords: ['architecture', 'modules', 'nostr', 'webrtc', 'serverless', 'diagram'],
  },
  {
    id: 'versioning',
    label: 'Versioning & capabilities',
    group: 'Foundations',
    icon: Braces,
    summary: 'Protocol id nostr-webrtc/1, payload v1, authVersion rotation, legacy defaults and feature detection.',
    keywords: ['version', 'v1', 'authVersion', 'capabilities', 'compatibility', 'legacy'],
  },
  {
    id: 'events',
    label: 'Nostr events & kinds',
    group: 'Protocol',
    icon: FileCode2,
    summary: 'Kind 30079 room metadata, kind 1075 control events, kind 20070 presence and kind 20069 encrypted audio signaling.',
    keywords: ['events', 'kinds', '30079', '1075', '20070', '20069', 'relay', 'ephemeral'],
  },
  {
    id: 'identity',
    label: 'Identity',
    group: 'Protocol',
    icon: KeyRound,
    summary: 'Secp256k1 Nostr identity, npub rendering, NIP-04 encryption for signals, role derivation and future subkey proposals.',
    keywords: ['identity', 'keys', 'npub', 'nip04', 'pubkey', 'signature'],
  },
  {
    id: 'rooms',
    label: 'Rooms & lifecycle',
    group: 'Protocol',
    icon: Radio,
    summary: 'AudioRoomMetadata fields, post linkage, speaking and recording policies, lifecycle and limitations.',
    keywords: ['rooms', 'metadata', 'lifecycle', 'recordingPolicy', 'password', 'donations'],
  },
  {
    id: 'presence',
    label: 'Presence',
    group: 'Protocol',
    icon: Activity,
    summary: 'Ephemeral presence heartbeats, sequence ordering, TTL expiry, topology metrics and optional mic/transmit flags.',
    keywords: ['presence', 'heartbeat', 'ttl', 'micEnabled', 'transmitting', 'seq', 'online'],
  },
  {
    id: 'signaling',
    label: 'Signaling & media key',
    group: 'Protocol',
    icon: Waypoints,
    summary: 'NIP-04 encrypted offers, answers and key-request/key-offer exchange over ephemeral kind 20069.',
    keywords: ['signaling', 'offer', 'answer', 'sdp', 'media key', 'key-offer', '20069'],
  },
  {
    id: 'topology',
    label: 'Topology & routing',
    group: 'Audio network',
    icon: Network,
    summary: 'Deterministic relay tree planner, child capacity, failover root selection, forwarding TTL and dedupe.',
    keywords: ['topology', 'tree', 'routing', 'relay', 'failover', 'forwarding', 'health', 'load'],
  },
  {
    id: 'audio',
    label: 'Audio transport',
    group: 'Audio network',
    icon: Mic,
    summary: '16 kHz mono Int16 PCM capture, 60-byte packet header, AES-256-GCM encryption, jitter-buffered playback.',
    keywords: ['audio', 'pcm', 'aes-gcm', 'packet', 'jitter', 'capture', 'playback', '16khz'],
  },
  {
    id: 'video',
    label: 'Video & screen share',
    group: 'Audio network',
    icon: Video,
    summary: 'Encrypted camera and screen-share frames: compact JPEG chunks, version-2 packets over the P2P relay tree, live video stage, permissions and honest limits.',
    keywords: ['video', 'camera', 'screen', 'screenshare', 'screen share', 'jpeg', 'frames', 'chunks', 'getDisplayMedia', 'getUserMedia', 'stage', 'encrypted'],
  },
  {
    id: 'mixing',
    label: 'Audio mixing',
    group: 'Audio network',
    icon: Volume2,
    summary: 'No central live mixer; separate per-speaker playback and an isolated recording mix graph with gain, compressor and limiter.',
    keywords: ['mixing', 'mixer', 'compressor', 'limiter', 'feedback', 'duplication', 'clip'],
  },
  {
    id: 'vad',
    label: 'VAD & active speakers',
    group: 'Audio network',
    icon: Gauge,
    summary: 'Local transmission VAD (energy, noise floor, attack/hangover) and active-speaker detection using RMS smoothing with simultaneous speakers.',
    keywords: ['vad', 'voice activity', 'active speaker', 'rms', 'db', 'smoothing', 'attack', 'release', 'participant'],
  },
  {
    id: 'permissions',
    label: 'Permissions & moderation',
    group: 'Trust',
    icon: ShieldCheck,
    summary: 'Open/password/moderator policies, PBKDF2/secp256k1 speaking proofs, reducer authorization, revocation and recording policy.',
    keywords: ['permissions', 'moderation', 'speak', 'proof', 'pbkdf2', 'secp256k1', 'revoke', 'authVersion'],
  },
  {
    id: 'security',
    label: 'Security & privacy',
    group: 'Trust',
    icon: LockKeyhole,
    summary: 'End-to-end media encryption, relay ciphertext forwarding, public metadata, consent visibility and honest limitations.',
    keywords: ['security', 'privacy', 'encryption', 'consent', 'e2e', 'limitations', 'threat'],
  },
  {
    id: 'recording',
    label: 'Conversation recording',
    group: 'Recording',
    icon: Video,
    summary: 'Optional local recording lifecycle, mixed local + decrypted remote audio, announcements, notifications, local IndexedDB history.',
    keywords: ['recording', 'record', 'stop', 'lifecycle', 'indicator', 'consent', 'history', 'indexeddb', 'share', 'delete', 'mp4', 'video', 'audio', 'mix'],
  },
  {
    id: 'mp4',
    label: 'MP4 export & composition',
    group: 'Recording',
    icon: Clapperboard,
    summary: 'Real MP4 MediaRecorder export, codec MIME candidates, 1280x720 15fps canvas composition, ftyp validation and ffprobe criteria.',
    keywords: ['recording', 'record', 'export', 'mp4', 'h264', 'avc1', 'opus', 'mediarecorder', 'ftyp', 'ffprobe', 'video', 'composition', 'canvas'],
  },
  {
    id: 'api',
    label: 'JavaScript API',
    group: 'Implementation',
    icon: Code,
    summary: 'window.NostrPub audio API, session snapshot fields, participant states, recording state, Android download bridge.',
    keywords: ['api', 'javascript', 'window.NostrPub', 'audio', 'snapshot', 'android', 'bridge'],
  },
  {
    id: 'payloads',
    label: 'Payload reference',
    group: 'Implementation',
    icon: FileCode2,
    summary: 'JSON schemas and examples for room metadata, control actions, presence, signals, participant objects and recording state.',
    keywords: ['payload', 'json', 'schema', 'reference', 'control', 'metadata', 'recordingId'],
  },
  {
    id: 'implementation',
    label: 'Implementation guide',
    group: 'Implementation',
    icon: Route,
    summary: 'Step-by-step checklist for third-party clients from identity and discovery through routing, permissions and optional recording.',
    keywords: ['implementation', 'guide', 'client', 'interoperability', 'checklist', 'third-party'],
  },
  {
    id: 'examples',
    label: 'Examples',
    group: 'Implementation',
    icon: Play,
    summary: 'Copyable code examples for creating rooms, requesting to speak, control events, speaker tracking, packets and ffprobe.',
    keywords: ['examples', 'code', 'snippets', 'record', 'requestToSpeak', 'ffprobe', 'packets'],
  },
  {
    id: 'conformance',
    label: 'Conformance & tests',
    group: 'Implementation',
    icon: CircleCheck,
    summary: 'Unit, Playwright e2e and ffprobe verification criteria plus a conformance checklist for clients.',
    keywords: ['conformance', 'tests', 'verification', 'playwright', 'unit', 'ffprobe', 'checklist'],
  },
  {
    id: 'troubleshooting',
    label: 'Troubleshooting',
    group: 'Operations',
    icon: TriangleExclamationPoint,
    summary: 'Symptom/cause/fix table covering permissions, media key, topology, active speakers, MP4 export and history.',
    keywords: ['troubleshooting', 'errors', 'debug', 'fix', 'mic', 'key', 'topology', 'mp4', 'history'],
  },
  {
    id: 'future',
    label: 'Proposed / future (not implemented)',
    group: 'Operations',
    icon: Sparkles,
    summary: 'Clearly separated proposals that are NOT part of nostr-webrtc/1 and must not be relied on by conformance tests.',
    keywords: ['future', 'proposed', 'not implemented', 'roadmap', 'limitations'],
  },
  {
    id: 'related',
    label: 'Related links',
    group: 'Operations',
    icon: Server,
    summary: 'Links to API reference, docs files, source modules, social audio UI and Android release.',
    keywords: ['links', 'docs', 'github', 'api', 'audio network', 'marketplace', 'release'],
  },
]

const tocGroups = computed(() => {
  const groups: { name: string; items: TocItem[] }[] = []
  for (const item of toc) {
    let group = groups.find((g) => g.name === item.group)
    if (!group) {
      group = { name: item.group, items: [] }
      groups.push(group)
    }
    group.items.push(item)
  }
  return groups
})

const searchQuery = ref('')
const searchResults = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return []
  const terms = q.split(/\s+/).filter(Boolean)
  return toc
    .filter((item) => {
      const haystack = `${item.label} ${item.summary} ${item.keywords.join(' ')} ${item.group}`.toLowerCase()
      return terms.every((term) => haystack.includes(term))
    })
    .slice(0, 8)
})
const activeSection = ref('overview')
const tocExpanded = ref(false)

function scrollToSection(id: string): void {
  const el = document.getElementById(id)
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    activeSection.value = id
    tocExpanded.value = false
  }
}

function goFirstResult(): void {
  if (searchResults.value[0]) {
    scrollToSection(searchResults.value[0].id)
    searchQuery.value = ''
  }
}

function onAnchorClick(ev: MouseEvent, id: string): void {
  ev.preventDefault()
  scrollToSection(id)
}

// In-page anchors scroll smoothly instead of changing location.hash (#/developers).
let observer: IntersectionObserver | null = null
onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) activeSection.value = entry.target.id
      }
    },
    { rootMargin: '-18% 0px -72% 0px', threshold: 0 },
  )
  for (const item of toc) {
    const el = document.getElementById(item.id)
    if (el) observer.observe(el)
  }
})
onBeforeUnmount(() => observer?.disconnect())

const DOCS_REPO_URL = 'https://github.com/hdlopesrocha/nostr-pub'
const markdownUrl = `${DOCS_REPO_URL}/blob/main/docs/DEVELOPER_PROTOCOL_MANUAL.md`
const audioDocUrl = `${DOCS_REPO_URL}/blob/main/docs/AUDIO_NETWORK.md`
const marketplaceDocUrl = `${DOCS_REPO_URL}/blob/main/docs/MARKETPLACE.md`
const datingDocUrl = `${DOCS_REPO_URL}/blob/main/docs/DATING.md`
const moderationDocUrl = `${DOCS_REPO_URL}/blob/main/docs/MODERATION_GOVERNANCE.md`
const gamesDocUrl = `${DOCS_REPO_URL}/blob/main/docs/GAMES.md`
const apkUrl = `${GITHUB_REPO_URL}/releases/latest/download/NostrHall-latest.apk`

// ---------------------------------------------------------------------------
// Code samples (rendered with syntax highlighting + copy button via CodeBlock)
// ---------------------------------------------------------------------------

const quickHost = `// Host: create a post-linked audio room and join with mic off
const nw = window.NostrPub
const room = await nw.audio.createRoom({
  postEventId,
  title: 'Friday pub talk',
  policy: 'moderator',                       // open | password | moderator | password+moderator
  recordingPolicy: 'host-and-moderators',    // host-and-moderators | host-only | disabled
  hostName: 'Pub Host',
})
await nw.audio.join(room.conversationId, { name: 'Pub Host' })

// Capture starts only after an explicit action (host is authorized by role)
await nw.audio.enableMicrophone()
await nw.audio.pushToTalkStart()
// ... speak ...
nw.audio.pushToTalkStop()`

const quickListener = `// Listener: join, request permission with password proof, wait for approval
await nw.audio.join(conversationId, { name: 'Guest' })
const before = nw.audio.current()
console.log(before.myRole, before.micEnabled) // 'listener', false

await nw.audio.requestToSpeak('speak-secret-42')
// After a moderator approves:
const state = nw.audio.current()
if (state.canSpeak) {
  await nw.audio.enableVoiceDetection()
  await nw.audio.enableCamera()       // encrypted JPEG camera frames for speakers
  await nw.audio.enableScreenShare()  // browser/WebView getDisplayMedia frames
  // Later: nw.audio.disableCamera(); nw.audio.disableScreenShare()
}`

const sessionSnapshot = `// Inspect the live session and active-speaker state
const snap = window.NostrPub.audio.current()
console.log(snap.status, snap.myRole, snap.canSpeak, snap.mediaKeyReady)
console.log(snap.recording)   // active announced recording or null
console.log(snap.canRecord)   // local policy predicate
for (const p of snap.participants) {
  // speaking comes from actual PCM RMS + smoothing, never from micEnabled alone
  console.log(p.name, p.role, p.speaking, p.micEnabled, p.transmitting, p.connection, p.levelDb)
}`

const controlJson = `{
  "v": 1,
  "type": "audio-control",
  "action": "recording-start",
  "conversationId": "conv_lx9k2_1a2b3c4d5e6f7a8b",
  "actorPubkey": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "recordingId": "rec_lx9k2_ab12cd34ef56ab78",
  "issuedAt": 1766400000000,
  "authVersion": 1
}`

const presenceJson = `{
  "v": 1,
  "type": "audio-presence",
  "conversationId": "conv_lx9k2_1a2b3c4d5e6f7a8b",
  "pubkey": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  "name": "Listener",
  "online": true,
  "ts": 1766400000000,
  "seq": 12,
  "maxChildren": 4,
  "load": 1,
  "health": 0.9,
  "parentId": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "depth": 1,
  "micEnabled": true,
  "transmitting": false
}`

const roomMetadataJson = `{
  "v": 1,
  "type": "audio-room",
  "conversationId": "conv_lx9k2_1a2b3c4d5e6f7a8b",
  "postEventId": "a…64hex",
  "postAuthorPubkey": "b…64hex",
  "hostPubkey": "b…64hex",
  "hostName": "Pub Host",
  "title": "Friday pub talk",
  "policy": "moderator",
  "authVersion": 1,
  "moderators": ["c…64hex"],
  "recordingPolicy": "host-and-moderators",
  "live": true,
  "createdAt": 1766400000000,
  "updatedAt": 1766400000000,
  "expiresAt": null
}`

const participantJson = `{
  "pubkey": "d…64hex",
  "name": "Listener",
  "role": "speaker",
  "self": false,
  "online": true,
  "speaking": true,
  "levelDb": -24.7,
  "micEnabled": true,
  "transmitting": true,
  "connection": "direct",
  "parentId": "b…64hex",
  "childrenIds": [],
  "depth": 1,
  "health": 1,
  "load": 0
}`

const packetExample = `import { generateAudioMediaKey, packAudioPacket, openAudioPacket } from './src/lib/audioPackets'
import { SpeakerActivityTracker, rmsDbFromPcm16 } from './src/lib/audioActivity'

const key = await generateAudioMediaKey()
const pcm = new Int16Array(320) // 20 ms @ 16 kHz mono Int16
const bytes = await packAudioPacket({
  streamId: speakerPubkey,
  seq: 1,
  timestampMs: Date.now(),
  ttl: 8,
  pcm,
  key: key.cryptoKey,
})

// Relays forward bytes after decrementing the mutable TTL byte;
// recipients with the media key decrypt:
const opened = await openAudioPacket(bytes, key.cryptoKey)
const tracker = new SpeakerActivityTracker()
tracker.noteFrame(opened!.streamId, rmsDbFromPcm16(opened!.pcm), Date.now(), (opened!.pcm.length * 1000) / 16000)`

const recordingSample = `// Optional client capability (implemented in src/lib/recording.ts + AudioConversationPanel.vue)
// 1. Check room policy and native MP4 support
if (!session.canRecord()) throw new Error('Recording not allowed by room policy')
const mime = 'video/mp4;codecs=avc1.42E01E,opus'
if (!MediaRecorder.isTypeSupported(mime)) {
  throw new Error('This browser cannot encode MP4 (H.264 + Opus). WebM is never renamed as MP4.')
}

// 2. Start a local recorder mixing local capture + decrypted remote PCM frames.
//    Tap frames once from the session (deduped, no echo):
const off = session.onAudioFrame((streamId, pcm, source) => {
  // push into the recording-only WebAudio mix graph (gain -> compressor -> limiter)
})
// The recorder draws a 1280x720 @ 15fps canvas composition and encodes the
// combined audio+video MediaStream. Validate the ISO-BMFF ftyp box before
// reporting success.

// 3. Announce start/stop on Nostr (kind 1075) so every participant sees the indicator
await session.startRecordingAnnouncement(recordingId)
// ... stop encoder, validate MP4, save blob + metadata to IndexedDB ...
await session.stopRecordingAnnouncement(recordingId, 'Finished')`

const ffprobeSample = `# Verify a generated conversation recording is a real MP4
ffprobe -v error -print_format json -show_format -show_streams recording.mp4

# Expected:
# - format.format_name contains "mp4" (mov,mp4,m4a,3gp,3g2,mj2)
# - video stream codec h264 (avc1) [or av1/vp9 fallback candidate]
# - audio stream codec opus
# - video width 1280, height 720, r_frame_rate ≈ 15 fps (e.g. 179/12 from 15 fps capture target)
# - duration > 0, audio samples present, no fake rename of WebM`

const verifySample = `npm run typecheck
npm test                     # unit: protocol, topology, packets, VAD, activity, recording helpers
npm run build
npm run test:e2e             # Playwright: audio, participant view, recording, ffprobe, developers page
node scripts/release-check.mjs`

const videoSample = `// Camera & screen share use AES-GCM JPEG chunks on the same relay tree
import { splitVideoFrame, packVideoChunk, openVideoChunk, concatVideoChunks } from './src/lib/videoFrames'

// These helpers are used internally by AudioRoomSession:
const chunks = splitVideoFrame(jpegBytes)             // <= 6 KB plaintext per chunk
const packet = await packVideoChunk({
  streamId: speakerPubkey,
  kind: 'screen',                                     // 'camera' | 'screen'
  seq: frameSeq,
  timestampMs: Date.now(),
  chunkIndex: 0,
  chunkCount: chunks.length,
  chunk: chunks[0],
  ttl: 8,
  key: conversationMediaKey,
})
// Relays parse the 68-byte v2 header, decrement TTL and forward ciphertext only.
// Recipients with the media key decrypt chunks, reassemble JPEG bytes, decode an
// image and render the live tile; presence advertises cameraEnabled/screenSharing.`

const futureList = [
  'SFU / central mixer or server-relayed audio fallback',
  'Server-side or cloud recording, transcripts/captions, AI summaries, clips',
  'Cloud sync / cross-device recording history; encrypted at-rest history',
  'Direct upload of MP4 recordings as post attachments or Nostr media events',
  'Opus/AAC compressed live audio, adaptive bitrate / bandwidth estimation',
  'Trickle ICE over Nostr, TURN credential vending, multi-path congestion routing',
  'Per-device subkeys/delegation and in-call key rotation on removal',
  'Recording consent receipts / DRM / anti-capture / CMS audit',
  'Capability discovery fields in metadata and protocol v2 negotiation',
  'Stereo/music mode, per-speaker panning, live mixing controls',
  'Native Android MediaProjection screen-capture bridge for WebViews without getDisplayMedia',
]
</script>

<template>
  <div class="dev-page" data-testid="developers-page">
    <div class="container dev-hero">
      <span class="eyebrow"><BookOpen :size="13" /> Developer Documentation</span>
      <h1>Nostr Pub <span class="grad-text">Developer Protocol Manual</span></h1>
      <p>
        Build audio conversation clients, relays, bots or tooling on <strong>nostr-webrtc/1</strong>. This manual separates
        <span class="status-pill status-implemented">Implemented</span>
        <span class="status-pill status-optional">Optional client capability</span>
        <span class="status-pill status-proposed">Proposed / not implemented</span>
        so integrators never mistake a future idea for shipped behavior. Protocol v1 · app v{{ APP_VERSION }}.
      </p>
      <div class="dev-hero-row">
        <div class="dev-search-wrap">
          <Search :size="16" class="dev-search-icon" />
          <input
            v-model="searchQuery"
            class="input dev-search"
            type="search"
            placeholder="Search the manual: recording, MP4, topology, VAD, control events…"
            aria-label="Search developer documentation"
            data-testid="developers-search"
            @keydown.enter.prevent="goFirstResult"
          />
          <div v-if="searchQuery.trim()" class="dev-search-results" data-testid="developers-search-results">
            <button
              v-for="result in searchResults"
              :key="result.id"
              type="button"
              class="dev-search-result"
              @click="scrollToSection(result.id); searchQuery = ''"
            >
              <strong>{{ result.label }}</strong>
              <span>{{ result.summary }}</span>
            </button>
            <div v-if="!searchResults.length" class="dev-search-empty">No sections match “{{ searchQuery }}”.</div>
          </div>
        </div>
        <button type="button" class="btn btn-outline btn-sm dev-toc-toggle" @click="tocExpanded = !tocExpanded">
          <Layers :size="14" /> {{ tocExpanded ? 'Hide sections' : 'Sections' }}
        </button>
      </div>
      <div class="hero-pills">
        <a class="pill" href="#overview" @click="onAnchorClick($event, 'overview')"><Play :size="13" /> Overview</a>
        <a class="pill" href="#events" @click="onAnchorClick($event, 'events')"><FileCode2 :size="13" /> Event kinds</a>
        <a class="pill" href="#vad" @click="onAnchorClick($event, 'vad')"><Gauge :size="13" /> VAD &amp; speakers</a>
        <a class="pill" href="#recording" @click="onAnchorClick($event, 'recording')"><Video :size="13" /> Recording</a>
        <a class="pill" href="#mp4" @click="onAnchorClick($event, 'mp4')"><Clapperboard :size="13" /> MP4</a>
        <a class="pill" href="#api" @click="onAnchorClick($event, 'api')"><Code :size="13" /> JS API</a>
        <a class="pill" href="#conformance" @click="onAnchorClick($event, 'conformance')"><CircleCheck :size="13" /> Conformance</a>
      </div>
    </div>

    <div class="container dev-layout">
      <!-- Sidebar / TOC -->
      <aside class="dev-toc" :class="{ expanded: tocExpanded }" data-testid="developers-toc" aria-label="Manual sections">
        <div class="dev-toc-head">
          <span class="dev-toc-title">Developer Manual</span>
          <span class="badge">v1</span>
        </div>
        <nav class="dev-toc-groups">
          <div v-for="group in tocGroups" :key="group.name" class="dev-toc-group">
            <span class="dev-toc-group-label">{{ group.name }}</span>
            <a
              v-for="item in group.items"
              :key="item.id"
              :href="'#' + item.id"
              class="dev-toc-link"
              :class="{ active: activeSection === item.id }"
              :data-toc-id="item.id"
              @click="onAnchorClick($event, item.id)"
            >
              <component :is="item.icon" :size="13" />
              <span>{{ item.label }}</span>
            </a>
          </div>
        </nav>
        <div class="dev-toc-foot">
          <a class="dev-toc-related" href="#/api"><Code :size="12" /> API &amp; Protocol</a>
          <a class="dev-toc-related" :href="markdownUrl" target="_blank" rel="noopener"><ExternalLink :size="12" /> Manual on GitHub</a>
        </div>
      </aside>

      <main class="dev-main">
        <!-- 1. Overview -->
        <section id="overview" class="doc-section">
          <div class="section-head">
            <h2><Layers :size="20" /> Architecture overview</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>
            Nostr Pub is a serverless Vue 3 web app (and Android WebView wrapper around the exact same built web app).
            Nostr relays coordinate <strong>rooms, permissions, presence and encrypted signaling</strong>; live audio
            never travels through Nostr. The result is a post-linked audio table that scales through a dynamically
            balanced P2P relay tree instead of a central SFU.
          </p>
          <div class="diagram-card" data-testid="developer-diagram-architecture">
            <svg viewBox="0 0 900 320" role="img" aria-label="Architecture diagram: post to room metadata to Nostr relay to session audio tree">
              <title>Nostr Pub audio architecture</title>
              <defs>
                <marker id="dev-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="#e4e4e7" />
                </marker>
              </defs>
              <rect x="20" y="115" width="150" height="82" rx="14" fill="#111114" stroke="#27272a" />
              <text x="95" y="145" text-anchor="middle" fill="#fafafa" font-size="14" font-weight="700">Kind 1 post</text>
              <text x="95" y="166" text-anchor="middle" fill="#a1a1aa" font-size="11">Discussion surface</text>
              <text x="95" y="182" text-anchor="middle" fill="#a1a1aa" font-size="11">postEventId link</text>

              <line x1="170" y1="156" x2="218" y2="156" stroke="#e4e4e7" stroke-width="2" marker-end="url(#dev-arrow)" />

              <rect x="222" y="88" width="180" height="136" rx="14" fill="#18181b" stroke="#e4e4e7" stroke-width="1.5" />
              <text x="312" y="116" text-anchor="middle" fill="#fafafa" font-size="14" font-weight="700">Kind 30079 room</text>
              <text x="312" y="138" text-anchor="middle" fill="#d4d4d8" font-size="11">policy · authVersion</text>
              <text x="312" y="156" text-anchor="middle" fill="#d4d4d8" font-size="11">moderators · recordingPolicy</text>
              <text x="312" y="174" text-anchor="middle" fill="#d4d4d8" font-size="11">PBKDF2 verifier public key</text>
              <text x="312" y="196" text-anchor="middle" fill="#67e8f9" font-size="11">signed by host pubkey</text>

              <line x1="402" y1="140" x2="448" y2="112" stroke="#e4e4e7" stroke-width="2" marker-end="url(#dev-arrow)" />
              <line x1="402" y1="156" x2="448" y2="156" stroke="#e4e4e7" stroke-width="2" marker-end="url(#dev-arrow)" />
              <line x1="402" y1="172" x2="448" y2="200" stroke="#e4e4e7" stroke-width="2" marker-end="url(#dev-arrow)" />

              <rect x="452" y="66" width="186" height="180" rx="14" fill="#0c0c0f" stroke="#27272a" />
              <text x="545" y="94" text-anchor="middle" fill="#fafafa" font-size="14" font-weight="700">Nostr relays</text>
              <text x="545" y="122" text-anchor="middle" fill="#f4f4f5" font-size="11">Kind 1075 control</text>
              <text x="545" y="146" text-anchor="middle" fill="#86efac" font-size="11">Kind 20070 presence</text>
              <text x="545" y="170" text-anchor="middle" fill="#67e8f9" font-size="11">Kind 20069 NIP-04 signal</text>
              <text x="545" y="196" text-anchor="middle" fill="#a1a1aa" font-size="11">metadata only</text>
              <text x="545" y="216" text-anchor="middle" fill="#fca5a5" font-size="11">no live audio</text>

              <line x1="638" y1="156" x2="684" y2="156" stroke="#e4e4e7" stroke-width="2" marker-end="url(#dev-arrow)" />

              <rect x="688" y="66" width="192" height="180" rx="14" fill="#18181b" stroke="#67e8f9" stroke-width="1.5" />
              <text x="784" y="94" text-anchor="middle" fill="#fafafa" font-size="14" font-weight="700">AudioRoomSession</text>
              <text x="784" y="122" text-anchor="middle" fill="#d4d4d8" font-size="11">WebRTC relay tree</text>
              <text x="784" y="146" text-anchor="middle" fill="#d4d4d8" font-size="11">AES-256-GCM PCM packets</text>
              <text x="784" y="170" text-anchor="middle" fill="#d4d4d8" font-size="11">16 kHz mono · 20 ms frames</text>
              <text x="784" y="194" text-anchor="middle" fill="#f4f4f5" font-size="11">VAD · active speakers</text>
              <text x="784" y="218" text-anchor="middle" fill="#a1a1aa" font-size="11">optional local MP4 recorder</text>
            </svg>
          </div>
          <div class="module-grid">
            <div class="module-card"><strong>audioProtocol.ts</strong><span>Validation, room metadata, control reducer, speaking proofs, recording policy.</span></div>
            <div class="module-card"><strong>audioRoomSession.ts</strong><span>Joined session: presence, peers, signaling, permissions, PTT/VAD, routing, PCM tap.</span></div>
            <div class="module-card"><strong>audioTopology.ts</strong><span>Deterministic rooted relay tree, child capacity, failover root selection.</span></div>
            <div class="module-card"><strong>audioPackets.ts</strong><span>60-byte header, AES-256-GCM PCM packets, mutable TTL forwarding, replay dedupe.</span></div>
            <div class="module-card"><strong>audioMedia.ts / vad.ts</strong><span>Worklet/ScriptProcessor capture, jitter playback, energy/adaptive-noise VAD.</span></div>
            <div class="module-card"><strong>audioActivity.ts / recording.ts</strong><span>RMS active-speaker tracker and optional MP4 recorder with local history.</span></div>
          </div>
        </section>

        <!-- 2. Versioning -->
        <section id="versioning" class="doc-section">
          <div class="section-head">
            <h2><Braces :size="20" /> Versioning &amp; capabilities</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <ul class="doc-list">
            <li><strong>Protocol id:</strong> <code class="inline-code">nostr-webrtc/1</code>; <code class="inline-code">PROTOCOL_VERSION = 1</code>. Every payload carries <code class="inline-code">v: 1</code> and a <code class="inline-code">type</code> discriminator.</li>
            <li><strong>authVersion:</strong> starts at 1; changing speaking policy or password increments it and invalidates old grants/control events immediately.</li>
            <li><strong>Legacy defaults:</strong> older kind-30079 rooms without <code class="inline-code">recordingPolicy</code> parse as <code class="inline-code">host-and-moderators</code>; presence without <code class="inline-code">micEnabled</code>/<code class="inline-code">transmitting</code> is accepted and advertised conservatively as false.</li>
            <li><strong>Additive compatibility:</strong> unknown JSON fields are ignored; new control actions (<code class="inline-code">recording-start</code>/<code class="inline-code">recording-stop</code>) are safely ignored by older clients because they never alter speaking permissions or audio delivery.</li>
            <li><strong>Feature detection:</strong> MP4 recording capability is detected client-side with <code class="inline-code">MediaRecorder.isTypeSupported</code>. Recording is optional for third-party clients.</li>
            <li><strong>Change policy:</strong> additive v1 changes are allowed when old clients can safely ignore them; breaking changes require a protocol version bump and manual revision.</li>
          </ul>
          <div class="status-callout proposed">
            <Sparkles :size="15" />
            <span><strong>Proposed / not implemented:</strong> explicit capability arrays in room metadata, protocol v2 negotiation, and cross-version feature matrices. Do not send or rely on these in v1.</span>
          </div>
        </section>

        <!-- 3. Events -->
        <section id="events" class="doc-section">
          <div class="section-head">
            <h2><FileCode2 :size="20" /> Nostr events &amp; kinds</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>
            Proprietary Nostr Pub events — including the audio events below — are signed and filtered with
            <code class="inline-code">["t", hashtag]</code> (default <code class="inline-code">nostr-pub</code>). The
            interoperable social client (Subscriptions default / opt-in Global kind-1 feeds, kind-0/3, NIP-17 kind-1059
            DMs, NIP-51 lists, NIP-23 articles, NIP-65/10050 relays, NIP-50 search, NIP-57 zaps, Blossom) uses standard
            NIP filters and does not require the app hashtag; see the API & Protocol page and manual §25. Audio
            conversations use four kinds:
          </p>
          <div class="table-wrap">
            <table class="dev-table">
              <thead><tr><th>Kind</th><th>Event</th><th>Relay behavior</th><th>Author</th><th>Payload</th></tr></thead>
              <tbody>
                <tr><td><code>30079</code></td><td>Audio room metadata</td><td>Addressable (<code>d = conversationId</code>)</td><td>Post creator / host</td><td>Policy, password verifier, authVersion, moderators, recordingPolicy, post link, live flag</td></tr>
                <tr><td><code>1075</code></td><td>Audio control</td><td>Regular, stored</td><td>Listener / creator / moderator / recorder</td><td>Speak requests, grants, rejections, revocations, moderator changes, participant removal, recording start/stop</td></tr>
                <tr><td><code>20070</code></td><td>Audio presence</td><td>Ephemeral (forwarded only)</td><td>Any participant</td><td>Online/leave heartbeat, display name, topology metrics, optional mic/transmit flags</td></tr>
                <tr><td><code>20069</code></td><td>Signal</td><td>Ephemeral (forwarded only)</td><td>WebRTC peer / key holder</td><td>NIP-04 encrypted <code>offer</code>, <code>answer</code>, <code>key-request</code>, <code>key-offer</code></td></tr>
              </tbody>
            </table>
          </div>
          <p class="hint-row">
            <Info :size="14" /> All events validate signatures and author/pubkey agreement; signal events older than 180 s are ignored and event ids are deduped.
            Live audio never appears in any Nostr event.
          </p>
        </section>

        <!-- 4. Identity -->
        <section id="identity" class="doc-section">
          <div class="section-head">
            <h2><KeyRound :size="20" /> Identity</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>
            Identity is a standard Nostr secp256k1 key pair. Public keys are 32-byte lowercase hex and rendered as
            <code class="inline-code">npub1…</code>. The local identity is stored locally and exposed through
            <code class="inline-code">window.NostrPub.identity</code>; audio signaling reuses NIP-04 DM encryption
            (<code class="inline-code">#p</code> tags the recipient). NIP-07 public-event signing and NIP-49 encrypted
            key export/import are optional explicit actions; NIP-44/NIP-17, NIP-49 export and legacy encryption still
            require the local identity key (NIP-07 cannot decrypt/encrypt private payloads).
          </p>
          <ul class="doc-list">
            <li><strong>Creator:</strong> pubkey equal to room <code class="inline-code">hostPubkey</code>.</li>
            <li><strong>Moderator:</strong> listed in room metadata or added via signed host control events.</li>
            <li><strong>Speaker:</strong> holds an active non-revoked speaker grant for the current <code class="inline-code">authVersion</code>.</li>
            <li><strong>Listener:</strong> every other participant; can listen and publish control requests but cannot transmit audio.</li>
          </ul>
          <div class="status-callout proposed">
            <Sparkles :size="15" />
            <span><strong>Proposed / not implemented:</strong> per-device subkeys, delegated signing, in-conversation key rotation. In v1 one pubkey identifies the participant.</span>
          </div>
        </section>

        <!-- 5. Rooms -->
        <section id="rooms" class="doc-section">
          <div class="section-head">
            <h2><Radio :size="20" /> Rooms &amp; lifecycle</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>
            The post creator opens a room linked to their post via kind 30079. Listeners join with microphone off;
            speaking permissions are granted cryptographically; the host ends the room with <code class="inline-code">live: false</code>.
          </p>
          <CodeBlock :code="presenceJson" language="json" title="Kind 20070 presence payload (ephemeral)" />
          <div class="table-wrap">
            <table class="dev-table">
              <thead><tr><th>Metadata field</th><th>Rule</th></tr></thead>
              <tbody>
                <tr><td><code>conversationId</code></td><td>3–80 chars <code>[A-Za-z0-9_-]</code>, equals event <code>d</code> tag</td></tr>
                <tr><td><code>policy</code></td><td><code>open</code> · <code>password</code> · <code>moderator</code> · <code>password+moderator</code></td></tr>
                <tr><td><code>password</code></td><td>PBKDF2 verifier config only: <code>{ v, salt, iterations, publicKey }</code>; never plaintext</td></tr>
                <tr><td><code>recordingPolicy</code></td><td><code>host-and-moderators</code> (default) · <code>host-only</code> · <code>disabled</code></td></tr>
                <tr><td><code>authVersion</code></td><td>Integer ≥ 1; increments on speaking policy/password changes</td></tr>
                <tr><td><code>moderators</code></td><td>Unique 64-hex list, max 32, excluding host</td></tr>
                <tr><td><code>donationAddress</code> / <code>donationNetwork</code></td><td>Optional validated Bitcoin donation configuration</td></tr>
              </tbody>
            </table>
          </div>
          <div class="status-callout proposed">
            <Sparkles :size="15" />
            <span><strong>Proposed / not implemented:</strong> scheduled rooms, cross-post broadcast rooms, room directories, separate room passwords.</span>
          </div>
        </section>

        <!-- 6. Presence -->
        <section id="presence" class="doc-section">
          <div class="section-head">
            <h2><Activity :size="20" /> Presence</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>
            Presence is ephemeral (<code class="inline-code">kind 20070</code>), ordered by <code class="inline-code">seq</code>
            and event <code class="inline-code">created_at</code>, and expires after the presence TTL. Because relays do not
            replay ephemeral events, clients re-publish their own presence when discovering a newcomer.
          </p>
          <ul class="doc-list">
            <li><strong>online / leave:</strong> <code class="inline-code">online: false</code> removes the participant and closes stale peers.</li>
            <li><strong>Topology metrics:</strong> <code class="inline-code">maxChildren</code> (0..12), <code class="inline-code">load</code> (0..32), <code class="inline-code">health</code> (0..1), <code class="inline-code">parentId</code>, <code class="inline-code">depth</code>; untrusted values are clamped.</li>
            <li><strong>Media flags:</strong> optional <code class="inline-code">micEnabled</code>, <code class="inline-code">transmitting</code>, <code class="inline-code">cameraEnabled</code> and <code class="inline-code">screenSharing</code> feed the participant/video UI. They are <em>not</em> used as proof of active speech; camera/screen flags only control tile visibility while actual frames arrive encrypted separately.</li>
            <li><strong>Heartbeat:</strong> default 7000 ms; TTL 21000 ms (tests shorten via query params).</li>
          </ul>
          <div class="status-callout proposed">
            <Sparkles :size="15" />
            <span><strong>Proposed / not implemented:</strong> signed receipts, rich presence reasons, bandwidth telemetry beyond coarse health/load.</span>
          </div>
        </section>

        <!-- 7. Signaling -->
        <section id="signaling" class="doc-section">
          <div class="section-head">
            <h2><Waypoints :size="20" /> Signaling &amp; media key</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>
            Signaling reuses the existing ephemeral kind <code class="inline-code">20069</code> with marker
            <code class="inline-code">nostr-audio-signal</code>. Payloads are NIP-04 encrypted JSON to the recipient; SDP must
            start with <code class="inline-code">v=0</code> and be ≤ 120,000 chars, timestamps must be within 180 s, and nonces/ids are validated.
          </p>
          <div class="signal-grid">
            <div class="signal-card"><strong>offer</strong><span>SDP offer from lower-pubkey neighbor to higher-pubkey neighbor over tree data channels.</span></div>
            <div class="signal-card"><strong>answer</strong><span>SDP answer for an incoming offer.</span></div>
            <div class="signal-card"><strong>key-request</strong><span>Asked by a participant without the conversation media key.</span></div>
            <div class="signal-card"><strong>key-offer</strong><span>Encrypted delivery of the 32-byte AES-GCM conversation key (64 hex). Host may rotate; non-host peers cannot override a held key.</span></div>
          </div>
          <div class="status-callout proposed">
            <Sparkles :size="15" />
            <span><strong>Proposed / not implemented:</strong> trickle ICE over Nostr, TURN credential vending, multi-device signal fan-out.</span>
          </div>
        </section>

        <!-- 8. Topology -->
        <section id="topology" class="doc-section">
          <div class="section-head">
            <h2><Network :size="20" /> Topology &amp; routing</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>
            All clients run the same deterministic planner on presence metrics, so they converge on the same rooted tree
            without a central coordinator. Only tree neighbors maintain WebRTC connections; other peers are reached by
            encrypted packet forwarding.
          </p>
          <div class="diagram-card" data-testid="developer-diagram-topology">
            <svg viewBox="0 0 900 300" role="img" aria-label="Relay tree topology diagram with host root, relay node and leaves forwarding encrypted audio">
              <title>Deterministic P2P audio relay tree</title>
              <defs>
                <marker id="dev-arrow-2" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="#67e8f9" />
                </marker>
              </defs>
              <rect x="340" y="20" width="220" height="66" rx="14" fill="#18181b" stroke="#e4e4e7" stroke-width="1.5" />
              <text x="450" y="47" text-anchor="middle" fill="#fafafa" font-size="14" font-weight="700">Root · Host / Creator</text>
              <text x="450" y="67" text-anchor="middle" fill="#a1a1aa" font-size="11">depth 0 · root if online, else healthiest peer</text>

              <line x1="450" y1="86" x2="250" y2="150" stroke="#67e8f9" stroke-width="2" marker-end="url(#dev-arrow-2)" />
              <line x1="450" y1="86" x2="650" y2="150" stroke="#67e8f9" stroke-width="2" marker-end="url(#dev-arrow-2)" />
              <text x="310" y="114" text-anchor="middle" fill="#86efac" font-size="10.5">DTLS + AES-GCM packets</text>
              <text x="590" y="114" text-anchor="middle" fill="#86efac" font-size="10.5">unreliable npub-audio</text>

              <rect x="140" y="154" width="220" height="66" rx="14" fill="#111114" stroke="#27272a" />
              <text x="250" y="181" text-anchor="middle" fill="#fafafa" font-size="13" font-weight="700">Relay peer · depth 1</text>
              <text x="250" y="200" text-anchor="middle" fill="#a1a1aa" font-size="11">forwards ciphertext · TTL−1 · dedupe</text>

              <rect x="540" y="154" width="220" height="66" rx="14" fill="#111114" stroke="#27272a" />
              <text x="650" y="181" text-anchor="middle" fill="#fafafa" font-size="13" font-weight="700">Relay peer · depth 1</text>
              <text x="650" y="200" text-anchor="middle" fill="#a1a1aa" font-size="11">capacity shrinks with load / low health</text>

              <line x1="250" y1="220" x2="170" y2="256" stroke="#67e8f9" stroke-width="2" marker-end="url(#dev-arrow-2)" />
              <line x1="250" y1="220" x2="330" y2="256" stroke="#67e8f9" stroke-width="2" marker-end="url(#dev-arrow-2)" />
              <line x1="650" y1="220" x2="570" y2="256" stroke="#67e8f9" stroke-width="2" marker-end="url(#dev-arrow-2)" />
              <rect x="104" y="252" width="128" height="32" rx="9" fill="#0c0c0f" stroke="#27272a" />
              <text x="168" y="272" text-anchor="middle" fill="#d4d4d8" font-size="11">Leaf listener</text>
              <rect x="270" y="252" width="128" height="32" rx="9" fill="#0c0c0f" stroke="#27272a" />
              <text x="334" y="272" text-anchor="middle" fill="#d4d4d8" font-size="11">Leaf speaker</text>
              <rect x="506" y="252" width="128" height="32" rx="9" fill="#0c0c0f" stroke="#27272a" />
              <text x="570" y="272" text-anchor="middle" fill="#d4d4d8" font-size="11">Leaf listener</text>
              <text x="25" y="230" fill="#67e8f9" font-size="11">No central SFU</text>
              <text x="740" y="50" fill="#a1a1aa" font-size="11">• lower pubkey offers</text>
              <text x="740" y="70" fill="#a1a1aa" font-size="11">• failover re-plans tree</text>
              <text x="740" y="90" fill="#a1a1aa" font-size="11">• depth max 8 by default</text>
            </svg>
          </div>
          <ul class="doc-list">
            <li><strong>Capacity:</strong> <code class="inline-code">floor(maxChildren * (0.35 + 0.65 * health)) - floor(load / 2)</code>, clamped to 0..maxChildren; root floor ≥ 1.</li>
            <li><strong>Parent score:</strong> depth, utilization, child count, low health penalty, load, deterministic pubkey tie-break.</li>
            <li><strong>Forwarding:</strong> parse 60-byte header → reject own stream echo → verify sender role/online → dedupe <code class="inline-code">(streamId, seq)</code> → decrement TTL → forward ciphertext to neighbors excluding sender/origin → decrypt locally if key held.</li>
            <li><strong>Failover:</strong> presence leave/expiry, connection timeout/failure, topology change → close stale peers → recompute plan → initiate new offers automatically.</li>
          </ul>
        </section>

        <!-- 9. Audio transport -->
        <section id="audio" class="doc-section">
          <div class="section-head">
            <h2><Mic :size="20" /> Audio transport</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <ul class="doc-list">
            <li><strong>Capture:</strong> AudioWorklet with ScriptProcessor fallback; resampled to 16 kHz mono Int16 PCM in ~320-sample (~20 ms) frames. Capture only starts after an explicit mic/PTT action and speaking authorization.</li>
            <li><strong>Packet header (60 bytes):</strong> magic <code class="inline-code">NP</code>, version, mutable TTL, 32-byte streamId (speaker pubkey), uint32 seq, uint32 timestamp, reserved, 12-byte IV; ciphertext + 16-byte GCM tag follows.</li>
            <li><strong>Encryption:</strong> AES-256-GCM with AAD covering immutable header bytes + IV, excluding TTL so relays can decrement it without the key. 32-byte media key generated by host and distributed only in encrypted <code class="inline-code">key-offer</code> signals.</li>
            <li><strong>Playback:</strong> per-speaker Web Audio jitter buffer starts ~45 ms ahead and drops excess backlog above ~600 ms instead of accumulating delay.</li>
            <li><strong>Gating:</strong> authorization checked before enabling mic, on each VAD/PTT decision, before every packet, and on incoming stream receive.</li>
          </ul>
        </section>

        <!-- 9.1 Video & screen share -->
        <section id="video" class="doc-section">
          <div class="section-head">
            <h2><MonitorUp :size="20" /> Video &amp; screen sharing</h2>
            <span class="status-pill status-implemented">Implemented</span>
            <span class="status-pill status-optional">Speakers only · viewers watch</span>
          </div>
          <p>
            Authorized speakers (creator, moderators and granted speakers) can turn on their <strong>camera</strong> or
            share their <strong>screen/window</strong> inside any post conversation. Audio, camera and screen frames all
            use the same AES-256-GCM conversation media key and the same encrypted P2P relay tree — nothing is sent to
            Nostr or uploaded to a server.
          </p>
          <div class="mix-flow">
            <span class="mix-node">getUserMedia / getDisplayMedia</span>
            <ArrowRight :size="16" />
            <span class="mix-node">canvas JPEG (480×270 @ ~3fps / 640×360 @ ~2fps)</span>
            <ArrowRight :size="16" />
            <span class="mix-node">≤6 KB chunks</span>
            <ArrowRight :size="16" />
            <span class="mix-node accent">v2 AES-GCM packets → relay tree</span>
            <ArrowRight :size="16" />
            <span class="mix-node">decrypt + reassemble + live video stage</span>
          </div>
          <ul class="doc-list">
            <li><strong>Transport:</strong> a distinct <code class="inline-code">version 2</code> 68-byte header on the existing
              <code class="inline-code">npub-audio</code> data channel: magic, version, mutable TTL, streamId, frame seq, timestamp,
              kind (<code class="inline-code">1 camera</code> / <code class="inline-code">2 screen</code>), IV, chunk index/count;
              AAD covers all immutable header bytes including chunk info. Each chunk is independently encrypted so one lost
              chunk only drops that frame, never stalls the relay path.</li>
            <li><strong>Forwarding:</strong> relays forward ciphertext with TTL decrement after checking the stream origin is an
              authorized speaker, online, and the frame/chunk is not a replay; they do not need the media key. Dedupe is keyed
              by <code>streamId:kind:seq:chunkIndex</code> with bounded windows. Partial frames are cleaned up after 5 s.</li>
            <li><strong>UI:</strong> <code>ConversationVideoStage.vue</code> renders full-width shared-screen tiles and camera tiles
              with local live preview (<code>&lt;video&gt;</code> from the captured MediaStream, muted/mirrored camera) and remote
              decrypted JPEG frames (<code>blob:</code> URLs from decoded <code>Image</code> snapshots); placeholders appear while
              waiting for the first frame. <code>ParticipantView</code> shows Camera/Screen badges and
              <code>data-camera</code>/<code>data-screen</code> attributes.</li>
            <li><strong>Permissions/privacy:</strong> listeners can watch streams but must obtain speaking permission before
              enabling camera/screen share; revoking a speaker or removing a participant stops capture immediately and clears
              their tiles locally/remotely. Video/screen toggles are advertised as optional presence flags
              <code class="inline-code">cameraEnabled</code>/<code class="inline-code">screenSharing</code>.</li>
            <li><strong>Recording integration:</strong> <code>AudioConversationPanel</code> passes each participant's latest decoded
              camera/screen snapshot into <code>drawCompositionFrame</code>, so recorded MP4 participant cards show live video/screen
              content instead of only initials when available.</li>
            <li><strong>Honest limits:</strong> this is frame-based JPEG over data channels, not a WebRTC video track/SFU; it is
              bandwidth-heavy for many simultaneous sharers (relayed per subtree), frame rates are intentionally modest, and
              screens are letterboxed. Older v1 clients ignore version-2 packets and therefore do not relay video through their
              nodes. Screen capture requires browser/WebView <code class="inline-code">getDisplayMedia</code> support; Android WebView
              camera works through the existing native permission bridge, while unsupported screen capture shows a clear error
              instead of failing silently.</li>
          </ul>
          <CodeBlock :code="videoSample" language="ts" title="Encrypted video/screen frame helpers" />
        </section>

        <!-- 10. Mixing -->
        <section id="mixing" class="doc-section">
          <div class="section-head">
            <h2><Volume2 :size="20" /> Audio mixing</h2>
            <span class="status-pill status-implemented">Implemented</span>
            <span class="status-pill status-optional">Recording mix is optional client capability</span>
          </div>
          <p>
            There is no central live mixer. Live playback schedules each remote speaker separately through Web Audio;
            local microphone capture is not routed to local speakers (zero-gain sink), preventing feedback loops.
          </p>
          <p>
            The optional recorder builds an isolated recording mix graph fed by session PCM taps (local captured frames +
            decrypted remote frames, each once):
          </p>
          <div class="mix-flow">
            <span class="mix-node">Local PCM tap</span>
            <span class="mix-node">Remote decrypted PCM taps</span>
            <ArrowRight :size="16" />
            <span class="mix-node">per-stream gain 0.62</span>
            <ArrowRight :size="16" />
            <span class="mix-node">mix gain 0.85</span>
            <ArrowRight :size="16" />
            <span class="mix-node">compressor −18 dB / 6:1</span>
            <ArrowRight :size="16" />
            <span class="mix-node">limiter −3 dB / 20:1</span>
            <ArrowRight :size="16" />
            <span class="mix-node accent">MediaStreamDestination → MediaRecorder</span>
          </div>
          <ul class="doc-list">
            <li><strong>No duplication:</strong> own stream ids are ignored; remote packets are deduped before decryption/tap; each stream contributes once.</li>
            <li><strong>No feedback:</strong> recording graph only targets the recorder stream plus a zero-gain keep-alive to <code class="inline-code">AudioContext.destination</code>.</li>
            <li><strong>No clipping:</strong> per-stream/mix headroom, compressor and final limiter; graph and context are torn down on stop/abort/failure.</li>
          </ul>
          <div class="status-callout proposed">
            <Sparkles :size="15" />
            <span><strong>Proposed / not implemented:</strong> stereo mixing, panning, ducking, remote noise suppression, server-side mixing.</span>
          </div>
        </section>

        <!-- 11. VAD -->
        <section id="vad" class="doc-section">
          <div class="section-head">
            <h2><Gauge :size="20" /> VAD &amp; active speakers</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>Two distinct mechanisms exist and must not be confused:</p>
          <div class="two-col">
            <div class="info-card">
              <strong><Mic :size="14" /> Local transmission VAD (`vad.ts`)</strong>
              <ul class="doc-list compact">
                <li>Input: local Float32 capture frames; RMS dBFS with adaptive noise floor.</li>
                <li>Threshold: <code>max(-48 dBFS, noiseFloor + 12 dB)</code>.</li>
                <li>Attack 60 ms, hangover 320 ms; noise floor adapts only while speech inactive.</li>
                <li>Only gates optional automatic transmission mode; PTT works separately.</li>
              </ul>
            </div>
            <div class="info-card">
              <strong><Volume2 :size="14" /> Active-speaker tracker (`audioActivity.ts`)</strong>
              <ul class="doc-list compact">
                <li>Computed from actual PCM RMS on local capture and decrypted remote frames.</li>
                <li>Exponential smoothing (0.35), activation −42 dBFS, release −50 dBFS, attack 80 ms, release 450 ms, floor −70 dBFS.</li>
                <li>Independent per-pubkey entries: multiple simultaneous speakers supported.</li>
                <li><strong>Mic activation never equals speech:</strong> silent mic remains non-speaking; missing key means no decrypt/measurement.</li>
                <li>Local speaking additionally requires transmitting/authorized-to-transmit state.</li>
              </ul>
            </div>
          </div>
          <p>
            <strong>Participant View (`ParticipantView.vue`)</strong> renders avatar/name/role/mic/connection/active-speaker,
            ring + equalizer + level meter, moderation actions, summary counts and pagination (12 per page) for large rooms.
            Data attributes preserved/added: <code class="inline-code">.audio-participant[data-pubkey][data-role][data-speaking][data-mic][data-connection]</code>.
          </p>
        </section>

        <!-- 12. Permissions -->
        <section id="permissions" class="doc-section">
          <div class="section-head">
            <h2><ShieldCheck :size="20" /> Permissions &amp; moderation</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <div class="table-wrap">
            <table class="dev-table">
              <thead><tr><th>Policy</th><th>Auto-grant</th><th>Password proof</th><th>Moderator approval</th></tr></thead>
              <tbody>
                <tr><td><code>open</code></td><td>Yes</td><td>No</td><td>No</td></tr>
                <tr><td><code>password</code></td><td>Yes after proof verification</td><td>Yes</td><td>No</td></tr>
                <tr><td><code>moderator</code></td><td>No</td><td>No</td><td>Yes</td></tr>
                <tr><td><code>password+moderator</code></td><td>No</td><td>Yes</td><td>Yes</td></tr>
              </tbody>
            </table>
          </div>
          <ul class="doc-list">
            <li><strong>Request lifecycle:</strong> <code>none → pending → approved | rejected | cancelled | revoked</code>. Duplicate pending requests and self-approval are rejected.</li>
            <li><strong>Password proofs:</strong> PBKDF2-HMAC-SHA-256 (default 210,000 iterations, allowed 10k–2M) + fresh 16-byte salt → private scalar via SHA-256/domain separation → compressed secp256k1 public key published only. Listener signs <code>nostr-pub/audio-speak-proof/v1|conversationId|requestId|requesterPubkey|issuedAt</code>; moderators verify with the published key.</li>
            <li><strong>Control actions (kind 1075):</strong> <code>speak-request</code>, <code>speak-cancel</code>, <code>speak-grant</code>, <code>speak-reject</code>, <code>speak-revoke</code>, <code>moderator-add</code>, <code>moderator-remove</code>, <code>participant-remove</code>, <code>recording-start</code>, <code>recording-stop</code>.</li>
            <li><strong>Reducer:</strong> rejects replayed event ids, mismatched conversation, stale <code>authVersion</code>, and unauthorized actors. Revocation/removal immediately stops local capture/transmission and remote peers drop that stream id.</li>
            <li><strong>Recording policy:</strong> <code>host-and-moderators</code> / <code>host-only</code> / <code>disabled</code>; only one active announced recording per room.</li>
          </ul>
        </section>

        <!-- 13. Security -->
        <section id="security" class="doc-section">
          <div class="section-head">
            <h2><LockKeyhole :size="20" /> Security &amp; privacy</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <ul class="doc-list">
            <li><strong>Media confidentiality:</strong> AES-256-GCM end-to-end PCM encryption over DTLS WebRTC data channels; relays forward ciphertext without needing the media key.</li>
            <li><strong>Key distribution:</strong> random 32-byte key shared only inside NIP-04 encrypted responses; host-only rotation prevents a random peer replacing a held key.</li>
            <li><strong>Authorization integrity:</strong> all grants/revocations/moderation are signed events folded by the same reducer; stream origin authorization is checked before transmit and receive.</li>
            <li><strong>Passwords:</strong> never stored plaintext or published; only PBKDF2 verifier public key/salt/iterations. Metadata is public, so weak passwords can be tested offline — use strong passwords or moderator approval.</li>
            <li><strong>Recording visibility:</strong> local recorder shows a visible indicator and publishes <code>recording-start</code>/<code>recording-stop</code>; every client displays active recording state and notifies participants. Recording stays on the recorder's device; nothing is uploaded by the app.</li>
          </ul>
          <div class="status-callout warn">
            <TriangleExclamationPoint :size="15" />
            <span><strong>Honest limitations:</strong> a modified client can record without announcing; authorized listeners hold the media key by design; TURN sees connection metadata; relays can drop events or partition the tree; there is no DRM or post-quantum crypto.</span>
          </div>
        </section>

        <!-- 14. Recording -->
        <section id="recording" class="doc-section">
          <div class="section-head">
            <h2><Video :size="20" /> Conversation recording</h2>
            <span class="status-pill status-optional">Optional client capability · implemented in this client</span>
          </div>
          <p>
            Recording is a local, optional client feature implemented in <code class="inline-code">src/lib/recording.ts</code>
            and wired into <code class="inline-code">AudioConversationPanel.vue</code>. Third-party clients can participate fully
            without implementing it; if they do, they must honor room <code class="inline-code">recordingPolicy</code>,
            announce start/stop with kind-1075 control events and show a visible indicator.
          </p>
          <div class="lifecycle-row">
            <span class="life-step">idle</span><ArrowRight :size="14" /><span class="life-step">requesting_permissions</span><ArrowRight :size="14" /><span class="life-step active">recording</span><ArrowRight :size="14" /><span class="life-step">stopping</span><ArrowRight :size="14" /><span class="life-step">processing</span><ArrowRight :size="14" /><span class="life-step done">completed</span>
          </div>
          <div class="diagram-card" data-testid="developer-diagram-recording">
            <svg viewBox="0 0 900 240" role="img" aria-label="Recording pipeline from local and remote PCM through mixer to MP4 and local history">
              <title>Optional recording pipeline</title>
              <defs>
                <marker id="dev-arrow-3" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" fill="#e4e4e7" />
                </marker>
              </defs>
              <rect x="20" y="30" width="170" height="58" rx="12" fill="#111114" stroke="#27272a" />
              <text x="105" y="54" text-anchor="middle" fill="#fafafa" font-size="12.5" font-weight="700">Local mic frames</text>
              <text x="105" y="72" text-anchor="middle" fill="#a1a1aa" font-size="10.5">session capture tap</text>
              <rect x="20" y="130" width="170" height="58" rx="12" fill="#111114" stroke="#27272a" />
              <text x="105" y="154" text-anchor="middle" fill="#fafafa" font-size="12.5" font-weight="700">Remote decrypted PCM</text>
              <text x="105" y="172" text-anchor="middle" fill="#a1a1aa" font-size="10.5">deduped per stream</text>
              <line x1="190" y1="59" x2="234" y2="95" stroke="#e4e4e7" stroke-width="2" marker-end="url(#dev-arrow-3)" />
              <line x1="190" y1="159" x2="234" y2="123" stroke="#e4e4e7" stroke-width="2" marker-end="url(#dev-arrow-3)" />
              <rect x="238" y="64" width="190" height="90" rx="12" fill="#18181b" stroke="#e4e4e7" stroke-width="1.5" />
              <text x="333" y="90" text-anchor="middle" fill="#fafafa" font-size="12.5" font-weight="700">Recording-only mix graph</text>
              <text x="333" y="110" text-anchor="middle" fill="#d4d4d8" font-size="10.5">gain 0.62/stream · 0.85 mix</text>
              <text x="333" y="127" text-anchor="middle" fill="#d4d4d8" font-size="10.5">compressor → limiter</text>
              <text x="333" y="144" text-anchor="middle" fill="#67e8f9" font-size="10.5">no live feedback path</text>
              <line x1="428" y1="109" x2="472" y2="109" stroke="#e4e4e7" stroke-width="2" marker-end="url(#dev-arrow-3)" />
              <rect x="476" y="64" width="190" height="90" rx="12" fill="#111114" stroke="#27272a" />
              <text x="571" y="90" text-anchor="middle" fill="#fafafa" font-size="12.5" font-weight="700">MediaRecorder (MP4)</text>
              <text x="571" y="110" text-anchor="middle" fill="#d4d4d8" font-size="10.5">video/mp4;codecs=avc1…,opus</text>
              <text x="571" y="127" text-anchor="middle" fill="#d4d4d8" font-size="10.5">+ canvas 1280×720 @ 15 fps</text>
              <text x="571" y="144" text-anchor="middle" fill="#86efac" font-size="10.5">verify ISO-BMFF ftyp</text>
              <line x1="666" y1="109" x2="710" y2="109" stroke="#e4e4e7" stroke-width="2" marker-end="url(#dev-arrow-3)" />
              <rect x="714" y="42" width="166" height="58" rx="12" fill="#111114" stroke="#27272a" />
              <text x="797" y="65" text-anchor="middle" fill="#fafafa" font-size="12" font-weight="700">Preview · Download · Share</text>
              <text x="797" y="83" text-anchor="middle" fill="#a1a1aa" font-size="10.5">real .mp4 blob</text>
              <rect x="714" y="120" width="166" height="66" rx="12" fill="#111114" stroke="#27272a" />
              <text x="797" y="145" text-anchor="middle" fill="#fafafa" font-size="12" font-weight="700">IndexedDB history</text>
              <text x="797" y="163" text-anchor="middle" fill="#a1a1aa" font-size="10.5">blob + metadata · max 12</text>
              <text x="797" y="178" text-anchor="middle" fill="#67e8f9" font-size="10.5">delete removes record</text>
            </svg>
          </div>
          <ul class="doc-list">
            <li><strong>Consent/visibility:</strong> pulsing REC indicator with elapsed time; announcement via <code class="inline-code">recording-start</code>/<code class="inline-code">recording-stop</code> control events; other participants receive toasts + in-app notifications and see the active recorder; moderator can stop an announced recording and the recorder saves the partial MP4.</li>
            <li><strong>Audio source:</strong> session <code class="inline-code">onAudioFrame</code> tap feeds every local capture frame and every decrypted remote PCM frame once into the recording mix graph — no parallel live path, no mic-only recording. Latest decoded camera/screen snapshots are also drawn into participant cards in the MP4 composition.</li>
            <li><strong>Actions:</strong> preview via <code class="inline-code">&lt;video controls&gt;</code>, Download MP4 (Android native chunked download bridge; anchor download in browsers), Share via <code class="inline-code">navigator.share</code> files when supported, Delete (revokes URL + deletes IndexedDB record), local history survives reloads via IndexedDB.</li>
            <li><strong>Cleanup/resilience:</strong> stop/abort/failure disconnects audio nodes, stops tracks, closes AudioContext, clears timers and chunks; leaving/ending the room stops active recording; component unmount disposes recorder.</li>
            <li><strong>Honest errors:</strong> unsupported MP4 encoding, empty data, invalid container, announcement failure or unavailable share are reported explicitly; WebM is never renamed.</li>
          </ul>
        </section>

        <!-- 15. MP4 -->
        <section id="mp4" class="doc-section">
          <div class="section-head">
            <h2><Clapperboard :size="20" /> MP4 export &amp; composition</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>
            The recorder selects the first supported native MediaRecorder MP4 MIME candidate:
            <code class="inline-code">video/mp4;codecs=avc1.42E01E,opus</code>,
            <code class="inline-code">avc1.42001E</code>,
            <code class="inline-code">vp09.00.10.08</code>,
            <code class="inline-code">av01.0.04M.08</code>, then generic <code class="inline-code">video/mp4</code>.
            It never substitutes WebM or renames a non-MP4 container.
          </p>
          <div class="two-col">
            <div class="info-card">
              <strong>Branded video composition</strong>
              <ul class="doc-list compact">
                <li>Canvas 1280×720, 15 fps, warm pub gradient + wood lines.</li>
                <li>Nostr Pub logo mark/tagline, room title, pulsing REC timer pill, host/date footer.</li>
                <li>Up to 9 participant cards: active speakers first, initials avatar, name, role pill, mic/voice status and equalizer bars; overflow count.</li>
                <li>Single MediaStream contains canvas video track + mixed audio track → synchronized timestamps in one MP4 container.</li>
              </ul>
            </div>
            <div class="info-card">
              <strong>Validation &amp; acceptance</strong>
              <ul class="doc-list compact">
                <li><code>isMp4FtypBlob</code> requires <code>ftyp</code> at byte offset 4 before success.</li>
                <li>Empty chunks or invalid container fail explicitly with a user-visible error.</li>
                <li>E2E test extracts the recorded blob and runs <code>ffprobe</code> (available at <code>/usr/bin/ffprobe</code>): real mp4 container, H.264/avc1 video, Opus audio, 1280×720, ≈15 fps (10–20 accepted), duration &gt; 0, sync tolerance (observed video/audio durations within ~0.03 s).</li>
                <li>Chrome 153 test probe confirmed explicit MIME produces genuine H.264+Opus MP4 with <code>mov,mp4,m4a,3gp,3g2,mj2</code>.</li>
              </ul>
            </div>
          </div>
          <CodeBlock :code="ffprobeSample" language="bash" title="ffprobe MP4 verification" />
          <div class="status-callout proposed">
            <Sparkles :size="15" />
            <span><strong>Proposed / not implemented:</strong> AAC audio, configurable resolutions/fps, bundled ffmpeg.wasm remux, subtitle tracks, cloud transcode.</span>
          </div>
        </section>

        <!-- 16. API -->
        <section id="api" class="doc-section">
          <div class="section-head">
            <h2><Code :size="20" /> JavaScript API</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <p>
            Canonical global <code class="inline-code">window.NostrPub</code> (backwards-compatible aliases
            <code class="inline-code">window.NostrHall</code>, <code class="inline-code">window.NostrWebRTC</code>). The
            <code class="inline-code">audio</code> namespace mirrors UI actions and returns JSON-safe snapshots.
          </p>
          <CodeBlock :code="sessionSnapshot" language="js" title="Session snapshot & participant state" />
          <div class="api-list">
            <span><code>audio.rooms()</code> · <code>liveRooms()</code> · <code>room(id)</code> · <code>roomsForPost(postId, includeEnded?)</code></span>
            <span><code>createRoom({ postEventId, title, policy, password?, recordingPolicy?, hostName?, moderators?, donationAddress? })</code></span>
            <span><code>updateRoom(id, { policy?, password?, recordingPolicy?, title?, hostName?, moderators?, donationAddress?, donationNetwork? })</code></span>
            <span><code>endRoom(id)</code> · <code>join(id, { name? })</code> · <code>leave()</code> · <code>current()</code> · <code>refresh()</code></span>
            <span><code>requestToSpeak(password?)</code> · <code>cancelSpeakRequest()</code> · <code>approveSpeak(requestId)</code> · <code>rejectSpeak(requestId, reason?)</code></span>
            <span><code>revokeSpeaker(pubkey, reason?)</code> · <code>removeParticipant(pubkey, reason?)</code> · <code>addModerator(pubkey)</code> · <code>removeModerator(pubkey)</code></span>
            <span><code>enableMicrophone()</code> · <code>disableMicrophone()</code> · <code>pushToTalkStart()</code> · <code>pushToTalkStop()</code> · <code>enableVoiceDetection()</code> · <code>disableVoiceDetection()</code></span>
            <span><code>enableCamera()</code> · <code>disableCamera()</code> · <code>enableScreenShare()</code> · <code>disableScreenShare()</code></span>
          </div>
          <p>
            <code class="inline-code">current()</code> includes participant fields: <code>pubkey</code>, <code>name</code>,
            <code>role</code>, <code>self</code>, <code>online</code>, <code>speaking</code>, <code>levelDb</code>,
            <code>micEnabled</code>, <code>transmitting</code>, <code>cameraEnabled</code>, <code>screenSharing</code>,
            <code>connection</code> (<code>local</code>/<code>direct</code>/<code>online</code>), topology
            parent/children/depth, health, load; plus session <code>cameraEnabled</code>/<code>cameraError</code>,
            <code>screenSharing</code>/<code>screenError</code>, <code>recording</code> (active announced recording or
            null) and <code>canRecord</code>.
          </p>
          <p class="hint-row">
            <Info :size="14" /> The optional audio/video encoder is exposed by <code>ConversationRecorder</code> and the
            conversation panel UI rather than a separate <code>window.NostrPub.audio.record()</code> method. The API exposes
            the announced recording state and policy predicate; Android WebView downloads use the
            <code>window.NostrHallAndroid</code> bridge automatically via <code>triggerBrowserDownload</code>.
          </p>
        </section>

        <!-- 17. Payloads -->
        <section id="payloads" class="doc-section">
          <div class="section-head">
            <h2><FileCode2 :size="20" /> Payload reference</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <div class="two-col">
            <div class="info-card">
              <strong>Kind 30079 · AudioRoomMetadata</strong>
              <CodeBlock :code="roomMetadataJson" language="json" title="AudioRoomMetadata" />
            </div>
            <div class="info-card">
              <strong>Kind 1075 · AudioControlPayload (in tags: conv + p)</strong>
              <CodeBlock :code="controlJson" language="json" title="recording-start control action" />
            </div>
          </div>
          <CodeBlock :code="participantJson" language="json" title="Participant object in snapshot/UI" />
          <ul class="doc-list">
            <li><strong>Action requirements:</strong> <code>speak-request</code> (<code>requestId</code>); <code>speak-cancel</code> (<code>requestId</code>); <code>speak-grant</code> (<code>requestId</code>, <code>grantId</code>, <code>targetPubkey</code>); <code>speak-reject</code> (<code>requestId</code>, <code>targetPubkey</code>); <code>speak-revoke</code> / moderation (<code>targetPubkey</code>); <code>recording-start</code> / <code>recording-stop</code> (<code>recordingId</code>; optional reason on stop).</li>
            <li><strong>Recording state:</strong> <code>{ recordingId, recorderPubkey, startedAt, stoppedAt|null, stoppedBy|null, reason, updatedAt }</code>.</li>
            <li><strong>Signal payload:</strong> <code>{ v:1, type:"audio-signal", conversationId, kind, senderPubkey, recipientPubkey, sdp?, mediaKey?, at, nonce }</code>.</li>
          </ul>
        </section>

        <!-- 18. Implementation guide -->
        <section id="implementation" class="doc-section">
          <div class="section-head">
            <h2><Route :size="20" /> Implementation guide</h2>
            <span class="status-pill status-implemented">Implemented reference client</span>
          </div>
          <ol class="step-list">
            <li><strong>Identity &amp; relay layer:</strong> standard Nostr keypair + subscriptions filtered by hashtag, <code>#conv</code> for control/presence, <code>#p localPubkey</code> for signals; verify event signatures and author/payload agreement.</li>
            <li><strong>Discover room:</strong> parse kind 30079, validate fields, check <code>live</code> and host authorship.</li>
            <li><strong>Join:</strong> publish kind 20070 presence with unique <code>seq</code> and heartbeat below TTL; re-publish on discovering newcomers. Never call <code>getUserMedia</code> on join.</li>
            <li><strong>Topology:</strong> run deterministic planner over presence nodes; connect only assigned neighbors; lower pubkey offers; gather ICE before sending NIP-04 encrypted kind-20069 SDP; open <code>npub-audio</code> (unordered, unreliable) and <code>npub-control</code> channels.</li>
            <li><strong>Media key:</strong> host generates 32 random bytes; answer key requests with encrypted <code>key-offer</code>; accept host rotation; never publish/log key.</li>
            <li><strong>Permissions:</strong> reduce signed control events with replay/authVersion checks; derive creator/moderator/speaker/listener; enforce before capture and every packet.</li>
            <li><strong>Capture &amp; transmit:</strong> explicit mic action; 16 kHz mono Int16; PTT or optional local VAD; AES-GCM packets with TTL/seq; stop immediately on revoke/remove/mute/blur/visibility loss/unmount.</li>
            <li><strong>Receive &amp; forward:</strong> validate header/origin, dedupe <code>(streamId, seq)</code>, decrement TTL and forward ciphertext to neighbors except sender/origin, decrypt/play if key available, compute active speakers from PCM RMS.</li>
            <li><strong>Moderation &amp; policies:</strong> host/mod actions; policy/password change increments authVersion and resets grants; recording policy limits recorders.</li>
            <li><strong>Optional recording:</strong> announce start/stop, show indicator/consent, mix local + decrypted remote PCM once, export real MP4 or decline gracefully.</li>
            <li><strong>Leave/end:</strong> publish presence offline, close peers, stop timers/capture/recorder; host can set <code>live:false</code>.</li>
          </ol>
        </section>

        <!-- 19. Examples -->
        <section id="examples" class="doc-section">
          <div class="section-head">
            <h2><Play :size="20" /> Examples</h2>
            <span class="status-pill status-implemented">Implemented API</span>
          </div>
          <CodeBlock :code="quickHost" language="js" title="Host — create room, join, push-to-talk" />
          <CodeBlock :code="quickListener" language="js" title="Listener — join with mic off, password proof, request to speak" />
          <div class="two-col">
            <CodeBlock :code="packetExample" language="ts" title="Audio packet + active speaker tracker" />
            <CodeBlock :code="recordingSample" language="ts" title="Optional recording flow (announced, real MP4)" />
          </div>
          <CodeBlock :code="videoSample" language="ts" title="Encrypted camera/screen frames" />
          <CodeBlock :code="verifySample" language="bash" title="Verification commands" />
        </section>

        <!-- 20. Conformance -->
        <section id="conformance" class="doc-section">
          <div class="section-head">
            <h2><CircleCheck :size="20" /> Conformance &amp; tests</h2>
            <span class="status-pill status-implemented">Implemented</span>
          </div>
          <div class="two-col">
            <div class="info-card">
              <strong>Repository verification</strong>
              <ul class="doc-list compact">
                <li><strong>Unit (Vitest):</strong> room/control/presence/signal validation, PBKDF2/secp256k1 proofs, reducer lifecycle/replay/authVersion, recording policy/state, topology invariants, packet crypto/TTL/dedupe, VAD, active-speaker tracker, recording helpers.</li>
                <li><strong>PLAYWRIGHT E2E:</strong> listeners join with mic off, password request-to-speak, PTT forwarding multi-hop, participant view states, recording indicator/notification/result/history, real MP4 extracted and verified with <code>ffprobe</code>, developers page search/TOC/code copy/diagrams/settings link.</li>
                <li><strong>Release gate:</strong> typecheck, unit, build, e2e, release-check, signed Android APK rebuild.</li>
              </ul>
            </div>
            <div class="info-card">
              <strong>Third-party client checklist</strong>
              <ul class="doc-list compact">
                <li>Validates room metadata host/<code>d</code>/verifier; mic capture only after explicit action.</li>
                <li>Enforces role/policy before mic and each packet; no unencrypted key/audio over Nostr.</li>
                <li>Relays ciphertext with TTL decrement + dedupe without needing media key.</li>
                <li>Stops transmit on revoke/remove/mute/blur/visibility/unmount.</li>
                <li>Derives active speakers from PCM energy, never mic-on flags.</li>
                <li>If recording: policy check, visible indicator/consent, start/stop announcements, real MP4, honest errors, local cleanup; never rename WebM to MP4.</li>
              </ul>
            </div>
          </div>
        </section>

        <!-- 21. Troubleshooting -->
        <section id="troubleshooting" class="doc-section">
          <div class="section-head">
            <h2><TriangleExclamationPoint :size="20" /> Troubleshooting</h2>
            <span class="status-pill status-implemented">Implemented diagnostics</span>
          </div>
          <div class="table-wrap">
            <table class="dev-table">
              <thead><tr><th>Symptom</th><th>Likely cause</th><th>Fix</th></tr></thead>
              <tbody>
                <tr><td>“Enable microphone” disabled / speaking permission unavailable</td><td>Listener has no active grant</td><td>Request to speak; provide password if required; wait for approval</td></tr>
                <tr><td>“Wrong speaking password”</td><td>Password doesn't match published PBKDF2 verifier</td><td>Re-enter password; moderator may reset policy (rotates authVersion)</td></tr>
                <tr><td>Mic active locally but not transmitting</td><td>PTT not held, VAD disabled/quiet, or not authorized</td><td>Hold PTT or enable automatic VAD; confirm <code>canSpeak</code>/<code>micEnabled</code></td></tr>
                <tr><td>“Waiting for the end-to-end audio key”</td><td>Key offer not received yet or no key holder online</td><td>Wait for heartbeat/key retry; ensure host/key holder online and relay reachable</td></tr>
                <tr><td>Presence online but 0 connections / no audio</td><td>ICE/NAT failure, STUN/TURN missing, stale presence</td><td>Configure ICE/TURN in Settings; wait for retry/failover; inspect logs</td></tr>
                <tr><td><code>data-speaking</code> never true while PTT held</td><td>Silent input/below activation threshold; remote packets not arriving/decrypting</td><td>Speak at normal level; verify actual PCM frames/levelDb and media key</td></tr>
                <tr><td>Record disabled / cannot encode MP4</td><td>Browser/WebView lacks MediaRecorder MP4 H.264/Opus support</td><td>Use Chrome/Edge or bundled Android app; WebM is intentionally never renamed</td></tr>
                <tr><td>Recording failed: no media data / invalid MP4</td><td>Empty encoder output or missing ftyp</td><td>Check canvas captureStream/AudioContext, retry, update browser/WebView</td></tr>
                <tr><td>Recording has no remote speakers</td><td>Media key missing, packets not arriving, or no remote speaker active</td><td>Verify mediaKeyReady/topology/speaking; ensure participants transmit</td></tr>
                <tr><td>Share unavailable</td><td><code>navigator.share</code> file sharing unsupported</td><td>Use Download MP4 (Android bridge saves to Downloads)</td></tr>
                <tr><td>Local history empty after reload</td><td>IndexedDB unavailable/quota eviction/not persisted</td><td>Check “persistedLocally” note; free browser storage; keep session open</td></tr>
                <tr><td>ffprobe shows WebM/MPEG-TS not MP4</td><td>Non-conforming client renamed container</td><td>Use explicit MP4 MIME candidate and validate ftyp; fail honestly otherwise</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- 22. Future -->
        <section id="future" class="doc-section">
          <div class="section-head">
            <h2><Sparkles :size="20" /> Proposed / future (NOT implemented)</h2>
            <span class="status-pill status-proposed">Not part of v1</span>
          </div>
          <p>
            These are intentionally out of scope for <code class="inline-code">nostr-webrtc/1</code>. They are listed so
            implementers do not mistake proposals for shipped behavior:
          </p>
          <ul class="future-list">
            <li v-for="item in futureList" :key="item"><TriangleExclamationPoint :size="13" /> {{ item }}</li>
          </ul>
        </section>

        <!-- 23. Related -->
        <section id="related" class="doc-section">
          <div class="section-head">
            <h2><Server :size="20" /> Related links</h2>
            <span class="status-pill status-implemented">Documentation</span>
          </div>
          <div class="related-grid">
            <a class="related-card" href="#/donate">
              <strong><Beer :size="15" /> Buy me a beer</strong>
              <span>Support free open-source development with Lightning or Bitcoin Silent Payments.</span>
              <em>Open donation page <ArrowRight :size="12" /></em>
            </a>
            <a class="related-card" href="#/api">
              <strong><Code :size="15" /> API &amp; Protocol reference</strong>
              <span>Full event formats, JavaScript API, live console and all protocol kinds in the app.</span>
              <em>Open in app <ArrowRight :size="12" /></em>
            </a>
            <a class="related-card" :href="markdownUrl" target="_blank" rel="noopener">
              <strong><BookOpen :size="15" /> Developer Protocol Manual (Markdown)</strong>
              <span>Independent repository copy of this manual with all sections and payload tables.</span>
              <em>GitHub <ExternalLink :size="12" /></em>
            </a>
            <a class="related-card" :href="audioDocUrl" target="_blank" rel="noopener">
              <strong><Radio :size="15" /> Audio network deep dive</strong>
              <span>Detailed audio subsystem notes, permission model, forwarding tree and limitations.</span>
              <em>docs/AUDIO_NETWORK.md <ExternalLink :size="12" /></em>
            </a>
            <a class="related-card" href="#/social">
              <strong><Users :size="15" /> Social &amp; live audio UI</strong>
              <span>Open a post discussion, join an audio conversation, test participant view and recording UI.</span>
              <em>Open Social <ArrowRight :size="12" /></em>
            </a>
            <a class="related-card" :href="marketplaceDocUrl" target="_blank" rel="noopener">
              <strong><FileCode2 :size="15" /> Marketplace &amp; donations</strong>
              <span>Stores, catalog, escrow, reports and chain-verified post donations used alongside audio tables.</span>
              <em>docs/MARKETPLACE.md <ExternalLink :size="12" /></em>
            </a>
            <a class="related-card" :href="datingDocUrl" target="_blank" rel="noopener">
              <strong><Heart :size="15" /> Dating protocol &amp; privacy</strong>
              <span>Decentralized Dating profiles, ZK age proof/issuer trust, E2E match chat, sealed reports and signed moderation governance.</span>
              <em>docs/DATING.md <ExternalLink :size="12" /></em>
            </a>
            <a class="related-card" :href="moderationDocUrl" target="_blank" rel="noopener">
              <strong><ShieldCheck :size="15" /> Moderation &amp; governance</strong>
              <span>Unified 1-of-N content/profile/store bans vs ceil(N/2) escrow/dispute quorum, scoped roles, bootstrap trust model, sealed reports/evidence and limitations.</span>
              <em>docs/MODERATION_GOVERNANCE.md <ExternalLink :size="12" /></em>
            </a>
            <a class="related-card" :href="gamesDocUrl" target="_blank" rel="noopener">
              <strong><Gamepad2 :size="15" /> Games platform (Chess, Damas, Sueca, Moedinha)</strong>
              <span>Relay-only games protocol, event kinds 30100/1080/1081/1082, deterministic replay, private hand/invite wraps and trust limitations.</span>
              <em>docs/GAMES.md <ExternalLink :size="12" /></em>
            </a>
            <a class="related-card" :href="apkUrl" target="_blank" rel="noopener">
              <strong><Download :size="15" /> Android APK (latest release)</strong>
              <span>Bundled WebView shell with the same web app, microphone permission bridge and native downloads.</span>
              <em>Download <ExternalLink :size="12" /></em>
            </a>
          </div>
          <div class="docs-foot">
            <Info :size="15" />
            <span>
              This page mirrors <code class="inline-code">docs/DEVELOPER_PROTOCOL_MANUAL.md</code> for protocol
              <strong>nostr-webrtc/1</strong>, app v{{ APP_VERSION }}. Recording/MP4 export is an optional client
              capability; all other protocol roles work without it. Verify current behavior with the repository test
              suite before depending on edge cases.
            </span>
          </div>
        </section>
      </main>
    </div>
  </div>
</template>

<style scoped>
.dev-page { padding-bottom: 48px; }
.dev-hero { padding: 22px 0 8px; display: flex; flex-direction: column; gap: 10px; }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--amber); }
.dev-hero h1 { font-size: clamp(24px, 3.6vw, 38px); line-height: 1.12; font-weight: 800; letter-spacing: -0.02em; }
.grad-text { color: var(--text); }
.dev-hero > p { max-width: 880px; color: var(--text-soft); font-size: 13.8px; line-height: 1.65; }
.status-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 99px; font-size: 10px; font-weight: 700; letter-spacing: 0.02em; border: 1px solid var(--border); white-space: nowrap; }
.status-implemented { color: #86efac; border-color: rgba(134,239,172, 0.4); background: rgba(134,239,172, 0.1); }
.status-optional { color: #e4e4e7; border-color: rgba(255,255,255, 0.4); background: rgba(255,255,255, 0.1); }
.status-proposed { color: #e9d5ff; border-color: rgba(192,132,252, 0.42); background: rgba(192,132,252, 0.1); }
.dev-hero-row { display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
.dev-search-wrap { position: relative; flex: 1 1 240px; min-width: 0; max-width: 720px; }
.dev-search-icon { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); color: var(--faint); pointer-events: none; }
.dev-search { width: 100%; padding-left: 34px; height: 38px; }
.dev-search-results { position: absolute; top: calc(100% + 5px); left: 0; right: 0; z-index: 20; display: flex; flex-direction: column; gap: 2px; padding: 5px; border-radius: 12px; border: 1px solid var(--border); background: var(--panel-strong); box-shadow: 0 14px 40px rgba(0, 0, 0, 0.45); max-height: 330px; overflow-y: auto; }
.dev-search-result { display: flex; flex-direction: column; gap: 2px; text-align: left; padding: 7px 8px; border-radius: 8px; border: 1px solid transparent; background: transparent; color: var(--text); cursor: pointer; }
.dev-search-result:hover, .dev-search-result:focus-visible { background: var(--amber-soft); border-color: rgba(255,255,255, 0.3); }
.dev-search-result strong { font-size: 12.5px; }
.dev-search-result span { font-size: 11.5px; color: var(--muted); line-height: 1.45; }
.dev-search-empty { padding: 10px; font-size: 12px; color: var(--faint); }
.dev-toc-toggle { display: none; }
.hero-pills { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 2px; }
.pill { display: inline-flex; align-items: center; gap: 5px; padding: 5px 10px; border-radius: 99px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.03); color: var(--text-soft); font-size: 11.5px; font-weight: 600; text-decoration: none; }
.pill:hover { border-color: rgba(255,255,255, 0.45); color: var(--text); }
.dev-layout { display: grid; grid-template-columns: 236px minmax(0, 1fr); gap: 22px; align-items: start; margin-top: 14px; }
.dev-toc { position: sticky; top: 78px; display: flex; flex-direction: column; gap: 8px; max-height: calc(100vh - 100px); overflow-y: auto; padding: 11px 10px; border-radius: 14px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.025); }
.dev-toc-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 2px 4px 6px; border-bottom: 1px solid var(--border); }
.dev-toc-title { font-size: 11.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
.dev-toc-groups { display: flex; flex-direction: column; gap: 8px; }
.dev-toc-group { display: flex; flex-direction: column; gap: 1px; }
.dev-toc-group-label { padding: 3px 5px 2px; font-size: 9.5px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.08em; color: var(--faint); }
.dev-toc-link { display: flex; align-items: center; gap: 6px; padding: 5px 7px; border-radius: 8px; border-left: 2px solid transparent; color: var(--text-soft); text-decoration: none; font-size: 11.8px; line-height: 1.35; }
.dev-toc-link:hover { background: rgba(255, 255, 255, 0.045); color: var(--text); }
.dev-toc-link.active { background: var(--amber-soft); border-left-color: var(--amber); color: var(--text); font-weight: 650; }
.dev-toc-link svg { flex: none; color: var(--faint); }
.dev-toc-link.active svg { color: var(--amber); }
.dev-toc-foot { display: flex; flex-direction: column; gap: 2px; padding-top: 7px; border-top: 1px solid var(--border); }
.dev-toc-related { display: inline-flex; align-items: center; gap: 5px; padding: 4px 5px; border-radius: 7px; color: var(--muted); font-size: 11px; text-decoration: none; }
.dev-toc-related:hover { color: var(--amber); background: rgba(255, 255, 255, 0.04); }
.dev-main { display: flex; flex-direction: column; gap: 14px; min-width: 0; max-width: 100%; }
.doc-section { padding: 18px; border-radius: 16px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); display: flex; flex-direction: column; gap: 11px; scroll-margin-top: 84px; min-width: 0; max-width: 100%; }
.section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.section-head h2 { display: inline-flex; align-items: center; gap: 8px; margin: 0; font-size: 18px; font-weight: 780; letter-spacing: -0.01em; }
.section-head h2 svg { color: var(--amber); flex: none; }
.doc-section p { color: var(--text-soft); font-size: 13.3px; line-height: 1.68; }
.doc-list { margin: 0; padding-left: 19px; display: flex; flex-direction: column; gap: 7px; color: var(--text-soft); font-size: 13.1px; line-height: 1.62; }
.doc-list li::marker { color: var(--amber); font-weight: 700; }
.doc-list.compact { font-size: 12.3px; gap: 5px; }
.doc-list.compact li::marker { color: var(--accent-2); }
.inline-code { font-family: var(--font-mono); font-size: 11.8px; padding: 1px 5px; border-radius: 5px; border: 1px solid var(--border); background: rgba(9,9,11, 0.65); color: #e4e4e7; overflow-wrap: anywhere; }
.table-wrap { overflow-x: auto; border-radius: 12px; border: 1px solid var(--border); }
.dev-table { width: 100%; border-collapse: collapse; font-size: 12.2px; line-height: 1.5; }
.dev-table th { text-align: left; padding: 8px 10px; background: rgba(255,255,255, 0.05); color: var(--muted); font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.05em; white-space: nowrap; border-bottom: 1px solid var(--border); }
.dev-table td { padding: 8px 10px; vertical-align: top; color: var(--text-soft); border-bottom: 1px solid rgba(255,255,255, 0.07); }
.dev-table tr:last-child td { border-bottom: 0; }
.dev-table code { font-family: var(--font-mono); font-size: 11.2px; color: #e4e4e7; }
.diagram-card { padding: 10px; border-radius: 13px; border: 1px solid var(--border); background: rgba(9,9,11, 0.72); overflow-x: auto; min-width: 0; max-width: 100%; }
.diagram-card svg { display: block; width: 100%; min-width: 620px; height: auto; }
.module-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.module-card { display: flex; flex-direction: column; gap: 3px; padding: 9px 10px; border-radius: 10px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); }
.module-card strong { font-size: 11.5px; font-family: var(--font-mono); color: #e4e4e7; }
.module-card span { font-size: 11.5px; color: var(--muted); line-height: 1.5; }
.status-callout { display: flex; align-items: flex-start; gap: 8px; padding: 10px 11px; border-radius: 11px; border: 1px solid var(--border); font-size: 12.3px; line-height: 1.55; color: var(--text-soft); }
.status-callout svg { flex: none; margin-top: 1px; }
.status-callout.proposed { border-color: rgba(192,132,252, 0.3); background: rgba(192,132,252, 0.06); }
.status-callout.proposed svg { color: #d8b4fe; }
.status-callout.warn { border-color: rgba(255,255,255, 0.32); background: rgba(255,255,255, 0.06); }
.status-callout.warn svg { color: var(--amber); }
.hint-row { display: block; color: var(--muted) !important; font-size: 12px !important; }
.hint-row svg { display: inline-block; vertical-align: -2px; margin-right: 5px; color: var(--accent-2); }
.doc-section p, .doc-section li, .doc-section td, .doc-section th { overflow-wrap: break-word; }
.doc-section :not(pre) > code { overflow-wrap: anywhere; word-break: break-word; }
.signal-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.signal-card { display: flex; flex-direction: column; gap: 4px; padding: 9px; border-radius: 10px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); }
.signal-card strong { font-family: var(--font-mono); font-size: 11.5px; color: #e4e4e7; }
.signal-card span { font-size: 11.3px; color: var(--muted); line-height: 1.5; }
.two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; align-items: start; min-width: 0; max-width: 100%; }
.info-card { display: flex; flex-direction: column; gap: 7px; padding: 11px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); min-width: 0; }
.info-card > strong { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; }
.info-card > strong svg { color: var(--amber); }
.mix-flow { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 10px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); }
.mix-flow svg { color: var(--faint); flex: none; }
.mix-node { padding: 4px 8px; border-radius: 8px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.03); font-size: 11px; color: var(--text-soft); }
.mix-node.accent { border-color: rgba(255,255,255, 0.45); background: var(--amber-soft); color: var(--text); }
.lifecycle-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; padding: 9px 10px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); }
.lifecycle-row svg { color: var(--faint); flex: none; }
.life-step { padding: 3px 7px; border-radius: 7px; border: 1px solid var(--border); font-family: var(--font-mono); font-size: 10.5px; color: var(--muted); }
.life-step.active { border-color: rgba(248,113,113, 0.5); color: #fca5a5; background: rgba(248,113,113, 0.1); }
.life-step.done { border-color: rgba(134,239,172, 0.45); color: #86efac; background: rgba(134,239,172, 0.08); }
.api-list { display: flex; flex-direction: column; gap: 5px; padding: 10px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); }
.api-list span { font-size: 12px; color: var(--text-soft); line-height: 1.55; }
.api-list code { font-family: var(--font-mono); font-size: 11.2px; color: #e4e4e7; }
.step-list { margin: 0; padding-left: 21px; display: flex; flex-direction: column; gap: 7px; color: var(--text-soft); font-size: 13.1px; line-height: 1.62; }
.step-list li::marker { color: var(--amber); font-weight: 700; }
.future-list { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.future-list li { display: flex; align-items: flex-start; gap: 6px; padding: 7px 9px; border-radius: 9px; border: 1px solid rgba(192,132,252, 0.22); background: rgba(192,132,252, 0.045); color: var(--text-soft); font-size: 12px; line-height: 1.5; }
.future-list svg { flex: none; margin-top: 2px; color: #d8b4fe; }
.related-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.related-card { display: flex; flex-direction: column; gap: 4px; padding: 11px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.022); color: var(--text); text-decoration: none; transition: border-color .14s ease, background .14s ease, transform .12s ease; }
.related-card:hover { border-color: rgba(255,255,255, 0.45); background: var(--amber-soft); transform: translateY(-1px); }
.related-card strong { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; }
.related-card strong svg { color: var(--amber); flex: none; }
.related-card span { font-size: 11.5px; color: var(--muted); line-height: 1.5; flex: 1; }
.related-card em { display: inline-flex; align-items: center; gap: 4px; font-style: normal; font-size: 11px; font-weight: 700; color: var(--amber); margin-top: 2px; }
.docs-foot { display: flex; align-items: flex-start; gap: 8px; padding: 11px 12px; border-radius: 12px; border: 1px solid var(--border); background: rgba(255, 255, 255, 0.028); color: var(--muted); font-size: 12.2px; line-height: 1.6; }
.docs-foot svg { flex: none; margin-top: 2px; color: var(--green); }

@media (max-width: 1060px) {
  .module-grid, .related-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .signal-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 900px) {
  .dev-layout { grid-template-columns: 1fr; gap: 12px; }
  .dev-toc { position: static; max-height: none; display: none; }
  .dev-toc.expanded { display: flex; }
  .dev-toc-toggle { display: inline-flex; align-items: center; gap: 5px; }
  .two-col { grid-template-columns: 1fr; }
}
@media (max-width: 600px) {
  .dev-hero { padding-top: 14px; }
  .module-grid, .related-grid, .future-list, .signal-grid { grid-template-columns: 1fr; }
  .doc-section { padding: 13px; border-radius: 13px; }
  .doc-section p, .doc-list, .step-list { font-size: 12.7px; }
  .section-head h2 { font-size: 16px; }
  .docs-foot { flex-direction: column; }
}
@media (prefers-reduced-motion: reduce) {
  .related-card { transition: none; }
  .related-card:hover { transform: none; }
}
</style>
