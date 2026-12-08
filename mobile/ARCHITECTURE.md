# Mobile shell architecture

Read this when you change Android-only code, remote control or push on Android,
or the home-screen widgets. The rules are in [AGENTS.md](AGENTS.md); the Rust
side is in [src-tauri/ARCHITECTURE.md](src-tauri/ARCHITECTURE.md).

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
