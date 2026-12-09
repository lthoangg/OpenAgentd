# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability, please report it privately via
GitHub's private vulnerability reporting:

- **GitHub:** [Security Advisories](https://github.com/lthoangg/openagentd/security/advisories/new)

Do **not** open a public issue for security vulnerabilities.

Please include:

- the OpenAgentd version (`agentd --version`, or **Settings** in the app)
  and how you run it (desktop app, CLI server, iOS app, or from source)
- the affected endpoint, tool, or file, and the conditions required, such as
  an access key being set or the server listening beyond loopback
- steps or a proof of concept, and the impact you observed

We aim to acknowledge reports within 48 hours and address them on a best-effort basis.

## Supported versions

Security fixes ship in new releases. Only the
[latest release](https://github.com/lthoangg/OpenAgentd/releases/latest) is
supported, so please check that the issue still reproduces there.

## Hardening in place

These describe the Rust backend (`appv3/`) that ships in the desktop app and
the CLI.

| Area | Protection |
|------|-----------|
| **API authentication** | When an access key is set (the desktop app's per-launch token, `OPENAGENTD_ACCESS_KEY`, or `server.yaml`), every `/api/*` route except the health probes requires it as a Bearer token or `_token` query parameter, compared in constant time. The `_token` parameter is stripped from the request before handlers run. |
| **Network exposure** | Without an access key, the server answers only on loopback: a request that arrives on any other address gets 503. It also rejects requests with a non-local `Host` header (DNS rebinding) and requests from origins outside the CORS allow-list. `OPENAGENTD_ALLOW_INSECURE_LAN=true` (or `allow_insecure_lan` in `server.yaml`) turns these checks off; it exists for trusted networks only. |
| **Workspace containment** | Workspaces cannot be inside system directories (`/etc`, `/proc`, `/sys`, `/dev`, `/run`, `/boot`, `/bin`, `/sbin`, `/usr/bin`, `/usr/sbin`, `/private/etc`). Paths are resolved through symlinks before the check. |
| **Path traversal** | File, upload, and `@mention` endpoints reject paths that resolve outside the session's workspace root. |
| **Agent tools** | Agent file tools and shell commands run with the user's rights and have no path denylist: they can read and write any file the user can, OpenAgentd's own data and `credentials.yaml` included. Known secret values (provider keys, connector secrets) that appear in tool output are replaced with `[secret NAME]` before the model sees them, and file changes keep snapshots for undo. This is not a sandbox. |
| **Subprocesses** | OpenAgentd's own subprocess calls (git, plugins, self-update) pass argument lists, not shell strings. Server credentials are removed from the environment of the agent shell, MCP servers, and plugins. |
| **Data access** | SQLite queries use bound parameters. Observability reads local span files, and trace IDs that aren't hex are rejected with 422. |
| **Secrets** | Provider API keys, OAuth logins, and MCP OAuth client secrets are stored in `credentials.yaml` in the config dir, written atomically with `0600` permissions (plaintext; no OS keychain). The server does not load them into its process environment. Diagnostics and the credential API report only names, labels, status, and a masked hint, never a value. HTTP MCP headers and OAuth credentials are masked as `********` in API responses. `agentd transfer export` leaves `credentials.yaml` out unless `--include-secrets` is passed. |
| **Security headers** | Responses carry `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a restrictive `Permissions-Policy`, and a CSP with `frame-ancestors 'none'`. |
| **OpenAgentd Cloud accounts (optional)** | Off unless you sign in. Relayed requests from your other devices are end-to-end encrypted (Noise IK keyed to the account's signed device list, verified on every device) and served in-process with the rights of the LAN access key: never as a loopback caller, with `Authorization`, `Cookie`, `Origin`, proxy and `Accept-Encoding` headers removed, and never able to change the account (`/api/cloud/join`, `/login` and `/logout` answer only the machine itself). A new device is added only after a person confirms it on a signer device: by an invitation whose secret never reaches the cloud (nobody is added when two devices prove it), or by a 6-digit code compared on both screens. Device keys stay on the device: a user-only file on computers, the Keychain on iPhone. Protocol and threat model: [`appv3/contract/tunnel.md`](appv3/contract/tunnel.md), [`appv3/contract/tunnel-threats.md`](appv3/contract/tunnel-threats.md). |
| **Request size cap** | Request bodies over 56 MiB are rejected with 413; a declared `Content-Length` is checked before the body is read. |

The server has no built-in TLS; put an HTTPS reverse proxy in front of it
before exposing it outside a trusted network. The enforcement points in
`appv3/crates/` and their tests are the authoritative record of these
invariants.
