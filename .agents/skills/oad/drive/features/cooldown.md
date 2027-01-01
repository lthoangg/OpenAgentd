# Key and account cooldowns

A provider with several API keys or accounts moves a turn on to the next one
when the one in use is rate-limited, and skips the limited one until its
cooldown ends. The limited row then turns ready again by itself.

## Sub-features

- The transcript notes the switch: "… was rate-limited. Continuing on …
  with the same model."
- Run picker: the limited account's row says "Cooling down" until the
  cooldown ends, then drops it while the picker stays open. On a desktop the
  band's Account row opens the accounts as a menu beside the picker (a pick
  or Escape closes only the menu); in the phone sheet they are a group under
  the models.
- Settings → Model providers → the provider: the limited row says "Rate
  limited. Skipped until it resets in Ns.", which leaves when the cooldown
  ends, without a reload.
- An open provider is rows in the provider list's one frame: its keys split
  by a hairline, then "Models · N available" as its last row. The journey
  opens the models and photographs the page in the light and the dark theme.
- Picking a cooling account in the picker locks the session to it and tries
  it again at once.
- A provider with one key or account still has the account menu: one row,
  checked, and no note about moving on. A provider that reports usage shows
  that account's limits and reset times as the note instead (unit-tested in
  `RunAccountMenu.test.tsx`; 9Router reports none, so the journey checks only
  the one row: it deletes the spare key at the end).
- A signed-in account whose usage shows a window at 100% (or a reached spend
  cap) reads "Weekly limit reached. Skipped until it resets in …" in Settings,
  once its Refresh has read it (opening Settings reads no usage), before any request fails and after a restart (journey
  `usage-limit`).

## How to get to it (user POV)

- Add a second key or account in Settings → Model providers; both join
  the rotation.
- The model chip in the composer, or `/think`, opens the picker; the
  provider's accounts are under Account (desktop: the band's row).

## Driving it with Playwright

- The journey points 9Router (`router9`) at the stub with two stored keys
  (`ctx.modelUrl` as `ROUTER9_BASE_URL`); Local and Anthropic are pinned
  by the environment, so their stored keys are not tried.
- `drive:limit <seconds>` makes the stub answer HTTP 429 with that
  `Retry-After` for the key `drive-limited`, and the usual reply for any
  other key. The cooldown is that wait plus the backend's 2 s clock-skew
  buffer.
- The journey deletes every 9Router key first, so the other width's keys
  (and whose turn it is) do not change which key a turn starts on,
  and deletes them again when it ends, pass or fail: a 9Router "stub" left in
  the model picker would make later journeys (`protocols`, `run-picker`) find
  two `stub` options.
- `usage-limit` cannot sign in to a real provider: it adds two ChatGPT
  accounts to the `/settings/providers` answer and serves their `/usage`
  from the journey (`page.route`), so only the Settings rendering is real.

## Gotchas

- After the first switch the session stays on the second key, so a second limit
  needs the session locked to the first key (pick it in the picker).
- The switch note is not on screen once the turn has finished; the chip's
  name ("…, account Spare …") says which key served it.
- A phone's Settings button is on the home screen, so the journey opens `/`
  before Settings; the "left open" check still runs without a reload.
