// Signing out the only device that can add devices: the dialog leads with
// letting another device add devices, and signs out only once the person
// says they keep the recovery code.
// Feature notes: ../../features/devices.md
import { ME, PHONE, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

export default async function devicesLastApprover(ctx) {
  const { page, expect, step } = ctx
  const cloud = await cloudStandIn(page, connected())
  cloud.devices = [ME, PHONE]
  let dialog

  await step("signed in, the only device that can add devices", async () => {
    dialog = await openAccountDevices(ctx)
    await expect(dialog.getByText("Only this computer can add devices.")).toBeVisible()
  })

  await step("Sign out asks for another device or the recovery code first", async () => {
    await dialog.getByRole("button", { name: "Sign out" }).click()
    const confirm = page.getByRole("dialog", { name: "Sign out of your account?" })
    await expect(confirm.getByText(/only device that can add devices/)).toBeVisible()
    await expect(confirm.getByRole("checkbox", { name: "I have my recovery code" })).toBeVisible()
    await expect(confirm.getByRole("button", { name: "Sign out anyway" })).toBeDisabled()
    expect(cloud.calls.some((c) => c.key === "POST /logout")).toBe(false)
  })

  await step("with the recovery code kept, Sign out anyway signs out", async () => {
    const confirm = page.getByRole("dialog", { name: "Sign out of your account?" })
    cloud.on["POST /logout"] = () => ({ state: "guest", notice: "signed_out" })
    await confirm.getByRole("checkbox", { name: "I have my recovery code" }).click()
    await confirm.getByRole("button", { name: "Sign out anyway" }).click()
    await expect(dialog.getByText("Signed out. Local sessions and settings are unchanged.")).toBeVisible()
    expect(cloud.calls.filter((c) => c.key === "POST /logout")).toHaveLength(1)
  })
}
