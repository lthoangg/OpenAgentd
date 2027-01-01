// Big files and diffs in the canvas: a 60,000-line file opens at a line
// a reply cites, takes a line comment, finds text far below the drawn lines,
// and its 20,000-change diff opens in full in a tab (side by side on desktop).
// Feature notes: ../../features/viewers.md
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"

const LINES = 60_000
const line = (i, run, changed) => `export const v${i} = ${changed && i % 3 === 0 && i < 30_000 ? i * 2 : i} // ${run}${i === 51_999 ? ` needle-${run}` : ""}`

export default async function viewers({ page, expect, step, phone, newSessionInDemo, send, openInReviewPanel, run, demo, api, modelRequests }) {
  const name = `big-${run}.ts`
  const git = (...args) => execFileSync("git", ["-C", demo, ...args]).toString()
  const lines = (changed) => Array.from({ length: LINES }, (_, i) => line(i, run, changed)).join("\n") + "\n"
  const panel = page.getByRole("complementary", { name: "Canvas" })

  await step("a big file at a cited line opens there, selected", async () => {
    writeFileSync(`${demo}/${name}`, lines(false))
    git("add", name)
    git("commit", "-qm", `add ${name}`)
    writeFileSync(`${demo}/${name}`, lines(true))
    await newSessionInDemo()
    await send(`Look at \`${name}:45000\``)
    await page.getByRole("button", { name: `${name}:45000`, exact: true }).click()
    await expect(panel.getByRole("button", { name: "Add comment for line 45000" })).toBeVisible()
    await expect(panel.getByText(`export const v44999 = 44999 // ${run}`)).toBeVisible()
  })

  await step("only the lines near view are drawn", async () => {
    const drawn = await panel.getByRole("button", { name: /^Select line \d+$/ }).count()
    expect(drawn).toBeGreaterThan(10)
    expect(drawn).toBeLessThan(400)
  })

  await step("Find in file reaches a line far below the drawn ones", async () => {
    if (phone) await panel.getByRole("button", { name: "File actions" }).click()
    await (phone ? page.locator("[data-bottom-sheet]") : panel).getByRole("button", { name: "Find in file" }).click()
    await panel.getByRole("searchbox", { name: "Find in file" }).fill(`needle-${run}`)
    await expect(panel.getByRole("search", { name: "Find in file" }).getByRole("status")).toHaveText("1 of 1")
    await expect(panel.getByText(`needle-${run}`)).toBeVisible()
    await panel.getByRole("searchbox", { name: "Find in file" }).press("Escape")
    await expect(panel.getByRole("search", { name: "Find in file" })).toHaveCount(0)
  })

  await step("a line comment goes to the agent with its line", async () => {
    await panel.getByRole("button", { name: "Select line 52000" }).click()
    await panel.getByRole("button", { name: "Add comment for line 52000" }).click()
    if (phone) await page.getByRole("button", { name: "Back to Session", exact: true }).click()
    await page.getByRole("textbox", { name: "Message input" }).pressSequentially(`check this ${run}`)
    await page.getByRole("button", { name: "Send message" }).click()
    await expect(page.getByText(`check this ${run}`).last()).toBeVisible()
    await expect.poll(() => JSON.stringify(modelRequests().at(-1)?.request ?? {}).includes(`${name}#L52000`)).toBe(true)
  })

  let tab
  await step("the whole diff opens in a tab", async () => {
    // A phone came back to the chat to send the comment: reopen the panel
    // and let it finish opening before choosing Git in it.
    if (phone) {
      await expect(page.getByRole("status").filter({ hasText: "Turn finished" })).toBeAttached()
      await page.getByRole("button", { name: "Canvas", exact: true }).click()
      await expect(panel).toBeVisible()
    }
    const git = await openInReviewPanel("Changes", (p) => p.getByRole("region", { name: "Changes" }))
    await git.getByRole("button", { name: `More actions for ${name}` }).click()
    const menu = page.getByRole("menu").getByRole("menuitem", { name: "Open diff in tab" })
    const sheet = page.getByRole("dialog").getByRole("button", { name: "Open diff in tab" })
    await menu.or(sheet).first().click()
    tab = page.getByRole("complementary", { name: "Canvas" })
    await expect(tab.getByRole("button", { name: "Find in diff" })).toBeVisible()
    await expect(tab.getByText("This diff is too large to show in full.")).toHaveCount(0)
    // The server sent all of it: one file's diff is not cut at 512 K.
    const diff = await api("GET", `/agent/workspace/git-diff/view?workspace=${encodeURIComponent(demo)}&paths=${encodeURIComponent(name)}`)
    expect(diff.truncated).toBe(false)
    expect(diff.diff.length).toBeGreaterThan(512 * 1024)
  })

  await step("Find in diff reaches the last change", async () => {
    await tab.getByRole("button", { name: "Find in diff" }).click()
    await tab.getByRole("searchbox", { name: "Find in diff" }).fill("v29997 = 59994")
    await expect(tab.getByRole("search", { name: "Find in diff" }).getByRole("status")).toHaveText("1 of 1")
    await expect(tab.getByText(`export const v29997 = 59994 // ${run}`)).toBeVisible()
    await tab.getByRole("searchbox", { name: "Find in diff" }).press("Escape")
  })

  if (!phone) {
    await step("side by side shows the old line beside the new", async () => {
      // Side by side needs a panel wider than two readable columns.
      await page.getByRole("button", { name: /^Maximize canvas/ }).click()
      await tab.getByRole("button", { name: "Side by side" }).click()
      await expect(tab.getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "true")
      await expect(tab.getByRole("button", { name: "Side by side" })).not.toHaveAttribute("aria-description", /unified/)
      await tab.getByRole("button", { name: "Find in diff" }).click()
      await tab.getByRole("searchbox", { name: "Find in diff" }).fill("v29997 = ")
      const before = tab.getByText(`export const v29997 = 29997 // ${run}`)
      const after = tab.getByText(`export const v29997 = 59994 // ${run}`)
      await expect(before).toBeVisible()
      await expect(after).toBeVisible()
      // One row: the old line on the left, the new one beside it.
      const [a, b] = [await before.boundingBox(), await after.boundingBox()]
      expect(Math.abs(a.y - b.y)).toBeLessThan(2)
      expect(b.x).toBeGreaterThan(a.x + a.width)
    })
  }
}
