# Agents in Settings

Every agent is a profile file (`agents/*.md`: a YAML header with its
model, then its instructions). Settings → Agents lists them and opens each
as its text, like Memory; there are no fields.

## Sub-features

- The list: each profile's name (Default on `openagentd`), where it comes
  from (Global, This workspace, Plugin <name>), its model and thinking
  level, and "N notes" when its header has fields this app ignores
  (`tools`, `connectors`, …). A profile a nearer file hides says so.
- Not loaded: files that are not profiles (no model, no description, bad
  YAML), with the reason; they open too, so they can be fixed.
- The editor: the file's text, header highlighted as YAML and the body as
  Markdown. Notes above it repeat the ignored fields, and that
  `user-invocable: false` stops it from starting other agents. Save is the save bar
  (a phone: Save in the editor's bar). A file changed meanwhile asks to
  reload. A plugin's file is read-only.
- New agent: a name (and, in a workspace with a folder, Global or This
  workspace); the file starts from a template with the default agent's
  model. More: Copy path, Delete agent….

## How to get to it (user POV)

- Settings → Agent → Agents. Search "default model" or "new agent" lands
  there.

## Gotchas

- The journey writes its own files under the sandbox's `config/agents`
  with `run` in their names, and removes them at the end.
