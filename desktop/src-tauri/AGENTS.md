# Desktop Rust/Tauri

Which module owns what, and the reason behind each rule below: the `//!` doc
at the top of each file in `src/`. Signing secrets, renewal and revocation:
`.agents/skills/oad/release/references/desktop-signing.md`.

## Commands

From the repository root, `make verify-desktop`. Focused, from this directory,
as CI runs them:

```bash
TAURI_CONFIG="$(cat tauri.dev.conf.json)" cargo check --locked
TAURI_CONFIG="$(cat tauri.dev.conf.json)" cargo test --locked
TAURI_CONFIG="$(cat tauri.dev.conf.json)" cargo clippy --locked --all-targets
```

## Never

- Grow `src/main.rs` past orchestration: a new command or behaviour goes in
  its owning module, changed together with the frontend bridge and every
  Tauri config variant.
- Expose the sidecar token or handshake, or break process-tree cleanup
  (`--parent-pid` on POSIX, a Job Object on Windows). A watchdog restart
  reuses the same desktop token so open windows stay authenticated.
- Re-sign or repack an update on the client: `install()` verifies the bytes it
  is given, so pass the download unchanged and restart exactly once after it.
  A second install or download is refused while `update_install` is held.
- Move desktop secrets (access keys, the LAN key) from user-only files into
  the OS keychain without a migration: releases before Developer ID signing
  had no Team ID, so keychain items would prompt on every update.
- Hand the backend token to the island, tray or pet webview; each has its own
  capability file.
- Add a log source to Export Diagnostics without `redact_secrets`.
- Trust `desktop-windows.json`: drop labels, ids and frames this app could not
  have written.
- Give a build job of `release-desktop.yml` a signing secret or an
  `environment:`; only `sign` and `sign-windows` read them
  (`scripts/tests/test_release_signing_isolation.py`).
- Change CSP, remote origins, capabilities, entitlements, updater signing or
  secret storage without treating it as a security review.
