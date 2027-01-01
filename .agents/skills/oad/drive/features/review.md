# Changes and History

See what the agent changed: the files it touched and each file's diff.

## Sub-features

- The agent's tool call in the transcript (a `shell` row).
- The canvas's two Git tabs: Changes (the changed files, with a count) and
  History (the branch's commits).
- A file's diff, expanded in place.

## How to get to it (user POV)

- "canvas" in the header opens the panel: docked on the right on
  desktop, a full screen with "Back to Session" on a phone.
- An empty panel says "No tab open" and points at "+" (a phone lists
  Changes, History, Terminal, Preview, … instead). "Open in canvas" ("+")
  lists what it can open: a menu on desktop, a sheet on a phone.
- In Changes, "Expand diff for <file>" shows the diff.

## Driving it with Playwright

- `ctx.openInReviewPanel("Changes", (p) => p.getByRole("region", { name: "Changes" }))`
  handles the three panel states and returns the panel.
- History the same way: `ctx.openInReviewPanel("History", (p) => p.getByRole("region", { name: "History" }))`;
  its commits are the list "Commits". A commit row is one button; "Open in
  tab" is on its menu (right-click on desktop, `ctx.hold` on a phone).
- The changed files are the list "Changed files".
- The prompt `drive:shell printf '…' > greeting.ts` makes the change.
- Cross-check: `git -C <demo> diff -- greeting.ts`.

## Gotchas

- The Changes button's name differs by width and state: "Changes (⌘⇧G)" on desktop,
  "Changes 3" on a phone with three changed files.
- A terminal opened in the workspace is remembered by the server, so a new
  session's panel can open on "Terminal 1" instead of the launcher.
- `code/demo` keeps earlier runs' changes until the next `up`; the journey
  checks the line it wrote, tagged with `ctx.run`.
- On a phone a finished turn may fold its calls into "1 command" (a turn it
  watched live keeps them open): accept either, then tap the fold.
- `ctx.hold` reads the box once; right after a tab opens the row is still
  settling and the hold lands as a tap (the commit expands, no sheet). Wait
  with `click({ trial: true })` first.
