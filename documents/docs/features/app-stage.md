---
title: "Features: The app: the Stage"
description: "The v3.68.0 redesign: three calm regions (sidebar, chat, canvas), one way to answer, and what changed or was cut with it."
---

# The app: the Stage

Part of the [feature catalogue](../features.md), under *1. The desktop coding workspace*. The index explains the version tags.

- **Three calm regions** `[v3.68.0]` — the window is the sidebar, the chat
  and the canvas (the Review panel before), each a panel on one stage
  background. A quick fix, a question, a planned feature and a hands-on
  review all use the same screen.
  - The sidebar holds Needs you, then Pinned (only when something is
    pinned), then Workspaces. Its header has Hide, Search and New chat; its
    foot the computer and Settings. `⌘B` hides it and puts its buttons in
    the chat header.
  - The chat header reads workspace · chat title · repo. With uncommitted
    changes it ends on "· 3 changed", which opens the Changes tab, and while
    the canvas is hidden its button carries the same count (on a phone too),
    refreshed as each turn ends.
  - The canvas is a closable panel on the right with one tab strip. The Plan
    tab is there only while the chat has a plan.
  - When the canvas covers the chat (a window under 1024px, a chat too
    narrow for both, or maximized) it covers the composer too, so nothing
    under it can be clicked or answered by mistake. Its strip then starts
    with **‹** and the chat's title, with Running or Needs you beside it;
    that button brings the chat back. On a phone the canvas page is titled
    with the chat's name, with "Canvas · Plan" (the open tab) under it.
- **Build and Plan** `[v3.68.0]` — the two modes are called Build and Plan
  (Code mode before). Plan's chip is amber, and the change of colour is
  instant. Each workspace remembers the last mode, per computer.
- **The composer answers** `[v3.68.0]` — a question, a plan to approve or a
  run that stopped on an error takes the composer's place instead of a card
  in the thread; **Reply in chat** gives the box back with its draft.
  - A plan's card has Reply in chat, Approve and **Approve and keep going**
    (`⌘↵` approves, `⌘⇧↵` approves and keeps going). It waits for the plan to
    load, so it arrives with the plan's name and its answers at once.
    Meanwhile the plan review in the thread is one line with **Open plan**.
  - One place answers a plan at a time: while the Plan tab is on screen
    beside the chat, its footer has the answers and the composer keeps one
    line ("Needs you · plan rev 2 · open in the canvas · ⌘↵ Approve · ⌘⇧↵
    Keep going"), so two Approve buttons are never on screen. Otherwise
    the composer's card answers, with **Open plan** (it was **View plan**,
    on a phone only). The thread's line, the card, the Plan tab and screen
    readers all say **Needs you · plan rev N**, and the thread offers Open
    plan only while nothing else shows the plan. Approve and keep going
    shows its turns once, on the button; its ⌄ opens them to change, with
    what keeping going means, instead of a field beside the buttons and a
    hint over them. Reply in chat looks the same in both places.
  - `esc` `esc` stops a run: the first press says "esc again to stop".
  - A message sent while a question waits asks before it replaces the
    question.
- **One strip for problems** `[v3.68.0]` — what is wrong (the server can't
  be reached, a key stopped working, an update is ready) shows in one strip
  at the top of the chat, worst first, with what to do. It leaves once
  fixed; there is no "reconnected" message.
- **Result tab** `[v3.68.0]` — when a goal's check ends, the canvas opens its
  Result tab by itself: the check, the evidence for each Done when line,
  and what changed. `⌘K` lists it as **Result**.
- **One Browser tab, and .html files rendered** `[v3.68.0]` — the Browser tab
  shows pages on this computer only, and there is one: opening another page
  replaces the one shown. An `.html` file opens as a file tab with
  **Rendered** (its scripts run, served locally) and **Source**.
- **Next chat that needs you** `[v3.68.0]` — `⌘J` / `Ctrl+J` opens the next
  chat in Needs you, on its question.
- **Automations and Usage are canvas tabs** `[v3.68.0]` — opened from the
  canvas's **+** or `⌘K`. Automations keeps its list, detail and form; Usage
  shows spend first, with the breakdowns behind one switch.
  - Usage in a canvas narrower than 640px keeps the range in its bar and
    folds Workspace, Model and **Failed only** behind one **Filters**
    button, as a phone does. **Failed only** looks like the toggle it is.
    The overview says **Time to first token** in full and the slow tail of
    Output speed as **slowest 5%**; only Spend, Output speed and Cache hit
    keep a dotted definition.
  - Automations shows no search box until there is an automation to find.
    Its canvas header puts "On this server" on the row with **New** and
    when they run on the line under it.
  - On a phone, `/telemetry` and `/scheduler` links open Usage and
    Automations over Chats at once, instead of after a 1.5 s pause on Chats.
- **Changes and History are two tabs** `[v3.68.0]` — the one Git tab with
  a Changes / History switch is now two canvas tabs, so the changed files
  and the branch's commits can be open side by side in the strip. Changes
  heads its list with how many files changed and keeps expand-all; History
  heads its list with the branch and how far it is ahead of or behind its
  upstream. `⌘⇧G` / `Ctrl+Shift+G` and **Open Changes** in `⌘K` open
  Changes, **Open History** in `⌘K` opens History, and the launcher and
  **+** list both. A tab's menu has **Show in Changes** (was Reveal in
  Git), and a Git tab a chat remembered opens as Changes. A History row
  has no hover button: **Open in tab** is on its right-click and
  long-press menu.
- **A tab strip that says what it holds** `[v3.68.0]` — the Changes tab
  carries its count (**Changes 3**). When the tabs do not fit, the cut edge
  of the strip fades instead of ending a tab mid-word, and the tab list
  button says how many tabs are out of sight (**+2**). Refresh sits at the
  end of the Changes, History, diff and file toolbars at every width; the
  strip's ⋯ menu, which held only Refresh, is gone. Terminal tabs are named
  in the same type as the other views; only file names and commits are
  set in mono.
  - In the desktop app, the strip's free space moves the window like the
    chat's header; a tab still drags along the strip to reorder, and a
    double-click on the free end still opens **+**.
- **Settings by what you came to change** `[v3.68.0]` — General, Models &
  keys (with the keys the agent uses), Agent, Devices, an **Extensions**
  group and About.
  - Extensions holds Skills, Connectors and Plugins, each its own page in
    the sidebar; adding one is a chat message, and a failed one has
    **Fix**, which starts a chat with the error for the agent.
  - Agent holds Tools, Web search, Blocked files, Memory, Chats (titles,
    summaries and goals), History and Workspaces.
  - Devices lists each computer and phone once.
  - In the desktop app, Settings' header moves the window like the chat's
    header; in dark mode it is the colour of the page, with no line under it.
- **Error lines** `[v3.68.0]` — an error says what failed and what to do next
  in one line; the raw text (a server's message, a service's JSON) is
  behind **Details**.
- **The words** `[v3.68.0]` — chat (not session), canvas (not Review panel),
  Build and Plan, Automations (not Scheduled tasks), Usage, and workspace
  (not project) everywhere, the sidebar's heading included. A button that
  confirms names its action and its thing (**Delete chat**, **Remove key**,
  **Discard changes**), and a computer is Connected, Connecting… or
  "Can't reach". No dashes in UI text; "…" is one character. `⌘K` commands
  are in sentence case, as in the keyboard map.
- **One look for each job** `[v3.68.0]` — the same part does the same job in
  the sidebar, the canvas, Settings, dialogs and phone screens:
  - Every action that can't be undone asks in one confirm: Cancel is
    focused, so Enter cancels; the confirm is busy after the first press;
    on a phone it is the system-style alert. Removing a web search key now
    asks too.
  - A list that fails to load says "Couldn't load …" with **Retry** and the
    server's text behind **Details**; an empty list has one empty state.
  - Copying shows a check in place and says "Copied" to a screen reader; a
    refused clipboard shows a toast.
  - Menus and phone action sheets are words only, with checks, red for
    danger and key hints kept.
  - Lists with pages (`⌘K`'s pages, the model picker's levels) go back from
    the same ‹ chip, head their groups the same way (a provider, Thinking,
    Account, and Mode in the phone sheet), and light only the row the keys
    are on. The model picker opens toward the window from its chip, so a
    long model name is never cut off at the edge. The `@` file suggestions
    are words only, as Quick Open's are; a folder ends in "/".
  - Keyboard focus is one 2px outline on every control.
  - Controls and rows have 10px corners, menus 14px and dialogs 16px;
    chips are pills. Titles are semibold and everything else regular.
  - Back in Settings goes to the page you came from (**‹ Agent** from
    Tools).
- **Text and icons** `[v3.68.0]` — text that does a job is at least 11px
  (the phone's meta text went from 10 to 11px). Icons sit only on buttons
  with no words; tabs, menus, tool steps, file headers and the mode chip
  are text only, and the question and plan cards head in sentence case.
- **Motion** `[v3.68.0]` — the canvas and the sidebar slide a short way in
  as they fade (a quarter second) and leave quicker; the chat changes width
  once, never frame by frame. A question, plan or error and the composer
  crossfade; the problem strip drops in and lifts out; "esc again to stop"
  and the Tasks count fade; Send and Stop swap in place. A replaced Browser
  page crossfades and the Result tab fades in. With reduced motion these
  keep only a short fade. Toasts ease in and leave the way they came, and
  the right-click menu opens like the other menus.
- **On a phone** `[v3.68.0]`:
  - Chats is titled by the computer, with Settings and New chat top right,
    and Automations and Usage at the end of the list. Empty workspaces are
    hidden; with no chats at all it says "No chats yet" with **Start a
    chat**.
  - One canvas button in the chat bar, and no bottom toolbar.
  - One sheet for the model, thinking level and mode.
  - **Send** on a plan posts your comments on the plan.
  - The full keyboard map (`⌘/`) shows on an iPad or phone with a keyboard,
    without "(desktop app)" marks.
- **The push says what happened** `[v3.68.0]` — a finished run's
  notification leads with the first sentence of the answer.
- **Cut in v3.68.0** *(deprecated in v3.68.0)*:
  - Split panes in the canvas: one tab strip ([Canvas](app-review-panel.md)).
  - Public sites in the Browser tab, with Settings → Browser, the site
    permission card, cookie import, downloads and sign-in popups.
  - The Tasks popover, the Goal tab and the goal ring: the task list folds
    with the turn's steps, the goal's check is in the Result tab.
  - The phone's bottom toolbar.
  - The in-thread result card and the Done pill.
  - The sidebar's Scheduled section and the workspace status card
    ([Coding workspace](coding-workspace.md)).
  - Screens for worktrees, groups and skill or plugin installs: ask in a
    chat.
