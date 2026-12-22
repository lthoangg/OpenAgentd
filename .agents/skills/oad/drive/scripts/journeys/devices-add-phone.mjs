// Add a phone from a computer that can add devices: where to get the app
// first, then the code to scan, which stays while the window is hidden, and
// Add once the phone shows up.
// Feature notes: ../../features/devices.md
import { ME, PHONE, cloudStandIn, connected, desktopShellStandIn, openAccountDevices } from "../cloud-stand-in.mjs"

const SLOT = "drive-slot-00000000"

export default async function devicesAddPhone(ctx) {
  const { page, expect, step } = ctx
  const cloud = await cloudStandIn(page, connected())
  cloud.on["POST /invite/start"] = () => ({ link: `agentd://invite?a=drive&s=${SLOT}&k=drive-only`, slot_id: SLOT, expires_at: Date.now() + 600_000 })
  cloud.on["POST /invite/poll"] = () => ({ state: "waiting" })
  cloud.on["POST /invite/cancel"] = () => connected()
  const calls = (key) => cloud.calls.filter((c) => c.key === key)
  let dialog
  let sheet

  await step("Add a device shows where to get the app, and asks for no code yet", async () => {
    dialog = await openAccountDevices(ctx, () => desktopShellStandIn(page))
    await dialog.getByRole("button", { name: "Add a device", exact: true }).click()
    sheet = page.getByRole("dialog", { name: "Add a device" })
    await expect(sheet.getByRole("img", { name: "QR code to get the app" })).toBeVisible()
    await expect(sheet.getByText("openagentd.dev/mobile")).toBeVisible()
    expect(calls("POST /invite/start")).toHaveLength(0)
  })

  await step("I have the app: the code to scan", async () => {
    await sheet.getByRole("button", { name: "I have the app" }).click()
    await expect(sheet.getByRole("img", { name: "Invitation QR code" })).toBeVisible()
    await expect(sheet.getByText(/also if you switch windows/)).toBeVisible()
  })

  await step("the code stays when the window is hidden", async () => {
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" })
      document.dispatchEvent(new Event("visibilitychange"))
      delete document.visibilityState
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await expect(sheet.getByRole("img", { name: "Invitation QR code" })).toBeVisible()
    expect(calls("POST /invite/cancel")).toHaveLength(0)
  })

  await step("the phone scanned it: its Device ID, then Add", async () => {
    cloud.on["POST /invite/poll"] = () => ({ state: "candidate", candidate: { enrollment_id: "enr-drive", fingerprint: PHONE.fingerprint, kind: "ios", server: false, client: true } })
    await expect(sheet.getByTestId("invite-candidate")).toContainText(PHONE.fingerprint, { timeout: 15_000 })
  })

  await step("Add puts the phone in the list", async () => {
    cloud.devices = [ME, { ...PHONE, signer: true }]
    cloud.on["POST /invite/add"] = () => connected()
    await sheet.getByRole("button", { name: "Add", exact: true }).click()
    await expect(sheet).toHaveCount(0)
    await expect(dialog.getByText("Drive iPhone").first()).toBeVisible()
    expect(calls("POST /invite/add")[0].body).toEqual({ enrollment_id: "enr-drive", signer: true, server: false, client: true })
    expect(calls("POST /invite/cancel")).toHaveLength(0)
  })
}
