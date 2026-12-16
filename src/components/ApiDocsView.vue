<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Activity,
  ArrowRight,
  Bitcoin,
  BookOpen,
  Braces,
  CircleCheck,
  Code,
  Download,
  FileCode2,
  Flag,
  Hash,
  Image,
  Info,
  KeyRound,
  Layers,
  LockKeyhole,
  MapPin,
  MessagesSquare,
  Navigation,
  Network,
  Package,
  Phone,
  Play,
  Radio,
  Route,
  Server,
  ShieldCheck,
  ShoppingCart,
  Store,
  Terminal,
  Trash2,
  TriangleExclamationPoint,
  Waypoints,
} from '@lucide/vue'
import CodeBlock from './CodeBlock.vue'
import { app } from '../lib/app'
import { shortNpub } from '../lib/protocol'
import { ANDROID_APK_SIZE, ANDROID_APK_URL, ANDROID_APP_VERSION, ANDROID_MIN_SDK } from '../lib/appLinks'

const toc = [
  { id: 'overview', label: 'Overview' },
  { id: 'quickstart', label: 'Quick start' },
  { id: 'api', label: 'JavaScript API' },
  { id: 'console', label: 'Live console' },
  { id: 'kinds', label: 'Event kinds' },
  { id: 'filters', label: 'Hashtag & filters' },
  { id: 'offer-event', label: 'P2P offer · kind 30069' },
  { id: 'answer-event', label: 'Answer · kind 1069' },
  { id: 'signal-event', label: 'Signal · kind 20069' },
  { id: 'delete-event', label: 'Deletion · kind 5' },
  { id: 'store-event', label: 'Stores & images · 30070 / 30071' },
  { id: 'catalog', label: 'Catalog, categories & distance' },
  { id: 'reports', label: 'Reports & moderation · 1984' },
  { id: 'store-order-event', label: 'Orders & cart · kind 30072' },
  { id: 'escrow', label: 'Self escrow payments' },
  { id: 'messenger-events', label: 'Contacts & DMs · kind 3 / 4' },
  { id: 'live-location', label: 'Live location in chat' },
  { id: 'invites', label: 'Room invites & public rooms' },
  { id: 'calls', label: 'Call mode' },
  { id: 'pricing', label: 'Fiat pricing → BTC' },
  { id: 'payloads', label: 'Payload reference' },
  { id: 'encryption', label: 'Encryption' },
  { id: 'flow', label: 'Connection flow' },
  { id: 'modes', label: 'Room modes' },
  { id: 'media', label: 'Media, data & files' },
  { id: 'android', label: 'Android APK' },
  { id: 'releases', label: 'Releases & versioning' },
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

// WebRTC rooms lists PUBLIC rooms only — private rooms are invite-only and never shown here.
const room = nw.offers.rooms().find(r => !r.isMine)          // one entry per public room (open slots grouped)
const session = await nw.joinRoom(room.key, {               // picks a free slot; retries if it was just taken
  name: 'Bob',
  tracks: { mic: true, cam: true, screen: false },
})
// nw.offers.list() returns every public single-use slot; private rooms are resolved internally
// by room key when a buyer accepts a Messenger invitation (or joinRoom(privateRoomKey, { password })).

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

const quickPrivate = `// Host — private rooms are invite-only and never listed in WebRTC rooms
const room = await window.NostrWebRTC.room.create({
  title: 'Board meeting', mode: 'relay',
  caps: { audio: true, video: true, data: true },   // data = chat + files
  isPrivate: true, password: 'correct horse battery staple',
  poolSize: 2, hostName: 'Alice',
})

// Invite the buyer via NIP-04 encrypted DM (generated strong password by default; an active
// private room reuses its own password and room key). The invite is the only discovery path.
const { invite } = await window.NostrWebRTC.messenger.inviteToRoom('npub1buyer…', { title: 'Board meeting' })

// Guest: offers.rooms() / offers.list() never contain the private room.
const session = await window.NostrWebRTC.messenger.acceptInvite(invite, { name: 'Bob' })
// Equivalent with a known room key + password:
// await window.NostrWebRTC.joinRoom('<hostPubkey>:<roomId>:private', {
//   name: 'Bob', password: 'correct horse battery staple', tracks: { mic: true, cam: true, screen: false },
// })
// Wrong password => reject with WrongPasswordError. Nothing was published.`


const quickStore = `// Nostr Hall: stores, categories, OSM location, images, orders/cart — all on relays
const nw = window.NostrHall ?? window.NostrWebRTC
const pubkey = nw.identity.getPublicKey()
const storeId = 'store-' + pubkey.slice(0, 16)

// Default rates (EUR/USD/GBP/CHF per BTC) — prices are fiat, settlement is always BTC
console.log(nw.fx.get().rates, nw.fx.convert(120, 'EUR'))   // { btc, sats, fiatLabel, btcLabel, satsLabel }

// Publish (or replace) your store: categories, optional arbitrary GPS location and BTC payment details
const saved = await nw.stores.save({
  payload: {
    v: 1, type: 'store', storeId,
    name: 'Alice Gadgets', description: 'Small electronics paid in BTC.',
    payment: { method: 'lnurl', value: 'alice@wallet.example' },   // or method: 'btc', value: 'bc1q…'
    defaultCurrency: 'EUR',
    location: { lat: 52.52, lng: 13.405, label: 'Berlin, Germany' },  // optional OpenStreetMap location
    products: [{
      id: 'prd-1', name: 'USB-C hub', description: 'Seven ports', category: 'Electronics',
      price: 49.9, currency: 'EUR', images: [{ id: 'img-1', alt: 'front' }], createdAt: Date.now(),
    }],
    createdAt: Date.now(), updatedAt: Date.now(),
  },
  images: { 'img-1': { mime: 'image/webp', dataUrl: 'data:image/webp;base64,…' } },  // published as kind 30071
  isPrivate: false, password: '', publishedImageIds: [],
})

// Search every store's products, filter by category and sort by recency or distance
const nearest = nw.stores.products({ query: 'hub', category: 'Electronics', sort: 'distance', lat: 52.52, lng: 13.405 })
console.log(nearest[0]?.distanceKm, nearest[0]?.storeLocation)

// Private store: same payload encrypted with AES-256-GCM (password); unlock locally to read it
await nw.stores.unlock(saved.address, 'store-password')
const store = nw.stores.list().find(s => s.address === saved.address)

// Buyer locks a product (kind 30072, status 'locked'), then marks it paid after sending BTC
const order = await nw.stores.lock(saved.address, 'prd-1', 'Bob')
await nw.stores.setOrderStatus(order.orderId, 'paid')
console.log(nw.stores.cart())       // locked + paid products with store/product/payment info
await nw.stores.removeOrder(order.orderId)   // cancel lock or clear a completed order

// Seller public room under the seller/store name (public kind 30069 offers tagged with the store id)
const room = await nw.stores.publishPublicRoom(saved.address, { title: 'Alice Gadgets · Live' })
console.log(nw.stores.publicRoom(saved.address)?.hostName)   // 'Alice Gadgets'`

const quickCatalog = `// Nostr Hall product catalog: search all stores, categories, recent or distance sorting
const nw = window.NostrHall ?? window.NostrWebRTC
const all = nw.stores.products()                       // public + unlocked stores
console.log(nw.stores.categories())                    // [{ category: 'Electronics', count: 2 }, …]
const bikes = nw.stores.products({
  query: 'bike', category: 'Sports', sort: 'distance', lat: 52.52, lng: 13.405,
})
console.log(bikes[0].distanceKm, bikes[0].storeLocation)   // km from the reference point (null if store has no GPS)
// In the UI open the Products tab: search, category chips, “Most recent” / “Nearest to me”,
// “Use my location” or manual lat/lng, persisted in localStorage nw.v1.geo.user.`

const quickLocation = `// Live location sharing inside encrypted Messenger chat — both peers can share at once
const nw = window.NostrHall ?? window.NostrWebRTC
const bob = 'npub1…'

// Browser geolocation path (wired to the “Share live location” button in a thread):
const session = await nw.location.start(bob, { label: 'Delivery' })   // watchPosition → live-location DMs
console.log(nw.location.sharing())                                     // active outgoing sessions
await nw.location.stop(bob)                                            // sends active:false update

// Fixed/API points (e.g. tests or external GPS hardware):
await nw.messenger.sendLocation(bob, {
  sessionId: 'loc-van1234', lat: 52.52, lng: 13.405, accuracy: 12, label: 'Berlin',
})                                                                     // encrypted NIP-04 DM
await nw.messenger.stopLocation(bob, 'loc-van1234')
// Both sides see an OpenStreetMap live card that updates in place as new encrypted DMs arrive.

// P2P room chat also supports real-time location for host + guests (WebRTC data channel frames):
await nw.room.create({ title: 'Meetup', mode: 'duplex', caps: { audio: true, video: true, data: true },
                       isPrivate: false, poolSize: 2, hostName: 'Alice' })
nw.room.current().sendLocation({ sessionId: 'loc-room1234', lat: 52.52, lng: 13.405, active: true, updatedAt: Date.now() })
// guest: nw.session.current().sendLocation({...})  — host relays updates to other guests`

const quickReports = `// Community reporting & moderation — NIP-56 kind 1984 reports
const nw = window.NostrHall ?? window.NostrWebRTC
const storeAddress = '30070:<sellerPubkey>:store-...'

// Report a store or one of its products (signed by your Nostr identity)
await nw.reports.submit(storeAddress, { category: 'spam', note: 'Duplicate spam store' })
await nw.reports.submit(storeAddress, { category: 'unavailable', productId: 'prd-1', note: 'Sold out' })
await nw.reports.submit(storeAddress, { category: 'seller_inactive', note: 'Seller never updates or replies' })

console.log(nw.reports.config())                    // { reportThreshold: 2, staleDays: 30 }
console.log(nw.reports.categories())                // spam | unavailable | seller_inactive | other
console.log(nw.reports.isStoreHidden(storeAddress)) // true after threshold / own report / stale rule
console.log(nw.reports.isProductHidden(storeAddress, 'prd-1'))
console.log(nw.reports.hiddenStores(), nw.reports.list({ storeAddress }))
// UI: “Report store” on store detail and “Report” on product/catalog cards (hidden for the owner).`

const quickEscrow = `// Self-custodial 2-of-2 Bitcoin escrow payment for a locked store order (buyer + seller)
const nw = window.NostrWebRTC
const orderId = nw.stores.cart()[0].order.orderId
console.log(nw.escrow.wallet())                 // { address, publicKey } derived from your Nostr key

// 1) Buyer requests escrow via encrypted Nostr DM (buyer BTC key + refund address)
await nw.escrow.request(orderId, { refundAddress: nw.escrow.wallet().address })

// 2) Seller accepts: publishes kind-30073 EscrowContract with both BTC keys, a 2-of-2
//    P2WSH multisig address/script, payout/refund addresses, amount & fee.
//    Buyer co-signs identical contract terms (both signed events must match).
await nw.escrow.accept(orderId, { payoutAddress: 'bc1q…seller payout…' })
await nw.escrow.sign(orderId)

// 3) Buyer sends BTC to contract.escrowAddress, then verifies the deposit
//    through the configured Esplora API and publishes the funded action.
const record = await nw.escrow.confirmFunding(orderId)
console.log(record.status, record.contract?.amountSats, record.contract?.feeSats)

// 4) Seller ships and marks delivered; buyer signs a release PSBT paying the seller.
await nw.escrow.markDelivered(orderId)
await nw.escrow.createRelease(orderId)           // buyer-signed release-psbt action

// 5) Seller validates destination/amount/fee, co-signs, finalizes, broadcasts and
//    publishes the released action with txid/txHex. Buyer's Cart order is marked paid.
await nw.escrow.finalizeRelease(orderId)

// Refund path (either party signs, counterparty co-signs & broadcasts):
// await nw.escrow.requestRefund(orderId)
// await nw.escrow.finalizeRefund(orderId)
// Other APIs: escrow.records(), escrow.get(orderId), escrow.requests(),
// escrow.cancel(orderId), escrow.dispute(orderId, reason).
// Self escrow has no third-party arbitrator: release/refund need BOTH signatures.`

const quickMessenger = `// NIP-04 direct messages, contacts and private WebRTC room invitations
const nw = window.NostrWebRTC
const bob = 'npub1…'                       // buyer npub or 64-char hex pubkey

await nw.messenger.addContact(bob, 'Bob Buyer')              // published as kind 3 contact list
await nw.messenger.sendMessage(bob, 'Your order is ready for BTC payment.')

// Invite buyer to a private WebRTC room: strong password generated automatically,
// sent inside the NIP-04 encrypted DM (kind 4). Creates a room if you are idle.
const { invite, reusedRoom } = await nw.messenger.inviteToRoom(bob, {
  title: 'Order handoff', mode: 'duplex', poolSize: 2,
})
console.log(invite.password, invite.roomKey, reusedRoom)

// Buyer side: accept the invite from the received message (decrypts offer with invite.password)
const threads = await nw.messenger.messages(invite.hostPubkey)
const inviteMsg = threads.find(m => m.kind === 'invite')
const session = await nw.messenger.acceptInvite(inviteMsg.invite, { name: 'Bob' })
session.on('connected', () => console.log('joined private room from Nostr invite'))`

const quickCalls = `// 1:1 call mode — generated strong password + private room invitation via encrypted Nostr DM
const nw = window.NostrWebRTC
const bob = 'npub1…'                                           // Nostr contact npub or hex pubkey

// Caller: creates a private WebRTC room (poolSize 1), generates a fresh 24-char strong password,
// sends a RoomInvite { purpose:'call', media } inside a NIP-04 encrypted DM and shows the
// outgoing call screen ("Calling Bob…"). The online recipient gets the incoming call screen.
const call = await nw.calls.start(bob, { media: 'video' })     // 'video' | 'audio'
console.log(call.phase, call.direction, call.invite?.purpose)  // 'outgoing', 'outgoing', 'call'

// Recipient page (online): incoming call screen opens automatically.
//   Accept -> joins the hidden private room with invite.password; both screens become connected.
const session = await nw.calls.accept()                        // returns a SessionHandle
//   Decline -> sends an encrypted call-signal { status:'declined' } to the caller.
// await nw.calls.decline()

// App events keep external UIs in sync: 'call' emits the CallSnapshot (or null).
nw.on('call', (snapshot) => console.log('call phase:', snapshot?.phase))
// Hang up / cancel: notifies the peer with an encrypted call-signal and closes the private room.
await nw.calls.hangup()
// Other calls APIs: calls.current(), calls.joinInvite(invite, options?), calls.dismiss().
// Call control signals use encrypted { v:1, type:'call-signal', callId, roomId, status } DMs:
// status is 'declined' | 'busy' | 'cancelled' | 'ended' (hidden from the Messenger thread).`

const filterSamples = `// Everything below is filtered by one hashtag plus standard single-letter tags.

// 1. Offer feed + deletions (feed subscribes to both filters in one REQ per relay)
{ kinds: [30069], "#t": ["nostr-webrtc"] }
{ kinds: [5],    "#t": ["nostr-webrtc"] }

// 2. Host: answers addressed to it
{ kinds: [1069], "#t": ["nostr-webrtc"], "#p": [hostPubkey] }

// 3. Host: renegotiation signals addressed to it
{ kinds: [20069], "#t": ["nostr-webrtc"], "#p": [hostPubkey] }

// 4. Guest: renegotiation signals addressed to it
{ kinds: [20069], "#t": ["nostr-webrtc"], "#p": [guestPubkey] }

// 5. Stores, store images and orders (plus the same kind-5 deletion subscription)
{ kinds: [30070], "#t": ["nostr-webrtc"] }
{ kinds: [30071], "#t": ["nostr-webrtc"] }
{ kinds: [30072], "#t": ["nostr-webrtc"] }
{ kinds: [30070, 30071, 30072], authors: [sellerPubkey] }   // e.g. one-shot image fetch by author + "#d": [imageIds]

// 6. Messenger: incoming DMs, sent DMs and your own kind-3 contact list
{ kinds: [4], "#p": [myPubkey], "#t": ["nostr-webrtc"] }
{ kinds: [4], authors: [myPubkey], "#t": ["nostr-webrtc"] }
{ kinds: [3], authors: [myPubkey], "#t": ["nostr-webrtc"] }

// 7. Seller public room linked to a store (filter client-side by RoomGroup.storeId)
{ kinds: [30069], "#t": ["nostr-webrtc"] }                  // + tags ["t","store-room"], ["store", storeId]`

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

const androidBridgeSample = `// Inside the Nostr Hall Android WebView these globals are injected natively:
window.NostrHallAndroid.getDeviceInfo()        // JSON: platform "android", model, appVersion
window.NostrHallAndroid.startCallListenerService() // ensure the persistent foreground call listener is running
window.NostrHallAndroid.showIncomingCall(callId, callerName, 'audio' | 'video')  // heads-up + full-screen + ring
window.NostrHallAndroid.cancelIncomingCall(callId) // dismiss notification + stop ringtone/vibration
window.NostrHallAndroid.beginDownload(name, mime)
window.NostrHallAndroid.appendDownloadChunk(base64Chunk)   // 48 KiB chunks from triggerBrowserDownload()
window.NostrHallAndroid.finishDownload()       // JSON: { ok, name, uri }
window.NostrHallAndroid.abortDownload()

// The web app detects the bridge automatically for guest file downloads; normal browsers
// keep using an <a download> blob URL. The Kotlin/Java shell also handles camera, microphone,
// geolocation, file chooser and external links for the bundled local web app.`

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
  storeId?: string,        // optional: public seller room linked to this store (tag ["store", storeId] + ["t","store-room"])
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
}

// StorePayload — content of kind 30070 (plaintext JSON or AES-256-GCM envelope)
{
  v: 1, type: 'store',
  storeId: string,                 // "store-" + first 16 hex chars of seller pubkey (also d tag)
  name: string, description: string,
  payment: { method: 'lnurl' | 'btc', value: string },
  defaultCurrency: 'EUR' | 'USD' | 'GBP' | 'CHF',
  location?: { lat: number, lng: number, label?: string },  // arbitrary GPS point (OSM picker)
  products: {
    id: string, name: string, description: string,
    category: string,              // default "Other"; free-form suggestions like Electronics
    price: number,                 // fiat price; always converted + settled in BTC
    currency: 'EUR' | 'USD' | 'GBP' | 'CHF',
    images: { id: string, alt: string }[],
    createdAt: number              // product creation ms; 0 for legacy events (falls back to store.updatedAt)
  }[],
  createdAt: number, updatedAt: number
}

// StoreImagePayload — content of kind 30071 (plaintext JSON or encrypted envelope)
{
  v: 1, type: 'store-image', imageId: string,
  mime: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
  dataUrl: string                  // compressed image data URL, <= 46,000 chars
}

// StoreOrderPayload — content of kind 30072 (buyer-authored, always plaintext)
{
  v: 1, type: 'store-order',
  orderId: string, storeId: string, storePubkey: string, productId: string,
  status: 'locked' | 'paid',
  buyerName: string,
  createdAt: number, updatedAt: number
}

// MarketReportEvent — NIP-56 kind 1984 (regular, plaintext)
{
  kind: 1984,
  tags: [
    ["t", "nostr-webrtc"], ["t", "nostr-hall-report"],
    ["p", "<sellerPubkey>"], ["e", "<storeEventId>"],
    ["a", "30070:<sellerPubkey>:<storeId>"],
    ["report", "spam" | "other"],                  // standard NIP-56 type
    ["category", "spam" | "unavailable" | "seller_inactive" | "other"],
    ["product", "<productId>"]                     // optional: product-level report
  ],
  content: string                                 // optional note, <= 500 chars
}

// NIP-04 DM plaintext (kind 4 content is the encrypted string)
'plain text message' | {
  v: 1, type: 'room-invite',
  roomKey: string,                 // "<hostPubkey>:<roomId>:private"
  roomId: string, hostPubkey: string, hostName: string, title: string,
  password: string,                // generated strong password (24 chars by default)
  createdAt: number,
  purpose?: 'call',                // call-mode invitation -> opens incoming call screen
  media?: 'audio' | 'video'        // call media when purpose === 'call'
} | {
  v: 1, type: 'call-signal',       // encrypted call control signal, hidden from DM thread
  callId: string, roomId: string,
  status: 'declined' | 'busy' | 'cancelled' | 'ended',
  createdAt: number
} | {
  v: 1, type: 'escrow-request',    // buyer -> seller self-escrow request (hidden from thread)
  orderId: string, storeId: string, storePubkey: string, storeName: string,
  productId: string, productName: string,
  buyerPubkey: string, buyerBtcPubkey: string, buyerRefundAddress: string,
  network: 'mainnet' | 'testnet',
  amountFiat: number, currency: 'EUR' | 'USD' | 'GBP' | 'CHF',
  amountSats: number, feeSats: number, createdAt: number
} | {
  v: 1, type: 'live-location',     // real-time location card in the DM thread (both peers can share)
  sessionId: string,               // 6–64 chars [A-Za-z0-9_-]; reused by all updates + stop
  lat: number, lng: number,        // rounded to 6 decimals, WGS84
  accuracy?: number,               // metres
  label?: string,
  active: boolean,                 // false = sharing stopped
  updatedAt: number
}

// EscrowContractPayload — kind 30073 addressable, d = orderId. Buyer and seller each publish
// an event with this exact content under their own pubkey; active when both match.
{
  v: 1, type: 'escrow-contract',
  contractId: string, orderId: string,
  storeId: string, storePubkey: string, storeName: string,
  productId: string, productName: string,
  buyerPubkey: string, sellerPubkey: string,
  buyerBtcPubkey: string, sellerBtcPubkey: string,   // compressed 33-byte Bitcoin keys
  buyerRefundAddress: string, sellerPayoutAddress: string,
  escrowAddress: string, witnessScript: string,      // 2-of-2 P2WSH multisig + script hex
  network: 'mainnet' | 'testnet',
  amountFiat: number, currency: 'EUR' | 'USD' | 'GBP' | 'CHF',
  amountSats: number, feeSats: number, createdAt: number
}

// EscrowActionPayload — kind 1074 regular event, signed by buyer or seller
{
  v: 1, type: 'escrow-action',
  orderId: string, contractId: string, actorPubkey: string,
  action: 'funded' | 'delivered' | 'release-psbt' | 'released'
        | 'refund-psbt' | 'refunded' | 'cancelled' | 'disputed',
  data: {
    txid?: string, vout?: number, valueSats?: number,  // funded deposit UTXO
    psbt?: string, feeSats?: number,                   // release-psbt / refund-psbt (base64 PSBT)
    txHex?: string, psbtEventId?: string,              // released / refunded (raw tx + finalized PSBT id)
    reason?: string                                    // cancelled / disputed
  },
  createdAt: number
}

// Optional offer extension: seller public room under a store
// OfferPayload gets optional storeId + tags ["t","store-room"] and ["store", storeId]
// (only for public offers; private offers never expose storeId in tags)`

const storeEventSample = `// Store — kind 30070, d = storeId (one addressable store per identity)
// Public tags:
[
  ["d", "store-3f2c41ab77e0d3c5"],
  ["t", "nostr-webrtc"],
  ["t", "nostr-store"],                 // protocol marker
  ["t", "nostr-store-public"],          // or "nostr-store-private" for password encryption
  ["subject", "Alice Gadgets"],         // public stores only
  ["client", "nostr-webrtc-vue/1.0.0"]
]
// content: StorePayload JSON (public) or AES-256-GCM envelope (private):
{"v":1,"type":"store","storeId":"store-3f2c41ab77e0d3c5","name":"Alice Gadgets",
 "description":"Small electronics paid in BTC.","defaultCurrency":"EUR",
 "payment":{"method":"lnurl","value":"alice@wallet.example"},
 "location":{"lat":52.52,"lng":13.405,"label":"Berlin HQ"},
 "products":[
   {"id":"prd-1","name":"USB-C hub","description":"Seven ports","category":"Electronics",
    "price":49.9,"currency":"EUR","images":[{"id":"img-1","alt":"front"}],"createdAt":1766000000000},
   {"id":"prd-2","name":"Hoodie","description":"Heavyweight","category":"Clothing & Apparel",
    "price":59,"currency":"USD","images":[],"createdAt":1766000000000}
 ],
 "createdAt":1766000000000,"updatedAt":1766000000000}

// Private store: content is the standard crypto envelope, tags carry no title/subject:
// {"v":1,"alg":"AES-256-GCM","kdf":"PBKDF2-SHA-256","iter":210000,"salt":"…","iv":"…","ct":"…"}
// Delete store: kind 5 [e <latestStoreEventId>, a "30070:<pubkey>:<storeId>", k 30070, t hashtag]`

const storeImageSample = `// Product image — kind 30071, d = imageId (addressable, one image per event)
{
  kind: 30071,
  tags: [
    ["d", "img-1"],
    ["t", "nostr-webrtc"],
    ["t", "nostr-store-image"],
    ["t", "nostr-store-public"],        // "nostr-store-private" when the store is encrypted
    ["client", "nostr-webrtc-vue/1.0.0"]
  ],
  content: '{"v":1,"type":"store-image","imageId":"img-1","mime":"image/webp","dataUrl":"data:image/webp;base64,…"}'
}
// Images are compressed client-side (WebP/JPEG, <= 46,000 data-URL chars) and fetched on demand:
// filter { kinds:[30071], authors:[sellerPubkey], "#d": ["img-1", …] }
// Private store images are encrypted with the same store password envelope as the store.`

const orderEventSample = `// Lock a product — kind 30072, d = orderId (buyer-authored addressable event)
{
  kind: 30072,
  tags: [
    ["d", "ord-7b1e93c4a2"],
    ["t", "nostr-webrtc"],
    ["t", "nostr-store-order"],
    ["p", "<sellerPubkey>"],                              // notifies the seller's store
    ["a", "30070:<sellerPubkey>:store-3f2c41ab77e0d3c5"], // target store address
    ["client", "nostr-webrtc-vue/1.0.0"]
  ],
  content: JSON.stringify({
    v: 1, type: 'store-order', orderId: 'ord-7b1e93c4a2',
    storeId: 'store-3f2c41ab77e0d3c5', storePubkey: '<sellerPubkey>',
    productId: 'prd-1', status: 'locked', buyerName: 'Bob',
    createdAt: 1766000100000, updatedAt: 1766000100000,
  })
}
// Mark as paid: republish the SAME orderId with status "paid" and newer created_at.
// Cancel lock / remove from cart: kind 5 [e <latestOrderEventId>, a "30072:<buyerPubkey>:<orderId>", k 30072, t hashtag]
// Only the buyer can update or delete the order. The app never moves funds: BTC payment is done wallet-to-wallet.`

const contactSample = `// Contact list — NIP-02 kind 3 (replaceable per author), also cached locally
{
  kind: 3,
  tags: [
    ["t", "nostr-webrtc"],
    ["p", "<bobPubkey>", "", "Bob Buyer"],   // 4th element = optional petname
    ["p", "<carolPubkey>"],                  // no petname
    ["client", "nostr-webrtc-vue/1.0.0"]
  ],
  content: ""
}
// Local persistence: nw.v1.contacts.<pubkey> ({ contacts, updatedAt }).
// On load the newest relay kind-3 event wins if it is not older than the local copy.`

const dmSample = `// Direct message — NIP-04 kind 4 (encrypted content, stored by relays)
{
  kind: 4,
  tags: [
    ["p", "<recipientPubkey>"],     // recipient; sender is event.pubkey
    ["t", "nostr-webrtc"],          // app hashtag namespace
    ["t", "nostr-dm"],              // protocol marker
    ["client", "nostr-webrtc-vue/1.0.0"]
  ],
  content: "<NIP-04 AES-256-CBC ciphertext base64>?iv=<base64 16-byte IV>"
}
// Subscriptions: incoming { kinds:[4], "#p":[me], "#t":[hashtag] } + outgoing { kinds:[4], authors:[me], "#t":[hashtag] }
// Decrypted plaintext is either plain text or a RoomInvite JSON object (see Room invites section).
// NIP-04 shared secret = ECDH(secp256k1) between sender and recipient keys; see NIP-04 for its security properties.`

const inviteSample = `// RoomInvite — JSON plaintext placed inside an encrypted NIP-04 DM (never plaintext on relay)
{
  v: 1,
  type: "room-invite",
  roomKey: "<hostPubkey>:<roomId>:private",   // RoomGroup.key for the private room
  roomId: "<16 hex room id>",
  hostPubkey: "<hostPubkey>",
  hostName: "Alice",
  title: "Order handoff",
  password: "<24-char crypto-random strong password>",
  createdAt: 1766000200000
}

// Seller public room — public kind 30069 offer linked to a store (under the seller/store name)
{
  kind: 30069,
  tags: [
    ["d", "a1b2c3d4e5f60708-s1"],
    ["t", "nostr-webrtc"],
    ["t", "webrtc-offer"],
    ["t", "webrtc-public"],
    ["t", "store-room"],                        // marks a store-linked public room
    ["store", "store-3f2c41ab77e0d3c5"],        // StorePayload.storeId
    ["t", "mode-duplex"],
    ["subject", "Alice Gadgets · Public room"],
    ["expiration", "1766000150"]
  ],
  content: '{"v":1,"type":"offer",…,"hostName":"Alice Gadgets","storeId":"store-3f2c41ab77e0d3c5",…}'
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
{ v:1, type:"chat-location", id:"l2", from:"Bob", sessionId:"loc-abc12345",
  lat:52.52, lng:13.405, accuracy:12, label:"Berlin", active:true, updatedAt:1766000012345 }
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
  { key: 'stores', label: 'stores.list()' },
  { key: 'messenger', label: 'messenger' },
  { key: 'cart', label: 'stores.cart()' },
  { key: 'fx', label: 'fx.get()' },
  { key: 'calls', label: 'calls.current()' },
  { key: 'escrow', label: 'escrow.records()' },
  { key: 'catalog', label: 'stores.products()' },
  { key: 'location', label: 'location.sharing()' },
  { key: 'reports', label: 'reports.list()' },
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
      case 'stores':
        result = nw.stores.list().map((store) => ({
          address: store.address,
          storeId: store.storeId,
          pubkey: store.pubkey,
          npub: store.npub,
          isMine: store.isMine,
          isPrivate: store.isPrivate,
          unlocked: store.unlocked,
          name: store.name,
          description: store.description,
          productCount: store.productCount,
          updatedAt: store.updatedAt,
          event: `kind ${store.event.kind} · ${store.eventId.slice(0, 10)}…`,
        }))
        break
      case 'messenger':
        result = {
          contacts: nw.messenger.contacts(),
          conversations: nw.messenger.conversations().map((c) => ({
            name: c.name,
            peerPubkey: c.peerPubkey,
            peerNpub: c.peerNpub,
            unread: c.unread,
            lastMessage: c.lastMessage.text,
            lastStatus: c.lastMessage.status,
            lastTs: c.lastTs,
          })),
        }
        break
      case 'cart':
        result = nw.stores.cart().map((item) => ({
          orderId: item.order.orderId,
          product: item.productName,
          store: item.storeName,
          status: item.order.status,
          price: item.price,
          currency: item.currency,
          payment: item.payment,
          approxBtc:
            item.price !== null && item.currency
              ? nw.fx.convert(item.price, item.currency).btcLabel
              : null,
        }))
        break
      case 'fx':
        result = nw.fx.get()
        break
      case 'calls':
        result =
          nw.calls.current() ??
          'No active call. Call calls.start(npub, { media: "video" }) to send a protected call invitation.'
        break
      case 'catalog':
        result = {
          categories: nw.stores.categories(),
          products: nw.stores.products().slice(0, 20),
        }
        break
      case 'location':
        result = { sharing: nw.location.sharing() }
        break
      case 'reports':
        result = {
          config: nw.reports.config(),
          hiddenStores: nw.reports.hiddenStores().map((s) => ({ address: s.address, name: s.name })),
          reports: nw.reports.list(),
        }
        break
      case 'escrow':
        result = nw.escrow.records().map((r) => ({
          orderId: r.orderId,
          status: r.status,
          matched: r.matched,
          contract: r.contract
            ? {
                escrowAddress: r.contract.escrowAddress,
                network: r.contract.network,
                amountSats: r.contract.amountSats,
                feeSats: r.contract.feeSats,
                currency: r.contract.currency,
              }
            : null,
          actions: r.actions.map((a) => a.action),
        }))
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
      <h1>Nostr Hall protocol <span class="grad-text">v1</span></h1>
      <p>
        Nostr Hall is a small, standard-event protocol that uses ordinary Nostr relays as a serverless signaling layer
        for P2P WebRTC, plus a Nostr marketplace (stores with categories and OpenStreetMap locations, a cross-store
        product catalog, product images, orders/cart, self-custodial Bitcoin escrow, NIP-56 community reports), an
        encrypted messenger with live location sharing, private room invitations and a 1:1 call mode. Everything the UI
        does is available through
        <code class="inline-code">window.NostrHall</code> (alias of the backwards-compatible
        <code class="inline-code">window.NostrWebRTC</code>).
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
              <strong>Private means encrypted content and invite-only.</strong>
              A password derives an AES-256-GCM key (PBKDF2-SHA-256). P2P offers, answers and signals become ciphertext
              envelopes; private offers leak no title, mode, capability or guest name. Private rooms are never listed
              in WebRTC rooms: <code class="inline-code">offers.list()</code>/<code class="inline-code">offers.rooms()</code>
              and the P2P feed return public rooms only; invited buyers resolve the hidden private room through their
              invitation's room key and generated strong password (or <code class="inline-code">acceptInvite()</code>).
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
            <div class="principle">
              <strong>The marketplace lives on the same relays.</strong>
              Stores (kind 30070, optionally password-encrypted), compressed product images (kind 30071) and buyer
              orders/locks (kind 30072) are ordinary Nostr events filtered by the same hashtag. Prices are set in
              EUR/USD/GBP/CHF and converted for display; settlement is always BTC directly between buyer and seller —
              locking reserves a product in the Cart, it never moves funds.
            </div>
            <div class="principle">
              <strong>Messenger and invites use standard NIPs.</strong>
              Kind-4 NIP-04 direct messages and kind-3 contact lists power the Messenger tab; private WebRTC room
              invitations with generated strong passwords travel as structured JSON inside those encrypted DMs. Sellers
              can also publish a public room under their store name (store-linked kind-30069 offers).
            </div>
            <div class="principle">
              <strong>Call mode is a protected room invitation that rings.</strong>
              Calling a contact generates a fresh 24-character strong password, creates a single-slot private WebRTC
              room, sends a <code class="inline-code">RoomInvite</code> with <code class="inline-code">purpose:"call"</code>
              over NIP-04 and opens the caller's call screen. If the contact is online, a fresh call invitation
              automatically opens their incoming call screen; accepting joins the hidden password-protected room. Call
              control signals (declined / busy / cancelled / ended) are encrypted DMs too.
            </div>
            <div class="principle">
              <strong>Community reports hide spam, unavailable items and stale sellers.</strong>
              Buyers can publish signed NIP-56 <code class="inline-code">kind 1984</code> reports targeting a store or
              one product (<code class="inline-code">category</code>: <code class="inline-code">spam</code>,
              <code class="inline-code">unavailable</code>, <code class="inline-code">seller_inactive</code>,
              <code class="inline-code">other</code>). A reporter's own report hides the item for them immediately; two
              independent reporters hide it for everyone; a stale store with a
              <code class="inline-code">seller_inactive</code> report hides after one report. Hidden listings disappear
              from stores, catalog, detail pages and APIs.
            </div>
            <div class="principle">
              <strong>One catalog across every store.</strong>
              Store payloads carry optional GPS coordinates (set on an OpenStreetMap picker or geolocation) and every
              product carries a category and creation timestamp. The <strong>Products</strong> tab aggregates all
              public and unlocked stores into one searchable catalog with category chips, newest-first ordering and
              distance sorting from the reader's selected position.
            </div>
            <div class="principle">
              <strong>Live location in encrypted chat.</strong>
              Both Messenger peers can stream their current geolocation to each other as structured
              <code class="inline-code">live-location</code> JSON inside NIP-04 DMs. The chat renders one updating
              OpenStreetMap card per share; stopping sends an <code class="inline-code">active:false</code> update.
            </div>
          </div>
        </section>

        <!-- ============================ QUICK START ============================ -->
        <section id="quickstart" class="doc-section">
          <h2><Play :size="20" /> Quick start</h2>
          <p>
            Open the app, then call <code class="inline-code">window.NostrHall</code> or
            <code class="inline-code">window.NostrWebRTC</code> from the devtools console — or
            from this page's <a href="#console" class="text-link">live console</a>. The UI and the API share the same
            state, so an API-created room appears in the normal workspace.
          </p>
          <CodeBlock :code="quickHost" language="js" title="Host — create a room and publish offers" />
          <CodeBlock :code="quickGuest" language="js" title="Guest — list open offers, join and share" />
          <CodeBlock :code="quickPrivate" language="js" title="Private room — password-encrypted offers & answers" />
          <CodeBlock :code="quickFiles" language="js" title="Files — localStorage folder explorer, shared list & on-request downloads" />
          <CodeBlock :code="quickStore" language="js" title="Stores, images, BTC pricing, cart & seller public rooms" />
          <CodeBlock :code="quickCatalog" language="js" title="Product catalog — all stores, categories, recent & distance sorting" />
          <CodeBlock :code="quickReports" language="js" title="Community reports — hide spam, unavailable & stale listings (NIP-56 kind 1984)" />
          <CodeBlock :code="quickMessenger" language="js" title="Messenger — contacts, NIP-04 DMs & private room invitations" />
          <CodeBlock :code="quickLocation" language="js" title="Live location — real-time encrypted sharing in chat (both peers)" />
          <CodeBlock :code="quickCalls" language="js" title="Call mode — call a Nostr contact & incoming call screen" />
          <CodeBlock :code="quickEscrow" language="js" title="Self escrow — 2-of-2 multisig payment workflow for a store order" />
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
            The entire API surface lives on <code class="inline-code">window.NostrHall</code>, with
            <code class="inline-code">window.NostrWebRTC</code> kept as an alias for compatibility. All methods are safe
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
                <tr><td><code>kinds</code></td><td><code>{ OFFER: 30069, ANSWER: 1069, SIGNAL: 20069, DELETE: 5, STORE: 30070, STORE_IMAGE: 30071, STORE_ORDER: 30072, CONTACTS: 3, DM: 4, ESCROW_CONTRACT: 30073, ESCROW_ACTION: 1074 }</code>.</td></tr>
                <tr><td><code>identity.getPublicKey()</code></td><td>Hex public key of the local identity.</td></tr>
                <tr><td><code>identity.getNpub()</code></td><td>Bech32 <code>npub1…</code> of the local identity.</td></tr>
                <tr><td><code>identity.exportNsec()</code></td><td>Returns the local secret key as <code>nsec1…</code>.</td></tr>
                <tr><td><code>identity.importKey(key)</code></td><td>Imports an <code>nsec1…</code> or 64-char hex key, persists it in localStorage and returns the new npub. Throws while hosting a room or attending a session.</td></tr>
                <tr><td><code>config.get()</code></td><td>Returns <code>{ relays, hashtag, iceServers }</code>.</td></tr>
                <tr><td><code>config.set(patch)</code></td><td>Updates any of <code>relays</code> (string[]), <code>hashtag</code> (string), <code>iceServers</code> (RTCIceServer[]), persists and returns the new config. The feed re-subscribes automatically. Changing <code>relays</code> or <code>hashtag</code> throws while hosting/attending.</td></tr>
                <tr><td><code>offers.list()</code></td><td>Current open <strong>public</strong> single-use offer slots as plain summaries: <code>offerId, roomId, address, eventId, pubkey, npub, isMine, isPrivate, title, hostName, mode, caps, storeId, createdAt, expiresAt, event</code>. Private/invite-only rooms are never returned here.</td></tr>
                <tr><td><code>offers.rooms()</code></td><td>Public WebRTC rooms grouped from their open slots: <code>{ key, roomId, pubkey, npub, isMine, isPrivate, title, hostName, mode, caps, storeId, openSlots, createdAt, expiresAt, offerIds, offers }</code>. Only public rooms are listed — private rooms are hidden and joinable only via invitation/key. <code>storeId</code> is set for public seller rooms linked to a store. Use <code>key</code> with <code>joinRoom()</code>.</td></tr>
                <tr><td><code>offers.subscribe(cb)</code></td><td>Calls <code>cb(offers)</code> on every feed change. Returns an unsubscribe function.</td></tr>
                <tr><td><code>offers.refresh()</code></td><td>Clears the local feed cache and re-subscribes to relays.</td></tr>
                <tr><td><code>room.create(options)</code></td><td>Creates and starts hosting a room; resolves with a <code>RoomHandle</code> after the first offers are published. Options: <code>{ title, mode, caps: { audio, video, data? }, isPrivate, password?, poolSize?, hostName, storeId? }</code>. <code>caps.data</code> enables chat + file sharing and defaults to <code>true</code>; at least one capability is required.</td></tr>
                <tr><td><code>room.current()</code></td><td><code>RoomHandle</code> for the active hosted room or <code>null</code>.</td></tr>
                <tr><td><code>joinRoom(roomKey, options)</code></td><td>Joins a grouped public room from <code>offers.rooms()</code>, or an invite-only private room by its private key <code>&lt;hostPubkey&gt;:&lt;roomId&gt;:private</code> when you know its password (e.g. from a <code>RoomInvite</code> — <code>messenger.acceptInvite()</code> does this automatically). Picks a random open slot, and if another guest takes it first (host sends <code>answer-rejected</code>) automatically waits for the replacement offer and retries another slot. Same options as <code>join()</code>.</td></tr>
                <tr><td><code>join(offerIdOrEventId, options)</code></td><td>Joins one specific public single-use slot (offerId or offer event id from <code>offers.list()</code>). Decrypts the offer and resolves with a <code>SessionHandle</code>; signaling continues asynchronously. Options: <code>{ name, password?, tracks: { mic, cam, screen } }</code>. Rejects with <code>WrongPasswordError</code> on a bad password. Invite-only private rooms are joined via <code>joinRoom(privateKey, options)</code> or <code>messenger.acceptInvite()</code>.</td></tr>
                <tr><td><code>session.current()</code></td><td><code>SessionHandle</code> for the active guest session or <code>null</code>.</td></tr>
                <tr><td><code>on(event, cb)</code></td><td>App events: <code>'room'</code> (roomId | null), <code>'session'</code> (offerId | null), <code>'identity'</code> (pubkey), <code>'log'</code> (log entry), <code>'call'</code> (<code>CallSnapshot | null</code>). Returns an unsubscribe function.</td></tr>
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
                <tr><td><code>sendLocation(location)</code></td><td>Sends a <code>chat-location</code> data-channel frame (<code>{ sessionId, lat, lng, accuracy?, label?, active, updatedAt }</code>) to every connected guest; updates one map card per host session. Returns <code>true</code> if sent/queued.</td></tr>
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
                <tr><td><code>sendLocation(location)</code></td><td>Sends a <code>chat-location</code> frame to the host (forwarded to other guests in duplex/relay rooms); updates one map card per guest session. Disabled in broadcast rooms and when <code>caps.data</code> is false.</td></tr>
                <tr><td><code>requestFile(fileId)</code></td><td>Asks the host for one file from <code>sharedNodes</code>. Nothing is transferred before this call. The browser saves the file when the stream completes; returns <code>true</code> if the request was sent.</td></tr>
                <tr><td><code>cancelDownload()</code></td><td>Aborts the download in flight and tells the host to stop streaming.</td></tr>
                <tr><td><code>leave()</code></td><td>Closes the connection, stops local media and deletes the answer post if it still exists.</td></tr>
                <tr><td><code>on(event, cb)</code></td><td>Session events: <code>'connected'</code>, <code>'chat'</code> (<code>ChatMessage</code>), <code>'tracks'</code> (<code>MediaTile[]</code>), <code>'files'</code> (<code>FsNode[]</code>, updated shared tree), <code>'transfer'</code> (<code>IncomingFileState | null</code>), <code>'failed'</code> (reason), <code>'closed'</code>.</td></tr>
              </tbody>
            </table>
          </div>

          <h3>Marketplace, pricing, cart &amp; messenger API</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Member</th><th>Description</th></tr>
              </thead>
              <tbody>
                <tr><td><code>fx.get()</code></td><td>Current BTC reference rates <code>{ rates: { EUR, USD, GBP, CHF }, source: 'live' | 'fallback', updatedAt, loading, currencies }</code> — units of fiat per 1 BTC.</td></tr>
                <tr><td><code>fx.refresh()</code></td><td>Re-fetches live rates (CoinGecko) and resolves when done; falls back silently when offline.</td></tr>
                <tr><td><code>fx.convert(amount, currency)</code></td><td>Converts a fiat amount to <code>{ amount, currency, btc, sats, fiatLabel, btcLabel, satsLabel }</code>.</td></tr>
                <tr><td><code>stores.list()</code> / <code>stores.get(address)</code></td><td>Stores from the live kind-30070 feed as summaries <code>{ address, storeId, pubkey, npub, isMine, isPrivate, name, description, location, productCount, unlocked, payload, eventId, createdAt, updatedAt, hiddenByReports, event }</code>. <code>payload</code> is null until a private store is unlocked. Reported-hidden products are excluded from <code>stores.products()</code>/<code>stores.categories()</code>.</td></tr>
                <tr><td><code>stores.products(options?)</code></td><td>Cross-store product catalog from public + unlocked stores. Options: <code>{ query?, category?, sort?: 'recent' | 'distance', lat?, lng?, near?: { lat, lng } }</code>. Returns summaries <code>{ key, productId, name, description, category, price, currency, createdAt, images, storeAddress, storeId, storePubkey, storeNpub, storeName, isMine, isPrivate, storeLocation, distanceKm, addedAt, image }</code>; distance-sorted entries with no store location go last.</td></tr>
                <tr><td><code>stores.categories(query?)</code></td><td>Category counts across all searchable products, optionally filtered by a search query: <code>[{ category, count }]</code>.</td></tr>
                <tr><td><code>stores.refresh()</code></td><td>Re-subscribes the store/order/deletion feed.</td></tr>
                <tr><td><code>stores.payload(address)</code></td><td>Decrypted <code>StorePayload</code> (public or unlocked private) or <code>null</code>.</td></tr>
                <tr><td><code>stores.unlock(address, password)</code></td><td>Decrypts a private store + caches the password for its images; rejects with <code>WrongPasswordError</code> on bad password.</td></tr>
                <tr><td><code>stores.save(input)</code></td><td>Publishes/replaces your store and referenced images: <code>{ payload, images, isPrivate, password, publishedImageIds? }</code> → <code>{ eventId, address, store }</code>. Removes images no longer referenced via kind 5.</td></tr>
                <tr><td><code>stores.remove(address)</code></td><td>Deletes your store, its images and local draft via NIP-09 kind 5.</td></tr>
                <tr><td><code>stores.orders()</code></td><td>All order/lock events from the feed: <code>{ address, orderId, storeId, storePubkey, productId, status, buyerName, buyerPubkey, buyerNpub, isMine, eventId, createdAt, updatedAt, event }</code>.</td></tr>
                <tr><td><code>stores.cart()</code></td><td>Your own orders enriched for the Cart tab: <code>{ order, storeName, storeNpub, productId, productName, productDescription, price, currency, payment, image, payloadUnlocked }</code>.</td></tr>
                <tr><td><code>stores.lock(address, productId, buyerName)</code></td><td>Locks a product for this identity by publishing a kind-30072 order (status <code>"locked"</code>); returns the order summary. Throws when already locked.</td></tr>
                <tr><td><code>stores.setOrderStatus(orderId, status)</code></td><td>Buyer-only: republishes own order with <code>"paid"</code> or <code>"locked"</code>.</td></tr>
                <tr><td><code>stores.removeOrder(orderId)</code></td><td>Buyer-only: deletes own order (cancel lock or remove from cart).</td></tr>
                <tr><td><code>stores.publicRoom(address)</code></td><td>Live public <code>RoomGroup</code> linked to the store (hosted under the store name), or <code>null</code>.</td></tr>
                <tr><td><code>stores.publishPublicRoom(address, options?)</code></td><td>Seller-only: creates a public HostRoom with <code>storeId</code> and hostName = store name; returns a <code>RoomHandle</code>.</td></tr>
                <tr><td><code>stores.joinPublicRoom(address, options)</code></td><td>Joins the seller's live public room (regular <code>JoinOptions</code>); returns a <code>SessionHandle</code>.</td></tr>
                <tr><td><code>reports.list(filter?)</code></td><td>Kind-1984 reports from relays, oldest first: <code>{ id, reporterPubkey, reporterNpub, category, categoryLabel, note, storeAddress, storeId, storePubkey, storeEventId, productId, ts }</code>. Optional filter <code>{ storeAddress?, productId? }</code> (<code>productId: null</code> selects store-level reports).</td></tr>
                <tr><td><code>reports.categories()</code> / <code>reports.config()</code></td><td>Allowed report categories with labels, and active moderation config <code>{ reportThreshold, staleDays }</code>.</td></tr>
                <tr><td><code>reports.submit(storeAddress, { category, productId?, note? })</code></td><td>Publishes a signed NIP-56 report for the store or one of its products; rejects reporting your own store or flipping an unknown product. Returns the report summary.</td></tr>
                <tr><td><code>reports.isStoreHidden(address)</code> / <code>reports.isProductHidden(address, productId)</code></td><td>True when the active hide rules apply for the current identity (own report, unique reporter threshold, or stale + seller_inactive).</td></tr>
                <tr><td><code>reports.hiddenStores()</code> / <code>reports.reportCount(storeAddress, productId?)</code></td><td>Store summaries currently hidden by reports, and the number of unique reporters for a store/product.</td></tr>
                <tr><td><code>messenger.contacts()</code></td><td>Contact records <code>{ pubkey, npub, name }</code> (localStorage + kind-3 sync).</td></tr>
                <tr><td><code>messenger.addContact(pubkeyOrNpub, name?)</code> / <code>removeContact(pubkeyOrNpub)</code></td><td>Updates contacts locally and publishes a kind-3 contact list.</td></tr>
                <tr><td><code>messenger.conversations()</code></td><td>Threads sorted by latest message: <code>{ peerPubkey, peerNpub, name, lastMessage, lastTs, unread }</code>.</td></tr>
                <tr><td><code>messenger.messages(peerPubkeyOrNpub)</code></td><td>Decrypted thread messages with one peer, oldest first: <code>{ id, peerPubkey, peerNpub, fromMe, kind: 'text' | 'invite' | 'location', text, invite?, location?, ts, status: 'sending' | 'sent' | 'failed' }</code>. Call invites appear as <code>invite</code> messages with <code>invite.purpose === 'call'</code>; call control signals are kept separately and not shown in the thread. Live-location cards collapse all updates for a <code>sessionId</code> per author into the latest <code>location</code> summary.</td></tr>
                <tr><td><code>messenger.sendMessage(peer, text)</code></td><td>Encrypts with NIP-04, publishes kind 4 and returns the message summary. The peer receives it in the Messenger tab.</td></tr>
                <tr><td><code>messenger.sendInvite(peer, invite)</code></td><td>Sends a prepared <code>RoomInvite</code> JSON inside an encrypted DM.</td></tr>
                <tr><td><code>messenger.inviteToRoom(peer, options?)</code></td><td>Creates a private room with a generated strong password (or reuses the active private room) and sends the invite via DM → <code>{ invite, reusedRoom }</code>. Options: <code>{ title, mode, caps, poolSize, hostName, password? }</code>.</td></tr>
                <tr><td><code>messenger.acceptInvite(invite, options?)</code></td><td>Waits briefly for the room's offers, then joins the private room with <code>invite.password</code>; returns a <code>SessionHandle</code>.</td></tr>
                <tr><td><code>messenger.generatePassword(length?)</code></td><td>Cryptographically secure password (24 chars by default) used for invitations.</td></tr>
                <tr><td><code>messenger.sendLocation(peer, input)</code></td><td>Sends one encrypted NIP-04 <code>live-location</code> update and returns the message card: <code>{ lat, lng, sessionId?, accuracy?, label?, active?, updatedAt? }</code>. Omit <code>sessionId</code> for a one-off point.</td></tr>
                <tr><td><code>messenger.stopLocation(peer, sessionId?)</code></td><td>Sends an encrypted <code>active:false</code> update for the latest outgoing location share (or the given session id).</td></tr>
                <tr><td><code>location.start(peer, options?)</code> / <code>location.stop(peer)</code></td><td>Starts/stops browser <code>geolocation.watchPosition</code> live sharing in a Messenger chat. Options: <code>{ label?, sessionId? }</code>. <code>location.sharing()</code> lists active outgoing sessions.</td></tr>
              </tbody>
            </table>
          </div>

          <h3>Call mode API</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Member</th><th>Description</th></tr>
              </thead>
              <tbody>
                <tr><td><code>calls.current()</code></td><td>Current call snapshot or <code>null</code>: <code>{ id, roomId, roomKey, peerPubkey, peerNpub, peerName, direction: 'outgoing' | 'incoming', phase: 'incoming' | 'outgoing' | 'connecting' | 'connected' | 'ended', media: 'audio' | 'video', title, hostName, createdAt, connectedAt, error, invite }</code>.</td></tr>
                <tr><td><code>calls.start(peerPubkeyOrNpub, options?)</code></td><td>Starts a 1:1 call to a Nostr contact: generates a 24-char strong password, creates a single-slot private room, sends a <code>RoomInvite { purpose: 'call', media }</code> via encrypted NIP-04 DM, opens the outgoing call screen and returns the <code>CallSnapshot</code>. Options: <code>{ media?: 'video' | 'audio', title?, hostName? }</code> (video default). Requires no active call/room/session.</td></tr>
                <tr><td><code>calls.accept(options?)</code></td><td>Accepts the current incoming call: joins the hidden private room with <code>invite.password</code>, enables mic (+ camera for video), returns a <code>SessionHandle</code>. Options: <code>{ name?, tracks?: { mic, cam, screen } }</code>.</td></tr>
                <tr><td><code>calls.joinInvite(invite, options?)</code></td><td>Joins a call directly from a <code>RoomInvite</code> with <code>purpose: 'call'</code> (e.g. from a thread card); returns a <code>SessionHandle</code>.</td></tr>
                <tr><td><code>calls.decline()</code></td><td>Declines the ringing incoming call, closes the call screen and sends an encrypted <code>call-signal { status: 'declined' }</code> to the caller.</td></tr>
                <tr><td><code>calls.hangup()</code></td><td>Cancels an outgoing ring (<code>cancelled</code>) or hangs up a connecting/connected call (<code>ended</code>). Closes the hosted private room or leaves the guest session and notifies the peer via encrypted <code>call-signal</code>.</td></tr>
                <tr><td><code>calls.dismiss()</code></td><td>Closes the ended-call screen (ended screens also auto-clear after 4s).</td></tr>
              </tbody>
            </table>
          </div>

          <h3>Self-escrow payment API</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Member</th><th>Description</th></tr>
              </thead>
              <tbody>
                <tr><td><code>escrow.records()</code> / <code>escrow.get(orderId)</code></td><td>Escrow records from relays: <code>{ orderId, contract, sellerSigned, buyerSigned, matched, status, state, actions, updatedAt }</code>. <code>state</code> exposes the derived phase (<code>proposed</code>, <code>accepted</code>, <code>funded</code>, <code>delivered</code>, <code>releasing</code>, <code>released</code>, <code>refund_pending</code>, <code>refunded</code>, <code>cancelled</code>, <code>disputed</code>), funding/delivery/PSBT/release/refund action records and terminal flags.</td></tr>
                <tr><td><code>escrow.requests()</code></td><td>Encrypted escrow-request DM records: <code>{ id, peerPubkey, peerNpub, fromMe, request, ts }</code> with the buyer's Bitcoin escrow public key, refund address, order/product snapshot, amount in fiat/sats, fee and network.</td></tr>
                <tr><td><code>escrow.wallet(network?)</code></td><td>This identity's deterministic self-custodial Bitcoin wallet <code>{ address, publicKey }</code> derived from the Nostr secret key (default refund/payout address; network <code>'mainnet'</code> or <code>'testnet'</code>).</td></tr>
                <tr><td><code>escrow.request(orderId, options?)</code></td><td>Buyer starts self escrow for a locked order by sending an encrypted NIP-04 <code>escrow-request</code> DM. Options: <code>{ refundAddress?, feeSats?, network? }</code>. Resolves with the request record.</td></tr>
                <tr><td><code>escrow.accept(orderId, options?)</code></td><td>Seller accepts the buyer's incoming request by publishing its kind-30073 EscrowContract event (complete 2-of-2 P2WSH terms). Options: <code>{ payoutAddress? }</code>; defaults to the store BTC address or this identity's derived wallet.</td></tr>
                <tr><td><code>escrow.sign(orderId)</code></td><td>Buyer co-signs the seller-proposed contract by publishing the identical kind-30073 content under the buyer pubkey. Contract becomes active (<code>matched: true</code>) only when both signed events exist and terms match.</td></tr>
                <tr><td><code>escrow.confirmFunding(orderId)</code></td><td>Buyer queries the configured Esplora API for UTXOs at the escrow address, selects a deposit covering <code>amountSats</code>, and publishes the <code>funded</code> action with the deposit txid/vout/value. Rejects when no deposit is visible.</td></tr>
                <tr><td><code>escrow.markDelivered(orderId)</code></td><td>Seller marks a funded escrow order delivered (publishes <code>delivered</code> action).</td></tr>
                <tr><td><code>escrow.createRelease(orderId)</code></td><td>Buyer confirms delivery and publishes a buyer-signed <code>release-psbt</code> action paying the seller's payout address (escrow amount minus <code>feeSats</code>). Requires delivered state.</td></tr>
                <tr><td><code>escrow.finalizeRelease(orderId)</code></td><td>Seller validates the buyer PSBT (single expected input/2-of-2 witness script, single output to seller payout address, exact agreed fee), co-signs with the seller's derived key, finalizes, broadcasts the raw tx via the chain API, and publishes the <code>released</code> action with <code>txid</code>/<code>txHex</code>.</td></tr>
                <tr><td><code>escrow.requestRefund(orderId)</code></td><td>Either party starts a refund PSBT paying the buyer's refund address with the same contract fee, signs it partially and publishes <code>refund-psbt</code>.</td></tr>
                <tr><td><code>escrow.finalizeRefund(orderId)</code></td><td>The counterparty (not the initiator) validates the refund PSBT, co-signs, finalizes, broadcasts it via the chain API and publishes <code>refunded</code>.</td></tr>
                <tr><td><code>escrow.cancel(orderId, reason?)</code> / <code>escrow.dispute(orderId, reason?)</code></td><td>Cancel a co-signed but unfunded escrow (either party), or flag a funded escrow as disputed (self escrow has no arbitrator; release/refund still require both signatures).</td></tr>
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
            Twelve event kinds are used. Kinds are chosen in ranges defined by NIP-01 / NIP-16 so relay behavior is
            standard: addressable offers, stores, product images, orders and escrow contracts live in the 30000 range;
            regular answers, escrow actions, NIP-56 reports and encrypted direct messages in the 1000s / kind 4;
            ephemeral signals in the 20000 range; contacts use NIP-02 kind 3; and deletions use the universal kind 5.
            Escrow actions use regular kind <code class="inline-code">1074</code> (not 30074) so multiple immutable
            actions per author are stored rather than replaced. Reports use standard NIP-56 kind
            <code class="inline-code">1984</code>.
          </p>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Kind</th><th>Name</th><th>Relay behavior</th><th>Author</th><th>Lifecycle</th></tr>
              </thead>
              <tbody>
                <tr>
                  <td><code>30069</code></td>
                  <td><strong>P2P offer</strong></td>
                  <td>Parameterized replaceable (addressable): one event per <code>(pubkey, d)</code>; newer <code>created_at</code> replaces older.</td>
                  <td>Host</td>
                  <td>Renewed every 45s, deleted by host when consumed or room closed, expires after 150s without renewal (NIP-40). Public offers populate WebRTC rooms; private offers are encrypted and hidden from the rooms feed/API (invite-only).</td>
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
                <tr>
                  <td><code>30070</code></td>
                  <td><strong>Store</strong></td>
                  <td>Parameterized replaceable (addressable), <code>d = storeId</code> (one per seller identity).</td>
                  <td>Seller</td>
                  <td>Replaced on every save. Content is plaintext JSON for public stores or an AES-256-GCM envelope (store password) for private stores. Deleted with kind 5 by its author.</td>
                </tr>
                <tr>
                  <td><code>30071</code></td>
                  <td><strong>Store image</strong></td>
                  <td>Parameterized replaceable (addressable), <code>d = imageId</code>.</td>
                  <td>Seller</td>
                  <td>One compressed image data URL per event; fetched on demand by author + <code>#d</code>. Encrypted with the store password when the store is private. Removed when unreferenced or store deleted.</td>
                </tr>
                <tr>
                  <td><code>30072</code></td>
                  <td><strong>Order / lock</strong></td>
                  <td>Parameterized replaceable (addressable), <code>d = orderId</code>.</td>
                  <td>Buyer</td>
                  <td>Plaintext JSON written by the buyer. Existence with status <code>locked</code>/<code>paid</code> reserves a product; status updates replace the event; buyer deletes it to cancel/clear. Nobody else can modify or delete it.</td>
                </tr>
                <tr>
                  <td><code>30073</code></td>
                  <td><strong>Escrow contract</strong></td>
                  <td>Parameterized replaceable (addressable), <code>d = orderId</code>; buyer and seller each publish an event under their own pubkey with identical content.</td>
                  <td>Buyer &amp; seller</td>
                  <td>Complete 2-of-2 P2WSH multisig terms: both Bitcoin escrow keys, escrow address/witness script, refund/payout addresses, fiat + sats amount, fee and network. A contract is active only when both signed events exist and normalized terms match exactly; re-publishing replaces that author's proposal.</td>
                </tr>
                <tr>
                  <td><code>1074</code></td>
                  <td><strong>Escrow action</strong></td>
                  <td>Regular, stored (immutable).</td>
                  <td>Buyer or seller</td>
                  <td>Signed JSON state transition: <code>funded</code>, <code>delivered</code>, <code>release-psbt</code>, <code>released</code>, <code>refund-psbt</code>, <code>refunded</code>, <code>cancelled</code>, <code>disputed</code>. Clients fold validated actions over the co-signed contract with strict actor/state rules; invalid actions are ignored.</td>
                </tr>
                <tr>
                  <td><code>1984</code></td>
                  <td><strong>Report</strong></td>
                  <td>Regular, stored (NIP-56).</td>
                  <td>Any other identity (never the store owner)</td>
                  <td>Marketplace moderation report. Tags <code>t hashtag</code> + <code>t nostr-hall-report</code>, <code>p</code> seller, <code>e</code> store event id, <code>a 30070:…</code>, NIP-56 <code>report spam|other</code>, <code>category spam|unavailable|seller_inactive|other</code> and optional <code>product &lt;productId&gt;</code>; content is an optional ≤500-char note. Clients dedupe reporters and hide listings by rule; relays cannot delete another author's events.</td>
                </tr>
                <tr>
                  <td><code>3</code></td>
                  <td><strong>Contacts</strong></td>
                  <td>Replaceable (NIP-02), one per author pubkey.</td>
                  <td>Identity owner</td>
                  <td><code>p</code> tags list contacts (4th element = petname), tagged with the app hashtag. Republished on add/remove; synced from relays on startup and cached in localStorage.</td>
                </tr>
                <tr>
                  <td><code>4</code></td>
                  <td><strong>Direct message</strong></td>
                  <td>Regular, stored (NIP-04).</td>
                  <td>Sender</td>
                  <td><code>p</code> tags the recipient; <code>content</code> is NIP-04 encrypted (<code>AES-256-CBC</code> + <code>?iv=</code>) and decrypts to text, a <code>RoomInvite</code> JSON (optionally <code>purpose:'call'</code> / <code>media</code>), a <code>call-signal</code> JSON or an <code>escrow-request</code> JSON. Tagged with the app hashtag and <code>nostr-dm</code>.</td>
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
            <span class="badge badge-violet">store · storeId</span>
            <span class="badge badge-violet">nostr-store / nostr-store-image / nostr-store-order</span>
            <span class="badge badge-violet">nostr-store-public / nostr-store-private</span>
            <span class="badge badge-cyan">nostr-dm</span>
            <span class="badge badge-cyan">store-room</span>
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
          <h2><Server :size="20" /> P2P offer event · kind 30069</h2>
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
            Tags contain only routing and privacy markers; the content is the encryption envelope. Private rooms are
            <strong>never shown in WebRTC rooms</strong> — <code class="inline-code">offers.list()</code> and
            <code class="inline-code">offers.rooms()</code> return public rooms only, and the P2P tab has no private
            cards. Clients still subscribe to kind-30069 events so an invitation's room key can resolve the hidden
            private group internally; title, mode and capabilities are revealed only after decrypting with the
            invitation password. Private offers are joinable only via a Messenger invitation
            (<code class="inline-code">acceptInvite</code>) or a known private room key + password.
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
              as an ephemeral signal p-tagged to that guest (sent immediately and repeated once after 350 ms in case
              the ephemeral event raced with the guest's subscription). The guest immediately closes its losing peer
              connection before waiting for the host's replacement offer — the host waits
              <code class="inline-code">collisionGraceMs</code> (400 ms) after consuming a slot, so the winner's
              ICE/DTLS handshake starts only after the rejected attempt is gone — then deletes its rejected answer and
              starts again on another open slot (up to 5 attempts). The payload is encrypted for private rooms like
              every other signal.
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

        <!-- ============================ STORE & IMAGES ============================ -->
        <section id="store-event" class="doc-section">
          <h2><Store :size="20" /> Stores &amp; product images · kind 30070 / 30071</h2>
          <p>
            Every Nostr identity can publish one addressable store (<code class="inline-code">kind 30070</code>,
            <code class="inline-code">d = storeId = "store-" + pubkey.slice(0,16)</code>). The store payload carries the
            seller profile, one BTC payment destination (Lightning LNURL / Lightning address or an on-chain Bitcoin
            wallet address), a default fiat currency, an optional arbitrary GPS <code class="inline-code">location</code>
            and the product list. Each product has a category, creation timestamp and a fiat price in
            <code class="inline-code">EUR</code>, <code class="inline-code">USD</code>, <code class="inline-code">GBP</code>
            or <code class="inline-code">CHF</code>; the buyer always sees an approximate BTC / satoshi amount and
            settlement is always in BTC.
          </p>
          <CodeBlock :code="storeEventSample" language="json" title="Store event — kind 30070" />
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Tag</th><th>When</th><th>Meaning</th></tr>
              </thead>
              <tbody>
                <tr><td><code>["d", storeId]</code></td><td>always</td><td>Addressable store identifier (<code>store-&lt;16 hex&gt;</code>). <code>storeIdForPubkey(pubkey)</code>.</td></tr>
                <tr><td><code>["t", hashtag]</code></td><td>always</td><td>App hashtag filter (default <code>nostr-webrtc</code>).</td></tr>
                <tr><td><code>["t", "nostr-store"]</code></td><td>always</td><td>Protocol marker for store events.</td></tr>
                <tr><td><code>["t", "nostr-store-public" | "nostr-store-private"]</code></td><td>always</td><td>Privacy marker; private stores encrypt their entire content.</td></tr>
                <tr><td><code>["subject", name]</code></td><td>public only</td><td>Store name in plaintext for feeds; omitted for private stores.</td></tr>
                <tr><td><code>["client", "nostr-webrtc-vue/1.0.0"]</code></td><td>always</td><td>Client identifier.</td></tr>
              </tbody>
            </table>
          </div>
          <ul class="doc-list">
            <li>
              <strong>Categories &amp; product timestamps.</strong> Every product carries <code class="inline-code">category</code>
              (free-form up to 40 chars; case-insensitive known suggestions are canonicalized, empty defaults to
              <code class="inline-code">Other</code>) and <code class="inline-code">createdAt</code> (ms). Legacy products
              without these fields decode as <code class="inline-code">Other</code> / <code class="inline-code">createdAt: 0</code>
              and fall back to the store's <code class="inline-code">updatedAt</code> when sorting by recency.
            </li>
            <li>
              <strong>Optional store location.</strong> <code class="inline-code">location</code> is any WGS84 coordinate
              <code class="inline-code">{ lat: -90…90, lng: -180…180, label? ≤ 100 chars }</code> rounded to 6 decimals.
              Sellers set it in the store editor on an OpenStreetMap picker: click/drag the marker, search a place via
              Nominatim, use browser geolocation or enter coordinates. Invalid coordinates are ignored on decode.
              Public store locations are plaintext on relays; private store locations stay inside the AES-256-GCM envelope.
            </li>
            <li>
              <strong>Private stores are encrypted locally with the store password.</strong> The store payload is
              wrapped in the same AES-256-GCM / PBKDF2-SHA-256 (210k iterations, fresh 16-byte salt + 12-byte IV) envelope
              used by private rooms. Unlocking happens in the browser; the password is never sent to a relay. Only the
              store id (<code class="inline-code">d</code>), timestamps, author and privacy marker remain visible.
            </li>
            <li>
              <strong>Images are separate addressable events.</strong> Product photos are downscaled and compressed
              in-browser (WebP/JPEG, max 46,000 data-URL characters each), assigned an <code class="inline-code">imageId</code>
              and published as <code class="inline-code">kind 30071</code> events with <code class="inline-code">d = imageId</code>.
              The store payload only references <code class="inline-code">{ id, alt }</code>. Public store images are
              fetched in batches with <code class="inline-code">{ kinds: [30071], authors: [seller], "#d": [ids] }</code>;
              images of private stores are encrypted with the store password. Re-publishing a store with the same image
              ids uses a monotonically increasing <code class="inline-code">created_at</code>, and removed images are
              deleted with kind 5.
            </li>
            <li>
              <strong>Store lifecycle.</strong> Publishing again replaces the same addressable event (newer
              <code class="inline-code">created_at</code> wins). Deleting your store publishes a kind-5 request with its
              event ids, address <code class="inline-code">a = 30070:&lt;pubkey&gt;:&lt;storeId&gt;</code>,
              <code class="inline-code">k = 30070/30071</code> and the hashtag; the local draft
              (<code class="inline-code">nw.v1.store.draft.&lt;pubkey&gt;</code>) is cleared.
            </li>
            <li>
              <strong>Editing stores &amp; multiple products (creator only).</strong> A store can hold many products
              (up to 120). The identity that created the store — the only pubkey that can sign an event at
              <code class="inline-code">30070:&lt;pubkey&gt;:&lt;storeId&gt;</code> — sees <strong>Edit my store</strong> /
              <strong>Edit store</strong>, per-product <strong>Edit product</strong> and <strong>Add product</strong>
              controls. The editor loads existing store fields, location, every product and all referenced images
              (fetching kind-30071 images from relays if the local draft/cache is missing), focuses the chosen product,
              supports adding/removing products and images, and saves by republishing the addressable store with a
              newer <code class="inline-code">created_at</code>. Removed product images are deleted with kind 5. Other
              identities never see edit controls and only get <strong>Add to cart</strong>; relays enforce author-only
              replacement/deletion by signature.
            </li>
            <li>
              <strong>Limits &amp; validation.</strong> Up to 120 products per store, 4 images referenced per product
              (6 accepted when parsing), 24 images per store, product name ≤ 100 chars, description ≤ 600 chars, store
              name ≤ 60 chars, price &gt; 0. Malformed events are ignored by the store feed.
            </li>
          </ul>
          <CodeBlock :code="storeImageSample" language="json" title="Product image event — kind 30071" />
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Public stores are public.</strong> Anyone can read product names, prices, descriptions, images,
              categories, GPS coordinates, LNURL/wallet address and update timestamps. Use a private
              (password-encrypted) store when the catalog, location or payment destination should not be public.
              Relays still see the seller pubkey, store id, event sizes and timing.
            </span>
          </div>
        </section>

        <!-- ============================ CATALOG ============================ -->
        <section id="catalog" class="doc-section">
          <h2><Package :size="20" /> Product catalog, categories &amp; distance· OpenStreetMap</h2>
          <p>
            The <strong>Products</strong> tab aggregates every product from every public store and every private store
            you have unlocked locally into one searchable overview. There is no central product index: the browser
            builds the catalog live from the kind-30070 store feed (fetching product images on demand from kind 30071).
            Search matches product name, description, category, store name, store npub and location label; category
            chips group the results; sorting switches between <strong>Most recent</strong> and
            <strong>Nearest to me</strong>.
          </p>
          <CodeBlock :code="quickCatalog" language="js" title="Cross-store product catalog via window.NostrHall" />
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Catalog feature</th><th>Rules</th></tr>
              </thead>
              <tbody>
                <tr><td><strong>Sources</strong></td><td>All stores whose payload is readable: every public store plus private stores unlocked with their password in this browser. Locked private stores are excluded (and counted as hidden).</td></tr>
                <tr><td><strong>Categories</strong></td><td>Each product has a free-form category (max 40 chars). Suggested defaults: Electronics, Clothing &amp; Apparel, Home &amp; Garden, Collectibles &amp; Art, Books &amp; Media, Food &amp; Drink, Services, Other. Matching is case-insensitive; empty/legacy values become <code class="inline-code">Other</code>.</td></tr>
                <tr><td><strong>Most recent</strong></td><td><code class="inline-code">product.createdAt</code> descending (falling back to the store's <code class="inline-code">updatedAt</code> for legacy products), then product name.</td></tr>
                <tr><td><strong>Distance</strong></td><td>Haversine distance between the reader's reference point and <code class="inline-code">StorePayload.location</code>. Requires a store GPS location; products from stores without one are listed after located stores in recency order. Distance labels are in metres/km.</td></tr>
                <tr><td><strong>Reader location</strong></td><td>Entered manually (lat/lng) or via the browser <em>Use my location</em> button (Geolocation API). The last reference point is cached locally under <code class="inline-code">nw.v1.geo.user</code>; it is never published to relays.</td></tr>
                <tr><td><strong>OpenStreetMap picker</strong></td><td>Store editor renders Leaflet with OSM raster tiles. Clicking the map or dragging the marker emits arbitrary coordinates, manual lat/lng fields sync the marker, place search queries Nominatim, and “Use my location” fills the browser position. The store detail page renders the saved point on an OSM map and links to openstreetmap.org.</td></tr>
                <tr><td><strong>API</strong></td><td><code class="inline-code">stores.products(options)</code> accepts <code class="inline-code">{ query, category, sort: 'recent' | 'distance', lat, lng, near }</code>; <code class="inline-code">stores.categories(query?)</code> returns category counts. Both are documented in the <a href="#api" class="text-link">API table</a>.</td></tr>
              </tbody>
            </table>
          </div>
          <div class="callout">
            <Info :size="16" />
            <span>
              <strong>Map network note.</strong> Rendering an OSM map requests map tiles from
              <code class="inline-code">tile.openstreetmap.org</code>; searching a place requests
              <code class="inline-code">nominatim.openstreetmap.org</code>. Those third-party services see your IP and
              the viewed area/search text. Clicking a map does not require network tiles to set exact coordinates, and
              coordinates can always be typed manually.
            </span>
          </div>
        </section>

        <!-- ============================ REPORTS & MODERATION ============================ -->
        <section id="reports" class="doc-section">
          <h2><Flag :size="20" /> Reports &amp; moderation — kind 1984</h2>
          <p>
            Spam stores, products that are no longer available and sellers who never update or reply can be reported by
            any non-owner identity. Reports are standard <strong>NIP-56 kind 1984</strong> events signed by the reporter
            and tagged with the app hashtag, targeting either a store (<code class="inline-code">a = 30070:…</code>)
            or one product (<code class="inline-code">["product", productId]</code>). The UI exposes
            <strong>Report store</strong> on store detail and <strong>Report</strong> on every product card and catalog
            card (never for the owner's own listing).
          </p>
          <CodeBlock :code="quickReports" language="js" title="Reporting stores/products via window.NostrHall" />
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Rule</th><th>Behavior</th></tr>
              </thead>
              <tbody>
                <tr><td><strong>Categories</strong></td><td><code class="inline-code">spam</code> (spam/scam/misleading → NIP-56 <code>report: "spam"</code>), <code class="inline-code">unavailable</code> (product no longer available), <code class="inline-code">seller_inactive</code> (seller inactive / never updated), <code class="inline-code">other</code> (fallback → NIP-56 <code>report: "other"</code>). Optional note ≤ 500 characters.</td></tr>
                <tr><td><strong>Immediate self-hide</strong></td><td>Once your own report is indexed, the reported store/product disappears from <em>your</em> directory, catalog, detail view and API product lists immediately.</td></tr>
                <tr><td><strong>Community threshold</strong></td><td>When <code class="inline-code">reportThreshold</code> distinct reporter pubkeys (default <strong>2</strong>, override <code class="inline-code">?reportThreshold=</code>) report the same store (store-level reports) or the same product (product-level reports), the item is hidden for every client. Duplicate reports from the same identity count once.</td></tr>
                <tr><td><strong>Stale seller rule</strong></td><td>If a store's last update is at least <code class="inline-code">staleDays</code> days old (default <strong>30</strong>, override <code class="inline-code">?staleDays=</code>; <code class="inline-code">0</code> for tests/demos), one <code class="inline-code">seller_inactive</code> report hides it for everyone without needing a second reporter. A stale store with only spam/unavailable reports still needs the normal threshold.</td></tr>
                <tr><td><strong>What “hidden” means</strong></td><td>Hidden stores are removed from the Stores directory/stat counts and detail view; hidden products are removed from store product grids, the Products catalog, recent products, categories and the API <code class="inline-code">stores.products()</code>/<code class="inline-code">stores.categories()</code> results. Moderation notes show how many reported listings are hidden. Because NIP-09 deletions are author-only, other clients cannot erase an author's kind-30070 event from relays — hiding is enforced deterministically by every Nostr Hall client from the public reports. The store owner can still delete or edit their own store; re-publishing keeps the same address so existing reports still apply.</td></tr>
                <tr><td><strong>Owners</strong></td><td>A store owner cannot report their own store/products (<code class="inline-code">reports.submit</code> rejects it and the UI hides Report buttons on the owner's listings). Owners see Edit store/Edit product/Delete store controls instead.</td></tr>
                <tr><td><strong>Signaling &amp; privacy</strong></td><td>Reports are public plaintext Nostr events: reporter pubkey, target seller/store/product, category, note and timestamp are visible to relays and anyone. Reports are immutable and remain on relays; hiding is client-side. Like any permissionless report system, identities are free and Sybil reports are theoretically possible — run trusted relays or add local relay moderation for stronger guarantees.</td></tr>
              </tbody>
            </table>
          </div>
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Reports hide listings, they do not delete events from relays.</strong> Only the event author can
              publish an accepted NIP-09 deletion for their store/product. If a seller is unresponsive or a product is
              gone, reporting removes it from the Nostr Hall UI and API; the encrypted/plain store event may still exist
              on relays and be readable by other Nostr clients.
            </span>
          </div>
        </section>

        <!-- ============================ ORDERS & CART ============================ -->
        <section id="store-order-event" class="doc-section">
          <h2><ShoppingCart :size="20" /> Orders, locks &amp; cart · kind 30072</h2>
          <p>
            Buying is a two-step, non-custodial flow. When a buyer clicks <strong>Add to cart</strong>, their browser
            publishes a buyer-authored addressable order event (<code class="inline-code">kind 30072</code>,
            <code class="inline-code">d = orderId</code>) with status <code class="inline-code">locked</code>. The
            product is now reserved and appears in the buyer's <strong>Cart</strong> tab and in the seller's store
            orders. From the Cart the buyer can either start the integrated <strong>self-custodial 2-of-2 Bitcoin
            escrow</strong> payment workflow (see <a href="#escrow" class="text-link">Self escrow payments</a>), or
            settle directly in BTC to the store's wallet address/LNURL and mark the order
            <code class="inline-code">paid</code> (a newer replacement at the same address). The app is never a
            custodian: escrow funds sit in a P2WSH multisig address controlled by keys derived on the buyer's and
            seller's devices, and delivery/confirmation is arranged through encrypted Nostr messages.
          </p>
          <CodeBlock :code="orderEventSample" language="json" title="Order / lock event — kind 30072" />
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Tag</th><th>When</th><th>Meaning</th></tr>
              </thead>
              <tbody>
                <tr><td><code>["d", orderId]</code></td><td>always</td><td>Addressable order identifier generated by the buyer (<code>ord-…</code>).</td></tr>
                <tr><td><code>["t", hashtag]</code></td><td>always</td><td>App hashtag filter.</td></tr>
                <tr><td><code>["t", "nostr-store-order"]</code></td><td>always</td><td>Protocol marker for order events.</td></tr>
                <tr><td><code>["p", sellerPubkey]</code></td><td>always</td><td>Store owner pubkey; lets the seller's feed receive the order.</td></tr>
                <tr><td><code>["a", "30070:&lt;sellerPubkey&gt;:&lt;storeId&gt;"]</code></td><td>always</td><td>Address of the target store.</td></tr>
                <tr><td><code>["client", "…"]</code></td><td>always</td><td>Client identifier.</td></tr>
              </tbody>
            </table>
          </div>
          <ul class="doc-list">
            <li>
              <strong>Locking is first-claim reservation, not a payment.</strong> The UI disables further locks while
              an order exists for that product (preferring your own order, otherwise the earliest visible lock). Two
              buyers publishing locks at nearly the same time can both create events; the UI shows a product as locked
              while any order references it, and buyers/sellers resolve conflicts via messages. Direct settlement has
              no platform custody; self-escrow adds an on-chain 2-of-2 multisig that requires both parties' signatures
              to release or refund.
            </li>
            <li>
              <strong>Self-escrow integration.</strong> Locked orders expose <strong>Pay with self escrow</strong> in
              the Cart; the seller sees the incoming encrypted request in the store's Buyer orders panel. Escrow
              contract/action events are public Nostr records (kinds 30073 / 1074) so both sides derive the same state
              from relays; once escrow release is broadcast, the buyer's client automatically marks the order
              <code class="inline-code">paid</code> and it moves to the Cart's Paid section.
            </li>
            <li>
              <strong>Cart states.</strong> The Cart tab reads your own orders from the feed and decrypts each order's
              store (or uses a local snapshot in <code class="inline-code">nw.v1.cart.meta.&lt;pubkey&gt;</code>) to
              show product name, description, price in fiat + approximate BTC / sats, and the seller's payment method
              and address. <code class="inline-code">Locked</code> items can be marked paid or cancelled; <code class="inline-code">Paid</code>
              items stay listed until removed. Both actions on <code class="inline-code">paid</code>/cancel use NIP-09
              kind 5 deletions authored by the buyer.
            </li>
            <li>
              <strong>Messaging the counterparty.</strong> The cart's <strong>Message seller</strong> button and the
              seller's <strong>Message buyer</strong> button open the Messenger tab with a NIP-04 DM thread (auto-adding
              the peer to contacts). Room invitations can be sent from that thread.
            </li>
            <li>
              <strong>Metadata note.</strong> Order payloads are plaintext so sellers and other buyers can see locks;
              they reveal store id, product id, buyer pubkey/name and status, but never prices or the store catalog of a
              private store (those stay encrypted inside the store event).
            </li>
          </ul>
        </section>

        <!-- ============================ SELF ESCROW ============================ -->
        <section id="escrow" class="doc-section">
          <h2><Bitcoin :size="20" /> Self escrow payments — 2-of-2 Bitcoin multisig over Nostr</h2>
          <p>
            The store integrates a complete, <strong>self-custodial escrow payment system</strong> directly into the
            Cart and the seller's store orders. Paying with self escrow creates a real native SegWit
            <strong>P2WSH 2-of-2 multisignature Bitcoin address</strong> whose witness script is
            <code class="inline-code">OP_2 &lt;buyerBitcoinKey&gt; &lt;sellerBitcoinKey&gt; OP_2 OP_CHECKMULTISIG</code>.
            There is no platform custodian and no third-party escrow agent: the buyer and seller each control one
            Bitcoin key, so BTC can only move when both parties co-sign a release (to the seller) or refund (to the
            buyer). All negotiation, contract co-signing, state transitions, PSBT exchange and proof are coordinated
            through Nostr (encrypted NIP-04 DMs + public kind-30073/1074 events).
          </p>
          <CodeBlock :code="quickEscrow" language="js" title="Self escrow — complete payment workflow via window.NostrWebRTC" />

          <h3>Cryptography &amp; keys</h3>
          <ul class="doc-list">
            <li>
              <strong>Per-order escrow key.</strong> Each identity deterministically derives its Bitcoin escrow key for
              an order from its Nostr secret key and the order id:
              <code class="inline-code">seed = SHA-256("nostr-webrtc/escrow-key/v1|&lt;nsecHex&gt;|&lt;orderId&gt;")</code>,
              reduced modulo the secp256k1 curve order. The compressed 33-byte public key is shared in the escrow
              request/contract; the private key never leaves the browser. Keeping the Nostr nsec safe keeps escrow keys
              recoverable.
            </li>
            <li>
              <strong>Default self-custodial wallet.</strong> A second domain-separated derivation
              (<code class="inline-code">"nostr-webrtc/escrow-wallet/v1|…"</code>) produces a P2WPKH Bitcoin address
              used as the default buyer refund address and seller payout address. Both fields are editable when
              starting/accepting escrow so users can supply external wallet addresses instead. The wallet helper is
              exposed through <code class="inline-code">escrow.wallet(network?)</code>.
            </li>
            <li>
              <strong>Escrow address &amp; witness script.</strong> Both parties compute
              <code class="inline-code">p2wsh(p2ms(2, [buyerPubkey, sellerPubkey]))</code>; the contract stores the
              Bech32 address, the exact witness script hex and the network (<code class="inline-code">mainnet</code> by
              default, <code class="inline-code">testnet</code> via <code class="inline-code">?btcNetwork=testnet</code>
              or localStorage <code class="inline-code">nw.v1.escrow.network</code>). Contract validation rejects any
              address/script that does not match the party keys.
            </li>
            <li>
              <strong>PSBT workflow (BIP-174).</strong> Release and refund transactions are built with
              <code class="inline-code">@scure/btc-signer</code> spending exactly one escrow UTXO (the funded deposit)
              to exactly one output (seller payout for release, buyer refund for refund) with the contract's fixed
              <code class="inline-code">feeSats</code> (default 1,000 sats). The first party signs partially and
              publishes the base64 PSBT; the counterparty validates input txid/vout/value, witness UTXO script,
              witness script, single output destination and exact amount/fee before co-signing, finalizing, extracting
              raw transaction hex and broadcasting it.
            </li>
          </ul>

          <h3>Payment flow</h3>
          <ol class="flow-steps">
            <li>
              <strong>Buyer requests escrow.</strong> In the Cart, a locked order shows <strong>Pay with self
              escrow</strong>. The buyer enters (or keeps the derived) Bitcoin refund address and submits; the browser
              computes the fiat→sats quote with current rates and sends an encrypted NIP-04 DM containing
              <code class="inline-code">{ v:1, type:"escrow-request", orderId, storeId, product snapshot, buyerPubkey,
              buyerBtcPubkey, buyerRefundAddress, network, amountFiat, currency, amountSats, feeSats, createdAt }</code>.
              The request is hidden from the visible Messenger thread.
            </li>
            <li>
              <strong>Seller proposes the contract.</strong> The seller's store detail Buyer orders panel shows the
              incoming request and <strong>Accept self escrow</strong>. The seller confirms a Bitcoin payout address
              (prefilled from a BTC store address or the derived wallet) and publishes a kind-30073
              <code class="inline-code">escrow-contract</code> event carrying both Bitcoin keys, escrow address/script,
              refund/payout addresses, fiat + sats amount, fee and network. State is
              <code class="inline-code">proposed</code> until the buyer co-signs.
            </li>
            <li>
              <strong>Buyer co-signs identical terms.</strong> The buyer reviews the proposed contract and publishes a
              second kind-30073 event under the buyer pubkey with <em>identical normalized content</em>. The contract is
              active (<code class="inline-code">matched: true</code>) only when both signed events exist and terms are
              equal; a mismatched or missing signature keeps it proposed. Both clients recompute terms from the contract
              and reject tampered escrow addresses/scripts.
            </li>
            <li>
              <strong>Buyer funds the escrow address.</strong> The Cart displays the 2-of-2 escrow address, exact sats /
              BTC amount and fee. The buyer sends BTC from any wallet to that address, then clicks <strong>Verify
              deposit &amp; mark funded</strong>. The client calls the configured Esplora-compatible Bitcoin API
              (<code class="inline-code">GET {api}/address/{escrowAddress}/utxo</code>, default
              <code class="inline-code">https://mempool.space/api</code>; override with <code class="inline-code">?btcApi=</code>
              or localStorage <code class="inline-code">nw.v1.escrow.api</code>), selects a UTXO covering
              <code class="inline-code">amountSats</code>, and publishes a signed <code class="inline-code">funded</code>
              action containing <code class="inline-code">{ txid, vout, valueSats }</code>. State becomes
              <code class="inline-code">funded</code>.
            </li>
            <li>
              <strong>Delivery.</strong> The seller ships the product and clicks <strong>Mark delivered</strong>,
              publishing a <code class="inline-code">delivered</code> action. State becomes
              <code class="inline-code">delivered</code>; the buyer's Cart shows <strong>Confirm delivery &amp; release
              BTC</strong>.
            </li>
            <li>
              <strong>Release (buyer signs, seller co-signs/broadcasts).</strong> The buyer builds a release PSBT spending
              the funded UTXO to the seller's payout address (amount = input value − contract fee), signs with the
              buyer's derived escrow key and publishes a <code class="inline-code">release-psbt</code> action containing
              the base64 PSBT and fee. State becomes <code class="inline-code">releasing</code>.
            </li>
            <li>
              <strong>Seller finalizes.</strong> The seller's client validates the PSBT (single input matching the
              funded outpoint and 2-of-2 witness script, single output to the seller payout address, exact contract
              fee/dust checks), adds the seller escrow signature, finalizes the transaction, broadcasts raw tx hex via
              <code class="inline-code">POST {api}/tx</code>, and publishes a <code class="inline-code">released</code>
              action with <code class="inline-code">{ txid, txHex, psbtEventId }</code>. State becomes
              <code class="inline-code">released</code>; the buyer's client automatically updates the order kind-30072
              to <code class="inline-code">paid</code>, moving the item to the Cart's Paid section with the BTC
              transaction proof.
            </li>
          </ol>

          <h3>Refund, cancellation &amp; dispute</h3>
          <ul class="doc-list">
            <li>
              <strong>Refund (both co-sign).</strong> While a funded escrow is not released, either party can sign a
              refund PSBT paying the buyer's refund address (escrow amount − contract fee) and publish
              <code class="inline-code">refund-psbt</code> (state <code class="inline-code">refund_pending</code>). The
              <em>other</em> party must validate, co-sign, finalize, broadcast and publish
              <code class="inline-code">refunded</code> with <code class="inline-code">{ txid, txHex, psbtEventId }</code>
              (state <code class="inline-code">refunded</code>). The initiator cannot finalize alone; both keys are
              always required to move funds.
            </li>
            <li>
              <strong>Cancel before funding.</strong> After both parties co-sign but before any deposit, either party can
              publish a <code class="inline-code">cancelled</code> action (ignored once funded). The order returns to
              the normal locked state with no funds moved.
            </li>
            <li>
              <strong>Dispute flag.</strong> Either party can publish a <code class="inline-code">disputed</code> action
              after funding to flag a problem with an optional reason. Self escrow has <strong>no arbitrator</strong>:
              release and refund remain the only on-chain spend paths and both require buyer+seller co-signatures.
            </li>
            <li>
              <strong>No platform custody / no fake balance.</strong> The app never holds private keys or funds; the
              only way BTC moves is an actual on-chain transaction signed by both multisig keys. Actions are validated
              by a deterministic fold over the co-signed contract with strict actor/role checks; actions from
              non-participants, forged signatures, wrong PSBT destinations, wrong amounts/fees or out-of-order
              transitions are rejected or ignored.
            </li>
          </ul>

          <h3>Escrow events &amp; payloads</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Item</th><th>Format / meaning</th></tr>
              </thead>
              <tbody>
                <tr><td><code>EscrowRequest</code></td><td>NIP-04 DM plaintext JSON (<code>type:"escrow-request"</code>): buyer Bitcoin escrow pubkey, buyer refund address, order/product snapshot, network, fiat amount/currency, amountSats, feeSats, createdAt. Buyer → seller only; tracked separately from chat messages.</td></tr>
                <tr><td><code>kind 30073</code> EscrowContract</td><td>Addressable <code>d = orderId</code>, tags <code>nostr-escrow</code> + <code>nostr-escrow-contract</code>, <code>p</code> buyer/seller, <code>a 30072:&lt;buyer&gt;:&lt;orderId&gt;</code>, <code>store &lt;storeId&gt;</code>. Both parties publish identical normalized JSON; active when both signed events match and escrow address/witness script derive from the party keys.</td></tr>
                <tr><td><code>kind 1074</code> EscrowAction</td><td>Regular immutable event, tags <code>nostr-escrow</code> + <code>nostr-escrow-action</code>, <code>order &lt;orderId&gt;</code>, <code>a 30072:…</code>, <code>p</code> buyer/seller. Content JSON <code>{ v:1, type:"escrow-action", orderId, contractId, actorPubkey, action, data, createdAt }</code>; actor pubkey must equal signer. Statuses: <code>funded</code>, <code>delivered</code>, <code>release-psbt</code>, <code>released</code>, <code>refund-psbt</code>, <code>refunded</code>, <code>cancelled</code>, <code>disputed</code>.</td></tr>
                <tr><td>Escrow state reducer</td><td>Sorted actions fold deterministically: buyer-only funding, seller-only delivery/release broadcast, buyer-only release PSBT (after delivered), counterparty-only finalization for refunds/releases, terminal states <code>released</code>/<code>refunded</code>/<code>cancelled</code>, optional <code>disputed</code> flag, fixed states <code>proposed → accepted → funded → delivered → releasing → released</code> (or refund path).</td></tr>
              </tbody>
            </table>
          </div>

          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Self escrow is trustless but requires both parties to cooperate.</strong> There is no arbitrator,
              no platform recovery, no timelock/CSV refund path and no Lightning hold invoice: if one party disappears,
              loses their nsec, or refuses to co-sign a release or refund, the escrowed BTC stays at the 2-of-2 address
              until both cooperate. Keep your Nostr secret key (and any custom wallet keys/addresses) safe and verify
              the contract's escrow address, amount, fee, refund/payout addresses and network before funding. The default
              Bitcoin fee is a fixed 1,000 sats; release/refund outputs must stay above the dust limit. Contract and
              action events are public on relays (including Bitcoin keys, addresses, amounts and product names);
              request DMs are NIP-04 encrypted. The configured Esplora API observes queried addresses/UTXOs and
              broadcast transactions, and broadcasting a raw transaction is irreversible. For trials use testnet
              (<code class="inline-code">?btcNetwork=testnet</code> and a testnet API).
            </span>
          </div>
        </section>

        <!-- ============================ MESSENGER ============================ -->
        <section id="messenger-events" class="doc-section">
          <h2><MessagesSquare :size="20" /> Contacts &amp; direct messages · kind 3 / 4</h2>
          <p>
            The <strong>Messenger</strong> tab is a complete Nostr DM client on top of standard events:
            <code class="inline-code">kind 3</code> (NIP-02 replaceable contact list) and
            <code class="inline-code">kind 4</code> (NIP-04 encrypted direct messages). It shows contacts, conversations,
            unread badges, encrypted threads and room invitation cards. Contacts are cached locally and synced to relays
            as your kind-3 event.
          </p>
          <CodeBlock :code="contactSample" language="json" title="Contact list — kind 3" />
          <CodeBlock :code="dmSample" language="json" title="Direct message — kind 4 (NIP-04)" />
          <div class="callout">
            <Info :size="16" />
            <span>
              <strong>Two encryption schemes coexist.</strong> Room offers/answers/signals and stores use the app's
              PBKDF2 + AES-256-GCM password envelope (anyone with the password can decrypt). Direct messages use
              <strong>NIP-04</strong> (ECDH shared secret between sender and recipient keys, AES-256-CBC with
              <code class="inline-code">?iv=</code>), so only the two identities can read them. Do not confuse the two
              envelopes when implementing a client.
            </span>
          </div>
          <ul class="doc-list">
            <li>
              <strong>Subscriptions.</strong> Incoming: <code class="inline-code">{ kinds: [4], "#p": [me], "#t": [hashtag] }</code>;
              outgoing: <code class="inline-code">{ kinds: [4], authors: [me], "#t": [hashtag] }</code>; contacts:
              <code class="inline-code">{ kinds: [3], authors: [me], "#t": [hashtag] }</code>. Events are decrypted with
              the peer's pubkey (event author for incoming, <code class="inline-code">p</code> recipient for outgoing).
            </li>
            <li>
              <strong>Message model.</strong> A message is indexed by its event id, with optimistic status
              <code class="inline-code">sending → sent</code> (or <code class="inline-code">failed</code> when no relay
              accepts it). On relay acceptance the same event id updates to <code class="inline-code">sent</code>.
              Unread state and last-read timestamps are stored locally in
              <code class="inline-code">nw.v1.messenger.read.&lt;pubkey&gt;</code>; opening a thread marks its messages
              read.
            </li>
            <li>
              <strong>Structured payloads inside DMs.</strong> Plain text is sent as-is; room invitations are JSON
              objects (<code class="inline-code">{ v:1, type:"room-invite", …, purpose?: "call", media?: "audio" | "video" }</code>)
              serialized inside the NIP-04 plaintext. Call control signals
              (<code class="inline-code">{ v:1, type:"call-signal", callId, roomId, status:"declined" | "busy" | "cancelled" | "ended" }</code>)
              are encrypted DMs too but are tracked separately and never rendered as chat bubbles. Self-escrow requests
              (<code class="inline-code">{ v:1, type:"escrow-request", … }</code>) are also encrypted DMs tracked
              separately from the thread. Live location updates
              (<code class="inline-code">{ v:1, type:"live-location", sessionId, lat, lng, accuracy?, label?, active, updatedAt }</code>)
              render as map cards; all updates for one author + session replace the same card in place. Any JSON
              starting with <code class="inline-code">{</code> that is not a valid room invite, call signal, escrow
              request or live-location update is shown as ordinary text.
            </li>
            <li>
              <strong>Contact sync.</strong> <code class="inline-code">p</code> tags carry the contact hex pubkey; the
              optional 4th tag element is the petname. On load the newest relay kind-3 event wins when it is at least as
              new as the local record (<code class="inline-code">nw.v1.contacts.&lt;pubkey&gt;</code>); adding/removing
              contacts publishes a new kind-3 event with a strictly increasing <code class="inline-code">created_at</code>.
              If no relay accepts the contact list it is still kept locally.
            </li>
            <li>
              <strong>Privacy caveat.</strong> NIP-04 encrypts message content but leaves sender pubkey, recipient
              <code class="inline-code">p</code> tag, timestamps, hashtag and ciphertext length public to relays; it has
              no forward secrecy and no deniability. Treat metadata as observable. Invitation passwords travel inside
              this encrypted DM, not on relays in plaintext.
            </li>
          </ul>
        </section>

        <!-- ============================ LIVE LOCATION ============================ -->
        <section id="live-location" class="doc-section">
          <h2><MapPin :size="20" /> Live location in chat — real-time, encrypted, both peers</h2>
          <p>
            In any Messenger thread either peer — or both simultaneously — can click <strong>Share live location</strong>.
            The browser asks for geolocation permission, watches the device position with
            <code class="inline-code">navigator.geolocation.watchPosition</code> and publishes structured
            <code class="inline-code">live-location</code> updates as NIP-04 encrypted kind-4 DMs to the other contact.
            The chat renders one OpenStreetMap card per sender/session that updates in place to the newest coordinates,
            accuracy and timestamp. A share is identified by a random <code class="inline-code">sessionId</code>
            (<code class="inline-code">loc-…</code>); updates with the same session &amp; sender replace the previous
            card, and stopping sends a final <code class="inline-code">active:false</code> update.
          </p>
          <CodeBlock :code="quickLocation" language="js" title="Live location sharing — browser geolocation or manual API points" />
          <ul class="doc-list">
            <li>
              <strong>Wire payload (NIP-04 plaintext JSON).</strong>
              <code class="inline-code">{ v:1, type:"live-location", sessionId, lat, lng, accuracy?, label?, active, updatedAt }</code>.
              Coordinates are validated to lat −90…90, lng −180…180 and rounded to 6 decimals; <code class="inline-code">accuracy</code>
              is metres; <code class="inline-code">active</code> is a boolean. The DM arrives in the normal kind-4
              subscription (<code class="inline-code">#p</code> recipient / author); relays only see ciphertext,
              sender/recipient pubkeys, hashtag and timestamps.
            </li>
            <li>
              <strong>Update cadence.</strong> The first fix is sent immediately. While sharing, new updates are sent
              when the device moves at least ~15 m or when the interval <code class="inline-code">TIMINGS.locationIntervalMs</code>
              elapses (default 5000 ms, override with <code class="inline-code">?locMs=1000</code> for demos/tests), plus
              a heartbeat with the latest position. Each update carries a fresh <code class="inline-code">updatedAt</code>.
              Out-of-order older updates are ignored per session.
            </li>
            <li>
              <strong>Both peers at once.</strong> Each author has independent sessions, so Alice → Bob and Bob → Alice
              can both be active and appear as separate cards. The Messenger header button reflects only the active
              thread's outgoing share; leaving the thread does not stop an active share. <code class="inline-code">Stop live location</code>
              (header or card) clears the watch/timer and publishes an encrypted stop update.
            </li>
            <li>
              <strong>API.</strong> <code class="inline-code">location.start(peer, { label?, sessionId? })</code> /
              <code class="inline-code">location.stop(peer)</code> drive browser geolocation;
              <code class="inline-code">location.sharing()</code> lists active sessions;
              <code class="inline-code">messenger.sendLocation(peer, { lat, lng, … })</code> and
              <code class="inline-code">messenger.stopLocation(peer, sessionId?)</code> send explicit encrypted updates.
              Thread messages expose <code class="inline-code">kind:'location'</code> with the <code class="inline-code">location</code>
              payload, and both <code class="inline-code">messages()</code> and <code class="inline-code">location.sharing()</code>
              are in the live console.
            </li>
          </ul>
          <h3>Room chat (P2P WebRTC data channel, host + guests)</h3>
          <p>
            The same live-location card also works inside a P2P room's <strong>Chat</strong> panel. The Chat header has a
            <strong>Share location</strong> button for the host and every guest; positions travel over the room's
            existing encrypted WebRTC data channel as <code class="inline-code">chat-location</code> frames instead of
            Nostr events, so there is no relay metadata for room location updates and no new event kind. Each sender's
            session updates one in-place OpenStreetMap card per room; the host forwards guest updates to other guests in
            duplex/relay modes (broadcast rooms remain host-only). Programmatic handles expose
            <code class="inline-code">room.sendLocation(location)</code> and <code class="inline-code">session.sendLocation(location)</code>
            with <code class="inline-code">{ sessionId, lat, lng, accuracy?, label?, active, updatedAt }</code>; the button
            and handle use the same watch/throttle/stop flow (<code class="inline-code">active:false</code> on stop).
          </p>
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Only share your live location with people you trust.</strong> Each update is a NIP-04 encrypted
              DM (and in room chat a WebRTC data-channel frame to connected peers), but relays see sender/recipient,
              timing, frequency and ciphertext size for DMs; anyone who obtains either private key can decrypt the
              history. Recipients/peers can screenshot or forward coordinates, and room chat has no persistence once
              peers disconnect. The map requests OpenStreetMap tiles, revealing the viewed area to OSM. Stop the share
              when you no longer want to broadcast your position; the local watch is cleared immediately.
            </span>
          </div>
        </section>

        <!-- ============================ INVITES & PUBLIC ROOMS ============================ -->
        <section id="invites" class="doc-section">
          <h2><Radio :size="20" /> Room invitations &amp; seller public rooms</h2>
          <h3>Private room invitation with a generated strong password</h3>
          <p>
            In a Messenger thread, <strong>Invite to WebRTC room</strong> creates a private room (or reuses the private
            room you are already hosting) and sends the buyer an encrypted invitation via NIP-04. Call-mode invitations
            reuse the same <code class="inline-code">RoomInvite</code> payload with
            <code class="inline-code">purpose:"call"</code> and <code class="inline-code">media</code> — see the
            <a href="#calls" class="text-link">Call mode</a> section. When creating a room, the browser generates a
            <strong>24-character password</strong> from a 64-character alphabet using
            <code class="inline-code">crypto.getRandomValues</code> with rejection sampling (≈144 bits of entropy,
            unambiguous letters/digits plus <code class="inline-code">-</code> and <code class="inline-code">_</code>;
            the invite modal offers Regenerate / Copy, and the API accepts an optional custom password ≥ 8 chars).
          </p>
          <ol class="flow-steps">
            <li>
              <strong>Seller.</strong> <code class="inline-code">messenger.inviteToRoom(peer, options)</code> generates
              the strong password, creates a private room (<code class="inline-code">isPrivate: true</code>) whose
              kind-30069 offers, answers and signals are AES-256-GCM encrypted with that password, then publishes a
              kind-4 DM whose NIP-04 plaintext is the <code class="inline-code">RoomInvite</code> JSON. The private room
              is never listed in WebRTC rooms. If delivering the DM fails, a newly created room is closed so no
              orphaned offers remain.
            </li>
            <li>
              <strong>Buyer.</strong> The invite appears in the thread as an invitation card. Clicking <strong>Join private
              room</strong> (<code class="inline-code">messenger.acceptInvite(invite)</code>) waits briefly for the
              host's offers to arrive in the client's internal feed, finds the hidden group with key
              <code class="inline-code">invite.roomKey</code>, decrypts the offer locally with
              <code class="inline-code">invite.password</code> and joins with a normal kind-1069 answer. The password
              never touches a relay in plaintext.
            </li>
            <li>
              <strong>Reuse current room.</strong> If the seller is already hosting a private room (created with a known
              password), the invite modal reuses that room and its password instead of creating a second room. If the
              current room is public, the modal explains that the seller should close it first (or share the public
              store room instead).
            </li>
          </ol>
          <div class="callout callout-warn">
            <LockKeyhole :size="16" />
            <span>
              <strong>Private rooms are invite-only and hidden from WebRTC rooms.</strong> Neither the P2P tab nor
              <code class="inline-code">offers.list()</code> / <code class="inline-code">offers.rooms()</code> will
              show a private room; there is no public “Private room” card. The encrypted kind-30069 offers still exist
              on relays so the invited guest (or anyone given the room key + password) can join, and
              <code class="inline-code">joinRoom('&lt;hostPubkey&gt;:&lt;roomId&gt;:private', { password, … })</code>
              works when those credentials are known. Public seller rooms linked to a store are public and do appear in
              WebRTC rooms under the seller's name.
            </span>
          </div>
          <CodeBlock :code="inviteSample" language="json" title="RoomInvite JSON + store-linked public room tags" />

          <h3>Seller public rooms under the seller's store name</h3>
          <p>
            Store owners can publish a <strong>public</strong> WebRTC room attached to their store
            (<code class="inline-code">stores.publishPublicRoom(address, options)</code> or the
            <strong>Publish public room</strong> button in their store detail). The host name is set to the store name,
            and every public kind-30069 offer slot carries <code class="inline-code">["t", "store-room"]</code> plus
            <code class="inline-code">["store", storeId]</code> tags (and the matching optional
            <code class="inline-code">storeId</code> field in the offer payload). The offers feed groups them like any
            public room and exposes <code class="inline-code">RoomGroup.storeId</code>; private rooms (seller invitations)
            remain hidden from WebRTC rooms.
          </p>
          <ul class="doc-list">
            <li>
              <strong>Viewers can join from the store.</strong> The Stores tab shows a live <em>Public room live</em>
              badge on the store card and a panel in the store detail showing the room title and
              <em>Hosted by &lt;store name&gt;</em>. Clicking <strong>Join public room</strong> opens the normal Join
              dialog (no password) and calls <code class="inline-code">stores.joinPublicRoom(address, options)</code>.
            </li>
            <li>
              <strong>Works for encrypted stores too.</strong> A store's id is derivable from its pubkey
              (<code class="inline-code">store-&lt;pubkey first 16 hex&gt;</code>), so viewers can see and join the public
              room linked to a private store without unlocking the catalog; the public room's title and host name are
              public offer data by design.
            </li>
            <li>
              <strong>Lifecycle.</strong> The room is a normal HostRoom: offers renew every 45s with NIP-40 expirations,
              consumed slots are replaced, and closing the room deletes all open offers via kind 5. When no open offers
              exist the store card badge/Join action disappears.
            </li>
          </ul>
        </section>

        <!-- ============================ CALL MODE ============================ -->
        <section id="calls" class="doc-section">
          <h2><Phone :size="20" /> Call mode — 1:1 calls &amp; incoming call screen</h2>
          <div class="callout callout-info" style="margin-top: 12px">
            <Info :size="16" />
            <span>
              <strong>Android incoming calls:</strong> in addition to the in-app full-screen incoming call view, the
              Android app shows a high-priority system notification with <strong>Accept</strong> and
              <strong>Decline</strong> buttons, rings/vibrates and wakes the lock screen through the native bridge
              described in <a href="#android" class="text-link">Android APK</a>. A persistent foreground
              <code class="inline-code">CallListenerService</code> keeps listening for encrypted call invites even when
              the app is backgrounded, closed or after reboot.
            </span>
          </div>
          <p>
            Call mode lets any client call a Nostr contact directly from the Messenger thread header
            (<strong>Audio call</strong> / <strong>Video call</strong>). The caller generates a fresh
            <strong>24-character strong password</strong>, creates a single-slot private WebRTC room, publishes its
            kind-30069 offers encrypted with that password, and sends the call invitation (a
            <code class="inline-code">RoomInvite</code> with <code class="inline-code">purpose:"call"</code> and
            <code class="inline-code">media</code>) inside a <strong>NIP-04 encrypted kind-4 DM</strong>. The caller
            immediately sees the outgoing call screen (“Calling Bob…”). If the contact is online, their client detects
            the fresh call invitation and automatically shows the <strong>incoming call screen</strong> — with Accept and
            Decline buttons — regardless of which tab they are on.
          </p>
          <CodeBlock :code="quickCalls" language="js" title="Call mode — start, accept/decline and clean up a call" />

          <h3>Caller flow</h3>
          <ol class="flow-steps">
            <li>
              <strong>Start.</strong> <code class="inline-code">calls.start(peer, { media })</code> validates that no
              call, room or guest session is active, then calls <code class="inline-code">room.create</code> with
              <code class="inline-code">{ title: 'Nostr call' (or custom), mode: 'duplex', caps: { audio: true,
              video: media === 'video', data: true }, isPrivate: true, password: generatedStrongPassword(24),
              poolSize: 1, hostName }</code>. The room is registered as an outgoing call before the invite DM is
              published, so a very fast decline/busy signal from the recipient still matches the call.
            </li>
            <li>
              <strong>Invite DM.</strong> The invite JSON is encrypted with NIP-04 and published as kind 4 with
              <code class="inline-code">["p", calleePubkey]</code>, the app hashtag and <code class="inline-code">nostr-dm</code>
              tags. It also appears in the Messenger thread as a <em>WebRTC call</em> card. The generated password never
              appears in plaintext on relays; the call offer stays encrypted and hidden from WebRTC rooms.
            </li>
            <li>
              <strong>Outgoing call screen.</strong> <code class="inline-code">CallView</code> shows the callee name,
              call media, “Ringing…” state and Cancel call. Local microphone (+ camera for video) are acquired in the
              background so permission prompts never delay ringing. The host waits for a guest peer connection; when a
              peer reaches <code class="inline-code">connected</code> the call phase becomes
              <code class="inline-code">connected</code> and media tiles appear.
            </li>
            <li>
              <strong>Cancel / no answer.</strong> Cancel sends an encrypted
              <code class="inline-code">call-signal { status: 'cancelled' }</code> and closes the host room (open offers
              are deleted via kind 5). If nobody answers within <code class="inline-code">TIMINGS.callRingTimeoutMs</code>
              (default 45 s, override with <code class="inline-code">?callRingMs=</code>), the caller sees an ended screen
              with “No answer”, sends the cancellation signal and closes the room.
            </li>
          </ol>

          <h3>Incoming call screen (online presence)</h3>
          <ul class="doc-list">
            <li>
              <strong>Automatic detection.</strong> <code class="inline-code">MessengerService</code> decrypts incoming
              kind-4 DMs. The app watches decrypted messages for incoming invite messages whose
              <code class="inline-code">invite.purpose === 'call'</code>. When one arrives and the recipient is free, the
              app sets an incoming call state and <code class="inline-code">App.vue</code> renders
              <code class="inline-code">CallView</code> instead of the current tab: caller display name (contact name or
              invite host name), audio/video badge, password-protected private-room badge, and
              <strong>Accept call</strong> / <strong>Decline</strong> buttons.
            </li>
            <li>
              <strong>Freshness window.</strong> Only call invitations whose <code class="inline-code">createdAt</code> is
              within <code class="inline-code">TIMINGS.callRingTimeoutMs</code> (45 s default) ring. Older stored
              invitations fetched from relays when an offline user reconnects later are ignored (no late ring), and an
              already-cancelled/ended call is suppressed by stored call signals. Processed invite message ids are
              de-duplicated so a call screen opens once.
            </li>
            <li>
              <strong>Busy recipient.</strong> If the recipient already has an active call, hosted room, or guest session,
              the incoming call screen is not shown; the client automatically replies with an encrypted
              <code class="inline-code">call-signal { status: 'busy' }</code> to the caller and shows a toast. The
              caller ends with “Contact is busy”.
            </li>
            <li>
              <strong>Accept.</strong> Clicking <strong>Accept call</strong> (or
              <code class="inline-code">calls.accept()</code>) joins the hidden private room using
              <code class="inline-code">invite.roomKey</code> + <code class="inline-code">invite.password</code>: the
              guest validates/decrypts the private offer locally, attaches mic (+ camera for video calls) to the
              pre-negotiated slots, publishes a kind-1069 answer and transitions to the connected call screen once the
              peer connection is up.
            </li>
            <li>
              <strong>Decline / ring timeout.</strong> Decline (<code class="inline-code">calls.decline()</code>) closes
              the incoming call screen and sends a kind-4 encrypted
              <code class="inline-code">call-signal { status: 'declined' }</code>; the caller sees a “Call declined”
              ended screen and closes the room. If the incoming call is not answered before the ring timeout, the
              recipient screen clears with a “Missed call” toast.
            </li>
          </ul>

          <h3>Connected call screen &amp; controls</h3>
          <p>
            While a call is active, <code class="inline-code">CallView</code> shows a dedicated full-width call
            workspace with the peer name, call media badge, connected timer and status. Media tiles reuse
            <code class="inline-code">MediaTile</code>: the caller renders its <code class="inline-code">HostRoom</code>
            local tiles plus remote guest tracks (<code class="inline-code">state.tiles</code>); the callee renders its
            <code class="inline-code">GuestSession</code> local tiles plus remote host tracks
            (<code class="inline-code">state.remoteTiles</code>). Controls toggle the local microphone and camera
            (<code class="inline-code">room.setLocalTrack</code> / <code class="inline-code">session.setTrack</code>) and
            provide a red <strong>Hang up</strong> button. Hang up sends an encrypted
            <code class="inline-code">call-signal { status: 'ended' }</code>, closes the host room or leaves the guest
            session, and clears the call screen; the peer receives the signal and tears down its side too. While an
            outgoing/incoming call is ringing or connecting, a cancel or decline performs the corresponding cleanup
            without leaving a waiting call screen behind.
          </p>

          <h3>Call signals and lifecycle</h3>
          <p>
            Call control messages are JSON objects serialized inside NIP-04 encrypted kind-4 DMs and stored separately
            from visible chat messages, so they never clutter the Messenger thread. Relays only see encrypted DM
            ciphertext and the usual DM metadata.
          </p>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Call phase / signal</th><th>Meaning &amp; transitions</th></tr>
              </thead>
              <tbody>
                <tr><td><code>incoming</code></td><td>Recipient is ringing. <strong>Accept</strong> → <code>connecting</code> (joins the hidden private room). <strong>Decline</strong> sends <code>declined</code> and clears. Ring timeout clears the screen. A <code>cancelled</code>/<code>ended</code> signal from the caller clears it with a missed-call notice.</td></tr>
                <tr><td><code>outgoing</code></td><td>Caller is ringing. Peer connection → <code>connected</code>. <strong>Cancel</strong> sends <code>cancelled</code> and closes the room. Incoming <code>declined</code> or <code>busy</code> signal → ended screen. Ring timeout → ended “No answer” and room close.</td></tr>
                <tr><td><code>connecting</code></td><td>Recipient accepted and its <code>GuestSession</code> is joining the private room; <strong>Hang up</strong> sends <code>ended</code> and leaves.</td></tr>
                <tr><td><code>connected</code></td><td>Both sides have media tiles and a running timer. <strong>Hang up</strong> on either side sends <code>ended</code>; the host closes the room, the guest leaves its session and deletes its answer. If the peer disappears, the connection watcher ends the call automatically.</td></tr>
                <tr><td><code>ended</code></td><td>Outgoing screen for declined / busy / no-answer reasons, with a Close button and 4-second auto-dismiss. <code>calls.dismiss()</code> clears it immediately.</td></tr>
                <tr><td><code>call-signal</code> statuses</td><td><code>declined</code> (recipient declined), <code>busy</code> (recipient already in a call/room/session), <code>cancelled</code> (caller cancelled before answer or timed out), <code>ended</code> (either side hung up). All are encrypted NIP-04 DMs.</td></tr>
              </tbody>
            </table>
          </div>

          <div class="callout callout-warn">
            <LockKeyhole :size="16" />
            <span>
              <strong>Call privacy &amp; online requirement.</strong> The call password is generated locally with
              <code class="inline-code">crypto.getRandomValues</code> and delivered only inside the NIP-04 encrypted DM;
              the call's kind-30069 offers use AES-256-GCM password encryption and are hidden from WebRTC rooms and
              <code class="inline-code">offers.list()</code>/<code class="inline-code">offers.rooms()</code>. The incoming
              call screen appears automatically only while the recipient's app is open/online and the invitation is
              fresh; offline recipients see the encrypted call invitation card in the Messenger thread instead. Like all
              NIP-04 DMs and private offers, relays can observe pubkeys, timestamps, hashtags, ciphertext sizes and
              timing metadata even though they cannot read the password, media or call signaling content.
            </span>
          </div>
        </section>

        <!-- ============================ PRICING ============================ -->
        <section id="pricing" class="doc-section">
          <h2><Bitcoin :size="20" /> Fiat pricing → BTC settlement</h2>
          <p>
            Sellers set product prices in <strong>EUR</strong>, <strong>USD</strong>, <strong>GBP</strong> or
            <strong>CHF</strong> (per product, with a default per store). Transfers are <strong>always in BTC</strong>:
            the UI displays the fiat price alongside an approximate BTC amount and satoshi value, computed from the
            current rate table (units of fiat per 1 BTC). Rates are fetched from CoinGecko in the background
            (<code class="inline-code">fx.refresh()</code> every 5 minutes) and fall back to conservative built-in
            rates when offline or rate-limited:
          </p>
          <div class="crypto-grid">
            <div class="crypto-card panel">
              <span class="crypto-label">EUR fallback</span>
              <strong>92,000 € / BTC</strong>
              <span>1 EUR = 1 / rate BTC</span>
            </div>
            <div class="crypto-card panel">
              <span class="crypto-label">USD fallback</span>
              <strong>100,000 $ / BTC</strong>
              <span>1 USD = 1 / rate BTC</span>
            </div>
            <div class="crypto-card panel">
              <span class="crypto-label">GBP fallback</span>
              <strong>78,000 £ / BTC</strong>
              <span>1 GBP = 1 / rate BTC</span>
            </div>
            <div class="crypto-card panel">
              <span class="crypto-label">CHF fallback</span>
              <strong>88,000 CHF / BTC</strong>
              <span>1 CHF = 1 / rate BTC</span>
            </div>
          </div>
          <CodeBlock :code="quickStore" language="js" title="Pricing, locking and cart via window.NostrWebRTC" />
          <ul class="doc-list">
            <li>
              <strong>Conversion helpers.</strong> <code class="inline-code">btcAmount(amount, currency)</code> = amount
              ÷ rate; <code class="inline-code">satsAmount = Math.round(btc × 1e8)</code>; <code class="inline-code">formatBtc</code>
              shows up to 8 decimals; <code class="inline-code">formatFiat</code> uses Intl.NumberFormat; the API returns
              both through <code class="inline-code">fx.convert()</code>.
            </li>
            <li>
              <strong>Payment destinations.</strong> A store has one payment method: <code class="inline-code">lnurl</code>
              (LNURL or Lightning address string; <code class="inline-code">lightning:&lt;value&gt;</code> URI) or
              <code class="inline-code">btc</code> (on-chain Bitcoin address; <code class="inline-code">bitcoin:&lt;address&gt;?amount=&lt;btc&gt;</code>
              URI via <code class="inline-code">paymentUri()</code>). The Cart and store detail display the destination
              with a copy button; the app never requests keys, creates invoices or broadcasts transactions.
            </li>
            <li>
              <strong>Rate drift.</strong> Displayed BTC amounts are approximate and depend on the client's local rate
              table at render time; the actual BTC amount due is whatever the buyer and seller agree and send. The order
              event stores no rate or BTC amount.
            </li>
            <li>
              <strong>Security.</strong> Only publish a public store if you are comfortable exposing your payment
              destination and catalog to everyone watching the hashtag. Use a private store for confidentiality, and
              still verify payment/delivery with the counterparty via messages before marking an order paid or handing
              over goods.
            </li>
          </ul>
        </section>

        <!-- ============================ PAYLOADS ============================ -->
        <section id="payloads" class="doc-section">
          <h2><Braces :size="20" /> Payload reference</h2>
          <p>
            Event <code class="inline-code">content</code> is JSON for public events and the encrypted envelope of that
            JSON for private events (private rooms, private stores and private store images). Direct messages carry
            NIP-04 ciphertext instead. All payloads carry <code class="inline-code">v: 1</code> and a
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
            P2P offers reserve ordered transceivers for the guest's outgoing media. The order is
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
            Live-location updates use <code class="inline-code">chat-location</code> JSON frames on the same channel and
            update a single map card per sender/session in place.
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

        <!-- ============================ ANDROID ============================ -->
        <section id="android" class="doc-section">
          <h2><Download :size="20" /> Android app &amp; APK download</h2>
          <p>
            Nostr Hall ships as a signed Android app (<code class="inline-code">com.nostrhall.app</code>) that bundles
            the exact same built web app inside the APK, so every feature — P2P WebRTC rooms, Stores, product catalog,
            OpenStreetMap pickers, Messenger, live location, calls and self-custodial escrow — works on Android with
            full native permission, file and download handling. The web app exposes a prominent
            <strong>Download Android APK</strong> button on the main page, an <strong>APK</strong> button in the top
            bar and a footer link; all point to the released APK asset in this GitHub repository:
            <a :href="ANDROID_APK_URL" class="text-link" target="_blank" rel="noopener">NostrHall-android.apk</a>.
            APKs are downloaded from GitHub Releases, never from GitHub Pages.
          </p>
          <p>
            <strong>Nostr Hall emblem:</strong> the adaptive launcher icon, splash screen, web favicon and top-bar brand
            mark all use the same descriptive emblem — a neon hall under P2P/Nostr broadcast arcs, with a chat bubble
            (Messenger + P2P rooms) and a Bitcoin coin (stores, product catalog + self-custodial escrow).
          </p>
          <p>
            <strong>Version {{ ANDROID_APP_VERSION }}</strong> · {{ ANDROID_APK_SIZE }} · {{ ANDROID_MIN_SDK }} ·
            signed release APK, published at
            <code class="inline-code">github.com/hdlopesrocha/nostr-webrtc/releases/download/v{{ ANDROID_APP_VERSION }}/NostrHall-android.apk</code>.
            Override the link at build time with <code class="inline-code">VITE_ANDROID_APK_URL</code>.
          </p>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Android capability</th><th>Implementation</th></tr>
              </thead>
              <tbody>
                <tr><td><strong>Bundled web app</strong></td><td>The Vite production build is synced into <code class="inline-code">android/app/src/main/assets/www</code> and served from the secure local origin <code class="inline-code">https://appassets.androidplatform.net/nostr-webrtc/</code> — WebCrypto, localStorage, Service APIs and WebRTC work without a web server; app updates are simply new APKs.</td></tr>
                <tr><td><strong>WebRTC media &amp; calls</strong></td><td>Chromium WebView provides <code class="inline-code">RTCPeerConnection</code>, camera/mic capture, screen/media and the data channel. Native <code class="inline-code">onPermissionRequest</code> handles runtime <code class="inline-code">CAMERA</code> + <code class="inline-code">RECORD_AUDIO</code> permissions and grants only the local app origin.</td></tr>
                <tr><td><strong>Geolocation &amp; live location</strong></td><td>Native <code class="inline-code">onGeolocationPermissionsShowPrompt</code> requests <code class="inline-code">ACCESS_FINE_LOCATION</code> / <code class="inline-code">ACCESS_COARSE_LOCATION</code> and forwards Android GPS fixes to <code class="inline-code">navigator.geolocation.watchPosition</code> for live chat and store maps.</td></tr>
                <tr><td><strong>Image &amp; file uploads</strong></td><td>Native <code class="inline-code">onShowFileChooser</code> opens the Android document picker (single or multiple selection) for store product images and host file uploads.</td></tr>
                <tr><td><strong>File downloads</strong></td><td>Guest file downloads use a native bridge (<code class="inline-code">window.NostrHallAndroid.beginDownload / appendDownloadChunk / finishDownload / abortDownload</code>) saving chunks to the device Downloads collection (API 29+) with a browser-style fallback; the web app's <code class="inline-code">triggerBrowserDownload</code> detects the bridge automatically.</td></tr>
                <tr><td><strong>Incoming call ringing &amp; notification actions</strong></td><td>When the web call watcher detects a fresh encrypted call invite, it calls <code class="inline-code">NostrHallAndroid.showIncomingCall(callId, callerName, media)</code>. Native code posts a high-importance <code class="inline-code">nostr_hall_calls</code> notification with <strong>Decline</strong> and <strong>Accept</strong> action buttons, a public lock-screen visibility, a <code class="inline-code">fullScreenIntent</code> that brings <code>MainActivity</code> over the lock screen (<code class="inline-code">showWhenLocked</code>/<code class="inline-code">turnScreenOn</code>), plus a looping audible call ringtone (bundled WAV via MediaPlayer, default ringtone fallback) and vibration. If the phone is in vibrate/silent mode or ring volume is zero it still rings audibly via the alarm stream (falling back to media volume). Tapping <strong>Accept</strong>/<strong>Decline</strong> cancels the alert and delivers <code class="inline-code">window.__nostrHallNativeCallAction('accept' | 'decline', callId)</code> into the existing call flow (joining the hidden room or sending the encrypted declined signal). Accepting, declining, timing out or hanging up calls <code class="inline-code">cancelIncomingCall</code> to stop ringing; permissions <code class="inline-code">POST_NOTIFICATIONS</code> (Android 13+), <code class="inline-code">USE_FULL_SCREEN_INTENT</code>, <code class="inline-code">VIBRATE</code> and <code class="inline-code">WAKE_LOCK</code> are declared.</td></tr>
                <tr><td><strong>Always-on background call listener</strong></td><td><code class="inline-code">CallListenerService</code> is a persistent <code class="inline-code">START_STICKY</code> foreground service (<code class="inline-code">dataSync</code> type, <code class="inline-code">stopWithTask=false</code>, ongoing “Listening for incoming calls” notification) that keeps a hidden WebView running the lightweight <code class="inline-code">?callListener=1</code> web mode. That mode starts only the Nostr identity + NIP-04 messenger subscription (no Vue UI or marketplace feeds), detects fresh <code class="inline-code">purpose:"call"</code> invites, forwards them to the native audible ringtone + full-screen notification bridge, replies <code class="inline-code">busy</code> to a second caller, and cancels the alert when the caller hangs up or the ring timeout ends. It mirrors identity/relay/hashtag edits from localStorage every 3s. The normal app asks the native shell to start the service after identity init; a <code class="inline-code">BOOT_COMPLETED</code> receiver restarts it after reboot once the app has been used. Permissions: <code class="inline-code">FOREGROUND_SERVICE</code>, <code class="inline-code">FOREGROUND_SERVICE_DATA_SYNC</code>, <code class="inline-code">RECEIVE_BOOT_COMPLETED</code>. On aggressive OEM battery managers, allow unrestricted background usage so the service is not killed.</td></tr>
                <tr><td><strong>Links, navigation &amp; UI</strong></td><td>External OpenStreetMap/explorer links open in the system browser; hardware Back navigates WebView history; the Nostr Hall emblem adaptive launcher icon + splash screen and dark system bars match the web favicon and brand mark. The APK itself is excluded from bundled assets so updates don't recursively grow the binary.</td></tr>
                <tr><td><strong>Build &amp; signing</strong></td><td>Gradle project in <code class="inline-code">android/</code> (Java, minSdk 26, compileSdk 35, targetSdk 34). Commands: <code class="inline-code">npm run android:apk</code> (build web + signed release + stage APK at <code class="inline-code">release/NostrHall-android.apk</code> for the GitHub Release workflow; it is not copied into the Pages build), or <code class="inline-code">npm run android:release</code> / <code class="inline-code">npm run android:debug</code>. Release signing reads git-ignored <code class="inline-code">android/keystore.properties</code> + <code class="inline-code">android/keystore/nostrhall-release.jks</code>.</td></tr>
              </tbody>
            </table>
          </div>
          <CodeBlock :code="androidBridgeSample" language="js" title="Native download bridge available inside the Android app" />
          <div class="callout">
            <Info :size="16" />
            <span>
              <strong>Install note.</strong> Sideloaded APKs require “Install unknown apps” permission on Android.
              The current release is self-signed; updates must be signed with the same keystore to install over an
              existing version. The in-app docs also work offline inside the APK, while Nostr relays, OpenStreetMap
              tiles and the self-escrow chain API still need network access.
            </span>
          </div>
        </section>

        <!-- ============================ RELEASES & VERSIONING ============================ -->
        <section id="releases" class="doc-section">
          <h2><Route :size="20" /> Releases, versions &amp; GitHub release protocol</h2>
          <p>
            Nostr Hall uses <strong>Semantic Versioning</strong> with a single source of truth:
            <code class="inline-code">package.json</code> → <code class="inline-code">version</code>. The current app
            version is <strong>v{{ ANDROID_APP_VERSION }}</strong>. Vite injects it as
            <code class="inline-code">__APP_VERSION__</code> into the web UI/footer and
            <code class="inline-code">window.NostrHall.version</code>; Gradle reads the same file for the Android
            <code class="inline-code">versionName</code> and <code class="inline-code">versionCode</code>
            (<code class="inline-code">MAJOR*10000 + MINOR*100 + PATCH</code>, e.g. 1.1.0 → 10100).
          </p>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Release element</th><th>Protocol / rule</th></tr>
              </thead>
              <tbody>
                <tr><td><strong>Version source</strong></td><td><code class="inline-code">package.json</code> + matching <code class="inline-code">package-lock.json</code> root version. Bump with <code class="inline-code">npm run version:patch / version:minor / version:major</code> or <code class="inline-code">node scripts/set-version.mjs X.Y.Z</code>; check with <code class="inline-code">npm run release:check</code>.</td></tr>
                <tr><td><strong>Tags</strong></td><td>Annotated immutable git tags <code class="inline-code">vX.Y.Z</code> (strict semver). Tag version must equal <code class="inline-code">package.json</code>. Never move, delete or reuse a published tag/version. Create with <code class="inline-code">npm run release:tag</code> (or <code class="inline-code">release:tag:push</code>), which requires a clean tree, matching lockfile and staged <code class="inline-code">release/NostrHall-android.apk</code>.</td></tr>
                <tr><td><strong>Android versionCode</strong></td><td><code class="inline-code">MAJOR*10000 + MINOR*100 + PATCH</code> derived automatically in <code class="inline-code">android/app/build.gradle</code>. Must strictly increase across releases so APKs update in place.</td></tr>
                <tr><td><strong>Local release build</strong></td><td><code class="inline-code">npm run typecheck &amp;&amp; npm test &amp;&amp; npm run build &amp;&amp; npm run test:e2e &amp;&amp; npm run android:apk</code>, commit the version bump + signed APK, push <code class="inline-code">main</code>, then push the <code class="inline-code">vX.Y.Z</code> tag. The APK is staged at <code class="inline-code">release/NostrHall-android.apk</code> and signed with the git-ignored local keystore (<code class="inline-code">scripts/gen-android-keystore.sh</code> creates one).</td></tr>
                <tr><td><strong>CI workflow</strong></td><td><code class="inline-code">.github/workflows/ci.yml</code> runs on pushes to <code class="inline-code">main</code>, pull requests and manual dispatch: web typecheck + unit tests + production build; Android debug build; Playwright E2E suite.</td></tr>
                <tr><td><strong>Release workflow</strong></td><td><code class="inline-code">.github/workflows/release.yml</code> triggers on pushed <code class="inline-code">v*.*.*</code> tags or manual <code class="inline-code">workflow_dispatch</code> with an existing tag. It validates tag==package version with <code class="inline-code">scripts/release-check.mjs</code>, runs typecheck/unit tests/web build, verifies the signed APK (<code class="inline-code">apksigner</code>) and that its <code class="inline-code">versionName</code> matches the tag (or rebuilds it when signing secrets are configured), packages assets, publishes the GitHub Release (the APK download source) and then deploys the web-only <code class="inline-code">dist</code> to the <code class="inline-code">gh-pages</code> branch.</td></tr>
                <tr><td><strong>Optional signing secrets</strong></td><td><code class="inline-code">ANDROID_KEYSTORE_BASE64</code>, <code class="inline-code">ANDROID_KEYSTORE_PASSWORD</code>, <code class="inline-code">ANDROID_KEY_ALIAS</code> (default <code class="inline-code">nostrhall</code>), <code class="inline-code">ANDROID_KEY_PASSWORD</code>. Without them the workflow releases the committed signed <code class="inline-code">release/NostrHall-android.apk</code> after verification. Secret keystore must be the same key as previous releases for update compatibility.</td></tr>
                <tr><td><strong>Release assets</strong></td><td><code class="inline-code">NostrHall-android.apk</code>, <code class="inline-code">NostrHall-web-vX.Y.Z.zip</code> (production <code class="inline-code">dist/</code>, no APK inside) and <code class="inline-code">SHA256SUMS.txt</code> attached to GitHub Release <code class="inline-code">Nostr Hall vX.Y.Z</code> (notes from <code class="inline-code">docs/releases/vX.Y.Z.md</code> or auto-generated). <strong>APKs are downloaded only from these GitHub Release assets</strong> via the version-matched URL <code class="inline-code">https://github.com/hdlopesrocha/nostr-webrtc/releases/download/vX.Y.Z/NostrHall-android.apk</code>; GitHub Pages hosts only the web app and no APK file.</td></tr>
                <tr><td><strong>Hotfix &amp; rollback</strong></td><td>Hotfix: bump <code class="inline-code">patch</code>, rebuild/verify APK, push higher tag. Never reuse tags/versionCode. Roll back Pages by running the Release workflow (<code class="inline-code">workflow_dispatch</code>) on the previous existing tag — tags stay immutable and newer Android versions remain newer. Full protocol: <a class="text-link" href="https://github.com/hdlopesrocha/nostr-webrtc/blob/main/docs/RELEASE_PROTOCOL.md" target="_blank" rel="noopener">docs/RELEASE_PROTOCOL.md</a>.</td></tr>
              </tbody>
            </table>
          </div>
          <div class="callout">
            <Info :size="16" />
            <span>
              <strong>GitHub Releases:</strong>
              <a class="text-link" href="https://github.com/hdlopesrocha/nostr-webrtc/releases" target="_blank" rel="noopener">
                github.com/hdlopesrocha/nostr-webrtc/releases
              </a>
              — every published release/APK/web bundle/checksums lives there. The live app is
              <a class="text-link" href="https://hdlopesrocha.github.io/nostr-webrtc/" target="_blank" rel="noopener">
                hdlopesrocha.github.io/nostr-webrtc
              </a>
              and the current Android download is the GitHub Release asset
              <a class="text-link" :href="ANDROID_APK_URL" target="_blank" rel="noopener">NostrHall-android.apk</a>.
            </span>
          </div>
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
                <tr><td>NIP-02</td><td>Kind-3 replaceable contact list with <code>p</code> tags (optional petname in the 4th element) for Messenger contacts.</td></tr>
                <tr><td>NIP-04</td><td>Kind-4 encrypted direct messages (<code>p</code> recipient, AES-256-CBC content with <code>?iv=</code>) used by Messenger, room/call invitations, encrypted call control signals and escrow request DMs.</td></tr>
                <tr><td>BIP-174 (PSBT) / BIP-143</td><td>Partially Signed Bitcoin Transactions exchanged as base64 inside escrow actions; native SegWit P2WSH 2-of-2 multisig escrow built with <code>@scure/btc-signer</code>.</td></tr>
              </tbody>
            </table>
          </div>

          <h3>Relay requirements</h3>
          <ul class="doc-list">
            <li>Store regular events (including immutable kind-1074 escrow actions) and parameterized replaceable events (kinds 30069, 30070, 30071, 30072, 30073) with <code class="inline-code">d</code>-tag replacement, plus replaceable kinds 3 and 0.</li>
            <li>Index tags used in filters: <code class="inline-code">t</code>, <code class="inline-code">p</code>, <code class="inline-code">e</code>, <code class="inline-code">a</code>, and <code class="inline-code">d</code> for on-demand store image queries (<code class="inline-code">#d</code>), and replaceable escrow contracts per author (<code class="inline-code">30073</code> + <code class="inline-code">d = orderId</code>).</li>
            <li>Store kind-3 contact lists and kind-4 direct messages and deliver them via <code class="inline-code">authors</code>, <code class="inline-code">#p</code> and <code class="inline-code">#t</code> filters.</li>
            <li>Forward ephemeral events (kind 20069) to live subscriptions without storing them.</li>
            <li>Process kind-5 deletions for same-author events (offers, answers, stores, images, orders) and honor <code class="inline-code">expiration</code> tags where possible.</li>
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
            <li>Store and Messenger caches live in <code class="inline-code">localStorage</code>: <code class="inline-code">nw.v1.store.draft.&lt;pubkey&gt;</code> (payload, images, password for own private auto-unlock), <code class="inline-code">nw.v1.cart.meta.&lt;pubkey&gt;</code> (product snapshot fallback), <code class="inline-code">nw.v1.contacts.&lt;pubkey&gt;</code>, <code class="inline-code">nw.v1.messenger.read.&lt;pubkey&gt;</code> and <code class="inline-code">nw.v1.geo.user</code> (the reader's chosen reference location for distance sorting; never published). Treat the browser profile as the trust boundary. Orders and public stores (including categories, product timestamps and GPS location) are visible on relays; private store content and NIP-04 DM content are not readable without the password or the private keys. Escrow Bitcoin keys and the default self-custodial wallet are deterministically derived from the Nostr secret key and order id — anyone who obtains the nsec can also derive those Bitcoin keys, so protect the nsec accordingly. Escrow contract/action events (kinds 30073/1074) are public plaintext JSON.</li>
            <li>Store GPS coordinates and live location are sensitive: a public store's <code class="inline-code">location</code> is plaintext on relays (use a private encrypted store if the location should not be public), while live-location updates are encrypted NIP-04 DMs whose timing/metadata stays visible to relays and are retained as encrypted DMs. Geolocation requires browser permission; OpenStreetMap tiles and Nominatim place search contact third-party servers with your IP and viewed/search area. Never enter a home/work location you do not want exposed; use a coarse label or a nearby public point for stores that need distance sorting.</li>
            <li>Self escrow (2-of-2 P2WSH multisig) has <strong>no third-party custodian or arbitrator, no timeout/CSV refund path, and no platform recovery</strong>. Release/refund require both buyer and seller signatures via PSBT exchange; an unresponsive party or lost key can leave funds locked indefinitely. Fixed fee is 1,000 sats by default and outputs must exceed dust; the chain API (Esplora) sees addresses, UTXO queries and broadcasts; broadcasting raw transactions is irreversible. Verify contract terms, escrow address, network, amount, fee and payout/refund addresses before sending BTC; use testnet for experiments.</li>
            <li>Community reports (NIP-56 kind 1984) are public, immutable plaintext events. Nostr Hall hides reported stores/products by deterministic client rules (self-report immediate, <code class="inline-code">reportThreshold</code> unique reporters default 2, or stale store + <code class="inline-code">seller_inactive</code> after <code class="inline-code">staleDays</code> default 30). Hiding is client-side: relays still hold the reported store/product events and only their authors can publish accepted kind-5 deletions. Permissionless identities allow Sybil reports in theory; use trusted relays or local moderation for stronger guarantees, and avoid putting private information in report notes.</li>
            <li>Orders are buyer-authored and unauthenticated reservations: anyone can publish an order naming any store/product, and no funds move in-app. Verify payment and delivery with the counterparty (for example via encrypted Nostr messages) before fulfilling. Store owners must keep their hosting tab open for public rooms; guest invitations require the seller's host tab to remain online while the buyer joins.</li>
            <li>Room and call invitation passwords are generated with <code class="inline-code">crypto.getRandomValues</code> (24 chars, ≈144 bits) and delivered inside NIP-04 encrypted DMs. Anyone who obtains the DM plaintext (the invited buyer/contact, or anyone with the relevant secret key) can join while an offer slot is open; private offers still expire via NIP-40 if the host disappears. Private rooms — including call-mode rooms — are hidden from the WebRTC rooms UI/API, but relays still see their encrypted kind-30069 offer events (author, offer id, timing, ciphertext size) and encrypted DM/call-signal metadata — hiding is at the app/UI/API layer, not relay-level invisibility. Call mode rings only while the recipient's app is online and the call invite is within <code class="inline-code">callRingTimeoutMs</code>; stale stored invites are ignored.</li>
          </ul>
        </section>

        <footer class="docs-foot">
          <CircleCheck :size="15" />
          <span>
            Nostr Hall protocol <code class="inline-code">nostr-webrtc/1</code> · event kinds 30069 / 1069 / 20069 / 5 /
            30070 / 30071 / 30072 / 3 / 4 / 30073 / 1074 / 1984 · source lives in
            <code class="inline-code">src/lib/protocol.ts</code>, <code class="inline-code">storeProtocol.ts</code>,
            <code class="inline-code">catalog.ts</code>, <code class="inline-code">geo.ts</code>,
            <code class="inline-code">reportProtocol.ts</code>, <code class="inline-code">reportService.ts</code>,
            <code class="inline-code">version.ts</code>, <code class="inline-code">escrowProtocol.ts</code>, <code class="inline-code">messengerProtocol.ts</code>,
            <code class="inline-code">liveLocation.ts</code>, <code class="inline-code">hostRoom.ts</code> and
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
