# documents/docs/

Only the public feature catalogue: `index.md` (entry point), `features.md`
(headline, latest release, one link per area) and `features/` (the entries,
one file per area).

## Commands

```bash
make verify-docs
```

## Rules

- Record a shipped, user-visible capability in the area file under
  `features/` that `features.md` names for it. Search `features/` first and
  update the entry that already describes it.
- Tag the entry `[vX.Y.Z]` with the release it will ship in: the next
  version, not the one `scripts/release_version.sh` prints.
- An area file has `title` and `description` frontmatter only. `features.md`
  alone carries `updated:` and the **Latest release** line; the release script
  and `make verify-version` read them there.
- Add an area file only when no area fits, and link it from its pillar in
  `features.md`.
- Keep entries factual and short: no implementation guides, API references,
  configuration manuals, roadmaps or troubleshooting pages.
