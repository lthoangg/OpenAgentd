# Design: sidebar, header, notices and palette

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Sidebar sections

**Sidebar sections.** On the desktop stage the sidebar's header holds Hide
sidebar, Search (the command palette) and **New session** (⌘N), and its foot
the computer, Usage and Settings (`Sidebar/SidebarFoot.tsx`). A
**Dashboard** row (`Sidebar/DashboardRow.tsx`) sits atop the list on the
desktop and in the drawer, never on the phone; it opens the diagram of
running sessions in the main area. The computer is one
list row: a status dot in the chevron column, the name, and a muted word
only when it is news (Connecting…, Can't reach, or which computer this is);
Connected is the dot alone. Like the header, the foot draws no rule. A narrow window's
drawer keeps a **New session** row atop the list instead, and the same foot
with the command palette beside Usage and Settings. Between them the
session list scrolls (Needs you, Pinned, then Workspaces), and the
Workspaces header sticks to the top so its actions stay in reach. Automations
live in the canvas and on the phone's Sessions screen, not in the sidebar.
Every section uses one header (`Sidebar/SidebarHeading.tsx`): the name in
sentence case, `text-xs` semibold muted, a count, and a chevron that is
always visible when the section folds. Needs you has no count in the
sidebar: its rows are the count, each marked **!**. A session listed there
(or under Running on the phone) is not listed again in its workspace or
Pinned, so its row is a full session row, with its menu and its agents, and
names the workspace. Sections are
separated by their headers, not by rules. The session list's header leads
with the **Workspace / Status** switch (a small segmented control, the
view's name kept as the heading for screen readers) and holds the icon
buttons (`IconButton`): Search sessions and **View options** (which holds
Show details, Collapse all, Open workspace… and Reset).
Workspace is the tree; Status is one list grouped Needs you · Running ·
Recent. The workspace tree shows placeholder rows
while it first loads and the one load error (`LoadError`, "Couldn't load
workspaces." and Retry) when it fails; "No workspaces yet" means the tree
loaded empty. An unfolded workspace without sessions shows nothing under it.
Names start on one edge: the Dashboard, Needs you, workspaces and the
computer; a workspace's sessions sit one indent in.
With workspace groups, the tree has a section per group: a heading (its
dot, name, count and fold chevron) over its workspaces, then **Other** for
the rest; a workspace in several groups sits under the first and shows the
others' dots. Folded sections are remembered on the device. With no groups
the tree has no headings. On the phone's page the group heading reads in
ink at `text-sm`, a step above the workspace headings under it.

## Workspace rows

**Workspace rows** split in two: the chevron folds the list, the name opens
the workspace's latest session (a draft when it has none). The workspace on
screen just unfolds. From the keyboard ←/→ on the name fold, so the chevron
is not a Tab stop. The active workspace's name is in ink, at the row's one
weight; a row's hover and press wash is the list row's (`listRowSurface`).
A folded workspace in which a session waits on you or works shows that
state's mark and count beside its name (touch shows it unfolded too).
Workspaces whose folder is gone leave the list: one muted **N missing
folders** row after the last workspace, above a hairline, unfolds to them,
each with its ⚠ and its actions (Locate, Remove). It opens by itself while
the workspace on screen is one of them. Workspaces with no session activity
for 14 days fold the same way under **N older workspaces**, just before it;
the workspace on screen never does. Rows, Show more and those rows take
the list row's height, so on touch they follow the session rows' step.

## Automation runs

**Automation runs** fold like agents: each automation shows as one row per
workspace, its newest run, named after the automation, with a count chip
(`CountChip`: clock icon, run count, fold chevron) that spins while a run
works and carries the orange dot while one waits on you. The row opens the
newest run; the chip unfolds the runs ("Run 6", "Run 5"…, then Show N more)
on a guide line, remembered on the device. Status lists them the same way;
a run in Needs you or Running reads "PR triage, Run 6". Search lists every
run.

## Agent sessions

**Agent sessions** (started with `team`) fold under the session that
started them, so a few busy agents never push your own sessions down or off
the first page; paging and Show N more count only those. The lead's row
carries the count chip (`CountChip`: agent icon, count, fold chevron), with
the running spinner while an agent works and the orange dot while one waits
on you; it stays on hover. Unfolded, the agents sit one tree indent in
(`TREE_INDENT_PX`) on a guide line, oldest first, each with its status mark,
title and handle (and the workspace's name when it works in another
one); an agent's own agents fold under it the same way. Folds start closed
and are remembered per lead on the device; opening an agent unfolds its
leads. Search finds
agents, each with "for <lead title>" after its title.

## Session menu

**Session menu.** ⋯, right-click and the phone's long-press sheet show one
list in one order, in words only: Open in new window (desktop app), Rename,
Pin, then a separator and Delete session (Delete session… while it is working,
since that one asks first). Rows take no keys of their own, so the menu shows
none; a menu whose item does have a key shows it (`MenuShortcut`). Every
phone menu is the shared action sheet (`ui/action-sheet.tsx`): a title,
44px rows, a check on the chosen row, red for the destructive one.

## Header

**Header.** Desktop: the sidebar's buttons on the left while the sidebar is
hidden, then the workspace, muted, the session's name in bold and the branch, muted; the Canvas button in the corner. The command palette has no
button: ⌘K and the View menu open it. The session title renames in place: double-click it, or press F2
or Enter on it; a single click does nothing, so a stray click keeps the
title. A delegated session's title starts with its handle, `<profile>#n` (`media#1`; `agent#1` when it
runs a copy of its parent); its first turn adds a short title made from its task
(`worker#2: Map the sidebar title flow`), never the message itself. It is read-only: its sidebar row
(folded under its lead, see Agent sessions) shows that title and offers no Rename. A narrow mouse window keeps the sidebar toggle,
the title over its workspace, and canvas; a phone's bar is
‹ Sessions, the title, and canvas (Mobile shell). The Canvas button shows the number of the
workspace's uncommitted files while the canvas is hidden (the Changes tab's
count); the title line carries no count of its own. Every header
control is 36px on touch and the phone's control step on a phone (40px at
Default), with a 44px touch area.

## Notices

**Notices** (toasts, the update notice, the TypeScript tools prompt, a device
that wants to join) stack at the top right under the header, newest first, so
the run deck and Send stay clear. A phone puts them at the bottom instead, near
the thumb: full width between the safe-area insets, just above the composer (or
Sessions' New session button), newest lowest, and a swipe down dismisses. The
update notice, the tools prompt and a device's request are one line each
(`NoticeLine`): what it is, then at most two buttons, quiet one first. A line
does not move, minimize or expand, and a failure it runs into goes to a toast.

**Task cards** (`components/task-cards/TaskCard`) are the column's one larger
part, for what waits on another app or device (a provider sign-in, an
invitation for a new device), or is only read (release notes): 384px wide on a
desktop, the column's width on a phone, a title, its actions and ×, a body that
scrolls and the task's buttons fixed under it. A card sits beside the work,
never over it: no scrim and no focus trap, and one is open at a time. It takes
the focus when a press opens it and gives it back; Escape inside it closes the
card only. Settings' own trap lets Tab through to it. Do not open a dialog for
something a person waits on or reads while working.

A card whose task goes on without it folds instead of closing: − or Escape
leaves one line (a notice) in its place that says what is awaited, with Open,
and opening another card folds it. Only a button named for it (Cancel sign-in,
Cancel invitation) ends the task. A task that fails while folded says so on its
line, with Dismiss and Retry; one that finishes leaves, with a toast. A
decision that needs full attention (Review device: is this the right device?)
still opens a dialog, and closing it answers nothing.

Asked for on a Settings page, a task is drawn in that page instead, under
"‹ Account devices", because a card there covers Settings and its Close. Back
or Escape folds it, going to another page does too, and once Settings closes it
is a card in the column again.

## Command palette

**Command palette** (⌘K) is one overlay. Empty, it lists commands; typed, it
shows up to three headed groups in order: Commands, Sessions (by title) and
Files, which the arrow keys walk as one list. ⌘P opens it on Files
("Find file…"); Backspace in the empty field, or a click on the Files label,
widens it to every group, and a leading ">" keeps to commands. A page that is
still loading shows a Loading… row, never "Nothing here yet". It is one
surface at one height: a 52px field, one-line rows (32px, 44px on a phone) with
what a row does in muted words after its name and its key as plain text at the
end, and plain key hints under the list, Esc at the right. Rows fade out at
the list's edges. Nothing moves while you type, and a heading shows only over
rows. The field is
16px on phones, so iOS does not zoom on focus.
View options is a context menu with a `menuitemcheckbox` (Show details); it
stays open while choices apply.
Rows in the Status view and Pinned name their workspace in mono 11px muted text,
which gives way first when the row is narrow.
Under a workspace, a session or new-session draft names its folder the same
way when it is a worktree or subfolder; one in the workspace's own folder does
not, and nor does a list filtered to one checkout. The name stays on hover and
takes the width it needs up to 72px (96px on a phone); the title gives way first.

## Sidebar row actions

**Sidebar row actions** share one style (`ROW_ACTION` in `ui/list-row.ts`):
24px, borderless, `rounded-md`, subtle glyph, keycap wash on hover, the
global focus ring, 36px on touch. They take the place of the row's meta (age,
tags) on hover or keyboard focus and hold no room at rest, so titles and
folder names keep the row; touch shows them always. The pin mark stays on a
pinned row, except on the phone's Sessions screen, where Pinned and the swipe's
Unpin already say it. Session rows offer **More** (Pin is in it, and in the
phone's swipe), folder rows **+** and **More**. More
opens the same menu as right-click, so destructive actions are never one
click from a row. Text actions in rows ("Show all") use `ROW_TEXT_ACTION`
(24px), and the worktrees count chip is one 20px mono pill
(`rowChipClass`) that inks when active. Long titles always truncate: a fold
must never take the width of its longest line.
