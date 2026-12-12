// Automations (redesign 5.3, gallery page 8): a canvas tab that says which
// computer runs them, ends with the ask-in-chat hint, says what failed when
// the list cannot load, makes one from the three questions, and reads each
// row as one line in words. Screens also go to STAGE_SHOTS/5.3 in both themes.
// Feature notes: ../../features/automations.md
import { mkdirSync } from "node:fs"

const SHOTS = process.env.STAGE_SHOTS

export default async function automations({ page, expect, step, newSessionInDemo, openInReviewPanel, api, run, phone }) {
  const width = phone ? 390 : 1440
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  const shot = async (name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/5.3`, { recursive: true })
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${SHOTS}/5.3/${name}-${width}-${theme}.png` })
    }
    await page.emulateMedia({ colorScheme: null })
  }
  const down = (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "The server is busy." }) })
  const prompt = `Check the build ${run} and tell me if it broke`
  let panel

  // Wait for a real save, then type again before the browser receives its result.
  async function typeDuringSave(path, draft) {
    const save = panel.getByRole("button", { name: "Save", exact: true })
    const field = panel.getByLabel("What should it do?")
    await page.route(path, async (route) => {
      const response = await route.fetch()
      await field.fill(draft)
      await route.fulfill({ response })
    }, { times: 1 })
    await save.click()
    await expect(field).toHaveValue(draft)
    await expect(save).toBeEnabled()
    await expect(field).toHaveValue(draft)
  }

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("Automations that cannot be read say what failed and how to recover", async () => {
    await page.route("**/scheduler/tasks*", down)
    panel = await openInReviewPanel("Automations", (p) => p.getByRole("alert").filter({ hasText: "Couldn't load automations." }))
    await expect(panel.getByRole("alert")).toHaveText("Couldn't load automations. Check that OpenAgentd is running, then try again.")
    await expect(page.getByRole("button", { name: "Automations", exact: true })).toHaveAttribute("aria-current", "true")
    await shot("error")
  })

  await step("Retry loads the list: the computer it runs on, New, and the ask-in-chat hint", async () => {
    await page.unroute("**/scheduler/tasks*")
    await panel.getByRole("button", { name: "Retry", exact: true }).click()
    // The canvas names the computer on New's row and when they run under it; a phone's sheet says both in one line.
    await expect(panel.getByText(/^On this /)).toBeVisible()
    await expect(panel.getByText(/They run while it is awake, with or without a window\.$/)).toBeVisible()
    await expect(panel.getByText(/^Or say it in any session: /)).toBeVisible()
    await shot("list")
  })

  await step("New asks the three questions and keeps edits made while creating", async () => {
    // An empty list offers New twice (toolbar and empty state): either opens the form.
    await panel.getByRole("button", { name: "New", exact: true }).first().click()
    await expect(panel.getByRole("heading", { name: "New automation" })).toBeVisible()
    await panel.getByLabel("What should it do?").fill(prompt)
    await shot("form")
    await typeDuringSave("**/scheduler/tasks", `${prompt} today`)
    const { tasks } = await api("GET", "/scheduler/tasks")
    expect(tasks.find((t) => t.prompt === prompt)?.cron_expression).toBe("0 9 * * *")
  })

  await step("saving the draft updates the same automation and lists it once", async () => {
    await panel.getByRole("button", { name: "Save", exact: true }).click()
    const row = panel.getByRole("button", { name: new RegExp(`^Check the build ${run}`) })
    await expect(row.locator("[data-schedule-label]")).toHaveText(/^Every day at 09:00 · demo · next /)
    const { tasks } = await api("GET", "/scheduler/tasks")
    expect(tasks.filter((t) => t.prompt.startsWith(prompt)).map((t) => t.prompt)).toEqual([`${prompt} today`])
    await shot("list-one")
  })

  await step("an automation reads as sentences, with Run now and Edit in words", async () => {
    await panel.getByRole("button", { name: new RegExp(`^Check the build ${run}`) }).click()
    await expect(panel.getByRole("heading", { name: "Does" })).toBeVisible()
    await expect(panel.locator("p", { hasText: prompt })).toBeVisible()
    await expect(panel.getByRole("button", { name: "Edit", exact: true })).toBeVisible()
    await expect(panel.getByRole("button", { name: "Run now", exact: true })).toBeVisible()
    await expect(panel.getByText("A new session each time")).toBeVisible()
    await shot("detail")
  })

  await step("Edit keeps the draft when an earlier save finishes", async () => {
    await panel.getByRole("button", { name: "Edit", exact: true }).click()
    await panel.getByLabel("What should it do?").fill(`${prompt} tomorrow`)
    await typeDuringSave("**/scheduler/tasks/*", prompt)
    const { tasks } = await api("GET", "/scheduler/tasks")
    expect(tasks.some((t) => t.prompt === `${prompt} tomorrow`)).toBe(true)
  })

  await step("Save returns to detail when the latest draft is stored", async () => {
    await panel.getByRole("button", { name: "Save", exact: true }).click()
    await expect(panel.getByRole("heading", { name: "Does" })).toBeVisible()
    const { tasks } = await api("GET", "/scheduler/tasks")
    await api("DELETE", `/scheduler/tasks/${tasks.find((t) => t.prompt === prompt).slug}`)
  })
}
