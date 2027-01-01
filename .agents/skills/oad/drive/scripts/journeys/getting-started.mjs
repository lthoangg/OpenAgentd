// First run: with no default model the new session offers the setup card; using
// the detected local model replaces it with the question "How will you use
// OpenAgentd?" and then the "You're set" card, which Done closes; Other work
// starts the user on Ask first; the question names the model with no toast over
// it; on a phone Done stays above the message box; once the /onboard form was sent the row says
// Saved; on a desktop the palette's Getting started
// brings the question and the card back; on either width Settings → About →
// Show again does too, with the current choice marked.
// Feature notes: ../../features/getting-started.md
export default async function gettingStarted({ page, expect, step, newSessionInDemo, api, phone, run, sessionId, setDefaultModel, seedSession }) {
  const card = page.getByRole("region", { name: "You're set" })
  const question = page.getByRole("region", { name: "How will you use OpenAgentd?" })

  // A new session keeps the model of the chat it was started from, and a
  // desktop `/` can restore the last one: make that a chat with none of its own.
  // The empty `model` is what the composer sends when none was picked; without
  // the field the server saves the default on the chat.
  const newSessionWithNoModel = async () => {
    setDefaultModel("local:stub")
    await seedSession(`on the default model ${run}`, { model: "" })
    setDefaultModel(null)
    await newSessionInDemo()
  }

  await step("with no default model the new session offers to connect one", async () => {
    await newSessionWithNoModel()
    await expect(page.getByRole("button", { name: /^Use / }).first()).toBeVisible()
  })

  await step("using the detected model asks how it will be used, and Skip changes nothing", async () => {
    await page.getByRole("button", { name: /^Use / }).first().click()
    await expect(question).toBeVisible()
    // The card names the model; no toast covers its title.
    const { model } = await api("GET", "/agent/settings")
    await expect(question.getByText(`Replies use ${model}.`)).toBeVisible()
    await expect(page.getByText(/ connected$/)).toHaveCount(0)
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
    await expect(card.getByText("It runs everything without asking")).toBeVisible()
  })

  await step("Change makes it ask first right there, and back", async () => {
    const change = card.getByRole("button", { name: "Change what it may do without asking" })
    const preset = async () => (await api("GET", "/settings/permissions")).preset
    await change.click()
    await expect(card.getByText("It asks before running a command")).toBeVisible()
    expect(await preset()).toBe("ask_first")
    await change.click()
    await expect(card.getByText("It runs everything without asking")).toBeVisible()
    expect(await preset()).toBe("developer")
  })

  const done = card.getByRole("button", { name: "Done" })
  await step("the card has no model pickers, and on a phone Done is above the message box", async () => {
    await expect(card.getByRole("combobox")).toHaveCount(0)
    if (!phone) return
    const doneBox = await done.boundingBox()
    const composerBox = await page.getByRole("textbox", { name: "Message input" }).boundingBox()
    expect(doneBox.y + doneBox.height).toBeLessThanOrEqual(composerBox.y)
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
    await expect(palette.getByRole("combobox", { name: /^Search commands/ })).toBeFocused()
    await page.keyboard.type("getting started")
    await palette.getByRole("option", { name: /^Getting started/ }).click()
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
    await expect(card.getByText("It asks before running a command")).toBeVisible()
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
      await newSessionWithNoModel()
      await page.getByRole("button", { name: /^Use / }).first().click()
      await question.getByRole("button", { name: /^Other work/ }).click()
      await expect(question).toHaveCount(0)
      await expect(card).toBeVisible()
      expect((await api("GET", "/settings/permissions")).preset).toBe("ask_first")
    })

    await step("Start opens the form and Send saves it", async () => {
      await openAbout()
      await settings.getByRole("button", { name: "Show again" }).click()
      await question.getByRole("button", { name: "Skip" }).click()
      await card.getByRole("button", { name: "Start" }).click()
      await page.getByLabel("What should I call you?").fill(`Alex ${run}`)
      await page.getByRole("button", { name: "Send", exact: true }).click()
      await expect(page.getByLabel("Transcript").getByText(`Call me: Alex ${run}`)).toBeVisible()
    })

    await step("the tips offered again say Saved in place of Start", async () => {
      await openAbout()
      await settings.getByRole("button", { name: "Show again" }).click()
      await expect(question).toBeVisible()
      await question.getByRole("button", { name: "Skip" }).click()
      await expect(card.getByRole("status")).toHaveText("Saved")
      await expect(card.getByRole("button", { name: "Start" })).toHaveCount(0)
    })

    await step("Done closes the tips again", async () => {
      await card.getByRole("button", { name: "Done" }).click()
      await expect(card).toHaveCount(0)
    })

    await step("Send with no model is blocked with the reason, and the same text sends once a model is connected", async () => {
      await newSessionWithNoModel()
      const box = page.getByRole("textbox", { name: "Message input" })
      const text = `first message ${run}`
      await box.fill(text)
      await expect(page.getByText("Connect a model above to send this.")).toBeVisible()
      const send = page.getByRole("button", { name: "Send message" })
      await expect(send).toBeDisabled()
      // A press does nothing: no session is created and the text stays.
      await send.dispatchEvent("click")
      expect(new URL(page.url()).pathname).toBe("/")
      await expect(box).toHaveValue(text)
      // Connecting the detected model unblocks Send with the same text, no reload.
      await page.getByRole("button", { name: /^Use / }).first().click()
      await expect(send).toBeEnabled()
      await expect(page.getByText("Connect a model above to send this.")).toHaveCount(0)
      await send.click()
      // The connected model may answer over either wire protocol.
      await expect(page.getByLabel("Transcript").getByText(new RegExp(`Stub reply \\(\\w+\\): ${text}`))).toBeVisible()
      expect(sessionId()).toBeTruthy()
    })
  } finally {
    // For the journeys after this one: the stub model, and Developer.
    await api("PUT", "/settings/permissions", { preset: "developer" }).catch(() => {})
    setDefaultModel("local:stub")
  }
}
