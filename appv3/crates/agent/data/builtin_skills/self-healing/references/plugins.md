# Plugins

A plugin is a **folder** that adds skills, agent profiles, MCP servers, tools,
tool hooks and LLM providers. Plugins live in `<CONFIG_DIR>/plugins/` (unless
`OPENAGENTD_PLUGINS_DIRS` overrides it; Settings → Plugins shows the active
directories). A lone `.ts`/`.js` file there is not loaded: put it in a plugin
folder as `dev.openagentd/plugin.ts` and move its exports into `export default`.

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
  tools declared `readOnly`. An MCP server in the human's `mcp.json` with the
  plugin's name hides its tools; pick plugin names that do not clash.
- Plugin MCP servers are managed by their plugin: the `mcp` tool cannot change
  or remove them, and they go on and off with the plugin. One that asks for
  sign-in shows **Sign in** in Settings → Connectors, like the human's own servers.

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
An API older than the previous one is refused too: the app supports the
current API and the one before it. `"engines": { "openagentd": ">=4.1.0" }`
(in `dev.openagentd`, next to `api`) names the app versions the plugin
works with; another version refuses it with a message. Set it when the
plugin uses `keybindings` or `themes`, which older apps ignore.
API 2 adds Luau (`dev.openagentd/plugin.luau`, `local oad = require("@openagentd")`),
lifecycle hooks (`turn.context`, `turn.stopping`, `turn.completed`, `dispose`,
typed `tool.before` decisions `{ action: "allow" | "deny" | "ask" | "modify" }`),
and UI v2 (`statusItems`, `panels[].placement: "dock" | "page"`, custom HTML
`settings: { entry }`, `ui.emit` / `ui.setStatus`, and
`{ text, ui: { entry, data } }` chat cards).

`turn.completed` runs after a turn closes with `sessionId`, `runId` (the one
its tool hooks saw), `workspace`, `agentName`, `status` (`completed`, `error`
or `stopped`) and `responseText` (empty for a failed or stopped turn). It is
an observer: its return is ignored and a failure is logged without changing
the turn.

The code in `dev.openagentd/` is sandboxed: without permissions it reads its
own folder, reads and writes its data folder, and nothing else. Grant only what
it needs: `net` (hosts, or `true`), `listen`, `fs` (absolute folders),
`subprocess` (program names), `env` (variable names), `workspace` (`"read"`
or `"write"`: a tool's `ctx.files.read/write/exists(path)` in the workspace of
the session calling it), `credentials` (provider ids such as `openai`,
`googlegenai`, `codex`: `credentials.get(id)` returns the human's saved
`{ apiKey }` or ChatGPT sign-in `{ accessToken, accountId }`). A call outside
them throws an error naming the permission to add. MCP servers are **not**
sandboxed: they run with the human's permissions, like any program.

The official marketplace lists only plugins whose code lives in the
`openagentd/plugins` repository under `plugins/<id>/`. Add the code there
first, then list the merged commit with `source`
`https://github.com/openagentd/plugins.git` and `path: "plugins/<id>"`; a
third-party source is refused. For the human's own marketplace, `agentd plugin
add <git-url>` remains available.

For binary data, `fetch(url, { binary: true })` makes `await res.base64()`
exact, `multipart: [{ name, value } | { name, filename, contentType, base64 }]`
sends a form with files, and `ctx.files.read/write(path, …, { encoding: "base64" })`
moves bytes without decoding them in the plugin.

A tool's `ctx.signal` aborts when the human stops the session. Pass it to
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
  `composeMessage(text)` (it fills the composer; the human sends it).
- A **panel** is a tab in the canvas showing `dev.openagentd/<entry>`
  in a sandboxed frame. It speaks the MCP Apps protocol (`ui/initialize`, then
  `tools/call`) and reaches only this plugin's tools. `csp` lists the https
  origins it may fetch from (`connectDomains`) or load files from
  (`resourceDomains`).
- **Settings** are a form under Settings → Plugins: string (with `enum` or
  `"format": "secret"`), number, integer or boolean properties. The code reads
  them with `settings()` from `"openagentd"`. Secrets are never shown back.
- **Keybindings** give commands a default key:
  `"keybindings": [{ "command": "draft", "key": "Mod+Alt+R" }]`. A key must
  hold `Mod` (⌘ on macOS, Ctrl elsewhere) or `Ctrl`, so it never fires while
  someone types. The human can change or remove it in Settings → Keyboard
  shortcuts (`<CONFIG_DIR>/keybindings.json`), and their key always wins.
- **Themes** restyle the app: `"themes": [{ "id": "night", "path":
  "themes/night.json" }]`, a file in `dev.openagentd/` shaped
  `{ "schema_version": 1, "name": "Night", "light": { "--bg-page": "#…" },
  "dark": { … }, "effects": { "wash": { "stops": [[r, g, b], …] } } }`;
  `"drift": true` in `wash` moves the gradient slowly (still under Reduce
  motion, and in OpenAgentd releases before it).
  `light` and `dark` hold the app's colour tokens (unknown ones are ignored
  with a warning, missing ones keep Paper's); the human picks a light and a
  dark theme in Settings → Appearance and their mode chooses between them.
  A human's own theme file goes in `<CONFIG_DIR>/themes/`.

A complete example is the `release-notes` plugin in the OpenAgentd repository
(`appv3/crates/plugins/tests/fixtures/release-notes`).

### Installing, checking, removing

Use the `agentd plugin` command from `shell`:

1. `agentd plugin check <folder>` validates a folder without installing it and
   prints what it adds, and its fingerprint (`sha256 (marketplace)`).
2. `agentd plugin add <git-url or folder>` (git URLs: `https://`, `ssh://`,
   `user@host:path`, `file://`; `--path <subfolder>` when the plugin is not at
   the root), or `agentd plugin add <name>` for a marketplace plugin. From
   `shell` it only prints the summary and exits with status 2.
   **Show that summary to the human**: skills, the exact command or URL of each
   MCP server, the permissions, the tools. When it lists MCP servers,
   permissions or tools, ask before installing, even when they asked for the
   install: MCP servers run unsandboxed. A plugin with only skills can go
   ahead when they asked for it. Then run it again with `--yes`.
   A command from the marketplace (its install dialog's "Set up with an agent
   instead" puts it in the chat) is pinned: `--rev <commit>` installs exactly
   that commit, and `--sha256 <hex>` refuses files with another fingerprint.
   Keep both exactly
   as given, on the `--yes` run too. When it refuses with "do not match", the
   files are not what the marketplace listed: tell the human, and never retry
   without the pins or with the value it got.
3. `agentd plugin list` shows each plugin and its state;
   `agentd plugin remove <name>` deletes the folder and keeps its data.
4. `agentd plugin disable <name>` turns a plugin off and keeps it installed;
   `agentd plugin enable <name>` turns it back on. Both record the choice in
   `<CONFIG_DIR>/plugins.json`, the file the Settings switch uses.
5. Marketplace plugins update by themselves once a day when the new version
   asks for nothing new (no new permission, network host, MCP server or
   panel origin, and no new files when it runs a local MCP server); the
   previous version is put back if the new one does not load, and not tried
   again. One that asks for more waits: `agentd plugin update <name>` shows
   what it asks for; ask the human, then run it with `--yes`. Plugins added
   from a folder or a git URL never update; the human turns updates off in
   Settings → Plugins.

In the desktop app `agentd` lives inside the app, and `shell` adds its folder
to the front of `PATH`, before any `agentd` the human installed. The human's own terminal does not have it: for them, give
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

### Hooks and providers

**Tool hooks** — the default export's `hooks` wrap every tool call:

- `tool.before(input, { args })` — mutate `args`; throwing aborts the call and
  the error becomes the tool result. Or return a decision: `{ action: "deny",
  reason }` refuses the call with `reason` as its result, `{ action: "modify",
  args }` replaces the arguments, and `{ action: "ask", reason }` shows the human
  an approval card (Allow once / Deny) with `reason` before the call runs. An
  ask cannot be silenced by the human's permission rules, and with nobody there
  to answer (a scheduled task, a goal, a sub-agent) the call is refused. A
  permission rule that denies still wins over an ask.
- `tool.after(input, { output })` — replace `output` to change what the model sees.
- `turn.completed(ctx)` — runs once after the turn closes, whatever its outcome.
  `ctx` has `sessionId`, `runId`, `workspace`, `agentName`, `status`
  (`"completed"`, `"error"` or `"stopped"`) and `responseText` (the turn's final
  answer; empty when it produced none). `runId` is the same one `tool.before`,
  `tool.after` and `turn.stopping` received. It is an observer: its return is
  ignored and a failure is logged without changing the turn. Compaction runs
  do not call it.
- `applies_to(agentName, role)` — limit to some agents (`role` is always `"agent"`).
- Plugins wrap in the order they load; the first is the outermost.

**Provider** — the default export's `provider` adds an LLM provider while the
plugin runs. Required: `id` (letters, digits, `-`, `_`, `.`; not a built-in
provider's), `label`, `description`, `kind` (`"api_key"` or `"oauth"`; `oauth`
also needs `login`), and `build(ctx)`, which returns either
`{ base: "anthropic", options: {...} }` to reuse the built-in Anthropic client,
or `{ base: "http", request, streamParser, parseResponse }` for a custom
protocol. Declare `credentials` fields so the human can fill them in Settings →
Models & keys; the code reads only its own provider's values, and an exported
variable only when `permissions.env` lists it. Models are then addressed as
`<id>:<model>`.

By default a provider plugin has one credential. Set
`supportsMultipleCredentials: true` to let humans add several accounts or keys
that rotate like the built-in providers; `build(ctx)` then gets
`ctx.credentialId`. An OAuth plugin's `login(emit, ctx)` and
`oauthCallback(code, emit, ctx)` receive `ctx.credentials`: `readOAuth()`
(document or `null`), `writeOAuth(doc, { expected?, label? })` (compare-and-swap;
`false` means a refresh raced it, it throws if the account was deleted) and
`removeOAuth(expected?)`. Tokens then live in `credentials.yaml`, not files;
`tokenPath`/`readJson`/`writeJson` are per-account (plain names only).
