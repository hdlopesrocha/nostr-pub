# Nostr Pub Marketplace Architecture

This document describes the decentralised marketplace, shopping cart, checkout,
Bitcoin on-chain 2-of-3 escrow, arbitration, real-time payment tracking,
product versioning/moderation and the Nostr social/posts system.

The guiding split of responsibilities is:

- **Nostr** coordinates discovery, communication and signed event history.
- **Bitcoin** controls the money through a native SegWit 2-of-3 multisig script.
- **The app** is a stateless client: it never holds custody, never signs on behalf of a user and never needs the operator to run a Bitcoin node.

---

## 1. Module map

| File | Responsibility |
| --- | --- |
| `src/lib/categories.ts` | Hierarchical category registry, stable IDs, translations, kind-30074 category events |
| `src/lib/catalog.ts` | Cross-store product catalog, hierarchy filtering, search, facets, deprecated filtering |
| `src/lib/storeProtocol.ts` | Kind-30070 store / 30071 image / 30072 legacy order payloads, product versions, variants, availability |
| `src/lib/storeService.ts` | Store feed, images, drafts, product version bumps, pruning, NIP-09 deletion requests, local-only shadow stores |
| `src/lib/moderation.ts` | Multilingual banned-word scanner (crime, drugs, weapons, prostitution, contraband) |
| `src/lib/cart.ts` | Pure cart model, integer-safe totals, validation, seller grouping |
| `src/lib/cartService.ts` | Persistent local cart + encrypted self-addressed kind-30078 sync |
| `src/lib/orderProtocol.ts` | Immutable order snapshot v2, canonical terms hash, payment/order state enum, timeline events |
| `src/lib/orderService.ts` | Multi-seller checkout, encrypted order snapshot/update DMs, buyer/seller dashboards |
| `src/lib/bitcoinProvider.ts` | Modular Esplora providers, cross-checking, transaction/output validation, broadcast failover |
| `src/lib/paymentTracker.ts` | Real-time chain monitoring, confirmations, reorg/outage/stale handling, persistence |
| `src/lib/escrowBitcoin.ts` | P2WSH 2-of-3 multisig construction, descriptors, BIP174 PSBT creation/validation/finalisation, fee/UTXO helpers |
| `src/lib/escrowProtocol.ts` | Kind-30073 contracts, kind-1074 actions, deterministic state fold, v1 legacy + v2 2-of-3 |
| `src/lib/escrowService.ts` | Contract co-signing, chain-verified funding, release/refund/arbitration actions, tracking link |
| `src/lib/arbitratorProtocol.ts` | Kind-30075 signed arbitrator profile, fee policy, kind-30076 reviews and reputation aggregation |
| `src/lib/arbitratorService.ts` | Arbitrator discovery, profile verification/publication, reviews |
| `src/lib/disputeProtocol.ts` | Dispute messages, evidence attachments, actor validation, public reason labels |
| `src/lib/disputeService.ts` | Encrypted evidence/dispute messaging, arbitration accept/decide workflow |
| `src/lib/socialProtocol.ts` | Kind-1 posts/replies, kind-30077 chunked image/audio media, discussion/radio announcements |
| `src/lib/socialService.ts` | Social feed, media upload/fetch + sha256 verification, replies, discussions, radio announcements |
| `src/lib/audioProtocol.ts`, `audioRoomSession.ts`, `audioTopology.ts`, `audioPackets.ts`, `audioMedia.ts`, `vad.ts`, `audioService.ts` | Post audio conversations: PBKDF2 speaking permissions, moderation/request-to-speak, PTT/VAD privacy, encrypted P2P relay tree (see `docs/AUDIO_NETWORK.md`) |
| `src/lib/donationProtocol.ts`, `donationService.ts`, `profileService.ts`, `notifications.ts` | Chain-verified post donations (kind 30080), kind-0 profiles, in-app notifications |

UI views: `ProductsView`, `StoresView`, `StoreEditorModal`, `CartView`,
`CheckoutView`, `OrdersView`, `EscrowPanel`, `PaymentTrackingCard`,
`DisputesView`, `SocialView`, `SocialMediaAttachment`.

---

## 2. Product categories

- **Stable IDs** are independent of display names (`electronics`, `electronics.computers`, `food-beverages.fruits-vegetables`, ...). IDs are lowercase slugs validated by `CATEGORY_ID_RE`.
- **Hierarchy** is parent/child with unlimited practical nesting bounded by `MAX_CATEGORY_DEPTH = 8`; cycles and unknown parents are rejected by `validateCategoryDefinitions`.
- **Translatable names** live in `translations: Record<locale, name>`. Built-in English names are defaults; `displayName(id, locale)` resolves translations.
- **Descriptions/icons** are optional metadata.
- **No code change to manage categories**: anyone can publish a signed kind-30074 parameterized replaceable event (`d = categoryId`) containing the category definition (`v:1, type:'market-category'`). `CategoryRegistry.merge()` validates and merges custom definitions. Built-in categories remain available as defaults.
- **Products** carry:
  - `category`: legacy/display label,
  - `categoryIds`: ordered list of stable IDs, primary first (up to 8).
  - Normalized new products always include `categoryIds`; for legacy products missing it, `productCategoryIds()` derives IDs from the label/alias without mutating the legacy payload shape.
- **Shared metadata**: public store events include `["category", "<id>"]` tags for unique product category IDs, plus product JSON metadata. Private stores never leak category tags.
- **Unknown categories from other clients** are preserved as normalized stable fallback IDs (`x-<slug>`) and displayed using their original label. No product is lost because another client used an unknown category.
- **Filtering/search**: filtering by a parent category includes all descendants; filtering matches both IDs and labels; search indexes names, descriptions, categories, category IDs and translated search matches.

Example built-in tree:

```
food-beverages
  ├─ fresh-food
  ├─ meat-fish
  ├─ fruits-vegetables
  ├─ dairy
  ├─ bakery
  ├─ drinks
  └─ prepared-meals
electronics
  ├─ computers
  ├─ smartphones
  ├─ audio-video
  ├─ components
  ├─ accessories
  └─ networking
services
  ├─ professional-services
  ├─ repair-maintenance
  ├─ consulting
  ├─ development
  ├─ design
  └─ education
```

---

## 3. Product versioning, deprecation and moderation

### 3.1 Versioning

Each new/updated product stores:

- `schemaVersion: 2` (from `PRODUCT_SCHEMA_VERSION`),
- `productVersion`: monotonic integer, starts at 1 and increments whenever a seller changes product content,
- `status: 'active' | 'deprecated'`,
- `updatedAt`, `deprecatedAt?`, `supersededBy?`.

`storeService.saveStore()` enforces this even for API callers: it compares products with the previously stored payload and bumps versions on changes. Legacy products without these fields remain readable (`productVersionOf` defaults to 1, `isLegacyProduct` detects them) to preserve backwards compatibility.

### 3.2 Deprecation and Nostr deletion

- **Deprecated products are filtered out** of the catalog, search, facets, storefronts and cart validation (`isProductDeprecated`, `isProductListed`). They cannot be added to a cart or checked out.
- The store editor lets a seller deprecate/restore a product. The product remains in the store payload with `status: 'deprecated'` so other clients can also filter it.
- When products are removed, deprecated or replaced by a newer product version, `saveStore()` publishes a **NIP-09 deletion request (kind 5) referencing the superseded kind-30070 event IDs** (event-ID specific so the new store event is kept).
- `pruneDeprecatedProducts()` (UI “Remove old products & request Nostr deletion”) removes deprecated/legacy products from the store payload, republishes the store, removes unreferenced images (with their own NIP-09 deletion) and publishes NIP-09 for the old store versions. A store must keep at least one product; deleting the whole store remains a separate action.
- Because NIP-09 is a request and relays are not obliged to honour it, old events may persist on misbehaving relays. Filtering by `status` is therefore enforced client-side too.

### 3.3 Banned-word moderation (local-only shadow stores)

`src/lib/moderation.ts` contains a multilingual banned-word list covering crime,
drugs, weapons, prostitution and contraband in EN, PT, ES, FR, NL, DE, IT, PL,
SV, NO, DA, FI, CS, HU, RO, EL, TR, RU and UK. Matching:

- normalizes Unicode diacritics/case (so `cocaína`, `COCAÍNA`, Cyrillic/Greek terms match),
- uses whole-word / whole-phrase boundaries (so “begun” is not “gun”),
- scans product `name`, `description`, `category` and variant names/options.

When any product matches, **`storeService.saveStore()` does not publish anything**
(no images, no store event, no orders). It:

1. builds and signs a kind-30070 store event locally,
2. persists that event plus images in `nw.v1.stores.shadow.<pubkey>`,
3. saves the normal local draft (`nw.v1.store.draft.<pubkey>`),
4. indexes the store locally so the seller sees their saved store/product and receives the normal success UI.

The shadow store is loaded only for its owner on that device; nothing reaches
relays, other clients, the marketplace API/catalog or checkout. On a later clean
save (after removing banned wording), the real store is published and the local
shadow entry is removed. Shadow state is exposed for diagnostics/tests as
`storeService.isLocalOnlyStore(address)`, `stores.list()[].localOnly` is set on
the summary, and `localStorage` keys are documented above.

---

## 4. Shopping cart

### 4.1 Model and money

`CartItem` stores a stable line ID (`storeAddress:productId:variantId?`),
product/seller snapshot fields, integer `unitPriceMinor` (cents),
integer `quantity` (1–999), optional selected variant, availability/stock,
`shippingMinor` (flat per seller order in cents), currency, and timestamps.

All arithmetic is integer based:

- fiat amounts are integer minor units (`fiatToMinor`),
- line subtotal = `unitPriceMinor × quantity`,
- cart subtotal/shipping/total are summed as integers,
- Bitcoin conversion uses `satsFromMinor()` with `BigInt` rational arithmetic against the rate table,
- no JavaScript floating-point is used for totals.

Shipping is charged once per seller order (highest item shipping in each currency), not per unit.

### 4.2 Operations and validation

`cartService` supports add, increment, set quantity, remove, clear, line refresh,
validation and totals. Invalid quantities (non-integer, ≤0, >999, above stock),
out-of-stock or deprecated products are rejected.

Before checkout, validation checks every line against live store data:

- missing product / locked private store,
- deprecated product,
- price changed (minor units),
- currency changed,
- out of stock,
- insufficient stock,
- missing variant.

The UI offers “Accept live prices / availability” to refresh lines explicitly;
a seller price change never silently modifies an existing order snapshot.

### 4.3 Multi-seller cart

Items are grouped by seller (`storePubkey:storeId`). Each seller group shows
its own subtotal, shipping, totals and sats; checkout creates separate orders
per seller (and per currency) — products from different sellers never share an
escrow transaction or order ID.

### 4.4 Persistence and encrypted sync

- Local persistence key: `nw.v1.cart.v2.<pubkey|guest>`; survives reloads/restarts/sessions and syncs across browser tabs via `storage` events.
- Optional cross-device sync: NIP-78 kind-30078 parameterized replaceable event (`d = nostr-hall-cart-v2`) whose content is NIP-04 encrypted **to the user's own public key**. Relays see only ciphertext and generic tags (`d`, hashtag, marker). `cartService.mergeCartStates` resolves conflicts by newest item timestamp.
- Private cart details are never published publicly.

---

## 5. Checkout and immutable order snapshots

Checkout is a 4-step workflow: **Review → Delivery → Bitcoin escrow & arbitrator → Confirm**.

For each seller group at checkout:

1. Live cart validation runs first.
2. A unique `orderId` is generated (`ord_<base36 time>_<random hex>`).
3. Buyer and seller escrow keys are determined (buyer key derived from Nostr secret + orderId; seller key contributed when seller accepts).
4. Arbitrator identity, Bitcoin pubkey, payout address and disclosed fee (integer sats via `arbitratorFeeSatsFor`) are included.
5. `buildOrderSnapshot()` creates a schema-v2 snapshot containing:
   - order ID, buyer/seller pubkeys, store info,
   - items (product ID, name, description, category IDs, variant, quantity, integer unit price/currency, line subtotal, integer line sats),
   - subtotal/shipping/total in integer minor units and `totalSats`,
   - `escrowAmountSats = totalSats + arbitratorFeeSats`,
   - shipping/delivery details (encrypted DM only),
   - arbitrator snapshot and escrow terms (network, confirmation target, miner fee budget, buyer key/refund address, arbitrator key, participant pubkeys),
   - creation timestamp, expiration timestamp and expiration policy,
   - `termsHash = SHA-256(canonicalJson(snapshot without termsHash))`.
6. The buyer's device stores the snapshot locally and sends it to the seller as a **NIP-04 encrypted DM** (`type: 'order-snapshot'`). Shipping addresses, prices and item details are never published publicly.
7. The cart is cleared only after all seller DMs are accepted by at least one relay.

`normalizeOrderSnapshot()` rejects any later mutation: changing prices/items/totals or recomputing with an old hash fails. Negotiated escrow details (seller Bitcoin key, payout address, deposit address) are stored separately in `record.negotiatedEscrow` so the immutable `termsHash` is never changed.

---

## 6. Bitcoin on-chain 2-of-3 escrow

### 6.1 Script design

Marketplace escrow is native SegWit **P2WSH 2-of-3 multisignature**:

```
OP_2 <buyerBTCkey> <sellerBTCkey> <arbitratorBTCkey> OP_3 OP_CHECKMULTISIG
```

- Compressed secp256k1 public keys (33 bytes) in script order buyer, seller, arbitrator.
- Witness script hex: `52 21 <buyer> 21 <seller> 21 <arbitrator> 53 ae`.
- P2WSH output script: `OP_0 SHA256(witnessScript)` (`0020<32-byte hash>`).
- Descriptor export: `wsh(multi(2,<buyer>,<seller>,<arbitrator>))`.
- Addresses: `bc1q…` mainnet / `tb1q…` testnet.
- Any two of the three keys can spend: buyer+seller (normal completion / mutual refund), buyer+arbitrator (dispute refund), seller+arbitrator (dispute release). No single participant can spend. The operator controls no key.
- Legacy kind-30073 v1 contracts (2-of-2) remain readable for backward compatibility; all new marketplace orders use 2-of-3 v2.

### 6.2 Key isolation

- Buyer and seller per-order keys: `deriveEscrowKey(nostrSecretHex, orderId)` = scalar from `SHA-256("nostr-webrtc/escrow-key/v2|<secret>|<orderId>")`. Recoverable from the user's own Nostr key + order id; never transmitted.
- Arbitrator key: `deriveIdentityEscrowKeyPair(nostrSecretHex, pubkey)` with seed `"nostr-webrtc/escrow-wallet/v1|…"`; the public key is published in the arbitrator profile, the private key stays on the arbitrator's device.
- Payout/refund default wallets are deterministic P2WPKH addresses derived from the Nostr key; users may supply external Bitcoin addresses.
- Private keys never enter Nostr events, localStorage copies of events, logs, analytics, server code, environment files or GitHub. All signing happens client-side in `escrowBitcoin.ts` using audited `@scure/btc-signer`.

### 6.3 PSBT workflow (BIP174)

`@scure/btc-signer` builds/parses standard base64 BIP174 PSBTs. For each escrow spend:

1. Construct transaction with exactly one input spending the funded escrow UTXO, including `witnessUtxo` (script + amount) and the escrow `witnessScript`.
2. Outputs:
   - destination (seller payout for release, buyer refund for refund) = `utxoValue - minerFee - arbitratorFee`,
   - if `arbitratorFeeSats > 0`, a second output to the disclosed arbitrator payout address for exactly `arbitratorFeeSats`.
3. Sign with the initiator's key; publish the PSBT inside a kind-1074 `release-psbt` / `refund-psbt` action (public coordination data).
4. Every other participant **independently validates** before co-signing (`inspectEscrowSpendPsbt`):
   - exact input txid/vout, input amount, witnessUtxo script must equal the derived 2-of-3 P2WSH script,
   - witnessScript must equal the contract script,
   - exact output count, destination script, destination amount, disclosed arbitrator fee output and miner fee,
   - any extra/substituted output is rejected,
   - partial signatures must belong to the contract key set (`verifyEscrowPsbtSignatures`),
   - second signer must be a different participant.
5. Co-signer adds their partial signature, finalizes, extracts raw tx and computes expected txid.
6. Broadcast through the provider layer with `expectedTxid` verification; a provider returning a different txid is rejected and failover continues.
7. Publish `released`/`refunded` action with txid/raw tx/psbt action reference. The order only becomes **Payment Released / Refunded** after blockchain confirmation.

Fee/UTXO helpers in `escrowBitcoin.ts`:

- `estimateEscrowSpendVbytes()` / `estimateEscrowFeeSats()` — conservative P2WSH 2-of-3 input size + outputs,
- `selectEscrowUtxos()` — deterministic largest-first coin selection with dust/change handling,
- `createEscrowFundingPsbt()` — BIP174 funding PSBT sending `amountSats` to escrow and change to a change address, with optional signing when input `scriptHex` is supplied.

**Wallet compatibility:** not every Bitcoin wallet displays or signs P2WSH multisig PSBTs. The app uses standard BIP174 PSBTs and exports a standard output descriptor; signing inside the app uses `@scure/btc-signer`. External hardware/software wallet PSBT import/export is not yet wired into the UI; a wallet that cannot sign 2-of-3 P2WSH does not block use because each participant can use the in-app self-custodial signing flow (keys derive from their Nostr identity). The app never requires a specific custodial wallet or Lightning support.

### 6.4 Escrow lifecycle and actions

Kinds:

- **30073** escrow contract (parameterized replaceable, `d = orderId`). Each participant (buyer, seller, arbitrator) signs and publishes the identical contract terms. Contract is active (`matched`) only when all required signatures exist and normalized terms are byte-identical. Version 2 includes arbitrator pubkey/BTC key/payout address/fee, confirmation target, order terms hash; version 1 is legacy 2-of-2.
- **1074** escrow action (immutable). Validated by signer identity and role:
  - `funded` (buyer/seller/arbitrator for v2 after chain verification; buyer only legacy v1),
  - `delivered` (seller),
  - `disputed` (buyer or seller),
  - `arbitration-accepted` (arbitrator),
  - `arbitration-decision` with `decision: 'release'|'refund'` (arbitrator),
  - `release-psbt` / `refund-psbt` (participants per state rules),
  - `released` / `refunded` (a different participant than the PSBT initiator),
  - `cancelled` (buyer/seller before funding).
- State is a pure deterministic fold (`deriveEscrowState`) over sorted actions; invalid actors, wrong PSBT references, duplicate/terminal transitions are ignored, so out-of-order/duplicate/replayed relay events are harmless.

### 6.5 Funding verification

`escrowService.confirmEscrowFunding()` / `verifyEscrowDeposit()`:

- fetches address transactions and full transaction data through the chain client,
- compares output **scripts** (not just API-provided address labels) against the derived escrow script,
- requires `sum(outputs to escrow script) >= contract.amountSats`,
- requires `confirmations >= contract.confirmationTarget`,
- rejects provider disagreement (`consistent === false`),
- only then publishes `funded`.
- The payment tracker independently polls the chain; buyer auto-confirms when its tracker sees `ESCROW_FUNDED`. Any participant can verify/publish the funded action if a buyer disappears after paying (v2 rule).

### 6.6 Recovery strategy (explicit matrix)

The script has **no timelock branch and no unilateral recovery path**. This is intentional: a unilateral timeout (e.g. buyer-alone refund or seller-alone release) creates a theft vector if the other party received goods/funds. `recoveryLockTime` exists in contract metadata as a reserved field but **is not enforced by the current script**; no claim of timelock recovery is made.

| Missing participant | What the script allows | Practical result |
| --- | --- | --- |
| Buyer disappears | Seller + arbitrator can sign release or refund with 2-of-3 | Recoverable with arbitrator cooperation; seller/arbitrator can independently verify and publish a v2 `funded` action |
| Seller disappears | Buyer + arbitrator can sign refund (or release if agreed) | Recoverable with arbitrator cooperation |
| Arbitrator disappears | Buyer + seller can still cooperate to release or refund (2 of 3) | Recoverable if buyer and seller agree |
| Two participants disappear (e.g. buyer + arbitrator, seller + arbitrator, or buyer + seller) | Only one key remains; cannot reach 2 signatures | **Funds remain unspent in the escrow output indefinitely.** No script-level recapture exists; this is not a guaranteed-recovery design. |
| Transaction remains unspent for a long period | Nothing changes at script level | UI surfaces `ESCROW_EXPIRED` for unfunded orders and `RECOVERY_REQUIRED` for funded orders past the recovery window with no resolution; `RECOVERY_REQUIRED` is a prompt, not an enforced on-chain clawback. |

If a recovery timelock is desired in the future it must be designed as an explicit, independently tested script branch (e.g. CLTV/CSV with fixed destination constraints) and disclosed in the contract; it must not silently replace this 2-of-3 design.

---

## 7. Decentralised arbitration and disputes

### 7.1 Arbitrator discovery

- Profiles are self-signed **kind-30075** parameterized replaceable events (`d = arbitrator pubkey`) containing name, description, Bitcoin pubkey, payout address, supported networks (`mainnet`/`testnet`), fee policy (`flat` sats or percent basis points with min/max) and languages. Parsing enforces `event.pubkey === d === profile.pubkey`, a `p` tag for the signer, valid Bitcoin key/address for the selected networks.
- Buyers discover arbitrators from relay profiles, verify the signature/identity, inspect reputation and select one **before creating escrow**. There is no implicit operator arbitrator.
- Reviews are signed **kind-30076** events (one per reviewer/order), rating 1–5, optional outcome/comment. Self-reviews are rejected; aggregation deduplicates by arbitrator+reviewer+order. Reputation is advisory, not consensus truth.

### 7.2 Fee disclosure

- Fee policy is part of the selected arbitration profile and contract.
- `arbitratorFeeSatsFor()` computes integer sats (BigInt for percentage) with min/max bounds.
- The fee is shown in checkout per seller order, included in `escrowAmountSats`, stored in the order snapshot and contract, and paid only in the co-signed release/refund transaction output to the disclosed arbitrator payout address. It is never silently deducted.

### 7.3 Dispute workflow

1. Buyer or seller opens a dispute from a funded order with a reason category (`not_delivered`, `materially_different`, `damaged`, `seller_unresponsive`, `false_non_delivery`, `buyer_uncooperative`, `invalid_refund_request`, `other`).
2. Public action kind-1074 `disputed` carries only a generic reason label — no details or evidence.
3. Detailed description, communication and evidence are sent as **NIP-04 encrypted DMs** (`type: 'dispute-message'`) to the other participants (buyer, seller, arbitrator).
4. Evidence messages support text and up to 6 attachments with sha256 hashes; attachments are size-bounded to fit encrypted DMs, SVG/HTML is rejected. No evidence is ever published publicly.
5. Arbitrator accepts (`arbitration-accepted`) and reviews the encrypted evidence. They decide `release` or `refund` (`arbitration-decision`); the decision is a public minimal coordination action without evidence details.
6. Execution is on-chain: a matching release/refund PSBT is created (arbitrator or party) and co-signed by a second participant (arbitrator + buyer or arbitrator + seller), validated, broadcast and confirmed. A decision alone never moves funds.
7. Actors are checked against order participants and event signers (`validateDisputeActor`, `parseEscrowActionEvent`), so neither party nor relay can impersonate the arbitrator or forge a decision.

---

## 8. Real-time Bitcoin payment tracking

`paymentTracker` combines chain polling, provider failover/cross-checking, optional custom WebSocket-capable Esplora endpoints, browser `online`/`visibilitychange` recovery and encrypted Nostr coordination. **The blockchain is the source of truth**; Nostr/user claims can only set coordination overlays.

### 8.1 States

`AWAITING_PAYMENT`, `TRANSACTION_DETECTED`, `AWAITING_CONFIRMATIONS`, `DEPOSIT_CONFIRMED`, `ESCROW_FUNDED`, `AWAITING_SELLER_FULFILMENT`, `PRODUCT_SHIPPED`, `AWAITING_BUYER_CONFIRMATION`, `RELEASE_REQUESTED`, `AWAITING_SIGNATURES`, `RELEASE_TRANSACTION_BROADCAST`, `PAYMENT_RELEASED`, `REFUND_REQUESTED`, `REFUND_TRANSACTION_BROADCAST`, `REFUNDED`, `DISPUTE_OPENED`, `UNDER_ARBITRATION`, `DISPUTE_RESOLVED`, `ESCROW_EXPIRED`, `RECOVERY_REQUIRED`.

Chain-derived transitions (`deriveChainState`):

- no valid deposit → `AWAITING_PAYMENT` (or `ESCROW_EXPIRED` after expiry),
- deposit found with 0 confirmations → `TRANSACTION_DETECTED` (detection is not confirmation),
- 1..target-1 confirmations → `AWAITING_CONFIRMATIONS`,
- confirmations ≥ target → `ESCROW_FUNDED` (timeline also records `DEPOSIT_CONFIRMED`),
- release tx confirmed → `PAYMENT_RELEASED`, refund tx confirmed → `REFUNDED`.

Coordination overlays are rejected before the deposit is confirmed, so shipping/release/dispute claims cannot make an unfunded escrow look funded. Release/refund txids from Nostr are verified to exist, spend the deposit input, pay the expected destination script (when known) and be confirmed before final states; a reorg that drops confirmations reverts the state.

### 8.2 Robustness

- **Provider failover + cross-check**: queries multiple independent Esplora providers when no custom endpoint is configured; compares txid, confirmation state, block hash/height and output fingerprint. Disagreement sets `consistent=false` (surfaced to the user and blocks funding confirmation).
- **Response validation**: txid must match request, satoshi values must be safe integers, scripts hex-valid; API address labels are not trusted for payment verification. Esplora transaction outputs omit an explicit `vout` index in real mempool.space/Blockstream responses, so the parser falls back to the output array position (and still accepts an explicit index when present).
- **Outages/stale data**: transient network/provider errors preserve the last verified state, set `lastError` and `stale=true`, and back off exponentially. A confirmed state is not downgraded merely because a provider is unreachable.
- **Reorgs**: if a known deposit tx disappears or confirmations drop, state reverts and history records the reorg; release/refund confirmation loss reverts final state.
- **Retries/reconnection**: browser online and visibility events trigger immediate polling; `pollAll` retries failing records after backoff; polling is the fallback for providers without WebSocket support.
- **Duplicates/ordering/replay**: coordination updates are rejected if older than `coordinatedAt`, duplicate event keys are ignored, history is sorted chronologically and capped; timers disable duplicate in-flight polls.
- **Persistence**: tracked records persist per identity in `nw.v1.payments.v2.<pubkey>` so browser restarts resume monitoring.

### 8.3 Tracking UI

`PaymentTrackingCard` displays: amount in sats and BTC, optional fiat quote, deposit address, deposit txid + explorer link, confirmations / required threshold, current state, release txid + explorer link, refund txid + explorer link, network/used providers, consistency/warnings, last update timestamp and recent verified history.

Privacy: txids/addresses are not published publicly via Nostr; coordination actions only include txid for release/refund/funding where required for participants. Chain API queries leak queried addresses/txids to the provider.

---

## 9. Nostr event formats

All marketplace/social media chunk events below carry the app hashtag tag `["t", hashtag]` (configurable), keeping them isolated with existing relay filters. Public writes are signed by the user's identity (the optional NIP-07 signer covers standard public events; marketplace encryption/escrow key derivation still requires the local identity key). Marketplace coordination DMs and structured control JSON remain NIP-04 encrypted kind-4 messages; **new ordinary Messenger text/file DMs default to NIP-17** (kind-14/15 rumors sealed with NIP-44/NIP-59 gift wraps, sender copy, kind-10050 relay routing) while legacy kind-4 messages remain readable. Standard social reads (Subscriptions/Global kind-1 notes, kind-0 profiles, kind-3 follows, NIP-51 lists, NIP-23 articles, NIP-65/10050 relay lists) do not require the app hashtag; see `DEVELOPER_PROTOCOL_MANUAL.md` §25.

| Kind | Purpose | Privacy |
| --- | --- | --- |
| 1 (`NOTE`) | Social posts/replies/discussion/radio announcements | Public text; media refs/room metadata in tags; discussion password only inside post-linked event |
| 4 (`DM`) | Encrypted escrow requests, order snapshots, order updates, dispute messages/evidence, calls/location | NIP-04 ciphertext |
| 3 (`CONTACTS`) | Messenger contacts | Public contact list |
| 30069 / 1069 / 20069 | P2P rooms/signals | Public or password-AES-GCM |
| 30070 | Store + embedded products | Public or password-encrypted |
| 30071 | Store images | Public or encrypted |
| 30072 | Legacy cart lock/order | Public minimal (legacy compatibility) |
| 30073 | Escrow contract v1/v2 | Public (terms only, no private evidence) |
| 1074 | Escrow actions | Public coordination (minimal) |
| 30074 | Category definitions | Public |
| 30075 | Arbitrator profile | Public signed profile |
| 30076 | Arbitrator review | Public signed review |
| 30077 | Social media chunks (image/audio) | Public chunks with sha256 |
| 30078 | Encrypted cart sync | NIP-04 encrypted to self |
| 30079 | Audio room metadata | Replaceable; public policy/verifier config, no plaintext password |
| 1075 | Audio control | Regular; signed speaking requests/grants/revocations/moderation |
| 20070 | Audio presence | Ephemeral; presence + relay health/load metrics |
| 30080 | Donation config/request | Replaceable; public address/amount with chain-verified status in clients |
| 1984 | NIP-56 marketplace reports | Public report |
| 5 | NIP-09 deletion requests for superseded stores/images/orders | Public deletion request |

Validation and integrity:

- request/contract/action parsers validate schema version, IDs, pubkeys, addresses, integer amounts, relation to `d`/`order` tags and signer/actor equality;
- escrow states are deterministic folds with terminal-state protection; duplicate events are ignored by ID and sorted deterministically by createdAt/event time/id;
- order snapshots are hashed and immutable; duplicate snapshots with the same hash are idempotent, conflicting hashes are rejected;
- social service explicitly verifies kind-1 event signatures with `verifyEvent` and media chunks with SHA-256 before use;
- coordination messages carry timestamps/replay protection; attempts to set chain-authoritative states from DMs are ignored.

---

## 10. Blockchain provider integrations and trust

No Bitcoin node is required. Providers are modular (`ChainProvider` interface; Esplora provider implementation; custom base URL via `?btcApi=` query parameter or `localStorage` key `nw.v1.escrow.api`). Default providers: mempool.space and Blockstream Esplora (mainnet/testnet), cross-checked when used together. A configured custom endpoint is used exclusively to avoid leaking queries to public providers.

**Trust assumptions (explicit):**

- Public APIs are convenience indexers. They can be unavailable, rate-limited, censor or return stale/wrong data; they do **not** provide the verification guarantees of a full validating Bitcoin node.
- Cross-checking two providers reduces but does not eliminate the risk of correlated incorrect data; release/refund broadcast is validated by expected txid, and spending authority remains exclusively with the 2-of-3 script, not the API.
- Providers cannot move escrow funds or sign transactions.
- Querying a public API leaks the queried address/txid to that provider. Custom/self-hosted Esplora is supported for users who want to avoid this.
- Providers can be replaced by editing provider list/config in code (`bitcoinProvider.ts`) and passing a `BitcoinChainClient`; no protocol changes needed.

Config:

- Network: `?btcNetwork=testnet` or `localStorage['nw.v1.escrow.network'] = 'testnet'` (default mainnet).
- API base: `?btcApi=https://…/api` or `localStorage['nw.v1.escrow.api']`.
- Bitcoin testnet4 is supported through a custom Esplora endpoint (for example `?btcNetwork=testnet&btcApi=https://mempool.space/testnet4/api`): testnet3/testnet4 share the same `tb` address encoding, while the custom endpoint selects the testnet4 chain.
- No private keys in config/env; no developer-operated node or custodial service exists.

---

## 11. Security assumptions and protections

- **Fake payment claims**: Nostr `funded`/`released`/`refunded` events and DMs never alone mark payment confirmed/funded/released in the UI; chain verification and confirmation thresholds are required. Escrow UI caps status to chain-verified state for v2.
- **Transaction substitution**: every spend PSBT is inspected for exact UTXO, script, outputs, amounts and fee before co-signing; broadcast verifies returned txid equals locally computed expected txid.
- **Incorrect amounts**: integer satoshi/minor-unit arithmetic; dust limits; escrow funding requires output sum ≥ agreed amount; price changes detected at checkout.
- **Duplicate/malicious orders/events**: immutable terms hash, unique IDs, signer/actor checks, schema validation, role checks, replay/ordering checks.
- **Arbitrator impersonation**: profile d/p/signer equality, contract signer must be a participant, dispute actor validation, decision action must be signed by contract arbitrator pubkey.
- **Key isolation**: derived keys are local; no key material is published/logged/stored in events; app has no server component.
- **No custodial fallback**: if wallet/Bitcoin provider/relay infrastructure is unavailable, operations fail with clear errors rather than falling back to custody or Lightning escrow.
- **Private data**: shipping addresses, order prices/items, evidence/attachments, cart contents and escrow requests are encrypted DMs or self-encrypted events; public events carry only minimal coordination.

Known limitations (documented rather than hidden):

- P2WSH 2-of-3 has no script-level timelock/unilateral recovery; two missing participants make funds permanently unspent.
- Public blockchain APIs are not full-node validation.
- External hardware wallet PSBT signing UI is not implemented; in-app signing uses derived self-custodial keys.
- Product moderation shadow-stores intentionally keep the seller's UI in a normal saved state while nothing is published; operators of relays should additionally enforce their own moderation if required.
- NIP-09 deletion is best-effort; relays may retain deleted events.
- Social media attachments are chunked across kind-30077 events sized for common relay limits; very large files are rejected.

---

## 12. Nostr social / posts, media, P2P discussion and radio

- **Posts** are kind-1 notes with plaintext content compatible with other clients. Extra tags: `t=nostr-post`, `id`, `title`, media/music/room metadata, hashtags.
- **Replies** are kind-1 notes with NIP-10 `e` root/reply tags and `p` tags, rendered in threaded order.
- **Images and music/podcast audio** are uploaded as chunked **kind-30077** events (`d = mediaId-pN`), each validated for MIME/size, with a SHA-256 of the full data URL in the post's `media` tag. On playback/fetch the chunks are fetched from the author, concatenated, hash-verified (tampered media rejected) and rendered as `<img>` or `<audio>`. Allowed: PNG/JPEG/WebP/GIF and MP3/OGG/WAV/MP4/M4A/WebM/AAC/FLAC.
- **Post-linked P2P discussion group**: the post author can create a private WebRTC room with a generated random 24-char password and publish a kind-1 discussion announcement (`t=nostr-post-discussion`, `e` referencing the post, `room` JSON containing room key/ID/host/password). Only readers of the post/announcement see the room credentials, so the password is accessible only from the post. Joiners use `app.acceptRoomInvite(buildRoomInvite(...))`, which awaits the host's encrypted private offer slots and connects. Other clients/users cannot derive the room password from the public feed.
- **Radio Station / Podcast live streaming**: “Go live with microphone” creates a public WebRTC broadcast room (`mode: 'broadcast'`, audio cap only), shares the microphone (`setLocalTrack('mic', true)`) and publishes a kind-1 radio announcement with room info/status. Listeners join the room via the announcement. Existing P2P feed/HostRoomView/GuestSessionView handle WebRTC media; no media server is involved. Podcast episodes can also be posted as audio attachments.
- **Verification/privacy**: kind-1 events are signature-verified before indexing; media hash verification prevents relay tampering.
- **Integrated post audio conversations**: the redesigned Social UI uses the dedicated post audio protocol (kind 30079 metadata, kind 1075 permission/moderation controls, ephemeral 20070 presence and kind 20069 encrypted signaling) documented in [`AUDIO_NETWORK.md`](AUDIO_NETWORK.md). Speaking passwords are never published; only a PBKDF2-derived secp256k1 public-key verifier and request signatures are public. Listeners can join with mic off, request to speak, and authorized speakers use PTT or VAD over an encrypted dynamically balanced P2P relay tree rather than a full mesh or SFU. Legacy post-linked discussion announcement events remain readable/writable for backward compatibility but are not used by the new audio UI.
- **Post Bitcoin donations**: kind-30080 config/request events link a donation to a post and donor. Confirmed status and totals come only from chain verification in `donationService.ts`; pending/detected/failed/expired donations are not included in confirmed summaries. See `docs/AUDIO_NETWORK.md` and `REDESIGN.md` for details.

---

## 13. Deployment and configuration

- Web: static Vite build (`npm run build`) served from `dist/`; Android wraps the same `dist/` build (see `AGENTS.md`). Both platforms share the exact same code and features.
- No backend/database/custodial service; state is localStorage + Nostr relays + Bitcoin chain.
- Relay list/hashtag configured in Settings (`localStorage` keys `nw.v1.relays`, `nw.v1.hashtag`).
- Bitcoin network/API configured as described in §10.
- Android emulator/device uses the same WebView app; no extra native bridge is required for marketplace/social features (WebRTC/microphone permissions use existing native bridge).
- Tests: `npm run typecheck`, `npm test`, `npm run build`, optional Playwright e2e; Bitcoin tests use deterministic keys/mocked regtest-like chain HTTP responses and never real funds.
