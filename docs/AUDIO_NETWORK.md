# Post Audio Conversations & Decentralized P2P Audio Network

This document describes the audio conversation subsystem, speaking permission model,
encryption design, topology planner and explicit limitations. It is implemented in
`src/lib/audioProtocol.ts`, `audioRoomSession.ts`, `audioPackets.ts`, `audioTopology.ts`,
`audioMedia.ts`, `audioActivity.ts`, `videoFrames.ts`, `videoMedia.ts`, `vad.ts`,
`audioService.ts`, `recording.ts` and `src/components/AudioConversationPanel.vue` /
`ParticipantView.vue` / `ConversationVideoStage.vue`.
For the full implementation reference (including versioning, payloads, conformance and
troubleshooting) see `docs/DEVELOPER_PROTOCOL_MANUAL.md`.

## 1. Scope and reuse

The subsystem reuses:

- the existing Nostr identity/relay layer (`nostr.ts`),
- the existing ephemeral WebRTC signal event kind **20069** (extended with marker
  `nostr-audio-signal`, NIP-04 encrypted content, `#p` recipient and `conv` tag),
- the existing WebRTC helpers (`makePeerConnection`, `completeIce`) and ICE/TURN
  configuration from Settings,
- the existing kind-1 post/replies feed and chunked media storage,
- the existing Bitcoin provider layer (`bitcoinProvider.ts`) for donation verification.

New coordination kinds:

| Kind | Purpose |
| --- | --- |
| `30079` (`d = conversationId`) | Signed audio room metadata: post link, host, speaking policy, password verifier public key/salt, `authVersion`, moderators, `recordingPolicy` (`host-and-moderators` default / `host-only` / `disabled`; optional for legacy rooms), optional donation config, live flag. |
| `1075` | Signed control events: speak request/cancel/grant/reject/revoke, moderator add/remove, participant remove, and optional `recording-start`/`recording-stop` announcements (`recordingId`, reason). |
| `20070` | Ephemeral presence + coarse relay capacity metrics (health, load, max children) and optional v1 `micEnabled`/`transmitting`/`cameraEnabled`/`screenSharing` UI flags. Never stores live audio/camera/screen content. |
| `20069` (existing, new marker) | NIP-04 encrypted WebRTC offer/answer and encrypted audio media-key exchange. |

Live audio **never travels through Nostr**.

## 2. Microphone privacy and interaction modes

- Joining a conversation as a listener never calls `getUserMedia` and never opens a
  capture pipeline. The state is `micEnabled=false`, `transmitting=false`.
- Capture starts only after an explicit **Enable microphone** click or press-to-talk
  gesture. Permissions errors (`NotAllowedError`, `NotFoundError`, `NotReadableError`, …)
  are mapped to actionable messages and a retry path.
- **Push-to-talk** starts transmitting while pressed and stops on `pointerup`,
  `pointercancel`, `pointerleave`, lost pointer capture, window blur, visibility loss,
  key-up, permission revocation and component unmount. A generation token prevents an
  async permission/capture activation from setting a stuck pressed state after release.
- **Automatic Voice Activity Detection** is optional and only starts after explicit user
  activation. `VoiceActivityDetector` uses energy (dBFS), an adaptive background noise
  floor, a configurable margin, a minimum speech attack duration and a configurable
  hangover interval to avoid rapid toggling. Local speech analysis is separate from
  transmission authorization: no packets are sent without an active speaking grant and
  enabled VAD/PTT state.
- UI states distinguish: microphone disabled, locally active (not transmitting), voice
  activity detected, transmitting, microphone permission denied, and speaking permission
  unavailable.

## 3. Speaking policies and request-to-speak

Policies stored in `30079` metadata:

1. `open` — request-to-speak is auto-granted by an online creator/moderator.
2. `password` — listener proves knowledge of the password; an online creator/moderator
   verifies the proof and auto-grants.
3. `moderator` — creator/moderator explicitly approves or rejects.
4. `password+moderator` — requires a valid password proof **and** moderator approval.

Request lifecycle: `none → pending → approved | rejected | cancelled | revoked`.
Duplicate pending requests are rejected. Only the creator or a moderator can grant,
reject, revoke or remove participants; a listener cannot approve itself. Removing a
participant revokes their grants and blocks further requests in that room version.
Changing policy/password increments `authVersion` and immediately invalidates old grants
and control events, so stale grants or replayed authorization messages cannot restore
speaking permission. Revocation stops capture/transmission immediately.

A listener who has not been authorized cannot transmit even when manipulating the
frontend because `AudioRoomSession` checks the signed control state before enabling the
microphone and before emitting every audio packet; relays also drop streams whose origin
pubkey is not an authorized speaker.

## 4. Password security

Passwords are **never stored in plaintext and never published**.

1. The creator generates a fresh 16-byte random salt and derives a 32-byte key with
   PBKDF2-HMAC-SHA-256 (default 210,000 iterations, min 10,000, max 2,000,000) over the
   password UTF-8 bytes.
2. The derived bytes are mapped to a secp256k1 private scalar (domain-separated SHA-256
   + scalar reduction); only the compressed public key, salt and iteration count are
   stored in the room metadata event.
3. A listener who wants to speak enters the password locally. The browser derives the
   same key, checks the public key matches the published verifier, then signs the
   canonical string
   `nostr-pub/audio-speak-proof/v1|<conversationId>|<requestId>|<requesterPubkey>|<issuedAt>`
   with the derived key. The signature is the request `proof`.
4. Any moderator verifies the signature against the public key in metadata. Proofs are
   bound to conversation, request id, requester and timestamp; they cannot be reused
   for another request/person. Changing password rotates the salt/public key and
   `authVersion`.
5. No password/private key is logged or published. Metadata contains a public verifier
   only, so a weak password can still be dictionary-tested offline; strong passwords or
   moderator approval are recommended. The legacy post-linked discussion announcement
   format remains readable for backwards compatibility, but the redesigned UI uses this
   audio protocol instead of embedding a plaintext speaking password in a public event.

## 5. Decentralized P2P audio distribution

### 5.1 Topology

`audioTopology.ts` computes a deterministic rooted relay tree from shared presence
metrics:

- The creator is root while online; if the creator disappears, the healthiest online
  peer (tie-break by pubkey) becomes the new root and all nodes reattach automatically.
- Each peer has a bounded effective child capacity derived from configured
  `maxChildren`, measured connection health and active forwarding load. Weak or overloaded
  peers receive fewer (or zero) downstream peers.
- Children choose the lowest-score candidate parent (depth, utilization, health, load,
  deterministic tie-break). The planner validates no cycles, single root, bounded depth
  and complete parent/child symmetry.
- Each participant knows its parent, children, active connections, relay assignments and
  forwarded streams. Topology display is available in the room panel/API.

### 5.2 WebRTC connections and signaling

- Only tree neighbors maintain WebRTC peer connections. The lexicographically lower
  pubkey of a neighbor pair creates the offer; collisions/retries are guarded by
  connection state and maintenance timers. WebRTC SDP/leave/answer/key signaling uses
  ephemeral kind `20069` tagged `nostr-audio-signal`, NIP-04 encrypted to the recipient.
- Signal events must have a valid event signature, matching sender/recipient/conversation,
  bounded age, known participant/host and deduped event id.
- On parent failure, presence expires/leaves, affected peers close stale connections,
  recompute the tree, and establish new encrypted WebRTC connections without leaving the
  room.

### 5.3 Encrypted audio packets and forwarding

Standard WebRTC audio tracks are decoded/re-encoded between independent peer connections;
an intermediate peer forwarding a track could listen. To keep media confidential across
every relay hop, audio is transported as application-level encrypted frames inside
unordered, unreliable WebRTC data channels (`npub-audio`, `maxRetransmits: 0`):

- Capture: Web Audio (AudioWorklet with ScriptProcessor fallback) resamples microphone
  audio to 16 kHz mono Int16 PCM 20 ms frames (~320 samples).
- Packet header: `NP` magic, version, mutable TTL byte, stream id (speaker pubkey),
  uint32 sequence, uint32 timestamp, reserved, 12-byte IV. AAD covers all immutable
  header fields + IV; TTL is mutable so relays can decrement it without holding the key.
- AES-256-GCM encrypts the PCM payload with a random 32-byte conversation media key
  generated by the creator and distributed only inside NIP-04 encrypted audio signals.
- On receipt a relay validates the header, verifies the stream origin is an authorized
  speaker, applies a bounded per-stream replay/duplicate window (`AudioPacketDeduper`),
  decrements TTL and forwards the same ciphertext to all other neighbors except the
  sender and origin. It does not need the media key to forward.
- Endpoints with the key decrypt and schedule PCM frames in a small per-speaker jitter
  buffer via Web Audio. Relays never log or expose the media key.
- Forwarding stops for duplicate/late/malformed packets, unauthorized or revoked stream
  ids, TTL exhaustion, and closed/overloaded peers.

## 6. Scaling, resource management and limitations

This is a real P2P forwarding tree, not a centralized SFU. It does not provide unlimited
scale:

- Each active speaker consumes roughly 250 kbps at 16 kHz mono PCM (plus WebRTC/data-channel
  overhead) on its first hop, and relay peers spend upstream bandwidth for their subtree;
  mobile battery and browser per-process connection limits still apply.
- NAT traversal still needs STUN/TURN (existing Settings ICE configuration); TURN is a
  connectivity relay, not an application-level audio relay/SFU.
- Audio is mixed/played per speaker stream; there is no central mixer or server-side
  recording. People with many active speakers and high-latency links may experience
  gaps; the jitter buffer drops excess backlog rather than accumulating delay.
- Authorized listeners necessarily possess the media decryption key and can listen by
  design; intermediate participants running forwarding code only forward ciphertext and
  do not need to decrypt. Relay-level privacy relies on per-hop DTLS plus the additional
  end-to-end AES-GCM layer.
- Presence is ephemeral and heartbeat-based; abrupt client crashes recover after the
  presence TTL expiration. Signaling is best-effort via relays; retries and maintenance
  timers drive convergence. A network partition can split the tree until relays reconnect
  and presence/control events resynchronize.
- There is no server-side moderation record beyond signed public control events (kind
  1075); moderation actions are public coordination metadata, while audio/discussion
  content stays in encrypted transports/chat.
- Browser WebRTC/AudioWorklet availability is required; fallback uses ScriptProcessor.
- Donation verification depends on the configured Esplora provider (see
  `docs/MARKETPLACE.md`); Nostr events never mark payments confirmed by themselves.

## 6.1 Active-speaker detection and participant view

`SpeakerActivityTracker` (`audioActivity.ts`) separates **active speaker** from **microphone
activated**:

- Each participant (local pubkey and each decrypted remote stream id) has an independent
  entry. Input is RMS dBFS computed from actual PCM frames (`rmsDbFromPcm16` for remote
  decrypted frames; capture `rmsDb`/PCM for local).
- Exponential smoothing (`smoothing = 0.35`), activation threshold `-42 dBFS`, release
  threshold `-50 dBFS`, attack `80 ms` (wall-clock plus frame audio duration, so async decrypt
  batching cannot skip the attack window), release `450 ms`, absolute floor `-70 dBFS`.
- Multiple participants can be active simultaneously. `noteInactive()` clears activity
  immediately on mute/revoke/capture stop; normal PTT release follows release decay.
- A silent microphone (or merely enabling the mic / holding PTT without sound) never
  sets `speaking`. Remote speaking requires decrypted PCM, so a client without the media
  key cannot measure speech. Local speaking additionally requires transmitting or
  authorized-to-transmit state.
- Remote `micEnabled`/`transmitting` presence extensions feed only the participant UI's
  mic state; they are not used as active-speaker proof.

`ParticipantView.vue` renders a responsive, paginated (12 cards/page) grid showing avatar,
name, `you` tag, distinct Creator/Moderator/Speaker/Listener badge, mic state
(`data-mic`: `off`/`on`/`transmitting`), connection state (`data-connection`: `local` /
`direct` / `online`), level meter and active-speaker ring/equalizer, plus moderation actions.
The existing `.audio-participants` / `.audio-participant[data-pubkey][data-role][data-speaking]`
hooks are preserved.

## 6.2 Optional conversation recording and real MP4 export

Recording is an **optional local client capability** (`src/lib/recording.ts` +
`AudioConversationPanel.vue`), not required for third-party protocol participation.

- **Policy & announcements:** room `recordingPolicy` limits who may record (`host-and-moderators`,
  `host-only`, `disabled`). Starting/stopping publishes signed kind-1075 `recording-start` /
  `recording-stop` events with a `recordingId`. All clients mirror active state, show a visible
  REC indicator and notify participants; moderators may stop an announced recording (the
  recorder saves the partial MP4). Only one active announced recording per conversation.
- **Audio mix:** the session exposes `onAudioFrame(streamId, pcm, source)` tapping each local
  captured frame and each decrypted remote packet once (after dedupe, never own echo). The
  recorder uses a dedicated Web Audio graph: per-stream gain 0.62 → mix gain 0.85 →
  compressor (`-18 dB`, ratio 6) → safety limiter (`-3 dB`, ratio 20) →
  `MediaStreamAudioDestinationNode`. The graph only feeds the recorder stream plus a zero-gain
  keep-alive to `AudioContext.destination`; it never alters live playback/transmission and has
  no feedback path. AudioContext/tracks/nodes are torn down on stop/abort/failure.
- **MP4 export:** `MediaRecorder` with explicit MIME candidates (preferred
  `video/mp4;codecs=avc1.42E01E,opus`, then `avc1.42001E`, `vp09.00.10.08`, `av01.0.04M.08`,
  generic `video/mp4`). Output must contain an ISO-BMFF `ftyp` box at offset 4; WebM is never
  renamed as `.mp4`. The video track is a 1280×720 canvas captured at 15 fps with the branded
  Nostr Pub composition (room title, REC timer, host/date footer, participant cards with role
  pills and active-speaker highlights) combined with the mixed audio track in one MediaStream.
  E2E tests extract the blob and verify container/codecs/duration/resolution/fps with `ffprobe`.
- **Lifecycle:** `idle → requesting_permissions → recording → stopping → processing → completed`
  (or `failed` with honest error). `ConversationRecorder` exposes reactive
  `status/recordingId/startedAt/durationMs/error/warning/mimeType/result/history`.
- **Result & local history:** `<video controls>` preview, Download MP4 (browser anchor download
  or Android `window.NostrHallAndroid` chunked bridge), Share via `navigator.share({ files })`
  when supported, Delete (revokes object URL and removes IndexedDB record), and IndexedDB
  history (`nostr-pub-recordings`, up to 12 recordings) surviving reloads. If storage is
  unavailable the UI states history is session-only.
- **Limitations:** local to one recorder; no cloud/upload/transcription; network gaps omit
  missing packets; a modified client can record without announcing; browser quotas may evict
  history. Regions encoded depend on browser MediaRecorder MP4 support.

## 6.3 Encrypted camera and screen sharing

Authorized speakers (creator, moderators and granted speakers) can enable a camera or share
a screen/window from the post conversation panel; listeners can watch. Audio and video share
the same conversation media key and P2P relay tree.

- **Capture:** `VideoCapturePipeline` (`videoMedia.ts`) uses `getUserMedia` for camera
  (480×270, ~3 fps) and `getDisplayMedia` for screen (640×360 letterboxed, ~2 fps), draws to
  a canvas and encodes JPEG (~0.56/0.58 quality), awaiting each frame send before scheduling
  the next tick. Track end/errors stop capture and surface actionable messages.
- **Packet format (version 2, 68-byte header):** magic `NP`, version 2, mutable TTL,
  streamId pubkey (32 bytes), frame seq, timestamp, kind (`1` camera / `2` screen), IV,
  chunk index/count; ciphertext + tag of ≤6 KB JPEG chunk follows. AAD excludes only TTL and
  includes kind/seq/chunk fields. Each chunk is independently AES-256-GCM encrypted with a
  fresh IV. Version 2 is distinct from v1 PCM audio packets on the same `npub-audio`
  unordered/unreliable data channel; older v1 clients ignore these packets (audio continues).
- **Send/forward/receive:** sender splits a JPEG frame into ≤64 chunks, encrypts and sends to
  connected neighbors (skipping peers with `bufferedAmount > ~768 KB`). Receiver validates
  header/size/kind/chunks, drops own echo, requires an authorized online speaker origin,
  dedupes `streamId:kind:seq:chunkIndex`, decrements TTL and forwards ciphertext to other
  neighbors (excluding sender/origin) without needing the key, then decrypts/reassembles
  and decodes if the media key is held. Incomplete frames expire after 5 s; maps are bounded.
- **UI:** `ConversationVideoStage.vue` renders full-width screen tiles and camera tiles with
  local live `<video>` preview (muted/mirrored camera) or remote decrypted JPEG `blob:` URLs
  and placeholders while waiting. `ParticipantView` shows Camera/Screen badges and
  `data-camera`/`data-screen`. Controls/errors live in `AudioConversationPanel.vue`;
  presence optionally advertises `cameraEnabled`/`screenSharing`.
- **Permissions/cleanup:** speaking permission required to share; revoke/remove/leave/track
  ended stops capture immediately and clears local/remote tiles; object URLs are revoked
  with delayed cleanup for UI/recorder safety.
- **Recording:** latest decoded camera/screen snapshots are drawn into participant cards in
  the MP4 composition (avatar initials as fallback).
- **Limits:** frame-based JPEG over data channels, not a WebRTC video track/SFU; bandwidth
  scales with relay subtree; older v1 relays drop v2 frames; Android WebView camera works via
  existing permission bridge while screen sharing depends on WebView `getDisplayMedia`
  support (clear honest error otherwise).

## 7. API summary

See `window.NostrPub.audio`:

`rooms()`, `liveRooms()`, `room(id)`, `roomsForPost(postId, includeEnded?)`,
`createRoom(input)`, `updateRoom(id, patch)`, `endRoom(id)`, `join(id, options?)`,
`leave()`, `current()`, `requestToSpeak(password?)`, `cancelSpeakRequest()`,
`approveSpeak(requestId)`, `rejectSpeak(requestId, reason?)`,
`revokeSpeaker(pubkey, reason?)`, `removeParticipant(pubkey, reason?)`,
`addModerator(pubkey)`, `removeModerator(pubkey)`, `enableMicrophone()`,
`disableMicrophone()`, `pushToTalkStart()`, `pushToTalkStop()`,
`enableVoiceDetection()`, `disableVoiceDetection()`, `enableCamera()`, `disableCamera()`,
`enableScreenShare()`, `disableScreenShare()`, `refresh()`.
The session snapshot (`current()`) additionally includes `recording` (active announced
recording or null), `canRecord`, `cameraEnabled`/`cameraError`,
`screenSharing`/`screenError`, and participant fields `levelDb`, `micEnabled`,
`transmitting`, `cameraEnabled`, `screenSharing` and `connection` (`local` / `direct` /
`online`). The recording encoder is driven by `ConversationRecorder` and the conversation
panel UI; see `docs/DEVELOPER_PROTOCOL_MANUAL.md` for details and third-party
implementation guidance.
