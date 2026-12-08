// Adding a computer when the device that can add devices is a computer: the
// joining computer says to Review on "a device in your account", not only a
// phone, and shows the matching code to compare.
// Feature notes: ../../features/devices.md
import { SIGNING_IN, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

export default async function devicesJoinFromComputer(ctx) {
  const { page, expect, step } = ctx
  const cloud = await cloudStandIn(page, SIGNING_IN)
  let dialog

  await step("signed in on the account page: told where to approve, with any device that can add devices", async () => {
    dialog = await openAccountDevices(ctx)
    cloud.status = { state: "joining", fingerprint: SIGNING_IN.fingerprint, code: null }
    await expect(dialog.getByText("On a device in your account that can add devices, open Remote control and choose Review. Add this computer there.")).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByText(/On a phone that can add devices/)).toHaveCount(0)
  })

  await step("the approving computer opens Review: both show the matching code", async () => {
    cloud.status = { state: "joining", fingerprint: SIGNING_IN.fingerprint, code: "418207" }
    await expect(dialog.getByText("418 207")).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByText(/Matching code/)).toBeVisible()
  })

  await step("the approver chooses Add: this computer is in the account", async () => {
    cloud.status = connected({ signer: false })
    await expect(dialog.getByRole("button", { name: "Sign out" })).toBeVisible({ timeout: 15_000 })
    expect(cloud.calls.some((c) => c.key === "POST /login/cancel")).toBe(false)
  })
}
