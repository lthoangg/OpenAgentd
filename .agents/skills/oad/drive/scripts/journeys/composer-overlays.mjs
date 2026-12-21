// The composer's overlays and the live transcript, in the dark theme: a
// running tool row, the waiting line's list, the "@" list, the "+" menu, the
// run picker, and the canvas beside the chat. Each step keeps a close-up of
// the overlay beside the full-page shot, for the eye; the checks are that
// each one opens where a user opens it.
// Feature notes: ../../features/composer-overlays.md
export default async function composerOverlays({ page, expect, step, newSessionInDemo, send, run, width, phone }) {
  const out = process.env.OUT_DIR
  const closeUp = async (name, locator, pad = 16) => {
    const box = await locator.boundingBox()
    if (!box) return
    const vp = page.viewportSize()
    const x = Math.max(0, box.x - pad)
    const y = Math.max(0, box.y - pad)
    await page.screenshot({
      path: `${out}/composer-overlays-${width}-closeup-${name}.png`,
      clip: { x, y, width: Math.min(vp.width - x, box.width + pad * 2), height: Math.min(vp.height - y, box.height + pad * 2) },
    })
  }
  const input = page.getByRole("textbox", { name: "Message input" })

  await step("start a new session in demo, dark theme", async () => {
    await page.emulateMedia({ colorScheme: "dark" })
    await newSessionInDemo()
    await expect(page.locator("html")).toHaveClass(/dark/)
  })

  await step("a running tool row lights its name and target, with no running word", async () => {
    await send(`drive:shell ${JSON.stringify({ command: `sleep 4; echo done-${run}`, description: `Slow ${run}` })}`)
    const row = page.locator("[data-tool-call]").last()
    await expect(row.locator(".oa-shimmer").first()).toBeVisible()
    await expect(row.getByText("running…")).toHaveCount(0)
    await closeUp("running-tool", row)
    // A phone's run line slides open above the composer, and slides shut with the run.
    const runLine = page.getByText(/^Running · /)
    if (phone) {
      await expect(runLine).toBeVisible()
      await closeUp("run-line", runLine, 24)
    }
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible({ timeout: 15_000 })
    await expect(row.locator(".oa-shimmer")).toHaveCount(0)
    if (phone) await expect(runLine).toHaveCount(0)
  })

  await step("the waiting line opens its list", async () => {
    await send(`drive:shell ${JSON.stringify({ command: "sleep 30", background: true, wait: true, description: `Build ${run}` })}`)
    const line = page.getByRole("button", { name: /^Waiting for 1 command/ })
    await expect(line).toBeVisible()
    await closeUp("waiting-line", line)
    await line.click()
    const list = page.getByRole("dialog", { name: "Waiting for" })
    await expect(list.getByText(`Build ${run}`)).toBeVisible()
    // A running command wears the live mark, as the line does.
    await expect(list.locator("li").filter({ hasText: `Build ${run}` }).locator("[data-live-mark]")).toBeVisible()
    await closeUp("waiting-list", list)
    await page.keyboard.press("Escape")
  })

  await step("@ lists the folder, the first row lit inside the panel", async () => {
    await input.fill("@")
    const list = page.getByRole("listbox", { name: "Reference workspace file" })
    await expect(list.getByRole("option").first()).toBeVisible()
    // The lit row keeps the panel's inset on the left: nothing shifted the rows sideways.
    const inset = await list.evaluate((e) => e.querySelector('[role="option"]').getBoundingClientRect().left - e.getBoundingClientRect().left)
    expect(inset).toBeGreaterThanOrEqual(4)
    await closeUp("mention", list)
    await input.fill("")
  })

  await step("the + menu opens", async () => {
    await page.getByRole("button", { name: "Add to message" }).click()
    const menu = page.getByRole("dialog", { name: "Add to message" })
    await expect(menu).toBeVisible()
    // A desktop popover: the menu's own p-1 wins over the default 14px (a phone's is a sheet).
    if (!phone) expect(await menu.evaluate((e) => getComputedStyle(e).paddingTop)).toBe("4px")
    await closeUp("plus", menu)
    await page.keyboard.press("Escape")
  })

  if (phone) await step("closing + with a tap outside leaves the composer alone, so no keyboard comes up", async () => {
    // The soft keyboard is down here (a browser has none), so a sheet that
    // closes must not put focus back in the message box (audit N9 and step 5).
    await input.focus()
    await page.getByRole("button", { name: "Add to message" }).click()
    const menu = page.getByRole("dialog", { name: "Add to message" })
    await expect(menu).toBeVisible()
    // The sheet takes focus a frame after it shows; a user looks before tapping.
    await expect(input).not.toBeFocused()
    await page.mouse.click(200, 120)
    await expect(menu).toHaveCount(0)
    await expect(input).not.toBeFocused()
  })

  await step("the run picker opens", async () => {
    await page.getByRole("button", { name: /^Model .*Change/ }).click()
    const picker = page.locator("[data-run-picker]")
    await expect(picker).toBeVisible()
    // A phone's sheet is named for what it holds; a desktop's list names its keys in the search.
    if (phone) await expect(page.getByRole("dialog", { name: "Model and thinking" })).toBeVisible()
    else await expect(picker.locator("[data-run-picker-search-hint]")).toHaveText("↑↓↵")
    await closeUp("run-picker", picker)
  })

  await step("a search ranks its best match first, with the provider named on the row", async () => {
    const picker = page.locator("[data-run-picker]")
    await picker.getByRole("searchbox", { name: "Search models" }).fill("anthropic:stub")
    const first = picker.getByRole("listbox", { name: "Models" }).getByRole("option").first()
    await expect(first).toContainText("stub")
    await expect(first).toContainText("Anthropic")
    await closeUp("run-picker-search", picker)
  })

  await step("closing without a pick leaves the model as it was", async () => {
    await page.keyboard.press("Escape")
    await expect(page.locator("[data-run-picker]")).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^Model .*Change/ })).toHaveAccessibleName(/^Model local:stub/)
  })

  if (!phone) {
    await step("the canvas sits beside the chat, its tab strip on the chat's tone with no line under it", async () => {
      const panel = page.getByRole("complementary", { name: "Canvas" })
      if (!(await panel.isVisible())) await page.getByRole("button", { name: "Canvas", exact: true }).click()
      await expect(panel).toBeVisible()
      const strip = panel.locator("[data-dock-strip]")
      const { bg, border } = await strip.evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, border: getComputedStyle(e).borderBottomWidth }))
      const chatBg = await page.getByLabel("Transcript").evaluate((e) => {
        for (let n = e; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (c !== "rgba(0, 0, 0, 0)") return c }
        return null
      })
      expect(border).toBe("0px")
      expect(bg).toBe(chatBg)
    })
  }
}
