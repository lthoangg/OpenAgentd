# Plan review

The agent submits a plan with the `plan` tool (`submit: true`) and the turn
waits for the user. The user approves it in the Plan tab, or comments on it
and replies in the chat.

## Sub-features

- The Plan tab shows the plan with a review footer: comments, **Reply in
  chat** and **Approve**. There is no feedback box.
- One place answers at a time. While the Plan tab is on screen beside the
  chat, its footer has the answers and the composer keeps one line
  ("Needs you · plan rev N · open in the canvas · ⌘↵ Approve · ⌘⇧↵ Keep
  going") with no buttons; ⌘↵ and ⌘⇧↵ still answer. Otherwise the composer's
  card answers and offers **Open plan**. The transcript row links to the
  plan only while neither shows it.
- Selecting plan text offers **Comment on selection**; the comment is listed
  in the footer and Approve waits until it is sent or removed.
- **Reply in chat (N)** moves the comments into the chat box as one
  "Plan comments" chip and focuses the box. A phone closes the plan sheet.
  With no comments, **Reply in chat** gives the message box back in the
  composer card's place and focuses it.
- Sending it is a normal message: the bubble shows the typed text and a
  **Plan comments** card; the server stores a `<plan-comments>` block; the
  review closes as superseded and the model reads the block.
- **Approve and keep going (N turns)** starts a goal from the plan's Done
  when with that many turns; its **⌄** (**Change turns**) opens the turns.
- Approving fills the task board from the numbered steps under the plan's
  `## Approach` (bold lead text or first sentence as the title; the first
  step in progress). The **Tasks** button shows `0/N` and the Tasks view
  lists the steps at once; the approval result tells the model not to
  create them again.

## How to get to it (user POV)

- Ask for a plan (Plan mode). Desktop: the Plan tab opens in the canvas
  by itself, once the plan has loaded. Phone: tap **Open plan** on the
  "Needs you · plan rev N" card in the chat box's place.

## Driving it with Playwright

- `drive:plan {"action": "write", "content": "…", "submit": true}` makes the
  stub call `plan` with those arguments (one line of JSON; `\n` in the
  content).
- Comment with `locator.selectText()` on a plan line, then the **Comment on
  selection** button and the **Comment** field.
- The desktop's **Turns for this goal** field is in the popover of
  **Change turns** (the keep-going button's ⌄); a phone's Plan tab shows it
  on a row above its deck.
- Cross-checks: the stored user message (`/agent/<id>/history`), the last
  model request (`modelRequests()`), `/agent/sessions/<id>/goal`, and
  `/agent/sessions/<id>/todos`.

## Gotchas

- The plan card and the Plan tab wait for the plan (`usePlanLoadedFor`): the
  card arrives at full height with the plan's name and Approve and keep going,
  and the canvas opens straight on the Plan tab. A check that expects the
  card right after the `plan` call must wait for it, not for "A plan to
  review".

- The text "Needs you · plan rev N" shows on the transcript row and the
  composer's card or line ("Needs you · plan to review" in the Result tab);
  take the first match.
- On a phone the closed plan page parks beside the screen. Anything that
  calls `scrollIntoView` on an element in it scrolls `<body>` and slides the
  chat sideways; the journey waits 400 ms after **Reply in chat** and checks
  the card's left edge, since nothing on screen marks that moment.
