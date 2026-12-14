// First run: with no default model the new session offers the setup card; using
// the detected local model replaces it with the question "How will you use
// OpenAgentd?" and then the "You're set" card, which Done closes; Other work
// starts the user on Ask first; on a desktop the palette's Getting started
// brings the question and the card back; on either width Settings → About →
// Show again does too, with the current choice marked.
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
    await expect(card.getByText("Tell it about you")).toBeVisible()
    await expect(card.getByRole("button", { name: "Start" })).toBeVisible()
    await expect(card.getByText("Ask for a plan first")).toBeVisible()
    await expect(card.getByText("Choose a workspace")).toBeVisible()
    await expect(card.getByText("You decide what runs")).toBeVisible()
    await expect(card.getByText(/Currently runs everything without asking\./)).toBeVisible()
    // Keys are named only where there is a keyboard.
    if (phone) await expect(card.locator("kbd")).toHaveCount(0)
    else await expect(card.locator("kbd").first()).toBeVisible()
    await expect(card.getByRole("combobox", { name: "Edit and review agents model" })).toBeVisible()
    await expect(card.getByRole("combobox", { name: "Explore agents model" })).toBeVisible()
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
    await expect(question).toBeVisible()
    await question.getByRole("button", { name: "Skip" }).click()
    await expect(card).toBeVisible()
    await card.getByRole("button", { name: "Done" }).click()
  })

  const settings = page.getByRole("dialog", { name: "Settings" })
  const openAbout = async () => {
    // A phone's Settings button is on the Sessions screen.
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await settings.getByRole("button", { name: /^About(?![\w])/ }).first().click()
  }

  await step("Settings → About offers Getting started with a Show again button", async () => {
    await openAbout()
    await expect(settings.getByText("Getting started", { exact: true })).toBeVisible()
    await expect(settings.getByText("Take the intro again")).toBeVisible()
    await page.waitForTimeout(400) // the page fades in; the step's screenshot shows it settled
  })

  await step("Show again closes Settings and asks again, with the current choice marked", async () => {
    await settings.getByRole("button", { name: "Show again" }).click()
    await expect(settings).toHaveCount(0)
    await expect(question).toBeVisible()
    await expect(question.getByRole("button", { name: /^Writing software/ })).toHaveAttribute("aria-pressed", "true")
    await expect(question.getByRole("button", { name: /^Other work/ })).toHaveAttribute("aria-pressed", "false")
  })

  await step("choosing Other work saves Ask first and the tips follow", async () => {
    await question.getByRole("button", { name: /^Other work/ }).click()
    await expect(card).toBeVisible()
    await expect(card.getByText(/Currently asks before running a command\./)).toBeVisible()
    expect((await api("GET", "/settings/permissions")).preset).toBe("ask_first")
    await card.getByRole("button", { name: "Done" }).click()
  })

  await step("asking again marks Other work, and Writing software saves Developer", async () => {
    await openAbout()
    await settings.getByRole("button", { name: "Show again" }).click()
    await expect(question.getByRole("button", { name: /^Other work/ })).toHaveAttribute("aria-pressed", "true")
    await question.getByRole("button", { name: /^Writing software/ }).click()
    await expect(card).toBeVisible()
    expect((await api("GET", "/settings/permissions")).preset).toBe("developer")
    await card.getByRole("button", { name: "Done" }).click()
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
