# Desktop shell

The Tauri desktop shell embeds `web/dist` and either supervises the bundled
`agentd` sidecar (API only, built from `appv3/`) or uses a saved external
server. Rust rules: `src-tauri/AGENTS.md`.

## Commands

From the repository root:

```bash
make -C desktop sidecar                   # appv3 (fat-LTO dist) into sidecar-bundle/
make -C desktop sidecar PROFILE=release   # quicker local build
make -C desktop dev                       # dev shell; needs Vite on :5173 (cd web && bun dev)
make -C desktop dev-bundled               # use the bundled sidecar explicitly
make -C desktop build                     # release bundle
make -C desktop icons                     # app and tray icons from documents/assets/brand/
make verify-desktop                       # CI's locked check, test and clippy
```

## Never

- Change shared bundle, plugin, window or permission behaviour in one Tauri
  config variant only: dev and production stay aligned.
- Collapse the macOS, Windows and Linux branches of updater restart or
  sidecar cleanup.

## Gotchas

- The shell uses its bundled or saved-server connection, not the standalone
  API that root `make dev` starts.
- `desktop/Makefile`, the Tauri configs, packaging scripts and release
  workflows are the authority on the bundle matrix, signing, notarization and
  update artifacts.
- `make -C desktop build` stops at `bundle_dmg.sh` when the shell has no
  Automation permission for Finder; the `.app` in
  `src-tauri/target/release/bundle/macos/` is still built.
