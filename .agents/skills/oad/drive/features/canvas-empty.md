# Empty canvas

A canvas with no tab open says so and points at "+", whose menu (and ⌘T)
opens a view or a tool. It used to list every row of that menu itself.

## Sub-features

- Desktop and tablet: "No tab open", "Open one with + ⌘T" (Ctrl+T off
  macOS, no key on touch), and a dotted arrow whose head ends just under
  "+", also once the canvas is maximized.
- The arrow draws in once, nudges toward "+" twice and rests; under reduced
  motion it is drawn and still.
- ⌘T opens the "+" menu over the empty canvas.
- A phone keeps the list of views and tools, one tap each.
- A phone's list ends with Automations and Usage in their own "On <computer>"
  group, after the views and tools, in that order in a repository and in Chat
  alike; Find file has no "…" there or in the "+" sheet.
- With three tabs open on a phone, the active tab shows whole, its × included.

## How to get to it (user POV)

- Open the canvas (the header's Canvas button) on a chat with no tab open.
  Closing the last tab closes the canvas; on a phone it leaves this list.

## Driving it with Playwright

- The arrow is `aria-hidden`: the journey finds it by
  `[data-dock-empty-arrow]` and compares its head's tip with the "+"
  button's box.
- Journeys run with reduced motion; the step that watches the motion turns
  it on for that step and waits it out (about 4s).

## Gotchas

- A maximized canvas on a tablet already covers the chat: the maximize step
  skips when there is no Maximize button.
- Terminals belong to the workspace, not the session: the phone's three-tab
  step closes what it opened, or the desktop run finds a Terminal tab where it
  expects an empty canvas.
