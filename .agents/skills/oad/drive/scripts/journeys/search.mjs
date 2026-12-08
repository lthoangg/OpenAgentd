// Searching files: the agent searches with `shell` (`rg`), and a `grep` call
// (the tool is gone; other harnesses still name it) reads as a plain row
// whose result points at `shell`, also after a reload.
// Feature notes: ../../features/search.md
import { writeFileSync } from "node:fs"

export default async function search({ page, expect, step, newSessionInDemo, send, run, demo, api, history, sessionId }) {
  const needle = `needle-${run}`
  writeFileSync(`${demo}/search-${run}.txt`, ["alpha", `the ${needle} line`, "gamma"].join("\n") + "\n")

  const row = (tool, state) => page.getByRole("button", { name: `${state} ${tool} details` })
  // Simple detail folds a turn's work behind one line ("1 command", or another line for an unknown tool); Full shows the row at once.
  const openRow = async (tool, fold) => {
    const folded = typeof fold === "string" ? page.getByRole("button", { name: fold, exact: true }) : page.getByRole("button", { name: fold })
    await row(tool, "Expand").or(folded).last().waitFor()
    if (await folded.last().isVisible()) await folded.last().click()
    await row(tool, "Expand").last().click()
  }
  const removed = "Tool 'grep' not found. Did you mean 'shell'?"
  const finished = page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("a search through shell shows the matching line", async () => {
    await send(`drive:shell rg -n ${needle} search-${run}.txt`)
    await expect(finished).toBeVisible()
    await openRow("shell", "1 command")
    // The prompt holds the needle but not the line number rg puts before it.
    await expect(page.getByText(`2:the ${needle} line`)).toBeVisible()
  })

  await step("a grep call reads as a plain row that points at shell", async () => {
    await send(`drive:retired grep {"pattern": "${needle}"}`)
    await expect(finished).toHaveCount(2)
    await openRow("grep", /^1 /)
    await expect(page.getByText(removed, { exact: false }).last()).toBeVisible()
  })

  await step("the server stored the same result", async () => {
    const lead = await history(sessionId())
    const call = lead.messages.find((m) => m.role === "tool" && m.name === "grep")
    const result = call.result_omitted ? (await api("GET", `/agent/${sessionId()}/tool-results/${call.tool_call_id}`)).content : call.content
    expect(result.startsWith(`Error: ${removed}`)).toBe(true)
  })

  await step("after a reload the grep row reads the same", async () => {
    await page.reload({ waitUntil: "load" })
    await openRow("grep", /^1 /)
    await expect(page.getByText(removed, { exact: false }).last()).toBeVisible()
  })
}
