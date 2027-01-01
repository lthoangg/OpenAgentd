// Calls a `script` makes refresh the panels a direct call would: a nested
// patch shows in Git, with the panel already open and no reload, and the
// turn keeps one script row.
// Feature notes: ../../features/script.md
import { readFileSync } from "node:fs"

export default async function scriptEffects({ page, expect, step, phone, newSessionInDemo, send, openInReviewPanel, run, demo }) {
  const file = `nested-${run}.txt`
  const finished = page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")
  const scriptRows = page.getByRole("button", { name: /^(Expand|Collapse) script details/ })
  const folded = page.getByRole("button", { name: "1 script", exact: true })
  const fileRow = () => panel.getByRole("button", { name: new RegExp(`diff for ${file.replace(/\./g, "\\.")}`) })
  // A phone shows the Review panel over the chat: go back to send, then
  // return to the panel, which stays open behind the chat.
  const sendFromChat = async (text) => {
    if (phone) await page.getByRole("button", { name: "Back to Session", exact: true }).click()
    await send(text)
  }
  const backToPanel = async () => {
    if (phone) await page.getByRole("banner").getByRole("button", { name: "Canvas", exact: true }).click()
  }

  let panel
  await step("open Git in the canvas before the agent works", async () => {
    await newSessionInDemo()
    panel = await openInReviewPanel("Changes", (p) => p.getByRole("region", { name: "Changes" }))
    await expect(panel.getByRole("region", { name: "Changes" })).toBeVisible()
    await expect(fileRow()).toHaveCount(0)
  })

  await step("a script patches a file and Git lists it without a reload", async () => {
    await sendFromChat(`drive:script await tools.patch({ patch_text: "*** Begin Patch\\n*** Add File: ${file}\\n+from a script\\n*** End Patch" }); return "patched";`)
    await expect(finished).toHaveCount(1)
    await backToPanel()
    await expect(fileRow()).toBeVisible()
    expect(readFileSync(`${demo}/${file}`, "utf8")).toBe("from a script\n")
  })

  await step("the turn shows one script row and no patch row", async () => {
    if (phone) await page.getByRole("button", { name: "Back to Session", exact: true }).click()
    await scriptRows.or(folded).first().waitFor()
    if (await folded.isVisible()) await folded.click()
    await expect(scriptRows).toHaveCount(1)
    await expect(page.getByRole("button", { name: /^(Expand|Collapse) patch details/ })).toHaveCount(0)
  })
}
