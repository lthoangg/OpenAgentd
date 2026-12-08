# Mobile shell

The Tauri mobile shell embeds `web/dist` and connects to an existing
OpenAgentd API; it never starts or bundles a backend. Each native file's
header says why it exists. Rust rules: `src-tauri/AGENTS.md`. iOS releases
(TestFlight, App Store, CI secrets, App Review):
`.agents/skills/oad/ios-store/SKILL.md`; an internal build from any
commit is `make -C mobile ios-testflight` on the maintainer's Mac (it builds HEAD).

## Commands

From `mobile/`:

```bash
make dev                         # shell against Vite :5173
make ios-init                    # generate the local Xcode project
make ios-dev                     # simulator/device development
make ios-dev-device <name>       # named physical device
make ios-install-device-fast <name>  # debug archive on a device
make ios-install-device <name>   # production archive and install
make ios-build                   # production iOS build
make android-init                # generate the local Gradle project
make android-dev [device]        # device/emulator against Vite
make android-apk                 # signed release APK in dist/ (ANDROID_KEYSTORE* env)
make android-release             # android-apk + upload to v<version>; from the tagged commit, clean tree (DRY_RUN=1 to preview)
make android-install             # adb install the dist APK
make build                       # generic Tauri bundle
```

From the root, `make verify-mobile` (locked clippy, which also type-checks). CI
builds no iOS or Android app and checks no device behaviour: for a native
change run the smallest simulator, emulator or device flow (for Android at
least `make android-apk`), and report tooling you did not have.

## Never

- Mix the remote-server connection flow with desktop's bundled-sidecar flow.
- Edit or commit `src-tauri/gen/` (Android's plugin manifest is merged into
  it), `src-tauri/target/` or generated icons: regenerate them with
  `make ios-icons`, `make ios-icons-force` or `make android-icons`.
  `src-tauri/icons/icon.png` is a copy of
  `documents/assets/brand/openagentd-app-icon.png`.
- Commit a `google-services.json`: `OPENAGENTD_GOOGLE_SERVICES_JSON` points at
  one outside the repository.
- Change remote-origin validation, access-key storage, Tauri
  capabilities/CSP, deep links, iOS plist/privacy files, or the Android
  plugin's manifest, network security config, Keystore code
  (`KeystoreSecretStore.kt`, `CloudKeyStore.kt`) or push service without
  treating it as security-sensitive.

## Gotchas

- A server a phone reaches must have an access key (it refuses a LAN bind
  without one) and has no TLS: HTTPS needs a reverse proxy.
- `make ios-init` and device targets need Xcode, CocoaPods (`brew install
  cocoapods`; without it Tauri tries `sudo gem install`) and signing; the
  public Apple team is set in `src-tauri/tauri.conf.json`. `make ios-build`
  needs `ios-init` first.
- Android needs `JAVA_HOME` (JDK 17+), `ANDROID_HOME` and an NDK (`NDK_HOME`
  defaults to the newest under `$ANDROID_HOME/ndk`).
- `make ios-web` owns the web build for native packaging.
