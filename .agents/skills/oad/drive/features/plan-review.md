# Plan review

The agent submits a plan with the `plan` tool (`submit: true`), which ends
its turn on a review that holds the session: no report, scheduled run or
other agent starts a turn until the user decides, and the session reads
"Needs you". The user approves it (a user message that starts the work),
comments on it and replies in the chat, which sends it back, or writes
anything else, which withdraws it (a draft again, with no Approve).

## Sub-features

- The Plan tab shows the plan with a review footer: comments, **Reply in
  chat** and **Approve**. There is no feedback box.
- The Plan tab's footer shows only for a submitted revision that waits:
  **Approve**, **Approve and keep going** and **Reply in chat**, in one
  row after "Select text to comment". Each answer's hint names its key,
  ⌘↵ / ⌘⇧↵, which answer only while the tab is on screen and
  never from the chat box. Approve waits while the agent works ("The agent
  is working. Approve once it stops"). The composer stays a composer; above
  it a strip ("Needs you · plan rev N · <title>", **Open plan**, **Approve**)
  shows while a submitted plan waits and no turn runs, and steps aside while
  the tab is on screen. The transcript row links to the plan only while
  neither shows it.
- Selecting plan text offers **Comment on selection**; the comment is listed
  in the footer and Approve waits until it is sent or removed.
- **Reply in chat (N)** moves the comments into the message box as one
  "Plan comments" chip and focuses the box. A phone closes the plan sheet.
  With no comments, **Reply in chat** focuses the message box.
- Sending it is a normal message: the bubble shows the typed text and a
  **Plan comments** card; the server stores a `<plan-comments>` block, marks
  the plan `changes_requested` (`extra.plan_decision`), and the model reads
  the block. The transcript row then says **Changes requested**. A plain
  reply without comments leaves the plan in review.
- **Approve and keep going (N turns)** starts a goal from the plan's Done
  when with that many turns; its **⌄** (**Change turns**) opens the turns.
  With Settings → Sessions → Goals → **Keep going after approval** on, it
  is the only answer for a plan with a Done when: no plain **Approve** in
  the footer, the phone's sheet or the strip, and ⌘↵ keeps going.
- A phone's Plan tab answers with two full-width 44px buttons: **Send
  comment** / **Send N comments** (or **Reply in chat** with none; with
  comments, Reply in chat is in the plan's **⋯**) and a split **Approve**
  whose **⌄** (**More ways to approve**) opens a sheet with Approve,
  Approve and keep going and the turns. No hint line, no turns row; the
  page's bar says "Canvas, revision N" and holds the ⋯, and
  the strip under it names the one open tab. Approving plays the success haptic (not
  visible in a browser).
- Approving posts `/plan/approve`; the server sends a user message that
  tells the model to implement the plan from its first step, in order,
  verifying each step before the next, and the transcript draws it as one
  line: "✓ Approved plan revision N" (plus ", keep going"). There is no
  task board, Tasks button or Tasks view (removed in v4.0.0).
- **Plan / Changes** in the Plan tab's toolbar (a phone's ⋯: **Show
  changes** / **Show plan**) shows a line diff between two kept revisions:
  "Changes since rev X to rev Y", two pickers (**Compare from revision**,
  **Compare to revision**) and "+a −b". It opens on the last revision the
  user reviewed (submitted or approved), else the one before. Approve stays.
  A **Changed sections** line ("Changed in" and one button per section)
  names each section a change is in: the nearest heading, a bold-label
  paragraph (`**Constraints.**`), or "<section> · row <first cell>" for a
  table row. A button scrolls to that change. Each change block opens with
  its section names, and long unchanged runs fold behind **Show N unchanged
  lines**.
  A plan from before revisions were kept says "Earlier revisions weren't
  kept." A submitted plan's transcript row reads "+a −b since rev X", which
  opens that diff.
- The Plan tab has no editor and no Clear: the plan changes through the
  agent or its file (**Open file**).

## How to get to it (user POV)

- Ask for a plan ("write a plan with the plan tool and submit it"). Desktop: the Plan tab opens in the canvas
  by itself, once the plan has loaded. Phone: tap **Open plan** on the
  "Needs you · plan rev N" strip above the chat box.

## Driving it with Playwright

- `drive:plan {"action": "write", "content": "…", "submit": true}` makes the
  stub call `plan` with those arguments (one line of JSON; `\n` in the
  content).
- Comment with `locator.selectText()` on a plan line, then the **Comment on
  selection** button and the **Comment** field.
- The desktop's **Turns for this goal** field is in the popover of
  **Change turns** (the keep-going button's ⌄); on a phone it is in the
  sheet of **More ways to approve** (Approve's ⌄). The sheet's keep-going
  row's name starts with its label and goes on with its hint: match it
  with a regex.
- Cross-checks: the stored user message (`/agent/<id>/history`, with
  `extra.plan_decision`), `/agent/sessions/<id>/plan` (`review`), the last
  model request (`modelRequests()`), `/agent/sessions/<id>/goal` and
  `/agent/sessions/<id>/plan/revisions`.

## Gotchas

- The strip and the auto-open read the plan query (`usePlanReview`), so
  they arrive once the plan has refetched after the `plan` call
  (`session_plan`). A check that expects the strip right after the call must
  wait for it.
- `modelRequests()` throws until the stub has answered once; count with a
  guard in a fresh sandbox.
- The transcript row reads the `plan` call's stored result: the question
  placeholder while the review waits (the plan says which revision), then
  `plan::decision` texts, after a "Plan saved as revision N" line when the
  call also wrote the plan. A text the card does not know reads "Closed
  without a review"; the journey reloads once while the plan waits to catch
  that.

- The strip above the composer reads "Needs you · plan rev N" and the
  transcript row "Plan, revision N, sent for your review" ("Needs you · plan
  to review" in the Result tab).
- On a phone the closed plan page parks beside the screen. Anything that
  calls `scrollIntoView` on an element in it scrolls `<body>` and slides the
  chat sideways; the journey waits 400 ms after **Reply in chat** and checks
  the card's left edge, since nothing on screen marks that moment.
- Once answered, the plan card is one more step of its turn's work
  (`ReaderTurn/segments.ts`), so a turn can fold it behind its work row
  ("1 plan update") at either width, sometimes a moment after the card
  showed. The journey opens that row and retries until the card shows.
