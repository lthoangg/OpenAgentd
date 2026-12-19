// The first device of an account: a computer with no phone signs in from
// Settings → Account devices in three steps (Sign in → Save recovery code →
// Done) and creates the account.
// Feature notes: ../../features/devices.md
import { SIGNING_IN, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

export default async function devicesFirstDevice(ctx) {
  const { page, expect, step } = ctx
  const cloud = await cloudStandIn(page)
  let dialog

  await step("open Settings → Account devices: one card with what it is for and Sign in", async () => {
    dialog = await openAccountDevices(ctx)
    await expect(dialog.getByRole("heading", { level: 2, name: "Use this computer from anywhere" })).toBeVisible()
    await expect(dialog.getByText("Opens your browser")).toBeVisible()
    // The roles, the recovery code and a link wait under More options.
    await expect(dialog.getByText(/Use as/)).toHaveCount(0)
    await expect(dialog.getByRole("button", { name: "More options" })).toHaveAttribute("aria-expanded", "false")
    // Signed out, the account has no list yet; this computer is on Local servers.
    await expect(dialog.locator("[data-device-row]")).toHaveCount(0)
  })

  await step("Sign in: step 1 of 3 waits for the browser, with the Device ID to compare and no QR code", async () => {
    cloud.on["POST /login"] = () => SIGNING_IN
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click()
    await expect(dialog.getByRole("heading", { name: "Finish signing in in your browser" })).toBeVisible()
    await expect(dialog.getByRole("list", { name: "Setup steps" })).toBeVisible()
    await expect(dialog.getByText("WDJB-MJHT")).toBeVisible()
    await expect(dialog.getByText(/It should match/)).toBeVisible()
    await expect(dialog.getByRole("link", { name: "Open page" })).toBeVisible()
    await expect(dialog.getByRole("img")).toHaveCount(0)
    expect(cloud.calls.find((c) => c.key === "POST /login").body).toEqual({ server: true, client: true })
  })

  await step("the account page finds an empty account: step 2 saves the recovery code, with Download", async () => {
    const code = "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789-ABCD-EFGH-JKLM-NPQR-STUV"
    cloud.status = { state: "recovery", code, check: [2, 5] }
    await expect(dialog.getByRole("heading", { name: "Save your recovery code" })).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByRole("button", { name: "Download" })).toBeVisible()
    await expect(dialog.getByRole("button", { name: "Copy code" })).toBeVisible()
  })

  await step("type two groups back: Done says the computer is in the account", async () => {
    await dialog.getByRole("button", { name: "I saved it" }).click()
    cloud.on["POST /recovery"] = () => connected()
    await dialog.getByLabel("Type group 2").fill("EFGH")
    await dialog.getByLabel("Type group 5").fill("STUV")
    await dialog.getByRole("button", { name: "Confirm" }).click()
    await expect(dialog.getByText("This computer is in your account.")).toBeVisible()
    expect(cloud.calls.find((c) => c.key === "POST /recovery").body).toEqual({ first: "EFGH", second: "STUV" })
  })

  await step("OK closes Done; the page says it is signed in", async () => {
    await dialog.getByRole("button", { name: "OK", exact: true }).click()
    await expect(dialog.getByText("This computer is in your account.")).toHaveCount(0)
    await expect(dialog.getByText(/Signed in to your account/)).toBeVisible()
    await expect(dialog.getByText("Only this computer can add devices.")).toBeVisible()
  })
}
