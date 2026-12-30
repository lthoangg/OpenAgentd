// What the user does in one session stays there when they open another: a
// message whose answer is slow, one that fails, and unsent text with an
// @file mention, kept through a new chat.
// Feature notes: ../../features/session-switch.md
import { writeFileSync } from "node:fs"

export default async function sessionSwitch({ page, expect, step, seedSession, open, send, phone, run, history, sessionId, modelRequests, demo }) {
  const alpha = `Alpha switch ${run}`
  const bravo = `Bravo switch ${run}`
  writeFileSync(`${demo}/note-${run}.txt`, `inside ${run}`)
  const alphaId = await seedSession(alpha)
  const bravoId = await seedSession(bravo)
  const transcript = page.getByLabel("Transcript")
  const box = page.getByRole("textbox", { name: "Message input" })
  const list = page.getByRole("complementary").first()
  const show = async (title) => {
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
    await list.getByRole("button", { name: new RegExp(`^(Unread session )?${title}`) }).first().click()
    await expect(transcript.getByText(`Stub reply (chat): ${title}`)).toBeVisible()
  }
  /** Hold the next send until `release`; `fail` drops it instead. */
  const holdSend = async (fail = false) => {
    let release
    const released = new Promise((resolve) => { release = resolve })
    await page.route("**/api/agent/chat", async (route) => {
      await released
      if (fail) await route.abort()
      else await route.continue()
    }, { times: 1 })
    return release
  }

  await step("send in alpha and open bravo before the server answers", async () => {
    await open(`/${alphaId}`)
    await expect(transcript.getByText(`Stub reply (chat): ${alpha}`)).toBeVisible()
    const release = await holdSend()
    await send(`slow ${run}`)
    await show(bravo)
    const answered = page.waitForResponse("**/api/agent/chat")
    release()
    await answered
  })

  await step("bravo stays open, and the next message goes to it", async () => {
    await send(`for bravo ${run}`)
    await expect(transcript.getByText(`Stub reply (chat): for bravo ${run}`)).toBeVisible()
    await expect(transcript.getByText(`slow ${run}`)).toHaveCount(0)
    expect(sessionId()).toBe(bravoId)
    const typed = async (id) => (await history(id)).messages.filter((m) => m.role === "user").map((m) => m.content)
    await expect.poll(() => typed(alphaId)).toEqual([alpha, `slow ${run}`])
    expect(await typed(bravoId)).toEqual([bravo, `for bravo ${run}`])
  })

  await step("a message that fails after the switch waits in alpha's box", async () => {
    await show(alpha)
    const release = await holdSend(true)
    await send(`lost ${run}`)
    await show(bravo)
    release()
    await expect(page.getByText("Couldn't send the message")).toBeVisible()
    await expect(box).toHaveValue("")
    await show(alpha)
    await expect(box).toHaveValue(`lost ${run}`)
  })

  await step("unsent text with an @file stays through a new chat", async () => {
    await box.fill("")
    await box.pressSequentially(`read @note-${run}`)
    await expect(page.getByRole("option", { name: new RegExp(`note-${run}`) }).first()).toBeVisible()
    await box.press("Enter")
    await expect(box).toHaveValue(`read @note-${run}.txt `)
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
    await page.getByRole("button", { name: "New session", exact: true }).first().click()
    await expect(box).toHaveValue("")
    await show(alpha)
    await expect(box).toHaveValue(new RegExp(`read @note-${run}`))
  })

  await step("sent then, the agent gets the file", async () => {
    await page.getByRole("button", { name: "Send message" }).click()
    await expect(transcript.getByText(/Stub reply \(chat\): read @note/)).toBeVisible()
    expect(JSON.stringify(modelRequests().at(-1).request)).toContain(`inside ${run}`)
  })
}
