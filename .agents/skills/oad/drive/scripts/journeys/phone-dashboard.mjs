// The Dashboard on a phone: a row atop Sessions pushes it; it lists what
// runs as touch cards under ‹ Sessions and a large title. A tap opens a
// chat that goes back to the Dashboard, a long press offers Open, Changes
// and Stop, the repository name filters to it, leaving stops its reads,
// Review plan opens the session's plan view, and with nothing running it
// offers New session. Desktop and tablet are the `dashboard` journey.
// Feature notes: ../../features/phone-dashboard.md
export default async function phoneDashboard({ page, expect, step, api, seedSession, open, phone, run, demo, hold }) {
  if (!phone) return

  // One session works on a shell command; one waits for its plan's review.
  const working = `PhoneDash working ${run}`
  const planned = `PhoneDash plan ${run}`
  const form = new FormData()
  form.set("workspace", demo)
  form.set("message", `${working} drive:shell ${JSON.stringify({ command: "sleep 40; echo done" })}`)
  await api("POST", "/agent/chat", form)
  await seedSession(`${planned} drive:plan ${JSON.stringify({ action: "write", content: `# Ship it ${run}\n\n**Outcome:** it ships.\n\n## Approach\n\n1. Build it ${run}.\n\n**Done when:** it ships.`, submit: true })}`)

  const card = (title) => page.getByRole("button", { name: new RegExp(`^${title}`) })
  const heading = page.getByRole("heading", { name: "Dashboard", exact: true })

  await step("Sessions leads its list with the Dashboard row, saying what runs; what waits is said once, under Needs you", async () => {
    await open("/")
    await expect(page).toHaveURL(/\/sessions$/)
    const row = page.getByRole("button", { name: /^Dashboard\. .*working/ })
    await expect(row).toBeVisible()
    // The plan waiting on you is the Needs you section's, not the row's too.
    await expect(row).not.toHaveAccessibleName(/need/)
    const needsYou = page.getByRole("region", { name: "Needs you" })
    await expect(needsYou.getByText(planned)).toBeVisible()
    // Its count is plain words, as Running's, and its rows sit in a card.
    await expect(needsYou.locator('[data-slot="chip"]')).toHaveCount(0)
    await expect(needsYou.getByRole("list")).toHaveClass(/rounded-surface/)
  })

  await step("a tap pushes the Dashboard: ‹ Sessions, the title, the counts and the cards", async () => {
    await page.getByRole("button", { name: /^Dashboard\. / }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(heading).toBeVisible()
    await expect(page.getByRole("button", { name: "Back to Sessions" })).toBeVisible()
    await expect(page.locator("[data-dashboard-counts]")).toContainText("working")
    await expect(card(working)).toHaveAccessibleName(/Working: shell · sleep 40/)
    await expect(page.getByRole("button", { name: "Review plan", exact: true })).toBeVisible()
    // A card is 56px tall on a phone: room for its title and a finger.
    await expect.poll(async () => Math.round(await card(working).evaluate((el) => el.getBoundingClientRect().height))).toBe(56)
    // No desktop menus or hover buttons.
    await expect(page.getByRole("button", { name: /^More for / })).toHaveCount(0)
  })

  await step("a tap on a card that needs nothing opens its chat, whose ‹ goes back to the Dashboard", async () => {
    await card(working).click()
    await expect(page).toHaveURL(/\/[0-9a-f]{8}-[0-9a-f-]{27}/)
    const back = page.getByRole("button", { name: "Back to Dashboard" })
    await expect(back).toBeVisible()
    await back.click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(heading).toBeVisible()
  })

  await step("a long press on a card offers Open, Changes and Stop", async () => {
    await hold(card(working))
    const sheet = page.locator("[data-bottom-sheet]")
    await expect(sheet.getByRole("button", { name: "Open", exact: true })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Changes", exact: true })).toBeVisible()
    await expect(sheet.getByRole("button", { name: "Stop", exact: true })).toBeVisible()
  })

  await step("‹ Sessions goes back down; the row pushes the Dashboard again", async () => {
    await page.keyboard.press("Escape")
    await expect(page.locator("[data-bottom-sheet]").getByRole("button", { name: "Stop", exact: true })).toHaveCount(0)
    await page.getByRole("button", { name: "Back to Sessions" }).click()
    await expect(page).toHaveURL(/\/sessions$/)
    await page.getByRole("button", { name: /^Dashboard\. / }).click()
    await expect(heading).toBeVisible()
  })

  await step("a tap on the repository name shows only it; a tap on the Only chip shows everything again", async () => {
    const chip = page.getByRole("button", { name: "Show everything (now only demo)" })
    await expect(chip).toHaveCount(0)
    // One card per branch, each led by its repository's name.
    await page.getByRole("button", { name: "Only demo", exact: true }).first().click()
    await expect(chip).toBeVisible()
    await expect(chip).toHaveText(/Only demo/)
    const repositories = page.getByRole("button", { name: /^Only / })
    await expect(repositories.first()).toBeVisible()
    expect(new Set(await repositories.allTextContents())).toEqual(new Set(["demo"]))
    await expect(card(working)).toBeVisible()
    await chip.click()
    await expect(chip).toHaveCount(0)
    await expect(card(working)).toBeVisible()
  })

  await step("leaving the Dashboard stops its reads of the workspace tree and checkout status", async () => {
    const reads = []
    const onRequest = (request) => {
      if (/\/agent\/workspace\/(tree|status)$/.test(new URL(request.url()).pathname)) reads.push(request.url())
    }
    // A fresh load, so the screen reads what it needs from the server.
    page.on("request", onRequest)
    await open("/sessions")
    await page.getByRole("button", { name: /^Dashboard\. / }).click()
    await expect(card(working)).toBeVisible()
    await expect.poll(() => reads.some((url) => url.includes("/agent/workspace/status"))).toBe(true)
    await page.getByRole("button", { name: "Back to Sessions" }).click()
    await expect(page).toHaveURL(/\/sessions$/)
    reads.length = 0
    await page.waitForTimeout(2500)
    page.off("request", onRequest)
    expect(reads).toEqual([])
    await page.getByRole("button", { name: /^Dashboard\. / }).click()
    await expect(heading).toBeVisible()
  })

  await step("Review plan opens the session's plan view over its chat", async () => {
    await page.getByRole("button", { name: "Review plan", exact: true }).click()
    await expect(page).toHaveURL(/\/[0-9a-f]{8}-[0-9a-f-]{27}/)
    await expect(page.getByText(`Build it ${run}.`, { exact: true })).toBeVisible()
  })

  await step("with nothing running it reads Nothing running, and New session opens a new session", async () => {
    // Precondition: stop every running session, then remove the ones still
    // waiting on the user (the plan review), as the runner does after a journey.
    for (const s of (await api("GET", "/agent/sessions?active=true")).data ?? []) {
      const stop = new FormData()
      stop.set("session_id", s.id)
      stop.set("interrupt", "true")
      stop.set("workspace", s.workspace ?? demo)
      await api("POST", "/agent/chat", stop).catch(() => {})
    }
    await expect.poll(async () => {
      const left = (await api("GET", "/agent/sessions?active=true")).data ?? []
      for (const s of left) if (s.needs_input) await api("DELETE", `/agent/sessions/${s.id}`).catch(() => {})
      return left.length
    }, { timeout: 15_000 }).toBe(0)
    // A fresh load: a session that just stopped stays a minute as Done on an open Dashboard.
    await open("/sessions")
    const row = page.getByRole("button", { name: /^Dashboard\. / })
    await expect(row).toHaveAccessibleName(/Nothing running/)
    await row.click()
    await expect(heading).toBeVisible()
    await expect(page.getByRole("heading", { name: "Nothing running" })).toBeVisible()
    await page.getByRole("button", { name: "New session", exact: true }).click()
    await expect(page.getByRole("textbox", { name: /message|Ask anything/i })).toBeVisible()
    await expect(page.getByRole("button", { name: /^(Workspace|Repo|Folder): .*Change workspace$/ })).toBeVisible()
  })
}
