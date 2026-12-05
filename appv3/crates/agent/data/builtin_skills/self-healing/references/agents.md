# Agents

There is one agent: `<AGENTS_DIR>/code.md` — it must keep `name: code`. It is
the agent the user chats with, and the `team` tool starts a copy of whichever
agent calls it (same prompt, tools, skills, model and thinking level), so
editing `code.md` changes the copies too. There are no other agent profiles:
`team` takes no `profile` and no `model`, and other `.md` files left in
`<AGENTS_DIR>` from earlier releases are ignored — don't create or edit them.

## Frontmatter fields

| Field | Values |
|-------|--------|
| `name` | Agent name. `code.md` must say `name: code`. |
| `description` | One line describing the agent. |
| `model` | `provider:model` — must contain `:`. Provider ids: `anthropic`, `openai`, `googlegenai`, `openrouter`, `vertexai`, `bedrock`, `copilot`, `codex`, `local`, `deepseek`, `xai`, `zai`, … plus provider plugins. The provider must already be configured. |
| `thinking_level` | `none`, `low`, `medium`, `high`; some models also accept `xhigh` / `max`. |
| `tools` | Extra tool names (see below). |

Any other key is ignored. `role`, `mcp` and `responses_api` were fields once
and do nothing now: don't add them.

The Markdown body after the frontmatter is the system prompt. An empty body in
`code.md` means the built-in coding prompt — don't paste a prompt in unless asked.

**Model caveat:** `model` in `code.md` is the *default*. A model picked in the
composer for the current session takes precedence, so for the current chat also
tell the user to switch it in the model picker.

## Tools

- `code.md` always has `glob`, `grep`, `patch`, `read`, `shell`,
  `web_fetch`, `web_search`, plus the auto-injected `skill`, `todo`,
  `schedule`, `ask_user`, `team`, `plan`,
  `browser` (formerly `preview`) and `mcp` (when MCP
  servers are configured). Never list these. Which other workspaces `team`
  reaches is decided by workspace groups, not through `tools:`. A copy started by `team` has the same tools.
- MCP tools are not listed here — see `mcp.md`.
- Plugin tools (image and video generation among them) are not listed either:
  agents reach them through `mcp` — see `plugins.md`.
- Unknown tool names are removed from the file automatically on the next load —
  don't guess names.

## Example

```diff
 ---
 name: code
-model: openai:gpt-5
+model: anthropic:claude-sonnet-4-6
+thinking_level: high
 ---
```

## When changes take effect

| Change | Takes effect |
|--------|-------------|
| `code.md` edited | Next turn. An invalid edit keeps the previous config and logs `agent_config_refresh_failed`. |
| Copies already running | Keep the config they started with; a new `team` copy uses the edited `code.md`. |
| `code.md` deleted | Recreated with defaults on the next startup. |

## Failure modes

- **Model without `:`** → invalid; suggest `provider:model`.
- **Provider not configured** → the next turn reports "not configured"; offer to
  revert, or point the user to Settings → Models.
