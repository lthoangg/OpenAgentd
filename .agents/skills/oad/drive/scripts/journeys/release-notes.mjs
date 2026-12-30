// Release notes open as a card beside the work: read them with Settings open,
// go on using Settings, reach the card with Tab and close it with Escape.
// Feature notes: ../../features/release-notes.md
export default async function releaseNotes({ page, expect, step, open, phone }) {
  const settings = page.getByRole("dialog", { name: "Settings" })
  const card = page.getByRole("region", { name: /^What's new in / })
  const link = settings.getByRole("button", { name: "See release notes" })

  await step("See release notes opens the notes in a card, with Settings still there to use", async () => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await settings.getByRole("button", { name: /^About\b/ }).first().click()
    // Only the app's shell can ask GitHub: stand in for its answer, after the page chose how to run.
    await page.evaluate(() => {
      const items = Array.from({ length: 30 }, (_, i) => `- Change number ${i + 1}, said in enough words to take more than one line on a phone.`)
      window.__TAURI_INTERNALS__ = { invoke: async (_cmd, args) => ({ version: args.version, url: "https://github.com/lthoangg/OpenAgentd/releases", body: `## What's changed\n\n${items.join("\n")}` }) }
    })
    await link.click()
    await expect(card.getByText("Change number 1,")).toBeVisible()
    await expect(card.getByRole("link", { name: "View in GitHub" })).toBeVisible()
    await expect(card).toBeFocused()
    await expect(page.getByRole("dialog")).toHaveCount(1) // Settings only
  })

  await step("the notes scroll inside the card, which stays on the screen", async () => {
    await card.getByText("Change number 30,").scrollIntoViewIfNeeded()
    await expect(card.getByText("Change number 30,")).toBeInViewport()
    const box = await card.boundingBox()
    const { width, height } = page.viewportSize()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    expect(box.y + box.height).toBeLessThanOrEqual(height)
  })

  if (!phone) await step("Settings still answers, and Tab goes round Settings and the card", async () => {
    await settings.getByRole("button", { name: /^Appearance\b/ }).first().click()
    await expect(settings.getByRole("heading", { name: "Appearance", level: 1 })).toBeVisible()
    await expect(card).toBeVisible()
    await card.getByRole("button", { name: "Close" }).focus()
    await page.keyboard.press("Tab")
    expect(await settings.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    await page.keyboard.press("Shift+Tab")
    await expect(card.getByRole("button", { name: "Close" })).toBeFocused()
  })

  await step("Escape closes the card and leaves Settings open", async () => {
    await card.getByRole("button", { name: "Close" }).focus()
    await page.keyboard.press("Escape")
    await expect(card).toHaveCount(0)
    await expect(settings).toBeVisible()
  })
}
