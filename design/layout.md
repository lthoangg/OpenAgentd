# Design: layout and the workbench

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Layout

The shell is a fixed-viewport application, not a scrolling document. `html` and
`body` are locked to 100% with `overflow: hidden` so that internal regions are
the only scrollers — this prevents the webview from rubber-banding the whole
document and exposing pixels outside the layout.

### Spacing rhythm

**Spacing rhythm** is six steps: 4, 8, 12, 16, 24 and 32px (`1`, `2`, `3`, `4`,
`6`, `8`). Anything between them reads as a mistake, not as a level, and
`design-lint` (`off-space`) fails on it.

| Between | Step |
|---|---|
| An icon and its words, a label and its control | 8 |
| The edge of a row or button and its words | 12 |
| Things that belong together | 8, or 12 between paragraphs |
| A card's or page's edge and its content | 16 |
| Groups, and fields of a form | 24 |
| Sections of a page | 32 |

2px and 1px are nudges, for lining an icon up with its text or showing the
ground between two fills. `pl-5` and more keeps room for an icon.

**Sizes are steps of the scale.** A spacing or size is a quarter step of the
4px scale (`w-30` is 120px, `pr-4.75` is 19px, `-top-1` is −4px), never an
arbitrary `w-[120px]`. The scale is rem, so on iOS it follows Dynamic Type;
geometry the OS fixes in points (the phone switch, the 270pt alert) is a named
`--spacing-*` token in `index.css`, in px, with its reason beside it.
`design-lint` (`px-size`) fails on a px literal in a spacing or size class.

### Mobile-first authoring is mandatory

**Mobile-first authoring is mandatory.** Base (unprefixed) styles target the
phone; `md:` (768px) and up progressively add desktop affordances. Never author
desktop-first and walk styles back down.

### Fixed geometry

**Fixed geometry:**

- `app-header` (36px) — the shared top bar across every platform shell.
  On the desktop stage it is the chat panel's and the sidebar panel's
  header.
- `tab-bar` (37px) — the canvas's tab strip: 28px tab pills, 4px around.
- `toolbar` (32px) — the single view toolbar under a tab bar.
- `list-row` (32px) — sidebar and dock list rows (`ui/list-row.ts` holds the
  shared geometry and the hover / current washes). Touch has no hover, so a
  finger press shows the current-row wash (`pointer-coarse:active:`); a mouse
  press does not, because the click selects the row at once.
- `mac-traffic-inset` (82px) — left inset, from the stage panel's edge, that
  clears the macOS traffic lights (they end 74px in, plus an 8px gap).
- `content-max` (680px, `max-w-reading`) — reading measure for transcripts and
  prose: about 80 characters of a reply. The message box takes the same width.
  Settings → Session view → Session width: Full lifts it for the transcript only,
  which then fills the chat panel, text included; a prompt stays within 38rem,
  a tool row (not its open output) within the measure, and the composer and its cards keep the measure.
  The Plan tab's review footer (comments, Approve and Reply in chat) keeps
  the plan's text column (`oa-review-column`), not the canvas's
  width: its band and top line run full width, its content lines up with
  the prose, in a maximized canvas too.
- `overlay-max` (860px) — default modal width cap; `palette-max` (600px) for the
  command palette.

### Safe areas are non-negotiable

**Safe areas are non-negotiable.** Every outermost shell and overlay applies
`env(safe-area-inset-*)`. Overlays additionally track the visual-viewport offset
so they follow the soft keyboard by translation rather than by resizing — a
height change mid-animation causes visible reflow.

### Workbench layout (desktop)

From `md:` up the coding view is the Stage ([`redesign.md`](redesign.md) →
Stage layout): three panels float on the stage colour, 8px apart and 8px
from the window's edge: the sidebar (`Mod+B`), the chat and the canvas
(`Mod+D`), each full window height. There is no status bar and no bottom
dock. Phones keep their navigation stack ([`phone.md`](phone.md)).

```
8 ┌ sidebar 268 ──┐ 8 ┌ chat (≥ 520) ─────────────────┐ 8 ┌ canvas 470 ─────────┐ 8
  │ lights ⇤ ⌕ ✎  │   │ header 36: title  workspace ▣│   │ tab strip 37        │
  │ Needs you     │   │ transcript (prose ≤ 680,      │   │ toolbar 32 · a view │
  │ Pinned        │   │   code/tables/tools = column) │   │                     │
  │ Workspaces    │   │                               │   │                     │
  │ computer · ⚙  │   │ composer + run deck (≤ 768)   │   │                     │
  └───────────────┘   └───────────────────────────────┘   └─────────────────────┘
```

#### Panels, zones and geometry

- **Each panel has its own header.** The sidebar's holds the macOS traffic
  lights' room, then Hide sidebar, Search and New session; its foot the
  computer and Settings ([`navigation.md`](navigation.md)). The chat's
  36px header leads with those three buttons only while the sidebar is
  hidden, then the workspace, muted, the session's name in bold and the branch, muted. The canvas's header is its tab strip. The
  Canvas button floats in the stage's top right corner over whichever of the
  two is there, so it never moves and a second click undoes the first; while
  the canvas is hidden, the number of uncommitted files stands before its icon. The command palette has no button: `Mod+K`, the View menu and
  the narrow drawer's foot open it. In the desktop app the bare stage, the
  headers and the strip's free end move the window, and a double-click
  there zooms it.
- **The stage zones the window.** Panels sit on `--bg-stage` (`#E7E2D9`
  paper, `#0B0907` dark) with 16px corners, a `border-subtle` hairline and,
  on paper only, the faint `--shadow-panel`. Inside, every panel is
  `bg-page`; the canvas's tab strip is part of its surface, with no hairline
  under it.
- **One selection language.** The open canvas tab is marked exactly like the
  sidebar's open session (`listRowSurface`: a keycap wash
  and ink text), so the two side columns read as one design.
- **Geometry lives in one place.** `lib/workbench-layout.ts` owns the math and
  `useLayoutStore` (`oa.layout.v1`) persists the choices. The sidebar is
  268px (220–360px) and opens expanded on first run at ≥1280px, or at
  ≥1180px on a touch tablet (an iPad in landscape keeps its sidebar, as
  iPadOS apps do). The canvas is 470px (360px to 60% of the window), kept
  in pixels; the chat keeps at least 520px. A plan or a diff widens one
  nobody has sized to 620px, until it closes. Closing the last tab closes the
  canvas; on a phone it leaves the page that lists what the canvas opens.
  Open/closed and sizes are per window (`sessionStorage`); the tabs per
  session (`oa.dockTabs.v1`); terminals per workspace.
  Reset Layout puts the sizes back.

#### Narrow windows, toggles and folds

- **Narrow windows.** From 1280px the three panels sit side by side. From
  1024px opening the canvas folds the sidebar into a drawer over the chat
  (scrim; a click outside or Escape closes it), and `Mod+B` brings it back
  there; the column choice is left alone. Below 1024px one panel shows at
  a time: the sidebar is a drawer and the canvas covers the chat. The
  sidebar is also a drawer whenever its narrowest width would leave the
  chat (and an open canvas) under their minimums. The drawer takes no
  room: the chat and the canvas keep their widths under it, and its scrim
  covers the canvas too, even maximized.
  Covering (a center too narrow for both, or maximized with `Mod+Shift+D`),
  the panel covers the whole chat, composer included: one panel at a time,
  so a plan or a question answers in one place. Its strip then leads with
  "‹ <chat title>" and the chat's state (Running, Needs you); that button
  restores a maximized panel, or hides one that covers a narrow window.
  What it covers stays mounted, `inert`. Maximize lasts until toggled or Escape.
  Covering, the panel covers the chat header as well, so one header row
  shows: its tab strip takes the header's lead (the traffic lights' room and,
  with the sidebar hidden, its buttons, folding in as the header's do). Never stack the chat
  header over the canvas's strip. On a touch tablet the strip also holds the
  open tab's own actions, before "+": Plan, a diff, a file, an attachment and
  Changes draw no row of their own there.
- **Toggles slide, resizes do not.** Showing or hiding the sidebar or the
  canvas slides its width and the stage gap it holds (open at `base` on
  `ease-sheet`, shut at `fast` on `ease-in-out`) with a CSS transition
  set only while the toggle runs (`useToggleTween`, `ResizableAside`
  `tweenWidth`); a drag or a window resize still moves the edge at once. The
  panel's body keeps its open width and rides the moving edge (clipped, not
  reflowed), so only the chat column relayouts, and the composer keeps focus
  and draft. CSS rather than a frame loop, so a hidden window still ends at
  the right width. The phone drawer and sheet slide as before. With the
  canvas open, the sidebar's slide changes the center it is a ratio
  of: the sidebar announces the slide in the commit it starts
  (`onPanelSlideBeside`), so the panel re-measures and slides to its new
  width alongside, on the same curve, and the chat between them grows or
  shrinks in one motion instead of overshooting and snapping back.
- **Folds fold.** Workspace session lists, the reader
  fold and the turn's file list open and close through `ui/collapsible`
  (height and opacity, `base`); rows leaving stay on screen until the fold
  has closed over them. A segmented control's fill slides to the new choice
  (`useSegmentIndicator`), and a switch's thumb ends on `ease-spring-soft`.

#### Search, focus and separators

- **Search sessions** (`Mod+Shift+F`) focuses the sidebar's search field,
  showing the sidebar first if it was hidden; a focused terminal keeps the
  chord for its shell. (Focus mode, which held this key, went in v3.46.0:
  `Mod+B` and `Mod+D` hide the two sides.)
- **Find in session** (`Mod+F`, while focus is in the chat) searches the loaded
  turns and paints matches with the CSS Custom Highlight API.
- **F6 areas.** F6 / Shift+F6 move focus sidebar → transcript → composer →
  the canvas (`lib/focus-regions.ts`, `data-focus-region`),
  returning to where focus was in each.
- **Separators are controls.** Resize handles are 6px, keyboard-focusable
  `role="separator"` elements (arrows ±16px, Shift ±64px, Home/End, Enter or
  double-click to reset) whose 1px line lights up in `focus-ring`.

#### Toolbars and scrollbars

- **One toolbar, one scroller per view.** A view gets at most one 32px toolbar
  under the tab bar and one scrolling region (the sidebar is the exception:
  its session list scrolls and Scheduled scrolls on its own). Lists are flat `divide-y` rows at
  `list-row` height; row actions swap in for trailing metadata on hover/focus
  instead of nesting controls inside the row button.
- **Scrollbars sit in the gaps.** The transcript's scrubber and the session
  list's scrollbar sit midway in the stage gap right of their panel
  (`stage/GapRail`, `GapScrollbar`), not at the panel's inner edge, so the
  thumb has the gap's 8px to grab. Only the thumb takes the pointer there:
  the rest of the gap still resizes the sidebar and drags the window. A
  phone keeps its native scrolling.

#### Views and the tab strip

- **The canvas holds views, not just files.** Views: Changes and History
  (the two Git tabs, only in a repository), Plan (only while there is a
  plan), Result (only while the chat has a goal), Side questions,
  Automations, Usage and a plugin's panels. Documents: files, diffs,
  commits, terminals, the Preview page, attachments and a background
  command's output. Every one is a closable tab, and "+" (or the empty
  canvas's list) opens them. The button at the window's corner (`Mod+D`)
  shows and hides it. Inline diff peeks never scroll their
  ancestors.
- **One tab strip.** The canvas has one strip of tabs and no split panes
  (cut in the Stage redesign, v4.0.0). Along the strip a tab drags to a new
  place (mouse and pen; touch scrolls the strip) and its neighbours make
  room; Escape puts it back. Closing the open tab shows the tab used before
  it, else its right neighbour. The Preview tab's page and each open .html
  file's sit in a layer over the views, so they and their unsent comments
  survive a switch of tab.

#### Terminals

- **Terminals are tabs like any other.** A shell opens right after the open
  tab, and documents open beside it. There is no terminal pane and nothing
  hides one. Terminals have no key: Open Terminal (the palette, the View
  menu) and the strip's "+" menu or launcher start one, and a focused
  terminal keeps Control+backquote for its shell. A shell code block's
  header has Run in terminal before Copy (the same muted icon control, the
  terminal glyph): it runs the block in the last shell at its prompt, or a
  new one, never a busy one, and shows that tab. Keys (`Mod+W`, `Mod+1–9`,
  `Ctrl+Tab`, `Mod+Shift+[`/`]`) act on the strip.
- **The terminal surface has one menu.** Right-click with a pointer opens
  it (`terminal-menu.ts`) with every row and its keys. On touch a hold
  and lift selects the word under the finger in place (xterm's own
  selection, so copy runs the desktop's code); either handle widens it. A
  bar over the selection offers Copy, Paste, Add to chat and ⋯ (on blank
  space: Paste, Select all, ⋯). The surface owns its touches
  (`use-terminal-touch.ts`): a tap types, but a tap that only clears a
  selection does nothing else; a drag scrolls; a hold then a drag steers the
  cursor with arrow keys (one per cell sideways, one per two rows up or
  down, locked to the first axis), a small pad in the corner lighting the
  direction; two fingers pinching set the terminal's text size on this
  device (10–20px, "Text size N" while it changes; the ⋯ sheet's Larger
  and Smaller text do the same with one finger). No gesture has a mode. The touch key
  bar is one row, the same with the soft keyboard up or down: two pages of
  44px keys that swipe sideways (two dots under them; the page is
  remembered on the device), Esc, Tab, Ctrl, ^C, the arrows and Enter, then
  Alt, ⇧Tab, `| / ~ -`, Home and End; under the right thumb, on both pages,
  ⋯ (Paste, Find, Select all, Larger and Smaller text, Text size from
  Settings once one was picked, and Clear as a sheet, the same as the
  selection bar's ⋯) and the keyboard key. Keys use words, not icons, except
  the arrows, Enter, ⋯ and the keyboard. An arrow sends on lift or repeats
  while held, so a swipe that starts on it sends nothing. Ctrl and Alt arm
  for one key; a quick second tap locks them (a bar under the word) until
  tapped again. It shows on a
  phone, and on a tablet while the soft keyboard is up for the terminal.
  Terminal text follows Text size unless a size was picked on the device.
