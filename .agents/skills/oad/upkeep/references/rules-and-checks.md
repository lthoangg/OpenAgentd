# Rules and checks

Each rule names what fails when it is broken. "Judgment" means nothing fails:
the rule depends on you reading it, for the reason given.

| Rule | Check |
|---|---|
| A crate depends only on lower layers; a crate root declares its `unsafe_code` policy | `scripts/check_layers.py` with `scripts/layers.toml` (`make guardrails`) |
| A web file under `web/src/<folder>/` imports only from its own rank or below (`api` → `queries` → `stores` → `hooks`/`lib` → `components` → entry points); the upward imports main had are counted and may only shrink | `scripts/check_layers.py` (`make guardrails`) |
| A folder holds at most 60 source files (warns over 40); wider ones listed in `scripts/layers.toml` may only shrink | `scripts/check_folder_width.py` (`make guardrails`) |
| A failing structure check does not hide the others: read every failure, not the first | `make guardrails` runs all four checks before it exits |
| No `dbg!`, `todo!`, `unimplemented!` in Rust | `[workspace.lints]` in `appv3/Cargo.toml`, clippy `-D warnings` |
| Every published SSE event is listed in `sse_events.json` | `appv3/crates/agent/tests/sse_contract.rs` (reads the source), `appv3/crates/agent/src/events.rs` (debug builds), `web/src/__tests__/api/sse-contract.test.ts` |
| `app_guide` is the only text that describes the app | `appv3/crates/agent/tests/runtime_protocol.rs`, `web/src/__tests__/api/app-guide-contract.test.tsx` |
| Hidden attribution is stored in append-only conversation history, not the system prompt | `appv3/crates/agent/tests/request_snapshot.rs`, `appv3/crates/agent/tests/workspace_note.rs`, and the attribution unit tests |
| Changing the commit attribution default leaves existing sessions unchanged | `commit_attribution_changes_only_for_new_sessions` in `appv3/crates/agent/tests/permission_gate.rs` |
| A built-in tool is in the registry, in `appv3/crates/agent/data/tools.json`, and drawn by the web client | tests in `appv3/crates/agent/src/tool_registry.rs`, `web/src/__tests__/api/tools-contract.test.ts` |
| A provider in the catalogue has a builder | `every_provider_in_the_catalogue_has_a_builder` in `appv3/crates/providers/src/factory.rs` |
| A prompt key, a migration file, a bundled skill file, a server module and an agent integration test file are each listed where the code reads them | tests in `appv3/crates/agent/src/prompts.rs`, `appv3/crates/db/src/migrations.rs`, `appv3/crates/agent/src/skills.rs`, `appv3/crates/cli/tests/modules.rs`, `appv3/crates/agent/tests/main.rs` |
| A Settings section has a registry entry and a page | `tsc` (`web/src/components/settings/sections.ts`, `SettingsModal.tsx`) |
| The network guard refuses foreign hosts and origins | tests in `appv3/crates/api/src/middleware.rs` |
| Child processes do not inherit secrets | `appv3/crates/core/tests/child_env.rs` |
| `fetch` only in `web/src/api/`; no `any`; no conditional hook; no import cycle | `bun run lint` (`web/.oxlintrc.json`) |
| A lifecycle has one state value and one transition table; nothing else writes it | Rust: `machine::check_table` tests and module privacy (`appv3/crates/core/src/machine.rs`), and stored status columns written only by their query file and guarded on the status they move from (`appv3/crates/db/tests/status_writes.rs`); web: `web/src/__tests__/state-writes.test.ts` |
| The session states the backend sends are the ones the web handles | `appv3/crates/agent/src/session/control.rs` tests, `web/src/__tests__/api/session-states-contract.test.ts` |
| `web/src/components/ui/` imports no class or component library | `bun run lint` (`no-restricted-imports`) |
| Design and copy rules that can be read from source | `web/src/__tests__/design-lint.test.ts`, `copy-lint.test.ts`, `web/src/__tests__/styles/` |
| A Tauri command is registered, allowed, and called | `scripts/check_tauri_commands.py` |
| A backend test does not use POSIX-only shell where Windows runs it, and a signed file is `-text` | `scripts/check_portable_tests.py` (`make verify-quick`, commit hook) |
| No secret-shaped value in a tracked file | `scripts/check_no_secrets.py` |
| Release versions agree everywhere | `make verify-version` |
| Build jobs hold no signing secret | `scripts/tests/test_release_signing_isolation.py` |
| CI runs a gate when a path it covers changes | `scripts/tests/test_verify_changed.py` |
| Markdown links, `make` targets, and backticked repository paths in guides exist | `make verify-docs` |
| A Markdown file stays under 50 KB, and its index links every part | `make verify-docs` |
| A web test named for a source file sits at the mirrored path under `web/src/__tests__/` | `web/src/__tests__/test-layout.test.ts` |
| A web app file stays under 800 lines and a Rust file under 1,000; a larger one does not pass the `size-ceiling` in its first line | `scripts/check_file_size.py` (`make verify-quick`) |
| A cited design rule (`DESIGN.md → Name`) exists | `make verify-docs` |
| The colours in `DESIGN.md` equal the light theme in `web/src/styles/tokens.css` | `make verify-docs` |
| Workspace roots go through `validate_workspace` | Judgment: a raw path still compiles (backlog: a workspace type) |
| Secrets are compared in constant time | Judgment: no lint can tell a secret from another string |
| Subprocesses take argument lists | Judgment: review of each new `Command` |
| Route handlers stay thin | Judgment: a matter of degree |
| A wire or on-disk change is named in its commit's Impact section | Judgment: only a person knows a change is a wire change |
| A shipped user-visible change is named in its commit's Impact section | Judgment: only a person knows what a user notices |
| Bun tests run with `--parallel` | Judgment: the package scripts pass it; a bare `bun test` does not fail |
| No commit while a build or test runs in the same checkout; lanes that edit and verify at once use worktrees (`oad/commit`) | Judgment: a hook cannot tell which running command another lane relies on |
| Splitting a component leaves the React Compiler's choice as it was: code it skipped stays under `'use no memo'` until compiling it is verified on its own | Judgment: the bundle budget in `bun run build` fails only once the added memo code passes the limit |
| A UI change works at a phone width and a desktop width | `oad/drive` journeys (run on demand; they need a built backend, so no `make verify` target runs them) |
