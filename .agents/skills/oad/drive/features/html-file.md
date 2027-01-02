# An .html file as its page

An .html file opens in a file tab of its own, like a .md file, and shows the
page. Several stay open, each with its state. The bar has the path, **Page /
Source**, **Comment** and ⋯ (width, open in the browser, path actions).

## Sub-features

- A link in a reply, a plan or a Markdown file, Find file, the file list, and
  **Open** on the agent's `preview` row all open the same tab.
- The page reloads when it, or a style, script or picture beside it, changes,
  at the scroll position it had, with its comments kept.
- A link to another page of the workspace opens in the same tab: the path in the
  bar follows and **Back** appears.
- **Source** shows the text; `page.html:40` opens it at that line.
- Comments on elements go to the composer with the file's path.

## How to get to it (user POV)

- Ask the agent for an HTML page and press its link in the reply.

## Driving it with Playwright

- The page is the iframe `Preview page of <path>`, hidden while another tab
  or its source is on show; no `preview:` tab exists for it.
- On a phone Page and Source are in the **File actions** sheet, and Comment is
  on the row at the foot of the page.

## Gotchas

- The page has an address of its own (`127.0.0.1:<port>`), so it cannot read
  `parent.document`; the journey's page tries to and says so.
- Every page of a workspace is on the same address: closing one tab must not
  close the listener under the others.
- A browser on another device runs no pages: the tab then shows the source, and
  says why.
