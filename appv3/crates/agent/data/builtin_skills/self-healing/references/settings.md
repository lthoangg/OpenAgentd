# Settings, shortcuts and snippets

## App settings

`<CONFIG_DIR>/settings.yaml`. Read it first; a missing key means the default.
Add or change only the keys asked for and keep everything else, `schema_version`
included. Changes apply without a restart, from the next time each is used.

```yaml
title_generation:
  enabled: true                   # name sessions automatically
  model: <provider>:<model>      # leave out to use the session's own model
  update_after_compaction: false  # rename from the summary when a session is summarised
summarization:
  prompt_token_threshold: 150000  # summarise at this many tokens; leave out for automatic
  idle_compaction: true           # summarise an idle session before its cache expires
  idle_compaction_percent: 70     # only when this full (1-100)
goals:
  max_turns: 50                   # 1-1000
  allow_questions: false          # may ask the human during a goal
  keep_going_default: true        # "Approve and keep going" is the main button on a plan
questions:
  on_no_reply: stop               # or `recommend`: go on with the recommended option
web_search:
  order: [free, exa]              # tried in order; also firecrawl, treg or a provider id
  models: {<provider>: <model>}   # the model a provider id searches with
telemetry:
  retention_days: 90              # local usage records; 0 keeps them forever
computer_name: Studio Mac         # shown in the apps' device lists
commit_co_author: false           # no co-author line in commits (new sessions)
plugin_auto_update: false         # no automatic plugin updates
usage_count: false                # no daily anonymous usage count
```

- **Never change `permissions` or `tools`**, even when asked: they limit what
  you may do. Point the human to Settings → Permissions.
- Leave `providers`, `agent` and the language server keys alone. Keys and
  models are in Settings → Model providers, code checks in Settings → Tools,
  and the default model in agent-profiles.md.
- Theme, text size and session view are kept on each device: Settings →
  Appearance and Settings → Session view.
- Turning on a search source that needs a key (`exa`, `firecrawl`, `treg`): the human adds
  the key in Settings → Web search.

## Keyboard shortcuts

`<CONFIG_DIR>/keybindings.json` holds only what the human changed:

```json
{
  "schema_version": 1,
  "bindings": [
    {"command": "app.newSession", "key": "Mod+Shift+N"},
    {"command": "app.openGit", "key": null}
  ]
}
```

- `Mod` is ⌘ on macOS and Ctrl elsewhere. A key has `Mod` or `Ctrl` (not
  both), then optional `Alt` and `Shift`, then one character or a named key
  (`ArrowUp`, `Enter`, `Escape`, `Tab`, `Space`, `PageDown`, `F5`, …).
- `null` removes the shortcut. Deleting the entry restores the default.
- Not allowed, with `Mod` or `Ctrl`: C, X, V, A, Z, Shift+Z, Y, Q.
- One bad entry makes the whole file unreadable, so check each key against
  these rules, and check that no other command has it.
- Plugin commands are `plugin.<plugin>.<command>`.

App commands and their defaults (all with `Mod`):

| Command | Key | Command | Key |
|---|---|---|---|
| `app.newSession` | N | `app.openWorkspace` | O |
| `app.sessionSettings` | . | `app.runThinking` | Shift+. |
| `app.workspaceFiles` | D | `app.maximizeDock` | Shift+D |
| `app.findInSession` | F | `app.searchSessions` | Shift+F |
| `app.quickOpen` | P | `app.commandPalette` | K |
| `app.switchWorkspace` | L | `app.workspaceSessions` | Shift+L |
| `app.newTab` | T | `app.reopenTab` | Shift+T |
| `app.closeTab` | W | `app.sidebar` | B |
| `app.nextNeedsYou` | J | `app.dashboardToggle` | E |
| `app.focusChat` | I | `app.settings` | , |
| `app.save` | S | `app.shortcutsHelp` | / |
| `app.historyBack` | [ | `app.historyForward` | ] |
| `app.openGit` | Shift+G | `app.dockTab1` … `app.dockTab9` | 1 … 9 |
| `app.dictate` | ; | | |

## Snippets

Text the human inserts in the message box by typing `#name`. One Markdown file
each, the body is the text:

```markdown
---
description: Ask for a careful review
---
Review this for bugs first, then style.
```

- Every workspace: `<CONFIG_DIR>/snippets/<name>.md`. One project:
  `<workspace>/.agents/snippets/<name>.md`, which wins over the same name.
- One folder deep at most: `git/commit.md` is `#git/commit`.
- For a prompt that runs as `/name`, write a skill instead (skills.md).

## Checking the setup and freeing disk space

- `agentd doctor --json` checks the configuration and reports problems. Run it
  after editing `settings.yaml` or `keybindings.json` (a file with a mistake is
  not used, and doctor names the mistake), and when something in the setup
  does not work. It does not notice a misspelled key.
- `agentd cleanup` lists sessions older than 14 days (`--older-than-days <n>`)
  and their files, and deletes nothing. Show the human the result. Add
  `--apply` only after they agree: it deletes those sessions for good.
