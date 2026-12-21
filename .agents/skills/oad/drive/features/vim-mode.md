# Vim mode

An off-by-default reading mode on a device with a fine pointer. With it on,
bare printable keys never type: they run from one key table, or do nothing and
show a quiet strip that names i for writing. j k h l and gg G are the arrow,
Home and End keys pressed into the area in front, H and L step to the previous
and next session, gt and gT step to the previous and next canvas tab, g1 to g9
pick the canvas tab at that position (g9 the last), r reloads the preview page
of the canvas tab in front, and the leader (Space by default, or the recorded
leader key) opens a quiet next-keys strip at the bottom of the window.
Turned on in Settings → Keyboard shortcuts; a phone never shows the switch.

## Sub-features

- **The switch:** Settings → Keyboard shortcuts carries a Use Vim keybindings
  switch on a device with a mouse or trackpad, stored per device. A touch
  screen shows no switch, so a phone keeps typing behavior.
- **The key table and the gate:** one table of keys (`id, label, group, keys,
  handler`) is the only list of the mode's keys; the keyboard dispatcher, the
  shortcuts sheet and the preview page's forwarded keys all read it. A bare
  printable key outside a text field runs its entry, or is swallowed with the
  quiet “Press i to write” strip. Modifier chords (⌘, Ctrl, Alt) are never
  touched, keys during IME composition are left alone, and a focused widget's
  own handler runs first. Text fields, the terminal and the preview page's own
  inputs keep every key.
- **Writing with i:** i moves focus into the composer and dismisses the strip;
  a real field then types as usual.
- **Moving with j k h l gg G:** each motion key presses the matching arrow,
  Home or End key into the focused `data-focus-region` (else the transcript).
  In the sidebar j and k walk visible rows, h climbs from a session to its
  workspace (and folds an open group) and l opens a folded group or enters its
  first session, like Left and Right; Enter opens the focused row. On the
  canvas tab strip h and l are previous and next tab, wrapping and moving
  focus; stepping onto a terminal tab with a strip key keeps focus in the
  strip instead of letting the terminal's autofocus take it into the shell.
  File previews (source and rendered markdown), diff tabs and the dock's other
  scrolling views (Plan, Result, Changes, Commit, Command, Attachment,
  History) scroll three computed text lines per step, clamped at either end.
  The transcript scrolls the same three text lines and scrolling up stops
  following and shows Jump to latest. G is Shift+g; g g goes to the first row,
  first tab or top of the scrolling area in front; G goes to its last row,
  last tab or bottom.
- **Stepping sessions with H and L:** H goes to the previous session and L to
  the next top-level session in the sidebar's recent-activity order, wrapping
  at both ends. Both call the same open action as a sidebar row (the session
  switcher's `applySessionSelection`); one session or none does nothing.
  After a step, focus returns to the area the key came from, so repeated H or
  L step again without clicking the reading area and the composer stays empty;
  a sidebar row or dock control keeps its focus, and a closed dock falls back
  to the transcript.
- **Picking canvas tabs with g t, g T and g 1–g 9:** gt goes to the next canvas
  tab and gT to the previous one, wrapping like the dock tab step chords; g1
  through g8 open the tab at that position and g9 opens the last tab, like the
  dock tab shortcuts. Focus follows only when it was already in the dock; a
  closed dock, one-tab strip or missing position does nothing.
- **Reloading with r:** r reloads the preview page of the canvas tab in front
  through the preview's own reload command; the page forwards bare keys it
  left unhandled while the mode is on, and the host replays them on the frame
  through the key gate, so j and k scroll the page three lines, g g goes to its
  top and G to its bottom, and a page that handles its own key keeps it. Fields
  in the page keep their keys, and a focused control keeps Space.
- **Prefixes without a timeout:** g, w and the leader open a pending
  wait held by a state machine. No timer ends it: Esc ends it, a matching
  second key runs its entry, and any other key ends it and acts as itself.
  A held first key keeps waiting. Space on a focused control that Space
  activates (native button, summary, link, checkbox/radio input, or a
  button/switch/tab/menuitem/checkbox/radio/option/link role) belongs to that
  control, not the leader, because a focused control keeps its own Space
  activation and Zed scopes Vim keys to the editor rather than workspace
  controls; a wait pending on Space ends there and the control acts. While
  the mode is on, Space no longer pages the transcript.
- **The next-keys strip:** while a prefix waits, a quiet strip at the bottom
  of the window lists the keys that may follow it, read from the key table so
  a key another part adds appears with no second edit and a key the app does
  not have is never listed. The leader opens the top level (every key the
  mode has); a group key such as g opens its next level (g g, g t, g T and
  g 1–g 9); Esc ends the wait
  from any level; Backspace goes up one level and closes it at the top; a key the strip does not list ends it and
  acts as itself. The strip takes no pointer and no focus, has no timer, and is
  absent whenever no prefix waits. A prefix with no continuation in the table
  yet (w before the area keys are added) shows no strip row.
- **The leader setting:** beside the Vim switch in Settings → Keyboard
  shortcuts, when the mode is on, a Leader key row shows the current key
  (Space by default) and a Change button that records one printable key with
  the page's recorder. Keys the mode already uses are refused, Escape cancels,
  and the recorded key is stored on this device and used by the key table, the
  strip and the shortcut sheet.
- **Dock viewers:** scroll-capture viewers stop counting as typing in the
  mode, so the gate and motions handle keys there; the file preview, diff tab
  and the dock's other scrolling views answer j, k, g g and G on their scroll
  container.
- **The shortcuts sheet:** while the mode is on, ⌘/ (Ctrl+/) lists a Vim
  keybindings group with every entry of the key table, spelled as typed and
  Space by name.

## How to get to it (user POV)

- **Desktop:** Settings → Keyboard shortcuts, turn on Vim mode, close Settings,
  then press j, k, h, l, g g or G with the cursor over the transcript, the
  sidebar, a viewer, a tab strip or a preview page; H and L step sessions,
  gt and gT step canvas tabs and g1 to g9 pick one; r reloads the preview; i
  starts a message; the leader (Space by default) opens the next-keys strip,
  where g opens its level, Backspace goes back and Esc closes it.
- **Menu:** the Keyboard Shortcuts sheet (⌘/) names the mode's keys while it
  is on.
- **Phone:** the switch is not shown; a phone keeps typing.

## Driving it with Playwright

- Settings dialog: the switch is `getByRole("switch", { name: "Vim keybindings" })`;
  the leader row's button is `getByRole("button", { name: "Change the leader key" })`
  and the page's status line says what it waits for and saved.
- The next-keys strip is `getByRole("status", { name: "Next keys" })`; its
  rows name the keys and labels from the key table. It is absent when no
  prefix waits.
- The shortcuts sheet is the dialog "Keyboard shortcuts"; its Vim group is a
  `section` with the heading "Vim keybindings".
- The transcript is `getByLabel("Transcript")`; read its `scrollTop` to see
  j/k/gg/G.
- Sidebar: workspace header buttons are `Open workspace demo` (its
  `aria-description` is `Expanded` or `Collapsed`), `Collapse workspace demo` /
  `Expand workspace demo`; focused session rows carry `data-sidebar-session`.
- Viewers and the dock's scrolling views: the file preview scroll container
  carries `data-scroll-capture="true"`; the diff tab, the dock's other
  scrolling views and the PDF page list carry `data-scroll-view=""`; read
  the scroller's `scrollTop`.
- Canvas tab strip: the active tab is the canvas's `button[aria-current="true"]`;
  every tab button carries `data-dock-tab` with its id, in strip order.
- Preview page: `iframe[title="Preview page of <file>"]`; focus the body for
  j/k, a page field for keeping keys, a page element with its own key handler
  for keeping the page's key.
- Terminal: the textbox "Terminal input"; F6 leaves the dock area for the next area (the sidebar) and Shift+F6 returns to the terminal.
- The swallowed-key strip is the text “Press i to write”.
- The composer is the textbox "Message input".

## Gotchas

- Shift+g is G (go to the last item), Shift+H and Shift+L step sessions and
  Shift+T goes to the previous canvas tab; other shifted letters are unbound
  and swallowed with the write strip instead of typing.
- Modifier chords (Cmd, Ctrl, Alt) are never touched; the mode only owns bare
  keys.
- A press in a field, the terminal or an input inside a dialog keeps typing behavior; other keys while a dialog is open do not move the app behind it. A focused control in the dock keeps its own Home and End instead of scrolling the preview page.
- Ctrl+d, Ctrl+u and z are not bound: PageUp and PageDown stay native and no area draws a cursor line.
- H and L put focus back in the area they were pressed from (the transcript when focus was on the page), so repeated H or L keep stepping without a click; a session opened by a click or Enter still starts in the composer as before.
- The preview page's own handler on a key runs first; the mode only forwards
  keys the page left alone, and never from a field in the page (shadow DOM
  fields included).
- Plain Left and Right step the canvas tab strip, and Right on an open
  sidebar workspace enters its first session, with Vim mode off too. A field
  inside a tab, such as the terminal's rename box, keeps its arrow keys.
- After a strip key opens a terminal tab, focus stays in the strip; click in
  the terminal, or switch to another tab and back, to focus the shell as
  before.
- The terminal keeps every key for its shell; F6 moves focus out of the
  terminal's dock area and Shift+F6 returns to it. (xterm gives F6 and
  Shift+F6 back to the window's area shortcut; a shell has no F6.)
- On a long windowed transcript the first g g draws the earlier turns as Home
  does, and a second g g reaches the very first turn.
- g, w and the leader wait with no timeout; Esc ends the wait, Backspace goes
  up one level (and closes it at the top), and the next key otherwise acts as
  itself. The strip reads the key table, so w lists nothing today because the
  table has no key after w yet.
- Space on a focused control that Space activates presses it (or scrolls its
  native default) instead of starting the leader wait; the leader still works
  on the transcript, the page body and other areas without such a control.
  With the mode on, Space never pages the transcript, even when the leader is
  another key.
