# Locate a moved workspace

A workspace whose folder was renamed or moved on disk is found again, and
its chats, worktrees, automations and groups move with it.

## Sub-features

- The sidebar marks a workspace whose folder is gone, and its menu offers
  "Locate folder…".
- The dialog's server folder browser starts in the old folder's parent.
- "Use this folder" runs a dry run and says what moves; Back returns to the
  folder it was on.
- "Move workspace" moves it; the sidebar lists it under the new name.

## How to get to it (user POV)

- **Desktop:** the workspace's "Actions for <name>" menu → "Locate folder…".
  The desktop app on its own server opens the OS folder picker instead of
  the browser; a browser always gets the server's folder browser.
- **Phone:** tap "Actions for <name>" on the workspace's group heading; the
  sheet has "Locate folder…".

## Driving it with Playwright

- The journey makes a git folder under the sandbox's `code/`, seeds a chat
  in it (`ctx.seedSession` with `workspace`), then renames the folder, so
  the sidebar's first load already finds it missing.
- The dialog is named `Locate "<name>"`, then `Move "<name>" to this
  folder?`. The folder on screen is the `title` of its path line.
- The side effect: `GET /agent/sessions` lists the chat with the new path.

## Gotchas

- A collapsed workspace on desktop shows "Expand workspace <name>"; the
  journey waits for it or for the actions button.
- After the move, a desktop group is folded: it reads "Open workspace
  <name>", while a phone's heading reads "Actions for <name>".
- The server stores the resolved path: compare with `realpathSync`, since
  the sandbox's `/tmp` is `/private/tmp` on macOS.
