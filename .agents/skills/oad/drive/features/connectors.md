# Connectors

Connectors the agent added are listed in Settings → Extensions; adding one is a chat message. Account ones sign in from their editor, from any device.

## Sub-features

- Settings → Extensions: skills, connectors and plugins in one list, with a "Show" filter (All, Skills, Connectors, Plugins, each with a count) and the ask-in-chat hint. A connector's row reads "Connector · N tools · connected", "· off", "· needs sign-in", "· waiting for your approval" or "· couldn't start: …" (with Fix, which prefills a new chat). A connector you own has a switch.
- A row opens the connector's editor: status, Sign in while it needs one (with "Waiting for sign-in in your browser…" and Cancel), its configuration, and Delete… at the foot.
- `GET /api/mcp/servers` names each connector's gallery entry (`gallery: {id, name, icon}`), so the list shows the service's name. The gallery itself has no screen now; `POST /api/mcp/gallery/<id>/enable` is what the agent (or a journey precondition) calls.
- Sign-in driven by the client: the server hands back the service's page, and the code returns to localhost (a browser on the server's machine) or through the relay page (`account.openagentd.dev/oauth/callback`) to `oauth-done.html` or `openagentd://mcp-oauth`.
- `oauth-done.html`: finishes a relayed sign-in with this browser's access key.

## How to get to it (user POV)

- **Desktop:** Settings in the sidebar foot → Extensions.
- **Phone:** Settings in the Sessions toolbar → Extensions.

## Driving it with Playwright

- Dialog "Settings", button `/^Extensions\b/` (its name may carry "1 needs sign-in"), radiogroup "Show" with radios like "Connectors 3".
- A row is a list item whose button starts with the connector's name (the service's name for a gallery one); its switch is "Turn off <name>" / "Turn on <name>", and a failed one has "Fix <name>".
- In the editor: button "Sign in" (exact), "Cancel" while waiting, "Delete…", then the dialog "Delete “<name>”?" with "Delete connector".
- Context7 needs the internet; a turned-on one reads "connected", and `GET /api/mcp/servers` lists it as ready.
- An agent reaches it through `drive:script` calling `tools.mcp({action: "call", server: "context7", …})`.

## Gotchas

- The drive's browser and backend share a machine, so `connectors` signs in through localhost. `connectors-remote` takes the other-device path: it adds `X-Forwarded-For` to every API request, so the server picks the relay page.
  - With no setting it uses the published page, `https://account.openagentd.dev/oauth/callback`. To try a changed page first, start the backend with `DRIVE_SERVER_ENV="OPENAGENTD_MCP_OAUTH_CALLBACK=<url>" drive.sh up`: the staging page (`https://staging-account.openagentd.dev/oauth/callback`), or a local copy of `account-pages/oauth/callback.html` served at `/oauth/callback`.
  - The journey stands in for Linear with a made-up code, so it ends at Linear's token endpoint refusing it (`invalid_grant`). A real approval needs a Linear login. Linear then shows as failed, with Fix, until the next run deletes it.
  - Linear advertises RFC 9207: the return must carry `iss`, or the server refuses it. A stand-in redirect has to include it too.
- A real sign-in waits on a person, up to 10 minutes, inside the server's `initialize` request; the journeys' instant made-up codes cannot show that. Checked by hand (Notion, from a phone, 2026-11-17).
- From a phone, a sign-in the server started as local (loopback) ends on `localhost:<port>/callback`, which the phone cannot open; the address it shows can be pasted into "Paste address".
- Both widths share one backend: each run deletes Context7, Notion, Linear and its hand-added server through the API first.
