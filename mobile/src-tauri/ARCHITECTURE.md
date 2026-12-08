# Mobile Rust/Tauri architecture

Read this when you need to know which file of the mobile shell owns a
behaviour. The rules are in [AGENTS.md](AGENTS.md).

## Where to look

- `src/lib.rs`: Tauri commands, runtime backend state, the reachability gate,
  iOS share-sheet handling, plugin setup, and mobile-only unit tests.
- `src/widgets.rs`: the home-screen widget snapshot: its shape (unknown
  fields dropped, unreadable times left out), limits, and the hand-off to the iOS Swift bridge
  (`../ios-widget/App/`) or the Android plugin.
- `src/push.rs`: APNs registration (iOS only; elsewhere `unsupported`):
  `push_status` (no prompt) and `push_register` (prompts once), which the
  `cloud_push_register` command calls, resolve to
  `{ status, registration, error? }`, where `registration` is agentd-cloud's
  `POST /v1/push/register` body. The environment comes from the bundle's
  `embedded.mobileprovision` (none: production), never a guess. The Swift
  half, `../ios-widget/App/PushBridge.swift`, adds the token callbacks to
  tao's app delegate class at runtime. Nothing is sent to a server yet;
  release builds never log the token.
- `src/taps.rs`: `notification_take_taps`, the one queue of notification
  taps (Cloud pushes and the app's own notifications, cold or warm start).
  On iOS it drains `../ios-widget/App/NotificationTapBridge.swift` (the
  notification extension adds the push's `sender`); on Android it reads the
  intent that launched the app, through the plugin, and warm taps come from
  the notification plugin's events. The web UI routes them all in
  `web/src/lib/notification-taps.ts`; on iOS the notification plugin's own
  tap events are not used.
  While the app is open, every account push shows as a banner
  (`../ios-widget/App/ForegroundPush.swift`); the plugin alone would hide
  every push.
- `src/links.rs`: `deep_link_sequence`, the count of links the app was
  opened with this run. The web UI remembers each handled link with it, so a
  reloaded page skips the link it already ran but runs the same link opened
  again while no page was listening (a widget's fixed links).
- `src/keyboard_bar.rs` (iOS): hides the WebView's form accessory bar
  (`< > ✓` above the keyboard) at setup by moving WKWebView's content view to
  a subclass whose `inputAccessoryView` is nil. On iOS 26 the floating bar is
  not taken out of `visualViewport` and covered the composer. The keyboard is
  put away by the composer's swipe down or a tap on the transcript. A renamed
  content view matches nothing and the bar simply shows again.
- `../../native/shell-core/`: server config persistence, URL normalization,
  keyring access, and download limits shared with the desktop shell. Change
  those behaviours there, with their tests, not in `lib.rs`.
- `tauri.conf.json`: shared web build hook, window/bundle metadata, CSP, deep
  links, and packaged icons.
- `capabilities/default.json`: frontend-to-native permissions.
- `Info.ios.plist` and `PrivacyInfo.xcprivacy`: iOS platform declarations.
- `../android-plugin/`: Android-only Tauri plugin (Rust + Kotlin). It holds the
  Keystore-backed `keyring` credential store, FileProvider file sharing, link
  sharing and the picker dialog, the WebView's `textZoom` (the system font
  size, capped at 1.25x like iOS Dynamic Type), and the cleartext network
  security config. It's registered first in `run()` on Android.
