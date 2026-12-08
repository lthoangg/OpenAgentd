// The run picker in one pane: the models, then a footer with the checked
// model's thinking levels. Keys on a desktop, taps on a phone.
// Feature notes: ../../features/run-picker.md
export default async function runPicker({ page, expect, step, phone, newSessionInDemo, send, run, modelRequests }) {
  const chip = page.getByRole("button", { name: /^Model .*Change/ })
  const picker = page.getByRole("dialog", { name: /^Model(, thinking and mode| and thinking)$/ })
  const models = picker.getByRole("listbox", { name: "Models" })
  const search = picker.getByRole("searchbox", { name: "Search models" })
  const levels = picker.getByRole("radiogroup", { name: "Thinking for anthropic:stub" })
  const level = (name) => levels.getByRole("radio", { name: new RegExp(`^${name}`) })
  // Each provider's models are a group named after it: another journey's provider may list a "stub" too.
  const anthropicStub = models.getByRole("group", { name: "Anthropic Claude" }).getByRole("option", { name: "stub", exact: true })

  await step("open the picker on the models, with no Reset or Make default", async () => {
    await newSessionInDemo()
    await chip.click()
    await expect(models).toBeVisible()
    // Until the registry answers, the rows are a placeholder with no levels,
    // and a pick closes the picker by design (RunPicker.test "keeps the level
    // while the model list is still loading"). Fast keys beat a slow registry.
    await expect(models).not.toHaveAttribute("aria-busy", "true")
    await expect(picker.getByRole("button", { name: /Reset to default|Make default/ })).toHaveCount(0)
    // local:stub has no levels, so there is no Thinking row yet.
    await expect(picker.getByRole("radiogroup", { name: /^Thinking for/ })).toHaveCount(0)
  })

  await step("pick the Anthropic stub: its levels show under the models, on the same pane", async () => {
    if (phone) {
      await anthropicStub.click()
      await expect(levels).toBeVisible()
      await expect(level("Default")).toBeChecked()
      await level("High").click()
    } else {
      // From the search: ⌥→ picks the highlighted model, then steps its level.
      await search.fill("anthropic:stub")
      for (let i = 0; i < 3; i++) await page.keyboard.press("Alt+ArrowRight")
      await expect(search).toBeFocused()
      await expect(picker.getByRole("status")).toHaveText("Thinking: High")
    }
    await expect(models).toBeVisible()
    await expect(levels.getByRole("radio")).toHaveText(["Default", "Low", "Medium", "High"])
    await expect(level("High")).toBeChecked()
    await expect(chip).toHaveAccessibleName(/^Model anthropic:stub, thinking High\. /)
  })

  await step("close it: the chip names the level", async () => {
    await page.keyboard.press(phone ? "Escape" : "Enter")
    await expect(picker).toBeHidden()
    await expect(chip).toHaveAccessibleName(/^Model anthropic:stub, thinking High\. /)
  })

  await step("/think opens with the running model's level in view", async () => {
    await send("/think")
    await expect(levels).toBeVisible()
    await expect(level("High")).toBeChecked()
    if (!phone) {
      // The keys are on Thinking: ← and → move the level, Enter closes.
      await expect(level("High")).toBeFocused()
      await page.keyboard.press("ArrowLeft")
      await expect(level("Medium")).toBeChecked()
      await page.keyboard.press("ArrowRight")
      await expect(level("High")).toBeChecked()
      await page.keyboard.press("Enter")
    } else {
      await page.keyboard.press("Escape")
    }
    await expect(picker).toBeHidden()
    await expect(chip).toHaveAccessibleName(/^Model anthropic:stub, thinking High\. /)
  })

  await step("the turn runs with the level picked", async () => {
    await send(`Think at ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (messages): Think at ${run}`)).toBeVisible()
    const turn = modelRequests().filter((r) => r.stream && r.protocol === "messages" && JSON.stringify(r.request.messages).includes(`Think at ${run}`))
    expect(turn.length).toBeGreaterThan(0)
    // A model newer than budget thinking (the stub is one) thinks adaptively, at the picked effort.
    expect(turn[0].request.thinking?.type).toBe("adaptive")
    expect(turn[0].request.output_config?.effort).toBe("high")
  })
}
