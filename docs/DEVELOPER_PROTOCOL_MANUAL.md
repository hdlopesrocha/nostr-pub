# Nostr Pub Developer Protocol Manual

**Protocol:** `nostr-webrtc/1` · **App version:** `1.1.5` · **Manual revision:** 2026-12-24

This manual is the independent implementation reference for developers building clients,
relays, bots, test harnesses or tooling for Nostr Pub's post-linked audio/video
conversations. It documents what is **actually implemented** in this repository, and
clearly separates optional client features and proposed/future extensions.

> **Status legend**
>
> - ✅ **Implemented** — shipped in `src/` and covered by the app/tests.
> - 🟡 **Optional client capability** — useful for richer clients, but **not required** for
>   third-party protocol participation (recording/MP4 export and camera/screen sharing are
>   optional capabilities beyond the minimum listening/speaking protocol).
> - 🟣 **Proposed / not implemented** — future ideas. Do not rely on these in conformance tests.

Related documentation: [`AUDIO_NETWORK.md`](./AUDIO_NETWORK.md) (audio subsystem deep dive),
[`REDESIGN.md`](./REDESIGN.md) (UI architecture), [`MARKETPLACE.md`](./MARKETPLACE.md)
(stores, escrow, post donations), the in-app Developer Documentation page at `#/developers`,
the API & Protocol reference at `#/api`, and the Buy me a beer developer donation page at
`#/donate` (same LNURL-pay Lightning + Bitcoin Silent Payments flow as
`https://hdlopesrocha.github.io/`).

---

## 1. Architecture overview ✅

Nostr Pub is a serverless client application. Nostr relays carry **coordination and
discovery metadata only**; live audio never travels through Nostr.

```
┌──────────────────────────── Browser / Android WebView ────────────────────────────┐
│                                                                                   │
│  Post / feed (kind 1)                                                             │
│        │                                                                          │
│        ▼                                                                          │
│  AudioRoomMetadata (kind 30079)  ← signed by post creator / host                  │
│        │                                                                          │
│        ├── Permissions & moderation (kind 1075) ← signed control events          │
│        ├── Presence + tree metrics (kind 20070) ← ephemeral                      │
│        └── Encrypted signaling (kind 20069)    ← NIP-04 DM to #p recipient       │
│                                                                                   │
│  AudioRoomSession                                                                 │
│    ├── Web Audio capture (16 kHz mono Int16 PCM, ~20 ms frames)                   │
│    ├── AES-256-GCM audio packets over unreliable WebRTC data channels             │
│    ├── Camera/screen capture → encrypted JPEG chunks (v2 packets, same tree)      │
│    ├── Deterministic relay-tree planner (audioTopology.ts)                        │
│    ├── Per-speaker jitter playback + decrypted live video stage                   │
│    ├── VoiceActivityDetector (local transmission gate)                           │
│    ├── SpeakerActivityTracker (active-speaker display, RMS + hysteresis)          │
│    ├── ParticipantView (roles, mic, camera/screen, connection, active speaker)    │
│    └── ConversationRecorder (optional local mix + video snapshots → real MP4)     │
└───────────────────────────────────────────────────────────────────────────────────┘
```

### Implemented modules

| Module | Responsibility |
| --- | --- |
| `src/lib/audioProtocol.ts` | Event payload normalization/validation, room metadata, control reducer, speaking-password PBKDF2/secp256k1 proofs, recording policy/state |
| `src/lib/audioTopology.ts` | Deterministic rooted relay tree planner, child capacity, failover root selection, plan validation |
| `src/lib/audioPackets.ts` | 60-byte packet header, AES-256-GCM PCM frames, TTL forwarding, replay/duplicate window |
| `src/lib/videoFrames.ts` | Version-2 68-byte media header, chunked AES-256-GCM JPEG frames (camera/screen), TTL forwarding, dedupe |
| `src/lib/videoMedia.ts` | Camera (`getUserMedia`) and screen (`getDisplayMedia`) capture, JPEG frame encoding, error descriptions |
| `src/lib/audioMedia.ts` | AudioWorklet/ScriptProcessor capture, 16 kHz resampler, Web Audio playback jitter buffer |
| `src/lib/vad.ts` | Energy + adaptive noise floor VAD for local transmission decisions |
| `src/lib/audioActivity.ts` | RMS/dBFS active-speaker tracker with smoothing, attack and release for UI/recording |
| `src/lib/audioRoomSession.ts` | Joined session: presence, WebRTC peers, signaling, permissions, PTT/VAD, audio+video routing, recording announcements, PCM tap, video snapshots/previews |
| `src/lib/audioService.ts` | Metadata feed, room create/update/end, single active session lifecycle |
| `src/lib/donate.ts` | Developer donation page constants + LNURL-pay invoice helper (same wallet/address as hdlopesrocha.github.io) |
| `src/lib/recording.ts` | Optional client recorder: PCM mixer, canvas composition, MediaRecorder MP4 export, local IndexedDB history |
| `src/components/AudioConversationPanel.vue` | Post-attached UI: join, permissions, moderation, PTT/VAD, recording controls/result/history |
| `src/components/ParticipantView.vue` | Dedicated live participant view with active-speaker, mic, camera/screen and connection states |
| `src/components/ConversationVideoStage.vue` | Live local/remote encrypted camera and screen-share tile stage |
| `src/components/DonationView.vue` | Buy me a beer page (`#/donate`) with Lightning LNURL-pay invoice/QR + Bitcoin Silent Payments QR |
| `src/components/DevelopersView.vue` | Website Developer Documentation page (`#/developers`) |
| `src/lib/datingProtocol.ts`, `datingCrypto.ts`, `datingZk.ts`, `datingMedia.ts`, `datingGovernance.ts`, `datingService.ts` | Decentralized Dating protocol, encrypted profiles/photos, ZK 18+ proof + issuer credentials, sealed reports/evidence, governance/moderation reducer |
| `src/components/DatingView.vue`, `DatingProfileEditor.vue`, `DatingModerationPanel.vue`, `DatingReportModal.vue` | Dating UI: discovery, likes/matches, E2E chat, profile/photos, settings/appeals, protected moderator dashboard |
| `docs/DATING.md` | Dating architecture, protocol, encryption/key management, ZK/issuer trust model, moderation governance, metadata/privacy limitations |
| `docs/DEVELOPER_PROTOCOL_MANUAL.md` | This manual |

---

## 2. Protocol versioning and capability discovery ✅

- Protocol identifier: `nostr-webrtc/1` (`PROTOCOL_ID`).
- `PROTOCOL_VERSION = 1` (`src/lib/protocol.ts`).
- Every audio payload has `"v": 1` and a `type` discriminator.
- Room metadata has `authVersion` (starts at `1`). Changing the speaking policy or
  speaking password increments `authVersion`; old speaker grants and control events are
  invalidated immediately.
- Backwards compatibility rules currently in use:
  - Unknown **extra fields** in JSON payloads are ignored by parsers.
  - Legacy kind-30079 rooms without `recordingPolicy` are parsed with the default
    `recordingPolicy: "host-and-moderators"`.
  - Legacy presence without `micEnabled`/`transmitting`/`cameraEnabled`/`screenSharing`
    is accepted; those states are conservatively advertised as `false` on receiving
    clients until the peer reports them.
  - Control actions added later (`recording-start`, `recording-stop`) are ignored by
    older clients that reject unknown action strings — they do not affect speaking
    permissions or audio delivery.
  - Camera/screen frames use binary packet version `2` on the existing `npub-audio`
    data channel. Older v1 clients ignore unknown binary versions (audio remains intact),
    so version-2 frames only traverse updated clients as relay hops.
- Capability negotiation is implicit feature detection (`MediaRecorder.isTypeSupported`)
  🟡 for recording; there is no required negotiation event in v1.
- 🟣 **Proposed, not implemented:** a machine-readable `capabilities` array in kind 30079,
  protocol v2 negotiation, capability downgrades for older clients. Do not send or rely
  on these in v1.

---

## 3. Nostr event model and kinds ✅

Every event is signed with the participant's Nostr identity and filtered by the app
hashtag (`["t", "<hashtag>"]`, default `nostr-pub`). Implemented kinds used by the
audio subsystem:

| Kind | Event | Relay behavior | Author | Tags / payload |
| --- | --- | --- | --- | --- |
| `30079` | Audio room metadata | Addressable (`d = conversationId`) | Post creator / host | `t hashtag`, `t nostr-audio-room`, `e postEventId`, `p postAuthorPubkey`, `p hostPubkey`, `status live\|ended`, `d conversationId`, optional `expiration`, `client`; content = `AudioRoomMetadata` JSON |
| `1075` | Audio control | Regular, stored | Listener / creator / moderator / recorder | `t hashtag`, `t nostr-audio-control`, `conv conversationId`, `p target/actor`, `client`; content = `AudioControlPayload` JSON |
| `20070` | Audio presence | Ephemeral (forwarded only) | Any participant | `t hashtag`, `t nostr-audio-presence`, `conv conversationId`, `p pubkey`, `client`; content = `AudioPresencePayload` JSON |
| `20069` | Signal | Ephemeral (forwarded only) | WebRTC peer / key holder | Existing signal kind, marker `t nostr-audio-signal`, `t hashtag`, `conv conversationId`, `p recipient`, `client`; content = NIP-04 encrypted `AudioSignalPayload` JSON |

Important properties:

- Relay storage of kind 1075 is expected (permission history/replay protection). Kind
  30079 replaces older metadata for the same `d`. Kinds 20069/20070 are ephemeral and
  must not be stored by relays.
- All live audio is carried inside WebRTC data channels, **never** as Nostr event content.
- Events are validated for event id/signature and authored pubkey agreement with the
  payload (`verifySignedEvent`, parser cross-checks).
- Signal events older than 180 s are ignored; signal dedupe prevents replayed events.

---

## 4. Identity ✅

- Identity is a standard Nostr secp256k1 key pair; public key is 32-byte lowercase hex
  and rendered as Bech32 `npub1…`.
- The local identity is loaded from `localStorage` / generated on first launch and is
  exposed via `window.NostrPub.identity` (`getPublicKey`, `getNpub`, `exportNsec`,
  `importKey`). Guard sensitive exports.
- Audio bus messages and NIP-04 encrypted signals use the existing Nostr DM encryption
  layer (`nostr.encryptDm` / `decryptDm`); recipient is the `#p` tag.
- Participant roles are derived from pubkeys (creator = `hostPubkey`, moderator = listed
  in room metadata/control state, speaker = active grant, listener = everything else).
- 🟣 **Proposed, not implemented:** per-device subkeys, key rotation inside an active
  conversation, delegated signing. In v1 one pubkey identifies the participant.

---

## 5. Rooms ✅

### 5.1 Room metadata (`kind 30079`)

`AudioRoomMetadata` fields implemented in `normalizeAudioRoomMetadata`:

```json
{
  "v": 1,
  "type": "audio-room",
  "conversationId": "conv_lx9k2_1a2b3c4d5e6f7a8b",
  "postEventId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "postAuthorPubkey": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "hostPubkey": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "hostName": "Pub Host",
  "title": "Friday pub talk",
  "policy": "moderator",
  "authVersion": 1,
  "moderators": ["cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"],
  "recordingPolicy": "host-and-moderators",
  "live": true,
  "createdAt": 1766400000000,
  "updatedAt": 1766400000000,
  "expiresAt": null
}
```

- `conversationId` matches `^[A-Za-z0-9_-]{3,80}$` and the event `d` tag.
- `postEventId`, `postAuthorPubkey`, `hostPubkey`, moderator pubkeys are lowercase 64-hex.
- `policy`: one of `open`, `password`, `moderator`, `password+moderator`.
- `password` (when policy requires it) is a **verifier config only**:
  `{ v: 1, salt (base64 16–64 bytes), iterations (10,000–2,000,000), publicKey }`.
  It never contains the plaintext password.
- `recordingPolicy`: `host-and-moderators` (default), `host-only`, or `disabled`. This is
  a coordination policy only; clients enforce it when starting an announced recording.
- `donationAddress` / `donationNetwork` are optional post-linked Bitcoin donation fields
  (validated with the same address rules as the marketplace).
- `live: false` (and/or `status ended` tag) ends the conversation; non-host clients
  leave locally on update.
- The post creator is the only author allowed to publish/update the room event. The UI
  enforces post authorship via `audioService.createRoom`; `parseAudioRoomEvent` rejects
  events whose signer does not match `hostPubkey`.

### 5.2 Lifecycle

1. A post author creates a room for their post (`30079`).
2. Listeners join (presence published; no microphone access yet).
3. Host creates a random 32-byte conversation media key and shares it only through
   NIP-04 encrypted `key-offer` signals; new peers request it with `key-request`.
4. Speaking is granted/revoked via kind 1075 control events.
5. Host ends the room (`live: false`); participants leave and sessions clean up.

🟣 **Proposed, not implemented:** scheduled/calendar rooms, cross-post broadcast rooms,
room titles/descriptions localized metadata, room-level passwords separate from speaking
passwords, server-side room directories.

---

## 6. Presence (`kind 20070`) ✅

`AudioPresencePayload`:

```json
{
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
  "transmitting": false,
  "cameraEnabled": false,
  "screenSharing": true
}
```

- `online: false` is a leave announcement; receivers delete presence and tear down peers.
- Ordering: newer `seq` wins; equal `seq` uses event `created_at`. Stale entries expire
  after `TIMINGS.audioPresenceTtlMs`.
- `maxChildren` clamps to 0..12, `load` 0..32, `health` 0..1, `depth` 0..32; parsers
  clamp untrusted values instead of trusting them.
- `parentId` (optional/null) and `depth` advertise the sender's view of topology.
- `micEnabled` / `transmitting` and `cameraEnabled` / `screenSharing` are optional v1
  extensions used by the participant/video UI for remote state. They are **not** proof of
  active speech; active speaker detection uses actual audio energy (section 11), and
  camera/screen flags only influence tile visibility while actual encrypted frames arrive
  (section 9.4).
- Presence heartbeat interval is `TIMINGS.audioHeartbeatMs` (default 7000 ms; tests
  shorten it) and presence TTL is `TIMINGS.audioPresenceTtlMs` (default 21000 ms).
- Ephemeral presence is not replayed by relays: on receiving a new participant, clients
  re-announce their own presence so the newcomer learns about everyone.
- 🟣 **Proposed, not implemented:** signed presence receipts, rich presence (mute reasons),
  bandwidth telemetry beyond coarse health/load. Live audio/camera/screen content never
  appears in presence.

---

## 7. Signaling (`kind 20069`, marker `nostr-audio-signal`) ✅

`AudioSignalPayload` is serialized as JSON, encrypted with NIP-04 to `recipientPubkey`,
published as kind `20069` with `#p recipient`, `#t hashtag`, `t nostr-audio-signal`,
`conv conversationId`:

```json
{
  "v": 1,
  "type": "audio-signal",
  "conversationId": "conv_lx9k2_1a2b3c4d5e6f7a8b",
  "kind": "offer",
  "senderPubkey": "dddd…",
  "recipientPubkey": "bbbb…",
  "sdp": { "type": "offer", "sdp": "v=0\r\n…" },
  "at": 1766400000000,
  "nonce": "sig_ab12cd34"
}
```

Implemented signal kinds:

| `kind` | Payload | Meaning |
| --- | --- | --- |
| `offer` | `sdp: { type: 'offer', sdp }` | WebRTC data-channel offer from lower-pubkey neighbor to higher-pubkey neighbor |
| `answer` | `sdp: { type: 'answer', sdp }` | WebRTC answer to an incoming offer |
| `key-request` | no `sdp`/`mediaKey` | Ask a media-key holder to send the conversation media key |
| `key-offer` | `mediaKey`: 64 lowercase hex chars | Encrypted delivery of the 32-byte AES-GCM conversation media key |

Validation performed on receive:
- Event signature/id valid; marker and `#p` recipient match the local pubkey.
- NIP-04 decryption succeeds and payload `senderPubkey` matches the event author.
- `conversationId` matches the active room; `recipientPubkey` matches local pubkey.
- `Math.abs(now - payload.at) <= 180_000` and event age <= 180 s.
- Signal event id deduped; participant is not removed and is online/known.
- SDP must start with `v=0` and be ≤ 120,000 chars; nonce matches id regex; media key must
  be 64 hex characters.
- Only the room host can rotate an already-held media key (`key-offer` from another peer
  with a different key is ignored); a peer without a key accepts the first valid offer.

Reliability: signaling is best-effort through relays. Missing answers are retried by the
maintenance timer (`audioConnectTimeoutMs`), and key requests are throttled per target.

🟣 **Proposed, not implemented:** trickle ICE over Nostr (ICE candidates are gathered before
sending SDP), TURN credential vending, multi-device signaling fan-out.

---

## 8. Topology and routing ✅

### 8.1 Deterministic relay tree

`planAudioTopology(nodes, { hostPubkey, maxDepth, defaultMaxChildren })` computes the same
rooted tree on every client from presence metrics:

- Nodes are deduplicated and sorted by pubkey.
- Root is the host if online; otherwise the online node with the best
  `health - load * 0.03`, tie-broken by lowest pubkey.
- Each node's effective child capacity:
  `floor(maxChildren * (0.35 + 0.65 * health)) - floor(load / 2)`, clamped to
  `0..maxChildren`. The root floor is at least 1 so the tree can form.
- Unassigned nodes are attached in descending health / ascending load / pubkey order to
  the lowest-score candidate parent with free capacity and `depth + 1 <= maxDepth`:
  `depth*1.7 + utilization*4 + children*0.35 + (1-health)*5 + load*0.55 + (isRoot ? 0.15 : 0)`.
- `validateAudioTopologyPlan` checks single root, no cycles, parent/child symmetry,
  depth limit and no orphan children. Unit tests enforce these invariants.

### 8.2 Connections and failover

- Only tree neighbors maintain WebRTC `RTCPeerConnection`s (not a full mesh).
- For a neighbor pair, the lexicographically **lower** pubkey initiates the offer;
  collisions are ignored deterministically. Colliding/retried offers are guarded by
  connection state and maintenance timers.
- Data channels:
  - `npub-audio`: unordered, `maxRetransmits: 0` for 60-byte-header encrypted PCM packets.
  - `npub-control`: reliable ordered JSON for ping/pong RTT measurement.
- On presence leave/expiry, connection failure/disconnect timeout, or topology change:
  stale peers are closed, the plan is recomputed, and new encrypted offers are created
  automatically without rejoining.
- The local session exposes `topology` in snapshots: `rootId`, `selfId`, `parentId`,
  `childrenIds`, `neighborIds`, `depth`, `connections`, `assignmentCount`,
  `unassignedCount`, `forwardingStreams`, `healthy`.

### 8.3 Forwarding rules

On receiving an audio packet the session:

1. Parses the 60-byte header; rejects malformed/unknown version or TTL < 1.
2. Drops packets whose `streamId` is the local pubkey (echo/loop protection).
3. Verifies the stream origin currently has permission to transmit (not a listener,
   not removed) and is a known/online participant.
4. Runs `AudioPacketDeduper.accept(streamId, seq)` (per-stream bounded replay/duplicate
   window).
5. Forwards the ciphertext with decremented TTL to all connected peers except the sender
   and stream origin. Relays need no media key.
6. If the local client has the media key, decrypts and plays the PCM frame (and taps it
   for the optional recorder).

### 8.4 Limitations

- Bandwidth grows with relay subtree size: one active speaker at 16 kHz mono Int16 PCM is
  32 kB/s (~256 kbps) plus data-channel/WebRTC overhead, forwarded to each child branch.
  Mobile battery, NAT traversal (STUN/TURN in Settings) and browser connection limits
  remain real constraints.
- There is no central SFU/mixer in the live path. Clients play each remote stream
  separately with a small jitter buffer; excess backlog is dropped to keep latency low.
- 🟣 **Proposed, not implemented:** multi-parent mesh repair, FEC/Opus compression,
  congestion-aware bitrate negotiation, server/SFU fallback, TURN-as-relay audio routing.

---

## 9. Audio transport ✅

### 9.1 Capture and playback (`audioMedia.ts`)

- Capture starts only after an explicit user action (enable microphone or PTT) and only
  when the local identity has speaking permission.
- Browser Web Audio capture uses an `AudioWorkletNode` when available, with a
  `ScriptProcessorNode` fallback for older WebViews.
- Audio is downmixed to mono and resampled to **16,000 Hz**, 16-bit signed PCM, frames of
  **320 samples (~20 ms)**. `rmsDb` is reported with each frame.
- Playback (`AudioPlaybackPipeline`) schedules decrypted PCM frames per speaker in a
  small jitter buffer (starts around 45 ms ahead; drops excess backlog > ~600 ms) via Web
  Audio buffer sources.
- Microphone permission errors are mapped to actionable messages
  (`NotAllowedError`, `NotFoundError`, `NotReadableError`, `OverconstrainedError`,
  device ended).

### 9.2 Packet format (`audioPackets.ts`)

Header = **60 bytes**, then AES-GCM ciphertext + 16-byte tag of little-endian `Int16` PCM:

| Offset | Size | Field |
| --- | --- | --- |
| 0..1 | 2 | Magic `NP` (`0x4e 0x50`) |
| 2 | 1 | Version (`1`) |
| 3 | 1 | TTL (mutable by relays; start ≤ 8) |
| 4..35 | 32 | `streamId` = speaker pubkey bytes |
| 36..39 | 4 | `seq` uint32 BE |
| 40..43 | 4 | timestamp (uint32 BE, ms low bits) |
| 44..47 | 4 | reserved (0) |
| 48..59 | 12 | AES-GCM IV |
| 60.. | var | ciphertext + auth tag |

- AAD covers immutable header bytes 0..2, 4..59 (including IV) and **excludes TTL** so
  relays can decrement TTL without the key.
- Encryption: AES-256-GCM (128-bit tag), random 32-byte conversation key generated by the
  host, distributed only in encrypted `key-offer` signals.
- Packets are sent over `npub-audio` to all connected neighbors; TTL default
  `TIMINGS.audioPacketTtl` (8).

### 9.3 Transmission gating

`AudioRoomSession` checks `canTransmitAudio(controlState, metadata, me)`:
- before enabling the microphone,
- in the VAD/PTT decision on every frame,
- before sending every packet (after async encryption, re-check `shouldTransmitNow()`),
- on incoming stream authorization.

Revocation/removal immediately stops capture/transmission locally and causes other
clients to drop the revoked stream id on receipt.

### 9.4 Camera and screen sharing (`videoFrames.ts`, `videoMedia.ts`) ✅ (optional capability)

Post conversations also support live **camera** and **screen/window sharing** for
authorized speakers (creator, moderators and granted speakers). Listeners can watch but
need speaking permission before sharing. Audio and video share the same conversation
media key and P2P relay tree.

- **Capture:** `VideoCapturePipeline` uses `getUserMedia({ video, audio: false })` for
  camera (480×270 canvas, ~3 fps) and `getDisplayMedia({ video, audio: false })` for
  screen (640×360 canvas, ~2 fps, letterboxed). Both draw to a canvas and encode JPEG
  (`quality` ~0.56 camera / 0.58 screen), awaiting each frame send before scheduling the
  next tick (no unbounded backlog). Track `ended` (device revoked/OS stop sharing) or
  permission errors set `cameraError`/`screenError` and update state immediately.
- **Frame packet version 2 (68-byte header):**

  | Offset | Size | Field |
  | --- | --- | --- |
  | 0..1 | 2 | Magic `NP` |
  | 2 | 1 | Version (`2`) |
  | 3 | 1 | TTL (mutable by relays; start ≤ 8) |
  | 4..35 | 32 | `streamId` = speaker pubkey |
  | 36..39 | 4 | frame `seq` uint32 BE (sender media counter) |
  | 40..43 | 4 | timestamp (uint32 BE, ms low bits) |
  | 44 | 1 | kind: `1` camera, `2` screen |
  | 45..47 | 3 | reserved (0) |
  | 48..59 | 12 | AES-GCM IV |
  | 60..61 | 2 | chunk index uint16 BE |
  | 62..63 | 2 | chunk count uint16 BE (1..64) |
  | 64..67 | 4 | reserved (0) |
  | 68.. | var | AES-GCM ciphertext + tag of JPEG chunk (≤ 6000 plaintext bytes) |

  AAD excludes only mutable TTL (includes kind, frame seq/timestamp, chunk index/count).
  Each chunk is independently encrypted; a missing chunk drops just that frame.
- **Send/forward:** sender splits JPEG bytes into ≤ 6 KB chunks, encrypts each with a
  fresh IV and sends packets to connected neighbors over `npub-audio` (skipping peers
  whose `bufferedAmount` exceeds ~768 KB). Receiver validates header/size, drops own
  stream echo, requires the origin to be an authorized online speaker, dedupes by
  `streamId:kind:seq:chunkIndex`, decrements TTL and forwards ciphertext to other
  neighbors (excluding sender/origin), then decrypts/reassembles when the media key is
  held. Incomplete frames expire after 5 s; reassembly map is bounded.
- **UI:** `ConversationVideoStage.vue` shows screen tiles full width and camera tiles
  with local live preview `<video>` (muted/mirrored camera) or remote decrypted
  `blob:` JPEG frames once decoded, with placeholders while waiting. `ParticipantView`
  adds Camera/Screen badges and `data-camera`/`data-screen` attributes.
  `AudioConversationPanel` provides Enable camera / Share screen controls (disabled
  without speaking permission), errors and state.
- **Privacy/permissions:** revocation/removal/leave immediately stops capture and clears
  tiles; camera/screen flags in presence are optional v1 fields. Frames never travel on
  Nostr.
- **Recording composition:** each participant's latest decoded camera/screen snapshot is
  drawn as that participant's card background/content in the MP4 composition (avatar
  initials remain the fallback).
- **Limits:** this is frame-based JPEG over data channels, not a WebRTC video track/SFU;
  bandwidth grows per relay subtree, resolutions/frame rates are intentionally modest,
  screens are letterboxed. Older v1 clients ignore version-2 packets and therefore do not
  relay video through their nodes. Android WebView camera works through the existing
  native permission bridge; screen sharing requires WebView `getDisplayMedia` support and
  shows a clear honest error when unavailable.
- 🟣 **Proposed, not implemented:** WebRTC video tracks/SFU, Opus/VP9/AV1 live video,
  adaptive bitrate, native Android MediaProjection bridge for WebViews lacking
  `getDisplayMedia`, multi-screen layouts.

---

## 10. Audio mixing ✅

### 10.1 Live playback

- Each remote speaker has an independent jitter-buffered Web Audio playout. There is no
  central mixer; the browser's audio output mixes the per-speaker nodes.
- Local microphone input is **not** routed to local speakers (no feedback loop); capture
  sink gain is 0 and only encrypted packets + the optional recorder tap receive frames.

### 10.2 Optional recording mix 🟡

`ConversationRecorder` builds a separate Web Audio graph for recording only:

```
local captured PCM frames ─┐
                           ├─ per-stream GainNode (0.62) ─┐
remote decrypted PCM frames┘                             ├─ mixInput (0.85)
                                                         ▼
                                     DynamicsCompressor (threshold -18, ratio 6)
                                                         ▼
                                     safety limiter (threshold -3, ratio 20)
                                                         ▼
                                     MediaStreamAudioDestinationNode ─► MediaRecorder
```

- Both local capture frames and decrypted remote PCM frames are pushed into
  `pushFrame(streamId, pcm)`; frames are fed from the existing encrypted pipeline tap,
  not by opening a second microphone stream.
- **No duplication:** the session ignores own-stream echoes; remote packets are deduped
  by `AudioPacketDeduper` before decryption/tap; each remote stream has one playout per
  client. Recording taps each frame once.
- **No feedback:** the recording graph's only destination is the recorder media stream
  plus a zero-gain keep-alive connection to `AudioContext.destination`; it never routes
  recorded audio back to peers or speakers.
- **No clipping:** per-stream gain 0.62, mix gain 0.85, compressor and final limiter; the
  graph is disconnected and the AudioContext closed on stop/abort/failure.
- 🟣 **Proposed, not implemented:** stereo mixing, per-speaker panning, ducking,
  noise suppression on remote streams, server-side mixing.

---

## 11. Voice Activity Detection and active-speaker detection ✅

Two separate mechanisms are implemented and should not be conflated:

### 11.1 Local transmission VAD (`vad.ts`)

`VoiceActivityDetector` processes local `Float32` capture frames:
- RMS dBFS (`pcmFloatToDb`), adaptive noise floor initialized from the first frame,
  threshold `max(minSpeechDb (-48 dBFS), noiseFloorDb + noiseMarginDb (12 dB))`.
- Attack (`60 ms` default) before `speaking` becomes true; hangover (`320 ms` default)
  before it stops; noise floor adapts only while speech is not active.
- Used only for the local **transmission decision** in optional automatic VAD mode.
  Push-to-talk mode does not require VAD to transmit (but active-speaker display still
  requires real audio energy).

### 11.2 Active-speaker display (`audioActivity.ts`) ✅

`SpeakerActivityTracker` determines who is an **active speaker** in the participant
view and recording composition:
- Input: RMS dBFS computed from actual PCM frames (`rmsDbFromPcm16` for local/remote
  frames; local capture `rmsDb` also accepted).
- Exponential smoothing across frames (`smoothing` default 0.35).
- Dual thresholds with hysteresis: activation `-42 dBFS`, release `-50 dBFS`.
- Attack `80 ms` of sustained loud audio before speaking (counted against wall-clock arrival
  and supplied frame audio duration — 20 ms per 320-sample/16 kHz frame — so bursty async
  decryption or main-thread scheduling still accumulates the full attack window); release
  `450 ms` after the last voiced frame; `-70 dBFS` absolute floor prevents digital silence triggering.
- **Simultaneous speakers:** each pubkey has an independent entry, so multiple people
  can be flagged speaking at the same time. `activeSpeakers()` returns all sorted
  active pubkeys.
- **Mic activation is not speech:** turning on a microphone sets `micEnabled`, not
  `speaking`; a silent mic produces no voiced frame and remains non-speaking. Remotely,
  `speaking` is only derived from decrypted PCM energy (missing media key ⇒ ciphertext
  cannot be measured, so no speaking flag).
- Local speaking also requires the sender to actually be transmitting
  (`transmitting || shouldTransmitNow()`).
- `noteInactive(pubkey)` clears activity immediately on mute/revoke/stop capture; normal
  PTT release uses the release decay.
- The tracker snapshot includes `speaking`, `levelDb`, `smoothedDb`, `lastVoiceAt`.

### 11.3 Participant view states ✅

`ParticipantView.vue` shows for each participant:
- avatar/initials, display name, `you` tag,
- distinct role badge/icon: **Creator**, **Moderator**, **Speaker**, **Listener**,
- mic state (`data-mic`: `off`, `on`, `transmitting`) + text (`Mic off · listening`,
  `Mic on · idle`, `Mic on · transmitting`, `Active speaker`),
- connection state (`data-connection`: `local` = this device, `direct` = connected
  WebRTC neighbor, `online` = reachable through the relay tree),
- active-speaker ring, equalizer bars, level meter (`levelDb` mapped from -60..0 dBFS),
- moderation actions (Revoke for active speakers; remove for non-self/non-creator) when
  the viewer is a moderator,
- summary counts (`connected`, `active speakers`, `direct links`, active speaker names),
- pagination (default 12 cards per page) for large rooms and a responsive CSS grid.

Existing DOM hooks preserved: `.audio-participants`, `.audio-participant[data-pubkey]`,
`[data-role]`, `[data-speaking]`; added `[data-mic]`, `[data-connection]`.

---

## 12. Permissions, moderation and recording policy ✅

### 12.1 Speaking policies

| Policy | Auto-grant | Password proof required | Moderator approval |
| --- | --- | --- | --- |
| `open` | Yes (by online creator/moderator) | No | No |
| `password` | Yes, after proof verification | Yes | No |
| `moderator` | No | No | Yes |
| `password+moderator` | No | Yes | Yes |

Request lifecycle:
`none → pending → approved | rejected | cancelled | revoked`.

Implemented control actions (`kind 1075`):
- `speak-request` (listener; `requestId`, optional `proof`; target = author),
- `speak-cancel` (requester cancels pending request),
- `speak-grant` (creator/moderator; `requestId`, `grantId`, `targetPubkey`),
- `speak-reject` (creator/moderator; `requestId`, `targetPubkey`, optional reason),
- `speak-revoke` (creator/moderator; `targetPubkey`, optional reason),
- `moderator-add` / `moderator-remove` (creator only),
- `participant-remove` (creator/moderator; revokes grants and blocks requests),
- `recording-start` (creator/moderator per `recordingPolicy`; `recordingId`),
- `recording-stop` (`recordingId`; recorder or moderator).

### 12.2 Speaking password cryptography

1. Creator picks a password (8–128 chars), generates a fresh 16-byte random salt.
2. PBKDF2-HMAC-SHA-256 (default 210,000 iterations; allowed 10,000–2,000,000) derives
   32 bytes; a domain-separated SHA-256 + secp256k1 scalar reduction yields a private
   key; only compressed public key + salt + iterations are published in room metadata.
3. Listener derives the same key locally, verifies it matches `publicKey`, then signs:
   `nostr-pub/audio-speak-proof/v1|<conversationId>|<requestId>|<requesterPubkey>|<issuedAt>`
   with the derived key. The signature (`proof`, 128 hex chars) is attached to
   `speak-request`.
4. Moderators verify the signature against the published public key; proofs are bound
   to conversation/request/requester/timestamp and cannot be reused. Changing password
   rotates salt/publicKey and increments `authVersion`.
5. Password/private key never leaves the browser and is never logged/published.
   Metadata is public, so weak passwords can be dictionary-tested offline — use strong
   passwords and/or moderator approval.

### 12.3 Reducer authorization rules (`applyAudioControlEvent`)

- Rejects replayed event ids and wrong `conversationId` / stale `authVersion`.
- Only host/moderators may grant/reject/revoke/remove/modify moderators/start recording.
- Recording stop is additionally allowed for the active recorder (self-stop).
- Only listeners (non-host/non-moderator) may request to speak; duplicate pending requests
  or already-granted speakers are rejected.
- Grants require matching pending request, valid proof when password policy applies,
  unique grant id, and target not removed.
- Removing a participant revokes their grants/pending requests and blocks new requests.
- Changing policy/password creates a fresh control state while preserving seen event ids;
  old grants cannot be restored by replay.

### 12.4 Recording policy

- `host-and-moderators` (default): host and moderators may start an announced recording.
- `host-only`: only host/creator.
- `disabled`: nobody can start a recording; UI hides/disables the control.
- `canRecordAudioRoom(meta, state, pubkey)` is the shared predicate used by session/API.
- Only one active announced recording per conversation; a new start is rejected while
  active and accepted after an explicit stop (with monotonic timestamp check).

---

## 13. Security and privacy ✅

- **End-to-end audio confidentiality:** 16 kHz PCM frames are AES-256-GCM encrypted with
  a random conversation key. Relays forward ciphertext using only the routing header.
  WebRTC data channels add DTLS per hop; the AES layer ensures intermediate relay peers
  cannot listen even though they forward packets.
- **Key distribution:** media key is generated by the host/client and sent only inside
  NIP-04 encrypted kind-20069 signals to conversation participants. Host-only rotation
  prevents a random participant replacing the key for others.
- **Authorization is cryptographic/stateful:** speaking grants/revocations/moderation are
  signed events; every client folds them with the same reducer. Streams whose origin is
  unauthorized or revoked are dropped even if a malicious client sends packets.
- **Password privacy:** PBKDF2 verifier only; no plaintext/reusable password in events,
  localStorage logs or relay messages.
- **Metadata is public:** room metadata, control events and presence are public Nostr
  events (filtered by hashtag); participant names, roles, speaking requests and recording
  announcements are visible on relays. Live audio content is not.
- **Consent/visibility:** while a client records, a visible indicator is shown and a
  signed `recording-start` control event is announced. Every client displays
  `state.recording` and notifies participants. Recording is local-only; nothing is
  uploaded by the app.
- **Limitations/gaps (real, not hidden):**
  - A modified client can record locally without publishing an announcement; protocol
    announcements support honest clients and social consent, not DRM.
  - Authorized listeners possess the key by design and can decrypt audio.
  - TURN servers see connection metadata (not decrypted audio content, subject to traffic
    analysis/endpoint compromise).
  - Relays can drop/withhold events (availability/censorship), and a network partition
    can split the tree until reconnection.
  - No message-level deniability, post-quantum crypto, or replay-proof beyond the
    implemented dedupe/authVersion rules.
- 🟣 **Proposed, not implemented:** key rotation on removal, per-recipient encrypted media
  keys, verifiable recording consent signatures, encrypted local recording export,
  audit logs/CMS, certificate pinning on Android.

---

## 14. Conversation recording 🟡 (optional client capability)

Recording is implemented in `src/lib/recording.ts` and wired into
`AudioConversationPanel.vue`. It is **optional**: third-party clients can fully
participate in speaking/listening/moderation without implementing it. Room
`recordingPolicy` and kind-1075 recording announcements are part of the v1 coordination
protocol for clients that do implement recording.

### 14.1 Lifecycle state machine

`ConversationRecorder.state.status`:

```
idle ──start──► requesting_permissions ──setup ok──► recording
  ▲                      │                              │
  │                      └──setup fail──► failed ◄──────┘ (encoder/error/export failure)
  │                                          │
  └──resetForRetry──────────────────────────┘
recording ──stop──► stopping ──MediaRecorder.onstop──► processing ──► completed
completed ──start (archives previous result to history)──► requesting_permissions
```

Exposed `RecorderUiState`: `status`, `recordingId`, `startedAt`, `durationMs`, `error`,
`warning`, `mimeType`, `result`, `history`. `active` is true for
`requesting_permissions | recording | stopping | processing`.

### 14.2 Start/stop behavior

`start({ recordingId? })`:
1. Reject if already active; archive any previous result to history and load local
   history (IndexedDB) once.
2. Detect a supported MP4 MIME type (`pickSupportedMp4MimeType`). If none, fail with a
   clear error — **never** fall back to renaming WebM as MP4.
3. Create a dedicated `AudioContext`, mix graph (section 10.2), 1280×720 canvas and
   `MediaRecorder` with `videoBitsPerSecond: 1_500_000`, `audioBitsPerSecond: 96_000`,
   `start(500)` timeslice for chunks.
4. Return the recording id. Caller then publishes `recording-start` via
   `session.startRecordingAnnouncement(recordingId)`; if announcement fails, the caller
   aborts the local recorder and reports an honest error.
5. While `recording`, a 15 fps timer draws the branded composition; a 250 ms timer
   updates elapsed time; `pushFrame(streamId, pcm)` feeds local + decrypted remote PCM.

`stop({ warning? })`:
1. Only valid from `recording` (if `stopping`/`processing`, returns the pending promise;
   if `completed`, returns current result).
2. Stop timers, call `MediaRecorder.stop()`, wait for `onstop` → finalize.
3. `finalizeRecording`: concatenate chunks into a `Blob` with the negotiated MIME type;
   verify the ISO-BMFF `ftyp` header (`isMp4FtypBlob`); otherwise fail honestly.
4. Build `RecordingResult` (id, name `Nostr Pub - <title> - <timestamp>.mp4`, createdAt,
   durationMs, sizeBytes, mimeType, blob, object URL, roomTitle, conversationId,
   participants, appVersion), clean up pipeline, set `status='completed'`.
5. Persist blob + metadata to IndexedDB (best effort; `persistedLocally` reflects success;
   keep up to 12 most recent recordings).
6. Caller publishes `recording-stop` (best effort; if relay fails, result stays saved and
   `warning` is shown).

`recorder.onerror` / setup failure / validation failure: sets `error`, `status='failed'`,
cleans up tracks/context, resolves pending stop with `null`.

### 14.3 Consent, visibility and notifications

- Local UI shows a pulsing red indicator with elapsed time while requesting/recording/
  finalizing; the control button switches to **Stop recording**.
- `recording-start`/`recording-stop` control events include `recordingId` (and optional
  reason); `AudioRoomSession.state.recording` mirrors the active announced recording.
- Other clients show the active recording banner (`<actor> is recording`), emit an
  in-app notification and toast; local UI also shows a warning toast.
- Moderators can stop another participant's announced recording
  (`stopRecordingByModerator`); the recorder's own client watcher detects the state
  change and stops its local encoder, saving the partial MP4.
- Leaving/ending the conversation stops an active recording first; component unmount
  disposes the recorder, revokes object URLs and aborts/cleans resources.

### 14.4 Result actions and local history

- `<video controls>` preview of the real MP4 blob URL.
- **Download MP4** uses `triggerBrowserDownload` (regular anchor download in browsers;
  Android WebView uses the existing `window.NostrHallAndroid` chunked native download
  bridge to save into device Downloads).
- **Share** uses `navigator.share({ files: [File] })` when supported; otherwise an honest
  warning tells the user to use Download.
- **Delete** revokes the object URL, removes it from result/history and deletes its
  IndexedDB record.
- **Local history** is stored in IndexedDB (`nostr-pub-recordings`, store `recordings`,
  keyPath `id`) as metadata + MP4 blob; reloads hydrate history with working previews,
  downloads, sharing and deletion. If IndexedDB is unavailable/quota exceeded, history
  remains in-memory for the session and the UI says so.
- Filename sanitization removes characters unsafe for filesystems; collisions are avoided
  by timestamp + unique recording id.

### 14.5 Explicit limitations

- Recording is **local** to one participating client; there is no cloud/server
  recording, no automatic upload to Nostr, no server-side mix, no hidden background
  recording.
- A client with the media key can decrypt all authorized speakers it can receive; if a
  packet never reaches the recorder (network gap), it is missing from the MP4.
- Recording does not capture local playback separately; it mixes one copy of each PCM
  stream (local mic + each remote stream once), avoiding playback echo/duplication.
- Local history storage quota/eviction is browser-managed; the app limits to 12 most
  recent recordings but browsers may evict under storage pressure.
- 🟣 **Proposed, not implemented:** cloud sync, multi-track stems, transcript/captions,
  upload-to-post MP4 attachment, cross-device history, encrypted history at rest,
  recording retention policies, WebCodecs fragment pipeline.

---

## 15. MP4 export and video composition ✅ (inside optional recorder)

### 15.1 Capability detection and codecs

`MP4_MIME_CANDIDATES` (first supported wins):

1. `video/mp4;codecs=avc1.42E01E,opus`
2. `video/mp4;codecs=avc1.42001E,opus`
3. `video/mp4;codecs=vp09.00.10.08,opus`
4. `video/mp4;codecs=av01.0.04M.08,opus`
5. `video/mp4`

The recorder uses native `MediaRecorder` with the explicit MIME string. If the browser
cannot encode an MP4 candidate, recording is rejected with an actionable error. WebM is
never relabeled as `.mp4`.

Verified in the test environment (Chrome 153 / headless, WebM not used): explicit
`video/mp4;codecs=avc1.42E01E,opus` produces a genuine MP4 container
(`mov,mp4,m4a,3gp,3g2,mj2`) with `h264` (`avc1`) video and `opus` audio. `ffprobe`
verification is part of the e2e acceptance test.

### 15.2 Video composition (`drawCompositionFrame`)

- Canvas: **1280×720**, captured at **15 fps** (`canvas.captureStream(15)`).
- Neutral dark minimalist gradient/lines; Nostr Pub brand mark and tagline; conversation
  title; pulsing `REC mm:ss` pill; host name/date footer.
- Participant cards: up to 9 selected cards sorted with active speakers first, then
  other participants; per-card avatar initials (deterministic pubkey hue) or the latest
  decoded camera/screen snapshot when available, name, role pill (`HOST`, `MODERATOR`,
  `SPEAKER`, `LISTENER` + `· YOU`), status (`Speaking`, `Microphone active`,
  `Mic on · not speaking`, `Mic off`) and subtle voice bars for active speakers.
  Overflow shows `+N more participant(s)`. Empty room shows a waiting state.
- Audio and video are produced in the same recorder session from the same WebAudio
  clock/MediaRecorder timestamp base. Both tracks are added to one `MediaStream`, so
  container timestamps stay synchronized with wall-clock recording time; ffprobe checks
  stream duration/fps/audio presence.

### 15.3 Container validation

- Before reporting completion, `isMp4FtypBlob` reads the first 12 bytes and requires an
  ISO-BMFF `ftyp` box at offset 4. Missing/empty chunks fail the export (`Recording
  produced no media data`, `Recorder output was not a valid MP4 container`).
- `RecordingResult.mimeType` reflects the negotiated MIME type; download filename ends
  in `.mp4`.
- Expected ffprobe properties for a normal recording: `format.format_name` contains
  `mp4`; at least one H.264/AV1/VP9 video stream and one Opus audio stream; video
  `width=1280`, `height=720`, `r_frame_rate` ≈ 15 fps (the 15 fps capture timer typically
  reports values like `179/12` ≈ 14.9 fps; conformance accepts 10–20 fps); duration > 0;
  audio stream present with samples; audio/video stream durations within ~0.03 s of each
  other in the reference Chrome recording and within normal codec/remux tolerance of
  wall-clock recording length (no multi-minute drift).

### 15.4 Failure modes surfaced honestly

- No MediaRecorder / no supported MP4 MIME → `audio-recording-unsupported` banner and
  disabled Record button.
- No Canvas 2D / `canvas.captureStream` / audio track → setup error shown in
  `audio-recording-error`.
- Empty/invalid output → explicit error; no fake success.
- Relay announcement failure → either abort at start or warn on stop while keeping the
  local MP4.
- Share unavailable/cancelled → warning or silent cancel; never pretends to share.

---

## 16. JavaScript API (`window.NostrPub`) ✅

Canonical global: `window.NostrPub` (aliases `window.NostrHall`, `window.NostrWebRTC`).
Full API reference is at `#/api`; audio-relevant surface:

```js
const nw = window.NostrPub

// Identity & config
nw.identity.getPublicKey()
nw.identity.getNpub()
nw.config.get()

// Audio rooms & live session (all return JSON-safe summaries/copies)
nw.audio.rooms()
nw.audio.liveRooms()
nw.audio.room(conversationId)
nw.audio.roomsForPost(postEventId, includeEnded = false)
await nw.audio.createRoom({
  postEventId,
  title: 'Friday pub talk',
  policy: 'moderator',          // open | password | moderator | password+moderator
  password: 'speak-secret',     // only when policy requires password
  recordingPolicy: 'host-and-moderators', // host-and-moderators | host-only | disabled
  hostName: 'Pub Host',
})
await nw.audio.updateRoom(conversationId, { policy, recordingPolicy, title, moderators })
await nw.audio.endRoom(conversationId)
await nw.audio.join(conversationId, { name: 'Listener' })
await nw.audio.leave()
nw.audio.current()

// Speaking permissions & moderation
await nw.audio.requestToSpeak(password?)
await nw.audio.cancelSpeakRequest()
await nw.audio.approveSpeak(requestId)
await nw.audio.rejectSpeak(requestId, reason?)
await nw.audio.revokeSpeaker(pubkey, reason?)
await nw.audio.removeParticipant(pubkey, reason?)
await nw.audio.addModerator(pubkey)
await nw.audio.removeModerator(pubkey)

// Microphone & mode controls
await nw.audio.enableMicrophone()
nw.audio.disableMicrophone()
await nw.audio.pushToTalkStart()
nw.audio.pushToTalkStop()
await nw.audio.enableVoiceDetection()
nw.audio.disableVoiceDetection()

// Camera & screen share (speakers only; listeners can watch)
await nw.audio.enableCamera()
nw.audio.disableCamera()
await nw.audio.enableScreenShare()
nw.audio.disableScreenShare()
nw.audio.refresh()
```

`nw.audio.current()` returns `AudioSessionSnapshot` including:
`status`, `conversationId`, `postEventId`, `policy`, `myRole`, `canSpeak`, `request`,
`participants` (with `pubkey`, `name`, `role`, `self`, `online`, `speaking`, `levelDb`,
`micEnabled`, `transmitting`, `cameraEnabled`, `screenSharing`, `connection`, topology
parent/children/depth, health, load), `listeners`, `speakers`, `pendingRequests`,
`micPermission`, `micEnabled`, `micError`, `audioMode`, `vadEnabled`,
`voiceActivityDetected`, `transmitting`, `pttHeld`, `cameraEnabled`, `cameraError`,
`screenSharing`, `screenError`, `mediaKeyReady`, `topology`, `recording` (active
announced recording or null), `canRecord`, `connections`, `error`.

Recording encoder controls are implemented by the optional `ConversationRecorder`
(`src/lib/recording.ts`) and the conversation panel UI; the API summary exposes the
announced recording state (`current().recording`) and policy (`current().canRecord`).
If you are building an external client, you may implement recording independently and
still participate by publishing/observing the documented kind-1075 announcements.

### Android bridge used by recording download

`window.NostrHallAndroid` (when embedded in the Android app) exposes
`beginDownload(name, mime)`, `appendDownloadChunk(base64)`, `finishDownload()`,
`abortDownload()`; `triggerBrowserDownload` automatically uses it for blob downloads
and falls back to an anchor download otherwise.

---

## 17. Event and payload reference ✅

### 17.1 `AudioRoomMetadata` (kind 30079 content)

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `v` | `1` | yes | payload version |
| `type` | `"audio-room"` | yes | discriminator |
| `conversationId` | string | yes | 3–80 chars `[A-Za-z0-9_-]`, equals `d` tag |
| `postEventId` | 64-hex | yes | linked kind-1 post event id |
| `postAuthorPubkey` | 64-hex | yes | post author |
| `hostPubkey` | 64-hex | yes | must equal event `pubkey` |
| `hostName` | string | yes | sanitized ≤ 60 chars |
| `title` | string | yes | sanitized ≤ 120 chars |
| `policy` | enum | yes | `open` / `password` / `moderator` / `password+moderator` |
| `password` | object | policy-dependent | verifier `{ v:1, salt, iterations, publicKey }`; required for password policies |
| `authVersion` | int ≥ 1 | yes | increments on policy/password change |
| `moderators` | 64-hex[] | yes | ≤ 32 unique, excluding host |
| `recordingPolicy` | enum | defaulted | `host-and-moderators` / `host-only` / `disabled` |
| `donationAddress` / `donationNetwork` | string / enum | optional | valid Bitcoin address (`mainnet`/`testnet`) |
| `live` | boolean | yes | false = ended |
| `createdAt` / `updatedAt` / `expiresAt` | ms epoch | yes | updatedAt ≥ createdAt; optional expiration |

### 17.2 `AudioControlPayload` (kind 1075 content)

Common fields: `v:1`, `type:"audio-control"`, `action`, `conversationId`, `actorPubkey`
(must equal event pubkey), `issuedAt` (ms epoch > 0), `authVersion` (must match current
room), optional `targetPubkey`, `requestId`, `grantId`, `recordingId`, `proof`, `reason`
(≤ 240 chars).

Action-specific requirements:
- `speak-request`: `requestId`; target defaults to actor and must equal actor; optional `proof`.
- `speak-cancel`: `requestId`.
- `speak-grant`: `requestId`, `grantId`, `targetPubkey`.
- `speak-reject`: `requestId`, `targetPubkey`.
- `speak-revoke`: `targetPubkey`.
- `moderator-add` / `moderator-remove` / `participant-remove`: `targetPubkey`.
- `recording-start`: `recordingId`.
- `recording-stop`: `recordingId`; optional `reason`.

Tags: `["t", hashtag]`, `["t", "nostr-audio-control"]`, `["conv", conversationId]`,
`["p", targetPubkey ?? actorPubkey]`, `["client", "nostr-webrtc-vue/1.0.0"]`.

### 17.3 `AudioPresencePayload` (kind 20070 content)

Common required fields: `v:1`, `type:"audio-presence"`, `conversationId`, `pubkey`
(equals event pubkey), `name`, `online`, `ts`, `seq`, `maxChildren`, `load`, `health`,
`parentId`, `depth`. Optional v1 extensions: `micEnabled`, `transmitting`,
`cameraEnabled`, `screenSharing`.

### 17.4 `AudioSignalPayload` (kind 20069 encrypted content)

`v:1`, `type:"audio-signal"`, `conversationId`, `kind` (`offer`/`answer`/`key-request`/
`key-offer`), `senderPubkey`, `recipientPubkey`, `at`, `nonce`; `sdp` for offer/answer;
`mediaKey` (64 hex) for key-offer. Event tags: `t hashtag`, `t nostr-audio-signal`,
`conv conversationId`, `p recipientPubkey`, `client`.

### 17.5 Session participant object (snapshot/UI)

```json
{
  "pubkey": "dddd…",
  "name": "Listener",
  "role": "speaker",
  "self": false,
  "online": true,
  "speaking": true,
  "levelDb": -24.7,
  "micEnabled": true,
  "transmitting": true,
  "cameraEnabled": true,
  "screenSharing": false,
  "connection": "direct",
  "parentId": "bbbb…",
  "childrenIds": [],
  "depth": 1,
  "health": 1,
  "load": 0
}
```

`connection`: `"local"` (self), `"direct"` (connected tree neighbor), `"online"` (known
through presence/relay tree without a direct data channel to you).

### 17.6 Recording control state (`state.recording`)

```json
{
  "recordingId": "rec_lx9k2_ab12cd34ef56ab78",
  "recorderPubkey": "bbbb…",
  "startedAt": 1766400000000,
  "stoppedAt": null,
  "stoppedBy": null,
  "reason": "",
  "updatedAt": 1766400000000
}
```

`stoppedAt` is set to the stop event `issuedAt` ms timestamp; `stoppedBy` is the actor
pubkey; `reason` sanitized text.

### 17.7 Video/screen frame packet (`npub-audio` binary version 2)

Header fields and layout are in section 9.4. Max chunk plaintext 6,000 bytes, max chunks
64, max packet bytes `68 + 6000 + 16`, default TTL 8; version 2 packets are distinct from
audio v1 PCM packets and routed by `isVideoPacket()`.

---

## 18. Implementation guide (third-party client) ✅

Minimum viable audio conversation client (speaking/listening/moderation; recording is
optional):

1. **Identity & relay layer:** standard Nostr keypair + relay subscription filtered by
   `["t", hashtag]`, plus `#conv conversationId` for control/presence and `#p localPubkey`
   for signals. Verify event signatures and author/pubkey consistency.
2. **Discover room:** parse kind 30079 (`d` = conversation id, marker
   `nostr-audio-room`), validate payload, check `live`, post link and host author.
3. **Join:** publish kind 20070 presence with `online:true`, unique `seq`, heartbeat
   below TTL. On receiving another presence, re-publish yours so both sides discover each
   other despite ephemeral relays. Do not request microphone access on join.
4. **Build topology:** run the deterministic planner on presence nodes; connect only to
   assigned neighbors. Lower pubkey offers; complete ICE before publishing encrypted
   `offer` via NIP-04 kind 20069; answer similarly. Open data channels `npub-audio`
   (unordered, unreliable) and `npub-control`.
5. **Media key:** host generates 32 random bytes; answer `key-request` with `key-offer`
   (NIP-04) to known participants; receiving clients accept key from host or any holder
   (host may overwrite). Never send the key outside encrypted signals.
6. **Permissions:** publish follow-up control events; reduce all signed events through
   the reducer with replay/authVersion checks. Derive roles: host = creator, moderator
   list, active grant = speaker, else listener. Only grant/request/record according to
   policy; enforce locally before capture/packet send.
7. **Presence extension:** advertise `micEnabled`/`transmitting` (and optionally
   `cameraEnabled`/`screenSharing` if video is implemented) when they change and in
   heartbeats for participant UI; never derive speaking from these flags alone.
8. **Capture & transmit:** explicit mic action only; capture/resample to 16 kHz mono
   Int16; optional VAD (local gate) or push-to-talk; pack AES-GCM packets with TTL and
   sequence; send over `npub-audio` when authorized. Stop immediately on revoke/remove,
   mute, release, blur/visibility loss, unmount. Optional video: explicit camera/screen
   action (speakers only), canvas JPEG chunks ≤6 KB, pack **version-2** encrypted packets
   with kind/seq/chunk fields, send on the same channel/tree; stop on track ended,
   revoke/remove, disable, leave/unmount.
9. **Receive & forward:** validate header/origin authorization, dedupe audio by
   `(streamId, seq)` and video by `(streamId, kind, seq, chunkIndex)`, decrement TTL and
   forward ciphertext to other connected neighbors (excluding sender/origin), decrypt if
   key available, jitter-buffer audio playback and reassemble/decode video JPEG frames.
   Compute active-speaker state from PCM RMS with smoothing/attack/release.
10. **Moderate:** creator/mod can add/remove moderators, grant/reject/cancel/revoke,
    remove participants; update policy/password increments `authVersion` and resets
    grants.
11. **Optional recording:** check `recordingPolicy` and implement a local mix of your
    mic + decrypted remote PCM; announce `recording-start`/`recording-stop`, show
    visible consent/indicator and remote notifications; export a real MP4 (section 15)
    or decline recording capability gracefully with a clear message.
12. **Leave/end:** publish presence `online:false`, close peers, stop timers/capture;
    host may publish updated metadata `live:false`.

Do **not**: transmit on Nostr, treat presence/mic-on as speaking, encode WebM and rename
to MP4, send unencrypted audio/video keys or frames, allow listeners to transmit/share
without permission, or grant without a valid request/proof/authVersion.

---

## 19. Examples

### 19.1 Browser API: host creates room and starts listening

```js
const nw = window.NostrPub
const room = await nw.audio.createRoom({
  postEventId,
  title: 'Friday pub talk',
  policy: 'moderator',
  recordingPolicy: 'host-and-moderators',
  hostName: 'Pub Host',
})
await nw.audio.join(room.conversationId, { name: 'Pub Host' })
// Microphone remains off; host can enable it without a request.
await nw.audio.enableMicrophone()
await nw.audio.pushToTalkStart()
// ... speak ...
nw.audio.pushToTalkStop()
```

### 19.2 Listener requests to speak with password

```js
const nw = window.NostrPub
await nw.audio.join(conversationId, { name: 'Guest' })
await nw.audio.requestToSpeak('speak-secret-42') // publishes signed proof
// Later after approval:
const me = nw.audio.current()
if (me.canSpeak) await nw.audio.enableVoiceDetection()
```

### 19.2b Camera and screen sharing (speakers)

```js
const nw = window.NostrPub
if (nw.audio.current()?.canSpeak) {
  await nw.audio.enableCamera()       // getUserMedia camera → encrypted JPEG frames
  await nw.audio.enableScreenShare()  // getDisplayMedia screen/window → encrypted frames
  console.log(nw.audio.current()?.cameraEnabled, nw.audio.current()?.screenSharing)
  // Stop anytime (also stops automatically on revoke/leave/track ended):
  nw.audio.disableCamera()
  nw.audio.disableScreenShare()
}
// Watch tiles: participants expose cameraEnabled/screenSharing; the app UI renders
// ConversationVideoStage with local previews and decrypted remote frames.
```

### 19.3 Moderator approval

```js
const session = nw.audio.current()
for (const request of session.pendingRequests) {
  // Inspect request.requesterPubkey / request.proof, then:
  await nw.audio.approveSpeak(request.requestId)
  // or nw.audio.rejectSpeak(request.requestId, 'Please try again later')
}
```

### 19.4 Recording control events (wire-level)

Start announcement (host/moderator, policy permitting):

```json
{
  "kind": 1075,
  "tags": [
    ["t", "nostr-pub"],
    ["t", "nostr-audio-control"],
    ["conv", "conv_lx9k2_1a2b3c4d5e6f7a8b"],
    ["p", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
    ["client", "nostr-webrtc-vue/1.0.0"]
  ],
  "content": "{\"v\":1,\"type\":\"audio-control\",\"action\":\"recording-start\",\"conversationId\":\"conv_lx9k2_1a2b3c4d5e6f7a8b\",\"actorPubkey\":\"bbbb…\",\"recordingId\":\"rec_lx9k2_ab12cd34ef56ab78\",\"issuedAt\":1766400000000,\"authVersion\":1}"
}
```

Stop announcement (recorder or moderator):

```json
{
  "action": "recording-stop",
  "recordingId": "rec_lx9k2_ab12cd34ef56ab78",
  "reason": "Finished",
  "issuedAt": 1766400060000,
  "authVersion": 1
}
```

### 19.5 Active-speaker tracker (unit-test style)

```ts
import { SpeakerActivityTracker, rmsDbFromPcm16 } from './src/lib/audioActivity'

const tracker = new SpeakerActivityTracker()
const pcm = new Int16Array(320).fill(6000)
tracker.noteFrame(alice, rmsDbFromPcm16(pcm), 1_000)
tracker.noteFrame(alice, rmsDbFromPcm16(pcm), 1_100)
console.log(tracker.isSpeaking(alice, 1_100)) // true after attack window
tracker.noteFrame(alice, -100, 1_200)
console.log(tracker.isSpeaking(alice, 1_700)) // false after release window
```

### 19.6 Minimal audio packet pack/open (Node/browser with WebCrypto)

```ts
import { generateAudioMediaKey, packAudioPacket, openAudioPacket } from './src/lib/audioPackets'

const key = await generateAudioMediaKey()
const pcm = new Int16Array(320)
const bytes = await packAudioPacket({ streamId: speakerPubkey, seq: 1, pcm, key: key.cryptoKey, ttl: 8 })
const opened = await openAudioPacket(bytes, key.cryptoKey)
console.log(opened?.streamId, opened?.pcm.length) // speakerPubkey, 320
```

### 19.6b Chunked video frame encryption helpers

```ts
import { generateAudioMediaKey } from './src/lib/audioPackets'
import { packVideoChunk, openVideoChunk, splitVideoFrame, concatVideoChunks } from './src/lib/videoFrames'

const key = await generateAudioMediaKey()
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]) // JPEG bytes
const chunks = splitVideoFrame(jpeg)
const packets = await Promise.all(
  chunks.map((chunk, chunkIndex) =>
    packVideoChunk({
      streamId: speakerPubkey,
      kind: 'camera',
      seq: 1,
      timestampMs: Date.now(),
      chunkIndex,
      chunkCount: chunks.length,
      chunk,
      ttl: 8,
      key: key.cryptoKey,
    }),
  ),
)
const opened = await Promise.all(packets.map((p) => openVideoChunk(p, key.cryptoKey)))
console.log(opened.every(Boolean), concatVideoChunks(opened.map((o) => o!.chunk)).length)
```

### 19.7 ffprobe validation example

```bash
ffprobe -v error -print_format json -show_format -show_streams recording.mp4
```

Expect `format.format_name` containing `mp4`, an `h264` (or AV1/VP9 fallback) video
stream at 1280×720/15 fps, and an `opus` audio stream with duration > 0.

---

## 20. Versioning, compatibility and evolution ✅

- **Payload version (`v`)**: currently `1` for room/control/presence/signal payloads.
  Parsers reject unsupported `v` for known payloads. Additive optional fields keep `v:1`.
  Binary media packets differentiate PCM audio (version 1) from encrypted video chunks
  (version 2); unknown binary versions are ignored by older clients.
- **`authVersion`**: authorization epoch for a room; increments whenever speaking
  policy or password verifier changes. Control events with stale `authVersion` are
  ignored. Recording policy updates do not rotate `authVersion` (they are policy hints
  and recording announcements are validated against current `recordingPolicy` by
  starting clients; existing control state remains valid).
- **Protocol ID**: `nostr-webrtc/1`; event kinds are fixed in `KINDS`.
- **Defaulting for legacy rooms**: missing `recordingPolicy` → `host-and-moderators`.
- **Unknown control actions**: older clients ignore them; new clients validate.
- **Signal marker**: marker `nostr-audio-signal` distinguishes audio signaling from
  room renegotiation on the existing kind 20069.
- **Change policy**: additive v1 changes are allowed when old clients can safely ignore
  them; breaking payload/action changes require a new protocol version/manual revision
  and explicit capability checks. Never reuse released asset/tag names (see
  `docs/RELEASE_PROTOCOL.md`).
- 🟣 **Proposed, not implemented:** semantic version negotiation, feature capability bits
  in metadata, cross-version compatibility matrix beyond described defaults.

---

## 21. Conformance and verification ✅

Automated checks in this repository:

1. **Unit tests** (`tests/unit/audio.test.ts` and additions):
   - room metadata validation (password verifier, policy, recording policy, donation
     fields, forged host rejection),
   - presence/signal validation, clamping and forged-author rejection,
   - control reducer lifecycle (request/proof/grant/reject/revoke/remove/moderator),
     replay/authVersion protection, recording policy/start/stop authorization,
   - PBKDF2/secp256k1 speaking proofs,
   - topology invariants (capacity, root fallback, validation),
   - packet encryption/forwarding/dedupe/TTL,
   - video v2 packet framing/encryption/forwarding/dedupe and invalid chunk rejection,
   - developer donation LNURL-pay helper/range/deep-link validation and same wallet
     address constants as the portfolio,
   - VAD behavior,
   - `SpeakerActivityTracker` RMS/attack/release/silence/simultaneous speakers,
   - `ConversationRecorder` helpers (`pickSupportedMp4MimeType`, `isMp4FtypBlob`,
     composition drawing if stubbed) and honest failure paths where testable.
2. **End-to-end Playwright tests** (`tests/e2e/redesign-social-audio.spec.ts` and new
   recording/developer specs):
   - listeners join with mic off; microphone stays off until explicit enable;
   - password-protected request-to-speak with proof; unauthorized self-approval blocked;
   - PTT transmits only while held and active-speaker detection/forwarding works over
     multi-hop tree; revoke stops transmitter; policy change rotates authVersion;
   - failover when relay parent disappears;
   - participant view shows roles/mic/connection states and active-speaker true only
     with actual audio energy (not merely mic enabled);
   - recording: record/stop lifecycle, repeated Record→Stop, visible indicator and
     remote notification, multi-participant audio in MP4, local history/preview/download/
     delete, failure when MP4 unsupported (or explicit error), real MP4 validated with
     `ffprobe` (container `mp4`, H.264 video, Opus audio, 1280×720, 15 fps, duration > 0,
     audio/video sync tolerances);
   - Developer Documentation route, search, TOC, code highlighting/copy, diagrams,
     Settings link, responsive layout;
   - camera/screen sharing: listener permission denial, local preview, encrypted remote
     camera frames, live screen-share frame updates, camera/screen stop, recording while
     video active, revocation stops video, participant/UI badges;
   - Buy me a beer page: topbar/home/footer buttons, free-developer story/project links,
     mocked LNURL invoice/QR/comment flow, Bitcoin Silent Payments QR, deep links,
     unreachable-wallet error and mobile layout.
3. **Release checks**: `npm run typecheck`, `npm test`, `npm run build`, Playwright e2e,
   `node scripts/release-check.mjs`, signed Android APK rebuild.

### Conformance checklist (third-party client)

- [ ] Parses/validates room metadata and rejects wrong author/wrong `d`/invalid verifier.
- [ ] Publishes claims only after explicit user action; no mic capture on join.
- [ ] Enforces role/policy before microphone enable and before every packet.
- [ ] Uses kind 20069 encrypted signaling only; validates sender/recipient/time/nonce.
- [ ] Never sends unencrypted media key or plaintext audio over Nostr.
- [ ] Relays forward ciphertext with TTL decrement and dedupe; never require media key.
- [ ] Stops transmitting on revoke/remove/mute/blur/visibility loss/unmount.
- [ ] Derives active speakers from audio energy, not mic-on/presence flags.
- [ ] If camera/screen sharing is implemented: speakers-only gating, encrypted chunked
      frames over the relay tree, TTL forwarding/dedupe, visible remote tiles, stop on
      revoke/remove/track ended, honest unsupported-browser errors.
- [ ] If recording is implemented: policy check, visible indicator/consent, start/stop
      announcements, real MP4 container, honest errors, local cleanup.
- [ ] Does not rename WebM/other containers as `.mp4`.

---

## 22. Troubleshooting

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Join works but “Enable microphone” disabled / “Speaking permission unavailable” | Listener has no speaking grant yet | Request to speak; enter password if policy requires; wait for moderator approval |
| `requestToSpeak` throws “Wrong speaking password” | Password doesn't match published PBKDF2 verifier | Re-enter password; moderator can reject/reset policy (rotates `authVersion`) |
| Moderator doesn't see a pending request | Relay rejected/delayed kind 1075, wrong `#conv`/hashtag, stale `authVersion`, duplicate pending request | Check relay connectivity/logs, refresh feed, verify hashtag and policy version; cancel/retry |
| Mic active locally but not transmitting | PTT not held, VAD opted off/quiet, or not authorized | Hold PTT or enable automatic voice detection; confirm `canSpeak` and `micEnabled` |
| `Waiting for the end-to-end audio key` | New peer hasn't received `key-offer` yet, no key holder online, signal rejected/expired | Wait for heartbeat/key retry; ensure host or another key holder is online; check relays/ICE |
| Connected presence but no audio / topology connections 0 | ICE/NAT failure, STUN/TURN missing, offer/answer timing, stale presence | Configure ICE/TURN in Settings, wait for maintenance retry/failover, check browser console/logs |
| Audio gaps or high latency | Relay subtree overload, backlog dropped by jitter buffer, low bandwidth/weak peer | Reduce active speakers/room size, improve network, ensure peers report health; no central SFU exists |
| `data-speaking` never true while PTT held | Fake/silent input or level below activation threshold; no remote packets arriving/decrypting | Speak at normal level; verify actual audio frames/decrypted PCM and threshold in `SpeakerActivityTracker` |
| Recording button disabled / “cannot encode MP4” | Browser/WebView lacks MediaRecorder MP4 codec support | Use Chrome/Edge or bundled Android app (updated WebView); WebM is intentionally not renamed to MP4 |
| Recording failed: “no media data” / “not a valid MP4 container” | Encoder output empty or container invalid | Check console, ensure canvas captureStream and AudioContext running, retry; report browser/WebView version |
| Recording has no remote speakers | Media key missing/not decrypted, remote packets not arriving, or recorder started before participants | Verify `mediaKeyReady`, topology, active speakers; ensure participants are unmuted/transmitting |
| Recording audio duplicates or echoes | Broken custom tap feeding playback + mic twice, or remote stream not deduped | Use session `onAudioFrame` tap once per stream; rely on session dedupe (app implementation already does) |
| Recording audio clips with many simultaneous speakers | Sum of many streams exceeding limiter; unlikely with implemented gains/compressor/limiter | Reduce per-stream/mix gain or active speaker count; verify compressor/limiter graph intact |
| Share button says unavailable | `navigator.share`/file sharing unsupported in browser | Use **Download MP4**; Android native download bridge saves to Downloads |
| Android download doesn't open Downloads UI | Native bridge absent/denied or WebView blob download unsupported | Update bundled APK; web download falls back to anchor download when bridge unavailable |
| Local history empty after reload | IndexedDB unavailable/private mode/quota eviction or recording not persisted yet | Check `persistedLocally` note; keep session open; free storage; browser storage settings |
| `ffprobe` shows webm or mpegts instead of mp4 | Non-conforming client renamed WebM to `.mp4` or browser ignored explicit MIME | Use explicit `video/mp4;codecs=avc1.42E01E,opus` and validate `ftyp`; reject/fail honestly otherwise |
| Camera button disabled / “Speaking permission is required” | Listener has no speaking grant | Request to speak and wait for approval; listeners can still watch others |
| Camera permission denied / no camera / camera busy | Browser/OS permission, missing device or device in use | Allow camera permission in browser/Android settings, connect camera, close other apps, retry |
| Screen share button says not supported / denied | Browser or Android WebView lacks `getDisplayMedia` or user cancelled | Use Chrome/Edge desktop for screen sharing or allow the prompt; camera still works through Android permission bridge |
| Remote video tile stays “Waiting for encrypted video…” | Media key missing, remote frames not arriving, relay path includes an older v1 client that drops v2 packets, or permission revoked | Verify `mediaKeyReady`, topology/updated peers, and that the sharer is an authorized speaker; check bandwidth/buffer |
| Video is choppy or causes audio gaps | Many simultaneous sharers over a constrained relay subtree / UPnP/NAT/bandwidth | Limit simultaneous camera/screen sharers, reduce room size, improve connection; video is frame-based over data channels |
| Presence/participants ghosting after crash | Ephemeral heartbeat TTL not expired yet | Wait presence TTL; maintenance removes stale entries and re-plans topology |
| Recording announcement rejected | Recorder lacks permission under `recordingPolicy`, another recording active, stale authVersion, or event not signed/published | Use allowed role or update policy; stop existing recording first; check relay acceptance |

---

## 23. Proposed / future extensions (NOT implemented) 🟣

The following are deliberately out of scope for current `nostr-webrtc/1`; they are listed
so implementers do not mistake proposals for shipped behavior:

- SFU/central mixer or server-relayed audio fallback.
- Server-side/cloud recording, transcripts/captions, AI summaries, clips.
- Cloud sync or cross-device recording history; encrypted at-rest local history.
- Direct upload of MP4 recordings as post attachments/Nostr media events.
- Opus/AAC compressed live audio or adaptive bitrate/bandwidth estimation.
- Trickle ICE over Nostr, TURN credential vending, multi-path/congestion routing.
- Per-device subkeys/delegation and key rotation inside active conversations.
- Recording consent receipts, DRM/anti-capture, audit/CMS.
- Capability discovery fields in metadata, protocol v2 negotiation, cross-version matrix.
- Stereo/music mode, per-speaker panning, live mixing controls, noise processing.
- Native Android MediaProjection bridge for screen capture on WebViews without
  `getDisplayMedia` support.
- Server-side mixer/SFU for high-bitrate live video tracks.

If you need any of these, propose them with a protocol version/manual update and keep
v1 clients interoperable.

---

## 24. Dating platform (privacy-first, decentralized) ✅

Dating is an integrated feature (`#/dating`) built on the same Nostr identity, relays and
Messenger kind-4 transport; it adds no account, backend or moderator master key.

### 24.1 Event kinds and storage

| Kind | Event | Relay behavior | Author | Content |
| --- | --- | --- | --- | --- |
| `30090` | `DATING_PROFILE` | Addressable (`d = pubkey`) | Owner | Directory-encrypted discoverable card or tombstone (only fields/photos allowed by visibility switches, ZK age proof, optional issuer credential) |
| `30091` | `DATING_PRIVATE` | Addressable (`d = "private"`) | Owner | Self-addressed NIP-44 private state (DOB, profile, preferences/settings, likes/passes/blocks/matches/reports/appeals, schemaVersion 1) |
| `30092` | `DATING_PHOTO_CHUNK` | Addressable (`d = blobId-pN`) | Owner | AES-256-GCM encrypted re-encoded photo blob chunks (preview + thumb inside ciphertext) |
| `30094` / `30099` | `DATING_REPORT` / `DATING_APPEAL` | Addressable (`d = id`) | Reporter / appellant | Sealed AES-256-GCM envelope with key NIP-44-wrapped to active moderators/roots with relevant scope; `dating-report` (selected messages/evidence) or unified `platform-report` (post/product/store/profile) payloads; no target `p` tag |
| `30095` | `DATING_GOVERNANCE` | Addressable (`d = dating-governance`; rootless chain uses per-sequence `d = dating-governance:<sequence>`) | Governance root; rootless active governance moderator / sequence-1 self-bootstrap when roots empty | Unified signed moderator registry with scoped entries, add/remove/suspend timestamps, sequence and optional `bootstrap` marker; legacy entries without scopes are Dating-only |
| `30097` | `DATING_MODERATION_NOTE` | Addressable (`d = noteId`) | Moderator | Sealed internal note to active moderators/roots |
| `30098` | `DATING_EVIDENCE_CHUNK` | Addressable (`d = blobId-pN`) | Reporter/appellant | AES-256-GCM encrypted evidence chunk, 180-day retention/expiration tag |
| `1076` | `DATING_MODERATION_ACTION` | Regular immutable | Active scoped moderator/root | Unified signed moderation/audit action: Dating actions plus 1-of-N post/product/store/profile/account decisions, audited product edits, store-scoped publishing bans, governance role changes and `ceil(N/2)` escrow/dispute quorum approvals |
| `4` | Existing DM transport | Regular stored | Sender | Dating NIP-44 `dating-envelope` letters (like, match-profile, message, key-rotate, unmatch), routed out of normal Messenger threads |

### 24.2 Security summary

- Private state/profile, likes, match messages and attachments use NIP-44 and per-match
  AES-256-GCM keys derived from the NIP-44 conversation key + matchId + key epoch; keys
  are never available to relays, admins or moderators. Match messages are double
  encrypted (match box inside NIP-44 letter). Key rotation increments epoch.
- Photos and evidence are validated (MIME + magic bytes, SVG rejected), canvas
  re-encoded to strip metadata, encrypted with random AES-256-GCM keys and chunked.
  Discoverable cards use a hashtag-derived directory key — opaque to generic clients
  but readable by Dating clients; not a secret from app users.
- Age verification: real secp256k1 Pedersen commitment + 16-bit bitwise Chaum-Pedersen
  OR range proof (Fiat-Shamir, no trusted setup) proves `0 <= cutoffDays - birthDays <
  2^16` bound to pubkey/issuedAt/cutoffDays without revealing DOB. Without configured
  trusted age issuers it is explicitly self-attested; optional issuer credentials bind
  issuer verification to pubkey/cutoff/proof commitment and are required when trusted
  issuers are configured (expiry-based, no global revocation). DOB alone is not
  cryptographic age verification.
- Reporting: categories + description + optional context + selected messages + optional
  re-encoded screenshot evidence (max 4), sealed per active recipient; rate limits and
  duplicate checks; reporters never disclosed to targets via the report flow; no
  automatic removal. Relay metadata (reporter signature/timestamp, recipients,
  existence) remains observable.
- Governance/moderation: one scoped kind-30095 registry shared by Dating and the rest
  of the platform, re-checked on every protected action, API guard and decryption
  attempt; immediate demotion/removal/suspension; immutable signed audit actions;
  client-side deterministic enforcement (warning count, signed suspension expiry,
  permanent removal until appeal overturn, expiring/permanent restriction); appeals max
  3/decision, different reviewer required when another active moderator exists;
  upheld/modified/overturned outcomes preserve original decisions. **Ordinary
  content/profile/Dating moderation is 1-of-N** (one active moderator with matching
  scope decides), while **escrow/dispute decisions require `ceil(N/2)` approvals** from
  currently eligible scoped moderators with conflict/duplicate/pending-approval
  recalculation. Public action reasons are visible on relays — moderators should not
  put reporter identity/sensitive report content there.

Full schemas, crypto details, UI/API and threat model: [`docs/DATING.md`](./DATING.md).
Source modules: `datingProtocol.ts`, `datingCrypto.ts`, `datingZk.ts`, `datingMedia.ts`,
`datingGovernance.ts`, `datingService.ts`; UI in `DatingView.vue`,
`DatingProfileEditor.vue`, `DatingModerationPanel.vue`, `DatingReportModal.vue`.

### 24.3 Unified platform moderation & governance

The `#/moderation` route and shared `platformModerationService` extend the same kind
30095/1076/30094/30097/30098/30099 events to posts, stores, products, profiles and
escrow/disputes:

- **Scopes:** `posts`, `products`, `stores`, `profiles`, `dating`, `escrow`, `disputes`,
  `governance`; roots always have all scopes; legacy entries without `scopes` remain
  `dating` only. Eligibility checks run on every privileged service/API call and in the
  reducer at signed action time; demotion/removal/suspension takes effect immediately.
- **Bootstrap:** configured roots sign the first appointment in setup mode; when roots
  are explicitly empty, a rootless sequence-1 signed `bootstrap:true` self-appointment
  is valid, concurrent attempts resolve deterministically to one winner, bootstrap
  closes once active moderators exist, and rootless sequences use per-sequence
  `d = dating-governance:<sequence>` addressing so the validating chain is retained on
  relays (clients fail closed if history is missing). Production deployments should
  configure roots.
- **1-of-N vs `ceil(N/2)`:** ordinary post/product/store/profile/Dating moderation and
  store publishing bans finalize with **one** active moderator with the required scope.
  Escrow/dispute decisions require **`ceil(N/2)`** approvals from currently eligible
  moderators with `escrow`/`disputes` scope; duplicate approvals count once, conflicted
  moderators cannot approve, pending approvals are recalculated when eligibility changes,
  finalized outcomes stay final, and the existing escrow 2-of-3 Bitcoin signing and
  release/refund safety remain unchanged. The legacy single-arbitrator decision path is
  allowed only in setup mode with zero appointed moderators and zero quorum approvals.
- **Store publishing bans:** keyed by `storeAddress:targetPubkey`; permanent or expiring
  signed `expiresAt` computed at read time; enforced by store save guards and public
  filtering for APIs/UI; liftable via `store-unban`; audited; user sees reason,
  expiry/scope ("other stores are unaffected") and appeal instructions.
- **Reports & evidence:** sealed kind-30094 `platform-report` for post/product/store/
  profile with categories, description/context and optional encrypted screenshot
  evidence chunks (kind 30098, 180-day retention); case statuses, assignment, sealed
  notes, actions/history and audit log; legacy NIP-56 kind-1984 reports remain indexed.
  Moderators cannot decrypt private Dating match messages/photos/preferences; only
  explicitly submitted selected messages/evidence and reporter identity stays
  confidential from the target.
- **Enforcement & audit:** content reject/remove/restore and product edit overlays hide
  or correct public listings across stale replay; platform profile removal/suspension
  hides posts/stores/Dating and blocks publishing without deleting the Nostr identity;
  restrictions block publishing; every decision, ban/lift, quorum finalization,
  governance update, bootstrap and local evidence access appears in the audit surface.
- **API/UI:** `window.NostrPub.moderation` and `window.NostrPub.dating.moderation`
  expose governance, reports/cases/evidence/notes, moderation, store-ban/restriction
  checks, quorum and audit; `#/moderation` provides setup, reports, content, store bans,
  separate quorum panel, governance and audit; platform report modals are wired into
  social posts/authors, stores, products and profiles; Stores/Disputes/Dating show
  restriction and governance links.
- **Limitations:** there is no backend; modified clients/relays can ignore enforcement,
  timestamps are self-asserted (backdating remains possible for a removed key holder),
  rootless bootstrap is trust-on-first-use, relays may prune rootless history, later
  moderators cannot decrypt old reports, removed moderators retain old keys/ciphertext,
  evidence-access audit is local/service-scoped, and public action reasons/legacy
  reports are visible on relays. See
  [`docs/MODERATION_GOVERNANCE.md`](./MODERATION_GOVERNANCE.md) for the full specification.

---

## 25. Related links

- In-app API & Protocol reference: `#/api`
- In-app Developer Documentation: `#/developers`
- Audio subsystem deep dive: [`docs/AUDIO_NETWORK.md`](./AUDIO_NETWORK.md)
- Redesign/UI architecture: [`docs/REDESIGN.md`](./REDESIGN.md)
- Marketplace/donations: [`docs/MARKETPLACE.md`](./MARKETPLACE.md)
- Dating architecture/privacy/threat model: [`docs/DATING.md`](./DATING.md)
- Unified platform moderation/governance (1-of-N vs `ceil(N/2)`, scopes, bootstrap, store bans, reports/audit): [`docs/MODERATION_GOVERNANCE.md`](./MODERATION_GOVERNANCE.md)
- Release protocol: [`docs/RELEASE_PROTOCOL.md`](./RELEASE_PROTOCOL.md)
- Source modules: `src/lib/audioProtocol.ts`, `audioRoomSession.ts`, `audioPackets.ts`,
  `audioTopology.ts`, `audioMedia.ts`, `audioActivity.ts`, `vad.ts`, `audioService.ts`,
  `recording.ts`, `src/components/AudioConversationPanel.vue`,
  `src/components/ParticipantView.vue`, `src/components/DevelopersView.vue`.
