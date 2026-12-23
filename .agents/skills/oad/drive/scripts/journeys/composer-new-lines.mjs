// A list continues on a new line; in a code block ⇧↵ adds a line and Enter
// sends, as everywhere. Feature notes: ../../features/composer-new-lines.md
export default async function composerNewLines({ page, expect, step, phone, newSessionInDemo, run, history, sessionId }) {
  const box = page.getByRole("textbox", { name: "Message input" })
  const atEnd = () => box.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length))

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step(phone ? "Return on a numbered item starts the next number" : "⇧↵ on a numbered item starts the next number", async () => {
    await box.fill(`Steps for ${run}:\n1. bump the version\n2. run make verify`)
    await atEnd()
    await page.keyboard.press(phone ? "Enter" : "Shift+Enter")
    await expect(box).toHaveValue(`Steps for ${run}:\n1. bump the version\n2. run make verify\n3. `)
  })

  await step("on the empty item it ends the list", async () => {
    await page.keyboard.press(phone ? "Enter" : "Shift+Enter")
    await expect(box).toHaveValue(`Steps for ${run}:\n1. bump the version\n2. run make verify\n`)
  })

  await step("a list longer than the box scrolls to each new item", async () => {
    const newLine = phone ? "Enter" : "Shift+Enter"
    // How far the box is from its end, where the caret is.
    const below = () => box.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
    await box.fill(`1. ${run}`)
    await atEnd()
    for (let n = 2; n <= 10; n++) {
      await page.keyboard.press(newLine)
      expect(await below()).toBeLessThan(5)
      await page.keyboard.type(`item ${n}`)
    }
    await expect(box).toHaveValue(`1. ${run}\n${Array.from({ length: 9 }, (_, i) => `${i + 2}. item ${i + 2}`).join("\n")}`)
    expect(await box.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(40)
  })

  if (phone) {
    await step("an Android Return, which arrives only as a line-break input, starts the next bullet", async () => {
      await box.fill(`Buy for ${run}:\n- milk`)
      await atEnd()
      // Android keyboards send Return as keyCode 229 with no Enter key event:
      // only a line-break input arrives. No browser key press produces that.
      await box.evaluate((el) => el.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true })))
      await expect(box).toHaveValue(`Buy for ${run}:\n- milk\n- `)
      await expect(page.getByLabel("Transcript")).toHaveCount(0)
    })
  }

  if (phone) return

  await step("⇧↵ inside an open code block adds a line and sends nothing", async () => {
    await box.fill(`Why is ${run} slow?\n\`\`\`ts\nfor (const row of rows) {`)
    await atEnd()
    await page.keyboard.press("Shift+Enter")
    await expect(box).toHaveValue(`Why is ${run} slow?\n\`\`\`ts\nfor (const row of rows) {\n`)
    // Nothing was sent: the box still holds the prompt.
    await expect(page.getByLabel("Transcript")).toHaveCount(0)
  })

  await step("Enter sends from inside the block", async () => {
    await page.keyboard.type("  await save(row)")
    await page.keyboard.press("Enter")
    await expect(page.getByLabel("Transcript").getByText(/Stub reply \(chat\)/)).toBeVisible()
    const lead = await history(sessionId())
    expect(lead.messages[0].content.replace(/\r\n/g, "\n")).toBe(`Why is ${run} slow?\n\`\`\`ts\nfor (const row of rows) {\n  await save(row)`)
  })
}

