// The connection strip appears once the server cannot be reached and leaves
// within a few seconds of the network coming back, with no Retry and no
// reload (a phone strip has no Reconnect).
// Feature notes: ../../features/connection-strip.md
export default async function connectionStrip({ page, expect, step, open, run, seedSession }) {
  const id = await seedSession(`Strip ${run}`)
  const strip = page.locator("[data-problem-strip]")

  await step("the network drops and the strip says the server cannot be reached", async () => {
    await open(`/${id}`)
    await expect(page.getByLabel("Transcript").getByText(`Strip ${run}`).first()).toBeVisible()
    await expect(strip).toHaveCount(0)
    // The app loads its other screens while idle after it starts (within
    // ~2 s); a network that drops before they are in ends in the error
    // screen, not the strip. Nothing on the page says when they are done.
    await page.waitForTimeout(5_000)
    await page.context().setOffline(true)
    await expect(strip).toBeVisible({ timeout: 15_000 })
    await expect(strip).toHaveText(/offline|Can't reach|Lost the connection|stopped/i)
  })

  await step("the network returns and the strip leaves on its own within seconds", async () => {
    await page.context().setOffline(false)
    await expect(strip).toHaveCount(0, { timeout: 8_000 })
  })
}
