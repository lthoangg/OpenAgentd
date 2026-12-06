// Usage (redesign 5.4, gallery page 8): a canvas tab beside the chat it
// explains. A /telemetry?days=7 link opens it on 7 days; the spend tile holds
// the last 24 hours and the per-day bars; the breakdowns are one switch; a
// turn opens with a way back. Screens also go to STAGE_SHOTS/5.4 in both themes.
// Feature notes: ../../features/usage.md
import { mkdirSync } from "node:fs"

const SHOTS = process.env.STAGE_SHOTS

export default async function usage({ page, expect, step, newSessionInDemo, send, open, run, phone, sessionId }) {
  const width = phone ? 390 : 1440
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  const shot = async (name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/5.4`, { recursive: true })
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${SHOTS}/5.4/${name}-${width}-${theme}.png` })
    }
    await page.emulateMedia({ colorScheme: null })
  }
  // A phone's chat sits in the Sessions stack, which has no canvas: Usage is the overlay there.
  const canvas = phone ? page.getByRole("dialog", { name: "Usage" }) : page.getByRole("complementary", { name: "Review panel" })
  let chat

  await step("a turn in demo, so there is usage to show", async () => {
    await newSessionInDemo()
    await send(`Usage ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): Usage ${run}`)).toBeVisible()
    chat = sessionId()
  })

  await step("a /telemetry?days=7 link opens the Usage tab on 7 days", async () => {
    await open(`/${chat}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): Usage ${run}`)).toBeVisible()
    await open(`/telemetry?days=7`)
    if (phone) await expect(canvas).toBeVisible({ timeout: 15_000 })
    else await expect(canvas.getByRole("button", { name: "Usage", exact: true })).toHaveAttribute("aria-current", "true", { timeout: 15_000 })
    await expect(canvas.getByRole("radio", { name: "7d" })).toBeChecked()
    const spend = canvas.getByRole("region", { name: "Spend" })
    await expect(spend.getByText("Spend (est.), 7 days")).toBeVisible()
    await expect(spend.getByRole("list", { name: /per day$/ })).toBeVisible()
    if (!phone) await expect(page.getByRole("dialog", { name: "Usage" })).toHaveCount(0)
    await shot("overview")
  })

  await step("the breakdowns are one switch", async () => {
    const breakdown = canvas.getByRole("radiogroup", { name: "Breakdown" })
    await breakdown.getByRole("radio", { name: "Models" }).click()
    await expect(canvas.locator('[data-breakdown="models"]')).toBeVisible()
    await breakdown.getByRole("radio", { name: "Tools" }).click()
    await expect(canvas.locator('[data-breakdown="tools"]')).toBeVisible()
    await expect(canvas.locator('[data-breakdown="models"]')).toHaveCount(0)
  })

  await step("a recent turn opens with a way back to Usage", async () => {
    await canvas.getByRole("button", { name: /^Open turn from/ }).first().click()
    const back = canvas.getByRole("button", { name: "Back to usage" })
    await expect(back).toBeVisible()
    await shot("turn")
    await back.click()
    await expect(canvas.getByRole("region", { name: "Spend" })).toBeVisible()
  })
}
