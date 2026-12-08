# Shared native shell crate architecture

`openagentd-shell-core` holds the Tauri-free logic that both the desktop and
mobile shells need identically: backend-server config persistence, base-URL
normalization, access keys (a user-only file on desktop, the OS credential
store on mobile via the `keyring` feature), and bounded workspace
downloads. Before it existed the two shells carried byte-for-byte copies that
drifted (a trimmed-vs-untrimmed access key once authenticated on desktop and
failed on mobile).

## Where to look

- `src/backend_config.rs`: `AppBackendConfig`/`SavedAppServer`, the JSON file
  format (including legacy-shape migration and the empty-list default),
  `normalize_base_url`, and the load/save/remove-by-path functions.
- `src/access_key.rs`: access keys keyed by canonical `http(s)` origin, in
  the file set by `use_file_store` (desktop) or the keyring (mobile).
- `src/private_file.rs`: atomic 0600 writes for secret files.
- `src/download.rs`: the 100 MB ceiling, base64/`data:`/remote resolution, and
  collision-safe cache filenames.
- `src/preview_relay.rs`: the loopback relay that lets the Browser tab show
  a remote server's preview. It listens on the device's `127.0.0.1` and
  carries each connection over `/api/preview/{id}/tunnel` (a WebSocket with
  the access key in its handshake). Any local process can reach an open
  relay, so relays close with their tab, on a server change, and when idle.
  For a computer of the account (`Via::Account`) the "server" is that
  computer's loopback bridge and the key is the bridge's. A connection the
  relay cannot tunnel gets a small `502` page that posts the reason to the
  Browser tab (`relay-error`), never a dropped connection.
