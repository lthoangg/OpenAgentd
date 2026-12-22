// A command file runs as a skill with its arguments, and a skill with a
// `form:` asks its arguments in a form from the `/` menu and ⌘K.
// Feature notes: ../../features/skill-forms.md
import { mkdirSync, writeFileSync } from "node:fs"

export default async function skillForms({ page, expect, step, phone, newSessionInDemo, run, demo, modelRequests }) {
  const slug = run.toLowerCase().replace(/[^a-z0-9-]/g, "-")
  const cmd = `review-${slug}`
  const skill = `notes-${slug}`
  const title = `Release notes ${run}`
  const input = () => page.getByRole("textbox", { name: "Message input" })
  const askedWith = (text) => modelRequests().filter((r) => r.stream && JSON.stringify(r.request.messages ?? []).includes(text))

  await step("a command file and a skill with a form are in the slash menu", async () => {
    mkdirSync(`${demo}/.agents/commands`, { recursive: true })
    writeFileSync(`${demo}/.agents/commands/${cmd}.md`, `---\ndescription: Review a file (${run})\n---\nCommand body for ${run}: review $ARGUMENTS carefully.\n`)
    mkdirSync(`${demo}/.agents/skills/${skill}`, { recursive: true })
    writeFileSync(`${demo}/.agents/skills/${skill}/SKILL.md`, [
      "---",
      `name: ${skill}`,
      `description: Draft release notes (${run})`,
      "disable-model-invocation: true",
      "form:",
      `  title: ${title}`,
      "  submit: Draft",
      "  fields:",
      "    - id: since",
      "      label: Since tag",
      "      required: true",
      "      placeholder: v1.2.0",
      "    - id: tone",
      "      label: Tone",
      "      type: choice",
      "      options: [Plain, Upbeat]",
      "      default: Plain",
      "    - id: breaking",
      "      label: Breaking only",
      "      type: toggle",
      "---",
      `Skill body for ${run}: write the notes.`,
      "",
    ].join("\n"))
    await newSessionInDemo()
    await input().click()
    await input().pressSequentially(`/review-`)
    const menu = page.getByRole("listbox", { name: "Slash commands" })
    await expect(menu.getByRole("option", { name: new RegExp(`^/${cmd}`) })).toBeVisible()
    await input().fill("")
    await input().pressSequentially(`/notes-`)
    await expect(menu.getByRole("option", { name: new RegExp(`^/${skill}`) })).toBeVisible()
  })

  await step("the command file runs with its arguments filled in", async () => {
    const typed = `/${cmd} src/${slug}.ts`
    await input().fill(typed)
    await page.getByRole("button", { name: "Send message" }).click()
    await expect(page.getByRole("main").getByText(typed, { exact: true })).toBeVisible()
    await expect(page.getByText(/^Stub reply \(chat\): /)).toBeVisible()
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible()
    const asked = askedWith(typed)
    expect(asked.length).toBe(1)
    expect(JSON.stringify(asked[0].request.messages)).toContain(`Command body for ${run}: review src/${slug}.ts carefully.`)
  })

  await step("picking the skill from the slash menu opens its form", async () => {
    await input().click()
    await input().pressSequentially(`/${skill}`)
    await page.getByRole("listbox", { name: "Slash commands" }).getByRole("option", { name: new RegExp(`^/${skill}`) }).click()
    const form = page.getByRole("dialog", { name: title })
    await expect(form).toBeVisible()
    await expect(form.getByRole("button", { name: "Draft" })).toBeDisabled()
    await expect(form.getByRole("radio", { name: "Plain" })).toHaveAttribute("aria-checked", "true")
  })

  await step("Send posts the answers and the model gets the skill with them", async () => {
    const form = page.getByRole("dialog", { name: title })
    await form.getByLabel(/Since tag/).fill(`v-${slug}`)
    await form.getByRole("radio", { name: "Upbeat" }).click()
    await form.getByRole("switch", { name: "Breaking only" }).click()
    await form.getByRole("button", { name: "Draft" }).click()
    await expect(form).toHaveCount(0)
    await expect(page.getByText(/^Stub reply \(chat\): /)).toHaveCount(2)
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible()
    const asked = askedWith(`- Since tag: v-${slug}`)
    expect(asked.length).toBe(1)
    const said = JSON.stringify(asked[0].request.messages)
    expect(said).toContain(`Skill body for ${run}: write the notes.`)
    // The form's message, a line per answer (the browser sends its line breaks as CRLF).
    const prompt = asked[0].request.messages.at(-1).content.replace(/\r\n/g, "\n")
    expect(prompt).toContain(`/${skill}\n- Since tag: v-${slug}\n- Tone: Upbeat\n- Breaking only: Yes\n\n`)
    expect(prompt).toContain(`ARGUMENTS: - Since tag: v-${slug}\n- Tone: Upbeat\n- Breaking only: Yes`)
  })

  await step("a bare /name sent opens the form; Cancel puts /name back and sends nothing", async () => {
    await input().fill(`/${skill}`)
    await input().press("Enter")
    const form = page.getByRole("dialog", { name: title })
    await expect(form).toBeVisible()
    await form.getByRole("button", { name: "Cancel" }).click()
    await expect(form).toHaveCount(0)
    await expect(input()).toHaveValue(`/${skill}`)
    await expect(page.getByText(/^Stub reply \(chat\): /)).toHaveCount(2)
  })

  if (!phone) {
    await step("on a desktop, ⌘K lists the form under Skills and opens it", async () => {
      await input().fill("")
      const palette = page.getByRole("dialog", { name: "Command palette" })
      await page.keyboard.press("ControlOrMeta+k")
      await palette.getByRole("combobox", { name: /^Search commands/ }).fill(title)
      await palette.getByRole("option", { name: new RegExp(`^${title}`) }).click()
      const form = page.getByRole("dialog", { name: title })
      await expect(form).toBeVisible()
      await form.getByRole("button", { name: "Cancel" }).click()
      await expect(form).toHaveCount(0)
    })
  }
}
