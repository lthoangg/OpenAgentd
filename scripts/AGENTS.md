# Maintainer scripts

What each script and folder does: [README.md](README.md). Scripts run with
`python3` and the standard library (plus Pillow for `generate_icons.py`);
there is no Python project. Keep them non-interactive by default,
relative to the repository root, and portable.

## Commands

```bash
make verify-scripts   # pytest for scripts, installers and workflow contracts (local .venv)
make verify-docs
make verify-version
python3 scripts/validate_docs.py
python3 scripts/make_updater_manifest.py --help
python3 -m scripts.codehealth --help
```

For sidecar changes run `make -C desktop sidecar` when feasible. For icon,
release, updater or packaging changes, report each platform or signing step
you could not run locally.

## Never

- Run a version-bump, signing-key, manifest, publish or release helper to
  check documentation: read `--help` or the source, and take the smallest
  path that changes nothing.
- Embed signing material, tokens or machine-local paths; updater private keys
  stay outside the repository.
- Redraw the logo by hand: `brand/brand.ts` is its source
  (`bun install --cwd scripts/brand && bun scripts/brand/brand.ts`, then
  `python3 scripts/generate_icons.py --force`).
- Point `readme-shots/` at a real data directory: screenshots must not show
  user sessions or paths.
- Give a `bench/` run the installed app's `credentials.yaml`; it needs its own.

## Gotchas

- `verify_changed.py` maps paths to `verify-*` targets in `RULES`: add a row
  when a test starts reading another tree or a crate gains a path dependency.
- `bench/terminal-vt/` builds libghostty-vt (Zig 0.17); CI must never compile it.
