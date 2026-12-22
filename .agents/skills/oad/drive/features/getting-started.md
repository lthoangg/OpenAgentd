# Getting started

What a newcomer sees after connecting a model, and how to see it again.

## Sub-features

- With no usable model the new session shows the model setup card; using a
  detected model replaces it with the question **How will you use
  OpenAgentd?** (no toast; a muted line says which model replies use): Writing software keeps Developer, Other work picks the Ask
  first preset, Skip changes nothing. Someone whose permissions are already
  set is not asked. The answer is the preset (Settings → Permissions); no job
  title is typed or stored.
- Then a **You're set** card: tips for search, `@`, **Tell it about you**
  (its Start button opens the `/onboard` form), plans, choosing a workspace
  and what runs unasked (it names the preset in use), and Done. On a phone
  Done stays above the message box.
- Once the `/onboard` form was sent, the **Tell it about you** row says
  **Saved** in place of Start, until the app is reloaded.
- Done closes it for good. **Getting started** offers both again on a new
  session: the question, now with the preset in force marked and a change
  saved, then the tips.
- On a touch screen the tips name no keys and point at the + menu.
- With no model connected a new session's Send is blocked with the reason
  "Connect a model above to send this." and the text stays; connecting the
  detected model unblocks it and the same text sends, no reload.

## How to get to it (user POV)

- **First run:** connect a model on the new session.
- **Any width:** Settings → About → Getting started → Show again.
- **Desktop:** ⌘K, "Getting started"; in the desktop app, Help → Getting
  Started.
- **Blocked Send:** new session with no default model (`ctx.setDefaultModel(null)`), type, press Send.

## Driving it with Playwright

- The journey clears the default model by removing the `model:` line of the
  sandbox's `config/agents/openagentd.md` (`ctx.setDefaultModel(null)`), uses
  the stub as the detected local model, then puts `local:stub` and Developer
  back.

## Gotchas

- A new session keeps the model of the chat it was started from, so it can
  have one with no default model set. A desktop `/` can restore the last chat,
  so the journey first seeds one that ran on the default and has none.
