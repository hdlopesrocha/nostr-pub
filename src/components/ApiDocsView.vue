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
  Gamepad2,
  Globe,
  Hash,
  Heart,
  Image,
  Info,
  KeyRound,
  Layers,
  LockKeyhole,
  MapPin,
  MessagesSquare,
  Mic,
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
import { ANDROID_APK_SIZE, ANDROID_APP_VERSION, ANDROID_MIN_SDK } from '../lib/appLinks'
import {
  androidApkDownloadUrl,
  androidApkDownloadVersion,
  showAndroidApkDownload,
} from '../lib/androidUpdate'

const androidApkFileName = computed(() => `NostrHall-v${androidApkDownloadVersion.value}.apk`)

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
  { id: 'escrow', label: '2-of-3 Bitcoin escrow & arbitration' },
  { id: 'messenger-events', label: 'Your Mates & DMs · kind 3 / 4 / 17' },
  { id: 'social-nostr', label: 'Social feeds, NIP-17, relays & zaps' },
  { id: 'live-location', label: 'Live location in chat' },
  { id: 'dating', label: 'Dating · ZK, E2E & moderation' },
  { id: 'games', label: 'Games · Chess, Damas, Sueca & Moedinha' },
  { id: 'moderation', label: 'Platform moderation & governance' },
  { id: 'invites', label: 'Pub invites & Public Pubs' },
  { id: 'audio-conversations', label: 'Post audio & P2P relay tree' },
  { id: 'donations', label: 'Post donations · kind 30080' },
  { id: 'calls', label: 'Call mode' },
  { id: 'pricing', label: 'Fiat pricing → BTC' },
  { id: 'payloads', label: 'Payload reference' },
  { id: 'encryption', label: 'Encryption' },
  { id: 'flow', label: 'Connection flow' },
  { id: 'modes', label: 'Pub modes' },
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

// WebRTC rooms lists PUBLIC rooms only — Private Pubs are invite-only and never shown here.
const room = nw.offers.rooms().find(r => !r.isMine)          // one entry per public room (open slots grouped)
const session = await nw.joinRoom(room.key, {               // picks a free slot; retries if it was just taken
  name: 'Bob',
  tracks: { mic: true, cam: true, screen: false },
})
// nw.offers.list() returns every public single-use slot; Private Pubs are resolved internally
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

const quickPrivate = `// Host — Private Pubs are invite-only and never listed in Pubs Open Now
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


const quickStore = `// Nostr Pub: stores, categories, OSM location, images, orders/cart — all on relays
const nw = window.NostrPub ?? window.NostrHall ?? window.NostrWebRTC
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

const quickCatalog = `// Nostr Pub product catalog: search all stores, categories, recent or distance sorting
const nw = window.NostrPub ?? window.NostrHall ?? window.NostrWebRTC
const all = nw.stores.products()                       // public + unlocked stores
console.log(nw.stores.categories())                    // [{ category: 'Electronics', count: 2 }, …]
const bikes = nw.stores.products({
  query: 'bike', category: 'Sports', sort: 'distance', lat: 52.52, lng: 13.405,
})
console.log(bikes[0].distanceKm, bikes[0].storeLocation)   // km from the reference point (null if store has no GPS)
// In the UI open the Products tab: search, category chips, “Most recent” / “Nearest to me”,
// “Use my location” or manual lat/lng, persisted in localStorage nw.v1.geo.user.`

const quickLocation = `// Live location sharing inside encrypted Messenger chat — both peers can share at once
const nw = window.NostrPub ?? window.NostrHall ?? window.NostrWebRTC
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
const nw = window.NostrPub ?? window.NostrHall ?? window.NostrWebRTC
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

const quickEscrow = `// Non-custodial 2-of-3 Bitcoin escrow (buyer + seller + independent arbitrator)
// + persistent multi-seller cart / immutable order checkout / real-time tracking.
const nw = window.NostrWebRTC
nw.cart.add({ storeAddress: storeAddress, productId: 'prd-1', quantity: 2 })
const totals = nw.cart.totals()                 // integer minor units + integer sats
const arb = (await nw.arbitrators.fetchProfile('npub1…arbitrator…'))
const { orders } = await nw.orders.checkout({
  buyerName: 'Buyer', shipping: null, arbitrator: arb, network: 'testnet',
  confirmationTarget: 1, minerFeeSats: 1000,
})
const orderId = orders[0].orderId

// 1) Seller accepts immutable order snapshot -> proposes kind-30073 v2 2-of-3 contract.
//    Buyer and arbitrator co-sign identical terms: OP_2 <buyer> <seller> <arbitrator> OP_3 CHECKMULTISIG.
await nw.escrow.acceptOrder(orderId, { payoutAddress: 'tb1q…seller payout…' })
await nw.escrow.sign(orderId)

// 2) Buyer funds the escrow address; verification checks outputs + confirmations on-chain.
const verification = await nw.escrow.verifyDeposit(orderId)
const record = await nw.escrow.confirmFunding(orderId)
console.log(verification, record.status, record.contract?.amountSats, record.contract?.arbitratorFeeSats)

// 3) Seller ships/marks delivered; buyer signs release PSBT; second participant co-signs/broadcasts.
await nw.escrow.markDelivered(orderId)
await nw.escrow.createRelease(orderId)
await nw.escrow.finalizeRelease(orderId)

// Disputes / arbitration (evidence stays encrypted in kind-4 DMs):
// await nw.disputes.open(orderId, 'damaged', 'private details')
// await nw.disputes.accept(orderId)
// await nw.disputes.decide(orderId, 'refund', 'short public rationale')
// Payments tracker: nw.payments.get(orderId) / nw.payments.refresh(orderId)
// Recovery: 2-of-3 only — no unilateral timelock path exists. Buyer+seller can cooperate
// if arbitrator disappears; either party+arbitrator can resolve if one party disappears;
// with two missing participants funds remain unspent indefinitely.`

const quickMessenger = `// NIP-17 default direct messages (legacy NIP-04 still readable), contacts & Pub invitations
const nw = window.NostrWebRTC
const bob = 'npub1…'                       // buyer npub or 64-char hex pubkey

await nw.messenger.addContact(bob, 'Bob Buyer')              // canonical NIP-02 kind 3 follow/contact list
await nw.messenger.sendMessage(bob, 'Your order is ready for BTC payment.') // NIP-17 kind-1059 gift wraps (recipient + sender copy)
// Explicit legacy NIP-04 transport (also used for structured app control DMs):
await nw.messenger.sendMessage(bob, 'Legacy note', { transport: 'nip4' })
// NIP-17 reply / file message (file requires a configured Blossom upload server):
await nw.messenger.sendMessage(bob, 'Replying via NIP-17', { replyTo: 'rumorId…' })
// await nw.messenger.sendFileMessage(bob, { url: 'https://blossom.example/<sha256>', mime: 'image/png', size: 1234 })

// Invite buyer to a private WebRTC room: strong password generated automatically,
// sent inside a legacy-compatible NIP-04 encrypted DM (kind 4). Creates a room if you are idle.
const { invite, reusedRoom } = await nw.messenger.inviteToRoom(bob, {
  title: 'Order handoff', mode: 'duplex', poolSize: 2,
})
console.log(invite.password, invite.roomKey, reusedRoom)

// Buyer side: accept the invite from the received message (decrypts offer with invite.password)
const threads = await nw.messenger.messages(invite.hostPubkey)
const inviteMsg = threads.find(m => m.kind === 'invite')
const session = await nw.messenger.acceptInvite(inviteMsg.invite, { name: 'Bob' })
session.on('connected', () => console.log('joined private room from Nostr invite'))`

const quickSocial = `// Interoperable social client: Subscriptions is the default feed; Global is an explicit opt-in tab.
// Standard kind-1 feeds/search/lists need no app hashtag.
const nw = window.NostrWebRTC

console.log(nw.social.activeFeed(), nw.social.feedState())        // 'global' | 'following' + counts/loading
await nw.social.refreshGlobal()                                   // kind-1 notes from read relays (no #t required)
await nw.social.setActiveFeed('following')                        // canonical NIP-02 kind-3 authors + NIP-65 discovery
await nw.social.loadOlder('following')                            // independent until/limit pagination cursor

const post = await nw.social.publish({ title: 'Hello', body: 'Standard kind-1 note', hashtags: ['nostr'] })
// Global public notes are hidden by default — switch explicitly to inspect them:
await nw.social.setActiveFeed('global'); console.log(nw.social.globalFeed().length)
await nw.social.reply(post.eventId, { body: 'NIP-10 reply' })     // marked root/reply e + p tags
await nw.social.react(post.eventId, '🔥', { targetAuthor: post.payload.authorPubkey, targetKind: 1 }) // NIP-25
await nw.social.repost(post.eventId, { authorPubkey: post.payload.authorPubkey })                     // NIP-18
const results = await nw.search.query('nostr')                    // local + NIP-19/05 + NIP-50 when advertised
console.log(results.sources, results.posts.length, results.warnings)

// Profile, NIP-05, follow graph & NIP-51 lists
const profile = await nw.profile.fetch(post.payload.authorPubkey)
const verified = await nw.profile.verifyNip05(profile?.nip05 ?? '', post.payload.authorPubkey)
await nw.profile.follow(post.payload.authorPubkey, 'Alice')       // canonical NIP-02 kind 3
await nw.lists.bookmark(post.eventId)                             // NIP-51 kind 10003
await nw.lists.pin(post.eventId, post.payload.authorPubkey)       // own notes only, kind 10001
await nw.lists.mutePubkey('…')                                    // kind 10000 (public or { private: true })

// NIP-23 articles, NIP-57 zaps, Blossom/NIP-98 media, NIP-65/10050 relay lists
const article = await nw.articles.publish({ title: 'Interop notes', content: 'Long-form body' })
const zap = await nw.zaps.createInvoice({ recipientPubkey: post.payload.authorPubkey, amountSats: 21, eventId: post.eventId })
await nw.relays.nip65.publish()
await nw.relays.dm.publish(['wss://inbox.example'])
await nw.blossom.setServers(['https://blossom.example'])

// Signer interoperability (explicit actions; local identity is preserved)
const ncryptsec = nw.identity.exportNcryptsec('correct horse battery staple')  // NIP-49 export
// await nw.identity.connectNip07()                                // public-event signing only; NIP-17/DMs need local key
console.log(article.identifier, zap.invoice, ncryptsec.slice(0, 10) + '…', verified.status)`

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

const quickAudio = `// Post-linked live audio conversation: encrypted P2P relay tree, speaker permissions, PTT/VAD
const nw = window.NostrPub

// Creator starts metadata (kind 30079) linked to a post; password is never published:
const room = await nw.audio.createRoom({
  postEventId: post.eventId,
  policy: 'password+moderator',     // 'open' | 'password' | 'moderator' | 'password+moderator'
  password: 'a-strong-speaking-password',
  recordingPolicy: 'host-and-moderators', // 'host-and-moderators' | 'host-only' | 'disabled'
})
// Listeners join without a password; microphone stays disabled until explicitly enabled.
await nw.audio.join(room.conversationId, { name: 'Bob' })

// Listener proves knowledge of the speaking password by signing a request with the PBKDF2-derived key:
await nw.audio.requestToSpeak('a-strong-speaking-password')

// Creator/moderator approves (or full policy session updates/removals):
await nw.audio.approveSpeak(requestId)
await nw.audio.enableMicrophone()              // local capture only; not transmitting yet
await nw.audio.pushToTalkStart()               // hold to talk: sends encrypted frames over the relay tree
await nw.audio.pushToTalkStop()                // stops transmission immediately
await nw.audio.enableVoiceDetection()          // optional local VAD with attack/hangover hysteresis
await nw.audio.enableCamera()                  // encrypted JPEG video frames (speakers only)
await nw.audio.disableCamera()
await nw.audio.enableScreenShare()             // getDisplayMedia screenshot frames, encrypted like audio
await nw.audio.disableScreenShare()
await nw.audio.updateRoom(room.conversationId, { policy: 'moderator', recordingPolicy: 'host-only' })
await nw.audio.revokeSpeaker(listenerPubkey)
await nw.audio.endRoom(room.conversationId)
const snap = nw.audio.current()
console.log(snap?.topology)                    // root, parent, children, neighbor connections, depth
console.log(snap?.participants)                // role, speaking (PCM RMS), levelDb, micEnabled, cameraEnabled, screenSharing, connection
console.log(snap?.cameraEnabled, snap?.screenSharing, snap?.cameraError, snap?.screenError)
console.log(snap?.recording, snap?.canRecord)  // active announced recording + recording policy predicate

// Live audio is NOT sent over Nostr: kind 20070 carries ephemeral presence/metrics, kind 1075 carries
// signed permission/moderation events, and kind 20069 carries NIP-04 encrypted WebRTC signaling. Audio
// frames are AES-256-GCM encrypted end-to-end inside WebRTC data channels; relays forward ciphertext.
// Camera/screen frames use version-2 chunked encrypted JPEG packets over the same data channels/tree.
// Recording is an optional local client capability (ConversationRecorder + panel UI): it mixes local +
// decrypted remote PCM once, announces recording-start/stop via kind 1075 and exports real MP4
// (MediaRecorder video/mp4 + 1280x720 canvas composition, ISO-BMFF ftyp checked). See #/developers.`

const quickDating = `// Privacy-first Dating — same Nostr identity, relays and Messenger DMs (no server/account)
const nw = window.NostrPub

// Profiles: DOB stays in NIP-44 self-encrypted state; a real secp256k1 ZK 18+ proof is published.
await nw.dating.saveProfile({
  displayName: 'Alice',
  dateOfBirth: '1990-04-02',          // never published in clear; only ZK proof + card fields
  bio: 'Loves music and hiking',
  locationLabel: 'Berlin, DE',
  approxLocation: { lat: 52.5, lng: 13.4 }, // coarsened to ~11 km before publishing
  interests: ['music', 'hiking'],
  visibility: 'discoverable',
  fieldVisibility: { age: true, location: true, bio: true, interests: true, personalInfo: false },
})
const photo = await nw.dating.addPhoto(file, 'matches') // re-encoded, metadata stripped, AES-GCM chunks

// Discovery, filtering (age / location / languages / hobbies / lifestyle / geo / 3 interest modes)
const page = nw.dating.discover({ query: 'hiking', limit: 12 })
console.log(page.items.map(i => [i.card.displayName, i.compatibility.score]))

// Love is private even from the recipient until mutual: pairwise tag + RFC 9497 OPRF PSI
// over anonymous NIP-59 gift wraps (no Dating profile or kind-0 metadata required).
const like = await nw.dating.like(otherPubkey) // { matched, match, likeId } (existing active match only)
if (like.matched) {
  const matchId = like.match.matchId
  await nw.dating.sendMessage(matchId, 'Hello — double-encrypted match message')
  await nw.dating.rotateMatchKey(matchId)   // epoch+1 for future match messages
  // await nw.dating.unmatch(matchId); await nw.dating.block(otherPubkey)
}
// A new mutual match arrives asynchronously after OPRF token confirm + signed ack; only the two participants see it.
// Withdrawing a unilateral Love sends nothing; withdrawing an active matched Love ends that match.
// await nw.dating.unlike(otherPubkey)
// nw.dating.outgoingLoves() // private active outgoing Love list
// incomingLikes()/receivedLoves()/receivedLovesCount() are deprecated privacy stubs returning []/[]/0

// Reports are sealed to active moderators/governance roots; evidence images encrypted in chunks.
const { reportId } = await nw.dating.submitReport({
  targetPubkey: otherPubkey, category: 'harassment', description: 'What happened',
  matchId, selectedMessageIds: [], evidenceFiles: [],
})

// Moderation is authorized against root-signed governance (kind 30095) and logged as kind 1076.
// Governance root configures moderators; protected APIs re-check the current role on every call.
nw.dating.configureGovernanceRoots([rootPubkey])
await nw.dating.moderation.addModerator(moderatorPubkey)
const cases = await nw.dating.moderation.cases({ open: true })
await nw.dating.moderation.moderate({ action: 'suspend', reportId, targetPubkey: otherPubkey,
  reason: 'Policy violation', durationHours: 24 })
await nw.dating.moderation.removeModerator(moderatorPubkey) // immediate demotion
// Appeals: submitAppeal() -> moderator claimAppeal()/reviewAppeal(upheld|overturned|modified)
`

const quickGames = `// Nostr-native games platform (nostr-pub-games/1) — relays are the only transport/persistence
const nw = window.NostrPub

// Kind 30100 lobby + kind 1080 signed actions; no game server or P2P state channel.
const chess = await nw.games.createGame({
  gameType: 'chess', title: 'Friday chess', visibility: 'public', maxPlayers: 2,
  spectatorPolicy: 'allowed', timeControl: { initialMs: 300000, incrementMs: 0 },
})
const invite = await nw.games.invitePlayer(chess.gameId, friendNpub, { message: 'Come play' })
await nw.games.joinGame(chess.gameId, { invitationId: invite.inviteId }) // private joins use invite id
await nw.games.readyGame(chess.gameId, true)                            // all ready -> active
await nw.games.submitChessMove(chess.gameId, { from: 'e2', to: 'e4' })
const state = await nw.games.getGameState(chess.gameId)                 // deterministic state + summary/history
console.log(state.lastStateHash, nw.games.getGameHistory(chess.gameId).actions)

// Four-player Sueca: dealer publishes Merkle roots; each hand travels only in NIP-44/NIP-59 wraps.
const sueca = await nw.games.createGame({ gameType: 'sueca', title: 'Sueca night', visibility: 'public' })
await nw.games.dealSueca(sueca.gameId)                                  // current dealer only
const legalCard = nw.games.suecaLegalCards(sueca.gameId)[0]
await nw.games.submitSuecaCard(sueca.gameId, legalCard)                 // salt + Merkle proof in action

// Moedinha (ruleset v2): first round 1-3 coins, later rounds 0-3; private coin/guess wraps + atomic reveal.
const coin = await nw.games.createGame({ gameType: 'moedinha', title: 'Moedinha', maxPlayers: 3 })
await nw.games.coinCommit(coin.gameId, 2)                               // self-wrapped secret + public salted commitment only
await nw.games.coinGuess(coin.gameId, 5)                                // private active-participant wraps + public salted commitment
console.log(nw.games.coinGuessAvailability(coin.gameId))               // unavailable totals (active participants only)
await nw.games.coinReveal(coin.gameId)                                  // best-effort trigger; clients auto-publish one atomic reveal
console.log(nw.games.coinRevealStatus(coin.gameId))                    // { ready, missing[] } disclosure readiness
// Exact guessers immediately secure 1st/2nd/... place and leave active play; last two play first-to-3 final duel:
// series winner finishes penultimate (N-1), loser last (N); full ranking/history shareable through Nostr.
await nw.games.shareResult(coin.gameId)                                 // publish complete final standings note
console.log(nw.games.getRules('moedinha'), nw.games.getAvailableGameTypes())

// Discovery/spectating/history/rematch/share: listGames({ view: 'discover' | 'global' | 'following' | 'mine' |
// 'invitations' | 'active' | 'spectating' | 'history', gameType?, status?, ruleset?, availableOnly? })
// watchGame/unwatchGame, acceptInvitation/declineInvitation/revokeInvitation, resign, drawOffer/drawAccept/drawDecline,
// requestRematch, shareReference, shareToSocial
`

const quickModeration = `// Unified platform moderation & governance — ordinary decisions are 1-of-N,
// escrow/dispute decisions use a ceil(N/2) approval quorum. No backend server.
const nw = window.NostrPub

// Trust anchor: configured roots sign governance (kind 30095). Explicitly empty roots enable
// deterministic first-run open bootstrap, which closes once an active moderator exists.
nw.moderation.configureGovernanceRoots([rootPubkey])
// await nw.moderation.bootstrapFirstModerator(firstModeratorPubkey) // setup mode only
await nw.moderation.addModerator(moderatorPubkey, ['posts', 'products'])
console.log(nw.moderation.status()) // { setupMode, bootstrapAuthority, appointedModerators, myScopes, ... }

// Confidential sealed report (kind 30094 envelope + optional encrypted evidence chunks 30098)
const { reportId } = await nw.moderation.submitReport({
  targetType: 'product', storeAddress, productId: 'prd-1', targetPubkey: sellerPubkey,
  category: 'counterfeit', description: 'What happened', context: 'Where', evidenceFiles: [],
})
const cases = await nw.moderation.cases({ targetType: 'product', open: true }) // moderator-only

// Ordinary 1-of-N moderation: one active moderator with matching scope finalizes (kind 1076)
await nw.moderation.rejectProduct(storeAddress, 'prd-1', 'Policy reason')
await nw.moderation.editProduct(storeAddress, 'prd-1', { name: 'Corrected name' }, 'Audited correction')
await nw.moderation.rejectPost(postId, 'Policy reason')
await nw.moderation.banStorePublisher(sellerPubkey, storeAddress, { reason: 'Repeated listing abuse', durationHours: 72 })
console.log(nw.moderation.checkStorePublish(storeAddress, sellerPubkey)) // { allowed, storeBan, profileEnforcement }
await nw.moderation.unbanStorePublisher(sellerPubkey, storeAddress, 'Lifted after review')

// Platform profile action: hides posts/stores/Dating and blocks publishing without deleting identity
await nw.moderation.moderate({ action: 'remove', targetType: 'profile', targetId: otherPubkey, reason: 'Policy reason' })
// Dating-scope actions stay Dating-only; profile removal does NOT grant access to private match data.

// Escrow/dispute governance quorum: required = ceil(N/2) active moderators with scope
const q = nw.moderation.disputeQuorum(orderId, 'dispute') // eligibleModerators, requiredApprovals, counts, finalized
await nw.moderation.approveDispute(orderId, 'release', 'Reason') // duplicate/conflict/removed approvals rejected or excluded
console.log(nw.moderation.auditLog(), nw.moderation.governanceAuditLog())
`

const quickDonations = `// Post-linked Bitcoin donations (kind 30080): totals count only chain-verified confirmed payments
const nw = window.NostrPub

// Post author configures a donation address (can also be embedded in the post with constructor input donation:{address,network}):
await nw.donations.setConfig(post.eventId, { address: 'bc1q…youraddress…', network: 'mainnet' })

// Donor creates a pending request; no payment is claimed yet:
const donation = await nw.donations.create({ postEventId: post.eventId, amountSats: 21000, donorName: 'BitcoinFan' })

// After broadcasting the on-chain payment, the donor attaches the txid. The service verifies the
// transaction output script/amount/confirmations against the configured Esplora provider:
await nw.donations.attachPayment(donation.payload.donationId, '<64-char-bitcoin-txid>')

// Pending/detected/failed/expired donations never count in summary.totalSats:
console.log(nw.donations.summary(post.eventId))  // { totalSats, count, pendingCount, recent }
console.log(nw.donations.forPost(post.eventId))`

const filterSamples = `// A) Proprietary Nostr Pub events are isolated by the configurable app hashtag (default "nostr-pub").

// 1. Offer feed + legacy deletions (subscribed together in one REQ per relay)
{ kinds: [30069], "#t": ["nostr-pub"] }
{ kinds: [5],    "#t": ["nostr-pub"] }

// 2. Host: answers and renegotiation signals addressed to it
{ kinds: [1069], "#t": ["nostr-pub"], "#p": [hostPubkey] }
{ kinds: [20069], "#t": ["nostr-pub"], "#p": [hostPubkey] }

// 3. Guest: renegotiation signals addressed to it
{ kinds: [20069], "#t": ["nostr-pub"], "#p": [guestPubkey] }

// 4. Stores, images, orders and audio metadata/control
{ kinds: [30070, 30071, 30072, 30079], "#t": ["nostr-pub"] }
{ kinds: [30070, 30071, 30072], authors: [sellerPubkey] }   // one-shot image fetch with "#d": [imageIds]
{ kinds: [1075, 20070], "#t": ["nostr-pub"], "#conv": [conversationId] }

// 5. Seller public room linked to a store (filter client-side by RoomGroup.storeId)
{ kinds: [30069], "#t": ["nostr-pub"] }                  // + tags ["t","store-room"], ["store", storeId]

// B) Standard social / NIP interoperability reads do NOT filter on the app hashtag.

// 6. Subscriptions (default following feed) uses canonical NIP-02 kind-3 authors; Global is explicit opt-in
{ kinds: [1], authors: [followedPubkeyA, followedPubkeyB, …], limit: 40 }  // batched by FeedService
{ kinds: [1], limit: 40 }                                                 // only while Global tab is selected/refreshed
{ kinds: [5], limit: 100 }                                                 // NIP-09 deletions checked by author

// 7. Profiles, follow graph, reactions, reposts and threads
{ kinds: [0], authors: [pubkeyA, pubkeyB, …], limit: 80 }
{ kinds: [3], authors: [myPubkey] }                  // own canonical NIP-02 follow list
{ kinds: [3], "#p": [myPubkey], limit: 250 }         // follower index
{ kinds: [6, 7, 16], "#e": [eventId] }               // reposts and reactions for a post
{ kinds: [1], "#e": [eventId], limit: 100 }          // NIP-10 thread replies

// 8. Messenger: NIP-17 gift wraps + legacy kind-4 DMs + canonical contacts
{ kinds: [1059], "#p": [myPubkey], limit: 250 }
{ kinds: [4], "#p": [myPubkey], limit: 200 }
{ kinds: [4], authors: [myPubkey], limit: 200 }
{ kinds: [3], authors: [myPubkey], limit: 5 }

// 9. NIP-51 lists, NIP-65/10050 relay lists, NIP-23 articles and NIP-57 receipts
{ kinds: [10000, 10001, 10003, 30000], authors: [myPubkey], limit: 30 }
{ kinds: [10002], authors: [pubkey], limit: 3 }
{ kinds: [10050], authors: [peerPubkey], limit: 3 }
{ kinds: [30023], authors: [pubkey], limit: 20 }
{ kinds: [9735], limit: 250 }                        // receipts validated before showing confirmed sats

// 10. Search (NIP-50 only on relays advertising supported_nips containing 50 via NIP-11)
{ kinds: [1, 30023, 0], search: "interoperable relays", limit: 40 }

// 11. Games: public lobbies, one game's signed action chain, and encrypted game wraps
{ kinds: [30100], "#t": ["nostr-pub"] }
{ kinds: [1080], "#g": [gameId] }
{ kinds: [1080], "#t": ["nostr-pub", "nostr-pub-game-action"], limit: 250 }
{ kinds: [1059], "#p": [myPubkey], limit: 250 }   // also carries private game invitations/hands`

const offerTags = `[
  ["d", "9f2c41ab77e0d3c5-s4"],          // offerId — addressable event identifier
  ["t", "nostr-pub"],                  // app hashtag — the global filter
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
  "hashtag": "nostr-pub",
  "hostName": "Alice",
  "caps": { "audio": true, "video": true, "data": true },
  "guestSlots": ["mic", "cam", "screen"],
  "sdp": { "type": "offer", "sdp": "v=0\\r\\no=- 4611731400430051336 2 IN IP4 ..." },
  "createdAt": 1766000000000
}`

const offerPrivateTags = `[
  ["d", "9f2c41ab77e0d3c5-s4"],
  ["t", "nostr-pub"],
  ["t", "webrtc-offer"],
  ["t", "webrtc-private"],                // no mode, title, caps or host name in tags
  ["expiration", "1766000150"],
  ["client", "nostr-webrtc-vue/1.0.0"]
]
// content = {"v":1,"alg":"AES-256-GCM","kdf":"PBKDF2-SHA-256","iter":210000,"salt":"…","iv":"…","ct":"…"}`

const answerTags = `[
  ["t", "nostr-pub"],                  // same app hashtag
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
  "hashtag": "nostr-pub",
  "name": "Bob",
  "sdp": { "type": "answer", "sdp": "v=0\\r\\no=- 2056203188456076256 2 IN IP4 ..." },
  "createdAt": 1766000005000
}`

const signalTags = `// kind 20069 — ephemeral, never stored by relays
[
  ["t", "nostr-pub"],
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
    ["t", "nostr-pub"]
  ],
  "content": "Offer consumed"
}

// Guest deletes its own answer once the peer connection is "connected" (or on leave/failure)
{
  "kind": 5,
  "tags": [["e", "<answerEventId>"], ["k", "1069"], ["t", "nostr-pub"]],
  "content": "Answer consumed — peer connected"
}

// Host closes the room: one deletion request for every remaining open slot
{
  "kind": 5,
  "tags": [
    ["e", "<offerEventId-s4>"], ["a", "30069:<hostPubkey>:<roomId>-s4"],
    ["e", "<offerEventId-s5>"], ["a", "30069:<hostPubkey>:<roomId>-s5"],
    ["k", "30069"], ["t", "nostr-pub"]
  ],
  "content": "Room closed"
}`

const androidBridgeSample = `// Inside the Nostr Pub Android WebView these globals are injected natively:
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
    ["t", "nostr-pub"], ["t", "nostr-hall-report"],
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
  ["t", "nostr-pub"],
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
    ["t", "nostr-pub"],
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
    ["t", "nostr-pub"],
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

const contactSample = `// Canonical contact / follow list — NIP-02 kind 3 (replaceable per author)
{
  kind: 3,
  tags: [
    ["t", "nostr-pub"],                     // legacy app tag kept for older Nostr Pub clients; not required to read
    ["p", "<bobPubkey>", "", "Bob Buyer"],  // 4th element = optional petname
    ["p", "<carolPubkey>"],                 // no petname
    ["client", "nostr-webrtc-vue/1.0.0"]
  ],
  content: ""                               // preserved relay-map / unknown content on updates
}
// Shared by the Social Subscriptions feed (default) and Messenger contacts.
// Unknown tags/content are preserved; the newest valid relay kind-3 event wins.
// Legacy local records in nw.v1.contacts.<pubkey> migrate into this canonical graph when needed.`

const dmSample = `// Legacy NIP-04 direct message — kind 4 (still decrypted and readable; old clients send it)
{
  kind: 4,
  tags: [
    ["p", "<recipientPubkey>"],     // recipient; sender is event.pubkey
    ["t", "nostr-pub"],             // legacy app hashtag namespace (not required to read)
    ["t", "nostr-dm"],              // protocol marker
    ["client", "nostr-webrtc-vue/1.0.0"]
  ],
  content: "<NIP-04 AES-256-CBC ciphertext base64>?iv=<base64 16-byte IV>"
}
// Read subscriptions (no app hashtag filter): incoming { kinds:[4], "#p":[me] } + own { kinds:[4], authors:[me] }
// Legacy NIP-44 kind-4 ciphertext is also decrypted (content without "?iv=").
// Decrypted plaintext is plain text or structured JSON (RoomInvite, call-signal, escrow-request,
// order-snapshot/order-update/dispute-message, live-location, or Dating dating-envelope).
// New ordinary text/file DMs use NIP-17 (below); structured app control messages stay NIP-04.`

const nip17Sample = `// NIP-17 / NIP-44 / NIP-59 private direct message — default for new text/file DMs
// 1. Unsigned RUMOR (never published directly; id is the SHA-256 of its fields)
{
  kind: 14,                         // 14 = text DM, 15 = file message
  pubkey: "<senderPubkey>",
  created_at: 1766000000,
  tags: [
    ["p", "<recipientPubkey>"],     // every recipient; sender copy has recipient + sender semantics
    ["e", "<replyRumorId>", "", "reply"], // optional NIP-10-style reply tag
    ["subject", "Optional subject"]       // optional, <=120 chars
    // kind 15 adds file metadata: ["url","https://…"], ["file-type","image/png"],
    // ["x","<sha256>"], ["size","1234"], ["dim","1200x800"], ["blurhash","…"], ["alt","…"]
  ],
  content: "Hello via NIP-17"
}
// 2. SEAL (kind 13): rumor JSON encrypted with NIP-44 (sender key <-> recipient key) and signed by sender.
// 3. GIFT WRAP (kind 1059): seal encrypted with NIP-44 using a fresh ephemeral key per wrap, signed by
//    that ephemeral key, created_at randomized within +/-2 days. Published separately to EACH recipient
//    AND to the sender copy:
{
  kind: 1059,
  pubkey: "<ephemeral random pubkey>",
  created_at: 1765912345,           // randomized NIP-59 timestamp
  tags: [["p", "<recipientOrSenderPubkey>"]],
  content: "<NIP-44 v2 ciphertext of the kind-13 seal>",
  sig: "<ephemeral signature>"
}
// Subscription: { kinds:[1059], "#p":[me], limit:250 } on configured read relays plus own kind-10050 DM relays.
// Sending uses recipient kind-10050 ["relay", url] tags when available, else configured write relays.
// unwrap validates wrap signature, NIP-44 decryption, rumor kind/id, local recipient/sender and p tags;
// deduplicates by rumor id so recipient/sender copies and multi-relay delivery display once.`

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
    ["t", "nostr-pub"],
    ["t", "webrtc-offer"],
    ["t", "webrtc-public"],
    ["t", "store-room"],                        // marks a store-linked public room
    ["store", "store-3f2c41ab77e0d3c5"],        // StorePayload.storeId
    ["t", "mode-duplex"],
    ["subject", "Alice Gadgets · Public Pub"],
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

const consoleOut = ref('// Click a query to call window.NostrPub (alias NostrHall/NostrWebRTC) and see the real result.')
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
  { key: 'dating', label: 'dating.status()' },
]

function runQuery(key: string): void {
  activeQuery.value = key
  consoleErr.value = false
  try {
    const nw = window.NostrPub ?? window.NostrWebRTC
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
      case 'dating': {
        const status = nw.dating.status()
        result = {
          ready: status.ready,
          isModerator: status.isModerator,
          trustedRoots: status.trustedRoots,
          ageIssuers: status.ageIssuers,
          profile: status.profile
            ? { displayName: status.profile.displayName, visibility: status.profile.visibility, photos: status.profile.photos.length }
            : null,
          enforcement: status.enforcement,
          matches: status.matches,
          cards: status.cards,
          blocked: status.blocked.length,
        }
        break
      }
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
      <h1>Nostr Pub protocol <span class="grad-text">v1</span></h1>
      <p>
        Nostr Pub is a small, standard-event protocol that uses ordinary Nostr relays as a serverless signaling layer
        for P2P WebRTC, plus a Nostr marketplace (stores with categories and OpenStreetMap locations, a cross-store
        product catalog, product images, orders/cart, self-custodial Bitcoin escrow, NIP-56 community reports), an
        encrypted messenger with live location sharing, Private Pub invitations and a 1:1 call mode. Everything the UI
        does is available through
        <code class="inline-code">window.NostrPub</code> (canonical, with backwards-compatible aliases <code class="inline-code">window.NostrHall</code> and
        <code class="inline-code">window.NostrWebRTC</code>).
      </p>
      <div class="hero-pills">
        <a class="pill" href="#quickstart"><Play :size="13" /> Quick start</a>
        <a class="pill" href="#api"><Code :size="13" /> JS API</a>
        <a class="pill" href="#console"><Terminal :size="13" /> Live console</a>
        <a class="pill" href="#kinds"><FileCode2 :size="13" /> Wire format</a>
        <a class="pill" href="#encryption"><LockKeyhole :size="13" /> Encryption</a>
        <a class="pill" href="#flow"><Route :size="13" /> Flow</a>
        <a class="pill" href="#/developers" data-testid="api-developer-manual-link"><BookOpen :size="13" /> Developer Manual</a>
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
            Nostr events so that <strong>no signaling server exists</strong>: any client can open a Pub, which
            turns that browser tab into the Pub's server.
          </p>
          <div class="principles">
            <div class="principle">
              <strong>Single-use offers in a renewable pool.</strong>
              One kind-30069 event = one <code class="inline-code">RTCPeerConnection</code> = one guest. The host keeps
              N offers open (addressable by <code class="inline-code">d = offerId</code>), renews them before they
              expire, deletes consumed ones and immediately publishes replacements. The feed groups a host's slots for
              the same <code class="inline-code">roomId</code> into one Pub card; if two guests pick the same slot,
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
              <strong>Proprietary events use the app hashtag; standard social reads do not.</strong>
              WebRTC, marketplace, audio and chunked-media events carry <code class="inline-code">["t", "&lt;hashtag&gt;"]</code>
              (default <code class="inline-code">nostr-pub</code>) plus marker tags for relay isolation. The Global and
              Following kind-1 feeds, kind-0 profiles, canonical NIP-02 kind-3 follows, legacy kind-4 DMs, NIP-17
              kind-1059 gift wraps, NIP-51 lists, NIP-23 articles and NIP-65/10050 relay lists are read with standard
              NIP filters and <strong>do not require the app hashtag</strong>.
            </div>
            <div class="principle">
              <strong>Posts disappear when done.</strong>
              Pub Hosts delete offers (kind 5) when consumed or when closing the Pub; guests delete their own answers as
              soon as the connection is established (or on leave/failure). NIP-40 expirations are the safety net when a
              tab disappears without cleaning up.
            </div>
            <div class="principle">
              <strong>Private means encrypted content and invite-only.</strong>
              A password derives an AES-256-GCM key (PBKDF2-SHA-256). P2P offers, answers and signals become ciphertext
              envelopes; private offers leak no title, mode, capability or guest name. Private Pubs are never listed
              in Pubs Open Now: <code class="inline-code">offers.list()</code>/<code class="inline-code">offers.rooms()</code>
              and the P2P feed return Public Pubs only; invited guests resolve the hidden Private Pub through their
              invitation's room key and generated strong password (or <code class="inline-code">acceptInvite()</code>).
            </div>
            <div class="principle">
              <strong>Files ride on the data channel.</strong>
              The host keeps a virtual file system (folders, files, shared flags) in <code class="inline-code">localStorage</code>.
              Guests receive only metadata for shared items and download bytes on request as chunked binary frames.
            </div>
            <div class="principle">
              <strong>Capabilities combine freely.</strong>
              Video, audio and data (Pub Chat + files) can be enabled in any combination. Data-only, audio-only,
              media + data and full Pubs all use the same offer/answer and renegotiation flow.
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
              New ordinary text/file DMs default to NIP-17 (kind-14/15 rumors sealed with NIP-44 and gift-wrapped as
              kind 1059 to recipient + sender copy) routed via NIP-17 kind-10050 DM relays with configured-relay
              fallback; legacy NIP-04/NIP-44 kind-4 DMs remain readable, and structured app control messages (Private
              Pub/call invitations with generated strong passwords, call signals, escrow/order/dispute messages, live
              location) stay on NIP-04. Messenger contacts are the canonical NIP-02 kind-3 follow list. Sellers can also
              open a Public Pub under their store name (store-linked kind-30069 offers).
            </div>
            <div class="principle">
              <strong>Call mode is a protected Private Pub invitation that rings.</strong>
              Calling a contact generates a fresh 24-character strong password, creates a single-slot Private Pub,
              sends a <code class="inline-code">RoomInvite</code> with <code class="inline-code">purpose:"call"</code>
              over NIP-04 and opens the caller's call screen. If the contact is online, a fresh call invitation
              automatically opens their incoming call screen; accepting enters the hidden password-protected Pub. Call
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
            <div class="principle">
              <strong>Dating is privacy-first and decentralized.</strong>
              The dedicated <code class="inline-code">#/dating</code> platform reuses the existing Nostr identity,
              relays and Messenger kind-4 DMs with no separate account or server. Profiles, private DOB/preferences,
              encrypted photos, likes, mutual matches, double-encrypted match messages/attachments, sealed reports/
              evidence, signed governance (kind 30095) and immutable moderation actions (kind 1076) are all derived
              client-side. A real secp256k1 zero-knowledge 18+ range proof protects privacy but is honestly labelled
              self-attested unless trusted age issuers are configured; relays/moderators cannot decrypt match
              messages or sealed reports they were not recipients of. Full protocol and threat model:
              <a class="text-link" href="https://github.com/hdlopesrocha/nostr-pub/blob/main/docs/DATING.md" target="_blank" rel="noopener">docs/DATING.md</a>.
            </div>
            <div class="principle">
              <strong>Games are relay-only, signed and deterministic.</strong>
              The <code class="inline-code">#/games</code> platform plays Chess, Portuguese Damas, Sueca and the Coin
              Game (Moedinha) with no game server, database, WebSocket backend or P2P state channel. Immutable kind-30100
              lobbies carry core metadata; every join/ready/move/card play/public coin-or-guess commitment/atomic reveal/
              draw/resign/spectator action is an immutable signed kind-1080 event in a linear sequence/predecessor/state-hash
              chain. Clients replay deterministically and resolve same-sequence conflicts by lowest event ID. Private
              invitations (kind 1081), Sueca hands and Moedinha private submissions/disclosures (kind 1082) travel only as
              NIP-44/NIP-59 gift-wrapped rumors (kind 1059); public events contain only salted commitments until a single
              post-submission atomic reveal. Trust limits are explicit: Chess clocks are display-only, Sueca's dealer is
              trusted for shuffle fairness and follow-suit is honest-client enforced, Moedinha pauses without a server
              timeout, and no betting/real money exists. Full details:
              <a class="text-link" href="https://github.com/hdlopesrocha/nostr-pub/blob/main/docs/GAMES.md" target="_blank" rel="noopener">docs/GAMES.md</a>.
            </div>
          </div>
        </section>

        <!-- ============================ QUICK START ============================ -->
        <section id="quickstart" class="doc-section">
          <h2><Play :size="20" /> Quick start</h2>
          <p>
            Open the app, then call <code class="inline-code">window.NostrPub</code>, <code class="inline-code">window.NostrHall</code> or
            <code class="inline-code">window.NostrWebRTC</code> from the devtools console — or
            from this page's <a href="#console" class="text-link">live console</a>. The UI and the API share the same
            state, so an API-created room appears in the normal workspace.
          </p>
          <CodeBlock :code="quickHost" language="js" title="Pub Host — open a Pub and publish offers" />
          <CodeBlock :code="quickGuest" language="js" title="Guest — list open offers, enter a Pub and share" />
          <CodeBlock :code="quickPrivate" language="js" title="Private Pub — password-encrypted offers & answers" />
          <CodeBlock :code="quickFiles" language="js" title="Files — localStorage folder explorer, shared list & on-request downloads" />
          <CodeBlock :code="quickStore" language="js" title="Stores, images, BTC pricing, cart & seller Public Pubs" />
          <CodeBlock :code="quickCatalog" language="js" title="Product catalog — all stores, categories, recent & distance sorting" />
          <CodeBlock :code="quickReports" language="js" title="Community reports — hide spam, unavailable & stale listings (NIP-56 kind 1984)" />
          <CodeBlock :code="quickMessenger" language="js" title="Messenger — NIP-17 default DMs, contacts &amp; Private Pub invitations" />
          <CodeBlock :code="quickSocial" language="js" title="Interoperable social client — feeds, search, lists, articles, zaps, relays &amp; signer" />
          <CodeBlock :code="quickLocation" language="js" title="Live location — real-time encrypted sharing in chat (both peers)" />
          <CodeBlock :code="quickCalls" language="js" title="Call mode — call a Nostr contact & incoming call screen" />
          <CodeBlock :code="quickDating" language="js" title="Dating — privacy-first profiles, ZK 18+, E2E match chat, sealed reports & moderation" />
          <CodeBlock :code="quickGames" language="js" title="Games — Chess, Portuguese Damas, Sueca &amp; Moedinha over signed Nostr events" />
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
            The entire API surface lives on <code class="inline-code">window.NostrPub</code> (with legacy aliases <code class="inline-code">window.NostrHall</code> / <code class="inline-code">window.NostrWebRTC</code>), with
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
                <tr><td><code>kinds</code></td><td>All protocol kind constants from <code>src/lib/protocol.ts</code>: existing room/marketplace/audio/donation/moderation/Dating kinds plus <code>REPOST: 6</code>, <code>REACTION: 7</code>, <code>SEAL: 13</code>, <code>PRIVATE_DM: 14</code>, <code>FILE_DM: 15</code>, <code>GENERIC_REPOST: 16</code>, <code>GIFT_WRAP: 1059</code>, <code>GAME_ACTION: 1080</code>, <code>GAME_INVITE_RUMOR: 1081</code>, <code>GAME_PRIVATE_RUMOR: 1082</code>, <code>GAME_LOBBY: 30100</code>, <code>MUTE_LIST: 10000</code>, <code>PINNED_NOTES: 10001</code>, <code>RELAY_LIST: 10002</code>, <code>BOOKMARKS: 10003</code>, <code>DM_RELAYS: 10050</code>, <code>CUSTOM_LIST: 30000</code>, <code>ARTICLE: 30023</code>, <code>ZAP_REQUEST: 9734</code>, <code>ZAP_RECEIPT: 9735</code>, <code>AUTH: 22242</code>, <code>HTTP_AUTH: 27235</code> and <code>ANONYMOUS_GOVERNANCE: 1077</code>.</td></tr>
                <tr><td><code>identity.getPublicKey()</code></td><td>Hex public key of the local identity.</td></tr>
                <tr><td><code>identity.getNpub()</code></td><td>Bech32 <code>npub1…</code> of the local identity.</td></tr>
                <tr><td><code>identity.exportNsec()</code></td><td>Returns the local secret key as <code>nsec1…</code>.</td></tr>
                <tr><td><code>identity.importKey(key)</code></td><td>Imports an <code>nsec1…</code> or 64-char hex key, persists it in localStorage and returns the new npub. Throws while hosting a room or attending a session.</td></tr>
                <tr><td><code>identity.exportNcryptsec(password, logn?)</code> / <code>identity.importNcryptsec(ncryptsec, password)</code></td><td>NIP-49 explicit-password key export/import (<code>ncryptsec1…</code>), preserving the local identity; requires the local identity signer and never logs key material.</td></tr>
                <tr><td><code>identity.connectNip07()</code> / <code>disconnectNip07()</code> / <code>signerKind()</code> / <code>nip07Available()</code></td><td>Optional NIP-07 extension signer for standard public events and NIP-42 AUTH; explicit connect/disconnect. NIP-44/NIP-17/DM encryption and NIP-49 export still need the local key (public-event signing only).</td></tr>
                <tr><td><code>config.get()</code></td><td>Returns <code>{ relays, hashtag, iceServers }</code>.</td></tr>
                <tr><td><code>config.set(patch)</code></td><td>Updates any of <code>relays</code> (string[]), <code>hashtag</code> (string), <code>iceServers</code> (RTCIceServer[]), persists and returns the new config. The feed re-subscribes automatically. Changing <code>relays</code> or <code>hashtag</code> throws while hosting/attending.</td></tr>
                <tr><td><code>offers.list()</code></td><td>Current open <strong>public</strong> single-use offer slots as plain summaries: <code>offerId, roomId, address, eventId, pubkey, npub, isMine, isPrivate, title, hostName, mode, caps, storeId, createdAt, expiresAt, event</code>. Private/invite-only rooms are never returned here.</td></tr>
                <tr><td><code>offers.rooms()</code></td><td>Public WebRTC rooms grouped from their open slots: <code>{ key, roomId, pubkey, npub, isMine, isPrivate, title, hostName, mode, caps, storeId, openSlots, createdAt, expiresAt, offerIds, offers }</code>. Only Public Pubs are listed — Private Pubs are hidden and joinable only via invitation/key. <code>storeId</code> is set for public seller rooms linked to a store. Use <code>key</code> with <code>joinRoom()</code>.</td></tr>
                <tr><td><code>offers.subscribe(cb)</code></td><td>Calls <code>cb(offers)</code> on every feed change. Returns an unsubscribe function.</td></tr>
                <tr><td><code>offers.refresh()</code></td><td>Clears the local feed cache and re-subscribes to relays.</td></tr>
                <tr><td><code>room.create(options)</code></td><td>Creates and starts hosting a room; resolves with a <code>RoomHandle</code> after the first offers are published. Options: <code>{ title, mode, caps: { audio, video, data? }, isPrivate, password?, poolSize?, hostName, storeId? }</code>. <code>caps.data</code> enables chat + file sharing and defaults to <code>true</code>; at least one capability is required.</td></tr>
                <tr><td><code>room.current()</code></td><td><code>RoomHandle</code> for the active hosted room or <code>null</code>.</td></tr>
                <tr><td><code>joinRoom(roomKey, options)</code></td><td>Joins a grouped public room from <code>offers.rooms()</code>, or an invite-only private room by its private key <code>&lt;hostPubkey&gt;:&lt;roomId&gt;:private</code> when you know its password (e.g. from a <code>RoomInvite</code> — <code>messenger.acceptInvite()</code> does this automatically). Picks a random open slot, and if another guest takes it first (host sends <code>answer-rejected</code>) automatically waits for the replacement offer and retries another slot. Same options as <code>join()</code>.</td></tr>
                <tr><td><code>join(offerIdOrEventId, options)</code></td><td>Joins one specific public single-use slot (offerId or offer event id from <code>offers.list()</code>). Decrypts the offer and resolves with a <code>SessionHandle</code>; signaling continues asynchronously. Options: <code>{ name, password?, tracks: { mic, cam, screen } }</code>. Rejects with <code>WrongPasswordError</code> on a bad password. Invite-only Private Pubs are joined via <code>joinRoom(privateKey, options)</code> or <code>messenger.acceptInvite()</code>.</td></tr>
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
                <tr><td><code>stores.orders()</code></td><td>All order events from the feed: <code>{ address, orderId, storeId, storePubkey, productId, status, buyerName, buyerPubkey, buyerNpub, isMine, eventId, createdAt, updatedAt, event }</code>.</td></tr>
                <tr><td><code>stores.cart()</code></td><td>Your own orders enriched for the Cart tab: <code>{ order, storeName, storeNpub, productId, productName, productDescription, price, currency, payment, image, payloadUnlocked }</code>.</td></tr>
                <tr><td><code>stores.lock(address, productId, buyerName)</code></td><td>Adds a product to this identity's cart by publishing a kind-30072 order (status <code>"locked"</code> for protocol compatibility); returns the order summary. Other buyers are never blocked; throws only when you already have the product in your cart.</td></tr>
                <tr><td><code>stores.setOrderStatus(orderId, status)</code></td><td>Buyer-only: republishes own order with <code>"paid"</code> or <code>"locked"</code>.</td></tr>
                <tr><td><code>stores.removeOrder(orderId)</code></td><td>Buyer-only: deletes own order (remove from cart or delete paid order).</td></tr>
                <tr><td><code>stores.publicRoom(address)</code></td><td>Live public <code>RoomGroup</code> linked to the store (hosted under the store name), or <code>null</code>.</td></tr>
                <tr><td><code>stores.publishPublicRoom(address, options?)</code></td><td>Seller-only: creates a public HostRoom with <code>storeId</code> and hostName = store name; returns a <code>RoomHandle</code>.</td></tr>
                <tr><td><code>stores.joinPublicRoom(address, options)</code></td><td>Joins the seller's live public room (regular <code>JoinOptions</code>); returns a <code>SessionHandle</code>.</td></tr>
                <tr><td><code>reports.list(filter?)</code></td><td>Kind-1984 reports from relays, oldest first: <code>{ id, reporterPubkey, reporterNpub, category, categoryLabel, note, storeAddress, storeId, storePubkey, storeEventId, productId, ts }</code>. Optional filter <code>{ storeAddress?, productId? }</code> (<code>productId: null</code> selects store-level reports).</td></tr>
                <tr><td><code>reports.categories()</code> / <code>reports.config()</code></td><td>Allowed report categories with labels, and active moderation config <code>{ reportThreshold, staleDays }</code>.</td></tr>
                <tr><td><code>reports.submit(storeAddress, { category, productId?, note? })</code></td><td>Publishes a signed NIP-56 report for the store or one of its products; rejects reporting your own store or flipping an unknown product. Returns the report summary.</td></tr>
                <tr><td><code>reports.isStoreHidden(address)</code> / <code>reports.isProductHidden(address, productId)</code></td><td>True when the active hide rules apply for the current identity (own report, unique reporter threshold, or stale + seller_inactive).</td></tr>
                <tr><td><code>reports.hiddenStores()</code> / <code>reports.reportCount(storeAddress, productId?)</code></td><td>Store summaries currently hidden by reports, and the number of unique reporters for a store/product.</td></tr>
                <tr><td><code>messenger.contacts()</code></td><td>Computed from the canonical NIP-02 kind-3 graph: contact records <code>{ pubkey, npub, name }</code> (legacy local contacts migrate on load).</td></tr>
                <tr><td><code>messenger.addContact(pubkeyOrNpub, name?)</code> / <code>removeContact(pubkeyOrNpub)</code></td><td>Follow/unfollow via the canonical kind-3 list (shared with Social Subscriptions); unknown tags/relay-map content preserved.</td></tr>
                <tr><td><code>messenger.conversations()</code></td><td>Threads sorted by latest message: <code>{ peerPubkey, peerNpub, name, lastMessage, lastTs, unread }</code>.</td></tr>
                <tr><td><code>messenger.messages(peerPubkeyOrNpub)</code></td><td>Decrypted thread messages with one peer, oldest first: <code>{ id, peerPubkey, peerNpub, fromMe, kind: 'text' | 'file' | 'invite' | 'location', text, invite?, location?, attachments?, replyTo?, subject?, transport?: 'nip17' | 'nip4', ts, status: 'sending' | 'sent' | 'failed' }</code>. NIP-17 messages are keyed by unsigned rumor id; legacy kind-4 messages by event id. Call invites appear as <code>invite</code> messages with <code>invite.purpose === 'call'</code>; call control signals are kept separately and not shown in the thread. Live-location cards collapse all updates for a <code>sessionId</code> per author into the latest <code>location</code> summary.</td></tr>
                <tr><td><code>messenger.sendMessage(peer, text, opts?)</code></td><td><strong>Defaults to NIP-17</strong>: creates a kind-14 rumor (optional <code>{ replyTo?, subject? }</code>) sealed with NIP-44/NIP-59 and gift-wrapped as kind 1059 to the recipient and a sender copy, routed via recipient kind-10050 DM relays or configured write relays. Requires the local identity key. Pass <code>{ transport: 'nip4' }</code> for explicit legacy NIP-04 kind-4 send. Returns the message summary with <code>transport</code>.</td></tr>
                <tr><td><code>messenger.sendFileMessage(peer, attachment, opts?)</code></td><td>NIP-17 kind-15 file message with <code>{ url, mime, size?, sha256?, alt?, … }</code> and optional <code>{ text?, replyTo?, subject? }</code>; attachment URLs normally come from a configured Blossom server.</td></tr>
                <tr><td><code>messenger.loadOlder(peer, limit?)</code></td><td>Fetches and indexes older legacy kind-4 and NIP-17 kind-1059 events for a conversation (best effort).</td></tr>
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

          <h3>Interoperable social, profile, lists, search, zap, media &amp; relay API</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Member</th><th>Description</th></tr>
              </thead>
              <tbody>
                <tr><td><code>social.activeFeed()</code> / <code>setActiveFeed(feed)</code></td><td>Active Social feed: <code>'following'</code> (Subscriptions, the default, also used by Home) or <code>'global'</code> (explicit opt-in; no Global subscription/fetch until selected). Persists <code>nw.v1.social.feed.active.v2</code>; legacy v1 <code>global</code> preferences are ignored on upgrade.</td></tr>
                <tr><td><code>social.globalFeed()</code> / <code>followingFeed()</code> / <code>feedState()</code></td><td>Post summaries for Global and Subscriptions (following) feeds plus loading/cursor/error/count state.</td></tr>
                <tr><td><code>social.loadOlder(feed?)</code> / <code>refreshGlobal()</code> / <code>refreshFollowing()</code></td><td>Independent bounded pagination and refresh for either feed; <code>refreshGlobal()</code> is only needed when explicitly loading Global.</td></tr>
                <tr><td><code>social.thread(eventId)</code> / <code>loadEvent(eventId)</code></td><td>Fetches NIP-10 replies for an event or loads a specific event (including by id from search/entity resolution).</td></tr>
                <tr><td><code>social.react(eventId, content, opts?)</code> / <code>removeReaction(eventId)</code> / <code>reactionSummary(eventId)</code> / <code>reactions(eventId)</code></td><td>NIP-25 kind-7 reactions (<code>+</code>/<code>-</code>/emoji) with optional <code>{ targetAuthor?, targetKind? }</code>; latest per author replaces earlier, removal publishes NIP-09; per-user summaries.</td></tr>
                <tr><td><code>social.repost(eventId, opts?)</code> / <code>unrepost(eventId)</code> / <code>repostSummary(eventId)</code> / <code>reportsBy(pubkey)</code></td><td>NIP-18 kind-6 (kind-1) / kind-16 generic reposts with <code>e</code>/<code>p</code>/<code>k</code> tags; duplicate prevention; unrepost publishes NIP-09.</td></tr>
                <tr><td><code>social.nip56Report(input)</code></td><td>Publishes a standard NIP-56 kind-1984 social report (<code>p</code>/<code>e</code>/<code>report</code> type, optional note) distinct from marketplace moderation reports.</td></tr>
                <tr><td><code>profile.get(pubkey)</code> / <code>displayName(pubkey, fallback?)</code> / <code>ensure(pubkeys)</code> / <code>fetch(pubkey)</code> / <code>publish(input)</code></td><td>Sanitized kind-0 profile metadata cache/lookup/publication (name, display_name, about, picture, banner, website, nip05, lud16).</td></tr>
                <tr><td><code>profile.verifyNip05(id, pubkey)</code> / <code>nip05Result(id, pubkey)</code> / <code>nip05Verified(id, pubkey)</code></td><td>NIP-05 <code>/.well-known/nostr.json</code> verification with bounded cache; only an exact pubkey match is verified.</td></tr>
                <tr><td><code>profile.followers(pubkey?)</code> / <code>following(pubkey?)</code> / <code>counts(pubkey)</code> / <code>graphState(pubkey?)</code> / <code>loadGraph(pubkey, force?)</code></td><td>NIP-02 kind-3 single-source-of-truth graph: own or any user's following/follower lists and counts, reactive <code>{ following, followers, counts, loading, loaded, hasEvent, error }</code> profile graph state, latest validated replaceable Kind-3 resolution and on-demand relay loading.</td></tr>
                <tr><td><code>profile.follow(pubkey, petname?)</code> / <code>unfollow(pubkey)</code> / <code>setPetname(pubkey, name)</code> / <code>isFollowing(pubkey)</code> / <code>mutual(pubkey)</code></td><td>Canonical kind-3 follow list mutations/lookups shared across public profiles, Messenger contacts, Subscriptions feed, search and Games: fetches latest Kind 3, serializes updates, preserves unrelated contacts/relay hints/petnames/extra tags/content, signs with active identity, publishes via relay pool, rolls back state on failure.</td></tr>
                <tr><td><code>profile.shareUri(pubkey)</code> / <code>profile.resolve(entity)</code> / <code>search.resolve(input)</code></td><td>NIP-19/NIP-21 share URI and entity resolution (<code>npub</code>, <code>nprofile</code>, <code>note</code>, <code>nevent</code>, <code>naddr</code>, <code>nsec</code>/<code>ncryptsec</code> rejected).</td></tr>
                <tr><td><code>lists.status()</code> / <code>bookmarks()</code> / <code>pinned()</code> / <code>customLists()</code> / <code>mutedPubkeys()</code> / <code>mutedHashtags()</code> / <code>mutedWords()</code></td><td>NIP-51 list state: mutes (kind 10000), pins (kind 10001), bookmarks (kind 10003), custom lists (kind 30000).</td></tr>
                <tr><td><code>lists.bookmark/unbookmark</code> / <code>pin/unpin</code> / <code>mutePubkey/unmutePubkey</code> / <code>muteEvent/unmuteEvent</code> / <code>muteHashtag/unmuteHashtag</code> / <code>muteWord/unmuteWord</code></td><td>Publish updated NIP-51 lists preserving unknown tags; optional <code>{ private: true }</code> stores entries in NIP-44 self-encrypted standard JSON tag arrays. Pins only own notes; <code>isBookmarked</code>/<code>isPinned</code>/<code>isMuted</code>/<code>isDeleted</code> read state.</td></tr>
                <tr><td><code>lists.createCustomList(input)</code> / <code>updateCustomList(identifier, patch)</code> / <code>deleteCustomList(identifier)</code> / <code>deleteOwnEvent(eventId)</code></td><td>Addressable NIP-51 lists with public and optional private entries; delete publishes NIP-09 address/event deletion (author ownership enforced).</td></tr>
                <tr><td><code>articles.publish(input)</code> / <code>get(pubkey, identifier)</code> / <code>getByEventId(eventId)</code> / <code>byAuthor(pubkey)</code> / <code>delete(identifier)</code> / <code>resolve(uri)</code></td><td>NIP-23 kind-30023 articles (<code>d</code>, <code>title</code>, <code>summary</code>, <code>image</code>, <code>published_at</code>, <code>t</code> hashtags), edit by newer addressable version, NIP-09 address deletion, <code>naddr</code>/<code>nevent</code> resolution.</td></tr>
                <tr><td><code>search.query(q, opts?)</code> / <code>results()</code> / <code>clear()</code></td><td>Unified search: local cached posts/articles/profiles, NIP-19/NIP-05 entities, hashtag fallback and NIP-50 relay filters only when advertised via NIP-11; secret inputs rejected. Returns <code>{ query, empty, posts, articles, users, entities, sources, warnings, tookMs }</code>.</td></tr>
                <tr><td><code>zaps.resolveLnurl(pubkey)</code> / <code>createInvoice(input)</code> / <code>payWithWebLn(invoice)</code> / <code>receiptsForEvent(eventId)</code> / <code>receiptsForProfile(pubkey)</code> / <code>summaryForEvent(eventId)</code> / <code>summaryForProfile(pubkey)</code> / <code>verifyReceipt(receipt, recipient)</code></td><td>NIP-57 zap flow: kind-0 lud16/lud06 → LNURL-pay, signed kind-9734 request, BOLT11 invoice, WebLN or <code>lightning:</code> link, and validated kind-9735 receipts (embedded request, bolt11 amount, target/author tags, LNURL <code>nostrPubkey</code>). Confirmed sats require a valid receipt.</td></tr>
                <tr><td><code>blossom.servers()</code> / <code>addServer(url)</code> / <code>removeServer(url)</code> / <code>setServers(urls)</code> / <code>uploadFile(file, opts?)</code> / <code>uploadDataUrl(dataUrl, opts?)</code></td><td>NIP-B7/BUD-02 media uploads to user-configured HTTPS Blossom servers (HTTP localhost only) with NIP-98 kind-27235 auth and SHA-256 verification; upload failure falls back to chunked kind-30077 media in the Social composer.</td></tr>
                <tr><td><code>relays.list()</code> / <code>add(url)</code> / <code>remove(url)</code> / <code>update(url, patch)</code> / <code>test(url)</code> / <code>refreshInfo(url?)</code> / <code>state(url?)</code></td><td>Relay manager: per-relay <code>read</code>/<code>write</code>/<code>enabled</code> permissions, runtime connection/auth/latency state, active tests and NIP-11 information fetch.</td></tr>
                <tr><td><code>relays.nip65.get(pubkey)</code> / <code>publish()</code> / <code>relays.dm.get(pubkey)</code> / <code>publish(urls)</code></td><td>NIP-65 kind-10002 and NIP-17 kind-10050 relay list discovery/publication (unknown tags preserved; DM routing uses 10050 with write-relay fallback).</td></tr>
                <tr><td><code>socialNotifications.list()</code> / <code>unread()</code> / <code>markRead(id)</code> / <code>markAllRead()</code> / <code>clear()</code></td><td>Central social notifications (replies, mentions, reactions, reposts, new followers, DMs, zap receipts), deduplicated/persisted and merged with existing notifications in the bell UI.</td></tr>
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
          <h3>Dating API (<code>window.NostrPub.dating</code>)</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Member</th><th>Description</th></tr>
              </thead>
              <tbody>
                <tr><td><code>dating.status()</code></td><td>Readiness, profile summary, active enforcement, governance, blocked list, match/outgoing Love/card counts, configured roots/age issuers.</td></tr>
                <tr><td><code>dating.saveProfile(input)</code> / <code>profile()</code> / <code>setVisibility(v)</code> / <code>deleteProfile()</code></td><td>Optional Dating-specific profile/card/tombstone (DOB + ZK proof + optional issuer credential, visibility/field visibility); deleting optional Dating info removes photos/card best-effort without affecting the normal Nostr profile, Loves or Matches.</td></tr>
                <tr><td><code>dating.addPhoto(file, vis?)</code> / <code>updatePhoto</code> / <code>setMainPhoto</code> / <code>reorderPhotos</code> / <code>deletePhoto</code> / <code>photoUrl(owner, id, variant?)</code></td><td>Validate/re-encode image (metadata stripped), AES-256-GCM encrypt and chunk to kind 30092, manage public/matches/private visibility and decrypt photo previews/thumbs for permitted viewers.</td></tr>
                <tr><td><code>dating.discover({ query?, limit?, offset?, preferences? })</code> / <code>card(pk)</code> / <code>fetchCard(pk)</code></td><td>Local search/filter/compatibility over decrypted cards (age, location, coarse geo, languages, interests/hobbies/lifestyle, any/all/at-least modes), excluding blocked/passed/enforced with optional preference overrides.</td></tr>
                <tr><td><code>dating.outgoingLoves()</code> / <code>loveState(pk)</code> / <code>like(pk)</code> / <code>unlike(pk)</code> / <code>pass(pk)</code> / <code>block(pk)</code> / <code>unblock(pk)</code></td><td>Privacy-first Love using pairwise DH tags + RFC 9497 ristretto255-SHA512 OPRF Private Set Membership over anonymous NIP-59 gift wraps. Optional profile not required; idempotent sends with optimistic rollback; unilateral Loves are never disclosed to recipients (no incoming list/count/notification); mutual matches require OPRF token confirmation + signed ack and arrive asynchronously; deterministic matchId; withdrawing unilateral Love sends nothing (active matched Love ends match); private pass/block lists prevent matching/probing. Deprecated <code>incomingLikes()/receivedLoves()/receivedLovesCount()/dismissIncomingLike()</code> return empty/0/no-op for compatibility.</td></tr>
                <tr><td><code>dating.matches()</code> / <code>match(id)</code> / <code>messages(id)</code> / <code>sendMessage(id, text, attachment?)</code> / <code>rotateMatchKey(id)</code> / <code>unmatch(id)</code></td><td>Matches with encrypted peer cards, match message history, double-encrypted messages/attachments inside NIP-44 DMs, key epoch rotation and unmatch.</td></tr>
                <tr><td><code>dating.preferences()</code> / <code>updatePreferences(patch)</code> / <code>settings()</code> / <code>updateSettings(patch)</code></td><td>Self-encrypted discovery preferences and inbox/notification settings.</td></tr>
                <tr><td><code>dating.submitReport(input)</code> / <code>myReports()</code> / <code>submitAppeal(input)</code> / <code>myAppeals()</code> / <code>enforcement(pk)</code> / <code>myDecisions()</code></td><td>Sealed reports with optional selected messages and encrypted screenshot evidence, own status lists, sealed appeals, derived enforcement state and own moderation decisions.</td></tr>
                <tr><td><code>dating.moderation.*</code></td><td><code>isModerator()</code>, <code>activeModerators()</code>, <code>auditLog()</code>, <code>cases(filter?)</code>, <code>appeals()</code>, <code>addNote(reportId,text)</code>, <code>moderate(input)</code> (assign/request-info/dismiss/warning/suspend/remove/restrict/reopen/appeal-claim/appeal-decision), <code>claimAppeal</code>, <code>reviewAppeal</code>, <code>evidence(reportId,fileId)</code>, <code>addModerator</code>, <code>removeModerator</code>. Protected calls re-check current governance role and throw when not an active moderator.</td></tr>
                <tr><td><code>dating.configureGovernanceRoots(roots)</code> / <code>configureAgeIssuers(issuers)</code></td><td>Local deployment trust configuration for root-signed governance (kind 30095) and optional trusted age credential issuers.</td></tr>
                <tr><td><code>disputes.quorum(orderId, type?)</code> / <code>approveQuorum(orderId, decision, reason?)</code></td><td>Escrow/dispute governance quorum status (<code>eligibleModerators</code>, <code>requiredApprovals = ceil(N/2)</code>, valid approvals/counts, finalized outcome) and moderator quorum approval.</td></tr>
              </tbody>
            </table>
          <h3>Games API (<code>window.NostrPub.games</code>)</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Member</th><th>Description</th></tr>
              </thead>
              <tbody>
                <tr><td><code>games.listGames(filter?)</code></td><td>Indexed game summaries for views <code>discover | global | following | mine | invitations | active | spectating | history</code> with optional <code>gameType, status, ruleset, availableOnly, includePrivate</code> filters. Following uses the canonical NIP-02 kind-3 graph.</td></tr>
                <tr><td><code>games.getGame(gameId)</code> / <code>refreshGame(gameId)</code> / <code>refresh()</code></td><td>Refresh from relays and return the game summary (or <code>null</code>); resync one game or all indexed games from signed history. A closed live subscription is re-established by <code>refresh()</code>; automatic bounded-backoff resubscription runs when all relays time out while cached signed events stay visible.</td></tr>
                <tr><td><code>games.createGame(input)</code></td><td>Publish an immutable kind-30100 lobby: <code>{ gameType, title?, visibility?: 'public'|'private', minPlayers?, maxPlayers?, spectatorPolicy?: 'allowed'|'none', timeControl?: {initialMs,incrementMs}|null, invitees?, inviteMessage?, rematchOf?, swapSides? }</code>. Optionally sends encrypted kind-1081 invitations to invitees.</td></tr>
                <tr><td><code>games.joinGame(gameId, opts?)</code> / <code>leaveGame(gameId)</code> / <code>readyGame(gameId, ready?)</code> / <code>cancelGame(gameId)</code></td><td>Publish lifecycle actions: join (<code>{ invitationId? }</code>, required for private games), leave before start, ready/unready (all filled + ready auto-starts), cancel (creator before start). Active players resign instead of leaving.</td></tr>
                <tr><td><code>games.invitePlayer(gameId, recipient, opts?)</code> / <code>acceptInvitation(idOrGameId)</code> / <code>declineInvitation(idOrGameId)</code> / <code>revokeInvitation(idOrGameId)</code> / <code>getInvitations()</code></td><td>Send encrypted NIP-44/NIP-59 kind-1081 invitations (<code>{ message? }</code>) and accept/decline/revoke them; local invitation records include direction, status, payload metadata and expiry (default 7 days).</td></tr>
                <tr><td><code>games.getGameState(gameId)</code> / <code>getGameHistory(gameId)</code></td><td>Full deterministic state + summary + accepted/rejected action metadata + only the caller's own <code>privateHand</code> (Sueca); history returns accepted signed actions with action IDs/seq/hashes, rejected reasons and conflict count.</td></tr>
                <tr><td><code>games.watchGame(gameId)</code> / <code>unwatchGame(gameId)</code> / <code>resign(gameId)</code> / <code>drawOffer / drawAccept / drawDecline</code></td><td>Join/leave public spectator mode (rejected when spectators disabled) or local watch list; submit signed resignation or Chess/Damas draw offer/response.</td></tr>
                <tr><td><code>games.requestRematch(gameId)</code> / <code>shareReference(gameId)</code> / <code>shareToSocial(gameId)</code> / <code>shareResult(gameId)</code></td><td>Create a new rematch game ID/history (reversed Chess/Damas colour for requester, previous players invited); copy <code>nostr:nevent</code> reference; publish public kind-1 share note; publish completed final result (Moedinha complete first-to-last standings with final-duel score and history).</td></tr>
                <tr><td><code>games.getAvailableGameTypes()</code> / <code>getRules(gameType)</code> / <code>types()</code></td><td>Static game metadata/rulesets/rules for Chess, Portuguese Damas (FPD), Sueca (partida to 4) and Moedinha (private submissions + ranking + first-to-3 final duel).</td></tr>
                <tr><td><code>games.submitChessMove(gameId, { from, to, promotion? })</code> / <code>chessLegalMoves(gameId, from?)</code></td><td>Submit/query legal Chess moves (full standard rules via chess.js; display-only clocks from signed timestamps, no timeout claim).</td></tr>
                <tr><td><code>games.submitDamasMove(gameId, move)</code> / <code>damasLegalMoves(gameId)</code></td><td>Query/submit Portuguese Damas moves (mandatory maximum capture, king-quality tie-break, flying kings, promotion ends move, draws).</td></tr>
                <tr><td><code>games.dealSueca(gameId, { deck? }?)</code> / <code>suecaLegalCards(gameId)</code> / <code>getPrivateHand(gameId)</code> / <code>submitSuecaCard(gameId, cardId)</code></td><td>Dealer-only encrypted deal (optional deterministic test deck), own decrypted 10-card hand, legal cards by led suit and play with salt + Merkle proof. Spectators/other players never receive hidden hands.</td></tr>
                <tr><td><code>games.coinCommit(gameId, coins)</code> / <code>coinGuess(gameId, guess)</code> / <code>coinReveal(gameId)</code> / <code>getMyCoinChoice(gameId)</code></td><td>Moedinha phase actions: first-round 1–3 / subsequent 0–3 coins (self-wrapped secret + public salted commitment), any-order unique private guess commitment (wraps to active participants only; no public guess value), best-effort atomic reveal after all coin+guess commitments; <code>getMyCoinChoice</code> returns only caller's own coins/guess/status.</td></tr>
                <tr><td><code>games.coinGuessAvailability(gameId)</code> / <code>coinRevealStatus(gameId)</code></td><td>For active participants only: <code>{ minGuess, maxGuess, taken[], myGuess, canGuess }</code> unavailable totals derived from private guess wraps (empty for spectators), and <code>{ ready, missing[] }</code> reveal disclosure readiness.</td></tr>
              </tbody>
            </table>
          </div>
          <h3>Unified platform moderation API (<code>window.NostrPub.moderation</code>)</h3>
          <p class="small muted">
            Shared by the web and Android app. Protected methods re-check the current scoped governance state on every
            call. Legacy <code>moderation.bannedWords/scanText/scanProduct/scanProducts</code> remain available.
          </p>
          <div class="table-wrap"><table>
            <thead><tr><th>Method</th><th>Purpose</th></tr></thead>
            <tbody>
              <tr><td><code>status()</code> / <code>configureGovernanceRoots(roots)</code></td><td>Current setup/bootstrap status, active/appointed moderators, my scopes/enforcement/store bans, counting rule; configure deployment roots locally (synced with Dating).</td></tr>
              <tr><td><code>bootstrapFirstModerator(pubkey?)</code> / <code>addModerator(pk, scopes?)</code> / <code>removeModerator(pk, reason?)</code> / <code>suspendModerator(pk, hoursOrUntil, reason?)</code> / <code>restoreModerator(pk, reason?)</code> / <code>moderatorScopes(pk?)</code> / <code>activeModerators(scopes?)</code> / <code>isModerator(pk?, scope?)</code></td><td>Root-mediated or rootless first-run bootstrap, scoped role management with immediate effect and suspension windows. Rootless bootstrap closes once an active moderator exists.</td></tr>
              <tr><td><code>reportCategories()</code> / <code>prepareEvidenceUpload(file)</code> / <code>submitReport(input)</code> / <code>myReports()</code> / <code>myDecisions(pk?)</code></td><td>Submit sealed platform reports for post/product/store/profile (category, description, context, optional metadata-stripped encrypted evidence) and view own report/decision status.</td></tr>
              <tr><td><code>cases(filter?)</code> / <code>casesForTarget(type, id)</code> / <code>refresh()</code> / <code>addNote(reportId, text)</code> / <code>evidence(reportId, fileId)</code> / <code>evidenceAccessLog(reportId?)</code></td><td>Moderator-only unified case dashboard (includes legacy kind-1984), filters, sealed notes, retention-checked evidence decryption with local access audit.</td></tr>
              <tr><td><code>moderate(input)</code> / <code>approvePost</code>/<code>rejectPost</code>/<code>removePost</code>/<code>restorePost</code> / store &amp; product helpers / <code>editProduct(address, id, edits, reason)</code> / <code>banStorePublisher</code>/<code>unbanStorePublisher</code></td><td>Ordinary 1-of-N moderation actions (one active moderator with matching scope finalizes). Product edits overlay audited corrected metadata; store bans are scoped to one store address + user, permanent or expiring, and liftable.</td></tr>
              <tr><td><code>storeBans(pk?)</code> / <code>profileEnforcement(pk?)</code> / <code>restrictions(pk?)</code> / <code>checkStorePublish(address, pk?)</code></td><td>Affected-user restriction status/explanation and store publish guard data (store ban, expiry, profile enforcement).</td></tr>
              <tr><td><code>quorumThreshold(n)</code> / <code>disputeQuorum(orderId, type?)</code> / <code>approveDispute(orderId, decision, reason?)</code></td><td>Separate <code>ceil(N/2)</code> escrow/dispute quorum evaluation and moderator approval; duplicate/conflict/demoted approvals excluded, pending approvals recalculated.</td></tr>
              <tr><td><code>auditLog(filter?)</code> / <code>governanceAuditLog()</code></td><td>Moderator-only append-only audit history including decisions, store bans, quorum finalization, governance updates/bootstrap and local evidence access entries.</td></tr>
            </tbody>
          </table></div>
          </div>
        </section>

        <!-- ============================ LIVE CONSOLE ============================ -->
        <section id="console" class="doc-section">
          <h2><Terminal :size="20" /> Live console</h2>
          <p>
            These buttons execute real calls on <code class="inline-code">window.NostrPub</code> (legacy aliases <code class="inline-code">NostrHall</code> / <code class="inline-code">NostrWebRTC</code>) in this tab. Your
            current identity: <code class="inline-code">{{ npubShort }}</code>.
          </p>
          <div class="console-grid">
            <div class="console panel">
              <div class="console-head">
                <span class="console-title"><Terminal :size="14" /> window.NostrPub</span>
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
            Over forty event kinds are used. Proprietary Nostr Pub events are chosen in ranges defined by NIP-01 /
            NIP-16 so relay behavior is standard: addressable offers, stores, product images, orders, escrow
            contracts, audio room metadata, social media, articles and donation records live in the 30000 range;
            regular answers, audio permission controls, escrow actions, NIP-56 reports and encrypted direct messages in
            the 1000s / kind 4; ephemeral signals, audio presence and relay metrics in the 20000 range. Standard
            interoperability kinds include NIP-02 kind 3 contacts/follows, NIP-04 legacy kind 4 DMs, NIP-17 kind-14/15
            rumors inside NIP-59 kind-13 seals and kind-1059 gift wraps, NIP-25 kind 7 reactions, NIP-18 kind 6/16
            reposts, NIP-51 kinds 10000/10001/10003/30000, NIP-65 kind 10002, NIP-17 kind 10050 DM relays, NIP-23
            kind 30023 articles, NIP-57 kinds 9734/9735 zaps, NIP-42 kind 22242 AUTH, NIP-98 kind 27235 HTTP auth and
            kind 0 profiles. Escrow actions use kind <code class="inline-code">1074</code> and audio control events
            kind <code class="inline-code">1075</code> so multiple immutable events per author are stored rather than
            replaced. Games use addressable kind <code class="inline-code">30100</code> lobbies and immutable
            kind <code class="inline-code">1080</code> action chains, with encrypted kind-1081/1082 game rumors inside
            NIP-59 kind-1059 gift wraps. Audio conversations reuse the existing ephemeral kind
            <code class="inline-code">20069</code> for
            NIP-04 encrypted WebRTC signaling (tagged <code class="inline-code">nostr-audio-signal</code>). Standard
            social reads (Subscriptions/Global kind-1, kind-0, kind-3, legacy kind-4, kind-1059 gift wraps, NIP-51,
            NIP-23, NIP-65/10050) do not require the app hashtag.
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
                  <td>Renewed every 45s, deleted by host when consumed or room closed, expires after 150s without renewal (NIP-40). Public offers populate Pubs Open Now; private offers are encrypted and hidden from the Pubs Open Now feed/API (invite-only).</td>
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
                  <td><code>30079</code></td>
                  <td><strong>Audio room metadata</strong></td>
                  <td>Parameterized replaceable (addressable), <code>d = conversationId</code>.</td>
                  <td>Post creator / host</td>
                  <td>Links the audio conversation to a post, sets speaking policy, moderator list, <code>authVersion</code>, <code>recordingPolicy</code> (<code>host-and-moderators</code> default / <code>host-only</code> / <code>disabled</code>), optional donation config and optional password verifier (<code>v, salt, iterations, publicKey</code> of a PBKDF2-derived secp256k1 key). Never contains the password. <code>live:false</code> ends the conversation.</td>
                </tr>
                <tr>
                  <td><code>1075</code></td>
                  <td><strong>Audio control</strong></td>
                  <td>Regular, stored.</td>
                  <td>Listeners, creator or moderators</td>
                  <td>Signed speak requests/cancels, grants/rejections/revocations, moderator changes, participant removal and optional recording start/stop announcements (<code>recordingId</code>). Params carry <code>conversationId</code>, <code>authVersion</code>, request/grant/recording ids and optional password proof signature. Reducer validates actor/role, proof, request state, recording policy, replay and authVersion; stale/unauthorized events are ignored.</td>
                </tr>
                <tr>
                  <td><code>20070</code></td>
                  <td><strong>Audio presence</strong></td>
                  <td>Ephemeral (20000–29999), forwarded only.</td>
                  <td>Any audio participant</td>
                  <td>Join/leave presence, display name and lightweight relay capacity metrics (health/load/max children), tagged with <code>conversationId</code>. Optional v1 fields <code>micEnabled</code>/<code>transmitting</code>/<code>cameraEnabled</code>/<code>screenSharing</code> feed participant-view mic/video/connection state (active speaking is detected from PCM RMS, never these flags). Heartbeat keeps peers online; stale presence triggers automatic topology failover. No live audio, camera or screen content traverses Nostr.</td>
                </tr>
                <tr>
                  <td><code>30080</code></td>
                  <td><strong>Donation config / request</strong></td>
                  <td>Parameterized replaceable (addressable), <code>d = cfg_&lt;postId&gt;</code> or <code>donationId</code>.</td>
                  <td>Post author (config) / donor (request)</td>
                  <td>Public post-linked Bitcoin donation configuration or request with address, network, amount in integer sats, donor identity and optional txid proof. Events never claim confirmation; <code>donationService</code> verifies the txid output amount/script/confirmations against the configured Bitcoin chain provider before counting it in summaries.</td>
                </tr>
                <tr>
                  <td><code>5</code></td>
                  <td><strong>Delete</strong></td>
                  <td>NIP-09 deletion request; relays honor it only for events authored by the same pubkey.</td>
                  <td>Event author</td>
                  <td>Carries standard <code>e</code>/<code>a</code>/<code>k</code> tags; legacy Nostr Pub deletions may also include the app hashtag, while standard social/list/reaction/article deletions work without it (FeedService also subscribes to kind-5 without a hashtag filter).</td>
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
                  <td>Marketplace moderation report (legacy public rules above) and standard social NIP-56 reports for posts/profiles (<code>p</code>/<code>e</code> + <code>report</code> type). Marketplace events add <code>t hashtag</code> + <code>t nostr-hall-report</code>, <code>a 30070:…</code>, <code>category</code> and optional <code>product</code>; clients dedupe reporters and hide listings by rule; relays cannot delete another author's events.</td>
                </tr>
                <tr>
                  <td><code>3</code></td>
                  <td><strong>Contacts</strong></td>
                  <td>Replaceable (NIP-02), one per author pubkey.</td>
                  <td>Identity owner</td>
                  <td>Canonical NIP-02 <code>p</code> tags list contacts/follows (4th element = petname); shared by the Following feed and Messenger contacts. Reads do not require the app hashtag; published events keep a legacy <code>t</code> tag. Unknown tags/relay-map <code>content</code> preserved; local legacy contacts migrate on load.</td>
                </tr>
                <tr>
                  <td><code>4</code></td>
                  <td><strong>Direct message</strong></td>
                  <td>Regular, stored (legacy NIP-04 or NIP-44).</td>
                  <td>Sender</td>
                  <td><code>p</code> tags the recipient; <code>content</code> is legacy NIP-04 encrypted (<code>AES-256-CBC</code> + <code>?iv=</code>) or legacy NIP-44 ciphertext, decrypted without requiring the app hashtag. Plain text or structured JSON (<code>RoomInvite</code> optionally <code>purpose:'call'</code>/<code>media</code>, <code>call-signal</code>, <code>escrow-request</code>, order/dispute messages, <code>live-location</code>); new ordinary text/file DMs default to NIP-17 instead. Dating also uses kind-4 events carrying <strong>NIP-44</strong> <code>dating-envelope</code> JSON letters (like, match-profile, message, key-rotate, unmatch), routed to Dating and hidden from ordinary Messenger threads.</td>
                </tr>
                <tr>
                  <td><code>30090</code></td>
                  <td><strong>Dating profile card</strong></td>
                  <td>Addressable (<code>d = author pubkey</code>).</td>
                  <td>Profile owner</td>
                  <td>AES-256-GCM directory-encrypted <code>dating-card</code> or <code>dating-tombstone</code>: only fields/photos allowed by visibility switches, ZK 18+ proof, optional issuer credential. Tombstone hides/deactivates.</td>
                </tr>
                <tr>
                  <td><code>30091</code></td>
                  <td><strong>Dating private state</strong></td>
                  <td>Addressable (<code>d = "private"</code>).</td>
                  <td>Owner only</td>
                  <td>Self-addressed NIP-44 encrypted DOB, full profile, preferences, inbox/notification settings, likes/passes/blocks, matches, local report/appeal summaries.</td>
                </tr>
                <tr>
                  <td><code>30092</code></td>
                  <td><strong>Dating photo chunk</strong></td>
                  <td>Addressable (<code>d = blobId-pN</code>).</td>
                  <td>Owner</td>
                  <td>AES-256-GCM encrypted re-encoded photo blob (preview + thumb) split into base64 ciphertext chunks; per-photo AES key appears only in permitted profile cards.</td>
                </tr>
                <tr>
                  <td><code>30094</code> / <code>30099</code></td>
                  <td><strong>Sealed platform / Dating report &amp; appeal</strong></td>
                  <td>Addressable (<code>d = id</code>).</td>
                  <td>Reporter / appellant</td>
                  <td>Sealed envelope encrypted with a random AES-256-GCM key wrapped by NIP-44 to active moderators/roots with the relevant scope (and configured roots) at submission. Payload is <code>platform-report</code> (post/product/store/profile category, description, context, evidence refs), <code>dating-report</code> (selected messages/evidence keys) or appeal explanation. No target <code>p</code> tag.</td>
                </tr>
                <tr>
                  <td><code>30095</code></td>
                  <td><strong>Unified governance registry</strong></td>
                  <td>Addressable (<code>d = "dating-governance"</code> root mode; per-sequence <code>d = "dating-governance:&lt;seq&gt;"</code> in rootless chain mode).</td>
                  <td>Configured governance root; rootless active governance moderator or sequence-1 self-bootstrap when roots are explicitly empty</td>
                  <td>Signed moderator registry: sequence, updatedAt, entries <code>{ pubkey, addedAt, removedAt, scopes?, suspendedAt?, suspendedUntil?, reason? }</code> and optional <code>bootstrap</code>. Legacy entries without scopes are Dating-only. Clients validate signer/sequence/suspension/root rules and derive active scoped moderators at any timestamp; removal/suspension takes effect immediately.</td>
                </tr>
                <tr>
                  <td><code>30097</code></td>
                  <td><strong>Dating moderation note</strong></td>
                  <td>Addressable (<code>d = noteId</code>).</td>
                  <td>Active moderator</td>
                  <td>Sealed envelope internal note encrypted to active moderators/roots, never shown to reporter or target.</td>
                </tr>
                <tr>
                  <td><code>30098</code></td>
                  <td><strong>Dating evidence chunk</strong></td>
                  <td>Addressable (<code>d = blobId-pN</code>), optional NIP-40 expiration.</td>
                  <td>Report/appeal author</td>
                  <td>AES-256-GCM encrypted screenshot evidence chunk; AES key sealed inside report/appeal envelope; retention 180 days enforced by client checks + expiration tag.</td>
                </tr>
                <tr>
                  <td><code>1076</code></td>
                  <td><strong>Moderation / audit action</strong></td>
                  <td>Regular, stored (immutable audit).</td>
                  <td>Active scoped moderator / governance root</td>
                  <td>Unified signed action JSON: Dating actions (assign, request-info, dismiss, warning, suspend with expiresAt, remove, restrict, reopen, appeal-claim/decision) plus platform 1-of-N <code>approve</code>/<code>reject</code>/<code>remove</code>/<code>restore</code>/<code>edit</code> content actions, store publishing <code>store-ban</code>/<code>store-unban</code>, governance <code>moderator-role-change</code>, and <code>quorum-approve</code> for escrow/dispute <code>ceil(N/2)</code> decisions. Original decisions are never edited; clients derive enforcement deterministically and audit includes eligible moderators/threshold for quorum.</td>
                </tr>
                <tr>
                  <td><code>30100</code></td>
                  <td><strong>Game lobby</strong></td>
                  <td>Parameterized replaceable (addressable), <code>d = gameId</code>.</td>
                  <td>Game creator</td>
                  <td>Immutable core metadata <code>GameLobbyPayload</code> (<code>v:1, protocol:'nostr-pub-games/1', type:'game-lobby', gameId, gameType: chess|damas|sueca|moedinha, title, creator, ruleset, rulesetVersion, visibility, minPlayers, maxPlayers, spectatorPolicy, timeControl, rematchOf, swapSides, createdAt, expiresAt</code>) with markers <code>nostr-pub-games</code>, <code>nostr-pub-game-lobby</code>, <code>game-&lt;type&gt;</code>. Roster/lifecycle derive from signed actions; the creator never mutates them by replaceable updates. Private lobbies are hidden from discovery unless involved/invited.</td>
                </tr>
                <tr>
                  <td><code>1080</code></td>
                  <td><strong>Game action</strong></td>
                  <td>Regular, stored (immutable).</td>
                  <td>Acting identity</td>
                  <td>Signed <code>GameActionContent</code>: <code>actionType, actionId, seq, prevEventId, prevStateHash, actor, payload, stateHash, boardHash, createdAt</code>; tags <code>g gameId</code>, <code>e lobbyEventId</code>, markers <code>nostr-pub-games</code>/<code>nostr-pub-game-action</code>. Actions: join/leave/ready/unready/cancel/resign, spectator-join, draw offer/accept/decline, Chess/Damas move, Sueca deal/play (Merkle proof), Coin commit/guess/reveal. Verified signatures/hashes/turn legality; deterministic lowest-event-ID conflict resolution; stale/orphan events rejected.</td>
                </tr>
                <tr>
                  <td><code>1081</code></td>
                  <td><strong>Game invitation rumor</strong></td>
                  <td>Inner NIP-59 rumor inside kind-13 seal + kind-1059 gift wrap.</td>
                  <td>Inviter / responder</td>
                  <td>Encrypted <code>game-invite</code> (game metadata/inviter/recipient/optional message/expiry) and <code>game-invite-response</code> (<code>accepted|declined|revoked</code>); never clear on relays; private joins require the invitation id. Delivered via recipient DM relays with fallback.</td>
                </tr>
                <tr>
                  <td><code>1082</code></td>
                  <td><strong>Game private rumor</strong></td>
                  <td>Inner NIP-59 rumor inside kind-13 seal + kind-1059 gift wrap.</td>
                  <td>Sueca dealer</td>
                  <td>Encrypted <code>sueca-hand</code> with deal/seat/handRoot and 10 <code>{id, salt}</code> cards delivered only to its owner. Public <code>deal</code> action carries Merkle roots only; played cards carry salt + Merkle proof. Never appears in public events, logs, notifications or spectator snapshots.</td>
                </tr>
                <tr>
                  <td><code>0</code></td>
                  <td><strong>Profile metadata</strong></td>
                  <td>Replaceable (NIP-01/NIP-24).</td>
                  <td>Identity owner</td>
                  <td>Standard JSON fields (<code>name</code>, <code>display_name</code>, <code>about</code>, <code>picture</code>, <code>banner</code>, <code>website</code>, <code>nip05</code>, <code>lud16</code>/<code>lud06</code>); URL/field sanitization, newest-event ingestion and cache; NIP-05 only shown verified after domain JSON check.</td>
                </tr>
                <tr>
                  <td><code>1</code></td>
                  <td><strong>Social note / reply</strong></td>
                  <td>Regular, stored.</td>
                  <td>Any author</td>
                  <td>Standard kind-1 text note; plaintext body compatible with other clients. Optional Nostr Pub tags (<code>title</code>, <code>media</code>, <code>music</code>, <code>room</code>, <code>donation</code>, <code>imeta</code>, NIP-10 marked <code>e</code>/<code>p</code>) are additive; Subscriptions (default feed) and opt-in Global feeds read kind-1 without requiring the app hashtag.</td>
                </tr>
                <tr>
                  <td><code>6</code> / <code>16</code></td>
                  <td><strong>Repost / generic repost</strong></td>
                  <td>Regular, stored (NIP-18).</td>
                  <td>Reposter</td>
                  <td><code>e</code> target, optional <code>p</code> target author, <code>k</code> target kind; kind 6 for kind-1 notes, kind 16 for other kinds; unrepost publishes NIP-09; summaries dedupe per author.</td>
                </tr>
                <tr>
                  <td><code>7</code></td>
                  <td><strong>Reaction</strong></td>
                  <td>Regular, stored (NIP-25).</td>
                  <td>Any reactor</td>
                  <td><code>e</code> target, <code>p</code> target author, <code>k</code> target kind; content <code>+</code>, <code>-</code> or emoji; latest reaction per author replaces earlier one in summaries; removal publishes NIP-09.</td>
                </tr>
                <tr>
                  <td><code>13</code> / <code>14</code> / <code>15</code></td>
                  <td><strong>NIP-59 seal / NIP-17 rumor / file message</strong></td>
                  <td>Inner events (rumor unsigned; seal signed by sender).</td>
                  <td>Sender</td>
                  <td>Rumor kind 14 text or kind 15 file message (<code>p</code> recipients, optional reply <code>e</code>, <code>subject</code>, file <code>url</code>/<code>file-type</code>/<code>x</code>/<code>size</code>/<code>dim</code>/<code>blurhash</code>/encryption metadata); sealed with NIP-44 and wrapped.</td>
                </tr>
                <tr>
                  <td><code>1059</code></td>
                  <td><strong>NIP-17/NIP-59 gift wrap</strong></td>
                  <td>Regular, stored.</td>
                  <td>Ephemeral random wrap key</td>
                  <td>Gift wrap addressed to each recipient and a sender copy (<code>p</code> tag, NIP-44 encrypted seal, NIP-59 randomized timestamp). Relays store ciphertext only; subscription via kind 1059 <code>#p</code>; sending routes through kind-10050 DM relays with configured-relay fallback; unwrap validates signature/rumor id/recipient and dedupes by rumor id.</td>
                </tr>
                <tr>
                  <td><code>9734</code> / <code>9735</code></td>
                  <td><strong>NIP-57 zap request / receipt</strong></td>
                  <td>Request signed locally; receipt regular, stored.</td>
                  <td>Zapper / LNURL provider</td>
                  <td>Kind-9734 request (<code>p</code> recipient, <code>amount</code> msats, optional <code>e</code>/<code>a</code>/<code>relays</code>/<code>lnurl</code>, comment); kind-9735 receipt validated against embedded signed request, bolt11 amount, target/author tags and LNURL <code>nostrPubkey</code>; confirmed sats only from valid receipts.</td>
                </tr>
                <tr>
                  <td><code>10000</code> / <code>10001</code> / <code>10003</code></td>
                  <td><strong>NIP-51 mute / pinned / bookmark lists</strong></td>
                  <td>Replaceable (one per author).</td>
                  <td>Identity owner</td>
                  <td>Mutes (<code>p</code>/<code>e</code>/<code>t</code>/<code>word</code>), pinned notes (own <code>e</code> ids), bookmarks (<code>e</code>/<code>a</code>); public plus optionally NIP-44 self-encrypted private entries stored as standard JSON tag arrays (legacy forms readable); unknown tags preserved.</td>
                </tr>
                <tr>
                  <td><code>10002</code> / <code>10050</code></td>
                  <td><strong>NIP-65 relay list / NIP-17 DM relays</strong></td>
                  <td>Replaceable (one per author).</td>
                  <td>Identity owner</td>
                  <td>NIP-65 <code>r</code> tags with optional <code>read</code>/<code>write</code> markers (unknown tags preserved; followed authors' read relays discovered for Following); NIP-17 DM relay list uses <code>relay</code> tags (also accepts <code>r</code>).</td>
                </tr>
                <tr>
                  <td><code>22242</code> / <code>27235</code></td>
                  <td><strong>NIP-42 AUTH / NIP-98 HTTP auth</strong></td>
                  <td>Sent on relay challenge / HTTP request.</td>
                  <td>Identity owner</td>
                  <td>NIP-42 kind 22242 with <code>relay</code> + <code>challenge</code> tags signed automatically on relay challenge; NIP-98 kind 27235 with <code>u</code>, <code>method</code> and optional <code>payload</code> SHA-256 sent as <code>Authorization: Nostr &lt;base64&gt;</code> for Blossom PUT uploads.</td>
                </tr>
                <tr>
                  <td><code>30000</code> / <code>30023</code></td>
                  <td><strong>NIP-51 custom list / NIP-23 article</strong></td>
                  <td>Addressable (<code>d = identifier</code>).</td>
                  <td>Identity owner / author</td>
                  <td>Custom lists carry <code>name</code>/<code>description</code> + public/private entries and delete via NIP-09 address tag; articles carry <code>title</code>, <code>summary</code>, <code>image</code>, <code>published_at</code>, <code>t</code> hashtags and plaintext content, edit by newer addressable version, delete via NIP-09 address tag.</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- ============================ FILTERS ============================ -->
        <section id="filters" class="doc-section">
          <h2><Hash :size="20" /> Hashtags &amp; filters</h2>
          <p>
            <strong>Proprietary Nostr Pub events use one configurable hashtag.</strong> WebRTC offers/answers/signals,
            audio metadata/control/presence, marketplace events and chunked kind-30077 media carry
            <code class="inline-code">["t", hashtag]</code> (default <code class="inline-code">nostr-pub</code>,
            normalized lowercase <code class="inline-code">[a-z0-9_-]</code>, changeable in Settings or
            <code class="inline-code">config.set({ hashtag })</code>) plus protocol marker tags. This isolates
            proprietary signaling namespaces on relays.
          </p>
          <p>
            <strong>Standard social interoperability does not require the app hashtag.</strong> The default
            <strong>Subscriptions</strong> feed reads kind-1 notes authored by your canonical NIP-02 kind-3 follow list
            (batched author filters); the <strong>Global</strong> tab is an opt-in view that reads public kind-1 notes
            without any <code class="inline-code">#t</code> filter. Kind-0 profiles, kind-3 follows, legacy kind-4 DMs,
            NIP-17 kind-1059 gift wraps, NIP-25 reactions, NIP-18 reposts, NIP-51 lists (10000/10001/10003/30000),
            NIP-65/10050 relay lists, NIP-23 articles and NIP-57 receipts are also read with standard NIP filters.
          </p>
          <div class="tag-cloud">
            <span class="badge badge-violet">t · hashtag (proprietary events)</span>
            <span class="badge badge-cyan">webrtc-offer</span>
            <span class="badge badge-cyan">webrtc-answer</span>
            <span class="badge badge-cyan">webrtc-signal</span>
            <span class="badge badge-amber">webrtc-private / webrtc-public</span>
            <span class="badge">mode-duplex / mode-broadcast / mode-relay</span>
            <span class="badge">d · event / list / article identifier</span>
            <span class="badge">p · recipient / author / participant</span>
            <span class="badge">a · 30069:pubkey:offerId</span>
            <span class="badge">e · event id</span>
            <span class="badge">k · target / deleted kind</span>
            <span class="badge">expiration · unix sec</span>
            <span class="badge badge-violet">store · storeId</span>
            <span class="badge badge-violet">nostr-store / nostr-store-image / nostr-store-order</span>
            <span class="badge badge-violet">nostr-store-public / nostr-store-private</span>
            <span class="badge badge-cyan">nostr-dm</span>
            <span class="badge badge-cyan">store-room</span>
            <span class="badge badge-cyan">imeta · NIP-92 media</span>
            <span class="badge badge-violet">r / relay · NIP-65 / NIP-17 relay lists</span>
            <span class="badge">search · NIP-50 only when advertised</span>
            <span class="badge">d / title / summary / published_at · NIP-23</span>
            <span class="badge">e / k / p · NIP-10, NIP-18, NIP-25, NIP-56</span>
            <span class="badge">amount / lnurl / bolt11 / description · NIP-57</span>
          </div>
          <CodeBlock :code="filterSamples" language="js" title="Filters used by the app (proprietary vs standard NIP reads)" />
          <ul class="doc-list">
            <li>
              <strong>Navigation resilience:</strong> the topbar/footer/brand hash links use a document-level click delegate that
              updates the route immediately (<code class="inline-code">location.hash</code> + reactive route) and also
              listens to <code class="inline-code">hashchange</code>/<code class="inline-code">popstate</code>, so embedded
              WebViews or delayed hash events no longer leave all navigation tabs unresponsive.
            </li>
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
              <strong>Proprietary deletions keep the hashtag; standard deletions do not need it.</strong> Legacy
              WebRTC/marketplace kind-5 events include <code class="inline-code">["t", hashtag]</code> so the offer feed
              sees removals through its <code class="inline-code">#t</code> filter. Social/FeedService also subscribes to
              kind-5 without a hashtag filter and accepts deletions only when signed by the deleted event's author.
            </li>
            <li>
              <strong>Feeds default to Subscriptions.</strong> On load the active feed is
              <code class="inline-code">'following'</code> (NIP-02 kind-3 authors); Home and default Social never show or
              fetch Global notes. Global public kind-1 notes are subscribed/fetched only when the explicit Global tab is
              selected (or <code class="inline-code">refreshGlobal()</code> is called); legacy v1 <code class="inline-code">global</code>
              preference storage is ignored on upgrade.
            </li>
            <li>
              <strong>Bounded queries.</strong> Global uses <code class="inline-code">{ kinds: [1], limit: 40 }</code>
              (configurable <code class="inline-code">?feedLimit=5..200</code>); Following batches up to 80 authors per
              filter over at most 24 filters and discovers NIP-65 read relays for a bounded prefix of followed authors
              when available, failing open to configured read relays.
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
            Tags contain only routing and privacy markers; the content is the encryption envelope. Private Pubs are
            <strong>never shown in Pubs Open Now</strong> — <code class="inline-code">offers.list()</code> and
            <code class="inline-code">offers.rooms()</code> return Public Pubs only, and the P2P tab has no private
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
              starts again on another open slot (up to 5 attempts). The payload is encrypted for Private Pubs like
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
                <tr><td><code>["t", hashtag]</code></td><td>always</td><td>App hashtag filter (default <code>nostr-pub</code>).</td></tr>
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
              used by Private Pubs. Unlocking happens in the browser; the password is never sent to a relay. Only the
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
          <CodeBlock :code="quickCatalog" language="js" title="Cross-store product catalog via window.NostrPub" />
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
          <CodeBlock :code="quickReports" language="js" title="Reporting stores/products via window.NostrPub" />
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
                <tr><td><strong>What “hidden” means</strong></td><td>Hidden stores are removed from the Stores directory/stat counts and detail view; hidden products are removed from store product grids, the Products catalog, recent products, categories and the API <code class="inline-code">stores.products()</code>/<code class="inline-code">stores.categories()</code> results. Moderation notes show how many reported listings are hidden. Because NIP-09 deletions are author-only, other clients cannot erase an author's kind-30070 event from relays — hiding is enforced deterministically by every Nostr Pub client from the public reports. The store owner can still delete or edit their own store; re-publishing keeps the same address so existing reports still apply.</td></tr>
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
              gone, reporting removes it from the Nostr Pub UI and API; the encrypted/plain store event may still exist
              on relays and be readable by other Nostr clients.
            </span>
          </div>
        </section>

        <!-- ============================ ORDERS & CART ============================ -->
        <section id="store-order-event" class="doc-section">
          <h2><ShoppingCart :size="20" /> Orders &amp; cart · kind 30072</h2>
          <p>
            Buying is a two-step, non-custodial flow. When a buyer clicks <strong>Add to cart</strong>, their browser
            publishes a buyer-authored addressable order event (<code class="inline-code">kind 30072</code>,
            <code class="inline-code">d = orderId</code>) with status <code class="inline-code">locked</code> (the
            protocol value kept for backwards compatibility). The product appears in the buyer's <strong>Cart</strong>
            tab and in the seller's store orders without blocking any other buyer from adding the same product. From
            the Cart the buyer can either start the integrated <strong>self-custodial 2-of-2 Bitcoin escrow</strong>
            payment workflow (see <a href="#escrow" class="text-link">Self escrow payments</a>), or settle directly in
            BTC to the store's wallet address/LNURL and mark the order <code class="inline-code">paid</code> (a newer
            replacement at the same address). The app is never a custodian: escrow funds sit in a P2WSH multisig
            address controlled by keys derived on the buyer's and seller's devices, and delivery/confirmation is
            arranged through encrypted Nostr messages.
          </p>
          <CodeBlock :code="orderEventSample" language="json" title="Order event — kind 30072" />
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
              <strong>No product locking or reservation.</strong> Any number of buyers can add the same product to
              their own carts; a buyer's order never blocks or overrides another buyer's cart. Adding to cart is not a
              payment and does not reserve stock. Direct settlement has no platform custody; self-escrow adds an
              on-chain 2-of-2 multisig that requires both parties' signatures to release or refund.
            </li>
            <li>
              <strong>Self-escrow integration.</strong> In-cart orders expose <strong>Pay with self escrow</strong> in
              the Cart; the seller sees the incoming encrypted request in the store's Buyer orders panel. Escrow
              contract/action events are public Nostr records (kinds 30073 / 1074) so both sides derive the same state
              from relays; once escrow release is broadcast, the buyer's client automatically marks the order
              <code class="inline-code">paid</code> and it moves to the Cart's Paid section.
            </li>
            <li>
              <strong>Cart states.</strong> The Cart tab reads your own orders from the feed and decrypts each order's
              store (or uses a local snapshot in <code class="inline-code">nw.v1.cart.meta.&lt;pubkey&gt;</code>) to
              show product name, description, price in fiat + approximate BTC / sats, and the seller's payment method
              and address. In-cart items can be marked paid or removed; <code class="inline-code">Paid</code> items stay
              listed until removed. Both removing a cart item and deleting a paid item use NIP-09 kind 5 deletions
              authored by the buyer.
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
          <h2><Bitcoin :size="20" /> Bitcoin escrow — 2-of-3 P2WSH multisig with independent arbitrator</h2>
          <p>
            Marketplace checkout creates immutable per-seller order snapshots and a native SegWit
            <strong>P2WSH 2-of-3 multisignature Bitcoin address</strong> whose witness script is
            <code class="inline-code">OP_2 &lt;buyerBitcoinKey&gt; &lt;sellerBitcoinKey&gt; &lt;arbitratorBitcoinKey&gt; OP_3 OP_CHECKMULTISIG</code>.
            Buyer, seller and an independently selected arbitrator each control their own key; any two can authorise
            release/refund and no single participant or platform operator can spend. A disclosed arbitrator fee is
            included in the escrow deposit and paid only through the co-signed spend transaction; every co-signer
            validates the BIP174 PSBT inputs/outputs/fees before signing. Real-time payment tracking verifies deposits,
            confirmations, reorgs, release and refund transactions on-chain (Nostr claims never mark funds secured).
            Legacy 2-of-2 P2WSH self-escrow kind-30073 v1 contracts remain readable for backward compatibility and
            preserve their original flow (no arbitrator; release/refund need both signatures). Full details, recovery
            matrix and trust assumptions: <code class="inline-code">docs/MARKETPLACE.md</code>.
          </p>
          <CodeBlock :code="quickEscrow" language="js" title="Payment workflow — checkout, 2-of-3 escrow, tracking & disputes via window.NostrWebRTC" />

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
          <h2><MessagesSquare :size="20" /> Your Mates &amp; direct messages · kind 3 / 4 / 17</h2>
          <p>
            The <strong>Messenger</strong> tab is a complete interoperable Nostr DM client.
            <code class="inline-code">kind 3</code> (canonical NIP-02 replaceable contact/follow list, shared with the
            Social Subscriptions feed) stores contacts; new ordinary text/file messages default to
            <strong>NIP-17 private DMs</strong> (kind-14/15 rumors sealed with NIP-44 and NIP-59, gift-wrapped as
            kind 1059 to each recipient and a sender copy); legacy <code class="inline-code">kind 4</code>
            <strong>NIP-04</strong> and NIP-44 DMs remain readable and structured app control messages remain on NIP-04.
            The UI shows contacts, conversations, unread badges, transport badges, encrypted threads, replies, copy,
            load-older, file attachments, cached profile avatars and Private Pub invitation cards.
          </p>
          <CodeBlock :code="contactSample" language="json" title="Contact / follow list — canonical NIP-02 kind 3" />
          <CodeBlock :code="nip17Sample" language="json" title="New default — NIP-17 rumor + NIP-59 seal / kind-1059 gift wrap" />
          <CodeBlock :code="dmSample" language="json" title="Legacy direct message — kind 4 (NIP-04 / NIP-44)" />
          <div class="callout">
            <Info :size="16" />
            <span>
              <strong>Three encryption layers coexist.</strong> Room offers/answers/signals and stores use the app's
              PBKDF2 + AES-256-GCM password envelope (anyone with the password can decrypt). New ordinary DMs use
              <strong>NIP-17</strong>: NIP-44 v2 authenticated encryption inside NIP-59 seals and ephemeral-key kind-1059
              gift wraps addressed to the recipient and sender copy. Legacy direct messages use <strong>NIP-04</strong>
              (ECDH shared secret, AES-256-CBC with <code class="inline-code">?iv=</code>) or NIP-44 inside kind 4
              (including Dating envelopes and structured app control messages). Do not confuse the envelopes when
              implementing a client.
            </span>
          </div>
          <ul class="doc-list">
            <li>
              <strong>Subscriptions.</strong> NIP-17: <code class="inline-code">{ kinds: [1059], "#p": [me], limit: 250 }</code>
              on configured read relays plus your own kind-10050 DM relays; legacy incoming:
              <code class="inline-code">{ kinds: [4], "#p": [me], limit: 200 }</code>; own legacy copies:
              <code class="inline-code">{ kinds: [4], authors: [me], limit: 200 }</code>; contacts:
              <code class="inline-code">{ kinds: [3], authors: [me] }</code> (no <code class="inline-code">#t</code>
              filter required). Legacy kind-4 plaintext is decrypted with NIP-04 when it contains
              <code class="inline-code">?iv=</code>, otherwise NIP-44 is attempted. NIP-17 unwrapping validates wrap
              signature, NIP-44 decrypt, rumor kind/id/p-tags and local recipient/sender, and deduplicates by rumor id.
            </li>
            <li>
              <strong>Game wraps on the same kind-1059 channel.</strong> The game platform reuses NIP-44/NIP-59 gift
              wraps for encrypted kind-1081 game invitations/responses and kind-1082 Sueca hands; unwrapping validates
              the wrap signature, NIP-44 decryption, rumor kind/schema and recipient identity, and game services ignore
              ordinary kind-14/15 DM rumors while Messenger ignores game rumor kinds.
            </li>
            <li>
              <strong>Sending &amp; relay routing.</strong> <code class="inline-code">messenger.sendMessage(peer, text)</code>
              defaults to NIP-17; pass <code class="inline-code">{ transport: 'nip4' }</code> for an explicit legacy
              NIP-04 kind-4 send. NIP-17 consults the recipient's kind-10050 DM relay list first and falls back to the
              configured write relays; a sender copy wrap is published to the sender identity and shown in the local
              thread. NIP-17/NIP-44 require the local identity secret key (NIP-07-only mode cannot encrypt/decrypt DMs).
              Optional reply/subject metadata and kind-15 file messages
              (<code class="inline-code">url</code>/<code class="inline-code">file-type</code>/<code class="inline-code">x</code>/<code class="inline-code">size</code>/<code class="inline-code">dim</code>/<code class="inline-code">blurhash</code>/<code class="inline-code">alt</code>)
              use <code class="inline-code">sendFileMessage()</code> (uploads need a configured Blossom server).
            </li>
            <li>
              <strong>Message model.</strong> NIP-17 messages are indexed by rumor id, legacy messages by event id, with
              optimistic status <code class="inline-code">sending → sent</code> (or <code class="inline-code">failed</code>
              when no relay accepts it) and <code class="inline-code">transport: 'nip17' | 'nip4'</code>. Unread state and
              last-read timestamps are stored locally in
              <code class="inline-code">nw.v1.messenger.read.&lt;pubkey&gt;</code>; opening a thread marks messages read.
              <code class="inline-code">loadOlder(peer)</code> fetches older legacy kind-4 and kind-1059 events.
            </li>
            <li>
              <strong>Structured payloads inside legacy DMs.</strong> Plain text is sent as-is; room invitations are JSON
              objects (<code class="inline-code">{ v:1, type:"room-invite", …, purpose?: "call", media?: "audio" | "video" }</code>)
              serialized inside the NIP-04 plaintext. Call control signals
              (<code class="inline-code">{ v:1, type:"call-signal", callId, roomId, status:"declined" | "busy" | "cancelled" | "ended" }</code>)
              are encrypted DMs too but tracked separately and never rendered as chat bubbles. Self-escrow requests
              (<code class="inline-code">{ v:1, type:"escrow-request", … }</code>), order snapshots/updates and dispute
              messages are also tracked separately. Live location updates
              (<code class="inline-code">{ v:1, type:"live-location", sessionId, lat, lng, accuracy?, label?, active, updatedAt }</code>)
              render as map cards; all updates for one author + session replace the same card in place. Any JSON
              starting with <code class="inline-code">{</code> that is not a recognized structured type is shown as
              ordinary text.
            </li>
            <li>
              <strong>Contact sync &amp; canonical follows.</strong> <code class="inline-code">p</code> tags carry the
              contact hex pubkey; the optional 4th tag element is the petname. Unknown tags and relay-map
              <code class="inline-code">content</code> are preserved on update. The newest valid relay kind-3 event wins;
              legacy local contacts in <code class="inline-code">nw.v1.contacts.&lt;pubkey&gt;</code> migrate into the
              canonical graph when needed. Adding/removing contacts or follows publishes a new kind-3 event with a
              strictly increasing <code class="inline-code">created_at</code> (still including a legacy app <code class="inline-code">t</code>
              tag for older Nostr Pub clients; readers do not require it).
            </li>
            <li>
              <strong>Privacy caveat.</strong> NIP-17 hides message content from relays and prevents sender/recipient
              correlation through the gift-wrap ephemeral key and randomized timestamp, but relays still observe
              wrap volume/timing and recipient <code class="inline-code">p</code> tags; the sender copy is a real wrap to
              the sender identity. Legacy NIP-04 encrypts content but leaves sender pubkey, recipient
              <code class="inline-code">p</code> tag, timestamps, hashtag and ciphertext length public, with no forward
              secrecy/deniability. Invitation passwords always travel inside the encrypted DM, never in plaintext on
              relays.
            </li>
          </ul>
        </section>

        <!-- ============================ INTEROPERABLE SOCIAL / NOSTR ============================ -->
        <section id="social-nostr" class="doc-section">
          <h2><Globe :size="20" /> Interoperable social client — feeds, NIPs, NIP-17, relays, search &amp; zaps</h2>
          <p>
            The <strong>Social</strong> tab is a standard Nostr client over the existing identity and relay layer.
            <strong>Subscriptions</strong> is the default feed: kind-1 notes from the canonical NIP-02 kind-3 follow
            list (also the Messenger contact list), batched into author filters of 80 (at most 24 filters), with
            NIP-65-discovered read relays merged for a bounded prefix when available. <strong>Global</strong> public
            kind-1 notes are <strong>not shown or fetched by default</strong> (including on Home); the Global tab is an explicit
            opt-in that reads public notes with no hashtag required. Both feeds use bounded queries, signature verification,
            dedupe, local cache (<code class="inline-code">nw.v1.social.feed.cache.v1</code>), live updates while active,
            independent <code class="inline-code">until</code>/<code class="inline-code">limit</code> pagination and
            NIP-09/NIP-51/platform-moderation filtering. Deep-linked profile/notification posts open as a focused
            conversation inside Subscriptions without switching to Global.
          </p>
          <CodeBlock :code="quickSocial" language="js" title="Social client — feeds, search, follows, lists, articles, zaps, relays &amp; signer" />
          <h3>Implemented NIP matrix and honest limits</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>NIP</th><th>Implemented behavior</th><th>Limits / notes</th></tr>
              </thead>
              <tbody>
                <tr><td>NIP-01</td><td>Events, signatures, filters, replaceable/addressable semantics, pagination.</td><td>Relay coverage varies.</td></tr>
                <tr><td>NIP-02</td><td>Canonical kind-3 follows/contacts with petname (4th <code>p</code> element); followers indexed from others' kind-3 events; unknown tags/<code>content</code> preserved.</td><td>Reads require no hashtag; published kind-3 keeps legacy <code>t</code> tag.</td></tr>
                <tr><td>NIP-04</td><td>Legacy kind-4 DMs (<code>AES-256-CBC</code> + <code>?iv=</code>) decrypted and shown; explicit <code>{ transport: 'nip4' }</code> sending; structured app control messages.</td><td>No forward secrecy/deniability; relays see metadata.</td></tr>
                <tr><td>NIP-05</td><td><code>name@domain</code> lookup against <code>https://domain/.well-known/nostr.json</code>; exact pubkey match; cached 24h verified / 10min failure.</td><td>Depends on domain CORS/availability; failures shown unverified.</td></tr>
                <tr><td>NIP-07</td><td>Explicit connect/disconnect; async public-event signing; signature + pubkey consistency checks; local identity preserved; NIP-42 AUTH signing.</td><td>Public-event signing only: no NIP-44/NIP-04 encryption/decryption, no NIP-17, no NIP-49 export; legacy sync paths and Dating/marketplace still need local key. NIP-46/NIP-55 not implemented.</td></tr>
                <tr><td>NIP-09</td><td>Kind-5 deletion for own notes/reactions/reposts/lists/articles; author-checked filtering; deletion ownership enforced.</td><td>Best effort — relays may retain events.</td></tr>
                <tr><td>NIP-10</td><td>Marked root/reply <code>e</code> tags + <code>p</code> tags; parser also understands legacy positional replies; thread modal queries <code>#e</code>.</td><td>Legacy unmarked replies interpreted best-effort.</td></tr>
                <tr><td>NIP-11</td><td>Relay info fetch (name/description/<code>supported_nips</code>/limitations); stored per relay; used for NIP-50 detection and Settings status.</td><td>Relay must expose CORS/NIP-11; dev relay does not.</td></tr>
                <tr><td>NIP-17 / NIP-44 / NIP-59</td><td>New ordinary text/file DMs: kind-14/15 rumor → NIP-44 kind-13 seal → kind-1059 gift wrap to recipient + sender copy; kind-10050 relay routing with write-relay fallback; rumor-id dedupe; legacy kind-4 NIP-04/NIP-44 reads.</td><td>Requires local key; relays observe wrap volume/timing and recipient <code>p</code> tags; sender copy is a real wrap to sender. No multi-device remote signing.</td></tr>
                <tr><td>NIP-18</td><td>Kind-6 repost for kind-1 notes, kind-16 generic repost, unrepost via NIP-09, per-author dedupe.</td><td>Summaries client-derived.</td></tr>
                <tr><td>NIP-19 / NIP-21</td><td><code>npub</code>, <code>nprofile</code>, <code>note</code>, <code>nevent</code>, <code>naddr</code> parsing/encoding and <code>nostr:</code> share URIs; entity search.</td><td>Secret keys (<code>nsec</code>/<code>ncryptsec</code>) are rejected and never displayed/searched.</td></tr>
                <tr><td>NIP-23</td><td>Kind-30023 articles (<code>d</code>, <code>title</code>, <code>summary</code>, <code>image</code>, <code>published_at</code>, <code>t</code> tags); publish/edit/resolve/list/delete; <code>ArticleModal</code>.</td><td>Address deletion is best effort; edits require own identity.</td></tr>
                <tr><td>NIP-25</td><td>Kind-7 reactions (<code>+</code>/<code>-</code>/emoji, <code>e</code>/<code>p</code>/<code>k</code>); latest per author replaces earlier; removal publishes NIP-09.</td><td>Totals are client-side.</td></tr>
                <tr><td>NIP-42 / NIP-98</td><td>Kind-22242 AUTH signed automatically on relay challenge (<code>relay</code>/<code>challenge</code>); kind-27235 HTTP auth (<code>u</code>/<code>method</code>/<code>payload</code>) for Blossom PUT uploads.</td><td>Relay must challenge; local key or NIP-07 required.</td></tr>
                <tr><td>NIP-49</td><td>Explicit-password <code>ncryptsec1…</code> export/import; preserves local identity; no automatic export/logging.</td><td>Local identity signer only; password strength is user responsibility.</td></tr>
                <tr><td>NIP-50</td><td>Search filter sent only to relays advertising NIP-50 via NIP-11; local cached posts/articles/profiles plus hashtag relay fallback always used.</td><td>No global full-text search when no relay advertises NIP-50.</td></tr>
                <tr><td>NIP-51</td><td>Kind-10000 mutes, kind-10001 pins (own notes), kind-10003 bookmarks, kind-30000 custom lists; public and private entries; private entries are standard JSON tag arrays encrypted with NIP-44 (legacy forms readable); unknown tags preserved.</td><td>Private entries need local key; enforcement client-side.</td></tr>
                <tr><td>NIP-56</td><td>Standard kind-1984 social reports from posts/profiles (<code>p</code>/<code>e</code>/<code>report</code>) distinct from legacy marketplace moderation rules.</td><td>Public immutable events; client-side hiding only.</td></tr>
                <tr><td>NIP-57</td><td>Kind-0 <code>lud16</code>/<code>lud06</code> → LNURL-pay; signed kind-9734 request; BOLT11 invoice; WebLN/external wallet; kind-9735 receipt validation (signature, embedded request, bolt11 amount, tags, LNURL <code>nostrPubkey</code>).</td><td>Invoice ≠ payment; confirmed sats only after valid receipt; LNURL provider sees client query/IP.</td></tr>
                <tr><td>NIP-65 / NIP-17 DM lists</td><td>Kind-10002 <code>r</code> read/write markers (unknown tags preserved) + relay discovery for Following; kind-10050 <code>relay</code> tags for NIP-17 inbox routing.</td><td>Advisory; disabled local relays stay excluded; dev relay does not serve NIP-11.</td></tr>
                <tr><td>NIP-92</td><td><code>imeta</code> parsing/publishing (<code>url</code>, <code>m</code>, <code>dim</code>, <code>alt</code>, <code>x</code>, <code>blurhash</code>) and safe content media URLs; http(s)-only validation.</td><td>Scripts/SVG/data URLs rejected; remote media loads reveal IP to host.</td></tr>
                <tr><td>NIP-B7 / NIP-98</td><td>User-configured HTTPS Blossom servers (HTTP localhost only); <code>PUT /upload</code> with NIP-98 auth + <code>X-SHA-256</code>; SHA-256/URL safety checks; fallback to chunked kind-30077 media.</td><td>No hardcoded server; no encrypted Blossom uploads/BUD extras.</td></tr>
              </tbody>
            </table>
          </div>
          <h3>Profiles, search, notifications &amp; media</h3>
          <ul class="doc-list">
            <li><strong>Profiles:</strong> kind-0 metadata is sanitized (bounded fields, http(s) URLs only, lowercase <code>lud16</code>), newest valid event wins, avatars/names fall back to shortened npub; NIP-05 badge only after exact domain verification.</li>
            <li><strong>Search:</strong> local cached posts/articles/profiles, NIP-19/NIP-21 entity resolution, NIP-05 resolution, hashtag queries and NIP-50 relay search when advertised, with visible fallback warnings. Secret inputs are rejected.</li>
            <li><strong>Notifications:</strong> replies, mentions, reactions, reposts, new followers (baseline on EOSE), validated zap receipts and incoming NIP-17/legacy DMs are deduplicated/persisted per identity, filtered by mutes/deletions and merged into the bell modal alongside existing speaking/donation/order/Dating/moderation alerts.</li>
            <li><strong>Media:</strong> posts support standard NIP-92 <code>imeta</code>, safe content URLs, existing chunked kind-30077 media and optional Blossom uploads; image sizes are limited and MIME/type validated; unsafe URL schemes are dropped.</li>
            <li><strong>Key safety:</strong> secret keys are never automatically logged/exported/search-indexed; <code>exportNsec</code>/<code>exportNcryptsec</code> run only on explicit calls; the local nsec stays in <code>localStorage</code> (browser profile = trust boundary).</li>
          </ul>
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Interoperability boundaries:</strong> NIP-07 signs public events only; NIP-17/NIP-44, NIP-49 export,
              marketplace, Dating and anonymous-governance cryptography still need the local identity key. NIP-46/NIP-55
              are not implemented. NIP-11/NIP-42/NIP-50 depend on relay support; the bundled dev relay implements none of
              them, so search falls back to local/hashtag results. A zap invoice is not a confirmed payment until a valid
              kind-9735 receipt matching the LNURL <code>nostrPubkey</code> is verified. NIP-17 hides content and
              sender/recipient correlation in wraps but relays still observe volume/timing and recipient tags; legacy
              NIP-04 lacks forward secrecy/deniability.
            </span>
          </div>
        </section>

        <!-- ============================ LIVE LOCATION ============================ -->
        <section id="live-location" class="doc-section">
          <h2><MapPin :size="20" /> Live location in chat — real-time, encrypted, both peers</h2>
          <p>
            In any Messenger thread either peer — or both simultaneously — can click <strong>Share Your Location</strong>.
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
          <h3>Pub Chat (P2P WebRTC data channel, Pub Host + guests)</h3>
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
          <h2><Radio :size="20" /> Pub invitations &amp; seller Public Pubs</h2>
          <h3>Private Pub invitation with a generated strong password</h3>
          <p>
            In a Messenger thread, <strong>Invite to the Pub</strong> creates a Private Pub (or reuses the Private
            Pub you are already hosting) and sends your mate an encrypted invitation via NIP-04. Call-mode invitations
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
              is never listed in Pubs Open Now. If delivering the DM fails, a newly created room is closed so no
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
              <strong>Private Pubs are invite-only and hidden from Pubs Open Now.</strong> Neither the P2P tab nor
              <code class="inline-code">offers.list()</code> / <code class="inline-code">offers.rooms()</code> will
              show a Private Pub; there is no public “Private Pub” card. The encrypted kind-30069 offers still exist
              on relays so the invited guest (or anyone given the room key + password) can join, and
              <code class="inline-code">joinRoom('&lt;hostPubkey&gt;:&lt;roomId&gt;:private', { password, … })</code>
              works when those credentials are known. Public seller rooms linked to a store are public and do appear in
              Pubs Open Now under the seller's name.
            </span>
          </div>
          <CodeBlock :code="inviteSample" language="json" title="RoomInvite JSON + store-linked public room tags" />

          <h3>Seller Public Pubs under the seller's store name</h3>
          <p>
            Store owners can publish a <strong>public</strong> WebRTC room attached to their store
            (<code class="inline-code">stores.publishPublicRoom(address, options)</code> or the
            <strong>Publish public room</strong> button in their store detail). The host name is set to the store name,
            and every public kind-30069 offer slot carries <code class="inline-code">["t", "store-room"]</code> plus
            <code class="inline-code">["store", storeId]</code> tags (and the matching optional
            <code class="inline-code">storeId</code> field in the offer payload). The offers feed groups them like any
            public room and exposes <code class="inline-code">RoomGroup.storeId</code>; Private Pubs (seller invitations)
            remain hidden from Pubs Open Now.
          </p>
          <ul class="doc-list">
            <li>
              <strong>Viewers can join from the store.</strong> The Stores tab shows a live <em>Public Pub live</em>
              badge on the store card and a panel in the store detail showing the room title and
              <em>Pub Host &lt;store name&gt;</em>. Clicking <strong>Enter the Pub</strong> opens the normal Enter the Pub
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
            (<strong>Start an Audio Call</strong> / <strong>Start a Video Call</strong>). The caller generates a fresh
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
              appears in plaintext on relays; the call offer stays encrypted and hidden from Pubs Open Now.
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
              invite host name), audio/video badge, password-protected Private Pub badge, and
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
              the call's kind-30069 offers use AES-256-GCM password encryption and are hidden from Pubs Open Now and
              <code class="inline-code">offers.list()</code>/<code class="inline-code">offers.rooms()</code>. The incoming
              call screen appears automatically only while the recipient's app is open/online and the invitation is
              fresh; offline recipients see the encrypted call invitation card in the Messenger thread instead. Like all
              NIP-04 DMs and private offers, relays can observe pubkeys, timestamps, hashtags, ciphertext sizes and
              timing metadata even though they cannot read the password, media or call signaling content.
            </span>
          </div>
        </section>

        <!-- ============================ POST AUDIO ============================ -->
        <section id="audio-conversations" class="doc-section">
          <h2><Mic :size="20" /> Post audio conversations &amp; decentralized P2P relay tree</h2>
          <p>
            Every post can host a live audio conversation owned by the post creator. Listeners join without a
            microphone; speaking permission is enforced cryptographically and every audio frame is end-to-end encrypted
            inside WebRTC data channels along a dynamically balanced relay tree (never a full mesh, never a centralized
            SFU). The implementation reuses the existing Nostr identity/relay layer, ephemeral kind-20069 signaling and
            the shared WebRTC connection helpers.
          </p>
          <div class="principles">
            <div class="principle">
              <strong>Explicit microphone privacy.</strong> Joining never captures or transmits microphone audio.
              Capture begins only after <strong>Enable microphone</strong> or an explicit press-to-talk gesture.
              Push-to-talk starts transmitting while held and stops immediately on release/cancel/focus loss/unmount;
              optional local Voice Activity Detection uses adaptive noise floor + attack/hangover hysteresis. Revoked or
              unauthorized participants cannot transmit; the UI clearly separates <em>microphone disabled</em>,
              <em>locally active</em>, <em>voice detected</em>, <em>transmitting</em> and <em>permission unavailable</em>.
            </div>
            <div class="principle">
              <strong>Speaking permissions.</strong> Policies: <code class="inline-code">open</code>,
              <code class="inline-code">password</code>, <code class="inline-code">moderator</code> or
              <code class="inline-code">password+moderator</code>. The creator changes policy/password in metadata
              (incrementing <code class="inline-code">authVersion</code>, which immediately invalidates old grants);
              moderators approve/reject request-to-speak events, revoke speakers and remove disruptive participants.
            </div>
            <div class="principle">
              <strong>Password proof without plaintext storage.</strong> A fresh 16-byte salt and 210,000 PBKDF2-SHA-256
              iterations derive a 32-byte key mapped to a secp256k1 key. Only the compressed public key and salt are
              published in kind 30079. A listener signs the canonical request text
              (<code class="inline-code">conversationId|requestId|requester|issuedAt</code>) with the derived private
              key; any moderator verifies with the public key. The password is never stored or published; proofs are
              bound to request id/requester/timestamp and expire with authVersion changes.
            </div>
            <div class="principle">
              <strong>Dynamic relay tree.</strong> All participants publish presence with health/load/max-children
              metrics. A deterministic planner roots the creator while online (otherwise the healthiest/lowest-pubkey
              peer), limits fan-out/depth and reduces capacity for unhealthy/overloaded peers. Each peer knows its
              parent, children, active connections and forwarded streams; parent loss triggers presence TTL expiry,
              automatic re-rooting/reparenting and reconnection without leaving the room.
            </div>
            <div class="principle">
              <strong>Loop/duplicate prevention.</strong> Each stream is identified by the speaker pubkey and monotonic
              sequence number; relays forward a packet only once per bounded replay window, decrement a mutable TTL,
              never forward back to sender/origin and reject streams from unauthorized or revoked speakers.
            </div>
            <div class="principle">
              <strong>Dedicated participant view &amp; active-speaker detection.</strong> A responsive paginated
              <code class="inline-code">ParticipantView</code> shows avatar/name, distinct Creator/Moderator/Speaker/Listener
              role badge, mic state, connection state (this device / direct P2P link / relay tree), level meter and
              active-speaker highlight. Speaking is detected from actual PCM RMS with smoothing, attack/release
              hysteresis and simultaneous-speaker support — microphone activation alone never marks someone speaking.
            </div>
            <div class="principle">
              <strong>Optional conversation recording to real MP4.</strong> Creator/moderators (per
              <code class="inline-code">recordingPolicy</code>) can mix local capture + all decrypted remote PCM frames
              locally through an isolated gain/compressor/limiter Web Audio graph. Recording start/stop is announced via
              signed kind-1075 <code class="inline-code">recording-start</code>/<code class="inline-code">recording-stop</code>
              events so every participant sees an indicator and gets notified. Video is a branded 1280×720 @ 15 fps
              canvas composition encoded with supported MediaRecorder MP4 MIME (H.264 + Opus preferred, never WebM
              renamed as MP4), validated for ISO-BMFF <code class="inline-code">ftyp</code>, previewed/downloaded/shared/
              deleted and stored in local IndexedDB history. See the Developer Documentation page
              (<a class="doc-link" href="#/developers">#/developers</a>) for the full lifecycle and ffprobe criteria.
            </div>
            <div class="principle">
              <strong>Camera &amp; screen sharing in post conversations.</strong> Authorized speakers can enable their camera
              (<code class="inline-code">getUserMedia</code>) or share a screen/window
              (<code class="inline-code">getDisplayMedia</code>). Frames are resized to compact JPEG chunks (480×270 camera
              at ~3 fps, 640×360 screen at ~2 fps), split into ≤6 KB chunks and AES-256-GCM encrypted with the same
              conversation media key as audio. Version-2 binary packets travel over the same P2P relay tree/data channel;
              relays decrement TTL and forward ciphertext without the key. A live video stage shows local previews and
              decrypted remote tiles to everyone; listeners can watch but need speaking permission to share; revocation
              stops capture immediately. Recording composition includes the latest camera/screen snapshots. Older v1
              clients ignore version-2 video packets (so they do not relay them), and screen capture depends on browser/
              WebView <code class="inline-code">getDisplayMedia</code> support — errors are shown honestly.
            </div>
            <div class="principle">
              <strong>End-to-end encrypted media hops.</strong> Audio is 16 kHz mono PCM framed into binary packets and
              encrypted with AES-256-GCM using a conversation media key. The key is generated by the creator and
              delivered only inside NIP-04 encrypted ephemeral signals; intermediate relay peers parse only the routing
              header and forward ciphertext untouched — they cannot decrypt audio. Standard WebRTC audio tracks would
              be decoded/re-encoded per peer, so application-level encrypted frames in WebRTC data channels are used
              specifically to preserve confidentiality across every relay hop.
            </div>
          </div>
          <CodeBlock :code="quickAudio" language="js" title="Audio conversation API: policy, request-to-speak, PTT/VAD and P2P tree" />
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Scalability &amp; privacy limits.</strong> This is a real P2P forwarding tree, not infinite
              scale: upstream bandwidth, NAT traversal (STUN/TURN), mobile battery and browser connection limits still
              bound capacity. Each active speaker consumes roughly 250 kbps at 16 kHz mono PCM; relays forward streams
              for their subtree. WebRTC DTLS encrypts each hop and the additional AES-GCM layer keeps media opaque to
              intermediate participants running forwarding code; any authorized listener still possesses the media key
              by design. Password-protected speaking uses a public password verifier, so weak passwords can be
              dictionary-tested offline — choose strong passwords or use moderator approval.
            </span>
          </div>
        </section>

        <!-- ============================ DONATIONS ============================ -->
        <section id="donations" class="doc-section">
          <h2><Bitcoin :size="20" /> Post-linked Bitcoin donations · kind 30080</h2>
          <p>
            Post authors can enable Bitcoin donations by embedding a <code class="inline-code">donation</code> object in
            the post payload or publishing a signed <code class="inline-code">donation-config</code> event (kind 30080,
            <code class="inline-code">d = cfg_&lt;postId&gt;</code>). Donors create signed donation request events with a
            unique <code class="inline-code">donationId</code>, post reference, donor identity, integer satoshi amount,
            payment address/network and optional txid proof. Donations appear inline in the post discussion as distinct
            system events (with avatar, display name, amount in sats/BTC, status, timestamp and transaction explorer
            link) and can be isolated with the <strong>Donations only</strong> filter.
          </p>
          <div class="principles">
            <div class="principle">
              <strong>Chain-verified states only.</strong> Events never mark a donation confirmed. The donation service
              verifies the txid against the configured Esplora-compatible Bitcoin provider (output script for the
              requested address, amount ≥ requested integer sats, confirmations ≥ 1). States are
              <code class="inline-code">pending</code>, <code class="inline-code">detected</code>,
              <code class="inline-code">confirming</code>, <code class="inline-code">confirmed</code>,
              <code class="inline-code">failed</code> and <code class="inline-code">expired</code>.
            </div>
            <div class="principle">
              <strong>Accurate summaries.</strong> Each post summary totals only <code class="inline-code">confirmed</code>
              donations; pending, detected, failed and expired payments are excluded. Repeated verification/events are
              deduped by donation id and transaction id, and donations are strictly associated with their post id.
            </div>
            <div class="principle">
              <strong>Privacy and trust.</strong> Public events reveal donor pubkey/display name, post, amount, Bitcoin
              address and txid — never a private key. Verification queries leak txids/addresses to the configured
              blockchain API, just like marketplace payment tracking. A donor's signed event can attach a txid, but
              only successful chain verification produces a confirmed display/total.
            </div>
          </div>
          <CodeBlock :code="quickDonations" language="js" title="Donations API: config, pending request, chain-verified totals" />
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
            JSON for private events (Private Pubs, private stores and private store images). Direct messages carry
            NIP-04 ciphertext instead. All payloads carry <code class="inline-code">v: 1</code> and a
            <code class="inline-code">type</code> discriminator.
          </p>
          <CodeBlock :code="payloadReference" language="ts" title="Payload shapes" />
        </section>

        <!-- ============================ DATING ============================ -->
        <section id="dating" class="doc-section">
          <h2><Heart :size="20" /> Dating — privacy, ZK age proof, E2E &amp; moderation</h2>
          <p>
            The <strong>Dating</strong> tab (<code class="inline-code">#/dating</code>) is a serverless, privacy-first
            dating platform using the same Nostr identity and relays as the rest of Nostr Pub. There is no separate
            account, backend, database or moderator master key. Full architecture, schemas, cryptography, threat
            model and limitations are in
            <a class="text-link" href="https://github.com/hdlopesrocha/nostr-pub/blob/main/docs/DATING.md" target="_blank" rel="noopener">docs/DATING.md</a>.
          </p>
          <div class="principles">
            <div class="principle">
              <strong>Private profiles, controlled discovery.</strong>
              <code class="inline-code">30091</code> stores the full profile, date of birth, preferences and matches in a
              self-addressed NIP-44 envelope. <code class="inline-code">30090</code> publishes only the fields/photos
              enabled by visibility switches, encrypted with a hashtag-derived directory key (opaque to generic relay
              clients, but intentionally readable by Dating clients — not a secrecy guarantee). Hidden/matches-only/
              unavailable/inactive visibility publishes a tombstone; matches receive a matches-only card over NIP-44 DM.
            </div>
            <div class="principle">
              <strong>Encrypted photos and coarse location.</strong>
              Images are validated (JPEG/PNG/WebP/GIF magic bytes; SVG rejected), re-encoded through canvas to strip
              metadata, encrypted with a fresh AES-256-GCM key per photo and stored as kind-30092 chunks. Public,
              matches-only and private photo scopes are enforced by key distribution; private photos never enter any
              card. Geographic coordinates are rounded to 1 decimal degree (~11 km) before storage/publishing.
            </div>
            <div class="principle">
              <strong>Real ZK 18+ proof + honest issuer trust model.</strong>
              <code class="inline-code">datingZk.ts</code> generates a secp256k1 Pedersen commitment and 16-bit
              bitwise Chaum-Pedersen OR range proof with Fiat-Shamir (no trusted setup), bound to the subject pubkey,
              cutoff date and issuance time. It proves the committed date is 18+ without revealing DOB, but cannot by
              itself prove the date is truthful: without configured trusted issuers it is labelled
              <strong>self-attested</strong>. Optional compressed-secp256k1 issuer credentials sign the subject,
              cutoff and proof commitment and are required when <code class="inline-code">trustedAgeIssuers</code> is
              configured (with expiry; no global revocation; issuer trust is a deployment choice).
            </div>
            <div class="principle">
              <strong>Encrypted likes, deterministic matches, double-encrypted chat.</strong>
              Likes and matches travel as NIP-44 encrypted kind-4 envelopes routed to Dating. Mutual likes create a
              deterministic <code class="inline-code">matchId</code> from the sorted pubkey pair. Match messages use
              AES-256-GCM with a per-match key derived from the NIP-44 conversation key + matchId + key epoch, wrapped
              inside the NIP-44 DM (double encryption). Key rotation increments the epoch; attachments are
              re-encoded images inside the match ciphertext. Unmatch/block are enforced per client; relays cannot
              decrypt match content but still see pubkeys/timing/sizes.
            </div>
            <div class="principle">
              <strong>Sealed reports, evidence &amp; moderator dashboard.</strong>
              Reports (<code class="inline-code">30094</code>) and appeals (<code class="inline-code">30099</code>) are
              encrypted with random AES-256-GCM keys, each key NIP-44 wrapped to active moderators + governance roots
              at submission time. Selected messages and re-encoded screenshot evidence are included only when the
              reporter explicitly selects/attaches them; evidence chunks (<code class="inline-code">30098</code>) carry
              180-day retention expiration. Internal notes (<code class="inline-code">30097</code>) are sealed.
              Protected dashboard actions re-check current moderator role; evidence access refuses expired/unauthorized
              callers. Reporters are never exposed to targets through the report flow, though relays see the reporter
              signature/timestamp and envelope recipients.
            </div>
            <div class="principle">
              <strong>Root-signed governance &amp; immutable audit actions.</strong>
              Configured governance roots sign kind-30095 moderator lists with add/remove timestamps. Every action
              (assign, request-info, dismiss, warning, temporary suspension with signed expiresAt, permanent removal,
              expiring/permanent repeat-offender restriction, reopen, appeal claim/decision) is an immutable signed
              kind-1076 event. Enforcement/expiry/removal/restriction are derived deterministically by every client;
              removing a moderator takes effect immediately. Appeals require a different moderator when another active
              moderator exists; upheld/modified/overturned outcomes append history and preserve the original decision.
              Public audit reasons are visible on relays, so moderators should keep them policy-focused and avoid
              reporter-identifying details.
            </div>
          </div>
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Dating trust boundaries.</strong> Discoverable cards are readable by Dating clients and relay
              metadata (authors, timestamps, DM pairs, event sizes, public moderation actions) remains visible.
              Decentralized enforcement depends on honest clients; a modified client can ignore suspensions/removals.
              The ZK proof is self-attested unless a trusted issuer is configured, issuer credentials inherit issuer
              trust, and there is no server-side timer or remote wipe for already-downloaded data. Dating encryption and
              sync signing paths still require the local nsec key; the optional NIP-07 signer covers standard public
              social/relay events only, and NIP-46/NIP-55 signers are not implemented. This custom protocol has not had
              an independent security audit.
            </span>
          </div>
        </section>

        <!-- ============================ GAMES ============================ -->
        <section id="games" class="doc-section">
          <h2><Gamepad2 :size="20" /> Games — Chess, Portuguese Damas, Sueca &amp; Moedinha</h2>
          <p>
            The <strong>Games</strong> tab (<code class="inline-code">#/games</code>) is a complete relay-only games
            platform implementing protocol <strong>nostr-pub-games/1</strong> (version 1): no game server, central
            database, WebSocket backend or direct peer-to-peer game-state channel. The creator publishes an immutable
            addressable kind-<code class="inline-code">30100</code> lobby; every subsequent state transition is an
            immutable signed kind-<code class="inline-code">1080</code> action. Private invitations (kind
            <code class="inline-code">1081</code> rumor) and hidden Sueca hands (kind <code class="inline-code">1082</code>
            rumor) travel only inside NIP-44/NIP-59 kind-<code class="inline-code">1059</code> gift wraps. Full
            specification, rules, trust model and API examples:
            <a class="text-link" href="https://github.com/hdlopesrocha/nostr-pub/blob/main/docs/GAMES.md" target="_blank" rel="noopener">docs/GAMES.md</a>.
          </p>
          <div class="principles">
            <div class="principle">
              <strong>Immutable lobby + deterministic action chain.</strong>
              Kind 30100 carries core metadata (game type, title, creator, ruleset/version, visibility, min/max players,
              spectator policy, optional Chess time control, rematch link, expiry). Kind 1080 actions carry
              <code class="inline-code">actionType, actionId, seq, prevEventId, prevStateHash, actor, payload, stateHash,
              boardHash, createdAt</code>, tagged <code class="inline-code">g &lt;gameId&gt;</code> and
              <code class="inline-code">e &lt;lobbyEventId&gt;</code>. Every client verifies signature/schema, chain
              predecessor, actor/turn/legality and recomputed hashes, then replays in sequence order. Valid actions
              competing for the same sequence resolve deterministically by <strong>lowest event ID</strong>; stale,
              orphaned, duplicate, illegal or hash-mismatched actions are rejected and counted.
            </div>
            <div class="principle">
              <strong>Four complete games with selected rulesets.</strong>
              <strong>Chess</strong> uses chess.js (standard FIDE-style rules, castling, en passant, promotion,
              checkmate/stalemate, threefold, fifty-move, insufficient material, agreement/resignation; optional clocks
              are display-only with no trustless timeout claim). <strong>Portuguese Damas (FPD)</strong>: 8×8 dark
              squares, 12 men each, white first, forward-only men moves/captures, mandatory maximum capture (lei da
              quantidade), kings preferred on ties (lei da qualidade), promotion ends the turn, flying kings with
              non-adjacent capture rule, threefold/20-move/Forçada draws. <strong>Sueca</strong>: 4 players in two
              partnership teams, 40-card French-suit deck, anticlockwise deal, dealer's last card is trump, A&gt;7&gt;K&gt;J&gt;Q&gt;6..2,
              follow led suit if able, 120 points, partida to 4 games with 61–90=1, 91–119=2, all 10 tricks=4
              (bandeira), 120 without 10 tricks=2, 60–60 tie +1 carry. <strong>Coin Game (Moedinha, v2)</strong>:
              2–6 players; first round 1–3 coins, every subsequent round/final game 0–3; coin choices self-wrap, guesses
              travel encrypted only to active participants (unique totals, unavailable markers), public actions carry
              only salted commitments; after all submit both commitments active players exchange encrypted disclosures
              and one atomic reveal publishes all hands/guesses/nonces after verification. Exact guessers immediately
              secure the next ranking place (1st, 2nd, …) and leave active play as qualified spectators; no-correct repeats
              the round. Last two active players enter a separate first-to-3-wins final duel; unresolved games replay
              without changing score, a 2–2 score continues, the series winner finishes penultimate and loser last.
            </div>
            <div class="principle">
              <strong>Private data never enters public events.</strong>
              Private invitations (<code class="inline-code">game-invite</code>/<code class="inline-code">game-invite-response</code>)
              and Sueca hands (<code class="inline-code">sueca-hand</code>) are unsigned kind-1081/1082 rumors sealed with
              NIP-44 inside NIP-59 kind-13 seals and kind-1059 wraps to each recipient (DM relays/fallback). Private game
              joins require the invitation ID in the join action. Sueca deal actions publish only Merkle hand roots;
              each player's 10-card hand + salts is encrypted only to its owner; played cards publish a salt and Merkle
              proof of hand membership. Moedinha coin choices are self-wrapped (<code class="inline-code">moedinha-coin-secret</code>),
              guesses use <code class="inline-code">moedinha-guess</code> wraps only to active participants, and active
              participants exchange <code class="inline-code">moedinha-disclosure</code> wraps during revealing; only
              the single atomic <code class="inline-code">coin-reveal</code> exposes all active hands/guesses/nonces
              together after verification. Local secret/hand/disclosure records live encrypted at rest in
              <code class="inline-code">nw.v1.games.private.&lt;pubkey&gt;</code> (NIP-44 self-encryption); relays store
              the recipient/self wraps for recovery.
            </div>
            <div class="principle">
              <strong>Spectators, reconnect recovery and integration.</strong>
              The UI provides Discover, Global Games, Following Games (canonical NIP-02 kind-3 follow graph), My Games,
              Invitations, Active Games, Spectating and Game History plus create/join/watch/unwatch/share/invite/accept/
              decline/revoke/ready/resign/draw/rematch flows. Spectators receive public state/history only and their
              actions are rejected by the reducer/service. Clients resubscribe/refetch on reconnect, reload, relay or
              identity change, merge duplicates, keep orphans pending and converge to the same final state hash. Local
              cache <code class="inline-code">nw.v1.games.cache.v1</code> never overrides signed relay history.
              Notifications use existing local notifications (<code class="inline-code">kind: 'game'</code>).
            </div>
            <div class="principle">
              <strong>Honest trust and fairness boundaries.</strong>
              No server timeout exists: missing Chess/Damas turns, Sueca plays or Coin commits/guesses/reveals pause the
              game until that identity reconnects or signs resignation. Sueca's dealer is trusted for shuffle fairness
              and full deck composition; Merkle roots prove hand membership, not randomness, and follow-suit is enforced
              by honest clients because opponents cannot see hidden hands — this is not trustless mental poker.
              Relays observe public lobby/action metadata and gift-wrap recipient/timing metadata even when content is
              encrypted. Moedinha active participants can decrypt guess wraps by design to enforce uniqueness (public
              relays and spectators cannot), coins stay hidden from other players until reveal disclosures, and missing
              players pause phases without a server timeout. Coin Game uses no betting/real money. NIP-07 public-only
              signing cannot encrypt/decrypt private game invitations/hands/coin/guess wraps (local identity key
              required). Not independently security-audited.
            </div>
          </div>
          <h3>Game events, actions and filters</h3>
          <div class="table-wrap">
            <table class="api-table">
              <thead>
                <tr><th>Event / item</th><th>Format / rule</th></tr>
              </thead>
              <tbody>
                <tr><td><code>kind 30100</code> GameLobby</td><td>Addressable <code>d = gameId</code>; tags <code>t nostr-pub-games</code>, <code>t nostr-pub-game-lobby</code>, <code>t game-&lt;type&gt;</code>, <code>p creator</code>, <code>client</code>; content JSON <code>{ v:1, protocol:'nostr-pub-games/1', version:1, type:'game-lobby', gameId, gameType, title, creator, ruleset, rulesetVersion, visibility, minPlayers, maxPlayers, spectatorPolicy, timeControl, rematchOf, swapSides, createdAt, expiresAt }</code>. Immutable metadata only; roster/lifecycle are derived from actions.</td></tr>
                <tr><td><code>kind 1080</code> GameAction</td><td>Regular immutable event; tags <code>g gameId</code>, <code>e lobbyEventId</code>, <code>t nostr-pub-games</code>, <code>t nostr-pub-game-action</code>, <code>t game-&lt;type&gt;</code>, <code>p actor</code>; content <code>{ v:1, protocol:'nostr-pub-games/1', version:1, type:'game-action', gameId, gameType, actionType, actionId, seq, prevEventId, prevStateHash, actor, payload, stateHash, boardHash, createdAt }</code>. Actions: <code>player-join/leave/ready/unready</code>, <code>game-cancel</code>, <code>spectator-join</code>, <code>draw-offer/accept/decline</code>, <code>player-resign</code>, <code>move</code>, <code>deal</code>, <code>play</code>, <code>coin-commit/guess/reveal</code>.</td></tr>
                <tr><td><code>kind 1081</code> invitation rumor</td><td>Unsigned inner rumor inside signed kind-13 seal and kind-1059 gift wrap. <code>game-invite</code> carries game/lobby IDs, type, title, ruleset/version, visibility, inviter, recipient, player bounds, optional message and expiry (default 7 days); <code>game-invite-response</code> carries <code>accepted | declined | revoked</code>. Never published in clear.</td></tr>
                <tr><td><code>kind 1082</code> private game rumor</td><td>Unsigned inner rumor inside kind-13/1059. <code>sueca-hand</code> carries gameId, dealId, dealNumber, seat, pubkey, handRoot, 10 card <code>{ id, salt }</code> entries, dealer and timestamp — addressed only to seat owner. Moedinha: <code>moedinha-coin-secret</code> (self-wrap coin count+nonce, never sent to others during selection), <code>moedinha-guess</code> (guess+nonce to active participants only), <code>moedinha-disclosure</code> (coin/guess factors to active participants during revealing). Public <code>deal</code> exposes hand roots only; public <code>play</code> exposes cardId/salt/Merkle proof; public Moedinha actions expose only salted commitments until one atomic reveal.</td></tr>
                <tr><td>Filters</td><td><code>{ kinds:[30100], "#t":["nostr-pub"] }</code> public lobbies; <code>{ kinds:[1080], "#g":[gameId] }</code> one game's full chain; <code>{ kinds:[1080], "#t":["nostr-pub","nostr-pub-game-action"], limit:250 }</code> recent action feed; <code>{ kinds:[1059], "#p":[me], limit:250 }</code> encrypted NIP-17 DMs and game invitation/hand/Moedinha wraps (rumor kind 1081/1082 selected after unwrapping).</td></tr>
                <tr><td>Moedinha commitments</td><td>Coin: <code>SHA-256("nostr-pub-games/1|moedinha-commit|" + gameId + "|" + roundId + "|" + pubkey + "|" + coins + "|" + nonce)</code> (round 1 1–3 coins; later 0–3). Guess: <code>SHA-256("nostr-pub-games/1|moedinha-guess|" + gameId + "|" + roundId + "|" + pubkey + "|" + guess + "|" + nonce)</code> (unique integer in possible range). Atomic <code>coin-reveal</code> payload carries all active <code>{coins, coinNonce, guess, guessNonce}</code> after all commitments, verified before ranking/final resolution.</td></tr>
                <tr><td>Result / history</td><td><code>summary.result</code> carries <code>{ outcome: win|draw|cancelled, winnerPubkeys, winnerTeam?, reason, detail? }</code>; <code>getGameHistory()</code> returns accepted actions (event/action IDs, seq, actor, payload, hashes) plus rejected reasons and conflict count. Rematch creates a new gameId/history and reverses Chess/Damas sides for the new creator.</td></tr>
              </tbody>
            </table>
          </div>
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Games privacy and fairness limits.</strong> Relay operators still observe public lobby metadata
              (creator, game type/title, visibility, timing), public moves/card plays/results and kind-1059 wrap
              recipients/timing/sizes. Sueca dealer shuffle fairness/deck composition is trusted; follow-suit relies on
              honest clients. Chess clocks cannot be enforced trustlessly from relays. Missing players pause Sueca/Coin
              rounds (and turns generally) until reconnect or signed resignation. Local browser storage is a trust
              boundary even though private hands/coin secrets are NIP-44-encrypted at rest.
            </span>
          </div>
        </section>

        <!-- ======================= MODERATION & GOVERNANCE ======================= -->
        <section id="moderation" class="doc-section">
          <h2><ShieldCheck :size="20" /> Platform moderation &amp; governance — 1-of-N vs ceil(N/2)</h2>
          <p>
            The <strong>Moderation</strong> tab (<code class="inline-code">#/moderation</code>) is the unified
            governance and reports surface for posts, stores, products, profiles, Dating and escrow/disputes. It
            reuses the existing Nostr event kinds: <code class="inline-code">30095</code> governance registry,
            <code class="inline-code">1076</code> immutable moderation/audit actions, <code class="inline-code">30094</code>
            sealed reports/appeals, <code class="inline-code">30097</code> sealed notes and <code class="inline-code">30098</code>
            encrypted evidence chunks. There is no moderation backend or central database; shared services/APIs and
            deterministic client reducers enforce authorization and replay-resistant filtering. Full specification,
            trust model and limitations:
            <a class="text-link" href="https://github.com/hdlopesrocha/nostr-pub/blob/main/docs/MODERATION_GOVERNANCE.md" target="_blank" rel="noopener">docs/MODERATION_GOVERNANCE.md</a>.
          </p>
          <div class="principles">
            <div class="principle">
              <strong>Ordinary moderation is 1-of-N.</strong>
              Any <em>one</em> active moderator with the matching scope finalizes posts, products, stores, profiles,
              Dating reports and store publishing bans. No second approval is needed for content/account decisions.
            </div>
            <div class="principle">
              <strong>Escrow &amp; disputes are separate: ceil(N/2).</strong>
              Required approvals = <code class="inline-code">ceil(N/2)</code> where N is the number of currently eligible
              active moderators with the <code class="inline-code">escrow</code> or <code class="inline-code">disputes</code>
              scope. Duplicate approvals count once, conflicted moderators cannot approve, pending approvals are
              recalculated when eligibility changes (demotion/suspension/scope loss), and finalized outcomes stay
              final. The selected arbitrator still publishes the on-chain escrow action; 2-of-3 Bitcoin signing is
              unchanged.
            </div>
            <div class="principle">
              <strong>Scoped roles &amp; immediate revocation.</strong>
              Scopes: <code class="inline-code">posts</code>, <code class="inline-code">products</code>,
              <code class="inline-code">stores</code>, <code class="inline-code">profiles</code>,
              <code class="inline-code">dating</code>, <code class="inline-code">escrow</code>,
              <code class="inline-code">disputes</code>, <code class="inline-code">governance</code>. Configured roots
              always have all scopes; legacy entries without scopes remain <code class="inline-code">dating</code>-only.
              Every privileged API/service call re-checks the current governance state immediately; demotion, removal
              or suspension takes effect at once and stale client claims are rejected.
            </div>
            <div class="principle">
              <strong>Bootstrap.</strong>
              With configured roots, setup mode requires a root-signed first appointment. When roots are explicitly
              empty, a signed sequence-1 <code class="inline-code">bootstrap:true</code> self-appointment is allowed;
              concurrent attempts resolve deterministically to one winner, bootstrap closes once active moderators
              exist, and rootless sequences use per-sequence <code class="inline-code">d</code> tags to retain the
              validating chain on relays (fail-closed if history is missing). Production deployments should configure
              roots; open bootstrap is first-claimant trust-on-first-use.
            </div>
            <div class="principle">
              <strong>Store-scoped publishing bans.</strong>
              Keyed by <code class="inline-code">storeAddress:targetPubkey</code>, permanent or expiring via signed
              <code class="inline-code">expiresAt</code> computed at read time, enforced by store save guards and public
              API/UI filtering, liftable via <code class="inline-code">store-unban</code>, audited, and explained to
              the user with reason, expiry and appeal path. Other stores and unrelated features stay unaffected.
            </div>
            <div class="principle">
              <strong>Reports, evidence &amp; privacy.</strong>
              Sealed <code class="inline-code">platform-report</code> envelopes support post/product/store/profile
              targets with categories, description/context, optional encrypted screenshot evidence (180-day
              retention), statuses, assignment, sealed notes, actions/history and audit exports. Legacy public NIP-56
              kind-1984 reports stay indexed. Moderators never receive keys for private Dating match
              messages/photos/preferences; only explicitly submitted selected messages/evidence are available.
              Reporter identity stays confidential from the target by default (relays still see reporter
              signature/timing and recipients).
            </div>
            <div class="principle">
              <strong>Platform profile actions.</strong>
              Profile-scope removal/suspension hides the member's posts, stores and Dating profile and blocks
              publishing; restriction blocks publishing; the Nostr identity and unrelated data are not deleted.
              Dating-scope enforcement remains Dating-only.
            </div>
            <div class="principle">
              <strong>Audit &amp; API.</strong>
              Every action, store ban/lift, governance role change, bootstrap, quorum finalization and local evidence
              access is visible in the unified audit view. <code class="inline-code">window.NostrPub.moderation</code>
              exposes governance, reports/cases/evidence/notes, typed moderation helpers, restrictions, quorum and
              audit; <code class="inline-code">window.NostrPub.dating.moderation</code> remains compatible.
            </div>
          </div>
          <CodeBlock :code="quickModeration" language="js" title="Unified moderation &amp; governance API — 1-of-N ordinary vs ceil(N/2) quorum" />
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Serverless enforcement limits.</strong> Modified clients or relays can ignore hidden state or
              withhold events; there is no backend to force compliance. Event/payload timestamps are self-asserted:
              honest clients reject actions after removal and align payload/event time, but a removed key holder could
              sign a backdated action within protocol bounds. Rootless bootstrap is trust-on-first-use and depends on
              relays retaining every governance sequence; later-appointed moderators cannot decrypt older sealed
              reports, removed moderators retain any keys/ciphertext they previously held, and evidence-access audit is
              local/service-scoped. Public kind-1076 reasons and legacy kind-1984 reports are visible on relays; keep
              reasons policy-focused and never include reporter identities. This protocol has not had an independent
              security audit.
            </span>
          </div>
        </section>

        <!-- ============================ ENCRYPTION ============================ -->
        <section id="encryption" class="doc-section">
          <h2><LockKeyhole :size="20" /> Encryption</h2>
          <p>
            Private Pubs use symmetric password encryption so any guest with the password can answer without having a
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
            <li>
              <strong>NIP-17 private direct messages (new DM default):</strong> a kind-14 text or kind-15 file rumor
              (unsigned, with <code class="inline-code">p</code> recipients and optional reply/subject/file metadata) is
              sealed with <strong>NIP-44 v2</strong> authenticated ChaCha20+HMAC encryption inside a signed kind-13
              seal, then wrapped as a <strong>kind-1059</strong> NIP-59 gift wrap using a fresh ephemeral key and
              randomized timestamp per wrap. One wrap is addressed to each recipient and a sender copy to the sender
              identity. Unwrapping verifies the wrap signature, decrypts NIP-44, checks rumor kind/id/recipient/p-tags
              and deduplicates by rumor id. Kind-10050 DM relay lists route wraps, falling back to configured write
              relays. Legacy NIP-04 kind-4 and NIP-44 kind-4 DMs remain readable; structured app control messages stay
              on NIP-04. NIP-17/NIP-44 require the local identity key (not NIP-07-only).
            </li>
            <li>
              <strong>NIP-51 private list entries:</strong> private mutes/bookmarks/pins/custom-list entries are
              serialized as standard JSON tag arrays and encrypted to self with <strong>NIP-44 v2</strong>. Legacy
              NIP-04/array/object private forms remain readable; public list tags and unknown tags are preserved.
            </li>
            <li>
              <strong>Game privacy encryption:</strong> private invitations/responses (kind 1081) and Sueca hands
              (kind 1082) are custom rumors sealed with <strong>NIP-44 v2</strong> inside NIP-59 kind-13 seals and
              kind-1059 gift wraps, one wrap per recipient, using the existing DM relay routing. Local private game
              records/hands/coin secrets are encrypted to self with NIP-44 in
              <code class="inline-code">nw.v1.games.private.&lt;pubkey&gt;</code>; public kind-1080 actions carry only
              Merkle roots/proofs or coin commitments until signed reveal.
            </li>
            <li>
              <strong>Dating encryption:</strong> private state uses self-addressed <strong>NIP-44</strong>
              (kind 30091); photos/evidence use AES-256-GCM with random per-blob keys (12-byte IV, AAD-bound); match
              messages use a per-match AES-256-GCM key derived from the NIP-44 conversation key + matchId + epoch,
              wrapped inside a NIP-44 DM; discoverable cards use a hashtag-derived directory key (readable by Dating
              clients). Reports/appeals/notes use a random AES-256-GCM key separately NIP-44 wrapped to each active
              moderator/root recipient. There is no shared moderator key and no way for relays/moderators to decrypt
              match messages or reports they were not recipients of.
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
          <h2><Waypoints :size="20" /> Pub modes</h2>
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
              <strong>Send-only Pubs save work.</strong> In <code class="inline-code">broadcast</code> mode the Pub Host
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
              everything flows inside the WebRTC data channel, so Private Pubs keep file metadata and content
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
            Nostr Pub ships as a signed Android app (<code class="inline-code">com.nostrhall.app</code>) that bundles
            the exact same built web app inside the APK, so every feature — P2P WebRTC Pubs, Stores, product catalog,
            OpenStreetMap pickers, Messenger, live location, calls and self-custodial escrow — works on Android with
            full native permission, file and download handling. The web app exposes a prominent
            <strong>Download Android APK</strong> button on the main page, an <strong>APK</strong> button in the top
            bar and a footer link; all point to the released APK asset in this GitHub repository:
            <a v-if="showAndroidApkDownload" :href="androidApkDownloadUrl" class="text-link" target="_blank" rel="noopener">{{ androidApkFileName }}</a><span v-else>hidden inside the Android app when it is already on the newest version</span>.
            APKs are downloaded from GitHub Releases, never from GitHub Pages. Inside the Android app, the APK
            download actions are only shown when the latest GitHub Release is newer than the installed app version,
            and then link directly to that newest APK.
          </p>
          <p>
            <strong>Nostr Pub emblem:</strong> the adaptive launcher icon, splash screen, web favicon and top-bar brand
            mark all use the same descriptive emblem — a foamy beer mug with conversation dots for the pub and friends
            meeting up, under Nostr broadcast arcs, with a subtle Bitcoin coin (marketplace + self-custodial escrow).
          </p>
          <p>
            <strong>Version {{ androidApkDownloadVersion }}</strong> · {{ ANDROID_APK_SIZE }} · {{ ANDROID_MIN_SDK }} ·
            signed release APK, published at
            <code class="inline-code">github.com/hdlopesrocha/nostr-pub/releases/download/v{{ androidApkDownloadVersion }}/{{ androidApkFileName }}</code>.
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
                <tr><td><strong>Links, navigation &amp; UI</strong></td><td>External OpenStreetMap/explorer links open in the system browser; hardware Back navigates WebView history; the Nostr Pub emblem adaptive launcher icon + splash screen and dark system bars match the web favicon and brand mark. The APK itself is excluded from bundled assets so updates don't recursively grow the binary.</td></tr>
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
            Nostr Pub uses <strong>Semantic Versioning</strong> with a single source of truth:
            <code class="inline-code">package.json</code> → <code class="inline-code">version</code>. The current app
            version is <strong>v{{ ANDROID_APP_VERSION }}</strong>. Vite injects it as
            <code class="inline-code">__APP_VERSION__</code> into the web UI/footer and
            <code class="inline-code">window.NostrPub.version</code>; Gradle reads the same file for the Android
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
                <tr><td><strong>Release assets</strong></td><td><code class="inline-code">NostrHall-vX.Y.Z.apk</code>, <code class="inline-code">NostrHall-latest.apk</code> (byte-identical latest alias), legacy <code class="inline-code">NostrHall-android.apk</code>, <code class="inline-code">NostrHall-web-vX.Y.Z.zip</code> (production <code class="inline-code">dist/</code>, no APK inside) and <code class="inline-code">SHA256SUMS.txt</code> attached to GitHub Release <code class="inline-code">Nostr Pub vX.Y.Z</code> (notes from <code class="inline-code">docs/releases/vX.Y.Z.md</code> or auto-generated). <strong>APKs are downloaded only from these GitHub Release assets</strong> via the version-matched URL <code class="inline-code">https://github.com/hdlopesrocha/nostr-pub/releases/download/vX.Y.Z/NostrHall-vX.Y.Z.apk</code>; GitHub Pages hosts only the web app and no APK file.</td></tr>
                <tr><td><strong>Hotfix &amp; rollback</strong></td><td>Hotfix: bump <code class="inline-code">patch</code>, rebuild/verify APK, push higher tag. Never reuse tags/versionCode. Roll back Pages by running the Release workflow (<code class="inline-code">workflow_dispatch</code>) on the previous existing tag — tags stay immutable and newer Android versions remain newer. Full protocol: <a class="text-link" href="https://github.com/hdlopesrocha/nostr-pub/blob/main/docs/RELEASE_PROTOCOL.md" target="_blank" rel="noopener">docs/RELEASE_PROTOCOL.md</a>.</td></tr>
              </tbody>
            </table>
          </div>
          <div class="callout">
            <Info :size="16" />
            <span>
              <strong>GitHub Releases:</strong>
              <a class="text-link" href="https://github.com/hdlopesrocha/nostr-pub/releases" target="_blank" rel="noopener">
                github.com/hdlopesrocha/nostr-pub/releases
              </a>
              — every published release/APK/web bundle/checksums lives there. The live app is
              <a class="text-link" href="https://hdlopesrocha.github.io/nostr-pub/" target="_blank" rel="noopener">
                hdlopesrocha.github.io/nostr-pub
              </a>
              and the current Android download is the GitHub Release asset
              <a v-if="showAndroidApkDownload" class="text-link" :href="androidApkDownloadUrl" target="_blank" rel="noopener">{{ androidApkFileName }}</a><span v-else>(hidden in the Android app because it is up to date)</span>.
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
                <tr><td>NIP-02</td><td>Canonical kind-3 replaceable contact/follow list with <code>p</code> tags (optional petname in the 4th element), shared by the default Subscriptions feed and Messenger contacts; unknown tags/relay-map content preserved; followers indexed from others' kind-3 events. Reads do not require the app hashtag.</td></tr>
                <tr><td>NIP-04</td><td>Legacy kind-4 direct messages (<code>p</code> recipient, AES-256-CBC content with <code>?iv=</code>) decrypted/readable and available via explicit <code>{ transport: 'nip4' }</code>; structured app control messages (room/call invitations, call signals, escrow/order/dispute DMs, live location) remain on NIP-04.</td></tr>
                <tr><td>NIP-05</td><td><code>name@domain</code> verification against <code>https://domain/.well-known/nostr.json</code>; exact pubkey match required before verified badge; bounded cache; failures shown unverified.</td></tr>
                <tr><td>NIP-07 / NIP-49</td><td>Optional explicitly-connected NIP-07 browser signer for asynchronous public-event signing + NIP-42 AUTH (with pubkey/signature validation); NIP-49 explicit-password <code>ncryptsec1…</code> export/import preserving the local identity. No automatic key export/logging. NIP-07 is public-event-only (no NIP-44/NIP-17/DM encryption or NIP-49 export); NIP-46/NIP-55 not implemented.</td></tr>
                <tr><td>NIP-10</td><td>Marked root/reply <code>e</code> tags + <code>p</code> tags for threaded replies; parser accepts marked and legacy positional replies.</td></tr>
                <tr><td>NIP-11 / NIP-42</td><td>Relay information fetch (<code>supported_nips</code>/limits) shown in Settings and used for NIP-50 capability detection; kind-22242 AUTH (<code>relay</code>/<code>challenge</code>) signed automatically on relay challenge.</td></tr>
                <tr><td>NIP-17 / NIP-44 / NIP-59</td><td>Default ordinary text/file DMs: kind-14/15 rumor sealed with NIP-44 and gift-wrapped (kind 1059) to each recipient + sender copy; kind-10050 relay routing with configured write-relay fallback; rumor-id dedupe. NIP-44/NIP-59 also carry sealed game invitation (kind 1081) and Sueca hand (kind 1082) rumors, protect NIP-51 private entries, self-encrypt local game secrets and wrap Dating/report keys. Legacy NIP-44 kind-4 DMs remain readable. Requires local identity key.</td></tr>
                <tr><td>NIP-18 / NIP-25</td><td>Kind-6/16 reposts and kind-7 reactions on kind-1 notes; per-author latest reaction replaces earlier one; per-author repost dedupe; unrepost/reaction removal via NIP-09.</td></tr>
                <tr><td>NIP-19 / NIP-21</td><td><code>npub</code>, <code>nprofile</code>, <code>note</code>, <code>nevent</code>, <code>naddr</code> parsing/encoding and <code>nostr:</code> share URIs; <code>nsec</code>/<code>ncryptsec</code> rejected and never searched/displayed.</td></tr>
                <tr><td>NIP-23</td><td>Kind-30023 long-form articles (<code>d</code>, <code>title</code>, <code>summary</code>, <code>image</code>, <code>published_at</code>, <code>t</code> hashtags); publish/edit/list/fetch/delete/resolve <code>naddr</code>/<code>nevent</code>.</td></tr>
                <tr><td>NIP-50</td><td>Search filter sent only to relays advertising NIP-50 via NIP-11; local cached posts/articles/profiles and hashtag fallback with visible warnings otherwise.</td></tr>
                <tr><td>NIP-51</td><td>Kind-10000 mutes, kind-10001 pins (own notes), kind-10003 bookmarks, kind-30000 custom lists; public + NIP-44 self-encrypted private entries (standard JSON tag arrays, legacy forms readable); unknown tags preserved.</td></tr>
                <tr><td>NIP-56</td><td>Kind-1984 public reports for marketplace stores/products (legacy rules) and standard social posts/profiles (<code>p</code>/<code>e</code>/<code>report</code>); client-side hiding/aggregation rules.</td></tr>
                <tr><td>NIP-57</td><td>LNURL-pay invoice flow with signed kind-9734 request and WebLN/external wallet; kind-9735 receipts validated against embedded request, bolt11 amount, target/author tags and LNURL <code>nostrPubkey</code>; confirmed sats only from valid receipts.</td></tr>
                <tr><td>NIP-65 / NIP-17 DM list</td><td>Kind-10002 <code>r</code> read/write relay list (unknown tags preserved, followed authors' read relays discovered for Subscriptions feed); kind-10050 <code>relay</code> tags for NIP-17 inbox routing.</td></tr>
                <tr><td>NIP-92 / NIP-B7 / NIP-98</td><td>NIP-92 <code>imeta</code> + safe content media URLs; user-configured HTTPS Blossom uploads (BUD-02 <code>PUT /upload</code>) authenticated with NIP-98 kind-27235 HTTP auth (<code>u</code>/<code>method</code>/<code>payload</code>), with chunked kind-30077 fallback.</td></tr>
                <tr><td>BIP-174 (PSBT) / BIP-143</td><td>Partially Signed Bitcoin Transactions exchanged as base64 inside escrow actions; native SegWit P2WSH 2-of-2 multisig escrow built with <code>@scure/btc-signer</code>.</td></tr>
              </tbody>
            </table>
          </div>

          <h3>Relay requirements</h3>
          <ul class="doc-list">
            <li>Store regular events (including immutable kind-1074 escrow actions) and parameterized replaceable events (kinds 30069, 30070, 30071, 30072, 30073) with <code class="inline-code">d</code>-tag replacement, plus replaceable kinds 3 and 0.</li>
            <li>Index tags used in filters: <code class="inline-code">t</code>, <code class="inline-code">p</code>, <code class="inline-code">e</code>, <code class="inline-code">a</code>, and <code class="inline-code">d</code> for on-demand store image queries (<code class="inline-code">#d</code>), and replaceable escrow contracts per author (<code class="inline-code">30073</code> + <code class="inline-code">d = orderId</code>).</li>
            <li>Store canonical kind-3 contact lists and legacy kind-4 DMs; deliver them via <code class="inline-code">authors</code> and <code class="inline-code">#p</code> filters <strong>without requiring a hashtag filter</strong>. Also store/deliver kind-1059 NIP-17 gift wraps on <code class="inline-code">#p</code>, kind-0 profiles, kind-6/7/16 interactions, kind-5 deletions without hashtag, kind-9735 zap receipts, replaceable kinds 10000/10001/10002/10003/10050 and addressable kind-30000/30023 events with <code class="inline-code">d</code> replacement.</li>
            <li>Forward ephemeral events (kind 20069) to live subscriptions without storing them.</li>
            <li>Relays supporting NIP-50 should advertise it in NIP-11 <code class="inline-code">supported_nips</code>; NIP-42 AUTH challenges are handled automatically when offered. The bundled dev relay implements none of NIP-11/NIP-42/NIP-50.</li>
            <li>Store Dating addressable kinds 30090/30091/30092/30094/30095/30097/30098/30099 with <code class="inline-code">d</code>-tag replacement, immutable kind-1076 actions, and deliver on-demand chunk events by <code class="inline-code">ids</code>. Respect NIP-40 <code class="inline-code">expiration</code> tags on evidence chunks when possible.</li>
            <li>Store games addressable kind-30100 lobbies (<code>d = gameId</code>) and immutable kind-1080 actions with <code>g</code>, <code>e</code>, <code>p</code> and <code>t</code> tags indexed; deliver kind-1059 game invite/hand wraps on <code>#p</code> without requiring an app hashtag, and keep the full action history so reconnecting/late clients can reconstruct the chain deterministically.</li>
            <li>Process kind-5 deletions for same-author events (offers, answers, stores, images, orders) and honor <code class="inline-code">expiration</code> tags where possible.</li>
          </ul>
          <p>
            The bundled <code class="inline-code">scripts/dev-relay.mjs</code> implements the storage/filter subset for
            local development and tests (<code class="inline-code">npm run relay</code> → <code class="inline-code">ws://127.0.0.1:7777</code>),
            including gift wraps, lists, profiles, articles and NIP-65/10050 relay lists, but it does <strong>not</strong>
            implement NIP-11 relay info, NIP-42 AUTH or NIP-50 search — the client detects that and falls back to
            configured relays/local search. Public relays vary in which custom kinds and ephemeral events they accept;
            point Settings at relays that support them.
          </p>

          <h3>Security model</h3>
          <div class="callout callout-warn">
            <TriangleExclamationPoint :size="16" />
            <span>
              <strong>Private Pubs protect content, not metadata.</strong> Relays still see who publishes what and
              when, the hashtag, offer ids and the offer/answer correlation. Share the password out of band. For
              network-level privacy use TLS relays (<code class="inline-code">wss://</code>) and a TURN server if needed
              (<code class="inline-code">turns:</code>).
            </span>
          </div>
          <ul class="doc-list">
            <li>All received events are verified by nostr-tools before reaching the protocol layer. Hosts additionally check that answers are p-tagged to them, reference a real open slot and — for Private Pubs — decrypt correctly, before consuming a slot.</li>
            <li>Guests only accept signals authored by the offer's host pubkey and ignore signals older than 180s or from another session id.</li>
            <li>Media and chat are encrypted in transit by WebRTC (DTLS-SRTP and SCTP over DTLS). In relay/duplex mode media is forwarded hop-by-hop through the host; it is never decrypted by Nostr relays.</li>
            <li>The host is trusted with the room password in Private Pubs, since it chose it. Guests cannot read each other's media without being connected to the host.</li>
            <li>Passwords never leave the browser: only ciphertext envelopes are published. The local nsec lives in <code class="inline-code">localStorage</code>; treat the browser profile as the trust boundary.</li>
            <li>The host file system lives unencrypted (files base64-encoded) in <code class="inline-code">localStorage</code> under <code class="inline-code">nw.v1.fs.tree</code> / <code class="inline-code">nw.v1.fs.blob.&lt;id&gt;</code>. Base64 is an encoding, not encryption: any script running on the same origin can read it. Only effectively shared files can be requested, and deleted files have their blob keys removed. Guests cannot upload files into the host's system in v1.</li>
            <li>Guests cannot tamper with the shared tree: the host only ever sends metadata to guests and validates every download request against its own file system and effective sharing rules.</li>
            <li>The UI supports one hosted room or one guest session per tab; the API enforces the same and throws a descriptive error otherwise.</li>
            <li>Store, social and Messenger caches live in <code class="inline-code">localStorage</code>: <code class="inline-code">nw.v1.store.draft.&lt;pubkey&gt;</code> (payload, images, password for own private auto-unlock), <code class="inline-code">nw.v1.cart.meta.&lt;pubkey&gt;</code> (product snapshot fallback), <code class="inline-code">nw.v1.contacts.&lt;pubkey&gt;</code>, <code class="inline-code">nw.v1.messenger.read.&lt;pubkey&gt;</code>, <code class="inline-code">nw.v1.social.feed.cache.v1</code>, <code class="inline-code">nw.v1.social.feed.active.v2</code>, NIP-05 cache, NIP-51/relay list caches and <code class="inline-code">nw.v1.geo.user</code> (the reader's chosen reference location for distance sorting; never published). Treat the browser profile as the trust boundary. Orders and public stores (including categories, product timestamps and GPS location) are visible on relays; private store content and NIP-17/legacy DM content are not readable without the password or the private keys. Escrow Bitcoin keys and the default self-custodial wallet are deterministically derived from the Nostr secret key and order id — anyone who obtains the nsec can also derive those Bitcoin keys, so protect the nsec accordingly. Escrow contract/action events (kinds 30073/1074) are public plaintext JSON.</li>
            <li>Store GPS coordinates and live location are sensitive: a public store's <code class="inline-code">location</code> is plaintext on relays (use a private encrypted store if the location should not be public), while live-location updates are encrypted NIP-04 DMs whose timing/metadata stays visible to relays and are retained as encrypted DMs. Geolocation requires browser permission; OpenStreetMap tiles and Nominatim place search contact third-party servers with your IP and viewed/search area. Never enter a home/work location you do not want exposed; use a coarse label or a nearby public point for stores that need distance sorting.</li>
            <li>Self escrow (2-of-2 P2WSH multisig) has <strong>no third-party custodian or arbitrator, no timeout/CSV refund path, and no platform recovery</strong>. Release/refund require both buyer and seller signatures via PSBT exchange; an unresponsive party or lost key can leave funds locked indefinitely. Fixed fee is 1,000 sats by default and outputs must exceed dust; the chain API (Esplora) sees addresses, UTXO queries and broadcasts; broadcasting raw transactions is irreversible. Verify contract terms, escrow address, network, amount, fee and payout/refund addresses before sending BTC; use testnet for experiments.</li>
            <li>Community reports (NIP-56 kind 1984) are public, immutable plaintext events. Nostr Pub hides reported stores/products by deterministic client rules (self-report immediate, <code class="inline-code">reportThreshold</code> unique reporters default 2, or stale store + <code class="inline-code">seller_inactive</code> after <code class="inline-code">staleDays</code> default 30). Hiding is client-side: relays still hold the reported store/product events and only their authors can publish accepted kind-5 deletions. Permissionless identities allow Sybil reports in theory; use trusted relays or local moderation for stronger guarantees, and avoid putting private information in report notes.</li>
            <li>Orders are buyer-authored and unauthenticated reservations: anyone can publish an order naming any store/product, and no funds move in-app. Verify payment and delivery with the counterparty (for example via encrypted Nostr messages) before fulfilling. Store owners must keep their hosting tab open for Public Pubs; guest invitations require the seller's host tab to remain online while the buyer joins.</li>
            <li>Dating data is encrypted end-to-end where privacy is promised, but metadata remains visible: relays see Dating event kinds, author pubkeys, timestamps, hashtags, DM sender/recipient pairs/sizes and public kind-1076 moderation action targets/reasons/expiry. Discoverable cards are directory-encrypted only to hide them from generic clients; Dating clients can read them. Private profiles/matches/messages/matches-only photos/reports/evidence/notes use NIP-44/AES keys unavailable to relays and non-recipient moderators. Self-attested age proofs are not document verification; trusted issuer credentials inherit issuer trust. Client-side enforcement (suspensions/removals/restrictions/appeals and evidence retention) can be ignored by modified clients, and tombstones/NIP-09/NIP-40 deletion/expiry are best effort — already-downloaded data cannot be erased. Local caches: <code class="inline-code">nw.v1.dating.private.&lt;pubkey&gt;</code> (NIP-44 envelope), <code class="inline-code">nw.v1.dating.governanceRoots</code>, <code class="inline-code">nw.v1.dating.ageIssuers</code>. Nostr timestamps are self-asserted: honest clients reject actions after a moderator's removal and require action payload time to match signed event time, but a removed key holder could forge backdated events claiming action before removal. The Dating protocol has not been independently audited; see docs/DATING.md for the full threat model.</li>
            <li><strong>Nostr interoperability limits:</strong> NIP-07 signs public events only — NIP-17/NIP-44 encryption/decryption, NIP-49 export, marketplace, Dating and anonymous-governance cryptography still need the local identity key. NIP-46/NIP-55 are not implemented. NIP-50 search only queries relays advertising it via NIP-11 and otherwise falls back to local/hashtag results; NIP-05 depends on the domain's CORS endpoint; NIP-42 depends on relay challenges; the dev relay lacks NIP-11/42/50. NIP-17 gift wraps protect content and hide sender/recipient correlation but relays still observe wrap volume/timing and recipient <code class="inline-code">p</code> tags; the sender copy is a real wrap addressed to the sender identity. Legacy NIP-04 DMs expose sender/recipient/timing/size and have no forward secrecy/deniability. NIP-57 invoices are not confirmed payments until a valid kind-9735 receipt matching the LNURL <code class="inline-code">nostrPubkey</code> is verified. Blossom uploads require a user-configured HTTPS server (HTTP localhost only), add NIP-98 auth and fall back to chunked kind-30077 media on failure. Profile/media URLs are loaded from third-party hosts (revealing viewer IP); unsafe URL schemes/scripts are rejected. Search rejects <code class="inline-code">nsec</code>/<code class="inline-code">ncryptsec</code> and private keys are never logged or exported automatically.</li>
            <li><strong>Games trust &amp; privacy:</strong> public lobbies/actions (kinds 30100/1080) and game results are visible on relays and to spectators; hidden information (private invitations, Sueca hands, unrevealed coin choices) is protected by NIP-44/NIP-59 wraps or commit-reveal, and public state snapshots never include other players' hands. Sueca dealer shuffle fairness/deck composition is trusted; Merkle proofs prove card ownership only; follow-suit is honest-client enforced. Chess clocks are display-only and no trustless server timeout exists — missing actors pause the game until reconnect or signed resignation. Coin Game uses local identity key secrets and no betting/real money; private game secrets stored locally are encrypted to self but the browser profile remains the trust boundary. Rematches create new game IDs/history.</li>
            <li>Pub and call invitation passwords are generated with <code class="inline-code">crypto.getRandomValues</code> (24 chars, ≈144 bits) and delivered inside NIP-04 encrypted DMs. Anyone who obtains the DM plaintext (the invited buyer/contact, or anyone with the relevant secret key) can join while an offer slot is open; private offers still expire via NIP-40 if the host disappears. Private Pubs — including call-mode Pubs — are hidden from the Pubs Open Now UI/API, but relays still see their encrypted kind-30069 offer events (author, offer id, timing, ciphertext size) and encrypted DM/call-signal metadata — hiding is at the app/UI/API layer, not relay-level invisibility. Call mode rings only while the recipient's app is online and the call invite is within <code class="inline-code">callRingTimeoutMs</code>; stale stored invites are ignored.</li>
          </ul>
        </section>

        <footer class="docs-foot">
          <CircleCheck :size="15" />
          <span>
            Nostr Pub protocol <code class="inline-code">nostr-webrtc/1</code> · event kinds 30069 / 1069 / 20069 / 5 /
            30070 / 30071 / 30072 / 3 / 4 / 0 / 1 / 6 / 7 / 13 / 14 / 15 / 16 / 1059 / 1080 / 1081 / 1082 / 30100 / 9734 / 9735 / 10000 / 10001 / 10002 / 10003 / 10050 /
            22242 / 27235 / 30000 / 30023 / 30073 / 1074 / 1984 / 30090 / 30091 / 30092 / 30094 / 30095 / 30097 / 30098 / 30099 / 1076 / 1077 · source lives in
            <code class="inline-code">src/lib/protocol.ts</code>, <code class="inline-code">storeProtocol.ts</code>,
            <code class="inline-code">catalog.ts</code>, <code class="inline-code">geo.ts</code>,
            <code class="inline-code">reportProtocol.ts</code>, <code class="inline-code">reportService.ts</code>,
            <code class="inline-code">version.ts</code>, <code class="inline-code">escrowProtocol.ts</code>, <code class="inline-code">messengerProtocol.ts</code>,
            <code class="inline-code">nip17Protocol.ts</code>, <code class="inline-code">feedService.ts</code>,
            <code class="inline-code">socialGraphService.ts</code>, <code class="inline-code">listService.ts</code>,
            <code class="inline-code">socialInteractionService.ts</code>, <code class="inline-code">relayListService.ts</code>,
            <code class="inline-code">searchService.ts</code>, <code class="inline-code">zapService.ts</code>,
            <code class="inline-code">blossomService.ts</code>, <code class="inline-code">articleService.ts</code>,
            <code class="inline-code">liveLocation.ts</code>, <code class="inline-code">hostRoom.ts</code>,
            <code class="inline-code">guestSession.ts</code>, <code class="inline-code">datingProtocol.ts</code>,
            <code class="inline-code">datingCrypto.ts</code>, <code class="inline-code">datingZk.ts</code>,
            <code class="inline-code">datingGovernance.ts</code>, <code class="inline-code">datingService.ts</code>,
            <code class="inline-code">gameRules.ts</code>, <code class="inline-code">gamesProtocol.ts</code>,
            <code class="inline-code">chessEngine.ts</code>, <code class="inline-code">damasEngine.ts</code>,
            <code class="inline-code">suecaEngine.ts</code>, <code class="inline-code">coinGameEngine.ts</code>,
            <code class="inline-code">gamesReducer.ts</code> and <code class="inline-code">gamesService.ts</code>.
          </span>
        </footer>
      </main>
    </div>
  </div>
</template>

<style scoped>
.doc-link {
  color: var(--amber);
  text-decoration: underline;
  text-underline-offset: 2px;
}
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
.grad-text { color: var(--text); }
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
  background: rgba(255,255,255, 0.14);
  border-color: rgba(255,255,255, 0.36);
  color: #fafafa;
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
  background: rgba(9,9,11, 0.72);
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
  color: #e4e4e7;
  background: rgba(255,255,255, 0.12);
  border: 1px solid rgba(255,255,255, 0.18);
  padding: 1px 5px;
  border-radius: 6px;
  overflow-wrap: anywhere;
  word-break: break-word;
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
  border: 1px solid rgba(103,232,249, 0.24);
  background: rgba(103,232,249, 0.07);
  color: #cffafe;
  font-size: 13.2px;
  line-height: 1.6;
}
.callout > svg {
  flex: none;
  margin-top: 2px;
  color: var(--cyan);
}
.callout-warn {
  border-color: rgba(255,255,255, 0.3);
  background: rgba(255,255,255, 0.07);
  color: #f4f4f5;
}
.callout-warn > svg {
  color: var(--amber);
}

.table-wrap {
  overflow-x: auto;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: rgba(9,9,11, 0.55);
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
  background: rgba(255,255,255, 0.05);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.api-table td {
  padding: 10px 13px;
  vertical-align: top;
  border-bottom: 1px solid rgba(255,255,255, 0.09);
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
  color: #e4e4e7;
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
  background: rgba(255,255,255, 0.04);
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
  background: rgba(255,255,255, 0.15);
  border-color: rgba(255,255,255, 0.4);
}
.console-btn.is-on {
  background: rgba(255,255,255, 0.2);
  border-color: rgba(255,255,255, 0.5);
  color: #fafafa;
}
.console-out {
  margin: 0;
  padding: 13px 14px;
  font-family: var(--font-mono);
  font-size: 11.8px;
  line-height: 1.6;
  color: #dbeafe;
  max-height: 270px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  flex: 1;
}
.console-out.error {
  color: #fca5a5;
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
  color: #fca5a5;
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
  background: rgba(255,255,255, 0.16);
  border: 1px solid rgba(255,255,255, 0.3);
  color: #e0e7ff;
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
  color: #fafafa;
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
