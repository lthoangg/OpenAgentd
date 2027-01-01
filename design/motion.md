# Design: motion

Part of the design system. [`DESIGN.md`](../DESIGN.md) holds the tokens and the map of chapters.

## Motion

Motion is functional: it explains where something came from, then gets out of
the way.

### Durations

| Token | Duration | Use |
|---|---|---|
| `instant` | 80ms | Hover, press, color change |
| `fast` | 150ms | Tooltips, chips, small reveals |
| `base` | 240ms | Panels, dropdowns, most transitions |
| `slow` | 400ms | Full-screen overlays, route changes |
| `glacial` | 800ms | Ambient/looping, and the one-time reveal of text the agent wrote (an automated session title) |
| `linger` | 2000ms | Attention washes: a tint that holds, then drains (the sidebar row of a freshly titled session) |
| `drift` | 20000ms | One cycle of a theme's drifting gradient wash (a theme file's `effects.wash.drift`), slow enough not to draw the eye |

### Easings

Easings: `ease-out` `cubic-bezier(.16,1,.3,1)` for entrances, `ease-in-out`
`cubic-bezier(.4,0,.2,1)` for state changes, `ease-spring-soft`
`cubic-bezier(.34,1.2,.64,1)` and `ease-spring-snappy`
`cubic-bezier(.22,1.4,.36,1)` for gestural affordances, `ease-sheet`
`cubic-bezier(.32,.72,0,1)` for sheets and anything settling after a drag.
TypeScript reads the same values from `lib/motion.ts` (`DURATIONS_S`,
`EASINGS`); `motion.test.ts` keeps the two in step.

### Rules

The animation library owns the CSS `transform` property. Never use `transform`
for layout (no `translateX(-50%)` centering) — center fixed elements with
`margin: auto` against `left: 0; right: 0`.

**Rules.** `design-lint.test.ts` enforces the first four.

#### What design-lint enforces

- **Tokens only.** Write `duration-(--motion-*)` and `ease-(--ease-*)`, never
  `duration-200`, Tailwind's `ease-out`, a literal `cubic-bezier(`, or a bare
  `duration: 0.2`.
- **Name the properties.** Use `transition-colors`, `-opacity` or `-transform`,
  never `transition-all`. Buttons change colour only, at `instant`: the theme
  pins Tailwind's default transition to `instant` / `ease-in-out`, so a bare
  `transition-colors` is already right. A fold, slide or fade names its own
  `duration-(--motion-*)`.
- **Exit timers match their animation.** `useDeferredUnmount(open, DURATIONS_S.fast * 1000)`
  pairs with `duration-(--motion-fast)`. A bare number drifts.
- **Don't animate layout.** Width, height, inset, margin and padding re-lay-out
  every frame. Progress fills slide with `translate` inside a clipping track,
  and folds use `ui/collapsible` (grid rows at `base`, `inert` when closed).
  The exceptions: the pill ↔ card morph of a fixed notice; the command
  palette's and a dialog's height following their content at `fast`
  (`hooks/useHeightGlide`, one clipped box, so the card's edge never jumps
  per key); a switch thumb widening while pressed (a 16px box); the
  palette's one highlight pill gliding between rows; and a stage panel's
  column showing or hiding (below), whose panel keeps its width so only the
  chat beside it relayouts.

#### Openings, entrances and gestures

- **Everything that opens also closes, and can change its mind.** Popovers,
  menus and suggestion lists grow in at `base` (`fast` for small lists) from
  their anchor (`origin-*`), on the Web Animations API
  (`ui/_use-presence-motion`): reopening one mid-close turns back from where
  it is, never restarting from 0. The context menu fades out at `fast` when
  dismissed by pointer, but closes instantly on Escape or Tab so the next key
  lands where focus went. A chosen row blinks once (~60ms) before the menu
  acts (`ui/menu/_menu-blink`).
- **Things come from where they started.** The lightbox grows out of the
  thumbnail that opened it and shrinks back into it (`lib/lightbox-zoom`);
  desktop overlays settle in at `base` (`ease-out`, from scale .96). On a
  phone a full-screen overlay is a sheet: it rises from the bottom on
  `ease-sheet` and drags down to close.
- **Gestures keep the hand's speed.** A phone drawer follows the finger by
  direct DOM writes (`lib/drawer-motion`, no React state per move) and, on
  release, settles on a critically damped spring seeded with the release
  velocity. It stops hard at both edges: no rubber band, no overshoot. Sheets
  close the same way. A long-pressed row lifts (`scale-[0.98]`) while held.

#### Lists and replacements

- **Lists move, not cut.** Reordered rows and dock tabs slide with FLIP
  (`hooks/useFlipReorder`, vertical or horizontal) from where they are drawn;
  a new tab fades in; a dragged tab lifts (scale 1.02 and a shadow) and lands
  on a spring. Session rows fold one by one (`ui/collapsible`). A canvas tab
  never animates its size (terminals and previews would relayout each
  frame).
- **Replacing in place.** An icon that changes with state (Copy → ✓, Send ↔
  Stop, a session's status mark) swaps the SF Symbols way: the old one shrinks
  and fades as the new one springs up (`IconSwap`, `oa-icon-in`). A number
  that changes rolls only its changed digits (`RollingNumber`, tabular
  figures); a badge whose count grows bumps once (`useBadgeBump`). A view
  that replaces another in place crossfades at `fast` (`oa-fade-in-fast`).
  A new message rises in at `base` (`oa-rise-in`).

#### Controls, thumbs and tabs

- **Controls answer the press.** On touch, a pressed button sinks slightly
  (`pointer-coarse:active:scale-*`); on desktop it only darkens. A switch
  thumb stretches toward where it will go and can be dragged; a checkbox
  draws its check; a segmented selection's thumb pulls in and can be slid; a rejected
  field shakes (`lib/shake`); the focus ring settles in from outside
  (`oa-focus-ring-in`). Snapping a resize onto its default width ticks the
  trackpad on macOS.
- **The elastic thumb.** The thumb of a segmented control or tab list
  (`ui/segment-thumb`) travels to a new pick with its leading edge ahead: at
  0.42 of the way the leading edge has covered 80% and the trailing edge
  25%, then both settle on `ease-spring-snappy`, `base` in all (the first
  part on `ease-in-out`). It animates `clip-path` on one layer cut to the
  segment (the edge 1px larger than the body), never width or left, so a
  corner never stretches. A pick mid-flight starts from where the thumb is
  drawn. Dragged, it follows the option under the pointer at `fast`
  (`ease-out`) with a haptic tick on each. Held more than 24px off the track,
  it fades to 55% and goes back home, and letting go there changes nothing,
  as the iOS segmented control cancels. A switch's press has the same
  cancel. A resize moves it at once; under reduced motion it jumps.
- **Expanding tabs.** A phone sheet's tab bar (`ui/expanding-tabs`, the run
  sheet) sits on the elastic thumb; the chosen tab takes 2.3 shares of the
  width to the others' 1. On a change the widths change at once and each
  tab's contents slide from where they were drawn (FLIP on `transform`,
  `base`, `ease-spring-soft`), the chosen tab's name rises 4px and fades in
  (`fast`, 60ms after the thumb) and its icon pops from .8 to 1 (`fast`,
  `ease-spring-snappy`). A tap slides the lists along the tab axis: the old
  one 28px out and faded, the new one 28px in from the side moved toward
  (`base`, `ease-out`). A sideways swipe on the list moves it 1:1 with its
  neighbour beside it and the thumb part of the way to that tab, written to
  the DOM with no render per move; past 30% of the width or on a flick over
  0.4px/ms it carries on (`ease-sheet`, 160–320ms from the hand's speed),
  otherwise it settles back. It starts after 10px sideways and more sideways
  than down, never within 16px of the screen edge, and has no rubber band
  where there is no tab. Reduced motion: the lists crossfade at `instant`
  and everything else jumps; a swipe still follows the finger.

#### Live words, windows and images

- **Live words shimmer, never pulse.** A label the agent is still working on
  ("Thinking…", a running tool's name and target) carries a light sweep (`oa-shimmer`) over a
  muted base that keeps AA contrast; a dot, mark or skeleton breathes
  (`oa-breathe`); text never fades in and out.
- **Dictated words enter once.** A word heard for the first time rises 5px
  into place at `base` (`oa-word-rise`), a corrected one fades over the old at
  `fast`, and every other word keeps still: each word has an identity
  (`lib/voice/splice`), so a new guess never replays the line. Nothing waits
  for the motion; the text is in the box already.
- **Whole-window changes crossfade.** Light ↔ dark and a text-size change run
  through the View Transitions API at `fast` (`lib/view-transition`); an
  engine without it changes at once. Nothing else moves meanwhile: the
  controls' own colour transitions are off while the page repaints.
- **Images appear decoded.** An image fades in at `fast` once decoded
  (`hooks/useImageReveal`) into the box it already reserved, never painting
  in from the top.

#### The transcript: still, loading, switching

- **The transcript holds still.** While you read history, what is at the top
  of the view stays where it is, whatever loads above it
  (`AgentView/useReadingHold`; the browser's own anchoring is off), and
  images and videos reserve their box from the second time they are drawn.
  Following the stream, it writes at most one scroll per frame. A send or
  Jump to latest within two screens glides to the end (further back it
  jumps; under reduced motion it always jumps), and no instant write cuts a
  glide short, but the reader scrolling against it stops it where they are.
  "Jump to latest" shows only while the view is away from the end and not
  following it, whatever moved it there; a layout that sets the reader down
  on the end takes it away. When a stream ends, the
  text still to show keeps flowing to the end rather than landing in one
  frame. On a phone the header's bottom line shows only once the transcript
  scrolls under it. Earlier turns never move what is on screen: new turns
  at the end never hide one at the top (the hidden count holds while the
  first turn is the same), and they are asked for two screens ahead. On
  touch they land in a runway of empty room kept above the first turn
  (sixty screens, sized only while the scroll rests), so a fling is not
  stopped by a scroll write or by the end of what is loaded. A fling that
  outruns a slow page and rests in that empty room comes back to the first
  turn.
- **Loading placeholders wait a beat.** Skeletons match the geometry of what
  replaces them, and fade in after `fast` (`oa-fade-in-late`), so a fast load
  never flashes one. A saved session shows a transcript skeleton, not the
  empty state, until its history lands.
- **Session switches crossfade.** The transcript being left stays, `inert` and
  dimmed to 70% at `fast`, for up to `fast` while the next one loads (a
  session viewed recently shows its last transcript instead). The next one is
  scrolled into place before paint and fades in over `fast` (`ease-out`).
  Loading states never take the whole pane while a chat is on screen.

#### Titles and a live caret

- **Automated titles are revealed, manual ones are not.** A `title_update` from
  the agent lifts the old title out over `base` and wipes the new one in left
  to right over `glacial` (`ease-out`, after an `instant` beat). Its sidebar row
  holds a `fill-selected` wash for 40% of `linger`, then drains. Renames you make,
  list loads and session switches swap the text with no motion.
- **A live caret follows streaming text.** A 2px `on-surface-2` bar sits after the
  last paragraph, heading or list item an answer is writing, and blinks at
  `glacial` (`steps(1)`, on or off, never a fade). Code blocks and tables get
  none, and it goes the moment the answer ends. Under reduced motion it stands
  still.

#### Stage panels and the composer

- **Stage panels slide, and the chat follows their edge.** The canvas and the
  sidebar (⌘B, and the drawer of a 1024 to 1279 window) show by sliding
  their column's width open at `base` (`ease-sheet`) and hide by sliding it
  shut at `fast` (`ease-in-out`), the stage gap they hold sliding with it
  (`ResizableAside`). The panel keeps its open width, held to the moving
  edge, so it slides in and out whole while the chat beside it narrows or
  widens with that edge; nothing jumps at either end. The columns clip
  (`overflow: clip`), never hide: a hidden box scrolls to show what takes
  focus, which shifted the panel off its edge. The chat header's sidebar
  buttons fold in and out on the same timing (a `grid-template-columns`
  fold, clipped, never squeezed), so the title glides with the panel.
  Maximizing the canvas slides its width the same way. Phone screens push
  and pop as before.
- **The composer's place crossfades.** A question, a plan to approve or a
  stopped run takes the composer's place by fading in at `fast` while the
  box fades out over it, and the two swap back the same way when the box
  returns (`data-stage-swap` `in` and `out`; never the box on its first
  show). A plan waits for the plan to load, so its card arrives whole. The problem strip slides down, and back up once the problem is fixed, at
  `base` on `ease-out` (`data-stage-drop`), while its row opens and closes
  on the same curve (`ui/collapsible`): the strip rides the row's edge and
  the chat below moves with it. "esc again to stop" fades in at `fast`
  (`.oa-stage-fade`).
  A page that replaces the one in the Preview tab crossfades in, and the
  Result tab's content fades in as the tab arrives, both at `fast`.

#### Reduced motion

- **Reduced motion snaps.** Every animation drops to ~0ms and transitions are
  off (`0s`, not a tiny duration: an element that declares no transition has
  `transition-property: all`, so any duration turned every change, inherited
  visibility included, into a transition, and a popover's field could not
  take focus as it appeared).
  Progress bars keep moving because time is literal, and spinners keep turning,
  slowly, because a frozen spinner reads as a hang.
  The one exception is the stage's surfaces: a stage panel (its width cuts
  and it fades, `data-stage-slide`), a `.oa-stage-fade` and a
  `data-stage-drop` drop all movement but keep a `fast` opacity fade, so
  they still read as arriving rather than popping in (the rules sit beside
  the global one in `index.css`).
