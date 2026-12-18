# Nostr Hall

Nostr Hall is a serverless P2P WebRTC, marketplace and encrypted messenger app — built with **Vue 3 + Vite +
TypeScript** and [`nostr-tools`](https://github.com/nbd-wtf/nostr-tools). No signaling server, no accounts, no payment
processor: the client that creates a P2P room **becomes the room's server**, stores and orders live on Nostr relays,
buyers search every store's products by category or distance, lock products in a cart and settle payment directly in
BTC with the seller, a complete self-custodial 2-of-2 Bitcoin escrow payment system coordinates checkout/release/refund
over Nostr, private room invitations travel as NIP-04 encrypted direct messages, a 1:1 call mode rings an online Nostr
contact with a dedicated call screen, and both Messenger peers can share their current location in real time in chat.
The app was renamed from Nostr WebRTC: the main page (`#/`) links every tab, the old Offers tab is now **P2P**, and
`window.NostrHall` is an alias of the backwards-compatible `window.NostrWebRTC` API.

**Live demo:** <https://hdlopesrocha.github.io/nostr-webrtc/> (built to the `gh-pages` branch).

The app includes a complete **API & Protocol** page (`#/api`) that documents every event kind, tag, payload, encryption
envelope, flow and the `window.NostrHall` (`window.NostrWebRTC`) JavaScript API, plus a live console that evaluates real
API calls.

| P2P rooms feed | Guest workspace with shared files |
| --- | --- |
| ![P2P rooms feed](docs/screenshot-offers.png) | ![Guest workspace](docs/screenshot-guest-room.png) |
| **Host workspace** | **File manager (localStorage folder explorer)** |
| ![Host workspace](docs/screenshot-room.png) | ![File manager](docs/screenshot-files.png) |
| **API & Protocol page** | **Create room** |
| ![Protocol docs](docs/screenshot-protocol.png) | ![Create room](docs/screenshot-create.png) |

## Features

- **Native Android app (APK download)** — a signed Android 8.0+ app wraps the complete web app in a
  hardware-accelerated Chromium WebView served from a secure local origin, with native camera/microphone/geolocation
  permission bridges, Android document picker for uploads, chunked Downloads saving for guest file transfers, external
  link handling, back navigation, and a descriptive adaptive launcher icon + splash screen (hall under P2P/Nostr
  broadcast arcs with a chat bubble and a Bitcoin coin). The web app uses the same emblem as its favicon and top-bar
  brand mark. The main page has a **Download Android
  APK** button, the top bar has an **APK** button and the footer links to the APK. APKs are downloaded only from
  GitHub Release assets in the repository (never GitHub Pages): the buttons point to the version-pinned
  `https://github.com/hdlopesrocha/nostr-webrtc/releases/download/vX.Y.Z/NostrHall-android.apk`
  (`npm run android:apk` builds, signs and stages `release/NostrHall-android.apk` for the release workflow).
- **Nostr Hall main page & P2P rename** — the root route (`#/`) is a dashboard with cards linking every tab
  (**P2P**, **Stores**, **Products**, **Messenger**, **Cart**, **API & Protocol**), live counts (open P2P rooms,
  stores, products, unread messages, cart items) and previews of recent products, live P2P rooms and stores. The old
  **Offers** tab is named **P2P** throughout the UI; the application is branded **Nostr Hall** (protocol identifier
  remains `nostr-webrtc/1` for wire compatibility, and `window.NostrHall` aliases `window.NostrWebRTC`).
- **Product catalog across all stores** — a dedicated **Products** tab aggregates every product from every public
  store and every private store unlocked in this browser. Full-text search covers product names/descriptions,
  categories, store names/npubs and location labels; category chips group results; sorting switches between **Most
  recent** (`product.createdAt`, falling back to store update time) and **Nearest to me** (haversine distance from a
  reference location). Reference location comes from browser geolocation (**Use my location**) or manual lat/lng and
  persists locally (`nw.v1.geo.user`). Products from stores without a GPS location are listed after located stores.
  Each product card has **View store** and **More details** buttons; the details modal shows the full image gallery,
  description, fiat/BTC/sats pricing, store info and an **Add to cart** action (plus report and view-store shortcuts).
  The JS API exposes `stores.products(options)` and `stores.categories(query?)`.
- **Categories & OpenStreetMap store locations** — every product has a `category` (free-form, suggestions like
  Electronics / Clothing & Apparel / Home & Garden / Books & Media / Other) and `createdAt`. Stores can publish an
  optional arbitrary GPS `location { lat, lng, label }`, set in the store editor on an interactive **OpenStreetMap**
  (Leaflet) map: click the map or drag the marker, search a place/address via Nominatim, use browser geolocation, or
  type coordinates manually. Store detail renders the saved point on an OSM map with an “Open in OSM” link, and store
  cards show the location label/coordinates. Public store locations are public relay data; private stores encrypt them
  with the catalog.
- **Live location sharing in chat (both peers)** — in any Messenger thread, either peer (or both simultaneously) can
  click **Share live location**. The browser watches geolocation and streams encrypted NIP-04 `live-location` DMs
  (`{ lat, lng, accuracy, label, active, updatedAt, sessionId }`); the chat shows one updating OpenStreetMap card per
  sender/session, with coordinates, accuracy, timestamp and a **Stop sharing** control. Updates are throttled by
  distance/time (`?locMs=`, default 5 s) plus a heartbeat, and stopping sends `active: false`. Programmatic
  `location.start/stop/sharing` and `messenger.sendLocation/stopLocation` APIs are available. The same real-time map
  cards also work in **P2P room chat** for host and guests via `chat-location` WebRTC data-channel frames (no Nostr
  events or relay metadata; host relays guest updates to others in duplex/relay modes) with the **Share location**
  button in Chat and `room.sendLocation` / `session.sendLocation` handles.
- **Create P2P WebRTC offers** for **data / video / audio** with freely combinable capabilities: video, audio and
  **data (chat + file sharing)** can each be toggled independently (data-only, audio-only, audio + video + data, …, at
  least one capability is required).
- **Nostr store (marketplace)** — each client/identity can publish a store (`kind 30070`, addressable) from the
  **Stores** tab: name, description, optional OpenStreetMap GPS location, payment destination (Bitcoin wallet address or
  Lightning LNURL / Lightning address) and products with categories and prices in **EUR / USD / GBP / CHF**. The UI
  shows each fiat price with its approximate BTC and satoshi amount from a live rate table (CoinGecko with conservative
  fallbacks); transfer/settlement is always in **BTC** and happens directly between buyer and seller — the app never
  holds funds.
- **Password-encrypted stores + product images** — toggle encryption and set a password to encrypt the whole store
  payload (and every image) with **AES-256-GCM / PBKDF2-SHA-256**. Product photos are compressed in-browser
  (WebP/JPEG, ≤ 46,000 data-URL chars) and published as separate addressable `kind 30071` events, fetched on demand with
  `#d` filters; private store images are encrypted with the store password. Stores are listed in the main **Stores** tab.
- **Community reports & moderation (NIP-56 kind 1984)** — buyers can report any store or product as
  **Spam / scam**, **No longer available**, **Seller inactive / never updated** or **Other** with an optional note.
  Reports are signed public NIP-56 `kind 1984` events tagged with the app hashtag, seller/store address/event and
  optional `product` id. A reporter's own report hides the listing for them immediately; two unique reporters
  (configurable with `?reportThreshold=`) hide it for everyone; a store not updated for `staleDays` (default 30,
  `?staleDays=`) is hidden by one `seller_inactive` report. Hidden stores/products disappear from the Stores
  directory/detail, Products catalog, recent products, counts and APIs, with moderation counts shown in the UI.
  Owners cannot report their own listings and only authors can delete their own Nostr events (NIP-09); reports are
  client-side hides by all Nostr Hall clients. API: `reports.list / categories / config / submit / isStoreHidden /
  isProductHidden / hiddenStores / reportCount`.
- **Owner store & product editing** — a store can contain multiple products. The creator identity sees
  **Edit my store / Edit store**, per-product **Edit product** and **Add product** controls; the editor preloads
  store details, all products and their relayed images, lets the owner change names/categories/prices/descriptions/
  images, add or remove products, and saves by republishing the same addressable `kind 30070` event with a newer
  `created_at` (deleted images use kind-5 deletion). Editing from a browser without a local draft re-fetches the
  published images before saving. Non-owners only see **Add to cart** and cannot edit or replace the store.
- **Cart & product locks** — clicking **Add to cart** publishes a buyer-authored addressable order (`kind 30072`,
  status `locked`); the product appears in the **Cart** tab (with seller, price, BTC/sats approximation and BTC payment
  details), and in the seller's store view under buyer orders. Buyers mark items **paid** after sending BTC (republishing
  the order with status `paid`), can cancel locks / remove paid items (NIP-09 deletion), and **Message seller**;
  sellers can **Message buyer**. Locking reserves a product — no payment happens in-app; locked Cart orders can also
  start the integrated **Pay with self escrow** workflow or settle directly and be marked paid.
- **Complete self-custodial escrow payment system** — integrated into the Cart (buyer) and the seller's store Buyer
  orders panel. Paying with self escrow creates a real native SegWit **2-of-2 P2WSH multisig Bitcoin address** from
  per-order keys derived independently by buyer and seller (`OP_2 <buyer> <seller> OP_2 OP_CHECKMULTISIG`); there is no
  platform custodian or third-party escrow agent — BTC moves only when **both** parties co-sign. The buyer sends an
  encrypted `escrow-request` NIP-04 DM (buyer Bitcoin key + refund address); the seller publishes a kind-30073
  `EscrowContract` with both keys, escrow address/script, payout/refund addresses, fiat + sats amount and fixed fee; the
  buyer co-signs identical contract terms, sends BTC to the escrow address, and verifies the deposit through an
  Esplora-compatible chain API (`?btcApi=` / localStorage override, default mempool.space) to publish a `funded` action.
  The seller marks `delivered`; the buyer signs a `release-psbt`; the seller validates destination/amount/fee, co-signs,
  finalizes, broadcasts and publishes `released` (the buyer's Cart order automatically becomes `paid` with the tx proof).
  A symmetrical `refund-psbt` → `refunded` flow returns BTC to the buyer only after both co-sign; unfunded escrows can be
  cancelled and funded ones flagged `disputed`. All coordination uses Nostr encrypted DMs + public contracts/actions
  (kinds 30073 and 1074), validated by a deterministic state fold with strict actor/role rules.
- **Nostr Messenger tab** — a complete messenger UI on standard Nostr: NIP-02 kind-3 **contacts** (add by npub/hex,
  optional name, synced via kind-3 and cached locally) and NIP-04 **kind-4 encrypted DMs** (conversations, threads,
  unread badges, sent/sending/failed status, plus live-location map cards). Messages are encrypted between the two
  identities; relays only store ciphertext.
- **Call mode (1:1 audio/video calls)** — in any Messenger thread, click **Audio call** or **Video call** next to a
  Nostr contact. The caller generates a fresh **24-character strong password**, creates a single-slot private WebRTC
  room whose encrypted offers use that password, sends a `RoomInvite` with `purpose: "call"` (plus `media`) inside an
  encrypted NIP-04 DM, and immediately gets a dedicated **outgoing call screen** (“Calling …”). If the contact is
  **online**, their client detects the fresh call invitation and automatically opens the **incoming call screen** with
  **Accept call** / **Decline** on any tab (stale stored invites do not ring). Accepting joins the hidden private room
  and both sides move to a connected call screen with local/remote video/audio tiles, a call timer, mic and camera
  toggles and a **Hang up** button. Encrypted `call-signal` DMs carry `declined` / `busy` / `cancelled` / `ended`
  control messages (busy recipients auto-reply; call screens show declined / busy / no-answer ended states and clean up
  the room and answer). Call rooms are invite-only and never listed in WebRTC rooms. On Android, incoming calls also
  trigger a native high-priority system notification with **Accept** / **Decline** actions, a looping audible call
  ringtone (bundled WAV with system ringtone fallback; uses the alarm stream when the phone is on vibrate/silent so it
  rings rather than only vibrating) and vibration, and a full-screen/lock-screen intent that brings the incoming call
  UI over everything; notification
  actions are delivered straight into the call flow. A persistent foreground **CallListenerService** (ongoing
  notification, `START_STICKY`, boot receiver) keeps a hidden lightweight `?callListener=1` web listener subscribed to
  encrypted NIP-04 call invites even when the app is backgrounded or closed.
- **Private WebRTC room invitations with generated strong passwords** — in any Messenger thread, **Invite to WebRTC
  room** creates a password-protected room (or reuses the private room you are already hosting) with a generated
  24-character strong password (`crypto.getRandomValues`, 64-char unambiguous alphabet) and sends the invite as
  structured JSON inside a NIP-04 encrypted DM. The buyer clicks **Join private room** in the invitation card; their
  browser decrypts the host's private offer with the invite password and joins. The password never appears in plaintext
  on relays. **Private rooms are invite-only and never shown in WebRTC rooms** — the P2P feed, `offers.list()` and
  `offers.rooms()` expose public rooms only (hidden private rooms remain resolvable by their invitation room key).
- **Public seller rooms under the store name** — sellers can publish a public room linked to their store from the store
  page (`storeId` + `store-room` tags on the public kind-30069 offers, host name = store name). The room is listed in
  the P2P feed and pinned on the store detail with a **Join public room** button, even for password-encrypted stores
  (store ids are derived from pubkeys). Viewers join like any public room — no password.
- **Public or private rooms** — private rooms encrypt offers, answers and renegotiation signals with
  **AES-256-GCM** using a key derived from the room password via **PBKDF2-SHA-256** (210,000 iterations).
  Private offers leak no title, mode, capabilities, host name or guest name, and private rooms are **not listed in
  WebRTC rooms** (invite-only through Messenger or a known room key + password).
- **Nostr-native signaling** — every post is tagged with the app hashtag (default `#nostr-webrtc`, configurable) and a
  protocol marker, so all traffic is filtered through standard Nostr `#t` filters.
- **Live "Open P2P rooms" feed** — public WebRTC rooms only (private rooms are hidden/invite-only): one card per public
  room, grouping all of its open single-use offer slots (slot count, media/mode badges, expiry countdown, search and
  filters). Joining a card picks an open slot and automatically retries another slot if someone else takes it first.
  Public seller rooms appear here under the seller/store name; private seller/invite rooms never appear.
- **Share camera, microphone, screen — or just chat.** Remote audio, video and screen tiles, local previews and a
  chat panel that works across all peers.
- **File sharing over the data channel** (`caps.data`):
  - The host has a complete **folder explorer / file manager**: create folders, upload files, rename, move, delete
    and toggle sharing per item (plus “share all / hide all”).
  - The whole **virtual file system (folders, files, shared flags and file bytes) is stored in `localStorage`**
    (`nw.v1.fs.tree` + `nw.v1.fs.blob.<id>`, 2 MiB raw content budget, quota-safe rollback) and survives page reloads
    and future rooms.
  - The host can share **multiple files in nested folders**. Guests receive **only the shared tree metadata** — no
    bytes are sent when files are added or shared. Guests browse folders and **download files on request**; the host
    streams the requested file in 16 KiB binary chunks with backpressure, progress and cancellation. One transfer per
    guest runs at a time; hiding/deleting a file cancels in-flight transfers.
  - Sharing is hierarchical: a node is visible to guests only when it and every parent folder are shared. Hiding a
    folder hides its subtree; sharing it again restores it.
  - File names, metadata and content never touch Nostr relays — everything flows through the encrypted WebRTC data
    channel.
- **Offerers act as servers**:
  - maintain a pool of single-use, parameterized-replaceable offer events (`kind 30069`, `d = offerId`),
  - **renew offers** periodically (fresh `created_at`, fresh NIP-40 `expiration`) before they expire,
  - consume answers (`kind 1069`), delete the consumed offer and **immediately re-issue a replacement**,
  - support **multiple guests joining concurrently** (pool size 1–6). Because the feed groups slots into one room
    card, two guests can answer the same slot at the same moment: the host claims one answer atomically, waits a
    short collision grace period (`collisionMs=400`) while rejecting the other with an ephemeral `answer-rejected`
    signal (repeated once), and the rejected guest immediately closes its losing peer connection, deletes its rejected
    answer, waits for the replacement offer and retries another open slot automatically.
- **Three room modes**:
  - **Send & receive (`duplex`)** — everyone shares; the host relays guest streams so all guests see/hear each other.
  - **Send only (`broadcast`)** — only the host sends media/chat; guests are receive-only.
  - **Receive & redistribute (`relay`)** — the host receives guest media and forwards it to the other guests; it can
    also share its own media.
- **Servers can share and also receive** to share with other peers: guests' tracks are received by the host and
  redistributed to every other guest (star topology with the host as SFU-like relay), using ephemeral renegotiation
  signals (`kind 20069`).
- **Posts are deleted when consumed / not needed (NIP-09 kind 5)**:
  - host deletes each offer when it is consumed and deletes all remaining offers when the room closes,
  - guest deletes its own answer as soon as the peer connection is connected (or on leave/failure),
  - renegotiation signals are **ephemeral** (`kind 20069`, NIP-16 range) and never stored by relays,
  - offers and answers carry **NIP-40 expirations** (150 s / 120 s by default) as a backstop if a tab disappears.
- **Per-client Nostr identity** — each client generates its own nsec on first launch, stores it in `localStorage` and
  reuses it; importing an existing `nsec1…` (or 64-char hex) key is supported in Settings and via the API.
- **`window.NostrWebRTC` API** — the UI is only a client of the same API: create rooms, join offers, share tracks,
  chat, subscribe to events, import keys, change config.

## Quick start

```bash
npm install
npm run dev          # http://127.0.0.1:5173
```

By default the app talks to public relays (`relay.damus.io`, `nos.lol`, `relay.primal.net`, `relay.nostr.band`,
`relay.snort.social`). Public relays differ in which custom kinds and ephemeral events they accept — for a guaranteed
local environment run the bundled development relay:

```bash
npm run relay        # ws://127.0.0.1:7777 (+ HTTP stats/events endpoints)
```

Then open **Settings** (identity button in the top bar) and set the relay list to `ws://127.0.0.1:7777`.

### Trying it on one machine

Open the app in two browser profiles (e.g. a normal window and a private window). Each profile generates its own nsec,
so one can create a room and the other sees the offer in its feed and joins. Screen sharing, camera and microphone
work on `http://localhost` / `https://` (WebCrypto and media devices require a secure context).

## Protocol at a glance

| Kind    | Name   | Relay behavior | Author | Lifecycle |
|---------|--------|----------------|--------|-----------|
| `30069` | Offer  | Parameterized replaceable (addressable), `d = offerId` | Host | Renewed every 45 s, deleted by host when consumed / on room close, NIP-40 expiry 150 s |
| `1069`  | Answer | Regular, stored | Guest | Deleted by guest once connected / on leave or failure, NIP-40 expiry 120 s |
| `20069` | Signal | Ephemeral (20000–29999), forwarded not stored | Host / Guest | Renegotiation offers and answers, idempotent via `renegId`, retried with fresh event ids |
| `5`     | Delete | NIP-09 deletion request (author-signed only) | Author | `e` / `a` / `k` tags + `t <hashtag>` so feed subscriptions see removals |
| `30070` | Store  | Parameterized replaceable (addressable), `d = storeId` (`store-<pubkey16>`) | Seller | Store payload (products with `category` + `createdAt`, fiat prices, BTC payment LNURL/address, optional GPS `location {lat,lng,label?}`). Plaintext JSON for public stores or AES-256-GCM envelope for private stores; replaced on save, deleted via kind 5 |
| `30071` | Store image | Parameterized replaceable (addressable), `d = imageId` | Seller | One compressed image data URL per event (`{v,type,imageId,mime,dataUrl}`), encrypted when the store is private; fetched on demand by author + `#d`; unreferenced images deleted |
| `30072` | Order / lock | Parameterized replaceable (addressable), `d = orderId` | Buyer | Buyer-authored order `{orderId, storeId, storePubkey, productId, status: 'locked'|'paid', buyerName, timestamps}` with `p storePubkey` and `a 30070:...`; buyer replaces to mark paid, deletes to cancel/remove |
| `3`     | Contacts | Replaceable (NIP-02), one per author | Identity owner | Contact list `p` tags (optional petname in 4th element) tagged with the app hashtag; synced on startup and cached locally |
| `4`     | Direct message | Regular, stored (NIP-04) | Sender | `p` recipient + app hashtag + `nostr-dm`; content is NIP-04 AES-256-CBC ciphertext (`?iv=`) decrypting to text, a `RoomInvite` JSON object (optionally `purpose: 'call'` + `media: 'audio'|'video'`), a `call-signal` (`declined`/`busy`/`cancelled`/`ended`) JSON object, an `escrow-request` JSON object, or a `live-location` update (`{sessionId,lat,lng,accuracy?,label?,active,updatedAt}`) |
| `30073` | Escrow contract | Parameterized replaceable (addressable), `d = orderId` | Buyer & seller | Both parties publish the identical 2-of-2 P2WSH multisig terms under their own pubkey; active only when both signed events match exactly. Contains both Bitcoin escrow keys, escrow address/witness script, refund/payout addresses, fiat + sats amount, fee and network; newer replaces that author's proposal |
| `1074` | Escrow action | Regular, stored (immutable) | Buyer or seller | Signed JSON transition: `funded`, `delivered`, `release-psbt`, `released`, `refund-psbt`, `refunded`, `cancelled`, `disputed`. Tags `nostr-escrow` + `nostr-escrow-action`, `order <orderId>`, `p` buyer/seller; clients fold validated actions over the co-signed contract |
| `1984` | Report | Regular, stored (immutable, NIP-56) | Any non-owner reporter | Marketplace moderation report: `t hashtag` + `t nostr-hall-report`, `p seller`, `e storeEventId`, `a 30070:<seller>:<storeId>`, `report spam\|other`, `category spam\|unavailable\|seller_inactive\|other`, optional `product <productId>` and ≤500-char note. Clients aggregate unique reporters and hide reported stores/products; only the author can delete an event from relays |

Every event carries `["t", "<hashtag>"]` and a marker tag (`webrtc-offer`, `webrtc-answer`, `webrtc-signal`,
`nostr-store`, `nostr-store-image`, `nostr-store-order`, `nostr-dm`; private variants add `webrtc-private` /
`nostr-store-private`). Public offers also add `webrtc-public`, `mode-<mode>`, `subject <title>`; public
store-linked rooms add `store-room` as a `t` tag and `["store", storeId]` while the offer payload carries the optional
`storeId`. Private stores encrypt their payload and images; private offers hide their title, mode, capabilities and host
name and are **never shown in WebRTC rooms** (`offers.list()` / `offers.rooms()` return public rooms only). Clients
still track private offers internally so invitations, call-mode rooms and known private room keys can resolve and join
them. In call mode a `RoomInvite { purpose: 'call', media }` DM creates the incoming call screen for contacts who are
online and free; encrypted `call-signal` DMs (`declined` / `busy` / `cancelled` / `ended`) synchronize decline, busy,
cancel and hangup without appearing as chat messages. For store payments, `escrow-request` DMs + co-signed kind-30073
contracts and immutable kind-1074 actions coordinate self-custodial 2-of-2 Bitcoin escrow: funding verification, delivery,
partial PSBT signing (`release-psbt` / `refund-psbt`), co-signature/broadcast (`released` / `refunded`), cancellation and
dispute flags. The buyer's client automatically marks the order paid after a release is broadcast. Store/product moderation uses NIP-56
kind-1984 reports (categories spam, unavailable, seller_inactive, other): own report hides immediately for that
identity, `reportThreshold` unique reporters (default 2) hide for everyone, and a stale store (`staleDays`, default 30)
with a seller_inactive report hides with one report. For chat location,
`live-location` DMs update one map card per author/session in real time; both peers can share simultaneously and a
stop update sets `active: false`. P2P room chat carries the same location updates as `chat-location` JSON frames on the
encrypted WebRTC data channel (host + guests; host relays guest updates; no new Nostr kind). Store payloads carry optional categories, product timestamps and OSM locations used by
the cross-store product catalog and distance sorting (purely derived from kind-30070 content; no extra event kinds).

```
Host (browser = server)                     Relays                              Guest
───────────────────────                     ──────                              ─────
REQ answers + signals (#p host, #t tag) ──▶
publish N × kind 30069 [d=offerId] ───────▶ stored ───────────────────────────▶ REQ kind 30069 #t → feed
renew same d every 45 s ──────────────────▶ replaces event (created_at ↑, expiration ↑)
                                            ◀──────────── kind 1069 answer [a, e, p host] ─── offer + answer SDP
consume slot → publish kind 5 delete offer ▶ removed from feed
setRemoteDescription(answer) → publish replacement offer
add outbound tracks → kind 20069 reneg-offer ▶ forwarded (ephemeral) ────────▶ setRemoteDescription → answer
                                            ◀──────────── kind 20069 reneg-answer ───────────
setRemoteDescription(answer)                ◀──────────── kind 5 delete answer (guest) ────── when connected
══════════════════════════ DTLS-SRTP media + SCTP data channel (chat) ══════════════════════════
```

Read the full specification with JSON examples in the app at **`#/api`** (source of truth for payload shapes lives in
[`src/lib/protocol.ts`](src/lib/protocol.ts), [`src/lib/storeProtocol.ts`](src/lib/storeProtocol.ts) and
[`src/lib/messengerProtocol.ts`](src/lib/messengerProtocol.ts)). The API & Protocol page documents every new kind, tag,
payload, filter, encryption mode, invitation/public-room flow, fiat→BTC pricing helpers and the extended
`window.NostrHall` (`window.NostrWebRTC`) methods, and its live console can call `fx.get()`, `stores.list()`,
`stores.cart()`, `stores.products()`, `location.sharing()`, `escrow.records()` and `messenger` conversations directly.

### Room modes

| Mode | Guests can send | Host behavior |
|------|-----------------|---------------|
| `duplex` — Send & receive | Yes (if capabilities allow) | Shares own media, receives guest media and relays each guest's tracks to every other guest |
| `broadcast` — Send only | No (no guest-send transceivers are offered) | Shares own media and chat; guest chat is ignored |
| `relay` — Receive & redistribute | Yes | Receives guest media and relays it to other guests; can also share its own media |

### Media slots

- **Guest-send slots** are pre-negotiated: the host offer contains ordered `recvonly` transceivers
  (`mic` if audio enabled, `cam` + `screen` if video enabled). The guest maps them to its transceivers, sets them to
  `sendonly` and attaches/detaches tracks with `sender.replaceTrack()`. Toggling a guest camera/mic/screen never needs
  renegotiation. The guest announces which slots are active over the data channel (`{type:"slots"}`), so empty slots
  never create tiles or relayed tracks.
- **Host-to-guest tracks** (host media and redistributed guest tracks) are added with `addTransceiver(track, {direction:
  "sendonly"})` and one ephemeral renegotiation. Track metadata (key, `mid`, label, owner, slot, source) travels in the
  reneg-offer; removals use `replaceTrack(null)` plus `{type:"track-removed"}` on the data channel.
- **Chat** uses the ordered, reliable data channel `chat`; the host forwards guest messages to all other guests in
  `duplex`/`relay` modes.
- **Capabilities** — `caps.data` gates the user-facing data features (chat + files) while the data channel always
  exists for internal control messages (`slots`, `track-removed`, `system`).
- **File sharing protocol** — text frames are JSON (`files-request`, `files` with the shared tree, `file-request`,
  `file-start`, `file-end`, `file-cancel`, `file-error`); binary frames are `[u32 transferId][u32 seq][≤16 KiB payload]`
  in big-endian order. The host pauses while `dc.bufferedAmount > 512 KiB`; the guest verifies transfer id, chunk order
  and total size, assembles a `Blob` and triggers the browser save. The host keeps a per-peer outgoing transfer and
  aborts it if the guest cancels, disconnects, or the file stops being effectively shared.

## JavaScript API (`window.NostrHall` / `window.NostrWebRTC`)

```js
// Host
const room = await NostrWebRTC.room.create({
  title: 'Standup', mode: 'duplex', caps: { audio: true, video: true },
  isPrivate: false, poolSize: 3, hostName: 'Alice',
})
await room.share('cam')
room.on('chat', (m) => console.log(m.from, m.text))

// Host file system (stored in localStorage)
const docs = room.createFolder(null, 'Documents')
const { accepted } = await room.addFiles([new File(['hello'], 'notes.txt', { type: 'text/plain' })], docs.id)
room.renameNode(accepted[0].id, 'notes-v1.txt')
room.setNodeShared(docs.id, false)          // hide folder + subtree from guests
room.setNodeShared(docs.id, true)           // share again
// room.moveNode / room.deleteNode / room.setAllShared / snapshot().filesystem

// Guest — offers.rooms() groups public rooms (private rooms are invite-only and hidden)
const room = NostrWebRTC.offers.rooms().find((r) => !r.isMine)
const session = await NostrWebRTC.joinRoom(room.key, {
  name: 'Bob', tracks: { mic: true, cam: true, screen: false },
})
// offers.list() exposes every public slot; join(offerId, options) joins one specific public slot.
// Private invite rooms: accept a RoomInvite (messenger.acceptInvite) or call joinRoom(privateKey, { password, ... }).
session.on('files', (nodes) => console.log('shared tree:', nodes))
session.sendChat('hello')
const file = session.snapshot().sharedNodes.find((n) => n.kind === 'file')
if (file) session.requestFile(file.id)       // host streams it -> browser download
// session.cancelDownload()

// Stores, BTC pricing & Cart
const saved = await NostrWebRTC.stores.save({
  payload: {
    v: 1, type: 'store', storeId: 'store-' + NostrWebRTC.identity.getPublicKey().slice(0, 16),
    name: 'Alice Gadgets', description: 'Paid in BTC',
    payment: { method: 'lnurl', value: 'alice@wallet.example' }, // or { method: 'btc', value: 'bc1q…' }
    defaultCurrency: 'EUR',
    location: { lat: 52.52, lng: 13.405, label: 'Berlin HQ' },   // optional OSM store location
    products: [{ id: 'prd-1', name: 'USB-C hub', description: 'Seven ports', category: 'Electronics',
                 price: 49.9, currency: 'EUR', images: [], createdAt: Date.now() }],
    createdAt: Date.now(), updatedAt: Date.now(),
  },
  images: {}, isPrivate: false, password: '', publishedImageIds: [],
})
// Product catalog across all stores: search, categories, recent or nearest sorting
const nearest = NostrWebRTC.stores.products({ query: 'hub', category: 'Electronics', sort: 'distance', lat: 52.52, lng: 13.405 })
console.log(nearest[0]?.distanceKm, NostrWebRTC.stores.categories())
const fx = NostrWebRTC.fx.convert(49.9, 'EUR')          // { btc, sats, fiatLabel, btcLabel, satsLabel }

// Community reports & moderation (NIP-56 kind 1984)
await NostrWebRTC.reports.submit(saved.address, { category: 'spam', note: 'Duplicate spam store' })
await NostrWebRTC.reports.submit(saved.address, { productId: 'prd-1', category: 'unavailable', note: 'Sold out' })
await NostrWebRTC.reports.submit(saved.address, { category: 'seller_inactive', note: 'Seller never updates' })
console.log(NostrWebRTC.reports.config())               // { reportThreshold: 2, staleDays: 30 }
console.log(NostrWebRTC.reports.isStoreHidden(saved.address), NostrWebRTC.reports.hiddenStores())
const order = await NostrWebRTC.stores.lock(saved.address, 'prd-1', 'Bob')  // status 'locked'
await NostrWebRTC.stores.setOrderStatus(order.orderId, 'paid')              // buyer marks paid after sending BTC
NostrWebRTC.stores.cart()                                                   // locked + paid items with payment details
await NostrWebRTC.stores.removeOrder(order.orderId)                         // cancel lock / clear completed order

// Messenger, contacts & room invitations
await NostrWebRTC.messenger.addContact('npub1…', 'Bob Buyer')              // kind 3 contact list
await NostrWebRTC.messenger.sendMessage('npub1…', 'Your order is ready')    // NIP-04 kind 4 DM
const { invite } = await NostrWebRTC.messenger.inviteToRoom('npub1…', { title: 'Order handoff', poolSize: 2 })
// invite contains a generated 24-char strong password; sent encrypted inside the DM.
// Buyer: await NostrWebRTC.messenger.acceptInvite(invite) joins the private room.

// Live location sharing in Messenger chat (both peers can share at once):
const loc = await NostrWebRTC.location.start('npub1…', { label: 'Delivery' }) // watchPosition -> encrypted DMs
await NostrWebRTC.location.stop('npub1…')
await NostrWebRTC.messenger.sendLocation('npub1…', { sessionId: 'loc-van1234', lat: 52.52, lng: 13.405, accuracy: 12 })
await NostrWebRTC.messenger.stopLocation('npub1…', 'loc-van1234')

// Call mode: call a Nostr contact with a generated strong password sent via encrypted DM
const call = await NostrWebRTC.calls.start('npub1…', { media: 'video' })   // 'video' | 'audio'
// The online contact's incoming call screen opens automatically; on the recipient page:
//   const callSession = await NostrWebRTC.calls.accept()   // joins the hidden private room
//   await NostrWebRTC.calls.decline()                      // sends encrypted declined signal
// Caller/recipient hang up: await NostrWebRTC.calls.hangup()
console.log(call.phase, call.direction, call.invite?.purpose) // 'outgoing', 'outgoing', 'call'

// Self escrow payments: 2-of-2 Bitcoin multisig coordinated over Nostr
const orderId = order.orderId
await NostrWebRTC.escrow.request(orderId, { refundAddress: NostrWebRTC.escrow.wallet().address })
await NostrWebRTC.escrow.accept(orderId, { payoutAddress: 'bc1q…seller payout…' })  // seller publishes kind 30073
await NostrWebRTC.escrow.sign(orderId)                                               // buyer co-signs identical terms
await NostrWebRTC.escrow.confirmFunding(orderId)       // verifies esplora UTXO at escrow address, publishes funded
await NostrWebRTC.escrow.markDelivered(orderId)         // seller marks delivered
await NostrWebRTC.escrow.createRelease(orderId)         // buyer signs release PSBT paying seller
await NostrWebRTC.escrow.finalizeRelease(orderId)       // seller co-signs, broadcasts, publishes released
// Refund: await NostrWebRTC.escrow.requestRefund(orderId); await NostrWebRTC.escrow.finalizeRefund(orderId)

// Seller public room under the store name (viewers join with stores.joinPublicRoom(address, options))
const publicRoom = await NostrWebRTC.stores.publishPublicRoom(saved.address, { title: 'Alice Gadgets · Live' })
```

Also available: `identity.getPublicKey() / getNpub() / exportNsec() / importKey(key)`,
`config.get() / set(patch)`, `offers.list() / rooms() / subscribe(cb) / refresh()`, `joinRoom(roomKey, options)`,
`join(offerId, options)`, `room.current()`, `session.current()`, `logs.list()`, `fx.get() / refresh() / convert()`,
`stores.list() / get() / payload() / unlock() / save() / remove() / products(options?) / categories(query?) /
orders() / cart() / lock() / setOrderStatus() / removeOrder() / publicRoom() / publishPublicRoom() / joinPublicRoom()`,
`messenger.contacts() / addContact() / removeContact() / conversations() / messages() / sendMessage() / sendInvite() /
inviteToRoom() / acceptInvite() / generatePassword() / sendLocation() / stopLocation()`,
`location.start(peer, options?) / stop(peer) / sharing()`, `reports.list() / categories() / config() /
submit(storeAddress, options) / isStoreHidden(address) / isProductHidden(address, productId) / hiddenStores() /
reportCount(address, productId?)`, room/session handles expose `sendChat() / sendLocation()`,
`calls.current() / start(peer, options?) / accept(options?) / joinInvite(invite, options?) /
decline() / hangup() / dismiss()`, `escrow.records() / get(orderId) / requests() / wallet(network?) /
request(orderId, options?) / accept(orderId, options?) / sign(orderId) / confirmFunding(orderId) / markDelivered(orderId) /
createRelease(orderId) / finalizeRelease(orderId) / requestRefund(orderId) / finalizeRefund(orderId) /
cancel(orderId, reason?) / dispute(orderId, reason?)`, and app events via `on(event, cb)` (including `'call'` with a
call snapshot or null).
`offers.list()` / `offers.rooms()` list public rooms only;
private rooms are hidden and joined through an invitation (`acceptInvite`) or `joinRoom(privateRoomKey, { password })`.
Room handles expose `addFiles / createFolder / renameNode / moveNode / deleteNode / setNodeShared / setAllShared`;
session handles expose `requestFile(fileId) / cancelDownload()`. `identity`, `relays` and `hashtag` are locked while
a room or session is active. See the
**API & Protocol** page for the complete reference and examples.

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Vite dev server on `http://127.0.0.1:5173` |
| `npm run build` | Type-check (`vue-tsc`) and build to `dist/` |
| `npm run preview` | Preview the production build |
| `npm run relay` | Start the in-memory dev relay on `ws://127.0.0.1:7777` (`PORT` to override) |
| `npm test` | Vitest unit tests (crypto, protocol, feed, stores/pricing, messenger) |
| `npm run test:e2e` | Playwright end-to-end tests (starts relay + Vite automatically) |
| `npm run typecheck` | `vue-tsc --noEmit` |
| `npm run android:debug` | Build the web app + debug Android APK |
| `npm run android:release` | Build the web app + signed release Android APK |
| `npm run android:apk` | Build, sign and stage the release APK at `release/NostrHall-android.apk` for GitHub Release upload |
| `npm run android:install` | Install the debug APK on a connected device/emulator via adb |
| `npm run version:show` / `version:patch` / `version:minor` / `version:major` | Show or bump the single-source `package.json`/lock version |
| `npm run release:check [vX.Y.Z]` | Verify package/lock/tag version consistency and reject any `public/NostrHall-android.apk` |
| `npm run release:tag` / `release:tag:push` | Verify clean tree/lock/APK and create (or push) annotated `vX.Y.Z` tag |

### Dev relay

`scripts/dev-relay.mjs` implements the relay subset the protocol needs: NIP-01 EVENT/REQ/CLOSE/EOSE/OK, replaceable
(0, 3, 10000–19999) and addressable (30000–39999) events, ephemeral forwarding (20000–29999), author-checked NIP-09
deletions, NIP-40 expiration pruning, and `#<tag>` filters (`#t`, `#p`, `#e`, `#a`, `#d`, etc.) — covering stores,
store images, orders, contact lists and DMs in addition to rooms. Dev-only HTTP endpoints on the same port:

- `GET /stats` — stored event counts, connections, subscriptions
- `GET /events?kind=30069&t=nostr-webrtc&author=<hex>` — inspect stored events (handy for debugging encryption)
- `POST /reset` — clear everything

### Timing overrides (testing/demos)

Query parameters override protocol timings, e.g.
`http://127.0.0.1:5173/?renewMs=3000&offerTtl=12&answerTtl=10&answerWaitMs=8000&iceMs=800&renegMs=6000&fileChunkMs=20`.
Defaults: `renewMs=45000`, `offerTtl=150` (seconds), `answerTtl=120` (seconds), `answerWaitMs≈75s`, `iceMs=3000`,
`renegMs=10000`, `fileChunkMs=0` (delay between file chunks, useful to demo progress/cancel), `collisionMs=400`
(host grace period before starting ICE/DTLS on a consumed slot so a rejected guest can close its competing attempt),
`callRingMs=45000` (how long a call rings before timing out; also the freshness window for incoming call screens),
`locMs=5000` (live-location update/heartbeat interval while sharing in Messenger), `reportThreshold=2` (unique
reporters needed to hide a store/product) and `staleDays=30` (days without a store update before one `seller_inactive`
report hides it; `0` makes stores immediately stale for tests/demos).
Self-escrow network configuration: by default the app uses Bitcoin mainnet and mempool.space's Esplora API. Override with
`?btcApi=http://127.0.0.1:3000/api&btcNetwork=testnet` or persist `nw.v1.escrow.api` / `nw.v1.escrow.network` in
localStorage. The dev/test suite mocks the Esplora endpoints with the `btcApi` query parameter.

## Releases & versioning

Versions and releases are managed through **GitHub Actions + GitHub Releases** using Semantic Versioning.
The full protocol is in [`docs/RELEASE_PROTOCOL.md`](docs/RELEASE_PROTOCOL.md) and in the app at `#/releases`.

- **Single source of truth:** `package.json` `version` (+ matching `package-lock.json`). Vite injects it into the
  web UI/`window.NostrHall.version`; `android/app/build.gradle` derives Android `versionName` and
  `versionCode = major*10000 + minor*100 + patch`.
- **APK downloads only from GitHub Releases:** all app download buttons and docs links use `ANDROID_APK_URL`
  (`src/lib/appLinks.ts`), which defaults to
  `https://github.com/hdlopesrocha/nostr-webrtc/releases/download/vX.Y.Z/NostrHall-android.apk`.
  GitHub Pages serves the web app only and never hosts an APK (`public/`/`dist/` contain no APK; the signed APK is
  staged at `release/NostrHall-android.apk` solely as a release-workflow input). `VITE_ANDROID_APK_URL` is only an
  explicit build-time override for special mirrors.
- **Bump & verify locally:**
  ```bash
  npm run version:minor          # or version:patch / version:major / explicit semver
  npm run release:check
  npm run typecheck && npm test && npm run build && npm run test:e2e
  npm run android:apk            # signed release/NostrHall-android.apk with new versionName/versionCode
  git add -A && git commit -m "chore(release): vX.Y.Z" && git push origin main
  npm run release:tag:push       # annotated immutable tag vX.Y.Z
  ```
- **GitHub Actions:**
  - `.github/workflows/ci.yml` — web typecheck/unit tests/build, Android debug build and Playwright E2E on pushes to
    `main`, PRs and manual dispatch.
  - `.github/workflows/release.yml` — triggered by pushed `v*.*.*` tags or manual `workflow_dispatch` with an existing
    tag: validates tag == package version, runs tests/build, verifies the signed APK at
    `release/NostrHall-android.apk` (or rebuilds it with optional `ANDROID_KEYSTORE_BASE64` / password / alias
    secrets) and checks `versionName`, asserts no APK is in `dist/`, packages `NostrHall-android.apk`,
    `NostrHall-web-vX.Y.Z.zip` (web app only) and `SHA256SUMS.txt`, creates/updates the GitHub Release with release
    notes, verifies the APK downloads from the release asset byte-for-byte, then deploys the **web-only** `dist` to
    `gh-pages`. Every app APK button downloads that GitHub Release asset.
- **Governance:** tags and versions are immutable — never reuse a version/tag or lower Android `versionCode`; hotfix
  by bumping `patch`; roll back Pages by re-running the Release workflow (`workflow_dispatch`) on an existing older tag.
- **Releases & APK downloads:** <https://github.com/hdlopesrocha/nostr-webrtc/releases> — current APK asset:
  <https://github.com/hdlopesrocha/nostr-webrtc/releases/latest/download/NostrHall-android.apk>

## Android app

The Android project lives in [`android/`](android/) (pure Android framework Java, no AndroidX dependency):

- **Package / SDK:** `com.nostrhall.app`, version from `package.json` (`versionName` + derived `versionCode = major*10000 + minor*100 + patch`), minSdk 26 (Android 8.0+), targetSdk 34, compileSdk 35.
- **Bundled app:** `npm run build` output is synced into the APK's generated `assets/www` and served by
  `MainActivity` from `https://appassets.androidplatform.net/nostr-webrtc/` (secure context, offline app shell).
  All features — P2P WebRTC rooms, calls, stores, OSM maps, product catalog, Messenger, live-location sharing and
  self-custodial escrow — are identical to the web app. Web and Android must always stay in feature parity: after any
  web change, run `npm run android:apk` to rebuild the signed release APK with the updated bundled web app (see
  [`AGENTS.md`](AGENTS.md)).
- **Native bridges:** runtime permissions for geolocation, camera and microphone (`PermissionRequest` grants only the
  app origin); `onShowFileChooser` for product/host file uploads; `DownloadListener` + `window.NostrHallAndroid`
  chunked download bridge (`beginDownload / appendDownloadChunk / finishDownload / abortDownload / getDeviceInfo`)
  used automatically by `triggerBrowserDownload()` for guest file downloads; external links open in the system
  browser; hardware Back navigates WebView history; dark system bars, and the adaptive Nostr Hall emblem icon +
  branded splash screen (shared with the web favicon and top-bar mark).
- **Incoming call alerts:** `showIncomingCall(callId, callerName, media)` / `cancelIncomingCall(callId)` bridge calls
  from the call watcher drive a high-importance `nostr_hall_calls` notification with **Decline** / **Accept** action
  buttons, looping audible ringtone + vibration, and a `fullScreenIntent` over the lock screen. Ringing plays
  `res/raw/call_ring.wav` through `MediaPlayer` (system ringtone fallback) and switches to `USAGE_ALARM` / alarm volume
  when the ringer is in vibrate/silent mode or the ring stream is muted, so calls still ring audibly. Accept/Decline pending intents
  deliver `window.__nostrHallNativeCallAction('accept'|'decline', callId)` into `app.ts`; permissions include
  `POST_NOTIFICATIONS`, `USE_FULL_SCREEN_INTENT`, `VIBRATE` and `WAKE_LOCK`.
- **Always-on background call listener:** `CallListenerService` is a `START_STICKY` foreground service (`dataSync`
  type, ongoing “Listening for incoming calls” notification, `stopWithTask=false`) hosting a hidden WebView in
  `?callListener=1` mode. That lightweight mode starts only identity + messenger subscriptions, forwards fresh incoming
  call invites to `showIncomingCall`, sends `busy` to a second caller, cancels on caller hangup/timeout, and syncs
  identity/relay/hashtag storage edits. `main.ts` calls `NostrHallAndroid.startCallListenerService()` after app init;
  `BootReceiver` restarts it after reboot when previously enabled. Permissions: `FOREGROUND_SERVICE`,
  `FOREGROUND_SERVICE_DATA_SYNC`, `RECEIVE_BOOT_COMPLETED`. For aggressive OEM battery savers, exempt Nostr Hall from
  battery optimization so the service stays alive.
- **Build & publish:**
  ```bash
  npm run android:debug      # android/app/build/outputs/apk/debug/app-debug.apk
  npm run android:release    # signed release APK (needs android/keystore.properties + keystore/nostrhall-release.jks)
  npm run android:apk        # builds release and stages release/NostrHall-android.apk for GitHub Release upload
  npm run android:install    # adb install -r debug APK
  ```
  `android/local.properties` points at the Android SDK (`sdk.dir=/home/hdlrocha/android-sdk` locally; git-ignored).
  If `android/keystore.properties` is missing, run `bash scripts/gen-android-keystore.sh` once to create a local
  self-signed release keystore (git-ignored); keep it safe if you want install-over updates. `npm run android:*`
  automatically picks a JDK containing `javac` from `JAVA_HOME`, `~/.jdks/*` or `/usr/lib/jvm/*` via
  `scripts/android-gradle.sh`. The web app's **Download Android APK** / **APK** buttons point to the version-matched
  GitHub Release asset `releases/download/vX.Y.Z/NostrHall-android.apk` (override only with `VITE_ANDROID_APK_URL`).
  Pages never hosts APKs; `release/NostrHall-android.apk` is a git-tracked release-workflow input, not a Pages file.

## Testing

- **Unit tests** (`tests/unit`, Vitest): encryption envelope round-trip/tampering, protocol builders/parsers for all
  room kinds (public + private), tag/filter helpers, the live feed logic (replaceable semantics, author-checked
  deletions, expirations, hashtag re-subscription), binary file-frame encoding/decoding, shared-tree normalization,
  and the localStorage file system (folders, uploads, unique names, moves/cycles, recursive delete, hierarchical
  sharing, quota rejection/rollback, reload persistence). New suites cover the marketplace protocol (`store.test.ts`:
  fiat→BTC conversion/formatting/payment URIs, store payload normalization, public/encrypted store + image event
  builders/parsers, order/lock templates and validation, storeId offer association, cart metadata persistence) and
  messenger protocol (`messenger.test.ts`: strong password generation, kind-3 contact list build/parse/validation,
  NIP-04 DM template/peer resolution/encryption roundtrip, RoomInvite normalize/serialize/parse and validation,
  call-invite purpose/media fields, encrypted call-signal JSON codec/validation and live-location codec validation).
  The catalog suite (`catalog.test.ts`) covers WGS84 normalization, haversine distance/formatting, category
  normalization, cross-store catalog building, search/category filtering, recent/distance sorting and category counts.
  File tests also cover chunk-safe base64 encoding used by the Android native download bridge. The reports suite
  (`reports.test.ts`) covers NIP-56 kind-1984 store/product report building/parsing/validation, tag/category/note
  rules, unique-reporter/duplicate counting, own-report immediate hiding, threshold hiding, stale-store +
  seller_inactive single-report hiding and staleness boundaries. The escrow suite
  (`escrow.test.ts`) covers deterministic per-order Bitcoin key/wallet derivation, 2-of-2 P2WSH multisig address/script
  derivation, PSBT creation/tamper rejection/co-signing/finalization for release and refund, Esplora UTXO/broadcast
  adapters, escrow request/contract/action validation, co-sign term matching and the deterministic escrow state reducer
  (accepted → funded → delivered → releasing → released, refunds, cancellation, disputes, invalid actors/transitions).
- **E2E tests** (`tests/e2e`, Playwright + `/usr/bin/google-chrome` with fake media devices):
  - `smoke.spec.ts` — public duplex room: feed listing, join, two-way media, chat, cleanup, room close.
  - `rooms.spec.ts` — multi-guest redistribution with track toggles and chat forwarding; private room hidden from
    WebRTC rooms/API with valid-key join, encryption and wrong-password rejection; broadcast receive-only room;
    relay-mode redistribution + host sharing later; audio-only and data-only rooms; media-only capability gating;
    one-card-per-room grouping plus two guests racing for the same single slot (loser receives `answer-rejected` and
    retries the replacement slot).
  - `renewal.spec.ts` — periodic offer renewal (same `d`, new event id/timestamps, still one stored event),
    replenishment after consumption, NIP-40 expiry pruning.
  - `api.spec.ts` — API & Protocol docs page, TOC scrolling, live console, full `window.NostrWebRTC` flow, identity
    persistence/import, config locking, hashtag isolation.
  - `ui.spec.ts` — landing/navigation, create form validation, settings (identity reveal/import, relay validation, ICE
    parsing, hashtag normalization), host + guest screen sharing.
  - `files.spec.ts` — host file manager (folders, uploads, rename, move, share/hide, delete, localStorage persistence
    across reloads), guests browsing the shared tree without receiving bytes, on-demand binary-exact downloads with
    concurrent guests, private data-only room file sharing + chat (guest joins via a Nostr invitation because private
    rooms stay hidden from WebRTC rooms), mid-transfer cancel, and the file-system API.
  - `store.spec.ts` — public store publishing with two products, compressed image upload (`kind 30071`), store/image
    relay verification, buyer browsing/locking (kind 30072), seller orders view, Cart locked → paid → removed flow with
    BTC/sats conversion and payment details, message-seller link; password-encrypted store hiding all metadata and
    image data, wrong-password rejection and unlock/decrypt/image/cart flow; and owner editing of store fields plus
    multiple products (`Edit store`, focused `Edit product`, `Add product`, relayed-image hydration after reload)
    with addressable replacement verification and non-owner edit-control checks.
  - `messenger.spec.ts` — contacts (kind 3), NIP-04 DMs both ways with ciphertext checks and unread badge, generated
    strong invite password, private room creation/reuse, encrypted invite DM/card, buyer joining from the invitation
    and two-way room chat; seller public room under store name (storeId/store-room tags) visible in P2P and under
    the store, viewer joining from the store page.
  - `call.spec.ts` — call mode from the Messenger thread: generated strong password in an encrypted NIP-04 call
    invite (`purpose:'call'`), hidden encrypted call room, online recipient's automatic incoming call screen on another
    tab, accept → both connected call screens with local + remote video tiles, hangup cleanup + encrypted `ended`
    signal, audio-call decline → caller ended screen / room deletion, programmatic
    `calls.start / calls.accept / calls.hangup` via the JavaScript API, the Android native bridge mock
    (`showIncomingCall` / `cancelIncomingCall` / `__nostrHallNativeCallAction` accept & decline flows), and the
    headless `?callListener=1` background listener mode (rings on incoming invite, cancels on caller hangup, normal app
    calls `startCallListenerService`).
  - `hall.spec.ts` — Nostr Hall main page cards/links to every tab, brand + P2P rename, store editor OpenStreetMap
    map-click picker and GPS location relay/store verification, cross-store product catalog search/categories/recent &
    distance sorting with persisted reference location and store navigation, and live location sharing in Messenger
    both ways in real time (geolocation watcher updates, simultaneous shares, stop cards, encrypted DMs, API location
    methods), host + guest live-location map sharing in the P2P room Chat panel over the data channel, and the Android
    APK download buttons/link + served APK binary.
  - `reports.spec.ts` — report UI modal (store + product, categories, note), encrypted/public NIP-56 kind-1984 tags and
    contents, immediate self-hide vs two-reporter global hide, API report submission/list/hiddenStores/reportCount/config,
    hidden items removed from directory, store detail, catalog and API products, owner cannot report own store, and the
    `?staleDays=0` single seller_inactive stale-store rule.
  - `escrow.spec.ts` — full self-escrow store payment flow with a mocked Esplora chain API: encrypted escrow request DM,
    seller contract proposal + buyer co-sign of identical kind-30073 terms, UTXO funding verification, seller delivered,
    buyer-signed release PSBT, seller co-sign/finalize/broadcast, encrypted/real action events, automatic Cart Paid move
    with tx proof, and the API refund path (refund PSBT → counterparty-only co-sign/broadcast → refunded UI).
  - `marketplace-api.spec.ts` — programmatic `window.NostrWebRTC` coverage for `fx`, `stores.save/lock/cart/
    setOrderStatus/removeOrder/remove/unlock`, encrypted store rejection, `messenger.addContact/sendMessage/messages/
    inviteToRoom/acceptInvite/generatePassword`, and cleanup via the API.

Playwright uses `CHROME_PATH` if set (defaults to `/usr/bin/google-chrome`) and launches Chrome headless with
`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`. `webServer` starts the dev relay and Vite on a
dedicated test port (`5183`, override with `E2E_PORT`, started fresh with `--strictPort`), so it never collides with a
local `npm run dev` server on `5173` or silently reuses another app on the same port.

### File system details

- `localStorage` keys: `nw.v1.fs.tree` (`{ v: 1, nodes: FsNode[] }`) and `nw.v1.fs.blob.<fileId>` (base64 content).
- Budget: `FS_LIMIT_BYTES = 2 MiB` of raw file bytes, up to 300 nodes, names ≤ 80 characters without slashes. Adding a
  file larger than the remaining budget or when the browser quota is exhausted is rejected with a toast and nothing is
  persisted. Every tree/blob mutation is written first and rolled back on failure.
- New files/folders are shared by default; guests only see nodes whose full ancestor chain is shared. Renaming, moving
  or re-sharing updates guests immediately over the data channel; hiding or deleting cancels matching transfers.
- Files are stored unencrypted (base64) in `localStorage` on the host browser. Treat them as readable by anything
  running on the same origin.

## Project structure

```
src/
  App.vue                    shell: top bar, hash routing (#/, #/p2p, #/stores, #/products, #/messenger, #/cart,
                             #/api), modals, footer; Nostr Hall branding
  components/
    HomeView.vue             main page: cards/links to every tab, live stats, recent products, live P2P rooms, stores
    ReportModal.vue          report store/product modal: 4 categories, optional note, threshold/stale rules explanation
    ProductsView.vue         cross-store product catalog: search, category chips, recent/distance sort, reference
                             location + geolocation, product cards with distance/OSM location, View store / More
                             details, product details modal with gallery and Add to cart
    OsmMap.vue               Leaflet + OpenStreetMap map: static markers, editable click/drag picker, fit/pan helpers
    OffersView.vue           renamed P2P tab: hero + live P2P room feed with filters/search/countdowns
    StoresView.vue           store directory, store detail, OSM location map, unlock, product cards with category,
                             BTC payment info, seller orders, public seller room publish/join
    StoreEditorModal.vue     publish/edit store: OSM map picker / Nominatim search / geolocation / lat-lng fields,
                             BTC payment method, fiat prices, products with categories, compressed images, store
                             password encryption
    CartView.vue             locked + paid products, payment details, mark paid, cancel/remove, message seller
    MessengerView.vue        contacts, conversations, NIP-04 DM threads, live-location map cards + share/stop button
                             (both peers), audio/video call buttons, invite modal (generated strong password),
                             invitation cards with join action
    CallView.vue             dedicated call screen: incoming/outgoing/connecting/connected/ended phases, media tiles,
                             mic/camera toggles, accept/decline/cancel/hangup and call timer
    EscrowPanel.vue          self-escrow checkout/workflow panel (Cart + seller store orders): request, contract
                             proposal/sign, fund verification, deliver, release/refund, dispute/cancel, tx proof
    CreateRoomModal.vue      mode, capabilities, pool size, private password
    JoinModal.vue            password unlock, name, initial media selection
    HostRoomView.vue         host workspace: stats, tiles, controls, guest list, chat
    GuestSessionView.vue     guest workspace: connection progress, tiles, controls, chat
    ApiDocsView.vue          API & protocol reference + live console + relay activity (rooms, stores, messenger)
    SettingsModal.vue        identity (npub/nsec/import), relays, hashtag, ICE servers
    MediaTile.vue            video/audio tile bound to a MediaStream
    ChatPanel.vue            room chat UI + live-location share/stop button and updating OSM map cards
    FileExplorer.vue         folder explorer: host CRUD/share controls + guest browse/download
    FileManagerModal.vue     host file-manager dialog (FileExplorer + localStorage usage)
    CodeBlock.vue, BaseModal.vue, Toasts.vue
  lib/
    protocol.ts              room kinds, templates, parsers, filters, validation (incl. optional offer storeId)
    storeProtocol.ts         store/image/order kinds 30070/30071/30072 payloads (category, createdAt, location),
                             templates, parsers, validation
    storeService.ts          store + order feed, image cache/fetch, drafts, private unlock, catalog(), cart
                             enrichment
    catalog.ts               category normalization/suggestions, cross-store catalog build/search/sort/counts
    geo.ts                   WGS84 normalization, haversine distance/formatting, coordinates, saved user location
    fx.ts                    EUR/USD/GBP/CHF → BTC rates (live + fallback), formatting, payment URIs
    images.ts                client-side image compression for store product photos
    escrowBitcoin.ts         2-of-2 P2WSH multisig derivation, deterministic escrow keys/wallets, PSBT build/inspect/
                             co-sign/finalize, Esplora UTXO + broadcast client
    escrowProtocol.ts        kinds 30073/1074 escrow contract/action payloads, DM escrow-request codec, state reducer
    escrowService.ts         relay subscription/indexing, request/accept/sign/funding/delivery/release/refund/cancel/
                             dispute workflows, chain verification/broadcast, automatic order-paid sync
    messengerProtocol.ts     kind-3 contacts, kind-4 DM templates, strong passwords, RoomInvite + CallSignal +
                             LiveLocationShare codecs
    messengerService.ts      DM/contact subscriptions, NIP-04 encrypt/decrypt, unread/read state, invites + call signals
                             + escrow-request DMs + live-location cards
    hostRoom.ts / guestSession.ts  WebRTC rooms/sessions incl. chat + chat-location real-time map updates
    liveLocation.ts          geolocation watchPosition manager, throttled live-location DM updates, stop handling
    reportProtocol.ts        NIP-56 kind-1984 report templates/parsers, categories, hide rules, staleness helpers
    reportService.ts         report feed subscription/aggregation, report submission, per-store/product hidden rules
    crypto.ts                PBKDF2 + AES-256-GCM envelope helpers
    nostr.ts                 identity (localStorage nsec), relays, publish/delete/subscribe/fetch, NIP-04, logs
    feed.ts                  live offer feed (replaceable semantics, NIP-09, NIP-40)
    hostRoom.ts              offer pool, renewal, answers, peer connections, relay, chat + chat-location forwarding
    guestSession.ts          join flow, answer lifecycle, ephemeral signals, tracks, chat + chat-location
    webrtc.ts                ICE gathering, media acquisition, ICE server parsing
    files.ts                 file names/sizes, binary chunk framing, shared-tree normalization
    localFs.ts               localStorage-backed virtual file system (folders, files, sharing, quota rollback)
    app.ts                   shared controller (feed, active room/session, invites/public rooms, call mode state +
                             incoming call watcher, call signals, timeouts, starts store/messenger/escrow services)
    api.ts                   window.NostrHall / window.NostrWebRTC facade (RoomHandle / SessionHandle / stores /
                             messenger / location / calls / escrow / fx)
    timings.ts, types.ts, ui.ts, emitter.ts
scripts/dev-relay.mjs        local relay + HTTP inspection endpoints
android/                     native Android Gradle project (bundles dist/ into assets/www)
  app/src/main/java/com/nostrhall/app/MainActivity.java  WebView shell + permission/file/download/link bridges
  app/src/main/java/com/nostrhall/app/CallListenerService.java foreground call listener + hidden WebView
  app/src/main/java/com/nostrhall/app/CallAlerts.java  shared ringtone/vibration/full-screen notification alerts
  app/src/main/java/com/nostrhall/app/BootReceiver.java restart listener after reboot
  app/src/main/java/com/nostrhall/app/WebAssets.java  secure local asset hosting helper
  app/src/main/res/...       adaptive icon, dark theme, labels
release/NostrHall-android.apk signed release APK staged as the GitHub Release asset uploaded by the Release workflow
tests/unit, tests/e2e        Vitest + Playwright suites
```

## Notes & limitations

- One active hosted room **or** guest session per tab (enforced by the UI and the API).
- The host must stay online: it is the room's signaling server and, in `duplex`/`relay` modes, the media relay.
- Default ICE configuration only uses public STUN servers. Add a TURN server in Settings (or via
  `config.set({ iceServers })`) for restrictive NATs; ICE gathering is non-trickle (SDP is published after gathering or
  a 3 s timeout).
- Public relay support for custom kinds (`30069`, `1069`), ephemeral events (`20069`) and NIP-09/NIP-40 varies; use
  relays that accept them (the dev relay supports exactly the required subset). NIP-09 relays only honor deletion
  requests signed by the event author, which is why guests delete their own answers.
- Private rooms are **invite-only and never shown in WebRTC rooms**: the P2P tab, `offers.list()` and
  `offers.rooms()` return public rooms only. Relays still see private offers as encrypted kind-30069 events (pubkeys,
  hashtag, offer ids, timestamps, correlation), so hiding is client/API-level; anyone who knows the room key and
  password (from a Messenger invitation or shared out of band) can join. Clients keep private offers internally only
  to resolve those invitations. Password strength matters because anyone who obtains an encrypted offer can attempt
  offline guesses. Use TLS relays (`wss://`, `turns:`) for transport privacy.
- Abruptly closing a tab without clicking Leave/Close cannot publish kind-5 deletions; offers and answers expire via
  NIP-40 (150 s / 120 s) and are hidden locally as soon as the expiration passes.
- Chat is text only (max 4,000 characters per message). Files are limited by the host's `localStorage` budget (2 MiB
  total, base64-encoded on disk); guests cannot upload files into the host's file system in this version, and the host
  must keep the room open while guests download.
- **Marketplace privacy & trust:** public stores expose the catalog, prices, product images and BTC payment
  destination to anyone reading the hashtag; private stores encrypt the payload/images with the store password but
  still reveal author, store id, update timing and event sizes. Orders (`kind 30072`) are buyer-authored plaintext
  reservations: anyone can name any store/product, direct settlement has no arbitration/settlement (self escrow adds a
  real 2-of-2 multisig but still has no arbitrator), and payment is in BTC. Two buyers locking the same product
  concurrently can both publish orders; the UI disables further locks while any order exists but there is no server
  arbiter. Treat the browser profile (localStorage drafts,
  cart metadata, contacts, read state, nsec) as the trust boundary.
- **Messenger & live-location privacy:** NIP-04 encrypts DM content between the two keys but leaves sender/recipient
  pubkeys, hashtag, timestamps and ciphertext lengths visible to relays, and provides no forward secrecy. Room
  invitation passwords and titles are protected only by that DM encryption; do not reuse the generated password
  elsewhere. Live-location updates in Messenger are NIP-04 encrypted DMs, so relays see the update frequency/timing/size
  and retain encrypted history; anyone with either secret key can decrypt past positions. In P2P room chat they travel
  over the WebRTC data channel (no relay metadata) and disappear with the connection; the host forwards guest updates in
  duplex/relay modes. Only share your location with
  people you trust and stop the share when done. Map cards load OpenStreetMap tiles from `tile.openstreetmap.org`
  (and place search contacts `nominatim.openstreetmap.org`), revealing the viewed area/search query and your IP to
  those services. The browser geolocation permission is required; the saved reference location for catalog distance
  sorting (`nw.v1.geo.user`) stays in localStorage and is never published.
- **Community moderation & reports:** NIP-56 kind-1984 reports are public, immutable plaintext events (reporter
  pubkey, target store/product, category, note, timestamp). Hiding is deterministic client-side rules (own report
  immediate, `reportThreshold` unique reporters default 2, stale store + `seller_inactive` single report after
  `staleDays` default 30). Reports cannot remove other authors' events from relays — only the author can publish an
  accepted NIP-09 deletion — so hidden stores/products remain on relays and in other clients. Permissionless Nostr
  identities allow Sybil reports in theory; use trusted relays or local moderation for stronger guarantees and do not
  put private information in report notes.
- **Store locations & catalog privacy:** public store payloads include categories, product timestamps and optional
  GPS coordinates in plaintext on relays (private stores encrypt them with the store password). Store coordinates are
  seller-chosen and self-reported; distance sorting is approximate (haversine from your chosen reference point), and
  products from stores without a location sort after located ones. OpenStreetMap tiles/Nominatim see requests made by
  the store editor/detail map. Treat locations as public unless the store is encrypted.
- **Call mode:** the caller's tab hosts the private single-slot room, so both sides must stay online for the call to
  connect (the callee's incoming call screen appears automatically only while their app is open and the invite is
  fresh within `callRingTimeoutMs`; offline users see the encrypted call-invite card in Messenger when they return).
  Call invites/responses and `call-signal` control messages are NIP-04 DMs, so metadata remains visible to relays like
  other DMs/private offers. If a recipient is busy (active call/room/session), the client replies `busy` without opening
  the incoming call screen. Call rooms are hidden from WebRTC rooms/API just like other private rooms.
- **Self escrow (2-of-2 P2WSH multisig):** self-custodial means no platform custody, but it also means **no third-party
  arbitrator, no timelock/CSV unilateral refund path, no Lightning hold invoices and no recovery** — release and refund
  both require the buyer's and seller's signatures, so an unresponsive party or lost nsec/keys can leave funds locked.
  Escrow Bitcoin keys and the default P2WPKH payout/refund wallet are deterministically derived from the Nostr secret
  key + order id; anyone with the nsec can derive them, and users may instead supply custom external payout/refund
  addresses. The default fee is a fixed 1,000 sats and outputs must stay above dust. Contract/action events (kinds 30073
  and 1074) are public plaintext on relays (Bitcoin keys, addresses, amounts, product names); only the escrow request is
  NIP-04 encrypted. The configured Esplora API sees queried addresses/UTXOs and broadcasts, and raw BTC transactions are
  irreversible — verify contract terms, network, amount, fee and payout/refund addresses before funding and use testnet
  for experiments (`?btcNetwork=testnet&btcApi=…`). Direct lock → pay → mark-paid settlement remains available, but only
  self escrow provides on-chain 2-of-2 protection.
- **Public seller rooms:** the host must keep the hosting tab open. Store-linked public room offers carry the
  store name, title, mode/caps and `storeId` in plaintext by design (even when the catalog itself is encrypted).
  Private room invitations require the seller's host tab to remain online while the buyer joins; if the host closes
  first, invites fail with a clear error (the invites do not create persistent rooms).
- The UI supports Chromium/Firefox/Safari builds with WebRTC, WebCrypto and `RTCDataChannel`; the automated tests run
  against headless Google Chrome.

## License

MIT
