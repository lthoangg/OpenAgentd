# Agents

Every file in `<AGENTS_DIR>` is an agent profile: one prompt, tool list and
model. `team(profile='<name>', …)` starts an agent from any of them.

| Profile | File |
|-------|------|
| `code`, the agent the user chats with and the default for `team` | `<AGENTS_DIR>/code.md` — must keep `name: code` |
| Others — built-ins: `explorer`, `researcher` | `<AGENTS_DIR>/<name>.md` |

## Frontmatter fields

| Field | Values |
|-------|--------|
| `name` | Agent name. `code.md` must say `name: code`. |
| `description` | One line shown in `team`'s list of profiles. |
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

- **`code.md`** always has `glob`, `grep`, `patch`, `read`, `shell`,
  `web_fetch`, `web_search`, plus the auto-injected `skill`, `todo`,
  `schedule`, `ask_user`, `team`, `plan`,
  `browser` (formerly `preview`) and `mcp` (when MCP
  servers are configured). Never list these. Handing work to sessions in
  other workspaces through `team` is turned off globally with
  `workspace_messages: {enabled: false}` in `settings.yaml` (Settings →
  Workspaces → Messages), not through `tools:`. `tools:` adds extras — today `generate_image` and
  `generate_video`.
- **Other agent profiles:** `tools:` is the allowlist, limited to `read`, `glob`, `grep`,
  `patch`, `shell`, `web_search`, `web_fetch` and `todo` (a task list for
  long multi-step jobs, kept in its own session). Every profile also
  gets `skill`, `script` and `team` without listing them.
- MCP tools are not listed here — see `mcp.md`.
- Unknown tool names are removed from the file automatically on the next load —
  don't guess names.

## Example

```diff
 ---
 name: code
-model: openai:gpt-5
+model: anthropic:claude-sonnet-4-6
+thinking_level: high
+tools:
+- generate_image
 ---
```

## When changes take effect

| Change | Takes effect |
|--------|-------------|
| `code.md` edited | Next turn. An invalid edit keeps the previous config and logs `agent_config_refresh_failed`. |
| Another profile added or edited | Next `team` call — no restart. |
| `code.md` deleted | Recreated with defaults on the next startup. |

## Failure modes

- **Model without `:`** → invalid; suggest `provider:model`.
- **Provider not configured** → the next turn reports "not configured"; offer to
  revert, or point the user to Settings → Models.
