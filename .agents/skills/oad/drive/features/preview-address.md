# Preview address suggestions and the empty page

The Preview tab's address field, focused, suggests pages in three groups:
**Mentioned in this chat** (HTML files and local addresses named in the chat on
screen, pages the agent opened with `preview` or wrote with `patch`),
**Recent** (addresses and files opened in this workspace on this device), and
**Pages in this workspace** (`GET /api/preview/pages`: every HTML page, newest
first, gitignored folders of any size included). A page shows once, in the
first group that has it. With nothing running on the address, the tab shows
"Nothing is running on … yet" as text, without an icon.

## How to get to it (user POV)

- Open the canvas, choose **Preview** from its "+" menu, and click the address
  field. Type to filter; Enter or a click opens the row.

## Driving it with Playwright

- The field is the textbox `Preview address`; the list is the listbox
  `Suggested addresses`, and each option is named by its whole address
  (`docs/notes.html`, `localhost:3000/admin`).
- The journey writes a gitignored `.agents/plans/big-<run>/` with 600 files
  and a mockup in it: the file listing drops such a folder, the pages route
  does not.

## Gotchas

- Mentions are read when the field is focused, from the chat on screen; a
  page named after that shows on the next focus.
