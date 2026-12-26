# Opening a chat at its end

Journey: [`follow-end`](../scripts/journeys/follow-end.mjs)

A chat opens at its last reply, and while the reader is at the end, new text
stays in view.

## How a user gets there

1. Open any chat with a few short exchanges, more than fit on the screen.
2. Send, or open a chat that is still running, and touch nothing.

## What the journey checks

- Chats of 6, 12 and 24 one-line exchanges open with the last reply on
  screen and no Jump to latest.
- After scrolling up, Jump to latest, and a look at another chat, the chat
  comes back at its end.
- A scroll of a few pixels at the end, such as a trackpad's bounce, does not
  stop it from following.
- A chat opened while a command runs shows the reply that follows the command.

## Gotchas

- The length matters: a chat of long replies opened at its end while one of
  short replies opened far above it, because the height guessed for rows not
  drawn yet is corrected as they are drawn. Keep the exchanges to one line.
- Check with `toBeInViewport`: `toBeVisible` passes for a reply off screen.
- The journeys run with reduced motion, so Jump to latest does not glide.
  The glide, which ends without a scroll event in WebKit, is covered by
  `useAutoFollowScroll.place.test.tsx`.
