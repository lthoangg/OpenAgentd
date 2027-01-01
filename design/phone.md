# Design: phones and tablets

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Mobile shell

The Tauri webview sets `data-mobile-shell` on `<html>`, which switches the
document to `position: fixed` and disables text selection outside content
regions. Reference viewport is 390×844.

A phone turned sideways (Android; iPhone is portrait-only) is wider than `md`
but still mobile: `useIsMobile` also matches a height under 580px. Gate
mobile-only surfaces on `useIsMobile`, not on `md:` classes, which would apply
desktop layout to them. On its side the empty message box is one line, its
controls beside the words; typing gives the words their own row. Drawers fixed to a screen edge sit outside the shell's
side padding, so they add `pl-safe` / `pr-safe` to clear a camera cutout.

Keyboard handling is the subtle part: `--app-vh` and `--app-vt` track the visual
viewport, and overlays follow the keyboard by **translating** rather than
resizing. While the keyboard is up, `.pb-safe` drops from the home-indicator
inset to a flat 8px, because the indicator is hidden behind the keyboard and the
inset would only waste a strip of space.

The iOS and Android apps block pinch zoom (`lib/mobile-app` sets the
viewport at startup; a phone browser keeps its pinch and double tap, and
its fields at 16px so iOS does not zoom into them). The iOS app follows
**Dynamic Type** instead
(`lib/dynamic-type.ts`). A hidden probe set in `font: -apple-system-body` reads
the user's text size, and the root font size scales from 16px by that size over
iOS's default of 17px. The scale never goes below 1, because the type scale
assumes the design size, and stops at 1.25. Everything in rem scales with it:
text, spacing, and touch targets. Px sizes do not. The app's own Text size
setting multiplies on top (type only).
Android scales text in the shell instead: `ShellPlugin` sets the WebView's
`textZoom` from the system font scale, between 100% and 125%.

The phone apps keep the app's own controls: a choice of a few values (theme,
text size) is the same segmented control as on desktop, and a long press
opens the item's menu as the app's bottom sheet on iOS and Android alike.
Haptics mark a send, an arriving question, a mode change and a sheet
dismissed by drag.

### A phone is a navigation stack

**A phone is a navigation stack** (`useIsPhone`: `useIsMobile` on a
touch-first device; a narrow mouse window and a tablet keep the drawer
layout): Computers › Sessions › Chat › Canvas, all mounted.
`components/phone/PhoneStack` holds Sessions with a chat pushed over it, and that stack is the page of a second
`PhoneStack` over Computers; the canvas is a third, over the chat. Only
the top stack takes the edge swipe and Back. A gesture that starts inside
a sheet, an alert or an action sheet belongs to it and never reaches a
stack underneath.

#### The Computers screen

- **Computers** (`/servers`, `components/phone/ServersScreen`, loaded lazily)
  is the bottom level: a large **Computers** title and one muted line over
  three groups: **In use** (an outlined card with the computer in
  use), **Local servers** (this computer and those added by address) and
  **Account devices**. Settings splits them: Local servers
  (`AppBackendPanel`) and Account devices. The row in use offers
  **Sessions ›** back up to its list; **Use** on another switches the app to
  it and lands on that computer's Sessions. A phone that just joined an
  account with one computer opens it by itself, once. While a computer answers, a swipe
  left from the right edge of Computers pulls Sessions in (the reverse of
  Back), never while a sheet is open; with
  none connected it gives a little and springs back with an error tick. On
  every platform a row keeps one button (Use, Start and use, Sessions ›, or
  Details on the one in use where there is no Sessions); Details, Edit and
  Remove are under ⋯ (an action sheet on touch, also from a long press; a
  menu with a pointer). **Add by address** and **Scan QR code** sit at the
  bottom of the screen; Add by address asks for Address, Access key and
  Name, and **Connect** tests, saves and opens it. A row is a tile with its
  kind's icon (this computer, one added by address, one of the account), a
  name and one status line that starts with a coloured dot and its word, on
  every platform: a computer's own name (its host name until it is
  renamed), never its key or address. Those are under **Details**, where
  the computer in use is renamed. A key shows on a row only for a device
  the app has never been on, and after a name while two share it; it always
  shows in full where a device is approved or removed.

#### The Sessions screen

- **Sessions** (`/sessions`, the sidebar's `page` mode, `Sidebar/SessionsPage`)
  is the first screen the app opens on: ‹ Computers in the bar with
  **Search** and **Settings** at its right, a 28px title naming the computer
  (`text-large-title`) that hands over to the bar's small title as it
  scrolls away, the computer's dot and state under it (a tap goes to
  Computers too), then Needs you, Running, Pinned and the workspaces
  (Running is the phone page's own section; the desktop sidebar keeps only
  Needs you), and at the end **On <computer>**: Automations and Usage.
  The Workspaces header leads with the **Workspace / Status** switch (the
  segmented control at the phone's control step) and keeps View options.
  Each workspace is a group, not a fold: its name as a small heading (a tap
  or a hold opens its action sheet: New session there, worktrees, Hide), the
  worktree chip beside it, and its three latest sessions in a card, then
  **Show all N** (and **Show fewer**). A session under Needs you or Running
  is not listed again in its workspace's three (the next latest takes its
  place; Show all still lists every one), and the heading carries no
  count. Every card on the screen has the same 6px inset. Empty workspaces
  are hidden. Workspaces whose folder is gone come last, behind one card
  row, **N missing folders**, above On <computer>; it unfolds to their
  groups, shown even when empty so they can be located or removed.
  With no session anywhere the page shows one muted line and the floating
  New session button: no Workspaces header, View options or Start button.
  **Pull down**: a pull of 24px or more reveals the search field under the
  title, as iOS's Mail keeps it there; a pull past 64px refreshes as well,
  so one gesture never means two different things at one distance.
  **Swipe a row left** for Pin and Delete (Pin is neutral, only Delete is
  red). A **full swipe**, as Mail's, follows the finger past the actions
  with no rubber band; past 60% of the row Delete grows over Pin with a
  medium tap (backing off gives a soft one) and letting go deletes. Delete
  asks nothing either way: the row leaves with a "Session deleted" toast and
  Undo. While a row's actions show, a tap anywhere else only closes them.
  A long press opens a row's menu and never also opens the row, so rows
  have no ⋯ here.
  **New session** is a round 52px primary button floating at the bottom right,
  under the thumb, over the list (the list's end leaves room for it). It
  taps a soft haptic and pushes a draft that is already built; held, it
  opens **New session in…**, an action sheet of Chat and the recent
  workspaces (the current one last). It steps aside while searching, so it
  never rides up on the soft keyboard.
  **Search** happens in place: the field moves under the bar with a
  **Cancel** beside it, and the list gives way to results under the field.
  Before anything is typed it shows **Recently opened** (the latest eight
  sessions), never an empty pane. Android Back cancels the search before
  it leaves the screen, here and in Settings.
  The command palette has no button on a phone; ⌘K opens it from a
  hardware keyboard.

#### Pushing, Back and swipes

- **A chat or a draft is pushed** over it from the right; Sessions drifts a
  third of the way left under a scrim. The chat's bar is `PhoneNavBar`:
  ‹ Sessions in the accent, the title over its workspace (a tap opens
  Session info), and canvas on the right (a 20px glyph in the accent, with the
  count of uncommitted files while the canvas is closed).
- **Back is by level, not by history**: ‹, a swipe from the left edge (it
  follows the finger and springs on with its speed) and Android Back all go
  to the parent: the canvas to the chat, a chat to Sessions, Sessions to
  Computers. Every push, by tap or swipe, gives one soft tap. A link or a
  notification opens the chat with Sessions under it; Android
  Back on Computers sends the app to the background. In the Android app
  the left edge of a pushed page is ours (gesture exclusion) and Back runs
  through the system's predictive back. A right-edge swipe on the chat opens
  the canvas as a page, and the left-edge swipe goes back from it (Android's
  system Back can take that edge first). A half-written editor asks before
  Back leaves it.
- **The composer takes a vertical swipe**: up on the box raises the soft
  keyboard (focus is given on `touchend`, the gesture iOS needs), down puts
  it away. Scrolling the transcript keeps the keyboard, so you can read back
  and type; a tap on its plain text puts it away. A message that can still
  scroll keeps the swipe, and the tray and suggestion menus above the box
  are left alone. The box lets the browser pan it sideways only
  (`touch-action: pan-x pinch-zoom`, the field too while it has nothing to
  scroll): a vertical pan cancels the pointer, and focus without that
  user activation raises no keyboard (measured on Android Chrome).
- **The canvas** is a page pushed over the chat (‹ Chat, full screen). The
  "+" menu is a sheet with two detents (half and nearly full height;
  `BottomSheet` `detents`) when its content is taller than half the screen,
  otherwise one at its content's height, and always opens on its main page; the model
  picker ("Model and thinking") keeps one height.

#### Full sheets and forms

- **One sheet header, one way to close.** Settings, Automations and Usage
  are full sheets: the full width, 12px top corners, a grabber, then one
  44px bar: ‹ parent on the left, the title centred and **Done** (or
  **Save** in an editor) on the right. A root list (Settings, Automations,
  Usage) shows its large title under the bar instead. A swipe down on the
  grabber, the bar, or content already scrolled to the top closes the
  sheet. A Settings section, and every page under it (a model provider, a
  skill, Remote control, the agent and memory editors), is pushed inside
  the sheet with the same bar and swipes back. Leaving an editor with
  unsaved text asks "Discard changes?" once, by ‹, Back or swipe, and
  Discard drops the text. A bottom sheet with a name shows it as a small
  title under the grabber. A phone draws no ✕: Done, Back and the swipe
  close every sheet. Android puts a bare ← and a left-aligned title in the
  same bars.
- **Forms are sheets.** Create worktree, New agent, New memory page and
  Add by address open as bottom sheets (`DialogContent sheet`) with
  Cancel · title · Create in the bar, so the main button is never under the
  keyboard.

#### Hidden controls, menus and alerts

- **Desktop-only controls are not shown**: Plugins' Reload and its
  `agentd plugin add` hint, and Keyboard shortcuts unless a hardware
  keyboard is attached.
- **Menus are action sheets** (`ui/action-sheet`): a long press (one
  medium haptic, from the gesture; the WebView's own long-press vibration
  is off) or ⋯ opens the item's title, then 44px text-only rows (no
  icons), a destructive row last in red. There is no Cancel row: a tap
  outside or a pull down closes it. A ⋯ with one item is that item as a
  row instead. No floating menus on a phone: every choice menu (theme,
  schedule, Where, Model for titles, the workspace chip, the context ring,
  Find file) is an action sheet or a bottom sheet. In the iOS app a session
  and a workspace use the system action sheet instead.
- **Confirms are alerts** on an iOS-style phone: a centred 270px card, Cancel
  and the action full width under a hairline, a destructive action in red
  and never the default. The title fits one line, the body says what is
  lost ("unsaved changes"), and actions too long to sit side by side
  stack. Android keeps Material's text buttons.

## Phone system

The rules every phone screen follows. The approved before/after mockups live
in `.agents/plans/phone-ux-sweep-one-design-system-end-to-end-a0dfe956/mockups/`.

### Status, one thumb and motion

- **Status in one second.** One vocabulary everywhere, the session row's
  marks: running is the small spinner (Signal Blue stays the logo and focus
  ring, lint `stray-blue`), needs-you is orange (a question, a plan to
  approve, a sign-in), error is red, done-and-unread is the accent dot,
  idle is hollow. Sessions puts Needs you and Running above the
  workspaces, and says "Needs you" once: the section names it and its rows
  sit in a card. There is no Dashboard on a phone: those two sections are
  the same list. The
  connection dot is never green while the server does not answer.
- **One thumb.** Rows and fields are 44px (48px in the Android app), and
  every button answers at 44px, however small it is drawn (Phone scale); the primary
  action of a screen sits in its lower half; nothing depends on hover. On
  an iPhone SE or mini (375pt) only the text gets smaller; rows and
  controls keep their size. A segmented control's whole track picks a segment.
- **Motion.** Screens, sheets and pushes move on `--ease-sheet` or the
  critically damped spring of `lib/drawer-motion.ts`, carrying the finger's
  speed and never crossing their target. The overshooting
  `--ease-spring-*` curves are for small controls only (a switch thumb, a
  radio dot). A pushed screen is built before it slides: content never
  swaps mid-transition. Reduce Motion fades instead (lint
  `overshoot-on-screen`).

### Type and reading

- **Type.** Body 17, secondary 15, footnote 13, caption 12, the large
  title 28; all rem so they follow Dynamic Type. Mono is for code, paths and
  commands only, never for model names, durations, costs or labels.
- **Reading.** Wide content (code, diffs, tables) scrolls sideways inside
  its block, with a fade at the clipped edge; it never widens the page.
  Consecutive tool calls collapse into one summary row.
  In Full two or more finished, successful calls in a
  row fold behind "3 commands, 1 read ›" (sans); a failed or running call
  stays open. Tool output is code size and caps at 12 lines, then scrolls.
  A table's cells wrap so it fits where it can; a wider one scrolls sideways
  as a whole (no pinned column). A diff keeps lines whole and scrolls sideways; **Wrap lines** in
  its file bar wraps them.

### The composer and run control

- **The composer.** It opens three lines tall in a new session and one in a
  session, grows to six lines, then scrolls inside. The
  model chip's sheet picks the model and, under it, the thinking
  level (the label stacked above the levels so six fit an iPhone mini).
  The context ring is a thin gauge, never a spinner; it follows the run
  controls on the left, away from Send, and Send (or Stop) is drawn at
  32pt with a 44pt touch area. A new draft shows only the
  folder chip: no heading, no suggestions.
- **Above the composer, in this order:** the open question (pinned,
  48pt options; the transcript draws no card of its own for it), the plan
  awaiting approval ("View" or "Open plan" opens the canvas's Plan page full
  screen with Approve pinned), one
  28pt status line (the run on the left, "Running · step 7 · 3:12" while the
  agent works, nothing while an approval or a question is open; it
  slides open and closed, instantly under reduced motion, so the transcript
  never jumps a line; a 24pt **btw** pill with the count on the right, which opens
  side questions in a sheet and stays, pressed, while the sheet is open so
  nothing behind it moves). All of it is in the flow, never floating over
  the transcript, and a reader at the end stays at the end as it grows, with
  the keyboard up too; as the keyboard rises the end rides up with the
  composer every frame. Queued and steer messages wait at the end of the
  transcript instead, as faded user bubbles (four lines at most) with their
  delivery state under them. A tap takes one back into the composer, to
  edit or clear there; there is no ✕.
- **Run control.** Mid-turn, Send is one pill: a tap steers, a long press
  opens an action sheet (Steer now, Send after this turn finishes, Stop and
  send). Stop gives a medium haptic, and the stopped turn ends on
  "Stopped · Resume" in the transcript (Resume only on the last turn,
  where it sends "Continue").

### Settings, the chat bar and menus

- **Settings.** A switch or a short number sits right of its label at every
  width, with the description running the full row under both (iOS footer);
  other controls stack under the label.
  The root is words only: a large title and the sections' names, with no
  icons or descriptions; each section's page carries its own.
- **The chat bar.** ‹ Sessions, the title and canvas (Mobile
  shell). A tap on the title opens Session info.
- **Long press is the context menu.** A prompt, a session row, a server row
  and a workspace row open an action sheet on a hold, with one medium
  haptic. An agent's reply keeps the system's text selection instead.
  Destructive items sit last, in red, behind a separator.
- **Sheets over menus.** View options and other choice menus open as
  sheets: a segmented control for one-of-few, a switch for on/off.

### Lists, cards, bars and thumb reach

- **Folded cards.** A goal check is one 44pt row, "Goal · achieved ›";
  evidence opens as 44pt rows under an "Evidence · N" label, each row one
  wrapped sentence with its code inline.
- **Lists read like iOS.** The empty canvas page (views: Changes, History,
  Plan…; tools: Terminal, Preview, Find file) and the worktree sheet are
  grouped 44pt rows with counts, in the same order and names in a
  repository and in a Chat; Automations and Usage close the canvas list in
  their own "On <computer>" group, since they belong to the computer, not
  the chat; a
  scheduled task has an on/off switch and its schedule as a sentence;
  filters that pin over a list fit in one line (three segments at most),
  and every Settings list (Models, Agents, Skills, Connectors) pins its filter.
- **The canvas bar says whose canvas it is.** The bar's subtitle is Canvas
  and, for the plan, its revision (Canvas, revision N); the tab's own
  actions sit beside "+". The tab strip names the open tab and shows while
  any tab is open, one or many; when it scrolls, the active tab and its ✕
  stay in view.
- **Thumb reach and full screens.** Jump to latest is a round ↓ at the
  right corner; Preview's address bar sits at the bottom. A memory page
  edits as a page pushed inside Settings with Save in the bar and a
  formatting bar above the keyboard. Side questions, turn details, Usage filters and the + menu's
  Tools open as sheets; the update notice starts as a one-line banner.

### Notices, notifications, offline and feedback

- **Notices.** A banner is one line under the bar with at most one action;
  details open in a sheet. It never covers the transcript. Toasts sit at
  the bottom, above the composer (Notices in `navigation.md`).
- **Notifications.** The app asks for permission the first time you send
  a message, with one line saying why, never when an event arrives. The
  chat you have open while the app is in front sends no "Done"
  notification.
- **Offline is told, not hidden.** Health is checked whatever the network
  state (React Query `networkMode: 'always'`), again on `offline` and on
  return to the foreground, so the dot turns red and the banner reads
  "Server unreachable · Retrying…" (or "Can't reach {host} · Retrying…")
  within seconds, in sans, truncated to one line. The composer keeps its
  draft. With no server and nothing on screen, the chat shows "Can't reach
  the server" with **Retry**, not a spinner.
- **Feedback.** Haptics come from the gesture (`lib/haptics.ts`): soft for
  a push, a send, a copy or a QR code read; medium for a long press, Stop,
  a destructive confirm or a full swipe reaching its commit point; a tick for an arriving question; the success
  outcome when a device is added and the error outcome for a refused
  action. A destructive action offers Undo or confirms. A copy from a menu
  also says "Copied" (`lib/copy-text.ts`), since the menu is gone by then.
