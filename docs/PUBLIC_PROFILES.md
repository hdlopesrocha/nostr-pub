# Public User Profiles, Dating Integration & Encrypted Love Withdrawal

This document is the technical report for the public profile system in Nostr Pub
(`#/profile/{npub}`), the shared profile UI used by the web app and Android WebView
shell, and the privacy-first Dating OPRF Love/PSI matching integrated into it.

> **Platform parity:** Nostr Pub ships one web app from `src/` (`dist/`) and the Android
> APK wraps the same built assets in a WebView. Public profiles, Dating cards, Love
> controls, My Loves and private OPRF matching are implemented only in the shared web app, so
> web and Android stay identical. Native bridges already cover clipboard/external link/
> back navigation and file/photo chooser flows used by the shared components.

---

## 1. Routes and navigation

- **Route:** `#/profile/<npub-or-hex>`.
  - `src/lib/profileNavigation.ts` exposes `profileHref(pubkey, tab?)`,
    `parseProfileLocation(hash?)`, `navigateToProfile(pubkey, tab?)` and
    `shareProfileUri(pubkey)`.
  - `profileHref()` encodes a valid pubkey as an `npub1…` identifier and falls back to
    hex only if encoding is impossible.
  - `parseProfileLocation()` accepts npub, nprofile-resolved hex/pubkey, or raw 64-char
    hexadecimal keys, URL-decodes the path segment, and returns
    `{ pubkey, rawParam, tab }`.
  - `#/profile` or `#/profile?tab=dating` opens the local identity's profile.
  - Invalid identifiers render a safe `Invalid profile identifier` panel; no relays or
    arbitrary URLs are loaded.
  - Legacy `#/social?profile=<pubkey>` URLs redirect to the new profile route
    (`profile=me` opens the local profile).
- **History:** profile links are ordinary hash anchors, so browser back/forward, direct
  loads, reloads and in-app profile-to-profile navigation all work without a full page
  reload. `ProfileView.vue` listens to `hashchange` and `PublicProfileContent.vue`
  re-loads when its `pubkey` prop changes, with a monotonic load sequence guard so a
  slow response for a previous profile cannot overwrite the current one.
- **Entry points:** profile navigation is wired from:
  - Global and Subscriptions/Following feeds, posts, comments/replies and media post
    headers (`SocialView.vue`);
  - search results (post authors and user rows);
  - Home recent posts from followed accounts (Subscriptions only), donations and active people;
  - profile posts, replies, mentions, follower/following rows and reposted posts;
  - Messenger contact/thread headers and message avatars;
  - social notifications (Profile action from the bell modal) and Nostr mentions;
  - Dating discovery cards, My Loves, Matches and chat headers;
  - game participants/spectators/invites (`GameRoom.vue`, `GamesView.vue`, `GameCard.vue`);
  - **`ProfileAvatar`** renders a public-profile link by default wherever it is not
    already nested inside a button/anchor (`:link="false"` for those cases), covering
    avatars in games, audio panels, donations and participant views as well;
  - the top-bar **My public profile** button (`topbar-my-profile`).
- **Shared implementation:** `ProfileView.vue` wraps `PublicProfileContent.vue`.
  `SocialProfileModal.vue` is now a thin modal wrapper around the same component for
  backward compatibility; there is no second profile implementation.

### Components

| File | Responsibility |
| --- | --- |
| `src/components/ProfileView.vue` | `#/profile/...` route shell: location sync, invalid/empty states, back to Social/Dating links, footer. |
| `src/components/PublicProfileContent.vue` | Shared profile content: kind-0 header, tabs, actions, Love panel, Dating section, NIP-56/platform reports, active games. |
| `src/components/SocialProfileModal.vue` | Compatibility modal wrapper around `PublicProfileContent`. |
| `src/components/DatingProfileCard.vue` | Privacy-filtered public Dating card with lazy decrypted thumbnails/previews, field visibility, tags and age. |
| `src/components/NostrText.vue` | Renders `nostr:npub…` / `npub1…` mentions as in-app profile links with click propagation stopped inside post cards. |
| `src/components/DatingProfileEditor.vue` | Reused unchanged in `#/dating?tab=profile` and embedded on the owner's public profile. |
| `src/components/ProfileAvatar.vue` | Shared kind-0 avatar with picture/fallback initials and lazy image loading. |

---

## 2. Public profile metadata and actions

`PublicProfileContent.vue` reads standard kind-0 metadata through
`profileService` (validated/sanitized/cached) and subscribes/loads from the configured
relays:

- picture/avatar, display name, username (`@name`), full `npub` copy button, about,
  sanitized website link, `lud16`, and NIP-05 status (`verified`, `unverified`, or
  `checking` via `nip05Service`).
- missing, malformed or unavailable kind-0 metadata falls back to a shortened public
  key, the full npub copy button, and a “Metadata unavailable — showing npub” badge.
- standard social tabs: posts, replies, reposts, articles, pinned notes, following and
  followers. Pinned notes use NIP-51/kind 10001; articles use NIP-23; reposts use the
  local NIP-18 index; follower/following lists use NIP-02 kind 3.

Actions shown for another user:

| Action | Behavior |
| --- | --- |
| Follow / Unfollow | Canonical NIP-02 kind-3 follow list (`socialGraphService`), optimistic label update and signed kind-3 publish. |
| Message | Opens `#/messenger?peer=<pubkey>`. |
| Invite to game | Opens `#/games?invite=<pubkey>`. |
| Share | Web Share API when available; otherwise copies a `nostr:npub…` URI. |
| Copy npub | Copies `nostr:npub…` via clipboard with toast/fallback. |
| Report | Opens `PlatformReportModal` targeting the profile (sealed platform moderation workflow). |
| Block / Unblock | Two-step confirmation; uses local-private Dating block list; blocked users cannot Love/Message interact via Dating/direct profile controls, and existing matches are locally unmatched. |
| Mute / Unmute | NIP-51 private/public mute list (`listService`). |
| Zap | Existing NIP-57 zap dialog using kind-0 lud16/lud06. |
| Love / Loved / Remove Love | See section 4. |

Owner profile actions:

- **Edit profile** opens the Settings modal (`nw:open-settings` event handled by
  `App.vue`) for kind-0 metadata/settings.
- **Open Dating** / **Dating settings** links to `#/dating` and
  `#/dating?tab=settings`.
- The **Dating** section embeds `DatingProfileEditor` directly. Saving from either the
  public profile or the Dating profile tab writes the same `datingService` private
  state and publishes the discoverable card, so discovery updates are synchronized.
- **Open Social** goes to `#/social`.

### Public Dating section privacy

Every public profile renders a Dating section:

- **Other user with a public discoverable card:** `DatingProfileCard` displays only the
  fields/photos allowed by the owner's `fieldVisibility` and photo visibility. The
  card comes from the already privacy-filtered `DatingDiscoverableCard` built by
  `buildDiscoverableCard(profile, pubkey, 'discoverable')` and re-validated by
  `normalizeDatingCard`. Date of birth, private personal info, hidden profile state,
  matches-only fields and matches-only/private photos are never rendered. Matches-only
  and private photos are rejected by `getPhotoForViewer` unless an active match
  permits the viewer.
- **Hidden / unavailable / inactive / tombstoned / absent card:** no Dating section/card
  is rendered (no empty warning and no leak of bio, photo or hidden card existence); the
  ordinary Love panel remains available.
- **Blocked or moderated target:** card is hidden (`datingService.getCard` filters
  platform-hidden profiles; moderation enforcement hides blocked interactions) and
  Love actions are disabled with an explanatory reason.

---

## 3. Shared profile data loading & performance

- `profileService` caches kind-0 metadata; only missing or forced keys are fetched.
- `PublicProfileContent.load()` issues bounded parallel queries:
  - kind-1 notes by author (`limit: 50`),
  - kind-0 metadata (`limit: 2`, newest wins),
  - kind-10001 pinned list (`limit: 1`),
  - NIP-23 author articles.
  - Pinned/repost event ids are fetched only when present (bounded `ids`/`limit`).
- Social graph (kind-3 following + follower index) loads once per profile change with
  `loadProfileGraph(pk, { force: true })`; the follower/following UI reacts to the
  graph cache updates.
- Dating cards are fetched once per pubkey and cached in `datingService.cards`;
  `fetchProfileCard` returns the cached card immediately and otherwise does a bounded
  kind-30090 query.
- The load sequence guard prevents stale async responses after rapid profile
  switching. There are no new global relay subscriptions on the profile route: data is
  queried on demand, and existing social/Dating services own their subscriptions. The
  only profile-specific subscription is a single focused Kind-3 watch for the currently
  viewed profile (`socialGraphService.watchProfile`, reference-counted and cleaned up on
  navigation/unmount/reconnect) so newer contact-list events refresh the open list live.
- Media uses lazy image loading (`loading="lazy"` on avatars/cards) and existing
  `StandardMediaAttachment` / media components.
- Layout is responsive (stacked count header, wrapping actions/tags, scrollable tabs,
  no horizontal overflow at 390 px; verified by e2e).

---

## 4. Privacy-first Dating Love & mutual matching on public profiles

### 4.1 Optional Dating profiles

Every ordinary Nostr profile has a Love action. Creating, enabling or completing a
Dating profile is **never required** to send Love, receive a mutual match, or use match
messaging; missing/partial kind-0 metadata is handled with npub fallbacks and never
blocks participation. Optional Dating-specific information (extra bio/location/tags/
photos/discoverable card) is edited only through the optional editor (`#/dating?tab=profile`
or the owner's profile) and can be disabled/deleted without affecting the normal kind-0
profile, Loves or Matches. Public profiles do not render an empty Dating section or a
warning asking users to complete a profile when no public card exists; only the Love
panel is shown.

### 4.2 Private Loves — nobody can discover a unilateral Love

The old incoming-Love protocol (kind-4 `like`/`unlike` letters, memory incoming list,
counts, notifications and `showIncomingLikes` visible/count-only/hidden settings) has
been removed. It violated the core privacy requirement because recipients could decrypt
and inspect unilateral Loves even when the UI hid them. New clients reject/ignore legacy
kind-4 `like`/`unlike` letters and never store incoming unilateral Loves.

Matching now uses **pairwise DH tags + RFC 9497 ristretto255-SHA512 OPRF Private Set
Membership** (`src/lib/datingPsi.ts`, audited `@noble/curves` implementation):

- `pairTag(A,B) = HMAC-SHA256(NIP44ConversationKey(A,B), "nostr-pub/dating/love-pair-v2|sorted(A,B)")`; only A or B can compute it, and nobody can derive pair tags for third-party pairs.
- Alice blinds `pairTag(A,B)` and sends an **anonymous NIP-59 gift wrap** to Bob whose
  inner rumor/seal is signed by a fresh ephemeral session key (no Alice static identity,
  no public/kind-4 like event). Bob evaluates the OPRF with a deterministic key derived
  from his Nostr secret and replies with a fixed-size 128-entry padded/shuffled bucket of
  OPRF tokens for his active Loves (plus CSPRNG decoys) encrypted to Alice's ephemeral
  reply key.
- Alice unblinds only her own pair tag and checks the bucket locally. If Bob does not
  Love Alice, Alice learns only "no match"; Bob never learns Alice's identity, her input,
  whether she matched or whether she loved him. No notification/counter/history is
  generated.
- If Bob does Love Alice, Alice sends an authenticated match confirmation containing the
  OPRF token; Bob verifies it against his own active Love and returns a signed match
  acknowledgment. Only then does Alice activate locally; Bob activates after verifying
  the token/confirmation. Match records live only in each participant's self-encrypted
  private state; no public match event is published.

Full cryptography, PSI assumptions, malicious-client limits, metadata leakage, offline
retry, withdrawal/migration and the privacy/security audit are documented in
[`docs/DATING.md`](./DATING.md) §5/§15.

### 4.3 Love UI states and lifecycle

- **Love** → **Loved** + **Remove Love** on any non-self profile. Sending Love is
  optimistic with rollback/retry on relay failure; duplicate calls are idempotent and
  emit no extra query. `like()` no longer requires a Dating profile.
- **Withdraw Love** removes the active Love + pending PSI session locally. For a
  unilateral Love **no network message is sent** and the target learns nothing (no
  "Love withdrawn" notification). If an active Match exists, withdrawal marks it
  `unmatched` and sends the existing encrypted unmatch lifecycle notice; messaging is
  revoked. `unmatch()` independently ends a match and revokes messaging; `block()`
  prevents future matching/probing and excludes the peer from token buckets.
- **No Received Loves tab, incoming counter, dismiss-incoming UI or inbox visibility
  settings exist.** Deprecated API methods `incomingLikes()` / `receivedLoves()` /
  `receivedLovesCount()` return empty/0 and `dismissIncomingLike()` never exposes Lord
  data (compatibility no-op).
- **My Loves** (`#/dating?tab=loves`): active private outgoing Loves only, with search,
  recent/oldest sort, matched/unmatched filter, incremental loading, public profile /
  Dating detail / chat links and confirmation Remove Love. It never displays incoming
  unilateral activity.

### 4.4 Match lifecycle, notifications & isolation

- Active matches are private to the two participants and support existing double-
  encrypted match messaging (per-match AES-GCM key + NIP-44 DM, key epochs/rotation,
  attachments). Unmatching/withdrawing ends the match and rejects future messages.
- Allowed local notifications: generic **New mutual match** (no peer/Love details),
  messages from an existing match, report/moderation outcomes. No notification is
  generated for a received unilateral Love, incoming count, Love withdrawal or unilateral
  existence. No public match events, public Love/match `p` tags or public match history
  exist.

### 4.5 Failure handling, ordering and legacy migration

- `like()` stores the outgoing Love + pending PSI session optimistically, publishes the
  anonymous query via the relay pool, and rolls back exact previous private state if
  publish fails. Valid responses are bound to session id/request hash/target signature;
  malformed, wrong-session, forged-token, replayed or expired messages are ignored.
- Only the latest `created_at` self-encrypted kind-30091 state is trusted; identity
  switching isolates caches/state per pubkey. Legacy `liked` arrays migrate to active
  `outgoingLikes`; legitimate active matches in existing self-encrypted state are
  preserved; legacy incoming visibility settings/tombstones are dropped and historical
  incoming unilateral Loves are never converted into matches or exposed.

---

## 6. API (`window.NostrPub.dating` / `window.NostrWebRTC.dating`)

| Method | Description |
| --- | --- |
| `status()` | Includes `outgoingLoves` count, matches/cards/blocks/governance/enforcement. |
| `outgoingLoves()` | Active private outgoing Loves with `likeId`, `peerPubkey`, `sentAt`, `matched`, `matchId`, `card`. |
| `loveState(pubkey)` | Full Love button state snapshot. |
| `like(pubkey)` | Optional profile not required; stores private Love, sends anonymous OPRF query; idempotent; returns `{ matched, match, likeId }` (`matched` is true only for an existing active Match; new matches arrive asynchronously through OPRF confirm/ack). |
| `unlike(pubkey)` | Local private withdrawal; no network event for unilateral Love; ends active Match; returns `{ withdrawn, likeId, unlikeId }`; idempotent. |
| `incomingLikes()` / `receivedLoves()` / `receivedLovesCount()` | Deprecated privacy-safe stubs: always `[]` / `[]` / `0`; unilateral Loves are never disclosed. |
| `dismissIncomingLike(pubkey)` | Deprecated compatibility no-op (adds a local pass). |
| `matches()` / `match(id)` / `messages(id)` / `sendMessage(...)` / `rotateMatchKey(id)` / `unmatch(id)` | Private participant-only match and double-encrypted messaging APIs (unchanged match encryption/key rotation). |
| `block(pubkey)` / `unblock(pubkey)` / `pass(pubkey)` | Private block/pass lists; blocking prevents matching/probing and communication. |
| `saveProfile(input)` / `setVisibility(v)` / `deleteProfile()` | Optional Dating-specific information only; delete removes optional profile/photos and preserves normal Nostr identity, Loves, Matches and blocks. |

---

## 7. Privacy & security properties

- **Unilateral Love privacy is cryptographic:** no incoming list/counter/notification or
  public/kind-4 like letter exists; anonymous OPRF requests hide the sender's static
  identity; padded fixed buckets hide Love count and prevent testing non-matching or
  third-party pairs. Only a valid OPRF token + authenticated confirm/ack can create a
  match, visible only to the two participants.
- **Optional Dating data:** public profile reads only the discoverable card built from
  explicitly allowed fields/photos; hidden profiles show nothing; private/matches-only
  photos require active Match; DOB, personal info, preferences, reports, blocks and
  messages are never in public profile events.
- **Blocked/direct URL interaction:** a blocked target cannot be Loved via UI/API and is
  excluded from discovery/token buckets; reporting/moderation remains available.
- **Metadata limits:** relays can observe recipient-addressed outer gift wraps, timing,
  size and post-match confirm/ack delivery; traffic correlation/IP analysis remains
  possible and is documented in `docs/DATING.md` §5.7/§15. No public Love/match events
  or counters exist.
- **XSS/content safety:** metadata uses sanitized `profileService` parsers; post bodies
  use Vue text interpolation + validated `NostrText` anchors; no `v-html`.

---

## 8. Limitations and honest boundaries

- Anonymous OPRF requests/responses use NIP-59 gift wraps that hide the static sender,
  but relays can still observe recipient-addressed outer `p` tags, timing, sizes and
  delivery patterns; traffic correlation/IP analysis remains possible. Match confirm/
  ack wraps address matched static peers once a match is proven. See `docs/DATING.md`
  §5.7/§15 for the full metadata-leakage and malicious-client analysis.
- A malicious client can fabricate its own Love/query for a chosen pair (one-pair
  membership test); it cannot compute third-party pair tags, forge others' signatures/
  tokens or query arbitrary Love lists. There is no trusted server to attest good-faith
  client input, by design.
- Match messaging remains double-encrypted over NIP-44 kind-4 DMs and exposes sender/
  recipient/timing metadata to relays; key rotation exists but no Double Ratchet forward
  secrecy. Match confirmations/acks rely on relay storage/retention and expire pending
  sessions after 7 days.
- Legacy `liked` entries migrate to active outgoing Loves; legacy incoming visibility
  settings/tombstones are dropped; old kind-4 `like`/`unlike` letters are rejected and
  cannot expose anything.
- NIP-05 verification depends on domain CORS/availability; unavailable verification is
  shown as unverified/checking and never blocks the public profile.
- Public profile queries depend on configured relays; missing relays/metadata still
  show the npub fallback and graceful empty states.

---

## 9. Verification

Automated coverage added/updated:

- **Unit** (`tests/unit/dating-psi.test.ts`): pairwise tag symmetry/third-party
  privacy; deterministic derived OPRF keys; RFC 9497 blind/evaluate/finalize mutual vs
  non-mutual matching; fixed 128-token padded/shuffled buckets; duplicate dedup;
  strict malformed/mismatched payload rejection; anonymous NIP-59 wrapping/hiding static
  sender and rumor tamper rejection.
- **Unit** (`tests/unit/dating.test.ts`):
  - legacy like/unlike letters rejected; legacy `liked` migration; withdrawn legacy
    records not restored; per-peer active dedup; legacy incoming state dropped; pending
    PSI session/confirmation validation/expiry; optional Dating settings removal.
- **Unit** (`tests/unit/kind3-following.test.ts`):
  - NIP-01 replaceable Kind-3 resolution (newest `created_at`, lowest id tie-break),
    duplicate copies, forged/wrong-author rejection, malformed/duplicate p tags;
  - Follow/Unfollow metadata preservation (relay hint `p` tag column, petname, extra
    columns, `relay`/unknown tags, relay-map content), idempotent duplicates and
    invalid/self key rejection;
  - latest remote Kind-3 retrieval before mutation, serialized concurrent
    follow/unfollow operations, signing/publishing failure rollback + error state;
  - other/own profile Kind-3 loading, empty/missing/error/relay-disconnected states,
    retry recovery, live newer event refresh, delayed/older event rejection, duplicate
    live delivery, stale cache freshness and follower indexing ordering.
- **Playwright e2e** (`tests/e2e/following.spec.ts`):
  - viewing any user's Kind-3 Following list by npub (not followed by viewer), contact
    names/usernames/npubs/NIP-05 verified badges/pictures/petname fallback for missing
    Kind 0, back-navigation restoring the Following tab context, live newer Kind-3
    refresh, duplicate p-tag removal, pagination load-more, empty/missing/error/unavailable
    states with retry, responsive mobile overflow;
  - Follow/Unfollow from a profile, own **My Following** list management with Unfollow,
    preservation of pre-existing Kind-3 contact relay hints/petnames/extra columns/relay
    tags/content across follow/unfollow/petname updates, publishing failure rollback and
    retry, app-wide synchronization (profile Follow state, own list, Subscriptions feed,
    search Following badge, Messenger contact list) and final empty state.
- **Playwright e2e** (`tests/e2e/public-profiles.spec.ts`):
  - shared route metadata/NIP-05/navigation/history/reload/direct hex/invalid/actions/
    DM/top-bar/edit/notifications/mobile;
  - profile Dating privacy: optional card fields, no empty Dating section for hidden/
    absent profile, Love failure rollback/retry, Loved/Remove Love, unilateral Love
    undiscoverability via API/UI/notifications/relay events, anonymous gift wraps, no
    legacy kind-4 like, duplicate/idempotent like, OPRF mutual match/confirm/ack,
    third-party isolation, My Loves search/sort/filter/navigation/confirmation removal,
    silent unilateral withdrawal, active-match withdrawal ending messaging, legacy
    letter rejection, blocked direct-profile guard, reload persistence, optional
    profile deletion preserving matches/normal identity.
- **Playwright e2e** (`tests/e2e/dating-privacy.spec.ts`): no Dating/kind-0 profiles
  can Love/match/message; unilateral privacy + legacy forged like rejection; anonymous
  gift-wrap metadata checks; third-party match isolation; optional profile
  add/disable/delete; silent unilateral withdrawal; active match withdrawal; block
  guards.
- Existing `tests/e2e/social-interop.spec.ts` updated to use `#/profile/...` and the
  shared profile route instead of the legacy modal.

Verification commands run for this change:

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run android:apk
```

The Android release APK staged at `release/NostrHall-android.apk` is rebuilt from the
same `dist/` web assets so web and Android deliver the identical public profile and
Dating UI. No release tag or version bump is created by this change.


---

## 10. Native Nostr Following — Kind 3 is the single source of truth

> **Mandatory architecture:** Nostr **Kind 3 (Contacts)** is the **sole source of truth**
> for every social Following relationship in Nostr Pub. There is no separate Following
> database, collection, custom follow/unfollow event, parallel local relationship model
> or independent subscriptions list. Technical relay subscriptions remain part of the
> existing relay pool/settings and are unrelated to social Following.

### 10.1 Shared infrastructure

- **`src/lib/socialGraphService.ts` (`SocialGraphService` / `socialGraphService`)** owns
  all Kind-3 retrieval, parsing, replaceable-event resolution, mutation/publish and
  reactive caches. It is the existing service reused by:
  - public profiles (`PublicProfileContent.vue`),
  - the Social **Subscriptions** feed (`FeedService` watches
    `followingPubkeys`),
  - search result Following status (`SocialView.vue`),
  - Messenger contacts (`messengerService.contacts` computed from
    `graph.following`; `addContact`/`removeContact`/`setContactName` call
    `graph.follow`/`unfollow`/`setPetname`),
  - the Games Following view and other consumers of `followingPubkeys`,
  - the JS API (`window.NostrPub.profile.*`).
- **Kind 3 wire format (NIP-02):**
  - replaceable kind `3`, one latest event per author;
  - `p` tags identify followed pubkeys; 4th element is the optional petname, 2nd/3rd
    columns preserve relay hints/placeholders and any later columns are preserved;
  - non-`p` tags (e.g. `relay`, custom tags) and `content` (NIP-65 relay map) are
    preserved when republishing;
  - reads do **not** require the application hashtag; Nostr Pub keeps a legacy `t`
    hashtag only for backward compatibility when creating a fresh list.

### 10.2 Identity resolution

- Every identity input passes through `normalizePubkeyInput` (from
  `messengerProtocol.ts`): accepts 64-char hexadecimal public keys (case-insensitive)
  and `npub1…` via NIP-19 `decode`; rejects malformed/missing keys.
- Public links use `profileHref` (`#/profile/<npub>`); `ProfileView` /
  `parseProfileLocation` resolve npub or hex pkeys; `profileService` keys caches by
  lowercase hex; `ProfileAvatar`/`ProfileUserIdentity` resolve display metadata from the
  same canonical pubkey. No private keys are ever exposed or required to view profiles.
- Kind-3 `p` tags accept npub or hex; malformed entries are skipped; duplicate contacts
  are collapsed by normalized pubkey.

### 10.3 Retrieving and displaying any user's Following list

- `socialGraphService.loadProfileGraph(pubkey, { force })` performs bounded Kind-3
  queries (`{ kinds: [3], authors: [pk], limit: 5 }`) and picks the latest valid signed
  event; it also maintains follower counts/list separately. `watchProfile(pubkey)`
  opens one focused live Kind-3 subscription for the profile currently displayed
  (reference-counted, re-opened on relay changes, cleaned up on navigation/unmount).
- Reactive state per pubkey:
  - `followingByPubkey` — latest parsed deduplicated contacts;
  - `profileGraphLoading`, `profileGraphLoaded`, `profileGraphErrors`,
    `profileGraphHasEvent` and `countsByPubkey`;
  - `profileGraphStateFor(pubkey)` returns `{ following, followers, counts, loading,
    loaded, hasEvent, error }`.
- `PublicProfileContent.vue` renders the **Following** tab for every profile (own,
  other, followed or not followed) from that reactive state:
  - each row uses reusable `ProfileUserIdentity.vue` (avatar, display name, `@username`,
    full/truncated `npub`, lazy NIP-05 verification badge with caching, petname/npub
    fallback when Kind 0 metadata is missing) inside an anchor to `#/profile/<npub>`;
  - loading spinner while fetching, explicit unavailable/error banner with **Retry**
    when relays fail/are disconnected (never silently shows an empty list), distinct
    empty states for a published empty Kind-3 list vs no Kind-3 event found, malformed/
    duplicate contact removal, pagination in batches of 24 with **Show more contacts**;
  - on the owner's profile the same section is labelled **My Following** and adds a
    Following status badge plus a per-row **Unfollow** action.
- Navigation state: switching tabs updates the profile URL with `history.replaceState`
  (`#/profile/<npub>?tab=following`); opening a contact pushes a normal profile route;
  browser Back returns to the owner profile with the Following tab still active.

### 10.4 Follow, Unfollow and petname updates through Kind 3

All mutations run inside `enqueueOwnMutation` (serialized promise queue) and follow the
same flow:

1. **Retrieve the latest Kind 3** from relays before editing
   (`refreshLatestOwnContacts` → bounded author query → signature validation →
   replaceable newest wins). If relays are unreachable, the mutation aborts with a clear
   error instead of overwriting unknown newer remote contacts.
2. **Apply the minimal change** to the latest contact list: Follow adds the normalized
   target (with optional petname from the profile display name) only if absent; Unfollow
   removes only that target pubkey; `setPetname` updates only the target's 4th tag
   element. Duplicate contacts are never created.
3. **Build the update** via `buildContactListTemplate` from `ownRawEvent`: all non-`p`
   tags (including `relay`, custom tags, `t`/`client`) and `content` are preserved;
   surviving `p` tags are copied from the prior event array so relay hints, petnames,
   extra columns and unrelated contacts remain intact. `created_at` is strictly newer
   than the latest known own Kind-3 event (`max(now, ownCreatedAt+1, base.created_at+1)`).
4. **Sign with the existing signer** (`signTemplateAsync` / `sign`), validate the
   returned event is kind 3, belongs to the active identity and has a valid signature.
5. **Publish through existing relay infrastructure** (`nostr.publishSigned`).
6. **Update shared reactive state** (`following`, `followingPubkeys`, counts, cache,
   `ownRawEvent`) and `persistCache`; all consumers update without reload.
7. **Failure rollback/feedback:** signing, wrong-identity, rejection/`ok=0` or thrown
   publish errors restore the previous `following` list and cache, set
   `lastPublishError`, throw a descriptive error, and the UI shows the error banner/toast
   while the button returns to its prior state — a failed Follow/Unfollow is never shown
   as successful. While pending, buttons are disabled/“Updating…”/“Unfollowing…” to
   prevent repeated submissions; API calls are idempotent and serialized.

### 10.5 Replaceable Kind-3 resolution and synchronization

- `isNewerContactListEvent(candidate, current)` implements NIP-01 replaceable ordering:
  newer `created_at` wins; equal timestamps tie-break to the lowest event id; identical
  ids are ignored.
- `chooseLatestContactList(events, author)` filters kind 3, author, valid signature and
  picks the winner across duplicate copies returned by multiple relays.
- **Own list:** subscription to `{ kinds: [3], authors: [me], limit: 5 }` plus initial
  bounded fetch; delayed/older events are ignored; newer events replace
  `following.value` and trigger `FeedService` following subscription rebuild, Messenger
  contact recomputation, search badge updates, Games following updates and profile
  counts automatically. During an in-flight mutation, own subscription events are
  buffered and replayed through the same replaceable comparator afterward so a remote
  newer event cannot be overwritten by a stale local publish/rollback.
- **Viewed profiles:** `watchProfile` live events update `followingByPubkey` and
  `countsByPubkey` (and clear any previous error) only when newer than the cached raw
  event; delayed older/duplicate events are ignored. Cache entries carry `loadedAt`;
  `loadProfileGraph` refreshes on `force` or after 60 s, and live updates keep cached
  counts fresh.
- **Relay disconnects/reconnections:** unavailable/error states are tracked per pubkey;
  relay-config changes resubscribe own filters and reopen active profile watches; Retry
  re-queries without a page reload.
- **No separate truth:** all consumers read `socialGraphService.following.value` /
  `followingPubkeys` / `followingListFor`; there is no parallel subscription list,
  custom follow event or duplicate Following store.

### 10.6 Profile/component changes for Following

| File | Change |
| --- | --- |
| `src/lib/socialGraphService.ts` | Serialized latest-Kind3 mutations, metadata/content preservation, signer/publish validation + rollback, `queryKind3Events` unavailable detection, reactive per-profile graph state/error/loading/hasEvent, live `watchProfile` with refcount/reopen, replaceable helpers exported. |
| `src/components/ProfileUserIdentity.vue` | New reusable avatar/name/username/npub/NIP-05-verified identity summary with lazy cached verification and fallback handling. |
| `src/components/PublicProfileContent.vue` | Following/My Following section UI, loading/error/empty states, Retry, pagination, per-row Unfollow with busy/error handling, live reactive graph state, URL tab context preservation, tab restoration on Back, follow button pending/error feedback. |
| `src/components/SocialView.vue` | Search user results reuse `ProfileUserIdentity` and show reactive **Following** badge from canonical Kind 3 state. |
| `src/lib/api.ts` | `profile.graphState(pubkey?)` exposes reactive loaded/loading/error/hasEvent/list state in addition to existing `follow`/`unfollow`/`following`/`followers`/`loadGraph` methods. |
| `tests/unit/kind3-following.test.ts`, `tests/e2e/following.spec.ts`, `tests/e2e/public-profiles.spec.ts` | Unit/e2e coverage for Kind-3 resolution, metadata preservation, failure rollback, concurrency, live refresh, pagination, errors, own management and app-wide sync. |

### 10.7 Explicit non-goals / boundaries

- Social Following is not a database or custom protocol: only NIP-02 Kind-3 events are
  published/consumed; relays own event retention and replaceable semantics.
- Profile metadata/contact lists are public Nostr data; viewing them does not require
  following the owner. Private keys/signer secrets never leave the local signer.
- Follower (reverse) indexing is derived from delivered Kind-3 events that p-tag the
  local identity; a follower removing its p tag is reflected when a newer event is
  delivered/queried by the existing follower index (unchanged existing behavior).
- NIP-05 verification depends on domain availability/CORS; unavailable/invalid
  identifiers simply show no verified badge and fall back to name/npub.
