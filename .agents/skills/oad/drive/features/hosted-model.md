# Hosted model on the first-run card

What a person on the new-session setup card sees when the server has the hosted
model on. It runs online with the OpenAgentd account the computer is signed in
to: no key. The serving endpoint decides which models exist; the app invents none.

## Sub-features

- **Signed out:** a **Hosted model** block says it needs an OpenAgentd account
  with access to the beta; **Sign in to check access** opens Settings →
  Account devices, the existing sign-in. Nothing is asked of the endpoint.
- **Signed in:** the endpoint is asked for the account's models. Only a
  catalog with a model gets the offer: **No API key needed. It runs online and
  receives your prompts, and any files or tool output in a request.** and
  **Use hosted model**. No models, no access or an answer that cannot be read
  show nothing. A service that does not answer says it could not check, with
  **Retry**: never a denial.
- **Use hosted model** records that the person read the notice, then (on a fresh
  install) makes it the default model. The backend neither offers nor builds
  the model before.
- Every other way in (sign in with a subscription, paste a key, a detected
  model) is unchanged.
- **Settings → Model providers:** signed in, the hosted model's card shows the
  account's windows and when they reset, then its one-time allowance ("About
  62M of 100M tokens left", "Ends in 18d", or "30 days from your first request"
  before it starts), read only when **Refresh** is pressed. Signing out takes
  the reading away at once; another account starts with none and gets its
  own allowance.
- **Connected only with access:** the card is under Connected once the
  endpoint listed models for the account (after **Use hosted model**); signed
  in without access it is one of the providers to add, with no Connected chip,
  and shows no per-token price. **Refresh** also asks for access again, so a
  grant or a revoke shows without reopening the card.
- **A stopped run** says why once, in the composer's place; **Reply in chat**
  gives the box back and the transcript then says it. Another provider's card
  has no Copy details (the transcript's error has its own). The hosted
  model's own refusals (access ended, off for now, a window used up, the
  allowance ended, high usage) lead with **Switch model**, show no raw code
  but offer **Copy details**, and count down to the reset live; once it passes
  the card says **You can retry now** and **Retry** leads.

## How to get to it (user POV)

- First run: the new session with no model. Settings → Model providers has the
  same notice and **Use hosted model** / **Stop using**, and the usage block with
  the allowance and its reset.

## Driving it with Playwright

- The drive backend has no account and no endpoint, so the journey answers the
  providers list's hosted-model entry and the hosted model's three calls in the
  page (`page.route`); the card is the real one. Cases against the real server
  (two accounts, caches, notice, allowance) are
  `appv3/crates/api/tests/cloud_hosted_model_e2e.rs`.
- The account is the Cloud stand-in's (`cloud-stand-in.mjs`): the journey signs
  out and in through Account devices, and the page's hosted-model entry and its
  usage answer follow the stand-in's connected fingerprint. A usage reading
  asked for another account's scope is refused, as the server does.
- The stopped-run step uses the stub's `drive:status 400` on `local:stub`: the
  hosted model's own stop cards need a model token from a signed-in account,
  which the drive backend cannot get, so they are covered by
  `web/src/__tests__/components/composer/Composer.need.test.tsx` and
  `useComposerNeed.test.ts`, and the backend by `streaming/tests/hosted.rs`.

## Gotchas

- The model id in the journey is arbitrary on purpose: the card must never show one.
- Signed out, the card is not in the Connected list: find it with the "Filter"
  box under Add a provider.
