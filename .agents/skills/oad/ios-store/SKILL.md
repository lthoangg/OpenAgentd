---
name: oad/ios-store
description: OpenAgentd iOS distribution — TestFlight Internal builds from this Mac, Public Beta builds from CI, App Store Connect setup and secrets, triaging a failed release-ios run, Beta App Review and App Store submission (review notes, demo video, screenshots, privacy). Use when shipping, debugging, or submitting the iOS app.
---

iOS ships only through App Store Connect. TestFlight Internal builds are made,
signed and uploaded on the maintainer's Mac (`make -C mobile ios-testflight`);
Public Beta builds come only from `.github/workflows/release-ios.yml`, and one of
those goes, once tested, unchanged to the App Store. The app has no in-app update
check: TestFlight and the App Store deliver updates. Version releases (tag,
desktop, Android) follow `oad/release`.

## 1. Channels

| Channel | How | Environment |
|---|---|---|
| Dev | `make -C mobile ios-install-device <name>` on your own device | none |
| Internal | `make -C mobile ios-testflight` on the maintainer's Mac: builds the committed HEAD | none: the maintainer's keychain, profiles and App Store Connect key |
| Public Beta | `gh workflow run release-ios.yml --ref v<X.Y.Z> -f confirm=release-ios` | `release-ios` (maintainer approval; `main` and `v*`) |
| App Store | `gh workflow run submit-app-store.yml --ref main -f version=<X.Y.Z> -f build=<run number> -f whats_new="…" -f dry_run=<true\|false> -f confirm=submit-app-store` submits the tested Public Beta build for review | `release-ios` (maintainer approval) |

- The Internal group has access to every build, including public ones, with no
  review. `mobile/scripts/asc-public-beta.py` adds a public build to the
  "Public Beta" group and submits it for Beta App Review.
- `ios-testflight` reads its keys and profiles from the environment variables at
  the top of `mobile/scripts/ios-testflight.sh`; the files stay outside the
  repository. It checks them, the signing identity, tauri-cli against the
  lockfile and the iOS SDK before it builds. It archives HEAD unsigned in a
  worktree under `$TMPDIR/oad-ios-testflight` (the Rust target is kept), signs
  with the same `sign-ipa-appstore.sh` as CI, validates, then uploads;
  `DRY_RUN=1` stops after validating. Uncommitted changes are not in the build.
- The `release-ios` environment waits for an approval at `sign`. The agent
  approves only when the maintainer says so
  (`gh api -X POST .../runs/<id>/pending_deployments`).
  A branch outside the list fails `sign` in seconds with no steps and no logs;
  the job's annotation says "not allowed to deploy".
- The `build` job has no secrets (`cargo tauri ios build --archive-only --no-sign`);
  only `sign` signs (`mobile/scripts/sign-ipa-appstore.sh`), validates with
  `altool --validate-app`, and uploads. Never give `build` a secret or an
  `environment:` (`scripts/tests/test_release_signing_isolation.py`).
- Build numbers: a CI run uses its run number (69); a local build the next
  sub-number of the highest build on App Store Connect (69.1, 69.2…, from
  `mobile/scripts/asc-next-build.py`), so it sorts after every build and before
  CI's next run. The version comes from `appv3/Cargo.toml`. Once Apple approves
  X.Y.Z on the App Store its train closes: the CI run stops with "bump the
  version" (`scripts/bump_version.sh`), and `ios-testflight` refuses before
  building. For an Internal build ahead of the bump, `VERSION=<next>` builds as
  that version without changing the repository. Beta App Review does not close
  a train.
- Timing: about 20 min build cold (less with the Rust cache), 3–5 min sign, then
  5–30 min Apple processing before TestFlight shows the build.
- Public TestFlight builds expire after 90 days: ship a public build at least
  that often.

## 2. When a run fails

```bash
gh run view <id> --json jobs -q '.jobs[] | "\(.name): \(.status) \(.conclusion)"'
gh run view <id> --log-failed | sed 's/^[^Z]*Z //' | grep -iE "error|FAILED"
```

Fix on the branch, push, dispatch again. The Rust cache is kept on failure, so a
retry is faster. Apple's bundle rules only surface in `sign` at
`altool --validate-app`, about 20 minutes in: check `Info.ios.plist`,
entitlements and `PrivacyInfo.xcprivacy` edits against them before pushing.
Known rules:

- From April 2027 an upload needs the iOS 27 SDK (ITMS-90725, a warning by
  email before then). The build job runs on the `xcode-27` image and its
  Package step fails on an archive from an older SDK; when Apple raises the
  floor again, move both to the next `xcode-<N>` image.
- `UISupportedInterfaceOrientations~ipad` must list all four orientations while
  the iPad app supports multitasking (error 90474).
- Every bundle that calls a required-reason API needs its own privacy manifest
  (ITMS-91053, reported by email after upload). The Notification Service
  Extension today only reads a file from the App Group and needs none.
- App Store review refuses a build with `BUILD_INDICATES_GAME_CENTER_ENABLED`
  when the embedded profile grants Game Center; TestFlight accepts it. Apple
  turns Game Center on for new App IDs, and the API cannot turn it off
  ("universal AppId ... does not allow changes to the 'GAME_CENTER' feature").
  Untick it on developer.apple.com (Identifiers → the App ID → Capabilities),
  then make new App Store profiles and replace the `IOS_PROFILE_*` secrets in
  both environments. Do not enable Game Center for the version instead. It was
  turned off for `com.openagentd.mobile` in November 2026;
  check any new App ID. `sign-ipa-appstore.sh` also strips it from the
  signature, but the embedded profile is what Apple reads.

A build that uploaded but is missing from TestFlight: check its processing
state and the tester's invitation (an internal tester stays `INVITED` until
they accept the email) through the App Store Connect API before changing code.

A public run that uploaded its build and then failed in
`Add to the Public Beta group and submit for Beta App Review`: do not dispatch
`release-ios.yml` again, since every run uploads another build. Send the build
that is already there (its build number is that run's number), then approve
`release-ios`:

```bash
gh workflow run publish-ios-beta.yml --ref main -f version=<X.Y.Z> -f build=<run number> -f confirm=release-ios
```

Apple can list a build as processed minutes before its TestFlight calls know
it, and answers 404 for the build until then. `asc-public-beta.py` waits up
to 15 minutes for that; a failure after it prints the state Apple has the
build in.

## 3. App Store Connect calls

- Read state first; for anything that changes it (groups, review submission,
  metadata), show the planned change, then apply it.
- Select a build by version and build number, never "latest": right after an
  upload, "latest" can still be the previous build.
- Never create a second review submission for a version that already has one;
  inspect the existing one. To replace an older version still in review, run
  `submit-app-store.yml` with `withdraw=true`: it withdraws that one once the
  new build is there.
- Contact details and other personal data go only into App Store Connect, never
  into the repository, commits, or CI logs.

## 4. Setup and secrets

Apple: App IDs `com.openagentd.mobile` and
`com.openagentd.mobile.notifications` (the Notification Service Extension that
opens OpenAgentd Cloud notifications), both with the App Group
`group.com.openagentd.mobile`, and Push Notifications on the app; one *App
Store* profile for each; an App Store Connect record with an Internal group (automatic
distribution on) and an external group `Public Beta` with a public link
(linked from openagentd.dev/download/ios).

Secrets in the `release-ios` environment (`gh secret set <NAME> --env release-ios`):

| Secret | Value |
|---|---|
| `IOS_DIST_CERTIFICATE` / `_PASSWORD` | base64 of the Apple Distribution `.p12` / its password |
| `IOS_PROFILE_APP` / `IOS_PROFILE_NOTIFICATIONS` | base64 of the two App Store `.mobileprovision` files |
| `ASC_API_KEY` / `ASC_API_ISSUER` | App Store Connect API key ID / issuer ID (role *App Manager*) |
| `ASC_API_KEY_P8` | contents of `AuthKey_<id>.p8` |
| `KEYCHAIN_PASSWORD` | any random string |

- Renewal: profiles and the Distribution certificate expire after a year;
  regenerate the profiles (they must name the current certificate) and replace
  the secrets. A build already on TestFlight keeps its 90 days.
- Leak: revoke the certificate or API key in the Apple portals, then replace
  the secrets. Installed apps keep working.

## 5. Review: Beta App Review and App Store

There is no shared demo server: every OpenAgentd server is private. Reviewers
get notes plus a demo video. Only if Apple insists on hands-on access, run a
temporary instance (sample data, a throwaway spending-limited model key) behind
a temporary HTTPS tunnel for the review window, then shut it down. Never expose
a maintainer's own server.

Review Notes (App Store) and Test Information (Beta App Review) cover:

- the app is a client for the user's own OpenAgentd server, with no account and
  no hosted backend;
- 3–5 numbered steps to try it: install the server, Settings → Local servers →
  Connect a device → Show QR, then Scan QR code in the app, accept the AI-data
  consent, send a message;
- the native parts (QR pairing, notifications you can answer from, share
  sheet, photo and file pickers), since a thin web wrapper is rejected under 4.2/4.3;
- plugins and MCP servers run on the server; the app runs no downloaded code
  outside WebKit;
- the demo video link.

Demo video: record the real app on the simulator (`xcrun simctl io booted
recordVideo`) against a separate seeded server, never one with real data; burn
in short English captions with `ffmpeg`; 1–2 minutes covering pairing, chat,
plan review, and the native parts. The simulator has no camera: show the QR on
the server and pair by address, captioned. Footage must be the real app, not
mockups.

App Store only (not needed for TestFlight):

- Screenshots: `make -C mobile ios-screenshots` (iPhone 6.9" and iPad 13") against
  a seeded server; check each image. Real UI only, short factual captions.
- URLs: Privacy `https://openagentd.dev/privacy/`, Support
  `https://openagentd.dev/support/`. The app links Privacy in About.
- App Privacy: the optional OpenAgentd Cloud sign-in (since 3.56.0) collects email,
  user ID, device ID, device names (other user content), usage data, and coarse
  location, all linked and none for tracking. Keep the label, the
  `NSPrivacyCollectedDataTypes` in `mobile/src-tauri/PrivacyInfo.xcprivacy`, and the
  site in step; publish the label on the website (the API cannot set it; without it
  the submission fails with `APP_DATA_USAGES_REQUIRED`). Fill the Accessibility labels.
- Encryption: the app ships standard encryption that is not iOS's own (the
  Noise link to the computer, `native/cloud`). Apple
  [asks for a French encryption declaration](https://developer.apple.com/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/)
  for that only when the app is sold in France, so
  `ITSAppUsesNonExemptEncryption` is false in `mobile/src-tauri/Info.ios.plist`.
  Before France is added to the storefronts, the maintainer uploads the
  declaration under App Information → App Encryption Documentation and the key
  changes with it. Check a storefront without signing in:
  `https://itunes.apple.com/lookup?id=6831600179&country=fr` (`resultCount` 0
  means not offered there).
- Submitting: `submit-app-store.yml` (`mobile/scripts/asc-app-store.py`) renames
  the open App Store version to the release version (or creates it) with
  `AFTER_APPROVAL`, attaches the build by version and number, sets What's New,
  adds the version to the open review submission (`POST /v1/reviewSubmissionItems`,
  creating a submission only when none is open), then sends it
  (`PATCH /v1/reviewSubmissions/<id>` with `submitted: true`). Run it with
  `dry_run=true` first and read the planned changes in the job summary. A
  refused item lists every blocker under `meta.associatedErrors`, printed in
  the job log.
- Release type: use `AFTER_APPROVAL`, so the version goes live as soon as Apple
  approves it (the default since 3.64.0; earlier versions used `MANUAL`). Set it
  with `releaseType` when creating the version, or change it before approval with
  `PATCH /v1/appStoreVersions/<id>`. Use `MANUAL` or `SCHEDULED` only for a big
  change or to avoid the December 20–27 freeze, and say so in the report. Phased
  release is a separate setting.
- The store description has no "beta" wording and no other platforms' stores.
- Avoid submitting December 20–27 (holiday freeze) and right after a major iOS
  release; plan for one rejection round.
- If rejected: answer in the Resolution Center with facts and the guideline
  number; appeal to the App Review Board only after that.
