# Settings

Find a setting, change it, and have it stay changed.

## Sub-features

- The Settings dialog and its six pages: General, Models & keys, Extensions,
  Agent, Devices, and About apart at the bottom. Agent's rows (Tools, Web
  search, Blocked files, Memory, Titles/summaries/goals, History,
  Workspaces) open their own page with "Back to Agent".
- Search, whose results name a section or a setting inside one.
- Device settings on the General page: theme and text size.

## How to get to it (user POV)

- **Desktop:** "Settings" in the status bar at the bottom. Sections are on the
  left, the page on the right.
- **Phone:** "Settings" in the toolbar of the Sessions list. Sections are a
  list; a section opens as its own screen with "Back to Settings".

## Driving it with Playwright

- Dialog "Settings", searchbox "Search settings", list "Search results".
- A result for a setting is named "<setting>, in <page>" ("…, in Models & keys").
- A page's row: a button whose name starts with the page's name (the
  sidebar's may carry a count, "Extensions 1 needs sign-in").
- Theme: `html` gains the class `dark`. Text size: `html` gets
  `data-text-size`, and the text on the page grows.
- After a reload both are still set (they are stored in the browser).

## Gotchas

- The This Mac settings (login, notch, pet) are found by search only inside
  the desktop app; Plugins only when the server has them.

- On a phone, Settings reopens on the section list, not on the last page.
- Settings stored on the server (models, agents, blocked files) are not
  driven by this journey.
