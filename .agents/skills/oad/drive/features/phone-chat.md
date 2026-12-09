# Phone chat

A chat on the phone: one canvas button, one sheet for how a message runs,
and plan comments answered without leaving the plan.

## Sub-features

- The header: ‹ Chats, the title over the project, and one canvas button,
  named "Canvas"; inside, "Open in canvas" and ‹ "Back to Chat".
- Tapping the model chip opens one sheet: Model and Thinking. There is no
  Build / Plan switch on the deck or in the sheet.
- In the plan, comments carry a Send that posts them as the next message;
  the plan stays on screen and says the agent answers in the chat.

## How to get to it (user POV)

- **Phone:** open a chat; tap the model in the composer; ask for a plan, open the
  plan from "Open plan", select text, Comment, then Send.

## Driving it with Playwright

- The sheet is the dialog "Model and thinking", as is desktop's popover.
- Send's name is "Send N comment(s) to the agent".

## Gotchas

- None yet.
