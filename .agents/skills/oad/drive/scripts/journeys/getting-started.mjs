// First run: with no default model the new session offers the setup card; using
// the detected local model replaces it with the question "How will you use
// OpenAgentd?" and then the "You're set" card, which Done closes; Other work
// starts the user on Ask first; on a desktop the palette's Getting started
// brings the card back (without the question).
// Feature notes: ../../features/getting-started.md
export default async function gettingStarted({ page, expect, step, newSessionInDemo, api, phone }) {
  const card = page.getByRole("region", { name: "You're set" })
  const question = page.getByRole("region", { name: "How will you use OpenAgentd?" })

  await step("with no default model the new session offers to connect one", async () => {
    await api("PUT", "/agent/settings", { model: null, thinking_level: null })
    await newSessionInDemo()
    await expect(page.getByRole("button", { name: /^Use / }).first()).toBeVisible()
  })

  await step("using the detected model asks how it will be used, and Skip changes nothing", async () => {
    await page.getByRole("button", { name: /^Use / }).first().click()
    await expect(question).toBeVisible()
    await expect(question.getByText("Software engineer, data scientist, DevOps, student learning to code")).toBeVisible()
    await expect(question.getByText("Designer, analyst, marketer, researcher, writer, founder, operations")).toBeVisible()
    await question.getByRole("button", { name: "Skip" }).click()
    await expect(question).toHaveCount(0)
    expect((await api("GET", "/settings/permissions")).preset).toBe("developer")
  })

  await step("then the You're set card shows its tips", async () => {
    await expect(card).toBeVisible()
    await expect(card.getByText("Commands and skills")).toBeVisible()
    await expect(card.getByText("Ask for a plan first")).toBeVisible()
    await expect(card.getByText("Choose a workspace")).toBeVisible()
    await expect(card.getByText("You decide what runs")).toBeVisible()
    await expect(card.getByText(/Currently runs everything without asking\./)).toBeVisible()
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

  try {
    await step("Other work starts the user on Ask first, and the tips follow", async () => {
      await api("PUT", "/agent/settings", { model: null, thinking_level: null })
      await newSessionInDemo()
      await page.getByRole("button", { name: /^Use / }).first().click()
      await question.getByRole("button", { name: /^Other work/ }).click()
      await expect(question).toHaveCount(0)
      await expect(card).toBeVisible()
      expect((await api("GET", "/settings/permissions")).preset).toBe("ask_first")
    })
  } finally {
    // For the journeys after this one: the stub model, and Developer.
    await api("PUT", "/settings/permissions", { preset: "developer" }).catch(() => {})
    await api("PUT", "/agent/settings", { model: "local:stub", thinking_level: null }).catch(() => {})
  }
}
