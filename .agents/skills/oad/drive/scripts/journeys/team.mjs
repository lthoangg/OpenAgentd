// A lead hands work with `team` to an explorer in its checkout and to an
// agent on a new worktree, follows both up, and each report comes back as a message. The
// model requests double as the prompt-cache check: `cache_prefix.py` on the
// run's model-requests.jsonl shows how much of each request extends the last.
// Feature notes: ../../features/team.md

export default async function team({ page, expect, step, api, history, run, newSessionInDemo, send, sessionId, phone, seedSession, open }) {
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
    await send(`Team check ${run} drive:team {"profile": "explorer", "message": "Explore ${run}"}`)
    lead = await until("the new session's address", async () => sessionId())
    await until("the explorer's report", async () => (await reports(lead)) >= 1)
    await idle(lead)
    // The call's row and the report both name the explorer, and it reads as
    // done. A phone folds a short turn's rows (see Gotchas), so desktop only.
    if (!phone) {
      await expect(page.getByRole("button", { name: "Open explorer#1 session, Done" })).toBeVisible()
      await expect(page.getByRole("button", { name: "Open the replying session in demo" }).filter({ hasText: "explorer#1" })).toBeVisible()
    }
    // Cross-check: the explorer's own session got the task and answered it.
    const { team } = await api("GET", `/agent/sessions/${lead}/team`)
    const explorer = team.find((m) => m.handle === "explorer#1")
    expect(explorer?.status).toBe("answered")
    expect(JSON.stringify((await history(explorer.session_id)).messages)).toContain(`Explore ${run}`)
  })

  await step("a follow-up to the explorer reports back again", async () => {
    await send(`Again ${run} drive:team {"target": "explorer#1", "message": "Look again ${run}"}`)
    await until("the second report", async () => (await reports(lead)) >= 2)
    await idle(lead)
  })

  await step("a session on a new worktree replies to the lead", async () => {
    await send(`Worktree ${run} drive:team {"worktree": "team-${run}", "message": "Fix it on a branch ${run}"}`)
    await until("the worktree session's reply", async () => (await reports(lead)) >= 3)
    await idle(lead)
  })

  await step("the lead answers a plain message after its delegations", async () => {
    await send(`Thanks ${run}`)
    await expect(page.getByText(`Stub reply (chat): Thanks ${run}`)).toBeVisible()
    await idle(lead)
  })

  await step("the explorer is nested under the lead in the sidebar and opens", async () => {
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
    const list = page.getByRole("complementary").first()
    // Earlier runs leave leads with the same toggle label, so open this
    // lead's children from its own row: ArrowRight expands a row.
    const leadRow = list.getByRole("button", { name: new RegExp(`^Team check ${run}`) })
    await leadRow.focus()
    await leadRow.press("ArrowRight")
    const explorerRow = list.getByRole("button", { name: /explorer#1/ })
    await expect(explorerRow).toHaveCount(1)
    await explorerRow.click()
    await until("the explorer's session to open", async () => sessionId() && sessionId() !== lead)
    // Cross-check: the open session is the lead's explorer#1.
    const { team } = await api("GET", `/agent/sessions/${lead}/team`)
    expect(team.find((m) => m.handle === "explorer#1")?.session_id).toBe(sessionId())
    await expect(page.getByRole("status").filter({ hasText: "Started by" })).toBeVisible()
    await expect(page.getByRole("textbox").last()).toBeVisible()
  })

  await step("the Started by strip opens the lead again", async () => {
    await page.getByRole("button", { name: /^Open the session that started this/ }).click()
    await until("the lead to open", async () => sessionId() === lead)
    await expect(page.getByText(`Stub reply (chat): Thanks ${run}`)).toBeVisible()
  })

  // Old local data is not migrated (plan decision 8), so a session saved by
  // the subagent engine must still open. Precondition: a finished session
  // whose history is presented as that engine wrote it: a `team` call with
  // the old `task` argument and text result, then a `from_agent` report.
  await step("a session saved before the team merge still opens", async () => {
    const id = await seedSession(`Old team ${run} drive:shell printf old-${run}`)
    await page.route(new RegExp(`/agent/${id}/history(\\?|$)`), async (route) => {
      const body = await (await route.fetch()).json()
      const rows = body.lead.messages ?? []
      for (const row of rows) {
        for (const call of row.tool_calls ?? []) {
          if (call.function.name === "shell") Object.assign(call.function, { name: "team", arguments: JSON.stringify({ profile: "explorer", task: `Audit ${run}` }) })
        }
        if (row.role === "tool" && row.name === "shell") row.name = "team"
      }
      const prompt = rows.find((r) => r.role === "user")
      rows.splice(rows.length - 1, 0, { ...prompt, id: `old-report-${run}`, content: `Old report ${run}`, extra: { from_agent: "explorer#1" } })
      await route.fulfill({ json: body })
    })
    await page.route(new RegExp(`/agent/${id}/tool-results/`), (route) =>
      route.fulfill({ json: { tool_call_id: decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()), name: "team", content: "Subagent 'explorer#1' dispatched in the background." } }),
    )
    await open(`/${id}`)
    await expect(page.getByText(`Old report ${run}`)).toBeVisible()
    await expect(page.getByText("Stub (chat): the tool finished.")).toBeVisible()
    await expect(page.getByText("Something went wrong")).toHaveCount(0)
    await expect(page.getByText("Couldn't show this view")).toHaveCount(0)
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
  })
}
