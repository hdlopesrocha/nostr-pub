<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Activity,
  ArrowRight,
  BookOpen,
  Braces,
  CircleCheck,
  Code,
  FileCode2,
  Hash,
  Info,
  Layers,
  LockKeyhole,
  Network,
  Play,
  Route,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  TriangleExclamationPoint,
  Waypoints,
} from '@lucide/vue'
import CodeBlock from './CodeBlock.vue'
import { app } from '../lib/app'
import { shortNpub } from '../lib/protocol'

const toc = [
  { id: 'overview', label: 'Overview' },
  { id: 'quickstart', label: 'Quick start' },
  { id: 'api', label: 'JavaScript API' },
  { id: 'console', label: 'Live console' },
  { id: 'kinds', label: 'Event kinds' },
  { id: 'filters', label: 'Hashtag & filters' },
  { id: 'offer-event', label: 'Offer · kind 30069' },
  { id: 'answer-event', label: 'Answer · kind 1069' },
  { id: 'signal-event', label: 'Signal · kind 20069' },
  { id: 'delete-event', label: 'Deletion · kind 5' },
  { id: 'payloads', label: 'Payload reference' },
  { id: 'encryption', label: 'Encryption' },
  { id: 'flow', label: 'Connection flow' },
  { id: 'modes', label: 'Room modes' },
  { id: 'media', label: 'Media, data & files' },
  { id: 'interop', label: 'Interoperability & security' },
]

// ---------------------------------------------------------------------------
// Code samples
// ---------------------------------------------------------------------------

const quickHost = `// Host — runs in any browser tab / profile. window.NostrWebRTC is always available.
const nw = window.NostrWebRTC

const room = await nw.room.create({
  title: 'Standup',
  mode: 'duplex',                 // 'duplex' | 'broadcast' | 'relay'
  caps: { audio: true, video: true, data: true },  // any combo; data = chat + files
  isPrivate: false,               // true + password => encrypted offers/answers/signals
  poolSize: 3,                    // single-use offer slots kept open (1..6)
  hostName: 'Alice',
})

await room.share('mic')           // 'mic' | 'cam' | 'screen'
await room.share('cam')

room.on('peer', p => console.log('peer:', p.name, p.state))
room.on('chat', m => console.log('[chat]', m.from, m.text))
room.on('offers', () => console.log('open slots now:', room.snapshot().openOffers))

// Later: room.close() disconnects everyone and deletes every open offer.`

const quickGuest = `// Guest — a different browser / profile watching the same hashtag feed.
const nw = window.NostrWebRTC

const room = nw.offers.rooms().find(r => !r.isMine)          // one entry per room (open slots grouped)
const session = await nw.joinRoom(room.key, {               // picks a free slot; retries if it was just taken
  name: 'Bob',
  tracks: { mic: true, cam: true, screen: false },
  // password: 'secret',                                        // for private rooms
})
// nw.offers.list() still lists every individual single-use slot; nw.join(offerId, …) joins one directly.

session.on('connected', () => console.log('connected!'))
session.on('tracks', tiles => console.log('remote tracks:', tiles.map(t => t.label)))
session.on('chat', m => console.log('[chat]', m.from, m.text))
session.on('files', nodes => console.log('shared tree:', nodes.map(n => n.name)))   // metadata only
session.on('transfer', p => p && console.log('downloading', p.name, p.received, '/', p.size))

await session.setTrack('screen', true)   // toggle anytime without renegotiation
session.sendChat('hello 👋')

// Download a shared file on request (host streams chunks over the data channel):
const sharedFiles = session.snapshot().sharedNodes.filter(n => n.kind === 'file')
if (sharedFiles[0]) session.requestFile(sharedFiles[0].id)
// session.cancelDownload() aborts the transfer in progress

// Later: session.leave() closes the connection and deletes the answer post.`

const quickFiles = `// Host file system: folders + files + shared flags, persisted in localStorage
const room = window.NostrWebRTC.room.current()          // or await nw.room.create(...)
const docs = room.createFolder(null, 'Documents')         // folders start shared
const upload = await room.addFiles(
  [new File(['hello world'], 'notes.txt', { type: 'text/plain' })],
  docs.id,
)
const fileId = upload.accepted[0].id
room.renameNode(fileId, 'notes-v1.txt')
room.moveNode(fileId, null)                               // move to root
room.setNodeShared(docs.id, false)                        // hides Documents + its subtree
room.setAllShared(true)                                   // share everything again
room.deleteNode(docs.id)                                  // recursive; removes blobs too

// Inspect the persisted tree and shared view:
const { nodes, sharedNodes, usedBytes, limitBytes } = room.snapshot().filesystem

// Guest: browse sharedNodes as a folder tree, then ask for one file
session.on('files', nodes => console.log('shared items:', nodes))
const target = session.snapshot().sharedNodes.find(n => n.kind === 'file')
if (target) session.requestFile(target.id)`

const quickPrivate = `// Host
const room = await window.NostrWebRTC.room.create({
  title: 'Board meeting', mode: 'relay',
  caps: { audio: true, video: true, data: true },   // data = chat + files
  isPrivate: true, password: 'correct horse battery staple',
  poolSize: 2, hostName: 'Alice',
})

// Guest (password is asked by the UI, or supplied programmatically)
const room = window.NostrWebRTC.offers.rooms().find(r => !r.isMine)
const session = await window.NostrWebRTC.joinRoom(room.key, {
  name: 'Bob', password: 'correct horse battery staple',
  tracks: { mic: true, cam: true, screen: false },
})
// Wrong password => reject with WrongPasswordError. Nothing was published.`

const filterSamples = `// Everything below is filtered by one hashtag plus standard single-letter tags.

// 1. Offer feed + deletions (feed subscribes to both filters in one REQ per relay)
{ kinds: [30069], "#t": ["nostr-webrtc"] }
{ kinds: [5],    "#t": ["nostr-webrtc"] }

// 2. Host: answers addressed to it
{ kinds: [1069], "#t": ["nostr-webrtc"], "#p": [hostPubkey] }

// 3. Host: renegotiation signals addressed to it
{ kinds: [20069], "#t": ["nostr-webrtc"], "#p": [hostPubkey] }

// 4. Guest: renegotiation signals addressed to it
{ kinds: [20069], "#t": ["nostr-webrtc"], "#p": [guestPubkey] }`

const offerTags = `[
  ["d", "9f2c41ab77e0d3c5-s4"],          // offerId — addressable event identifier
  ["t", "nostr-webrtc"],                  // app hashtag — the global filter
  ["t", "webrtc-offer"],                  // protocol marker
  ["t", "webrtc-public"],                 // or "webrtc-private"
  ["t", "mode-duplex"],                   // public offers only
  ["subject", "Friday demo"],             // public offers only (room title)
  ["expiration", "1766000150"],           // NIP-40, unix seconds
  ["client", "nostr-webrtc-vue/1.0.0"]
]`

const offerPublicPayload = `{
  "v": 1,
  "type": "offer",
  "offerId": "9f2c41ab77e0d3c5-s4",
  "roomId": "9f2c41ab77e0d3c5",
  "title": "Friday demo",
  "mode": "duplex",
  "hashtag": "nostr-webrtc",
  "hostName": "Alice",
  "caps": { "audio": true, "video": true, "data": true },
  "guestSlots": ["mic", "cam", "screen"],
  "sdp": { "type": "offer", "sdp": "v=0\\r\\no=- 4611731400430051336 2 IN IP4 ..." },
  "createdAt": 1766000000000
}`

const offerPrivateTags = `[
  ["d", "9f2c41ab77e0d3c5-s4"],
  ["t", "nostr-webrtc"],
  ["t", "webrtc-offer"],
  ["t", "webrtc-private"],                // no mode, title, caps or host name in tags
  ["expiration", "1766000150"],
  ["client", "nostr-webrtc-vue/1.0.0"]
]
// content = {"v":1,"alg":"AES-256-GCM","kdf":"PBKDF2-SHA-256","iter":210000,"salt":"…","iv":"…","ct":"…"}`

const answerTags = `[
  ["t", "nostr-webrtc"],                  // same app hashtag
  ["t", "webrtc-answer"],                 // protocol marker
  ["t", "webrtc-public"],                 // or "webrtc-private"
  ["p", "<hostPubkey>"],                  // routes the answer to the host's subscription
  ["a", "30069:<hostPubkey>:9f2c41ab77e0d3c5-s4"],  // stable offer address (survives renewals)
  ["e", "<offerEventId>"],                // exact offer version the guest answered
  ["expiration", "1766000120"],           // NIP-40 backstop
  ["client", "nostr-webrtc-vue/1.0.0"]
]`

const answerPayload = `{
  "v": 1,
  "type": "answer",
  "offerId": "9f2c41ab77e0d3c5-s4",
  "roomId": "9f2c41ab77e0d3c5",
  "hashtag": "nostr-webrtc",
  "name": "Bob",
  "sdp": { "type": "answer", "sdp": "v=0\\r\\no=- 2056203188456076256 2 IN IP4 ..." },
  "createdAt": 1766000005000
}`

const signalTags = `// kind 20069 — ephemeral, never stored by relays
[
  ["t", "nostr-webrtc"],
  ["t", "webrtc-signal"],
  ["p", "<recipientPubkey>"],             // guest pubkey for reneg-offer, host pubkey for reneg-answer
  ["client", "nostr-webrtc-vue/1.0.0"]
]`

const renegOfferPayload = `{
  "v": 1,
  "type": "reneg-offer",
  "sessionId": "a3c9f10b2d4e",            // assigned by the host, one per guest connection
  "renegId": "7b1e93c4",                  // idempotency key for retries
  "sdp": { "type": "offer", "sdp": "v=0\\r\\no=- 88… 2 IN IP4 ..." },
  "tracks": [                             // tracks added by this renegotiation
    { "key": "local:cam", "mid": "3", "kind": "video", "label": "Alice · Camera",
      "owner": "Alice", "slot": "cam", "source": "local" },
    { "key": "a3c9f10b2d4e:mic", "mid": "4", "kind": "audio", "label": "Carol · Microphone",
      "owner": "Carol", "slot": "mic", "source": "relay" }
  ]
}`

const renegAnswerPayload = `{
  "v": 1,
  "type": "reneg-answer",
  "sessionId": "a3c9f10b2d4e",
  "renegId": "7b1e93c4",
  "sdp": { "type": "answer", "sdp": "v=0\\r\\no=- 33… 2 IN IP4 ..." }
}`

const deleteSamples = `// Host deletes a consumed offer slot (after receiving a valid answer)
{
  "kind": 5,
  "tags": [
    ["e", "<latestOfferEventId>"],
    ["a", "30069:<hostPubkey>:9f2c41ab77e0d3c5-s4"],
    ["k", "30069"],
    ["t", "nostr-webrtc"]
  ],
  "content": "Offer consumed"
}

// Guest deletes its own answer once the peer connection is "connected" (or on leave/failure)
{
  "kind": 5,
  "tags": [["e", "<answerEventId>"], ["k", "1069"], ["t", "nostr-webrtc"]],
  "content": "Answer consumed — peer connected"
}

// Host closes the room: one deletion request for every remaining open slot
{
  "kind": 5,
  "tags": [
    ["e", "<offerEventId-s4>"], ["a", "30069:<hostPubkey>:<roomId>-s4"],
    ["e", "<offerEventId-s5>"], ["a", "30069:<hostPubkey>:<roomId>-s5"],
    ["k", "30069"], ["t", "nostr-webrtc"]
  ],
  "content": "Room closed"
}`

const payloadReference = `// OfferPayload — content of kind 30069 (plaintext JSON or encrypted envelope)
{
  v: 1, type: 'offer',
  offerId: string,          // "<roomId>-s<seq>", also the d tag; unique per slot, never reused
  roomId: string,           // 16 hex chars
  title: string,            // <= 80 chars
  mode: 'duplex' | 'broadcast' | 'relay',
  hashtag: string,          // normalized app hashtag
  hostName: string,         // <= 32 chars
  caps: { audio: boolean, video: boolean, data: boolean },   // freely combinable; data = chat + file sharing
  guestSlots: ('mic' | 'cam' | 'screen')[],   // ordered; answerer zips with its audio/video transceivers
  sdp: { type: 'offer', sdp: string },        // full SDP with gathered ICE candidates
  createdAt: number         // ms since epoch (informational)
}

// AnswerPayload — content of kind 1069
{
  v: 1, type: 'answer',
  offerId: string, roomId: string, hashtag: string,
  name: string,                          // guest display name, <= 32 chars
  sdp: { type: 'answer', sdp: string },
  createdAt: number
}

// RenegOfferPayload / RenegAnswerPayload / AnswerRejectedPayload — content of kind 20069
{
  v: 1, type: 'reneg-offer' | 'reneg-answer',
  sessionId: string, renegId: string,
  sdp: { type: 'offer' | 'answer', sdp: string },
  tracks?: TrackInfo[]                   // reneg-offer only
}
{
  v: 1, type: 'answer-rejected',         // host -> guest: your chosen single-use slot is gone
  offerId: string,                       // slot the guest answered
  reason: 'taken' | 'unavailable'        // consumed by another guest / no longer open
}
type TrackInfo = {
  key: string       // "local:<slot>" for host media, "<sessionId>:<slot>" for relayed guest media
  mid: string       // SDP media id of the transceiver carrying this track
  kind: 'audio' | 'video'
  label: string     // display label, e.g. "Carol · Camera"
  owner: string     // display name of the media owner
  slot: string      // "mic" | "cam" | "screen"
  source: 'local' | 'relay'
}`

const envelopeSample = `// Plaintext (JSON, UTF-8) -> encrypted envelope JSON stored in event.content
{
  "v": 1,
  "alg": "AES-256-GCM",
  "kdf": "PBKDF2-SHA-256",
  "iter": 210000,
  "salt": "base64(16 random bytes)",
  "iv": "base64(12 random bytes)",
  "ct": "base64(ciphertext || 128-bit GCM tag)"
}

// Key derivation:  PBKDF2(password = UTF-8 bytes, salt, 210000, SHA-256) -> 256-bit AES-GCM key
// Every encrypted event uses a fresh random salt and IV. A wrong password fails the GCM tag check.`

const flowDiagram = ` Host (browser = server)                 Nostr relays                       Guest (browser)
 ───────────────────────                 ────────────                       ───────────────
 1. REQ answers+signals (#p host) ─────▶ store subscription
 2. for each of N slots:
      new RTCPeerConnection
      addTransceiver(guest slots, recvonly)
      createDataChannel("chat")
      createOffer → setLocalDescription → gather ICE
      publish kind 30069 [d=offerId] ───▶ store (addressable, exp +150s) ──▶ REQ kind 30069 #t ─▶ feed lists offer
 3. every 45s: republish same d ──────▶ replaces stored event          (created_at ↑, expiration ↑)
                                          (guest picks an offer, decrypts with password)
                                          ◀───────────────────────────────────────────── setRemoteDescription(offer)
                                          ◀───────────────────────────────────────────── attach local tracks to slots
                                          ◀───────────────────────────────────────────── createAnswer + gather ICE
 4. ◀──────────── kind 1069 answer [a=offer, e=offerEventId, p=host] ──── publish answer (exp +120s)
 5. parse answer for a free slot:
      setRemoteDescription(answer)
      publish kind 5 delete offer ─────▶ remove offer ───────────────────────────────────▶ removed from feed
      issue replacement kind 30069 ─────▶ store new slot offer
 6. add outbound tracks (host media + relayed):
      addTrack → createOffer → ICE
      publish kind 20069 reneg-offer ───▶ forward to live subscriber ─────────────────────▶ setRemoteDescription(offer)
                                          ◀──────── kind 20069 reneg-answer ──────────────── createAnswer + ICE
      setRemoteDescription(answer) ◀───── forward to host subscriber
      (retry with fresh event id if no answer within retry window)
 7. ══════════════════════ DTLS-SRTP media + SCTP data channel (chat) ══════════════════════
                                          ◀──────── kind 5 delete answer (guest, own event) ── when connected
 8. close room / leave:
      kind 5 delete all open offers ───▶ remove offers ───────────────────────────────────▶ feed updates
      kind 5 delete answer (if any) ───▶ remove answer`

const modesTable = [
  {
    icon: Code,
    name: 'duplex',
    title: 'Send & receive',
    guests: 'Send & receive',
    host: 'Shares own media; relays every guest’s tracks to the other guests.',
    use: 'Group calls. Every guest sees the host and every other guest.',
  },
  {
    icon: Route,
    name: 'broadcast',
    title: 'Send only',
    guests: 'Receive only',
    host: 'Shares own media and chat. Guest-send slots are not even negotiated.',
    use: 'Webinars, live demos, one-to-many streaming. Guests cannot send media or chat.',
  },
  {
    icon: Waypoints,
    name: 'relay',
    title: 'Receive & redistribute',
    guests: 'Send & receive',
    host: 'Receives guest media and forwards it to the other guests; can additionally share its own.',
    use: 'A guest-to-guest room where the host acts as a pure redistribution hub.',
  },
]

const dcMessages = `// Text frames are JSON control messages; binary frames are file chunks.
// Every connection uses one ordered, reliable RTCDataChannel labelled "chat".

// --- chat / presence / media control ---
{ v:1, type:"chat", id:"c1f9a2", from:"Bob", text:"hello", ts:1766000012345 }
{ v:1, type:"system", id:"9fa1", text:"Carol joined the room", ts:1766000012345 }
{ v:1, type:"slots", slots:{ mic:true, cam:false, screen:false } }        // guest -> host: active media slots
{ v:1, type:"track-removed", key:"local:cam" }                            // host -> guest: stop showing a track

// --- shared file system: METADATA ONLY (never file bytes) ---
{ v:1, type:"files-request" }                                             // guest -> host (sent when the channel opens)
{ v:1, type:"files", nodes:[                                              // host -> all guests after every FS change
  { id:"a1b2c3d4e5", parentId:null, kind:"folder", name:"Documents", shared:true,
    size:0, mime:"", createdAt:1766000000000, updatedAt:1766000000000 },
  { id:"f6e5d4c3b2", parentId:"a1b2c3d4e5", kind:"file", name:"notes.txt", shared:true,
    size:152340, mime:"text/plain", createdAt:1766000000000, updatedAt:1766000000000 }
]}

// --- download on request (one outgoing transfer per guest at a time) ---
{ v:1, type:"file-request", fileId:"f6e5d4c3b2", transferId:2748102391 }  // guest -> host
{ v:1, type:"file-start", transferId:2748102391, fileId:"f6e5d4c3b2",
  name:"notes.txt", size:152340, mime:"text/plain", chunkSize:16384 }     // host -> guest (replaces any older transfer)
// binary frames: [u32 transferId][u32 seq][<= 16 KiB payload], big-endian   // host -> guest, seq = 0,1,2,…
{ v:1, type:"file-end", transferId:2748102391 }                           // host -> guest (guest assembles + saves Blob)
{ v:1, type:"file-cancel", transferId:2748102391 }                        // guest -> host (abort) or host -> guest (aborted)
{ v:1, type:"file-error", transferId:2748102391, message:"File is no longer available" }

// Backpressure: the host pauses while dc.bufferedAmount > 512 KiB and resumes as it drains.
// Files live only in the host's localStorage; relays never see file metadata or bytes.`

// ---------------------------------------------------------------------------
// Live console
// ---------------------------------------------------------------------------

const consoleOut = ref('// Click a query to call window.NostrWebRTC and see the real result.')
const consoleErr = ref(false)
const activeQuery = ref('')

const queries: { key: string; label: string }[] = [
  { key: 'identity', label: 'identity' },
  { key: 'config', label: 'config.get()' },
  { key: 'offers', label: 'offers.list()' },
  { key: 'room', label: 'room.current()' },
  { key: 'session', label: 'session.current()' },
  { key: 'filesystem', label: 'filesystem' },
  { key: 'events', label: 'kinds + protocol' },
]

function runQuery(key: string): void {
  activeQuery.value = key
  consoleErr.value = false
  try {
    const nw = window.NostrWebRTC
    let result: unknown
    switch (key) {
      case 'identity':
        result = {
          publicKey: nw.identity.getPublicKey(),
          npub: nw.identity.getNpub(),
          secretKey: 'stored in localStorage under "nw.v1.secretKey" (use identity.exportNsec() to reveal)',
        }
        break
      case 'config':
        result = nw.config.get()
        break
      case 'offers':
        result = nw.offers.list().map((o) => ({
          offerId: o.offerId,
          title: o.title,
          mode: o.mode,
          isPrivate: o.isPrivate,
          isMine: o.isMine,
          caps: o.caps,
          hostName: o.hostName,
          expiresInSec: o.expiresAt ? Math.max(0, Math.round((o.expiresAt - Date.now()) / 1000)) : null,
          event: `kind ${o.event.kind} · ${o.eventId.slice(0, 10)}…`,
        }))
        break
      case 'room': {
        const room = nw.room.current()
        result = room ? room.snapshot() : 'No active hosted room. Call room.create({...}) to start one.'
        break
      }
      case 'session': {
        const session = nw.session.current()
        result = session ? session.snapshot() : 'No active guest session. Call join(offerId, {...}) after an offer is listed.'
        break
      }
      case 'filesystem': {
        const room = nw.room.current()
        result = room ? room.snapshot().filesystem : 'No active hosted room. Open one to inspect its localStorage file system.'
        break
      }
      case 'events':
        result = { protocol: nw.protocol, protocolVersion: nw.protocolVersion, version: nw.version, kinds: nw.kinds }
        break
    }
    consoleOut.value = JSON.stringify(result, null, 2)
  } catch (err) {
    consoleErr.value = true
    consoleOut.value = String((err as Error)?.message ?? err)
  }
}

const logs = computed(() => app.nostr.logs.value.slice(0, 12))
const npubShort = computed(() => shortNpub(app.nostr.npub.value, 12, 6))

function logTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour12: false })
  } catch {
    return ''
  }
}

/**
 * In-page anchors (TOC, pills, callouts) scroll smoothly instead of changing
 * location.hash, which is reserved for top-level routing (#/ and #/api).
 */
function onDocsClick(ev: MouseEvent): void {
  const target = ev.target as HTMLElement | null
  const anchor = target?.closest?.('a[href^="#"]') as HTMLAnchorElement | null
  if (!anchor) return
  const href = anchor.getAttribute('href') || ''
  if (href.startsWith('#/')) return
  const id = href.slice(1)
  const el = id ? document.getElementById(id) : null
  if (!el) return
  ev.preventDefault()
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
</script>

<template>
  <div class="docs-page" @click="onDocsClick">
    <div class="container docs-hero">
      <span class="eyebrow"><BookOpen :size="13" /> API &amp; protocol reference</span>
      <h1>Nostr WebRTC protocol <span class="grad-text">v1</span></h1>
      <p>
        A small, standard-event protocol that uses ordinary Nostr relays as a serverless signaling layer for WebRTC.
        Everything the UI does is available through <code class="inline-code">window.NostrWebRTC</code>.
      </p>
      <div class="hero-pills">
        <a class="pill" href="#quickstart"><Play :size="13" /> Quick start</a>
        <a class="pill" href="#api"><Code :size="13" /> JS API</a>
        <a class="pill" href="#console"><Terminal :size="13" /> Live console</a>
        <a class="pill" href="#kinds"><FileCode2 :size="13" /> Wire format</a>
        <a class="pill" href="#encryption"><LockKeyhole :size="13" /> Encryption</a>
        <a class="pill" href="#flow"><Route :size="13" /> Flow</a>
      </div>
    </div>

    <div class="container docs-layout">
      <!-- Table of contents -->
      <nav class="toc" aria-label="On this page">
        <span class="toc-title">On this page</span>
        <a v-for="item in toc" :key="item.id" :href="'#' + item.id" class="toc-link">{{ item.label }}</a>
      </nav>

      <main class="docs-main">
        <!-- ============================ OVERVIEW ============================ -->
        <section id="overview" class="doc-section">
          <h2><Layers :size="20" /> Overview</h2>
          <p>
            Nostr relays are cheap, replicated event stores with live subscriptions. WebRTC needs two peers to exchange
            an SDP offer, an SDP answer and (optionally) more offers later. This protocol maps those messages onto
            Nostr events so that <strong>no signaling server exists</strong>: any client can create a room, which
            turns that browser tab into the room's server.
          </p>
          <div class="principles">
            <div class="principle">
              <strong>Single-use offers in a renewable pool.</strong>
              One kind-30069 event = one <code class="inline-code">RTCPeerConnection</code> = one guest. The host keeps
              N offers open (addressable by <code class="inline-code">d = offerId</code>), renews them before they
              expire, deletes consumed ones and immediately publishes replacements. The feed groups a host's slots for
              the same <code class="inline-code">roomId</code> into one room card; if two guests pick the same slot,
              the host rejects the second answer with an ephemeral
              <code class="inline-code">answer-rejected</code> signal and that guest retries another open slot.
            </div>
            <div class="principle">
              <strong>Answers are separate events.</strong>
              A guest answers one open slot with a kind-1069 event referencing the offer by address
              (<code class="inline-code">a</code>) and event id (<code class="inline-code">e</code>), p-tagging the
              host so it arrives through the host's subscription.
            </div>
            <div class="principle">
              <strong>Renegotiation is ephemeral.</strong>
              Adding a track after connecting (host toggles camera, a guest turns on screen share, or a relayed guest
              joins) uses kind-20069 signal events. Relays forward them to live subscribers and do not store them — no
              cleanup needed.
            </div>
            <div class="principle">
              <strong>One hashtag filters everything.</strong>
              Every event carries <code class="inline-code">["t", "&lt;hashtag&gt;"]</code> (default
              <code class="inline-code">nostr-webrtc</code>) plus a protocol marker tag, so relays deliver only this
              app's traffic.
            </div>
            <div class="principle">
              <strong>Posts disappear when done.</strong>
              Hosts delete offers (kind 5) when consumed or when closing the room; guests delete their own answers as
              soon as the connection is established (or on leave/failure). NIP-40 expirations are the safety net when a
              tab disappears without cleaning up.
            </div>
            <div class="principle">
              <strong>Private means encrypted content.</strong>
              A password derives an AES-256-GCM key (PBKDF2-SHA-256). Offers, answers and signals become ciphertext
              envelopes; private offers leak no title, mode, capability or guest name.
            </div>
            <div class="principle">
              <strong>Files ride on the data channel.</strong>
              The host keeps a virtual file system (folders, files, shared flags) in <code class="inline-code">localStorage</code>.
              Guests receive only metadata for shared items and download bytes on request as chunked binary frames.
            </div>
            <div class="principle">
              <strong>Capabilities combine freely.</strong>
              Video, audio and data (chat + files) can be enabled in any combination. Data-only, audio-only,
              media + data and full rooms all use the same offer/answer and renegotiation flow.
            </div>
          </div>
        </section>

        <!-- ============================ QUICK START ============================ -->
        <section id="quickstart" class="doc-section">
          <h2><Play :size="20" /> Quick start</h2>
          <p>
            Open the app, then call <code class="inline-code">window.NostrWebRTC</code> from the devtools console — or
            from this page's <a href="#console" class="text-link">live console</a>. The UI and the API share the same
            state, so an API-created room appears in the normal workspace.
          </p>
          <CodeBlock :code="quickHost" language="js" title="Host — create a room and publish offers" />
          <CodeBlock :code="quickGuest" language="js" title="Guest — list open offers, join and share" />
          <CodeBlock :code="quickPrivate" language="js" title="Private room — password-encrypted offers & answers" />
          <CodeBlock :code="quickFiles" language="js" title="Files — localStorage folder explorer, shared list & on-request downloads" />
          <div class="callout">
            <Info :size="16" />
            <span>
              To try it on one machine, open the app in two browser profiles (or a normal + private window). Each
              profile generates and stores its own nsec in <code class="inline-code">localStorage</code>, so one can
              host while the other joins.
            </span>
          </div>
        </section>

        <!-- ============================ API ============================ -->
        <section id="api" class="doc-section">
          <h2><Code :size="20" /> JavaScript API</h2>
          <p>
            The entire API surface lives on <code class="inline-code">window.NostrWebRTC</code>. All methods are safe
            to call at any time after the page has loaded. Handle listeners return an unsubscribe function.
          </p>

          <h3>Top-level namespace</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Member</th><th>Description</th></tr>
              </thead>
              <tbody>
                <tr><td><code>version</code>, <code>protocol</code>, <code>protocolVersion</code></td><td>App version, protocol id <code>"nostr-webrtc/1"</code> and numeric version <code>1</code>.</td></tr>
                <tr><td><code>kinds</code></td><td><code>{ OFFER: 30069, ANSWER: 1069, SIGNAL: 20069, DELETE: 5 }</code>.</td></tr>
                <tr><td><code>identity.getPublicKey()</code></td><td>Hex public key of the local identity.</td></tr>
                <tr><td><code>identity.getNpub()</code></td><td>Bech32 <code>npub1…</code> of the local identity.</td></tr>
                <tr><td><code>identity.exportNsec()</code></td><td>Returns the local secret key as <code>nsec1…</code>.</td></tr>
                <tr><td><code>identity.importKey(key)</code></td><td>Imports an <code>nsec1…</code> or 64-char hex key, persists it in localStorage and returns the new npub. Throws while hosting a room or attending a session.</td></tr>
                <tr><td><code>config.get()</code></td><td>Returns <code>{ relays, hashtag, iceServers }</code>.</td></tr>
                <tr><td><code>config.set(patch)</code></td><td>Updates any of <code>relays</code> (string[]), <code>hashtag</code> (string), <code>iceServers</code> (RTCIceServer[]), persists and returns the new config. The feed re-subscribes automatically. Changing <code>relays</code> or <code>hashtag</code> throws while hosting/attending.</td></tr>
                <tr><td><code>offers.list()</code></td><td>Current open single-use offer slots as plain summaries: <code>offerId, roomId, address, eventId, pubkey, npub, isMine, isPrivate, title, hostName, mode, caps, createdAt, expiresAt, event</code>.</td></tr>
                <tr><td><code>offers.rooms()</code></td><td>Feed grouped by room (one entry per host + <code>roomId</code> + privacy): <code>{ key, roomId, pubkey, npub, isMine, isPrivate, title, hostName, mode, caps, openSlots, createdAt, expiresAt, offerIds, offers }</code>. Use <code>key</code> with <code>joinRoom()</code>.</td></tr>
                <tr><td><code>offers.subscribe(cb)</code></td><td>Calls <code>cb(offers)</code> on every feed change. Returns an unsubscribe function.</td></tr>
                <tr><td><code>offers.refresh()</code></td><td>Clears the local feed cache and re-subscribes to relays.</td></tr>
                <tr><td><code>room.create(options)</code></td><td>Creates and starts hosting a room; resolves with a <code>RoomHandle</code> after the first offers are published. Options: <code>{ title, mode, caps: { audio, video, data? }, isPrivate, password?, poolSize?, hostName }</code>. <code>caps.data</code> enables chat + file sharing and defaults to <code>true</code>; at least one capability is required.</td></tr>
                <tr><td><code>room.current()</code></td><td><code>RoomHandle</code> for the active hosted room or <code>null</code>.</td></tr>
                <tr><td><code>joinRoom(roomKey, options)</code></td><td>Joins a grouped room from <code>offers.rooms()</code>. Picks a random open slot, and if another guest takes it first (host sends <code>answer-rejected</code>) automatically waits for the replacement offer and retries another slot. Same options as <code>join()</code>.</td></tr>
                <tr><td><code>join(offerIdOrEventId, options)</code></td><td>Joins one specific single-use slot (offerId or offer event id from <code>offers.list()</code>). Decrypts the offer and resolves with a <code>SessionHandle</code>; signaling continues asynchronously. Options: <code>{ name, password?, tracks: { mic, cam, screen } }</code>. Rejects with <code>WrongPasswordError</code> on a bad password.</td></tr>
                <tr><td><code>session.current()</code></td><td><code>SessionHandle</code> for the active guest session or <code>null</code>.</td></tr>
                <tr><td><code>on(event, cb)</code></td><td>App events: <code>'room'</code> (roomId | null), <code>'session'</code> (offerId | null), <code>'identity'</code> (pubkey), <code>'log'</code> (log entry). Returns an unsubscribe function.</td></tr>
                <tr><td><code>logs.list()</code></td><td>Recent relay and protocol log entries, newest first: <code>{ id, ts, level, scope, text }</code>.</td></tr>
              </tbody>
            </table>
          </div>

          <h3>RoomHandle</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Member</th><th>Description</th></tr>
              </thead>
              <tbody>
                <tr><td><code>roomId</code></td><td>The room identifier (also the prefix of every offer id).</td></tr>
                <tr><td><code>state</code></td><td>Reactive state object: <code>status, openOffers, publishingOffers, peers, tiles, localTiles, localTracks, messages, transfers, lastRenewAt, nextRenewAt, earliestExpiry, …</code>.</td></tr>
                <tr><td><code>snapshot()</code></td><td>Plain JSON-safe copy of the state (without MediaStream objects), plus <code>transfers</code> and <code>filesystem: { nodes, sharedNodes, usedBytes, limitBytes }</code>.</td></tr>
                <tr><td><code>share(slot)</code> / <code>unshare(slot)</code></td><td>Start or stop sharing <code>'mic' | 'cam' | 'screen'</code>. Tracks are pushed to every guest via one renegotiation per peer.</td></tr>
                <tr><td><code>sendChat(text)</code></td><td>Sends a chat message to every connected guest. Returns <code>true</code> if queued/sent.</td></tr>
                <tr><td><code>renew()</code></td><td>Immediately republishes all open offers with fresh expiration (also runs automatically every <code>renewMs</code>).</td></tr>
                <tr><td><code>addFiles(files, parentId?)</code></td><td>Reads <code>File</code> objects, stores bytes as base64 blobs + tree metadata in <code>localStorage</code> and broadcasts the updated shared tree (metadata only). Resolves <code>{ accepted: FsNode[], rejected: { name, reason }[] }</code>. New files are placed in <code>parentId</code> (default root), named uniquely and shared by default.</td></tr>
                <tr><td><code>createFolder(parentId, name)</code></td><td>Creates a folder (shared by default). Returns the new <code>FsNode</code> or <code>null</code> with a toast on duplicate/invalid names.</td></tr>
                <tr><td><code>renameNode(id, name)</code></td><td>Renames a file or folder and pushes the updated tree to guests. Returns <code>boolean</code>.</td></tr>
                <tr><td><code>moveNode(id, newParentId)</code></td><td>Moves a node into another folder (<code>null</code> = root). Rejects moving a folder into its own subtree; auto-suffixes on name conflicts. Returns <code>boolean</code>.</td></tr>
                <tr><td><code>deleteNode(id)</code></td><td>Deletes a file or a whole folder subtree, removes its blobs from <code>localStorage</code> and cancels related transfers. Returns <code>boolean</code>.</td></tr>
                <tr><td><code>setNodeShared(id, shared)</code></td><td>Shares/hides a node. Effective visibility requires the node and all ancestors to be shared; hiding cancels transfers of affected files. Returns <code>boolean</code>.</td></tr>
                <tr><td><code>setAllShared(shared)</code></td><td>Shares or hides every node in one call. Returns <code>boolean</code>.</td></tr>
                <tr><td><code>close()</code></td><td>Closes every connection and data channel, stops local tracks, unsubscribes and publishes a kind-5 deletion for all open offers. The localStorage file system is kept for future rooms.</td></tr>
                <tr><td><code>on(event, cb)</code></td><td>Room events: <code>'peer'</code> (<code>PeerSummary</code>), <code>'chat'</code> (<code>ChatMessage</code>), <code>'track'</code> (<code>MediaTile[]</code>), <code>'files'</code> (<code>FsNode[]</code>, emitted after FS changes), <code>'offers'</code>, <code>'renew'</code>, <code>'closed'</code>, <code>'error'</code>.</td></tr>
              </tbody>
            </table>
          </div>

          <h3>SessionHandle</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Member</th><th>Description</th></tr>
              </thead>
              <tbody>
                <tr><td><code>offerId</code></td><td>The offer slot this session consumed.</td></tr>
                <tr><td><code>state</code></td><td>Reactive state: <code>status ('joining' | 'waiting' | 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'left'), canSend, answerDeleted, remoteTiles, localTiles, messages, sharedNodes, incomingFile, error, connectedAt, …</code>.</td></tr>
                <tr><td><code>snapshot()</code></td><td>Plain JSON-safe copy of the session state (remote tracks as metadata), including <code>sharedNodes</code> (the host's shared tree) and <code>incomingFile</code> progress.</td></tr>
                <tr><td><code>setTrack(slot, enabled)</code></td><td>Toggles <code>'mic' | 'cam' | 'screen'</code>. Uses <code>sender.replaceTrack()</code> on pre-negotiated guest slots, so no renegotiation is needed. Only when <code>state.canSend</code>.</td></tr>
                <tr><td><code>sendChat(text)</code></td><td>Sends a chat message to the host (which forwards it to other guests in duplex/relay rooms). Disabled in broadcast rooms and when <code>caps.data</code> is false.</td></tr>
                <tr><td><code>requestFile(fileId)</code></td><td>Asks the host for one file from <code>sharedNodes</code>. Nothing is transferred before this call. The browser saves the file when the stream completes; returns <code>true</code> if the request was sent.</td></tr>
                <tr><td><code>cancelDownload()</code></td><td>Aborts the download in flight and tells the host to stop streaming.</td></tr>
                <tr><td><code>leave()</code></td><td>Closes the connection, stops local media and deletes the answer post if it still exists.</td></tr>
                <tr><td><code>on(event, cb)</code></td><td>Session events: <code>'connected'</code>, <code>'chat'</code> (<code>ChatMessage</code>), <code>'tracks'</code> (<code>MediaTile[]</code>), <code>'files'</code> (<code>FsNode[]</code>, updated shared tree), <code>'transfer'</code> (<code>IncomingFileState | null</code>), <code>'failed'</code> (reason), <code>'closed'</code>.</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- ============================ LIVE CONSOLE ============================ -->
        <section id="console" class="doc-section">
          <h2><Terminal :size="20" /> Live console</h2>
          <p>
            These buttons execute real calls on <code class="inline-code">window.NostrWebRTC</code> in this tab. Your
            current identity: <code class="inline-code">{{ npubShort }}</code>.
          </p>
          <div class="console-grid">
            <div class="console panel">
              <div class="console-head">
                <span class="console-title"><Terminal :size="14" /> window.NostrWebRTC</span>
                <span class="console-hint">click to evaluate</span>
              </div>
              <div class="console-btns">
                <button
                  v-for="q in queries"
                  :key="q.key"
                  type="button"
                  class="btn btn-sm console-btn"
                  :class="{ 'is-on': activeQuery === q.key }"
                  @click="runQuery(q.key)"
                >
                  {{ q.label }}
                </button>
              </div>
              <pre class="console-out" :class="{ error: consoleErr }">{{ consoleOut }}</pre>
            </div>

            <div class="activity panel">
              <div class="console-head">
                <span class="console-title"><Activity :size="14" /> Relay activity</span>
                <span class="console-hint">live log</span>
              </div>
              <ul class="log-list">
                <li v-if="!logs.length" class="log-empty">No relay activity yet.</li>
                <li v-for="entry in logs" :key="entry.id" class="log-row" :class="'log-' + entry.level">
                  <span class="log-time mono">{{ logTime(entry.ts) }}</span>
                  <span class="log-scope">{{ entry.scope }}</span>
                  <span class="log-text">{{ entry.text }}</span>
                </li>
              </ul>
            </div>
          </div>
        </section>

        <!-- ============================ KINDS ============================ -->
        <section id="kinds" class="doc-section">
          <h2><FileCode2 :size="20" /> Event kinds</h2>
          <p>
            Four event kinds are used. Kinds are chosen in ranges defined by NIP-01 / NIP-16 so relay behavior is
            standard: addressable offers live in the 30000 range, regular answers in the 1000s, ephemeral signals in the
            20000 range and deletions use the universal kind 5.
          </p>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Kind</th><th>Name</th><th>Relay behavior</th><th>Author</th><th>Lifecycle</th></tr>
              </thead>
              <tbody>
                <tr>
                  <td><code>30069</code></td>
                  <td><strong>Offer</strong></td>
                  <td>Parameterized replaceable (addressable): one event per <code>(pubkey, d)</code>; newer <code>created_at</code> replaces older.</td>
                  <td>Host</td>
                  <td>Renewed every 45s, deleted by host when consumed or room closed, expires after 150s without renewal (NIP-40).</td>
                </tr>
                <tr>
                  <td><code>1069</code></td>
                  <td><strong>Answer</strong></td>
                  <td>Regular, stored.</td>
                  <td>Guest</td>
                  <td>Deleted by the guest's own kind-5 request as soon as the connection is established (or on leave/failure); expires after 120s.</td>
                </tr>
                <tr>
                  <td><code>20069</code></td>
                  <td><strong>Signal</strong></td>
                  <td>Ephemeral (20000–29999): forwarded to live subscribers, never stored.</td>
                  <td>Host or guest</td>
                  <td>Ignored if older than 180s. Retries are re-signed with a fresh event id; idempotency via <code>renegId</code>.</td>
                </tr>
                <tr>
                  <td><code>5</code></td>
                  <td><strong>Delete</strong></td>
                  <td>NIP-09 deletion request; relays honor it only for events authored by the same pubkey.</td>
                  <td>Event author</td>
                  <td>Carries <code>e</code>/<code>a</code>/<code>k</code> tags plus the app hashtag so feed subscribers see removals through the same <code>#t</code> filter.</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- ============================ FILTERS ============================ -->
        <section id="filters" class="doc-section">
          <h2><Hash :size="20" /> Hashtag &amp; filters</h2>
          <p>
            Every event carries <code class="inline-code">["t", hashtag]</code>. The hashtag defaults to
            <code class="inline-code">nostr-webrtc</code>, is normalized to lowercase <code>[a-z0-9_-]</code> and can be
            changed in Settings (or via <code class="inline-code">config.set({ hashtag })</code>) to isolate a private
            signaling namespace. Additional single-letter tags narrow events inside the system:
          </p>
          <div class="tag-cloud">
            <span class="badge badge-violet">t · hashtag</span>
            <span class="badge badge-cyan">webrtc-offer</span>
            <span class="badge badge-cyan">webrtc-answer</span>
            <span class="badge badge-cyan">webrtc-signal</span>
            <span class="badge badge-amber">webrtc-private / webrtc-public</span>
            <span class="badge">mode-duplex / mode-broadcast / mode-relay</span>
            <span class="badge">d · offerId</span>
            <span class="badge">p · recipient</span>
            <span class="badge">a · 30069:pubkey:offerId</span>
            <span class="badge">e · event id</span>
            <span class="badge">k · deleted kind</span>
            <span class="badge">expiration · unix sec</span>
          </div>
          <CodeBlock :code="filterSamples" language="js" title="Filters used by the app" />
          <ul class="doc-list">
            <li>
              <strong>Why separate answer and signal subscriptions?</strong> The host subscribes to answers and signals
              both <code class="inline-code">#p</code>-tagged to its own pubkey, so one relay-side filter index serves
              every routing decision. Guests hold one ephemeral signal subscription on their own pubkey.
            </li>
            <li>
              <strong>Ordering matters for guests.</strong> Ephemeral events are not replayed after subscribing, so a
              guest opens its signal subscription <em>before</em> publishing its answer. The host opens its answer and
              signal subscriptions before publishing any offer.
            </li>
            <li>
              <strong>Deletions share the hashtag.</strong> Kind-5 events include <code class="inline-code">["t", hashtag]</code>,
              so the offer feed's subscription <code class="inline-code">{ kinds: [5], "#t": [hashtag] }</code> receives
              removals immediately without extra filters.
            </li>
            <li>
              <strong>Addresses survive renewals.</strong> Answers reference the stable offer address
              <code class="inline-code">a = 30069:&lt;hostPubkey&gt;:&lt;offerId&gt;</code>. When the host renews an offer
              (new event id, same <code class="inline-code">d</code>), an in-flight answer still matches its slot.
            </li>
          </ul>
        </section>

        <!-- ============================ OFFER EVENT ============================ -->
        <section id="offer-event" class="doc-section">
          <h2><Server :size="20" /> Offer event · kind 30069</h2>
          <p>
            Each open slot is its own addressable event: <code class="inline-code">kind 30069</code>,
            <code class="inline-code">d = offerId</code> where <code class="inline-code">offerId = "&lt;roomId&gt;-s&lt;seq&gt;"</code>.
            The id is never reused. Renewing replaces the event at the same address with a newer
            <code class="inline-code">created_at</code> and a later expiration.
          </p>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Tag</th><th>When</th><th>Meaning</th></tr>
              </thead>
              <tbody>
                <tr><td><code>["d", offerId]</code></td><td>always</td><td>Addressable identifier; unique per slot.</td></tr>
                <tr><td><code>["t", hashtag]</code></td><td>always</td><td>App hashtag — primary feed filter.</td></tr>
                <tr><td><code>["t", "webrtc-offer"]</code></td><td>always</td><td>Protocol marker.</td></tr>
                <tr><td><code>["t", "webrtc-public" | "webrtc-private"]</code></td><td>always</td><td>Privacy marker. Private offers keep everything else inside the encrypted payload.</td></tr>
                <tr><td><code>["t", "mode-duplex" | "mode-broadcast" | "mode-relay"]</code></td><td>public only</td><td>Lets clients filter by mode using standard hashtag queries.</td></tr>
                <tr><td><code>["subject", title]</code></td><td>public only</td><td>Room title (NIP-14 style subject tag).</td></tr>
                <tr><td><code>["expiration", seconds]</code></td><td>always</td><td>NIP-40 expiration. Renewed with every republish.</td></tr>
                <tr><td><code>["client", "nostr-webrtc-vue/1.0.0"]</code></td><td>always</td><td>Client identifier.</td></tr>
              </tbody>
            </table>
          </div>
          <h3>Public offer example</h3>
          <CodeBlock :code="offerTags" language="json" title="Public offer · tags" />
          <CodeBlock :code="offerPublicPayload" language="json" title="Public offer · content (OfferPayload)" />
          <h3>Private offer example</h3>
          <p>
            Tags contain only routing and privacy markers; the content is the encryption envelope. Feed cards show
            “Private room” and reveal title, mode and capabilities only after the guest decrypts the payload.
          </p>
          <CodeBlock :code="offerPrivateTags" language="json" title="Private offer · tags + content envelope" />
        </section>

        <!-- ============================ ANSWER EVENT ============================ -->
        <section id="answer-event" class="doc-section">
          <h2><ArrowRight :size="20" /> Answer event · kind 1069</h2>
          <p>
            A guest consumes one open offer by publishing a <code class="inline-code">kind 1069</code> answer. It is
            p-tagged to the host (so the host's filter finds it), a-tagged with the offer's address, and e-tagged with
            the exact offer event id it answered. The host matches the free slot by the <code class="inline-code">a</code>
            tag before decrypting, validates the payload and marks the slot consumed atomically.
          </p>
          <CodeBlock :code="answerTags" language="json" title="Answer · tags (public and private)" />
          <CodeBlock :code="answerPayload" language="json" title="Answer · content (AnswerPayload, plaintext when public)" />
          <ul class="doc-list">
            <li>
              <strong>Private answers</strong> keep identical tags but their content is an encryption envelope; the guest
              name and SDP never appear in plaintext. Only a guest holding the room password can produce one the host
              will accept.
            </li>
            <li>
              <strong>Invalid answers never consume a slot.</strong> If decryption or validation fails, the slot returns
              to <code class="inline-code">open</code> and the host ignores the event.
            </li>
            <li>
              <strong>Deletion is the guest's job.</strong> NIP-09 relays only honor kind-5 requests signed by the same
              pubkey as the target, so the guest deletes its own answer as soon as
              <code class="inline-code">connectionState === "connected"</code>, and also on failure or leave.
            </li>
          </ul>
        </section>

        <!-- ============================ SIGNAL EVENT ============================ -->
        <section id="signal-event" class="doc-section">
          <h2><Network :size="20" /> Signal event · kind 20069 (ephemeral)</h2>
          <p>
            An offer created before any guest exists cannot know about media that appears later: a host toggling its
            camera, a guest already sending audio that must be relayed to a newly joined guest, or a screen share that
            starts after connection. Odd-numbered renegotiation offers solve this. The host always initiates, so glare
            cannot occur; the guest answers.
          </p>
          <CodeBlock :code="signalTags" language="json" title="Signal · tags" />
          <CodeBlock :code="renegOfferPayload" language="json" title="reneg-offer (host → guest)" />
          <CodeBlock :code="renegAnswerPayload" language="json" title="reneg-answer (guest → host)" />
          <ul class="doc-list">
            <li>
              <strong>Ephemeral by kind.</strong> 20069 lies in the NIP-16 ephemeral range, so compliant relays forward
              the event to active subscribers and never store it. Stale signals older than 180 seconds are ignored by
              clients anyway.
            </li>
            <li>
              <strong>Retries without duplicate suppression issues.</strong> Relays and nostr-tools subscriptions
              de-duplicate by event id, so each retry (at ~18%, 40% and 62% of the 10s timeout) is re-signed with a
              fresh <code class="inline-code">created_at</code> and therefore a fresh id. Guests deduplicate by
              <code class="inline-code">renegId</code> and re-publish their cached answer when they see a repeated
              offer.
            </li>
            <li>
              <strong>Transceiver mapping.</strong> Each added track is listed with the SDP <code class="inline-code">mid</code>
              of the transceiver that carries it. The guest registers <code class="inline-code">mid → TrackInfo</code>
              before applying the remote description, so incoming <code class="inline-code">ontrack</code> events can
              be labeled and placed correctly.
            </li>
            <li>
              <strong>Private signals are encrypted too</strong> with the room password; their tags stay identical.
            </li>
            <li>
              <strong><code class="inline-code">answer-rejected</code> notices.</strong> When a guest answers a slot
              that another guest already consumed (the common case when several people click Join on the same room
              card), the host publishes <code class="inline-code">{ v:1, type:"answer-rejected", offerId, reason:"taken" | "unavailable" }</code>
              as an ephemeral signal p-tagged to that guest. The guest deletes its rejected answer, waits briefly for
              the host's replacement offer to appear in the feed, and starts again on another open slot (up to 5
              attempts). The payload is encrypted for private rooms like every other signal.
            </li>
          </ul>
        </section>

        <!-- ============================ DELETE EVENT ============================ -->
        <section id="delete-event" class="doc-section">
          <h2><Trash2 :size="20" /> Deletion · kind 5 (NIP-09)</h2>
          <p>
            Cleanup is part of the protocol, not an afterthought. Every post has an owner who deletes it when it is no
            longer useful, and every post carries a NIP-40 expiration so relays eventually drop anything abandoned by a
            closed tab.
          </p>
          <CodeBlock :code="deleteSamples" language="json" title="Deletion requests" />
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Post</th><th>Deleted by</th><th>Trigger</th><th>Fallback</th></tr>
              </thead>
              <tbody>
                <tr><td>Offer (30069)</td><td>Host</td><td>Answer consumed · slot no longer needed · room closed</td><td>NIP-40 expiration (150s, renewed every 45s)</td></tr>
                <tr><td>Answer (1069)</td><td>Guest</td><td>Peer connection connected · session failed · guest left</td><td>NIP-40 expiration (120s)</td></tr>
                <tr><td>Signal (20069)</td><td>Nobody</td><td>Ephemeral — relays do not store it</td><td>—</td></tr>
              </tbody>
            </table>
          </div>
          <div class="callout">
            <ShieldCheck :size="16" />
            <span>
              Deletion requests reference both the latest <code class="inline-code">e</code> ids seen for a slot
              (renewals change the id) and its <code class="inline-code">a</code> address, so relays drop the current
              version even if a renewal raced with consumption. Feed clients also apply replaceable-event semantics and
              ignore offers whose <code class="inline-code">expiration</code> has passed, even if a relay still stores
              them.
            </span>
          </div>
        </section>

        <!-- ============================ PAYLOADS ============================ -->
        <section id="payloads" class="doc-section">
          <h2><Braces :size="20" /> Payload reference</h2>
          <p>
            Event <code class="inline-code">content</code> is JSON for public events and the encrypted envelope of that
            JSON for private events. All payloads carry <code class="inline-code">v: 1</code> and a
            <code class="inline-code">type</code> discriminator.
          </p>
          <CodeBlock :code="payloadReference" language="ts" title="Payload shapes" />
        </section>

        <!-- ============================ ENCRYPTION ============================ -->
        <section id="encryption" class="doc-section">
          <h2><LockKeyhole :size="20" /> Encryption</h2>
          <p>
            Private rooms use symmetric password encryption so any guest with the password can answer without having a
            Nostr key exchange first. The same scheme protects offers, answers and signals.
          </p>
          <div class="crypto-grid">
            <div class="crypto-card panel">
              <span class="crypto-label">Key derivation</span>
              <strong>PBKDF2-HMAC-SHA-256</strong>
              <span>210,000 iterations · 16-byte random salt per payload · 256-bit key</span>
            </div>
            <div class="crypto-card panel">
              <span class="crypto-label">Cipher</span>
              <strong>AES-256-GCM</strong>
              <span>12-byte random IV per payload · 128-bit authentication tag appended to ciphertext</span>
            </div>
            <div class="crypto-card panel">
              <span class="crypto-label">Encoding</span>
              <strong>JSON envelope</strong>
              <span>Base64 salt, iv and ciphertext stored as the event content string</span>
            </div>
          </div>
          <CodeBlock :code="envelopeSample" language="json" title="Encryption envelope" />
          <ul class="doc-list">
            <li>
              <strong>What stays public:</strong> event kind, author pubkey, timestamps, hashtag/marker tags, the offer id
              (<code class="inline-code">d</code>), the offer address in answers, and payload sizes. Private offers hide
              title, mode, capabilities, host name and SDP; private answers hide the guest name and SDP.
            </li>
            <li>
              <strong>Wrong password:</strong> GCM authentication fails and the client raises
              <code class="inline-code">WrongPasswordError</code>. Nothing is published and the offer slot remains open.
            </li>
            <li>
              <strong>Offline guessing:</strong> anyone who can fetch a private offer can attempt password guesses
              against the envelope. Use a high-entropy password; the 210k-iteration PBKDF2 slows guessing but does not
              make weak passwords safe.
            </li>
            <li>
              <strong>Requirements:</strong> WebCrypto is only available in secure contexts (HTTPS or
              <code class="inline-code">http://localhost</code>).
            </li>
          </ul>
        </section>

        <!-- ============================ FLOW ============================ -->
        <section id="flow" class="doc-section">
          <h2><Route :size="20" /> Connection flow</h2>
          <p>
            The host acts as the room's server: it owns the offer pool, consumes answers, issues replacements and
            negotiates media. ICE gathering is non-trickle (the client waits for gathering complete or a 3s timeout) so
            each SDP is self-contained in one Nostr event.
          </p>
          <CodeBlock :code="flowDiagram" language="text" title="End-to-end sequence" />
          <ol class="flow-steps">
            <li>
              <strong>Host starts.</strong> Subscribes to answers and signals on its pubkey, then creates
              <code class="inline-code">poolSize</code> peer connections in parallel. Each one carries guest-send
              transceivers (<code class="inline-code">recvonly</code> for mic/cam/screen as allowed) and a
              <code class="inline-code">chat</code> data channel, produces an SDP offer, and publishes it as kind 30069.
              The host's own media is <em>not</em> in these offers.
            </li>
            <li>
              <strong>Renewal timer.</strong> Every 45s each open slot is republished with
              <code class="inline-code">created_at &gt; previous</code> and <code class="inline-code">expiration = now + 150s</code>.
              Because the address <code class="inline-code">d</code> is unchanged, relays replace the stored event and
              feed subscribers receive the update.
            </li>
            <li>
              <strong>Guest joins.</strong> Decrypt (if needed) and validate the offer, create an
              <code class="inline-code">RTCPeerConnection</code>, apply the offer, map guest-send slots, attach requested
              media, create and gather the answer, subscribe to signals, and publish kind 1069. Only 2 SDP round trips
              at most are needed for a basic call.
            </li>
            <li>
              <strong>Host consumes.</strong> The matching slot flips to <code class="inline-code">consuming</code>,
              the answer is decrypted/validated, the slot is removed from the pool, a kind-5 deletion for the offer is
              published, the answer is applied to the slot's peer connection, and a replacement offer is created while
              the room keeps N open slots. A valid answer for a slot that is no longer open triggers an ephemeral
              <code class="inline-code">answer-rejected</code> notice so the guest retries another slot. The UI feed
              groups all open slots of one room into a single card.
            </li>
            <li>
              <strong>Host pushes outbound tracks.</strong> After applying the answer, the host compares the desired
              outbound set (its own active media + relayed tracks from other guests) with what this peer already
              receives, attaches missing tracks with <code class="inline-code">addTrack</code> and sends one
              <code class="inline-code">reneg-offer</code>. The guest answers. Removals use
              <code class="inline-code">sender.replaceTrack(null)</code> plus a <code class="inline-code">track-removed</code>
              data-channel message — no renegotiation needed.
            </li>
            <li>
              <strong>Connected.</strong> Once <code class="inline-code">connectionState === "connected"</code>, the
              guest deletes its own answer event. From then on only ephemeral signals and the data channel carry
              signaling/chat, and media flows over DTLS-SRTP.
            </li>
            <li>
              <strong>Teardown.</strong> Guest leaves: peer connection closes, host drops the peer, removes its relayed
              tracks from every other guest (renegotiating removals) and announces it in chat. Host closes: all peers
              disconnect, local tracks stop, open offers are deleted in one kind-5 request.
            </li>
          </ol>
        </section>

        <!-- ============================ MODES ============================ -->
        <section id="modes" class="doc-section">
          <h2><Waypoints :size="20" /> Room modes</h2>
          <p>
            A room's mode controls whether guests may send media and whether the host redistributes what it receives.
            The host itself can always share media allowed by <code class="inline-code">caps</code>.
          </p>
          <div class="modes-list">
            <div v-for="m in modesTable" :key="m.name" class="mode-row panel">
              <div class="mode-row-head">
                <span class="mode-ico"><component :is="m.icon" :size="17" /></span>
                <div>
                  <strong>{{ m.title }}</strong>
                  <code class="inline-code">mode: "{{ m.name }}"</code>
                </div>
              </div>
              <dl>
                <div><dt>Guests</dt><dd>{{ m.guests }}</dd></div>
                <div><dt>Host</dt><dd>{{ m.host }}</dd></div>
                <div><dt>Use case</dt><dd>{{ m.use }}</dd></div>
              </dl>
            </div>
          </div>
          <ul class="doc-list">
            <li>
              <strong>Send-only rooms save work.</strong> In <code class="inline-code">broadcast</code> mode the host
              never creates guest-send transceivers, so guests cannot publish media at all, and chat from guests is
              ignored by the host (the UI hides their input).
            </li>
            <li>
              <strong>Redistribution.</strong> In <code class="inline-code">duplex</code> and
              <code class="inline-code">relay</code> modes each received guest track is registered as a relay source
              keyed <code class="inline-code">&lt;ownerSessionId&gt;:&lt;slot&gt;</code>. Every other connected guest
              receives a cloned copy through its own outbound slot; the owner never receives its own track back.
              Newcomers get all current relay sources in their first renegotiation.
            </li>
            <li>
              <strong>Servers can also receive.</strong> A relay-mode host may share its own mic/camera/screen while
              receiving and redistributing guest media; guests in turn receive the host's tracks alongside relayed ones.
            </li>
            <li>
              <strong>Chat routing.</strong> The host's messages go to every guest. A guest message goes to the host,
              which displays it and, in duplex/relay modes, forwards it to all other guests with the sender's name
              attached. Broadcast rooms are host-to-guest only.
            </li>
          </ul>
        </section>

        <!-- ============================ MEDIA ============================ -->
        <section id="media" class="doc-section">
          <h2><Code :size="20" /> Media slots &amp; data channel</h2>
          <h3>Guest-send slots (fixed, no renegotiation)</h3>
          <p>
            Offers reserve ordered transceivers for the guest's outgoing media. The order is
            <code class="inline-code">guestSlots</code> in the offer payload: <code class="inline-code">mic</code> (audio)
            when <code class="inline-code">caps.audio</code>; <code class="inline-code">cam</code> and
            <code class="inline-code">screen</code> (video) when <code class="inline-code">caps.video</code>. The host
            creates them as <code class="inline-code">recvonly</code>. After applying the offer, the guest zips the list
            with its audio/video transceivers, sets them to <code class="inline-code">sendonly</code>, and attaches or
            detaches tracks with <code class="inline-code">sender.replaceTrack()</code>. Turning a camera on later
            needs no SDP exchange: the transceiver was negotiated from the start.
          </p>
          <h3>Host-to-guest tracks (renegotiated)</h3>
          <p>
            Tracks flowing the other way are added dynamically by the host. Each carries a key:
            <code class="inline-code">local:mic|cam|screen</code> for the host's own media or
            <code class="inline-code">&lt;sessionId&gt;:&lt;slot&gt;</code> for redistributed guest media. The
            renegotiation offer lists each new track with the SDP <code class="inline-code">mid</code> of its
            transceiver; guests map that mid to tile metadata. When the source stops, the host detaches the sender with
            <code class="inline-code">replaceTrack(null)</code> and tells the guest to remove the tile through the data
            channel. The transceiver stays in SDP as an inactive m-line (m-lines are never removed in WebRTC), so
            later additions keep stable ordering.
          </p>
          <h3>Capabilities: video, audio and data combine freely</h3>
          <p>
            <code class="inline-code">caps.video</code> controls camera/screen slots and host video tracks,
            <code class="inline-code">caps.audio</code> controls the microphone slot and host audio, and
            <code class="inline-code">caps.data</code> enables the user-facing data features: <strong>chat and file
            sharing</strong>. Any combination is valid (data only, audio + data, video + audio + data, media only) and
            at least one capability is required. The data channel itself always exists because slots announcements,
            track-removal notices and system messages are internal control traffic; when <code class="inline-code">caps.data</code>
            is false, chat and file messages are ignored by both sides and the panels are hidden.
          </p>
          <h3>Data channel</h3>
          <p>
            Every peer connection includes one ordered, reliable data channel labeled <code class="inline-code">chat</code>,
            created by the host before the offer is sent. Text frames are JSON control messages; binary frames carry
            requested file content. Chat messages from guests are forwarded to the other guests by the host (except in
            broadcast rooms where chat is host-only). The guest announces its active media slots with
            <code class="inline-code">slots</code> and the host removes stale tiles with <code class="inline-code">track-removed</code>.
          </p>
          <CodeBlock :code="dcMessages" language="json" title="Data channel messages (chat, media control, file sharing)" />

          <h3>File sharing: list first, transfer on request</h3>
          <p>
            The host owns a virtual file system stored entirely in its browser's <code class="inline-code">localStorage</code>:
            folders and files with a <code class="inline-code">shared</code> flag. It is loaded when the app starts and
            survives page reloads and future rooms. Adding files, creating folders, renaming, moving, deleting and
            toggling sharing all happen in the host's file manager; every successful change is persisted before the UI
            updates, and guests immediately receive the new shared tree.
          </p>
          <ul class="doc-list">
            <li>
              <strong>Storage layout.</strong> <code class="inline-code">nw.v1.fs.tree</code> holds JSON
              <code class="inline-code">{ v: 1, nodes: FsNode[] }</code>; each file's raw bytes are base64-encoded in
              <code class="inline-code">nw.v1.fs.blob.&lt;fileId&gt;</code>. The raw content budget is 2 MiB
              (<code class="inline-code">FS_LIMIT_BYTES</code>); every write checks the budget and catches
              <code class="inline-code">QuotaExceededError</code>, rolling back blobs/tree so the stored state never
              half-applies. Up to 300 nodes are supported; names are sanitized (≤ 80 chars, no slashes).
            </li>
            <li>
              <strong>Effective sharing is hierarchical.</strong> A node is visible to guests only if it
              <em>and every ancestor folder</em> is shared. Hiding a folder hides its whole subtree while children keep
              their own flags; sharing it again restores them. Hiding or deleting a file cancels any in-flight transfer
              of it and notifies the downloading guest with <code class="inline-code">file-cancel</code>.
            </li>
            <li>
              <strong>Metadata only.</strong> The host sends <code class="inline-code">files</code> messages containing
              the shared subtree (id, parentId, kind, name, size, mime, shared, timestamps). No file bytes are sent when
              a file is added, shared, renamed or moved — guests simply render a read-only folder explorer.
            </li>
            <li>
              <strong>Download on request.</strong> A guest clicks Download (or calls
              <code class="inline-code">session.requestFile(fileId)</code>) →
              <code class="inline-code">file-request</code> → host validates the file is still effectively shared,
              replies <code class="inline-code">file-start</code>, streams 16 KiB binary frames
              (<code class="inline-code">[u32 transferId][u32 seq][payload]</code>, big-endian, starting at seq 0),
              honoring backpressure (<code class="inline-code">bufferedAmount &gt; 512 KiB</code> pauses sending), then
              sends <code class="inline-code">file-end</code>. The guest checks size, chunk order and transfer id,
              assembles a <code class="inline-code">Blob</code> and triggers the browser download. One outgoing transfer
              per guest runs at a time; a newer request replaces the previous one. Errors arrive as
              <code class="inline-code">file-error</code>.
            </li>
            <li>
              <strong>Cancellation.</strong> The guest sends <code class="inline-code">file-cancel</code> with the
              transfer id; the host aborts its loop, drops the transfer and is ready for the next request. Guests can
              re-request after cancelling; late frames from an aborted transfer are ignored because their transfer id no
              longer matches.
            </li>
            <li>
              <strong>Not on Nostr.</strong> File names, sizes and bytes never appear in offer, answer or signal events;
              everything flows inside the WebRTC data channel, so private rooms keep file metadata and content
              end-to-end encrypted by DTLS (in relay/duplex/broadcast modes the host is the sender and therefore sees
              its own files, obviously). Test/demo query parameter <code class="inline-code">?fileChunkMs=20</code>
              adds a delay per chunk to observe progress and cancellation.
            </li>
          </ul>
        </section>

        <!-- ============================ INTEROP ============================ -->
        <section id="interop" class="doc-section">
          <h2><ShieldCheck :size="20" /> Interoperability &amp; security</h2>
          <h3>Nostr standards used</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Spec</th><th>Usage</th></tr>
              </thead>
              <tbody>
                <tr><td>NIP-01</td><td>Events, signatures, filters (<code>#&lt;tag&gt;</code>, <code>kinds</code>, <code>p</code>, <code>e</code>), replaceable &amp; addressable events, <code>a</code>/<code>k</code> tags.</td></tr>
                <tr><td>NIP-09</td><td>Kind-5 deletion requests for consumed offers, answers and closed rooms (author-signed only).</td></tr>
                <tr><td>NIP-12 / NIP-24</td><td>Generic hashtag queries on the <code>t</code> tag; <code>subject</code> tag for the public room title.</td></tr>
                <tr><td>NIP-16</td><td>Ephemeral events in the 20000–29999 range for renegotiation signals.</td></tr>
                <tr><td>NIP-40</td><td><code>expiration</code> tag on offers and answers as the cleanup backstop.</td></tr>
              </tbody>
            </table>
          </div>

          <h3>Relay requirements</h3>
          <ul class="doc-list">
            <li>Store regular events and parameterized replaceable events (kind 30069) with <code class="inline-code">d</code>-tag replacement.</li>
            <li>Index single-letter tags used in filters: <code class="inline-code">t</code>, <code class="inline-code">p</code>, <code class="inline-code">e</code>, <code class="inline-code">a</code>.</li>
            <li>Forward ephemeral events (kind 20069) to live subscriptions without storing them.</li>
            <li>Process kind-5 deletions for same-author events and honor <code class="inline-code">expiration</code> tags where possible.</li>
          </ul>
          <p>
            The bundled <code class="inline-code">scripts/dev-relay.mjs</code> implements exactly this subset for local
            development and tests (<code class="inline-code">npm run relay</code> → <code class="inline-code">ws://127.0.0.1:7777</code>).
            Public relays vary in which custom kinds and ephemeral events they accept; point Settings at relays that
            support them.
          </p>

          <h3>Security model</h3>
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Private rooms protect content, not metadata.</strong> Relays still see who publishes what and
              when, the hashtag, offer ids and the offer/answer correlation. Share the password out of band. For
              network-level privacy use TLS relays (<code class="inline-code">wss://</code>) and a TURN server if needed
              (<code class="inline-code">turns:</code>).
            </span>
          </div>
          <ul class="doc-list">
            <li>All received events are verified by nostr-tools before reaching the protocol layer. Hosts additionally check that answers are p-tagged to them, reference a real open slot and — for private rooms — decrypt correctly, before consuming a slot.</li>
            <li>Guests only accept signals authored by the offer's host pubkey and ignore signals older than 180s or from another session id.</li>
            <li>Media and chat are encrypted in transit by WebRTC (DTLS-SRTP and SCTP over DTLS). In relay/duplex mode media is forwarded hop-by-hop through the host; it is never decrypted by Nostr relays.</li>
            <li>The host is trusted with the room password in private rooms, since it chose it. Guests cannot read each other's media without being connected to the host.</li>
            <li>Passwords never leave the browser: only ciphertext envelopes are published. The local nsec lives in <code class="inline-code">localStorage</code>; treat the browser profile as the trust boundary.</li>
            <li>The host file system lives unencrypted (files base64-encoded) in <code class="inline-code">localStorage</code> under <code class="inline-code">nw.v1.fs.tree</code> / <code class="inline-code">nw.v1.fs.blob.&lt;id&gt;</code>. Base64 is an encoding, not encryption: any script running on the same origin can read it. Only effectively shared files can be requested, and deleted files have their blob keys removed. Guests cannot upload files into the host's system in v1.</li>
            <li>Guests cannot tamper with the shared tree: the host only ever sends metadata to guests and validates every download request against its own file system and effective sharing rules.</li>
            <li>The UI supports one hosted room or one guest session per tab; the API enforces the same and throws a descriptive error otherwise.</li>
          </ul>
        </section>

        <footer class="docs-foot">
          <CircleCheck :size="15" />
          <span>
            Protocol <code class="inline-code">nostr-webrtc/1</code> · event kinds 30069 / 1069 / 20069 / 5 · source lives
            in <code class="inline-code">src/lib/protocol.ts</code>, <code class="inline-code">hostRoom.ts</code> and
            <code class="inline-code">guestSession.ts</code>.
          </span>
        </footer>
      </main>
    </div>
  </div>
</template>

<style scoped>
.docs-page {
  padding-bottom: 60px;
}
.docs-hero {
  padding-top: 42px;
  padding-bottom: 26px;
  max-width: 1200px;
}
.docs-hero h1 {
  margin-top: 12px;
  font-size: clamp(32px, 4vw, 46px);
  font-weight: 800;
  letter-spacing: -0.035em;
  line-height: 1.06;
}
.grad-text {
  background: var(--accent-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.docs-hero p {
  margin-top: 12px;
  max-width: 720px;
  color: var(--text-soft);
  font-size: 15.5px;
  line-height: 1.62;
}
.hero-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 18px;
}
.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 99px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.035);
  color: var(--text-soft);
  font-size: 12.5px;
  font-weight: 600;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}
.pill:hover {
  background: rgba(139, 124, 255, 0.14);
  border-color: rgba(139, 124, 255, 0.36);
  color: #e6e1ff;
}

.docs-layout {
  display: grid;
  grid-template-columns: 210px minmax(0, 1fr);
  gap: 36px;
  align-items: start;
}
.toc {
  position: sticky;
  top: 84px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 10px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(11, 18, 33, 0.72);
  backdrop-filter: blur(10px);
  max-height: calc(100vh - 110px);
  overflow-y: auto;
}
.toc-title {
  padding: 4px 8px 8px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--faint);
}
.toc-link {
  padding: 6px 9px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
  transition:
    background 0.15s ease,
    color 0.15s ease;
}
.toc-link:hover {
  background: rgba(255, 255, 255, 0.06);
  color: var(--text);
}

.docs-main {
  min-width: 0;
}
.doc-section {
  padding-bottom: 34px;
  margin-bottom: 34px;
  border-bottom: 1px solid var(--border);
  scroll-margin-top: 86px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.doc-section:last-of-type {
  border-bottom: 0;
}
.doc-section h2 {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 24px;
  font-weight: 760;
  letter-spacing: -0.025em;
}
.doc-section h2 svg {
  color: var(--accent-2);
  flex: none;
}
.doc-section h3 {
  margin-top: 8px;
  font-size: 15.5px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text);
}
.doc-section p {
  color: var(--text-soft);
  font-size: 14px;
  line-height: 1.68;
}
.doc-section strong {
  color: var(--text);
  font-weight: 650;
}
.inline-code {
  font-family: var(--font-mono);
  font-size: 0.88em;
  color: #cfc8ff;
  background: rgba(139, 124, 255, 0.12);
  border: 1px solid rgba(139, 124, 255, 0.18);
  padding: 1px 5px;
  border-radius: 6px;
  white-space: nowrap;
}
.text-link {
  color: var(--accent-2);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.doc-list {
  margin: 0;
  padding-left: 19px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  color: var(--text-soft);
  font-size: 13.8px;
  line-height: 1.66;
}
.doc-list li::marker {
  color: var(--accent);
}
.principles {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
}
.principle {
  padding: 14px 15px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.028);
  font-size: 13.2px;
  line-height: 1.62;
  color: var(--muted);
}
.principle strong {
  display: block;
  margin-bottom: 4px;
  color: var(--text);
  font-size: 13.5px;
}
.callout {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 13px;
  border: 1px solid rgba(34, 211, 238, 0.24);
  background: rgba(34, 211, 238, 0.07);
  color: #c7e9f5;
  font-size: 13.2px;
  line-height: 1.6;
}
.callout > svg {
  flex: none;
  margin-top: 2px;
  color: var(--cyan);
}
.callout-warn {
  border-color: rgba(251, 191, 36, 0.3);
  background: rgba(251, 191, 36, 0.07);
  color: #f6e7c1;
}
.callout-warn > svg {
  color: var(--amber);
}

.table-wrap {
  overflow-x: auto;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(8, 13, 25, 0.55);
}
.api-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  line-height: 1.55;
}
.api-table th {
  text-align: left;
  padding: 10px 13px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--faint);
  background: rgba(148, 163, 184, 0.05);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.api-table td {
  padding: 10px 13px;
  vertical-align: top;
  border-bottom: 1px solid rgba(148, 163, 184, 0.09);
  color: var(--text-soft);
}
.api-table tr:last-child td {
  border-bottom: 0;
}
.api-table td:first-child {
  white-space: nowrap;
  color: var(--text);
}
.api-table code {
  font-family: var(--font-mono);
  font-size: 11.8px;
  color: #cfc8ff;
  overflow-wrap: anywhere;
  white-space: normal;
}
.api-table td:first-child code {
  white-space: nowrap;
}

.tag-cloud {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.console-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.console,
.activity {
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.console-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 13px;
  border-bottom: 1px solid var(--border);
  background: rgba(148, 163, 184, 0.04);
}
.console-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-soft);
}
.console-hint {
  font-size: 11px;
  color: var(--faint);
}
.console-btns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 11px 12px;
  border-bottom: 1px solid var(--border);
}
.console-btn {
  font-family: var(--font-mono);
  font-size: 11.5px;
  height: 29px;
  padding: 0 9px;
  background: rgba(255, 255, 255, 0.04);
  border-color: var(--border);
  color: var(--text-soft);
}
.console-btn:hover {
  background: rgba(139, 124, 255, 0.15);
  border-color: rgba(139, 124, 255, 0.4);
}
.console-btn.is-on {
  background: rgba(139, 124, 255, 0.2);
  border-color: rgba(139, 124, 255, 0.5);
  color: #ebe7ff;
}
.console-out {
  margin: 0;
  padding: 13px 14px;
  font-family: var(--font-mono);
  font-size: 11.8px;
  line-height: 1.6;
  color: #cbd7ee;
  max-height: 270px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  flex: 1;
}
.console-out.error {
  color: #fecdd3;
}
.log-list {
  list-style: none;
  margin: 0;
  padding: 8px 10px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 330px;
  overflow-y: auto;
}
.log-empty {
  padding: 16px 6px;
  color: var(--faint);
  font-size: 12.5px;
}
.log-row {
  display: grid;
  grid-template-columns: 58px 62px minmax(0, 1fr);
  gap: 7px;
  align-items: baseline;
  padding: 5px 5px;
  border-radius: 7px;
  font-size: 11.5px;
  line-height: 1.45;
}
.log-row:hover {
  background: rgba(255, 255, 255, 0.04);
}
.log-time {
  font-size: 10.5px;
  color: var(--faint);
}
.log-scope {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--muted);
}
.log-text {
  color: var(--text-soft);
  overflow-wrap: anywhere;
}
.log-ok .log-scope {
  color: #86efac;
}
.log-error .log-text {
  color: #fecdd3;
}
.log-error .log-scope {
  color: var(--red);
}
.log-warn .log-scope {
  color: var(--amber);
}

.modes-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mode-row {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.mode-row-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.mode-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: rgba(139, 124, 255, 0.16);
  border: 1px solid rgba(139, 124, 255, 0.3);
  color: #d6d0ff;
  flex: none;
}
.mode-row-head strong {
  display: block;
  font-size: 14.5px;
}
.mode-row-head code {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--muted);
}
.mode-row dl {
  margin: 0;
  display: grid;
  grid-template-columns: 1fr;
  gap: 5px;
}
.mode-row dl > div {
  display: grid;
  grid-template-columns: 82px minmax(0, 1fr);
  gap: 10px;
  font-size: 13px;
  line-height: 1.55;
}
.mode-row dt {
  color: var(--faint);
  font-weight: 600;
}
.mode-row dd {
  margin: 0;
  color: var(--text-soft);
}

.crypto-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.crypto-card {
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.crypto-label {
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--faint);
}
.crypto-card strong {
  font-size: 14.5px;
  color: #e6e1ff;
  font-family: var(--font-mono);
}
.crypto-card span:last-child {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.5;
}

.flow-steps {
  margin: 0;
  padding-left: 21px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  color: var(--text-soft);
  font-size: 13.8px;
  line-height: 1.68;
}
.flow-steps li::marker {
  color: var(--accent-2);
  font-weight: 700;
}
.docs-foot {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 14px 15px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: rgba(255, 255, 255, 0.03);
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.6;
}
.docs-foot svg {
  flex: none;
  margin-top: 2px;
  color: var(--green);
}

@media (max-width: 980px) {
  .docs-layout {
    grid-template-columns: 1fr;
    gap: 16px;
  }
  .toc {
    position: static;
    flex-direction: row;
    flex-wrap: wrap;
    max-height: none;
    padding: 8px;
  }
  .toc-title {
    display: none;
  }
  .console-grid,
  .principles {
    grid-template-columns: 1fr;
  }
  .crypto-grid {
    grid-template-columns: 1fr;
  }
}
</style>
