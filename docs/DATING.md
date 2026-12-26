# Nostr Pub Dating — Architecture, Protocol & Security

Nostr Pub Dating is a privacy-first, decentralized dating layer built directly on the
same Nostr identity, relays, NIP-04/NIP-44 direct-message transport and Vue app used by
the rest of Nostr Pub. It adds **no accounts, no backend server, no central database and
no moderator master key**. All state is derived from signed Nostr events plus
owner-encrypted local state in the browser.

> **Honest trust model:** Nostr relays and the maintainers of this repository do not
> operate a Dating service. Discovery cards are intentionally readable by Dating
> clients; private profiles, match messages, likes, reports, evidence and moderation
> notes use end-to-end encryption that relays, admins and moderators cannot bypass.
> Client-side moderation enforcement is decentralized, not a legal identity-verification
> or safety guarantee. See [Known limitations](#15-known-limitations).

---

## 1. Existing identity & authentication

Dating uses the **existing Nostr identity** already configured for rooms, Messenger,
marketplace and donations. There is no separate Dating account or password.

- **Currently implemented auth/signing method:** the local secp256k1 secret key managed
  by `NostrService` (`src/lib/nostr.ts`), generated on first run or imported as an
  `nsec1…` key in Settings. Public key is exposed as `npub1…`/64-hex. Every Dating
  event is signed locally with that key and verified before use.
- **Optional public-event signer (not sufficient for Dating):** the shared
  `NostrService` now supports an explicitly connected NIP-07 browser-extension signer
  for standard public events (notes, follows, lists, articles, zaps, relay auth) and
  NIP-49 encrypted key export/import. Dating still requires the local identity key:
  its NIP-44/NIP-04 envelope construction, NIP-44 self-encrypted private state and
  synchronous kind-4/kind-300xx signing paths use local key material directly, and
  NIP-46 remote signing (Nostr Connect/bunker) and NIP-55 Android signer intents are
  not implemented. Dating docs/UI must not claim NIP-07-only or remote-signer support.
- **Identity switch:** changing/importing an identity reloads Dating private state for
  the new pubkey; local cache is stored per pubkey under
  `nw.v1.dating.private.<pubkey>`.

---

## 2. Event kinds and relay behaviour

Dating's addressable card/private/photo/report/governance events and match-only kind-4
letters carry the app hashtag tag `["t", "<hashtag>"]` (default `nostr-pub`), protocol
markers and the `client` tag so existing relay filters/isolation apply. Privacy-first
Love matching uses standard NIP-59 kind-1059 gift wraps without an app hashtag (the
ephemeral outer wrap and anonymous session/static sealed content hide the protocol from
generic clients/Messenger). Private matching data never appears in clear event fields.

| Kind | Name | Relay behaviour | Author | Content / purpose |
| --- | --- | --- | --- | --- |
| `30090` | `DATING_PROFILE` | Addressable (`d = author pubkey`), replaceable | Profile owner | AES-256-GCM directory-encrypted `dating-card` or `dating-tombstone` JSON. Card contains only fields/photos permitted by visibility switches, age proof and optional issuer credential. Tombstone hides/deactivates profile. |
| `30091` | `DATING_PRIVATE` | Addressable (`d = "private"`), replaceable | Identity owner | Self-addressed NIP-44 encrypted private state (optional Dating profile, preferences/settings, durable outgoing Love records + legacy `liked` derivation, opaque pending PSI session keys/blinds, pending match confirmations/acks, processed request ids, passes/blocks, matches, local report/appeal summaries). Never contains incoming unilateral Loves. |
| `30092` | `DATING_PHOTO_CHUNK` | Addressable (`d = "<blobId>-p<index>"`), replaceable | Photo owner | AES-256-GCM encrypted photo blob split into base64 ciphertext chunks (`dating-blob-chunk` payload). Contains preview + thumbnail data URLs inside ciphertext; never plaintext image. |
| `30094` | `DATING_REPORT` | Addressable (`d = reportId`) | Reporter | Sealed envelope (`dating-sealed`, entity `report`) encrypted to currently active moderators + governance roots. Contains category, description, optional context, selected match messages, evidence file refs + evidence AES keys. No target `p` tag. |
| `30095` | `DATING_GOVERNANCE` | Addressable (`d = "dating-governance"`), replaceable latest-wins | Configured governance root only | Signed moderator role registry (`dating-governance`, sequence, moderator add/remove timestamps). Only root-signed events accepted. Relays normally keep only the latest addressable event; member add/remove history may only survive on archival relays/clients. |
| `30097` | `DATING_MODERATION_NOTE` | Addressable (`d = noteId`) | Active moderator | Sealed envelope (entity `note`) internal note encrypted to active moderators + roots. Never shown to reporter or target. |
| `30098` | `DATING_EVIDENCE_CHUNK` | Addressable (`d = "<blobId>-p<index>"`), replaceable | Report/appeal author | AES-256-GCM encrypted evidence blob chunk, with optional NIP-40 `expiration` tag at retention deadline. |
| `30099` | `DATING_APPEAL` | Addressable (`d = appealId`) | Applicant | Sealed envelope (entity `appeal`) with target decision event id, explanation and optional evidence file refs/keys encrypted to active moderators + roots. No target `p` tag. |
| `1076` | `DATING_MODERATION_ACTION` | Regular, stored (immutable) | Active scoped moderator / governance root | Unified signed moderation/audit action: Dating/Dating-scope actions plus platform 1-of-N post/product/store/profile/account decisions, product edits, store publishing bans, governance role changes and `ceil(N/2)` escrow/dispute quorum approvals. Public audit record with reason/policy/expiry/target; original actions are never edited/deleted. |
| `4` | Existing NIP-44 DM transport | Regular, stored | Sender | Remaining match-only NIP-44 encrypted `dating-envelope` letters (`match-profile`, `message`, `key-rotate`, `unmatch`) and legacy compatibility. Legacy unilateral `like`/`unlike` letters are rejected/ignored and reveal nothing. Match messages are double-encrypted (match box inside NIP-44). |
| `1059` | NIP-59 Gift Wrap (rumor kind 4) | Regular, stored | Ephemeral random wrapper key | Privacy-first Love matching transport. Outer wrap is signed by a fresh random key, randomized NIP-59 timestamps and `p` tag recipient. Anonymous OPRF requests use an ephemeral session key as the inner rumor/seal identity (no sender static identity); responses are encrypted to that ephemeral session key; match confirmations/acks are static-key signed and only sent after the OPRF token verifies. Messenger ignores these private Dating rumors. |

Dating kind constants live in `KINDS` in `src/lib/protocol.ts`; templates, parsers, validators,
limits and compatibility helpers live in `src/lib/datingProtocol.ts`.

### Subscription filters

`DatingService` subscribes on the active hashtag:

```js
{ kinds: [30090], "#t": [hashtag], limit: 500 } // discoverable cards + tombstones
{ kinds: [30095, 1076, 30094, 30099, 30097], "#t": [hashtag] } // governance, actions, sealed indexes
{ kinds: [30091], authors: [me], "#t": [hashtag] } // own private state
{ kinds: [1059], "#p": [me, ...pendingPsiSessionPubkeys], limit: 300 } // private Love matching inbox + ephemeral reply sessions
```

Photo/evidence chunk events are fetched on demand by event id (`kinds:[30092]` or
`kinds:[30098]`, `ids:[...]`) and individually verified. Match-only kind-4 letters
(`match-profile`, `message`, `key-rotate`, `unmatch`) arrive through the existing
Messenger kind-4 subscription and are decrypted NIP-44 first. Private matching gift
wraps are handled by the focused Dating PSI subscription and are ignored by Messenger
UI; the pending session filter is updated when the self-encrypted private state changes.

Addressable events are de-duplicated by newest `created_at` in the client. Clients apply
defensive validation and limits from `DATING_LIMITS` (profile name 60 chars, bio 2000,
messages 4000, tags 24, photos 6, report description 3000, evidence files 4, selected
messages 30, max 3 appeals per decision, evidence retention 180 days, etc.).

---

## 3. Private state schema and migrations

Private state (`DatingPrivateState`, `schemaVersion: 1`) is stored as JSON inside a
self-addressed NIP-44 envelope (`{ v:1, type:"dating-self", ciphertext }`) and cached
in localStorage per identity. It contains:

```jsonc
{
  "v": 1,
  "type": "dating-private-state",
  "schemaVersion": 1,
  "profileId": "dp_…",
  "profile": {
    "displayName": "…",
    "dateOfBirth": "YYYY-MM-DD",       // never published in clear
    "age": 36,
    "ageProof": { /* ZK range proof */ },
    "ageCredential": { /* optional trusted issuer credential */ },
    "bio": "…", "locationLabel": "…",
    "approxLocation": { "lat": 52.5, "lng": 13.4, "precision": "coarse" },
    "languages": [], "interests": [], "hobbies": [], "lifestyle": [],
    "occupation": "…", "personalInfo": "…",
    "visibility": "discoverable|hidden|matches|unavailable|inactive",
    "fieldVisibility": { "age": true, "location": true, "bio": true, "interests": true,
      "hobbies": true, "lifestyle": true, "occupation": true, "personalInfo": false },
    "photos": [{ "id": "…", "main": true, "order": 0,
      "visibility": "public|matches|private", "keyB64": "…", "blobRef": { /* … */ } }]
  },
  "preferences": {
    "ageMin": 18, "ageMax": 99, "maxDistanceKm": null, "locationQuery": "",
    "languages": [], "interests": [], "hobbies": [], "lifestyle": [],
    "interestMode": "any|all|atLeast", "minSharedInterests": 1, "useGeo": false
  },
  "settings": {
    "notifyMatches": true, "notifyMessages": true,
    "notifyModeration": true, "notifyReports": true
  },
  "liked": ["hex pubkeys"], // derived active outgoing Love pubkeys (legacy compatible)
  "outgoingLikes": [{ "likeId": "dlike_…", "peerPubkey": "…", "sentAt": 0, "status": "active|withdrawn", "withdrawnAt": 0, "unlikeId": "dunlike_…" }],
  "pendingPsiSessions": [{ "sessionId": "dpsi_…", "peerPubkey": "…", "likeId": "dlike_…", "sessionPrivateKey": "…64 hex…", "sessionPubkey": "…", "replyPubkey": "…", "blindB64": "…32-byte scalar…", "requestHash": "…64 hex…", "createdAt": 0, "expiresAt": 0 }],
  "pendingMatchConfirmations": [{ "peerPubkey": "…", "matchId": "match_…", "sessionId": "dpsi_…", "tokenB64": "…64-byte OPRF output…", "createdAt": 0, "expiresAt": 0 }],
  "pendingPsiAcks": [{ "peerPubkey": "…", "matchId": "match_…", "sessionId": "dpsi_…", "createdAt": 0 }],
  "processedPsiRequests": ["dpsi_…"], // bounded anonymous request replay cache
  "passed": ["…"], "blocked": ["…"],
  "matches": [{
    "matchId": "match_…", "peerPubkey": "…", "matchedAt": 0,
    "status": "active|unmatched", "unmatchedAt": 0, "unmatchedBy": "…",
    "keyEpoch": 1, "peerCard": { /* matches-only card */ },
    "lastReadAt": 0, "lastMessageAt": 0
  }],
  "reports": [{ "reportId": "drep_…", "targetPubkey": "…", "category": "…", "createdAt": 0 }],
  "appeals": [{ "appealId": "dapp_…", "targetDecisionEventId": "…", "createdAt": 0 }],
  "createdAt": 0, "updatedAt": 0
}
```

**Migrations / compatibility:** every read passes through `normalizePrivateState`,
`normalizePrivateProfile`, `normalizePreferences` and `normalizeSettings`. Missing or
unknown fields are dropped or replaced with safe defaults; malformed photo entries,
matches, reports and appeals are skipped individually; pubkeys/tags are canonicalized;
visibility tightens to safe defaults (`hidden`/not discoverable) when invalid. Current
schema is v1; a future breaking schema change is expected to add a migration step before
`normalizePrivateState` while keeping v1 clients able to ignore unknown fields.

**Privacy-redesign migration:** legacy `showIncomingLikes` is dropped and ignored; legacy memory-only incoming Loves were never persisted, so nothing is converted into a match. Legacy `liked` arrays migrate to active `outgoingLikes` records as before, and legitimate active matches already present in self-encrypted state are preserved (unmatched records stay unmatched). Legacy `incomingLikeTombstones` are dropped. Old kind-4 `like`/`unlike` letters are rejected and cannot create incoming state, notifications or matches. Legacy `match-profile`/`message`/`key-rotate`/`unmatch` letters continue to work only for active matches. Pending PSI sessions/confirmations expire after 7 days and are bounded to 128 entries; processed anonymous request ids are bounded to 256.

**Sync/conflict:** updates publish a new `30091` with strictly increasing `created_at`
(`max(nowSec, last+1, updatedAt/1000)`), cached locally immediately. On load, cached
state is shown first and latest relay state is fetched; relay events older than cached
are ignored. Private state publication failures keep local data and log a warning.

---

## 4. Profiles, visibility & discovery

- **Visibility values:**
  - `discoverable`: publishes encrypted discoverable card; visible in discovery.
  - `hidden`: publishes tombstone; visible only to existing matches via matches-only
    card sent over encrypted match DM.
  - `matches`: tombstone in directory; matches receive matches-only card.
  - `unavailable`: tombstone; matches receive card (temporarily unavailable).
  - `inactive`: tombstone; matches do not receive an updated active card.
- **Field visibility:** each of age, location, bio, interests, hobbies, lifestyle,
  occupation, personalInfo can be hidden. `buildDiscoverableCard` omits disabled fields
  and then `normalizeDatingCard` rechecks on every receiver.
- **Photos:** re-encoded via canvas (metadata stripped), encrypted with a fresh random
  AES-256-GCM key per photo and chunked on `30092`. Per-photo visibility:
  - `public`: key + ref included in discoverable and matches cards.
  - `matches`: key + ref included only in matches-only card sent via NIP-44 match DM.
  - `private`: never included in any card (owner only). `normalizeDatingCard` now rejects
    any `private` photo smuggled into discoverable or matches cards.
- **Directory encryption:** discoverable cards/tombstones are AES-256-GCM encrypted with
  a key derived deterministically from the deployment hashtag
  (`SHA-256("nostr-pub/dating-discovery-v1|hashtag")`). This prevents generic relay
  observers/other Nostr clients from reading cards but is **not secret from Dating
  clients or anyone who extracts the shipped key**. All genuinely private data uses
  per-user/per-match random keys and NIP-44.
- **Search/filter:** `discover({ query, limit, offset })` filters locally after card
  decryption. Supported: text search across public card fields/tags/languages; age range
  (18+); location label substring; coarse geo max distance (when viewer has coarse
  location); required shared languages/hobbies/lifestyle; interests with three modes:
  `any` (≥1 shared), `all` (all viewer-selected interests shared) or `atLeast` (≥N).
  Blocked, passed, matched-existing, self, invalid age proof and enforced-removed/
  suspended/restricted profiles are excluded. Search/filter preferences are stored in
  private state, not sent to relays except as encrypted state.
- **Compatibility:** purely local, explainable shared-trait score (interests 40 max,
  hobbies 20, languages 15, lifestyle 15, coarse distance 10) shown with a disclaimer
  that it is a simple indicator, not scientific or psychological assessment.
- **Approximate location:** geolocation is rounded to 1 decimal degree (~11 km) before
  storage/publishing. Exact coordinates are discarded.
- **Age proof validation:** every card is checked locally with `validateAgeEvidence`
  (subject-bound proof, freshness/expiry, and issuer credential if trusted issuers are
  configured). Invalid cards are ignored for discovery and rejected before matching.

---

## 5. Privacy-first Loves, private matching and match messaging

### 5.1 Optional Dating profiles

Every Nostr identity can Love any other Nostr identity from its public profile without
creating, enabling or completing a Dating profile. Optional Dating information (extra
bio/location/interests/photos/discoverable card) is used only for discovery and when
explicitly provided; missing or incomplete normal kind-0 metadata and missing Dating
information never block Love, mutual matching or match messaging. The optional editor
can be edited, hidden/inactive or deleted without affecting normal Nostr kind-0
metadata, Loves or existing Matches. Deleting optional Dating information publishes a
tombstone card and deletes photo chunks locally/best-effort; it does not erase matches
or outgoing Loves.

### 5.2 Pairwise Love tags (no recipient-addressed unilateral Love)

For each active outgoing Love to `B`, user `A` derives the symmetric 32-byte tag:

```
K_AB      = NIP-44 conversation key(A,B)  // secp256k1 ECDH + NIP-44 HKDF
pairTag(A,B) = HMAC-SHA256(K_AB, "nostr-pub/dating/love-pair-v2|" + low(A,B) + "|" + high(A,B))
```

Only A (with private key a) or B (with private key b) can compute `pairTag(A,B)`.
Neither can compute `pairTag(C,D)` for two other users, and A/B cannot compute a
third-party pair tag from their own key and public keys. `A` never sends her Love list or
`pairTag(A,B)` to `B`: no kind-4 like/unlike letter, public event, `p` tag, notification,
count or incoming record exists for a unilateral Love.

### 5.3 RFC 9497 OPRF Private Set Membership (PSI)

Matching uses the audited RFC 9497 **ristretto255-SHA512 OPRF** implementation shipped
in `@noble/curves` (`ristretto255_oprf`, `src/lib/datingPsi.ts`); no custom
cryptographic primitive is implemented. Each identity derives a deterministic OPRF key
pair from its local Nostr secret key with domain-separated HMAC-SHA256/HKDF:

```
seed = HMAC-SHA256(nostrSecretKey, "nostr-pub/dating/oprf-key-seed-v2")
(secretKey, publicKey) = OPRF.deriveKeyPair(seed, "nostr-pub/dating-oprf-v2")
```

For Bob, his private token bucket is `{ OPRF.Evaluate(k_B, pairTag(B,Y)) for every active
unblocked Love Y }`, padded with CSPRNG random 64-byte values to a fixed
`DATING_PSI_BUCKET_SIZE = 128` and shuffled. The bucket is never published; it is sent
only as an encrypted response to an anonymous query.

1. **Alice's query:** Alice blinds `pairTag(A,B)` with a fresh random OPRF blind and
   sends only `{ sessionId, blinded, replyPubkey }` inside an **anonymous** NIP-59 gift
   wrap addressed to Bob. The inner rumor/seal is signed by a fresh ephemeral session
   key (`replyPubkey`) — Alice's static identity never appears in the request. She stores
   the blind scalar and ephemeral session private key only in her self-encrypted kind-30091
   state until a response arrives or the 7-day TTL expires.
2. **Bob's response:** Bob validates the request, rate-limits anonymous requests, computes
   the OPRF evaluation with `k_B`, builds his fixed-size padded token bucket (always the
   same cardinality regardless of whether he has 0 or 128 Loves), and sends the response
   encrypted to Alice's ephemeral reply key inside a NIP-59 gift wrap signed by Bob's
   static identity. Bob does not learn Alice's identity, her input, whether she matched
   or whether Alice loved him. Bob persists answered request ids to avoid replay work.
3. **Alice's local check:** Alice unwraps only responses addressed to her pending
   ephemeral session key, verifies they are authenticated by the intended target `B`,
   checks session id/request hash, finalizes the OPRF output `token = F_{k_B}(pairTag(A,B))`
   and constant-time compares it against the fixed 128-entry bucket. If absent, she
   removes the pending session, learns only "no mutual match", leaves her outgoing Love
   active and sends nothing; Bob learns nothing. If present, she knows Bob actively
   Loves her and constructs a pending match confirmation containing that OPRF token.
4. **Match confirmation & acknowledgment:** Alice sends `dating-match-confirm`
   (signed/authenticated by her static Nostr identity, encrypted to Bob) with `matchId`,
   `sessionId` and `token`. Bob accepts only if he still has an active outgoing Love for
   Alice, is not blocked/enforced, no `unmatched` tombstone exists, and
   `token == OPRF.Evaluate(k_B, pairTag(B,A))` (constant-time check). Bob activates the
   match locally and sends a static-authenticated `dating-match-ack` to Alice. Alice
   activates the match locally only after receiving that ack. Duplicate confirmations
   are idempotent (Bob re-sends the ack without duplicating the match); forged tokens,
   malformed messages, wrong sender/recipient, expired timestamps, wrong session hashes
   and replayed responses are rejected and never mutate state. This two-sided
   confirmation/ack handshake ensures a match cannot be forged by a third party or
   activated by only one side.

The match id remains deterministic:
`matchId = "match_" + SHA-256("nostr-pub/dating-match-id-v1|" + sorted(A,B).join("|")).slice(0,48)`.

### 5.4 Cryptographic assumptions and what each party learns

Assumptions: secp256k1 ECDH/NIP-44 conversation-key security, HMAC-SHA256 PRF, CDH/ODH
and random-oracle security of RFC 9497 ristretto255-SHA512 OPRF, authenticated NIP-44
encryption, and collision resistance of SHA-256. No custom curve/group primitive is
implemented.

| Party | Successful match | No match / unilateral |
| --- | --- | --- |
| Alice (querying lover) | Learns that Bob actively Loved Alice and obtains a deterministic match token; activates only after Bob's authenticated ack. | Learns Bob's bucket does not contain her own token; learns nothing about Bob's other Loves/identities; Bob learns nothing about Alice. |
| Bob (target) | Learns Alice's identity only on receiving a valid `match-confirm` for Alice's static key + valid OPRF token while Bob actively Loves Alice; learns match exists. | Receives only an anonymous encrypted query/response exchange; sees no Alice identity, no Love list, no notification, no counter and no indication whether Alice matched. |
| Relay / observer | Sees Bob received an anonymous gift wrap (outer `p` tag Bob, random author/timestamp) and Alice's random ephemeral session pubkey received an encrypted response; later sees static-key wrapped match confirm/ack addressed to the matched peer. Content is encrypted; no match/relationship event is published in clear. | Sees only anonymous random-looking ciphertext gift wraps; no public Love/match event, no static author/target linking unilateral request (unless traffic correlation/timing analysis links network activity). |
| Malicious participant | Can deviate from the client (fake Love/false confirmations). A malicious target can include its own pair tag in a query response (i.e. claim Love back); this cannot be distinguished from a real Love without trusted state. A malicious participant cannot compute pair tags for third-party pairs or query someone else's Love for a third party. | Cannot forge another identity's signature, guess another user's OPRF token, extract non-matching entries from padded random tokens, or learn whether a unilateral Love exists without itself fabricating a Love/query for that exact pair. Client-side rate limits, replay caches, bounded pending sessions and strict parsers limit repeated probes and DoS. |

Security level: honest-but-curious privacy is achieved by OPRF/PSI and anonymous
NIP-59 wrapping. Malicious-client security is bounded by the fact that there is no
trusted server to attest good-faith Love input: a malicious client can always claim to
Love a chosen target and run the query itself (a one-pair membership test for its own
pair); it cannot query arbitrary third-party Love lists or forge authenticated
confirmations/acks. This limitation is intrinsic to a serverless two-party system and
is documented rather than hidden.

### 5.5 Withdrawal, unmatching, blocking and lifecycle

- **Love:** `like(pubkey)` is idempotent while an active outgoing Love exists (same
  `likeId`, no duplicate query) and has an optimistic failure rollback/retry. A query
  publish failure restores the previous private state. Unilateral `unlike(pubkey)`
  removes the active Love and pending PSI session locally and sends **no network
  message** when no active match exists — the target learns nothing. If an active match
  exists, withdrawing Love marks the match `unmatched` and sends the existing encrypted
  `unmatch` notice (a match-lifecycle message, never a "Love withdrawn" notification).
- **Unmatch:** marks the match `unmatched`, removes pending PSI/match-confirm/ack state
  for the peer, disables future match messaging and sends an encrypted `unmatch` notice.
  Unmatched is terminal until a new explicit relationship is established by both sides;
  current protocol does not auto-recreate an unmatched pair.
- **Block:** local-private block list; prevents discovery/Love/queries from involving the
  blocked peer, removes pending PSI state, unmatches any active match locally and sends a
  best-effort encrypted unmatch notice if a match existed. Blocking never reveals
  whether a prior unilateral Love existed and excludes the blocked peer from Bob's token
  bucket, so blocked users cannot probe Love state.
- **Delete optional Dating info:** clears optional profile/photos/discovery preferences
  and publishes a tombstone; Loves, Matches, blocks and normal Nostr identity remain.
- **Disable/delete local account state:** clearing browser storage/identity loses local
  OPRF/private state; matches/Loves cannot be recovered unless the self-encrypted
  kind-30091 state is restored. Information already delivered to a peer cannot be erased
  from their device/backups.
- **Offline/retry/multi-device:** requests/responses/confirmations/acks are stored as
  kind-1059 gift wraps on relays and fetched when the recipient reconnects; pending
  ephemeral session keys are in self-encrypted kind-30091 state so another authorized
  device can finalize them. Pending confirmations/acks retry on reload/subscription EOSE;
  expired sessions (>7 days) are ignored/pruned. If a relay drops a request/response,
  the user can remove and re-add the Love to retry.

### 5.6 Match messaging encryption (existing, match-only)

- NIP-44 conversation key between two identities; per-match AES-256-GCM key:
  `base64(SHA-256(conversationKey || "nostr-pub/dating-match-key-v1|" + matchId + "|epoch:" + epoch))`.
- Each message payload is AES-256-GCM encrypted with AAD `dating-match|<matchId>|<epoch>`
  into `box {iv, ct}`, then the whole `dating-envelope` JSON is NIP-44 encrypted as a
  kind-4 DM (double protection). Key rotation increments epoch (1..1000) via
  `key-rotate`; old epoch ciphertexts remain decryptable locally but new messages use the
  new key.
- Messages/attachments: text ≤4000 chars; optional WebP/JPEG image re-encoded locally
  (≤40,000 data-URL chars, max 3 MB upload) inside the encrypted match payload. Incoming
  messages verify sender/recipient/matchId/messageId, active match status, blocks,
  moderation enforcement and epoch range; dedup by message id; optimistic
  sending/sent/failed state.
- **Limits:** match messages/attachments are double-encrypted but their kind-4 envelope
  exposes sender/recipient pubkeys, timing and size metadata to relays (consistent with
  existing NIP-04/NIP-44 Messenger behavior; NIP-59 wrapping match messages is not
  implemented in this milestone). Match conversation keys are derived from static
  NIP-44 conversation keys + per-match epoch (no full Double Ratchet/forward secrecy
  beyond key rotation; compromise of a current epoch key does not reveal previous
  epochs' keys, but long-term identity key compromise compromises all derived keys and
  message confidentiality).

### 5.7 Metadata leakage summary

- **Unilateral request:** outer kind-1059 gift wrap is addressed to Bob (`p` tag) with a
  fresh random wrapper key and randomized NIP-59 timestamp. Relays/Bob can observe that
  Bob received an anonymous encrypted protocol message and its size/time. Content,
  sender static identity, target input and outcome are hidden.
- **Bob's response:** outer wrap is addressed to Alice's random ephemeral session pubkey
  (not Alice's static key); outer author random; content encrypted. Relays can observe
  an anonymous response to a random session key and correlate it by timing/size with
  Bob's received request; they do not learn Bob/Alice static identities from the outer
  envelope. Bob's static signature is only inside encrypted content (revealed to Alice).
- **Match confirm/ack:** outer `p` tags reveal the matched peer (Bob/Alice static) and
  timing to relays once a match is confirmed; content remains encrypted. No public
  event, public `p` tag or public match status is published.
- **Traffic analysis:** an adversary controlling relays/network can correlate timing,
  wrapper sizes and IP addresses; cover traffic/batching/mixnets are not implemented.
  Recipient-addressed outer events inherently reveal Bob's inbox targeting. These are
  unavoidable/documented relay metadata leaks; no claim of anonymous networking is made.
- **Buckets:** response length is fixed (128 × 64-byte tokens) to hide Bob's Love count;
  request size is fixed (one blinded point). Message timing/frequency can still reveal
  activity patterns.

### 5.8 Notifications

Only generic mutual-match notifications (`New mutual match`, no peer name/Love details)
and private messages from an existing match generate Dating notifications. No
notification is generated for a received unilateral Love, incoming count, Love
withdrawal or match withdrawal. Lock-screen/local notification bodies are generic
("Open Dating to say hello privately", "Open Dating to reply privately") and contain no
unilateral-Love information.

## 6. Age verification: ZK range proof + optional issuer credentials

Two distinct layers are implemented in `src/lib/datingZk.ts` and must not be conflated:

### 6.1 Real zero-knowledge range proof (privacy-preserving but self-attested)
- Curve: secp256k1. No trusted setup.
- Generators: `G = secp256k1.G`, `H` derived by hash-to-curve (try-and-increment) with
  domain `nostr-pub/dating-pedersen-H-v1`.
- Witness: birth date converted to days since 1900-01-01 (`birthDays`) and random
  blinding scalars.
- Statement/public inputs: subject Nostr pubkey, `issuedAt`, `cutoffDays` (date exactly
  18 years before issuance), commitment
  `C = (cutoffDays - birthDays)·G + r·H`, and bit commitments. Prover proves in zero
  knowledge that `0 <= cutoffDays - birthDays < 2^16` using a bitwise Chaum-Pedersen
  OR proof with Fiat-Shamir transcript binding curve/domain/subject/issuedAt/cutoffDays/
  all bit commitments. Thus the proof is bound to the subject pubkey and issuance time
  and does not reveal DOB.
- Verification checks subject binding, cutoff validity for `issuedAt` (freshness window),
  bit count (16), commitment consistency and Fiat-Shamir challenges. Tampering any bit
  commitment/proof/cutoff/subject fails verification (unit-tested).
- **Critical limitation:** a range proof proves the committed value is in range; it
  cannot prove the claimed birth date was truthful. A user choosing an underage date
  still cannot generate a valid proof, but a user with any valid 18+ date can. Therefore
  without an issuer, the proof is explicitly labelled **self-attested** in the UI and
  docs. Date of birth alone is not cryptographic age verification.

### 6.2 Optional trusted issuer age credential
- Compressed secp256k1 issuer key (`02/03` + 32 bytes hex).
- Issuer verifies the user's document/age out-of-band, receives/creates the proof and
  signs a credential binding: subject pubkey, issuer pubkey, issuedAt/expiresAt,
  cutoffDays, proof commitment and signature over the canonical domain
  `nostr-pub/dating-age-credential/v1`.
- Deployment trust configuration (`trustedAgeIssuers`) decides which issuers are trusted.
  When the list is non-empty, cards/profiles without a valid, unexpired credential from a
  trusted issuer bound to the same subject/cutoff/commitment are rejected by
  `validateAgeEvidence`. When empty, self-attested proofs are accepted (with optional
  untrusted credential validated if present) and labelled as self-attested.
- **Trust limitations:** this is an issuer trust model, not a trustless government-ID
  check. If the issuer key is compromised or the issuer lies, credentials can be forged.
  Revocation is handled by expiry; there is no global revocation list. The implementation
  has not been independently security-audited.

---

## 7. Encryption & key management summary

| Data | Encryption | Key availability |
| --- | --- | --- |
| Discoverable/matches-only profile card | AES-256-GCM directory key from hashtag | Any Dating client (directory readability by design) |
| Private state/profile (DOB, preferences) | NIP-44 self-encrypted (`30091`) | Owner identity key only |
| Photo blob (preview/thumb inside) | AES-256-GCM random per-photo key | Public: in discoverable/matches cards; matches: matches card only; private: owner only |
| Like/match-profile/key-rotate/unmatch letters | NIP-44 in kind-4 DM | The two identities |
| Match message payload | AES-256-GCM match key **inside** NIP-44 kind-4 letter | The two identities only |
| Message/report image attachments | Prepared image embedded in match ciphertext or evidence blob; evidence blobs AES-256-GCM random key | Match participants / sealed moderation recipients |
| Evidence blob chunks (`30098`) | AES-256-GCM random key, key only in sealed report/appeal envelope | Active moderators + governance roots at submission |
| Reports/appeals/mod notes (`30094`/`30099`/`30097`) | Random AES-256-GCM content key, sealed-key wrapped per recipient with NIP-44 | Active moderators + roots at submission time |
| Moderation actions/governance | Signed plaintext JSON events | Public (audit/enforcement) |

Random keys use WebCrypto `crypto.getRandomValues`; AES-GCM uses 12-byte IVs and 128-bit
tags; AAD binds domain/blob/entity/author/epoch. There is **no master key, no hidden
moderator decryption key and no server-side key escrow**. A moderator can only decrypt a
report/appeal/note if their pubkey was an active recipient when it was sealed and they
still hold the corresponding identity key; they cannot decrypt match messages outside
what a reporter explicitly selected and submitted.

---

## 8. Reporting, evidence, retention and anti-abuse

- **Who can report:** any identity with a Dating profile; cannot report self.
- **Categories:** `fake_impersonation`, `harassment`, `threats`, `scam`,
  `financial_solicitation`, `inappropriate_content`, `spam`, `underage`,
  `privacy_violation`, `other`.
- **Inputs:** description (required), optional context, optional matchId, selected
  messages (from the reporter's existing messages only, max 30, must involve target),
  optional evidence images (max 4; validated/re-encoded JPEG/PNG/WebP/GIF screenshot,
  metadata stripped; SVG/non-image rejected). The report modal shows review/confirmation
  and explains confidentiality.
- **Sealing:** report payload includes reporter pubkey, target pubkey, category,
  description, selected messages, evidence metadata + per-file AES keys. It is encrypted
  with a fresh random AES-256-GCM key; that key is NIP-44 encrypted individually to each
  currently active moderation recipient (roots + active moderators from latest
  governance). Evidence images are separately encrypted/chunked onto `30098` with
  `expiration` at retention deadline.
- **Abuse controls:** max 6 reports per identity per hour, configurable cooldown
  (`TIMINGS.datingReportCooldownMs`, default 5s; override `?datingReportCooldownMs=` for
  tests), duplicate same target+category within 24h rejected. Dashboard flags possible
  coordinated reporting when ≥3 reports target the same member within 24h but does not
  auto-action; moderators must decide. Reports never automatically remove a profile.
- **Evidence retention:** `evidenceRetentionUntil = createdAt + 180 days` is recorded in
  the sealed report payload and `expiration` tag on evidence chunks. Moderator evidence
  access refuses expired evidence client-side. There is no server timer; relays may or
  may not honor NIP-40 expiry, and already-downloaded copies cannot be remotely erased.
- **Privacy boundary:** targets never receive report content or reporter identity from
  the report flow. Report events are signed by reporter pubkey and stored on public
  relays, so **relay observers can see that a pubkey published a sealed report event and
  when** (and the envelope lists recipient moderator pubkeys), but not the target,
  category, description, messages or evidence. Moderation notes are sealed to moderators.
  Moderation action audit records are public signed events (see limitation below).

---

## 9. Moderation governance, dashboard, enforcement and appeals

Dating uses the **unified platform governance/moderation layer** (see
[`docs/MODERATION_GOVERNANCE.md`](./MODERATION_GOVERNANCE.md)). The dedicated Dating
moderation panel remains available under `#/dating` → Moderation and shares the exact
same signed events and reducer with `#/moderation`.

### Governance & roles
- There is one signed role registry: kind-`30095` `dating-governance` events (shared with
  posts, products, stores, profiles, escrow/disputes and Dating). Payload entries carry
  `addedAt`/`removedAt`, optional `scopes`, `suspendedAt`/`suspendedUntil` and `reason`.
- **Scopes:** `posts`, `products`, `stores`, `profiles`, `dating`, `escrow`, `disputes`,
  `governance`. Configured roots always have all scopes. **Legacy entries without
  `scopes` keep `dating` only** to avoid silently escalating privileges.
- Roots come from (highest priority): localStorage
  `nw.v1.dating.governanceRoots`, `VITE_DATING_GOVERNANCE_PUBKEYS`, URL query
  `?datingGovernanceRoots=`/`?datingGovernanceRoot=`, or built-in default root
  (`npub1vllnekxk2gqhmahcspn90n95a2plr3ldc2t8jk9r23vlj550lzzqfycvmr` /
  `67ff3cd8d652017df6f8806657ccb4ea83f1c7edc2967958a35459f9528ff884`, the repository
  developer identity and default first moderator/root). Deployments should configure their own root(s) out-of-band; the
  default is a convenience trust anchor, not an immutable protocol rule.
- **Bootstrap:** with roots configured, only root-signed governance is valid; with zero
  appointed moderators setup mode allows a root to appoint the first moderator. When
  roots are explicitly empty, the first authenticated identity may publish a signed
  sequence-1 `bootstrap:true` self-appointment with all scopes; concurrent attempts
  resolve deterministically to one winner, subsequent updates require an active
  `governance`-scope moderator from the prior snapshot, and bootstrap closes as soon as
  an active moderator exists. Rootless sequences use per-sequence
  `d = "dating-governance:<sequence>"` tags so relays retain the validating chain; if
  history is lost clients fail closed. The ROOTLESS OPEN bootstrap is
  first-claimant trust-on-first-use; production deployments should configure roots.
- Governance validation checks signer authority, sequence/updatedAt ordering, pubkey
  formats, add/remove/suspension windows. Latest valid governance wins by highest
  sequence, then updatedAt, then signed event time.
- Active moderator at timestamp `t`: configured roots (always) + governance entries with
  `addedAt <= t`, (`removedAt === null` or `t < removedAt`) and not inside a suspension
  window. Every protected service/API call re-checks the **current** active set and
  required scope immediately; the reducer also checks eligibility at the signed action
  timestamp. Removing, suspending or revoking a moderator takes effect immediately for
  new actions, dashboard access and decryption of reports sealed after the change.
  Their past actions remain valid audit history only if signed while they were active.
- **Ordinary Dating moderation is 1-of-N:** any one active moderator with the `dating`
  scope finalizes a Dating decision. **Escrow/dispute decisions are separate:** they use
  `ceil(N/2)` approvals from currently eligible moderators with the `escrow`/`disputes`
  scope, with duplicate/conflict rejection and pending-approval recalculation when
  eligibility changes. A `dating` moderator cannot approve escrow/dispute quorum and a
  Dating action never grants platform-wide profile enforcement.

### Moderator dashboard
Protected view visible only when active; direct API calls throw/deny otherwise. The
Dating panel includes:
- **Reports**: filter by status, category, assignment (all/me/unassigned), open only.
  Case detail shows category/status/description/context, target card summary and current
  enforcement, selected messages, evidence files (decrypt/view only if active moderator
  and not expired), reporter shortened key (never shared with target), 24h report count
  and possible coordinated reporting flag, internal notes, actions history, appeals,
  and decision controls.
- **Actions**: assign to me, request info, dismiss (no violation), warning, temporary
  suspension (duration 2h–30d presets; requires future expiry), permanent removal,
  repeat-offender restriction (expiring or permanent), reopen. Decisions require a
  written reason and policy id. Report statuses: `pending`, `under_review`,
  `additional_info_requested`, `resolved_no_violation`, `resolved_warning_issued`,
  `resolved_temporary_suspension`, `resolved_profile_removed`.
- **Internal notes**: sealed `30097` messages to active mods/roots; never exposed to
  reporter/target; shown per case and appended to audit knowledge.
- **Evidence viewer:** decrypts/views/downloads retained evidence image via AES key from
  sealed envelope; checks retention; evidence access is audited in the local
  evidence-access log.
- **Appeals**: list/claim/review. Claim records `appeal-claim` assigning reviewer, moving
  appeal `pending → under_review`. Decision is `upheld`, `overturned` or `modified`
  (modified updates expiry for suspension/restriction). Rules:
  - max 3 appeals per decision per identity;
  - where another active moderator/root exists, the original decision's actor cannot
    decide the appeal (reducer rejects);
  - decided appeals cannot be re-decided; original decisions are never overwritten —
    overturn appends `overturnedBy`/appeal outcome, modified keeps original expiry plus
    `modifiedExpiresAt`; upheld leaves enforcement active;
  - each decision and claim is an immutable signed kind-1076 event.
- **Governance** sub-tab: roots, active moderators, add/remove moderator (root only);
  unified `#/moderation` adds scopes, suspend/restore, bootstrap, store bans, unified
  content/profile reports and the `ceil(N/2)` escrow/dispute quorum panel.
- **Audit log** sub-tab: all signed action events newest first with actor, timestamp,
  reason/policy, report/appeal/target, outcome/expiry; unified audit adds governance
  updates, bootstrap, quorum finalization and evidence access entries.

### Enforcement reducer (client-side, deterministic)
- Enforcement state for a pubkey is derived only from valid signed action events authored
  by moderators active at action time:
  - **warning**: increments warning count (active warnings); not blocking alone.
  - **suspend**: blocking until signed `expiresAt` (or modified expiry); automatically
    not blocking after expiry via client checks; suspension alone blocks profile
    creation/publishing, likes, messaging as target/participant, and removes discovery
    card. Suspension expiry has no server cron; every client recomputes.
  - **remove**: permanent blocking until an appeal overturns it; profile cannot publish/
    edit, existing card hidden/blocked, interaction blocked. Tombstone is published when
    the user next sets visibility/attempts changes, and remote peers exclude based on
    signed removal even before that.
  - **restrict**: repeat-offender restriction; blocks interaction/publishing until
    expiry or until overturned if permanent (no `expiresAt` = no expiry until reviewed).
  - **overturned** decisions no longer enforce; upheld decisions stay; **modified**
    suspension/restriction uses new expiry. **Multiple decisions** combine: any active
    removal wins; suspension/restriction uses furthest active expiry; warnings count.
- **Scope separation:** Dating actions (`targetType:'dating'`) only affect Dating.
  Platform profile actions (`targetType:'profile'`, profiles scope) apply across social
  posts, stores, product publishing and Dating, hiding/blocking the profile as described
  in the unified moderation doc without deleting the Nostr identity.
- "Removed user can still appeal": removed users can open Settings/Appeals
  and submit appeals (profile publishing/liking are blocked but appeal flow allowed).
- Notifications to affected user: warning/suspend/remove/restrict and appeal decision
  create local Dating notifications if enabled.

### Privacy and public audit reason caveat
Moderators cannot decrypt private match messages, matches-only/private photos,
preferences or private profile state; they see only sealed report payloads and
explicitly submitted selected messages/evidence. Reporter identity is confidential from
the target by default (sealed envelope, no target `p` tag), though relays still see
reporter signature/timing and recipient keys; legacy NIP-56 reports remain public
plaintext. Moderation action events are public plaintext signed records so all clients
can enforce and audit them without a server: actor pubkey, target, action, timestamps,
expiry and written reason/policy are visible on relays. Moderators should write
policy-focused reasons and avoid reporter identities or unnecessary sensitive details
from sealed reports. (Sealed report descriptions/evidence stay encrypted; only public
decision record fields are visible.) Recipient rotation is not retroactive: moderators
appointed later cannot decrypt older sealed reports, and removed moderators lose API
access immediately though any old keys/ciphertext they already received cannot be
erased.

## 10. UI overview & responsive behavior

Dedicated `#/dating` view (`src/components/DatingView.vue` plus
`DatingProfileEditor.vue`, `DatingModerationPanel.vue`, `DatingReportModal.vue`) in the
existing warm pub design. The same `DatingProfileEditor` is embedded on the owner's
public profile (`#/profile/{npub}`), and every public profile (and the compatibility
`SocialProfileModal`) renders the shared `PublicProfileContent` with a privacy-filtered
Dating card/Love panel (optional Dating section only when a public card exists); see [`docs/PUBLIC_PROFILES.md`](./PUBLIC_PROFILES.md):

- **Discover**: optional profile information only (no onboarding gate; any normal Nostr profile can Love from public profiles); search + filter panel (age, location, distance,
  languages, interests/hobbies/lifestyle, interest mode/min shared, coarse geo toggle);
  cards with photo, name/age, location/distance, bio snippet, tags, shared-trait score,
  Love/Pass/View/Report; card photo opens the shared public profile route; load more;
  profile detail modal with photo gallery, full card, compatibility breakdown, age
  proof/credential badges, Public profile/Love/Pass/Block/Report.
- **No Received Loves tab:** unilateral Loves are cryptographically undiscoverable;
  there is no incoming list, incoming counter or inbox-privacy setting. The navigation is
  Discover, My Loves, Matches, Messages, My Profile, Settings, Moderation.
- **My Loves**: private active outgoing Loves only, with search, recent/oldest sort,
  all/matched/unmatched filter, progressive load-more, public profile/Dating details/
  open chat links and confirmation Remove Love (removes local Love/query state; no
  message is sent to an unmatched target; an active Match is ended).
- **Matches**: active matches with photo/name, unread count, last message, key epoch,
  Message/Profile/Rotate key/Unmatch/Block/Report; ended matches list.
- **Messages**: conversation list + chat pane; E2E text and image attachments; key
  rotation; unmatch; report from chat; composer shows blocked/enforcement reason.
- **My Profile (optional)**: optional Dating information form (name, DOB private, bio, location label/coarse geolocation,
  languages/interests/hobbies/lifestyle suggestions, occupation, personal info,
  visibility, field visibility switches, optional issuer credential JSON), photo manager
  (upload/reencode/encrypt, per-photo visibility, main, reorder, delete, thumbnails),
  visibility quick controls, delete profile.
- **Settings**: discovery preferences and notification toggles (no incoming-Love visibility option), blocked
  members list/unblock, own moderation status/decisions with appeal form + evidence,
  submitted reports statuses, own appeals statuses, advanced deployment trust config
  (governance roots, age issuers).
- **Moderation**: protected dashboard as above when active moderator/root; immediate
  denied state if role removed while open.
- Mobile responsive: grids collapse, messages stack conversation list over chat,
  horizontal tab scrolling, no page-level horizontal overflow (verified in e2e at
  390×844). All changes are shared web app, so the Android WebView APK gets identical
  Dating UI/native permission flows.

---

## 11. Notifications, deletion & retention

- **Notifications:** local notification center kind `dating` only for new mutual
  matches, messages from an existing match, report submitted, moderation decisions and
  appeal outcomes. No notification is generated for unilateral Loves, incoming counts,
  Love withdrawal or unmatch-withdrawal assertions. Settings toggle groups: matches,
  messages, moderation, reports. Deduplicated by stable ids (`dating-match:*`,
  `dating-msg:*`, `dating-action:*`, etc.).
- **Optional profile deletion:** `deleteProfile()` clears the optional Dating
  profile/photos/discovery preferences and publishes a newer addressable tombstone card
  (allowed while removed/suspended/restricted), sends NIP-09 deletion requests for
  encrypted photo chunk event ids (best effort), and intentionally does **not** clear
  Loves, Matches or blocks and does not send unmatch notices: deleting optional Dating
  information must not affect the normal Nostr identity or established private
  relationships. It does not request kind-5 deletion of the profile address because
  that would delete the tombstone on relays honouring NIP-09; addressable replacement
  keeps the tombstone. Photo keys are removed locally. Because relays/peers may already
  have downloaded encrypted chunks/keys, deletion is best-effort, not guaranteed
  erasure; old private state versions may remain on archival relays (latest addressable
  state is what clients read).
- **Evidence retention:** 180 days recorded/sealed + NIP-40 expiration tag; client refuses
  expired access; no centralized deletion guarantee. Reports/appeals/notes remain sealed
  on relays according to relay retention/expiration behavior.
- **Local storage keys:** private state cache per pubkey
  (`nw.v1.dating.private.<hex>`), governance roots
  (`nw.v1.dating.governanceRoots`), trusted age issuers (`nw.v1.dating.ageIssuers`).
  Browser storage is not encrypted at rest beyond the NIP-44 cached envelope; device/OS
  access can read cached private state if the local identity key is accessible.

---

## 12. Deployment & configuration

- **Governance roots:** set `VITE_DATING_GOVERNANCE_PUBKEYS` at build time (comma/space
  64-hex pubkeys), or localStorage / URL query for local testing, or Settings →
  Deployment trust configuration (local only). Default root is the developer pubkey
  noted above. Changing roots locally affects only that client; all honest clients need
  consistent roots or moderation enforcement diverges (each client enforces only actions
  it can authorize against its configured roots/governance).
- **Age issuers:** set `VITE_DATING_AGE_ISSUERS` (comma/space 33-byte compressed secp256k1
  pubkeys, `02`/`03` + 64 hex), or localStorage/Settings. Empty list = self-attested
  Proof mode with honest UI labels. With issuers configured, profiles require a valid
  credential. Issuer service/signing outside the client is not included; credential JSON
  format is defined in `datingZk.ts` and can be pasted in the profile editor advanced
  box.
- **Hashtags/relays:** Dating follows the existing Nostr Pub hashtag and relay settings.
  Use HTTPS for WebCrypto in browsers; Android WebView serves from secure
  `https://appassets.androidplatform.net`.
- No server-side migration, cron, database or key management is required or present.

---

## 13. Programmatic API (`window.NostrPub.dating`)

Also available on `window.NostrWebRTC.dating` and `window.NostrHall.dating`.

- `status()` → loading/ready/isModerator/trustedRoots/ageIssuers/profile summary/
  enforcement/governance/blocked/matches/outgoingLoves/cards.
- `configureGovernanceRoots(roots)`, `configureAgeIssuers(issuers)`.
- Profile: `profile()`, `saveProfile(input)`, `setVisibility(v)`, `deactivateProfile()`,
  `deleteProfile()`.
- Photos: `addPhoto(file, visibility?)`, `updatePhoto(id, patch)`, `setMainPhoto(id)`,
  `reorderPhotos(ids)`, `deletePhoto(id)`, `photoUrl(ownerPubkey, photoId, variant?)`.
- Discovery: `discover({ query?, limit?, offset?, preferences? })`,
  `card(pubkey)`, `fetchCard(pubkey)`.
- **Loves/matches**: `outgoingLoves()`, `loveState(pubkey)`, `like(pubkey)` (optional
  profile not required; returns `{ matched, match, likeId }`), `unlike(pubkey)` (local
  withdrawal; ends an active Match, no network event for unilateral withdrawal),
  `pass(pubkey)`, `block(pubkey)`, `unblock(pubkey)`, `matches()`, `match(matchId)`,
  `messages(matchId)`, `sendMessage(matchId, text, attachment?)`, `markMatchRead(id)`,
  `unmatch(id)`, `rotateMatchKey(id)`. Deprecated `incomingLikes()`, `receivedLoves()`,
  `receivedLovesCount()` intentionally return `[]`/`0` and `dismissIncomingLike()` never
  exposes Love data (unilateral Loves are never stored or disclosed).
- Preferences/settings: `preferences()`, `updatePreferences(patch)`, `settings()`,
  `updateSettings(patch)`.
- Enforcement & reports: `enforcement(pubkey)`, `myDecisions()`, `submitReport(input)`,
  `myReports()`, `myAppeals()`, `submitAppeal(input)`.
- Media helpers: `prepareEvidenceUpload(file)`, `prepareMessageImage(file)`.
- Moderation (`moderation.*`): `isModerator()`, `activeModerators()`, `auditLog()`,
  `cases(filter?)`, `appeals()`, `addNote(reportId, text)`, `moderate(input)`,
  `claimAppeal(appealId, assignTo?)`, `reviewAppeal({ appealId, decision, reason,
  expiresAt? })`, `evidence(reportId, fileId)`, `publishModerators(list)`,
  `addModerator(pubkey)`, `removeModerator(pubkey)`. Protected calls re-check active
  moderator status and throw otherwise; evidence/cases/appeals require active moderator.

Direct protocol helpers/templates are exported from `datingProtocol.ts`,
`datingCrypto.ts`, `datingGovernance.ts`, `datingZk.ts`, `datingMedia.ts`; service in
`datingService.ts`.

---

## 14. Testing

- **Unit (`tests/unit/dating-psi.test.ts`):** pairwise tag symmetry/domain separation
  and third-party pair privacy; deterministic derived OPRF keys; RFC 9497 blind/evaluate/
  finalize match vs non-match; fixed 128-token padded/shuffled buckets; duplicate token
  dedup; malformed/mismatched request/response/confirm/ack rejection; anonymous NIP-59
  request wrapping/hiding static sender identity and rumor-id tamper rejection.
- **Unit (`tests/unit/dating-zk.test.ts`, `dating.test.ts`):** ZK age range proof valid/
  tamper/underage, trusted issuer credential trust/expiry/subject/forgery; protocol
  templates/parsers/markers; card field/photo visibility; report/appeal/evidence payload
  validation; preference modes/filters/geo compatibility; crypto directory/AES-GCM AAD/
  NIP-44 self state/match key isolation/rotation/blob integrity; media magic bytes/
  re-encode validation/coarse geo; governance roots/latest-wins/moderator timestamps/
  demotion; moderation reducer statuses/warnings/suspension expiry/restriction/removal/
  appeals reviewer rules/upheld/modified/overturned/duplicate and audit actions.
- **E2E (`tests/e2e/dating.spec.ts`):** UI profile + photo creation, encrypted relay
  payload assertions, discovery/profile modal/likes/mutual match/deterministic match ID/
  matches-only photo decrypt, UI message + image attachment, key rotation, non-
  participant denial, unmatch, block, mobile no-overflow; sealed report with selected
  message + evidence, evidence viewer/decryption, sealed internal note, moderator
  dashboard suspension, enforcement banner/profile block, UI appeal, different-moderator
  appeal review/overturn, original audit preserved, immediate moderator demotion + API
  denial, second report excluding demoted moderator as recipient, repeat warning/
  restriction/permanent removal, audit trail, public vs sealed data checks.
- **E2E (`tests/e2e/dating-privacy.spec.ts`):** no Dating profiles/kind-0 metadata;
  Love from ordinary profiles; unilateral privacy via API/UI/notifications/relay events
  and encrypted anonymous gift wraps; legacy kind-4 forged like rejection; OPRF mutual
  match/ack only for two participants; third-party match isolation; match messaging
  without optional profile; optional profile add/disable/delete preserving normal
  profile/Loves/Matches; unilateral withdrawal silent; active-match withdrawal ends
  match; blocking guards.
- **E2E (`tests/e2e/public-profiles.spec.ts`):** shared `#/profile/...` route,
  metadata/NIP-05, profile navigation, Love/Loved/Remove Love rollback/retry/idempotency,
  private mutual matching, My Loves lifecycle, unilateral withdrawal silence, active
  match ending on withdrawal, legacy letter rejection and blocked direct-profile guards.
  Full report: [`docs/PUBLIC_PROFILES.md`](./PUBLIC_PROFILES.md).
- **E2E (`tests/e2e/dating.spec.ts`):** updated for OPRF mutual matching (no incoming
  Love tab); profile/photo creation, encrypted relay payload assertions, matches-only
  photo decrypt, match messaging/attachments/key rotation, unmatch/block/privacy,
  moderation/reporting/appeals audit flows.
- Run: `npm run typecheck`, `npm test`, `npm run build`, `npm run test:e2e` and rebuild
  signed Android APK per repository rules.

---

## 15. Privacy & cryptographic security audit

This audit was performed against the privacy-first redesign (all items include what is
stored, who can access it, unilateral/match leakage risk, relay inference and residual
limitations):

| Area | Stored / observable | Access & leak controls | Remaining limitations |
| --- | --- | --- | --- |
| Public Nostr events | Kind 0 metadata; optional kind 30090 directory-encrypted card/tombstone; kind 30095/1076 moderation audit; kind 30094/30097/30098/30099 sealed reports/notes/appeals. | No public Love/match event, no public `p` tag for Love/match, no Love/match counters. Optional card contains only explicitly public discoverable fields/photos; hidden profiles tombstoned/omitted. | Relays/profile observers see that a user publishes an optional Dating card; report/moderation audit metadata is public by design. |
| Private kind 30091 state | Self-encrypted JSON: optional profile/DOB/photos keys, outgoing Loves, pending PSI session keys/blinds/request hashes, pending confirmations/acks, processed request ids, blocks/passes, matches, local report/appeal summaries. | NIP-44 encrypted to own key; per-identity cache key; outgoing Loves never include incoming unilateral entries; legacy incoming tombstones/settings dropped. | Relays see addressable event existence/timing/size; device/browser access with local key can decrypt local cache; old versions may persist on archival relays. |
| Kind 1059 anonymous PSI requests | Outer wrapper p-tag Bob, random author/timestamp, encrypted rumor/seal signed by fresh ephemeral session key. | NIP-44/NIP-59 authenticated encryption; no Alice static identity, no pair tag/blinded point visible to relays; Bob cannot learn input/sender/outcome; fixed request shape. | Relay/Bob observes an anonymous message to Bob; traffic analysis/timing/IP correlation possible; Bob sees query arrival (not Alice identity or whether match). |
| Kind 1059 PSI responses | Outer wrapper p-tag Alice ephemeral session pubkey, random author/timestamp; inner rumor/seal signed by Bob static key encrypted to session key; fixed 128-token bucket + OPRF evaluation. | Only Alice's pending ephemeral secret decrypts; Bob's static identity revealed only to Alice; tokens are OPRF outputs/random decoys, constant-time compare, no set-size leak; response length fixed. | Timing/size correlation between Bob's request receipt and response is observable to relays; Bob must be online at some point to evaluate (offline request stored by relay). |
| Kind 1059 match confirm/ack | Outer wrapper p-tag matched static peer, random wrapper key/timestamp; inner SEAL/rumor signed by static sender with matchId/session/token (confirm). | Sent only after mutual OPRF token verification; Bob verifies OPRF token against own active Love; Alice activates only on Bob's ack; malformed/replayed/forged tokens/sessions rejected; no public match event. | Once matched, relays see static-peer wrapped traffic and timing; match relationship can be inferred via traffic analysis/metadata, not from public events/content. |
| Pairwise tags / OPRF | 32-byte pair tags and 64-byte OPRF outputs in memory/pending tokens; deterministic OPRF key derived from identity secret. | Audited RFC 9497 ristretto255 OPRF from `@noble/curves`; domain-separated HMAC; pairwise tags require a participant's private key; third-party pair tags cannot be computed by an outsider; fixed padded shuffled buckets. | Malicious client can fabricate a Love/query for its own pair; long-term identity key compromise compromises OPRF key and all unilateral/private history locally; no post-quantum security. |
| Match creation/confirmation | Match record only in each participant's self-encrypted kind 30091; deterministic matchId; generic local match notification. | Confirmation requires authenticated static sender + valid OPRF token + receiver active Love + no block/unmatched; ack required for initiator activation; duplicates idempotent; active unmatched tombstone prevents re-creation. | Pending confirmation/ack delivery relies on relay storage/TTL; malicious participant can lie about own Love but cannot forge third-party matches/tokens. |
| Notifications | Generic local `dating` notifications for mutual match/messages/moderation/reports only. | No unilateral reception/count/withdrawal notifications; bodies generic with no peer/relationship details; settings toggles. | Local device lock-screen/OS notification exposure is controlled by OS settings; generic match notification still reveals Dating use to device observer. |
| Public profiles / Dating UI | Profile header kind-0; Love panel for any non-self profile; optional Dating card/editor only when applicable; no incoming Love tab/counter/settings. | No “liked you” state; no incoming-Love APIs (deprecated methods return empty); profile Love state derives only local outgoing/match private state; optional information hidden when absent. | Public kind-0 metadata remains public; UI state readable on unlocked device/browser. |
| Service/API/subscriptions | `DatingService` main subscription (cards/private/gov) + one focused kind-1059 PSI subscription `#p:[me,...pending session pubkeys]`; Messenger kind-1059/kind-4 subscriptions. | No API to list incoming Loves/matches of others; `incomingLikes/receivedLoves/count` return empty/0; `matches()` only local identity state; strict payload validation/rate limits/replay caches/bounds; no debug logging of pair tags/tokens/blinds/keys. | Nostr relays/public APIs are observable; existing match kind-4 messages reveal sender/recipient/timing metadata. |
| Local storage/debug | Per-identity NIP-44 cached private envelope `nw.v1.dating.private.<pubkey>`, governance/age config, notification store; no plaintext Love list in localStorage. | Identity-scoped cache/state; switching identity loads only that identity's cache; no console logging of secrets/pair tags/tokens; pending sessions expire; old incoming data dropped. | Browser storage is protected only by NIP-44 envelope + local key accessibility; XSS/device compromise can access local key; localStorage at-rest protection relies on envelope not OS keychain. |
| Key management | Local Nostr secret key signs/decrypts; OPRF key deterministically derived via HMAC domain separation; match message key derived per matchId/epoch; match key rotation epochs 1..1000. | Separate match keys isolate matches/epochs; revoked/unmatched messages rejected; OPRF key not stored separately; no secrets in logs. | OPRF key cannot rotate without changing identity/state; no independent ratchet/forward secrecy for match messages beyond epoch rotation; identity key compromise compromises all derived keys. |
| Unmatching/blocking/withdrawal | Local state updates + encrypted unmatch notice only for active matches; pending PSI/confirm/ack state removed; blocked peers excluded from buckets/discovery. | Withdraw unilateral sends no message; no notifications revealing unilateral existence; block prevents matching/probing; unmatched terminal. | Peer may retain copies of previously delivered messages/match evidence; blocked peer still sees their local stale state until sync/attempt. |
| Multi-device/offline/retries | Self-encrypted state sync via kind 30091; gift wraps stored on relays; pending session keys encrypted in private state; TTL 7 days; bounded queues. | Another authorized device can decrypt pending sessions and finalize matches; old events/replays ignored; processed request ids cached; fixed response padding. | Relay retention/censorship can drop wraps, preventing match; no central retry service; local state loss recovery limited to relay-stored latest kind 30091. |
| Identity switching/migration | State/cache keyed per pubkey; identity watcher clears seen wrappers/cards/moderation and reloads state; legacy liked migrated; legacy incoming state/settings dropped; legacy like/unlike letters rejected. | No cross-identity cached private state exposure; no historical unilateral Loves converted into matches; legitimate active existing matches preserved from self-encrypted state only. | Old clients may still publish insecure legacy letters (ignored by new clients); old relay-retained encrypted private events remain until overwritten; no guarantee old client UI hides its own data. |

**Verdict:** Content confidentiality and relationship privacy for unilateral Loves are
enforced cryptographically (pairwise tags + RFC 9497 OPRF + anonymous NIP-59 gift
wraps), not merely hidden in UI. Match existence is revealed only to the two participants
through authenticated confirm/ack. Remaining leakage is limited to unavoidable Nostr
relay/traffic metadata and the inherent inability of a serverless system to distinguish
a malicious client fabricating its own Love from a genuine one; no public Love/match
events, incoming Love lists, counters or notifications exist.

## 16. Known limitations

1. **No trusted enforcement of good-faith client input.** A malicious client can fabricate its own Love/query for a chosen pair (a one-pair membership test); it cannot probe third-party pairs or forge other identities' tokens/signatures. Serverless relays cannot prevent this without a trusted matching service/hardware, which this design intentionally avoids. See §5.4/§15.
2. **Metadata/traffic analysis remains observable.** Relays see recipient-addressed outer `p` tags and timing/size for anonymous PSI requests/responses and static-peer match confirmations/acks; cover traffic/mixnets are not implemented.
3. **Match-message forward secrecy is limited.** Match messages use per-match AES-GCM keys derived from NIP-44 conversation key + epoch; rotation limits old-key damage but no Double Ratchet/ratchet forward secrecy exists.
4. **No true identity/age truth without a trusted issuer.** The ZK proof is real but
   self-attested; issuer credentials inherit issuer trust, key-compromise and no global
   revocation. DOB alone is not cryptographic age verification.
2. **Client-side enforcement.** Suspensions/expiry/removal/restriction are computed from
   signed events by every client. A malicious modified client can ignore them; relays
   store events and may serve removed profiles/tombstones until overwritten/deleted;
   there is no server-side gatekeeping.
3. **Metadata leakage.** Relays observe event kinds, pubkeys, timestamps, hashtags,
   DM pairs (sender/recipient) and sizes; sealed report/appeal envelopes expose reporter
   pubkey, recipient moderator pubkeys and existence/time, not content/target. Public
   moderation actions expose target pubkey, action, expiry and reason/policy. Traffic
   analysis is possible; no NIP-59 gift wrapping/cover traffic.
4. **Discoverable cards are public to Dating clients.** Directory encryption only hides
   them from generic Nostr clients/relay readers; anyone with the app/directory key can
   read discoverable cards. Matches-only data uses match encryption; private photos stay
   local.
5. **Moderation action reasons are public.** Reasons are signed audit data; moderators
   must avoid disclosing reporter identity/sensitive report contents in them. Sealed
   report content/evidence remain encrypted to moderator recipients.
6. **Already-downloaded data cannot be erased.** Deletion/tombstone/NIP-09 and NIP-40
   expiry are best effort; historical relay copies, peer copies or screenshots may
   persist. No remote wipe.
7. **Governance root centralization risk.** Configured roots are a trust anchor;
   multiple roots can diverge and clients with different roots may disagree. Compromised
   root can appoint malicious moderators. Root-mode kind-30095 replaces a single
   addressable document, so relays keep only the latest snapshot; rootless mode uses
   per-sequence `d` tags to retain the validating chain, but relays may still prune
   history (clients then fail closed). Production deployments should configure roots.
8. **Local key security.** Dating auth/encryption uses the local nsec key; XSS/malicious
   extensions/device compromise can access keys and decrypted state. The optional NIP-07
   signer only signs standard public events (not Dating NIP-44/NIP-04 crypto), and
   NIP-46/NIP-55 signers are not implemented yet.
   LocalStorage cache stores encrypted private state envelope only, not raw plaintext, but
   the key lives in this client.
9. **No report/appeal global consensus on evidence retention.** Retention uses sealed
   timestamps + NIP-40 tags and client checks; relays determine actual storage. Evidence
   uploads are re-encoded images only (max 4) in this UI; arbitrary files are not
   supported as report evidence yet.
10. **Gas/scale limits.** Discovery loads up to 500 profile events and filters locally;
    no server search index/anti-enumeration beyond card validation. Rate limits/duplicate
    checks are local-state based and can be bypassed by modified clients; Sybil reports
    possible.
11. **Crypto review.** Uses audited `@noble` primitives/textbook proofs, but Dating's
    custom protocol/UI has not had an independent third-party security audit.
12. **No decentralized clock / trusted timestamps.** Freshness/expiry checks use local
    system time; clock skew can affect proof/credential expiry and suspension windows.
    Nostr event `created_at` and payload timestamps are self-asserted by the signer; honest
    clients reject actions timestamped after a moderator's removal and stop accepting/
    decrypting immediately, and the reducer requires action payload time to match signed
    event time (within 5 minutes), but a malicious removed key holder could still forge a
    *backdated* signed action claiming it occurred while they were active. Fully preventing
    that needs trusted timestamping/an external transparency service not present here.

13. **Unified platform moderation trust model.** Ordinary content/profile/Dating
    moderation is 1-of-N and a `date`-scoped action stays Dating-only; platform profile
    actions and store publishing bans are enforced by honest services/APIs and the
    deterministic reducer, so modified clients can ignore them. Rootless open bootstrap
    is first-claimant trust-on-first-use and closes after the first active moderator;
    configure roots for production. Later-appointed moderators cannot decrypt old sealed
    reports, removed moderators retain any old keys/ciphertext they already had, and
    moderator evidence-access audit entries are local/service-scoped rather than portable
    signed events. See [`docs/MODERATION_GOVERNANCE.md`](./MODERATION_GOVERNANCE.md) for
    the complete unified protocol and limitations.
