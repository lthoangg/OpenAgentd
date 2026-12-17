// A lead hands work with `team` to a copy of itself in its checkout and to a
// copy on a new worktree, follows both up, and each report comes back as a message. The
// model requests double as the prompt-cache check: `cache_prefix.py` on the
// run's model-requests.jsonl shows how much of each request extends the last.
// Feature notes: ../../features/team.md

export default async function team({ page, expect, step, api, history, run, newSessionInDemo, send, sessionId, phone, seedSession, open, modelRequests }) {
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
  // The demo repository's committed AGENTS.md (drive.sh).
  const DEMO_RULE = "Demo rule: answer in plain words."
  let lead

  await step("a delegated agent reports back to the lead", async () => {
    await newSessionInDemo()
    await send(`Team check ${run} drive:team {"message": "Explore the demo repo ${run}"}`)
    lead = await until("the new session's address", async () => sessionId())
    await until("the agent's report", async () => (await reports(lead)) >= 1)
    await idle(lead)
    // The call's row and the report both name the new agent, and it reads as
    // done. A phone folds a short turn's rows (see Gotchas), so desktop only.
    if (!phone) {
      await expect(page.getByRole("button", { name: "Open agent#1 session, Done" })).toBeVisible()
      await expect(page.getByRole("button", { name: "Open agent#1's session" }).first()).toBeVisible()
    }
    // Cross-check: the new agent's own session got the task and answered it.
    const { team } = await api("GET", `/agent/sessions/${lead}/team`)
    const agent = team.find((m) => m.handle === "agent#1")
    expect(agent?.status).toBe("answered")
    expect(JSON.stringify((await history(agent.session_id)).messages)).toContain(`Explore the demo repo ${run}`)
  })

  await step("a follow-up to the agent reports back again", async () => {
    await send(`Again ${run} drive:team {"target": "agent#1", "message": "Look again ${run}"}`)
    await until("the second report", async () => (await reports(lead)) >= 2)
    await idle(lead)
  })

  await step("a session on a new worktree replies to the lead", async () => {
    await send(`Worktree ${run} drive:team {"worktree": "team-${run}", "fork": true, "message": "Fix it on a branch ${run}"}`)
    await until("the worktree session's reply", async () => (await reports(lead)) >= 3)
    await idle(lead)
    // Cross-check: no system prompt names a workspace. The fork reads its
    // lead's `<workspace>` note in the copied conversation, then a hidden
    // note saying it now works on another checkout; the transcript shows
    // neither.
    const { team } = await api("GET", `/agent/sessions/${lead}/team`)
    const copy = team.find((m) => m.handle === "agent#2")
    const shown = JSON.stringify((await history(copy.session_id)).messages)
    expect(shown).toContain(`Fix it on a branch ${run}`)
    expect(shown).not.toContain("<workspace>")
    const requests = modelRequests().map((r) => r.request).filter((r) => JSON.stringify(r).includes(`Fix it on a branch ${run}`))
    const forkSent = requests.map((r) => JSON.stringify(r)).find((r) => r.includes("another checkout (git worktree)") && r.includes(`team-${run}`))
    expect(forkSent).toBeTruthy()
    expect(forkSent).not.toContain("still name")
    for (const r of requests) expect(JSON.stringify(r.messages?.[0] ?? r.system ?? "")).not.toContain("/code/demo")
  })

  await step("an agent's reply waits for the command it waits for", async () => {
    // The copy starts a waited background command and ends its turn ("the
    // tool finished"). That turn must not reply: the command's result starts
    // its next turn, and that turn's end sends the one reply the lead gets,
    // carrying the held answer and then the result's.
    const shell = JSON.stringify({ command: `sleep 4; echo built-${run}`, background: true, wait: true })
    await send(`Build ${run} drive:team ${JSON.stringify({ message: `drive:shell ${shell}`, fork: false })}`)
    const agent3 = async () => (await api("GET", `/agent/sessions/${lead}/team`)).team.find((m) => m.handle === "agent#3")
    const copy = (await until("agent#3", agent3)).session_id
    const repliesFrom = async () => (await history(lead)).messages.filter((m) => m.extra?.reply_from?.handle === "agent#3")
    // The copy's first turn ends while its command still runs: no reply yet.
    await until("the copy's first turn", async () => JSON.stringify((await history(copy)).messages).includes("the tool finished"))
    await idle(copy)
    expect(await repliesFrom()).toHaveLength(0)
    expect((await agent3()).status).toBe("working")
    // The command ends; the copy reads its result and that answer is the reply.
    await until("the copy's reply", async () => (await repliesFrom()).length >= 1, 60_000)
    await idle(lead)
    await idle(copy)
    const replies = await repliesFrom()
    expect(replies).toHaveLength(1)
    expect(replies[0].content).toContain("Background command 1 succeeded")
    const held = replies[0].content.indexOf("the tool finished")
    expect(held).toBeGreaterThanOrEqual(0)
    expect(held).toBeLessThan(replies[0].content.indexOf("Background command 1 succeeded"))
    if (!phone) {
      // The reply is one line: the agent's name opens its session, where the reply is read.
      await expect(page.getByRole("button", { name: "Expand reply from agent#3", exact: true })).toHaveCount(0)
      await page.getByRole("button", { name: "Open agent#3's session" }).click()
      await until("agent#3's session to open", async () => sessionId() === copy)
      await expect(page.getByLabel("Transcript").getByText(`built-${run}`).last()).toBeVisible()
      await page.goBack()
      await until("the lead to open again", async () => sessionId() === lead)
    }
  })

  await step("the lead answers a plain message after its delegations", async () => {
    await send(`Thanks ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): Thanks ${run}`)).toBeVisible()
    await idle(lead)
  })

  await step("every agent got the project's AGENTS.md once, outside its system prompt", async () => {
    // The lead, its forks (same checkout, worktree) and its fresh copy each
    // read demo's AGENTS.md in one hidden `<project_instructions>` note: a
    // fork's is the one it copied, a fresh copy's its own. None has it in
    // the system prompt, and the transcript never shows it.
    // Title requests see only the user's message, so they are left out.
    const sent = modelRequests()
      .map((r) => r.request)
      .filter((r) => JSON.stringify(r).includes(run) && !JSON.stringify(r).includes("Conversation message to title"))
    expect(sent.length).toBeGreaterThanOrEqual(6)
    for (const r of sent) {
      const text = JSON.stringify(r)
      expect(text.split("<project_instructions").length - 1).toBe(1)
      expect(text).toContain(DEMO_RULE)
      expect(JSON.stringify(r.messages?.[0] ?? r.system ?? "")).not.toContain(DEMO_RULE)
    }
    await expect(page.getByText(DEMO_RULE)).toHaveCount(0)
    expect(JSON.stringify((await history(lead)).messages)).not.toContain("<project_instructions")
  })

  let agentId
  await step("an agent at work shows under its lead, never as a row of its own", async () => {
    const shell = JSON.stringify({ command: `sleep 25; echo slow-${run}`, background: true, wait: true })
    await send(`Slow ${run} drive:team ${JSON.stringify({ message: `Slow agent ${run} drive:shell ${shell}`, fork: false })}`)
    const agent4 = async () => (await api("GET", `/agent/sessions/${lead}/team`)).team.find((m) => m.handle === "agent#4")
    const slow = (await until("agent#4", agent4)).session_id
    await until("agent#4 to wait on its command", async () => JSON.stringify((await history(slow)).messages).includes("the tool finished"))
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
    const list = page.getByRole("complementary").first()
    if (phone) {
      // The phone's Running section lists the lead, which waits on its agent.
      const running = list.getByRole("region", { name: "Running" })
      await expect(running.getByText(`Team check ${run}`)).toBeVisible()
      await expect(running.getByText(`Slow agent ${run}`)).toHaveCount(0)
    }
    // Nowhere in the list is the agent a row outside its lead's fold.
    await expect(list.locator(`[data-flip-id="${slow}"]:not([data-lead-agents] *)`)).toHaveCount(0)
    await expect(list.getByText(`Slow agent ${run}`)).toHaveCount(0)
    // Cross-check: the active list holds both, so the page chose to fold it.
    const active = await api("GET", "/agent/sessions?active=true&limit=100")
    expect(active.data.some((s) => s.id === slow)).toBe(true)
  })

  await step("the agent's reply reaches the lead", async () => {
    await until("agent#4's reply", async () => (await history(lead)).messages.some((m) => m.extra?.reply_from?.handle === "agent#4"), 60_000)
    await idle(lead)
    if (phone) await open(`/${lead}`)
  })

  await step("the agent folds under the lead's row, behind its agents chip", async () => {
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
    const list = page.getByRole("complementary").first()
    const { team } = await api("GET", `/agent/sessions/${lead}/team`)
    agentId = team.find((m) => m.handle === "agent#1")?.session_id
    // Every run's agents are named agent#1, so find this run's by its session.
    const agentRow = list.locator(`[data-flip-id="${agentId}"] [data-sidebar-session]`)
    await expect(list.locator(`[data-flip-id="${lead}"]`)).toHaveCount(1)
    // Folded: the lead's chip counts its agents, and no agent has a row yet.
    await expect(agentRow).toHaveCount(0)
    const chip = list.getByRole("button", { name: new RegExp(`^Show \\d+ agents? of Team check ${run}`) })
    await chip.click()
    await expect(list.getByRole("button", { name: new RegExp(`^Fold \\d+ agents? of Team check ${run}`) })).toHaveAttribute("aria-expanded", "true")
    // Unfolded: one indent under the lead, the task first and the handle after
    // it (the stub titles a session after the message's first 40 characters).
    await expect(agentRow).toHaveCount(1)
    await expect(list.locator(`[data-lead-agents="${lead}"] [data-flip-id="${agentId}"]`)).toHaveCount(1)
    await expect(agentRow).toContainText(`Explore the demo repo ${run}`.slice(0, 30))
    await expect(agentRow.locator("[data-agent-handle]")).toHaveText("agent#1")
    // Cross-check: top-level lists leave the agent out; its lead's agents hold it.
    const top = await api("GET", "/agent/sessions?top_level=true&limit=100")
    expect(top.data.some((s) => s.id === agentId)).toBe(false)
    const agents = await api("GET", `/agent/sessions?parent=${lead}`)
    expect(agents.data.some((s) => s.id === agentId)).toBe(true)
  })

  await step("the agent's row opens its session", async () => {
    const list = page.getByRole("complementary").first()
    await list.locator(`[data-flip-id="${agentId}"] [data-sidebar-session]`).click()
    await until("the agent's session to open", async () => sessionId() && sessionId() !== lead)
    // Cross-check: the open session is the lead's agent#1.
    expect(sessionId()).toBe(agentId)
    // The phone keeps the Started by strip over the composer; the desktop
    // header names the lead instead (HeaderCrumb).
    if (phone) await expect(page.getByRole("status").filter({ hasText: "Started by" })).toBeVisible()
    else await expect(page.getByRole("button", { name: new RegExp(`^Open Team check ${run}.*which started this session$`) })).toBeVisible()
    // A fork shows its copy of the lead's conversation as one divider.
    await expect(page.getByRole("note").filter({ hasText: "Forked from" })).toBeVisible()
    await expect(page.getByRole("button", { name: new RegExp(`^Open the session this was forked from: Team check ${run}`) })).toBeVisible()
    await expect(page.getByRole("textbox").last()).toBeVisible()
  })

  await step("the Started by strip opens the lead again", async () => {
    await page.getByRole("button", { name: phone ? /^Open the session that started this/ : new RegExp(`^Open Team check ${run}.*which started this session$`) }).click()
    await until("the lead to open", async () => sessionId() === lead)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): Thanks ${run}`)).toBeVisible()
  })

  await step("a long team shows its newest five agents and Show more for the rest", async () => {
    // Two more agents: six in all, newest first, agent#1 the oldest.
    for (const n of [5, 6]) {
      await send(`More ${n} ${run} drive:team ${JSON.stringify({ message: `Extra ${n} ${run}`, fork: false })}`)
      await until(`agent#${n}`, async () => (await api("GET", `/agent/sessions/${lead}/team`)).team.some((m) => m.handle === `agent#${n}`))
      await idle(lead)
    }
    await until("agent#1 to rest", async () => !(await history(agentId)).running)
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
    const fold = page.getByRole("complementary").first().locator(`[data-lead-agents="${lead}"]`)
    const rows = fold.locator(":scope > [data-flip-id]")
    const oldest = fold.locator(`[data-flip-id="${agentId}"]`)
    await expect(rows).toHaveCount(5)
    await expect(oldest).toHaveCount(0)
    await fold.getByRole("button", { name: "Show 1 more" }).click()
    await expect(rows).toHaveCount(6)
    await expect(oldest).toHaveCount(1)
    await fold.getByRole("button", { name: "Show fewer" }).click()
    await expect(rows).toHaveCount(5)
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
          // Old data: v3.66 and earlier named a profile (`explorer`) and its handle.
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
    // The report starts closed: its header opens it.
    await page.getByRole("button", { name: "Expand report from explorer#1", exact: true }).click()
    await expect(page.getByText(`Old report ${run}`)).toBeVisible()
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible()
    await expect(page.getByText("Something went wrong")).toHaveCount(0)
    await expect(page.getByText("Couldn't show this view")).toHaveCount(0)
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
  })
}
