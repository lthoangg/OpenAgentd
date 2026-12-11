// Run a skill from the composer with `/name args`, as in Claude Code.
// Feature notes: ../../features/skill-command.md
import { mkdirSync, writeFileSync } from "node:fs"

export default async function skillCommand({ page, expect, step, newSessionInDemo, run, demo, history, sessionId, modelRequests }) {
  const name = `polish-${run}`.toLowerCase().replace(/[^a-z0-9-]/g, "-")
  const body = `Skill body for ${run}: no argument shows the menu.`
  // The actions a skill lists under "Commands", offered after `/name `.
  const commands = "## Commands\n\n| Command | Category | Description |\n|---|---|---|\n| `audit [target]` | Evaluate | Technical checks |\n| `polish [target]` | Refine | Final quality pass |\n\n"
  const args = `polish the header ${run}`
  const typed = `/${name} ${args}`

  await step("a project skill with an argument hint and actions is in the slash menu", async () => {
    mkdirSync(`${demo}/.agents/skills/${name}`, { recursive: true })
    writeFileSync(`${demo}/.agents/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Polish a UI (${run})\nargument-hint: "[command] [target]"\n---\n${commands}${body}\n`)
    await newSessionInDemo()
    const input = page.getByRole("textbox", { name: "Message input" })
    await input.click()
    await input.pressSequentially(`/${name}`)
    const option = page.getByRole("listbox", { name: "Slash commands" }).getByRole("option", { name: new RegExp(`^/${name} \\[command\\] \\[target\\]`) })
    await expect(option).toBeVisible()
  })

  await step("the + menu lists Commands and skills", async () => {
    await page.getByRole("textbox", { name: "Message input" }).fill("")
    await page.getByRole("button", { name: "Add to message" }).click()
    await expect(page.getByRole("button", { name: /Commands and skills/ })).toBeVisible()
  })

  await step("picking it types / and opens the same list", async () => {
    const input = page.getByRole("textbox", { name: "Message input" })
    await page.getByRole("button", { name: /Commands and skills/ }).click()
    await expect(input).toHaveValue("/")
    await expect(page.getByRole("listbox", { name: "Slash commands" }).getByRole("option", { name: new RegExp(`^/${name} `) })).toBeVisible()
  })

  await step("picking the skill lists its actions; typing narrows them and Enter fills one in", async () => {
    const input = page.getByRole("textbox", { name: "Message input" })
    await input.fill(`/${name}`)
    await input.press("Enter")
    await expect(input).toHaveValue(`/${name} `)
    const actions = page.getByRole("listbox", { name: `${name} actions` })
    await expect(actions.getByRole("option")).toHaveCount(2)
    await expect(actions.getByRole("option", { name: /^polish \[target\]/ })).toBeVisible()
    await expect(actions.getByText("Refine")).toBeVisible()
    await input.pressSequentially("po")
    await expect(actions.getByRole("option")).toHaveCount(1)
    await input.press("Enter")
    await expect(input).toHaveValue(`/${name} polish `)
    await expect(actions).toHaveCount(0)
  })

  await step("type the rest and send: the bubble shows what was typed", async () => {
    const input = page.getByRole("textbox", { name: "Message input" })
    await input.pressSequentially(args.slice("polish ".length))
    await expect(input).toHaveValue(typed)
    await page.getByRole("button", { name: "Send message" }).click()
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
