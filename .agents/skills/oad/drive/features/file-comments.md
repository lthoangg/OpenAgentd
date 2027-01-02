# Comments on a Markdown file

Select words in the finished text of a .md file and comment on them, as on a
plan. **Send to agent** puts every comment in the message box as one chip.

## Sub-features

- **Comment** shows at the end of a selection (on a phone, under the text).
  Comment in the bar (on a phone, at the foot) does the same, or says what to do
  with nothing selected.
- The comments wait under the text until they are sent, through a closed tab,
  a reload, and a change to the file. One whose words are gone stays in the
  list, without its mark.
- Taken out of the message box (×), they return to the file.

## How to get to it (user POV)

- Press a .md link in a reply, select some words, press Comment.

## Driving it with Playwright

- `locator.selectText()` selects; the button is `Comment on selection`; the
  list is the region `Comments`.
- The model gets `<design-feedback page="@<file>">` with each comment's words.

## Gotchas

- The Source view has line comments instead: there is no Comment in its bar.
- The same words twice in a file: the mark is on the ones selected, and the
  agent gets `selector: match 2 of 2`.
