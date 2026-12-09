# Agent settings

There is one agent, and its prompt and tools are built into OpenAgentd: there
is no agent file to edit. The `team` tool starts a copy of the agent (same
prompt, tools, skills, model and thinking level). `team` takes no `profile`
and no `model`. An `agents/` folder or `code.md` left from earlier releases
is ignored. Don't create or edit them.

What the user can change is the **default model** and **thinking level**,
under `agent:` in `<CONFIG_DIR>/settings.yaml` (Settings → Models & keys →
Default model in the app):

```yaml
agent:
  model: anthropic:claude-sonnet-4-6
  thinking_level: high
```

| Field | Values |
|-------|--------|
| `model` | `provider:model`, which must contain `:`. Provider ids: `anthropic`, `openai`, `googlegenai`, `openrouter`, `vertexai`, `bedrock`, `copilot`, `codex`, `local`, `deepseek`, `xai`, `zai`, … plus provider plugins. The provider must already be configured. |
| `thinking_level` | `none`, `low`, `medium`, `high`; some models also accept `xhigh` / `max`. Omit it for the model's default. |

Edit only the `agent:` block and keep the rest of `settings.yaml` as it is.

**Model caveat:** `agent.model` is the *default*. A model picked in the
composer for the current session takes precedence, so for the current chat
also tell the user to switch it in the model picker.

## Tools

Every built-in tool is always on (Settings → Tools lists them): nothing to
add or remove. MCP tools are reached through `mcp` (see `mcp.md`), and plugin
tools such as image and video generation come from plugins (see `plugins.md`).
Which other workspaces `team` reaches is decided by workspace groups.

Instructions for the agent go in an `AGENTS.md` (global or per project) or a
skill, not in a prompt file.

## When changes take effect

| Change | Takes effect |
|--------|-------------|
| `agent:` edited | Next turn. An unreadable `settings.yaml` keeps the previous config and logs `agent_config_refresh_failed`. |
| Copies already running | Keep the config they started with; a new `team` copy uses the new default. |

## Failure modes

- **Model without `:`**: invalid; suggest `provider:model`.
- **Provider not configured**: the next turn reports "not configured". Offer to
  revert, or point the user to Settings → Models & keys.
