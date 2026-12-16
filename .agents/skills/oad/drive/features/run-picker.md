# Run picker

How the next message runs: the model, its thinking level and its provider's
account. On a desktop each is a part of the run chip with its own menu; on a
phone one sheet holds the three as tabs.

## Sub-features

- Desktop: the model menu (⌘., `/model`) is a search and the models grouped
  by provider; Enter or a click picks and closes. Tab, or → at the end of the
  search, picks the highlighted model and moves to the next menu.
- Desktop: the thinking menu (⌘⇧., `/think`) lists Auto and the levels; a
  digit picks by position, ↑/↓ and Enter pick and close.
- The account menu (`/account`) shows when the provider has accounts
  (journey: cooldown).
- Phone: the sheet "Model and thinking" with a tab bar at its foot (Model,
  Thinking, Account, each only when the run has it; no bar with the model
  alone). A tap on a row picks it and the sheet stays open. A sideways swipe
  on the list changes tab. While the search has focus the bar is hidden.
- No Reset to default or Make default.

## How to get to it (user POV)

- Desktop: click the model ("Model local:stub. Change (⌘.)") or the level
  ("Thinking High. Change (⌘⇧.)") under the message box.
- Phone: tap the chip ("Model …. Change"); tap a tab or swipe the list
  sideways; tap a row. Escape or a pull down closes.

## Driving it with Playwright

- `drive.sh up` gives `anthropic:stub` the levels low, medium and high
  (`config/model_registry.yaml`), so it has a Thinking part and tab;
  `local:stub` has none.
- Desktop dialogs are named "Model", "Thinking level" and "Account"; the
  phone sheet is "Model and thinking". Thinking is the radiogroup "Thinking
  for anthropic:stub"; Auto's name goes on ("Auto, model's own"), so match
  the start.
- Phone tabs are named "<Name>: <value>" ("Thinking: High"); match the start.
- The phone swipe is `page.mouse` down, a move in steps, up, on
  `[data-run-pane=model]`; it must start more than 16px from the screen edge.
- The chip's accessible name on a phone says the level ("Model
  anthropic:stub, thinking High, …"); on a desktop the Thinking part does.
- The model request the stub logs carries `thinking: {type: "adaptive"}` and
  `output_config: {effort: "high"}` once High is picked.

## Gotchas

- `/think` is sent with the Send button; Escape closes the menu or sheet at
  both widths.
- Until the registry answers, the Models list is `aria-busy` and its rows
  carry no levels. The journey waits for the list to settle.
