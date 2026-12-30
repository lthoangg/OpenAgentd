// A chat opens at its last reply, whatever its length, and keeps the end in
// view: opened while it runs, after a nudge up, and after Jump to latest and
// a look at another chat.
// Feature notes: ../../features/follow-end.md

export default async function followEnd({ page, expect, step, run, open, phone, seedSession, api, demo }) {
  const jump = page.getByRole("button", { name: /^Jump to latest/ }).first()
  const transcript = page.getByLabel("Transcript", { exact: true })

  /** On screen, not just in the page (`toBeVisible` passes for a row far above or below the view). */
  const onScreen = (text) => expect(transcript.getByText(text, { exact: true }).last()).toBeInViewport({ timeout: 10_000 })
  /** The end stays put once the page has settled, with no way back offered. */
  const atEnd = async (text) => {
    await onScreen(text)
    await page.waitForTimeout(1000)
    await onScreen(text)
    await expect(jump).toBeHidden()
  }

  /** A chat of `turns` one-line exchanges; more than a screen of them from ten or so. */
  async function shortChat(mark, turns) {
    const id = await seedSession(`${mark} 1 ${run}`)
    for (let i = 2; i <= turns; i++) await seedSession(`${mark} ${i} ${run}`, { session_id: id })
    return id
  }
  const reply = (mark, n) => `Stub reply (chat): ${mark} ${n} ${run}`

  async function scrollUp(px) {
    const box = await transcript.boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height * 0.3
    if (phone) {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send("Input.synthesizeScrollGesture", { x, y, yDistance: px, speed: 800, gestureSourceType: "touch", preventFling: true })
      await cdp.detach()
    } else {
      await page.mouse.move(x, y)
      await page.mouse.wheel(0, -px)
    }
  }

  /** Open a chat from the list, with no page load: the app remembers where chats were left. */
  async function pick(mark) {
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
    const list = page.getByRole("complementary").first()
    const row = list.getByRole("button", { name: `${mark} 1 ${run}`, exact: true })
    const expand = list.getByRole("button", { name: "Expand workspace demo" })
    await row.or(expand).first().waitFor()
    if (!(await row.isVisible())) await expand.click()
    await row.click()
  }

  const chats = {}
  for (const turns of [6, 12, 24]) {
    await step(`a chat of ${turns} short exchanges opens at its last reply`, async () => {
      chats[turns] = await shortChat(`short${turns}`, turns)
      await open(`/${chats[turns]}`)
      await atEnd(reply(`short${turns}`, turns))
    })
  }

  await step("Jump to latest, another chat and back: still at the end", async () => {
    await scrollUp(500)
    await expect(jump).toBeVisible()
    await jump.click()
    await atEnd(reply("short24", 24))
    await pick("short12")
    await atEnd(reply("short12", 12))
    await pick("short24")
    await atEnd(reply("short24", 24))
  })

  await step("a nudge of a few pixels up at the end does not leave it", async () => {
    await scrollUp(phone ? 30 : 10)
    await page.waitForTimeout(600)
    await atEnd(reply("short24", 24))
  })

  await step("a chat opened while it runs keeps its end in view", async () => {
    const form = new FormData()
    for (const [k, v] of Object.entries({ workspace: demo, session_id: chats[12], message: `running ${run} drive:shell sleep 5` })) form.set(k, v)
    await api("POST", "/agent/chat", form)
    await open(`/${chats[12]}`)
    await onScreen(`running ${run} drive:shell sleep 5`)
    await atEnd("Stub (chat): the tool finished.")
  })
}
