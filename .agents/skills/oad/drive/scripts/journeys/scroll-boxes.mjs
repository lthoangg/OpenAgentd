// Scroll boxes go up and down only: a shell result, a background command's
// end report, a generic tool result (an old saved `bg` call) and the command
// palette, each holding one very long unbroken line, wrap it and never scroll
// sideways.
// Feature notes: ../../features/scroll-boxes.md
import { mkdirSync, writeFileSync } from "node:fs"

export default async function scrollBoxes({ page, expect, step, newSessionInDemo, send, seedSession, open, run, demo, phone }) {
  const long = (letter) => `${letter}${run.replace(/[^a-z0-9]/gi, "")}`.padEnd(600, letter)
  const shellLine = long("S")
  const reportLine = long("R")
  const bgLine = long("B")
  const deepDir = `deep-${run}/${"a-very-long-folder-name-".repeat(5)}end`
  const deepFile = `${"file-with-a-long-name-".repeat(4)}${run}.ts`
  mkdirSync(`${demo}/${deepDir}`, { recursive: true })
  writeFileSync(`${demo}/${deepDir}/${deepFile}`, "export {}\n")

  /**
   * The nearest scroller around `locator`, as the user meets it: whether it
   * can move sideways at all, and whether its content is wider than it.
   */
  const scroller = (locator) =>
    locator.evaluate((el) => {
      for (let node = el; node && node !== document.body; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (style.overflowY === "auto" || style.overflowY === "scroll") {
          return { overflowX: style.overflowX, wider: node.scrollWidth > node.clientWidth + 1, bar: style.scrollbarWidth }
        }
      }
      return null
    })
  const upAndDownOnly = async (locator) => {
    const box = await scroller(locator)
    expect(box).not.toBeNull()
    expect(box.overflowX).toBe("hidden")
    expect(box.wider).toBe(false)
    expect(box.bar).toBe("thin")
  }
  // Simple detail folds a finished turn's work behind one line ("1 command",
  // or "1 other" for a tool no group knows); Full shows it.
  const openFolds = async () => {
    for (const fold of await page.getByRole("button", { name: /^\d+ (commands?(, \d+ reports?)?|other)$/ }).all()) {
      if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click()
    }
  }

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("a shell result with a 600-character line wraps it and scrolls only up and down", async () => {
    await send(`drive:shell ${JSON.stringify({ command: `printf '%s\\n' ${shellLine}` })}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible()
    await openFolds()
    const expand = page.getByRole("button", { name: /^Expand shell details/ }).last()
    if (await expand.isVisible()) await expand.click()
    // The output box shows "$ <command>" above the output; both hold the
    // line, and either one's nearest scroller is that box.
    const output = page.locator("pre").filter({ hasText: shellLine }).last()
    await expect(output).toBeVisible()
    await upAndDownOnly(output)
  })

  await step("a background command's end report wraps its long output the same way", async () => {
    const build = { command: `sleep 1; printf '%s\\n' ${reportLine}`, background: true, wait: true, description: `Long ${run}` }
    await send(`drive:shell ${JSON.stringify(build)}`)
    await expect(page.getByLabel("Transcript").getByText(/Stub reply \(chat\): \[shell\]:\s*\[Background command \d+/)).toBeVisible({ timeout: 20_000 })
    await openFolds()
    // The report starts closed: its header opens the output.
    await page.locator("[data-command-report]").filter({ hasText: `Long ${run}` }).getByRole("button", { name: /^Expand output of command \d+$/ }).click()
    const output = page.locator("[data-command-report] pre").filter({ hasText: reportLine })
    await expect(output).toBeVisible()
    await upAndDownOnly(output)
  })

  // The backend and the web UI no longer know `bg`; a session saved with one
  // (older history) shows it in the generic tool card. Precondition: a
  // finished session whose one shell call the history and tool-result
  // responses present as such a `bg` call.
  await step("an old bg call's long result shows in the generic card and scrolls only up and down", async () => {
    const id = await seedSession(`drive:shell printf %s bg-${run}`)
    const bgResult = `PID 4312: exited (code 0)\nFinal output:\n${bgLine}\n`
    await page.route(new RegExp(`/agent/${id}/history(\\?|$)`), async (route) => {
      const body = await (await route.fetch()).json()
      for (const row of body.lead.messages ?? []) {
        for (const call of row.tool_calls ?? []) {
          if (call.function.name === "shell") Object.assign(call.function, { name: "bg", arguments: '{"action": "output", "pid": 4312}' })
        }
        if (row.role === "tool" && row.name === "shell") row.name = "bg"
      }
      await route.fulfill({ json: body })
    })
    await page.route(new RegExp(`/agent/${id}/tool-results/`), (route) =>
      route.fulfill({ json: { tool_call_id: decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()), name: "bg", content: bgResult } }),
    )
    await open(`/${id}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible()
    await openFolds()
    await page.getByRole("button", { name: "Expand bg details" }).click()
    const output = page.locator("pre").filter({ hasText: bgLine }).last()
    await expect(output).toBeVisible()
    await upAndDownOnly(output)
  })

  // A phone browser's Sessions page has no palette entry (see Gotchas).
  if (phone) return
  await step("the command palette lists a file with a very long path and does not scroll sideways", async () => {
    await page.getByRole("textbox", { name: "Message input" }).click()
    await page.keyboard.press("ControlOrMeta+k")
    const palette = page.getByRole("dialog", { name: "Command palette" })
    await palette.getByRole("combobox").fill(run)
    const row = palette.getByRole("option", { name: new RegExp(run) }).first()
    await expect(row).toBeVisible()
    await upAndDownOnly(row)
  })
}
