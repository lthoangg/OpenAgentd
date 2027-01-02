// The agent uses a page out of sight: no Preview tab opens for it, and it keeps
// working after the user opened and closed the page and went to another session.
// Feature notes: ../../features/preview.md
import { writeFileSync } from "node:fs"

export default async function preview({ page, expect, step, newSessionInDemo, send, run, api, history, sessionId, demo, phone }) {
  const file = `preview-${run}.html`
  writeFileSync(`${demo}/${file}`, `<!doctype html><html><body><button onclick="this.textContent='Clicked ${run}'">Ping ${run}</button></body></html>\n`)
  const frame = page.frameLocator(`iframe[title="Preview page of ${file}"]`)
  let first

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("the agent opens a page and no tab comes up", async () => {
    await send(`drive:preview {"action": "open", "path": "${file}"}`)
    await expect(page.locator("p").filter({ hasText: /^Stub \(chat\): the tool finished\.$/ })).toBeVisible()
    first = sessionId()
    await expect(page.locator(`iframe[title="Preview page of ${file}"]`)).toHaveCount(0)
  })

  if (!phone) {
    await step("the user opens the page from the call's row, then closes it", async () => {
      await page.getByRole("button", { name: `Open ${file}`, exact: true }).click()
      await expect(frame.getByRole("button", { name: `Ping ${run}` })).toBeVisible()
      await page.getByRole("button", { name: `Close ${file}`, exact: true }).click()
      await expect(page.locator(`iframe[title="Preview page of ${file}"]`)).toHaveCount(0)
    })
  }

  await step("the user starts another session and the app reloads on it", async () => {
    if (phone) await newSessionInDemo()
    else await page.getByRole("button", { name: "New session", exact: true }).click()
    await send(`hello ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): hello ${run}`)).toBeVisible()
    expect(sessionId() ?? first).not.toBe(first)
    // A reload forgets everything this window saw the agent open.
    await page.reload({ waitUntil: "load" })
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): hello ${run}`)).toBeVisible()
  })

  await step("the first session's agent, not on screen, clicks the page and reads it", async () => {
    // The agent runs in the background here: the user is on the other session.
    const form = new FormData()
    form.set("session_id", first)
    form.set("message", `drive:script await tools.preview({ action: "click", selector: "button" }); return await tools.preview({ action: "snapshot" });`)
    form.set("workspace", demo)
    await api("POST", "/agent/chat", form)
    let lead
    for (let i = 0; i < 150; i++) {
      lead = await history(first)
      if (!lead.running && lead.messages.some((m) => m.role === "tool" && m.name === "script")) break
      await new Promise((r) => setTimeout(r, 200))
    }
    const call = lead.messages.filter((m) => m.role === "tool" && m.name === "script").pop()
    const result = await api("GET", `/agent/${first}/tool-results/${call.tool_call_id}`)
    if (phone) {
      // No window keeps a page loaded on a phone: the agent is told why, not to open it again.
      expect(result.content).toContain("did not connect")
      expect(result.content).not.toContain("action 'open' again to load it")
    } else {
      expect(result.content).toContain(`Clicked ${run}`)
      // The page was used out of sight: no Preview tab came back.
      await expect(page.locator(`iframe[title="Preview page of ${file}"]`)).toHaveCount(0)
    }
  })

  await step("the server lists the page as the agent's", async () => {
    const { previews } = await api("GET", "/preview")
    expect(previews.some((p) => p.agent_page?.path === file)).toBe(true)
  })
}
