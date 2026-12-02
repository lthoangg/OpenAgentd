# Maintainer Scripts Guide

This subtree owns repository validation, release/version maintenance, icon
generation, updater helpers, and code-health analysis.

## Ownership

- `validate_docs.py`: Markdown links/frontmatter and documented Make target
  contracts.
- `codehealth/`: stdlib analyzer for Python/TypeScript size, complexity,
  coupling, and import cycles. `make health` and `make health-json` analyze
  the web frontend only; `--lang python` analyzes `scripts/`.
- `brand/`: the logo's source of truth. `brand.ts` (its own Bun package, with
  Schibsted Grotesk and its OFL license in `fonts/`) builds the Seal and the
  wordmark from the font and writes `web/src/lib/brand/logo-data.ts`, the
  logo files and favicons under `documents/assets/brand/`, the platform icon
  masters, `web/public/` favicons, and the boot loader's inline Seal in
  `web/index.html`. Run `bun install --cwd scripts/brand && bun
  scripts/brand/brand.ts`, then `python3 scripts/generate_icons.py --force`.
  openagentd.dev copies the logo from here; never redraw it by hand.
- `generate_icons.py`: turns the brand masters into every native icon
  (desktop `.icns`/`.ico`/PNGs and tray template, iOS and Android launcher
  icons) through `cargo tauri icon`.
- `make_updater_manifest.py` and `generate_updater_keys.sh`: desktop updater
  metadata and local key setup.
- `release_version.sh`, `bump_version.sh`, `check_version_consistency.sh`, and
  `release_commits_since_last_tag.sh`: synchronized release metadata and
  release-note inputs. The `[workspace.package]` version in
  `appv3/Cargo.toml` is the release version.
- `e2e_cli_install.sh` and `fake_release_server.py`: CLI install and
  self-update end-to-end check used by the appv3 workflow.
- `check_tauri_commands.py`: fails when a desktop or mobile command in
  `generate_handler!` is missing from `build.rs` or from every capability
  (Tauri then rejects it at runtime as "not allowed by ACL"), or when
  `build.rs` lists a command the handler does not register, or when a
  registered command has no caller in `web/src` or in the shell's own
  sources (a leftover). The Tauri workflow runs it per shell.
- `verify_changed.py`: `make verify-changed`. Its `RULES` table maps paths to
  the `verify-*` targets that compile or read them; add a row when a test
  starts reading a file from another tree, or a crate gains a path dependency.
  `tests/test_verify_changed.py` holds the CI workflows' `paths:` to the table.
- `readme-shots/`: regenerates the README screenshots and banner from a
  throwaway instance. `run.sh up` starts an isolated backend and web UI (HOME
  and every data directory under `/tmp/oad-demo`, invented demo repos from
  `demo-repos.sh`), `run.sh stage` runs real agent sessions (`stage.py`, a few
  cents of model calls using keys from `.env`), `run.sh capture [scene…]` takes
  light and dark shots into `documents/assets/readme/` (`capture.mjs`), each
  wrapped by `frame.mjs` in a device frame (a macOS window with traffic
  lights, or an iPhone for the phone scene; `bun frame.mjs <desktop|phone>
  in out` reframes one image), and
  `banner.mjs` renders `documents/assets/brand/banner/banner.html`. Never point
  it at a real data directory: screenshots must not show user sessions or paths.
- `bench/`: the harness benchmark. `harbor_agent.py` is a Harbor adapter that
  runs a released `agentd` on Terminal-Bench tasks in Docker, `release.py`
  gets the Linux binary it uploads, and `run_log.py` totals a run's tokens
  and cost; `bench/README.md` has the commands. Harbor is not a test
  dependency, so only `release.py` and `run_log.py` are tested.
  Runs write to `.openagentd/bench/`, and a run needs its own
  `credentials.yaml`, never the installed app's.
- `bench/terminal-vt/`: decides whether to mirror terminal sessions with
  libghostty-vt instead of replaying the raw ring on reattach. A standalone
  Bun package plus `vt-bench`, a crate with its own `[workspace]`, because
  libghostty-vt needs Zig 0.17 and CI must never compile it. Its `README.md`
  has the method, results, and commands.
- `tests/`: pytest checks for these scripts and for installer, native-shell
  config, and release-workflow contracts; run them with `make verify-scripts`.

The repository has no Python project. Scripts run with `python3` and the
standard library (plus Pillow for `generate_icons.py`); `make verify-scripts`
installs the test dependencies into the local, git-ignored `.venv`. Keep scripts
non-interactive by default, repository-root-relative, and portable across
supported platforms.

## Safety and generated outputs

- Do not run version bump, signing-key, manifest, publish, or release helpers
  merely to verify documentation. Inspect `--help` or source and use the
  smallest non-mutating path.
- Never embed signing material, tokens, or machine-local paths. Updater private
  keys remain outside the repository.
- Sidecar bundles, Cargo targets, web distributions, and generated native
  platform trees are build output. Change source inputs and rerun their owning
  script/Make target.
- Version changes must use the release workflow so the appv3 workspace, web,
  desktop, mobile, Tauri configs, lockfiles, and feature-catalogue metadata
  stay in sync. `make verify-version` is the gate.

## Checks

Choose the focused safe command, then the owning repository target:

```bash
python3 scripts/validate_docs.py
python3 scripts/make_updater_manifest.py --help
python3 -m scripts.codehealth --help
make verify-scripts
make verify-docs
make verify-version
```

For sidecar changes, run `make -C desktop sidecar` when feasible. For icon,
release, updater, or packaging changes, report any platform/signing step that
could not be exercised locally.
