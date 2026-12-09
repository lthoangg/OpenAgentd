# Shell output colour

What a `shell` command printed, coloured where a reader scans it, in the
chat's terminal block and in a command output tab.

## Sub-features

- Error words (`error`, `FAILED`, `panic`) red, `warning` orange, `ok`,
  `passed` and `PASS` green, numbers and durations tinted, and in a unified
  diff the `+`, `-` and `@@` lines. A count of zero (`0 failed`) and prose
  stay plain; numbers inside paths and versions too.
- File paths in the output stay links that open the file.
- Past 64 KB the output is plain.

## How to get to it (user POV)

- Any shell call: expand its row in the transcript (on a phone a finished
  turn may fold it behind "1 command" first).

## Driving it with Playwright

- `drive:shell printf '…'` prints known words; the terminal block is the
  transcript's `pre` holding a line tagged with `ctx.run`.
- Colours are checked by reading `getComputedStyle(...).color` of the word
  against the block's, not by class names.

## Gotchas

- `getByText(prose, { exact: true })` finding nothing proves the prose was
  not split into coloured pieces: it sits in the block's own text with the
  rest of the output.
