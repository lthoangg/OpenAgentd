// A question nobody answers expires, and the agent goes on as Settings →
// Sessions → Questions says: "Stop where it blocks" (the default) or "Use its
// recommendation". Start the backend with a short window, debug builds only:
//   DRIVE_SERVER_ENV="OPENAGENTD_QUESTION_REPLY_WINDOW_MS=6000" drive.sh up
// Feature notes: ../../features/question-expiry.md

export default async function questionExpiry({ page, expect, step, open, phone, api, run, send, newSessionInDemo, modelRequests, sessionId }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const choice = (name) => dialog.getByRole("radiogroup", { name: "When a question gets no reply" }).getByRole("radio", { name })
  const openQuestionsSettings = async () => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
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
    if (!(await card.isVisible()) && (await fold.isVisible())) await fold.click()
    await expect(card).toBeVisible()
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
    await expect(page.getByText("Expires after 4 minutes without a reply.").first()).toBeVisible()
  })

  await step("with no reply it expires and the agent stops where it blocks", async () => {
    const result = await expiredResult("stop")
    expect(result).toContain("does not depend on the answer")
    expect(result).toContain("ask the question again")
    await expect(page.getByText("Stub (chat): the tool finished.").first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText("Expires after 4 minutes without a reply.")).toHaveCount(0)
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

  await step("choose Use its recommendation and save", async () => {
    await openQuestionsSettings()
    await choice("Use its recommendation").click()
    await expect(dialog.getByText(/goes on with the option it recommended and lists what it assumed/)).toBeVisible()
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
    await expect(page.getByText("Stub (chat): the tool finished.").first()).toBeVisible({ timeout: 30_000 })
    await expiredCard()
  })

  await step("put the default back", async () => {
    await api("PUT", "/settings/questions", { on_no_reply: "stop" })
    expect((await api("GET", "/settings/questions")).on_no_reply).toBe("stop")
    if (phone) await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
  })
}
