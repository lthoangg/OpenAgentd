# Desktop Rust/Tauri Guide

This directory owns the desktop-native shell and its bridge to the bundled
native backend sidecar (`sidecar-bundle/bin/agentd`, built from `appv3/`).

## Module map

- `src/main.rs`: app state and lifecycle orchestration.
- `src/config.rs`: window-state persistence plus the `AppHandle` adapters over
  the shared server-config code in `../../native/shell-core/` (re-exported
  under the desktop's existing names).
- `src/window.rs`: WebViews, platform chrome, zoom, and injected bridge state.
  A new window opens at the zoom of the window it was opened from, else the
  last zoom chosen (`shell_prefs`). Windows and Linux hide the native menu
  bar; the app menu opens from the header's ☰ button or an Alt tap
  (`context_menu::show_app_menu`).
- `src/browser_view.rs`: public sites in the Browser tab. Each page is a
  borderless child window of the app window, placed over the tab's page area
  by the page (`browser_view_open`, `browser_view_frame`), in a browser
  profile of its own (macOS: one fixed data store). Its label starts with
  `browser/` and is in no capability, so a site can call no command and
  never gets the backend token (`window::is_overlay_window`); navigation is
  `http`/`https` to other machines only. The page gets the backend's preview
  script (`appv3/crates/preview/assets/inspector.js`, compiled in), and the
  shell pulls what the script queued with `eval_with_callback`. A command of
  the agent runs only in a document of the host the server allowed: the
  script that delivers it checks `location.hostname` first (`run_call`),
  since the view's address is the next page's while one loads. Read a
  view's address with `address`, never Tauri's `url()`, which panics on the
  main thread (ending the app) while a view has no page. Treat everything
  read from a page as data.
- `src/browser_cookies.rs`: reads a pasted cookie export (extension JSON or
  `cookies.txt`) for **Import cookies**; cookie values are never logged or
  put in an error.
- `src/shell_prefs.rs`: `desktop-shell.json`, the shell-level preferences that
  outlive a session: the last zoom and the global shortcuts switch.
- `src/context_menu.rs`: the app menu as a pop-up on Windows/Linux
  (`show_app_menu`). The page draws its own menus (right-click, ⋯) in every
  shell; native means the feel, not the OS widget.
- `src/app_menu.rs`: the View → Text Size check items. The page owns the
  setting and reports it with `set_menu_text_size`; a click only emits a
  command for the page.
- `src/badge.rs`: the "Needs you" attention badge (`set_attention_badge`):
  dock/launcher badge on macOS/Linux, a generated taskbar overlay per window
  on Windows.
- `src/haptics.rs`: the trackpad "alignment" tick (`haptic_alignment`,
  `NSHapticFeedbackManager` on the main thread) the page fires when a resize
  drag snaps onto its default; a no-op `Ok` on every other platform.
- `src/global_shortcuts.rs`: opt-in system-wide shortcuts. The plugin is only
  started once the user ticks "Global Shortcuts"; nothing is registered by
  default.
- `src/autostart.rs`: "Open at login". The OS holds the state (a Launch
  Agent, the user's `Run` key, an XDG autostart entry, written by
  `auto-launch` with the program quoted the way each needs); the entry starts
  the app with `--at-login`, and that launch builds no window
  (`start_backend_and_window`). A debug build refuses to register itself.
- `src/window_session.rs`: the windows that were open
  (`desktop-windows.json`: label, frame, computer, session), saved by
  `persist_active_window_state` on every way out and when a window is
  closed by hand, and opened again by the launch (`restore`, after the
  built-in server is published; only a main window on the built-in server
  is built before it). A launch at login leaves them for the first time a
  window is asked for (`restore_if_pending`). The session comes from what
  each page reports through `island_viewing`. The file is read as
  untrusted: labels, session ids and frames this app could not have written
  are dropped, and a saved server no longer in the server list is not
  connected to.
- `src/servers.rs`: which server each window is on (`ServerId`: builtin or
  one external URL). The notch, the tray's "Auto" usage, new windows and
  notification routing all ask it. A saved server is never chosen as a
  window's server here; it only becomes one when the user clicks Connect,
  or when a window that was on it comes back (`window_session`).
  An OS notification's title ends with its server's name
  (`notification_title`: always for an account computer, else when the app
  has a saved server or an open account computer besides the builtin). The
  pet's bubble and the island keep the title the server sent, which the
  island parses for the workspace.
  The notch additionally follows the builtin while it runs and saved
  servers marked `enabled` (`followed_servers`), with or without a window.
- `src/commands.rs`: Tauri commands exposed to the frontend; access-key and
  download commands are thin wrappers over `openagentd-shell-core`.
- `src/notifications.rs`: `show_desktop_notification`: the OS notification
  for a finished turn or a question (one request per notification id, the
  pet's bubble instead while it is on screen, a question's options as
  buttons, a click routed through `island::router::open_session`). A session has
  one notification at a time (`Board`): the earlier one is taken down
  before a newer one shows, and `island::mark_session_read` takes it down
  through `session_read`. Taking one down is per platform: on macOS
  `notification_center.rs` removes it from `NSUserNotificationCenter` by
  title and body (the library keeps its identifier to itself), on Linux
  the shared handle closes it, on Windows nothing can. The waiting thread
  then ends by itself, which frees its slot.
- `src/sidecar.rs`: sidecar discovery, spawn, handshake, health, and cleanup.
- `src/lifecycle.rs`: `SidecarSlot`, the single owner of the bundled sidecar.
  Every start, reload, stop and watchdog restart takes a decision from it;
  an attempt superseded by a later decision (it is woken at once) shuts its
  own child down instead of publishing it, and the watchdog never takes a
  crash while a start is in flight. A child dropped before it is published
  is killed.
- `src/watchdog.rs`: restarts a crashed bundled sidecar with a bounded
  backoff budget, then re-points bundled windows; windows on an external
  server are left alone.
- `src/menu.rs`: tray/menu construction, polling, and event routing. Usage
  snapshots, errors and alert dedup are kept per server (`usage::UsageCache`).
- `src/island.rs` (+ `src/island/`: `feeds.rs` the multi-server state and
  unread model, `stream.rs` the SSE follower and its supervisor (per-server
  wakes; reconnects on a changed key or a system wake), `clock.rs` its pure
  deadlines and retry counts, `router.rs` the session → window router,
  `session_menu.rs` a row's open and right-click actions and Mark all read,
  `commands.rs` the island's other IPC commands and its settings,
  `geometry.rs` notch/canvas/pointer arithmetic, `native.rs` AppKit): the
  macOS notch island (`web/island.html`): follows the
  event stream of every server with a window open and every enabled saved
  server (one task per server, started and stopped by a 2 s supervisor,
  woken by `servers_changed` when the saved list changes), refetches each one's
  active-session list, merges them, and places the window over the notch
  with AppKit. Unread follows the sidebar's rules (no row for a stopped,
  idle-compaction or `quiet` turn); each server's memo and last list outlive
  a reconnect. It keeps each feed's `WatchState` (read by Settings through
  `app_server_watch_states`). Its webview has its own capability
  (`capabilities/island.json`, like the tray popup's `capabilities/tray.json`)
  and, like the tray popup, never gets the backend token
  (`window::is_overlay_window`).
  The feed runs on every platform, always: the tray's Needs you mark (a
  count on the icon and in its tooltip; the tray lists no sessions) reads
  it too. Its `router::open_session` (`island/router.rs`) is the one session → window router:
  every way to open a session (island, pet, tray, OS notification, "Open in
  new window", `app_new_window` with a session path) focuses the window that
  already shows it (every app window reports its session through
  `island_viewing`, on all desktop OSes), else uses the server's window, else
  opens one. `answer_question` posts an answer and clears the question on
  every surface.
- `src/answers.rs`: reads the open question of a session
  (`GET /api/agent/{id}/question`) and posts an answer, with the server's
  credential. Only OS notifications answer in place, and only one plain
  single-choice question with a few short options (`quick_choices`); the
  island and the pet never answer: a click opens the session. A 409/404 on the
  answer means it is no longer open: treated as answered elsewhere.
  `report_seen` posts `POST /api/agent/{id}/seen`: opening or dismissing a
  notification in the island or the pet (Later on a question too) reports
  its session seen to its own server (`island::seen_by_shell`), so the
  server drops the phone push it holds. App windows report their own
  sessions; a 404 (a server before v3.58.0) is fine.
- `src/pet.rs`: the desktop pet (`web/pet.html`, macOS and Windows): a
  transparent always-on-top window that is only a full-width lane of a
  display's work area, as tall as the pet's scene needs (the whole area
  while it is dragged), so a meeting app's window picker finds no sheet over
  the desktop. The page works in work-area pixels and asks for its lane
  with its clickable areas (`pet_fit`); Rust clamps it (`window_frame`),
  moves the window and answers `pet-frame`. Hit areas, pointer, ledges and
  the saved position stay in work-area pixels. Rust polls the
  pointer to switch click-through, like the island. It gets the island
  feed's status and `desktop_notification` events, and
  `show_desktop_notification` asks `pet::take_banner` first: the pet takes
  a banner only while it is on screen and its page has said it listens
  (`pet_state` with `listening`). Its webview has its own capability
  (`capabilities/pet.json`) and never gets the backend token.
  A question stays with the pet until it is answered ("Later" folds it behind
  the badge); the right-click menu lists questions first.
  Split in `src/pet/`: `settings.rs` (saved choices and their patch; a
  position names its display by name and work-area origin),
  `bubbles.rs` (whether it takes a notification, and what a bubble says),
  `commands.rs` (the page's state, hit areas, open and dismiss),
  `geometry.rs` (pure placement, frame and hit testing), `menu.rs` (the
  right-click menu, with Bring It Home and Show on Display to recover a
  stranded pet), and `native_{macos,windows,other}.rs` (the platform
  window calls, one chosen as `pet::native`). Tests: `src/tests/pet.rs`.
- `src/usage.rs`: usage formatting and shared HTTP client.
- `src/updater.rs`: update checks, download/install preconditions, and install.
- `src/diagnostics.rs`: Help → Export Diagnostics: copies the desktop and
  backend logs into a Downloads folder with `about.txt`. Every line passes
  through `redact_secrets`, because the backend log records shell commands
  that can carry the user's keys; new log sources must go through it too.
- `src/network_access.rs`: the "Network access" switch: saved on/off and
  preferred port, the LAN access key in a user-only file, and
  re-applying it to the sidecar (`/api/desktop/network-access`) after every
  sidecar start.
- `capabilities/`, `permissions/`, Tauri configs, and entitlements: native
  access and packaging contracts.

Keep `main.rs` an orchestrator; put new commands or domain behavior in the
owning module. Coordinate command/permission/plugin changes with the frontend
bridge and all relevant Tauri config variants.

## Platform invariants

- Keep the sidecar token/handshake private and preserve process-tree cleanup:
  POSIX process groups and Windows Job Objects have different paths.
  A watchdog restart reuses the same desktop token so open windows stay
  authenticated.
- `install()` (tauri-plugin-updater >= 2.14) verifies the bytes it is given,
  so pass the downloaded archive unchanged; never re-sign or repack it on the
  client. It swaps the bundle and returns (Windows exits into the
  installer); restart exactly once afterwards. A second install, or a new
  download, is refused while the install lease (`update_install`) is held
  (a download already running may finish); the install verifies and
  installs the one copy of the bytes it read, before the sidecar is shut
  down.
- Desktop secrets (access keys, the LAN key) live in user-only files, not
  the OS keychain. Releases before Developer ID signing had no Team ID, so
  keychain items would have prompted on every update; moving them now needs
  a migration for those installs.
- Review CSP, remote origins, capabilities, entitlements, updater signing, and
  secret storage changes as security-sensitive.

## macOS release signing (runbook)

`release-desktop.yml` builds with no secrets; only its `sign` job, in the
`release-macos` environment (your approval; `main` and `v*` only), signs,
notarizes and writes updater `.sig` files via
`desktop/scripts/sign-macos-release.sh`. Build jobs must never get a signing
secret or an `environment:` (`scripts/tests/test_release_signing_isolation.py`).

Secrets in `release-macos` (set with `gh secret set <NAME> --env release-macos`):

| Secret | Value |
|---|---|
| `APPLE_CERTIFICATE` | base64 of the Developer ID Application `.p12` (`base64 -i cert.p12`) |
| `APPLE_CERTIFICATE_PASSWORD` | its export password |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: <Name> (<TEAMID>)` |
| `APPLE_TEAM_ID` | Team ID |
| `APPLE_API_KEY` / `APPLE_API_ISSUER` | App Store Connect API key ID / issuer ID (role *Developer*) |
| `APPLE_API_KEY_P8` | contents of `AuthKey_<id>.p8` |
| `KEYCHAIN_PASSWORD` | any random string (`openssl rand -base64 24`) |
| `TAURI_SIGNING_PRIVATE_KEY` / `_PASSWORD` | updater minisign key (`scripts/generate_updater_keys.sh`) |

- Renewal: the Developer ID certificate lasts 5 years. Create the new one
  before expiry and replace the two certificate secrets; the Team ID, and so
  the designated requirement and users' privacy grants, stay the same.
  Releases already shipped stay valid (secure timestamp).
- Leak: revoke the certificate (developer.apple.com → Certificates) or the API
  key (App Store Connect → Users and Access → Integrations), then replace the
  secrets. Revoking a Developer ID certificate also invalidates apps signed with
  it after the revocation date Apple sets, so ask Apple to pick the date.
- Keep the `.p12`, `.p8` and their passwords in a password manager, never in
  the repository or a repo-level secret.

## Windows release signing (runbook)

The `sign-windows` job of `release-desktop.yml` sends the MSI from the build
to SignPath Foundation, which signs `OpenAgentd.exe`, the sidecar's
`agentd.exe` and the MSI, and uploads the signed MSI as
`openagentd-desktop-windows-x86_64`. The `sign` job then makes the updater
`.sig` from that MSI (signing changes its bytes). `sign-windows` reads only
the two `SIGNPATH_*` secrets and has no GitHub environment: the token submits
requests, and SignPath asks for approval itself. Only `sign` and
`sign-windows` may read signing secrets
(`scripts/tests/test_release_signing_isolation.py`).

Repository settings (`gh variable set <NAME>`, `gh secret set <NAME>`):

| Name | Kind | Value |
|---|---|---|
| `SIGNPATH_API_TOKEN` | secret | API token of the SignPath CI user (submitter only) |
| `SIGNPATH_ORGANIZATION_ID` | secret | SignPath organization ID (a secret so logs mask it) |
| `SIGNPATH_PROJECT_SLUG` | variable | SignPath project slug |
| `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | variable | artifact configuration for the MSI |
| `SIGNPATH_SIGNING_POLICY_SLUG` | variable | the mode, below |

`SIGNPATH_SIGNING_POLICY_SLUG` selects the mode; the workflow never changes:

- unset or `off`: no request; the unsigned MSI is published as before.
- `test-signing`: only a `platform: windows` run sends a request. That run
  skips `sign` and `publish`, so the test certificate never reaches a
  release or `latest.json`; full releases ship unsigned. A test request may
  complete without an approval click.
- `release-signing`: every run that builds the MSI sends a request, and
  SignPath waits for your approval. The job verifies that the MSI and both
  programs carry a signature Windows trusts.

The request passes the release version as the parameter `version`, so the
artifact configuration must declare it; the uploaded file is
`OpenAgentd_<version>_x64_en-US.msi` with the same version.

- Approval: a `release-signing` request waits up to 60 minutes. Before you
  approve it, check the origin SignPath shows: this repository, branch
  `main`, and the commit of the release.
- Rejected or not approved in time: `sign-windows` fails, `sign` and
  `publish` do not run, and nothing is published (macOS included). "Re-run
  failed jobs" sends a new request; SignPath allows at most three re-runs of
  one workflow run.
- Test a change: set `test-signing` and dispatch with `platform: windows`;
  the "Verify the signatures" step lists each file's signer.
- Leak: revoke the API token in SignPath and replace the secret. The token
  cannot get a `release-signing` request signed without your approval.
- When `release-signing` first ships, add to the Windows desktop entry of
  `documents/docs/features/distribution-and-updates.md`: the MSI, the app
  and its backend are signed by SignPath Foundation, tagged with that
  release.

## Checks

From the repository root, prefer:

```bash
make verify-desktop
```

For focused commands in this directory, match CI's configuration:

```bash
TAURI_CONFIG="$(cat tauri.dev.conf.json)" cargo check --locked
TAURI_CONFIG="$(cat tauri.dev.conf.json)" cargo test --locked
TAURI_CONFIG="$(cat tauri.dev.conf.json)" cargo clippy --locked --all-targets
```
