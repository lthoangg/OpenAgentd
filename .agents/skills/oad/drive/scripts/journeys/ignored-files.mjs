// A file inside a gitignored folder too big to list (dev data, run output)
// still opens from a path the reply cites and from a link in a rendered
// markdown file, though the listing leaves the folder out.
// Feature notes: ../../features/viewers.md
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"

export default async function ignoredFiles({ page, expect, step, newSessionInDemo, send, run, demo, api }) {
  const folder = `.drive-out-${run}`
  const cited = `${folder}/mockups/page-${run}.ts`
  const panel = page.getByRole("complementary", { name: "Canvas" })

  await step("a gitignored folder past the listing's limit holds the cited file", async () => {
    appendFileSync(`${demo}/.git/info/exclude`, `${folder}/\n`)
    mkdirSync(`${demo}/${folder}/runs`, { recursive: true })
    mkdirSync(`${demo}/${folder}/mockups`, { recursive: true })
    for (let i = 0; i < 600; i++) writeFileSync(`${demo}/${folder}/runs/${i}.log`, `${i}\n`)
    writeFileSync(`${demo}/${cited}`, `// first\n// second\nexport const mockup = "${run}"\n`)
    const listing = await api("GET", `/agent/workspace/files/list?workspace=${encodeURIComponent(demo)}`)
    expect(listing.files.some((file) => file.path.startsWith(folder))).toBe(false)
  })

  await step("the cited path opens in the canvas at its line, with no 'File not found'", async () => {
    await newSessionInDemo()
    await send(`Look at \`${cited}:3\``)
    await page.getByRole("button", { name: `${cited}:3`, exact: true }).click()
    await expect(panel.getByText(`export const mockup = "${run}"`)).toBeVisible()
    await expect(panel.getByRole("button", { name: "Add comment for line 3" })).toBeVisible()
    await expect(page.getByText("File not found")).toHaveCount(0)
  })

  await step("a markdown link to it opens it too", async () => {
    const notes = `notes-${run}.md`
    writeFileSync(`${demo}/${notes}`, `# Notes ${run}\n\nSee [the mockup](${cited}).\n`)
    if (await page.getByRole("button", { name: "Back to Session", exact: true }).isVisible()) {
      await page.getByRole("button", { name: "Back to Session", exact: true }).click()
    }
    await send(`Read \`${notes}\``)
    await page.getByLabel("Transcript").getByRole("link", { name: notes, exact: true }).click()
    await expect(panel.getByRole("heading", { name: `Notes ${run}` })).toBeVisible()
    await panel.getByRole("link", { name: "the mockup" }).click()
    await expect(panel.getByText(`export const mockup = "${run}"`)).toBeVisible()
    await expect(page.getByText("File not found")).toHaveCount(0)
  })
}
