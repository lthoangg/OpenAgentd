// A `memory` tool call: the closed row says what was saved and how full the
// page is, Undo takes it back on disk, Open page shows it in Settings →
// Memory with its room, and the model made one call, no read.
// Feature notes: ../../features/memory.md
import { readFileSync, writeFileSync } from "node:fs"

export default async function memory({ page, expect, step, newSessionInDemo, send, run, api, phone, modelRequests, sandbox }) {
  const fact = `- Shell: fish on Linux (${run}).`
  const row = page.getByRole("button", { name: "Expand memory details" })
  const folded = page.getByRole("button", { name: "1 memory update", exact: true })
  const unfold = async () => {
    await row.or(folded).first().waitFor()
    if (await folded.isVisible()) await folded.click()
  }
  const userPage = async () => (await api("GET", "/agent/memory/file?path=user.md").catch(() => ({ content: "" }))).content ?? ""
  const finished = page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")
  const save = async () => {
    // Each save is its own turn: wait for this one's answer, not the last one's.
    const before = await finished.count()
    await send(`drive:memory {"page": "user.md", "text": "${fact}"}`)
    await expect(finished).toHaveCount(before + 1)
    await unfold()
  }

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("the agent saves a fact in one call and the row says how full the page is", async () => {
    await save()
    await expect(row.last()).toContainText("save")
    await expect(row.last()).toContainText("user.md")
    await expect(row.last()).toContainText("saved")
    // The meta column says how full the page is, where other rows give their time.
    await expect(row.last()).toContainText(/\d+ \/ 1,000/)
    await expect(page.getByRole("button", { name: "Undo the change to user.md" }).last()).toBeVisible()
    expect(await userPage()).toContain(fact)
    const asked = modelRequests().filter((r) => r.stream && typeof r.answer?.[1] === "string" && r.answer[1].includes(run))
    expect(asked.map((r) => r.answer[0])).toEqual(["memory"])
  })

  await step("Undo puts the page back and the row says Undone", async () => {
    await page.getByRole("button", { name: "Undo the change to user.md" }).last().click()
    await expect(page.getByLabel("Transcript").getByRole("status").filter({ hasText: "Undone" }).last()).toBeVisible()
    expect(await userPage()).not.toContain(fact)
  })

  // The sandbox's memory is every journey's: leave it as this one found it.
  const prefs = `${sandbox}/config/memory/preferences.md`
  const user = `${sandbox}/config/memory/user.md`
  const prefsBefore = readFileSync(prefs, "utf8")
  const userBefore = readFileSync(user, "utf8")
  try {
    await step("Open page shows the saved page in Settings with its room", async () => {
      await save()
      // Set up the next step's page too: Settings lists pages as it opens.
      writeFileSync(prefs, `# User Preferences\n\n- ${"Keep it short. ".repeat(110)}(${run})\n`)
      await page.getByRole("button", { name: "Open user.md in Settings" }).last().click()
      const editor = phone ? page.getByRole("textbox", { name: "Edit user.md" }) : page.getByPlaceholder("Markdown content…")
      await expect(editor).toHaveValue(new RegExp(fact.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      if (!phone) await expect(page.getByText(/^\d+ \/ 1,000$/).first()).toBeVisible()
    })

    await step("a preferences page longer than a session shows is flagged in Settings", async () => {
      if (phone) await page.getByRole("button", { name: "Back to Memory" }).click()
      const row = page.getByRole("button", { name: /^preferences\.md/ })
      await expect(row).toContainText(/1,\d{3} \/ 1,500/)
      await row.click()
      await expect(page.getByText(/Each session shows only the first 1,500 characters of this page/)).toBeVisible()
    })
  } finally {
    writeFileSync(prefs, prefsBefore)
    writeFileSync(user, userBefore)
  }
}
