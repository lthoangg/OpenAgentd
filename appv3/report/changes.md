# Wire and on-disk changes by release

Part of the compatibility log. [`REPORT.md`](../REPORT.md) is its index and keeps the section numbers.

## No path denylist, and no special handling of old tool names (v3.68.0)

- **Removed.** `GET`/`PUT /api/settings/denied-paths`. `denied_paths.yaml`
  and `sandbox.yaml` are left on disk and not read.
- **Tools.** File tools and `shell` reach any path the user can: the data,
  state and cache dirs, `credentials.yaml`, `mcp.json` and `.env` files are
  no longer refused, and `shell` no longer scans commands for path tokens.
  Tilde paths are still refused by file tools. Stored credential values are
  still masked in tool output.
- **Preview and plugins.** The static preview server serves any file inside
  its root (`.git`, `.env`, keys included), and a plugin's file access reaches
  any name inside its allowed folders; both still refuse paths outside them.
- **Old tool names.** `tools.json` is `{about, tools}`: `former_names` and
  `retired` are gone, and so are the model-facing aliases of our own former
  names (`submit_plan`, `preview`, `delegate`, `workspace`,
  `send_to_workspace`, `schedule_task`). Rows of retired or renamed tools in
  old transcripts render as unknown tools' rows, and their results are fetched
  on open like any other tool's.

## The `secret` tool is gone (v3.68.0)

- **Removed.** `GET /api/secrets`, `PUT /api/secrets/{name}` and
  `DELETE /api/secrets/{name}/{id}`. `question_asked` never carries
  `kind: "secret_request"` or `secret`, a question row no longer reports
  `secret`, and the answer route takes no `secret` body.
- **Questions.** A `secret_request` card left pending by an older version is
  dismissed at server startup (`question::close_removed_cards`), not answered
  as a plain question, which would ask for a key in the chat's text field.
- **Tools.** `secret` is gone; a call fails as for any unknown tool.
  `shell` no longer takes `secrets`.
- **On disk.** `credentials.yaml` keeps its `agent_secrets` section as
  written: nothing reads it, a rewrite keeps it, and its values are still
  masked in tool output. Connector configs no longer resolve `${NAME}` from
  it, only from the environment and the connector's named secrets.

## The `todo` tool and the task board are gone (v3.68.0)

- **Removed.** `GET /api/agent/sessions/{id}/todos`.
- **Tools.** `todo` is no longer offered; a call fails as for any unknown
  tool.
- **On disk.** A session's `.todos.json` is left in place and not read.
- **Model-facing text.** Plan approval, compaction (`<session_plan>` no
  longer carries `<task_board>` or `status="tasks_finished"`), goal
  reminders and the goal check no longer mention a task board; compaction
  writes no `extra.task_board` note.

## `grep`, `glob` and the `lsp` tool are gone (v3.68.0)

- **Tools.** `grep` and `glob` are no longer offered. A call to either
  fails with `Tool '<name>' not found. Did you mean 'shell'?` (both are
  other harnesses' names too). The unregistered `lsp` navigation tool's code
  is gone; the post-edit `[LSP Diagnostics]` block stays.

## The Browser tab is local only (v3.68.0)

- **Removed.** `GET`/`PUT /api/browser/sites`, and the site-page routes
  `/api/preview/{id}/agent`, `/{id}/driver`, `/{id}/console` and `/{id}/page`.
  `POST /api/preview` with an address on another machine answers 422 (it opened
  a `kind: "site"` preview before); `kind` is `url` or `file`.
- **Questions.** No new `site_access` or `browser_handoff` cards are asked:
  `question_asked` no longer carries `kind: "browser_handoff"` with `page`, and
  a question row no longer reports `page`. A card of either kind left pending by
  an older version is answered as a plain question.
- **Tool.** `browser` has no `handoff` action, and `open` refuses a public
  address, pointing to `web_fetch`. `browser-sites.json` is left on disk and not
  read.

## `/skill args` is loaded by the server (v3.68.0)

- **Chat messages.** `POST /api/agent/chat` (and `agentd run`) reads a message
  that starts with `/name` naming a skill as a run of it. The message keeps
  its text and gains `extra.skill = {name, arguments}`. A hidden user row
  follows it with `extra.skill_load = <name>` and `hidden_from_user`, holding
  the skill's text with its arguments filled in. That row is a pinned `note`
  when sent at once, or carries `attachment_for_message_id` while queued.
  A repeat in the same session holds a short pointer instead.
- **`GET /api/commands`.** Skill rows may carry `argument_hint`. Skills with
  `user-invocable: false` are no longer listed.
- **Compatibility.** `POST /api/commands/{skill}/render` still returns the old
  "Run the `x` skill…" body for older clients. Rows saved before this change
  are read as before.

## Image and video generation moves to a plugin (v3.68.0)

- **Removed.** The built-in `generate_image` and `generate_video` tools,
  `GET`/`PUT /api/settings/multimodal`, and the default `multimodal.yaml` written
  at startup. An existing `multimodal.yaml` is left on disk and not read, and
  `agentd transfer export` no longer includes it. Agent files that list the two tools load
  without them (the names are retired, not pruned).
- **Plugin permissions.** `extensions["dev.openagentd"].permissions` accepts
  `workspace` (`"read"`, `"write"` or `false`) and `credentials` (provider ids).
  `GET /api/plugins` reports both under `permissions`.
- **Plugin API.** Tool `ctx.files.read/write/exists` (the calling session's
  workspace), `credentials.get(provider)`, and `fetch` options `binary`,
  `multipart` and byte bodies (sent exactly; they were decoded as text before).

## Plugin API v2: runtime-agnostic host, Luau bundles, lifecycle hooks, and UI v2 (v3.68.0)

- **Plugin API version.** `PLUGIN_API` is now `2` (`api: 1` and `api: 2` both load;
  `api > 2` is refused). `GET /api/plugins/contributions` reports `"api": 2` and adds
  optional `placement` (`"page"`), `status_items`, and `settings_page` fields.
- **Luau entry file.** `dev.openagentd/plugin.luau` is supported alongside `plugin.ts`
  and `plugin.js`, running in a sandboxed `mlua` Luau VM with jailed relative `require`.
- **New endpoints and SSE events.** `POST /api/plugins/bundles/{name}/settings/frame`
  issues a single-use sandboxed frame for `contributes.settings.entry`. Global SSE
  stream adds `plugin_ui_event` and `plugin_status_changed`.
- **Hidden turn notes.** `turn.context` hooks persist a hidden note
  (`extra.hidden_from_user: true`, `extra.plugin_context: true`), keeping the static
  system prompt cacheable; `turn.stopping` steers up to 3 continuations with
  `extra.plugin_stopping_steer: true`.

## A note after a summary lists work still handed out (v3.67.0)

- **Stored row.** When a lead's context is summarised while a subagent holds
  a turn or another workspace owes it a reply, a row follows the summary:
  `role: user`, `kind: note`, `extra.hidden_from_user: true`,
  `extra.delegated_work: true`, content in a `<delegated_work>` block. It is
  not pinned; the next summary replaces it. Clients hide it like the
  `background_commands` note. Nothing is written when no work is out.
- **Row order.** A note compaction places right after a new summary
  (`delegated_work`, `background_commands`) is stored between the summary
  and the first message the summary kept, as the summary is. It was stored
  after the newest message, so a session reloaded after a mid-turn summary
  in chat mode read it there, and the next request missed the prompt cache
  from the summary on.
- **Tool text.** The `team` description lists each profile as
  `- profile='<name>' (<tools>): <description>`; it was
  `- profile='<name>': <description>`. A subagent's Team Context has one more
  line (other agents may be changing the checkout).

## The `ollama` provider is gone; `local` is a generic OpenAI-compatible server (v3.64.0)

- **Provider id.** `local` replaces `ollama` in `provider_catalog.json`. It
  speaks OpenAI chat completions, so it serves Ollama, LM Studio, Unsloth
  Studio, llama.cpp, vLLM and any other server with the same shape. The
  `OLLAMA_BASE_URL` / `OLLAMA_API_KEY` variables are gone; the provider reads
  `LOCALAI_BASE_URL` and `LOCALAI_API_KEY` (both stored in
  `credentials.yaml`, or the environment). There is no `/api/tags` discovery:
  models come from `GET {LOCALAI_BASE_URL}/models`.
- **Required setting.** `LOCALAI_BASE_URL` is mandatory; with it unset the
  provider is not configured, is not probed, and sends fail with "LocalAI
  needs the base URL of your local server…". Model strings `ollama:<model>`
  do not resolve any more.

## `grep` shows lines around a match and says when it was cut (v3.63.0)

- **Tool.** `grep` takes `context` (integer, 0 to 50, default 0). With it,
  the lines around each match read `file-<line>- text`, and `--` separates
  groups that are not adjacent; match lines keep `file:<line>: text`. With
  `context` 0 the output is unchanged.
- **Result text.** A result that reaches `max_results` ends with a blank
  line and a bracketed note: `[<shown> of <total> matching lines shown. The
  other <n> are in …]`, naming up to five files with their counts. Past the
  limit the search keeps counting for up to 2 s; if it stops first, the
  total reads `at least <total>`. A result with `context` stops at 50,000
  characters and its note says so.

## Background `shell` commands report back (v3.63.0)

- **Tool.** `shell` takes `wait` (boolean, with `background=true`). A
  background call's result was `PID: <pid>`; it is now
  `[Started in the background: command <n>]`, an `Output: <log path>` line,
  then whether a message will come and how to end the command. Stored `PID:`
  results render as before. The new result is sent with its call in history
  and `tool_end` (`result_rides_inline`), so a closed row can name the
  command it started.
- **On disk.** A session's data folder gets `commands/<n>.log` (the command's
  output, ANSI codes removed, cut back to its newest 10 MB when it reaches
  20 MB) and `commands/<n>.json` (`number`, `pid`, `command`, `description`,
  `wait`, `reports`, `started_at`, `state`, and once it ended `exit_code`,
  `signal`, `ran_seconds`). `state` is `running`, how it ended (`exited`,
  `timed_out`, `stopped_by_user`, `turn_stopped`, `session_deleted`,
  `shutdown`), or `cut_off` once a later start has reported it. The folder
  goes when the session is deleted.
- **Messages.** A command's end is a user row with
  `extra.from_agent = "shell"` and `extra.command_exit` (`number`, `command`,
  `description`, `end`, `succeeded`, `exit_code`, `signal`, `ran_seconds`,
  `lines`, `shown_lines`, `log_path`). The note a restart leaves has
  `extra.commands_cut_off` (the numbers) instead. Compaction may add a hidden
  note row with `extra.background_commands`.
- **API.** `GET /api/agent/sessions/{id}/waiting` also lists the session's
  running commands: `kind: "command"`, `number`, `title` (its description or
  null), `label` (the command), `waited`, `started_at` (Unix seconds),
  `state: "working"`, `session_id` (the session itself), `workspace: ""`. A
  session row's `background_work` is true while it waits for a command.
  New: `POST /api/agent/sessions/{id}/commands/{number}/stop` answers 204, or
  404 `The command is not running.`
  New: `GET /api/agent/sessions/{id}/commands/{number}/output?from=<byte>`
  returns one command, running or ended: `number`, `command`, `description`,
  `started_at`, `waited`, `running`, `outcome` (null while running, else
  `end`, `exit_code`, `signal`, `ran_seconds`; `end: "cut_off"` when a
  restart lost it) and `output` (null when the log is gone, else `text`,
  `from`, `next`, `size`, `earlier_hidden`, `reset`). Without `from` it reads
  the log's last 256 KB; while the command runs a read ends after its last
  full line. 404 `No such command in this session.`
- **Events.** The global feed publishes `command_status`
  (`session_id`, `running`, `waited`, `ended`) when a command starts or ends.
- **Modules.** A `commands` module ends every background command at
  shutdown, after `subagents`.

## An agent name may not end in a newline (v3.63.0)

The agent routes took a name whose last character was a line break
(`PUT /api/agents/code%0A`), a leftover of Python's `re.match`, and wrote
the file `code\n.md`. They now answer 400 `Invalid name …`, as the skill
routes always did; both use one rule. A file that already has such a name
still appears in the list; the routes that take its name answer 400 until
it is renamed on disk.

## A broken `credentials.yaml` answers 422 everywhere, and says where (v3.63.0)

`GET /api/secrets`, `PUT /api/secrets/{name}` and
`DELETE /api/secrets/{name}/{id}` answered a plain-text
`500 Internal Server Error` when `credentials.yaml` could not be read or
written. They now answer 422 with a JSON `detail`, as the provider settings
and sign-in routes already did.

The `detail` text changed on all of them. It was the YAML or serde error,
which quotes the line or value it stopped on, so a key in a line broken by
hand reached the answer and the server log. It now names the place and only
the place: `credentials.yaml is not valid: YAML syntax error at line 5,
column 23`, or `credentials.yaml is not valid: providers.openai: expected a
sequence`. A file that parses is read as before.

## The `preview` tool is now `browser` (v3.62.0)

The agent tool `preview` is renamed `browser`, with the same arguments and
results. `GET /api/agent/agents` tool lists and model requests carry
`browser`, which is now also offered to a lead in the Chat workspace (before:
coding workspaces only). Stored tool calls keep `preview`: `result_rides_inline`
and the web's `canonicalToolName` read both names, an agent file listing
`preview` is left alone, and a call to `preview` answers
`Tool 'preview' not found. Did you mean 'browser'?`. `/api/preview`,
`/api/browser` and the stored dock tab type `preview` are unchanged. The tab
is now labelled Browser in the UI, and the tool's texts say "Browser tab".

## Preview takes pages of the public web (v3.62.0)

`POST /api/preview` with a `url` on another machine (`https://example.com/docs`;
`http` too, and a host with no scheme is read as `https`) used to answer 422.
It now answers a preview with `kind: "site"`, `port: 0`, and `target` and
`origin` both the site's origin: the server opens no listener and never
fetches the page, which the desktop app shows in a browser view of its own.
A server on this computer is a local preview as before, and the OpenAgentd
API port is still refused. A client that cannot show a site (a phone, a
browser, an older app) should not create one; it sees `kind: "site"` in
`GET /api/preview` only for pages another client or the agent opened.

Three routes carry what a framed local page does for itself through its
listener; they answer 404 for any other kind of preview:

- `GET /api/preview/{id}/agent`: the app's long poll for the agent's next
  command, `{"id", "command"}`, or 204 when none comes in time.
  `POST` on the same path is a command's result (`{"id", "ok", "result"?,
  "error"?}`).
- `POST /api/preview/{id}/console`: console entries, as the listener's
  `/__openagentd/console` takes them.
- `POST /api/preview/{id}/page`: `{"url"}`, where the page is now. The
  agent's commands are allowed, or asked about, by that address's host.

A command for a site's page carries `site`, the host it was allowed for; the
app runs it only while the page is on that host. One command is for the app
itself, not the page: `{"action": "goto", "url"}` sends a loaded page to
another address of its site (the agent opened it).

The `preview` tool accepts such URLs for `open` and uses the same page
actions on them. Before each use it checks the user's site rules, new in
`{config dir}/browser-sites.json`: `{"default": "ask" | "allow", "allowed":
[host…], "blocked": [host…]}`, an entry being a host (`example.com`, which
also covers `www.`) or `*.example.com` (its subdomains). A missing or
unreadable file is `ask` with empty lists. `GET /api/browser/sites` reads
them and `PUT` replaces them (entries are normalized; one that is not a host
is 422).

A site the rules do not settle opens a pending question of kind
`site_access`, whose payload adds `site: {"host", "url"}` to the usual
`questions`. It is answered through the existing answer route with one of
the labels `Allow once`, `Always allow`, `Decline`; anything else declines.
The server applies the answer (this chat, in memory, or the saved list); the
tool result tells the agent to call `preview` again. No SSE event was added.

## Live events name the model as the stored row does (v3.62.0)

`metadata.model` on the live `message` and `thinking` deltas and on `usage`
is now the run's own model id (`provider:model`, e.g. `openai:gpt-5`), the
value the assistant row stores in `extra.model`. It used to be the bare name
the provider's stream reported (`gpt-5-2025-08-07`), so a client that showed
it named the model one way while the turn ran and another once it was
stored. The reported name is still used for a run with no model id, and
`done.metadata.models` still lists the reported names.

## A script call says what its closed row shows (v3.62.0)

A `script` call's output stays on the server like most tools' (`result`
null, `result_omitted`, `result_bytes`). Where those are sent, a finished
run now also carries `script_run: {"calls": <int>, "saved"?: <name>,
"stopped"?: true}`: every call the script made, the name it was saved
under, and whether the time limit ended it. It is in the `metadata` of the
`tool_end` event (live and replayed on attach) and on the tool row of
session history, beside `result_bytes`. It is read from the result's own
text (`appv3_db::api::script_run`); a call that never ran (an argument
error, `list`) has none. Older clients ignore the field; a client that
meets an older server shows the count once the row is opened, as before.

## The worktree list follows git and the disk (v3.58.0)

`GET /api/agent/workspace/tree` now reconciles each repository before it
answers: a `worktree` or `folder` row whose folder is gone gets
`deleted_at` set (only while the repository's own folder is reachable), and
checkouts `git worktree list` shows with no row are listed without being
stored. Each item of `repositories[].worktrees` gains `external` (bool: a
worktree OpenAgentd did not make), and each repository gains
`former_checkouts: [{path, name}]` (deleted worktree/folder rows that still
hold top-level sessions). `missing` stays, now only for checkouts of a
repository that can't be reached. Older clients ignore the new fields.

`DELETE /api/agent/sessions/{id}?remove_worktree=true` (new query flag)
answers `200 {"deleted": true, "worktree": null | {"name", "removed",
"reason"?}}` instead of `204`: an OpenAgentd worktree the session ran in is
removed once no session or scheduled task uses it and it has no uncommitted
change and no commit that only its branch holds. Without the flag the
route is unchanged.

Hide (`PATCH /workspace/visibility`), rename and remove
(`/workspace/worktrees`) file a path with no row by git first, so they no
longer store `worktree` rows without a `source_path`. `agentd cleanup
--apply` removes old managed worktrees with `git worktree remove` and
`prune`, marks their rows deleted, and skips any with uncommitted changes.

## Phone pushes wait for an unseen notification (v3.58.0)

`POST /api/agent/{session_id}/seen` (new; body ignored; `{"status": "ok"}`,
422 for an id that is not a UUID) tells the server a client shows the
session in a focused window. Answering a question counts as seen too. The
server keeps the time in memory only, nothing on disk.

A letter for the account's phones (`cloud/letters.rs`) is no longer sent at
once: it waits 60 s and is dropped when its session was seen after it was
raised (a report up to 2 s before still counts: the two can cross). A
letter with no session always goes. Held letters go out at once when the
host's cloud task ends normally. The cloud API and the sealed letter format
are unchanged.

## `script` tool (v3.57.0)

Every agent, lead and member, is offered a new built-in tool, `script`
(`crates/tools/data/tool_definitions.json`). An agent file's `tools:` list
cannot remove it, so the tools block of every model request grows by about
2.9k characters.

A script's nested tool calls publish no tool events and store no rows of
their own: the transcript holds one `script` call and one result. The web
client reads that result as text
(`web/src/components/ToolCall/scriptTrace.ts`), so its lines are a wire
format:

- `calls (<count>, <seconds> s):`, then one line per nested call, at most
  30, then `… <n> more`: `→ <tool> <target> · <ms> ms · <size>`, or
  `· error: <message>` for a failed call, or `· cancelled` for one the
  script's end cut off.
- `output:`, then what the script logged and the value it returned, or
  `(nothing logged or returned)`; `[output cut at 50000 characters: log
  less]` when it was cut.
- `error: <message>` when the script failed or reached its 270 s limit.
- `saved as <name> (<path>)` when `save_as` stored it.

While a script runs, its live output has one line per event: `▸ <n> <tool>
<target>` when a nested call starts, then `✓ <n> <ms> ms · <size>` or `✗ <n>
error: <message>`.

On disk, `save_as` writes `<workspace>/.agents/scripts/<name>.ts` in a coding
workspace and `<config>/scripts/<name>.ts` otherwise, and removes a
`<name>.js` beside it. `name` looks in the workspace folder first.

## Account names, recovery code and departed devices (v3.56.0)

All of these are local-only routes unless said otherwise (an unproxied
loopback caller on the private listener), like the rest of `/api/cloud/*`.

- **Device names.** `GET /api/cloud/devices` rows gain `name: string | null`,
  the name the account keeps for the device (cleaned as it is read: one
  line, at most 40 characters). Devices the cloud lists as departed (left,
  or removed) are no longer listed; a device the cloud does not list at all
  stays. `POST /api/cloud/devices/name` `{ "device_id": string, "name":
  string | null }` (an empty or blank name is `null`) answers `{ "device_id",
  "name" }` with the stored name. A device may always name itself; naming
  another needs this computer to approve devices. Naming this computer also
  sets its server name (`computer_name`; `null` gives it the host name back).
  No roster is written and no approval proof is asked. Errors (`detail`):
  403 `Only a device that approves others can rename this device.`, 409
  `That device is no longer in your account.`, 429 `Too many renames. Try
  again in a few minutes.`, 400 `Use 1 to 40 characters, on one line.`, 400
  `Malformed request.` for an id that is not a device id.
- **Name sync.** A signed-in computer keeps its server name and the
  account's name for it the same: `PUT /api/server/name` also pushes the new
  name to the account in the background (the response never waits for the
  cloud), and each check-in with the cloud (at most once a minute) merges
  three values with `name_synced`, the name both last agreed on, now stored
  in `<state>/cloud/identity.json`: never agreed, the account's name wins,
  else this computer's is pushed; agreed before, a change made here is
  pushed, else a change made in the account is taken here (no name there:
  the host name again). A computer so names itself right after it joins.
  The cloud now receives the server name (it used to stay on the computer).
- **Departed devices.** At each check-in a computer that approves devices
  writes the roster without the devices that left or were removed, with no
  prompt (it grants nothing): `cloud_departed_dropped version=…` in the log,
  tried again at the next check-in on failure. Every roster a signer route
  here writes (approve, add by invitation, remove) leaves them out too.
- **Recovery code.** `POST /api/cloud/recover` `{ "code": string, "server"?:
  bool, "client"?: bool }` (roles default to both, like `/login`) signs this
  computer in with a browser code only (no scan code) and, once the person
  approves it, rewrites the roster with this computer alone, as a device
  that approves; every other device is signed out and the recovery code stays
  valid. The status answers `signing_in` with `recovering: true` (omitted
  otherwise). 400 `That is not a recovery code. Check it and type it again.`
  for a code of the wrong shape (checked before any sign-in; the code is
  never logged). A code that is not the account's ends in guest with the new
  notice `wrong_recovery_code`, nothing changed. An account with no devices
  goes on to `recovery` (create it), as `/login` does. `GET
  /api/cloud/status` `connected` gains `recovered: true` (omitted otherwise)
  from the recovery until `POST /api/cloud/recovered/ack` (answers the
  status) or a restart. `agentd cloud recover` does the same from a terminal.
- **Letting a device approve.** `POST /api/cloud/devices/approver`
  `{ "device_id": string }` writes the next roster with that device a signer
  (keys and roles unchanged) and answers the status. It needs the desktop
  app's approval proof for `promote` on that device id (`X-Agentd-Approval`),
  like `devices/remove`; without it 403 `Let a device approve others in the
  OpenAgentd app on this computer.` An id that is not a device id is 400
  `Malformed request.`; other failures read as the signer routes' do (403 when
  this computer does not approve). A device not in the account, or one that
  left it though the roster still lists it, is 409 with an object detail:
  `{ "code": "device_not_in_account", "message": "That device is no longer
  in your account." }` (the web keys on `code`).
- **Status, summarized.** `signing_in` + `recovering` (bool, omitted when
  false), `connected` + `recovered` (bool, omitted when false), guest notice
  `wrong_recovery_code`. Remote callers still see only `state` and
  `fingerprint` of `signing_in`.

There is no schema change. `identity.json` gains `name_synced` (a string,
absent until set); older files read as before.

## Workspace `git` flag, and renamed labels and page names (v3.56.0)

`GET /api/agent/workspace/tree` adds `"git": true|false` to every repository
entry: whether the folder, or a parent of it, holds `.git`. The app offers
the Changes view and worktrees only where it is true, and treats a response
without the key (an older server) as before.

The provider catalog's label for `codex` is `ChatGPT` (it was `OpenAI
Codex`) and its description is reworded, in `GET /api/settings/providers`
and in the usage summary. Ids are unchanged.

Messages that point to a Settings page use the page's new name: `Settings →
Models` (it was Providers) in provider and image-tool errors and in `agentd
doctor`, `auth` and `run` hints, and `Settings → Connectors` (it was MCP) in
the `mcp` tool's answers. An `mcp` call refused for sign-in now reads
`needs sign-in: connect it in Settings → Connectors`; a stored row with the
earlier `Settings → MCP` wording still rides inline with its call
(`MCP_SIGN_IN_NOTE_BEFORE_RENAME`), and the web matches both. The error for
a turn with no model ends `Connect a model on the new-session screen or in
Settings → Models.` (it said `Connect a model provider`). No schema or
on-disk format change.

## Agent file fields, patch envelope and unloaded members (v3.56.0)

Agent frontmatter keys `mcp` and `responses_api` are ignored, whatever their
value: nothing read them. The `config` object in `/api/agents` responses no
longer includes either key, and the app stops writing them when it saves an
agent file from the form. A model's own `responses_api` setting is unchanged.

`patch` accepts an envelope without its closing `*** End Patch` line; a
missing `*** Begin Patch` line is still an error, and so is a last line that
puts the marker behind `+` or `-`. The envelope now ends at the last line
that starts with the marker, no longer at its last mention anywhere in the
text.

A member whose turn completed leaves the in-memory registry 5 minutes after
its report reached the lead. `GET /api/agent/sessions/{session_id}/subagents`
lists it as `completed`, as it already did for any member the registry does
not hold, and a message to its handle rebuilds it from its session row. A
member rebuilt this way announces `subagent_status` `completed`; one a
restart cut off still announces `stopped`. `team(action='list')` reads the
lead's child sessions as well as the registry. There is no schema or on-disk
format change.

## Scan to add (v3.55.0)

`POST /api/cloud/login` now also shows a QR code for a phone that approves
devices (tunnel spec 4.3.1). `GET /api/cloud/status` gains `add_link` on
`signing_in`, `scanned {fingerprint}`, and `confirming {fingerprint, choices}`.
`add_link` and `choices` are omitted for remote callers. Local-only
`POST /api/cloud/number {number}` accepts one answer; the identity is saved
and the connector starts only after the correct number. Cancel, a wrong
number, or the two-minute limit leaves the account and drops the keys, also
when the leave fails. `wrong_number` is a new guest notice. There is no
on-disk format change.

## MCP app panels (v3.55.0)

An MCP app's page is no longer part of its tool result. `extra.mcp_app` (the
tool row and `tool_end`'s `metadata.mcp_app`) carries `html_sha256` instead of
`html`; the page is written once to `<data_dir>/mcp-apps/<sha256>.html`. Rows
stored earlier keep their inline `html` and still render. There is no schema
change.

The panel's frame loads the page from the API, in an origin of its own:
`POST /api/mcp/app-frames {session_id, tool_call_id, head?}` returns
`{ticket}` for a stored app result, and `GET /api/mcp/app-frames/{ticket}`
serves the page once within 60 s, with `head` first in its `<head>`. That
`GET` needs no access key (the app can read its own address, so the address
must not hold one). It answers with its own `Content-Security-Policy`, built
from the resource's declared domains plus `sandbox allow-scripts allow-forms`,
and without `X-Frame-Options`.

`POST /api/mcp/app-context {session_id, tool_call_id, content?,
structuredContent?}` keeps what a panel reports for the model
(`ui/update-model-context`). The newest report of each panel is saved with the
session's next user message as a hidden `kind='note'` row
(`extra.mcp_app_context`). Until then a session's reports wait in
`<data_dir>/sessions/<id>/mcp-app-reports.json`, which outlives a restart and
is deleted with the session.

A stored page is deleted when no tool result names it: deleting a session
removes the pages only it named, and every start removes the rest. A page
written in the last 60 s is kept, since its result is saved after it.

The frame's origin has no storage, so the page gets a `localStorage` the
backend keeps: `POST /api/mcp/app-storage {session_id, tool_call_id, clear?,
remove?, set?}` applies an app's writes (in that order) to
`<data_dir>/mcp-apps/storage/<sha256 of the server name>.json`, 5 MB per MCP
server, and `GET /api/mcp/app-frames/{ticket}` hands the items to the page in
`window.__OA_APP_STORAGE__` before `head`. Deleting the server deletes them.

A Streamable HTTP server's session now outlives the process. The session id
and protocol version are written to `<state_dir>/mcp-sessions.json` (owner
only) when a session opens. The next start sends `tools/list` under the kept
session instead of `initialize`; a refusal (404 or any JSON-RPC error) opens a
new session, and a server that cannot be reached keeps its entry. Stopping
the process no longer sends the session `DELETE`; restarting, disabling or
removing one server, and reloading `mcp.json`, still do. `/api/mcp/app-tools/call`
waits up to 20 s for a server that is still `starting`.

A tool whose `_meta.ui.visibility` lacks `"model"` is left out of the agent's
tools, of `mcp` search and call, and of a server's `tool_names`.
`/api/mcp/app-tools/call` answers 403 for a tool whose visibility lacks
`"app"`.
