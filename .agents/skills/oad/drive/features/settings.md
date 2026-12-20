# Settings

Find a setting, change it, and have it stay changed.

## Sub-features

- The Settings dialog: every page a row under its heading. General
  (Appearance, Chat, Desktop app in the desktop app), Agent (Model providers,
  Tools, Web search, Memory, Chats, Workspaces), Remote control (Local
  servers, Account devices), Extensions (Skills, Connectors, Plugins), and
  About apart at the bottom. No page is a hub of links; only an editor has
  a Back to its list.
- Search, whose results name a section or a setting inside one.
- Device settings on the Appearance page: theme and text size.
- Model providers: one filter on top (names and model ids), then
  "Connected N", "Hidden from pickers N", and "Add a provider N" with four
  shown, "Show N more" for the rest, and a Connect button on each (no "Not
  connected" chip). An open provider is a card of its own.
- AWS Bedrock's card: region, profile, API key, and an optional project ID
  with a help line.
- Tools → Code checks: the "Check code after edits" switch turns language
  servers on or off on the server (`GET|PUT /settings/lsp`, `enabled`); on
  by default. Under it, one row per checked language (Python, TypeScript and
  JavaScript, Go, C and C++): its file types, the servers an edit would
  start, where they come from, and Running · N folders, Ready, or Not found
  with the platform's install command and a Copy button
  (`GET /settings/lsp` → `languages`). Off dims the rows and they read Off.

## How to get to it (user POV)

- **Desktop:** "Settings" in the status bar at the bottom. Sections are on the
  left under a "Settings" heading, the page on the right with a × "Close
  settings" in its top-right corner; there is no title band.
- **Phone:** "Settings" in the toolbar of the Sessions list. Sections are a
  list; a section opens as its own screen with "Back to Settings".

## Driving it with Playwright

- Dialog "Settings", searchbox "Search settings", list "Search results".
- Tools → Code checks: switch "Check code after edits", list "Languages
  checked" with one listitem per language.
- A result for a setting is named "<setting>, in <page>" ("…, in Model providers").
- Model providers: regions "Connected", "Hidden from pickers" and "Add a
  provider", searchbox "Filter N providers" above them, button "Show N more".
- A page's row: a button whose name starts with the page's name (the
  sidebar's may carry a count, "Extensions 1 needs sign-in").
- Theme: `html` gains the class `dark`. Text size: `html` gets
  `data-text-size`, and the text on the page grows.
- After a reload both are still set (they are stored in the browser).

## Gotchas

- The This Mac settings (login, notch) are found by search only inside
  the desktop app (the Desktop app page); Plugins only when the server has
  them; Account devices only when the server has the account (`api.cloud`)
  or in the desktop and phone apps. The drive backend advertises the
  account (its calls are answered by
  `.agents/skills/oad/drive/scripts/cloud-stand-in.mjs`), so
  Account devices shows there.

- On a phone, Settings reopens on the section list, not on the last page.
- Settings stored on the server (models, agents) are not
  driven by this journey.
