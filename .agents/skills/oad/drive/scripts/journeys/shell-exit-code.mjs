// A failed shell command's collapsed row says its exit code ("exit 3")
// while its output stays on the server: live from the tool_end event, and
// after a reload from history. A successful command shows no code: its row
// keeps its time.
// Feature notes: ../../features/shell-exit-code.md
export default async function shellExitCode({ page, expect, step, newSessionInDemo, send, run, sessionId, history }) {
  // A phone may fold a finished turn's call behind "1 command" (a turn
  // watched live keeps it open), and the fold lands a moment after the
  // reply: keep opening it until the row's meta shows.
  const revealMeta = async (meta) => {
    await expect
      .poll(
        async () => {
          const fold = page.getByRole("button", { name: /^1 command$/ }).last()
          if (await fold.isVisible() && (await fold.getAttribute("aria-expanded")) !== "true") await fold.click()
          return meta.isVisible()
        },
        { timeout: 10_000 },
      )
      .toBe(true)
  }
  // The row's right-edge meta, not its command: the command text can hold
  // the same words, so the meta is matched whole.
  const failedRow = page.getByRole("button", { name: /^Expand shell details/ }).first()

  await step("a command that exits 3 says exit 3 on its collapsed row, live", async () => {
    await newSessionInDemo()
    await send(`drive:shell exit 3 # ${run}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible()
    await revealMeta(failedRow.getByText("exit 3", { exact: true }))
    // The stored row says the same: the output stayed on the server.
    const stored = (await history(sessionId())).messages.filter((m) => m.role === "tool" && m.name === "shell").at(-1)
    expect([stored.result_omitted, stored.exit_code]).toEqual([true, 3])
  })

  await step("after a reload the row still says exit 3, from history", async () => {
    await page.reload()
    await expect(page.getByLabel("Transcript")).toBeVisible()
    await revealMeta(failedRow.getByText("exit 3", { exact: true }))
  })

  await step("a successful command shows no exit code: its row keeps its time", async () => {
    await send(`drive:shell true # ${run}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.").last()).toBeVisible()
    const okRow = page.getByRole("button", { name: /^Expand shell details/ }).last()
    await revealMeta(okRow.getByText(/^\d+(\.\d+)? (ms|s)$/))
    await expect(okRow.getByText(/^exit /)).toHaveCount(0)
  })
}
