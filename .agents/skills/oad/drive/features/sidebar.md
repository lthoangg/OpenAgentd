# Session sidebar

Find a session again: by its workspace, or by searching for words in it.

## Sub-features

- Workspaces as expandable groups, each listing its sessions by title.
- Opening a session from the list.
- Session search and its results.
- A session's menu: rename, and the name the server keeps.
- A workspace's menu: Create worktree… opens its dialog.
- Workspace groups as sections: a heading per group (dot, name, count) that
  folds its workspaces, then "Other" for the rest.
- Automation runs fold under one row per automation (see
  [automations](automations.md)); workspaces idle for 14 days fold under
  "N older workspaces". Neither is driven here: the seed has no runs, and a
  drive's workspaces are all new.

## How to get to it (user POV)

- **Desktop:** the sidebar is always on the left. "Expand workspace demo"
  shows its sessions. "Search sessions" opens the search box in the sidebar.
- **Phone:** the Chats list is the home screen. From a chat, "Back to
  Chats" returns to it. The bar's search button is named "Search chats".
  Each workspace is a group heading ("Actions for demo", which opens its
  menu on a tap or a hold) over its latest three chats; nothing folds.

## Driving it with Playwright

- The list is the first `complementary` landmark at both widths.
- A session row is a button named exactly by its title; a search result's
  name starts with the title.
- Results are in the region "Search results".
- Two sessions are seeded through the API (`ctx.seedSession`), titled after
  their prompts.
- A row's menu: on desktop, hover the row and press "More actions for
  <title>" or "Actions for demo" (a `menu`). On a phone, `ctx.hold(row)`
  presses and holds for 0.7 s, which opens a sheet (a `dialog`) with the same
  actions as buttons.
- Rename edits in place, in the textbox "Session title"; Enter saves.
- A group's section is a `region` named "<group>, 1 workspace"; its heading
  is a button named after the group, with `aria-expanded`. The journey makes
  the group through the API and deletes it after, so later journeys see no
  headings.

## Gotchas

- A workspace group may already be expanded; its button then reads "Collapse
  workspace demo". The journey waits for either on desktop, and for
  "Actions for demo" on a phone, where nothing folds.
- On a phone a workspace shows only its latest three chats: a journey that
  looks for an older chat there taps "Show all …" first.
- Session rows deliberately take no row keys; pinning and deleting are
  behind the same menu as renaming and are not driven.
- The Create worktree dialog is opened and left; no worktree is created.
