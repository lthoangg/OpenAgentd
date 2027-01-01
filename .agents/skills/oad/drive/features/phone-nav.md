# Phone navigation

The phone is a stack of screens: Computers › Chats › Chat › Canvas.

## Sub-features

- Chats: titled by the computer, whether it answers under the title, then
  Needs you, Pinned and the workspaces. Search and Settings sit top right; a
  round New chat floats at the bottom right (hold it for "New chat in…").
  The search field waits under the title until a pull (24px of pull or
  more) reveals it; a longer pull also refreshes. No bottom toolbar; the
  theme is in Settings → Appearance.
- Each workspace is a group: its name as a small heading (a tap or a hold
  opens its actions sheet), its three latest chats in a card, then "Show all
  N". Nothing folds.
- A full swipe left on a chat row deletes it (a medium tap where letting go
  deletes, a soft one backing off), with the same Undo toast as Delete.
- The list ends with "On <computer>": Automations (the next run) and Usage
  (this week's spend).
- A chat's ‹ Chats goes back up; ‹ Computers goes down to the computers.
- Back is one gesture everywhere: a swipe from the left edge (24px) goes
  back from a chat and from the canvas, following the finger. A swipe
  inside a sheet never goes back behind it. Sessions comes in over
  Computers only by a swipe from the right edge. Android Back closes a
  search (Sessions, Settings) before it leaves.
- Empty projects are hidden. With no chats at all, Chats says "No chats yet"
  with a **Start a chat** button, not a bare "Projects" heading.
- The chat's whole title block, its workspace line included, opens Session info.
- Back on Sessions, the chat just left keeps no selected fill (a stack, not a sidebar).
- Computers says "Tap one to use it" (no Use button on a phone), lists only the
  page's own server in a browser, and leaves out an empty Local servers group.

## How to get to it (user POV)

- **Phone:** the app opens on Chats of the last computer.

## Driving it with Playwright

- `[data-sessions-page-bar]` holds "Search chats" and "Settings"; the large
  title is the page's `h1`. New chat is in `[data-sessions-new-float]`.
- A workspace group's heading is the button "Actions for <name>" inside an
  `h3`; its chats sit in `[data-workspace-card]`, with "Show all N chats in
  <name>" after the third.
- `[data-sessions-page-end]`: buttons named "Automations. …" and "Usage. …".
- In a chat, "Back to Chats".
- The empty state: the line "No sessions yet. Use the button below to start
  one." with the floating New session button, and no "Workspaces" heading,
  View options or "Start a session" button (the `phone-nav` journey checks
  it before seeding any chat).
- The tree's heading is "Workspaces", shown once a session exists.

- `swipe(from, to)` drags a finger in screen px (CDP touch events);
  `phone-nav` uses it for the sheet, canvas and Computers swipes.

## Gotchas

- The terminal keeps its own touch gestures, so the left-edge swipe does not
  go back from it. The canvas reopens a terminal another journey left, so the
  swipe step opens Changes first.
- A `touch-hit` button with no `relative` grew its hit area over the whole
  bar: Back to Computers then never took a tap (Playwright hangs at
  "scrolling into view"). `touch-targets.test.ts` now fails on that.
