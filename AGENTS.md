# Agent instructions

## Handling new requests while working

- **Never interrupt or abandon an in-progress task** when a new user request arrives. Finish the work already underway.
- When a new request arrives, **analyze it first** to determine whether it is independent of the current work:
  - If it is independent and can run in parallel, **launch a new agent** (subagent) to handle the new request end-to-end without disturbing the current task.
  - If a separate agent is not possible (e.g. the request depends on or conflicts with the current work), **fold the new request into the current workstream** and complete it on top of the current task rather than dropping either one.
- **Never forget to implement the full request.** Treat every part of a request as required work: implement **all phases** (analysis, code changes, tests, docs, APK rebuild, verification) before considering the task finished. Do not stop at a partial implementation or hand off unfinished phases.
- When multiple requests are active, track each one explicitly and confirm all are fully implemented and verified before finishing.

## Web app and Android app must stay identical

Nostr Pub ships two deliverables that must always have the same features and UI:

1. The web app built from `src/` into `dist/` (GitHub Pages / browser).
2. The Android app, which wraps the same built web app in a WebView and bundles it into the APK.

The Android app has no separate product UI — its `MainActivity`/native bridges serve the bundled
`dist/` assets at `https://appassets.androidplatform.net/nostr-webrtc/`. Because of this:

- **Never implement a feature or UI fix only for one platform.** Any change to views, components,
  styles, protocol handling or `window.NostrHall` APIs must be made in the shared `src/` web app so
  web and Android get it together.
- **Always refresh the Android APK after changing the web app.** Run `npm run android:apk` (after
  tests/typecheck) so the latest `dist/` build is synced into the APK assets and
  `release/NostrHall-android.apk` is updated. Do not hand-edit generated assets or `dist/`; they are
  build outputs.
- **Keep native bridges in sync too.** If a feature needs a WebView capability (permissions, file
  chooser, downloads, notifications, call alerts, back navigation, etc.), implement the web side in
  `src/` and the matching Android side in `android/app/src/main/java/com/nostrhall/app/`, then
  rebuild the APK. Verify the web app still works without the native bridge in a browser.
- **Check mobile/WebView behavior** for new UI: touch targets, responsive layouts, modals and
  scrolling, safe areas, external links, geolocation/camera/microphone permission flows, and file
  uploads must work in both a desktop browser and the Android WebView shell.
- **Update docs together:** when behavior, protocol, screenshots/features or build steps change,
  update `README.md` (and any relevant docs) so the web and Android descriptions remain identical.

## Verification before finishing

For any web/UI or Android change, run:

```bash
npm run typecheck
npm test
npm run build
npm run android:apk   # rebuilds web + signed release APK at release/NostrHall-android.apk
```

Run relevant Playwright e2e specs when UI behavior changes. Keep `release/NostrHall-android.apk`
updated whenever the bundled web app changes.

## Android APK release standard (mandatory)

All hdlopesrocha projects with Android APKs share one GitHub Releases asset naming convention:

| Asset | Pattern | Purpose |
| --- | --- | --- |
| Versioned APK | `<App>-v<X.Y.Z>.apk` | Immutable APK for release tag `vX.Y.Z` |
| Latest alias | `<App>-latest.apk` | Byte-identical copy of the versioned APK, refreshed on every stable release |

Rules:

- Every stable GitHub Release MUST attach both the versioned APK (`NostrHall-vX.Y.Z.apk`) and the latest
  alias (`NostrHall-latest.apk`), plus `NostrHall-web-vX.Y.Z.zip` and `SHA256SUMS.txt`.
- Public/portfolio download links MUST target the latest alias via
  `https://github.com/hdlopesrocha/nostr-webrtc/releases/latest/download/NostrHall-latest.apk` so they
  always resolve to the newest stable release. New version-pinned links MUST use
  `https://github.com/hdlopesrocha/nostr-webrtc/releases/download/vX.Y.Z/NostrHall-vX.Y.Z.apk`.
- `release/NostrHall-android.apk` is only the local staging input for the Release workflow. The workflow
  publishes it under the standard names above. The existing `src/lib/appLinks.ts` URL still references
  `NostrHall-android.apk`; migrate it to `NostrHall-vX.Y.Z.apk` when safe. Releases keep
  `NostrHall-android.apk` as a legacy compatibility asset alongside the standard names, but it is not
  the canonical download for new links.
- Never publish debug or unsigned APKs; never move, delete or reuse a published tag — bump the version
  instead. Keep `.github/workflows/release.yml`, `docs/RELEASE_PROTOCOL.md` and release notes aligned
  with these asset names.
- For this repository `<App>` is `NostrHall`, for example:
  - `NostrHall-v1.1.3.apk`
  - `NostrHall-latest.apk`
  - latest URL: `https://github.com/hdlopesrocha/nostr-webrtc/releases/latest/download/NostrHall-latest.apk`
