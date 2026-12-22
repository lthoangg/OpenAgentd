// Reload the app while a command runs: the call shows once, still running,
// and ends in place.
// Feature notes: ../../features/tool-reload.md
import { rmSync, writeFileSync } from "node:fs"

export default async function toolReload({ page, expect, step, newSessionInDemo, send, run, history, sessionId, demo }) {
  const gate = `${demo}/go-${run}`
  const command = `while [ ! -f go-${run} ]; do sleep 0.2; done; echo finished-${run}`
  const transcript = page.getByLabel("Transcript")
  const running = transcript.locator("[data-tool-running]")
  // Simple detail (a fresh sandbox's first width) folds a running turn's work.
  const unfold = async () => {
    const fold = transcript.getByRole("button", { name: /^Working · / })
    await expect(running.or(fold).first()).toBeVisible()
    if ((await fold.count()) && (await fold.getAttribute("aria-expanded")) !== "true") await fold.click()
  }
  const messages = async () => (await history(sessionId())).messages

  await step("a command starts, and the reply that made the call is saved already", async () => {
    await newSessionInDemo()
    await send(`drive:shell ${JSON.stringify({ command, description: `Wait ${run}` })}`)
    await unfold()
    await expect(running).toHaveCount(1)
    expect((await messages()).map((m) => m.role)).toEqual(["user", "assistant"])
  })

  await step("after a reload the call shows once and is still running", async () => {
    await page.reload()
    await unfold()
    await expect(running).toHaveCount(1)
    await expect(page.getByRole("button", { name: "Stop generation" })).toBeVisible()
    // Both the saved history and the live feed have come by now.
    await page.waitForTimeout(1500)
    await expect(running).toHaveCount(1)
    // The running row is the feedback: no "about to respond" dots under it.
    await expect(page.getByRole("status", { name: "Agent is preparing a response" })).toHaveCount(0)
  })

  await step("the command ends: one call, one result, one answer", async () => {
    writeFileSync(gate, "")
    await expect(transcript.getByText("Stub (chat): the tool finished.")).toHaveCount(1)
    await expect(running).toHaveCount(0)
    rmSync(gate)
    expect((await messages()).map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"])
  })
}
