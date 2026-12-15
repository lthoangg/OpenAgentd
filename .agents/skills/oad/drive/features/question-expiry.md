# Questions that get no reply

An `ask_human` question nobody answers in 4 minutes expires, so the agent's
next step still reuses the provider's prompt cache. What it does then is a
setting: **Stop where it blocks** (default: it finishes the work that does
not need the answer, then asks again in its reply and waits) or **Use its
recommendation** (it takes the recommended option and lists what it assumed).

## Sub-features

- The open card says "Expires after 4 minutes without a reply."; a plan
  review or a change to confirm never expires and says nothing of it.
- The closed card reads "Expired without a reply" and still lists the
  question.
- A question asked less than 4 minutes before a server restart still
  expires at its original time.

## How to get to it (user POV)

- **Desktop and phone:** Settings → Chats → Questions → When a question gets
  no reply; or search Settings for "no reply".

## Driving it with Playwright

- Start the backend with `DRIVE_SERVER_ENV="OPENAGENTD_QUESTION_REPLY_WINDOW_MS=6000"`
  (debug builds only), or each expiry waits the real 4 minutes.
- `drive:ask_human <JSON>` makes the stub ask; after the expiry the stub
  answers `Stub (chat): the tool finished.`
- The tool result the model read is in `modelRequests()`: it starts with
  `No reply in `.

## Gotchas

- The setting is server-wide: the journey puts `stop` back at its end, and
  sets it first, so a run cut short does not leak into later journeys.
- The window shown on the card is the real one (4 minutes) even when the
  backend runs with a shorter one.
- `drive.sh up` cannot give every run the short window: the journeys share
  one backend, and dashboard and next-needs-you keep a question open on
  purpose. Run this journey on its own instance with the setting above; a
  plain full run fails it at its first expiry.
