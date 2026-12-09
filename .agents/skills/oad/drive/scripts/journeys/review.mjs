// Have the agent change a file, then read the change in the canvas.
// Feature notes: ../../features/review.md
import { execFileSync } from "node:child_process"

export default async function review({ page, expect, step, newSessionInDemo, send, openInReviewPanel, run, demo, phone, hold }) {
  const line = `export const greeting = "hi from ${run}"`

  await step("ask for a change", async () => {
    await newSessionInDemo()
    await send(`drive:shell printf '${line}\\n' > greeting.ts`)
    // A phone can fold a finished turn's calls into "1 command" (a turn it
    // watched live keeps them open); a tap opens the fold.
    const shellRow = page.getByRole("button", { name: /^Expand shell details/ })
    const fold = page.getByRole("button", { name: "1 command", exact: true })
    await expect(shellRow.or(fold).first()).toBeVisible()
    if (phone && (await fold.isVisible())) await fold.click()
    await expect(shellRow).toBeVisible()
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible()
  })

  let panel
  await step("the Review panel lists the changed file", async () => {
    panel = await openInReviewPanel("Changes", (p) => p.getByRole("region", { name: "Changes" }))
    await expect(panel.getByRole("list", { name: "Changed files" }).getByRole("button", { name: /diff for greeting\.ts/ })).toBeVisible()
  })

  await step("the toolbar totals the lines the rows add and remove", async () => {
    const rows = panel.getByRole("list", { name: "Changed files" }).getByRole("listitem")
    let added = 0
    let removed = 0
    for (const row of await rows.all()) {
      // A row ends with its counts and status letter: "+ 3 - 1 M" (the digits roll apart).
      const text = await row.innerText()
      added += Number(text.match(/(?:^|\s)\+\s*(\d+)/)?.[1] ?? 0)
      removed += Number(text.match(/(?:^|\s)-\s*(\d+)/)?.[1] ?? 0)
    }
    expect(added + removed).toBeGreaterThan(0)
    const words = [added && `${added} ${added === 1 ? "line" : "lines"} added`, removed && `${removed} ${removed === 1 ? "line" : "lines"} removed`].filter(Boolean).join(", ")
    await expect(page.getByText(words, { exact: true })).toHaveCount(1)
  })

  await step("its diff shows the old and the new line", async () => {
    await panel.getByRole("button", { name: "Expand diff for greeting.ts" }).click()
    const file = panel.getByRole("list", { name: "Changed files" }).getByRole("listitem").filter({ hasText: "greeting.ts" })
    await expect(file).toContainText('export const greeting = "hello"')
    await expect(file).toContainText(line)
  })

  await step("git on disk agrees", async () => {
    const diff = execFileSync("git", ["-C", demo, "diff", "--", "greeting.ts"]).toString()
    expect(diff).toContain(`+${line}`)
    expect(diff).toContain('-export const greeting = "hello"')
  })

  const subject = execFileSync("git", ["-C", demo, "log", "-1", "--format=%s"]).toString().trim()
  const shortSha = execFileSync("git", ["-C", demo, "log", "-1", "--format=%h"]).toString().trim()
  let history
  await step("History, a tab of its own, lists the branch's commits", async () => {
    history = await openInReviewPanel("History", (p) => p.getByRole("region", { name: "History" }))
    await expect(history.getByRole("list", { name: "Commits" }).getByText(subject, { exact: true }).first()).toBeVisible()
    // Changes stays open beside it.
    await expect(history.getByRole("button", { name: "Changes", exact: true })).toBeVisible()
  })

  await step("a commit row has no hover button; its menu opens it in a tab", async () => {
    const row = history.getByRole("list", { name: "Commits" }).getByRole("listitem").filter({ hasText: subject }).first()
    const rowButton = row.getByRole("button", { name: new RegExp(subject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })
    if (phone) {
      // A hold reads the row's box once: wait until the row stops moving.
      await rowButton.click({ trial: true })
      await hold(rowButton)
      await page.getByRole("dialog").getByRole("button", { name: /Open in tab/ }).click()
    } else {
      await rowButton.hover()
      await expect(row.getByRole("button")).toHaveCount(1)
      await rowButton.click({ button: "right" })
      await page.getByRole("menuitem", { name: /Open in tab/ }).click()
    }
    await expect(page.getByRole("button", { name: `Commit ${shortSha}`, exact: true })).toBeVisible()
  })

  await step("the commit's tab shows its header and its files", async () => {
    // The tab button alone appears before the body draws: check the body.
    await expect(page.getByRole("button", { name: "Copy commit ID", exact: true })).toBeVisible()
    const files = execFileSync("git", ["-C", demo, "show", "--name-only", "--format=", shortSha]).toString().trim().split("\n")
    for (const file of files) {
      const name = new RegExp(`^${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `)
      await expect(page.getByRole("button", { name }).first()).toBeVisible()
    }
  })
}
