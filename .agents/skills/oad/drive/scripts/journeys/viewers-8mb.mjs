// The size limit itself: a file of almost 8 MB opens in full at its last
// line, and a diff of almost 8 MB opens in full in a tab and Find reaches its
// last change.
// Feature notes: ../../features/viewers.md
import { execFileSync } from "node:child_process"
import { statSync, writeFileSync } from "node:fs"

const LINES = 70_000
const CHANGED = 34_000
const PAD = "x".repeat(72)

export default async function viewers8mb({ page, expect, step, newSessionInDemo, send, openInReviewPanel, run, demo, api }) {
  const name = `huge-${run}.ts`
  const git = (...args) => execFileSync("git", ["-C", demo, ...args], { maxBuffer: 64 << 20 }).toString()
  const line = (i, changed) => `export const h${i} = "${changed && i < CHANGED ? "y" : "x"}${PAD}" // ${run}`
  const text = (changed) => Array.from({ length: LINES }, (_, i) => line(i, changed)).join("\n") + "\n"
  const panel = page.getByRole("complementary", { name: "Review panel" })
  const last = LINES - 1

  await step("a file of almost 8 MB opens in full, at its last line", async () => {
    writeFileSync(`${demo}/${name}`, text(false))
    git("add", name)
    git("commit", "-qm", `add ${name}`)
    writeFileSync(`${demo}/${name}`, text(true))
    const size = statSync(`${demo}/${name}`).size
    expect(size).toBeGreaterThan(7.5 * 1024 * 1024)
    expect(size).toBeLessThan(8 * 1024 * 1024)
    await newSessionInDemo()
    await send(`Look at \`${name}:${last + 1}\``)
    await page.getByRole("button", { name: `${name}:${last + 1}`, exact: true }).click()
    await expect(panel.getByText(line(last, true))).toBeVisible()
    await expect(panel.getByText(/too large/i)).toHaveCount(0)
  })

  let tab
  await step("its diff of almost 8 MB opens in full in a tab", async () => {
    const diff = await api("GET", `/agent/workspace/git-diff/view?workspace=${encodeURIComponent(demo)}&paths=${encodeURIComponent(name)}`)
    expect(diff.truncated).toBe(false)
    expect(diff.diff.length).toBeGreaterThan(7.5 * 1024 * 1024)
    expect(diff.diff.length).toBeLessThan(8 * 1024 * 1024)
    const gitView = await openInReviewPanel("Git", (p) => p.getByRole("tablist", { name: "Git view" }))
    await gitView.getByRole("button", { name: `More actions for ${name}` }).click()
    const menu = page.getByRole("menu").getByRole("menuitem", { name: "Open diff in tab" })
    const sheet = page.getByRole("dialog").getByRole("button", { name: "Open diff in tab" })
    await menu.or(sheet).first().click()
    tab = panel
    await expect(tab.getByRole("button", { name: "Find in diff" })).toBeVisible()
    await expect(tab.getByText("This diff is too large to show in full.")).toHaveCount(0)
  })

  await step("Find in diff reaches its last change", async () => {
    await tab.getByRole("button", { name: "Find in diff" }).click()
    await tab.getByRole("searchbox", { name: "Find in diff" }).fill(`h${CHANGED - 1} = "y`)
    await expect(tab.getByRole("search", { name: "Find in diff" }).getByRole("status")).toHaveText("1 of 1")
    await expect(tab.getByText(line(CHANGED - 1, true))).toBeVisible()
  })
}
