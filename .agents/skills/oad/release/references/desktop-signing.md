# Desktop release signing (runbook)

Read this when you set, renew or revoke a desktop signing secret, change the
`sign` or `sign-windows` jobs of `release-desktop.yml`, or triage a failed
signing run.

Build jobs never get a signing secret or an `environment:`; that rule also
stands in `desktop/src-tauri/AGENTS.md`.

## macOS release signing (runbook)

`release-desktop.yml` builds with no secrets; only its `sign` job, in the
`release-macos` environment (your approval; `main` and `v*` only), signs,
notarizes and writes updater `.sig` files via
`desktop/scripts/sign-macos-release.sh`. Build jobs must never get a signing
secret or an `environment:` (`scripts/tests/test_release_signing_isolation.py`).

Secrets in `release-macos` (set with `gh secret set <NAME> --env release-macos`):

| Secret | Value |
|---|---|
| `APPLE_CERTIFICATE` | base64 of the Developer ID Application `.p12` (`base64 -i cert.p12`) |
| `APPLE_CERTIFICATE_PASSWORD` | its export password |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: <Name> (<TEAMID>)` |
| `APPLE_TEAM_ID` | Team ID |
| `APPLE_API_KEY` / `APPLE_API_ISSUER` | App Store Connect API key ID / issuer ID (role *Developer*) |
| `APPLE_API_KEY_P8` | contents of `AuthKey_<id>.p8` |
| `KEYCHAIN_PASSWORD` | any random string (`openssl rand -base64 24`) |
| `TAURI_SIGNING_PRIVATE_KEY` / `_PASSWORD` | updater minisign key (`scripts/generate_updater_keys.sh`) |

- Renewal: the Developer ID certificate lasts 5 years. Create the new one
  before expiry and replace the two certificate secrets; the Team ID, and so
  the designated requirement and users' privacy grants, stay the same.
  Releases already shipped stay valid (secure timestamp).
- Leak: revoke the certificate (developer.apple.com → Certificates) or the API
  key (App Store Connect → Users and Access → Integrations), then replace the
  secrets. Revoking a Developer ID certificate also invalidates apps signed with
  it after the revocation date Apple sets, so ask Apple to pick the date.
- Keep the `.p12`, `.p8` and their passwords in a password manager, never in
  the repository or a repo-level secret.

## Windows release signing (runbook)

The `sign-windows` job of `release-desktop.yml` sends the MSI from the build
to SignPath Foundation, which signs `OpenAgentd.exe`, the sidecar's
`agentd.exe` and the MSI, and uploads the signed MSI as
`openagentd-desktop-windows-x86_64`. The `sign` job then makes the updater
`.sig` from that MSI (signing changes its bytes). `sign-windows` reads only
the two `SIGNPATH_*` secrets and has no GitHub environment: the token submits
requests, and SignPath asks for approval itself. Only `sign` and
`sign-windows` may read signing secrets
(`scripts/tests/test_release_signing_isolation.py`).

Repository settings (`gh variable set <NAME>`, `gh secret set <NAME>`):

| Name | Kind | Value |
|---|---|---|
| `SIGNPATH_API_TOKEN` | secret | API token of the SignPath CI user (submitter only) |
| `SIGNPATH_ORGANIZATION_ID` | secret | SignPath organization ID (a secret so logs mask it) |
| `SIGNPATH_PROJECT_SLUG` | variable | SignPath project slug |
| `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | variable | artifact configuration for the MSI |
| `SIGNPATH_SIGNING_POLICY_SLUG` | variable | the mode, below |

`SIGNPATH_SIGNING_POLICY_SLUG` selects the mode; the workflow never changes:

- unset or `off`: no request; the unsigned MSI is published as before.
- `test-signing`: only a `platform: windows` run sends a request. That run
  skips `sign` and `publish`, so the test certificate never reaches a
  release or `latest.json`; full releases ship unsigned. A test request may
  complete without an approval click.
- `release-signing`: every run that builds the MSI sends a request, and
  SignPath waits for your approval. The job verifies that the MSI and both
  programs carry a signature Windows trusts.

The request passes the release version as the parameter `version`, so the
artifact configuration must declare it; the uploaded file is
`OpenAgentd_<version>_x64_en-US.msi` with the same version.

- Approval: a `release-signing` request waits up to 60 minutes. Before you
  approve it, check the origin SignPath shows: this repository, branch
  `main`, and the commit of the release.
- Rejected or not approved in time: `sign-windows` fails, `sign` and
  `publish` do not run, and nothing is published (macOS included). "Re-run
  failed jobs" sends a new request; SignPath allows at most three re-runs of
  one workflow run.
- Test a change: set `test-signing` and dispatch with `platform: windows`;
  the "Verify the signatures" step lists each file's signer.
- Leak: revoke the API token in SignPath and replace the secret. The token
  cannot get a `release-signing` request signed without your approval.
- When `release-signing` first ships, add to the Windows desktop entry of
  `documents/docs/features/distribution-and-updates.md`: the MSI, the app
  and its backend are signed by SignPath Foundation, tagged with that
  release.
