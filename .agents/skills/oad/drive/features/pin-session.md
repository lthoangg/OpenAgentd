# Pin session from the palette

⌘K (Ctrl+K) lists "Pin session" for the session on show, or "Unpin session"
once it is pinned. It does what the sidebar row's Pin does: the session joins
or leaves the sidebar's Pinned section.

## Sub-features

- The name follows the state: only one of Pin / Unpin is listed.
- A pinned lead keeps its agents chip and folds the agents it started under
  it, as in the session list.
- No command on a new-session draft or a subagent's session (the sidebar
  has no Pin for them either).
- The palette's field names the highlighted row for a screen reader; Tab
  reaches its buttons (Clear, Back), and Enter there presses them.
- A failed request shows "Couldn't pin session" (or unpin) and puts the row
  back.

## How to get to it (user POV)

- ⌘K, type "pin", Enter.

## Gotchas

- Phones have no palette keys; pinning there is the sidebar row's
  long-press menu.
- The label is read when the palette opens; a pick closes the palette, so
  it cannot go stale on screen.
