// An account that runs out of usage in the middle of a run: Retry continues
// from the step that failed, on the model picked since, and undoes nothing.
// Feature notes: ../../features/retry-continues.md
import { existsSync } from "node:fs"

export default async function retryContinues({ page, expect, step, run, demo, newSessionInDemo, send, sessionId, history, modelRequests }) {
  const file = `kept-${run}.txt`
  const stopped = page.getByRole("group", { name: "The run stopped" })
  const transcript = page.getByRole("main")
  const refusals = () => modelRequests().filter((r) => r.answer[0] === "spent" && JSON.stringify(r.request).includes(file)).length
  const prompts = async () => (await history(sessionId())).messages.filter((m) => m.role === "user" && m.content?.includes(file)).length

  await step("the run writes a file, then the account runs out of usage", async () => {
    await newSessionInDemo()
    await send(`drive:shell echo kept > ${file}\ndrive:spent chat`)
    await expect(stopped).toBeVisible()
    await expect(stopped.getByText(/Your work so far is kept\./)).toBeVisible()
    expect(existsSync(`${demo}/${file}`)).toBe(true)
  })

  await step("Retry with no usage left stops on the same notice, and undoes nothing", async () => {
    const before = refusals()
    await stopped.getByRole("button", { name: "Retry" }).click()
    await expect.poll(refusals).toBeGreaterThan(before)
    await expect(stopped).toBeVisible()
    expect(existsSync(`${demo}/${file}`)).toBe(true)
    expect(await prompts()).toBe(1)
  })

  await step("Switch model opens the picker", async () => {
    await stopped.getByRole("button", { name: "Switch model" }).click()
    const picker = page.getByRole("dialog", { name: /^Model(, thinking and mode| and thinking)?$/ })
    await picker.getByRole("group", { name: "Anthropic Claude" }).getByRole("option", { name: "stub", exact: true }).click()
    // On a phone the picker is a sheet that stays open after a choice.
    if (await picker.isVisible()) await page.keyboard.press("Escape")
    await expect(picker).toBeHidden()
  })

  await step("Retry finishes the run on the new model", async () => {
    await stopped.getByRole("button", { name: "Retry" }).click()
    await expect(transcript.getByText("Stub (messages): the tool finished.")).toBeVisible()
    await expect(stopped).toBeHidden()
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
  })

  await step("the file, the one prompt and the one command are still there after a reload", async () => {
    await page.reload({ waitUntil: "load" })
    await expect(transcript.getByText("Stub (messages): the tool finished.")).toBeVisible()
    await expect(stopped).toBeHidden()
    expect(existsSync(`${demo}/${file}`)).toBe(true)
    expect(await prompts()).toBe(1)
    const calls = (await history(sessionId())).messages.flatMap((m) => m.tool_calls ?? [])
    expect(calls).toHaveLength(1)
  })
}
