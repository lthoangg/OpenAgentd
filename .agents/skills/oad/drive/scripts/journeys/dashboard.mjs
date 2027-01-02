// The Dashboard maps what runs: each running session as a card that says
// what it does now, under the branch pill of the checkout it works in, and
// two sessions on one branch share one pill. Desktop and a tablet's drawer
// have it; on a phone its address goes to Sessions, which lists the same.
// Feature notes: ../../features/dashboard.md
export default async function dashboard({ page, expect, step, api, seedSession, open, phone, width, run, demo }) {
  if (phone) return

  // Preconditions: an earlier width's sessions are gone, so the counts are
  // this run's. One session runs a shell command, one waits on a build it
  // started; both in demo on main. A third waits in a worktree.
  const earlier = ((await api("GET", "/agent/sessions?active=true")).data ?? []).filter((s) => s.title?.includes("Dash "))
  for (const s of earlier) await api("DELETE", `/agent/sessions/${s.id}`).catch(() => {})
  const working = `Dash working ${run}`
  const waiting = `Dash waiting ${run}`
  const elsewhere = `Dash worktree ${run}`
  const wait = (description) => JSON.stringify({ command: "sleep 25; echo built", background: true, wait: true, description })
  const form = new FormData()
  form.set("workspace", demo)
  form.set("message", `${working} drive:shell ${JSON.stringify({ command: "sleep 20; echo done" })}`)
  await api("POST", "/agent/chat", form)
  await seedSession(`${waiting} drive:shell ${wait(`Build ${run}`)}`)
  const tree = await api("POST", "/agent/workspace/worktrees", { source_workspace: demo, name: `dash-${run}` })
  await seedSession(`${elsewhere} drive:shell ${wait(`Other ${run}`)}`, { workspace: tree.directory })

  // One session asks the user a question; a lead started an agent in its own
  // worktree, so the agent works on another branch than its lead.
  const asking = `Dash asks ${run}`
  const lead = `Dash lead ${run}`
  const agent = `Dash agent ${run}`
  // Neither is awaited: a question holds its turn open.
  const start = async (message) => {
    const body = new FormData()
    body.set("workspace", demo)
    body.set("message", message)
    await api("POST", "/agent/chat", body)
  }
  await start(`${asking} drive:ask_human ${JSON.stringify({ questions: [{ question: `Which table ${run}?`, header: "Table" }] })}`)
  const task = `${agent} drive:shell ${JSON.stringify({ command: "sleep 30; echo agent-done" })}`
  await start(`${lead} drive:team ${JSON.stringify({ worktree: `dash-agent-${run}`, fork: false, message: task })}`)
  // One session submitted a plan and waits for its review.
  const planned = `Dash plan ${run}`
  const planText = `Ship the map ${run}`
  await seedSession(`${planned} drive:plan ${JSON.stringify({ action: "write", content: `# ${planText}\n\n**Outcome:** it ships.\n\n## Approach\n\n1. Build it ${run}.\n\n**Done when:** it ships.`, submit: true })}`)

  const card = (title) => page.getByRole("button", { name: new RegExp(`^${title}`) })
  const dashboardHeading = page.getByRole("heading", { name: "Dashboard", exact: true })

  await step("the Dashboard row opens the map of what runs", async () => {
    await open("/")
    if (width === "tablet") await page.getByRole("button", { name: "Show sidebar" }).click()
    const row = page.getByRole("button", { name: /^Dashboard, / })
    await expect(row).toBeVisible()
    await expect(row).toHaveAccessibleName(/working/)
    await row.click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible()
  })

  await step("each card says what its session does now; four on main share a pill", async () => {
    await expect(card(working)).toHaveAccessibleName(/Working: shell sleep 20/)
    await expect(card(waiting)).toHaveAccessibleName(new RegExp(`Waiting for Build ${run}`))
    await expect(card(elsewhere)).toBeVisible()
    await expect(page.getByRole("button", { name: "demo, main: 5 sessions" })).toBeVisible()
    // The worktree is its own checkout, so its own pill.
    await expect(page.getByRole("button", { name: new RegExp(`dash-${run}: 1 session$`) })).toBeVisible()
  })

  await step("the diagram rests in the middle of the Dashboard, not in its top-left corner", async () => {
    const area = await page.getByRole("main", { name: "Dashboard" }).boundingBox()
    const cards = await Promise.all([working, waiting, elsewhere].map((t) => card(t).boundingBox()))
    const left = Math.min(...cards.map((b) => b.x))
    // The repository box's "3 branches" sits 12px inside its right edge.
    const branches = await page.getByText(/^\d+ branches$/).boundingBox()
    const right = branches.x + branches.width + 12
    expect(Math.abs((left - area.x) - (area.x + area.width - right))).toBeLessThan(8)
    expect(Math.min(...cards.map((b) => b.y)) - area.y).toBeGreaterThan(80)
  })

  await step("a session that asks a question stays on the Dashboard, marked as needing you", async () => {
    await expect(card(asking)).toHaveAccessibleName(/Needs you: Asks: Which table/)
  })

  await step("an agent on another branch stands right under its lead, and its curve goes to its own branch", async () => {
    await expect(card(lead)).toHaveAccessibleName(/Waiting for its agents/)
    const leadBox = await card(lead).boundingBox()
    const agentBox = await card(agent).boundingBox()
    expect(agentBox.y).toBeGreaterThan(leadBox.y)
    expect(agentBox.y - leadBox.y).toBeLessThan(80)
    expect(agentBox.x).toBeGreaterThan(leadBox.x)
    await expect(page.getByRole("button", { name: /dash-agent-.*: 1 session$/ })).toBeVisible()
  })

  const mainPill = page.getByRole("button", { name: "demo, main: 5 sessions" })
  await step("a click on a branch selects it: its sessions and curves stay lit, the rest dim", async () => {
    await mainPill.click()
    await expect(mainPill).toHaveAttribute("aria-pressed", "true")
    await expect(page.getByRole("button", { name: new RegExp(`dash-${run}: 1 session$`) })).toHaveAttribute("aria-pressed", "false")
  })

  await step("Escape clears the selected branch", async () => {
    await page.keyboard.press("Escape")
    await expect(mainPill).toHaveAttribute("aria-pressed", "false")
  })

  await step("a branch's ⋯ menu offers its changes, a terminal and the filter", async () => {
    await page.getByRole("button", { name: "More for demo, main" }).click()
    await expect(page.getByRole("menuitem", { name: "Open a terminal here" })).toBeVisible()
    await page.getByRole("menuitem", { name: "Only this branch" }).click()
    await expect(card(elsewhere)).toHaveCount(0)
    await expect(card(working)).toBeVisible()
    await page.getByRole("button", { name: /^Show everything/ }).click()
    await expect(card(elsewhere)).toBeVisible()
  })

  // A touch screen has no hover.
  if (width !== "tablet") await step("hovering a card adds no buttons and opens no peek", async () => {
    await card(working).hover()
    await page.waitForTimeout(400)
    for (const name of ["Open", "Stop", "Changes"]) await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0)
  })

  await step("a drag on empty space moves the whole diagram together, and Fit centres it again", async () => {
    const area = await page.getByRole("main", { name: "Dashboard" }).boundingBox()
    const before = [await card(working).boundingBox(), await card(elsewhere).boundingBox()]
    // An empty spot: the right end of the area, above the counts.
    const from = { x: area.x + area.width - 30, y: area.y + area.height - 70 }
    await page.emulateMedia({ reducedMotion: "no-preference" })
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x - 60, from.y - 40, { steps: 6 })
    // In the very next frame, with motion on: it once trailed the pointer by a 240ms transition.
    const after = await page.evaluate(async (names) => {
      await new Promise((r) => requestAnimationFrame(r))
      return names.map((n) => [...document.querySelectorAll("[data-dashboard-card]")].find((c) => c.getAttribute("aria-label").startsWith(n)).getBoundingClientRect().toJSON())
    }, [working, elsewhere])
    await page.mouse.up()
    await page.emulateMedia({ reducedMotion: "reduce" })
    for (const i of [0, 1]) {
      expect(Math.round(after[i].x - before[i].x)).toBe(-60)
      expect(Math.round(after[i].y - before[i].y)).toBe(-40)
    }
    await page.getByRole("button", { name: "Fit", exact: true }).click()
    const fitted = await card(working).boundingBox()
    expect(Math.round(fitted.x)).toBe(Math.round(before[0].x))
    expect(Math.round(fitted.y)).toBe(Math.round(before[0].y))
  })

  await step("Review plan opens the plan beside the Dashboard (over it on a tablet), its card marked", async () => {
    // The one action a card that needs you shows at rest.
    await expect(page.getByRole("button", { name: "Answer", exact: true })).toBeVisible()
    await page.getByRole("button", { name: "Review plan", exact: true }).click()
    await expect(page.getByRole("button", { name: /^Reply in chat/ }).first()).toBeVisible()
    await expect(page.getByText(`Build it ${run}.`, { exact: true })).toBeVisible()
    await expect(page).toHaveURL(/\/dashboard$/)
    // Beside the plan the Dashboard stays, its card still there, marked.
    if (width !== "tablet") {
      await expect(dashboardHeading).toBeVisible()
      await expect(card(planned)).toBeVisible()
    }
  })

  await step("Escape closes the plan", async () => {
    await page.getByRole("button", { name: /^Reply in chat/ }).first().focus()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("button", { name: /^Reply in chat/ })).toHaveCount(0)
    await expect(dashboardHeading).toBeVisible()
  })

  await step("right-click on a card offers Open, Stop and Changes; Changes opens beside the Dashboard", async () => {
    await card(waiting).click({ button: "right" })
    await expect(page.getByRole("menuitem", { name: "Open" })).toBeVisible()
    await expect(page.getByRole("menuitem", { name: "Stop" })).toBeVisible()
    await page.getByRole("menuitem", { name: "Changes" }).click()
    await expect(page.getByRole("region", { name: "Changes" })).toBeVisible()
    await expect(page).toHaveURL(/\/dashboard$/)
    if (width !== "tablet") await expect(card(working)).toBeVisible()
  })

  await step("Escape from the Dashboard closes the Changes too", async () => {
    // The card keeps focus (on a tablet the canvas covers it, and focus is nowhere).
    if (width !== "tablet") await card(waiting).focus()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("region", { name: "Changes" })).toHaveCount(0)
  })

  await step("a click on a card that needs nothing opens its session", async () => {
    await card(waiting).click()
    await expect(page).toHaveURL(/\/[0-9a-f]{8}-[0-9a-f-]{27}/)
    await expect(dashboardHeading).toHaveCount(0)
    await expect(page.getByRole("region", { name: "Changes" })).toHaveCount(0)
  })

  await step("⌘E goes to the Dashboard and back to that session; the title bar has no Dashboard switch", async () => {
    const sessionUrl = page.url()
    await expect(page.getByRole("radiogroup", { name: "Dashboard or session" })).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+e")
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(dashboardHeading).toBeVisible()
    await page.keyboard.press("ControlOrMeta+e")
    await expect(page).toHaveURL(sessionUrl)
    await expect(dashboardHeading).toHaveCount(0)
  })

  await step("from a new session, the sidebar's Dashboard row opens the Dashboard and ⌘E comes back to the draft", async () => {
    await page.getByRole("button", { name: /^New session/ }).first().click()
    await expect(page).toHaveURL(/\?workspace=/)
    const draft = page.url()
    // The chat under the Dashboard keeps its own (hidden) header, so pick the visible button.
    if (width === "tablet") await page.getByRole("button", { name: "Show sidebar" }).filter({ visible: true }).first().click()
    await page.getByRole("button", { name: /^Dashboard, / }).click()
    await expect(dashboardHeading).toBeVisible()
    await page.keyboard.press("ControlOrMeta+e")
    await expect(page).toHaveURL(draft)
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
  })
}
