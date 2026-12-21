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
- A question pinned above the composer keeps what it asks above its
  choices: only the choices scroll, so writing your own answer never hides
  the question. "Nothing picked" leaves while you write. On a phone its
  frame is orange (needs-you); a desktop keeps the composer's edge.

## How to get to it (user POV)

- **Phone:** open a chat; tap the model in the composer; ask for a plan, open the
  plan from "Open plan", select text, Comment, then Send.

## Driving it with Playwright

- The sheet is the dialog "Model and thinking", as is desktop's popover.
- Send's name is "Send N comment(s) to the agent".
- The question card is the group "Question"; its radios are visually hidden,
  so click an option's text. `drive:ask_human` asks it. The step's own
  screenshot comes after Send, so `phone-chat-<width>-open-question.png`
  keeps the card while typing.

## Gotchas

- A browser has no soft keyboard: the question staying in view with the
  keyboard up, and a drag down on the transcript closing it, are checked on
  the Android emulator, not here.
- The composer fades out behind the card as the question arrives; a shot
  taken within that fade shows its placeholder faintly under the card's foot.
