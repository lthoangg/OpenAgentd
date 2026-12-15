// After /compact, the agent's next request carries the session log the
// runtime wrote: the command still failing and the file it changed.
// Feature notes: ../../features/session-log.md
export default async function sessionLog({ page, expect, step, newSessionInDemo, send, run, history, sessionId, modelRequests }) {
  const missing = `missing-${run}`
  const file = `log-${run}.md`
  const after = `After the summary ${run}`
  const input = page.getByRole("textbox", { name: "Message input" })
  const ours = () => modelRequests().filter((r) => r.stream && JSON.stringify(r.request).includes(run))
  const afterRequest = () => ours().find((r) => JSON.stringify(r.request.messages.at(-1)).includes(after))
  const finished = () => expect(page.getByRole("button", { name: "Send message" })).toBeVisible({ timeout: 30_000 })

  await step("a command fails and a file is added", async () => {
    await newSessionInDemo()
    await send(`drive:shell ls ${missing}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible({ timeout: 30_000 })
    await finished()
    const patch = { patch_text: `*** Begin Patch\n*** Add File: ${file}\n+hello\n*** End Patch` }
    await send(`drive:patch ${JSON.stringify(patch)}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toHaveCount(2, { timeout: 30_000 })
    await finished()
  })

  await step("/compact summarizes", async () => {
    await input.click()
    await input.pressSequentially("/compact")
    await page.getByRole("listbox", { name: "Slash commands" }).getByRole("option", { name: /^\/summarize / }).click()
    await expect(page.getByRole("region", { name: "Earlier messages summarized" })).toBeVisible({ timeout: 30_000 })
  })

  await step("the next request carries the session log, not shown in the chat", async () => {
    await send(after)
    // The log, the summary and this message go out as one user message, and
    // the stub echoes only its start, so wait for the request, not the echo.
    await expect.poll(() => afterRequest() !== undefined, { timeout: 30_000 }).toBe(true)
    await finished()
    const sent = afterRequest().request.messages.map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n")
    const log = sent.slice(sent.indexOf("<session_log>"), sent.indexOf("</session_log>"))
    expect(log).toContain(`Failing\n- shell: ls ${missing}\n`)
    expect(log).toContain(`Changed files\n- ${file} (1 edit)\n`)
    expect(sent.indexOf("<session_log>")).toBeLessThan(sent.indexOf("Stub summary (chat): the session so far."))
    // The stub's echo repeats the log, so look only at what the app stored
    // and shows as the user's side of the chat.
    const lead = await history(sessionId())
    expect(lead.messages.filter((m) => m.role !== "assistant").some((m) => (m.content ?? "").includes("<session_log>"))).toBeFalsy()
    await expect(page.getByRole("main").getByText(after, { exact: true })).toBeVisible()
  })
}
