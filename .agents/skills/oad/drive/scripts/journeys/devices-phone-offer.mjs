// The one-time offer to add a phone: a notice line once the first reply has
// finished in the desktop app, signed in to an account with no phone. Its
// button opens the code to scan at once; nothing is asked before the click.
// Feature notes: ../../features/devices.md
import { cloudStandIn, connected, desktopShellStandIn } from "../cloud-stand-in.mjs"

const SLOT = "drive-slot-00000000"

export default async function devicesPhoneOffer(ctx) {
  const { page, expect, step, open, send, run, phone } = ctx
  const cloud = await cloudStandIn(page, connected())
  cloud.on["POST /invite/start"] = () => ({ link: `agentd://invite?a=drive&s=${SLOT}&k=drive-only`, slot_id: SLOT, expires_at: Date.now() + 600_000 })
  cloud.on["POST /invite/poll"] = () => ({ state: "waiting" })
  cloud.on["POST /invite/cancel"] = () => connected()
  const calls = (key) => cloud.calls.filter((c) => c.key === key)
  await desktopShellStandIn(page, { fromStart: true })
  const line = page.getByRole("status", { name: "Add your phone" })

  await step("nothing is offered before a reply", async () => {
    await open("/")
    // A narrow window opens on Sessions.
    if (phone) await page.getByRole("button", { name: "New session", exact: true }).click()
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
    await expect(line).toHaveCount(0)
  })

  await step("the first reply finishes: one line offers the phone", async () => {
    await send(`hello ${run}`)
    await expect(page.getByText(`Stub reply (chat): hello ${run}`)).toBeVisible()
    await expect(line).toBeVisible()
    await expect(line.getByText("Use your sessions from your phone")).toBeVisible()
    await page.waitForTimeout(400) // the line fades in; the screenshot shows it settled
  })

  await step("Add your phone opens the code to scan at once", async () => {
    expect(calls("POST /invite/start")).toHaveLength(0)
    await line.getByRole("button", { name: "Add your phone" }).click()
    await expect(line).toHaveCount(0)
    const sheet = page.getByRole("region", { name: "Add a device" })
    await expect(sheet.getByRole("img", { name: "Invitation QR code" })).toBeVisible()
    await expect(sheet.getByRole("img", { name: "QR code to get the app" })).toHaveCount(0)
    expect(calls("POST /invite/start")).toHaveLength(1)
  })

  await step("Get the app swaps it for the download QR and cancels the invitation", async () => {
    const sheet = page.getByRole("region", { name: "Add a device" })
    await sheet.getByRole("button", { name: "Get the app" }).click()
    await expect(sheet.getByRole("img", { name: "QR code to get the app" })).toBeVisible()
    await expect(sheet.getByRole("img", { name: "Invitation QR code" })).toHaveCount(0)
    expect(calls("POST /invite/cancel")).toHaveLength(1)
    await sheet.getByRole("button", { name: "Cancel" }).click()
    await expect(sheet).toHaveCount(0)
  })

  await step("answered once, the next reply does not offer it again", async () => {
    await send(`again ${run}`)
    await expect(page.getByText(`Stub reply (chat): again ${run}`)).toBeVisible()
    await page.waitForTimeout(1000)
    await expect(line).toHaveCount(0)
  })
}
