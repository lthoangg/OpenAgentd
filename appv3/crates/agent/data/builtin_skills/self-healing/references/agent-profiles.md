# Agents and models

An agent is a profile: a Markdown file with a YAML header and its
instructions as the body. Every new session runs the default agent,
`openagentd`; an agent starts another one with `team(agent="<name>")`.
There is no settings screen for profiles: edit the files.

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
model: openai:gpt-5             # required: <provider>:<model>
thinking_level: high            # optional: none, low, medium, high (some models: xhigh, max)
tools: [read, shell, patch]     # optional; omit for every tool
disallowed-tools: [team]        # optional
skills: [media-generation]      # optional; loaded in full at session start
connectors: [figma]             # optional; omit for every connector
disable-model-invocation: false # true: other agents cannot start it
---
Instructions for this agent, in the second person.
```

- `name`: lowercase letters, digits and `-`; without it the file name is
  the name. Save the file as `<name>.md`.
- `description` is required: say what the agent does and when another
  agent should hand it work. Other agents choose by it.
- `model` is required. A profile without one is skipped. The provider must
  already be connected (Settings → Model providers).
- Tool names are this app's (`read`, `patch`, `shell`, `web_fetch`, …);
  Settings → Tools lists them.
- Connectors are names of servers the `mcp` tool already has; never put a
  server definition in a profile.
- The body is added after the built-in rules. Write only what this agent
  needs: its job, its constraints, how to report.

## Recipes

- **"Switch your model to X":** set `model:` (and `thinking_level:`) in
  `<CONFIG_DIR>/agents/openagentd.md`, or in the project's own
  `openagentd.md` when it has one. The current chat keeps its model: tell
  the user to switch it in the composer's model picker.
- **"Make me a <kind> agent":** ask only for what you cannot infer
  (the model, if the user has no preference, is the default agent's),
  write the file with `patch`, and say where it is and that any agent can
  hand it work.
- **A file from another agent app:** copy it in, then make sure it has
  `model: <provider>:<model>`. Unknown fields and tools are ignored.
- **Check:** `agentd doctor` lists every global and plugin profile with its
  model, its warnings, and the files it skipped and why.

## When changes take effect

A session reads its profile once, when it starts, and keeps it to the end:
an edit applies to sessions started after it. No restart is needed.
Deleting `openagentd.md` leaves the app without a default model; to run on
the built-in rules alone, empty its body instead.
