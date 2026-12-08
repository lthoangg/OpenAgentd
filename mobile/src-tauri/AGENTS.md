# Mobile Rust/Tauri

Which file owns what: [ARCHITECTURE.md](ARCHITECTURE.md). Server config, URL
normalization, the keyring and download limits are shared with desktop in
`native/shell-core/`: change them there, with their tests, not in `src/lib.rs`.

## Commands

From the root, `make verify-mobile` (host clippy, which also type-checks). Focused, from
this directory, as CI runs them:

```bash
TAURI_CONFIG='{"bundle":{"icon":["icons/icon.png"]}}' cargo check --locked
TAURI_CONFIG='{"bundle":{"icon":["icons/icon.png"]}}' cargo test --locked
```

Run the tests when `src/lib.rs` behaviour changes; `make verify-mobile` does
not. The host check compiles no iOS or Android code: after changing a
`cfg(target_os = ...)` block also run `cargo check --locked --target
aarch64-apple-ios`, and `--target aarch64-linux-android` with the NDK's clang
as `CC_aarch64_linux_android` and linker, and its `llvm-ar` as
`AR_aarch64_linux_android`.

## Never

- Persist a backend origin that is not normalized HTTP(S) or has not passed a
  health check.
- Keep an access key anywhere but the platform keyring (not the JSON server
  config, not frontend storage).
- Add `remote` URLs to the capability. IPC goes to the app origin only
  (`local`), or server pages and preview-relay frames would get
  `secure_get_access_key`; a test in `src/lib.rs` enforces it.
- Let `preview_relay_open` / `preview_relay_close` take more than a preview id
  and port: the URL and key come from native state, and relays close when the
  active server changes.
- Drop the download size and path validation, or move the iOS share sheet
  off the main thread.
- Change a plugin or command surface without its capability, or the CSP
  without the remote origins and WebView APIs that need it.
- Put platform code outside a `cfg` gate: the host check must stay portable.
- Log the push token in a release build.
