# Nostr Pub Redesign & Integration Notes

## Original architecture discovered

- **Frontend:** Vue 3 + Vite + TypeScript, single-page hash routing in `src/App.vue`
  (`#/`, `#/p2p`, `#/social`, `#/stores`, `#/products`, `#/messenger`, `#/cart`,
  `#/checkout`, `#/orders`, `#/disputes`, `#/social`, `#/api`). Styling was a global
  `src/style.css` token/component layer plus scoped component CSS; reactive state lives
  in singleton service modules under `src/lib/` using Vue `ref`/`reactive`/`shallowRef`.
- **Nostr:** `nostr.ts` owns the local secp256k1 identity (localStorage nsec), relay
  list, hashtag and `SimplePool` publish/subscribe/query wrappers. Event parsing and
  validation live in per-domain protocol modules (`protocol.ts`, `storeProtocol.ts`,
  `escrowProtocol.ts`, `messengerProtocol.ts`, `socialProtocol.ts`, etc.) and services
  verify event signatures before indexing.
- **WebRTC:** `hostRoom.ts` (offer pool, host peer connections, renegotiation, chat and
  file relay) and `guestSession.ts` (single-use offer answer flow) built on shared
  `webrtc.ts` helpers and kind 30069/1069/20069 signaling. Existing relay mode
  redistributed guest tracks through the host; there was no application-level multi-hop
  encrypted relay tree.
- **Social:** `socialProtocol.ts` / `socialService.ts` implemented kind-1 posts/replies,
  chunked kind-30077 image/music media, post-linked discussion announcements and radio
  announcements; `SocialView.vue` rendered posts, replies, media and a radio sidebar.
  The old post discussion group embedded a plaintext password in the post announcement
  and used the P2P HostRoom flow.
- **Marketplace & Bitcoin:** existing stores/products/cart/checkout/orders/disputes and
  2-of-3 P2WSH escrow plus modular Esplora provider layer (`bitcoinProvider.ts`),
  payment tracker (`paymentTracker.ts`), cart service, order snapshots, arbitration and
  social media were already implemented and reusable.
- **Tests/build:** Vitest unit suite, Playwright e2e with local relay + fake media
  browser, TypeScript typecheck, Vite build and Android WebView wrapper Gradle build.

## What was reused

- Existing Nostr identity/relay layer, `SimplePool`, event validation and filters.
- Existing kind-20069 ephemeral WebRTC signal channel and `makePeerConnection` /
  `completeIce`.
- Existing kind-1 posts/replies/media and radio announcements; UI keeps legacy API
  methods but the redesigned post discussion integrates the new audio/donation layer.
- Existing marketplace, cart, checkout, escrow, payment tracker, arbitrator, dispute and
  social/messenger services — all styling changed globally to the warm pub design without
  replacing their data/protocol structures.
- Existing Bitcoin provider layer for donation verification; no fake payment success is
  introduced.

## New architecture introduced

### Design system / UI

- Reworked global design tokens in `src/style.css`: warm charcoal/brown backgrounds,
  amber/brass accents, cream text, subtle borders/shadows, serif display headings,
  muted semantic colors, reduced excessive gradients/glass effects, reduced-motion
  support, focus outlines.
- App-wide palette replacement across component scoped styles, warm modal/panel/input/
  button/badge/chat/audio styling, responsive mobile rules.
- New social-first `HomeView.vue` (recent posts, active audio tables, confirmed
  community support, active people, shop previews) while preserving the six existing
  navigation cards and APK/download links.
- Redesigned `SocialView.vue` with integrated timeline (replies + donation events),
  donation summary/form/filter, per-post audio panel, profile avatars, warm sidebar radio
  panel and mobile layout.
- New `NotificationsModal.vue` + bell badge + `notifications.ts` + `notificationWatchers.ts`
  for unobtrusive in-app discussion, speaking/moderation, donation and order updates.
- New `ProfileAvatar.vue` + `profileService.ts` for validated kind-0 display names and
  avatars with npub/initials fallback.

### Post audio conversations

- `audioProtocol.ts`: audio room metadata, control events, presence, encrypted signal
  payload validation, password-derived speaking proof (PBKDF2-SHA-256 + secp256k1), and
  deterministic permission reducer with authorization, replay and authVersion checks.
- `audioRoomSession.ts`: per-conversation Nostr subscriptions, presence heartbeat,
  permission flow, moderation, PTT/VAD state machine, audio capture/playback, dynamic tree
  connection management, encrypted packet forwarding, failover and cleanup.
- `audioPackets.ts`: AES-256-GCM binary packet format, authenticated immutable header,
  mutable forwarding TTL, replay/duplicate sliding window.
- `audioTopology.ts`: deterministic balanced multi-hop tree planner with health/load
  capacity, cycle avoidance and failover/re-rooting.
- `audioMedia.ts` / `vad.ts`: explicit-gesture microphone capture (AudioWorklet with
  ScriptProcessor fallback), 16 kHz mono PCM framing, adaptive noise-floor VAD with
  attack/hangover, browser error descriptions, per-stream playout scheduling.
- `audioService.ts` + `AudioConversationPanel.vue`: room service, post-linked metadata,
  policy/password/admin controls, listener/speaker UI, moderation panel, request-to-speak,
  PTT button (pointer/keyboard/touch safe), VAD toggle, explicit mic privacy states,
  tree diagnostics and donation activity summary.

### Donations

- `donationProtocol.ts`: signed kind-30080 donation config/request records with strict
  validation; no payment status claims in events.
- `donationService.ts`: Nostr feed indexing, immutable request terms, txid attachment,
  Bitcoin chain verification (output script, amount, confirmations), pending/detected/
  confirming/confirmed/failed/expired states, deduplication and confirmed-only summaries.
- `SocialView.vue`: post author config/prefill, donor request flow, address copy, txid
  verification, distinct discussion system events, confirmation-only totals and donation
  filter.

## Security model and limitations

See [`AUDIO_NETWORK.md`](AUDIO_NETWORK.md) for the full audio permission/encryption model
and limitations, and [`MARKETPLACE.md`](MARKETPLACE.md) for marketplace/Bitcoin trust
assumptions. Key points:

- Passwords are never stored/published in plaintext; only salted PBKDF2-derived secp256k1
  public keys and signatures/proofs are public. Weak passwords still face offline
  dictionary testing; use strong passwords or moderator approval.
- Microphones stay off until explicit user action; listeners cannot transmit without a
  verified signed grant; revocations immediately stop capture/transmission.
- Audio packets are encrypted end-to-end across hops with AES-GCM; intermediate relay
  peers forward ciphertext only. Authorized listeners possess the media key by design;
  TURN/STUN is only connectivity infrastructure.
- P2P forwarding is bandwidth/device bounded; there is no central SFU. Conversation recording is
  an optional local client capability (no cloud/upload): recorder mixes local + decrypted remote
  PCM frames once, announces start/stop via kind-1075 control events, shows an indicator/consent
  notice, exports a real MP4 (H.264 + Opus where supported, 1280x720 @ 15fps composition, ftyp
  validated) and stores history locally in IndexedDB; see `DEVELOPER_PROTOCOL_MANUAL.md`.
- Donations are confirmed only after chain verification via the configured provider;
  public events reveal donor identity, post, amount, address and txid; blockchain API
  queries leak txids/addresses to that provider.
- In-app notifications are local and unobtrusive; no OS push service is introduced.


## Developer documentation, participant view & recording (follow-up)

- New independent `docs/DEVELOPER_PROTOCOL_MANUAL.md` + in-app `DevelopersView.vue` (`#/developers`):
  searchable sidebar/TOC, implemented vs optional vs proposed status labels, SVG architecture/
  topology/recording diagrams, syntax-highlighted copyable code samples (enhanced shared
  `CodeBlock.vue`), related links, responsive/mobile layout. Linked from top nav, footer, API page
  and Settings/About; Android WebView bundles the same web build.
- `ParticipantView.vue` dedicated live participant grid: avatar/name/role/mic/connection/active
  speaker/level meter/moderation actions + pagination for large rooms; preserved existing
  `.audio-participant[data-pubkey][data-role][data-speaking]` selectors and added
  `data-mic`/`data-connection`.
- `audioActivity.ts` `SpeakerActivityTracker`: RMS dBFS from actual PCM, smoothing, dual
  thresholds, attack/release, simultaneous speakers; `AudioRoomSession` integrates tracker and
  exposes local+decrypted remote PCM tap (`onAudioFrame`) plus recording-policy/announcement
  control state (`recording-start`/`recording-stop`, `authVersion`/recording policy).
- `recording.ts` `ConversationRecorder`: lifecycle states, isolated recording-only mix graph
  (per-stream gain, compressor, limiter, no live feedback), branded 1280x720 15fps canvas
  composition, MediaRecorder MP4 MIME candidates, ISO-BMFF ftyp check, preview/download (browser +
  Android native bridge)/share/delete, IndexedDB local history (12 recordings), honest errors.
- `AudioConversationPanel.vue`: Recording controls/indicator/consent/local history, participant
  view, remote/moderator stop handling, recording policy controls, session notification toasts.


## Developer donation page, camera & screen sharing (follow-up 2)

- New `#/donate` Buy me a beer page (`DonationView.vue` + `donate.ts`) using the same
  donation system as https://hdlopesrocha.github.io/: Lightning Address LNURL-pay
  invoice generation with presets/custom sats/comment/QR/copy/open-wallet (lazy-loaded
  `qrcode`), plus reusable Bitcoin Silent Payments (BIP-352) copy/address QR. Top bar,
  home hero, footer and Settings/About link to it. Page explains the free open-source
  motivation, highlights other projects and links to the portfolio.
- Post conversations now support encrypted camera and screen sharing:
  - `videoFrames.ts`: v2 68-byte header, ≤6 KB AES-256-GCM JPEG chunks, TTL forwarding,
    bounded chunk dedupe and frame reassembly helpers.
  - `videoMedia.ts`: camera (`getUserMedia`) and screen (`getDisplayMedia`) capture to
    canvas JPEG frames with actionable error mapping and track-ended cleanup.
  - `audioRoomSession.ts`: speaking-permission-gated camera/screen enable/disable,
    encrypted frame send/forward/decrypt, bounded reassembly, decoded image snapshots,
    local preview streams, optional presence flags `cameraEnabled`/`screenSharing`,
    revocation/leave cleanup.
  - `ConversationVideoStage.vue` + `LocalVideoPreview.vue`: live local preview and remote
    decrypted tiles (screen full-width, camera grid), placeholders, badges, responsive.
  - `ParticipantView.vue`: Camera/Screen badges and `data-camera`/`data-screen`;
    `AudioConversationPanel.vue`: controls/errors; recording composition draws latest
    camera/screen snapshots into participant cards.
  - API: `window.NostrPub.audio.enableCamera/disableCamera/enableScreenShare/disableScreenShare`
    and snapshot/participant fields.
- Docs updated: `DEVELOPER_PROTOCOL_MANUAL.md`, `AUDIO_NETWORK.md`, in-app API & Protocol
  and Developer Documentation pages, README; tests added in `video-donation.test.ts`,
  `donation.spec.ts`, `video-screenshare.spec.ts`.

## Minimalist dark theme & icon navigation (follow-up 3)

- Global tokens in `src/style.css` now use a neutral near-black minimalist dark palette:
  `#09090b` background, zinc surfaces/borders, white primary actions, clean sans-serif
  typography (serif display font removed), no body gradients/textures and flat panels.
- Component scoped styles were migrated from the warm brown/amber Hall palette to the
  same neutral zinc scale, preserving semantic green/red/cyan/amber states with muted
  tints and converting canvas/recording composition fills to the neutral palette.
- Top navigation in `src/App.vue` is an icon-only bar: all 13 sections are always visible
  as compact Lucide icon buttons with `title` tooltips, `aria-label` and `.sr-only` text
  for accessibility/tests. Active route is a solid white pill; alerts/cart counts use
  badge dots. On phones the nav wraps into a 7-column icon grid (two rows), so no tab is
  clipped or hidden off-screen. The top-bar donation/APK actions are matching icon
  buttons, with identity/settings and notifications compacted on the right.
- Mobile overflow fixes: inline API docs code wraps instead of forcing horizontal page
  scroll, and the Moderation hero/chips constrain to the viewport on narrow screens.
