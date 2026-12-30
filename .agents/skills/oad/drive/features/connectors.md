# Connectors

Settings → Connectors (under the sidebar's Extensions heading) lists the connectors you added, then the ready-made ones to add. The agent can add one too, when asked in a session. Account ones sign in from the list's button or from their editor, from any device.

## Sub-features

- Settings → Connectors, "Added N": an added row reads "N tools · connected", "Off", "Needs sign-in", "Waiting for your approval" or "Couldn't start. Fix asks the agent to sort it out." (with Fix, which prefills a new session). A connector you own has a switch. With none added the section is gone.
- "Add a connector N": the signed gallery list minus what is added; a filter (name, description, example), the first four, then "Show N more". A row has the logo, what it does, "Try: “…”", and one button: Add (free), Add and sign in (opens the service's page on the click, then shows "Waiting for sign-in in your browser…" with Cancel), Add with key (the row opens with a password field, Cancel and Add; only organization lists have these) or Update. A list that fails to load says "Couldn't load ready-made connectors." with Retry.
- A row opens the connector's editor: status, Sign in while it needs one (with "Waiting for sign-in in your browser…" and Cancel), its configuration, and Delete… at the foot.
- `GET /api/mcp/servers` names each connector's gallery entry (`gallery: {id, name, icon}`), so the list shows the service's name. The page reads `GET /api/mcp/gallery` and adds with `POST /api/mcp/gallery/<id>/enable`, as the agent does.
- Sign-in driven by the client: the server hands back the service's page, and the code returns to localhost (a browser on the server's machine) or through the relay page (`account.openagentd.dev/oauth/callback`) to `oauth-done.html` or `openagentd://mcp-oauth`.
- `oauth-done.html`: finishes a relayed sign-in with this browser's access key.

## How to get to it (user POV)

- **Desktop:** Settings in the sidebar foot → Connectors.
- **Phone:** Settings in the Sessions toolbar → Connectors.

## Driving it with Playwright

- Dialog "Settings", button `/^Connectors\b/` (its name may carry "2 connectors" or "1 needs sign-in"), then the heading "Connectors" (level 1).
- Regions "Added N" and "Add a connector N". An added row is a list item whose button starts with the connector's name (the service's name for a gallery one); its switch is "Turn off <name>" / "Turn on <name>", and a failed one has "Fix <name>". A ready-made row is a list item whose text starts with the name; the filter is the region's searchbox.
- In the editor: button "Sign in" (exact), "Cancel" while waiting, "Delete…", then the dialog "Delete “<name>”?" with "Delete connector".
- Hugging Face is the free one; it needs the internet. A turned-on one reads "connected", and `GET /api/mcp/servers` lists it as ready.
- An agent reaches it through `drive:script` calling `tools.mcp({action: "call", server: "huggingface", tool: "hub_repo_details", …})`, which works without a Hugging Face login.

## Gotchas

- The list is the marketplace's `https://marketplace.openagentd.dev/api/v1/connectors`, or the server's cache of it; with neither (offline, first run) the gallery is empty, as it is with `DRIVE_SERVER_ENV="OPENAGENTD_MARKETPLACE=off"`. To drive set entries, serve `{"version": 1, "connectors": [...]}` at `<base>/connectors` on `127.0.0.1` and point `OPENAGENTD_MARKETPLACE_URL` at the base (`appv3/crates/api/tests/mcp_gallery.rs` does this).
- No published entry needs a key, and an organization list must be signed with its own key. The Add with key step therefore answers the list and the add itself, in the browser (`page.route`): it checks the row, not the server's key storage (`appv3/crates/api/tests/mcp_gallery.rs`).
- The drive's browser and backend share a machine, so `connectors` signs in through localhost. `connectors-remote` takes the other-device path: it adds `X-Forwarded-For` to every API request, so the server picks the relay page.
  - With no setting it uses the published page, `https://account.openagentd.dev/oauth/callback`. To try a changed page first, start the backend with `DRIVE_SERVER_ENV="OPENAGENTD_MCP_OAUTH_CALLBACK=<url>" drive.sh up`: the staging page (`https://staging-account.openagentd.dev/oauth/callback`), or a local copy of `account-pages/oauth/callback.html` served at `/oauth/callback`.
  - The journey stands in for Linear with a made-up code, so it ends at Linear's token endpoint refusing it (`invalid_grant`). A real approval needs a Linear login. Linear then shows as failed, with Fix, until the next run deletes it.
  - Linear advertises RFC 9207: the return must carry `iss`, or the server refuses it. A stand-in redirect has to include it too.
- A real sign-in waits on a person, up to 10 minutes, inside the server's `initialize` request; the journeys' instant made-up codes cannot show that. Checked by hand (Notion, from a phone, 2026-11-17).
- From a phone, a sign-in the server started as local (loopback) ends on `localhost:<port>/callback`, which the phone cannot open; the address it shows can be pasted into "Paste address".
- Both widths share one backend: each run deletes Hugging Face, Notion, Linear and its hand-added server through the API first.
