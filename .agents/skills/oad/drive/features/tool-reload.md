# Reload while a tool runs

The reply that calls a tool is saved before the tool starts, so a reload, a
second device or a restarted server finds it.

## Sub-features

- The call shows once, running, after a reload; it ends in the same row.
- The server's history already holds the reply while its tool runs.

## How to get to it (user POV)

- Ask for a long command, then reload the page or open the chat on a phone.

## Driving it with Playwright

- The command waits for a file in `ctx.demo`, which the journey writes when it
  is done looking.
- The running row is `[data-tool-running]` in the transcript.

## Gotchas

- A client that reloads gets the call twice, from the history and from the
  live feed, and matches them by call id. The journey waits for both.
- A fresh sandbox's first width (the phone) is in Simple detail: the running
  call is folded behind the button `Working · shell …`, which the journey opens.
