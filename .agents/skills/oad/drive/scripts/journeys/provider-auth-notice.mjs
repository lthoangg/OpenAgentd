// A provider that rejects the key: the stopped run names the provider, and
// Fix key leads — Retry with the same key cannot work. Checked live and
// after a reload, at both widths, with ⌘↵ following the primary button.
// Feature notes: ../../features/provider-auth-notice.md
export default async function providerAuthNotice({ page, expect, step, phone, newSessionInDemo, send }) {
  const fix = page.getByRole("button", { name: "Fix key" })
  const settings = page.getByRole("dialog", { name: "Settings" })
  const providerPage = settings.getByRole("heading", { name: "Self-hosted (OpenAI-compatible)" })
  // A computer closes Settings with Escape; a phone's section has its own Done.
  const closeSettings = async () => {
    if (phone) await settings.getByRole("button", { name: "Done" }).click()
    else await page.keyboard.press("Escape")
    await expect(settings).toBeHidden()
  }

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("the provider rejects the key (drive:status 401)", async () => {
    await send("drive:status 401")
    await expect(page.getByRole("group", { name: "The run stopped" })).toBeVisible()
    // The sentence names the provider the run called.
    await expect(page.getByText(/local:stub rejected the request — authentication failed \(HTTP 401\)/)).toBeVisible()
  })

  await step("Fix key leads; Retry stays as the secondary way on", async () => {
    await expect(fix).toBeVisible()
    await expect(fix).toHaveClass(/bg-\(--color-accent\)/)
    await expect(page.getByRole("button", { name: "Retry" })).not.toHaveClass(/bg-\(--color-accent\)/)
  })

  await step("Fix key opens Settings → Model providers at the provider", async () => {
    await fix.click()
    await expect(settings).toBeVisible()
    await expect(providerPage).toBeVisible()
    await closeSettings()
  })

  await step("⌘↵ follows the primary button: it opens the same place", async () => {
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter")
    await expect(settings).toBeVisible()
    await expect(providerPage).toBeVisible()
    await closeSettings()
  })

  await step("the notice is still there after a reload, and still leads with Fix key", async () => {
    await page.reload({ waitUntil: "load" })
    await expect(page.getByRole("group", { name: "The run stopped" })).toBeVisible()
    await expect(page.getByText(/rejected the request — authentication failed \(HTTP 401\)/)).toBeVisible()
    await expect(fix).toBeVisible()
    await expect(fix).toHaveClass(/bg-\(--color-accent\)/)
  })
}
