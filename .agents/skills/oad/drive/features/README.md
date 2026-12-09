# Feature map

One file per user-facing feature that `oad/drive` can exercise. Each says what
the feature is for, how a user reaches it at each width, how its journey
drives it, and what has tripped a run up. Keep them at the user's point of
view; find code paths in the source when you need them.

| Feature | Journey | What a pass proves |
|---|---|---|
| [Send a message](message.md) | `message` | A new session in a folder opened through the UI; the reply streams in; the server stored the turn |
| [Opening a chat whose history does not come](history-load.md) | `history-load` | A chat whose history request fails says "Can't reach the server" with Retry, not "Ask anything"; Retry loads it |
| [Links in the transcript](links.md) | `links` | Bare URLs in a reply and in the prompt bubble are links without the sentence's period; a public one opens in a new tab, a `localhost` one in the Preview tab |
| [Model protocols](protocols.md) | `protocols` | Text and a tool call over Anthropic Messages and OpenAI Responses, picked the way a user picks a model |
| [Composer overlays](composer-overlays.md) | `composer-overlays` | A running tool row sweeps its name and target with no word; the waiting list shows the live mark; the "+" menu keeps its own padding; the "@" list's lit row keeps its inset; the canvas strip sits on the chat's tone with no line |
| [Run picker](run-picker.md) | `run-picker` | A model and its thinking level on one pane, ⌥→ and Tab on a desktop and taps on a phone; `/think` opens on Thinking; the turn runs with the level |
| [Key and account cooldowns](cooldown.md) | `cooldown` | A rate-limited key hands the turn to the next one; the picker and Settings show it cooling, then ready again when the cooldown ends, with no reload |
| [Session sidebar](sidebar.md) | `sidebar` | Sessions are listed under their workspace, open on a click, and are found by search |
| [Locate a moved workspace](relocate.md) | `relocate` | A workspace whose folder moved on disk offers Locate folder…; the server folder browser finds it, the dry run says what moves, Back keeps the folder, and Move workspace moves the chat |
| [Worktree list](worktrees.md) | `worktrees` | A worktree removed outside the app drops off while its session stays; a plain-git one is listed as external |
| [Handing work to the team](team.md) | `team` | A delegated agent and a session on a new worktree report back to the lead, follow-ups included; each conversation's requests extend the one before (prompt cache) |
| [Changes and History](review.md) | `review` | A file the agent changed shows in the Changes tab with its diff, and matches `git diff` on disk |
| [What a turn changed](turn-changes.md) | `turn-changes` | A shell command's and a script's file edits list under each reply with line counts and open their diff, also after a reload; the canvas button counts the uncommitted files, and the header line does not |
| [Terminal](terminal.md) | `terminal` | A command typed in the panel's terminal runs in the session's workspace; on a phone, the key bar and the touch gestures |
| [Script tool row](script.md) | `script` | A `script` call's nested tool calls run; its row shows the code, the calls and the result, and is the same after a reload |
| [Script tool row](script.md) | `script-effects` | A file a script's nested `patch` changes lists in an open Changes tab with no reload, under one script row |
| [Memory saves in the transcript](memory.md) | `memory` | A `memory` call's row says what it saved and how full the page is; Undo puts the page back on disk, Open page shows it in Settings → Memory with its room; the model made one call, no read |
| [Scheduling from the agent](schedule.md) | `schedule` | A twice-daily task the agent creates runs on this machine's clock in a fresh session each run; `trigger` from the task's own busy chat says it did not run |
| [Automations](automations.md) | `automations` | The Automations tab names the computer, says what failed and recovers with Retry, makes one from the three questions, and reads its row as one line in words |
| [Usage](usage.md) | `usage` | A `/telemetry?days=7` link opens the Usage canvas tab on 7 days; the spend tile, the breakdown switch, and a turn with Back to usage |
| [Searching files](search.md) | `search` | A search through `shell` (`rg`) shows the matching line; a `grep` call reads as a plain row whose result points at `shell`, also after a reload |
| [Background commands](background-commands.md) | `background-commands`, `command-check-in` | A waited background command shows under the transcript, its result brings the agent back with no polling request, and its report shows the exit code and output; a server only "runs" and is stopped from its row; one that runs long checks in as "still running" and is never ended for it |
| [Scroll boxes](scroll-boxes.md) | `scroll-boxes` | A shell result, a background command's report and the palette, each with a very long line, wrap it and scroll only up and down with the thin bar |
| [Command output tabs](command-output.md) | `command-output` | A background command's output opens in one canvas tab from its list row, its call's row and its end report; it grows while the command runs; Stop in the tab ends it and the tab shows `stopped` |
| [Shell output colour](shell-output.md) | `shell-output` | A command's output in the chat colours a failure, a pass and a warning apart and leaves prose plain, in both themes; a file path in it opens the file |
| [Settings](settings.md) | `settings` | Search lands on the setting it names; a changed setting applies and survives a reload |
| [Web search](web-search.md) | `web-search` | Exa chosen in Settings, a wrong key refused by Test, the right one saved masked; the agent's next `web_search` gets Exa's results; a 429 falls back to the free search with a note; model search through `anthropic:stub` sends the provider's search tool |
| [Default model and Tools](default-model.md) | `default-model` | Settings → Models & keys → Default model picks a provider·model and the model's thinking level, saved to settings.yaml; Settings → Agent → Tools lists the built-in tools with nothing to change |
| [Devices](devices.md) | `devices-first-device`, `devices-scan-to-add`, `devices-join-from-computer`, `devices-last-approver`, `devices-one-list` | Settings → Account devices (the account's computers and phones) and Local servers (this computer, the saved ones), and the sidebar foot's Computers; Remote control on Account devices (cloud answered by `.agents/skills/oad/drive/scripts/cloud-stand-in.mjs`): a first device signs in in the browser with no fold, a phone scan ends in the matching number, a joining computer is told to Review on any device that can add devices, and the only device that can add devices signs out only with the recovery code kept |
| [Next chat that needs you](next-needs-you.md) | `next-needs-you` | ⌘J opens a chat waiting in Needs you with focus in its pinned question; pressed again it moves on |
| [Questions that get no reply](question-expiry.md) | `question-expiry` | An open question says it expires; with no reply it expires and the agent stops where it blocks (the default), or goes on with its recommendation once Settings → Chats → Questions says so. Needs `DRIVE_SERVER_ENV="OPENAGENTD_QUESTION_REPLY_WINDOW_MS=6000"` |
| [Phone navigation](phone-nav.md) | `phone-nav` | Chats titled by the computer with Settings and ✎ top right, no toolbar, Automations and Usage at the list's end; ‹ Chats from a chat |
| [Phone chat](phone-chat.md) | `phone-chat` | One canvas button, one sheet for model and thinking, plan comments sent from the plan |
| [Reply actions](reply-actions.md) | `reply-actions` | A held reply opens Copy, Select text, Retry and Details; a sheet a finger opens leaves no focus ring |
| [Keyboard shortcuts sheet](keyboard-sheet.md) | `keyboard-sheet` | ⌘/ grouped App, Chat, Canvas, Moving around, Terminal; ⌘J under Moving around |
| [Seen on a screen](notify-seen.md) | `notify-seen`, `read-elsewhere` | A session on screen is reported seen when it opens and when its turn's notification arrives; a read on another device clears the Done mark everywhere |
| [Session activity](session-activity.md) | `session-activity` | A session that waits on a background command after its final answer keeps its spinner, and is Done only after the command's report turn |
| [Connectors](connectors.md) | `connectors`, `connectors-remote` | Settings → Connectors lists Context7 (added through the API, as the agent would), its switch turns it off and on, and an agent calls it in a chat; Sign in in Notion's editor opens its sign-in, Cancel ends it; Delete removes a hand-added server; `oauth-done.html` refuses a stale code. From another device, Linear's sign-in returns through the callback page, which waits for Continue, to `oauth-done.html` and the server's token exchange |
| [The CLI beside the app](cli.md) | `cli` | `agentd run --session` on a session open in the app shows live and runs on the app's server; a busy session is refused; `agentd mcp add/remove` and `agentd schedule pause/resume/rm` change what Settings and the sidebar show |
| [Agent preview without the tab](preview.md) | `preview` | After the Preview tab closes and the app reloads on another session, the first session's agent still clicks and reads its page |
| [The agent's preview tool: one call per step, sizes](browser-agent.md) | `browser-agent` | open, fill and click answer with the page, at phone, phone-landscape and desktop sizes, and a typed password reads back hidden |
| [Preview address suggestions](preview-address.md) | `preview-address` | The Preview address field suggests this chat's pages, recent ones and the workspace's HTML pages (a big ignored folder included); an address with nothing running says so |
| [Project connectors](project-connectors.md) | `project-connectors` | A server in `<project>/.agents/mcp.json` needs Allow in the "+" menu, then the agent uses it; a changed entry asks again, Settings lists it, and deleting the file stops it |
| [Run a skill with a slash command](skill-command.md) | `skill-command` | `/name args` loads the skill for the model's first step with the arguments; the bubble shows a Skill chip and not the skill's text |
| [Stop during compaction](compaction-stop.md) | `compaction-stop` | Stop and send while "Summarizing earlier messages…" lets the summary finish and save, then the message runs on the compacted context |
| [Plan review](plan-review.md) | `plan-review` | A comment on a submitted plan goes to the chat box with Reply in chat and is sent as a message with a Plan comments card the model reads; a resubmitted plan is approved with Keep going |
| [Big files and diffs](viewers.md) | `viewers`, `viewers-8mb` | A 60,000-line file opens at a cited line with only the lines near view drawn, takes a line comment, and Find reaches undrawn lines; its whole diff opens in a tab (side by side on desktop); a file and a diff of almost 8 MB open in full and Find reaches their ends |
| [Plugins that add to the app](plugins.md) | `plugins` | The example plugin's settings page saves a value and keeps its secret hidden; its canvas tab calls its own tool; its palette command (desktop) toasts, opens the panel and fills the composer; an edit shows after Reload with no restart |
| [Image generation as a plugin](media-plugin.md) | `media-plugin` | The openagentd-media plugin shows its workspace and credentials permissions, takes its model from its settings form, and its `generate_image` call through `mcp` saves a PNG into the workspace with the OpenAI key saved under Models |
| [Coding-agent plugins](coding-agents.md) | `coding-agents` | The claude-code, codex and antigravity plugins install as skills; a delegate run as a background command works in `--cwd`, wakes the agent with the answer, resume id and changed files, `--resume` continues it, and Stop ends the CLI and its children |
| [Long chats](long-transcript.md) | `long-transcript` | A seeded 300-turn chat opens with only the turns near its end in the page; reading back to its first turn keeps the page the same size; Jump to latest and the previous-prompt key reach turns out of the page; a reply streams in after; in Simple view a fold opened near the end is still open after its turn left the page and came back |
| [Stage canvas](stage-canvas.md) | `stage-canvas` | A second page replaces the first in the one Preview tab; an .html file tab shows the page rendered with its scripts on, and Source; Plan and Result tabs come only with a plan and a goal |
| [Gap scrollbars](gap-scrollbars.md) | `gap-scrollbars` | Desktop: the transcript's and the session list's thumbs sit midway in the gap right of their panel and drag their list, between the chat and the canvas too; the sidebar's edge still resizes it |
| [Failure, loading and confirm states](ui-states.md) | `ui-states` | A failed folder list and a failed session lookup say so with Retry; a TypeScript-tools line and a loading session title in Usage and a loading Read row; Usage stays closed after a relaunch; a group delete asks with Cancel; the QR scanner's focus and Escape; ✎'s hold opens an action sheet on a phone |

Not mapped yet: the command palette, attachments,
undo, and everything native. Add a file and a journey when you change one of
them.
