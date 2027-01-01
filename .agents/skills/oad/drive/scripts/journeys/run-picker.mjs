// The run menus: on a desktop the chip's parts each open their own menu
// (model, thinking), stepped with the keys; on a phone one sheet holds them
// as tabs at its foot, changed by a tap or a sideways swipe on the list.
// Feature notes: ../../features/run-picker.md
export default async function runPicker({ page, expect, step, phone, newSessionInDemo, send, run, modelRequests }) {
  const chip = page.getByRole("button", { name: /^Model .*Change/ })
  const thinkingPart = page.getByRole("button", { name: /^Thinking .*Change/ })
  // A phone's sheet holds every menu; a desktop's model and level menus are popovers of their own.
  const sheet = page.getByRole("dialog", { name: "Model and thinking" })
  const modelMenu = phone ? sheet : page.getByRole("dialog", { name: "Model" })
  const thinkingMenu = phone ? sheet : page.getByRole("dialog", { name: "Thinking level" })
  const models = modelMenu.getByRole("listbox", { name: "Models" })
  const search = modelMenu.getByRole("searchbox", { name: "Search models" })
  const levels = thinkingMenu.getByRole("radiogroup", { name: "Thinking for anthropic:stub" })
  const level = (name) => levels.getByRole("radio", { name: new RegExp(`^${name}`) })
  const tab = (name) => sheet.getByRole("tab", { name: new RegExp(`^${name}`) })
  // Each provider's models are a group named after it: another journey's provider may list a "stub" too.
  const anthropicStub = models.getByRole("group", { name: "Anthropic Claude" }).getByRole("option", { name: "stub", exact: true })

  await step("open the model menu, with no Reset or Make default and no Thinking", async () => {
    await newSessionInDemo()
    await chip.click()
    await expect(models).toBeVisible()
    // Until the registry answers, the rows are a placeholder with no levels.
    await expect(models).not.toHaveAttribute("aria-busy", "true")
    await expect(modelMenu.getByRole("button", { name: /Reset to default|Make default/ })).toHaveCount(0)
    // local:stub has no levels: no Thinking part, and on a phone no tab bar.
    await expect(thinkingPart).toHaveCount(0)
    if (phone) await expect(sheet.getByRole("tablist")).toHaveCount(0)
  })

  await step("pick the Anthropic stub and set its level to High", async () => {
    if (phone) {
      // A tap picks and the sheet stays open, now with a Thinking tab.
      await anthropicStub.click()
      await expect(sheet).toBeVisible()
      await expect(anthropicStub).toHaveAttribute("aria-selected", "true")
      await expect(tab("Model")).toHaveAttribute("aria-selected", "true")
      await tab("Thinking").click()
      await expect(level("Auto")).toBeChecked()
      await level("High").click()
      await expect(level("High")).toBeChecked()
      await expect(sheet).toBeVisible()
      await page.keyboard.press("Escape")
    } else {
      // Tab picks the highlighted model and moves on to its levels; a digit picks by position (Auto is 0).
      await search.fill("anthropic:stub")
      await page.keyboard.press("Tab")
      await expect(levels.getByRole("radio")).toHaveText([/^Auto/, /^Low/, /^Medium/, /^High/])
      await expect(level("Auto")).toBeFocused()
      // Auto is 0, so High is 3.
      await page.keyboard.press("3")
    }
    await expect(thinkingMenu).toBeHidden()
    await expect(chip).toHaveAccessibleName(/^Model anthropic:stub/)
    await expect(phone ? chip : thinkingPart).toHaveAccessibleName(/(thinking|Thinking) High/)
  })

  if (phone) {
    await step("swipe the model list left: the Thinking tab and its list come in", async () => {
      await chip.click()
      await expect(tab("Model")).toHaveAttribute("aria-selected", "true")
      const box = await sheet.locator("[data-run-pane=model]").boundingBox()
      const y = box.y + box.height * 0.7
      await page.mouse.move(box.x + box.width * 0.8, y)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.2, y + 4, { steps: 8 })
      await page.mouse.up()
      await expect(tab("Thinking")).toHaveAttribute("aria-selected", "true")
      await expect(level("High")).toBeChecked()
      await page.keyboard.press("Escape")
      await expect(sheet).toBeHidden()
    })
  }

  await step("/think opens on the running model's levels", async () => {
    await send("/think")
    await expect(levels).toBeVisible()
    await expect(level("High")).toBeChecked()
    if (phone) {
      await expect(tab("Thinking")).toHaveAttribute("aria-selected", "true")
      await page.keyboard.press("Escape")
    } else {
      // The keys are on the checked level: ↑ and Enter pick Medium and close.
      await expect(level("High")).toBeFocused()
      await page.keyboard.press("ArrowUp")
      await page.keyboard.press("Enter")
      await expect(thinkingPart).toHaveAccessibleName(/^Thinking Medium/)
      await thinkingPart.click()
      await level("High").click()
    }
    await expect(thinkingMenu).toBeHidden()
    await expect(phone ? chip : thinkingPart).toHaveAccessibleName(/(thinking|Thinking) High/)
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
