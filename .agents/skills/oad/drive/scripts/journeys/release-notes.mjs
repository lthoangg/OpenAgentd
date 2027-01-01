// Release notes asked for in Settings open in its About page, with a way back.
// Feature notes: ../../features/release-notes.md
export default async function releaseNotes({ page, expect, step, open, phone }) {
  const settings = page.getByRole("dialog", { name: "Settings" })
  const card = page.getByRole("region", { name: /^What's new in / })
  const link = settings.getByRole("button", { name: "See release notes" })

  await step("See release notes opens the notes in the page", async () => {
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

  await step("the notes scroll in the page", async () => {
    await card.getByText("Change number 30,").scrollIntoViewIfNeeded()
    await expect(card.getByText("Change number 30,")).toBeInViewport()
    const box = await card.boundingBox()
    const { width, height } = page.viewportSize()
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    expect(box.y + box.height).toBeLessThanOrEqual(height)
  })

  await step("Back, and Escape, return to About", async () => {
    await settings.getByRole("button", { name: "Back to About" }).filter({ visible: true }).click()
    await expect(card).toHaveCount(0)
    await link.click()
    await card.getByRole("link", { name: "View in GitHub" }).focus()
    await page.keyboard.press("Escape")
    await expect(card).toHaveCount(0)
    await expect(link).toBeVisible()
  })

  if (!phone) await step("another page closes them", async () => {
    await link.click()
    await settings.getByRole("button", { name: /^Appearance\b/ }).first().click()
    await expect(settings.getByRole("heading", { name: "Appearance", level: 1 })).toBeVisible()
    await expect(card).toHaveCount(0)
  })
}
