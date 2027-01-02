# Interactive replies

After the answer, one settled assistant reply can show a source list, a
shortlist or a chart. The same text in the user's own message stays code.
Nothing is fetched, and a block the app does not accept stays code you can
copy.

Journey: [`interactive-replies`](../scripts/journeys/interactive-replies.mjs)

## How to get to it (user POV)

- **Desktop and phone:** send a message that contains an `oad-ui` block. The
  stub repeats it. The reply's blocks become the source list, the shortlist
  and the charts; the message you sent does not.
- **Detail:** a new drive install is Simple. On a computer, Settings →
  Session view → Detail → Full keeps the same blocks.
- **Theme:** the journey follows the browser's light or dark setting
  (`COLOR_SCHEME=dark` for a dark run).

## Driving it with Playwright

- Headings `References`, `Voice apps`, `Spend` and `Costs` are the activated
  blocks. `Broken` is rejected data and stays inside `code`.
- The user's message is `[data-user-bubble]`. It has no headings.
- Phone checks use the drive phone size (402×874). The journey also lays the
  same page out at 390×844 and 320×700.

## Gotchas

- The stub echoes only as many characters as `--reply-chars` allows. This
  journey needs `DRIVE_STUB_ARGS='--reply-chars 20000'`.
- A filter that hides one of the two compared rows closes the comparison.
- Going offline raises the connection strip. The filter still changes the
  list, because the block does not ask the network.
