// A waited background command that runs long is never ended for it: every
// check-in (15 s on the drive server, 30 min for real) brings the agent back
// with a "still running" message, drawn as the command's card.
// Feature notes: ../../features/background-commands.md
export default async function commandCheckIn({ page, expect, step, newSessionInDemo, send, run, history, sessionId, api }) {
  const marker = `ticking-${run}`
  const build = { command: `echo ${marker}; sleep 600`, background: true, wait: true, description: `Slow build ${run}` }
  const waitingLine = page.getByRole("button", { name: /^Waiting for 1 command/ })
  const card = page.locator("[data-command-report]")

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("a long build the agent waits for starts", async () => {
    await send(`drive:shell ${JSON.stringify(build)}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible()
    await expect(waitingLine).toBeVisible()
  })

  await step("at the check-in the agent comes back: the build is still running, with its output so far", async () => {
    // The stub answers the check-in by quoting it: the agent read it.
    await expect(page.getByLabel("Transcript").getByText(/Stub reply \(chat\): \[shell\]:\s*\[Background command 1 is still running after/)).toBeVisible({ timeout: 30_000 })
    // Simple detail (the phone, first in a fresh sandbox) folds the answered
    // check-in with the turn's work: "1 command, 1 report".
    const fold = page.getByRole("button", { name: "1 command, 1 report", exact: true })
    await card.or(fold).first().waitFor()
    if ((await fold.count()) && (await fold.getAttribute("aria-expanded")) !== "true") await fold.click()
    await expect(card.getByText("still running", { exact: true })).toBeVisible()
    await expect(card.getByText(`Slow build ${run}`)).toBeVisible()
    // The card starts closed: its header opens the output so far.
    await expect(card.locator("pre")).toHaveCount(0)
    await card.getByRole("button", { name: "Expand output of command 1", exact: true }).click()
    await expect(card.locator("pre")).toHaveText(marker)
    // Nothing ended it: the session still waits for it.
    await expect(waitingLine).toBeVisible()
  })

  await step("the server stored the check-in, and the command still runs", async () => {
    const row = (await history(sessionId())).messages.find((m) => m.extra?.command_running)
    expect(row.extra.from_agent).toBe("shell")
    expect(row.extra.command_running).toMatchObject({ number: 1, lines: 1 })
    expect(row.extra.command_exit).toBeUndefined()
    const waiting = await api("GET", `/agent/sessions/${sessionId()}/waiting`)
    expect(waiting.items.map((i) => [i.kind, i.number, i.waited])).toEqual([["command", 1, true]])
  })

  await step("Stop on its row ends it", async () => {
    await waitingLine.click()
    await page.getByRole("dialog", { name: "Waiting for" }).getByRole("button", { name: "Stop command 1" }).click()
    await expect(waitingLine).toHaveCount(0)
    await expect(card.getByText("stopped", { exact: true })).toBeVisible({ timeout: 15_000 })
    expect((await api("GET", `/agent/sessions/${sessionId()}/waiting`)).items).toEqual([])
  })
}
