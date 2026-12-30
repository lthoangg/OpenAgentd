---
name: oad/commit
description: OpenAgentd commit workflow — check the staged diff, sync the docs the change touches, and write a conventional commit (Motivation / Technical Changes / Impact). Use whenever you commit a verified change or the user asks to commit.
---

Commit only what belongs to the change, with the documentation it needs.

## 1. Stage deliberately

```bash
git status --short
git diff --cached --stat
```

- If nothing is staged, stage the files of the change you made (`git add <paths>`).
  Never sweep in unrelated work the user left in the tree; ask when ownership is unclear.
- New files, deletions, and renames count: check `??` and `D` entries.

## 2. Check the staged diff

Read `git diff --cached`. Stop and report (file and line) instead of committing when it contains:

- debug leftovers: stray `console.log`, `dbg!`, `println!`, `print()`, enabled debug flags;
- temporary or rigged code: "temp", "wip", hardcoded test data, mocked responses in source;
- commented-out code blocks, or new TODO / FIXME / HACK markers.

## 3. Sync documentation

Pick the smallest durable record for what changed:

| Change | Record |
|---|---|
| Shipped user-visible capability or behavior change | The commit's Impact section, in a user's words: release notes are written from it (`oad/release`). Public feature pages live on openagentd.dev, in its own repository. |
| UI change to what a reply can render, open, or run | `app_guide` in `appv3/crates/agent/data/builtin_prompts.json`, so the agent writes for it. Nowhere else: no other prompt or tool description repeats it. |
| Product story or first-run/setup change | `README.md` |
| Non-obvious invariant, security, or architecture rationale | A comment beside the code (why, not what) |
| Future work, bugs, debt you found | A file in the local backlog (`oad/upkeep`), never a repository doc. A GitHub issue only when the maintainer asks |
| Implementation, API, config, CLI, UI detail | Nothing: source, tests, CLI help, and the UI are authoritative |
| Repository policy or tooling | The nearest `AGENTS.md` or the matching `.agents/skills/oad/*` skill |

Do not create guides, API references, or troubleshooting pages under `documents/`.
After any Markdown change run `make verify-docs`: it checks frontmatter, local links,
`AGENTS.md` references, and that every backticked `make <target>` exists.
If nothing user-visible changed, say so in one line of the commit body.

## 4. Size the commit

- One logical change per commit: aim for ~100 changed lines, ~300 for one cohesive change; split ~1000+.
- Keep refactors and behavior changes in separate commits.
- Do not force a split when the pieces depend on each other.

## 5. Write the message

```
<type>(<optional scope>): <imperative subject, ≤72 chars>

Motivation:
<why this change, what was wrong or missing>

Technical Changes:
- <one bullet per meaningful change, naming files or modules>

Impact:
<user-visible effect, risk, follow-ups; or "No user-visible change.">
```

Types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `chore`, `style`, `ci`.
Scopes in use: `web`, `desktop`, `mobile`, `appv3` (or a crate such as `api`, `agent`), `scripts`.

## 6. Commit

```bash
git commit -F - <<'EOF'
<message>
EOF
git log --oneline -1
```

Pre-commit hooks run file hygiene, `oxlint`, and `tsc` for `web/`. If a hook fails,
fix the cause and commit again; never bypass it with `--no-verify`.
Report the hash and a one-line summary.

## 7. Push

The maintainer and the agent working for them push to `main` directly, with no
branch or PR: the maintainer is a repository admin, so branch protection lets
the push through. Check with
`gh api repos/lthoangg/openagentd --jq .permissions.admin`; when it is not
`true`, open a PR instead (`CONTRIBUTING.md`).

```bash
git pull --rebase
make verify-changed                  # before the push: it compares with upstream
git push origin main
gh run list --branch main --commit "$(git rev-parse HEAD)"
```

- Watch the CI runs the push started and fix a failure on `main` at once. A newer
  push cancels a run in progress, so push finished work together.
- `Fixes #<n>` in a commit body closes that issue on push. Use it only when every
  acceptance criterion is met; otherwise write `Refs #<n>`.
- A release, a tag or another `gh` write still needs asking (root `AGENTS.md`, Never).

## Several lanes at once

While the commit hooks run, pre-commit takes every change that is not in the
commit out of the working tree and puts it back afterwards. A build or test
running in the same checkout then reads files without those changes, and its
result, pass or fail, is about a tree nobody has.

- Give a lane its own worktree when it edits files and will commit, or runs
  builds or tests, while another lane edits the same checkout. Lanes that only
  read, or that edit separate files and leave verifying and committing to one
  lead, can share a checkout.
- In a shared checkout, do not commit while a build, test or verify command
  runs there, background commands included, and do not start one during a
  commit.
- When the two overlapped anyway, or a file the command reads changed while it
  ran, discard the result and run the command again on the settled tree.
- After bringing a lane's commits onto the main checkout, verify there again:
  its own run did not include the other lanes.

The hooks stay enabled in every checkout.
