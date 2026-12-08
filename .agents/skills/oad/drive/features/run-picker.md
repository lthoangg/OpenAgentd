# Run picker

How the next message runs: the model, its thinking level and its provider's
account, all on one pane.

## Sub-features

- The model search and list, grouped by provider. Enter picks the
  highlighted model and closes; a click or tap picks it and keeps the picker
  open while the model has levels or several accounts.
- A footer for the checked model: Thinking as one row of segments (Default
  first while the model decides), and Account when the provider has two or
  more.
- ⌥→/⌥← (Alt elsewhere) step the highlighted model's level from the search;
  Tab moves into Thinking, where ←/→, Home/End and 0–9 pick.
- `/think` opens with the keys on Thinking.
- No Reset to default or Make default.

## How to get to it (user POV)

- The model chip in the composer ("Model local:stub. Change") opens "Model
  and thinking": a popover on desktop, a bottom sheet on a phone.
- Desktop: type to search, ⌥→ to set the level, Enter to close.
- Phone: tap a model, tap a level, pull the sheet down (or Escape).

## Driving it with Playwright

- `drive.sh up` gives `anthropic:stub` the levels low, medium and high
  (`config/model_registry.yaml`), so it has a Thinking row; `local:stub` has
  none.
- Thinking is the radiogroup "Thinking for anthropic:stub". Its radios are
  named by level; Default's name goes on ("Default, the model's own
  level"), so match the start.
- A level stepped with ⌥→ is announced in the picker's `status` region
  ("Thinking: High"), since focus stays in the search.
- The chip's accessible name says the level: "Model anthropic:stub, thinking
  High. Change…".
- The model request the stub logs carries `thinking: {type: "adaptive"}` and
  `output_config: {effort: "high"}` once High is picked: the stub is newer
  than budget thinking, so `anthropic.rs` sends it adaptive thinking.

## Gotchas

- `/think` is sent with the Send button; the picker then opens over the
  composer, and Escape closes it at both widths.
- Until the registry answers, the Models list is `aria-busy` and its rows
  carry no levels, so a pick closes the picker. The journey waits for the
  list to settle: with plugins loaded the registry is slow enough that typed
  keys beat it about one run in three.
- A level stepped with the arrows saves about 300 ms after the last press;
  closing sends it at once. Check the chip after the picker closes.
