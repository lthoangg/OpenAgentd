// A long press on an agent's reply (touch): Copy, Select text, Retry and
// Details in one sheet; and no focus ring left behind by a sheet a finger
// opened, while the keyboard keeps its ring on desktop.
// Feature notes: ../../features/reply-actions.md

export default async function replyActions({ page, expect, step, phone, newSessionInDemo, send, run, hold, modelRequests }) {
  const transcript = page.getByLabel("Transcript")
  const replyText = `Stub reply (chat): Reply actions ${run}`
  const reply = transcript.getByText(replyText)
  const chip = page.getByRole("button", { name: /^Model .*\. Change/ })
  const actions = page.getByRole("dialog", { name: "Actions for reply" })
  const outline = (locator) => locator.evaluate((el) => getComputedStyle(el).outlineStyle)
  const activeOutline = () => page.evaluate(() => {
    const el = document.activeElement
    return el && el !== document.body ? { name: el.getAttribute("aria-label") ?? el.textContent, outline: getComputedStyle(el).outlineStyle } : null
  })

  await step("a chat with a reply", async () => {
    await newSessionInDemo()
    await send(`Reply actions ${run}`)
    await expect(reply).toBeVisible()
  })

  if (!phone) {
    await step("a right-click on the reply opens no app menu: the system keeps it", async () => {
      await reply.click({ button: "right" })
      await expect(page.getByRole("menu")).toHaveCount(0)
      await page.keyboard.press("Escape")
    })

    await step("keyboard: the model picker hands focus back to its chip with the ring", async () => {
      await chip.focus()
      await page.keyboard.press("Enter")
      await expect(page.getByRole("dialog", { name: "Model and thinking" })).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(page.getByRole("dialog", { name: "Model and thinking" })).toHaveCount(0)
      await expect(chip).toBeFocused()
      expect(await outline(chip)).not.toBe("none")
    })
    return
  }

  await step("holding the reply opens Copy, Select text, Retry and Details", async () => {
    await hold(reply)
    await expect(actions).toBeVisible()
    await expect(actions.getByRole("button")).toHaveText(["Copy", "Select text", "Retry", /^Details/])
    await expect(actions.getByRole("button", { name: /^Details/ })).toContainText("local:stub")
  })

  await step("Details shows the turn's numbers", async () => {
    await actions.getByRole("button", { name: /^Details/ }).click()
    const details = page.getByRole("dialog", { name: "Turn details" })
    await expect(details).toBeVisible()
    await expect(details.getByText("local:stub")).toBeVisible()
    await page.mouse.click(200, 60)
    await expect(details).toHaveCount(0)
  })

  await step("Select text selects the reply in place for the system's handles", async () => {
    await hold(reply)
    await actions.getByRole("button", { name: "Select text" }).click()
    await expect(actions).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).toContain(replyText)
    // The system owns the long press now: holding opens no sheet of ours.
    await hold(reply)
    await expect(actions).toHaveCount(0)
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
  })

  await step("Retry sends the prompt to the model again", async () => {
    const before = modelRequests().length
    await hold(reply)
    await actions.getByRole("button", { name: "Retry" }).click()
    await expect.poll(() => modelRequests().length).toBeGreaterThan(before)
    await expect(reply).toBeVisible()
    // The retried turn has ended when Send is back.
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible()
  })

  await step("a sheet a finger opened leaves no focus ring, on it or on the chip after it", async () => {
    await chip.tap()
    const sheet = page.getByRole("dialog", { name: /^Model/ })
    await expect(sheet).toBeVisible()
    expect(await outline(sheet)).toBe("none")
    // Close it the touch way, once it has risen: a tap on the dimmed page above it.
    await page.waitForTimeout(400)
    await page.touchscreen.tap(200, 300)
    await expect(sheet).toHaveCount(0)
    const active = await activeOutline()
    expect(active === null || active.outline === "none").toBe(true)
  })

  await step("after a key, a sheet a finger opens still has no ring", async () => {
    // A key from a hardware keyboard, then a finger: Chromium drew the ring
    // for the sheet's script focus then (WebKit draws it for any script focus).
    const input = page.getByRole("textbox", { name: "Message input" })
    await page.waitForTimeout(400)
    await input.tap()
    await expect(input).toBeFocused()
    await page.keyboard.press("Escape")
    await page.waitForTimeout(400)
    await page.getByRole("button", { name: "Add to message" }).tap()
    const plus = page.locator("[data-bottom-sheet]")
    await expect(plus).toBeVisible()
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle)).toBe("none")
    await page.waitForTimeout(400)
    await page.touchscreen.tap(200, 300)
    await expect(plus).toHaveCount(0)
  })
}
