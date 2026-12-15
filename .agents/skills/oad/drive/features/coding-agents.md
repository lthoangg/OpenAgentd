# Coding-agent plugins

Three plugins hand coding tasks to another CLI: `claude-code` (`claude`),
`codex` (`codex`) and `antigravity` (`agy`). They live in the plugins
repository, by default `../plugins/plugins/` beside the main checkout (from a
worktree too); `PLUGINS_REPO_DIR` names another folder that holds the three
plugin folders. Each is a skill plus a
Node.js script. The agent runs the script as a background `shell` command
(`background=true wait=true`), so the feature is mostly
[background commands](background-commands.md) with a known output shape.

## Sub-features

- Settings → Plugins: Reload finds each plugin; its card lists its skill and
  no permissions.
- The skills reach the model's skill list ("Hand a coding task to the … CLI").
- `--cwd ../api`: the CLI runs in that folder (Codex also gets `-C <abs>`);
  without it, in the lead's workspace.
- The end report wakes the agent with `── answer ──`, the answer, the footer
  `── <cli> · … · resume: <id>` and `changed: <files>` (git status diff).
- `--resume <id>` maps to each CLI's resume (`codex exec … resume <id> -`).
- `--mode read-only` (Claude Code: `--permission-mode plan`); full auto by
  default.
- Stop on the command ends the CLI and the processes it started (same
  process group).

## How to get to it (user POV)

- `agentd plugin add <repo>/codex` (or copy the folder into the plugins
  folder), then Settings → Plugins → Reload.
- In chat: "have codex add pagination in ../api while you …". The agent loads
  the skill and starts the script in the background; the line under the
  transcript shows it, with Stop.

## Driving it with Playwright

- The journey copies the three plugin folders into
  `<sandbox>/config/plugins/` and writes fake `codex`, `claude` and `agy`
  shell scripts into `<sandbox>/bin`, which `drive.sh` puts first on the
  server's PATH. They print `run`-stamped JSON events and record their
  arguments, cwd and stdin next to themselves.
- The stub starts each run with `drive:shell {"command": "node <installed
  skill>/scripts/<cli>.mjs …", "background": true, "wait": true,
  "description": …}` and answers the end report by quoting it.
- Cross-checks: the fake's recorded arguments and cwd, the file it wrote in
  `../api-<run>`, the history row's `extra.command_exit`, and for Stop that
  both the fake `agy` and its `sleep` child are gone.

## Gotchas

- The fakes must finish well under the drive server's 15 s check-in, or a
  check-in turn shows up; the Codex fake sleeps 2 s.
- The real `agy` is often on the user's PATH: the fakes only win because
  `<sandbox>/bin` comes first. A login shell's `path_helper` puts system
  folders first but keeps that order among the rest.
- The stub cannot load a skill, so the journey writes the script path the
  skill would give (`{SKILL_DIR}` of the installed copy) itself.
