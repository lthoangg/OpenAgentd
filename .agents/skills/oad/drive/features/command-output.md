# Command output tabs

A background `shell` command's output, shown in a canvas tab while it
runs and after it ends, so the person can see what a server or a long build
is doing without asking the agent.

## Sub-features

- Three ways in, all to the same tab (one per command): a row in the
  running-commands / "Waiting for" list, the call's row itself (it shimmers
  with a clock while the command runs), and the end report's open button.
- The tab reads like a shell: the command on a `$ ` line (highlighted, as in
  the chat's terminal block) opens the output, and the toolbar names what the
  agent called it (only if it did), its number and clock (or how long it
  ran), `Running` or how it ended (`exit N`, `stopped`, `timed out`), Copy
  (the output alone), and Stop while it runs.
- The output follows its end until the reader scrolls up. Only the last
  256 KB of a long log loads, with "Earlier output not shown."

## How to get to it (user POV)

- Ask the agent to start something in the background. Click the line under
  the transcript, then the command's row; or click the call's row; or the
  open button on the report when it ended.

## Driving it with Playwright

- `drive:shell {"command": "…", "background": true, "wait": false, "description": "…"}`
  starts one; give it a description with `ctx.run`.
- The list row is the button `Show output of command <n>: <title>`; the call's
  row is the button `Open output of command <n>` (with `[data-tool-running]`
  inside while the command runs); the report's is `Open full output of
  command <n>`, shown once the report is open.
- The tab's body is `[data-command-tab]` and its output `[data-command-output]`
  (a log has no role of its own); the `$ ` line inside it is
  `[data-command-line]`, so the output's text starts with `$ <command>`. Its
  Stop is `Stop command <n>`.
- Cross-check: `GET /agent/sessions/<id>/commands/<n>/output` (`running`,
  `outcome.end`, `output.text`) and the empty waiting list.

## Gotchas

- The tab reads once a second, so "the output grows" waits a few seconds.
- On a phone the panel covers the chat: the journey closes it with the
  panel's `Back to Session` button before clicking in the transcript.
- A fresh sandbox's first width (the phone) is in Simple detail: the call's
  row is folded behind the button `1 command`, which the journey opens.
