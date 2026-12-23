# Sessions

Change a session only when the user asks. Run these with `shell`; without an
ID they act on this session.

| Request | Command |
|---|---|
| Rename | `agentd sessions rename '<title>'` (another one: `--session <id>`) |
| Pin or unpin in the sidebar | `agentd sessions pin [<id>]`, `agentd sessions unpin [<id>]` |
| List | `agentd sessions list [--workspace <dir>] [--limit <1-100>] [--json]` |
| Find by title or what was said | `agentd sessions search '<text>' [--all] [--limit <1-100>] [--json]` |
| Read one | `agentd sessions show <id>` |
| Save one to a file | `agentd sessions export <id> [--format md\|json] [--output <file>]` |

- Use the user's title exactly, single-quoted (`'\''` for a quote inside it).
  If they gave none, choose a short one from the conversation.
- A renamed session keeps its title: automatic titles no longer replace it.
- The app shows the change by itself; no restart.
- Read past sessions of another workspace only when the user asks about them:
  pass `--workspace .` to list this one's. `search` looks only in the folder
  it runs in, so run it at the workspace root; `--all` searches every workspace.
- `search` finds the text as written, not its meaning: try a distinctive word
  (a file name, an error) before a phrase.
- A session another agent started cannot be renamed or pinned: that agent
  knows it by its title.
- Deleting a session is the user's to do, from its menu in the sidebar.
- "unrecognized subcommand" or "another version": the user has an older
  `agentd` installed beside the app. Ask them to update it (`agentd upgrade`),
  or rename from the session's menu in the sidebar.
