// A question nobody answers expires, and the agent goes on as Settings →
// Sessions → Questions says: "Stop where it blocks" (the default) or "Use its
// recommendation". Start the backend with a short window, debug builds only:
//   DRIVE_SERVER_ENV="OPENAGENTD_QUESTION_REPLY_WINDOW_MS=12000" drive.sh up
// Feature notes: ../../features/question-expiry.md

export default async function questionExpiry({ page, expect, step, open, phone, api, run, send, newSessionInDemo, modelRequests, sessionId }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const choice = (name) => dialog.getByRole("radiogroup", { name: "When a question gets no reply" }).getByRole("radio", { name })
  const openQuestionsSettings = async () => {
    await open("/")
    // `/` can reopen the last chat (route restore); on a phone Settings is
    // under Sessions, one step back.
    const settings = page.getByRole("button", { name: "Settings", exact: true })
    const back = page.getByRole("button", { name: "Back to Sessions" })
    await expect(settings.or(back).first()).toBeVisible()
    if (phone && (await back.isVisible())) await back.click()
    await settings.click()
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("no reply")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^When a question gets no reply/ }).click()
    await expect(dialog.getByRole("heading", { name: "Questions" })).toBeVisible()
  }
  const ask = (which) => ({
    questions: [{
      question: `Which file for ${which} ${run}?`,
      header: "File",
      options: [{ label: "a.rs", recommended: true }, { label: "b.rs" }],
    }],
  })
  /** The tool result the model read for the question asked in `which`. */
  const expiredResult = async (which) => {
    let text = ""
    await expect.poll(() => {
      const req = modelRequests().map((r) => JSON.stringify(r.request)).find((r) => r.includes(`${which} ${run}`) && r.includes("No reply in "))
      text = req ?? ""
      return Boolean(req)
    }, { timeout: 30_000 }).toBe(true)
    return text
  }

  /** The closed card; in the Simple transcript (a phone's default) it is folded with the work. */
  const expiredCard = async () => {
    const card = page.getByText(/Expired without a reply/).first()
    const fold = page.getByRole("button", { name: /^\d+ questions?$/ }).last()
    await expect(card.or(fold).first()).toBeVisible()
    if (!(await card.isVisible())) await fold.click()
    await expect(card).toBeVisible()
    // `toBeVisible` passes at opacity 0: wait until the opened group has faded in.
    await expect.poll(() => card.evaluate((el) => {
      let opacity = 1
      for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity)
      return opacity
    })).toBe(1)
  }

  await step("Settings → Sessions → Questions: Stop where it blocks is the default", async () => {
    await api("PUT", "/settings/questions", { on_no_reply: "stop" })
    await openQuestionsSettings()
    await expect(choice("Stop where it blocks")).toBeChecked()
    await expect(dialog.getByText(/The agent finishes what does not need your answer, then asks again in its reply\./)).toBeVisible()
  })

  await step("an open question says it expires", async () => {
    await newSessionInDemo()
    await send(`drive:ask_human ${JSON.stringify(ask("stop"))}`)
    await expect(page.getByText(`Which file for stop ${run}?`, { exact: true }).first()).toBeVisible()
    await expect(page.getByText("Expires in less than a minute.").first()).toBeVisible()
  })

  await step("with no reply it expires and the agent stops where it blocks", async () => {
    const result = await expiredResult("stop")
    expect(result).toContain("does not depend on the answer")
    expect(result).toContain("ask the question again")
    await expect(page.getByText("Stub (chat): the tool finished.").first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText("Expires in less than a minute.")).toHaveCount(0)
    // It no longer waits on the user: Needs you does not list it.
    const id = sessionId()
    const waiting = await api("GET", "/agent/sessions?active=true&limit=100")
    expect((waiting.data ?? []).some((s) => s.id === id && s.needs_input)).toBe(false)
  })

  await step("the card in the transcript says it expired without a reply", async () => {
    await expiredCard()
    await expect(page.getByText(`Which file for stop ${run}?`).first()).toBeVisible()
  })

  await step("answering later in a message carries the task on", async () => {
    await send(`Use b.rs ${run}`)
    await expect(page.getByText(`Stub reply (chat): Use b.rs ${run}`).first()).toBeVisible({ timeout: 30_000 })
    const last = modelRequests().at(-1)
    expect(JSON.stringify(last.request)).toContain("No reply in ")
  })

  const messageBox = page.getByRole("textbox", { name: "Message input" })
  /** Asks, then types an answer of the user's own into the open question. */
  const typeAnswer = async (which, answer, beforeTyping) => {
    await newSessionInDemo()
    await send(`drive:ask_human ${JSON.stringify(ask(which))}`)
    await expect(page.getByText(`Which file for ${which} ${run}?`, { exact: true }).first()).toBeVisible()
    await beforeTyping?.()
    await page.getByText("Type your own answer", { exact: true }).click()
    await page.getByRole("textbox", { name: "Your answer" }).fill(answer)
  }

  await step("an answer still being typed when the question expires moves to the message box", async () => {
    await typeAnswer("typed", `Neither, use c.rs ${run}`)
    await expiredResult("typed")
    await expect(messageBox).toHaveValue(`Neither, use c.rs ${run}`)
    await expiredCard()
    await expect(page.getByText("Expired without a reply. Your answer was moved to the message box.").first()).toBeVisible()
  })

  await step("a message box that holds something keeps it, and the card offers the answer", async () => {
    await typeAnswer("full", `Use d.rs ${run}`, async () => {
      await page.getByRole("button", { name: "Reply in chat" }).click()
      await messageBox.fill(`My own draft ${run}`)
    })
    await expiredResult("full")
    // Not folded with the work, or nobody would see the offer.
    await expect(messageBox).toHaveValue(`My own draft ${run}`)
    await expect(page.getByRole("button", { name: "Use my answer" })).toBeVisible()
  })

  await step("after a reload the card still offers it, and Use my answer adds it to the draft", async () => {
    await page.reload()
    await expect(messageBox).toHaveValue(`My own draft ${run}`)
    await page.getByRole("button", { name: "Use my answer" }).click()
    await expect(messageBox).toHaveValue(`My own draft ${run}\n\nUse d.rs ${run}`)
    await expect(page.getByRole("button", { name: "Use my answer" })).toHaveCount(0)
    await messageBox.fill("")
  })

  await step("choose Use its recommendation and save", async () => {
    await openQuestionsSettings()
    await choice("Use its recommendation").click()
    await expect(dialog.getByText(/goes on with the option it recommended and lists what it assumed\. It still waits for your yes before anything destructive or public\./)).toBeVisible()
    await dialog.getByRole("button", { name: /^save$/i }).click()
    await expect.poll(async () => (await api("GET", "/settings/questions")).on_no_reply).toBe("recommend")
  })

  await step("with no reply the agent goes on with its recommendation", async () => {
    await newSessionInDemo()
    await send(`drive:ask_human ${JSON.stringify(ask("recommend"))}`)
    await expect(page.getByText(`Which file for recommend ${run}?`, { exact: true }).first()).toBeVisible()
    const result = await expiredResult("recommend")
    expect(result).toContain("options you recommended")
    expect(result).toContain("assumptions")
    expect(result).toContain("Don't do anything destructive or public without an answer")
    await expect(page.getByText("Stub (chat): the tool finished.").first()).toBeVisible({ timeout: 30_000 })
    await expiredCard()
  })

  await step("put the default back", async () => {
    await api("PUT", "/settings/questions", { on_no_reply: "stop" })
    expect((await api("GET", "/settings/questions")).on_no_reply).toBe("stop")
    if (phone) await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
  })
}
