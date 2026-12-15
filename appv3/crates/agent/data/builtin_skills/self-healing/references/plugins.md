# Plugins

A plugin is a **folder** that adds skills, agent profiles, MCP servers and tools. Older
**single-file** plugins (one `.ts`/`.js` file) still work for providers and
tool hooks. Both live in `<CONFIG_DIR>/plugins/` (unless
`OPENAGENTD_PLUGINS_DIRS` overrides it; Settings → Plugins shows the active
directories).

## Plugin folders

```text
<CONFIG_DIR>/plugins/changelog-tools/
  plugin.json                  # manifest: $schema and name are required
  skills/release-notes/SKILL.md
  agents/changelog-writer.md   # agent profiles (see agent-profiles.md)
  mcp.json                     # MCP servers: stdio, streamable-http or sse
  dev.openagentd/plugin.ts     # optional code: plugin.ts, plugin.js, or plugin.luau
```

- The format is the open Agent Plugins layout, so a folder written for it works
  here, and the `skills/` and `mcp.json` parts of a folder written here work in
  other clients.
- Names: skills are `<plugin>/<skill>`, MCP servers `<plugin>/<server>`. A
  skill's frontmatter `name` is its folder name, as the Agent Skills format
  requires. A bare `<skill>` also loads it when no other skill has that name
  and no other plugin has that folder, so a plugin's skills can name each other.
  `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` in an MCP server's `args`, `env` and
  `cwd` become the plugin folder and its data folder (kept across updates).
  Any other `${…}` text in a plugin's MCP `env` or `headers` is passed as
  written; the server never receives the environment or stored keys.
- Folders reload on their own when a file changes; there is no restart. New
  skills reach **new sessions**; MCP servers and tools are usable at once.
- Plugin tools are not in the tool list. Agents reach them through the `mcp`
  tool with the plugin's name as the server: `action: "search"` finds them and
  returns their schemas, `action: "call"` runs one; search results mark the
  tools declared `readOnly`. An MCP server in the user's `mcp.json` with the
  plugin's name hides its tools; pick plugin names that do not clash.
- Plugin MCP servers are managed by their plugin: the `mcp` tool cannot change
  or remove them, and they go on and off with the plugin. One that asks for
  sign-in shows **Sign in** in Settings → Connectors, like the user's own servers.

### Manifest and permissions

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
  "name": "changelog-tools",
  "version": "1.2.0",
  "description": "Draft release notes from merged PRs",
  "extensions": {
    "dev.openagentd": {
      "api": 1,
      "permissions": { "net": ["api.github.com"], "env": ["GITHUB_TOKEN"] }
    }
  }
}
```

`api` is the plugin API the plugin is written for (`1` or `2`). A plugin
asking for a newer API than this OpenAgentd has is refused with a message.
API 2 adds Luau (`dev.openagentd/plugin.luau`, `local oad = require("@openagentd")`),
lifecycle hooks (`turn.context`, `turn.stopping`, `dispose`, typed `tool.before`
decisions `{ action: "allow" | "deny" | "ask" | "modify" }`), and UI v2 (`statusItems`,
`panels[].placement: "dock" | "page"`, custom HTML `settings: { entry }`,
`ui.emit` / `ui.setStatus`, and `{ text, ui: { entry, data } }` chat cards).

The code in `dev.openagentd/` is sandboxed: without permissions it reads its
own folder, reads and writes its data folder, and nothing else. Grant only what
it needs: `net` (hosts, or `true`), `listen`, `fs` (absolute folders),
`subprocess` (program names), `env` (variable names), `workspace` (`"read"`
or `"write"`: a tool's `ctx.files.read/write/exists(path)` in the workspace of
the session calling it), `credentials` (provider ids such as `openai`,
`googlegenai`, `codex`: `credentials.get(id)` returns the user's saved
`{ apiKey }` or ChatGPT sign-in `{ accessToken, accountId }`). A call outside
them throws an error naming the permission to add. MCP servers are **not**
sandboxed: they run with the user's permissions, like any program.

For binary data, `fetch(url, { binary: true })` makes `await res.base64()`
exact, `multipart: [{ name, value } | { name, filename, contentType, base64 }]`
sends a form with files, and `ctx.files.read/write(path, …, { encoding: "base64" })`
moves bytes without decoding them in the plugin.

A tool's `ctx.signal` aborts when the user stops the session. Pass it to
`fetch`, `sleep` and `subprocess.run` (`{ signal: ctx.signal }`) to end a request,
a wait or a program (with its children) at once; each then throws an `AbortError`.

### Code: tools, hooks, a provider

```ts
import { defineTool, env, fetch, type Plugin } from "openagentd"

export default {
  tools: [
    defineTool({
      name: "draft_release_notes",           // mcp call: server changelog-tools, tool draft_release_notes
      description: "Draft release notes from PRs merged since a tag",
      readOnly: true,                        // it only reads
      input: {
        type: "object",
        properties: { since: { type: "string", description: "Tag to start from, e.g. v1.2.0" } },
        required: ["since"],
      },
      async run({ since }) {
        const r = await fetch("https://api.github.com/…", { headers: { authorization: `Bearer ${env.get("GITHUB_TOKEN")}` } })
        return `notes since ${since}: ${r.status}`
      },
    }),
  ],
  // hooks: { "tool.before"(input, out) {}, "tool.after"(input, out) {} },
  // provider: { id, label, description, kind, build(ctx) { … } },
} satisfies Plugin
```

Give every input property a `description`. Before writing code, read
`openagentd.d.ts` in this references directory: it types the whole API and the
permission rules.

The code runs in QuickJS (ES2023), not Node.js: no npm packages and no `Intl`.
`toLocaleString` ignores its locale and options, so format numbers and dates by
hand.

### Adding to the app: commands, a panel, settings

Declare them in `plugin.json`, next to `permissions`:

```json
"contributes": {
  "commands": [{ "id": "draft", "title": "Draft release notes", "keywords": ["changelog"], "run": "draftNotes" }],
  "panels": [{ "id": "notes", "title": "Release notes", "icon": "scroll-text", "entry": "panels/notes.html",
               "csp": { "connectDomains": ["https://api.github.com"] } }],
  "settings": { "type": "object", "properties": {
    "repo": { "type": "string", "title": "Repository", "default": "acme/app" },
    "token": { "type": "string", "title": "GitHub token", "format": "secret" } } }
}
```

- A **command** shows in the command palette; `run` names a function of the
  code's `commands` export: `commands: { draftNotes(ctx) { … } }`. `ctx` has
  `settings`, `workspace`, `toast(text)`, `openPanel(id)` and
  `composeMessage(text)` (it fills the composer; the user sends it).
- A **panel** is a tab in the canvas showing `dev.openagentd/<entry>`
  in a sandboxed frame. It speaks the MCP Apps protocol (`ui/initialize`, then
  `tools/call`) and reaches only this plugin's tools. `csp` lists the https
  origins it may fetch from (`connectDomains`) or load files from
  (`resourceDomains`).
- **Settings** are a form under Settings → Plugins: string (with `enum` or
  `"format": "secret"`), number, integer or boolean properties. The code reads
  them with `settings()` from `"openagentd"`. Secrets are never shown back.

A complete example is the `release-notes` plugin in the OpenAgentd repository
(`appv3/crates/plugins/tests/fixtures/release-notes`). Only plugin folders can
add these; `agentd plugin migrate <file>` turns a single-file plugin into one.

### Installing, checking, removing

Use the `agentd plugin` command from `shell`:

1. `agentd plugin check <folder>` validates a folder without installing it and
   prints what it adds, and its fingerprint (`sha256 (marketplace)`).
2. `agentd plugin add <git-url or folder>` (git URLs: `https://`, `ssh://`,
   `user@host:path`, `file://`; `--path <subfolder>` when the plugin is not at
   the root), or `agentd plugin add <name>` for a marketplace plugin. From
   `shell` it only prints the summary and exits with status 2.
   **Show that summary to the user**: skills, the exact command or URL of each
   MCP server, the permissions, the tools. When it lists MCP servers,
   permissions or tools, ask before installing, even when they asked for the
   install: MCP servers run unsandboxed. A plugin with only skills can go
   ahead when they asked for it. Then run it again with `--yes`.
   A command from the marketplace (Settings → Plugins → Add puts it in the
   chat) is pinned: `--rev <commit>` installs exactly that commit, and
   `--sha256 <hex>` refuses files with another fingerprint. Keep both exactly
   as given, on the `--yes` run too. When it refuses with "do not match", the
   files are not what the marketplace listed: tell the user, and never retry
   without the pins or with the value it got.
3. `agentd plugin list` shows each plugin and its state;
   `agentd plugin remove <name>` deletes the folder and keeps its data.
4. `agentd plugin disable <name>` turns a plugin off and keeps it installed;
   `agentd plugin enable <name>` turns it back on. Both record the choice in
   `<CONFIG_DIR>/plugins.json`, the file the Settings switch uses.

In the desktop app `agentd` lives inside the app, and `shell` adds its folder
to the end of `PATH`. The user's own terminal does not have it: for them, give
the full path that `command -v agentd` prints. From `shell` the CLI cannot ask
the app's server: it listens on another port, or refuses the CLI because the
shell gets no access key. So the commands report that no server answered or
that the access key was not accepted, and `list` shows what is on disk, not
what the server loaded. That is expected: the server sees the change itself
and reloads within a second. To check the result, call the plugin's tools in
a later step, not in the same batch as the command that made the change.

To write a plugin, create the folder with `patch`, run `agentd plugin check`
on it, and fix what it reports. Settings → Plugins turns a plugin on or off,
reloads the folders, and shows each plugin's contents and errors.

## Single-file plugins

Trusted `*.ts`/`*.js` files in the plugin folder, **not sandboxed** (`fs` and
`subprocess` reach the whole machine), loaded once per process: **restart
OpenAgentd** after adding or changing one. Skipped: `.*`, `*.d.ts`, `*.py` (v2
plugins, listed as unported) and `_*` files, which are helper modules other
plugins can import (`import { x } from "./_util.ts"`). Runtime: QuickJS
(ES2023), no Node.js or npm; TypeScript is stripped, not type-checked.

**Tool hooks** — `export async function plugin()` returning hooks that wrap
every tool call:

```ts
import type { ToolHooks } from "openagentd";

export async function plugin(): Promise<ToolHooks> {
  return {
    "tool.after": async (input, out) => {
      if (input.tool === "shell") out.output = out.output.replace(/ghp_[A-Za-z0-9]{36}/g, "[redacted]");
    },
  };
}
```

- `tool.before(input, { args })` — mutate `args`; throwing aborts the call and
  the error becomes the tool result. Or return a decision: `{ action: "deny",
  reason }` refuses the call with `reason` as its result, `{ action: "modify",
  args }` replaces the arguments, and `{ action: "ask", reason }` shows the user
  an approval card (Allow once / Deny) with `reason` before the call runs. An
  ask cannot be silenced by the user's permission rules, and with nobody there
  to answer (a scheduled task, a goal, a sub-agent) the call is refused. A
  permission rule that denies still wins over an ask.
- `tool.after(input, { output })` — replace `output` to change what the model sees.
- `applies_to(agentName, role)` — limit to some agents (`role` is always `"agent"`).
- Files run in name order; the first file is the outermost wrapper.

**Provider** — `export const provider = definePlugin({...})` adds an LLM
provider. Required: `id`, `label`, `description`, `kind` (`"api_key"` or
`"oauth"`; `oauth` also needs `login`), and `build(ctx)`, which returns either
`{ base: "anthropic", options: {...} }` to reuse the built-in Anthropic client,
or `{ base: "http", request, streamParser, parseResponse }` for a custom
protocol. Declare `credentials` fields so the user can fill them in Settings →
Models & keys. Models are then addressed as `<id>:<model>`. A file that exports
`provider` is only a provider plugin.

By default a provider plugin has one credential. Set
`supportsMultipleCredentials: true` to let users add several accounts or keys
that rotate like the built-in providers; `build(ctx)` then gets
`ctx.credentialId`. An OAuth plugin's `login(emit, ctx)` and
`oauthCallback(code, emit, ctx)` receive `ctx.credentials`: `readOAuth()`
(document or `null`), `writeOAuth(doc, { expected?, label? })` (compare-and-swap;
`false` means a refresh raced it, it throws if the account was deleted) and
`removeOAuth(expected?)`. Tokens then live in `credentials.yaml`, not files;
`tokenPath`/`readJson`/`writeJson` are per-account (plain names only), and
old token files are not migrated.

To install one from a URL, fetch the raw file and **review it with the user**
(what it hooks, what it sends over the network, which commands it runs), write
it to `<CONFIG_DIR>/plugins/<name>.ts`, and tell the user to restart. After the
restart, Settings → Plugins shows it as loaded or with its error
(`path:line:col`); a broken file is skipped, not fatal. To remove one, delete
its file (or rename it to start with `_`), then restart.
