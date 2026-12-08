# openagentd-shell-core

Tauri-free logic both shells share: server config, URL normalization, access
keys, bounded downloads and the preview relay. What each file holds, and why
the crate exists: [ARCHITECTURE.md](ARCHITECTURE.md).

## Commands

From the repository root:

```bash
make verify-shell-core   # fmt --check, clippy -D warnings, cargo test
make verify-native       # also the desktop and mobile crates
```

A change here reaches both apps: write or update the unit test first, then run
both shells' checks.

## Never

- Add a `tauri` dependency. Functions take `&Path` and `&reqwest::Client`; the
  shells own `AppHandle` path resolution, `#[tauri::command]` wrappers and
  their HTTP clients.
- Choose a TLS backend or certificate roots here: each shell's `reqwest` does
  (Cargo unifies features), and this crate asks only for `json`.
- Build the preview relay's client without `http1_only()` (a WebSocket upgrade
  cannot happen on HTTP/2) or with a total timeout.
- Leave a relay open after its tab closes, the server changes or it goes idle:
  any local process can reach it.

## Gotchas

- The crate is internal (`publish = false`, version `0.0.0`) and outside the
  release version sync.
