# Shell exit code on the collapsed row

What a failed `shell` command's row says while its output stays on the
server: its exit code, in the failure style.

## Sub-features

- The server sends the exit code with the `tool_end` event and with history
  rows, so the collapsed row shows `exit 3` before the output is fetched.
- Opening the row fetches the output; the row still says the same code.
- A successful command carries no code: its row keeps its time.
- Sessions saved before the change read the same: the code comes from the
  stored result's own text, with no database migration.

## How to get to it (user POV)

- Ask the agent to run a command that fails (e.g. `exit 3`); its row in the
  transcript says `exit 3` at the right edge, live and after a reload.

## Driving it with Playwright

- `drive:shell exit 3 # <run>` fails with code 3; the row is the transcript's
  "Expand shell details" button (a phone may fold it behind "N commands").
- Cross-check the stored row through `history(sessionId())`:
  `result_omitted: true` and `exit_code: 3`.

## Gotchas

- The command's own text can hold the words being asserted (`exit 3`);
  stamp the run in a comment and match the row's meta text whole
  (`getByText("exit 3", { exact: true })`), not the row's whole text.
