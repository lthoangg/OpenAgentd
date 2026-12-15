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

## How to get to it (user POV)

- Open the canvas (the header's Canvas button) on a chat with no tab open,
  or close its last tab.

## Driving it with Playwright

- The arrow is `aria-hidden`: the journey finds it by
  `[data-dock-empty-arrow]` and compares its head's tip with the "+"
  button's box.
- Journeys run with reduced motion; the step that watches the motion turns
  it on for that step and waits it out (about 4s).

## Gotchas

- A maximized canvas on a tablet already covers the chat: the maximize step
  skips when there is no Maximize button.
