# Plugins that add to the app

A plugin folder (plugin API 1) can add a command palette entry, a tab in the
Review panel and a settings page. The journey uses the example plugin,
`release-notes` (`appv3/crates/plugins/tests/fixtures/release-notes`).

## Sub-features

- Settings → Plugins: Reload, the row's "1 command · 1 panel · settings", the
  settings form (a secret field is write-only).
- The panel: the plugin's HTML page in a sandboxed frame; it calls the
  plugin's own `latest_notes` tool, which reads the saved settings.
- The palette command "Draft release notes": a toast, the panel, text in the
  composer (not sent).
- Reload after an edit: the new panel title shows with no restart.

## How to get to it (user POV)

- Settings → search "plugins" → Plugin folders → Reload; open the row for its
  settings.
- The panel: the Review panel's + menu (launcher on an empty panel; the + in
  the bar on a phone), or the palette's "Open Release notes".
- The command: ⌘K / Ctrl+K → "Draft release notes" (desktop; a phone has no
  palette).

## Driving it with Playwright

- The journey copies the fixture into `<sandbox>/config/plugins/release-notes`
  at the start of each run, overwriting what an earlier run edited.
- The frame's text is read with `frameLocator('iframe[title="…"]')`.
- Cross-checks: `GET /plugins/bundles/release-notes/settings` (no secret in
  it) and `GET /plugins/contributions` after the edit.

## Gotchas

- Both widths share one server: a run that renames the panel must not leave it
  renamed for the next width, hence the copy at every start.
