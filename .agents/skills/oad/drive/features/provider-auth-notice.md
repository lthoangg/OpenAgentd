# A rejected key's notice

When the provider answers an authentication failure, the run stops and the
notice in the composer's place says the provider rejected the key and offers the
way on: **Fix key** leads (it opens Settings → Model providers at the
provider the error named), Retry stays as the secondary button because
retrying with the same key meets the same refusal, and ⌘↵ follows the
primary button.

## Sub-features

- The notice is one plain sentence; the provider's own answer is under
  Details, with Copy details.
- Fix key leads; Retry and Switch model stay secondary.
- Fix key opens Settings → Model providers at that provider; with no
  provider named, the provider list.
- ⌘↵ runs the primary button, not Retry.
- The notice, its lead and its sentence survive a reload.
- The saved key is marked: Settings shows "Key rejected" instead of
  Connected, and a new session on that provider says so in the problem strip
  without blocking Send (`rejected-key`). A request that works, or a new key,
  clears it.

## How to get to it (user POV)

- Send a message whose provider answers 401/403 (the drive stub: a prompt
  holding `drive:status 401`). The run stops; the notice takes the
  composer's place at both widths.
- "Fix key" opens Settings at the provider; Escape closes it.

## Driving it with Playwright

- `drive:status 401` in the prompt makes the stub answer HTTP 401 for the
  request, every time; the backend classifies it as an authentication
  failure (`provider_auth_failed`).
- The primary button is the one with the accent background
  (`bg-(--color-accent)`); the unit test covers the button order, the
  journey checks the lead visually.
- Settings is the dialog named "Settings"; the provider page shows the
  provider's label ("Self-hosted (OpenAI-compatible)" for the drive's
  `local:stub`). Escape closes it.

## Gotchas

- The provider the notice opens is parsed from the message ("{provider}:
  {model} rejected the request…") — the error block carries no structured
  provider field. A sentence that names no provider opens the provider
  list instead.
