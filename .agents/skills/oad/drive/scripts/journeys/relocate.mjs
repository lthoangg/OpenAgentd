// A workspace whose folder moved on disk: the sidebar marks it, and
// "Locate folder…" finds it again in the server's folder browser, says what
// moves, and moves it, chats and all.
// Feature notes: ../../features/relocate.md
import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, renameSync } from "node:fs"

export default async function relocate({ page, expect, step, open, phone, run, sandbox, seedSession, api }) {
  const before = `moveme-${run}`
  const after = `moved-${run}`
  const oldPath = `${sandbox}/code/${before}`
  const newPath = `${sandbox}/code/${after}`
  mkdirSync(oldPath, { recursive: true })
  execFileSync("git", ["-C", oldPath, "init", "-q"])
  const title = `Relocate notes ${run}`
  const sessionId = await seedSession(title, { workspace: oldPath })
  renameSync(oldPath, newPath)
  const list = page.getByRole("complementary").first()
  const dialog = page.getByRole("dialog", { name: new RegExp(`"${before}"`) })

  await step("the moved workspace sits under the missing folders row, and its menu offers Locate folder…", async () => {
    await open("/")
    // Missing workspaces fold into one "N missing folders" row after the others.
    const missing = list.getByRole("button", { name: /^\d+ missing folders?$/ })
    await missing.click()
    await expect(missing).toHaveAttribute("aria-expanded", "true")
    const actions = list.getByRole("button", { name: `Actions for ${before}`, exact: true })
    if (!phone) {
      const expand = list.getByRole("button", { name: `Expand workspace ${before}` })
      await expand.or(actions).first().waitFor()
      if (await expand.isVisible()) await expand.click()
    }
    await actions.click()
    if (phone) await page.getByRole("dialog", { name: before, exact: true }).getByRole("button", { name: "Locate folder…" }).click()
    else await page.getByRole("menuitem", { name: "Locate folder…" }).click()
    await expect(dialog.getByRole("heading", { name: `Locate "${before}"` })).toBeVisible()
  })

  await step("the folder browser opens beside the old folder; the new one is checked", async () => {
    // It starts in the old folder's parent, where a renamed folder usually is.
    await dialog.getByRole("button", { name: after, exact: true }).click()
    await expect(dialog.getByTitle(newPath)).toBeVisible()
    await dialog.getByRole("button", { name: "Use this folder" }).click()
    await expect(dialog.getByRole("heading", { name: `Move "${before}" to this folder?` })).toBeVisible()
    await expect(dialog.getByText("1 session", { exact: true })).toBeVisible()
  })

  await step("Back returns to the same folder", async () => {
    await dialog.getByRole("button", { name: "Back" }).click()
    await expect(dialog.getByTitle(newPath)).toBeVisible()
    await dialog.getByRole("button", { name: "Use this folder" }).click()
    await expect(dialog.getByRole("button", { name: "Move workspace" })).toBeVisible()
  })

  await step("Move workspace moves the chat to the new folder", async () => {
    await dialog.getByRole("button", { name: "Move workspace" }).click()
    await expect(dialog).toBeHidden()
    // A phone's group heading is its actions button; a desktop group is a folded row.
    const moved = phone ? `Actions for ${after}` : `Open workspace ${after}`
    await expect(list.getByRole("button", { name: moved, exact: true })).toBeVisible()
    const sessions = (await api("GET", "/agent/sessions")).data ?? []
    // The server keeps the resolved path (/tmp is /private/tmp on macOS).
    expect(sessions.find((s) => s.id === sessionId)?.workspace).toBe(realpathSync(newPath))
  })
}
