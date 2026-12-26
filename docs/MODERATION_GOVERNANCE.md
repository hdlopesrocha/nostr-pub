# Nostr Pub Platform Moderation & Governance

This document is the architecture, protocol, security and trust reference for the unified
moderation and governance layer used by **Nostr Pub** (web app and the Android WebView
shell, which bundle the exact same `src/` build).

Nostr Pub has **no moderation backend or central database**. Moderation is an
event-sourced protocol over the existing Nostr relays: signed governance snapshots,
sealed reports/notes/appeals, encrypted evidence blobs and immutable signed action
events. Every shared service/API mutation guard and every deterministic client reducer
re-checks the current governance snapshot on each privileged action.

> **Core counting rule:** ordinary content/account moderation is **1-of-N** — any one
> active moderator with the required scope finalizes the decision. Escrow and dispute
> decisions are deliberately different: they require **`ceil(N/2)`** approvals from the
> currently eligible active moderators with the escrow/disputes scope. Hiding a button is
> never the security boundary.

---

## 1. Roles, scopes and the single governance registry

There is one role registry shared by posts, stores, products, profiles, Dating,
escrow/disputes and governance. It reuses the existing addressable
`kind 30095` (`DATING_GOVERNANCE`, marker `nostr-dating-governance`) event; no parallel
moderator list exists.

### 1.1 Scopes

`DATING_GOVERNANCE` moderator entries can carry an explicit `scopes` array:

| Scope | Authorizes |
| --- | --- |
| `posts` | Approve / reject / remove / restore posts (kind 1 social notes) |
| `products` | Product moderation, product metadata edits, store publishing bans |
| `stores` | Store moderation, store publishing bans |
| `profiles` | Platform profile warnings, suspensions, restrictions, removals |
| `dating` | Dating reports and Dating-profile moderation (Dating-scoped enforcement only) |
| `escrow` | `ceil(N/2)` quorum approvals for escrow decisions |
| `disputes` | `ceil(N/2)` quorum approvals for dispute decisions |
| `governance` | Appointing, suspending, restoring and removing moderators |

- **Configured governance roots** always have every scope and are always authorized
  governance authorities.
- **Legacy entries without explicit `scopes`** default to **`dating` only**. This
  prevents a legacy Dating moderator from silently gaining platform-wide authority.
- Governance entries may also carry `suspendedAt`, `suspendedUntil` and `reason`.
- Scope-specific restrictions are enforced on every action: a `posts` moderator cannot
  remove a product, a `dating` action does not remove a profile from the social feed or
  marketplace, and a `profiles` action applies across posts, stores and Dating but does
  not grant `dating` report access.

### 1.2 Active moderator eligibility

A moderator entry is active at timestamp `t` when:

- `addedAt <= t`;
- `removedAt === null` or `t < removedAt`; and
- not currently inside a suspension window (`suspendedAt <= t < suspendedUntil`; a
  missing `suspendedUntil` means indefinite suspension until restored).

Configured roots are active at all times regardless of governance entries. Latest
valid governance snapshot wins by highest `sequence`, then `updatedAt`, then signed
event time (and deterministic event id tie-break in rootless mode).

### 1.3 Immediate demotion, revocation and suspension

- Every protected service/API call (`moderate`, `listCases`, `getEvidenceDataUrl`,
  adding notes, governance mutations, quorum approvals, store publishing guards,
  social/store/Dating publish guards) checks the **current** governance state immediately.
- The deterministic reducer also validates the signer's scope and eligibility at the
  signed action timestamp; actions signed after removal/suspension are rejected on every
  honest client, including under stale replay or cache refresh.
- No stale client claim of a role is trusted. Demoted/removed moderators lose dashboard
  access, cannot decrypt reports sealed after their removal and receive authorization
  errors for new actions.
- Past actions signed while the actor was active remain valid historical audit records.

---

## 2. Bootstrap trust model

The protocol supports two explicit deployment modes.

### 2.1 Root-mediated bootstrap (recommended)

When `trustedRoots` is non-empty (configured via localStorage
`nw.v1.dating.governanceRoots`, `VITE_DATING_GOVERNANCE_PUBKEYS`, URL query
`?datingGovernanceRoots=` / `?datingGovernanceRoot=`, or the built-in default
repository root), only root-signed `30095` events are valid. With zero appointed
moderators the Moderation page enters setup mode where a configured root signs in and
appoints the first moderator (or itself). Other identities cannot bootstrap.

Production deployments should configure their own governance roots out-of-band. The
built-in root/first moderator
(`npub1vllnekxk2gqhmahcspn90n95a2plr3ldc2t8jk9r23vlj550lzzqfycvmr` /
`67ff3cd8d652017df6f8806657ccb4ea83f1c7edc2967958a35459f9528ff884`) is a convenience
deployment default, not an immutable protocol rule.

### 2.2 Rootless open bootstrap (when roots are explicitly empty)

If the root list is explicitly empty, the first authenticated identity may publish a
signed `30095` `sequence: 1`, `bootstrap: true` governance event appointing itself as an
active governance moderator with all scopes. This path is designed to be:

- **Non-forgeable:** the bootstrap payload must appoint its own signer, sequence must be
  1, `bootstrap` must be `true`, and the signer must have an active `governance` scope.
  A non-bootstrap `sequence: 1` event or a signer not appointed in the payload is
  invalid.
- **Closed automatically:** once any active appointed moderator exists, every new
  bootstrap attempt is rejected (`Bootstrap is closed`). Subsequent governance updates
  must have a higher sequence and be signed by an active governance-scope moderator from
  the previous snapshot.
- **Concurrency-safe and deterministic:** concurrent bootstrap attempts are ordered by
  `sequence`, `updatedAt`, signed `created_at` and then event id, independent of relay
  delivery order, selecting exactly one winner. Clients receiving both attempts converge
  to the same winner.
- **Auditable:** bootstrap publishes both the governance event and an immutable
  `moderator-role-change` audit action.

**Relay retention requirement.** In rootless mode each governance sequence is stored with
a per-sequence addressable tag (`d = "dating-governance:<sequence>"`) instead of a single
`d = "dating-governance"`. This keeps every signed sequence on relays: normal addressable
replacement would erase the bootstrap/authorization history that rootless chain
validation depends on. If relays prune or lose earlier rootless events, new clients
fail closed rather than trusting an unverifiable snapshot. Root-mode deployments keep
the canonical `d = "dating-governance"` tag.

**Trust assumptions.** Open bootstrap is inherently first-claimant trust-on-first-use; a
malicious actor who wins the first valid bootstrap controls governance until roots are
configured. It is intended for local/demo/community deployments that explicitly clear
roots, not as a substitute for an externally anchored production root. Nostr timestamps
are self-asserted; honest clients schedule monotonically increasing governance event
timestamps, but a malicious signer can backdate a validly signed event within
protocol bounds. Configured roots remain the strong anchor.

---

## 3. Escrow and dispute quorum (`ceil(N/2)`)

Escrow/dispute decisions are intentionally separate from ordinary 1-of-N moderation.

- **Scope:** `dispute` targets use active moderators with `disputes` scope; `escrow`
  targets use active moderators with `escrow` scope.
- **N:** the number of currently eligible active moderators for that target type
  (configured roots are included because they have all scopes).
- **Required approvals:** `ceil(N / 2)` (never 0 when N > 0).
- **Approval validation:** each approval is an immutable kind-1076 `quorum-approve`
  action signed by an eligible moderator at the approval's signed timestamp. Duplicate
  approvals from the same moderator count once; replayed events are ignored; a moderator
  listed in `conflictPubkeys` (buyer, seller, selected arbitrator) is rejected.
- **Finalization:** the approval that reaches the threshold deterministically finalizes
  the decision (`release` or `refund`). Once finalized, the outcome stays final and no
  further approvals (including conflicting decisions) may change it.
- **Pending recalculation:** every evaluation and action recalculates valid approvals
  from the current governance eligibility history. If a moderator is demoted,
  suspended, removed or loses the required scope while approvals are pending, their
  approval is excluded and the threshold is recalculated. `N` and required threshold are
  recomputed at read time; previously supplied approvals from still-eligible moderators
  remain, while excluded approvals do not count.
- **Escrow lifecycle safety:** the selected arbitrator still publishes the normal
  escrow `arbitration-decision` action after the quorum finalizes, and the existing
  2-of-3 Bitcoin P2WSH signing, PSBT validation, release/refund safety and fee checks
  are unchanged. Governance approves the public decision; it never gains Bitcoin keys
  or bypasses multisig.
- **Legacy compatibility:** the legacy single-arbitrator path remains allowed only
  while governance is still in `setupMode` (zero appointed moderators) and no quorum
  approvals have been submitted. Once appointed moderators exist or a quorum process
  starts, `ceil(N/2)` approvals are mandatory before `disputes.decide` or the escrow
  arbitration action can publish.

Every finalized quorum writes a signed immutable audit action with eligible moderators,
required threshold, valid approvals and the decision. The audit log and UI display
both the 1-of-N ordinary rule and the `ceil(N/2)` quorum rule so they are not confused.

---

## 4. Ordinary moderation (1-of-N) and enforcement

Any **one** active moderator with the matching scope finalizes ordinary moderation.
There is no second approval requirement and no multisig for content/account decisions.

### 4.1 Content targets

| Target | Target id key | Actions | Derived state |
| --- | --- | --- | --- |
| Post | `post:<eventId>` (kind 1) | `approve`, `reject`, `remove`, `restore` | Rejected/removed/restricted posts are hidden from feeds, replies, API lists and stale replays until restored |
| Store | `store:<storeAddress>` | `approve`, `reject`, `remove`, `restore` | Hidden from store directory/detail/catalog/API for everyone except owner-context restriction explanations; owner sees restriction status |
| Product | `product:<storeAddress>#<productId>` | `approve`, `reject`, `remove`, `restore`, `edit` | Hidden from catalog, store product grids and APIs; edits overlay corrected name/description/category/price/currency on read as an audited moderation correction |

All actions are immutable signed kind-1076 events with actor, target, previous/resulting
state, reason, policy, optional category and timestamps. Product edits and other content
actions are recorded in case history and the unified audit log.

### 4.2 Profile enforcement (platform scope)

Platform `profile` actions are separate from Dating-scoped actions:

- **warning** increments the target's warning count and does not block alone.
- **suspend** with signed `expiresAt` blocks publishing and hides the profile's posts,
  stores and Dating profile until expiry.
- **restrict** blocks publishing until expiry or until overturned; it does not delete
  the profile.
- **remove** permanently hides posts/stores/Dating and blocks publishing until an
  appeal overturns it.

Enforcement is derived deterministically from immutable actions by every client.
The underlying Nostr key and unrelated account data are never deleted or revoked by
moderation. A `dating`-scope action only affects Dating; it does not hide the member's
social posts or marketplace stores.

### 4.3 Store-specific publishing bans

A store publishing ban is keyed by `storeAddress:targetPubkey` and scoped to exactly
one store address and one user pubkey:

- **Permanent or expiring:** `store-ban` with optional `durationHours` / signed
  `expiresAt`; `store-unban` lifts it. Expiry and lift state are computed at read time
  from signed timestamps, with no server cron.
- **Enforcement:** `storeService.saveStore` rejects create/edit/republish/submission for
  that store address/user before publishing. Store lists, detail, catalog and public API
  hide a banned store from other users (`owner` retains visibility and an explanation).
  Replay-resistant filtering derives from signed actions, so stale relays/caches cannot
  restore a banned store to public views.
- **Other stores unaffected:** banning a user from one store does not ban other store
  addresses or unrelated platform features unless a separate profile-wide sanction
  applies.
- **User explanation & appeal:** blocked saves and the Stores/Moderation UI display the
  reason, expiry (or permanent), scope ("other stores are unaffected") and how to appeal
  to active moderators with the store address and reason. Moderators can lift the ban
  through the Moderation dashboard or API, and both ban and lift are audited.

### 4.4 Unified reports workflow

Platform reports reuse the sealed `kind 30094` envelope with a `platform-report`
payload; Dating reports use the same envelope with `dating-report`; legacy public NIP-56
kind-1984 marketplace reports remain supported and appear in the unified dashboard.

- **Targets:** post, product, store, profile; Dating continues to target Dating
  profiles. Categories cover spam, scam, impersonation, harassment, threats,
  inappropriate content, financial solicitation, privacy violation, underage, counterfeit
  and other, with labels and validation.
- **Submission:** category, description, optional context, optional encrypted evidence
  screenshots, rate limits, duplicate checks, self-report rejection. Reports are sealed
  with a random AES-256-GCM key NIP-44-wrapped to active moderators/roots with the
  relevant scope and to configured roots.
- **Case workflow:** statuses (`pending`, `under_review`, `additional_info_requested`,
  `resolved_no_violation`, `resolved_warning_issued`, `resolved_temporary_suspension`,
  `resolved_profile_removed`), assignment, internal sealed notes, actions, per-case
  history, 24h report count/possible coordinated-reporting warning, and unified audit
  log. Dashboard UI and `window.NostrPub.moderation` APIs expose the workflow, plus
  `window.NostrPub.dating.moderation` compatibility.
- **Evidence:** re-encoded screenshots are encrypted in chunks (`kind 30098`) with
  180-day signed retention expiry (`30097`/`30098`/`30099` reused); evidence viewers are
  restricted to active moderators with the relevant scope, refuse expired evidence, and
  record access in the local evidence-access log/audit view.
- **Audit:** immutable signed kind-1076 actions record ordinary decisions, store bans,
  quorum approvals/finalization, governance role changes and bootstrap; governance
  snapshots are also audited. Moderator UI includes governance, reports, content,
  store bans, quorum and full audit views.

---

## 5. Dating privacy and confidentiality

Unified moderation does **not** give moderators access to Dating private data:

- Match messages, matches-only/private photos, preferences/private profile state and
  private attachments remain encrypted with keys that moderators never receive.
- A Dating report includes only content the reporter explicitly selected (selected
  messages) and evidence images they deliberately attached; moderators cannot browse or
  decrypt unsubmitted private messages/photos/preferences.
- Reporter identity is confidential from the reported member by default: report
  envelopes contain no target `p` tag and encrypted payloads are not readable by the
  target. Relays still observe the reporter's signature/timestamp, recipient keys,
  event size and existence; legacy kind-1984 reports remain public plaintext by design.
- Internal moderator notes are sealed to active moderators and never shown to reporters
  or targets.
- Sealed report recipients are chosen at submission time from currently eligible
  moderators with the relevant scope. A moderator appointed later cannot decrypt older
  reports (new reports are sealed to the new active set); a removed moderator loses API
  access immediately (though a previously authorized key holder who retained an old
  recipient key could still decrypt an old envelope they already received — see §7).

---

## 6. API and UI surface

- **Route/UI:** `#/moderation` (`ModerationView.vue`) with setup/bootstrap banner,
  reports dashboard, direct content moderation (posts/stores/products), store bans,
  separate escrow/dispute `ceil(N/2)` quorum panel, governance/scopes/roles, audit
  history and affected-user restrictions/appeals status. `PlatformReportModal.vue` is
  wired into social posts/authors, store/product reporting and product details; owner
  restriction banners appear in Stores/Moderation; Disputes and Dating link to the
  unified flow.
- **API (`window.NostrPub.moderation`):** governance status/roots/bootstrap/moderator
  management, report submission/list/cases/evidence access log and appeals
  (`submitAppeal`), `moderate` plus typed helpers (`approvePost`, `rejectProduct`,
  `editProduct`, `banStorePublisher`, `unbanStorePublisher`, content/profile/store
  helpers), restrictions/profile/store-ban checks, quorum threshold/dispute
  quorum/approve, audit and governance audit logs. Notes and appeals are sealed to
  moderators with the relevant case/profile scope, not every moderator indiscriminately.
- **Compatibility:** `window.NostrPub.dating.moderation` remains available and shares
  the same kind-30095/1076/30094/30097/30098/30099 events. `KINDS` values are unchanged.

---

## 7. Serverless enforcement, limitations and migration notes

- **No backend means modified clients cannot be forced to comply.** Honest clients,
  shared services and APIs enforce the protocol on every mutation and derive enforcement
  deterministically from signed events; a modified client or relay can ignore hidden
  state, display hidden content, refuse to broadcast or selectively withhold events.
  Relays cannot be forced to delete another author's events; hiding is verifier-side.
- **Self-asserted timestamps:** signers choose event/payload timestamps. Reducers reject
  payload/event time mismatches beyond tolerance and reject actions signed after
  removal/suspension under honest replay, but a malicious former moderator could sign a
  validly backdated event claiming action before removal. Configured roots and trusted
  relay policies reduce this risk; it cannot be eliminated without a trusted clock or
  backend.
- **Rootless history retention:** rootless chain validation requires earlier governance
  sequence events to remain available (per-sequence `d` tags help relays retain them).
  If relays prune them, new clients fail closed. Production deployments should configure
  roots.
- **Open bootstrap:** first claimant wins; an attacker can race or backdate timestamps.
  Root-mediated bootstrap is the secure production path.
- **Evidence access audit is local:** evidence access events are recorded in the
  moderator client/service memory and audit view; they are not portable signed events
  across devices. Evidence chunks are public ciphertext with NIP-40 expiry; relays may
  retain expired or already-downloaded data, and retention is best effort.
- **Recipient rotation:** old reports are sealed to the moderator set at submission
  time. Newly appointed moderators cannot decrypt old reports; removed moderators may
  still possess encrypted ciphertext or old keys they previously had. Report content is
  never retroactively re-sealed.
- **Relay metadata:** relays observe event kinds, pubkeys, timestamps, hashtags,
  recipient keys, evidence chunk sizes and all public action payloads/reasons. Public
  audit reasons must stay policy-focused and must not contain reporter identities or
  sensitive report content. Sealed report descriptions/evidence stay encrypted to
  recipients.
- **Migration/compatibility:** existing Dating governance/action/report/evidence events
  remain readable. Legacy governance entries without scopes are Dating-only to avoid
  silent privilege escalation. Legacy NIP-56 kind-1984 marketplace reports remain
  aggregate/hidden by their existing rules and are visible to moderators in the
  dashboard. Existing 1-of-1 Dating moderator tests/services keep working through shared
  reducers; new platform scopes must be explicitly granted.
- **No independent security audit:** this custom Nostr-based moderation protocol and
  its cryptography have not had an independent third-party security audit. Current
  moderation, sealed-report and anonymous-governance cryptography still requires the
  local `nsec` identity key; the optional NIP-07 signer covers standard public social/relay
  events only, and NIP-46/NIP-55 signers are not implemented.

---

## 8. Verification

- Unit tests (`tests/unit/platform-moderation.test.ts` and existing Dating suites) cover
  scopes/legacy safety, immediate revocation/suspension, bootstrap determinism/closure,
  1-of-N content/product/store/profile actions, store-scoped bans/expiry/lift, scope
  isolation, `ceil(N/2)` for N=1..6, duplicate/conflict/scope/demotion recalculation,
  escrow isolation, report payload privacy and per-sequence rootless addressing.
- E2E tests (`tests/e2e/moderation.spec.ts`) cover root-mediated and rootless bootstrap
  including concurrent attempts, scoped 1-of-N post/product/store moderation, product
  edits, store bans and lift, cross-platform profile removal (including Dating publish
  block), sealed profile post report UI + evidence + sealed notes, reporter/evidence
  confidentiality, evidence access audit, immediate demotion, audit history, quorum
  approvals/duplicate rejection/pending recalculation after demotion, and unified UI
  responsive dashboard.
- Always verify with `npm run typecheck`, `npm test`, `npm run build`, relevant
  Playwright specs and `npm run android:apk` so the signed Android APK bundles the same
  web build.
