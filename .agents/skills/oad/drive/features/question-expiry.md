# Questions that get no reply

An `ask_human` question nobody answers in 4 minutes expires, so the agent's
next step still reuses the provider's prompt cache. What it does then is a
setting: **Stop where it blocks** (default: it finishes the work that does
not need the answer, then asks again in its reply and waits) or **Use its
recommendation** (it takes the recommended option and lists what it assumed,
but does nothing destructive or public without an answer).

## Sub-features

- The open card says how long is left ("Expires in about 2 minutes."); a plan
  review or a change to confirm never expires and says nothing of it.
- The closed card reads "Expired without a reply" and still lists the
  question.
- An answer typed but not sent moves to the message box when that is empty.
  When it holds something, the closed card offers "Use my answer", which adds
  the answer below the draft. That card is not folded with the work until the
  button is used, and it is still there after a reload.
- A question asked less than 4 minutes before a server restart still
  expires at its original time.

## How to get to it (user POV)

- **Desktop and phone:** Settings → Chats → Questions → When a question gets
  no reply; or search Settings for "no reply".

## Driving it with Playwright

- Start the backend with `DRIVE_SERVER_ENV="OPENAGENTD_QUESTION_REPLY_WINDOW_MS=12000"`
  (debug builds only), or each expiry waits the real 4 minutes.
- `drive:ask_human <JSON>` makes the stub ask; after the expiry the stub
  answers `Stub (chat): the tool finished.`
- The tool result the model read is in `modelRequests()`: it starts with
  `No reply in `.

## Gotchas

- The setting is server-wide: the journey puts `stop` back at its end, and
  sets it first, so a run cut short does not leak into later journeys.
- The time left on the card is the backend's real deadline, so with the short
  window it says "Expires in less than a minute." from the start.
- The journey types into the card within that window: much shorter than 12
  seconds and the question can expire before the text is in.
- `drive.sh up` cannot give every run the short window: the journeys share
  one backend, and dashboard and next-needs-you keep a question open on
  purpose. Run this journey on its own instance with the setting above; a
  plain full run fails it at its first expiry.
