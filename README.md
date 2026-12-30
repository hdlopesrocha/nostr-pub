# Nostr Pub 🍻

**Your place to meet, hang out and talk. Powered by Nostr.**

Nostr Pub is a relaxed, welcoming virtual pub for the Nostr community — a serverless P2P WebRTC, marketplace and encrypted messenger app — built with **Vue 3 + Vite +
TypeScript** and [`nostr-tools`](https://github.com/nbd-wtf/nostr-tools). No signaling server, no accounts, no payment
processor: the client that opens a P2P Pub **becomes the Pub's server**, stores and orders live on Nostr relays,
buyers browse a hierarchical category catalogue, use a persistent multi-seller cart and a step-by-step checkout that
creates immutable encrypted order snapshots, and protect payments with a **non-custodial 2-of-3 Bitcoin on-chain P2WSH
multisig escrow** (buyer + seller + independent arbitrator) with real-time blockchain payment tracking, encrypted
dispute evidence and arbitration. The app also includes a complete interoperable Nostr social client (Global and
Following kind-1 feeds readable without any application hashtag, NIP-02 kind-3 follows, NIP-10 threads, NIP-25
reactions, NIP-18 reposts, NIP-23 articles, NIP-51 lists, NIP-56 reports, NIP-57 zaps, NIP-50-aware search with local
fallback, NIP-92/Blossom media and chunked kind-30077 image/music uploads), post-linked private P2P discussion groups
with a random password accessible only from the post, and microphone-streamed Radio Station / Podcast broadcast Pubs.
New direct messages default to NIP-17 private DMs (kind-14/15 rumors sealed with NIP-44 and NIP-59 gift wraps to each
recipient and the sender), while legacy NIP-04 kind-4 messages and structured app DMs remain readable. Private Pub
invitations travel as NIP-04 encrypted direct messages, a 1:1 call mode rings an online Nostr mate with a dedicated
call screen, and both Messenger peers can share their current location in real time in chat. The redesigned pub now also includes post-integrated Bitcoin
donations verified on-chain, post audio/video conversations with listeners/speakers and encrypted camera & screen
sharing, password/moderator speaking permission policies, a dedicated live participant view with audio-activity
active-speaker detection, push-to-talk and local Voice Activity Detection, a decentralized encrypted P2P media relay
tree, optional conversation recording to real MP4 video with local history, and a **Buy me a beer** donation page
supporting free open-source development via the same Lightning LNURL-pay + Bitcoin Silent Payments flow as
[hdlopesrocha.github.io](https://hdlopesrocha.github.io/). Marketplace architecture, recovery matrix, event formats, provider/trust assumptions and
security limitations are in [`docs/MARKETPLACE.md`](docs/MARKETPLACE.md); the audio relay network is documented in
[`docs/AUDIO_NETWORK.md`](docs/AUDIO_NETWORK.md); the independent implementation reference (implemented vs optional vs
proposed behavior) is [`docs/DEVELOPER_PROTOCOL_MANUAL.md`](docs/DEVELOPER_PROTOCOL_MANUAL.md), and redesign/architecture
notes in [`docs/REDESIGN.md`](docs/REDESIGN.md). The decentralized Dating platform's protocol,
privacy, age-verification trust model and moderation/governance design are documented in
[`docs/DATING.md`](docs/DATING.md); unified platform moderation, scopes, bootstrap and the
1-of-N vs `ceil(N/2)` quorum rules are specified in
[`docs/MODERATION_GOVERNANCE.md`](docs/MODERATION_GOVERNANCE.md). The relay-only **Nostr Pub Games** platform
(Chess, Portuguese Damas, Sueca and the Coin Game / Moedinha, event kinds `30100`/`1080`/`1081`/`1082`, private
NIP-59 invitations/hands, deterministic replay and API) is documented in [`docs/GAMES.md`](docs/GAMES.md). A live
Bitcoin testnet4 proof of buying/selling with and without conflict resolution (on-chain transactions, faucet return
and raw evidence) is in [`docs/testnet-proof/report.md`](docs/testnet-proof/report.md).
Nostr Pub was previously named Nostr WebRTC and Nostr Hall: the main page (`#/`) links every tab, the old Offers tab
is now **P2P**, and `window.NostrPub` is the canonical API with `window.NostrHall` and `window.NostrWebRTC` kept as
backwards-compatible aliases pointing to the exact same object.

**Live demo:** <https://hdlopesrocha.github.io/nostr-pub/> (built to the `gh-pages` branch; the legacy `/nostr-webrtc/` URL also remains served for compatibility).

The app includes a complete **API & Protocol** page (`#/api`) that documents every event kind, tag, payload, encryption
envelope, flow and the `window.NostrPub` (`window.NostrHall` / `window.NostrWebRTC`) JavaScript API, plus a live console that evaluates real
API calls. A dedicated **Developer Documentation** page (`#/developers`, linked from the top nav, footer, API page and
Settings/About) provides the searchable [Developer Protocol Manual](docs/DEVELOPER_PROTOCOL_MANUAL.md) with sidebar
navigation, syntax-highlighted copyable code samples, architecture/topology/recording diagrams, related links and
responsive/mobile layout.

| Pubs Open Now feed | Guest workspace with shared files |
| --- | --- |
| ![Pubs Open Now feed](docs/screenshot-offers.png) | ![Guest workspace](docs/screenshot-guest-room.png) |
| **Pub Host workspace** | **File manager (localStorage folder explorer)** |
| ![Pub Host workspace](docs/screenshot-room.png) | ![File manager](docs/screenshot-files.png) |
| **API & Protocol page** | **Open a Pub** |
| ![Protocol docs](docs/screenshot-protocol.png) | ![Open a Pub](docs/screenshot-create.png) |

## Features

- **Native Android app (APK download)** — a signed Android 8.0+ app wraps the complete web app in a
  hardware-accelerated Chromium WebView served from a secure local origin, with native camera/microphone/geolocation
  permission bridges, Android document picker for uploads, chunked Downloads saving for guest file transfers, external
  link handling, back navigation, and a descriptive adaptive launcher icon + splash screen (a foamy beer mug with
  conversation dots, under Nostr broadcast arcs with a subtle Bitcoin coin). The web app uses the same emblem as its favicon and top-bar
  brand mark. The main page has a **Download Android
  APK** button, the top bar has an **APK** button and the footer links to the APK. APKs are downloaded only from
  GitHub Release assets in the repository (never GitHub Pages): the buttons point to the version-pinned
  `https://github.com/hdlopesrocha/nostr-pub/releases/download/vX.Y.Z/NostrHall-vX.Y.Z.apk`
  (`npm run android:apk` builds, signs and stages `release/NostrHall-android.apk` for the release workflow,
  which publishes the standard versioned + latest APK assets plus the legacy compatibility alias).
- **Nostr Pub main page & P2P Pubs** — the root route (`#/`) welcomes you to **Nostr Pub 🍻** with the tagline
  *Your place to meet, hang out and talk. Powered by Nostr.* and cards linking the core tabs (**P2P**, **Stores**,
  **Products**, **Messenger**, **Cart**, **API & Protocol**); **Developers** is linked from the top nav, footer, API page and Settings/About, live counts (Pubs Open Now, stores, products, unread
  messages, cart items) and previews of recent products, open Pubs and stores. The old **Offers** tab is named **P2P**
  throughout the UI; the default app hashtag filter is `nostr-pub` while the protocol identifier remains `nostr-webrtc/1` for wire compatibility and `window.NostrPub` is
  canonical with `window.NostrHall` / `window.NostrWebRTC` aliases.
- **Minimalist dark design system** — flat near-black (`#09090b`) background, neutral zinc surfaces and hairline
  borders, monochrome hierarchy with restrained semantic accents, clean sans-serif typography (no serif display or
  decorative textures/gradients), icon-only top navigation with tooltips and screen-reader labels that keeps every
  section visible on desktop and mobile (wrapping to a compact 7-column icon grid on phones), touch-friendly controls
  and accessible focus/reduced-motion rules.
- **Social-first home & notifications** — the homepage surfaces recent posts from the people you follow (Subscriptions),
  active discussions, live audio tables, people in the Pub, confirmed community Bitcoin support and shop previews
  without overloading technical stats. Global public notes never appear on Home and are not fetched until you
  explicitly open the Global tab. A
  unified bell notification center merges social notifications (replies, mentions, reactions, reposts, new followers,
  NIP-17/legacy DMs and validated zap receipts) with speaking requests/approvals/revocations, confirmed donations and
  shop order updates locally and unobtrusively; social notifications respect mute words/pubkeys and deletion state.
- **Interoperable Nostr social client (`#/social`)** — the default feed is **Subscriptions** (the followed-accounts
  feed, internal `'following'`): kind-1 notes from the canonical NIP-02 kind-3 follow list, batched into author
  filters (80 authors/filter, bounded filters), with NIP-65-discovered read relays merged when available, live updates
  on follow/unfollow, local cache, `until`/`limit` pagination, deduplication, signature verification and NIP-09/NIP-51/
  moderation filtering. Global public notes are **not shown by default**, are not subscribed or fetched in the background,
  and never appear on Home; the **Global** tab is an explicit opt-in that reads public kind-1 notes from the configured
  read relays with no application hashtag required (also merged/deduplicated, cached, live-updated and paginated only
  while selected). Upgrading ignores the legacy persisted `global` preference so Subscriptions is always the initial feed.
  Neither feed requires the app hashtag. Standard interactions publish NIP-25 kind-7 reactions
  (changing a reaction replaces the prior one; removing publishes NIP-09), NIP-18 kind-6/16 reposts, NIP-10 kind-1
  replies with marked root/reply `e` tags and `p` tags, NIP-51 bookmarks (kind 10003), pinned own notes (kind 10001),
  mutes (kind 10000, public or NIP-44-encrypted private entries), custom lists (kind 30000) and NIP-09 deletions.
  Profiles use standard kind-0 metadata (name, display name, about, picture, banner, website, NIP-05, lud16) with
  sanitized URLs; NIP-05 identifiers are only shown as verified after `/.well-known/nostr.json` returns the expected
  pubkey. Search supports local posts/articles/profiles, NIP-19/NIP-21 entities (`npub`, `nprofile`, `note`,
  `nevent`, `naddr`), hashtags, NIP-05 lookups and NIP-50 relay search only when a relay advertises NIP-50 via NIP-11,
  falling back to bounded local/hashtag results otherwise. NIP-23 kind-30023 long-form articles can be published,
  edited, resolved (`naddr`/`nevent`) and deleted; NIP-57 zaps resolve kind-0 `lud16`/`lud06` LNURL-pay endpoints,
  request BOLT11 invoices with signed kind-9734 requests, offer WebLN/external-wallet payment, and only display
  confirmed sats from validated kind-9735 receipts whose signer matches the LNURL provider `nostrPubkey`. Post media
  supports standard NIP-92 `imeta` tags and safe content URLs, with optional Blossom (NIP-B7/BUD-02) uploads using
  NIP-98 kind-27235 HTTP auth; without a configured server (or on failure) uploads fall back to the existing chunked
  kind-30077 system. The UI adds Subscriptions (default)/Global tabs, search results, a shared public profile route
  (`#/profile/{npub}` or hex, also used by the compatibility profile modal) with kind-0 metadata/NIP-05 status,
  posts/replies/reposts/articles/pinned/following/followers, follow/unfollow, message, copy/share, block/unblock,
  mute, zap, NIP-56/platform reports, reply/thread/media/zap/bookmark/pin/delete actions, load-more and
  pull-to-refresh. Public profiles integrate Dating (privacy-filtered public card, Love/Loved/Remove Love, own embedded
  `DatingProfileEditor`) and all profile displays across feeds, comments, search, mentions, followers/following, DMs,
  notifications and Dating lists navigate to the shared route. Every profile also exposes the owner's **Following**
  list from their NIP-02 Kind-3 contact list (with avatar/display name/username/npub/NIP-05 verification, loading,
  error/retry, distinct empty states, live newer-event refresh and incremental loading); the owner's profile provides
  **My Following** management with Unfollow. **Kind 3 is the sole source of truth for social Following** (no parallel
  list/database/custom event): Follow/Unfollow/petname updates fetch the latest Kind 3, preserve unrelated contacts,
  relay hints, petnames, extra p-tag columns, relay tags and relay-map content, sign with the active signer, publish
  through the relay pool, serialize concurrent mutations, roll back with clear errors on failure, and synchronize
  profiles, Subscriptions feed, search Following badges, Messenger contacts and Games. See limitations below for honest
  NIP-07/NIP-17/search/zap boundaries and [`docs/PUBLIC_PROFILES.md`](docs/PUBLIC_PROFILES.md).
- **Buy me a beer developer donation page (`#/donate`)** — an icon **Buy me a beer** button in the top bar plus CTAs
  on the home hero and footer open a dedicated page explaining that I'm a passionate developer who builds Nostr Pub and
  many other projects for free (no ads, subscriptions, paywalls or tracking), highlighting other projects (Vulkan Engine,
  SDF Compression, Infinity Edge Web, OpenSky VR, Web Gource, PDF Reader, Road Copilot, …) with links to
  [hdlopesrocha.github.io](https://hdlopesrocha.github.io/), and motivating optional support. Donations use the **same
  system as the portfolio**: a Lightning Address (`hdlrocha@walletofsatoshi.com`) LNURL-pay flow that fetches wallet
  params and generates a live invoice with presets/custom sats, optional comment, square QR code matched to the same
  size as the Bitcoin QR, copy/open-in-wallet actions, and a reusable Bitcoin Silent Payments (BIP-352) address with copy
  button and styled QR. Supports `?sats=`/`?comment=`
  deep links, shows honest messages when the wallet is unreachable, and adds no backend/account.
- **Nostr-native games platform (`#/games`)** — fully playable **Chess**, **Portuguese Damas (FPD)**, **Sueca**
  and the **Coin Game (Moedinha)** using relays as the only transport and persistence layer: no game server, database,
  WebSocket backend or direct peer-to-peer game state. Immutable addressable lobbies (kind `30100`) define game
  type/ruleset/visibility/spectators/time control; every join, ready, move, card deal/play, public coin/guess commitment,
  atomic reveal, spectator entry, draw, resignation and result is a signed immutable kind-`1080` action carrying a linear
  sequence/predecessor chain plus state/board hashes. Clients deterministically replay history regardless of arrival
  order and resolve valid same-sequence conflicts by lowest event ID. Private invitations and hidden information use
  existing NIP-44/NIP-59 gift wraps (kind `1081` invitation rumors, kind `1082` Sueca hand + Moedinha private-submission
  rumors inside kind-1059): Sueca hands are Merkle-committed and encrypted only to each owner; Moedinha coin choices are
  self-wrapped during selection, guesses are encrypted only to active participants to enforce uniqueness/unavailable
  totals, and after all salt-hash commitments a single atomic reveal publishes all coins/guesses/nonces simultaneously.
  Spectators never receive private hands, coin values, guesses or reveal disclosures. **Moedinha rules (ruleset v2):**
  2–6 players; first round 1–3 coins, every subsequent round/final game 0–3; exact guessers immediately secure the next
  ranking place (1st, 2nd, …) and leave active play; incorrect guessers continue; last two play a separate
  first-to-three-wins final duel whose winner finishes penultimate and loser last; complete final ranking/history is
  shareable through Nostr. Areas: Discover, Global Games, Following Games (NIP-02 follow graph), My Games, Invitations,
  Active Games, Spectating, Game History; actions: create/join/watch/share/invite/accept/decline/revoke/rematch/resign.
  All state is signed kind-30100/1080 events plus NIP-59 kind-1059 private wraps; when every relay is unreachable cached
  signed events stay usable with a clear timeout status and bounded automatic resubscription/backoff (manual refresh or
  reconnect clears it on the first EOSE/event).
  GameRoom shows live signed action history, conflict/rejection counts, players/teams/spectators, sync/reconnect state
  and rules with honest trust limitations (Chess clocks display-only/no trustless timeout; Sueca dealer shuffle trust +
  honest-client follow-suit; Moedinha pauses without server timeout; no betting). API: `window.NostrPub.games`; full
  protocol, rules, schemas, privacy and limitations in [`docs/GAMES.md`](docs/GAMES.md).
- **Privacy-first Dating (`#/dating`)** — a complete decentralized dating platform integrated into the existing Nostr
  identity/relay/messenger layer with no separate account and no backend server. Dating profiles are entirely
  **optional**: every normal Nostr profile can send Love and receive mutual matches, and missing/partial kind-0
  metadata never blocks participation. Optional extra Dating info uses private self-encrypted state (NIP-44
  kind-30091) with private date of birth, visibility controls (discoverable/hidden/matches/unavailable/inactive),
  per-field privacy switches, up to 6 encrypted photos (canvas re-encode strips metadata, AES-256-GCM chunks,
  public/matches/private visibility) and an 18+ **zero-knowledge secp256k1 range proof** with honest self-attested
  labeling or optional trusted-issuer credentials. Discovery decrypts directory-encrypted cards, searches/filters by
  age, location, coarse geo (~11 km), languages, interests/hobbies/lifestyle and shows explainable shared-trait
  compatibility. **Unilateral Loves are cryptographically undiscoverable:** the old incoming-Love list/count/visibility
  settings and kind-4 like/unlike letters are removed. Matching uses pairwise DH tags plus RFC 9497 ristretto255-SHA512
  OPRF Private Set Membership (`@noble/curves`) over anonymous NIP-59 gift wraps: Alice sends an anonymous blinded query,
  Bob returns a fixed-size 128-token padded shuffled OPRF bucket for his active Loves, and only if Alice's own token
  matches does an authenticated confirm/ack create a deterministic mutual match visible solely to both participants.
  Bob never learns Alice's identity or whether she loved him unless mutual; notifications only reveal generic mutual
  matches/messages. Match messaging is double-encrypted (per-match AES-256-GCM key + NIP-44 DM) with key rotation and
  attachments. Withdrawing a unilateral Love is silent locally (no network message); withdrawing from an active match or
  unmatching revokes messaging; blocking prevents matching/probing/communication. **My Loves** lists active private
  outgoing Loves with search/sort/match-filter/load-more/confirmation removal; optional Dating profile info can be
  edited, disabled or deleted without affecting normal Nostr identity, Loves or Matches. Reporting offers categories,
  description, selected messages and re-encoded screenshot evidence sealed only to active moderators/governance roots
  (180-day retention, rate limits, duplicate checks), with a protected moderator dashboard, sealed notes, appeals,
  immediate governance enforcement and append-only audit actions (kind 1076). API (`window.NostrPub.dating`), full
  protocol/cryptographic assumptions, metadata-leakage analysis and mandatory privacy/security audit are in
  [`docs/DATING.md`](docs/DATING.md); profile/Following architecture and tests are in
  [`docs/PUBLIC_PROFILES.md`](docs/PUBLIC_PROFILES.md).
- **Unified platform moderation & governance (`#/moderation`)** — one signed governance registry (kind `30095`) and
  immutable audit action stream (kind `1076`) cover posts, stores, products, profiles, Dating and escrow/disputes.
  Ordinary moderation is **1-of-N** (any one active moderator with the matching scope decides), while escrow and
  dispute decisions require **`ceil(N/2)`** approvals from currently eligible active moderators with conflict,
  duplicate and pending-approval recalculation handling. Scoped roles (`posts`, `products`, `stores`, `profiles`,
  `dating`, `escrow`, `disputes`, `governance`) are re-checked on every privileged action, so demotion, removal or
  suspension takes effect immediately and stale client claims are rejected; legacy moderator entries without scopes
  remain Dating-only. First-moderator bootstrap works with zero moderators via configured-root signed setup or an
  explicitly-rootless deterministic, non-forgeable, concurrency-safe open bootstrap that closes once moderators exist.
  Unified reports reuse sealed kind-`30094` envelopes for posts/products/stores/profiles with categories,
  description/context, optional encrypted screenshot evidence (kind `30098`, 180-day retention), assignment,
  sealed notes, statuses, history and audit log; legacy NIP-56 reports stay indexed. Store-specific publishing bans
  are scoped to one `store address + user`, permanent or expiring, enforced by services/APIs and replay-resistant
  filtering, liftable, audited, and show the affected user the reason, expiry and appeal path. Dating privacy is
  preserved: moderators cannot decrypt private match messages/photos/preferences, only explicitly submitted selected
  messages/evidence are available, and reporter identity stays confidential from targets by default. The dashboard,
  report modals, product/store/profile reporting, store-ban banners, escrow quorum panel and API
  (`window.NostrPub.moderation`) share the same web/Android build. Full rules, trust assumptions and limitations:
  [`docs/MODERATION_GOVERNANCE.md`](docs/MODERATION_GOVERNANCE.md).
- **Integrated post discussions & Bitcoin donations** — every post has an inline discussion timeline combining kind-1
  replies and distinct Bitcoin donation system events. Authors enable donations with an embedded or signed kind-30080
  config; donors create signed donation requests (kind 30080) with a unique id, amount in integer sats, address and
  network, then attach a payment txid after sending. Donation state is derived from chain verification of the txid's
  output script/amount/confirmations: `pending`, `detected`, `confirming`, `confirmed`, `failed` or `expired`. Only
  `confirmed` donations appear in totals; summaries show confirmed sats/count/recent activity, discussion filters can
  show donations only, and events never claim payment success on their own.
- **Live audio conversations attached to posts** — the post creator can open a live audio table. Listeners join
  without a microphone or password and hear the conversation; listeners can request to speak, with explicit
  **pending / approved / rejected / cancelled / revoked** lifecycle. The creator chooses policy: `open`,
  `password`, `moderator` approval or `password+moderator`. Creators/moderators get a real-time moderation panel to
  approve/reject requests, revoke speakers, manage moderators and remove disruptive participants. Microphones always
  start disabled; **Enable microphone** captures locally without transmitting until **Push-to-talk** (hold, release or
  focus loss stops immediately) or optional **Automatic voice detection** (adaptive noise floor + attack/hangover
  hysteresis). UI clearly distinguishes disabled/local-active/voice-detected/transmitting/permission-unavailable and
  handles denied/unavailable microphone permissions with recovery guidance.
- **Camera & screen sharing in post conversations** — authorized speakers can turn on their camera or share a screen/
  window from the same post conversation panel. Camera frames (`getUserMedia`, 480×270, ~3 fps) and screen frames
  (`getDisplayMedia`, 640×360 letterboxed, ~2 fps) are encoded as compact JPEG chunks (≤6 KB) and encrypted with the
  same AES-256-GCM conversation media key, then sent as version-2 packets over the existing P2P relay tree/data channel.
  Relays decrement TTL and forward ciphertext without the key; recipients with the key reassemble/decode frames for a
  live video stage with local self-preview (`<video>`, mirrored camera) and remote decrypted tiles. Listeners can watch
  but need speaking permission to share; revoking/removing a participant stops capture immediately and clears tiles;
  presence advertises optional `cameraEnabled`/`screenSharing`; participant cards show Camera/Screen badges; recording
  composition draws the latest decoded camera/screen snapshots into participant cards. Older v1 clients ignore version-2
  video packets (audio still works), and browsers/WebViews without `getDisplayMedia` show a clear error.
- **Live participant view & active-speaker detection** — a dedicated responsive `ParticipantView` grid shows each
  participant's avatar/name, distinct role badge (Creator, Moderator, Speaker, Listener), microphone state, connection
  state (this device / direct P2P link / relay tree), level meter and active-speaker ring/equalizer. Active speakers are
  detected from actual PCM audio energy (RMS dBFS with smoothing, 80 ms attack timed by received frame audio duration so async-decrypt/main-thread bursts cannot starve it, 450 ms release and dual thresholds), never
  from microphone activation alone; multiple simultaneous speakers work independently. Large rooms paginate (12 cards
  per page), and existing `.audio-participant[data-pubkey][data-role][data-speaking]` hooks remain intact alongside
  `data-mic`/`data-connection`.
- **Optional conversation recording → real MP4** — creator/moderators (per room `recordingPolicy`: host and moderators,
  host only, or disabled) can record the whole conversation: local microphone frames plus every decrypted remote PCM
  stream are mixed locally through an isolated gain/compressor/limiter Web Audio graph (no duplication, feedback loop or
  clipping; live audio path untouched). The recorder announces `recording-start`/`recording-stop` kind-1075 control
  events so every participant sees a visible indicator and gets notified; moderators can stop an announced recording.
  Video is a branded 1280×720 @ 15 fps canvas composition (participant cards, active-speaker highlight, REC timer) encoded
  with native `MediaRecorder` using an explicitly supported MP4 MIME (`video/mp4;codecs=avc1.42E01E,opus` preferred,
  H.264 + Opus fallback candidates) — never WebM renamed as `.mp4`. Output is validated for an ISO-BMFF `ftyp` header,
  verified in e2e with `ffprobe`, previewed in-page and can be downloaded (browser anchor or Android native chunked download
  bridge), shared via `navigator.share` when supported, deleted, or kept in local IndexedDB history (up to 12 recordings,
  survives reloads and works offline). Unsupported browsers show honest errors and a disabled Record button.
- **Password-protected speaking security** — speaking passwords are never stored or published. A fresh 16-byte salt
  and PBKDF2-SHA-256 (default 210,000 iterations) derive a secp256k1 key; only the salt/iterations/compressed public
  key are published in kind-30079 audio metadata. A listener's request carries a canonical signature over
  conversation/request/requester/timestamp verified with the public key; changing policy/password increments
  `authVersion`, invalidating old grants, and signed kind-1075 control events enforce role/replay/revocation rules.
- **Decentralized encrypted P2P audio relay tree** — instead of a full mesh or central SFU, participants form a
  dynamically balanced multi-hop tree from ephemeral presence/health/load metrics. Peers forward encrypted audio only
  to parent/children neighbors, detect duplicates/loops with stream ids + sequence replay windows and TTL, rebalance
  overloaded/unhealthy nodes, and automatically re-root/reparent/reconnect when a relay disappears. Audio frames are
  16 kHz mono PCM encrypted AES-256-GCM end-to-end using a conversation key exchanged only in NIP-04 encrypted
  ephemeral kind-20069 signals; relay peers forward ciphertext without being able to decrypt it.
- **Product catalog across all stores** — a dedicated **Products** tab aggregates every product from every public
  store and every private store unlocked in this browser. Full-text search covers product names/descriptions,
  categories, store names/npubs and location labels; category chips group results; sorting switches between **Most
  recent** (`product.createdAt`, falling back to store update time) and **Nearest to me** (haversine distance from a
  reference location). Reference location comes from browser geolocation (**Use my location**) or manual lat/lng and
  persists locally (`nw.v1.geo.user`). Products from stores without a GPS location are listed after located stores.
  Each product card has **View store** and **More details** buttons; the details modal shows the full image gallery,
  description, fiat/BTC/sats pricing, store info and an **Add to cart** action (plus report and view-store shortcuts).
  The JS API exposes `stores.products(options)` and `stores.categories(query?)`.
- **Hierarchical, extensible categories** — 15 top-level categories (Food & Beverages, Electronics, Clothing &
  Fashion, Home & Garden, Health & Beauty, Vehicles & Transport, Books & Education, Entertainment, Sports & Outdoors,
  Services, Digital Products, Software, Art & Collectibles, Industrial & Business, Other) with nested subcategories,
  stable IDs independent of labels, translations, descriptions/icons and unlimited practical nesting (depth-bounded).
  Categories are managed without code changes via signed kind-30074 events; products carry a primary category plus
  optional additional categories (`categoryIds`) and category tags, unknown categories from other clients are
  preserved safely, and category browsing/filtering is hierarchy-aware (parent filter includes descendants).
- **Product versioning, deprecation & moderation** — products carry schema v2 version metadata
  (`schemaVersion`, monotonic `productVersion`, `status`, `updatedAt/deprecatedAt`). Deprecated products are filtered
  out of catalogue/storefront/cart/checkout; removing or replacing products publishes NIP-09 deletion requests for
  superseded store events (best-effort). The store editor supports deprecating/restoring products and a single
  “Remove old products & request Nostr deletion” action. A multilingual European banned-word list (crime, drugs,
  weapons, prostitution, contraband) blocks publication of matching products: the store is signed and saved only in
  local shadow storage on the seller's device while the UI reports a normal save; nothing reaches Nostr relays,
  other clients, catalogue or checkout.
- **OpenStreetMap store locations** — Stores can publish an
  optional arbitrary GPS `location { lat, lng, label }`, set in the store editor on an interactive **OpenStreetMap**
  (Leaflet) map: click the map or drag the marker, search a place/address via Nominatim, use browser geolocation, or
  type coordinates manually. Store detail renders the saved point on an OSM map with an “Open in OSM” link, and store
  cards show the location label/coordinates. Public store locations are public relay data; private stores encrypt them
  with the catalog.
- **Live location sharing in chat (both peers)** — in any Messenger thread, either peer (or both simultaneously) can
  click **Share Your Location**. The browser watches geolocation and streams encrypted NIP-04 `live-location` DMs
  (`{ lat, lng, accuracy, label, active, updatedAt, sessionId }`); the chat shows one updating OpenStreetMap card per
  sender/session, with coordinates, accuracy, timestamp and a **Stop sharing** control. Updates are throttled by
  distance/time (`?locMs=`, default 5 s) plus a heartbeat, and stopping sends `active: false`. Programmatic
  `location.start/stop/sharing` and `messenger.sendLocation/stopLocation` APIs are available. The same real-time map
  cards also work in **Pub Chat** for the Pub Host and guests via `chat-location` WebRTC data-channel frames (no Nostr
  events or relay metadata; host relays guest updates to others in duplex/relay modes) with the **Share location**
  button in Pub Chat and `room.sendLocation` / `session.sendLocation` handles.
- **Open a Pub (create P2P WebRTC offers)** for **data / video / audio** with freely combinable capabilities: video, audio and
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
  client-side hides by all Nostr Pub clients. These legacy public reports remain supported and are aggregated in the
  unified Moderation dashboard alongside sealed platform reports. API: `reports.list / categories / config / submit /
  isStoreHidden / isProductHidden / hiddenStores / reportCount`.
- **Owner store & product editing** — a store can contain multiple products. The creator identity sees
  **Edit my store / Edit store**, per-product **Edit product** and **Add product** controls; the editor preloads
  store details, all products and their relayed images, lets the owner change names/categories/prices/descriptions/
  images, optional stock and shipping, availability, add or remove products, and saves by republishing the same
  addressable `kind 30070` event with a newer `created_at` (deleted images use kind-5 deletion). The store editor
  ignores backdrop clicks so in-progress edits are not discarded; use Cancel or the close button to leave. Editing
  from a browser without a local draft re-fetches the published images before saving. Non-owners only see **Add to
  cart** and cannot edit or replace the store.
- **Persistent multi-seller shopping cart** — product cards/store pages/detail modal have **Add to cart** with clear
  feedback. The cart supports product images/names/sellers, variants, quantities (validated 1–999 and against stock),
  integer-based subtotals/shipping/totals, remove/clear, continue shopping and a cart count badge. It persists locally
  per identity and syncs across devices via a self-addressed NIP-04-encrypted kind-30078 event. Checkout validates live
  prices/availability/currency; items are grouped into independent seller orders (never one shared escrow). The legacy
  `kind 30072` cart lock API remains available for backward compatibility.
- **Checkout & immutable orders** — a 4-step checkout (Review → Delivery → Bitcoin escrow & arbitrator → Confirm)
  collects encrypted shipping details, selects a verified independent arbitrator (signed kind-30075 profiles), shows
  disclosed arbitrator fees and creates one immutable SHA-256-hashed order snapshot per seller/currency, sent to the
  seller as an encrypted NIP-04 DM (`order-snapshot`). Later seller price changes cannot alter an order. Buyer and
  seller dashboards (`Orders` tab) show order details, fulfilment/shipping updates, disputes and a chronological
  timeline distinguishing application, Nostr coordination, Bitcoin transactions, blockchain confirmations, user
  actions and arbitrator decisions.
- **Non-custodial 2-of-3 Bitcoin on-chain escrow** — marketplace escrow is native SegWit P2WSH multisig
  `OP_2 <buyer> <seller> <arbitrator> OP_3 OP_CHECKMULTISIG` (`wsh(multi(2,...))`, BIP174 PSBTs, no Lightning escrow,
  no custodian). Buyer, seller and arbitrator each control their own key (derived locally from their Nostr key or an
  external payout/refund address); any two can release/refund, no single participant or operator can spend. Seller and
  arbitrator co-sign the kind-30073 v2 contract; buyer funds the escrow address; funding is only published after the
  chain client verifies output script, amount and required confirmations; release/refund PSBTs are validated by every
  co-signer for exact UTXO, script, outputs, miner fee and disclosed arbitrator fee output before signing/finalizing/
  broadcasting (broadcast verifies the returned txid). Legacy 2-of-2 v1 contracts remain readable. The recovery matrix
  is explicit: buyer/seller+arbitrator resolve when one party disappears; buyer+seller cooperate if the arbitrator
  disappears; if two participants disappear funds remain unspent (no unilateral timelock recovery is claimed).
- **Real-time payment tracking & decentralised arbitration** — `PaymentTrackingCard` shows amount/BTC/fiat, deposit
  address, txid + explorer link, confirmations/required threshold, all 20 payment states, release/refund txids, network,
  providers, consistency/staleness and last update time. Tracking polls independent Esplora providers (mempool.space +
  Blockstream by default, custom `?btcApi=`), cross-checks tx data, handles failover, retries/backoff, browser
  online/visibility recovery, duplicate/out-of-order updates, reorgs, stale data and outages; Nostr claims never mark
  payments funded/released. Disputes share evidence only inside encrypted NIP-04 DMs (hashed attachments, no public
  evidence); arbitrators accept disputes and publish minimal kind-1074 decisions executed by 2-of-3 on-chain signatures.
  Arbitrator profiles (kind 30075) and signed reviews (kind 30076) form a permissionless directory with transparent
  flat/percentage fees.
- **Nostr social feed, media, discussion groups & radio** — `Social` tab publishes standard kind-1 posts/replies with
  NIP-10 tags, images/standard media and music/podcast attachments (Blossom/NIP-92 or chunked hash-verified kind-30077
  events; playback reconstructs and SHA-256-verifies chunked media). A post author can create a private P2P discussion
  room whose random password is embedded only in the post-linked announcement, and can go live with microphone
  streaming as a WebRTC broadcast Radio Station / Podcast announced in the feed. Legacy Nostr Pub announcements remain
  readable; proprietary P2P/marketplace/media-chunk events still carry the configurable app hashtag.
- **Nostr Messenger tab** — a complete messenger UI on standard Nostr. Contacts/follows are the canonical NIP-02
  kind-3 list (shared with the Social Following feed; legacy local contacts migrate on load). New text/file DMs
  default to **NIP-17** private DMs: an unsigned kind-14 text or kind-15 file rumor is sealed (kind 13) with NIP-44
  and gift-wrapped (kind 1059) separately to each recipient and to the sender, with the sender copy displayed in the
  local thread. DM relay routing uses the recipient's kind-10050 DM relay list when present, falling back to configured
  write relays. Legacy **NIP-04** kind-4 messages and NIP-44 kind-4 DMs remain decrypted and shown alongside NIP-17
  messages (`transport: 'nip17' | 'nip4'`), and structured app control messages (room/call invites, call signals,
  escrow requests, order/dispute coordination, live location) continue over the legacy NIP-04 transport for backwards
  compatibility. The UI supports replies, copy, load-older fetch, NIP-17 file attachments (via configured Blossom),
  unread/read state, cached profiles/avatars, sent/sending/failed status and live-location map cards.
- **Identity, signer & relay interoperability** — standard NIP-07 browser-extension signer connection (explicit user
  action, async public-event signing and NIP-42 relay auth) plus NIP-49 `ncryptsec1…` encrypted key export/import
  (explicit password) while preserving the local identity and never logging private key material. The relay manager
  stores per-relay read/write/enabled permissions, tests connectivity/latency, refreshes NIP-11 relay information,
  shows runtime/auth state and publishes NIP-65 kind-10002 relay lists (unknown tags preserved) plus NIP-17 kind-10050
  DM relay lists. NIP-42 AUTH events are signed automatically when a relay challenges through the NIP-42-capable pool
  hook. NIP-17/NIP-44 encryption, legacy DM encryption, NIP-49 export and marketplace/Dating/Dating-proof key
  derivation still require the local identity key; NIP-07 currently signs public events only.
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
- **Private Pub invitations with generated strong passwords** — in any Messenger thread, **Invite to the Pub**
  creates a password-protected Private Pub (or reuses the Private Pub you are already hosting) with a generated
  24-character strong password (`crypto.getRandomValues`, 64-char unambiguous alphabet) and sends the invite as
  structured JSON inside a NIP-04 encrypted DM. The buyer clicks **Join private room** in the invitation card; their
  browser decrypts the host's private offer with the invite password and joins. The password never appears in plaintext
  on relays. **Private Pubs are invite-only and never shown in Pubs Open Now** — the P2P feed, `offers.list()` and
  `offers.rooms()` expose Public Pubs only (hidden Private Pubs remain resolvable by their invitation room key).
- **Public seller Pubs under the store name** — sellers can open a Public Pub linked to their store from the store
  page (`storeId` + `store-room` tags on the public kind-30069 offers, Pub Host name = store name). The Pub is listed in
  Pubs Open Now and pinned on the store detail with an **Enter the Pub** button, even for password-encrypted stores
  (store ids are derived from pubkeys). Viewers enter like any Public Pub — no password.
- **Public Pubs or Private Pubs** — Private Pubs encrypt offers, answers and renegotiation signals with
  **AES-256-GCM** using a key derived from the Pub password via **PBKDF2-SHA-256** (210,000 iterations).
  Private offers leak no title, mode, capabilities, Pub Host name or guest name, and Private Pubs are **not listed in
  Pubs Open Now** (invite-only through Messenger or a known room key + password).
- **Nostr-native signaling** — proprietary WebRTC/marketplace/media-chunk events are tagged with the app hashtag
  (default `#nostr-pub`, configurable) and a protocol marker, so they stay isolated through standard Nostr `#t`
  filters. Standard social reads (Subscriptions/Global kind-1 notes, kind-0 profiles, kind-3 follows, legacy kind-4 DMs,
  NIP-17 kind-1059 gift wraps, NIP-51 lists, NIP-23 articles, NIP-65/10050 relay lists) do **not** require or filter on
  the app hashtag; published kind-1/kind-3 social events still include a legacy `t` tag for Nostr Pub compatibility,
  which other clients may ignore.
- **Live "Pubs Open Now" feed** — public WebRTC Pubs only (Private Pubs are hidden/invite-only): one card per public
  Pub, grouping all of its open single-use offer slots (slot count, media/mode badges, expiry countdown, search and
  filters). Entering a Pub picks an open slot and automatically retries another slot if someone else takes it first.
  Public seller Pubs appear here under the seller/store name; private seller/invite Pubs never appear.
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
- **Three Pub modes**:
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
  reuses it; importing an existing `nsec1…` (or 64-char hex) key or a NIP-49 `ncryptsec1…` key is supported in
  Settings and via the API. NIP-07 can be connected explicitly to sign standard public events; disconnecting restores
  the preserved local identity. Key export is only performed on explicit user/API action.
- **`window.NostrPub` API** — the UI is only a client of the same API (with `window.NostrHall` and `window.NostrWebRTC` aliases): open Pubs, enter offers, share tracks,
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
| `20069` | Signal | Ephemeral (20000–29999), forwarded not stored | Host / Guest / audio peers | P2P renegotiation offers/answers and (marker `nostr-audio-signal`, NIP-04 encrypted) audio WebRTC offer/answer + encrypted media-key exchange |
| `30079` | Audio room metadata | Parameterized replaceable (addressable), `d = conversationId` | Post creator / host | Post link, title, speaking policy, moderator list, `authVersion`, optional PBKDF2-derived password public-key verifier, donation config, live flag; never contains a password |
| `1075` | Audio control | Regular, stored | Listener / creator / moderators | Signed speak-request/cancel/grant/reject/revoke, moderator add/remove and participant-remove events; validated by role/reducer with replay and auth-version checks |
| `20070` | Audio presence | Ephemeral (20000–29999), forwarded not stored | Audio participants | Ephemeral join/leave heartbeat + coarse health/load/max-children metrics for P2P audio tree assignment/failover |
| `30080` | Donation config / request | Parameterized replaceable (addressable), `d = cfg_<postId>` or `donationId` | Post author / donor | Public post-linked Bitcoin donation configuration or request (`address`, `network`, integer `amountSats`, optional `txid` proof); confirmation status is derived only from chain verification |
| `5`     | Delete | NIP-09 deletion request (author-signed only) | Author | Standard `e` / `a` / `k` tags (author-checked client/relay side); legacy Nostr Pub deletions may also include `t <hashtag>`, while standard social deletions work without it |
| `30070` | Store  | Parameterized replaceable (addressable), `d = storeId` (`store-<pubkey16>`) | Seller | Store payload (products with `category` + `createdAt`, fiat prices, BTC payment LNURL/address, optional GPS `location {lat,lng,label?}`). Plaintext JSON for public stores or AES-256-GCM envelope for private stores; replaced on save, deleted via kind 5 |
| `30071` | Store image | Parameterized replaceable (addressable), `d = imageId` | Seller | One compressed image data URL per event (`{v,type,imageId,mime,dataUrl}`), encrypted when the store is private; fetched on demand by author + `#d`; unreferenced images deleted |
| `30072` | Order | Parameterized replaceable (addressable), `d = orderId` | Buyer | Buyer-authored order `{orderId, storeId, storePubkey, productId, status: 'locked'|'paid', buyerName, timestamps}` with `p storePubkey` and `a 30070:...`; status `locked` means in-cart (no exclusive reservation), buyer replaces to mark paid, deletes to remove |
| `0` | Profile metadata | Replaceable (NIP-01/NIP-24) | Identity owner | Standard JSON profile fields (`name`, `display_name`, `about`, `picture`, `banner`, `website`, `nip05`, `lud16`/`lud06`); URL/field sanitization; ingested with newest-version semantics and cached locally |
| `1` | Social note / reply | Regular, stored | Any author | Plaintext NIP-01 body readable by other clients; optional Nostr Pub tags (`title`, `media`, `music`, `room`, `donation`, `imeta`, NIP-10 `e`/`p`); reads never require the app hashtag |
| `3` | Contacts / follows | Replaceable (NIP-02), one per author | Identity owner | Canonical NIP-02 `p` tags (optional petname in 4th element) used by both Following feed and Messenger contacts; unknown tags and relay-map `content` preserved on update. Published events keep a legacy app `t` tag for Nostr Pub compatibility; reads do not require it |
| `4` | Legacy direct message | Regular, stored (NIP-04 or NIP-44) | Sender | `p` recipient; legacy NIP-04 AES-256-CBC (`?iv=`) and legacy NIP-44 kind-4 messages decrypted without requiring the app hashtag. Plain text or structured Nostr Pub control JSON (`room-invite` incl. call purpose/media, `call-signal`, `escrow-request`, `order-snapshot`/`order-update`/`dispute-message`, `live-location`); new ordinary text/file DMs use NIP-17 instead |
| `6` / `16` | Repost / generic repost | Regular, stored (NIP-18) | Reposter | `e` target, optional `p` target author, `k` target kind; kind 6 for kind-1 notes and kind 16 for other kinds; unrepost publishes NIP-09 |
| `7` | Reaction | Regular, stored (NIP-25) | Any reactor | `e` target, `p` target author, `k` target kind; content `+`, `-` or emoji; later reaction from the same author replaces the earlier one in summaries; removal publishes NIP-09 |
| `13` / `14` / `15` | NIP-59 seal / NIP-17 rumor / file message | Inner events (rumor unsigned; seal signed) | Sender | Rumor kind 14 text or kind 15 file message (`p` recipients, optional `e` reply, `subject`, file `url`/`file-type`/`x`/`size`/`dim`/`blurhash`/encryption metadata) sealed with NIP-44 and gift-wrapped |
| `1059` | NIP-17/NIP-59 gift wrap | Regular, stored | Ephemeral random wrap key | Gift wrap addressed to recipient and sender copy (`p` tag, NIP-44 encrypted seal, NIP-59 timestamp randomization); relays store ciphertext only; DM subscription uses kind 1059 `#p` and kind-10050 relay routing with configured-relay fallback |
| `9734` / `9735` | NIP-57 zap request / receipt | Request signed locally; receipt regular, stored | Zapper / LNURL provider | Kind-9734 request (`p` recipient, `amount` msats, optional `e`, `a`, `relays`, `lnurl`, comment); kind-9735 receipt validated against embedded signed request, bolt11 amount, target/author tags and LNURL `nostrPubkey`; confirmed sats shown only from valid receipts |
| `10000` | NIP-51 mute list | Replaceable | Identity owner | Public `p`/`e`/`t`/`word` entries plus optional NIP-44 self-encrypted private entries (standard JSON tag arrays; legacy NIP-04 forms readable); unknown tags preserved |
| `10001` | NIP-51 pinned notes | Replaceable | Identity owner | `e` tags for own pinned notes; unknown tags preserved |
| `10002` | NIP-65 relay list metadata | Replaceable | Identity owner | `r` tags with optional `read`/`write` markers; unknown tags preserved; discovered read relays merged into Following feed within bounds |
| `10003` | NIP-51 bookmarks | Replaceable | Identity owner | `e` event ids and `a` address tags; optional private entries; unknown tags preserved |
| `10050` | NIP-17 DM relay list | Replaceable | Identity owner | `relay` (also accepts `r`) tags for NIP-17 DM inbox routing |
| `22242` | NIP-42 relay AUTH | Ephemeral-style, sent only on challenge | Identity owner | `relay` + `challenge` tags, signed synchronously or via NIP-07 when a relay requests authentication |
| `27235` | NIP-98 HTTP auth | Sent in `Authorization: Nostr <base64>` | Identity owner | `u` URL, `method`, optional `payload` SHA-256 (Blossom PUT uploads) |
| `30000` | NIP-51 custom list | Addressable, `d = identifier` | Identity owner | `name`/`description` plus public `p`/`e`/`t`/`a` entries and optional private encrypted entries; deletion via NIP-09 `a` tag |
| `30023` | NIP-23 long-form article | Addressable, `d = identifier` | Author | `title`, `summary`, `image`, `published_at`, `t` hashtags, `client`; plaintext content; edit republishes newer version and delete publishes NIP-09 address deletion |
| `30073` | Escrow contract | Parameterized replaceable (addressable), `d = orderId` | Buyer, seller & arbitrator | v2 marketplace contract: identical 2-of-3 P2WSH multisig terms (`OP_2 <buyer> <seller> <arbitrator> OP_3 OP_CHECKMULTISIG`) signed by buyer, seller and independent arbitrator; includes keys, escrow address/witness script, payout/refund/arbitrator addresses, fiat + sats amount, miner fee, disclosed arbitrator fee, confirmation target, order terms hash and network. Active only when all required signed events match exactly. Legacy v1 2-of-2 contracts remain readable |
| `1074` | Escrow action | Regular, stored (immutable) | Buyer, seller or arbitrator | Signed JSON transition: `funded`, `delivered`, `release-psbt`, `released`, `refund-psbt`, `refunded`, `cancelled`, `disputed`, `arbitration-accepted`, `arbitration-decision`. Tags `nostr-escrow` + `nostr-escrow-action`, `order <orderId>`, `p` participants; clients fold validated actions over the co-signed contract with strict role rules |
| `30074` | Category | Parameterized replaceable (addressable), `d = categoryId` | Any publisher | Hierarchical category definition `{v:1,type:'market-category',category:{id,parentId,name,translations?,description?,icon?}}`; merged into the client category registry |
| `30075` | Arbitrator profile | Parameterized replaceable, `d = arbitrator pubkey` | Arbitrator | Self-signed profile with Bitcoin pubkey, payout address, supported networks and transparent flat/percent fee policy |
| `30076` | Arbitrator review | Regular, stored | Buyer/seller reviewer | Signed rating 1–5 per order with optional outcome/comment; never self-review |
| `30077` | Social media chunk | Parameterized replaceable, `d = mediaId-pN` | Post author | Chunked image/audio data URL with MIME/size/total/sha256 metadata; reconstructed and hash-verified on fetch |
| `30078` | Encrypted cart sync | Parameterized replaceable, `d = nostr-hall-cart-v2` | Identity owner | NIP-04 self-encrypted cart state for cross-device sync (relays see only ciphertext) |
| `5` | Delete | NIP-09 deletion request | Author | Also used to request deletion of superseded store versions/images when products are removed, deprecated or replaced |
| `1984` | Report | Regular, stored (immutable, NIP-56) | Any non-owner reporter | Marketplace moderation report: `t hashtag` + `t nostr-hall-report`, `p seller`, `e storeEventId`, `a 30070:<seller>:<storeId>`, `report spam\|other`, `category spam\|unavailable\|seller_inactive\|other`, optional `product <productId>` and ≤500-char note. Clients aggregate unique reporters and hide reported stores/products; only the author can delete an event from relays |
| `30094` | Sealed platform/Dating report envelope | Parameterized replaceable (addressable), `d = reportId` | Reporter | AES-256-GCM envelope with key NIP-44-wrapped to active moderators/roots with relevant scope (and configured roots); payload is `platform-report` (post/product/store/profile with category, description, context, optional encrypted evidence refs) or `dating-report` (Dating target, selected messages, evidence refs). No target `p` tag; reporter/evidence content hidden from target |
| `30095` | Unified governance registry | Addressable (`d = dating-governance` in root mode; per-sequence `d = dating-governance:<sequence>` in rootless chain mode) | Configured governance root, or active governance-scope moderator in rootless mode; sequence-1 `bootstrap:true` self-appointment when roots are empty | Signed moderator registry with scoped entries (`posts/products/stores/profiles/dating/escrow/disputes/governance`), add/remove/suspend timestamps, sequence and optional `bootstrap` marker; legacy entries without scopes are Dating-only |
| `30097` | Sealed moderator note | Addressable (`d = noteId`) | Moderator | Sealed internal case note to active moderators/roots; never shown to reporter/target |
| `30098` | Encrypted evidence chunk | Addressable (`d = blobId-pN`) | Reporter/appellant | AES-256-GCM encrypted evidence blob chunk with 180-day NIP-40 `expiration` retention tag |
| `30099` | Sealed appeal envelope | Addressable (`d = appealId`) | Appellant | Sealed appeal payload with explanation/evidence refs; formal platform profile decisions and Dating appeals |
| `1076` | Moderation action | Regular, stored (immutable) | Active scoped moderator/root | Signed audit/enforcement action: ordinary 1-of-N post/product/store/profile/Dating decisions, store-scoped publishing bans, assignments/notes status changes, governance role changes, and `ceil(N/2)` escrow/dispute quorum approvals (eligible set/threshold recalculated on eligibility changes) |
| `30100` | Game lobby | Parameterized replaceable (addressable), `d = gameId` | Creator | Immutable core game metadata `{v:1,protocol:'nostr-pub-games/1',type:'game-lobby',gameType,title,creator,ruleset,rulesetVersion,visibility,minPlayers,maxPlayers,spectatorPolicy,timeControl,rematchOf,swapSides,createdAt,expiresAt}`; markers `nostr-pub-games`, `nostr-pub-game-lobby`, `game-<type>`; roster/state are derived from signed actions, never mutated by lobby replacement |
| `1080` | Game action | Regular, stored (immutable) | Acting player/spectator | Signed action `{actionType,actionId,seq,prevEventId,prevStateHash,actor,payload,stateHash,boardHash,createdAt}` tagged `g <gameId>`, `e <lobbyEventId>`, markers `nostr-pub-games`/`nostr-pub-game-action`; deterministic chain replay, hash verification, lowest-event-ID conflict resolution; actions cover join/ready/move/deal/play/coin-commit/coin-guess/atomic-coin-reveal/draw/resign/spectator/cancel |
| `1081` | Game invitation rumor | Inner NIP-59 rumor inside kind-13 seal + kind-1059 gift wrap | Inviter/responder | Encrypted `game-invite`/`game-invite-response` payloads with game metadata, inviter/recipient, optional message and expiry; never published in clear; private joins require invitation ID |
| `1082` | Game private rumor | Inner NIP-59 rumor inside kind-13 seal + kind-1059 gift wrap | Sueca dealer / active Moedinha players | Encrypted `sueca-hand` (deal/seat/root/10 card IDs + salts) delivered only to owner; `moedinha-coin-secret` self-wrap (coin choice/nonce), `moedinha-guess` to active participants only (unique unavailable totals), `moedinha-disclosure` to active participants during reveal phase; public events expose only salted commitments until the single atomic reveal |


Proprietary WebRTC, marketplace and chunked-media events carry `["t", "<hashtag>"]` and a marker tag
(`webrtc-offer`, `webrtc-answer`, `webrtc-signal`, `nostr-store`, `nostr-store-image`, `nostr-store-order`;
private variants add `webrtc-private` / `nostr-store-private`). Public offers also add `webrtc-public`,
`mode-<mode>`, `subject <title>`; public store-linked rooms add `store-room` as a `t` tag and `["store", storeId]`
while the offer payload carries the optional `storeId`. Standard social feeds and interactions are read without the
app hashtag: Global/Following notes, kind-0 profiles, kind-3 follows, legacy kind-4 DMs, NIP-17 kind-1059 gift wraps,
NIP-51 lists, NIP-23 articles, NIP-65/NIP-10050 relay lists, NIP-25 reactions and NIP-18 reposts use their standard
NIP filters. Nostr Pub still publishes a legacy `t` tag on kind-1/kind-3 social events for compatibility with older
Nostr Pub clients. Legacy NIP-04 structured DMs keep the `nostr-dm` marker and hashtag; NIP-17 gift wraps do not. Private stores encrypt their payload and images; private offers hide their title, mode, capabilities and host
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
`window.NostrPub` (`window.NostrHall` / `window.NostrWebRTC`) methods, and its live console can call `fx.get()`, `stores.list()`,
`stores.cart()`, `stores.products()`, `location.sharing()`, `escrow.records()` and `messenger` conversations directly.

### Pub modes

| Mode | Guests can send | Pub Host behavior |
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

## JavaScript API (`window.NostrPub` / `window.NostrHall` / `window.NostrWebRTC`)

```js
// Host
const pub = await NostrPub.room.create({
  title: 'Standup', mode: 'duplex', caps: { audio: true, video: true },
  isPrivate: false, poolSize: 3, hostName: 'Alice',
})
await pub.share('cam')
pub.on('chat', (m) => console.log(m.from, m.text))

// Host file system (stored in localStorage)
const docs = pub.createFolder(null, 'Documents')
const { accepted } = await pub.addFiles([new File(['hello'], 'notes.txt', { type: 'text/plain' })], docs.id)
pub.renameNode(accepted[0].id, 'notes-v1.txt')
pub.setNodeShared(docs.id, false)          // hide folder + subtree from guests
pub.setNodeShared(docs.id, true)           // share again
// room.moveNode / room.deleteNode / room.setAllShared / snapshot().filesystem

// Guest — offers.rooms() groups public rooms (private rooms are invite-only and hidden)
const openPub = NostrPub.offers.rooms().find((r) => !r.isMine)
const session = await NostrPub.joinRoom(openPub.key, {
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
const saved = await NostrPub.stores.save({
  payload: {
    v: 1, type: 'store', storeId: 'store-' + NostrPub.identity.getPublicKey().slice(0, 16),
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
const nearest = NostrPub.stores.products({ query: 'hub', category: 'Electronics', sort: 'distance', lat: 52.52, lng: 13.405 })
console.log(nearest[0]?.distanceKm, NostrPub.stores.categories())
const fx = NostrPub.fx.convert(49.9, 'EUR')          // { btc, sats, fiatLabel, btcLabel, satsLabel }

// Community reports & moderation (NIP-56 kind 1984)
await NostrPub.reports.submit(saved.address, { category: 'spam', note: 'Duplicate spam store' })
await NostrPub.reports.submit(saved.address, { productId: 'prd-1', category: 'unavailable', note: 'Sold out' })
await NostrPub.reports.submit(saved.address, { category: 'seller_inactive', note: 'Seller never updates' })
console.log(NostrPub.reports.config())               // { reportThreshold: 2, staleDays: 30 }
console.log(NostrPub.reports.isStoreHidden(saved.address), NostrPub.reports.hiddenStores())

// Unified moderation & governance (1-of-N ordinary; ceil(N/2) escrow/dispute quorum)
NostrPub.moderation.configureGovernanceRoots([rootPubkey])
// await NostrPub.moderation.bootstrapFirstModerator()                    // root setup or explicit rootless
// await NostrPub.moderation.addModerator(moderatorPubkey, ['posts', 'products'])
const modStatus = NostrPub.moderation.status()                          // { setupMode, bootstrapAuthority, myScopes, ... }
await NostrPub.moderation.submitReport({
  targetType: 'profile', targetId: otherPubkey, category: 'harassment',
  description: 'Confidential report', evidenceFiles: [],
})
const caseList = await NostrPub.moderation.cases({ open: true })       // moderator-only
await NostrPub.moderation.rejectPost(post.eventId, 'policy reason')    // any one posts-scoped moderator
await NostrPub.moderation.editProduct(saved.address, 'prd-1', { name: 'Corrected name' }, 'audited correction')
await NostrPub.moderation.banStorePublisher(otherPubkey, saved.address, { reason: 'prohibited listings', durationHours: 72 })
console.log(NostrPub.moderation.disputeQuorum(orderId).requiredApprovals) // ceil(N/2)
await NostrPub.moderation.approveDispute(orderId, 'release', 'reason')   // eligible disputes moderator

const order = await NostrPub.stores.lock(saved.address, 'prd-1', 'Bob')  // status 'locked'
await NostrPub.stores.setOrderStatus(order.orderId, 'paid')              // buyer marks paid after sending BTC
NostrPub.stores.cart()                                                   // locked + paid items with payment details
await NostrPub.stores.removeOrder(order.orderId)                         // cancel lock / clear completed order

// Messenger, your mates & Private Pub invitations
await NostrPub.messenger.addContact('npub1…', 'Bob Buyer')              // kind 3 contact list
await NostrPub.messenger.sendMessage('npub1…', 'Your order is ready')    // NIP-17 default (kind 1059 wraps)
await NostrPub.messenger.sendMessage('npub1…', 'legacy text', { transport: 'nip4' }) // explicit legacy NIP-04 kind 4
const { invite } = await NostrPub.messenger.inviteToRoom('npub1…', { title: 'Order handoff', poolSize: 2 })
// invite contains a generated 24-char strong password; sent encrypted inside the DM.
// Mate: await NostrPub.messenger.acceptInvite(invite) enters the Private Pub.

// Live location sharing in Messenger chat (both peers can share at once):
const loc = await NostrPub.location.start('npub1…', { label: 'Delivery' }) // watchPosition -> encrypted DMs
await NostrPub.location.stop('npub1…')
await NostrPub.messenger.sendLocation('npub1…', { sessionId: 'loc-van1234', lat: 52.52, lng: 13.405, accuracy: 12 })
await NostrPub.messenger.stopLocation('npub1…', 'loc-van1234')

// Call mode: call a Nostr contact with a generated strong password sent via encrypted DM
const call = await NostrPub.calls.start('npub1…', { media: 'video' })   // 'video' | 'audio'
// The online contact's incoming call screen opens automatically; on the recipient page:
//   const callSession = await NostrPub.calls.accept()   // joins the hidden private room
//   await NostrPub.calls.decline()                      // sends encrypted declined signal
// Caller/recipient hang up: await NostrPub.calls.hangup()
console.log(call.phase, call.direction, call.invite?.purpose) // 'outgoing', 'outgoing', 'call'

// Marketplace 2-of-3 checkout: cart -> immutable per-seller order snapshots
await NostrPub.cart.add({ storeAddress: saved.address, productId: 'prd-api', quantity: 2 })
const totals = NostrPub.cart.totals()               // integer minor units + integer sats
const { orders } = await NostrPub.orders.checkout({
  buyerName: 'Buyer', shipping: null, arbitrator: profile, network: 'testnet',
  confirmationTarget: 1, minerFeeSats: 1000,
})
const orderId = orders[0].orderId
// Seller accepts the order -> kind-30073 v2 2-of-3 contract; buyer + arbitrator co-sign:
await NostrPub.escrow.acceptOrder(orderId, { payoutAddress: 'tb1q…seller payout…' })
await NostrPub.escrow.sign(orderId)
await NostrPub.escrow.verifyDeposit(orderId)         // read-only chain verification (confirmations)
await NostrPub.escrow.confirmFunding(orderId)        // chain-verified, publishes funded
await NostrPub.escrow.markDelivered(orderId)         // seller marks delivered
await NostrPub.escrow.createRelease(orderId)         // buyer signs release PSBT
await NostrPub.escrow.finalizeRelease(orderId)       // second participant co-signs/broadcasts
// Dispute: await NostrPub.disputes.open(orderId, 'damaged', 'private details')
// Arbitrator: await NostrPub.disputes.accept(orderId); await NostrPub.disputes.decide(orderId, 'refund')
console.log(totals.totalSats, orderId)

// Social: interoperable feeds, search, profiles, interactions, lists, articles and zaps
console.log(NostrPub.social.activeFeed(), NostrPub.social.globalFeed(), NostrPub.social.followingFeed())
const post = await NostrPub.social.publish({ title: 'Hello', body: 'Nostr post', images: [] })
await NostrPub.social.reply(post.eventId, { body: 'A reply' })
await NostrPub.social.react(post.eventId, '🔥', { targetAuthor: post.payload.authorPubkey, targetKind: 1 })
await NostrPub.social.repost(post.eventId, { authorPubkey: post.payload.authorPubkey, kind: 1 })
await NostrPub.lists.bookmark(post.eventId)                         // NIP-51 kind 10003
await NostrPub.profile.follow(post.payload.authorPubkey, 'Alice')   // canonical NIP-02 kind 3
const found = await NostrPub.search.query('interoperable relays')   // NIP-50 when advertised + local fallback
const article = await NostrPub.articles.publish({ title: 'Hello', content: 'Long-form body' }) // NIP-23
const zap = await NostrPub.zaps.createInvoice({ recipientPubkey: post.payload.authorPubkey, amountSats: 21, eventId: post.eventId })

// Nostr-native games: lobby, invites, moves, Sueca hands and private Moedinha coins/guesses/atomic reveal over relays
const chessGame = await NostrPub.games.createGame({
  gameType: 'chess', title: 'Friday chess', visibility: 'public', maxPlayers: 2,
  spectatorPolicy: 'allowed', timeControl: { initialMs: 300000, incrementMs: 0 },
})
await NostrPub.games.joinGame(chessGame.gameId)
await NostrPub.games.readyGame(chessGame.gameId, true)
await NostrPub.games.submitChessMove(chessGame.gameId, { from: 'e2', to: 'e4' })
console.log(NostrPub.games.getGameState(chessGame.gameId)?.lastStateHash)
const sueGame = await NostrPub.games.createGame({ gameType: 'sueca', title: 'Sueca night', maxPlayers: 4 })
await NostrPub.games.dealSueca(sueGame.gameId)                       // dealer only; clients receive encrypted hands
await NostrPub.games.submitSuecaCard(sueGame.gameId, NostrPub.games.suecaLegalCards(sueGame.gameId)[0])
const coinGame = await NostrPub.games.createGame({ gameType: 'moedinha', title: 'Moedinha', maxPlayers: 3 })
await NostrPub.games.coinCommit(coinGame.gameId, 2)                  // first round 1-3; later 0-3; self-wrapped secret + public commitment
await NostrPub.games.coinGuess(coinGame.gameId, 5)                   // private active-participant wraps + public salted commitment; unique
// After every active player commits both, clients exchange encrypted disclosures and publish one atomic reveal automatically:
await NostrPub.games.coinReveal(coinGame.gameId)                     // best-effort trigger; reveal verifies commitments/uniqueness
console.log(NostrPub.games.coinGuessAvailability(coinGame.gameId))   // taken totals (active participants only)
// Exact guessers secure next ranking place (1st, 2nd, ...); last two play first-to-3 final, winner penultimate/last
const sharedResult = await NostrPub.games.shareResult(coinGame.gameId) // share complete final ranking through Nostr Social
await NostrPub.games.invitePlayer(chessGame.gameId, 'npub1…', { message: 'Come play' })
const { uri } = await NostrPub.games.shareToSocial(chessGame.gameId)
// Areas: listGames({view:'discover'|'global'|'following'|'mine'|'invitations'|'active'|'spectating'|'history'}),
// watchGame/unwatchGame, accept/decline/revokeInvitation, resign, requestRematch, getGameHistory, getRules

// Relays, signer & media interoperability
await NostrPub.relays.nip65.publish()                               // NIP-65 kind 10002
await NostrPub.relays.dm.publish(['wss://inbox.example'])           // NIP-17 kind 10050
const ncryptsec = NostrPub.identity.exportNcryptsec('passphrase')    // NIP-49, explicit consent
// await NostrPub.identity.connectNip07()                           // NIP-07 public-event signing
// await NostrPub.messenger.sendFileMessage('npub1…', {
//   url: 'https://blossom.example/<sha256>', mime: 'image/png', size: 1234,
// })
console.log(NostrPub.social.rootPosts().length, NostrPub.social.radioStations())

// Seller Public Pub under the store name (viewers enter with stores.joinPublicRoom(address, options))
const publicRoom = await NostrPub.stores.publishPublicRoom(saved.address, { title: 'Alice Gadgets · Live' })
```

Also available: `identity.getPublicKey() / getNpub() / exportNsec() / importKey(key)`,
`config.get() / set(patch)`, `offers.list() / rooms() / subscribe(cb) / refresh()`, `joinRoom(roomKey, options)`,
`join(offerId, options)`, `room.current()`, `session.current()`, `logs.list()`, `fx.get() / refresh() / convert()`,
`stores.list() / get() / payload() / unlock() / save() / remove() / products(options?) / categories(query?) /
categoryTree() / categoryFacets(query?) / deprecatedProducts(address) / legacyProducts(address) / pruneDeprecated(address) /
setProductStatus(address, productId, status) / orders() / cart() / lock() / setOrderStatus() / removeOrder() / publicRoom() /
publishPublicRoom() / joinPublicRoom()`,
`cart.items() / count() / add() / setQuantity() / remove() / clear() / totals() / validate() / syncNow() / loadRemote()`,
`orders.list() / buyer() / seller() / get() / checkout() / markShipped() / publishUpdate() / buildSnapshot() / normalizeSnapshot()`,
`payments.list() / get() / refresh() / pollAll() / register()`,
`arbitrators.list() / get() / refresh() / fetchProfile() / publishProfile() / submitReview() / reputation() / feeFor()`,
`disputes.list() / get() / forOrder() / open() / evidence() / message() / accept() / decide()`,
`social.posts() / rootPosts() / replies() / announcements() / radioStations() / discussionFor() / publish() / reply() /
fetchMedia() / publishDiscussion() / publishRadio() / endRadio() / refresh() / globalFeed() / followingFeed() /
activeFeed() / setActiveFeed(feed) / feedState() / loadOlder(feed?) / refreshGlobal() / refreshFollowing() / thread(eventId) /
loadEvent(eventId) / react(eventId, content, opts?) / removeReaction(eventId) / reactionSummary(eventId) / reactions(eventId) /
repost(eventId, opts?) / unrepost(eventId) / repostSummary(eventId) / reportsBy(pubkey) / nip56Report(input)`,
`profile.get(pubkey) / displayName(pubkey, fallback?) / ensure(pubkeys) / fetch(pubkey) / publish(input) / verifyNip05(id, pubkey) /
nip05Result(id, pubkey) / nip05Verified(id, pubkey) / followers(pubkey?) / following(pubkey?) / counts(pubkey) /
loadGraph(pubkey, force?) / isFollowing(pubkey) / mutual(pubkey) / follow(pubkey, petname?) / unfollow(pubkey) /
setPetname(pubkey, name) / shareUri(pubkey) / resolve(entity)`,
`lists.status() / mutedPubkeys() / mutedHashtags() / mutedWords() / isMuted(pubkey) / isEventMuted(eventId) /
isDeleted(eventId, author?) / mutePubkey(pubkey, opts?) / unmutePubkey(pubkey) / muteEvent / unmuteEvent / muteHashtag /
unmuteHashtag / muteWord / unmuteWord / bookmarks() / bookmarkAddresses() / isBookmarked(eventId) / bookmark(eventId, opts?) /
unbookmark(eventId) / pinned() / isPinned(eventId) / pin(eventId, authorPubkey?) / unpin(eventId) / customLists() /
createCustomList(input) / updateCustomList(identifier, patch) / deleteCustomList(identifier) / deleteOwnEvent(eventId) / refresh()`,
`articles.publish(input) / get(pubkey, identifier) / getByEventId(eventId) / byAuthor(pubkey) / delete(identifier) / resolve(uri)`,
`search.query(q, opts?) / results() / clear() / resolve(input)`,
`zaps.resolveLnurl(pubkey) / createInvoice(input) / payWithWebLn(prInvoice) / receiptsForEvent(eventId) /
receiptsForProfile(pubkey) / verifyReceipt(receipt, recipientPubkey) / summaryForEvent(eventId) / summaryForProfile(pubkey)`,
`blossom.servers() / addServer(url) / removeServer(url) / setServers(urls) / uploadFile(file, opts?) / uploadDataUrl(dataUrl, opts?)`,
`relays.list() / add(url) / remove(url) / update(url, patch) / test(url) / refreshInfo(url?) / state(url?) / nip65.get(pubkey) /
nip65.publish() / dm.get(pubkey) / dm.publish(urls)`,
`socialNotifications.list() / unread() / markRead(id) / markAllRead() / clear()`,
`identity.exportNcryptsec(password, logn?) / importNcryptsec(ncryptsec, password) / connectNip07() / disconnectNip07() /
signerKind() / nip07Available()`,
`donations.list() / forPost(postId) / summary(postId) / config(postId) / setConfig(postId, options) / create(input) /
attachPayment(donationId, txid) / verify(donationId) / recentConfirmed(limit?) / refresh()`,
`audio.rooms() / liveRooms() / room(id) / roomsForPost(postId, includeEnded?) / createRoom(input) /
updateRoom(id, patch) / endRoom(id) / join(id, options?) / leave() / current() / requestToSpeak(password?) /
cancelSpeakRequest() / approveSpeak(requestId) / rejectSpeak(requestId, reason?) / revokeSpeaker(pubkey, reason?) /
removeParticipant(pubkey, reason?) / addModerator(pubkey) / removeModerator(pubkey) / enableMicrophone() /
disableMicrophone() / pushToTalkStart() / pushToTalkStop() / enableVoiceDetection() / disableVoiceDetection() /
enableCamera() / disableCamera() / enableScreenShare() / disableScreenShare()`
(the audio snapshot includes `recording` active announced state, `canRecord`, `cameraEnabled`/`cameraError`,
`screenSharing`/`screenError`, and participant `levelDb`/`micEnabled`/`transmitting`/`cameraEnabled`/`screenSharing`/
`connection`; recording starts/stops through the optional `ConversationRecorder` UI capability),
`moderation.bannedWords() / bannedWordsByLanguage() / scanText() / scanProduct() / scanProducts()` (kept compatible),
`moderation.status() / configureGovernanceRoots(roots) / bootstrapFirstModerator(pubkey?) / activeModerators(scopes?) /
moderatorScopes(pubkey?) / isModerator(pubkey?, scope?) / addModerator(pk, scopes?) / removeModerator(pk, reason?) /
suspendModerator(pk, hoursOrUntil, reason?) / restoreModerator(pk, reason?) / reportCategories() / prepareEvidenceUpload(file) /
submitReport(input) / myReports() / submitAppeal(input) / myDecisions(pubkey?) / cases(filter?) / casesForTarget(type, id) / addNote(reportId, text) /
evidence(reportId, fileId) / evidenceAccessLog(reportId?) / moderate(input) / approvePost / rejectPost / removePost / restorePost /
approveStore / rejectStore / removeStore / restoreStore / approveProduct / rejectProduct / removeProduct / restoreProduct /
editProduct / banStorePublisher / unbanStorePublisher / storeBans(pubkey?) / profileEnforcement(pubkey?) / restrictions(pubkey?) /
checkStorePublish(address, pubkey?) / quorumThreshold(n) / disputeQuorum(orderId, type?) / approveDispute(orderId, decision, reason?) /
auditLog(filter?) / governanceAuditLog()`, and `disputes.quorum(orderId, type?) / approveQuorum(orderId, decision, reason?)`,
`messenger.contacts() / addContact() / removeContact() / conversations() / messages() / sendMessage(peer, text, opts?) /
sendFileMessage(peer, attachment, opts?) / loadOlder(peer, limit?) / sendInvite() / inviteToRoom() / acceptInvite() /
generatePassword() / sendLocation() / stopLocation()`,
`location.start(peer, options?) / stop(peer) / sharing()`, `reports.list() / categories() / config() /
submit(storeAddress, options) / isStoreHidden(address) / isProductHidden(address, productId) / hiddenStores() /
reportCount(address, productId?)`, room/session handles expose `sendChat() / sendLocation()`,
`calls.current() / start(peer, options?) / accept(options?) / joinInvite(invite, options?) /
decline() / hangup() / dismiss()`, `escrow.records() / get(orderId) / requests() / wallet(network?) /
request(orderId, options?) / accept(orderId, options?) / sign(orderId) / confirmFunding(orderId) / markDelivered(orderId) /
createRelease(orderId) / finalizeRelease(orderId) / requestRefund(orderId) / finalizeRefund(orderId) /
cancel(orderId, reason?) / dispute(orderId, reason?)`, `games.listGames(filter?) / getGame(gameId) / createGame(input) /
joinGame(gameId, opts?) / leaveGame(gameId) / readyGame(gameId, ready?) / cancelGame(gameId) / invitePlayer(gameId, recipient, opts?) /
acceptInvitation(idOrGameId) / declineInvitation(idOrGameId) / revokeInvitation(idOrGameId) / getInvitations() /
getGameState(gameId) / getGameHistory(gameId) / watchGame(gameId) / unwatchGame(gameId) / resign(gameId) / drawOffer /
drawAccept / drawDecline / requestRematch(gameId) / getAvailableGameTypes() / getRules(gameType) / types() /
refresh() / refreshGame(gameId) / shareReference(gameId) / shareToSocial(gameId) / submitChessMove / chessLegalMoves /
submitDamasMove / damasLegalMoves / dealSueca(gameId, opts?) / suecaLegalCards / getPrivateHand(gameId) /
submitSuecaCard(gameId, cardId) / coinCommit(gameId, coins) / coinGuess(gameId, guess) / coinReveal(gameId) /
getMyCoinChoice(gameId)`, and app events via `on(event, cb)` (including `'call'` with a call snapshot or null).
`offers.list()` / `offers.rooms()` list Public Pubs only;
Private Pubs are hidden and entered through an invitation (`acceptInvite`) or `joinRoom(privateRoomKey, { password })`.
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
| `npm run test:e2e` | Playwright end-to-end tests (starts relay + Vite automatically; MP4 validation requires `ffmpeg`/`ffprobe` — installed automatically in CI) |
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
store images, orders, contact lists, NIP-17 gift wraps, NIP-51 lists, NIP-23 articles and relay lists in addition to
rooms. It does not implement NIP-11 relay information, NIP-42 AUTH or NIP-50 search, so those capabilities are
exercised against relays/public relays that advertise them; the app degrades to configured relays/local search. Dev-only HTTP endpoints on the same port:

- `GET /stats` — stored event counts, connections, subscriptions
- `GET /events?kind=30069&t=nostr-pub&author=<hex>` — inspect stored events (handy for debugging encryption)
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
  `https://github.com/hdlopesrocha/nostr-pub/releases/download/vX.Y.Z/NostrHall-vX.Y.Z.apk`.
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
  - `.github/workflows/ci.yml` — web typecheck/unit tests/build, Android debug build and Playwright E2E (with
    ffmpeg/ffprobe installed) on pushes to `main`, PRs and manual dispatch.
  - `.github/workflows/release.yml` — triggered by pushed `v*.*.*` tags or manual `workflow_dispatch` with an existing
    tag: validates tag == package version, runs tests/build, verifies the signed APK at
    `release/NostrHall-android.apk` (or rebuilds it with optional `ANDROID_KEYSTORE_BASE64` / password / alias
    secrets) and checks `versionName`, asserts no APK is in `dist/`, packages `NostrHall-vX.Y.Z.apk`,
    `NostrHall-latest.apk`, legacy `NostrHall-android.apk`, `NostrHall-web-vX.Y.Z.zip` (web app only) and
    `SHA256SUMS.txt`, creates/updates the GitHub Release with release notes, verifies the APK downloads from the
    release assets byte-for-byte, then deploys the **web-only** `dist` to `gh-pages`. Every app APK button downloads
    a GitHub Release asset.
- **Governance:** tags and versions are immutable — never reuse a version/tag or lower Android `versionCode`; hotfix
  by bumping `patch`; roll back Pages by re-running the Release workflow (`workflow_dispatch`) on an existing older tag.
- **Releases & APK downloads:** <https://github.com/hdlopesrocha/nostr-pub/releases> — latest APK asset:
  <https://github.com/hdlopesrocha/nostr-pub/releases/latest/download/NostrHall-latest.apk>

## Android app

The Android project lives in [`android/`](android/) (pure Android framework Java, no AndroidX dependency):

- **Package / SDK:** `com.nostrhall.app`, version from `package.json` (`versionName` + derived `versionCode = major*10000 + minor*100 + patch`), minSdk 26 (Android 8.0+), targetSdk 34, compileSdk 35.
- **Bundled app:** `npm run build` output is synced into the APK's generated `assets/www` and served by
  `MainActivity` from `https://appassets.androidplatform.net/nostr-webrtc/` (secure context, offline app shell).
  All features — P2P WebRTC rooms, calls, stores, OSM maps, product catalog, Messenger, live-location sharing and
  self-custodial escrow — are identical to the web app. Web and Android must always stay in feature parity: after any
  web change, run `npm run android:apk` to rebuild the signed release APK with the updated bundled web app (see
  [`AGENTS.md`](AGENTS.md)).
- **Update-aware APK download:** in a normal browser the **Download Android APK** / **APK** / footer buttons and docs
  links always point to the version-pinned release asset. Inside the Android app (detected via
  `window.NostrHallAndroid`), those download actions stay hidden unless the latest GitHub Release version
  (`/releases/latest`) is newer than the installed app's `versionName` (`getDeviceInfo().appVersion`); when a newer
  version exists they link directly to that newest APK asset. Offline or failed update checks keep the buttons hidden
  inside the Android app.
- **Native bridges:** runtime permissions for geolocation, camera and microphone (`PermissionRequest` grants only the
  app origin); `onShowFileChooser` for product/host file uploads; `DownloadListener` + `window.NostrHallAndroid`
  chunked download bridge (`beginDownload / appendDownloadChunk / finishDownload / abortDownload / getDeviceInfo`)
  used automatically by `triggerBrowserDownload()` for guest file downloads; external links open in the system
  browser; hardware Back navigates WebView history; dark system bars, and the adaptive Nostr Pub emblem icon +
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
  `FOREGROUND_SERVICE_DATA_SYNC`, `RECEIVE_BOOT_COMPLETED`. For aggressive OEM battery savers, exempt Nostr Pub from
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
  GitHub Release asset `releases/download/vX.Y.Z/NostrHall-vX.Y.Z.apk` (override only with `VITE_ANDROID_APK_URL`).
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
  New audio suites (`audio.test.ts`) cover PBKDF2/secp256k1 speaking-password proofs, room/control/presence/signal
  validation, request-to-speak lifecycle/authorization/revocation/replay/authVersion rotation, recording policy and
  recording-start/stop authorization/state, balanced multi-hop tree planning/capacity/failover, AES-GCM packet
  encryption/forwarding/replay-window handling, adaptive VAD hysteresis, and active-speaker RMS smoothing/attack/release/
  silence/simultaneous speakers plus recording MIME/MP4-ftyp helpers. `video-donation.test.ts` covers encrypted
  version-2 camera/screen chunk packets (pack/parse/forward/decrypt, wrong key/tamper/chunk bounds), video dedupe windows,
  camera/screen error mapping, presence camera/screen flags, and the donation LNURL-pay helper (mock invoice/comment/range/
  unreachable wallet/invalid invoice, deep-link parsing and matching portfolio wallet constants).
  Dating suites (`dating-psi.test.ts`, `dating-zk.test.ts`, `dating.test.ts`) cover RFC 9497 OPRF pair-tag private set membership (mutual vs non-mutual, padded buckets, parser/tamper rejection, anonymous NIP-59), the real secp256k1 ZK 18+ range proof generation/tamper/
  underage checks, issuer credentials/trust/expiry, event templates/parsers/markers, card field/photo visibility,
  report/appeal/evidence validation, filters/interest modes/geo compatibility, directory/AES-GCM/NIP-44 self-state/
  match-key isolation/rotation/blob integrity, image magic-byte validation/coarse geo, governance root validation/
  moderator timestamps/demotion and the moderation reducer (warnings, suspension expiry, restrictions, permanent
  removal, appeals reviewer/upheld/modified/overturned rules, append-only audit).
  Social graph/Following suite (`kind3-following.test.ts`) covers NIP-02 Kind-3 single-source-of-truth resolution
  (newest created_at, lowest-id tie-break, duplicate relay copies, forged/wrong-author rejection, malformed/duplicate
  p-tags), Follow/Unfollow/petname metadata+relay-hint+extra-tag+content preservation, latest remote Kind-3 fetch
  before mutations, serialized concurrent updates, signer/publish failure rollback + error state, other/own profile
  Kind-3 loading, empty/missing/error/disconnected/retry states, live newer vs delayed older live updates, stale cache
  freshness and follower indexing ordering.
  Platform moderation suite (`platform-moderation.test.ts`) covers scopes/legacy Dating-only safety, immediate
  revocation/suspension, deterministic rootless bootstrap/closure, 1-of-N content/product/store/profile actions,
  store-scoped bans/expiry/lift, scope isolation, `ceil(N/2)` quorum thresholds for N=1..6, duplicate/conflict/demotion
  recalculation, escrow scope isolation, platform report payload validation/privacy, action category propagation and
  per-sequence rootless governance addressing.
  Donation/profile/notification suites (`donation.test.ts`, `notifications-profile.test.ts`) cover kind-30080 validation,
  chain-verified pending/detected/confirming/confirmed/failed/expired states, confirmed-only post totals, tampered-event
  rejection, kind-0 profile sanitization and local notification deduplication/read state.
  Games suites (`games-chess-damas.test.ts`, `games-sueca-coin.test.ts`, `games-protocol.test.ts`,
  `games-service.test.ts`) cover complete Chess/Damas rules, Portuguese Damas mandatory max-capture/quality/flying-king/
  draw rules, Sueca deal/trump/follow-suit/Merkle hand privacy/partida scoring, Moedinha first/subsequent coin bounds, unique private
  guesses, tampered/duplicate/partial reveal rejection, ranking order, first-to-3 final (2–2 + replayed games), resignation,
  lobby/action/invite/private-rumor schemas and NIP-59 wraps, deterministic chain
  replay/conflict/stale/orphan handling, encrypted invitation accept/decline, spectator rejection, turn/illegal-action
  validation and private-data non-leakage.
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
    relay verification, buyer browsing/adding to cart (kind 30072), seller orders view, Cart in-cart → paid → removed flow with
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
  - `hall.spec.ts` — Nostr Pub main page cards/links to every tab, brand + P2P rename, store editor OpenStreetMap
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
  - `redesign-social-audio.spec.ts` — redesigned post discussion + on-chain verified Bitcoin donation flow/filter;
    audio listener join with mic off, encrypted media-key exchange, limited-connection P2P tree, wrong/valid speaking
    password proof, unauthorized approval rejection, moderator approval, explicit mic capture, push-to-talk transmission
    across multi-hop relay to all peers, VAD toggle, speaker revocation, policy/password removal + authVersion rotation,
    clean leave/end; automatic relay-parent failover with resumed encrypted audio forwarding; live participant view
    role/mic/connection/active-speaker states; recording consent/indicator, real MP4 preview/download/share/delete,
    local history and `ffprobe` container/codec/resolution/fps/duration/sync verification.
  - `moderation.spec.ts` — unified platform moderation/governance: root-mediated and rootless bootstrap (including
    concurrent convergence), scoped 1-of-N post/product/store moderation, audited product edits, store publishing bans
    with scope/expiry/lift, sealed profile/post reports via modal + evidence files + sealed notes, reporter/evidence
    confidentiality, evidence access audit, immediate demotion rejection, cross-platform profile removal hiding
    posts/stores/Dating and blocking publishing, unified dashboard tabs/audit/UI, and separate `ceil(N/2)` quorum
    approval/duplicate/demotion recalculation flows.
  - `following.spec.ts` — any user's Kind-3 Following list via npub (metadata, NIP-05, missing Kind 0 fallback, live
    refresh, duplicate removal, pagination, empty/missing/error/retry/mobile), Follow/Unfollow and My Following list
    management preserving Kind 3 metadata/content, failure rollback/retry, and shared-state sync across profile,
    Subscriptions feed, search, Messenger and own profile;
  - `dating-privacy.spec.ts` — optional profiles without Dating/kind-0 data can Love/match/message; unilateral Love
    undiscoverability via API/UI/notifications/relay events; anonymous NIP-59 gift wraps; legacy forged like rejection;
    mutual OPRF match/confirm/ack and third-party isolation; optional info add/disable/delete; silent unilateral
    withdrawal; active-match withdrawal revocation; block guards;
  - `public-profiles.spec.ts` — shared public profile route metadata/navigation/history/actions/DM/notifications/mobile,
    Dating card privacy + embedded editor sync, Love/Loved/Remove Love rollback/retry/idempotency, unilateral privacy,
    OPRF mutual matching, My Loves lifecycle, silent unilateral withdrawal, active-match ending and blocked guards;
  - `dating.spec.ts` — Dating UI profile creation + photo upload, encrypted relay payload checks, discovery/search card
    detail modal, privacy-preserving OPRF Love mutual match with deterministic match ID and matches-only encrypted photo
    decrypt, UI text message + image attachment, key rotation, non-participant denial, unmatch, block, mobile
    no-overflow; sealed report with selected message + screenshot evidence, moderator dashboard evidence viewer,
    sealed internal note, temporary suspension with enforcement banner/profile block, UI appeal submitted/sealed,
    different-moderator appeal overturn preserving original audit, immediate moderator demotion after governance
    update with API denial, repeat warning/restriction/permanent removal, audit trail and public-vs-sealed checks.
  - `games.spec.ts` — Nostr-native games platform end-to-end: Chess UI create/join/ready/board moves/illegal &
    spectator rejection/offline reconnect/browser reopen/late spectator convergence/rematch; Following Games from NIP-02
    follows and encrypted private invitation accept/decline with relay ciphertext checks; Portuguese Damas UI legal
    choice/resignation/mobile layout; four-player Sueca encrypted deals/hands, spectator no-hand/no-action, full
    partida to 4 games (bandeira) with identical final state hashes; Coin Game private coin/guess wraps, unavailable totals,
    atomic reveal animation, first-place qualification, first-to-3 final duel with penultimate/last ranking,
    result sharing, late spectator convergence and mobile Games view without horizontal overflow.
  - `developers-docs.spec.ts` — Developer Documentation route/nav/footer, Settings/About link, sidebar/TOC navigation,
    search results, code syntax highlighting/copy, diagrams, all manual sections and responsive mobile layout.
  - `donation.spec.ts` — Buy me a beer buttons (topbar/home/footer), emotional developer/project story with portfolio
    links, portfolio Lightning address + Bitcoin Silent Payments QR, mocked LNURL-pay presets/custom amount/comment/
    invoice QR/copy/open-wallet, deep links, unreachable wallet error and mobile layout.
  - `video-screenshare.spec.ts` — camera gating for listeners, host local camera preview, encrypted camera frames to
    guest with decrypted tiles and participant badges, granted speaker camera exchange, host screen share with live
    frame updates, recording while video is active, camera/screen stop and speaker revocation stopping video.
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
                             #/social, #/games, #/dating, #/moderation, #/api), modals, footer; Nostr Pub branding
  components/
    HomeView.vue             main page: cards/links to every tab, live stats, recent products, live P2P rooms, stores
    GamesView.vue            Games shell: Discover/Global/Following/My Games/Invitations/Active/Spectating/History
                             tabs, filters, create/invite/rules modals, sync status and GameRoom route
    GameRoom.vue             lobby/game workspace: players/teams, spectators, invites, ready/join/leave/cancel/resign/
                             watch/rematch/share actions, result, signed action history, conflict metadata, rules
    GameCard.vue             public/private game card with join/watch/open/invite/rematch/share actions
    ChessGame.vue            interactive 8x8 Chess board, legal highlights, promotion, clocks, draw/resign, history
    DamasGame.vue            Portuguese Damas board with legal move-path choices, captures/promotions, history
    SuecaGame.vue            four-seat partnership table, trump/deal/trick state, private hand, scoreboard
    CoinGame.vue             private coin/guess controls, unavailable totals, atomic reveal animation, ranking, final-suite duel screen, final results + share
    ProfileView.vue          public profile route shell (#/profile/{npub|hex}); location sync, invalid/empty states
    PublicProfileContent.vue shared profile content: kind-0 metadata, tabs, actions, Love panel, Dating section,
                             reports/platform moderation and active games; used by route + modal wrapper
    SocialProfileModal.vue   backward-compatible modal wrapper around PublicProfileContent
    DatingProfileCard.vue    privacy-filtered public Dating card with lazy decrypted photos
    ProfileUserIdentity.vue  reusable avatar/display name/@username/npub/NIP-05 identity summary for contact/search rows
    NostrText.vue            safe nostr:npub mention renderer linking to public profiles
    ProfileAvatar.vue        cached kind-0 avatar with lazy image and initials fallback
    DatingView.vue           Dating shell: Discover/My Loves/Matches/Messages/My Profile/Settings/Moderation (no incoming Loves)
                             tabs, profile detail modal, preferences/blocked/reports/appeals/trust config, chat + attachments
    DatingProfileEditor.vue  private profile form with field visibility, ZK age proof, optional issuer credential,
                             coarse geolocation, encrypted photo manager (upload/main/reorder/visibility/delete)
    DatingModerationPanel.vue protected moderator dashboard: case filters/detail, evidence viewer, sealed notes,
                             decisions (warning/suspend/remove/restrict), appeals claim/review, governance, audit log
    DatingReportModal.vue    report categories/description/selected messages/screenshot evidence/review/confirm
    ModerationView.vue       unified Moderation & Governance shell: setup/bootstrap, sealed reports dashboard, direct
                             content moderation, product edits, store publishing bans, ceil(N/2) escrow/dispute quorum,
                             scoped roles/governance, audit history, affected-user restrictions/appeals
    PlatformReportModal.vue  confidential platform report modal for posts/products/stores/profiles with evidence upload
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
    CartView.vue             in-cart + paid products, payment details, mark paid, remove, message seller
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
    storeProtocol.ts         store/image/order kinds 30070/30071/30072 payloads, product versions/variants/availability,
                             categoryIds, deprecated filtering, templates/parsers/validation
    storeService.ts          store + order feed, image cache/fetch, drafts, private unlock, product version bump,
                             deprecation/pruning + NIP-09, local-only moderation shadow stores, catalog(), cart enrichment
    categories.ts            hierarchical category registry, stable IDs, translations, depth/cycle validation, kind-30074
    moderation.ts            multilingual banned-word scanner (crime/drugs/weapons/prostitution/contraband)
    catalog.ts               category-aware cross-store catalog build/search/hierarchy filtering/facets/deprecated filter
    cart.ts                  pure cart model, integer-safe totals, seller grouping, live validation, buy grouping
    cartService.ts           persistent local cart + NIP-04 self-encrypted kind-30078 cross-device sync
    orderProtocol.ts         immutable order snapshot v2, canonical terms hash, payment/order states + timeline events
    orderService.ts          multi-seller checkout, encrypted order snapshot/update DMs, buyer/seller dashboards
    bitcoinProvider.ts       modular Esplora providers, multi-provider cross-check, output/tx validation, broadcast failover
    paymentTracker.ts        real-time payment states, confirmations, reorg/outage/stale handling, persistence
    arbitratorProtocol.ts    kind-30075 profiles, fee policies/BigInt fee calc, kind-30076 reviews + reputation
    arbitratorService.ts     arbitrator discovery/profile publication/reviews subscription
    disputeProtocol.ts       encrypted dispute message/evidence/attachment protocol + actor validation
    disputeService.ts        dispute lifecycle, encrypted evidence DMs, arbitration accept/decide coordination
    gameRules.ts             game type/ruleset metadata and human-readable rules for Chess/Damas/Sueca/Moedinha
    gamesProtocol.ts         nostr-pub-games/1 kinds/tags/markers, lobby/action/invite/private-rumor schemas,
                             NIP-44/NIP-59 game wrap helpers, hashes, game references
    chessEngine.ts           chess.js wrapper: legal moves, FEN/move application, check/checkmate/draws, display clocks
    damasEngine.ts           Portuguese Damas engine: mandatory max capture/quality, flying kings, promotion, draws
    suecaEngine.ts           40-card deck/deal/trump/trick/scoring, Merkle hand commitments/proofs, apply deal/play
    coinGameEngine.ts        Moedinha coin/guess commitments, atomic reveal validation, ordered ranking, first-to-3 final duel
    gamesReducer.ts          deterministic genesis/action reducer, chain/conflict policy, state/board hashes, prepare
    gamesService.ts          relay subscriptions/cache, game lifecycle actions, invitations, encrypted hands/secrets,
                             spectator/watch, notifications, rematch, social share and public state/history snapshots
    socialProtocol.ts        kind-1 posts/replies, kind-30077 chunked image/audio, discussion/radio announcements
    socialService.ts         social feed subscription/signature verification, media upload/fetch + sha256 verify
    profileService.ts        cached validated kind-0 profile names/avatars with fallback
    profileNavigation.ts     #/profile npub/hex href parsing/encoding, in-app navigation, share URI
    socialGraphService.ts    Kind-3 single source of truth: NIP-01 replaceable resolution, serialized
                             follow/unfollow/petname updates preserving metadata/content with rollback, reactive
                             profile graph loading/error/live watch state, followers index, legacy contact migration
    audioProtocol.ts         audio metadata/control/presence/signal validation, PBKDF2 speaking proofs + permission reducer
    audioTopology.ts         deterministic balanced multi-hop audio tree planner, capacity/failover validation
    audioPackets.ts          AES-256-GCM PCM packet format, authenticated header, forwarding TTL, replay window
    videoFrames.ts           v2 encrypted JPEG chunk packet format for camera/screen sharing, TTL forwarding + dedupe
    videoMedia.ts            camera getUserMedia / screen getDisplayMedia capture → canvas JPEG frame pipeline
    donate.ts                portfolio-compatible Lightning LNURL-pay helper/constants + Bitcoin SP config
    audioMedia.ts            AudioWorklet/ScriptProcessor capture pipeline + jitter-buffer playback
    vad.ts                   adaptive noise-floor voice activity detection with attack/hangover hysteresis
    audioActivity.ts         RMS/dBFS active-speaker tracker (smoothing, attack/release, simultaneous speakers)
    audioRoomSession.ts      joined audio session: permissions, moderation, PTT/VAD, P2P tree, encrypted relay, PCM tap
    audioService.ts          post audio room metadata service + active session lifecycle
    recording.ts             optional local conversation recorder: PCM mix graph, canvas composition, MP4 export,
                             ISO-BMFF ftyp validation, IndexedDB local history, preview/download/share/delete helpers
    donationProtocol.ts      kind-30080 donation config/request builders/parsers/validation
    donationService.ts       donation feed, immutable request terms, chain verification states/totals
    notifications.ts / notificationWatchers.ts  in-app notification store + service watchers
    geo.ts                   WGS84 normalization, haversine distance/formatting, coordinates, saved user location
    fx.ts                    EUR/USD/GBP/CHF → BTC rates (live + fallback), integer minor/sats helpers, formatting, URIs
    images.ts                client-side image compression for store product photos
    escrowBitcoin.ts         2-of-3 (and legacy 2-of-2) P2WSH multisig derivation/descriptors, deterministic keys/wallets,
                             BIP174 PSBT create/inspect/verify/co-sign/finalize, fee/UTXO/funding helpers, Esplora helpers
    escrowProtocol.ts        kinds 30073 v1/v2 + 1074 contracts/actions, DM escrow-request codec, deterministic reducer
    escrowService.ts         2-of-3 contract co-signing, chain-verified funding, delivery/release/refund/cancel/dispute/
                             arbitration workflows, payment tracker integration, automatic funding confirmation
    messengerProtocol.ts     kind-3 contacts, kind-4 DM templates, strong passwords, RoomInvite + CallSignal +
                             LiveLocationShare codecs
    messengerService.ts      DM/contact subscriptions, NIP-04 encrypt/decrypt, unread/read state, invites + call signals
                             + escrow-request DMs + live-location cards
    hostRoom.ts / guestSession.ts  WebRTC rooms/sessions incl. chat + chat-location real-time map updates
    liveLocation.ts          geolocation watchPosition manager, throttled live-location DM updates, stop handling
    datingProtocol.ts        Dating kinds/tags/markers, card/private state/report/appeal/governance/action/letters
                             payloads, validators, templates/parsers, filters and explainable compatibility
    datingCrypto.ts          AES-256-GCM JSON/blob/AAD helpers, directory/self NIP-44 envelopes, match id/key epochs/box
    datingZk.ts              real secp256k1 Pedersen+Chaum-Pedersen 18+ ZK range proof + optional issuer credentials
    datingMedia.ts           image magic-byte/type/size validation, canvas metadata-stripping re-encode, coarse geo
    datingGovernance.ts      unified roots/scoped-moderator/suspension validation, 1-of-N content/profile/store-ban
                             and ceil(N/2) quorum reducer/calculations, report/appeal/action ingestion and enforcement
    datingService.ts         event subscriptions/self-state/profile/photo/discovery/Love/unlike/matches/messages/block/
                             report/evidence/appeals/moderation/governance/notifications service
    platformModerationProtocol.ts  platform-report payload/category/target-id normalization (sealed kind 30094 reuse)
    platformModerationService.ts   unified platform moderation service/API: governance bootstrap/roles, sealed reports,
                             case workflow, evidence/notes/appeals, 1-of-N moderation, store bans, quorum, audit logs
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
- The Pub Host must stay online: it is the Pub's signaling server and, in `duplex`/`relay` modes, the media relay.
- Default ICE configuration only uses public STUN servers. Add a TURN server in Settings (or via
  `config.set({ iceServers })`) for restrictive NATs; ICE gathering is non-trickle (SDP is published after gathering or
  a 3 s timeout).
- Public relay support for custom kinds (`30069`, `1069`), ephemeral events (`20069`) and NIP-09/NIP-40 varies; use
  relays that accept them (the dev relay supports exactly the required subset). NIP-09 relays only honor deletion
  requests signed by the event author, which is why guests delete their own answers.
- Private Pubs are **invite-only and never shown in Pubs Open Now**: the P2P tab, `offers.list()` and
  `offers.rooms()` return Public Pubs only. Relays still see private offers as encrypted kind-30069 events (pubkeys,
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
  real 2-of-2 multisig but still has no arbitrator), and payment is in BTC. Any number of buyers can add the same
  product to their own carts because products are never locked or reserved; there is no server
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
  other DMs/private offers. If a recipient is busy (active call/Pub/session), the client replies `busy` without opening
  the incoming call screen. Call Pubs are hidden from Pubs Open Now/API just like other Private Pubs.
- **Bitcoin escrow (non-custodial 2-of-3 P2WSH multisig):** marketplace escrow is a native SegWit
  `OP_2 <buyer> <seller> <arbitrator> OP_3 OP_CHECKMULTISIG` output controlled jointly by buyer, seller and an
  independently selected arbitrator; any two signatures can release/refund and no single participant or platform
  operator can spend. There is **no timelock/CSV or unilateral recovery branch**: buyer+seller can cooperate if the
  arbitrator disappears; buyer/seller+arbitrator can resolve disputes if one party disappears; if **two participants
  disappear the funds remain unspent indefinitely**. The script enforces 2-of-3 only — no unsupported recovery guarantee
  is claimed. Escrow Bitcoin keys and default P2WPKH payout/refund wallets are deterministically derived from each
  participant's Nostr secret key; private keys never leave the client. PSBTs follow BIP174 and every co-signer validates
  the input script, outputs, amounts, fees and disclosed arbitrator fee before signing. Contract/action events (kinds
  30073 v2 and 1074) are public coordination data (Bitcoin keys/addresses/amounts/product names, no evidence); order
  snapshots, shipping details, escrow requests and dispute evidence are NIP-04 encrypted DMs. The configured Esplora API
  sees queried addresses/transactions and broadcasts; public APIs are convenience indexers, not full-node validation,
  and raw BTC transactions are irreversible — verify terms/network/amount/fee on testnet (`?btcNetwork=testnet&btcApi=…`)
  before using real funds.
- **Catalogue, cart, categories and product integrity:** categories are hierarchical with stable IDs, translatable
  names and signed kind-30074 custom category events. Products carry stable category IDs, variants, availability,
  shipping and product versions; deprecated products are hidden from catalogue/cart/checkout, and removing/deprecating
  them publishes NIP-09 deletion requests for superseded store events (best-effort; relays may keep old events).
  The cart is persistent locally and can sync across devices via a self-addressed NIP-04-encrypted kind-30078 event;
  all fiat/JBTC totals use integer minor units/satoshis (no floating-point arithmetic). Checkout validates live
  prices/availability, groups items into per-seller orders, and creates immutable hashed order snapshots. Product
  names/descriptions are scanned against a multilingual (European languages) banned-word list covering crime, drugs,
  weapons, prostitution and contraband; a matching product is **not published to Nostr** — the store is signed and
  saved only in the seller's local shadow storage while the UI reports a normal save. Product moderation is therefore
  enforced by this client and its API, not by relays or other clients.
- **Payments and arbitration:** real-time payment tracking verifies deposits, confirmations, release and refund
  transactions against independent Esplora providers (mempool.space + Blockstream by default, custom via `?btcApi=`,
  no Bitcoin node required). Nostr/DM claims never mark an escrow funded/released; confirmations, reorgs, provider
  outages and stale data are handled explicitly. Arbitrators are self-signed kind-30075 profiles with disclosed fees
  and kind-30076 reviews; dispute evidence stays encrypted in DMs, while minimal kind-1074 actions and the on-chain
  2-of-3 signatures decide outcomes. Public blockchain APIs leak queried addresses/txids and do not match full-node
  verification guarantees.
- **Nostr social, media and radio:** kind-1 posts/replies (NIP-10 threads) support image and music/podcast uploads
  chunked into hash-verified kind-30077 events. A post author can attach a private P2P discussion room with a random
  password embedded only in the post-linked announcement, and can start a broadcast-mode microphone room announced as
  a live Radio Station / Podcast. Media/room announcements are public; private room offers are password-encrypted.
  See [`docs/MARKETPLACE.md`](docs/MARKETPLACE.md) for the full architecture, protocol formats, recovery matrix,
  provider/trust assumptions and security limitations.
- **Post audio conversations & P2P relay network:** audio lives only in encrypted WebRTC data-channel packets;
  Nostr carries metadata, presence, permissions and encrypted signaling. Listeners join without a mic; microphone
  capture requires an explicit gesture and speaking permission. The P2P relay tree is bandwidth/NAT/battery bounded
  (roughly 250 kbps per active speaker at 16 kHz mono PCM plus forwarding), uses existing STUN/TURN for connectivity,
  and is not an unlimited-scale SFU; authorized listeners hold the media decryption key by design while relay code
  forwards ciphertext without decrypting. Weak speaking passwords can be dictionary-tested offline against the public
  verifier — use strong passwords or moderator approval. See [`docs/AUDIO_NETWORK.md`](docs/AUDIO_NETWORK.md).
- **Conversation recording:** recording is local to one participating client (no cloud/server recording, upload,
  transcription or mix); a modified client can record without announcing, and recording announcements are consent/visible
  coordination for honest clients rather than DRM. Browser/WebView MediaRecorder must support MP4/H.264+Opus; unsupported
  browsers fail honestly instead of producing renamed WebM. Local IndexedDB history is subject to browser storage quota
  and eviction (up to 12 most recent recordings). See [`docs/DEVELOPER_PROTOCOL_MANUAL.md`](docs/DEVELOPER_PROTOCOL_MANUAL.md)
  sections 14–15 for the exact lifecycle, codecs and ffprobe acceptance criteria.
- **Camera & screen sharing:** this is frame-based JPEG over WebRTC data channels on the same relay tree as audio, not a
  central SFU/WebRTC video track; bandwidth grows with relay subtree size and many simultaneous sharers can cause gaps,
  so resolution (~480×270 camera / 640×360 screen) and frame rates (~3/~2 fps) are modest. Version-2 video packets are
  ignored (and therefore not relayed) by older v1 clients. Screen capture requires `getDisplayMedia` support — desktop
  Chrome/Edge works; Android WebView camera uses the existing native permission bridge, while WebViews without
  `getDisplayMedia` show an honest error instead of failing silently. Frames are encrypted end-to-end with the
  conversation key; authorized listeners can decode them by design.
- **Buy me a beer donations:** the donation page is a direct client-side integration with the same external Lightning
  Address/LNURL-pay wallet and Bitcoin Silent Payments address as [hdlopesrocha.github.io](https://hdlopesrocha.github.io/);
  there is no backend, account or payment confirmation tracking, and donations do not unlock features. Generating an
  invoice contacts the wallet provider and shares the invoice/comment with it; Bitcoin payments/addresses are public
  blockchain data. Only donate what you can afford — it is optional support for free open-source work.
- **Post donations:** kind-30080 events are public and include the donor identity/display name, post reference, amount,
  Bitcoin address and transaction id once supplied; no private keys are published. Confirmation is only shown after
  the configured Esplora-compatible chain provider verifies the paying output/amount/confirmations; pending, detected,
  failed and expired donations are excluded from totals. Querying the provider leaks txids/addresses like marketplace
  payment tracking, and a weak/misconfigured provider has the same trust limits described in `docs/MARKETPLACE.md`.
- **Dating privacy, trust & moderation limits:** Dating is decentralized and serverless. Relay operators observe
  event kinds, pubkeys, timestamps, hashtags, DM pairs and sizes; discoverable cards use a hashtag-derived directory
  key readable by Dating clients (not a secret), while private profiles/match messages/matches-only photos/report
  evidence use end-to-end encryption relays/moderators cannot bypass. The 18+ ZK proof is real but self-attested
  unless trusted age issuers are configured; issuers are a trust model, not trustless document verification, and have
  no global revocation list. Moderation enforcement/expiry/removal/restrictions are computed by clients from signed
  governance (kind 30095, configurable roots) and immutable actions (kind 1076), so a modified client can ignore them;
  public action audit reasons are visible on relays (moderators should avoid sensitive/reporter-identifying text);
  report/appeal metadata still exposes reporter signature/timing. Deletion/tombstone/NIP-09/NIP-40 expiry are best
  effort and cannot erase copies already downloaded by relays/peers. Dating encryption/key derivation and its sync
  signing paths still require the local nsec key; the optional NIP-07 signer covers standard public social/relay events
  only, and NIP-46/NIP-55 signers are not implemented. The Dating protocol has not had an independent third-party
  security audit. See
  [`docs/DATING.md`](docs/DATING.md) for the full threat model and limitations.
- **Games platform trust, privacy & limitations:** Nostr relays are the only transport/persistence for game state;
  relays can drop/censor events, and they observe public lobby/action metadata (pubkeys, timing, game type/title and
  public moves/results) plus gift-wrap `p` tags/volume. Private invitations and Sueca hands use NIP-44/NIP-59 gift wraps
  hiding content from relays/non-recipients, but timing/recipient metadata remains visible. Sueca's dealer is trusted
  for shuffle fairness/deck composition (Merkle roots/proofs only commit hands and prove card ownership), and
  follow-suit is enforced by honest clients because opponents cannot see hidden hands — this is not trustless mental
  poker. Chess clocks are display-only from signed timestamps with no trustless automatic timeout; missing players
  pause Sueca/Coin rounds (and Chess/Damas turns) until reconnect or signed resignation, with no central-server timer.
  Moedinha protects both coin choices and guesses before the atomic reveal: coin choices are self-wrapped, guesses are
  encrypted only to active participants for uniqueness/availability (active participants can decrypt raw guess wraps by
  design, while public relays/spectators cannot), and public events contain only salted commitments until one atomic
  reveal after every active player submits both commitments. It needs the local identity key for private wraps and pauses
  if a player never returns; explicit signed resignation is the only way out; there is no betting or real money. Private
  invitation/Sueca/Moedinha encryption also requires the local key (NIP-07 public-only signing cannot use these features).
  localStorage caches game state; private hands/coin/guess secrets are encrypted at rest to self, but the browser profile
  remains a trust boundary. The protocol and engines have not had an independent security audit. See
  [`docs/GAMES.md`](docs/GAMES.md) for the complete event/rule/API specification and limitations.
- **Unified moderation & governance limits:** there is no moderation backend; honest clients/services/APIs enforce
  scoped authorization and replay-resistant filtering from signed events, while modified clients or relays can ignore
  hidden state or withhold events. Event/payload timestamps are self-asserted, so a removed moderator could attempt a
  backdated signed action within protocol bounds (honest clients reject actions after removal/suspension and require
  signed timestamps to align). Rootless bootstrap is first-claimant trust-on-first-use and relies on relays retaining
  every per-sequence governance event (otherwise new clients fail closed); configure governance roots for production
  and remember open bootstrap closes after the first active moderator exists. Sealed reports are encrypted to the
  active moderator set at submission time (later moderators cannot decrypt old reports; removed moderators retain any
  old keys/ciphertext they previously had). Moderator evidence-access audit entries are local/service-scoped, not a
  portable signed event stream, and evidence retention/NIP-40 expiry is best effort. Public kind-1076 audit reasons
  and legacy kind-1984 reports are visible on relays — avoid reporter identities/sensitive content; sealed report
  descriptions/evidence stay encrypted and Dating private messages/photos/preferences are never exposed to
  moderators. See [`docs/MODERATION_GOVERNANCE.md`](docs/MODERATION_GOVERNANCE.md).
- **Nostr standards interoperability limits (honest scope):** NIP-07 connection is optional and currently signs
  standard public events asynchronously (notes, follows, reactions, reposts, lists, articles, profile metadata, zaps,
  relay lists, NIP-42 AUTH, NIP-98 HTTP auth). NIP-04/NIP-44 encryption/decryption, NIP-17 gift-wrap sealing, NIP-49
  encrypted-key export/import, marketplace/Dating/anonymous-governance cryptography and legacy synchronous signing
  paths still require the local identity key, so NIP-07-only mode cannot use DMs/Dating/marketplace and must not be
  described as a full remote signer. NIP-46 (Nostr Connect/bunker) and NIP-55 Android signer intents are not
  implemented. NIP-17 gift wrapping hides message content, sender/recipient relationship from relays and timestamps
  via NIP-59 randomization, but relays still observe gift-wrap volume/timing and recipient `p` tags; the sender copy is
  a real kind-1059 wrap to the sender identity (so the sender's other devices can read it) and is not forward-secret
  beyond the account key. Legacy NIP-04 kind-4 messages remain decryptable and expose sender/recipient/timing and lack
  deniability/forward secrecy. NIP-17 sending requires a local identity key (not NIP-07) and a configured DM relay or
  fallback write relay; there is no multi-device key backup beyond exporting the nsec/ncryptsec. NIP-50 full-text
  search is used only when a relay advertises NIP-50 via NIP-11 (CORS/network failures fall back to local cache and
  hashtag queries, not global text search). NIP-05 verification depends on the domain's CORS-enabled
  `/.well-known/nostr.json`; failures are shown as unverified. NIP-57 zaps only show confirmed sats after a valid
  signed kind-9735 receipt whose signer matches the LNURL `nostrPubkey` and whose bolt11 amount/target match; invoice
  creation does not prove payment, WebLN requires an injected wallet, and LNURL endpoints observe client IP/query data.
  Blossom uploads require a user-configured HTTPS server (HTTP only for localhost), perform NIP-98 signed PUTs and
  fall back to chunked kind-30077 media on failure; no public Blossom server is hardcoded. NIP-11/NIP-42 behavior
  depends on relay support; the bundled dev relay does not implement NIP-11/NIP-42/NIP-50. Profile images, banners,
  website links and Blossom media are remote URLs loaded from third-party hosts; NIP-92/content media is restricted to
  http(s) URLs and scripts/SVG/data URLs are rejected. Search rejects `nsec`/`ncryptsec` input and private keys are
  never logged or exported automatically.
- **In-app notifications** are stored locally in the browser and surfaced through the bell panel; there is no push
  notification service or central account backend.
- **Public seller Pubs:** the host must keep the hosting tab open. Store-linked public room offers carry the
  store name, title, mode/caps and `storeId` in plaintext by design (even when the catalog itself is encrypted).
  Private Pub invitations require the seller's Pub Host tab to remain online while the guest enters; if the host closes
  first, invites fail with a clear error (the invites do not create persistent rooms).
- The UI supports Chromium/Firefox/Safari builds with WebRTC, WebCrypto and `RTCDataChannel`; the automated tests run
  against headless Google Chrome.

## License

MIT
