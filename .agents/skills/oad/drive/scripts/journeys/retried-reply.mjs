// A reply that stops halfway is asked for again. The cut half goes when the
// new answer starts, on the page that sent the message and on one opened
// during the retry, and the chat stores each answer once.
// Feature notes: ../../features/retried-reply.md

export default async function retriedReply({ page, expect, step, run, newSessionInDemo, send, sessionId, history }) {
  const answers = page.getByLabel("Transcript").getByText(/Stub reply \(messages\):/)
  const prompt = (things) => `drive:cut 1 please name every one of the ${things} in order for ${run} thanks`
  const whole = (things) => `Stub reply (messages): ${prompt(things)}`

  // The doubled text showed only while the new answer streamed: the sync at the
  // turn's end cleared it. So count the answers at every change, not at the end.
  const watchAnswers = () => page.evaluate(() => {
    window.mostAnswers = 0
    const count = () => {
      const shown = document.querySelector('[aria-label="Transcript"]')?.innerText ?? ""
      window.mostAnswers = Math.max(window.mostAnswers, shown.split("Stub reply (messages):").length - 1)
    }
    new MutationObserver(count).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  const mostAnswers = () => page.evaluate(() => window.mostAnswers)

  await step("the cut half shows while the app waits to ask again", async () => {
    await newSessionInDemo()
    await page.getByRole("button", { name: /^Model .*Change/ }).click()
    const picker = page.getByRole("dialog", { name: /^Model(, thinking and mode| and thinking)?$/ })
    await picker.getByRole("group", { name: "Anthropic Claude" }).getByRole("option", { name: "stub", exact: true }).click()
    // On a phone the picker is a sheet that stays open after a choice.
    if (await picker.isVisible()) await page.keyboard.press("Escape")
    await expect(picker).toBeHidden()
    await watchAnswers()
    await send(prompt("planets"))
    await expect(page.getByText(/^The reply was cut off\. Trying again/)).toBeVisible()
    await expect(answers).toHaveCount(1)
    await expect(answers).not.toHaveText(whole("planets"))
  })

  await step("the whole answer takes its place, never beside it", async () => {
    await expect(answers.last()).toHaveText(whole("planets"), { timeout: 20_000 })
    await expect.poll(async () => (await history(await sessionId())).running).toBeFalsy()
    await expect(answers).toHaveCount(1)
    expect(await mostAnswers()).toBe(1)
  })

  await step("a page opened during the retry shows the whole answer only", async () => {
    await send(prompt("oceans"))
    await expect(page.getByText(/^The reply was cut off\. Trying again/)).toBeVisible()
    await page.reload()
    await watchAnswers()
    await expect(answers.last()).toHaveText(whole("oceans"), { timeout: 20_000 })
    await expect(answers).toHaveCount(2)
    expect(await mostAnswers()).toBe(2)
  })

  await step("each answer is stored once and whole", async () => {
    const id = await sessionId()
    await expect.poll(async () => (await history(id)).running).toBeFalsy()
    const stored = (await history(id)).messages.filter((m) => m.role === "assistant").map((m) => m.content)
    expect(stored).toEqual([whole("planets"), whole("oceans")])
  })
}
