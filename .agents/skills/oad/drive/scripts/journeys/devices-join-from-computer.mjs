// Adding a computer to an account that has devices: after the browser,
// step 2 says to approve on a device that can add devices, a computer or a
// phone, with the matching code large; the recovery code is the one fallback.
// Feature notes: ../../features/devices.md
import { SIGNING_IN, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

export default async function devicesJoinFromComputer(ctx) {
  const { page, expect, step } = ctx
  const cloud = await cloudStandIn(page, SIGNING_IN)
  let dialog

  await step("signed in on the account page: step 2 says where to approve", async () => {
    dialog = await openAccountDevices(ctx)
    cloud.status = { state: "joining", fingerprint: SIGNING_IN.fingerprint, code: null }
    await expect(dialog.getByRole("heading", { name: "Approve on a device in your account" })).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByText(/Open OpenAgentd on a computer or phone that can add devices/)).toBeVisible()
    const fallback = dialog.getByRole("button", { name: "No device to approve with? Use your recovery code" })
    await expect(fallback).toBeVisible()
    // It wraps inside the card at a phone's width instead of running past it.
    const card = await dialog.locator("[data-account-setup]").boundingBox()
    const link = await fallback.boundingBox()
    expect(link.x + link.width).toBeLessThanOrEqual(card.x + card.width - 16) // inside its padding
  })

  await step("the approving device opens the request: the matching code shows large", async () => {
    cloud.status = { state: "joining", fingerprint: SIGNING_IN.fingerprint, code: "418207" }
    await expect(dialog.getByText("418 207")).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByText(/Add it there if it shows this code/)).toBeVisible()
  })

  await step("the approver chooses Add: Done, and this computer is in the account", async () => {
    cloud.status = connected({ signer: false })
    await expect(dialog.getByText("This computer is in your account.")).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByRole("button", { name: "Sign out" })).toBeVisible()
    expect(cloud.calls.some((c) => c.key === "POST /login/cancel")).toBe(false)
  })
}
