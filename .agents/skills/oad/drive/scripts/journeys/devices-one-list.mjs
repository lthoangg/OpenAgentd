// Settings → Devices as one list (redesign 5.2, gallery page 4): signed
// out, the account's Sign in sits above the list; signed in, one sentence
// above it, the account's phone is a row of it, and Sign out is at the foot.
// The sidebar foot opens the list of computers, whose Devices… opens this
// page. Screens also go to STAGE_SHOTS/5.2 in both themes.
// Feature notes: ../../features/devices.md
import { mkdirSync } from "node:fs"
import { ME, PHONE, cloudStandIn, connected, openDevices } from "../cloud-stand-in.mjs"

const SHOTS = process.env.STAGE_SHOTS

export default async function devicesOneList(ctx) {
  const { page, expect, step, phone } = ctx
  const width = phone ? 390 : 1440
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  const shot = async (name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/5.2`, { recursive: true })
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${SHOTS}/5.2/${name}-${width}-${theme}.png` })
    }
    await page.emulateMedia({ colorScheme: null })
  }
  const cloud = await cloudStandIn(page)
  let dialog

  await step("signed out: Sign in above the one list", async () => {
    dialog = await openDevices(ctx)
    const signIn = dialog.getByRole("button", { name: "Sign in", exact: true })
    await expect(signIn).toBeVisible()
    const firstRow = dialog.locator("[data-server-row]").first()
    await expect(firstRow).toBeVisible()
    expect(await signIn.evaluate((el, row) => Boolean(el.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING), await firstRow.elementHandle())).toBe(true)
    await shot("signed-out")
  })

  await step("signed in: one sentence, the phone a row of the list, Sign out at the foot", async () => {
    cloud.status = connected()
    cloud.devices = [ME, PHONE]
    dialog = await openDevices(ctx)
    await expect(dialog.getByText(/Signed in to your account/)).toBeVisible({ timeout: 15_000 })
    const phoneRow = dialog.locator("[data-device-row]").filter({ hasText: "Drive iPhone" })
    await expect(phoneRow).toBeVisible()
    await expect(phoneRow.getByText("Phone", { exact: true })).toBeVisible()
    await expect(dialog.getByRole("heading", { name: "Remote control" })).toHaveCount(0)
    await expect(dialog.locator("[data-server-row]").filter({ hasText: "Drive iPhone" })).toHaveCount(1) // listed once
    await expect(dialog.getByRole("button", { name: "Sign out" })).toBeVisible()
    // Touch: the row's ⋯ opens its Details; a mouse has the Details button.
    await phoneRow.getByRole("button", { name: phone ? "More actions for Drive iPhone" : "Details of Drive iPhone" }).click()
    await expect(page.getByRole("dialog", { name: "Drive iPhone" }).getByText("9C02 E1B7")).toBeVisible()
    await page.keyboard.press("Escape")
    await shot("signed-in")
  })

  if (!phone) {
    await step("the sidebar foot opens the computers; Devices… opens this page", async () => {
      await page.keyboard.press("Escape")
      await expect(dialog).toHaveCount(0)
      await page.getByRole("button", { name: /Change computer$/ }).click()
      const computers = page.getByRole("dialog", { name: "Computers" })
      await expect(computers.locator("[data-server-row]").first()).toBeVisible()
      await shot("computers")
      await computers.getByRole("button", { name: "Devices…" }).click()
      await expect(page.getByRole("dialog", { name: "Settings" }).getByRole("heading", { level: 1, name: "Devices" })).toBeVisible()
    })
  }
}
