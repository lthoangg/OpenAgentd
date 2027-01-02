# Preview address, tab title, errors and the phone bar

The Preview tab's address field, focused, suggests local addresses in two
groups: **Mentioned in this session** (named in the chat on screen, or opened
by the agent with `preview`) and **Recent** (opened in this workspace on this
device). An address shows once, in the first group that has it. Workspace
files are not offered; one typed here opens as a file tab.

## Sub-features

- A new Preview tab opens the page the chat named last, else the last page
  opened, else `localhost:5173`.
- The tab says the page's `<title>`; the address at rest leads with the host,
  the path muted after it.
- With nothing running on the address, the tab says "Nothing is running on …
  yet" and lists pages to open instead (`Pages to open`).
- A page that logs errors puts a "N errors" chip in the address; it opens
  the console, whose **Send to agent** puts the errors and the page's address
  into the message box (a phone returns to the chat).
- Resizing the canvas shows the page's size in the size button (desktop).
- On a phone, reading a long page down shrinks the bar to one line; a tap
  brings the tools back. Comment says "Comment".
- An address where nothing runs says so and offers no page on that same dead
  server; with no page at all, "Ask the agent to start it" puts a request in
  the composer.
- Out of sight (another tab, the canvas closed), the waiting page is unloaded,
  so it stops retrying the dead server; it loads again when the tab shows.

## How to get to it (user POV)

- Open the canvas, choose **Preview** from its "+" menu, and click the address
  field. Type to filter; Enter or a click opens the row.
- Errors: open a page that calls `console.error`, tap the red chip, then
  **Send to agent**.
- The slim bar: on a phone, scroll a long page down; tap the line at the
  bottom.

## Driving it with Playwright

- The field is the textbox `Preview address`; the list is the listbox
  `Suggested addresses`, and each option is named by its whole address
  (`localhost:3000/admin`).
- The journey serves its own pages on a free port.
- The tab is the button `Preview <title>`. The address at rest is drawn by
  an `aria-hidden` overlay (`[data-address-at-rest]`); the field keeps the
  whole address as its value, so the journey reads the overlay's two spans.
- The error chip is `Open the console: N error(s)`; the page list is the
  navigation `Pages to open` with buttons `Open <address>`; the slim bar is
  `Show the preview tools: <name>`.
- The size step drags the separator `Resize canvas` with the mouse: the
  canvas keeps its width when the window shrinks.

## Gotchas

- Mentions are read when the field is focused, from the chat on screen; a
  page named after that shows on the next focus.
- The first step's chat names a page, so the new tab opens that page, not
  the "nothing is running" state; the journey reaches that state by typing
  `localhost:5999`.
- The slim bar stays whole while the console is open, so the phone step
  closes the console first.
