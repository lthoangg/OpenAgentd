# Agent settings

The default agent's instructions are its profile,
`<CONFIG_DIR>/agents/openagentd.md` (see `agent-profiles.md`). The `team`
tool starts a copy of the agent (same profile, tools and skills) on the
starting session's model, or another profile with `agent`. An
`agents/code.md` left from earlier releases is ignored. Don't create or
edit it.

What the user can change here is the default model and its thinking level,
under `agent:` in `<CONFIG_DIR>/settings.yaml` (Settings → Models & keys →
Models in the app):

```yaml
agent:
  model: openai:gpt-5            # the default model for new sessions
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

Every built-in tool is on for the default agent (Settings → Tools lists
them); a profile can limit them. MCP tools are reached through `mcp` (see
`mcp.md`), and plugin tools such as image and video generation come from
plugins (see `plugins.md`). Which other workspaces `team` reaches is decided
by workspace groups.

Instructions for every agent go in an `AGENTS.md` (global or per project)
or a skill; instructions for one agent go in its profile.

## When changes take effect

| Change | Takes effect |
|--------|-------------|
| `agent:` edited | Next turn. An unreadable `settings.yaml` keeps the previous config and logs `agent_config_refresh_failed`. |
| Copies already running | Keep the model they started with. |

## Failure modes

- **Model without `:`**: invalid; suggest `provider:model`.
- **Provider not configured**: the next turn reports "not configured". Offer to
  revert, or point the user to Settings → Models & keys.
