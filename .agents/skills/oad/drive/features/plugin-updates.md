# Automatic plugin updates

Installed marketplace plugins move to their newest reviewed pin once a day
(`appv3_api::plugin_updates`, which runs `agentd plugin update --auto`). An
update that asks for nothing new installs; one that asks for more waits.

## Sub-features

- Marketplace row of an installed plugin: "Updated automatically to <rev> ·
  2h ago", or "The update to <rev> didn't load, so the previous version was
  put back."
- A waiting update: "Update needs your OK. It asks for: …" and an Update
  button (`POST /plugins/bundles/<name>/update`).
- "Update plugins automatically" switch at the top of the Marketplace
  section (`plugin_auto_update: false` in settings.yaml when off). Hidden
  when the marketplace is off.
- Each row's "Adds 3 commands · … · Asks for net, workspace" line, from the
  list's `adds` (only on lists built with it).

## How to get to it (user POV)

- Settings → search "marketplace" → Marketplace.

## Driving it with Playwright

- The journey takes the first two entries of the real marketplace list,
  writes stand-in plugin folders with their names and a
  `config/plugin-installs.json` with one pending and one updated record, and
  removes both afterwards.
- It does not press Update: that fetches the plugin from its source. The
  install path is covered by `appv3/crates/cli/tests/plugin.rs`
  (`update_installs_a_pin_…`) and the web test of PluginMarketplace.

## Gotchas

- Needs the network: with the marketplace unreachable the list is empty and
  the first step fails.
