// Send a message in a new session and watch the reply stream in.
// Feature notes: ../../features/message.md
export default async function message({ page, expect, step, phone, newSessionInDemo, send, run, history, sessionId, modelRequests }) {
  const text = `Hello from the drive at ${run} width`
  const box = page.getByRole("textbox", { name: "Message input" })
  // How many lines tall the empty box stands.
  const lines = () => box.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("the new chat's box opens with room to write: four lines on a computer, three on a phone", async () => {
    expect(await lines()).toBe(phone ? 3 : 4)
  })

  await step("type and send", async () => {
    await send(text)
    await expect(page.getByRole("main").getByText(text, { exact: true })).toBeVisible()
  })

  await step("the reply streams in", async () => {
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): ${text}`)).toBeVisible()
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible() // the turn ended: Stop is gone
  })

  await step("in the session the empty box stands one line", async () => {
    expect(await lines()).toBe(1)
  })

  if (phone) {
    await step("on its side the empty box is one row, and typing gives the words their own", async () => {
      const { width, height } = page.viewportSize()
      await page.setViewportSize({ width: height, height: width })
      const send = page.getByRole("button", { name: "Send message" })
      // Whether the words and Send share a line.
      const beside = async () => {
        const [words, button] = await Promise.all([box.boundingBox(), send.boundingBox()])
        return words.y < button.y + button.height && button.y < words.y + words.height
      }
      await expect.poll(beside).toBe(true)
      const { x } = await box.boundingBox()
      await box.fill("sideways")
      await expect.poll(beside).toBe(false)
      expect((await box.boundingBox()).x).toBe(x)
      await box.fill("")
      await page.setViewportSize({ width, height })
      await expect.poll(beside).toBe(false)
    })
  }

  await step("the server stored the turn and the model was asked once", async () => {
    const lead = await history(sessionId())
    expect(lead.messages.map((m) => m.role)).toEqual(["user", "assistant"])
    expect(lead.messages[1].content).toBe(`Stub reply (chat): ${text}`)
    expect(lead.running).toBeFalsy()
    const asked = modelRequests().filter((r) => r.stream && r.answer[1] === `Stub reply (chat): ${text}`)
    expect(asked.map((r) => r.protocol)).toEqual(["chat"])
    // The workspace is a hidden `<workspace>` message before the prompt, never
    // the system prompt; the transcript does not show it.
    const [system, ...rest] = asked[0].request.messages
    expect(system.role).toBe("system")
    expect(JSON.stringify(system.content)).not.toContain("/code/demo")
    const said = JSON.stringify(rest)
    expect(said.match(/<workspace>/g)).toHaveLength(1)
    expect(said).toMatch(/Your workspace root is `[^`]*\/code\/demo`/)
    expect(said.indexOf("<workspace>")).toBeLessThan(said.indexOf(text))
    expect(JSON.stringify(lead.messages)).not.toContain("<workspace>")
  })

  await step("an undo the server refuses: the toast says what could not be done, then why", async () => {
    await page.route("**/agent/commands", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "The server is busy." }) }))
    const input = page.getByRole("textbox", { name: "Message input" })
    await input.click()
    await input.pressSequentially("/undo")
    await page.getByRole("listbox", { name: "Slash commands" }).getByRole("option", { name: /^\/undo / }).click()
    const toast = page.getByRole("alert").filter({ hasText: "Couldn't undo" })
    await expect(toast).toContainText("The server is busy.")
    await expect(toast).toBeInViewport()
    await page.unroute("**/agent/commands")
    // Nothing was undone, on the screen or on the server.
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): ${text}`)).toBeVisible()
    expect((await history(sessionId())).messages.map((m) => m.role)).toEqual(["user", "assistant"])
    // The photo shows the toast once it has come in. `finished` resolves to the
    // Animation, which the page cannot hand back: return nothing.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => {}))
  })

  await step("a phone keyboard's Return picks the open slash command", async () => {
    const input = page.getByRole("textbox", { name: "Message input" })
    const menu = page.getByRole("listbox", { name: "Slash commands" })
    const session = page.url()
    await input.click()
    await input.pressSequentially("/new")
    await expect(menu.getByRole("option", { name: /^\/new / })).toBeVisible()
    // Android keyboards send Return as keyCode 229 with no Enter key event:
    // only a line-break input arrives. No browser key press produces that.
    await input.evaluate((el) => el.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true })))
    await expect(page).not.toHaveURL(session) // /new ran: a new session
    await expect(menu).toBeHidden()
    await expect(page.getByRole("textbox", { name: "Message input" })).toHaveValue("")
  })
}
