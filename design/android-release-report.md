# Android app 1.0.0 and the public site: release report

Only what actually ran is listed. Device runs used the shared emulator `medium_phone` (Android 16, 2400×1080 in
landscape, density 420) with the release-signed APK. Browser runs used headless Chromium against a static server that
serves the repository at `/inkslide-online/`, and then against the public site.

## Build

- `tools/build-apk.sh` → `inkslide-1.0.0.apk`, 186712 bytes, SHA-256
  `d248970c544930c8ddc1ab89bbb2654b433c250a305a333c14db2f8c16cb920f`, certificate SHA-256
  `c32042e9d9a18e448287114518ab2678f27fdeae073926e1c6aa206d058175b8` (new key, created by the first build).
  Two builds from the same committed tree gave the same SHA-256; the build from the published `main` gave it again.
- `apksigner verify --min-sdk-version 26`: verifies (APK Signature Scheme v2 and v3).
- `aapt2 dump badging`: package `io.github.veigapunk.inkslide`, `versionCode='1' versionName='1.0.0'`,
  `minSdkVersion:'26'`, `targetSdkVersion:'36'`, compile SDK 36.
- `assets/` = exactly the 13 git-tracked runtime files (`git ls-files index.html client.js logic.js style.css src`
  compared with the APK listing, and each file's bytes compared): identical. The example tracks reach the page through
  `src/tracks.js`; `tracks/`, `cli/`, `docs/`, `tests/`, `design/`, `tools/` and `app/` are not in the APK.
- Permissions: `VIBRATE` only (the game's short buzz on landings, crashes and the flag). No `INTERNET`.

## Checks before publishing

- `node tests/logic-smoke.mjs` → 105 passed, 0 failed; `node tests/harness.mjs` → PASS 37, FAIL 0;
  `node tests/diagnose.mjs` → PASS 136, FAIL 0; `node tests/brief.mjs` → PASS 39, FAIL 0 (the same counts as before
  this release). `node --check` on every changed script; `sh -n` and `shellcheck` on `tools/*.sh`: clean.
- `gitleaks dir .` → no leaks found; `trufflehog filesystem .` → 0 verified, 0 unverified secrets. A search of the
  tree for home paths, user names, e-mail addresses, keys, tokens and private hosts found two private paths and a
  local tool name in `design/verification.md` (rewritten) and a model name used as the example author in the track
  format (now `my-model` in `src/prompt.js`, `docs/TRACK_FORMAT.md`, `design/lanes.md` and the brief test).
- Headless Chromium at `/inkslide-online/` (24 checks pass):
  - 1365×768 and 390×844: title → Play → Ride → the starter track reaches the flag card (14.67 s); the five
    self-tests pass; every request stays under the sub-path; console clean; no failed requests. The Android app
    link shows on the title and points at `app/`.
  - `app/` at 1365×768 and 390×844: download button on the latest-release URL, the certificate, the link back to
    the game, no horizontal overflow, console clean.
  - As inside the app (a stand-in `InkslideHost`, touch screen, 844×390): the Android app link is hidden; the status
    line names taps and pinches, not clicks, Shift or the wheel; one finger draws a line; Copy link copies
    `https://veigapunk.github.io/inkslide-online/#track=…`; Save .txt hands the file name and text to the host;
    Back as the app sends it closes the gallery, ends a ride, then answers "leave".
  - Served at the workspace's `/api/games/<id>/play/` path: the Android app link is hidden; a first session reaches
    the card with a clean console.

## Device, by touch

- `device-smoke.sh` on the published build → `RESULT: PASS`, 0 WebView console error lines; both screenshots show
  the title screen (the second with Pip sliding the title track).
- A first session with fresh app data, every step an `adb input` tap, swipe or key: title → Play → one-finger swipe
  draws a line (286 → 288 lines) → Ride → the ride → the flag card. Back on the card returns to the editor; Gallery
  opens and Back closes it; Back during a ride returns to the editor; Back in the editor sends the app to the
  launcher and a relaunch comes back to the same page (hot start). Mute toggles.
- Copy link: "Link copied", and Android's clipboard preview shows `https://veigapunk.github.io/inkslide-online/#tra…`;
  pasted into the paste box with the soft keyboard up, the page shrinks above the keyboard.
- Save .txt opens the system picker in Downloads with `first-lesson-two-hills-and-a-hop-inkslide.txt`; Save wrote
  9664 bytes starting `inkslide 1 / name First Lesson: Two Hills and a Hop`. Import .txt in the gallery opens the
  system picker; picking a pushed copy of `tracks/02-gap.txt` loaded "The Long Hop" (365 lines), which then rode.
  Both test files were removed from Downloads afterwards.
- Audio (`dumpsys audio`, the app's player): started while riding; stopped after Home; started again on return,
  with the ride waiting, paused, until Play.
- Logcat over both sessions: no fatal exception, no ANR, no WebView console errors.

## Publishing

- `main` fast-forwarded and pushed to the private source; `VeigaPunk/inkslide-online` created public with its
  description and homepage; `tools/publish.sh` pushed the tree of `main`; GitHub Pages from `main` at `/` built and
  answered 200, `app/` too.
- Headless Chromium on `https://veigapunk.github.io/inkslide-online/` (16 checks): the same first sessions at
  1365×768 and 390×844 and the `app/` page at both sizes, console clean, no failed requests.
- `tools/release-apk.sh --dry-run` printed the plan and notes and exited 0; the real run created `v1.0.0`.
  A dry run afterwards refused: the tag exists.
- `curl -sIL` on the latest-download URL ends in HTTP 200 with 186712 bytes; the downloaded file's SHA-256 equals the
  build. `gh release view`: one asset `inkslide.apk`, not a draft, not a prerelease, and it is the latest release.
  The public README renders the header line, and its three links answer 200.

## Not checked

- Pinch-zoom and two-finger pan on the device (adb sends one finger); they are unchanged from the web game.
- A real phone, other Android versions, and the themed (monochrome) launcher icon on a launcher that uses it.
- The OpenGame workspace copy of the game was not re-synced in this release.
