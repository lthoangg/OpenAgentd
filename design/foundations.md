# Design: colour, type, shape and depth

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Colors

The palette is a warm neutral ramp — cream through sepia to ink — with color
reserved almost entirely for *meaning*. Nothing is decorative.

- **Primary (#2A231C) — "Bark."** The UI accent. Warm dark brown-grey used for
  emphasis, selected states, and the inverted send action. Deliberately near-ink
  rather than a saturated brand hue: the loudest thing on screen should be the
  user's content, not the chrome.
- **Secondary (#6B5F51) — "Sepia."** Utility text: metadata, timestamps,
  placeholders, inactive labels. Passes AA on every paper surface.
- **Tertiary (#3B82C2) — "Signal Blue."** The logo's running line, and in
  a deeper tone (`focus-outline`) keyboard focus, nothing else. Blue is used for the focus ring instead of
  Bark because a near-ink ring reads as a hard rectangle rather than an
  affordance. Links and file names are ink with a `border-strong` underline;
  info chips and callouts are ink on the keycap wash; checked boxes, radios
  and switches fill with the accent (Bark on paper, cream on dark); text
  selection takes `fill-selected`; hover, drag, drop and open states use the
  warm ramp. Data keeps its own hues (syntax, charts, terminal colours).
  Lint: `stray-blue`, `focus-colour-off-focus`.
- **Neutral (#FBF9F5) — "Paper."** The page foundation. Warmer and softer than
  white, which keeps long agent transcripts comfortable.

### Surface ramp

Surfaces step tonally, not by elevation. Cards sit *lighter* than the page.
There are eight neutral grounds and no near twins; `token-pairs.test.ts` fails
on a ninth:

| Ground | What sits on it |
|---|---|
| `bg-stage` | The window behind the panels |
| `bg-sidebar` | Recessed rails: page lists, tab strips |
| `bg-page` | The page, text fields, code and output |
| `bg-card` | Cards, menus, dialogs, tooltips (the wash in dark), the terminal in dark |
| `bg-key` | The wash: the open row, a default button, the menu row under the pointer. At 60% it is `fill-hover` |
| `fill-key-hover` | A control on the wash, hovered |
| `fill-selected` | A chosen option |
| `primary` | The one inverted surface: send, and a view's one main button |

### Selection fills

A chosen segment, tab or question option fills with `fill-selected` and sets
its text in `on-selected`; a tooltip is a
`bg-card` chip, as a menu is (`bg-key` in dark). The fills read **at a glance** but stay calm: a tone
1.4–1.8:1 off the track and the menu, with the normal text colour on it, as a
native segmented control marks its choice (a 1.2:1 step left Light / Dark /
System looking unchosen). Paper stays light: a sand fill (`#D0C5B2`, 1.45:1
on the keycap track) with ink, a pale rose for a destructive row, and a light
tooltip card with a hairline edge; no Bark blocks. Dark is **not** the
near-white accent (a cream block on a dark window glows brighter than the
words around it) but a raised warm tone (`#4A3C2E`, 1.47:1 on its track).
Text on a chosen fill is always `on-selected`: muted text falls under AA
there. Increase contrast lifts both fills to 3:1 against the track (Bark in
light). `token-pairs.test.ts` holds the range and keeps light
fills light and dark fills well below the text tone, and the lint
(`accent-selection-fill`) stops a selection reaching for the accent.

The menu row under the pointer or the keyboard takes `fill-highlight` with
`on-highlight`: a wash softer than a chosen segment (1.12–1.35:1 on the menu;
the keycap wash in both themes), as a native list's hover, because it
follows every pointer move and a sand block would darken each row it crosses.
The ✓ marks the chosen row, not the fill. Increase contrast lifts it to 3:1
like the other fills.

A control resting on the keycap wash (a default or subtle button, a chip, a
question's unchosen option, a copy button on a code block) hovers to
`fill-key-hover`, half way between `bg-key` and `fill-selected` (`#E6E0D5` on
paper, `#332A20` on dark), never to a border tone: the border sand is as dark
as the chosen fill, so a hovered option looked picked. A press steps on to the
border tone. Lint: `border-tone-hover`.

### Agent identity chips

Each concurrent agent gets a stable identity color from a six-hue set (blue,
green, orange, pink, purple, red). Every hue ships as a triplet: a **solid**
(dot, border), a **soft** container, and a **text** tone tuned for AA against
that container. Identity hues carry no semantic weight — blue does not mean
"info" when it appears on an agent chip.

### Semantic state

`success` / `warning` / `error` intentionally reuse the chip palette so the
total number of hues in the system stays small; `info` (running, starting,
notices) is quiet, `on-surface-muted` on the keycap wash, so only real states
carry a hue. Diff and syntax colors are
separate scales tuned for dense monospace reading.

### Dark mode

Dark mode keeps the ramp's *ordering* — the sidebar below the page, cards above
it — shifted into brown-black rather than blue-black. It is not an inversion of
the tones: `bg-sidebar` stays the recessed rail on both sides, so cards inside
the sidebar and the dock remain distinguishable from their container.
Front-matter tokens carry the canonical light values; substitute these when
`color-scheme: dark`:

| Token | Light | Dark |
|---|---|---|
| `bg-page` | `#FBF9F5` | `#15110D` |
| `bg-sidebar` | `#F5F2EC` | `#110D0A` |
| `bg-card` | `#FFFEFB` | `#1C1813` |
| `bg-key` | `#F0ECE4` | `#2A2219` |
| `fill-selected` / `on-selected` | `#D0C5B2` / `#1C1712` | `#4A3C2E` / `#F5EBD8` |
| `fill-highlight` / `on-highlight` (menu row under pointer or keyboard) | `#F0ECE4` / `#1C1712` | `#2A2219` / `#F5EBD8` |
| `fill-key-hover` (keycap control, hovered) | `#E6E0D5` | `#332A20` |
| `fill-hover` (a quiet control or row, hovered: `bg-key` at 60%; full `bg-key` under Increase contrast) | `bg-key` 60% | `bg-key` 60% |
| `fill-danger` / `on-danger` (highlighted destructive row) | `#F7DCD6` / `#991B1B` | `#6B2724` / `#F5EBD8` |
| `switch-on` | `#2A231C` (accent; white thumb) | `#F5EBD8` (accent; near-black thumb) |
| `border-subtle` / `border` / `border-strong` | `#E9E3D9` / `#DCD4C6` / `#B3A795` | `#2C231A` / `#3A2F23` / `#6A5640` |
| `on-surface` | `#1C1712` | `#F5EBD8` |
| `on-surface-muted` | `#6B5F51` | `#AF9F85` |
| `primary` (accent) | `#2A231C` | `#F5EBD8` |
| `logo-signal` (Signal Blue: the logo's running line, the island) | `#3B82C2` | `#7CC2F0` |
| `accent-blue` | `#3B82C2` | `#7CC2F0` |
| `focus-ring` (= `focus-outline`) | `#174A73` | `#9DD0F5` |
| `accent-green` (solid / soft / text) | `#368F5B` / `#E2F2E5` / `#15573D` | `#5DC487` / `#1F3A2A` / `#92E0B0` |
| `accent-orange` (solid / soft / text) | `#BF6F26` / `#FFF1D8` / `#873E05` | `#FDB75D` / `#3D2D14` / `#FCC780` |
| `accent-pink` / `accent-purple` / `accent-red` | `#C65584` / `#8569D0` / `#C9544A` | `#E58AB0` / `#B9A0E0` / `#E8806F` |
| `diff-add` (bg / text) | `rgba(22, 163, 74, 0.16)` / `#166534` | `rgba(16, 185, 129, 0.10)` / `#9BD8A8` |
| `diff-del` (bg / text) | `rgba(185, 28, 28, 0.14)` / `#991B1B` | `rgba(239, 68, 68, 0.10)` / `#F0A598` |
| `error` | `#A71C24` | `#E8806F` (= `accent-red`) |
| `overlay` | `rgba(26,23,20,.40)` | `#0B090799` (the Stage, never pure black) |

The six agent hues sit at one weight: 3.6–4.1:1 on the light page, so no
agent reads louder than another (`styles/token-pairs.test.ts` holds them to
3.4–4.3:1). Agent and syntax hues brighten and desaturate in dark mode (e.g.
`accent-blue` `#3B82C2` → `#7CC2F0`); soft containers become deep tints of the
same hue. Error is one red family: `accent-red` in dark, a deeper `#A71C24` in
light so words in it reach AA. Shadows and scrims are tinted with ink, never
pure black. The eight chart series stay at least 45 RGB apart; `marker-mint` is
a teal (`#20858F`) and `marker-yellow` an olive (`#8A8420`) for that reason.

### Contrast with the palette we have

Every text-on-surface pair reaches WCAG AA, and every state a control shows
(chosen, on, checked, focused) reaches 3:1 (WCAG 1.4.11, 2.4.13). WCAG 2
overstates contrast near black, so dark text is also set by eye with APCA:
ink reads Lc 95 and muted Lc 51 on the dark page, in line with GitHub, Material
and macOS secondary text (Lc 45–50); the old Lc 40 looked dim at 12px. `styles/token-pairs.test.ts` measures
each pair in both themes, and the lint enforces the rules below:

- **Two text colours.** Ink (`on-surface`) is what you read: names, prose,
  output, values. Muted (`on-surface-muted`) is the rest: times, units, labels,
  descriptions, chips, placeholders. There is no third; weight and size make
  any further difference. A theme file may still set `--color-text-2` and
  `--color-text-subtle`, which older builds used; nothing reads them.
- **Text in a hue uses its `-text` tone**, never the solid (`accent-green`
  is for dots and fills; `accent-green-text` for words). In light mode, status
  dots use the `-text` tone too, so a 6px dot still reads at 3:1 (lint:
  `solid-hue-text`, `solid-hue-dot`).
- **Never fade words with opacity.** A text tone at partial alpha or under
  `opacity-*` drops under AA (muted at 60% is 2.5:1): use muted
  instead. Disabled controls, decorative icons and a dragged ghost are
  the exceptions (lint: `dimmed-text`, `opacity-on-text`). Data graphics
  (Telemetry bars, chart markers) stay solid, 3:1 on the card.
- **Checkbox and radio** strokes are 1.5px `on-surface-muted`.
- **Switch off** is a solid `border-strong` track without a border in both
  themes (2.25:1 on paper, 2.5:1 on a dark card; the lighter `border` tone
  left it at 1.5:1, its thumb lost in it); with the OS's Increase contrast
  setting it darkens to 5.6:1, and a switch always carries a text label.
- **Keyboard focus** is 3:1 on every surface, a chosen segment included: one
  colour, `focus-outline` (`#174A73` light, `#9DD0F5` dark; `#5AA8E2` was
  2.4:1 on paper). `focus-ring` is the same value under its older name, used
  by the tray and island. The logo has its own blue, `#3B82C2`, 3.9:1 on paper.
- **Terminal** output is whatever programs print (ANSI black is the dark
  background), so xterm's `minimumContrastRatio` (4.5) lifts any colour under
  AA against its cell, as VS Code does.
- **Increase contrast** (`prefers-contrast: more`, `styles/tokens.css`)
  darkens every border and secondary text one step.

## Typography

Two faces, each with a non-overlapping job:

- **The system UI font** — all interface text and prose: SF Pro on macOS and
  iOS, Segoe UI Variable on Windows, Roboto on Android, the desktop's own face
  on Linux (`--font-ui` in `styles/tokens.css`). WebKitGTK does not give
  `system-ui` the desktop's face, so the Linux app reads GTK's and puts it
  first (`--font-desktop`, `public/theme-init.js`). The app reads like the
  other apps on the same machine; nothing is bundled.
- **JetBrains Mono Variable** — code, diffs, terminal output, file paths, token
  counts, IDs and `provider:model` names. Anything a user might copy, compare
  character-by-character, or scan as a column.

### The scale

Sizes are rem and follow the **Text size** setting (Settings → Appearance:
Compact · Default · Large), stored per device and applied before first paint
(`data-text-size` on `<html>`, the `--oa-text-*` steps in `index.css`). Text size
scales type only; spacing and hit areas stay put. On iOS, Dynamic Type
multiplies on top.

| Token | Compact | Default | Large | Used for |
|---|---|---|---|---|
| `text-xs` / `body-sm` | 12px | 13px | 14px | buttons, inputs, rows, menus |
| `text-meta` / `label-sm` | 11px | 12px | 13px | timestamps, counts, captions |
| `text-code` / `code-lg` | 13px | 14px | 15px | code-editing fields |
| `text-sm` / `body-md` | 14px | 15px | 16px | reading passages, prose |

`body-sm` is the workhorse — the default for buttons, inputs, rows, and menus,
not a "small" variant. **11px exists only as Compact meta**; content never goes
below 12px at Default. Never write `text-[Npx]`: the lint (`px-text`) rejects it
because a pixel size ignores the Text size setting.

**The floor is 11px.** Text that does a job (labels, hints, keys, errors) is
never smaller, at any text size or screen width, the phone's narrow Compact
step included. `design-lint` (`text-floor`) fails on a smaller size written
as a class, a font size or a text-size variable; only the connector monogram,
a mark drawn in letters, sits under it.

`label-caps` (11px, 600, +0.05em, uppercase) marks one thing, the captions
inside an opened tool step (redesign → Stage type); `design-lint`
(`upper-case-label`) holds it there. Every other label is sentence case:
section titles use `text-xs` semibold (13px, `TEXT.title` in
`ui/panel-tokens.ts`), and dense card headers, code-block languages and
table heads use `text-meta` or `text-xs` in the muted colour.

`text-code` (`code-lg`, 14px mono at Default, `leading-relaxed`) is the step of
code-editing textareas, where `code-md` is too dense for long passages. Code in
a reply is 13px beside 15px prose; tool output, diffs and file views stay on
`code-md` / `code-sm`. Code is drawn character by character: no ligatures.

#### Icons

**Icons** (lucide) have two sizes: 12px for arrows, checks and spinners, and
for anything beside 12px text (a count chip, the note under a step), and 16px
for the rest. A phone's bars and an empty state use
20px (Rulebook 4; the `icon-off-scale` lint holds it). `index.css` draws every
icon with the same 1.35px line, whatever its size (`icon-stroke`).

## Shapes

The shape language is **flexible softness**, set by the Stage shape
([`redesign.md`](redesign.md) → Stage shape and depth): corners shrink as
things nest, so a part inside another always has the smaller corner.

- `panel` (16px) — stage panels, dialogs and every `AppOverlay`.
- `menu` (14px) — menus, popovers, the command palette, toasts, action sheets.
- `surface` (12px) — a card or surface inside a panel: settings groups, empty
  states, canvas cards, the phone's grouped lists.
- `control` (10px) — buttons, icon buttons, rows, fields, segmented tracks,
  strips (Callout, LoadError) and menu rows.
- `md` (8px) — 24px controls (`xs` buttons, row actions), tooltips.
- `xs` (4px) — keycaps and checkboxes. There is no 6px corner
  (lint: `off-scale-radius`).
- `full` — pills only: every chip, switches, the send button, avatars.
- `composer` (14px) — the composer only: the menu's corner. Nothing is
  rounder than a panel; `rounded-2xl` and up build nothing.

Write corners with these tokens (`rounded-control`, `rounded-surface`,
`rounded-menu`, `rounded-panel`); the `px-radius` lint refuses
`rounded-[7px]`.

## Elevation & Depth

Depth is **tonal, not shadowed.** Hierarchy is expressed in this order:

1. **Surface step** — move one level along the surface ramp.
2. **Hairline border** — a crisp 1px `border` or `border-subtle`.
3. **Text tone** — demote content by setting it in muted.
4. **Shadow** — last resort.

Only genuinely floating layers (modals, popovers, dropdowns, toasts, drawers,
tooltips) use `shadow-depth` — written `shadow-(--shadow-depth)`, never a
Tailwind `shadow-sm/md/lg` step — and it stays soft: `0 1px 2px rgba(0,0,0,.04),
0 2px 8px rgba(0,0,0,.05)` in light, roughly 6× stronger in dark where tonal
steps read weakly. In-flow cards (code blocks, tool calls, section cards) and
buttons never cast one, at rest or on hover.

Modal and drawer scrims are `bg-(--color-overlay)` with no blur; popovers do not
dim the page. The media lightbox is the one darker stage.

### Stacking

**Stacking** uses a short layer scale: 0 to 2 order inside one block (a sticky
line-number gutter, a sticky group header, the calendar's range ends), 10
in-block controls, 20 a panel's chrome over its content (find bars, anchored
comment boxes, the save bar, resize handles, the overlaid dock), 30 drawer
scrims and the desktop drawer, 40 drawers and overlay scrims, 50 overlays and
dialogs, 60 toasts and floating notices (and dialogs opened from them), 70
menus, dropdowns and popovers, 80 what stays above everything in the window (its
caption buttons, the QR scanner), 9999 tooltips. Menus render into
`document.body` (`ContextMenu`, `Dropdown`, `Popover`), never inside the panel
that opened them, whose own layer would cap theirs. Write numeric layers as
`z-60`, not `z-[60]`.

Two values sit between two layers on purpose, each for one element: 11 the
pinned fold header (over in-block controls, under a panel's chrome) and 25
the desktop drawer's backdrop (over a panel's chrome, under the drawer).
`design-lint` refuses any other number, and these two outside their own files.

### One menu at a time

**One menu at a time**, as in a native app. Menus, dropdowns, popovers and
the desktop sidebar drawer are transient layers
(`lib/keyboard/layers.ts`): anything that opens over the app (another menu,
a dialog, Settings, the palette) closes them, unless it opened from inside one
(`KeyLayerScope` marks a layer's content, through portals); an app shortcut
closes them as a key equivalent closes a native menu; and so does a click
into a preview page or an MCP app's frame. Dialogs and overlays are never
closed this way.

### Focus

Keyboard focus is one solid 2px outline in `--focus-outline` (`#174A73` in
light mode, `#9DD0F5` in dark mode), with a 2px offset, drawn by index.css on
every button, link, select, checkbox, radio and `[tabindex]`. A component never
draws a focus ring of its own on top (lint: `focus-ring-class`); two rings in
two blues was the old state. Nor does it set the outline colour (lint:
`focus-colour-class`): the global rule overrides it. A control drawn flush
in a parent that clips (a segment in its track, a tab in its strip, a menu,
palette or list row in a scroller, the header's 32px
buttons) insets the outline 2px instead, so it is never cut to a stray bar:
`focus-visible:ring-inset` (or `data-focus-ring="inset"`) does both, and
`styles/focus-ring.test.ts` holds the rule. Tab in a modal stays in it,
wrapping at the last control Tab reaches. In the desktop app the
ring follows keyboard navigation only (Tab, F6; `lib/desktop-shell.ts`):
Escape, shortcuts and typing never draw it. Text fields mark focus with
their edge stepping to `on-surface-muted` (3:1 or more), never a blue glow
(lint: `blue-field-focus`). Focus is never removed without an equally visible
replacement.
