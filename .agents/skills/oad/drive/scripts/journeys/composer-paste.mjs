// A long paste becomes a chip, opens to a peek, is sent as a tagged block and
// shows as a card under the prompt. Feature notes: ../../features/composer-paste.md
export default async function composerPaste({ page, expect, step, phone, newSessionInDemo, run, history, sessionId, modelRequests, api }) {
  const box = page.getByRole("textbox", { name: "Message input" })
  const log = Array.from({ length: 312 }, (_, i) => `2026-12-14T09:12:${String(i % 60).padStart(2, "0")}Z INFO ${run} line ${i + 1}`).join("\n")
  const paste = (text) => box.evaluate((el, value) => {
    const data = new DataTransfer()
    data.setData("text/plain", value)
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
  const chip = page.getByRole("button", { name: "Pasted text · 312 lines. Open" })
  const question = `why does this fail at ${run}?`

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("a 312-line paste becomes a chip above the box, and the box stays empty", async () => {
    await box.click()
    await paste(log)
    await expect(chip).toBeVisible()
    await expect(box).toHaveValue("")
  })

  await step("undo right after puts the paste in the box as text", async () => {
    await page.keyboard.press("ControlOrMeta+z")
    await expect(chip).toBeHidden()
    await expect(box).toHaveValue(log)
    await box.fill("")
  })

  await step("the chip opens a peek with the whole text, to read or edit", async () => {
    await box.click()
    await paste(log)
    await chip.click()
    const peek = page.getByRole("dialog", { name: "Pasted text" })
    await expect(peek).toBeVisible()
    await expect(peek.getByRole("textbox")).toHaveValue(log)
    await expect(peek.getByRole("button", { name: "Put in the box" })).toBeVisible()
  })

  await step("Done closes the peek and keeps the chip", async () => {
    await page.getByRole("dialog", { name: "Pasted text" }).getByRole("button", { name: "Done" }).click()
    await expect(page.getByRole("dialog", { name: "Pasted text" })).toBeHidden()
    await expect(chip).toBeVisible()
  })

  await step("send: the prompt shows the question and a closed paste card", async () => {
    await box.click()
    await box.fill(question)
    // A slow link: the send is accepted after the card is tapped, so the
    // bubble remounts under the server's message id while the card is open.
    await page.route("**/agent/chat", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await route.continue()
    }, { times: 1 })
    await page.getByRole("button", { name: "Send message" }).click()
    await expect(page.getByRole("main").getByText(question, { exact: true })).toBeVisible()
    const card = page.getByRole("button", { name: /Pasted text · 312 lines/ })
    await expect(card).toBeVisible()
    await expect(card).toHaveAttribute("aria-expanded", "false")
    await expect(chip).toBeHidden()
  })

  await step("the card opens in place to the whole text with Copy", async () => {
    const card = page.getByRole("button", { name: /Pasted text · 312 lines/ })
    await card.click()
    // The send is accepted and answered after the tap: the card stays open.
    await expect(page.getByLabel("Transcript").getByText(/Stub reply \(chat\)/)).toBeVisible()
    await expect(card).toHaveAttribute("aria-expanded", "true")
    await expect(page.getByRole("button", { name: "Copy pasted text" })).toBeVisible()
    await expect(page.getByText(`${run} line 1`, { exact: false }).first()).toBeVisible()
  })

  await step("the server stored the paste as a tagged block after the question, and the model got it", async () => {
    await expect(page.getByLabel("Transcript").getByText(/Stub reply \(chat\)/)).toBeVisible()
    const lead = await history(sessionId())
    const prompt = lead.messages.find((m) => m.role === "user").content.replace(/\r\n/g, "\n")
    expect(prompt.startsWith(`${question}\n\n<pasted-text lines="312" chars="${log.length}">\n`)).toBe(true)
    expect(prompt.endsWith(`${log}\n</pasted-text>`)).toBe(true)
    const asked = modelRequests().filter((r) => r.stream && JSON.stringify(r.request.messages).includes(question))
    expect(JSON.stringify(asked.at(-1).request.messages)).toContain("<pasted-text lines=\\\"312\\\"")
  })

  await step("the session is titled after the question, not the paste", async () => {
    expect((await api("GET", `/agent/sessions/${sessionId()}`)).title).toBe(question)
  })
}
