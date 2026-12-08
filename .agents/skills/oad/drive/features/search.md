# Searching files

The agent has no search tool of its own: it searches file contents and lists
files with `shell` (`rg -n PATTERN DIR`, `rg --files -g GLOB`, or `grep` and
`find` where `rg` is missing). The `grep` and `glob` tools were removed; a
call to either (from an older session's history, a script, or a model used
to other harnesses) fails with "Did you mean 'shell'?".

## Sub-features

- A search is a `shell` row: the command in the header, its output when the
  row is open.
- A `grep` or `glob` row renders as any unknown tool's row: the name, the
  raw arguments and the result text.

## How to get to it (user POV)

- The row appears in the turn where the agent searched. Click or tap it to
  open it.
- In Simple detail the turn's work is folded first ("1 command" for a shell
  search; a `grep` row is folded under the line for other tools); open that
  line to reach the row.

## Driving it with Playwright

- `drive:shell rg -n <needle> <file>` makes the stub run the search.
- `drive:retired grep <JSON arguments>` makes the stub call `grep` although
  the request does not offer it, as an old session's history does.
- The rows are buttons "Expand shell details" and "Expand grep details".
- Cross-check: read the stored result from history, or from
  `/agent/<session>/tool-results/<tool_call_id>` when history left it out.

## Gotchas

- The prompt bubble holds the needle too, so check the result by text only
  the output has (`2:the needle line`, with rg's line number).
- Search for text that only the journey's own files hold (put `ctx.run` in
  it): the demo repository keeps earlier runs' files.
