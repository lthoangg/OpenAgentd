# Switching sessions mid-action

What the user started or typed in a session belongs to it. Opening another
session while the server has not answered redirects nothing.

## Sub-features

- A message whose answer is slow lands in the session it was sent from; the
  session on screen stays, and the next message goes there.
- A message that fails after the switch waits in the box it was written in,
  and a notice says so.
- Unsent text, with its `@file` mentions, survives a new chat and a switch;
  sent later, the files go with it.

## How to get to it (user POV)

- **Desktop:** the sidebar's rows. **Phone:** Back to Sessions, then a row.

## Driving it with Playwright

- The journey holds or drops one `POST /api/agent/chat` with `page.route`.

## Gotchas

- Stop, Stop & send, Resume, Send now and two quick first messages follow the
  same rule; `web/src/__tests__/components/AgentChatView/switch-while-sending.test.ts`
  covers them.
