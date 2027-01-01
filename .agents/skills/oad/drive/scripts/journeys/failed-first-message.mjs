// A first message whose request drops comes back: the text and an attached
// file return to the new session's box, no session was created, what was
// typed meanwhile is not overwritten, and a second Send works.
// Feature notes: ../../features/failed-first-message.md
export default async function failedFirstMessage({ page, expect, step, newSessionInDemo, phone, run, sessionId }) {
  const text = `fix the login bug ${run}`
  const box = page.getByRole("textbox", { name: "Message input" })
  // The request the first message goes out in; the journey drops it.
  const chatRoute = "**/agent/chat"
  const attached = page.getByRole("button", { name: "Open bug.txt" }).first()
  // The card's opacity, folded through its ancestors: 1 only once it is
  // fully drawn. ``toBeVisible`` passes at opacity 0, so a screenshot can
  // catch the fade's first frame without it.
  const cardOpacity = () => attached.evaluate((el) => {
    let opacity = 1
    for (let node = el; node instanceof HTMLElement; node = node.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(node).opacity)
    }
    return opacity
  })

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("a send whose request drops brings the text and the attachment back", async () => {
    await page.route(chatRoute, (route) => route.abort())
    await box.fill(text)
    await page.locator('input[type="file"][multiple]').first().setInputFiles({
      name: "bug.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("the login bug, reproduced"),
    })
    await expect(attached).toBeVisible()
    await page.getByRole("button", { name: "Send message" }).click()
    // The failure lands: no session was created, and the message is back in
    // the box with its file.
    await expect(box).toHaveValue(text, { timeout: 5000 })
    expect(new URL(page.url()).pathname).toBe("/")
    await expect(attached).toBeVisible()
    // One line under the box says why; no toast repeats it.
    await expect(page.getByText("Not sent. Can't reach the server.")).toHaveCount(1)
    await expect(page.getByText("Couldn't send the message")).toHaveCount(0)
    // Wait for the card to be fully drawn, so this step's screenshot shows it.
    await expect.poll(cardOpacity, { message: "the attached file card never reaches full opacity" }).toBe(1)
    await page.unroute(chatRoute)
  })

  await step("what is typed since stays, and a second send works", async () => {
    await box.click()
    await box.press("End")
    await box.pressSequentially(" and check the tests")
    await page.getByRole("button", { name: "Send message" }).click()
    // The attached file rides along, so the reply may carry an attached-text
    // block before the prompt, and the protocol depends on the model in use.
    await expect(page.getByLabel("Transcript").getByText(new RegExp(`Stub reply \\(\\w+\\): .*${text} and check the tests`))).toBeVisible()
    expect(sessionId()).toBeTruthy()
    await expect(page.getByText(/^Not sent/)).toHaveCount(0)
  })

  await step("text typed while a slow send is still out is not overwritten when it fails", async () => {
    if (phone) return // a phone's New session is another screen away; the box keeps its text the same way
    await newSessionInDemo()
    // The request waits until the journey lets it drop.
    let releaseSend
    const released = new Promise((resolve) => { releaseSend = resolve })
    await page.route(chatRoute, async (route) => {
      await released
      await route.abort()
    })
    const slow = `slow send ${run}`
    await box.fill(slow)
    await page.getByRole("button", { name: "Send message" }).click()
    // The user moves on while the request is still out: a fresh draft, typed in.
    // The header and the sidebar each carry one; either starts the fresh draft.
    await page.getByRole("button", { name: "New session", exact: true }).first().click()
    await box.fill(`fresh thought ${run}`)
    // The failure lands: its message goes back after what is typed, not over it.
    releaseSend()
    await expect(box).toHaveValue(`fresh thought ${run}\n\n${slow}`, { timeout: 5000 })
    await page.unroute(chatRoute)
    // Leave the draft clean for the journeys after this one.
    await box.fill("")
  })
}
