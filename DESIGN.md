---
version: alpha
name: OpenAgentd Paper
description: >-
  Warm-paper design system for a local-first agent workspace. Light mode is
  canonical; dark mode is a tonal inversion. Dense, keyboard-driven, terminal-
  adjacent — an engineer's notebook rather than a SaaS dashboard.

colors:
  # ── Semantic roles (spec convention) ───────────────────────────────────────
  primary: "#2A231C"          # Bark — UI accent / ink
  secondary: "#6B5F51"        # Sepia — muted utility text
  tertiary: "#3B82C2"         # Signal Blue — the logo's running line and the agent's own marks (island)
  neutral: "#FBF9F5"          # Paper — page foundation

  # ── Surfaces ───────────────────────────────────────────────────────────────
  bg-page: "#FBF9F5"
  bg-sidebar: "#F5F2EC"
  bg-card: "#FFFEFB"
  bg-input: "#FBF9F5"
  bg-key: "#F0ECE4"           # "Keycap" — hover/press wash, header strips
  bg-send: "#241E18"          # Inverted ink pill (composer send)
  bg-tooltip: "#FFFEFB"       # Tooltip chip: a light card on paper, a raised warm tone in dark
  surface: "#FFFEFB"
  surface-2: "#F2EDE4"

  # ── Selection fills ────────────────────────────────────────────────────────
  fill-selected: "#D0C5B2"    # A chosen option or menu fill (a sand, 1.45:1 on the track)
  thumb: "#FFFEFB"            # The raised pill a chosen segment, tab or switch-like option sits on
  thumb-edge: "rgba(28, 23, 18, 0.11)"  # Its hairline edge (#6E604F under Increase contrast)
  on-selected: "#1C1712"
  fill-highlight: "#F1EDE6"   # Menu row under the pointer or keyboard (a lighter wash)
  on-highlight: "#1C1712"
  fill-key-hover: "#E6E0D5"   # A control on the keycap wash, hovered: half way to fill-selected
  fill-danger: "#F7DCD6"      # Highlighted destructive menu row
  on-danger: "#991B1B"
  switch-on: "#2A231C"        # A switch that is on: the accent, as a checked box

  # ── Borders ────────────────────────────────────────────────────────────────
  border-subtle: "#E9E3D9"
  border: "#DCD4C6"
  border-strong: "#B3A795"

  # ── Text ───────────────────────────────────────────────────────────────────
  on-surface: "#1C1712"       # Ink
  on-surface-2: "#473D33"
  on-surface-muted: "#6B5F51"
  on-surface-subtle: "#75685A" # AA floor against bg-page
  on-accent: "#FFFEFB"
  tooltip-text: "#1C1712"
  tooltip-border: "#D6CDBE"   # A hairline edge in both themes

  # ── Agent identity chips ───────────────────────────────────────────────────
  # Six hues at one weight: 3.6–4.1:1 on bg-page, so no agent reads louder.
  accent-blue: "#3B82C2"
  accent-green: "#368F5B"
  accent-green-soft: "#E2F2E5"
  accent-green-text: "#15573D"
  accent-orange: "#BF6F26"
  accent-orange-soft: "#FFF1D8"
  accent-orange-text: "#873E05"
  accent-pink: "#C65584"
  accent-purple: "#8569D0"
  accent-red: "#C9544A"

  # ── Semantic state ─────────────────────────────────────────────────────────
  success: "#368F5B"
  success-subtle: "#E2F2E5"
  warning: "#BF6F26"
  warning-subtle: "#FFF1D8"
  error: "#A71C24"
  error-subtle: "rgba(167, 28, 36, 0.08)"
  error-container: "#F4E7E4"  # error-subtle flattened over bg-page
  diff-add-text: "#166534"
  diff-add-bg: "rgba(22, 163, 74, 0.16)"
  diff-del-text: "#991B1B"
  diff-del-bg: "rgba(185, 28, 28, 0.14)"

  # ── Syntax highlighting ────────────────────────────────────────────────────
  syn-comment: "#6B5F51"
  syn-keyword: "#7A3B8F"
  syn-function: "#026F9E"
  syn-string: "#15702F"
  syn-number: "#8A5A00"
  syn-type: "#A04A07"
  syn-operator: "#473D33"

  # ── Chart markers ──────────────────────────────────────────────────────────
  # Eight series at least 45 RGB apart; mint is a teal so it parts from green.
  marker-blue: "#3B82C2"
  marker-mint: "#20858F"
  marker-orange: "#BF6F26"
  marker-pink: "#C65584"
  marker-yellow: "#8A8420"
  marker-violet: "#8569D0"

  # ── Utility ────────────────────────────────────────────────────────────────
  focus-ring: "#174A73"         # = focus-outline: one focus colour everywhere
  focus-outline: "#174A73"     # Solid keyboard-focus outline, 3:1 on every paper surface
  overlay: "rgba(26, 23, 20, 0.40)"

typography:
  stat:                       # The one display size: a number a card is about (text-stat; 20px Compact)
    fontFamily: System UI
    fontSize: 21.7px
    fontWeight: 600
    lineHeight: 1.4
  page-title:                 # A Settings page's h1 and an editor's name (text-page-title; the stat's size, for words)
    fontFamily: System UI
    fontSize: 21.7px
    fontWeight: 600
    lineHeight: 1.4
  title:                      # Dialogs, canvas documents, Settings section groups (design/redesign.md → Stage type)
    fontFamily: System UI
    fontSize: 15px
    fontWeight: 600
    lineHeight: 1.3
  heading:                    # A section title above its card
    fontFamily: System UI
    fontSize: 13px
    fontWeight: 600
    lineHeight: 1.35
  body-md:                    # text-sm: 15px at Default, 14px Compact, 16px Large
    fontFamily: System UI
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.55
  body-sm:                    # 13px at Default, 12px Compact, 14px Large
    fontFamily: System UI
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
  label-md:                   # Labels are regular: weight 600 is for titles only
    fontFamily: System UI
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.4
  label-sm:
    fontFamily: System UI
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.35
  label-caps:
    fontFamily: System UI
    fontSize: 11px
    fontWeight: 600
    lineHeight: 1
    letterSpacing: 0.05em
  meta:                       # 12px at Default/Large, 11px at Compact
    fontFamily: System UI
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.4
  code-md:
    fontFamily: JetBrains Mono Variable
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.6
  code-sm:
    fontFamily: JetBrains Mono Variable
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.5

rounded:
  none: 0px
  xs: 4px
  md: 8px
  lg: 12px
  xl: 16px
  control: 10px               # Stage shape: buttons, rows, fields, segmented tracks, strips
  surface: 12px               # A card or surface inside a panel
  menu: 14px                  # Menus, popovers, toasts, action sheets
  panel: 16px                 # Stage panels, dialogs, overlays
  composer: 14px              # The composer: a menu's corner on the page's largest field
  full: 9999px

spacing:
  base: 4px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  2xl: 32px
  gutter: 8px
  card-padding: 12px
  app-header: 36px
  tab-bar: 37px
  toolbar: 32px
  list-row: 28px
  mac-traffic-inset: 82px
  content-max: 768px
  overlay-max: 860px
  palette-max: 600px

components:
  # Controls carry no border: fills tell them apart. Four kinds and a link
  # (design/redesign.md → Stage parts); corners from the Stage shape.
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-accent}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
    height: 36px
    padding: 12px
  button-secondary:
    backgroundColor: "{colors.bg-key}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
    height: 36px
    padding: 12px
  button-secondary-hover:     # Half way to a chosen fill; a press steps on to border-subtle
    backgroundColor: "{colors.fill-key-hover}"
  button-quiet:               # Text only; hovers to the quiet wash (--color-fill-hover, bg-key at 60%)
    backgroundColor: "{colors.bg-page}"
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
  button-danger:
    backgroundColor: "{colors.error-container}"
    textColor: "{colors.error}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
  button-link:
    backgroundColor: "{colors.bg-card}"
    textColor: "{colors.on-surface}"   # ink, underlined in border-strong
    typography: "{typography.body-sm}"
  button-xs:
    typography: "{typography.label-sm}"
    rounded: "{rounded.md}"
    height: 24px
    padding: 8px
  button-sm:
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
    height: 32px
    padding: 10px
  icon-button:                # One glyph, no words (ui/icon-button): 28px, 24 in a row, 32 in a bar
    textColor: "{colors.on-surface-muted}"
    rounded: "{rounded.control}"
    size: 28px
  button-send:
    backgroundColor: "{colors.bg-send}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.full}"
    size: 32px
  menu-panel:                 # One hairline frame; nothing inside has a border
    backgroundColor: "{colors.bg-card}"
    borderColor: "{colors.border-subtle}"
    rounded: "{rounded.menu}"
    padding: 4px
  menu-item:                  # Text only: no icon, a key at the end when one is wired
    textColor: "{colors.on-surface-2}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
    height: 28px
    padding: 8px
  menu-item-highlighted:      # Pointer or keyboard: filled edge to edge with the highlight wash
    backgroundColor: "{colors.fill-highlight}"
    textColor: "{colors.on-highlight}"
  segmented-control:          # No border; the 3px inset (2px on sm) is the room the thumb sits in
    backgroundColor: "{colors.bg-key}"
    rounded: "{rounded.control}"
    padding: 3px
  segmented-item-active:      # On the thumb: a 1px thumb-edge ring and a short shadow, concentric with the track
    backgroundColor: "{colors.thumb}"
    textColor: "{colors.on-surface}"
    rounded: 7px
  switch-off:                 # border-strong in both themes
    backgroundColor: "{colors.border-strong}"
    rounded: "{rounded.full}"
  switch-on:
    backgroundColor: "{colors.switch-on}"
    rounded: "{rounded.full}"
  input:
    backgroundColor: "{colors.bg-input}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
    padding: 10px
  input-focus:
    backgroundColor: "{colors.bg-input}"
    textColor: "{colors.on-surface}"
  card:
    backgroundColor: "{colors.bg-card}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.surface}"
    padding: 12px
  card-header:                # Dense variant only (data surfaces such as Usage)
    backgroundColor: "{colors.bg-key}"
    textColor: "{colors.on-surface-muted}"
    typography: "{typography.meta}"
    padding: 8px
  panel-section-title:        # Heading above a panel card (PanelSection)
    textColor: "{colors.on-surface}"
    typography: "{typography.heading}"
  panel-card:
    backgroundColor: "{colors.bg-card}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.surface}"
    padding: 16px
  panel-row:                  # Label left, control right (PanelRow)
    textColor: "{colors.on-surface}"
    typography: "{typography.body-sm}"
    height: 56px
    padding: 16px
  field-label:
    textColor: "{colors.on-surface}"
    typography: "{typography.label-md}"
  sidebar-item:
    backgroundColor: "{colors.bg-sidebar}"
    textColor: "{colors.on-surface-2}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
    height: 28px
  chip:                       # Neutral; the state tones swap the pair
    backgroundColor: "{colors.bg-key}"
    textColor: "{colors.on-surface-2}"
    typography: "{typography.meta}"
    rounded: "{rounded.full}"
    padding: 8px
  chip-success:
    backgroundColor: "{colors.success-subtle}"
    textColor: "{colors.accent-green-text}"
    typography: "{typography.meta}"
    rounded: "{rounded.full}"
  chip-warning:
    backgroundColor: "{colors.warning-subtle}"
    textColor: "{colors.accent-orange-text}"
    typography: "{typography.meta}"
    rounded: "{rounded.full}"
  callout-warning:            # Callout and LoadError strips; other tones swap the semantic pair
    backgroundColor: "{colors.warning-subtle}"
    textColor: "{colors.accent-orange-text}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.control}"
    padding: 12px
  code-block:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.code-md}"
    rounded: "{rounded.control}"
    padding: 12px
  dialog:
    backgroundColor: "{colors.bg-card}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.panel}"
    padding: 16px
  overlay-modal:
    backgroundColor: "{colors.bg-page}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.panel}"
    width: 860px
  tooltip:
    backgroundColor: "{colors.bg-tooltip}"
    textColor: "{colors.tooltip-text}"
    borderColor: "{colors.tooltip-border}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.md}"
    padding: 8px
---

# OpenAgentd Paper

## Overview

OpenAgentd is a local-first workspace where developers run, watch, and steer
coding agents. The UI competes for attention with a terminal and an editor, so
it is built to be **read quickly and operated by keyboard** — dense, quiet, and
mostly out of the way.

The visual metaphor is **warm paper**. Surfaces are unbleached cream rather than
white; ink is warm near-black rather than pure black; borders are visible hairlines
rather than shadows. The result reads like an engineer's notebook or a well-set
technical manual — calm enough to sit behind long-running work without fatigue,
and distinctly *not* a generic SaaS dashboard.

Three deliberate tensions define the personality:

- **Dense, not cramped.** Default UI text is 13px and rows are 28–36px tall. The
  system earns that density with a strict 11px legibility floor and generous
  horizontal padding. Working surfaces (transcript, sidebar, canvas,
  Usage) stay dense; management surfaces (Settings, Automations,
  Keyboard shortcuts, the Computers dialog) keep the same type
  scale but trade height for room to breathe.
- **Flat, not sterile.** Hierarchy comes from tonal steps and hairline borders,
  never from drop shadows. Only true overlays cast a shadow.
- **Technical, not sterile.** The host OS's UI font handles interface text and
  headings, while JetBrains Mono distinguishes code and terminal-adjacent content.

Light mode is canonical. Dark mode is a tonal inversion of the same paper, not a
separate identity.

**Three rules decide what is on screen.** There is no separate simple mode;
each rule extends something every surface already does.

- **Where you are decides.** Chat, a folder without Git and a Git repository
  each offer only what they can use. A view, menu item or command that could
  only explain why it does not apply here (a Changes view outside Git,
  "Create worktree…" in a plain folder, `/init` in Chat) is not shown.
- **One Detail setting: Simple or Full** (Settings → Session view → Detail). A
  new install starts in Simple. Full is the app as this document describes
  it. Simple folds each turn's work into one row and words the numbers
  around the chat: the phone's run line says "Working · 3:12", a retry
  reads as a sentence, the Result tab spells its turns and time and drops
  tokens, and an automation shows its schedule in words. The context ring shows from
  the first message in both, since hiding it hid Summarize now and the
  session's cost. Nothing else forks on it: the line under a reply, Turn details,
  the working row, cards and every control are the same in both.
- **Empty things take no room.** A heading with nothing under it, or a row
  that says "turn on X to change this", does not show until it can be used.
  The first of anything is created from the palette, a "+" or the agent.

## Map

The rules are in chapters under [`design/`](design/). Read this page, then the
chapter for what you change. Do not load every chapter.

| You are changing | Read |
|---|---|
| A colour, a type step, a radius, a shadow or a layer | [`design/foundations.md`](design/foundations.md) |
| Spacing, fixed sizes, safe areas, or the desktop stage (sidebar, chat, canvas) | [`design/layout.md`](design/layout.md) |
| Anything that moves, fades or resizes | [`design/motion.md`](design/motion.md) |
| A button, input, menu, tab, chip, badge, status, date, dialog or overlay, and the twelve numbered rules every screen follows | [`design/rulebook.md`](design/rulebook.md) |
| The transcript (tool rows, cards, the turn footer), the composer and its run controls, or a bottom sheet | [`design/chat.md`](design/chat.md) |
| The sidebar, the header, notices or the command palette | [`design/navigation.md`](design/navigation.md) |
| Settings, a management panel, Automations or the web preview, and the wording rules | [`design/panels.md`](design/panels.md) |
| The phone layout, the iOS or Android app, or anything touched by a finger (the touch sizes are `Phone scale` in the rulebook) | [`design/phone.md`](design/phone.md) |
| The desktop app's window, title bar, tray, notch or notifications, and what each OS draws itself | [`design/desktop.md`](design/desktop.md) |
| Where keyboard focus goes | [`design/keyboard.md`](design/keyboard.md) |
| The logo or app icon | [`design/brand.md`](design/brand.md) |
| The Stage design: panels on a stage, colour roles, type and shape scales, parts, icons, words and keys | [`design/redesign.md`](design/redesign.md) |

A UI change that a phone can show also reads `design/phone.md`: the phone
rules apply to every screen.

**Citing a rule.** Code and tests cite a rule by name, as `DESIGN.md → Motion`
or `DESIGN.md → Rulebook 4`. The name is a heading in this file or a chapter,
or the bold name that opens a bullet. A citation may give only the first words
of the name. Find it with
`grep -rniE '^#+ .*motion' DESIGN.md design/`. `make verify-docs` fails on a
citation that names nothing, so rename a rule and its citations together.

## Do's and Don'ts

**Color**

- Do let content carry the color; keep chrome in the neutral ramp.
- Do keep blue for the logo (`tertiary`, Signal Blue) and keyboard focus
  (`focus-outline`, a deeper blue) only, and
  `bg-send` as the only inverted surface. A chosen segment or tab sits on the
  `thumb`, and other selections fill with `fill-selected`, never the
  accent: in dark mode the accent is near-white.
- Don't introduce a new hue for emphasis — step the surface ramp or the text
  ramp instead.
- Don't reuse agent identity hues to mean semantic state, or vice versa.
- Don't use pure `#FFFFFF` or `#000000` anywhere. Every neutral is warm.

**Typography**

- Do treat `body-sm` (13px at Default) as the default UI size, not an exception.
- Do use `code-md` / `code-sm` for anything copyable or column-scannable — paths,
  IDs, token counts, diffs.
- Don't render UI text below 11px; the floor is enforced in CSS, so specifying
  9–10px only creates a mismatch between the class name and the result.
- Do size reading text (messages, labels, controls) with the rem scale so it
  follows Dynamic Type on iOS; keep px sizes for dense metadata only.
- Don't stack more than two font weights in one view: 600 for titles, 400 for
  everything else; label and hint differ by colour. A phone's large title is
  600 too.

**Layout & depth**

- Do author mobile-first, then add `md:` and up.
- Do apply safe-area insets on every outermost shell and overlay.
- Don't add a drop shadow to a non-floating element — step the surface or add a
  hairline border.
- Don't mix radius families in one view: corners shrink as things nest
  (panel 16, menu 14, surface 12, control 10, a pill for chips); a pill
  inside a `rounded-surface` card is correct, a `rounded-panel` box
  inside a `rounded-surface` card is not. Nothing is rounder than a panel (lint:
  `off-scale-radius`).
- Don't let the document scroll. Internal regions own scrolling.
- Do put a section's title above its card on management surfaces; keep
  header strips (sentence case) for dense data surfaces.
- Don't nest a bordered card inside another card. Use rows or a hairline.

**Interaction**

- Do keep every interactive element reachable and visibly focused: one solid
  2px outline in `focus-outline` on every control (index.css), never a second
  ring of the component's own.
- Do keep hover/press feedback on `instant` (80ms) so dense UI feels immediate.
- Don't animate layout with `transform` — the animation library owns that
  property.
- Don't drop below WCAG AA: 4.5:1 for text, 3:1 for large text and UI boundaries.
