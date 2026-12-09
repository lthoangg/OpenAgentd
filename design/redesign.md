# Design: the Stage redesign

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

This chapter is the Stage design the app ships. It was built on the
`oad/redesign` branch, which is merged into main. Where another chapter still
disagrees with it, this one wins and the other chapter is rewritten to match.
The pictures it describes are the gallery pages kept with the plan (pages 1
to 9).

## Stage layout

The window is the stage. Three panels float on it with 8px between them and
around the edge: the sidebar, the chat and the canvas. Each panel scrolls on its
own; only the edges between panels can be dragged. Panels have 16px corners, a
hairline edge and a faint top light.

| Panel | Size | Limits |
|---|---|---|
| Sidebar | 268 px | 220 to 360 px; ⌘B hides it completely |
| Chat | the rest | at least 520 px; text column up to 760 px, centred |
| Canvas | 470 px | 360 px to 60% of the window; ⌘⇧D gives it the chat's room |

Sizes are remembered per window. The canvas opens when something opens in it
and closes with its ×; reopening brings back its tabs.

### Narrow windows

- 1280 px and up: all three side by side.
- 1024 to 1279 px: opening the canvas folds the sidebar away; ⌘B brings it
  back over the chat.
- Below 1024 px: one panel at a time. The canvas slides over the chat; the
  sidebar slides in from the left.
- Phone: Computers › Sessions › Session › Canvas, one screen each
  ([`phone.md`](phone.md)).

## Stage colour roles

Fifteen roles, named by job. Every value exists today except the stage.
Status colours have one meaning each: Live is running or done well, Attention
is "look at this" (Needs you, Plan, warnings), Error is failed.

| Role | Dark | Light | Today's token |
|---|---|---|---|
| Stage | #0B0907 | #E7E2D9 | new |
| Panel | #15110D | #FFFEFB | `--bg-page` / `--bg-card` |
| Raised | #1C1813 | #FBF9F5 | `--bg-card` / `--bg-input` |
| Wash | #2A2219 | #F0ECE4 | `--bg-key` |
| Selected | #372D22 | #F1EDE6 | `--color-fill-highlight` |
| Line | #2C231A | #E9E3D9 | `--color-border-subtle` |
| Line strong | #3A2F23 | #DCD4C6 | `--color-border` |
| Ink | #F5EBD8 | #1C1712 | `--color-text` |
| Ink 2 | #D3C5AD | #473D33 | `--color-text-2` |
| Muted | #AF9F85 | #6B5F51 | `--color-text-muted` |
| Primary | #F5EBD8 | #241E18 | `--bg-send` |
| Live | #7CC2F0 | #3B82C2 | `--accent-blue` |
| Done | #92E0B0 | #15573D | `--accent-green-text` |
| Attention | #FCC780 | #873E05 | `--accent-orange-text` |
| Error | #F0A598 | #991B1B | `--color-diff-del-text` |

Each status colour has a soft twin for chips and strips (today's `-soft`
tokens). Live text keeps to ink: Signal Blue is the logo and keyboard focus
only (`stray-blue` lint). Focus is the solid 2px outline in `--focus-outline`
([`foundations.md`](foundations.md) → Focus). Diff and syntax colours stay as
they are.

## Stage type

The system UI font and JetBrains Mono, as today. Weight and colour make
hierarchy; four sizes, a mono, and one display size for a number.

| Step | Size | Used for |
|---|---|---|
| Page title | 21.7 / 600 (`text-page-title`, the stat's size) | A Settings page's `h1`, a skill or connector editor's name |
| Title | 15 / 600 (`text-title`, the `text-sm` step) | Dialogs, canvas documents, a group heading on a Settings page |
| Stat | 21.7 / 600 (`text-stat`) | The one number a card is about: a Telemetry total, a sign-in code, a number to match |
| Interface | 13 | Rows, buttons, menus, tabs |
| Small | 12 | Times, counts, captions |
| Mono | 12.5 | Code, paths, commands, step rows |

On the phone each step follows the system text size. Upper case appears in one
place only: the captions inside an opened step.

## Stage shape and depth

Corners shrink as things nest: 16 panel and dialog, 14 menu, popover and the
composer, 12 a surface inside the canvas, 10 controls, rows, fields and step
boxes, pill for chips, send and switches. Spacing steps by 4: 4, 8, 12, 16, 20,
28. Depth: stage, panel, raised (inside a panel, no shadow), floating (menus,
dialogs, toasts, with a shadow). Motion keeps today's tokens
([`motion.md`](motion.md)).

## Stage icons and words

- Icons only on buttons that have no words: the sidebar header, +, send,
  Settings, close, the fold chevron, Copy. Tabs, menus, tool steps, the mode
  chip, file headers and file lists are text only.
- Words: **Build** and **Plan** for the modes; **session** (changed back from chat); **canvas** for the right
  panel; **Automations**; **Usage**.
- No em-dashes or en-dashes in UI text.

## Stage parts

Today's UI primitives merge into sixteen parts. Done so far: Button has the
four kinds and `pending`; Icon button (`ui/icon-button`), keys (`ui/kbd`),
Copy (`ui/copy-button`), the failed load (`ui/load-error`) and the status dot
(`ui/status-dot`) are one part each. Behaviour (keys, focus, touch
sizes of at least 44 on a phone) stays as today.

| Today in `web/src/components/ui/` | Becomes |
|---|---|
| button, close-button, topbar-action, long-press-button | Button (primary, secondary, quiet, danger) and Icon button |
| chip, model-name, goal-ring | Chip (the goal ring is cut) |
| tabs, segmented-control | Tabs (canvas) and Segmented (settings) |
| list-row, panel-row, meta-row, section-card, panel-section | Row and Group |
| dropdown, popover, context-menu, menu-styles | Menu |
| action-sheet, bottom-sheet | Sheet |
| dialog, confirm-dialog, app-overlay | Dialog |
| input, textarea, field, search-bar, inline-title-input | Field |
| switch, checkbox | Switch and Checkbox |
| callout, empty-state | Strip and Empty |
| tooltip, title-tooltip | Tooltip |
| skeleton | Skeleton |
| calendar, date-time-picker | Date picker |

## Stage keys

Seven keys to learn: ⌘K everything, ⌘J next session that needs you, ⌘↵ say yes
(⌘⇧↵ approve and keep going; Stop and send while a run goes), esc esc stop (the
first esc shows "esc again to stop" for two seconds), ⇧Tab Build or Plan, ⌘B
sidebar, ⌘1 to ⌘9 canvas tabs. Removed with split panes and the Tasks popover:
⌘\, ⌘⇧\, ⌃⌥ with an arrow, ⌘T. Every other key stays
([`keyboard.md`](keyboard.md)).
