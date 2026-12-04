// A lead hands work to a subagent in its checkout and to a session on a new
// worktree, follows both up, and each report comes back as a message. The
// model requests double as the prompt-cache check: `cache_prefix.py` on the
// run's model-requests.jsonl shows how much of each request extends the last.
// Feature notes: ../../features/team.md

export default async function team({ page, expect, step, api, history, run, newSessionInDemo, send, sessionId }) {
  /** Wait until `fn()` is truthy, polling the server: for preconditions the screen shows later. */
  const until = async (what, fn, ms = 30_000) => {
    for (let t = 0; t < ms; t += 250) {
      const v = await fn()
      if (v) return v
      await new Promise((r) => setTimeout(r, 250))
    }
    throw new Error(`timed out waiting for ${what}`)
  }
  const idle = async (id) => until(`session ${id} to finish`, async () => !(await history(id)).running)
  const reports = async (id) => (await history(id)).messages.filter((m) => m.extra?.from_agent || m.extra?.reply_from).length
  let lead

  await step("a delegated explorer reports back to the lead", async () => {
    await newSessionInDemo()
    await send(`Team check ${run} drive:team {"profile": "explorer", "task": "Explore ${run}"}`)
    lead = await until("the new session's address", async () => sessionId())
    await until("the explorer's report", async () => (await reports(lead)) >= 1)
    await idle(lead)
    // The lead's answer quotes the report, which quotes the task.
    await expect(page.getByText(new RegExp(`^Stub reply \\(chat\\): .*Explore ${run}`)).last()).toBeVisible()
  })

  await step("a follow-up to the explorer reports back again", async () => {
    await send(`Again ${run} drive:team {"target": "explorer#1", "task": "Look again ${run}"}`)
    await until("the second report", async () => (await reports(lead)) >= 2)
    await idle(lead)
  })

  await step("a session on a new worktree replies to the lead", async () => {
    await send(`Worktree ${run} drive:workspace {"worktree": "team-${run}", "reply": true, "message": "Fix it on a branch ${run}"}`)
    await until("the worktree session's reply", async () => (await reports(lead)) >= 3)
    await idle(lead)
  })

  await step("the lead answers a plain message after its delegations", async () => {
    await send(`Thanks ${run}`)
    await expect(page.getByText(`Stub reply (chat): Thanks ${run}`)).toBeVisible()
    await idle(lead)
  })
}
