// The agent's `schedule` tool, called the way a model would (through a
// script): a twice-daily task runs on this machine's clock in a fresh session
// each run, and `trigger` from the task's own busy session says it did not
// run instead of claiming it did.
// Deleting a session names the automation that runs in it, and deletes both.
// Feature notes: ../../features/schedule.md

export default async function schedule({ page, expect, step, newSessionInDemo, send, run, api, history, sessionId, seedSession, open, phone, hold }) {
  const finished = page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const blog = `news-blog-${run}`
  const loop = `watch-loop-${run}`
  const lastToolResult = async () => {
    const lead = await history(sessionId())
    const call = lead.messages.filter((m) => m.role === "tool").at(-1)
    return (await api("GET", `/agent/${sessionId()}/tool-results/${call.tool_call_id}`)).content
  }
  const task = async (name) => (await api("GET", "/scheduler/tasks")).tasks.find((t) => t.name === name)
  // Zone names have aliases (Node says Asia/Saigon, the backend
  // Asia/Ho_Chi_Minh): compare the clock time a zone shows across a year.
  const sameZone = (a, b) =>
    [0, 3, 6, 9].every((m) => {
      const d = new Date(Date.UTC(2026, m, 15, 12))
      const show = (tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeStyle: "short", dateStyle: "short" }).format(d)
      return show(a) === show(b)
    })

  await step("the agent schedules a blog post twice a day without naming a timezone", async () => {
    await newSessionInDemo()
    await send(`drive:script return await tools.schedule({ action: "create", name: "${blog}", schedule_type: "cron", cron_expression: "0 8,20 * * *", prompt: "Research today's news and write one post to blog/." });`)
    await expect(finished).toHaveCount(1)
    expect(await lastToolResult()).toContain(`timezone    : ${(await task(blog)).timezone}`)
  })

  await step("the task runs at 08:00 or 20:00 local time, in a fresh session each run", async () => {
    const t = await task(blog)
    expect(sameZone(t.timezone, localZone), `${t.timezone} is not this machine's ${localZone}`).toBe(true)
    expect(t.session_id).toBeNull()
    const hour = new Intl.DateTimeFormat("en-GB", { timeZone: localZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t.next_fire_at))
    expect(["08:00", "20:00"]).toContain(hour)
  })

  await step("trigger from the task's own chat says it waits for its next run", async () => {
    await send(`drive:script await tools.schedule({ action: "create", name: "${loop}", schedule_type: "every", every_seconds: 600, session_id: "current", max_runs: 3, prompt: "check" }); return await tools.schedule({ action: "trigger", slug: "${loop}" });`)
    await expect(finished).toHaveCount(2)
    const reply = await lastToolResult()
    expect(reply).toContain("busy with your turn")
    expect(reply).not.toContain("triggered immediately")
    const t = await task(loop)
    expect(t.run_count).toBe(0)
    expect(t.session_id).toBe(sessionId())
  })

  const doomed = `Doomed ${run}`
  const nightly = `nightly-${run}`
  await step("deleting a session asks first, naming the automation that runs in it", async () => {
    const id = await seedSession(doomed)
    const { workspace } = await api("GET", `/agent/sessions/${id}`)
    await api("POST", "/scheduler/tasks", { name: nightly, workspace, schedule_type: "every", every_seconds: 3600, prompt: "check", session_id: id })
    await open("/")
    const list = page.getByRole("complementary").first()
    // The phone's row says "Unread session" before the title until it is opened.
    const row = list.getByRole("button", { name: new RegExp(`^(Unread session )?${doomed}$`) })
    if (phone) {
      await hold(row)
      await page.getByRole("dialog").getByRole("button", { name: "Delete session…" }).click()
    } else {
      // The app may unfold demo itself as it reopens the last chat: press only while the row is out of sight.
      const expand = list.getByRole("button", { name: "Expand workspace demo" })
      await expect(async () => {
        if (!(await row.isVisible()) && (await expand.isVisible())) await expand.click()
        await expect(row).toBeVisible({ timeout: 1000 })
      }).toPass({ timeout: 10_000 })
      await row.hover()
      await list.getByRole("button", { name: `More actions for ${doomed}`, exact: true }).click()
      await page.getByRole("menuitem", { name: "Delete session…" }).click()
    }
    await expect(page.getByText(`The automation "${nightly}" runs in "${doomed}" and is deleted too.`)).toBeVisible()
  })

  await step("confirming deletes the session, and its automation once Undo has passed", async () => {
    await page.getByRole("button", { name: "Delete session", exact: true }).click()
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible()
    expect(await task(nightly)).toBeDefined()
    await expect.poll(() => task(nightly), { timeout: 20_000 }).toBeUndefined()
    expect(await task(blog)).toBeDefined()
  })

  await step("clean up both tasks", async () => {
    for (const name of [blog, loop]) await api("DELETE", `/scheduler/tasks/${(await task(name)).slug}`)
    expect(await task(blog)).toBeUndefined()
  })
}
