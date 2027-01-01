// Settings → Agents shows each agent profile as its file: the list says
// where each comes from, its model and what in it this app ignores, and the
// files that do not load with why; the open file is its highlighted text,
// saved back to disk; New agent starts a file from the template, and Delete
// agent… removes it. A phone edits a file full screen, Save in its bar.
// Feature notes: ../../features/agent-profiles.md
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"

export default async function agentProfiles({ page, expect, step, open, phone, run, sandbox, setDefaultModel }) {
  const agents = `${sandbox}/config/agents`
  const reviewer = `reviewer-${run}`
  const draft = `draft-${run}`
  const helper = `helper-${run}`
  const files = [reviewer, draft, helper].map((n) => `${agents}/${n}.md`)
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const row = (text) => dialog.getByRole("button", { name: new RegExp(`^${text}`) }).first()
  const editor = (file) => page.getByRole("textbox", { name: `Edit ${file}` })
  // A phone's full-screen editor is the last thing on the page; the save
  // bar it covers has a Save too.
  const save = () => (phone ? page.getByRole("button", { name: "Save", exact: true }).last() : dialog.getByRole("button", { name: "Save", exact: true }))

  await setDefaultModel("local:stub")
  writeFileSync(files[0], `---\nname: ${reviewer}\ndescription: Reviews a diff without changing it.\nmodel: local:stub\ntools: [read, shell]\nuser-invocable: false\n---\nYou review changes.\n`)
  writeFileSync(files[1], `---\nname: ${draft}\ndescription: Not finished.\n---\nNo model yet.\n`)
  try {
    await step("Settings → Agents lists each profile with its model, and the file that does not load", async () => {
      await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      await row("Agents").click()
      await expect(dialog.getByRole("heading", { name: "Agents", level: 1 })).toBeVisible()
      await expect(row("openagentd")).toContainText("Default")
      await expect(row(reviewer)).toContainText("1 note")
      await expect(dialog.getByText("Not loaded")).toBeVisible()
      await expect(row(`${draft}.md`)).toContainText("no model")
    })

    await step("the reviewer's file opens as its text, with what the app ignores and that it starts no other agent", async () => {
      await row(reviewer).click()
      await expect(editor(`${reviewer}.md`)).toHaveValue(/tools: \[read, shell\]/)
      await expect(page.getByRole("listitem").filter({ hasText: "tools is ignored: every agent has every tool" })).toBeVisible()
      await expect(page.getByText(/this agent starts no other agent/)).toBeVisible()
    })

    await step("an edit saves to the file on disk", async () => {
      const box = editor(`${reviewer}.md`)
      await box.click()
      await box.press("ControlOrMeta+End")
      await box.pressSequentially(`Cite path:line (${run}).\n`)
      await save().click()
      await expect.poll(() => readFileSync(files[0], "utf8")).toContain(`Cite path:line (${run}).`)
      if (phone) await page.getByRole("button", { name: "Back to Agents", exact: true }).click()
    })

    await step("New agent starts a file from the template with the default model", async () => {
      await dialog.getByRole("button", { name: "New agent", exact: true }).click()
      await page.getByRole("textbox", { name: "Agent name" }).fill(helper)
      await page.getByRole("button", { name: "Create", exact: true }).click()
      await expect(editor(`${helper}.md`)).toHaveValue(/model: local:stub/)
      expect(existsSync(files[2])).toBe(true)
    })

    await step("Delete agent… removes its file", async () => {
      await page.getByRole("button", { name: `More actions for ${helper}.md` }).last().click()
      await page.getByRole("menuitem", { name: "Delete agent…" }).click()
      await page.getByRole("button", { name: "Delete agent", exact: true }).click()
      await expect.poll(() => existsSync(files[2])).toBe(false)
    })
  } finally {
    for (const f of files) rmSync(f, { force: true })
  }
}
