// One turn with text and one with a tool call over each of the two other
// wire protocols: Anthropic Messages and OpenAI Responses. (The message and
// review journeys cover OpenAI Chat Completions.) A self-hosted model with a
// thinking level stays on Chat Completions; one whose registry entry opts in
// uses Responses, and so does one with Responses API turned on in Settings.
// Feature notes: ../../features/protocols.md
import { readFileSync } from "node:fs"

export default async function protocols({ page, expect, step, phone, api, newSessionInDemo, send, seedSession, open, run, demo, modelRequests }) {
  await step("pick the Anthropic model in the picker", async () => {
    await newSessionInDemo()
    await page.getByRole("button", { name: /^Model .*Change/ }).click()
    const picker = page.getByRole("dialog", { name: /^Model(, thinking and mode| and thinking)?$/ })
    // Each provider's models are a group named after it: another journey's provider may list a "stub" too.
    await picker.getByRole("group", { name: "Anthropic Claude" }).getByRole("option", { name: "stub", exact: true }).click()
    // On a phone the picker is a sheet that stays open after a choice.
    if (await picker.isVisible()) await page.keyboard.press("Escape")
    await expect(picker).toBeHidden()
    await expect(page.getByRole("button", { name: /^Model anthropic:stub\. Change/ })).toBeVisible()
  })

  await step("text over Messages", async () => {
    await send(`Over messages at ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (messages): Over messages at ${run}`)).toBeVisible()
  })

  await step("a tool call over Messages", async () => {
    await send(`drive:shell echo messages-${run} > proto-messages-${run}.txt`)
    await expect(page.getByLabel("Transcript").getByText("Stub (messages): the tool finished.")).toBeVisible()
    expect(readFileSync(`${demo}/proto-messages-${run}.txt`, "utf8").trim()).toBe(`messages-${run}`)
  })

  await step("a thinking level on a self-hosted model stays on Chat Completions", async () => {
    const id = await seedSession(`Seed thinking at ${run}`, { model: "local:stub", thinking_level: "medium" })
    await open(`/${id}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): Seed thinking at ${run}`)).toBeVisible()
    const sent = modelRequests().find((r) => r.protocol === "chat" && r.answer[1] === `Stub reply (chat): Seed thinking at ${run}`)
    expect(sent.request.chat_template_kwargs).toEqual({ enable_thinking: true, reasoning_effort: "medium" })
  })

  // `local:stub-responses` opts in to Responses in the registry overlay that
  // `drive.sh up` writes. It has no thinking levels to pick, so the first
  // turn is seeded with one.
  let seeded
  await step("continue a session whose model opts in to Responses", async () => {
    seeded = await seedSession(`Seed responses at ${run}`, { model: "local:stub-responses", thinking_level: "medium" })
    await open(`/${seeded}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (responses): Seed responses at ${run}`)).toBeVisible()
  })

  await step("text and a tool call over Responses", async () => {
    await send(`drive:shell echo responses-${run} > proto-responses-${run}.txt`)
    await expect(page.getByLabel("Transcript").getByText("Stub (responses): the tool finished.")).toBeVisible()
    expect(readFileSync(`${demo}/proto-responses-${run}.txt`, "utf8").trim()).toBe(`responses-${run}`)
  })

  await step("the model log shows both protocols carried tool calls", async () => {
    const calls = modelRequests().filter((r) => r.answer[0] === "shell" && r.answer[1].includes(`-${run} > proto-`))
    expect(calls.map((r) => r.protocol).sort()).toEqual(["messages", "responses"])
  })

  const settings = page.getByRole("dialog", { name: "Settings" })
  const toggle = settings.getByRole("switch", { name: "Use the Responses API for local:stub", exact: true })
  try {
    await step("turn on Responses API for local:stub in Settings", async () => {
      // A phone's Settings button is on the Sessions screen, not in a session.
      if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      await settings.getByRole("button", { name: /^Model providers/ }).first().click()
      await settings.getByRole("button", { name: /^Self-hosted/ }).click()
      await settings.locator('[data-provider="local"]').getByRole("button", { name: /^Models · \d+ available/ }).click()
      await expect(settings.getByText(/Chat completions works with every OpenAI-compatible server/)).toBeVisible()
      await expect(toggle).toHaveAttribute("aria-checked", "false")
      await toggle.click()
      await expect(toggle).toHaveAttribute("aria-checked", "true")
      // The switch moves at once; the save lands a moment later.
      const saved = async () => (await api("GET", "/settings/providers")).providers.find((p) => p.id === "local").model_settings.stub
      await expect.poll(saved).toEqual({ responses_api: true })
    })

    await step("a local:stub turn now goes over Responses", async () => {
      // A phone's Settings is a page closed with Done.
      if (phone) await settings.getByRole("button", { name: "Done" }).click()
      else await page.keyboard.press("Escape")
      await expect(settings).toBeHidden()
      const id = await seedSession(`Toggled responses at ${run}`, { model: "local:stub" })
      await open(`/${id}`)
      await expect(page.getByLabel("Transcript").getByText(`Stub reply (responses): Toggled responses at ${run}`)).toBeVisible()
      const sent = modelRequests().filter((r) => r.answer[1] === `Stub reply (responses): Toggled responses at ${run}`)
      expect(sent.map((r) => [r.protocol, r.request.model])).toEqual([["responses", "stub"]])
    })
  } finally {
    // Later journeys expect local:stub on Chat Completions.
    await api("PUT", "/settings/providers/local/model-settings", { model: "stub", responses_api: false })
  }
}
