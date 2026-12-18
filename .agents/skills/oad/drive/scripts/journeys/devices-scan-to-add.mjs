// Scan to add from a computer's terminal: `agentd remote login` prints a QR
// code, a phone scans it, and the page follows on this computer: tap Add on
// the phone, then pick the matching number here.
// Feature notes: ../../features/devices.md
import { ME, PHONE, SIGNING_IN, cloudStandIn, connected, openAccountDevices } from "../cloud-stand-in.mjs"

export default async function devicesScanToAdd(ctx) {
  const { page, expect, step } = ctx
  const cloud = await cloudStandIn(page, { state: "scanned", fingerprint: SIGNING_IN.fingerprint })
  let dialog

  await step("a phone scanned this computer: step 2 says to tap Add on the phone", async () => {
    dialog = await openAccountDevices(ctx)
    await expect(dialog.getByRole("heading", { name: "Tap Add on your phone" })).toBeVisible()
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible()
  })

  await step("pick the matching number the phone shows, and the computer is in", async () => {
    cloud.status = { state: "confirming", fingerprint: SIGNING_IN.fingerprint, choices: ["12", "47", "83"] }
    await expect(dialog.getByText("Which matching number is on your phone?")).toBeVisible({ timeout: 15_000 })
    cloud.devices = [{ ...ME, signer: false }, { ...PHONE, signer: true }]
    cloud.on["POST /number"] = () => connected({ signer: false })
    await dialog.getByRole("button", { name: "47", exact: true }).click()
    await expect(dialog.getByText("This computer is in your account.")).toBeVisible()
    await expect(dialog.getByText("Drive iPhone").first()).toBeVisible()
    expect(cloud.calls.find((c) => c.key === "POST /number").body).toEqual({ number: "47" })
  })
}
