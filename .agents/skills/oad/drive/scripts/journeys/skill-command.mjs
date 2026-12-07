// Run a skill from the composer with `/name args`, as in Claude Code.
// Feature notes: ../../features/skill-command.md
import { mkdirSync, writeFileSync } from "node:fs"

export default async function skillCommand({ page, expect, step, newSessionInDemo, send, run, demo, history, sessionId, modelRequests }) {
  const name = `polish-${run}`.toLowerCase().replace(/[^a-z0-9-]/g, "-")
  const body = `Skill body for ${run}: no argument shows the menu.`
  const args = `polish the header ${run}`
  const typed = `/${name} ${args}`

  await step("a project skill with an argument hint is in the slash menu", async () => {
    mkdirSync(`${demo}/.agents/skills/${name}`, { recursive: true })
    writeFileSync(`${demo}/.agents/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Polish a UI (${run})\nargument-hint: "[command] [target]"\n---\n${body}\n`)
    await newSessionInDemo()
    const input = page.getByRole("textbox", { name: "Message input" })
    await input.click()
    await input.pressSequentially(`/${name}`)
    const option = page.getByRole("listbox", { name: "Slash commands" }).getByRole("option", { name: new RegExp(`^/${name} \\[command\\] \\[target\\]`) })
    await expect(option).toBeVisible()
    await input.fill("")
  })

  await step("type /name with arguments and send: the bubble shows what was typed", async () => {
    await send(typed)
    await expect(page.getByRole("main").getByText(typed, { exact: true })).toBeVisible()
    await expect(page.getByText(/^Stub reply \(chat\): /)).toBeVisible()
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible()
  })

  await step("the bubble names the skill it ran, and the skill text stays hidden", async () => {
    await page.reload()
    await expect(page.getByRole("main").getByText(typed, { exact: true })).toBeVisible()
    // The chip, found by its tooltip. (The stub echoes the last user message, the hidden
    // skill note, so the bare name also appears in the reply.)
    const chip = page.getByRole("main").getByTitle(`Ran the ${name} skill`, { exact: false })
    await expect(chip).toBeVisible()
    await expect(chip).toContainText(name)
    await expect(page.getByRole("main").getByText(body)).toHaveCount(0)
  })

  await step("the model's first step already has the skill and its arguments", async () => {
    const asked = modelRequests().filter((r) => r.stream && JSON.stringify(r.request.messages ?? []).includes(typed))
    expect(asked.length).toBe(1)
    const said = JSON.stringify(asked[0].request.messages)
    expect(said).toContain(body)
    expect(said).toContain(`ARGUMENTS: ${args}`)
    expect(said).toContain("Skill directory:")
    expect(said).not.toContain("load it with the `skill` tool")
    const lead = await history(sessionId())
    const prompt = lead.messages.find((m) => m.role === "user" && m.content === typed)
    expect(prompt?.extra?.skill).toEqual({ name, arguments: args })
  })
}
