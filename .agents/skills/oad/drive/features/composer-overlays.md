# Composer overlays

What opens from the composer and the live end of the transcript, in the dark
theme: a running tool row, the waiting line's list, the "@" list, the "+"
menu and the run picker, and the canvas strip beside the chat. The journey
keeps a close-up of each beside the full-page shot, for the eye.

## Sub-features

- A running tool row has no "running…" word: a light sweeps over its name
  and target, and the timer counts. On a phone the run line above the
  composer ("Running · step n · 0:04") slides open with it and shut after it.
- The waiting list is a menu: a running command wears the live mark, Stop is
  quiet.
- A popover's own padding (the "+" menu's 4px) wins over the default 14px.
- On a phone, closing the "+" sheet does not put focus back in the message
  box unless the keyboard was up as it opened, so no keyboard comes up.
- The "@" list's lit row keeps its inset on both sides.
- The run picker: on a desktop the search names the list's keys (↑↓ ↵) and
  the foot the band's (⌥←→ thinking, ⇥ account when it has one, Esc close); the phone sheet is
  titled "Model". A search moves the band to its best match: "For <model>"
  (phone: "Thinking for <model>", pinned at the sheet's foot) with every
  level named in full ("Extra high", not "XHigh"). Closing without a pick
  leaves the model as it was.
- The canvas tab strip sits on the chat's tone with no line under it.

## How to get to it (user POV)

- Send anything that runs a tool; a background command the agent waits for
  shows "Waiting for 1 command" under the transcript.
- Type "@" in the message box; "+" and the model chip sit under it.
- The canvas button in the chat header.

## Driving it with Playwright

- Close-ups land as `composer-overlays-<width>-closeup-<name>.png` in the
  evidence folder (`OUT_DIR`).
- Screenshots run with reduced motion, so the sweep rests on the muted tone;
  the check is the `.oa-shimmer` element, not the picture.
- Only `anthropic:stub` has thinking levels (drive.sh writes them to the
  model registry), so the band step searches for it.
- A sheet takes focus a frame after it shows: wait for the message box to
  lose focus before tapping outside, as a user looks before tapping.

## Gotchas

- The demo repository has two files, so the "@" list does not scroll; a
  scroll bar's room shows only with a mouse attached on a real Mac.
- The running-tool step at phone width failed once in three runs (the row
  was not found while the 4 s command ran); a rerun passed.
