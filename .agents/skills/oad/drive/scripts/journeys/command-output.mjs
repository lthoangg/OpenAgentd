// A background command's output in a Review panel tab: opened from the
// running-commands list, from the call's row and from the end report, always
// the same tab; it grows as the command prints, and Stop in the tab ends the
// command and shows how it ended.
// Feature notes: ../../features/command-output.md
export default async function commandOutput({ page, expect, step, newSessionInDemo, send, run, api, sessionId, phone }) {
  const ready = `ready-${run}`
  const ticker = {
    command: `echo ${ready} ok; i=0; while true; do i=$((i+1)); echo tick-$i; sleep 1; done`,
    background: true,
    wait: false,
    description: `Ticker ${run}`,
  }
  const panel = page.getByRole("complementary", { name: "Canvas" })
  const tab = page.locator("[data-command-tab]")
  const output = page.locator("[data-command-output]")
  const commandLine = page.locator("[data-command-line]")
  const toolbar = page.locator("[data-command-tab] > div").first()
  const tabButton = page.getByRole("button", { name: `Command 1: Ticker ${run}`, exact: true })
  const runningLine = page.getByRole("button", { name: /^1 command running/ })
  // A phone shows the panel over the chat: back to the chat before the next click there.
  const backToChat = async () => {
    if (!phone || !(await panel.isVisible())) return
    await panel.getByRole("button", { name: "Back to Session", exact: true }).click()
    await expect(panel).toBeHidden()
  }
  // Simple detail (a fresh sandbox's first width) folds a finished turn's work behind "1 command".
  const openFolds = async () => {
    for (const fold of await page.getByRole("button", { name: /^1 command(, 1 report)?$/ }).all()) {
      if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click()
    }
  }

  await step("start a new session and a command that keeps printing", async () => {
    await newSessionInDemo()
    await send(`drive:shell ${JSON.stringify(ticker)}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible()
    await expect(runningLine).toBeVisible()
  })

  await step("its row in the running list opens its output in a tab", async () => {
    await runningLine.click()
    await page.getByRole("dialog", { name: "Running commands" }).getByRole("button", { name: `Show output of command 1: Ticker ${run}` }).click()
    await expect(panel).toBeVisible()
    await expect(tab.getByText(`Ticker ${run}`)).toBeVisible()
    await expect(tab.getByText("Running", { exact: true })).toBeVisible()
    await expect(output).toContainText(ready)
  })

  await step("the tab reads like a shell: the command on a $ line above its output, the toolbar names it", async () => {
    await expect(commandLine).toHaveText(`$ ${ticker.command}`)
    // The command line comes first, then what it printed.
    expect((await output.textContent()).startsWith(`$ ${ticker.command}${ready}`)).toBe(true)
    await expect(toolbar).toContainText(`Ticker ${run}`)
    await expect(toolbar).not.toContainText(ticker.command)
  })

  await step("the output is coloured where it helps: a pass word green, the rest plain", async () => {
    const color = (locator) => locator.evaluate((el) => getComputedStyle(el).color)
    const pass = output.getByText("ok", { exact: true })
    await expect(pass).toBeVisible()
    expect(await color(pass)).not.toBe(await color(output))
  })

  await step("the same tab in the dark theme", async () => {
    await page.emulateMedia({ colorScheme: "dark" })
    await expect(page.locator("html")).toHaveClass(/dark/)
    await expect(commandLine).toBeVisible()
  })

  await step("back to the light theme", async () => {
    await page.emulateMedia({ colorScheme: "light" })
    await expect(page.locator("html")).not.toHaveClass(/dark/)
  })

  await step("the output grows while the command runs", async () => {
    const before = (await output.textContent()).match(/tick-(\d+)/g)?.length ?? 0
    await expect.poll(async () => (await output.textContent()).match(/tick-(\d+)/g)?.length ?? 0, { timeout: 8000 }).toBeGreaterThan(before + 1)
  })

  await step("the call's row looks busy while the command runs, and opens the same tab, not a second one", async () => {
    await backToChat()
    await openFolds()
    const row = page.getByRole("button", { name: "Open output of command 1" })
    await expect(row.locator("[data-tool-running]")).toBeVisible()
    await row.click()
    await expect(panel).toBeVisible()
    await expect(tab).toHaveCount(1)
    if (!phone) await expect(tabButton).toHaveCount(1)
    await expect(output).toContainText(ready)
  })

  await step("Stop in the tab ends the command, and the tab says it was stopped", async () => {
    await tab.getByRole("button", { name: "Stop command 1" }).click()
    await expect(tab.getByText("stopped", { exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(tab.getByRole("button", { name: "Stop command 1" })).toHaveCount(0)
    await expect(tab.getByText(/ran \d+s/)).toBeVisible()
    const done = await api("GET", `/agent/sessions/${sessionId()}/commands/1/output`)
    expect([done.running, done.outcome.end]).toEqual([false, "stopped_by_user"])
    expect(done.output.text).toContain(ready)
    expect((await api("GET", `/agent/sessions/${sessionId()}/waiting`)).items).toEqual([])
  })

  await step("the end report opens the same tab with the whole output", async () => {
    await backToChat()
    await openFolds()
    // The command ended: its call's row settles.
    await expect(page.getByRole("button", { name: "Open output of command 1" }).locator("[data-tool-running]")).toHaveCount(0)
    const report = page.locator("[data-command-report]")
    await expect(report.getByText(/^was stopped after/)).toBeVisible()
    await report.getByRole("button", { expanded: false }).click()
    await report.getByRole("button", { name: "Open full output of command 1" }).click()
    await expect(panel).toBeVisible()
    await expect(tab).toHaveCount(1)
    await expect(output).toContainText(ready)
    await expect(output).toContainText("tick-3")
    // The tab keeps its Copy, which the end report no longer has.
    await expect(panel.getByRole("button", { name: "Copy output" })).toBeVisible()
    await expect(report.getByRole("button", { name: "Copy output" })).toHaveCount(0)
  })
}
