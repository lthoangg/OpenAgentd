// First run: with no default model the new session offers the setup card; using
// the detected local model replaces it with the "You're set" card, which Done
// closes; on a desktop the palette's Getting started brings the card back.
// Feature notes: ../../features/getting-started.md
export default async function gettingStarted({ page, expect, step, newSessionInDemo, api, phone }) {
  const card = page.getByRole("region", { name: "You're set" })

  await step("with no default model the new session offers to connect one", async () => {
    await api("PUT", "/agent/settings", { model: null, thinking_level: null })
    await newSessionInDemo()
    await expect(page.getByRole("button", { name: /^Use / }).first()).toBeVisible()
  })

  await step("using the detected model shows the You're set card with its tips", async () => {
    await page.getByRole("button", { name: /^Use / }).first().click()
    await expect(card).toBeVisible()
    await expect(card.getByText("Commands and skills")).toBeVisible()
    await expect(card.getByText("Ask for a plan first")).toBeVisible()
    // Keys are named only where there is a keyboard.
    if (phone) await expect(card.locator("kbd")).toHaveCount(0)
    else await expect(card.locator("kbd").first()).toBeVisible()
    await expect(card.getByRole("combobox", { name: "Read-only agents model" })).toBeVisible()
  })

  await step("Done closes the card", async () => {
    await card.getByRole("button", { name: "Done" }).click()
    await expect(card).toHaveCount(0)
  })

  await step("on a desktop, Getting started in the palette brings it back on a new session", async () => {
    if (phone) return
    const palette = page.getByRole("dialog", { name: "Command palette" })
    await page.getByRole("textbox", { name: "Message input" }).click()
    await page.keyboard.press("ControlOrMeta+k")
    await expect(palette.getByRole("textbox", { name: /^Search commands/ })).toBeFocused()
    await page.keyboard.type("getting started")
    await palette.getByRole("button", { name: /^Getting started/ }).click()
    await expect(card).toBeVisible()
  })

  await step("the default model is put back for the journeys after this one", async () => {
    await api("PUT", "/agent/settings", { model: "local:stub", thinking_level: null })
  })
}
