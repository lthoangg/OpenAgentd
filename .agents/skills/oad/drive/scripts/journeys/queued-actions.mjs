// A message queued until the turn ends can be taken back to edit, or sent
// into the running turn now. Feature notes: ../../features/queued-actions.md
export default async function queuedActions({ page, expect, step, phone, newSessionInDemo, send, run, api, demo, history, sessionId, modelRequests }) {
  const box = page.getByRole("textbox", { name: "Message input" })
  const transcript = page.getByLabel("Transcript")
  const queueUntilDone = async (text) => {
    if (phone) {
      // Precondition on a phone: the server holds the message, as Queue until
      // done (a long press on Send) would. A scripted long press there lands
      // its release on the sheet, so the journey does not drive it.
      const form = new FormData()
      for (const [k, v] of Object.entries({ workspace: demo, session_id: sessionId(), message: text, hold_until_turn_end: "true" })) form.set(k, v)
      await api("POST", "/agent/chat", form)
      await page.reload()
    } else {
      await box.fill(text)
      await page.keyboard.press("Alt+Enter")
    }
    await expect(transcript.getByText(text)).toBeVisible()
  }

  await step("start a turn that runs a while", async () => {
    await newSessionInDemo()
    await send(`Queue test ${run}\ndrive:shell sleep 30`)
    await expect(page.getByRole("button", { name: "Stop generation" })).toBeVisible()
    // The session's own address: a message sent before it lands starts another session.
    await expect.poll(() => sessionId() ?? null).not.toBeNull()
  })

  await step("a message queued until done offers Send now", async () => {
    await queueUntilDone(`Edit me ${run}`)
    await expect(transcript.getByText(/Sends when this turn ends/)).toBeVisible()
    await expect(transcript.getByRole("button", { name: "Send now" })).toBeVisible()
  })

  await step("Edit puts it back after what is typed", async () => {
    await box.fill(`Typed first ${run}`)
    if (phone) await page.getByRole("button", { name: new RegExp(`^Edit queued message: Edit me ${run}`) }).click()
    else await page.getByRole("button", { name: "Edit queued message" }).click()
    await expect(box).toHaveValue(`Typed first ${run}\n\nEdit me ${run}`)
    await expect(transcript.getByText(`Edit me ${run}`)).toHaveCount(0)
  })

  await step("Send now steers it into the running turn", async () => {
    await queueUntilDone(`Steer now ${run}`)
    await box.fill("")
    await transcript.getByRole("button", { name: "Send now" }).click()
    await expect(transcript.getByRole("button", { name: "Send now" })).toHaveCount(0)
    // The agent reads it before its next step, inside the same turn: the
    // model's next request carries it, and the turn is still running.
    await expect.poll(() => modelRequests().some((r) => JSON.stringify(r.request).includes(`Steer now ${run}`)), { timeout: 60_000 }).toBe(true)
    const lead = await history(sessionId())
    expect(lead.messages.filter((m) => m.role === "user" && String(m.content).includes(`Steer now ${run}`))).toHaveLength(1)
  })
}
