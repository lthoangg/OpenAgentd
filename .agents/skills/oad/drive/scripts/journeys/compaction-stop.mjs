// Stop and send while a summary is being written: the summary still
// finishes and is saved, then the message runs on the compacted context.
// Feature notes: ../../features/compaction-stop.md
export default async function compactionStop({ page, expect, step, newSessionInDemo, send, run, phone, hold, history, sessionId, modelRequests }) {
  // The stub answers this session's summary requests 15 s late: longer than
  // the 10 s force-stop grace period that used to drop the summary.
  const first = `Start ${run} drive:slow-summary 15`
  const after = `After the summary ${run}`
  const input = page.getByRole("textbox", { name: "Message input" })
  // This run's streamed requests: the model log is shared by every journey run.
  const ours = () => modelRequests().filter((r) => r.stream && JSON.stringify(r.request).includes(run))
  // The request that answers `after`. The summary goes out merged into the
  // user turn after it, so the stub's echo starts with the summary.
  const afterRequest = () => ours().find((r) => JSON.stringify(r.request.messages.at(-1)).includes(after))

  await step("a first exchange", async () => {
    await newSessionInDemo()
    await send(first)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): ${first}`)).toBeVisible()
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible()
  })

  await step("/compact starts summarizing", async () => {
    await input.click()
    await input.pressSequentially("/compact")
    // `/compact` is an alias: the menu lists the command as `/summarize`.
    await page.getByRole("listbox", { name: "Slash commands" }).getByRole("option", { name: /^\/summarize / }).click()
    await expect(page.getByRole("status").filter({ hasText: "Summarizing earlier messages…" })).toBeVisible()
  })

  await step("Stop and send while it summarizes", async () => {
    await input.fill(after)
    if (phone) {
      await hold(page.getByRole("button", { name: "Steer the running turn. Hold for more ways to send" }))
      await page.getByRole("dialog").getByRole("button", { name: /^Stop and send/ }).click()
    } else {
      await page.getByRole("button", { name: "More ways to send" }).click()
      await page.getByRole("menuitem", { name: "Stop and send" }).click()
    }
    // The summary was still running when the stop went out.
    expect(ours().filter((r) => r.answer[1].startsWith("Stub summary ("))).toHaveLength(1)
    expect(afterRequest()).toBeUndefined()
  })

  await step("the summary finishes, then the message runs", async () => {
    await expect(page.getByRole("region", { name: "Earlier messages summarized" })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole("main").getByText(after, { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(page.getByLabel("Transcript").getByText(/^Stub reply \(chat\): .*Stub summary \(chat\): the session so far\./s)).toBeVisible({ timeout: 30_000 })
    await expect(page.getByRole("button", { name: "Stop generation" })).toHaveCount(0) // the turn ended
    await expect(page.getByText("Couldn't summarize earlier messages")).toHaveCount(0)
  })

  await step("the server kept the summary and the model read it", async () => {
    const lead = await history(sessionId())
    expect(lead.running).toBeFalsy()
    const reply = afterRequest()
    expect(lead.messages.at(-1).content).toBe(reply.answer[1])
    const sent = JSON.stringify(reply.request.messages)
    expect(sent).toContain("Stub summary (chat): the session so far.")
    expect(sent).not.toContain(`Stub reply (chat): ${first}`) // summarised away
    expect(ours().filter((r) => r.answer[1].startsWith("Stub summary ("))).toHaveLength(1) // summarised once, never retried
  })
}
