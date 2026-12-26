# Public User Profiles, Dating Integration & Encrypted Love Withdrawal

This document is the technical report for the public profile system in Nostr Pub
(`#/profile/{npub}`), the shared profile UI used by the web app and Android WebView
shell, and the Dating Love / Unlike protocol extensions built into it.

> **Platform parity:** Nostr Pub ships one web app from `src/` (`dist/`) and the Android
> APK wraps the same built assets in a WebView. Public profiles, Dating cards, Love
> controls, My Loves and Received Loves are implemented only in the shared web app, so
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
  - Home recent posts, donations and active people;
  - profile posts, replies, mentions, follower/following rows and reposted posts;
  - Messenger contact/thread headers and message avatars;
  - social notifications (Profile action from the bell modal) and Nostr mentions;
  - Dating discovery cards, Received Loves, My Loves, Matches and chat headers;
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
- **Hidden / unavailable / inactive / tombstoned / absent card:** shows “No public
  Dating profile” without leaking any bio, photo or hidden card existence.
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

## 4. Dating Love states, My Loves & Received Loves

### 4.1 Love button states on a public profile

`datingService.loveState(pubkey)` derives a single source of truth from private state:

```ts
interface DatingLoveState {
  pubkey: string
  self: boolean
  loved: boolean
  likeId: string | null
  sentAt: number | null
  matched: boolean
  matchId: string | null
  blocked: boolean
  hasDatingProfile: boolean
  targetAvailable: boolean
  canLike: boolean
  canRemoveLove: boolean
  reason: string
}
```

The profile Love panel renders:

- **Love** (`data-testid="profile-love-btn"`, `data-love-state="none"`): enabled when
  the viewer has a Dating profile, the target has an available public card (or an
  existing incoming Love/Match), neither is blocked/enforced/hidden, and there is no
  active outgoing Love.
- **Loved** (`profile-love-state`, `data-love-state="loved"`) plus **Remove Love**
  (`profile-remove-love-btn`): shown while an active outgoing Love exists.
- Failed sends roll back the private state immediately and display
  `profile-love-error`; the Love button returns and can be retried. Successful
  optimistic state is published to the self-encrypted private state.
- If a Match already exists, the panel also shows a **Matched** badge and **Open
  conversation** link; Match state and active outgoing Love are independent.

### 4.2 Idempotency and duplicate prevention

- `datingService.like(pubkey)` checks for an existing active outgoing Love for that
  peer and returns the same `{ matched, match, likeId }` without sending a duplicate
  kind-4 letter. Concurrent calls see the optimistic active record synchronously and
  collapse to one send.
- Incoming likes are deduplicated by `likeId`; a newer `like` for the same peer
  replaces an older one only when its timestamp is newer (tie-break by id), while the
  same id is ignored.
- `unlike(pubkey)` is idempotent: if no active Love exists it returns
  `{ withdrawn: false, likeId: null, unlikeId: null }` and sends nothing.

### 4.3 My Loves (outgoing, private)

`#/dating?tab=loves` renders **My Loves**:

- Lists only **active** outgoing Loves from private state (`outgoingLoves()`), never
  withdrawn ones.
- Search by display name, bio, npub or hex pubkey.
- Sort most recent first or oldest first.
- Filter all active / matched only / not yet matched.
- Progressive rendering with **Load more Loves** in batches of 12.
- Each row links to the public profile and Dating detail modal, opens chat for matched
  Loves, and supports **Remove Love** with a two-click confirmation
  (`Remove Love` → `Confirm Remove Love`, auto-disarms after 4.5 s).
- Removing Love calls the real `unlike` protocol operation and removes only the active
  Love; the Match and its conversation stay intact.

### 4.4 Received Loves (incoming, private)

`#/dating?tab=likes` renders **Received Loves** and respects
`settings.showIncomingLikes`:

- `hidden`: empty list and count `0`; UI explains that incoming Loves are hidden.
- `count-only`: count `receivedLovesCount()` is available, but no sender cards/identities
  are rendered (`receivedLoves()` returns `[]`).
- `visible`: cards for non-dismissed, non-blocked, non-enforcement-hidden incoming
  Loves. Cards include **Send Love back** (hidden once matched), **Open chat** for
  matched Loves, **Dismiss**, **Public profile**, **Dating details**, **Block** and
  **Report**. Sending Love back reuses the deterministic match id and never creates a
  duplicate Match.
- Dismissing marks the incoming entry dismissed and adds a private pass; blocking
  unmatch locally and hides the sender; reporting opens the existing sealed Dating
  report modal.

---

## 5. Encrypted Unlike protocol extension

All Love/Unlike communication stays on the existing NIP-44 encrypted kind-4
`dating-envelope` channel (`messengerService.sendDatingLetter`). No new public event
kind is introduced and no outgoing/incoming Love list is ever published in clear.

### 5.1 `unlike` letter

`DatingUnlikeLetter` (`src/lib/datingProtocol.ts`):

```ts
interface DatingUnlikeLetter {
  v: 1
  type: 'dating-envelope'
  kind: 'unlike'
  unlikeId: string        // stable id for this withdrawal, e.g. dunlike_…
  likeId: string          // references the original outgoing Love record
  fromPubkey: string      // lowercase hex sender
  toPubkey: string        // lowercase hex recipient
  createdAt: number       // ms timestamp, monotonically >= like.sentAt + 1
}
```

- `normalizeDatingLetter` validates `unlikeId`/`likeId` with the existing bounded id
  regex (`3..96` safe chars) and required `fromPubkey`/`toPubkey` ownership checks.
- Unknown/older letter kinds still throw `ProtocolError` in normalization;
  `DatingService.onDatingLetter` catches and ignores them gracefully, so future/unknown
  kinds never break the app or mutate state.
- The letter is signed and encrypted with NIP-44 as a kind-4 DM with the existing
  hashed routing tags; relays see only ciphertext and timing, same metadata exposure as
  existing Dating letters/messages.

### 5.2 Private state additions and backward compatibility

`DatingPrivateState` (`schemaVersion: 1`, self-encrypted kind-30091) adds:

```ts
interface DatingOutgoingLikeRecord {
  likeId: string
  peerPubkey: string
  sentAt: number
  status: 'active' | 'withdrawn'
  withdrawnAt?: number
  unlikeId?: string
}

interface DatingIncomingLikeTombstone {
  likeId: string
  peerPubkey: string
  withdrawnAt: number
  unlikeId?: string
}

interface DatingPrivateState {
  // existing fields preserved
  liked: string[]                              // derived active outgoing pubkeys (legacy compatible)
  outgoingLikes: DatingOutgoingLikeRecord[]    // durable source of truth
  incomingLikeTombstones: DatingIncomingLikeTombstone[]
  // passed, blocked, matches, reports, appeals, profile, preferences, settings…
}
```

Normalization/migration rules:

- **Backward compatibility:** old private states that only contain `liked: string[]`
  are migrated into active `outgoingLikes` records with deterministic ids
  `dlegacy_<first 32 hex of peerPubkey>`, preserving prior Loves. `liked` is always
  recomputed as the active outgoing pubkey list for older clients.
- Withdrawn records are preserved with `status:'withdrawn'`, `withdrawnAt`, and
  `unlikeId`. If a stale `liked` array still contains a peer whose deterministic legacy
  record is withdrawn, normalization does **not** restore the active Love.
- If duplicate active records exist for one peer (e.g. corrupted or concurrent state),
  the newest `sentAt` wins and older records become `withdrawn`; `liked` is deduplicated.
- Incoming tombstones are deduplicated by `likeId`; malformed entries are dropped.

### 5.3 Ordering, delayed like replay and tombstone behavior

Receiver logic in `DatingService.onDatingLetter` / `applyIncomingUnlike`:

1. **Early tombstone on withdrawal:** when `unlike` arrives, the service records a
   tombstone for `letter.likeId` (and for the current incoming record's `likeId` when
   withdrawing it) before removing the incoming entry, then persists private state.
2. **Delayed/old like cannot restore withdrawn Love:**
   - any incoming `like` whose `likeId` exists in `incomingLikeTombstones` is ignored;
   - an incoming `like` for the same peer older than the current incoming like is
     ignored (tie-break by id);
   - a delayed `unlike` arriving before its `like` leaves a tombstone, so the late
     `like` with that id is still rejected.
3. **Legacy fallback:** if an `unlike` references a `likeId` not equal to the locally
   stored incoming id (for example a legacy record), the withdrawal still applies when
   `unlike.createdAt >= existing.createdAt`. This preserves compatibility with older
   `liked` state that lacks stable original ids.
4. **Blocked sender:** an `unlike` is still processed even if the receiver has blocked
   the sender, because it only removes a relationship and cannot be used to send new
   content. You cannot block Love and keep stale incoming Love alive.
5. **New Love after withdrawal:** a fresh `like` with a new `likeId` (created after
   the withdrawn record) is accepted normally and can reuse an existing Match without
   duplicating it.
6. **Sync:** sender optimistically marks the outgoing record withdrawn, sends the
   encrypted `unlike`, then publishes private state. On send failure the previous
   private state is restored (rollback/retry). Receiver persists tombstones and removes
   the incoming Love on both sides of reload/state sync.

### 5.4 Unlike ≠ Unmatch

`unlike` deliberately does **not** change `matches`:

- active Match records stay `status: 'active'`;
- match conversations and message history remain readable;
- future messages after unlike continue to work while the Match is active;
- `unmatch()` keeps its existing behavior: marks the match `unmatched`, sends the
  encrypted `unmatch` letter and disables future messages;
- `block()` keeps its existing behavior: local-private block and local unmatch.

### 5.5 Failure rollback & retry

`like()` and `unlike()` set the optimistic private state synchronously, send the
NIP-44 letter, and restore the exact previous state if sending throws. If private state
publishing fails locally, local cache state remains consistent with the optimistic
operation and the next private-state publish includes it. The UI exposes retry by
re-enabling **Love** after a failed send.

---

## 6. API additions (`window.NostrPub.dating` / `window.NostrWebRTC.dating`)

| Method | Description |
| --- | --- |
| `status()` | Now also includes `outgoingLoves` count. |
| `receivedLoves()` | Received Love view list; empty when `showIncomingLikes` is `hidden`/`count-only`. Each item includes `likeId`, sender, timestamp, `matched`, `matchId`, `card`. |
| `receivedLovesCount()` | Count for `visible`/`count-only`; `0` for `hidden`. |
| `outgoingLoves()` | Active private outgoing Loves with `likeId`, `peerPubkey`, `sentAt`, `matched`, `matchId`, `card`. |
| `loveState(pubkey)` | Full Love button state snapshot. |
| `like(pubkey)` | Returns `{ matched, match, likeId }`; idempotent; encrypted Love; may create/reuse match. |
| `unlike(pubkey)` | Sends encrypted `unlike` with stable `likeId`/`unlikeId`; returns `{ withdrawn, likeId, unlikeId }`; idempotent; never unmatches. |
| `incomingLikes()` | Backward-compatible visible unmatched incoming list. |

---

## 7. Privacy & security properties

- **Private Love lists:** outgoing Loves and incoming tombstones live only in
  NIP-44 self-encrypted kind-30091 state; Received Loves live in memory/derived from
  encrypted letters. No event publishes who loves whom in clear.
- **Private Dating data:** the public profile only reads the discoverable card built
  from allowed fields/photos; hidden profiles show no card; private photos require an
  active Match (`getPhotoForViewer` rejects `private`/unmatched `matches` photos);
  date of birth, personal info, preferences, reports, blocks and messages are never in
  public profile events.
- **Blocked/direct URL interaction:** a blocked target cannot be Loved via UI or API
  (`loveState.canLike = false`, `like()` throws with an Unblock reason), and blocked
  profiles are filtered from discovery/incoming lists. Reporting/moderation remains
  available from the shared profile/report modals.
- **Moderation:** platform profile reports from the profile route use
  `PlatformReportModal`; Dating cards/loves reuse existing Dating sealed report flows,
  governance/moderator checks and enforcement. Unknown letter kinds and malformed
  payloads are ignored without console exceptions or state changes.
- **XSS/content safety:** profile metadata comes from sanitized `profileService`
  parsers; website links use safe URL validation; post bodies render via Vue text
  interpolation and `NostrText` only turns validated npub mentions into internal
  anchors; no `v-html` is used.

---

## 8. Limitations and honest boundaries

- Relay metadata exposure for kind-4 Dating letters is unchanged: relays can see
  sender/recipient pubkeys, timing and ciphertext size; they cannot read `like`/
  `unlike` payloads. Traffic analysis remains possible; NIP-59 gift wrapping is not
  added to Dating letters in this change.
- Incoming Loves are session-memory entries derived from relay-delivered kind-4
  letters; tombstones are persisted in private state so reconnect/replay ordering is
  safe, but relays may still retain ciphertext history subject to their retention.
- Legacy `liked` entries have deterministic synthetic like ids; if an old client
  withdraws a legacy Love without referencing its original id, receiver fallback uses
  timestamps (`unlike.createdAt >= existing.createdAt`) as described above.
- NIP-05 verification depends on domain CORS/availability; unavailable verification is
  shown as unverified/checking and never blocks the public profile.
- Public profile queries depend on configured relays; missing relays/metadata still
  show the npub fallback and graceful empty states.

---

## 9. Verification

Automated coverage added/updated:

- **Unit** (`tests/unit/dating.test.ts`):
  - `unlike` letter normalization/rejection;
  - legacy `liked` migration to stable outgoing records;
  - withdrawn legacy records not restored by stale `liked`;
  - duplicate per-peer active record compaction;
  - incoming tombstone normalization/dedup/drop-malformed.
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
  - route metadata, NIP-05 verification, mentions, comments, following/following rows,
    search, back/forward, reload, direct hex URL, invalid identifier, profile actions
    (follow/unfollow, report, block/unblock), DM peer profile link, top-bar own profile,
    edit settings modal, notifications profile link, mobile overflow;
  - Dating integration: embedded editor update syncing to discovery, public card field
    privacy, hidden profile non-exposure, Love failure rollback/retry, Loved/Remove Love
    states, encrypted kind-4 letter privacy, duplicate/idempotent like, Received Loves
    privacy modes (hidden/count-only/visible), love back/match reuse, Remove Love sync,
    Unlike ≠ Unmatch with message survival, delayed old like tombstone rejection,
    unknown letter kind ignore, new Love accepted with new id, My Loves search/sort/
    filter/profile/dating detail/chat/confirm remove, Dating card photo navigation,
    Received Loves management controls, unlike while blocked, blocked direct-profile
    guard, reload persistence, no private data in public events.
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
