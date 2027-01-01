// When the Settings chunk cannot load, Settings shows a contained error —
// "Couldn't show Settings" with Close and Retry — while the chat behind it
// keeps working; Escape leaves the error, reopening tries again, and with
// the network back Retry really loads Settings.
// Feature notes: ../../features/settings-blocked.md
export default async function settingsBlocked({ page, expect, step, open, run, seedSession, send, phone }) {
  const id = await seedSession(`Blocked ${run}`)
  const settingsChunk = "**/SettingsModal.tsx*"
  // A phone's Settings button sits on the Sessions screen, not the session
  // page; a desktop one is in the sidebar beside the chat.
  const toSettings = async () => {
    if (!(await page.getByRole("button", { name: "Settings", exact: true }).isVisible().catch(() => false))) {
      await page.getByRole("button", { name: "Back to Sessions" }).click()
    }
    await page.getByRole("button", { name: "Settings", exact: true }).click()
  }

  await step("the Settings chunk cannot load", async () => {
    // Blocked before the first load: the app's idle prefetch fails too, so
    // opening Settings is the first time it is asked for.
    await page.route(settingsChunk, (route) => route.abort())
    await open(`/${id}`)
    await expect(page.getByLabel("Transcript").getByText(`Blocked ${run}`).first()).toBeVisible()
  })

  await step("opening Settings shows a contained error, and the app is untouched", async () => {
    await toSettings()
    await expect(page.getByText("Couldn't show Settings")).toBeVisible()
    await expect(page.getByRole("button", { name: "Close", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible()
    // The app around it keeps running: a desktop keeps the chat in view, a
    // phone opened Settings from the Sessions screen, which stays listable.
    if (phone) {
      await expect(page.getByRole("button", { name: new RegExp(`Blocked ${run}`) }).first()).toBeVisible()
    } else {
      await expect(page.getByLabel("Transcript").getByText(`Blocked ${run}`).first()).toBeVisible()
    }
  })

  await step("a message sends and the reply arrives while the error is open", async () => {
    // A phone is on the Sessions screen with the error open; go back to the
    // chat — the error stays open over it.
    if (phone) {
      // The card covers the middle of the list, so tap the row's start, which
      // stays clear of it however many sessions are listed above.
      await page.getByRole("button", { name: new RegExp(`Blocked ${run}`) }).first().click({ position: { x: 12, y: 12 } })
      await expect(page.getByLabel("Transcript").getByText(`Blocked ${run}`).first()).toBeVisible()
    }
    await send(`Still working ${run}`)
    await expect(page.getByText(`Stub reply (chat): Still working ${run}`).first()).toBeVisible({ timeout: 20_000 })
  })

  await step("Escape closes the error, and reopening tries again", async () => {
    await page.keyboard.press("Escape")
    await expect(page.getByText("Couldn't show Settings")).toHaveCount(0)
    await toSettings()
    await expect(page.getByText("Couldn't show Settings")).toBeVisible()
  })

  await step("with the network back, Retry loads Settings", async () => {
    await page.unroute(settingsChunk)
    await page.getByRole("button", { name: "Retry", exact: true }).click()
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible()
  })
}
