# Web search

Choose the sources the agent's `web` tool tries for a search, in order: the free search,
Exa, Firecrawl or treg with your own key, and the built-in search of connected
models (ChatGPT, Claude, Gemini, …). A failing source hands over to the next.

## Sub-features

- Settings → Web search, "Search order": one row per source with a drag
  handle ("Drag to reorder <label>"), a rank, a "Test" button and a
  "Use <label>" switch. Turned-off rows sit below in the list "Turned off".
  Provider rows ask for "Model for <label>" before they can be on.
- "Search API keys": key fields for Exa / Firecrawl / treg with Save, Test
  and Remove key. Saving a key adds the service above the free search. treg
  is one key routed across its own search providers: its row says that
  each attempt is billed and that one search is capped at $0.25 (treg's
  own default is $1).
- "Search with your models": providers not connected yet, and connected ones
  without built-in search.
- The `web` tool trying the order, with a one-line note naming what
  failed and which source answered; a cooling source shows "Skipped for N min".
- A `web` row in the chat: a query shows the hits as links, a url the fetched
  page as text (or one "Fetch failed: …" line). A call by the old name
  `web_search` still runs and shows.

## How to get to it (user POV)

- **Desktop:** Settings → Agent → Web search, or search Settings for "exa".
- **Phone:** Settings → Web search in the section list, or the same search.

## Driving it with Playwright

- Reorder with a real pointer drag on the handle (mouse at desktop width,
  touch at phone width), or focus the handle and press Space, ↓, Space.
- While a pointer drag is held, the lifted row is drawn under the pointer
  (kept inside the list) and the other rows slide out of its way; the handle
  has `aria-pressed="true"`. Nothing is saved until the drop, and the new
  order stays on screen while the save is in flight.
- Key field labelled "Exa API key"; buttons "Save", "Test", "Remove key".
  Test reports "✓ Works — N results in X s" or "✕ <reason>".
- Exa and treg are stand-ins the journey serves on `EXA_STUB_PORT` (8793) and
  `TREG_STUB_PORT` (8794); `drive.sh` sets the backend's `EXA_BASE_URL` and
  `TREG_BASE_URL` to them.
- The agent searches through `drive:script return await tools.web(…)`;
  the tool result is read from `ctx.modelRequests()`. `drive:web {…}` makes
  a `web` row of its own, and `drive:retired web_search {…}` a call by the
  old name.
- Model search uses `anthropic:stub`: the stub answers with text, so a Test
  passes with an answer and no sources.

## Gotchas

- The server is shared by both widths: the journey resets the order and the
  key first.
- The fallback step runs the real free search (DuckDuckGo); the check is the
  note, not its results, so it passes offline too.
- A row's result loads only once the row is opened (the backend keeps most
  tool output on the server). Wait for "Loading result…" to go before
  checking it; a step that only checks what is absent passes while it loads.
  The url step fetches a page that does not exist, so it reads the 404 line
  online and a "Fetch failed" line offline.
