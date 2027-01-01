// Turn a skill off in its own SKILL.md and see it in Settings → Skills.
// Feature notes: ../../features/skill-off.md
import { mkdirSync, writeFileSync } from "node:fs"

export default async function skillOff({ page, expect, step, open, api, sandbox, run, newSessionInDemo }) {
  const slug = run.toLowerCase().replace(/[^a-z0-9-]/g, "-")
  const off = `off-${slug}`
  const mine = `mine-${slug}`
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const row = (name) => dialog.getByRole("button", { name: new RegExp(`^${name}`) })

  await step("a skill with both flags under metadata says it is off in Settings → Skills", async () => {
    const write = (name, flags) => {
      mkdirSync(`${sandbox}/config/skills/${name}`, { recursive: true })
      writeFileSync(`${sandbox}/config/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Skill for ${run}\nmetadata:\n${flags}---\nBody.\n`)
    }
    write(off, `  disable-model-invocation: "true"\n  user-invocable: "false"\n`)
    write(mine, `  disable-model-invocation: "true"\n`)
    const listed = (await api("GET", "/skills")).skills.find((s) => s.name === off)
    expect([listed.model_invocable, listed.user_invocable]).toEqual([false, false])
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await dialog.getByRole("button", { name: /^Skills(?![\w])/ }).first().click()
    await expect(row(off)).toContainText("From config, off")
    await expect(row(mine)).toContainText("From config, only you run it")
  })

  await step("its editor says how to turn a skill off without deleting it", async () => {
    await row(off).click()
    await expect(dialog.getByText(/To turn it off without deleting it, add/)).toBeVisible()
  })

  await step("the / menu does not offer the disabled skill", async () => {
    await page.keyboard.press("Escape")
    await newSessionInDemo()
    const input = page.getByRole("textbox", { name: "Message input" })
    await input.click()
    await input.pressSequentially(`/${mine}`)
    const menu = page.getByRole("listbox", { name: "Slash commands" })
    await expect(menu.getByRole("option", { name: new RegExp(`^/${mine}`) })).toBeVisible()
    await input.fill("")
    await input.pressSequentially(`/${off}`)
    await expect(menu.getByRole("option", { name: new RegExp(`^/${off}`) })).toHaveCount(0)
  })
}
