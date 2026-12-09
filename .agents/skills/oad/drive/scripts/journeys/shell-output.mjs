// A shell command's output in the chat's terminal block is coloured where a
// reader scans it (a failure red, a pass green, a warning orange), its prose
// stays plain, and a file path in it still opens the file.
// Feature notes: ../../features/shell-output.md
export default async function shellOutput({ page, expect, step, newSessionInDemo, send, run, phone }) {
  const prose = `if it does not stop, try again ${run}`
  // A bare name in a sentence is not a link by design; a line makes it one.
  const command = `printf 'test a ... ok\\ntest b ... FAILED\\nwarning: see greeting.ts:1\\n${prose}\\n'`
  const transcript = page.getByLabel("Transcript")
  const terminal = transcript.locator("pre").filter({ hasText: prose })
  const color = (locator) => locator.evaluate((el) => getComputedStyle(el).color)

  await step("run a command whose output passes, fails and warns", async () => {
    await newSessionInDemo()
    await send(`drive:shell ${command}`)
    await expect(transcript.getByText("Stub (chat): the tool finished.")).toBeVisible()
    const fold = page.getByRole("button", { name: "1 command", exact: true })
    if (phone && (await fold.isVisible())) await fold.click()
    await page.getByRole("button", { name: /^Expand shell details/ }).first().click()
    await expect(terminal).toBeVisible()
  })

  await step("the failure, the pass and the warning take colours; the prose does not", async () => {
    const base = await color(terminal)
    const failed = terminal.getByText("FAILED", { exact: true })
    const ok = terminal.getByText("ok", { exact: true })
    const warning = terminal.getByText("warning", { exact: true })
    const colours = [await color(failed), await color(ok), await color(warning)]
    for (const c of colours) expect(c).not.toBe(base)
    expect(new Set(colours).size).toBe(3)
    // A sentence with "if" and an apostrophe-free "try" stays the terminal's ink.
    await expect(terminal.getByText(prose, { exact: true })).toHaveCount(0)
  })

  await step("the same block in the dark theme", async () => {
    await page.emulateMedia({ colorScheme: "dark" })
    await expect(page.locator("html")).toHaveClass(/dark/)
    await expect(terminal.getByText("FAILED", { exact: true })).toBeVisible()
  })

  await step("back to the light theme", async () => {
    await page.emulateMedia({ colorScheme: "light" })
    await expect(page.locator("html")).not.toHaveClass(/dark/)
  })

  await step("the file path in the output opens the file", async () => {
    const ref = terminal.getByRole("button", { name: "greeting.ts:1", exact: true })
    // Inline, so a long path wraps with the text instead of moving to a
    // centred box of its own (as a <button>, an inline-block, did).
    expect(await ref.evaluate((el) => getComputedStyle(el).display)).toBe("inline")
    await ref.click()
    const panel = page.getByRole("complementary", { name: "Canvas" })
    await expect(panel).toBeVisible()
    await expect(panel.getByText('export const greeting', { exact: false }).first()).toBeVisible()
  })
}
