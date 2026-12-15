// The Dashboard on a phone: a row atop Sessions pushes it; it lists what
// runs as touch cards under ‹ Sessions and a large title. A tap opens a
// chat that goes back to the Dashboard, a long press offers Open, Changes
// and Stop, and Review plan opens the session's plan view. Desktop and
// tablet are the `dashboard` journey.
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

  await step("Sessions leads its list with the Dashboard row, saying what runs", async () => {
    await open("/")
    await expect(page).toHaveURL(/\/sessions$/)
    const row = page.getByRole("button", { name: /^Dashboard\. .*working/ })
    await expect(row).toBeVisible()
    await expect(row).toHaveAccessibleName(/need/)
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
    expect(Math.round(await card(working).evaluate((el) => el.getBoundingClientRect().height))).toBe(56)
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

  await step("Review plan opens the session's plan view over its chat", async () => {
    await page.getByRole("button", { name: "Review plan", exact: true }).click()
    await expect(page).toHaveURL(/\/[0-9a-f]{8}-[0-9a-f-]{27}/)
    await expect(page.getByText(`Build it ${run}.`, { exact: true })).toBeVisible()
  })
}
