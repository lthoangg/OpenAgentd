# account-pages

Static files for `https://account.openagentd.dev`, which connector sign-in uses. None of them hold secrets. Publish them with the rest of the account site.

| Path on the site | File | Used by |
|---|---|---|
| `/oauth/callback` | [`oauth/callback.html`](oauth/callback.html) | The return address (`redirect_uri`) a connector sign-in uses when the browser isn't on the server's machine. It asks the user to confirm, then passes the code on to the OpenAgentd that started the sign-in: its `oauth-done.html` page, or the `openagentd://mcp-oauth` app link. Otherwise it shows the address to copy. |

The connector gallery is not here. The app reads the marketplace's connectors list at `https://openagentd.dev/api/marketplace/v1/connectors` (unsigned, built from the public `openagentd/plugins` repository) and keeps its last good copy in its cache. The signed `/connectors/v1.json` the hosted service still serves is read only by apps up to 3.67.0.
