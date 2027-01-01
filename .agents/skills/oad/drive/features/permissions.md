# Tool permissions

Every tool call is allowed, asked about, or refused before it runs, by the
rules in Settings → Permissions and by plugins whose `tool.before` returns
`{ action: "ask" }`. An asked call waits on a card in the chat: Allow once,
Always allow (adds the rule the card names) or Deny with an optional reason.
Command rules match text: the page says they are not a sandbox.

## Sub-features

- Three presets, each with its own list: Developer (no rules: everything
  runs), Ask first (the shell, deleting or moving files, web fetch and
  search, and every connector or plugin tool call ask) and Restricted (the
  same, with the shell off). Switching keeps all lists; Reset to defaults
  puts the list in use back to its start.
- The card shows everything the call would send: a command, the files and text
  of a patch, each argument of a connector call by name.
- The card takes the composer's place on every width, with "Why" and the
  rule Always allow adds in one closed Details row, and a phone's run line
  reads "Waiting for you"; the call's row says
  "Waiting for approval", then Allowed once, Denied by you, Denied by your
  rule or Not run.
- A plugin's ask names the plugin and has no Always allow.
- ⌘↵ on a waiting card is two presses: the first moves focus to Allow once
  (the card then hints the key), the second allows; a phone shows no key
  hint. A held key never allows: the repeats of one hold send nothing.
  Clicks and taps are unchanged.
- The card takes the focus the message box had, on its frame and never on a
  button, and the box gets it back after the answer (not on a phone, where
  that would raise the keyboard). A screen reader hears the card once.
- A session opened while a card waits (a notification, a link, the Sessions
  list, a reload) shows the card: the stream replays it as it does a question.
  The list keeps the session in Needs you while it waits: opening the chat
  must not patch the row to merely running.
- A command whose text does not show what runs (`$X …`) asks when any shell
  rule is set, says so under Details, and has no Always allow.
- When `settings.yaml` cannot be read, the last rules that loaded still apply
  and the page says why it cannot save.
- Scheduled tasks, goals that may not ask, one-shot runs and sub-agents have
  nobody to answer: an asked call is refused with why.

## How to get to it (user POV)

- **Desktop and phone:** Settings → Agent → Permissions; or search Settings
  for "restricted", "allow" or "approval".
- The card appears in the chat when the agent calls a tool a rule or plugin
  asks about; the phone gets the "needs you" notification.

## Driving it with Playwright

- The journey writes a plugin bundle (`mailer-<run>`) into the sandbox's
  plugin folder: its `send_email` tool is the email-style call (through
  `drive:mcp`), and its `tool.before` asks before `read` of a marked file.
- Settings are global to the drive server: the journey puts Developer back
  and resets Restricted in `finally`, and removes the plugin.
- The scheduled run uses `POST /scheduler/tasks/{slug}/trigger` on the
  journey's session and polls its last tool result.

## Gotchas

- Restricted denies `shell`, so a journey that runs after this one with
  Restricted left on (a failed cleanup) sees its shell calls refused.
