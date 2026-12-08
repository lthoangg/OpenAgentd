// The first device of an account: a computer with no phone signs in from
// Settings → Account devices without opening a fold, and creates the account.
// Feature notes: ../../features/devices.md
import { SIGNING_IN, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

export default async function devicesFirstDevice(ctx) {
  const { page, expect, step } = ctx
  const cloud = await cloudStandIn(page)
  let dialog

  await step("open Settings → Account devices: Remote control offers Sign in, roles folded", async () => {
    dialog = await openAccountDevices(ctx)
    await expect(dialog.getByRole("heading", { level: 2, name: "Remote control" })).toBeVisible()
    await expect(dialog.getByText("Use as: server and client")).toBeVisible()
    // Signed out, the account has no list yet; this computer is on Local servers.
    await expect(dialog.locator("[data-device-row]")).toHaveCount(0)
  })

  await step("Sign in leads with the browser way, no fold to open; the QR code is second", async () => {
    cloud.on["POST /login"] = () => SIGNING_IN
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(dialog.getByText("Sign in in your browser")).toBeVisible()
    await expect(dialog.getByText("WDJB-MJHT")).toBeVisible()
    await expect(dialog.getByText(/same Device ID/)).toBeVisible()
    await expect(dialog.getByRole("link", { name: "Open page" })).toBeVisible()
    await expect(dialog.getByRole("button", { name: /Can.t use your phone/ })).toHaveCount(0)
    await expect(dialog.getByText("Already use OpenAgentd on a phone?")).toBeVisible()
    expect(cloud.calls.find((c) => c.key === "POST /login").body).toEqual({ server: true, client: true })
  })

  await step("the account page finds an empty account: save the recovery code and type two groups back", async () => {
    const code = "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789-ABCD-EFGH-JKLM-NPQR-STUV"
    cloud.status = { state: "recovery", code, check: [2, 5] }
    await expect(dialog.getByText("Save your recovery code.")).toBeVisible({ timeout: 15_000 })
    await dialog.getByRole("button", { name: "I saved it" }).click()
    cloud.on["POST /recovery"] = () => connected()
    await dialog.getByLabel("Type group 2").fill("EFGH")
    await dialog.getByLabel("Type group 5").fill("STUV")
    await dialog.getByRole("button", { name: "Confirm" }).click()
    // Signed in: the page says so (this computer itself is on Local servers).
    await expect(dialog.getByText(/Signed in to your account/)).toBeVisible()
    await expect(dialog.getByText("Only this computer can add devices.")).toBeVisible()
    expect(cloud.calls.find((c) => c.key === "POST /recovery").body).toEqual({ first: "EFGH", second: "STUV" })
  })
}
