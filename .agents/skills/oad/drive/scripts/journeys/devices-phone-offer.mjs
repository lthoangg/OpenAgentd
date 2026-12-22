// The one-time offer to add a phone: a notice line once the first reply has
// finished in the desktop app, signed in to an account with no phone.
// Feature notes: ../../features/devices.md
import { cloudStandIn, connected, desktopShellStandIn } from "../cloud-stand-in.mjs"

export default async function devicesPhoneOffer(ctx) {
  const { page, expect, step, open, send, run, phone } = ctx
  await cloudStandIn(page, connected())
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

  await step("Add your phone opens the sheet", async () => {
    await line.getByRole("button", { name: "Add your phone" }).click()
    await expect(line).toHaveCount(0)
    await expect(page.getByRole("dialog", { name: "Add a device" }).getByRole("img", { name: "QR code to get the app" })).toBeVisible()
  })

  await step("answered once, the next reply does not offer it again", async () => {
    await page.getByRole("dialog", { name: "Add a device" }).getByRole("button", { name: "Cancel" }).click()
    await send(`again ${run}`)
    await expect(page.getByText(`Stub reply (chat): again ${run}`)).toBeVisible()
    await page.waitForTimeout(1000)
    await expect(line).toHaveCount(0)
  })
}
