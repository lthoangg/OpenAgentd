// Bare URLs are links: in the agent's reply and in the user's own bubble, a
// public URL opens in a new tab and a local page in the Browser tab.
// Feature notes: ../../features/links.md
export default async function links({ page, expect, step, newSessionInDemo, send, run, history, sessionId, phone }) {
  const external = `https://example.com/docs-${run}`
  const reply = page.getByLabel("Transcript").getByText(`Stub reply (chat): Read`, { exact: false })
  // The user's bubble: the turn's headline repeats the reply, so not "first Read on the page".
  const bubble = page.getByLabel("Transcript").getByText(/^Read https:/)
  let local, text, frame

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
    // The drive's own web UI: a local page that answers.
    local = `${new URL(page.url()).origin}/?drive=${run}`
    text = `Read ${external}. Then open ${local}.`
    frame = page.locator(`iframe[title="Browser page of ${local}"]`)
  })

  await step("the reply's bare URLs are links, without the sentence's periods", async () => {
    await send(text)
    await expect(reply).toBeVisible()
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible()
    await expect(reply.getByRole("link", { name: external, exact: true })).toHaveAttribute("target", "_blank")
    await expect(reply.getByRole("link", { name: local, exact: true })).toHaveAttribute("href", local)
    await expect(reply).toContainText(`${external}. Then`)
    // The bubble links the same two URLs, also without the periods.
    await expect(bubble.getByRole("link", { name: external, exact: true })).toHaveAttribute("target", "_blank")
    await expect(bubble.getByRole("link", { name: local, exact: true })).toHaveAttribute("href", local)
  })

  await step("the reply's local URL opens in the Browser tab", async () => {
    await reply.getByRole("link", { name: local, exact: true }).click()
    await expect(frame).toBeVisible()
    expect(page.url()).not.toContain(`drive=${run}`) // the app did not navigate away
  })

  if (!phone) {
    await step("the bubble's local URL opens the same Browser tab", async () => {
      await page.getByRole("button", { name: `Close Browser ${new URL(local).host}` }).click()
      await expect(frame).toHaveCount(0)
      await bubble.getByRole("link", { name: local, exact: true }).click()
      await expect(frame).toBeVisible()
    })
  }

  await step("the server stored the reply's text as written", async () => {
    const lead = await history(sessionId())
    expect(lead.messages[1].content).toBe(`Stub reply (chat): ${text}`)
  })
}
