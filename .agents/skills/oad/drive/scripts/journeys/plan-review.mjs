// A plan review: the agent replies after submitting, and a plain message
// leaves the plan ready to approve. Comments on the plan go
// to the message box with Reply in chat and are sent as a normal message with a
// Plan comments card, which sends the plan back; the resubmitted plan's row
// opens what changed since the first revision; it is approved with Keep
// going, the approval shows as a one-line message, and it tells the model
// to work through the plan's steps (no task board since v4.0.0).
// Feature notes: ../../features/plan-review.md

export default async function planReview({ page, expect, step, newSessionInDemo, send, run, api, history, sessionId, modelRequests, phone }) {
  const passage = `Write the migration ${run}`
  const planArgs = (rev) => JSON.stringify({
    action: "write",
    content: `# Ship it ${run}\n\n**Outcome:** the endpoint ships (${rev}).\n\n## Approach\n\n1. ${passage}\n2. **Wire the endpoint ${run}.** Route it. *Checkpoint:* it answers.\n\n**Done when:** the endpoint answers ${run}.`,
    submit: true,
  })
  // The same words on the transcript row and the strip above the composer.
  const review = page.getByText(/^(Needs you · plan rev \d+|Plan, revision \d+, sent for your review)/).first()
  // Every Approve on screen waits while comments are pending.
  const approvesDisabled = async () => {
    const approves = page.getByRole("button", { name: /^Approve/ })
    await expect(approves.first()).toBeVisible()
    for (const button of await approves.all()) await expect(button).toBeDisabled()
  }
  // The plan's line, not the prompt that carried it.
  const planLine = page.getByText(passage, { exact: true })
  // Only the Plan tab answers; the composer stays a composer.
  const replyButton = (label) => page.getByRole("button", { name: label, exact: true }).first()
  // The phone opens the plan from the strip above the composer; the desktop dock opens it by itself.
  const openPlan = async () => {
    if (phone) await page.getByRole("button", { name: "Open plan" }).filter({ visible: true }).last().click()
    await expect(replyButton("Reply in chat")).toBeVisible()
  }

  await step("start a new session in demo", async () => {
    // A server setting: an earlier width's run turned it on.
    await api("PUT", "/settings/goals", { keep_going_default: false })
    await newSessionInDemo()
  })

  await step("the agent submits a plan and replies in the same turn, with no question open", async () => {
    // The stub's log exists once it has answered anything.
    const streamed = () => { try { return modelRequests().filter((r) => r.stream).length } catch { return 0 } }
    const before = streamed()
    await send(`drive:plan ${planArgs("first")}`)
    await expect(review).toBeVisible()
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible()
    expect(streamed() - before).toBe(2)
    const { plan } = await api("GET", `/agent/sessions/${sessionId()}/plan`)
    expect(plan.review).toEqual({ state: "in_review", revision: plan.revision })
    const { question } = await api("GET", `/agent/${sessionId()}/question`)
    expect(question).toBeNull()
    await openPlan()
    await expect(planLine).toBeVisible()
    await expect(page.getByLabel("Feedback on the plan")).toHaveCount(0)
    // The composer stays a composer for a reply.
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
    if (!phone) {
      // The Plan tab on screen answers and says how to comment; the strip steps aside.
      await expect(page.getByText("Select text to comment", { exact: true })).toBeVisible()
      await expect(page.locator("[data-plan-waiting]")).toHaveCount(0)
      await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(1)
      await expect(page.getByLabel("Transcript").getByRole("button", { name: "Open plan" })).toHaveCount(0)
    } else {
      // Two answers under the thumb, no hint line or turns row; the page's bar
      // says the plan's status and holds its ⋯, and the strip names the one open tab.
      const canvas = page.getByRole("complementary", { name: "Canvas" })
      const bar = canvas.locator("[data-phone-nav-bar]")
      await expect(bar).toContainText(/Canvas, revision \d+/)
      await expect(bar.getByRole("button", { name: "More plan actions" })).toBeVisible()
      await expect(canvas.locator("[data-dock-strip]")).toHaveCount(1)
      await expect(canvas.locator("[data-canvas-toolbar]")).toHaveCount(0)
      await expect(canvas.getByText("Select text to comment")).toHaveCount(0)
      await expect(canvas.getByLabel("Turns for this goal")).toHaveCount(0)
      const approve = canvas.getByRole("button", { name: "Approve", exact: true })
      const reply = canvas.getByRole("button", { name: "Reply in chat", exact: true })
      // Measured once the page has slid in (it scales nothing, but moves).
      await expect.poll(async () => (await approve.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43)
      const [a, r] = [await approve.boundingBox(), await reply.boundingBox()]
      expect(r.height).toBeGreaterThanOrEqual(43)
      // Together they span the page, Approve on the thumb's side.
      expect(a.x).toBeGreaterThan(r.x)
      expect(a.x + a.width + 44).toBeGreaterThan(390 - 16)
      await expect(canvas.getByRole("button", { name: "More ways to approve" })).toBeVisible()
    }
  })

  await step("reopened while the plan waits, the transcript shows the waiting row and no closed one", async () => {
    await page.reload()
    await expect(review).toBeVisible()
    await expect(page.getByLabel("Transcript").getByText(/^Plan, revision 1, sent for your review/)).toBeVisible()
    await expect(page.getByText("Closed without a review")).toHaveCount(0)
    await openPlan()
    await expect(planLine).toBeVisible()
    // The photo shows the plan once it has come in.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))).then(() => {}))
  })

  await step("a plain chat message leaves the same revision ready to approve", async () => {
    await replyButton("Reply in chat").click()
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeFocused()
    const message = `What does the migration change ${run}?`
    await send(message)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): ${message}`, { exact: true })).toBeVisible()
    const { plan } = await api("GET", `/agent/sessions/${sessionId()}/plan`)
    expect(plan.review).toEqual({ state: "in_review", revision: 1 })
    await openPlan()
    const approve = page.getByRole("complementary", { name: "Canvas" }).getByRole("button", { name: "Approve", exact: true })
    await expect(approve).toBeVisible()
    await expect(approve).toBeEnabled()
  })

  await step("the user comments on a passage", async () => {
    await planLine.selectText()
    await page.getByRole("button", { name: "Comment on selection" }).click()
    await page.getByLabel("Comment", { exact: true }).fill(`Make it reversible ${run}`)
    await page.getByRole("button", { name: "Add comment" }).click()
    await expect(page.getByRole("list", { name: "Comments on the plan" })).toContainText(`Make it reversible ${run}`)
    // A phone's left answer sends them from the plan; Reply in chat moves to ⋯.
    if (phone) await expect(page.getByRole("button", { name: "Send 1 comment to the agent" })).toHaveText("Send comment")
    else await expect(replyButton("Reply in chat (1)")).toBeVisible()
    await approvesDisabled()
  })

  await step("Reply in chat moves the comment into the message box", async () => {
    if (phone) {
      await page.getByRole("button", { name: "More plan actions" }).click()
      await page.getByRole("menuitem", { name: "Reply in chat (1)" }).click()
    } else {
      await replyButton("Reply in chat (1)").click()
    }
    await expect(page.getByText("1 plan comment")).toBeVisible()
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeFocused()
    if (phone) {
      // The sheet closed on the chat; the strip above the composer opens the
      // plan, so the transcript row has no link of its own.
      await expect(page.locator("[data-plan-waiting]").getByRole("button", { name: "Open plan" })).toBeVisible()
      await expect(page.locator("[data-plan-waiting]")).toContainText(`Ship it ${run}`)
      await expect(page.getByLabel("Transcript").getByRole("button", { name: "Open plan" })).toHaveCount(0)
      // A phone approves only in the plan's own page: the strip opens it, and nothing else.
      await expect(page.locator("[data-plan-waiting]").getByRole("button")).toHaveCount(1)
      // The plan's page parks beside the screen a moment after it closes, and
      // showing its open tab then slid the whole chat off the left edge until
      // the next keystroke. Nothing on screen marks that moment, hence the wait.
      await page.waitForTimeout(400)
      expect((await review.boundingBox()).x).toBeGreaterThanOrEqual(0)
    } else {
      await expect(page.getByRole("list", { name: "Comments on the plan" })).toHaveCount(0)
      // The Plan tab answers, and says why Approve waits.
      await expect(page.getByRole("complementary", { name: "Canvas" }).getByText("Send or remove your plan comments first")).toBeVisible()
      await approvesDisabled()
    }
  })

  await step("the user sends it as a normal message with a Plan comments card", async () => {
    await page.getByRole("textbox", { name: "Message input" }).fill(`Also keep the old path ${run}`)
    // The message answers the review: its comments send the plan back.
    await page.getByRole("button", { name: "Send message" }).click()
    const card = page.getByRole("region", { name: "1 plan comment" })
    await expect(card).toBeVisible()
    await expect(card).toContainText(passage)
    await expect(card).toContainText(`Make it reversible ${run}`)
    await expect(page.getByText(`Also keep the old path ${run}`, { exact: true })).toBeVisible()
    await expect(page.getByLabel("Transcript").getByText(/^Stub reply \(chat\): Also keep the old path/)).toBeVisible()
    // The chip left the chat box with the message, and the plan was sent back.
    await expect(page.getByText("1 plan comment")).toHaveCount(1)
    await expect(review).toHaveCount(0)
    // A decided plan card is one more step of its turn's work, so a turn can
    // fold it behind its work row ("1 plan update") as it settles: open that
    // row until the card shows.
    const decided = page.getByLabel("Transcript").getByText("Changes requested")
    const folds = page.getByLabel("Transcript").getByRole("button", { name: /\b\d+ plan updates?\b/ })
    await expect(async () => {
      for (const fold of await folds.all()) if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click()
      await expect(decided).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 10_000 })
    // The server stored the message with the block and the decision, and the model read it.
    const lead = await history(sessionId())
    const user = lead.messages.filter((m) => m.role === "user").pop()
    expect(user.content).toContain(`<plan-comments path=".agents/plans/`)
    expect(user.content).toContain(`Make it reversible ${run}`)
    expect(user.extra.plan_decision.decision).toBe("changes")
    const { plan } = await api("GET", `/agent/sessions/${sessionId()}/plan`)
    expect(plan.review.state).toBe("changes_requested")
    const sent = JSON.stringify(modelRequests().filter((r) => r.stream).pop().request)
    expect(sent).toContain(`> ${passage}`)
  })

  await step("the card stays after a reload", async () => {
    await page.reload({ waitUntil: "load" })
    await expect(page.getByRole("region", { name: "1 plan comment" })).toContainText(`Make it reversible ${run}`)
  })

  await step("the resubmitted plan's row counts what changed since the first and opens that diff", async () => {
    await send(`drive:plan ${planArgs("second")}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.", { exact: true })).toHaveCount(2)
    await expect(review).toBeVisible()
    const delta = page.getByLabel("Transcript").getByRole("button", { name: /^Show changes since revision 1: 1 line added, 1 removed/ })
    await expect(delta).toHaveText("+1 −1 since rev 1")
    await delta.click()
    const canvas = page.getByRole("complementary", { name: "Canvas" })
    await expect(canvas.getByText("Changes since")).toBeVisible()
    // A phone's plan page slides in; the diff is read once it has settled at the left edge.
    if (phone) await expect.poll(async () => (await canvas.getByText("Changes since").boundingBox())?.x ?? -1).toBeLessThan(40)
    await expect(canvas.getByRole("button", { name: "Compare from revision" })).toContainText("rev 1")
    await expect(canvas.getByText(/the endpoint ships \(second\)/)).toBeVisible()
    await expect(canvas.getByText(/the endpoint ships \(first\)/)).toBeVisible()
    // Approve stays with the diff.
    await expect(canvas.getByRole("button", { name: "Approve", exact: true })).toBeVisible()
  })

  await step("Plan (a phone's Show plan) brings the plan back", async () => {
    const canvas = page.getByRole("complementary", { name: "Canvas" })
    if (phone) {
      await canvas.getByRole("button", { name: "More plan actions" }).click()
      await page.getByRole("menuitem", { name: "Show plan" }).click()
    } else {
      await canvas.getByRole("radio", { name: "Plan" }).click()
    }
    await expect(canvas.getByText(passage, { exact: true })).toBeVisible()
    // A phone goes back to the chat, where the next step opens the plan again.
    if (phone) await canvas.getByRole("button", { name: "Back to Session", exact: true }).click()
    const kept = await api("GET", `/agent/sessions/${sessionId()}/plan/revisions`)
    expect(kept.revisions.map((r) => [r.revision, r.submitted])).toEqual([[1, true], [2, true]])
  })

  await step("with Keep going after approval on, the plan's only answer keeps going", async () => {
    // Settings → Sessions → Goals; the page reloads to read it.
    await api("PUT", "/settings/goals", { keep_going_default: true })
    await page.reload()
    await openPlan()
    await expect(page.getByRole("button", { name: /^Approve and keep going \(\d+ turns\)/ }).filter({ visible: true }).first()).toBeVisible()
    // No plain Approve anywhere: the Plan tab's footer, the phone's bar, the strip.
    await expect(page.getByRole("button", { name: "Approve", exact: true }).filter({ visible: true })).toHaveCount(0)
  })

  await step("that answer carries its turns and starts a goal", async () => {
    // Approve and keep going carries its turns, changed from its own ⌄ (on a
    // phone, Approve's ⌄ opens a sheet with only that answer and the turns).
    await page.getByRole("button", { name: phone ? "More ways to approve" : "Change turns" }).filter({ visible: true }).last().click()
    await expect(page.getByLabel("Turns for this goal")).toBeEnabled()
    if (phone) await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0)
    await page.getByLabel("Turns for this goal").fill("1")
    // The Plan tab's own button (a phone's closed plan page keeps it off screen).
    await page.getByRole("button", { name: /^Approve and keep going \(1 turn\)/ }).filter({ visible: true }).last().click()
    await expect(review).toHaveCount(0)
    // The approval is the user's message, drawn as one line.
    if (phone) {
      // A phone shows the plan over the chat: back to the chat to see it.
      const canvas = page.getByRole("complementary", { name: "Canvas" })
      if (await canvas.isVisible()) await canvas.getByRole("button", { name: "Back to Session", exact: true }).click()
    }
    await expect(page.getByLabel("Transcript").getByRole("button", { name: /^Approved plan revision \d+, keep going/ })).toBeVisible()
    const { goal } = await api("GET", `/agent/sessions/${sessionId()}/goal`)
    expect(goal?.max_turns).toBe(1)
    expect(goal?.objective).toContain(`the endpoint answers ${run}`)
  })

  await step("the approval tells the model to work through the plan's steps, with no task board", async () => {
    const resumed = JSON.stringify(modelRequests().filter((r) => r.stream).map((r) => r.request))
    expect(resumed).toContain("from its first step, in order, verifying each step before the next")
    expect(resumed).not.toContain("task_board")
  })
}
