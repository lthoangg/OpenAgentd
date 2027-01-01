# Design: the rulebook and the primitives

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Components

Primitives are hand-rolled — plain elements plus variant maps and CSS custom
properties. No component framework, no `cva`. The shared language across all of
them is: **warm paper surface · fills, not borders · muted text · keycap hover.**

### Fewer borders, one frame at most

**Fewer borders, one frame at most.** Controls carry no border of their own:
a primary action is filled with Bark (`--color-accent`), a secondary one with
the keycap wash (`bg-key`), a quiet one is text only. In a small group (a
segmented control, a tab list) the chosen item sits on the **thumb**: a
raised pill inset in the track (`thumb`: card white on paper, a raised warm
tone in dark), ringed by a 1px `thumb-edge` hairline drawn as a shadow, not
a border, with its label in the main text colour. This is the one place a
control wears an edge of its own, because the thumb is the selection itself.
A question's options fill with `fill-selected` and turn `on-selected`; the
highlighted menu item takes the softer `fill-highlight`; a track has no
border. In a long list (sidebar rows, the canvas's tab strip)
the open row keeps a wash and takes the main text colour (no third weight),
never a coloured bar. Borders are left for three jobs only: the boundary
between large regions, text inputs, and one `border-subtle` hairline around a
container (card, menu, popover, dialog). Nothing inside a framed container
draws another frame. The lint (`design-lint.test.ts`) and
`ui/borderless.test.tsx` hold this.

### Native first

**Native first.** Whatever the host OS already draws (context menus in the
desktop app, the title bar, simple pickers, the Dock or taskbar badge,
gestures) is the OS's own; the one exception is the Windows caption buttons,
drawn to the system's own metrics so the header can be the title bar there as
it is on macOS (Desktop chrome). The app draws only what needs its own content: the
run picker, the "+" menu, the palette. Type is the OS's UI font, dialog
buttons follow the OS's order, and every system setting is followed: light or
dark, reduced motion, increased contrast, text size.

### Rulebook

Each kind of element has one look, so a screen reads by pattern rather than by
memory. The lint (`design-lint.test.ts`) holds the rules it can check.

#### Rulebook 1: Titles

1. **Titles.** An overlay, dialog or canvas document title is the Title
   step, `text-title font-semibold` (15/600). A Settings page's `h1` is the
   page title (`TEXT.pageTitle`, `text-page-title`, 22/600). A heading
   above a card is `TEXT.title`. A group label in a menu or a dense card is sentence
   case at the meta step; the sidebar's section header is `text-xs` semibold
   muted ([`navigation.md`](navigation.md)). Upper case lives only in the
   captions inside an opened step.

#### Rulebook 2: Weight

2. **Weight.** Two weights in a view: 600 for titles, 400 for everything
   else. The open or selected row is marked by its wash and ink, not a
   heavier weight; a label and its hint differ by colour.

#### Rulebook 3: Meta

3. **Meta.** `text-meta` in the muted colour. The subtle colour sits only on
   the page or sidebar background.

A file, folder or branch name that does not fit is cut in its middle
(`ui/text/middle-cut`), because its end tells it apart. A path gives up its
folders first. A title is cut at its end,
and only after the names beside it.

#### Rulebook 4: Icons

4. **Icons.** 12px for arrows, checks, spinners and anything beside 12px text,
   16px for the rest (20 in a phone's bars), and one line weight.

#### Rulebook 5: Buttons

5. **Buttons.** Only the primitives (`Button`, `CloseButton`), never a
   hand-rolled icon `<button>`. Buttons are 32px, and 24px inside a row
   (`xs`, `icon-xs`), with the touch floor widening their target. A control over a scrim or full-screen content sits
   on a `ScrimTile`; the × on an attachment is part of its chip (`AttachmentChip`).

#### Rulebook 6: Close

6. **Close.** One × per surface, top right: `CloseButton`, a 16px glyph,
   named "Close", tooltip "Close (Esc)".

#### Rulebook 7: Dialogs

7. **Dialogs.** `DialogHeader` and `DialogFooter` as they are; never override
   their `flex`. A confirm has no ×; its dismiss button says "Cancel"; its
   action is a verb and a noun ("Delete task"); a destructive button is never
   the default one.

#### Rulebook 8: Destructive actions

8. **Destructive actions.** In a detail page, a Danger row at the bottom. In a
   list, inside the ⋯ or long-press menu. Never a bare Delete icon in a header.

#### Rulebook 9: Status

9. **Status.** Words and tones from `STATUS` (Components → Status).

#### Rulebook 10: Empty, loading, error

10. **Empty, loading, error.** Empty uses `EmptyState`: a sentence-case title
    with no full stop, a body only when it says what to do next, and a create
    action when the user can create. No icon. It fills and centres in a pane;
    in a list or a settings box it is `inline`, left where the rows start. Loading
    shows a skeleton. An error reads "Couldn't load X." with Retry.

#### Rulebook 11: Copy

11. **Copy.** One name per thing: Refresh, Copy response, agent profile, Rename,
    Open in tab, Close (Esc). Sentence case. "…" when, and only when, the
    control opens a dialog or a picker. Straight quotes.

#### Rulebook 12: Toolbars

12. **Toolbars.** The same action keeps the same place in every view; Close
    and ⋯ come last. On a phone, secondary actions fold into ⋯.

#### Shortcuts in menus and tooltips

A tooltip names an icon or completes a cut name. One that only repeats what
its element shows in full never opens (`lib/repeats-visible-text`).

Menus show the shortcut of every item that has one, and a tooltip with a
shortcut reads `Name (⌘X)`. A button with a key names it once, in
`aria-keyshortcuts` (`IconButton` / `CloseButton` take `shortcut`), and its
hint follows: its own tooltip, or the title layer for any other button.
Dates follow Components → Dates.

#### Buttons

**Buttons** ship four kinds and a link (`primary`, `secondary`, `quiet`,
`danger`, `link`) across six standard sizes (`xs`, `default`,
`trigger`, `icon`, `icon-xs`, `inline`). No variant has a
border, and every label is regular weight. `primary` is filled with Bark and
`on-accent` text; `secondary` sits on the keycap wash and steps half way to a
chosen fill on hover (`fill-key-hover`); `quiet` is text until hovered
(`fill-hover`); `danger` is the soft error fill, for anything that deletes or
stops. `pending` shows a spinner and turns the button off until its action
settles. A glyph with no words is `IconButton` (`ui/icon-button`), never a
hand-rolled `<button>`.

#### Button Size Metrics Binding (Strict)

**Button Size Metrics Binding (Strict)**:

| Size Token | Control Height | Padding | Icon Size | Label Font | Radius | Primary Use |
|---|---|---|---|---|---|---|
| `xs` | **24px** (`h-6`) | `px-2` | 16px | `11px` (`label-sm`) | `rounded-md` (8px) | Inline table actions, compact badges |
| `default` | **32px** (`h-8`) | `px-3` | 16px | `12px` (`body-sm`) | `rounded-control` (10px) | Every other button: forms, toolbars, dialogs |
| `trigger` | **32px** or more | `px-3 py-1` | 12px | `12px` (`body-sm`) | `rounded-control` (10px) | Dropdown & select trigger, which may hold two lines |
| `icon-xs` | **24×24px** | `p-0` | 16px | — | `rounded-md` (8px) | `IconButton size="xs"`: inside a row |
| `icon` | **32×32px** | `p-0` | 16px | — | `rounded-control` (10px) | `IconButton` (default): headers, toolbars, find bars |
| `inline` | **text** | none | — | the sentence's | none | A `link` inside a sentence; `touch-hit`, no touch floor |

**Four heights under a mouse**: 24px inside a row, 32px for rows, buttons, fields
and menus, 44px for a settings row, 48px or more for a row of two lines.
`touch-floors.test.ts` fails on a third button height.

#### Phone scale

**Phone scale**: a phone (the `phone:` variant: touch, and narrow or a landscape phone, the same test as `useIsMobile`) reads at the composer's size. At Default: **15px** for row titles, buttons, menus, fields, chat and bar titles (`text-xs`, `text-sm`, `text-title`), **13px** for a row's second line, status words and code (`text-subhead`, `text-code`), **12px** for times and captions (`text-meta`). What fills its width (rows, fields, segmented tracks) is **44px** (`--phone-row`) and every `Button` is drawn at **40px** and answers at 44px (both 4px more in the Android app); controls drawn outside `Button` (a sheet's bar buttons, ‹ Back) read the button's step from `--phone-control`; the header stays **44px**; the large title is 28px. Any other small control adds `touch-hit`, so it and prose links keep a **44px** touch area; the switch is 51×31. **Text size picks the step** (the `--oa-phone-*` tokens in `index.css`): Compact 14px text and 36px rows and buttons (a 40px header, a 26px title), Large Apple's own 17px and 44px (a 34px title), with Dynamic Type on top. A narrow phone (under 390pt: iPhone 13 mini, SE) drops every step one notch: Default reads as Compact, Compact 13px and 34px, Large 15px and 40px. The composer keeps its size at Default: 15px message text (`phone:text-xs`), 13px deck labels (`phone:text-subhead`), 36px controls (Send a 32px circle, since a filled circle reads larger) whose touch area grows to 44px (Composer and run deck). Tablets and narrow mouse windows keep the dense scale below.

#### Mobile Touch Parity Scaling

**Mobile Touch Parity Scaling**: On touch tablets (`pointer: coarse`), standalone icon actions scale up to one compact **36×36px touch target** (`size-9`), while a mouse gets **32px**, or 24px inside a row, and never less than 24px to click. A phone takes the 44px phone scale above instead.

- `Button` gets this automatically: a coarse-pointer rule sets `min-height`/`min-width: 36px` on `[data-slot="button"]` (40px in the Android app). Prefer `Button` over a bare `<button>` for icon actions.
- `--spacing-list-row` becomes 36px on coarse pointers, so sidebar and dock list rows (sessions, sub-sessions, group headers, workspaces) grow with it. Size such rows from the token (`pointer-coarse:h-(--spacing-list-row)`), not a fixed `h-9`. Inline row actions add `pointer-coarse:size-9` (36px) to fill the row. Every touch target is 36px on a tablet; a phone takes its own step (Phone scale above), with a 44px touch area on every button.
- `--spacing-tab-bar` (the canvas's tab strip) grows to 45px on coarse pointers, so each tab and its close control are 36px pills with 4px around them and 1px spare. On a phone the pills take the phone's step (`--phone-control` + 9px).
- **A phone reads one step everywhere.** Whatever is a row or a field on a phone takes `--phone-row` (44px, 48px in the Android app), not the tablet's 36px: menu and sheet rows (`MENU_ITEM_CLASS`), default segmented controls, search and filter fields, row actions (`ROW_ACTION`). A count chip stays a 24px pill that answers at the row's height (`rowChipClass`). Put the phone height in the shared class with `phone:`, after its `pointer-coarse:` one: `cn` does not merge, so a caller's plain `min-h-*` loses to the shared class.
- **A target is what a finger can reach, not what is drawn.** Nothing may lie over a control's box: a sheet's bar buttons sit above its grabber strip (`z-20` over `z-10`), and two 28px icons side by side need 16px between them, or reach away from each other (Edit and Copy under a prompt), so their 44px targets do not overlap. A title that opens something takes the bar's whole title block as its target.
- **No name may depend on a tooltip on touch.** Settings' list keeps its names at every width: beside the page (`settings-beside:`), or alone with the page over it (`settings-alone:`).
- Line height tightens on coarse pointers: `leading-relaxed` is 1.5 (1.625 on desktop) and chat/plan prose (`.oa-prose`) is 1.6 (1.75 on desktop), so phone screens read denser. Text sizes do not change.
- On phones the header is 40px with 36px controls (`max-md:pointer-coarse:size-9`). On wider touch screens, controls inside the 36px header stay within that height (`pointer-coarse:size-9`), because overlays are positioned from `--spacing-app-header`.
- Tabs (`ui/tabs`) are 36px per trigger on touch: the list grows to 42px around them.
- A narrow mouse window keeps the drawer: its foot has the computer as its dot plus name, then the command palette, Usage and Settings as icons, and the chat header has the sidebar's buttons, the title and the canvas toggle. A phone has no drawer: its **Chats** screen and navigation stack are under Mobile shell. Model, thinking, account and context live in the run deck under the composer on every screen, never in a header. On a phone the canvas page's bar holds "+" and the open tab's own actions as icons (the plan's ⋯), and the tab strip shows while any tab is open, one or many.
- Grow the control itself wherever the layout allows. Two exceptions extend an invisible hit area with a `::before` instead, because growing the element would reflow text or a dense strip: links and file references inside prose (`.oa-prose a`, `[data-file-ref]`, 36px tall) and small icon buttons in code-block and tool-detail headers and in the 32px view toolbar (`.touch-hit` on a positioned element, 36×36 around it; `DOCK_ACTION_BUTTON_CLASS` is 28px on touch, 36px in the tab bar). Keep such targets apart so neighbours do not steal each other's taps.
- Rows with a long-press action sheet set `-webkit-touch-callout: none` (`LongPressButton` does this while enabled).

#### Inputs

**Inputs** use `bg-page`, not the card, with a 1px
`border` hairline (`border-subtle` all but vanished on a dark card, 1.15:1;
Increase contrast darkens it to 3:1 with every other border).
Focus steps the border to `on-surface-muted` (5.9:1; `border-strong` was
2.25:1). Borders never change
width on hover — that causes a 1px layout jump.

#### Transcript folds

**Transcript folds** (`hooks/transcript-scroll/useStickyFold.ts`): anything in the transcript that
opens into a long body — the reader work row, the compaction divider, a long
prompt or subagent report, a tool call's details, the "N files changed" list —
pins its header (or its collapse control) to the top of the transcript while
open (`PINNED_HEADER` plus the surface fill), so it can close from anywhere.
A header inside an open fold pins just below the fold's row (`--fold-top`), not
over it. Closing leaves the header where the pressed control was, so the view
never jumps; the shift goes through the transcript (`shiftTranscriptView`), so
a fold closed at the live end keeps following it and never reads as the reader
scrolling up. A tool call's details have no bottom Collapse bar: the pinned row
and the section captions close them. Reasoning (`Thinking`) is not a fold and
has no label: it streams in place and stays open, inline in small upright mono
with semibold section headers (no quote bar). It always shows in full: no height
cap, no inner scroll box, no "Show full reasoning" toggle. Clip with `overflow-clip`, not `overflow-hidden`,
on a box that holds a pinned control: a hidden-overflow box stops it pinning.

#### Floating Menus & Context Menus

**Floating Menus & Context Menus** (`ui/menu/menu-styles.ts` — dropdowns, context menus and hand-built listboxes all import it):
- **Panel**: `rounded-menu` (14px), one 1px `border-(--color-border-subtle)` hairline, `bg-(--bg-card)`, `p-1`, `shadow-depth`.
- **Items**: text only (no icon; a check for a chosen option, a `MenuShortcut` key at the end), `rounded-control`, 32px height (`px-2 py-1`), `text-xs`, text `on-surface`. The highlighted item (pointer or keyboard) is filled with the `fill-highlight` wash and its text and icons turn `on-highlight` (`.oa-menu-item` in `index.css`; hover only applies where a real pointer hovers).
- **Keyed lists** (`oa-menu-item-keyed`, the command palette): only the row the list marks active (`data-highlighted`) fills; a real mouse move makes a row active (`hoverIntent`), a pointer resting over the list lights nothing, so ↑/↓ never leave two rows lit. Palette rows have no border.
- **Destructive Items** (`MENU_ITEM_DANGER`): `text-(--color-error)`; highlighted, the fill turns `fill-danger` and the text turns `on-danger`.
- **Ours in every shell**: context menus, dropdowns and pickers are drawn by the page in the desktop and phone apps too, never handed to the OS menu, an iOS action sheet or an Android dialog. Native is the feel (a menu opens at the pointer, arrow keys move, Escape returns focus to the opener), not the OS widget, so every menu in the app looks alike. Only the window's menu bar (the macOS menu bar; ☰ on Windows and Linux) belongs to the shell.
- **Dividers**: `1px border-t border-(--color-border-subtle) my-1`.

#### Segmented Controls & Connected Tabs

**Segmented Controls & Connected Tabs**:
- **Track**: `rounded-control`, `bg-(--bg-key)`, no border, padded 3px (2px on `sm`), `overflow-hidden`. The padding comes out of the segments, so the track keeps its height.
- **Thumb** (`ui/segment-thumb`): the chosen segment sits on one raised pill, `--color-thumb` with a 1px `--color-thumb-edge` ring and `--shadow-thumb`, its corner the track's minus the padding (concentric). It is one layer cut by `clip-path`, so it travels between options without a layout property (design/motion.md → The elastic thumb). Before the track measures, or in a toggle group without the hook, the chosen segment draws the same thumb itself (`segmentedItemClass`).
- **Labels**: the chosen one in `--color-text`, the others `text-(--color-text-muted)` with hover `--color-text`, all at regular weight, so the width never jumps. The thumb's shape marks the choice, not only its colour. Keyboard focus is an inset ring with the segment's corner.
- **Drag**: the thumb can be pressed (it pulls 1px in) and dragged across the options; held more than 24px above or below the track, the drag is cancelled and letting go changes nothing. The switch shares the thumb's hairline edge and the same cancel.
- **Sizes**: `TabsList size="sm"` is the 24px variant for dense panel toolbars (12px label, no shadow); on touch it is 28px so it still fits the 32px toolbar (the `default` list grows to 42px on touch).
- **Primitive**: pick-one controls use `SegmentedControl` (`ui/segmented-control.tsx`) — radio semantics with arrow-key roving, `default` (32px, 36px on touch), and `sm` (24px, 28px on touch so it fits the 32px toolbar, like `TabsList size="sm"`; on a phone its segments answer at 44px). Controls that need toggle-button semantics reuse its `segmentedTrackClass` / `segmentedItemClass`. `TabsList` stays for real tab panels.

#### Editor Tabs

**Editor Tabs** (the canvas's tab strip, `DockTabBar`):
- **Strip**: `tab-bar` height (37px, 45px on touch) on `bg-page` in both themes, the chat's tone, with no hairline below (`DOCK_TAB_STRIP_CLASS`); tabs are 28px pills (36px on touch) 4px from its edges, text only (file names in mono), scroll horizontally with the clipped edge faded, and the actions ("+", maximize) stay pinned right, before the Canvas button. A view may carry a count (Changes 3).
- **Order**: views (Changes, History, Plan, Result…) first, a hairline, then documents (files, diffs, commits, terminals, the Preview page). A tab moves only among its own kind.
- **Provisional tab**: a file, diff or attachment opened from a list, a link or Quick Open opens as the canvas's one provisional tab, title in *italics*, and the next one replaces it. Double-click, Keep open, a comment on it, or moving it keeps it. Its tooltip and `aria-description` say so; its name stays the file's.
- **Drag**: a tab slides along the strip (mouse and pen; touch scrolls it) and its neighbours make room; Escape puts it back. There is one strip and no panes.
- **Overflow**: when the strip cannot show every tab, a `N ⌄` button lists them all (`menuitemradio`, the open one checked), N being how many are out of sight.
- **Menu** (right-click, Shift+F10), in groups: Close, Close others, Close to the right | Close all | Keep open | Reveal in Finder (the desktop app, a server on this computer), Copy path, Show in Changes. Moving along the strip is the drag's and `⌥⇧←/→`'s. A right-click on the strip's free end opens the "+" menu there.
- **Stepping**: `Ctrl+Tab` / `Ctrl+Shift+Tab` everywhere, plus the platform's pair: `⌘⇧]` / `⌘⇧[` on macOS, `Ctrl+PageDown` / `Ctrl+PageUp` elsewhere.
- **Active Tab**: the sidebar's current-row wash (`listRowSurface(true)`, full `bg-key`), `text-(--color-text)`. No coloured edge, no border.
- **Inactive Tab**: no fill, `text-(--color-text-muted)`, the sidebar row's hover wash.
- **Close**: a sibling `<button>` (never nested in the tab button), always visible: full strength on the open tab, dimmed on the others; middle-click also closes.
- **Semantics**: tabs are buttons with `aria-current`, not an ARIA `tablist` — terminal tabs carry their own context menu and sheet.

#### Badges & Counters

**Badges & Counters**:
- **Agent / Status Chip**: `rounded-full`, 20px height, `px-2 py-0.5`, `label-sm` (11px).
- **Counter / Sync Badge**: `rounded-full`, `bg-(--bg-key)`, `text-(--color-text-muted)`, JetBrains Mono `text-meta`, `px-2 py-0.5`.
- **Kbd Shortcut Badge**: `Kbd` (`ui/kbd`): `rounded-xs`, `bg-(--bg-key)`, no border, JetBrains Mono `text-meta`, 20px tall. A menu row's key is `MenuShortcut`, plain muted text; a hint row under a list is `KeyHints`.

#### Chips

**Chips** (`ui/chip.tsx`): the one small label for states, identifiers and
tags. 18px, a pill (`rounded-full`), `text-meta` regular, tones `neutral | info | success |
warning | error`, soft fills only (there is no outlined chip). Mono for identifiers and numbers (`exit 1`,
`429 rate_limit`), sans for words (`not yet`, `Vision`). A status chip always
carries text, never colour alone; `spinner` marks a live state and `dot` one
waiting on someone.
Do not hand-roll pills; reach for `Chip` (agent identity chips keep their
full-radius triplet).

#### Status

**Status** (`lib/status.ts`, `StatusChip`): one vocabulary, so a state reads
with the same word and tone on every surface (sidebar, Automations,
subagents, MCP, providers, servers, Usage). Colour is kept for what needs a
look:

| State | Word | Look |
|---|---|---|
| Needs you, Needs sign-in | `Needs you` | warning (orange) |
| Running, Starting | `Running`, `Starting…` | neutral chip with a spinner |
| Done, Stopped, Paused, Scheduled, Idle, Off | `Done`… | neutral: quiet text, never green |
| In use | `In use` | neutral |
| Failed, Error | `Failed`, `Error` | error (red) |
| Healthy | `Ready`, `Connected` | success (green), the only green state chip |

Green otherwise marks one thing, an outcome that succeeded: Copy's ✓, a met
goal, a passed check, a successful connection test (redesign → Stage colour
roles, Done). A list row's Done state stays quiet. Words are sentence case. Add a state to `STATUS` before using it anywhere.

#### Dates

**Dates** (`utils/format.ts`): one rule set, in English like the rest of the
UI, whatever the system locale. Lists count `now · 5m · 3h · 3d`, then name
the date (`Oct 29`). Details and tooltips read `Today 14:32`,
`Yesterday 09:01`, `Oct 29, 14:32`. A message shows its time, and its date too
once that is not today (`Oct 29, 14:32`). The year shows only when it is not this
one (`Oct 29, 2024`). Never `dd/MM`: day-first and month-first readers both
misread it.

**Durations** (`formatDuration`) read `0.4s`, `8.4s`, `23s`, `2m 13s`,
`1h 12m`; one that is still counting shows whole seconds. Only Usage writes
milliseconds (`27ms`). **Numbers** (`formatInt`) group as `1,500` in every
locale, like the English around them. Something not measured is an empty
cell, never a hyphen.

#### Confirmations

**Confirmations** (`ui/confirm-dialog.tsx`): every action that cannot be
undone (stop a server, regenerate a key, delete, discard edits, revert a
commit, cut retention) asks first. The title says what happens, the
description what is lost, Cancel sits before the `danger` action, and its
menu item ends in "…". On an iOS-style phone it is an alert (Mobile shell).

#### Icons: as few as possible

**Icons: as few as possible.** Icons stay where they already are (icon
buttons such as copy, edit, close; chevrons that expand and collapse; the
header and composer). Do not add icons to transcript rows, meta lines,
dividers or card headers, and do not put an icon before a label that is
already clear. State is carried by words and chips.

#### Section cards

**Section cards** are the dominant grouping pattern and come in two variants:

- **Titled sections** (`ui/panel-section`) are the default for panels,
  overlays and forms. The title (`text-xs` semibold, 13px, sentence case), an optional
  one-line description and right-aligned actions sit *above* a bordered
  `bg-card` card, which holds padded content or flush `divide-y` rows.
- **Dense section cards** (`ui/section-card`) put a header strip on the
  keycap wash inside the card (`text-xs`, muted, sentence case), then `divide-y` rows that lift toward
  `bg-page` on hover. They are for data surfaces where every row counts, such
  as Telemetry breakdowns.

The sidebar has its own section header (below).

#### Overlays & Dialogs

**Overlays & Dialogs** come in two `AppOverlay` geometries — `modal` (centered card,
capped at `overlay-max`) and `palette` (compact 600px search card) — plus `Dialog`
for confirmations. All are `position: fixed`, share `rounded-panel` (16px, the
Stage's panel and dialog corner; the palette is a menu, 14px) and a 1px border, and go edge-to-edge below 768px. Mobile drawers (the
session sidebar, chat actions, the dock sheet) slide from an edge over the same
scrim.

Modal panels open with an `OverlayHeader`: a 44px `bg-sidebar` strip with the
title (the Title step, `text-title` semibold) and no icon, an optional one-line
subtitle, actions, and a quiet 32px close button ("Close (Esc)").
In dark mode the strip is `bg-page` with no bottom line, so it reads as the
top of the card. An app-level panel (Settings) passes `useTauriDrag`'s
handlers, so its bare strip moves the desktop app's window.
A dialog that only lists (Computers) uses `OverlayHeader plain`: no strip,
the title over its one muted line, and × as a keycap (`secondary`
32px) button; its `AppOverlay fit` is as tall as its content on a
desktop instead of filling the window.

`Dialog` width and padding are props (`size="xs|sm|md|lg|none"`,
`padding="default|compact|none"`), not className overrides: `cn` does not merge
classes, so a wider `sm:max-w-*` never beat the default. `DialogFooter` reads the
panel padding: it bleeds to the panel edges and sits the same distance below
the body (16px, or 12px when `compact`); `none` panels lay out their own. The
footer has no border and no fill of its own. Button order follows the host OS
(`data-button-order`): Cancel (`secondary`) then the confirm action (`primary`,
or `danger` when destructive) on macOS, iOS and Linux; the confirm action first
on Windows. Enter is the confirm action, Esc is Cancel, and a destructive
action is never the default button.

Inside a modal panel the scrolling body uses `OVERLAY_BODY` (`px-4 py-5`,
`md:px-6 md:py-6`) and stacks titled sections 32px apart. A form's commit
actions sit in a footer bar under the scroller (`bg-sidebar` with one
`border-subtle` hairline, right-aligned), in the same order as `DialogFooter`,
and so do an inline form's buttons: both use `ActionRow` (write Cancel first).

#### App-level overlays

**App-level overlays** (Settings, Usage) are the same `AppOverlay` card
(`appLevel`, `OVERLAY_MAX_WIDTH.wide`), mount at the root so any route can open them, and are mutually
exclusive with the palette and utility panels. Telemetry reads top-down: a
filter bar (range, workspace, model, session chip), a headline stat strip,
per-day activity, then dense section-card breakdowns whose rows double as
filters, then recent turns. A breakdown row folds what belongs to it: a
repository its worktrees and subfolders, a session the agent sessions it
started. Its numbers include them, and the sidebar's count chip unfolds them
one indent in on a guide line. Escape steps out of a trace before it closes the overlay.
