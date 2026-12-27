# Nostr Pub Release Protocol

This document defines how Nostr Pub versions, Android APKs, GitHub Releases and
GitHub Pages deployments are managed. The protocol is enforced by scripts,
GitHub Actions workflows and the in-app **Releases & versioning** section
(`#/api` → `#releases`).

**Distribution rule:** APKs are downloaded **only** from GitHub Release assets
in this repository. GitHub Pages (and `public/` / `dist/`) must never host an
APK.

## 1. Version single source of truth

- **Semantic Versioning:** `MAJOR.MINOR.PATCH` stored in `package.json` (`version`).
- `package-lock.json` root version must match `package.json`.
- **Git tags:** annotated tags named `vX.Y.Z` (for example `v1.1.0`). Tags are
  immutable; never move, delete or reuse a published tag/version.
- **Web app:** Vite injects `__APP_VERSION__` from `package.json` at build time
  (`src/lib/version.ts`), so the footer, `window.NostrPub.version`
  (and legacy aliases `window.NostrHall.version` / `window.NostrWebRTC.version`)
  and Android docs all show the same version.
- **Android APK:** `android/app/build.gradle` reads `package.json`:
  - `versionName = X.Y.Z`
  - `versionCode = MAJOR * 10000 + MINOR * 100 + PATCH`
    (e.g. `1.1.0` → `10100`, `1.1.1` → `10101`, `1.2.0` → `10200`).
  - Android requires the `versionCode` to be strictly increasing for updates;
    never lower it or reuse a published version for a different APK.
- **Android APK release assets (standard naming):** every stable GitHub Release
  publishes the immutable versioned APK `NostrHall-vX.Y.Z.apk` and its
  byte-identical latest alias `NostrHall-latest.apk`. Public/portfolio "latest"
  links use
  `https://github.com/hdlopesrocha/nostr-pub/releases/latest/download/NostrHall-latest.apk`
  so they always resolve to the newest stable release; version-pinned links use
  `https://github.com/hdlopesrocha/nostr-pub/releases/download/vX.Y.Z/NostrHall-vX.Y.Z.apk`.
- **Current in-app download URL:** the main-page button, top-bar APK button, footer
  link and in-app docs use `ANDROID_APK_URL` from `src/lib/appLinks.ts`, which
  points at the version-pinned `releases/download/vX.Y.Z/NostrHall-vX.Y.Z.apk`.
  The Android update check reads
  `https://api.github.com/repos/hdlopesrocha/nostr-pub/releases/latest` and builds
  the newer asset URL from the same repository. `NostrHall-android.apk` remains a
  legacy compatibility asset for older clients; new links must use
  `NostrHall-latest.apk` / `NostrHall-vX.Y.Z.apk`. `VITE_ANDROID_APK_URL` is only an
  explicit build-time override for unusual self-hosted mirrors.
- `npm run release:check [vX.Y.Z]` validates the package/lock/tag version contract
  and rejects a forbidden `public/NostrHall-android.apk` file.

## 2. Version bump commands

```bash
npm run version:show          # print current package.json version
npm run version:patch         # 1.1.0 -> 1.1.1
npm run version:minor         # 1.1.0 -> 1.2.0
npm run version:major         # 1.1.0 -> 2.0.0
node scripts/set-version.mjs 1.5.0   # explicit semver
```

The script updates `package.json` and `package-lock.json` only. Android and web
versions (including the APK release URL) derive automatically from
`package.json` during the next build.

## 3. Maintainer release procedure (canonical)

1. Start from a clean, up-to-date `main` branch and ensure CI is green.
2. Bump the version:
   ```bash
   npm run version:minor        # or version:patch / version:major / explicit
   ```
3. Build and run the full local verification suite:
   ```bash
   npm run typecheck
   npm test
   npm run build
   npm run test:e2e
   ```
4. Build the signed Android APK from the new version and stage it for release:
   ```bash
   npm run android:apk          # writes release/NostrHall-android.apk (NOT public/)
   ```
   Requires `android/keystore/nostrhall-release.jks` and
   `android/keystore.properties` (create once with
   `bash scripts/gen-android-keystore.sh`; both files are git-ignored). Keep the
   keystore safe: all future APKs must be signed with the same key to install as
   updates. The build writes `versionName`/`versionCode` from `package.json`.
   `release/NostrHall-android.apk` is only a workflow input for the GitHub
   Release; it is never copied to `public/` or `dist/`.
5. Commit the version bump + staged APK, then push `main`:
   ```bash
   git add -A
   git commit -m "chore(release): v1.1.1"
   git push origin main
   ```
6. Create and push the annotated release tag:
   ```bash
   npm run release:tag          # verifies clean tree, lock version + release/NostrHall-android.apk
   git push origin v1.1.1
   # or: npm run release:tag:push
   ```
7. The **Release** GitHub Actions workflow runs on the pushed tag and:
   - validates the tag is strict `vX.Y.Z` and matches `package.json`/lock;
   - runs `npm ci`, `npm run typecheck`, `npm test`, `npm run build`;
   - verifies the signed APK at `release/NostrHall-android.apk` (or rebuilds it
     if repository signing secrets are configured — see §4) and checks
     `versionName` matches the tag;
   - asserts that `dist/` contains no APK (`dist/NostrHall-android.apk` absent);
   - packages release assets:
     - `NostrHall-vX.Y.Z.apk` (versioned signed APK)
     - `NostrHall-latest.apk` (byte-identical latest alias)
     - `NostrHall-android.apk` (legacy compatibility alias of the same APK)
     - `NostrHall-web-vX.Y.Z.zip` (production web build only, no APK)
     - `SHA256SUMS.txt`
   - publishes the GitHub Release `Nostr Pub vX.Y.Z` (notes from
     `docs/releases/vX.Y.Z.md` when present, otherwise auto-generated notes) and
     uploads the assets (or re-uploads assets with `--clobber` when re-run);
   - verifies `NostrHall-vX.Y.Z.apk`, `NostrHall-latest.apk` and legacy
     `NostrHall-android.apk` download from the GitHub Release and match the
     staged APK byte-for-byte;
   - then deploys **only the web build** (`dist/`, built with `VITE_BASE_PATH=/nostr-pub/` for the
     current repository Pages path; Android builds keep the default `/nostr-webrtc/` inline path)
     to the `gh-pages` branch, updating https://hdlopesrocha.github.io/nostr-pub/ (the legacy
     `/nostr-webrtc/` Pages deployment remains served separately). Previous hashed assets are kept
     on `gh-pages` (`keep_files: true`) so browsers holding a cached `index.html` from the previous
     deploy can still load its JS/CSS instead of showing a blank/broken app during rollout. The standard latest
     download URL is
     https://github.com/hdlopesrocha/nostr-pub/releases/latest/download/NostrHall-latest.apk.

## 4. GitHub Actions workflows and signing secrets

### `CI` (`.github/workflows/ci.yml`)
Runs on pushes to `main`, pull requests and manual dispatch:
- `web`: `npm ci`, `release:check`, typecheck, unit tests, web build; uploads dist.
- `android`: debug Android build (`assembleDebug`) and artifact upload.
- `e2e`: Playwright suite against the local dev relay + Vite using Chrome.

### `Release` (`.github/workflows/release.yml`)
Runs on `v*.*.*` tag pushes and manual `workflow_dispatch` with an existing
strict `vX.Y.Z` tag. The manual dispatch is used to re-publish/redeploy an
existing release without moving its tag.

**Signing:** By default the workflow verifies and releases the signed APK
committed at `release/NostrHall-android.apk` (built locally with the release
keystore in step 4). Optional repository secrets let GitHub rebuild the APK:

| Secret | Meaning |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | Base64 of the release `.jks` keystore (must be the same key as previous releases for update compatibility) |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Key alias (defaults to `nostrhall`) |
| `ANDROID_KEY_PASSWORD` | Key password |

If `ANDROID_KEYSTORE_BASE64` is unset, the workflow uses the committed signed APK
at `release/NostrHall-android.apk` after verifying its signature and
`versionName`. Do **not** replace the keystore between releases unless you
intentionally start a new signing identity (existing installs would need
uninstalling).

## 5. GitHub Release assets and checksums

Each GitHub Release contains:
- `NostrHall-vX.Y.Z.apk` — immutable versioned signed Android APK;
- `NostrHall-latest.apk` — byte-identical latest alias, used by public "latest"
  download links;
- `NostrHall-android.apk` — legacy compatibility alias of the same APK (kept while
  older clients still reference the historical name);
- `NostrHall-web-vX.Y.Z.zip` — static production web build (`dist/`, no APK);
- `SHA256SUMS.txt` — SHA-256 checksums for all release files.

The release workflow publishes the GitHub Release and verifies the APK assets
before deploying the web app to Pages. Pages serves no APK and `public/` contains
no APK. Download the current APK from its standard latest asset:
<https://github.com/hdlopesrocha/nostr-pub/releases/latest/download/NostrHall-latest.apk>
(or the version-pinned URL `releases/download/vX.Y.Z/NostrHall-vX.Y.Z.apk`).

Verify downloads locally:
```bash
sha256sum -c SHA256SUMS.txt
apksigner verify --verbose NostrHall-latest.apk
```
GitHub Releases page: https://github.com/hdlopesrocha/nostr-pub/releases

## 6. Hotfixes, rollback and pre-releases

- **Hotfix:** branch from `main` (or the affected tag), apply the fix, run
  `npm run version:patch`, rebuild/stage the APK (`npm run android:apk`), run
  local verification, commit, tag `vX.Y.(Z+1)`, push. Never reuse a tag or
  versionCode.
- **Rollback of the live site:** run the **Release** workflow manually
  (`workflow_dispatch`) with the previous existing tag `vX.Y.Z`; it verifies that
  tag's build and APK, refreshes the GitHub Release assets (including the APK
  download) and redeploys the web build to `gh-pages`. Do not delete newer tags;
  Android users stay on the higher versionCode until a new higher patch release
  ships. Rollback targets must follow this GitHub Releases-only APK protocol
  (v1.1.1 or newer).
- **Pre-releases:** the canonical protocol only releases strict `vMAJOR.MINOR.PATCH`
  tags. If release candidates are needed, test from a branch/CI artifact first
  (or add a new protocol revision) rather than reusing a final version number.
- **Protocol versioning:** the Nostr wire protocol id (`nostr-webrtc/1`,
  `protocolVersion: 1`) is independent from the app release version; app
  releases `1.x` remain wire-compatible unless a documented protocol bump is made.
