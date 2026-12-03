# Mobile Shell Guide

This subtree is the Tauri mobile shell. It embeds the shared `web/dist` UI and
connects to an existing OpenAgentd API; it never starts or bundles a backend.
A server reachable from a phone must have an access key (it refuses a LAN bind
without one) and has no built-in TLS, so HTTPS needs a reverse proxy.

## Development and builds

From `mobile/`:

```bash
make dev                         # shell against Vite :5173
make ios-init                    # generate the local Xcode project
make ios-dev                     # simulator/device development
make ios-dev-device <name>       # named physical device
make ios-build                   # production iOS build
make android-init                # generate the local Gradle project
make android-dev [device]        # device/emulator development against Vite
make android-apk                 # release APK -> signed dist/*.apk (ANDROID_KEYSTORE* env)
make android-release             # android-apk + upload to v<version> (DRY_RUN=1 to preview)
make android-install             # adb install the dist APK
make build                       # generic Tauri bundle
```

`make ios-init` and physical-device targets require local Apple tooling and
signing. The public Apple development team is set in `src-tauri/tauri.conf.json`;
override it there only if needed. Use `make ios-install-device-fast
<name>` for a debug archive or `make ios-install-device <name>` for a
production archive/install.

`make ios-web` owns the frozen Bun install and shared web build used by native
packaging. Frontend changes still follow `web/AGENTS.md` and require web
validation.

Android needs `JAVA_HOME` (JDK 17+), `ANDROID_HOME`, and an NDK (`NDK_HOME`
defaults to the newest under `$ANDROID_HOME/ndk`). Android-only native code
(Keystore credential store, FileProvider sharing, cleartext network policy)
lives in the `android-plugin/` Tauri plugin. Its Kotlin library manifest is
merged into the generated app, so don't patch `src-tauri/gen/android/`.

Remote control on Android: the account keys live in the plugin's
`CloudKeyStore.kt` (Keystore-wrapped, the signing seed behind the system
prompt on every use), reached from `src-tauri/src/cloud_android.rs`. Pushes
arrive in `OpenAgentdMessagingService.kt`, which opens letters with the
shell's own Rust code through `src-tauri/src/push_android.rs` (JNI). Push
needs Firebase settings at build time: set `OPENAGENTD_GOOGLE_SERVICES_JSON`
to a `google-services.json` kept outside the repository (an Android app for
`com.openagentd.mobile`); without it the build works and reports push as not
set up. The cloud needs the same Firebase project's service account
(`FCM_SERVICE_ACCOUNT` in agentd-cloud). A debug build reads
`OPENAGENTD_CLOUD_API` and `OPENAGENTD_CLOUD_ACCOUNT` from `dev.env` in the
app's data folder (`adb shell run-as com.openagentd.mobile`), since an
Android app gets no environment; release builds ignore it.

Home-screen widgets: the web UI sends a snapshot through
`widget_update_snapshot` (`src-tauri/src/widgets.rs`, which writes back only
its typed fields, so nothing else reaches widget storage; an empty snapshot on
no server deletes it). Android draws it with the
AppWidget providers in `android-plugin/` (`Widgets.kt`). iOS uses the WidgetKit
extension in `ios-widget/`, which `scripts/patch-ios-widget.sh` adds to the
generated Xcode project (with xcodegen) before every iOS build, together with
the App Group the app and the extension share. What the widgets decide (pills,
redraw times, links, push patches) is in `ios-widget/Shared/WidgetRules.swift`,
checked on macOS by `ios-widget/tests/run-swift-checks.sh`; the Notification
Service and Android's messaging service patch a shown row's state from a push.

## iOS release (TestFlight / App Store)

Channels, CI, secrets, failed-run triage and App Review live in the
`oad/ios-store` skill (`.agents/skills/oad/ios-store/SKILL.md`). Internal build
from any branch: `gh workflow run release-ios.yml --ref <branch> -f channel=internal`.

## Constraints

- Keep remote-server connection behavior distinct from desktop's bundled
  sidecar flow.
- Treat remote-origin validation, access-key storage, Tauri capabilities/CSP,
  deep links, iOS plist/privacy changes, and the Android plugin's manifest,
  network security config, Keystore code (`KeystoreSecretStore.kt`,
  `CloudKeyStore.kt`) and push service as security-sensitive.
- `src-tauri/gen/`, `src-tauri/target/`, and generated icon variants are
  local/generated state. Regenerate them with Make targets instead of editing
  or committing them.
- `src-tauri/icons/icon.png` is a generated copy of
  `documents/assets/brand/openagentd-app-icon.png`; use `make ios-icons`,
  `make ios-icons-force`, or `make android-icons` for generated variants
  (`scripts/generate_icons.py`).

## Checks

```bash
make verify-mobile  # from repository root; locked cargo check and clippy, as in CI
```

iOS and Android builds and device behavior are not covered by CI. Run the
smallest relevant simulator/emulator/device flow for native changes (for
Android at least `make android-apk`), and report when the required Apple or
Android tooling is unavailable.
