# Rust backend

The `agentd` backend: the CLI release binary and the desktop sidecar. The
reasons behind the rules below are in the doc comments of the code they
govern: `core/src/machine.rs`, `kernel/src/lib.rs`, `api/src/modules.rs`,
`agent/src/events.rs`, and `scripts/layers.toml` for the crate layers.

## Commands

```bash
make verify-backend            # from the root: fmt --check, clippy -D warnings, all tests
cargo fmt --all           # from appv3/, while iterating
make test-backend CRATE=appv3-api [FILTER=name]   # one crate, from the root
```

Tests run under `cargo nextest` (once: `cargo install cargo-nextest --locked`),
each in its own process; some set process-wide state, so a whole crate's
integration binary can fail under plain `cargo test`.
`-p appv3-terminal` alone skips `vt-mirror` unless given `--features vt-mirror`.
Builds and test runs go through `scripts/machine_lock.py` (the `make` targets
do), so one session's build never deletes or relinks what another's is using.

## Never

- Join an untrusted path by hand: use `agent::manager::validate_workspace`
  (routes: `validate_workspace_or_422`) and the `safe_join` / `safe_resolve`
  helpers.
- Widen the network guard in `api/src/middleware.rs`, the auth-exempt paths,
  or the CORS default without explicit approval.
- Let a new secret that arrives through the environment miss
  `core::auth::CHILD_ENV_SECRETS`: `server serve` removes that list so no
  child process inherits it.
- Spawn a process except as `Command::new(..).args(..)` with
  `proctree::hide_window`, or kill a process tree except through `proctree`.
- Use a panic as error handling: return errors.
- Run cargo builds or tests on `appv3/` outside the machine lock, or clean
  `appv3/target` with `cargo clean` or `cargo-sweep`: use `make test-backend`
  and `make clean-stale`, which wait for running verify steps.
- Point a test at real user data: tests that spawn `server serve` use
  throw-away `HOME`/XDG roots. A test must not need another test to have run.
- Add a crate without its layer in `scripts/layers.toml`,
  `[lints] workspace = true`, and an `unsafe_code` policy at its root. An
  unsafe site under `deny` carries `#[allow(unsafe_code)]` and a `// SAFETY:` reason.
- Add an SSE event without its entry in `crates/agent/data/sse_events.json`,
  its Rust producer, and its web type and handler.
- Edit `app_guide` without rewriting the request snapshot
  (`agent/tests/request_snapshot.rs`).
- Call kernel operations from a module's start or stop hook, do I/O in
  `register`, or mark a module `critical` unless the server cannot run without
  it. A new `BUILTIN` entry (`api/src/modules.rs`) goes where its stop belongs.

## State machines

A lifecycle (a turn, a scheduled task, a goal, a delegation, a connection, an
update) is an `impl appv3_core::machine::Machine` with a written `TRANSITIONS`
table and a pure `step`. `core/src/machine.rs` has the shape.

- Keep the state field private to its module. Move with `machine::apply`;
  call `step` directly only where a refusal is ordinary, and check and move
  under one lock.
- Derive the status string the API, SSE or a column carries from the variant
  (`as_str`); never store it beside it. A status column takes only
  `db::migrations::STATUS_VALUES`: a new stored machine adds its list there
  with a migration.
- A row-backed machine writes every column it encodes through one
  `transition(row, event)`.
- Test it with `machine::check_table`, a test per illegal move that matters,
  and a race test where two callers can move it at once.
