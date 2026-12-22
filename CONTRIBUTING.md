# Contributing to openagentd

Thanks for your interest in contributing. This guide covers everything you need to get started.

**License note:** openagentd is licensed under [Apache License 2.0](LICENSE). By contributing you agree your work is released under the same license.

All participation must follow the [Code of Conduct](CODE_OF_CONDUCT.md). Issue and PR templates include a short reminder, but not a required checkbox: contributors are expected to follow the policy by participating.

---

## What gets merged

- Bug fixes
- New LLM providers
- Documentation improvements
- Test coverage improvements
- Developer experience improvements

UI changes and new core features require discussion first — open an issue before writing code.

---

## Table of contents

- [Quick start](#quick-start)
- [Project layout](#project-layout)
- [Development workflow](#development-workflow)
- [Change validation policy](#change-validation-policy)
- [Code style](#code-style)
- [Testing](#testing)
- [Submitting changes](#submitting-changes)
- [Issues and roadmap](#issues-and-roadmap)
- [Issue labels](#issue-labels)
- [Code of Conduct and security](#code-of-conduct-and-security)

---

## Quick start

You need Bun 1.4.0, stable Rust, and Zig 0.17 (the backend links
libghostty-vt). The checks also use `cargo-nextest` and `python3`.

```bash
# 1. Fork + clone
git clone https://github.com/<your-fork>/openagentd.git
cd openagentd

# 2. Install deps
bun install --cwd web

# 3. Start the backend (needs cargo; creates local config and built-in agents)
make run

# 4. (Optional) Start the web UI in a separate terminal
cd web && bun dev
```

`make dev` runs steps 3 and 4 together.

Use Settings to configure providers and `agentd --help` for the current CLI surface.

---

## Project layout

```
openagentd/
├── appv3/                  # Rust backend (shipped): API, agent runtime, CLI
│   ├── crates/             # core, db, api, agent, tools, providers, cli, …
│   │   └── */data/         # Data each crate compiles in (SSE events, prompts, …)
├── web/                    # React 19 frontend (Vite + Bun)
├── desktop/, mobile/       # Tauri shells (desktop bundles the appv3 binary)
├── native/                 # Rust shared by the shells: shell-core, cloud (remote control)
├── DESIGN.md               # Design tokens and the map of the design chapters
├── design/                 # Design system chapters
├── account-pages/          # Static pages of account.openagentd.dev (connector sign-in return)
├── scripts/                # Release, docs, and code-health tools (+ tests/)
├── documents/assets/       # Brand, README and screenshot assets
├── .agents/                # Skills, commands, plans and backlog for agents working on this repo
└── .github/                # Issue templates, PR template, CI workflows
```

Skills and agents at runtime live in `{OPENAGENTD_CONFIG_DIR}/agents/` and
`{OPENAGENTD_CONFIG_DIR}/skills/`. Application startup materializes missing
first-party agents from code without overwriting user-owned files.

Key design rules:

- **Route handlers are thin** — durable behavior belongs in the owning runtime
  crate (`appv3/crates/agent/`, `tools/`, `providers/`, `db/`), not in
  `appv3/crates/api/`.

---

## Development workflow

### Change validation policy

Run `make verify-changed` before you open a PR. It picks the `verify-*`
targets from the paths you changed, including the surfaces that compile or
read them. `make verify` runs the whole portable set (`verify-backend`,
`verify-scripts`, `verify-web`, `verify-docs`, `verify-version`). Native
targets require local platform dependencies. Check the nearest `AGENTS.md`
before changing a subsystem.

Each checkout builds into its own Rust target folder inside the checkout, and
an inherited `CARGO_TARGET_DIR` is ignored so a worktree cannot share or
misplace another checkout's build. To put build output on another disk, set
`OPENAGENTD_TARGET_ROOT` to an absolute folder: each checkout then builds in
its own folder beneath that path, named after the checkout's absolute path.
For example, `OPENAGENTD_TARGET_ROOT=/mnt/build-disk/oad-target make verify-changed`
keeps a gate run off a nearly full internal disk.

### Backend (Rust)

```bash
make run                                 # start server on :8000
make dev                                 # server + web UI (Vite :5173)
make dev PORT=8001 WEB_PORT=5174         # another checkout at the same time (own .openagentd/dev/)
make verify-backend                           # fmt check, clippy -D warnings, tests (needs cargo-nextest)
make test-backend CRATE=appv3-api                              # one crate
```

### Frontend (web)

```bash
cd web
bun dev                                  # dev server on :5173 (proxies /api → :8000)
bun run lint                             # oxlint (type-aware)
bun run typecheck                        # tsc --noEmit
bun test --parallel src/__tests__        # tests (always with --parallel)
bun run build                            # production build
```

### Database migrations

Migrations run automatically when the server starts — no manual step needed. In a source checkout, `make run` and `make dev` always use the project-local `.openagentd/dev/` paths, even when the shell has `APP_ENV=production` (a shell the installed app started does). Dev-only settings go in `.openagentd/dev/config/.env`; the server no longer reads the `.env` at the repository root.

---

## Code style

### Rust

- Format with `cargo fmt --all` (see `appv3/rustfmt.toml`); `make verify-backend`
  rejects unformatted code and any clippy warning.

### TypeScript

- Strict TypeScript (`strict: true`).
- Functional React components with explicit prop types.
- TanStack Query for server state, Zustand + Immer for client state.

### General

- **No unnecessary abstractions.** Thin routes, logic in services/hooks.
- Hooks run file hygiene, the file size ceilings, the secret scan, `oxlint`
  and `tsc` at commit, and
  `make verify-quick` (seconds) at push, on what is committed or staged.
  Install them once per checkout or worktree:

  ```bash
  pre-commit install   # install pre-commit first, e.g. `brew install pre-commit` or `pipx install pre-commit`
  ```

---

## Testing

### Backend

Unit tests sit in `#[cfg(test)]` modules beside the code; integration tests
live in `appv3/crates/<crate>/tests/`. Tests that spawn `server serve` use
throw-away `HOME`/XDG roots, so no external services or user data are needed.
Add focused regression coverage for changed behavior where practical.

```bash
make verify-backend                                              # full check
make test-backend CRATE=appv3-api                              # one crate
```

### Frontend

```bash
cd web && bun test --parallel src/__tests__   # no browser needed
```

Tests use Bun test, Happy DOM, and Testing Library. Always pass `--parallel`:
each file needs its own module registry. Component tests live beside store and
utility tests under `web/src/__tests__/`, mirroring the source path.

---

## Submitting changes

1. **Open an issue first** for anything non-trivial — discuss the approach before writing code.
2. **Branch naming:** `feat/<topic>`, `fix/<topic>`, `docs/<topic>`, `refactor/<topic>`.
3. **Before opening a PR:** run `make verify-changed`. It includes the native targets when desktop or mobile Rust code changed, which need the native dependencies installed.
4. **Commit style:** [Conventional Commits](https://www.conventionalcommits.org/) — `feat:`, `fix:`, `refactor:`, `perf:`, `test:`, `docs:`, `chore:`, `style:`, `ci:`.
5. **PR description:** fill in the pull request template: what changed, why,
   the exact test commands you ran, risk flags, and `Fixes #<issue>`.
6. Keep PRs focused — one logical change per PR.

---

## Issues and roadmap

Use [Discord](https://discord.gg/cz6GQHQUMg) or the [Facebook Group](https://www.facebook.com/groups/1256361676707935) for community chat, questions, and general discussion.

Use GitHub issues for bugs, known issues, feature requests, and roadmap discussion.
Issue forms ask for reproducible facts (version, how you run OpenAgentd, OS,
model, and logs), remind you about conduct and private security reporting, and
avoid mandatory Code of Conduct agreement checkboxes. Blank issues are disabled.

GitHub issues are the roadmap. What shipped is in the
[release notes](https://github.com/lthoangg/openagentd/releases) and on
[openagentd.dev](https://openagentd.dev/features/).

- **Bugs:** use the Bug report form. Its Logs field explains where the log
  files are on each OS.
- **Known issues:** maintainers track confirmed problems with the Known issue
  form (labels `bug` + `known issue`); they stay out of the roadmap page.
- **Features:** use the Feature request template. UI changes and new core
  features need issue discussion before implementation.
- **Documentation:** use the Documentation form for wrong, missing, or unclear
  docs.
- **Roadmap items:** use `roadmap` plus `enhancement`. When a roadmap item ships,
  close the issue with the release that shipped it.
- **Contributor or coding-agent friction:** use the Agent / repository friction
  form (label `devex`).
- **Security vulnerabilities:** do not open a public issue. Use GitHub Security
  Advisories as described in [SECURITY.md](SECURITY.md).

## Issue labels

| Label | Meaning |
|-------|---------|
| `bug` | Something is broken |
| `known issue` | Confirmed product issue tracked publicly |
| `enhancement` | New capability or improvement |
| `roadmap` | Planned or considered roadmap item |
| `documentation` | Documentation update |
| `devex` | Developer experience improvement |
| `security` | Security fix or hardening (vulnerabilities are reported privately, not as issues) |
| `dependencies` | Dependency update (applied by Dependabot) |
| `question` | Usage question (closed after answering; ask on Discord first) |
| `good first issue` | Good for newcomers |
| `help wanted` | Extra attention is needed |
| `duplicate` | Already reported elsewhere |
| `invalid` | Not actionable as filed |
| `wontfix` | This will not be worked on |

---

## Code of Conduct and security

- Follow the [Code of Conduct](CODE_OF_CONDUCT.md) in issues, PRs, commits,
  discussions, and any public representation of the project.
- Keep technical disagreement focused on facts, trade-offs, and user impact.
- Report abuse or harassment through the channels listed in the Code of Conduct.
- Report security vulnerabilities privately through
  [GitHub Security Advisories](https://github.com/lthoangg/openagentd/security/advisories/new).

---

## Documentation

The code, its tests and `agentd --help` are the reference. Users read
[openagentd.dev](https://openagentd.dev); contributors read this file, the
`AGENTS.md` beside each subtree, the doc comment at the top of the module
they change, and `DESIGN.md` for UI. A note that only restates the code is
left out: it goes stale while the code stays right.
