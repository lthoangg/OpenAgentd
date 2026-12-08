# Frontend source

How gestures, overlays, focus, Markdown and state machines work is in the
module doc of each file named below. Commands are in `../AGENTS.md`.

## Never

- Give a new mobile panel its own `onTouch*` gestures: integrate with
  `hooks/use-edge-swipe.ts`, and move a drawer with the finger through
  `lib/drawer-motion` and `hooks/use-drawer-motion` (no React state per
  touchmove).
- Leave `data-swipe-ignore` off an overlay that should win over an open drawer.
- Make UX depend on haptics (`lib/haptics.ts`) succeeding.
- Centre an `AppOverlay` with a CSS transform (motion owns it), or put
  backdrop blur on a streaming or repainting surface (iOS WebKit).
- Hand-roll caps strips, nested cards or notice boxes on a management
  surface: compose `ui/panel-section`, `ui/panel-row`, `ui/field`,
  `ui/callout` and `ui/panel-tokens` (DESIGN.md → Panels and management
  surfaces). Dense data surfaces such as Telemetry keep `ui/section-card`.
- Hide a hover-revealed row action from the keyboard: it also shows on
  `focus-within` and keeps a keyboard path (F2, Shift+F10 via
  `lib/focus/item-keys.ts`, or a shortcut). Sidebar rows take no row keys on
  purpose. Hand focus back with `focusQuietly` (`lib/focus/quiet.ts`).
- Pass model-authored HTML to `dangerouslySetInnerHTML`. The one exception is
  `utils/MermaidBlock.tsx`: every SVG goes through `sanitizeDiagramSvg`
  (`utils/diagram-svg.ts`), and Pele stays lazy (`pele/lazy`).
- Style a `<table>` for overflow: use the `.oa-table-wrap` wrapper.

## State machines

A lifecycle (a run, a connection, a question card, an update, a pairing flow)
is a `defineMachine` table (`utils/machine.ts`) in `<name>-state.ts` beside
its store or hook. The module doc of `utils/machine.ts` has the shape, how a
store, component or hook holds one, and examples.

- Keep it in one field, changed only as
  `field = machine.transition(field, event)`. Flags are selectors over it,
  never stored beside it; timers and requests run after the transition,
  keyed to their state.
- An event the table does not list is a bug. List a stale event that is fine
  to drop as a move that keeps the state, with a comment; use `can()` where a
  refusal is ordinary.
- Register it in `MACHINES` in `__tests__/state-writes.test.ts`, and name the
  field after the machine (`sessionRun`), not `status`. A value any write may
  follow gets one writer function, listed in `SINGLE_WRITER`.
- Test its moves as a table, each illegal move that matters, and the real
  store or hook driven through events.

## Tests

- Seed a Zustand store with `setState`, drive its public action or SSE path,
  and assert with `getState`. Wrap a query consumer in a test
  `QueryClientProvider`.
- Shared browser and module stubs live in `__tests__/setup.ts`.
