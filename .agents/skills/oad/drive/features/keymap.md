# Keyboard shortcuts in Settings

Settings → Keyboard shortcuts changes any app shortcut and any plugin
command's key. The keymap is kept by the server (`keybindings.json`), so
every app connected to it uses the same keys.

## Sub-features

- Rows by area (App, Chat, Canvas, Moving around, Dialogs and viewers), then
  Plugins: each plugin command, with the plugin's default key if it has one.
- The key is the button: pressing it records the next key press that carries
  ⌘/Ctrl (or ⌃ on a Mac); Escape cancels. Remove shows while it listens. A
  changed row offers Reset.
- A key used twice says "Also used by …" on both rows.
- A recorded key works at once; the old key stops working.
- A plugin's `contributes.keybindings` key runs its command.
- No shortcut fires while typing: every key needs ⌘/Ctrl.

## How to get to it (user POV)

Settings → General → Keyboard shortcuts, or search Settings for "keyboard".

## Driving it with Playwright

- The journey writes the `key-demo` plugin into the sandbox and clears the
  keymap with `PUT /settings/keybindings` first.
- Cross-check: `GET /settings/keybindings`.
- A phone opens the page only; recording needs a keyboard.

## Gotchas

- The desktop app's menu bar still shows its own accelerators.
- Plugin keys work once the keymap and the plugin's commands have loaded
  from the server, a moment after the page opens; the journey presses until
  the toast shows. The app's own rebound keys hold from the first key press
  (kept on the device, `oa.appShortcuts.v1`).
