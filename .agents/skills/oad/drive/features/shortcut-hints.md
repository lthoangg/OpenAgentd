# Shortcut hints on buttons

A button that has a keyboard shortcut says it in its hint: "Name (⌘X)",
spelled for the platform (Ctrl+X off Apple platforms).

## Sub-features

- Icon buttons (`IconButton` / `CloseButton` with `shortcut`): the sidebar's
  Hide sidebar, Search, New session, Settings; the canvas toggle; the strip's
  Open in canvas, Maximize, Hide canvas; a tab's × on the open tab; Find in
  file / Find in diff.
- Any other button that names its key in `aria-keyshortcuts` gets the hint
  from the title layer: Send (↵), Approve (⌘↵), Approve and keep going (⌘⇧↵).
  Stop says "Stop (Esc twice)".
- Phones show no hints, as with every tooltip.

## How to get to it (user POV)

- **Desktop:** hover a button, or Tab to it.
- **Phone:** none.

## Driving it with Playwright

- `getByRole("tooltip")` after a hover; move the mouse away first so the
  previous hint closes.

## Gotchas

- None yet.
