// A device asks to join while a person works in the desktop app: one line, no
// dialog; Later hides it and Settings still lists it; Review device opens the
// code comparison; a request that ends elsewhere takes its line along.
// Feature notes: ../../features/devices.md
import { cloudStandIn, connected, desktopShellStandIn, openAccountDevices } from "../cloud-stand-in.mjs"

const request = (id, fingerprint) => ({ enrollment_id: id, fingerprint, country: "VN", created_at: Date.now() - 5_000, expires_at: null, kind: "ios" })

export default async function devicesJoinRequest(ctx) {
  const { page, expect, step, open, phone, run } = ctx
  const cloud = await cloudStandIn(page, connected())
  cloud.on["POST /approve/begin"] = () => ({ code: "418207", server: false, client: true })
  cloud.on["POST /approve/reject"] = () => { cloud.pending = []; return connected() }
  await desktopShellStandIn(page, { fromStart: true })
  const line = page.getByRole("status").filter({ hasText: "A device wants to join your account" })
  const box = page.getByRole("textbox", { name: "Message input" })
  const calls = (key) => cloud.calls.filter((c) => c.key === key)

  await step("a request shows one line, and typing goes on", async () => {
    await open("/")
    // A narrow window opens on Sessions.
    if (phone) await page.getByRole("button", { name: "New session", exact: true }).click()
    await box.fill(`half a thought ${run}`)
    cloud.pending = [request("enr-1", "9C02 E1B7")]
    await expect(line).toBeVisible({ timeout: 40_000 })
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(box).toBeFocused()
    await page.keyboard.type(", finished")
    await expect(box).toHaveValue(`half a thought ${run}, finished`)
    await page.waitForTimeout(400) // the line fades in; the screenshot shows it settled
  })

  await step("Later hides it and answers nothing", async () => {
    await line.getByRole("button", { name: "Later" }).click()
    await expect(line).toHaveCount(0)
    expect(calls("POST /approve/begin")).toHaveLength(0)
    expect(calls("POST /approve/reject")).toHaveLength(0)
  })

  await step("a request that ends elsewhere takes its line along", async () => {
    cloud.pending = [request("enr-1", "9C02 E1B7"), request("enr-2", "D4E5 F6A7")]
    await expect(line).toBeVisible({ timeout: 40_000 })
    cloud.pending = [request("enr-1", "9C02 E1B7")]
    await expect(line).toHaveCount(0, { timeout: 40_000 })
  })

  await step("Review device opens the code comparison", async () => {
    cloud.pending = [request("enr-1", "9C02 E1B7"), request("enr-3", "77AA 10BC")]
    await expect(line).toBeVisible({ timeout: 40_000 })
    await line.getByRole("button", { name: "Review device" }).click()
    const sheet = page.getByRole("dialog", { name: "Add this device?" })
    await expect(sheet.getByText("418 207")).toBeVisible()
    await expect(line).toHaveCount(0)
    await page.waitForTimeout(400)
    cloud.on["POST /approve/reject"] = () => { cloud.pending = [request("enr-1", "9C02 E1B7")]; return connected() }
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
    await expect.poll(() => calls("POST /approve/reject").length).toBe(1)
  })

  await step("the one put off still waits in Settings", async () => {
    const dialog = await openAccountDevices(ctx)
    await expect(dialog.getByText(/9C02 E1B7/)).toBeVisible()
    await expect(dialog.getByRole("button", { name: "Review", exact: true })).toBeVisible()
  })
}
