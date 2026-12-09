// A session reads as running until all the work it started is done: after
// the agent's final answer, a background command it waits for keeps the
// sidebar's spinner, and the Done dot comes only after the turn the
// command's report starts.
// Feature notes: ../../features/session-activity.md
export default async function sessionActivity({ page, expect, step, seedSession, open, api, history, run, phone }) {
  const build = { command: "sleep 12; echo built", background: true, wait: true, description: `Build ${run}` }
  const list = page.getByRole("complementary").first()
  let id
  // The session is titled after its prompt, which starts with this run's name.
  const title = `Build ${run}`
  // On a phone it is listed twice while it runs: under Running and under demo.
  const row = () => list.getByRole("button", { name: new RegExp(title) }).last()
  const mark = (name) => row().getByRole("img", { name })

  await step("the agent answers and leaves a build it waits for running: the row still runs", async () => {
    await open("/")
    // A phone's Chats lists demo as a group heading, with nothing to fold.
    await list.getByRole("button", { name: phone ? /^Actions for demo$/ : /^(Expand|Collapse) workspace demo$/ }).first().waitFor().catch(() => {})
    // The page is open while the turn ends, as it is for the user.
    id = await seedSession(`${title} drive:shell ${JSON.stringify(build)}`)
    const expand = list.getByRole("button", { name: "Expand workspace demo" })
    if (await expand.isVisible()) await expand.click()
    await expect(row()).toBeVisible()
    await expect(mark("Session running")).toBeVisible()
    await expect(mark("Unread session")).toHaveCount(0)
    expect((await api("GET", `/agent/sessions/${id}/waiting`)).items.map((i) => [i.kind, i.waited])).toEqual([["command", true]])
  })

  await step("the build ends, its report runs the agent, and only then is the session Done", async () => {
    await expect.poll(async () => {
      const lead = await history(id)
      return !lead.running && lead.messages.some((m) => m.extra?.command_exit)
    }, { timeout: 30_000 }).toBe(true)
    await expect(mark("Unread session")).toBeVisible({ timeout: 10_000 })
    await expect(mark("Session running")).toHaveCount(0)
  })
}
