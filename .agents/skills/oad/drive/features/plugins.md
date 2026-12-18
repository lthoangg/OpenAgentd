# Plugins that add to the app

A plugin folder (plugin API 1) can add a command palette entry, a tab in the
canvas and a settings page. The journey uses the example plugin,
`release-notes` (`appv3/crates/plugins/tests/fixtures/release-notes`).

## Sub-features

- Settings → Plugins: Reload, the row's "1 command · 1 panel · settings", the
  settings form (a secret field is write-only).
- The panel: the plugin's HTML page in a sandboxed frame; it calls the
  plugin's own `latest_notes` tool, which reads the saved settings.
- The palette command "Draft release notes": a toast, the panel, text in the
  composer (not sent).
- ⌘K (desktop): a plugin command shows its key (the user's, else the
  plugin's; set in the journey through `PUT /settings/keybindings`); "<plugin>
  settings" opens Settings → Plugins; the user's command files
  (`config/commands/*.md`) are under "Your commands", and a pick puts
  `/name ` in the message box.
- Reload after an edit: the new panel title shows with no restart.
- A plugin folder that fails to load: at startup a toast "Some plugins are
  not running · 1 failed to load." whose Open Plugins opens Settings →
  Plugins, where the folder shows Failed with its error. Once per tab session.
- Marketplace (Settings → Plugins, under the folders): each plugin with "by
  <author> · 1.2k installs", Add or a muted "Installed". Add opens the
  install dialog (`plugin-install.md`); its "Set up with an agent instead",
  and Add on a server without `api.plugin_install`, close Settings and open
  a new session whose composer holds `Install the "<name>" plugin
  from the marketplace: agentd plugin add <source> --path <p> --rev <commit>
  --sha256 <hash>`, not sent. A wrong fingerprint is refused with "do not
  match --sha256; nothing was installed".

## How to get to it (user POV)

- Settings → search "plugins" → Plugin folders → Reload; open the row for its
  settings.
- The panel: the canvas's + menu (the list on an empty phone panel; the
  + in the bar on a phone), or the palette's "Open Release notes".
- The command: ⌘K / Ctrl+K → "Draft release notes" (desktop; a phone has no
  palette).

## Driving it with Playwright

- The journey copies the fixture into `<sandbox>/config/plugins/release-notes`
  at the start of each run, overwriting what an earlier run edited.
- The frame's text is read with `frameLocator('iframe[title="…"]')`.
- Cross-checks: `GET /plugins/bundles/release-notes/settings` (no secret in
  it) and `GET /plugins/contributions` after the edit.
- Marketplace: serve `{"version": 1, "plugins": [...]}` at `<base>/plugins`
  on `127.0.0.1` and start with
  `DRIVE_SERVER_ENV="OPENAGENTD_MARKETPLACE_URL=<base>"`. Debug builds take a
  `file:///…` git repository as an entry's `source`; `agentd plugin check`
  prints the `sha256` to list. The stub installs with a second line
  `drive:shell agentd plugin add … --yes`. Cross-check
  `GET /plugins/marketplace` (`installed`) and the list server's log for one
  `POST <base>/plugins/<name>/installs`.

## Gotchas

- Both widths share one server: a run that renames the panel must not leave it
  renamed for the next width, hence the copy at every start.
- The failed-plugin toast is shown once per tab (sessionStorage). An open page
  hears `POST /plugins/reload`, shows the toast and marks it seen, so the
  journey goes to `about:blank` before breaking a folder, then opens the app.
- The agent's shell gets none of the server's `OPENAGENTD_*` settings, by
  design. A debug `agentd` with no folder settings, run inside the demo
  repository, takes it for a development checkout and installs under
  `code/demo/.openagentd/dev/`, and counts the install at the default
  marketplace. Put a `<sandbox>/bin/agentd` wrapper first on PATH that
  exports `OPENAGENTD_ENV=production`, the sandbox's `OPENAGENTD_*_DIR`
  folders and `OPENAGENTD_MARKETPLACE_URL`, then runs the built binary.
