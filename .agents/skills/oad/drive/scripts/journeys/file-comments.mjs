// Comments on the finished text of a Markdown file: select words, write, and
// send them all to the agent with the file; they outlive a reload and a
// change to the file. Feature notes: ../../features/file-comments.md
import { writeFileSync } from "node:fs"

export default async function fileComments({ page, expect, step, newSessionInDemo, send, run, demo, phone, modelRequests }) {
  const file = `brief-${run}.md`
  const text = (weeks) => `# Launch brief ${run}\n\nEvery invoice comes from the **new** service.\n\n1. Copy old invoices in batches of 500.\n2. Write to both services for ${weeks}.\n`
  const canvas = page.getByRole("complementary", { name: "Canvas" })
  const comments = canvas.getByRole("region", { name: "Comments" })
  const open = async () => {
    await page.getByLabel("Transcript").getByRole("link", { name: file, exact: true }).last().click()
    await expect(canvas.getByRole("heading", { name: `Launch brief ${run}` })).toBeVisible()
  }
  const comment = async (words, body) => {
    await canvas.getByText(words, { exact: true }).selectText()
    await canvas.getByRole("button", { name: "Comment on selection" }).click()
    await canvas.getByRole("textbox", { name: "Comment", exact: true }).fill(body)
    await canvas.getByRole("button", { name: "Add comment" }).click()
  }

  await step("the agent's .md link opens the finished text", async () => {
    writeFileSync(`${demo}/${file}`, text("one week"))
    await newSessionInDemo()
    await send(`See [${file}](${file})`)
    await open()
  })

  await step("Comment with nothing selected says what to do", async () => {
    await canvas.locator("button:visible", { hasText: /^Comment$/ }).click()
    await expect(comments.getByText("Select text to comment")).toBeVisible()
    await comments.getByRole("button", { name: "Done" }).click()
    await expect(comments).toHaveCount(0)
  })

  await step("two comments on words are listed under the text", async () => {
    await comment("Write to both services for one week.", `Make it two weeks ${run}`)
    await comment("Copy old invoices in batches of 500.", `Say who runs it ${run}`)
    await expect(comments.getByRole("listitem")).toHaveCount(2)
    await expect(comments.getByRole("button", { name: "Send to agent (2)" })).toBeVisible()
  })

  await step("they are still there after the file changes and the app reloads", async () => {
    writeFileSync(`${demo}/${file}`, text("ten days"))
    await expect(canvas.getByText("Write to both services for ten days.")).toBeVisible({ timeout: 15_000 })
    await expect(comments.getByRole("listitem")).toHaveCount(2)
    await page.reload({ waitUntil: "load" })
    const back = await canvas.waitFor({ timeout: 3000 }).then(() => true, () => false)
    if (!back) await page.getByRole("button", { name: "Canvas", exact: true }).click()
    await expect(comments.getByRole("listitem")).toHaveCount(2)
  })

  await step("Send to agent puts them in the message box; taken out, they return to the file", async () => {
    await comments.getByRole("button", { name: "Send to agent (2)" }).click()
    if (phone) await expect(canvas).toBeHidden()
    await expect(page.getByText("2 comments", { exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Remove comments" }).click()
    if (phone) await page.getByRole("button", { name: "Canvas", exact: true }).click()
    await expect(comments.getByRole("listitem")).toHaveCount(2)
  })

  await step("sent, they reach the agent with the file's path and the quoted words", async () => {
    await comments.getByRole("button", { name: "Send to agent (2)" }).click()
    await page.getByRole("button", { name: "Send message" }).click()
    await expect(page.getByLabel("Transcript").getByRole("region", { name: "2 comments" })).toBeVisible()
    await expect.poll(() => {
      const request = JSON.stringify(modelRequests().at(-1)?.request ?? {})
      return [`@${file}`, "Write to both services for one week.", `Make it two weeks ${run}`, `Say who runs it ${run}`].filter((part) => !request.includes(part))
    }).toEqual([])
  })
}
