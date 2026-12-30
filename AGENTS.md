# OpenAgentd

A local-first coding-agent cockpit: a Rust backend (`appv3/`), one React UI
(`web/`) and Tauri desktop and mobile shells. The agent working here owns the
code: commit your own verified work, one logical change per commit
(`oad/commit`), and in files a change touches, delete dead code and reshape
what is in the way. The maintainer owns product direction and everything public.

## Read when

- Any UI change: `DESIGN.md` from its `# OpenAgentd Paper` heading, then only
  the `design/` chapter its map names. Grep its YAML frontmatter for tokens.
- Product, copy or terminology: `PRODUCT.md`.
- A shipped user-visible change: say it in the commit's Impact section, in a
  user's words; release notes are written from the commits (`oad/release`).
- Debt or a bug you will not fix now, a repeated mistake, a new rule, or no
  assigned task: `oad/upkeep` (backlog, and which check enforces which rule).
- Tests, the running app, debugging, review, commits, releases, the iOS store:
  the skills in `.agents/skills/oad/` (`testing`, `drive`, `debug`, `review`,
  `commit`, `release`, `ios-store`).
- How a module works and why: the doc comment at its top. The code is the
  reference; write no document that only restates it.
- PR policy and vulnerability reports: `CONTRIBUTING.md`, `SECURITY.md`.

## Commands

Needs Bun 1.4.0, stable Rust, Zig 0.17 (the backend links libghostty-vt),
`cargo-nextest`, `python3`, and `lsof` + `nc`; native shells also need
tauri-cli 2.

```bash
bun install --cwd web --frozen-lockfile
make run                           # API on :8000
make dev                           # API + Vite on :5173
make dev PORT=8001 WEB_PORT=5174   # a second checkout or worktree
make clean-stale                   # when the disk fills: old appv3/target outputs
```

Done means `make verify-changed` passes: `make verify-quick`, then every
target that covers the paths changed since upstream
(`python3 scripts/verify_changed.py --list` names them). The targets are
`make guardrails`, `make verify-backend`, `make verify-web`, `make verify-scripts`,
`make verify-docs`, `make verify-version`, `make verify-desktop`,
`make verify-mobile`, `make verify-shell-core`, `make verify-cloud`,
`make verify-signing` (macOS; runs when signing or release workflows change), and the
bundles `make verify` (portable) and `make verify-native`. `make help`
describes each. Focused commands per surface are in the nested `AGENTS.md`.

## Never

- Do anything public or irreversible without asking: a `gh` command that
  writes, a release, signing or store submission, widening auth or the
  network guard, or product and UI direction (propose it as a plan). One
  exception: in the maintainer's own checkout (a repository admin), push
  verified commits straight to `main`, without a PR (`oad/commit`). Everyone
  else opens a PR. Never force-push.
- Take an external workspace root without `validate_workspace`
  (`appv3/crates/agent/src/manager.rs`), or join paths inside one by hand: use
  `safe_resolve` / `safe_join`.
- Compare a secret except with `auth::constant_time_eq`.
- Weaken the network guard (Host check, cross-origin refusal without an
  access key) or the child-environment secret scrub; see `appv3/AGENTS.md`.
- Build a subprocess from a shell string: argument lists only. Auth,
  shell/file tools, MCP launch config, Tauri CSP/capabilities, secret storage
  and updater/signing code are security-sensitive.
- Edit generated or runtime state: `web/dist/`, `desktop/sidecar-bundle/`,
  any `target/` or `gen/` tree, `.openagentd/`, `.agents/plans/`. Change the
  source and rerun its build.
- Change a release version by hand: the release scripts keep every file in
  step, and `make verify-version` checks them.
- Stop reading data a released build wrote (DB rows, YAML configs and
  frontmatter, snapshot repos) without a migration. A config file carries
  `schema_version` (`appv3/crates/core/src/schema_version.rs`) and migrates
  once on load; keep each migration at least two minor releases (about six
  months), then drop it with that version. Data only v2 wrote is not
  supported. Wire and on-disk formats may change with the web client in the
  same commit; name the change in that commit's Impact section.
- Put durable behaviour in an axum route handler (`appv3/crates/api/`):
  handlers validate transport and shape responses; the runtime crates own the rest.
- Ship desktop-only or mobile-only behaviour in `web/` without the existing
  platform hooks. Desktop may launch a sidecar; mobile only connects to an
  existing API. Keep that split in connection and auth flows.
- Describe the app anywhere but `app_guide` in
  `appv3/crates/agent/data/builtin_prompts.json`. A UI change that alters what
  a reply can render, open or run updates it in the same commit.
- Run Bun tests without `--parallel`.
- Call a UI change done before checking it at a phone and a desktop width
  with `oad/drive` and looking at its screenshots.
- Let a component split change the React Compiler's choice: code it skipped
  stays under `'use no memo'` until compiling it is verified on its own.

## Gotchas

- A change is checked by every surface that compiles or reads it, not only
  the one it lives in; the path table in `scripts/verify_changed.py` is that
  list. API or SSE changes need backend and web checks, and SSE event types
  must match `appv3/crates/agent/data/sse_events.json`.
- CI also runs `bun run build` in `web/` (bundle budget, chunk cycles);
  `make verify-web` does not.
- A source checkout runs as development: its database, config, logs and
  telemetry live under the ignored `.openagentd/dev/`, never the installed
  app's state.
- `pre-commit install` adds a commit hook (hygiene, file-size ceilings,
  portable-test and secret scans, `oxlint` and `tsc` for `web/src`) and a
  push hook (`make verify-quick`). Fix what a hook reports; never bypass it.
  The commit hook takes uncommitted changes out of the checkout while it runs,
  so never commit during a build or test there; `oad/commit` says when
  parallel lanes need their own worktrees.
- The builds and test runs of the verify targets take turns across every
  checkout on the machine (`scripts/machine_lock.py`) and use half the cores
  (`JOBS=…` changes it), so several agents verifying at once do not starve it.

## Scopes

A nested `AGENTS.md` adds rules for its folder, and the closest one wins:
`appv3/AGENTS.md`, `web/AGENTS.md`, `web/src/AGENTS.md`, `desktop/AGENTS.md`,
`desktop/src-tauri/AGENTS.md`, `mobile/AGENTS.md`, `mobile/src-tauri/AGENTS.md`,
`native/shell-core/AGENTS.md`, `scripts/AGENTS.md`, `documents/AGENTS.md`
and `.agents/AGENTS.md`. Copies under build
outputs, `node_modules/` or `.openagentd/` are not part of it.
