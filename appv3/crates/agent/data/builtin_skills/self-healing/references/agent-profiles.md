# Agent profiles

An agent profile is a Markdown file that defines an agent: a YAML header
and its instructions as the body. Every session runs one profile; the
default is `openagentd`. The user starts a session as a profile from the
Agent chip on a new session; an agent starts one with
`team(agent="<name>")`. Settings → Agents lists and edits them.

## Where

| Place | Folder | Wins over |
|-------|--------|-----------|
| Project | `<workspace>/.agents/agents/<name>.md` | global and plugin |
| Global | `<CONFIG_DIR>/agents/<name>.md` | plugin |
| Plugin | `<plugin>/agents/<name>.md` (read-only) | — |

Put a profile in the project when it is about that project, else global.
`<CONFIG_DIR>/agents/code.md` is an old file, not a profile: leave it.

## Format

```markdown
---
name: media
description: Edits video and makes thumbnails for this project. Use it for any media task.
model: openai:gpt-5             # optional; omit for the user's default model
thinking_level: high            # optional: none, low, medium, high
tools: [read, shell, patch]     # optional; omit for every tool
disallowed-tools: [team]        # optional
skills: [media-generation]      # optional; loaded in full at session start
connectors: [figma]             # optional; omit for every connector
user-invocable: true            # shows in the user's Agent picker (default true)
disable-model-invocation: false # true: other agents cannot start it (default false)
---
Instructions for this agent, in the second person.
```

- `name`: lowercase letters, digits and `-`; without it the file name is
  the name. Save the file as `<name>.md`.
- `description` is required: say what the agent does and when another
  agent should hand it work. Other agents choose by it.
- Tool names are this app's (`read`, `patch`, `shell`, `web_fetch`, …);
  Settings → Tools lists them all.
- Connectors are names of servers the `mcp` tool already has; never put a
  server definition in a profile.
- The body is added after the built-in rules. Write only what this agent
  needs: its job, its constraints, how to report.

## Recipes

- **"Make me a <kind> agent":** ask only for what you cannot infer, write
  the file with `patch`, and say where it is and how to start it (the Agent
  chip, or ask any agent to hand it work).
- **A file from another agent app:** copy it in as is. Unknown fields and
  tools are ignored with a warning in Settings → Agents; check there.
- **Change the default agent:** edit `<CONFIG_DIR>/agents/openagentd.md`
  (or a project's own `openagentd.md`). Deleting it leaves the built-in
  rules and `AGENTS.md`.

## When changes take effect

A session reads its profile once, when it starts: an edit applies to
sessions started after it. No restart is needed.
