// Settings → Remote control → Account devices: signed out, the account's
// Sign in and no list; signed in, one sentence above the list, the
// account's phone a row of it, and Sign out at the foot. Local servers holds
// this computer and nothing of the account. The sidebar foot opens the list
// of computers: "Connected to", then "Local servers" and, signed in, "Account
// devices" when they have rows, with Add by address and Local servers… at its foot; Local
// servers… opens that page. Screens also go to STAGE_SHOTS/5.2 in both themes.
// Feature notes: ../../features/devices.md
import { mkdirSync } from "node:fs"
import { ME, PHONE, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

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

  await step("signed out: Sign in, and no list of the account's devices", async () => {
    dialog = await openAccountDevices(ctx)
    await expect(dialog.getByRole("button", { name: "Sign in", exact: true })).toBeVisible()
    await expect(dialog.locator("[data-device-row]")).toHaveCount(0)
    await shot("signed-out")
  })

  await step("signed in: one sentence, the phone a row of the list, Sign out at the foot", async () => {
    cloud.status = connected()
    cloud.devices = [ME, PHONE]
    dialog = await openAccountDevices(ctx)
    await expect(dialog.getByText(/Signed in to your account/)).toBeVisible({ timeout: 15_000 })
    const phoneRow = dialog.locator("[data-device-row]").filter({ hasText: "Drive iPhone" })
    await expect(phoneRow).toBeVisible()
    await expect(phoneRow.getByText("Phone", { exact: true })).toBeVisible()
    await expect(dialog.getByRole("heading", { name: "Remote control" })).toHaveCount(0)
    await expect(dialog.locator("[data-server-row]").filter({ hasText: "Drive iPhone" })).toHaveCount(1) // listed once
    await expect(dialog.getByRole("button", { name: "Sign out" })).toBeVisible()
    // Touch: Details is in the row's ⋯ sheet; a mouse has the Details button.
    if (phone) {
      await phoneRow.getByRole("button", { name: "More actions for Drive iPhone" }).click()
      await page.getByRole("dialog", { name: "Drive iPhone" }).getByRole("button", { name: "Details" }).click()
    } else {
      await phoneRow.getByRole("button", { name: "Details of Drive iPhone" }).click()
    }
    await expect(page.getByRole("dialog", { name: "Drive iPhone" }).getByText("9C02 E1B7")).toBeVisible()
    await page.keyboard.press("Escape")
    await shot("signed-in")
  })

  await step("Local servers: this computer, and nothing of the account", async () => {
    await dialog.getByRole("button", { name: phone ? "Back to Settings" : /^Local servers(?![\w])/ }).first().click()
    if (phone) await dialog.getByRole("button", { name: /^Local servers(?![\w])/ }).first().click()
    await expect(dialog.getByRole("heading", { level: 1, name: "Local servers" })).toBeVisible()
    await expect(dialog.locator("[data-server-row]").first()).toBeVisible()
    await expect(dialog.getByText("Drive iPhone")).toHaveCount(0)
    await expect(dialog.getByRole("button", { name: "Add by address" })).toBeVisible()
  })

  if (!phone) {
    await step("the sidebar foot opens the computers in groups; Local servers… opens that page", async () => {
      await page.keyboard.press("Escape")
      await expect(dialog).toHaveCount(0)
      await page.getByRole("button", { name: /Change computer$/ }).click()
      const computers = page.getByRole("dialog", { name: "Computers" })
      await expect(computers.locator("[data-server-row]").first()).toBeVisible()
      // The one in use sits alone in "Connected to": in a browser, the
      // server that serves the page. A browser has no account rows.
      const connected = computers.getByRole("group", { name: "Connected to" })
      await expect(connected.locator("[data-server-row]")).toHaveCount(1)
      // A browser saves no servers, and an empty "Local servers" is not drawn.
      await expect(computers.getByRole("group", { name: "Local servers" })).toHaveCount(0)
      await expect(computers.getByText("Where your agents run.", { exact: false })).toBeVisible()
      // Add by address opens its form at the end of Local servers.
      await computers.getByRole("button", { name: "Add by address" }).click()
      await expect(computers.getByRole("group", { name: "Add a computer by address" }).getByLabel("Address")).toBeVisible()
      await computers.getByRole("button", { name: "Cancel" }).click()
      await shot("computers")
      await computers.getByRole("button", { name: "Local servers…" }).click()
      await expect(page.getByRole("dialog", { name: "Settings" }).getByRole("heading", { level: 1, name: "Local servers" })).toBeVisible()
    })
  }
}
