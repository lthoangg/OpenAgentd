// Scan to add: a computer joining an account that already has a phone. The
// phone scans the code beside the browser way, and the person picks the
// matching number on the computer.
// Feature notes: ../../features/devices.md
import { ME, PHONE, SIGNING_IN, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

export default async function devicesScanToAdd(ctx) {
  const { page, expect, step } = ctx
  const cloud = await cloudStandIn(page, SIGNING_IN)
  let dialog

  await step("a sign-in under way shows the QR code beside the browser way", async () => {
    dialog = await openAccountDevices(ctx)
    await expect(dialog.getByRole("img", { name: "Sign-in QR code" })).toBeVisible()
    await expect(dialog.getByText("Already use OpenAgentd on a phone?")).toBeVisible()
  })

  await step("the phone scans it: tap Add on the phone", async () => {
    cloud.status = { state: "scanned", fingerprint: SIGNING_IN.fingerprint }
    await expect(dialog.getByText("Your phone scanned this computer. Tap Add on your phone.")).toBeVisible({ timeout: 15_000 })
    await expect(dialog.getByText(/Device ID:/)).toBeVisible()
  })

  await step("pick the matching number the phone shows, and the computer is in", async () => {
    cloud.status = { state: "confirming", fingerprint: SIGNING_IN.fingerprint, choices: ["12", "47", "83"] }
    await expect(dialog.getByText("Which matching number is on your phone?")).toBeVisible({ timeout: 15_000 })
    cloud.devices = [{ ...ME, signer: false }, { ...PHONE, signer: true }]
    cloud.on["POST /number"] = () => connected({ signer: false })
    await dialog.getByRole("button", { name: "47", exact: true }).click()
    await expect(dialog.getByText("Drive iPhone").first()).toBeVisible()
    expect(cloud.calls.find((c) => c.key === "POST /number").body).toEqual({ number: "47" })
  })
}
