# Vim mode

An off-by-default reading mode on a device with a fine pointer: bare j and k
scroll the reading surface in front three text lines, and bare r reloads the
preview page of the canvas tab in front. Turned on in Settings → Keyboard
shortcuts; a phone never shows the switch.

## Sub-features

- **The switch:** Settings → Keyboard shortcuts carries a Use Vim keybindings switch on a
  device with a mouse or trackpad, stored per device. A touch screen shows no
  switch, so a phone keeps typing behavior.
- **Reading with j/k:** on the transcript, j scrolls down and k up by three
  text lines, clamped at either end. Scrolling up stops following and shows
  Jump to latest.
- **Reloading with r:** r reloads the preview page of the canvas tab in front
  through the preview's own reload command; the page forwards the key while
  the mode is on, under the same editable guard.
- **The shortcuts sheet:** while the mode is on, ⌘/ (Ctrl+/) lists a Vim keybindings
  group with the mode’s keys, spelled as typed.

## How to get to it (user POV)

- **Desktop:** Settings → Keyboard shortcuts, turn on Vim mode, close Settings,
  then press j or k with the cursor over the transcript, the sidebar or a
  preview page; r reloads the preview.
- **Menu:** the Keyboard Shortcuts sheet (⌘/) names the mode's keys while it
  is on.
- **Phone:** the switch is not shown; a phone keeps typing.

## Driving it with Playwright

- Settings dialog: the switch is `getByRole("switch", { name: "Vim keybindings" })`.
- The shortcuts sheet is the dialog "Keyboard shortcuts"; its Vim group is a
  `section` with the heading "Vim keybindings".
- The transcript is `getByLabel("Transcript")`; read its `scrollTop` to see j/k.

## Gotchas

- The mode's keys are bare letters, so a press with Shift held (J) does not
  scroll; it types.
- A press in a field, a file or diff viewer, the terminal or an open dialog
  keeps typing behavior.
