# Phone navigation

The phone is a stack of screens: Computers › Chats › Chat › Canvas.

## Sub-features

- Chats: titled by the computer, whether it answers under the title, Search
  chats, then Needs you, Pinned and the projects. Settings and ✎ New chat sit
  top right (hold ✎ for "New chat in…"). No bottom toolbar; the theme is in
  Settings → General.
- The list ends with "On <computer>": Automations (the next run) and Usage
  (this week's spend).
- A chat's ‹ Chats goes back up; ‹ Computers goes down to the computers.
- Empty projects are hidden. With no chats at all, Chats says "No chats yet"
  with a **Start a chat** button, not a bare "Projects" heading.

## How to get to it (user POV)

- **Phone:** the app opens on Chats of the last computer.

## Driving it with Playwright

- `[data-sessions-page-bar]` holds "Settings" and "New chat"; the large title
  is the page's `h1`.
- `[data-sessions-page-end]`: buttons named "Automations. …" and "Usage. …".
- In a chat, "Back to Chats".
- The empty state: the text "No chats yet" and the button "Start a chat"
  (the `phone-nav` journey checks it before seeding any chat).
- The tree's heading is "Projects" (it was "Workspaces" before 6.4).

## Gotchas

- A `touch-hit` button with no `relative` grew its hit area over the whole
  bar: Back to Computers then never took a tap (Playwright hangs at
  "scrolling into view"). `touch-targets.test.ts` now fails on that.
