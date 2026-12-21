# Phone sheets

On a phone no menu floats: every choice opens as a sheet from the bottom of
the screen, with a title, rows a finger's height, and words only. At desktop
width the same controls open floating menus and popovers.

## Sub-features

- Selects and ⋯ menus (`ui/menu/dropdown`) open a sheet titled by the
  control: the automation editor's When? and Where?, plan revisions, the
  agent and memory editors' More, Workspace groups, plugin settings, side
  questions' ⋯ (one red Delete row).
- Named popovers (`PopoverContent sheet=…`) open a sheet: the new chat's
  workspace chip ("Workspace"), the context ring ("Context"), Appearance's
  theme pickers, Keep going, the date picker.
- The command palette (⌘K, Find file) is a full sheet with a grabber.
- The model field ("Model for titles") lists its matches in the page under
  the field, so the keyboard stays up.
- Action sheets have no Cancel row and no row icons (a tap outside, a pull
  down or Back closes them).
- "+" opens on its main page; its Connectors row says what waits.

## How to get to it (user POV)

- New session → the workspace chip; send a message → the context ring;
  Settings → Appearance → Dark theme; the canvas → Automations → New → When?;
  hold ✎ on Sessions for an action sheet.

## Driving it with Playwright

- A sheet is `[data-bottom-sheet]` with `aria-label` the title.
- The hold on ✎ is dispatched as touch pointer events; the release over the
  sheet must not pick a row.

## Gotchas

- The model picker ("Model and thinking") keeps one height on every tab
  (design/chat.md → The run sheet), so it has no half-height detent.
