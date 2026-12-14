// Unsent text in a session's composer shows as "Draft" on its sidebar row
// once the user moves to another session, and goes when the box is cleared.
// Feature notes: ../../features/composer-draft-mark.md
export default async function composerDraftMark({ page, expect, step, seedSession, open, phone, run }) {
  const alpha = `Alpha draft ${run}`
  const bravo = `Bravo draft ${run}`
  await seedSession(alpha)
  await seedSession(bravo)
  const list = page.getByRole("complementary").first()
  const box = page.getByRole("textbox", { name: "Message input" })
  const row = (title) => list.getByRole("button", { name: new RegExp(`^${title}`) })
  const toList = async () => {
    if (phone) await page.getByRole("button", { name: "Back to Sessions" }).click()
  }

  await step("open alpha and type without sending", async () => {
    await open("/")
    if (!phone) {
      const expand = list.getByRole("button", { name: "Expand workspace demo" })
      await expand.or(list.getByRole("button", { name: "Collapse workspace demo" })).first().waitFor()
      if (await expand.isVisible()) await expand.click()
    }
    await row(alpha).click()
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): ${alpha}`)).toBeVisible()
    await box.fill(`Also check the PATH for ${run}`)
  })

  await step("the open session shows no mark", async () => {
    if (phone) return
    await expect(row(alpha)).not.toHaveAccessibleName(/, draft:/)
  })

  await step("after moving to bravo, alpha's row says Draft", async () => {
    await toList()
    if (!phone) await row(bravo).click()
    await expect(row(alpha)).toHaveAccessibleName(new RegExp(`, draft: Also check the PATH for ${run}$`))
    await expect(row(alpha).locator("xpath=../..").getByText("Draft", { exact: true })).toBeVisible()
    await expect(row(bravo)).not.toHaveAccessibleName(/, draft:/)
  })

  await step("clearing the box removes the mark", async () => {
    await row(alpha).click()
    await expect(box).toHaveValue(`Also check the PATH for ${run}`)
    await box.fill("")
    await toList()
    if (!phone) await row(bravo).click()
    await expect(row(alpha)).not.toHaveAccessibleName(/, draft:/)
  })
}
