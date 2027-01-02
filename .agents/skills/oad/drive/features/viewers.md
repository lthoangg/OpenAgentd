# Big files and diffs

Read a file or a diff of any size up to 8 MB in the canvas: only the
lines near view are drawn, and Find in file / Find in diff reach the rest.

## Sub-features

- A file tab: line numbers, line selection and line comments, a cited
  `path:line` opening there.
- Find in file and Find in diff (the toolbar's search button, in ⋯ for a table
  or a page's source, or ⌘F / Ctrl+F with the view focused).
- A diff tab: one file's whole diff, unified or side by side (desktop).
- A .csv, .tsv or .psv file opens as a table (`table-files`), with Source beside
  it; a cited `path:line` opens Source.

## How to get to it (user POV)

- A `path:line` in a reply is a button: it opens the file's tab on that line.
- "Select line N" (the line number) selects; "Add comment for line N" adds
  `@path#LN` to the composer.
- In Git → Changes, "More actions for <file>" → "Open diff in tab".

## Driving it with Playwright

- The journey writes a 60,000-line `big-<run>.ts`, commits it, then changes
  every third line of its first 30,000.
- Count drawn lines by the "Select line N" buttons; a long file draws well
  under 400.
- Cross-check: `GET /agent/workspace/git-diff/view?workspace=…&paths=…`
  answers `truncated: false` for the one file.

- `viewers-8mb` writes a 70,000-line file of about 7.9 MB and changes its
  first 34,000 lines, so the file and its diff (about 7.7 MB) sit just under
  the 8 MB limits; it asserts both sizes before driving the UI.

- `ignored-files` puts a cited file in a gitignored folder of 600+ files
  (excluded through `.git/info/exclude`, so Changes stays clean). The listing
  leaves the folder out, so the file opens through
  `GET /agent/workspace/files/stat`; the journey checks the listing first.

## Gotchas

- Browser find-in-page does not reach undrawn lines; use the app's Find bar.
- Side by side is desktop only (a phone keeps the diff unified).
