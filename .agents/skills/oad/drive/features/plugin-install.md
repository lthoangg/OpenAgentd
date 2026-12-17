# Installing and removing plugins in Settings

A marketplace plugin installs from a dialog in Settings → Plugins, with no
chat, and an installed plugin is removed from its details
(`POST /plugins/marketplace/<id>/install`, `DELETE /plugins/bundles/<name>`,
both on servers with `api.plugin_install`).

## Sub-features

- Add on a marketplace row: a dialog with the byline, "Adds … · Asks for …",
  "Pinned to commit <7> · files checked by fingerprint", a connector warning
  when it adds one, and "Set up with an agent instead".
- Install plugin installs that commit. When the marketplace moved on, the
  dialog says so and shows the new commit.
- `openagentd://plugin/<id>` and `/settings/plugins?install=<id>` open the
  same dialog; a link never installs.
- A plugin's details end in a Remove row; Remove plugin asks first (Cancel
  focused) and removes its folder, or only the link.

## How to get to it (user POV)

- Settings → search "marketplace" → Marketplace → Add.
- Settings → Plugins → a plugin → Remove plugin.

## Driving it with Playwright

- Start the drive with
  `DRIVE_SERVER_ENV="OPENAGENTD_MARKETPLACE_URL=http://127.0.0.1:8793/v1"`.
  The journey serves that marketplace itself (`PLUGIN_MARKET_PORT` changes
  the port) from a git repository in the sandbox, so nothing is fetched
  from or counted at openagentd.dev. Debug builds only: release builds take
  neither an `http://` marketplace nor a `file://` source.

## Gotchas

- With that setting, `plugin-updates` sees this journey's list instead of
  the real one and fails; run them in separate drives.
