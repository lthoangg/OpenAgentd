# Vim mode

An off-by-default reading mode on a device with a fine pointer. With it on,
bare printable keys never type: they run from one key table, or do nothing and
show a quiet strip that names i for writing. j k h l and gg G are the arrow,
Home and End keys pressed into the area in front, r reloads the preview page
of the canvas tab in front, and Space waits as the leader off focused controls.
Turned on in Settings → Keyboard shortcuts; a phone never shows the switch.

## Sub-features

- **The switch:** Settings → Keyboard shortcuts carries a Use Vim keybindings
  switch on a device with a mouse or trackpad, stored per device. A touch
  screen shows no switch, so a phone keeps typing behavior.
- **The key table and the gate:** one table of keys (`id, label, group, keys,
  handler`) is the only list of the mode's keys; the keyboard dispatcher, the
  shortcuts sheet and the preview page's forwarded chords all read it. A bare
  printable key outside a text field runs its entry, or is swallowed with the
  quiet “Press i to write” strip. Modifier chords (⌘, Ctrl, Alt) are never
  touched, keys during IME composition are left alone, and a focused widget's
  own handler runs first. Text fields, the terminal and the preview page's own
  inputs keep every key.
- **Writing with i:** i moves focus into the composer and dismisses the strip;
  a real field then types as usual.
- **Moving with j k h l gg G:** each motion key presses the matching arrow,
  Home or End key into the focused `data-focus-region` (else the transcript),
  so the sidebar walks its rows, tabs move between triggers and the transcript
  scrolls three text lines per step, clamped at either end. Scrolling up stops
  following and shows Jump to latest. G is Shift+g; g g goes to the top.
- **Reloading with r:** r reloads the preview page of the canvas tab in front
  through the preview's own reload command; the page forwards the mode's bare
  keys while the mode is on, under the same editable guard, so a field in the
  page keeps its keys.
- **Prefixes without a timeout:** g, w and the leader (Space) open a pending
  wait held by a state machine. No timer ends it: Esc ends it, a matching
  second key runs its entry, and any other key ends it and acts as itself.
  A held first key keeps waiting. Space on a focused control that Space
  activates (native button, summary, link, checkbox/radio input, or a
  button/switch/tab/menuitem/checkbox/radio/option/link role) belongs to that
  control, not the leader, because a focused control keeps its own Space
  activation and Zed scopes Vim keys to the editor rather than workspace
  controls; a wait pending on Space ends there and the control acts.
- **File and diff viewers:** scroll-capture viewers stop counting as typing in
  the mode, so the gate and motions handle keys there.
- **The shortcuts sheet:** while the mode is on, ⌘/ (Ctrl+/) lists a Vim
  keybindings group with every entry of the key table, spelled as typed and
  Space by name.

## How to get to it (user POV)

- **Desktop:** Settings → Keyboard shortcuts, turn on Vim mode, close Settings,
  then press j, k, h, l, g g or G with the cursor over the transcript, the
  sidebar, a viewer, a tab strip or a preview page; r reloads the preview; i
  starts a message.
- **Menu:** the Keyboard Shortcuts sheet (⌘/) names the mode's keys while it
  is on.
- **Phone:** the switch is not shown; a phone keeps typing.

## Driving it with Playwright

- Settings dialog: the switch is `getByRole("switch", { name: "Vim keybindings" })`.
- The shortcuts sheet is the dialog "Keyboard shortcuts"; its Vim group is a
  `section` with the heading "Vim keybindings".
- The transcript is `getByLabel("Transcript")`; read its `scrollTop` to see
  j/k/gg/G.
- The swallowed-key strip is the text “Press i to write”.
- The composer is the textbox "Message input".

## Gotchas

- Shift+g is G (go to the last item); other shifted letters are unbound and
  swallowed with the write strip instead of typing.
- Modifier chords (Cmd, Ctrl, Alt) are never touched; the mode only owns bare
  keys.
- A press in a field, the terminal or an input inside a dialog keeps typing behavior; other keys while a dialog is open do not move the app behind it.
- The preview page's own handler on a key runs first; the mode only forwards
  keys the page left alone, and never from a field in the page.
- On a long windowed transcript the first g g draws the earlier turns as Home
  does, and a second g g reaches the very first turn.
- g, w and Space wait with no timeout; Esc ends the wait, and the next key
  otherwise acts as itself.
- Space on a focused control that Space activates presses it (or scrolls its
  native default) instead of starting the leader wait; the leader still works
  on the transcript, the page body and other areas without such a control.
