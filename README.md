# Nostr WebRTC

Serverless WebRTC rooms over Nostr relays — built with **Vue 3 + Vite + TypeScript** and
[`nostr-tools`](https://github.com/nbd-wtf/nostr-tools). No signaling server, no accounts, no media server: the client
that creates an offer **becomes the room's server**, publishes single-use WebRTC offers to Nostr and keeps them alive.

**Live demo:** <https://hdlopesrocha.github.io/nostr-webrtc/> (built to the `gh-pages` branch).

The app includes a complete **API & Protocol** page (`#/api`) that documents every event kind, tag, encryption
envelope, flow and the `window.NostrWebRTC` JavaScript API, plus a live console that evaluates real API calls.

| Open offers feed | Guest workspace with shared files |
| --- | --- |
| ![Offers feed](docs/screenshot-offers.png) | ![Guest workspace](docs/screenshot-guest-room.png) |
| **Host workspace** | **File manager (localStorage folder explorer)** |
| ![Host workspace](docs/screenshot-room.png) | ![File manager](docs/screenshot-files.png) |
| **API & Protocol page** | **Create room** |
| ![Protocol docs](docs/screenshot-protocol.png) | ![Create room](docs/screenshot-create.png) |

## Features

- **Create WebRTC offers** for **data / video / audio** with freely combinable capabilities: video, audio and
  **data (chat + file sharing)** can each be toggled independently (data-only, audio-only, audio + video + data, …, at
  least one capability is required).
- **Public or private rooms** — private rooms encrypt offers, answers and renegotiation signals with
  **AES-256-GCM** using a key derived from the room password via **PBKDF2-SHA-256** (210,000 iterations).
  Private offers leak no title, mode, capabilities, host name or guest name.
- **Nostr-native signaling** — every post is tagged with the app hashtag (default `#nostr-webrtc`, configurable) and a
  protocol marker, so all traffic is filtered through standard Nostr `#t` filters.
- **Live "Open rooms" feed** — one card per room, grouping all of its open single-use offer slots (with slot count,
  media/privacy/mode badges, expiry countdown, search and filters). Joining a card picks an open slot and automatically
  retries another slot if someone else takes it first.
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
    card, two guests can answer the same slot at the same moment: the host claims one answer atomically, rejects the
    other with an ephemeral `answer-rejected` signal, and that guest deletes its rejected answer, waits for the
    replacement offer and retries another open slot automatically.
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

Every event carries `["t", "<hashtag>"]` and a marker tag (`webrtc-offer`, `webrtc-answer`, `webrtc-signal`).
Public offers also add `webrtc-public`, `mode-<mode>`, `subject <title>`; private ones only add `webrtc-private`.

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
[`src/lib/protocol.ts`](src/lib/protocol.ts)).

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

## JavaScript API (`window.NostrWebRTC`)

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

// Guest — offers.rooms() groups the single-use slots into one entry per room
const room = NostrWebRTC.offers.rooms().find((r) => !r.isMine)
const session = await NostrWebRTC.joinRoom(room.key, {
  name: 'Bob', tracks: { mic: true, cam: true, screen: false },
})
// offers.list() still exposes every slot; join(offerId, options) joins one specific slot.
session.on('files', (nodes) => console.log('shared tree:', nodes))
session.sendChat('hello')
const file = session.snapshot().sharedNodes.find((n) => n.kind === 'file')
if (file) session.requestFile(file.id)       // host streams it -> browser download
// session.cancelDownload()
```

Also available: `identity.getPublicKey() / getNpub() / exportNsec() / importKey(key)`,
`config.get() / set(patch)`, `offers.list() / rooms() / subscribe(cb) / refresh()`, `joinRoom(roomKey, options)`,
`join(offerId, options)`, `room.current()`, `session.current()`, `logs.list()` and app events via `on(event, cb)`. Room handles expose `addFiles / createFolder / renameNode /
moveNode / deleteNode / setNodeShared / setAllShared`; session handles expose `requestFile(fileId) /
cancelDownload()`. `identity`, `relays` and `hashtag` are locked while a room or session is active. See the
**API & Protocol** page for the complete reference and examples.

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Vite dev server on `http://127.0.0.1:5173` |
| `npm run build` | Type-check (`vue-tsc`) and build to `dist/` |
| `npm run preview` | Preview the production build |
| `npm run relay` | Start the in-memory dev relay on `ws://127.0.0.1:7777` (`PORT` to override) |
| `npm test` | Vitest unit tests (crypto, protocol, feed) |
| `npm run test:e2e` | Playwright end-to-end tests (starts relay + Vite automatically) |
| `npm run typecheck` | `vue-tsc --noEmit` |

### Dev relay

`scripts/dev-relay.mjs` implements the relay subset the protocol needs: NIP-01 EVENT/REQ/CLOSE/EOSE/OK, replaceable
(0, 3, 10000–19999) and addressable (30000–39999) events, ephemeral forwarding (20000–29999), author-checked NIP-09
deletions, NIP-40 expiration pruning, and `#<tag>` filters. Dev-only HTTP endpoints on the same port:

- `GET /stats` — stored event counts, connections, subscriptions
- `GET /events?kind=30069&t=nostr-webrtc&author=<hex>` — inspect stored events (handy for debugging encryption)
- `POST /reset` — clear everything

### Timing overrides (testing/demos)

Query parameters override protocol timings, e.g.
`http://127.0.0.1:5173/?renewMs=3000&offerTtl=12&answerTtl=10&answerWaitMs=8000&iceMs=800&renegMs=6000&fileChunkMs=20`.
Defaults: `renewMs=45000`, `offerTtl=150` (seconds), `answerTtl=120` (seconds), `answerWaitMs≈75s`, `iceMs=3000`,
`renegMs=10000`, `fileChunkMs=0` (delay between file chunks, useful to demo progress/cancel), `collisionMs=400`
(host grace period before starting ICE/DTLS on a consumed slot so a rejected guest can close its competing attempt).

## Testing

- **Unit tests** (`tests/unit`, Vitest): encryption envelope round-trip/tampering, protocol builders/parsers for all
  four kinds (public + private), tag/filter helpers, the live feed logic (replaceable semantics, author-checked
  deletions, expirations, hashtag re-subscription), binary file-frame encoding/decoding, shared-tree normalization,
  and the localStorage file system (folders, uploads, unique names, moves/cycles, recursive delete, hierarchical
  sharing, quota rejection/rollback, reload persistence).
- **E2E tests** (`tests/e2e`, Playwright + `/usr/bin/google-chrome` with fake media devices):
  - `smoke.spec.ts` — public duplex room: feed listing, join, two-way media, chat, cleanup, room close.
  - `rooms.spec.ts` — multi-guest redistribution with track toggles and chat forwarding; private room encryption and
    wrong-password rejection; broadcast receive-only room; relay-mode redistribution + host sharing later; audio-only
    and data-only rooms; media-only capability gating; one-card-per-room grouping plus two guests racing for the same
    single slot (loser receives `answer-rejected` and retries the replacement slot).
  - `renewal.spec.ts` — periodic offer renewal (same `d`, new event id/timestamps, still one stored event),
    replenishment after consumption, NIP-40 expiry pruning.
  - `api.spec.ts` — API & Protocol docs page, TOC scrolling, live console, full `window.NostrWebRTC` flow, identity
    persistence/import, config locking, hashtag isolation.
  - `ui.spec.ts` — landing/navigation, create form validation, settings (identity reveal/import, relay validation, ICE
    parsing, hashtag normalization), host + guest screen sharing.
  - `files.spec.ts` — host file manager (folders, uploads, rename, move, share/hide, delete, localStorage persistence
    across reloads), guests browsing the shared tree without receiving bytes, on-demand binary-exact downloads with
    concurrent guests, private data-only room file sharing + chat, mid-transfer cancel, and the file-system API.

Playwright uses `CHROME_PATH` if set (defaults to `/usr/bin/google-chrome`) and launches Chrome headless with
`--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`. `webServer` starts the dev relay and Vite on a
dedicated test port (`5174`, override with `E2E_PORT`) unless they are already running, so it never collides with a
local `npm run dev` server on `5173`.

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
  App.vue                    shell: top bar, hash routing (#/ and #/api), modals, footer
  components/
    OffersView.vue           hero + live offer feed with filters/search/countdowns
    CreateRoomModal.vue      mode, capabilities, pool size, private password
    JoinModal.vue            password unlock, name, initial media selection
    HostRoomView.vue         host workspace: stats, tiles, controls, guest list, chat
    GuestSessionView.vue     guest workspace: connection progress, tiles, controls, chat
    ApiDocsView.vue          API & protocol reference + live console + relay activity
    SettingsModal.vue        identity (npub/nsec/import), relays, hashtag, ICE servers
    MediaTile.vue            video/audio tile bound to a MediaStream
    ChatPanel.vue            chat UI
    FileExplorer.vue         folder explorer: host CRUD/share controls + guest browse/download
    FileManagerModal.vue     host file-manager dialog (FileExplorer + localStorage usage)
    CodeBlock.vue, BaseModal.vue, Toasts.vue
  lib/
    protocol.ts              kinds, templates, parsers, filters, validation
    crypto.ts                PBKDF2 + AES-256-GCM envelope helpers
    nostr.ts                 identity (localStorage nsec), relays, publish/delete/subscribe, logs
    feed.ts                  live offer feed (replaceable semantics, NIP-09, NIP-40)
    hostRoom.ts              offer pool, renewal, answers, peer connections, relay, chat
    guestSession.ts          join flow, answer lifecycle, ephemeral signals, tracks, chat
    webrtc.ts                ICE gathering, media acquisition, ICE server parsing
    files.ts                 file names/sizes, binary chunk framing, shared-tree normalization
    localFs.ts               localStorage-backed virtual file system (folders, files, sharing, quota rollback)
    app.ts                   shared controller (feed + active room/session)
    api.ts                   window.NostrWebRTC facade (RoomHandle / SessionHandle)
    timings.ts, types.ts, ui.ts, emitter.ts
scripts/dev-relay.mjs        local relay + HTTP inspection endpoints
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
- Private rooms protect **content** (SDP, titles, names) but not metadata: relays still see pubkeys, hashtag, offer ids,
  timestamps and correlation. Password strength matters because anyone can attempt offline guesses against a stored
  encrypted offer. Use TLS relays (`wss://`, `turns:`) for transport privacy.
- Abruptly closing a tab without clicking Leave/Close cannot publish kind-5 deletions; offers and answers expire via
  NIP-40 (150 s / 120 s) and are hidden locally as soon as the expiration passes.
- Chat is text only (max 4,000 characters per message). Files are limited by the host's `localStorage` budget (2 MiB
  total, base64-encoded on disk); guests cannot upload files into the host's file system in this version, and the host
  must keep the room open while guests download.
- The UI supports Chromium/Firefox/Safari builds with WebRTC, WebCrypto and `RTCDataChannel`; the automated tests run
  against headless Google Chrome.

## License

MIT
