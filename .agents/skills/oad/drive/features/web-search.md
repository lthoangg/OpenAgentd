# Web search

Choose where the agent's `web_search` gets results: the free search, Exa or
Firecrawl with your own key, or a model provider's built-in search.

## Sub-features

- Settings → Web search: the source picker, a key field with Save, Test and
  Remove key for Exa / Firecrawl, the model picker for "Your model", and the
  "Fall back to free search" switch.
- The `web_search` tool using the saved source, and falling back to the free
  search with a one-line note when the source fails.

## How to get to it (user POV)

- **Desktop:** Settings → Agent → Web search, or search Settings for "exa".
- **Phone:** Settings → Web search in the section list, or the same search.

## Driving it with Playwright

- Radios "Free", "Exa", "Firecrawl", "Your model" in the radiogroup "Search with".
- Key field labelled "Exa API key"; buttons "Save", "Test", "Remove key".
  Test reports "✓ Works — N results in X s" or "✕ <reason>".
- Exa is a stand-in the journey serves on `EXA_STUB_PORT` (8793);
  `drive.sh` sets the backend's `EXA_BASE_URL` to it.
- The agent searches through `drive:script return await tools.web_search(…)`;
  the tool result is read from `ctx.modelRequests()`.
- Model search uses `anthropic:stub`: the stub answers with text, so a Test
  passes with an answer and no sources.

## Gotchas

- The server is shared by both widths: the journey resets the source and the
  key first.
- The fallback step runs the real free search (DuckDuckGo); the check is the
  note, not its results, so it passes offline too.
