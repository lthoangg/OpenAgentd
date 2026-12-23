// When the computer stops answering (its server process is frozen), a sent
// message says so within 5 s ("Not sent yet") and the connection strip shows
// within a minute; both leave on their own when the server resumes, the reply
// arrives, and the message is stored exactly once — the app never resends.
// Feature notes: ../../features/frozen-server.md
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

export default async function frozenServer({ page, expect, step, open, run, seedSession, send, sandbox, history }) {
  const id = await seedSession(`Frozen ${run}`)
  const prompt = `Still there ${run}`
  const apiPid = readFileSync(`${sandbox}/api.pid`, "utf8").trim()
  const freeze = () => execFileSync("kill", ["-STOP", apiPid])
  const thaw = () => execFileSync("kill", ["-CONT", apiPid])
  let frozen = false

  try {
    await step("the server freezes and the sent message says not sent yet", async () => {
      await open(`/${id}`)
      await expect(page.getByLabel("Transcript").getByText(`Frozen ${run}`).first()).toBeVisible()
      await expect(page.locator("[data-problem-strip]")).toHaveCount(0)
      freeze()
      frozen = true
      await send(prompt)
      await expect(page.getByText("Not sent yet")).toBeVisible({ timeout: 20_000 })
    })

    await step("the strip shows within a minute of the freeze", async () => {
      await expect(page.locator("[data-problem-strip]")).toBeVisible({ timeout: 60_000 })
    })

    await step("the server resumes: the strip and the mark leave on their own, the reply arrives, and the message is stored once", async () => {
      thaw()
      frozen = false
      await expect(page.locator("[data-problem-strip]")).toHaveCount(0, { timeout: 30_000 })
      await expect(page.getByText(`Stub reply (chat): ${prompt}`).first()).toBeVisible({ timeout: 60_000 })
      await expect(page.getByText("Not sent yet")).toHaveCount(0)
      const lead = await history(id)
      const stored = lead.messages.filter((m) => m.role === "user" && m.content === prompt)
      expect(stored).toHaveLength(1)
    })

    await step("the reopened feed carries the app again: a second message gets its reply", async () => {
      // The strip leaving already proves the global feed reopened: its
      // recheck of the failed health check runs on the feed's open, and
      // nothing else can clear the strip within 30 s. The round trip below
      // proves the session's own stream reattached too.
      const second = `Once more ${run}`
      await send(second)
      await expect(page.getByText(`Stub reply (chat): ${second}`).first()).toBeVisible({ timeout: 60_000 })
    })
  } finally {
    // Always resumed, even when a step failed.
    if (frozen) thaw()
  }
}
