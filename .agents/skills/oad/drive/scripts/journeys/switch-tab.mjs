// ⌘T is New tab: the canvas's "Open in canvas" menu. Switch tab… lives in
// the command palette: the canvas's open tabs only.
// Feature notes: ../../features/switch-tab.md

export default async function switchTab({ page, expect, step, seedSession, open, openInReviewPanel, run, phone }) {
  const id = await seedSession(`Switch tab ${run}`)
  const palette = page.getByRole("dialog", { name: "Command palette" })
  const canvas = page.getByRole("complementary", { name: "Canvas" })
  const openMenu = page.getByRole("menu", { name: "Open in canvas" })
  const current = (name) => canvas.locator(`button[aria-current="true"]`, { hasText: name })

  await step("open a terminal and Changes in the canvas", async () => {
    await open(`/${id}`)
    await openInReviewPanel("Terminal", (p) => p.getByRole("textbox", { name: "Terminal input" }))
    await openInReviewPanel("Changes", (p) => p.getByRole("region", { name: "Changes" }))
    await expect(current("Changes")).toHaveCount(1)
  })

  if (phone) {
    // Phones have no palette keys: the canvas keeps its tabs as they were.
    await step("on a phone the key opens nothing", async () => {
      await page.keyboard.press("ControlOrMeta+t")
      await expect(openMenu).toHaveCount(0)
      await expect(current("Changes")).toHaveCount(1)
    })
    return
  }

  await step("⌘T opens the Open in canvas menu", async () => {
    await page.getByRole("textbox", { name: "Message input" }).click()
    await page.keyboard.press("ControlOrMeta+t")
    await expect(openMenu).toBeVisible()
    await expect(palette).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(openMenu).toHaveCount(0)
  })

  await step("with the canvas hidden, ⌘T shows it, then the menu", async () => {
    await page.getByRole("button", { name: "Canvas", exact: true }).click()
    await expect(canvas).toBeHidden()
    await page.keyboard.press("ControlOrMeta+t")
    await expect(canvas).toBeVisible()
    await expect(openMenu).toBeVisible()
    await page.keyboard.press("Escape")
  })

  await step("Switch tab… in the palette lists only the open tabs, the current one marked", async () => {
    await page.getByRole("textbox", { name: "Message input" }).click()
    await page.keyboard.press("ControlOrMeta+k")
    await page.keyboard.type("Switch tab")
    await page.keyboard.press("Enter")
    await expect(palette.getByRole("combobox", { name: "Switch tab" })).toBeFocused()
    await expect(palette.getByRole("option", { name: /^Changes\s*Current tab$/ })).toBeVisible()
    await expect(palette.getByRole("option", { name: /Terminal$/ })).toHaveCount(1)
    // Only tabs: no commands, sessions or files.
    await expect(palette.getByRole("option", { name: /^Open Settings/ })).toHaveCount(0)
  })

  await step("typing filters the tabs and Enter shows the pick", async () => {
    await page.keyboard.type("term")
    await expect(palette.getByRole("option", { name: /^Changes/ })).toHaveCount(0)
    await page.keyboard.press("Enter")
    await expect(palette).toHaveCount(0)
    await expect(canvas.getByRole("textbox", { name: "Terminal input" })).toBeVisible()
  })

  await step("with the canvas hidden, a pick shows it on that tab", async () => {
    await page.getByRole("button", { name: "Canvas", exact: true }).click()
    await expect(canvas).toBeHidden()
    await page.keyboard.press("ControlOrMeta+k")
    await page.keyboard.type("Switch tab")
    await page.keyboard.press("Enter")
    await page.keyboard.type("Changes")
    await page.keyboard.press("Enter")
    await expect(canvas.getByRole("region", { name: "Changes" })).toBeVisible()
  })

  await step("⌘W closes Changes and ⌘⇧T brings it back", async () => {
    await page.getByRole("textbox", { name: "Message input" }).click()
    await expect(current("Changes")).toHaveCount(1)
    await page.keyboard.press("ControlOrMeta+w")
    await expect(canvas.getByRole("region", { name: "Changes" })).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+Shift+t")
    await expect(current("Changes")).toHaveCount(1)
    await expect(canvas.getByRole("region", { name: "Changes" })).toBeVisible()
  })
}
