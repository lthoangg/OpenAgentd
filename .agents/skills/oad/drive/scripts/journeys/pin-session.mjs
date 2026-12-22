// ⌘K → Pin session / Unpin session pins the session on show, as the sidebar row's Pin does.
// A pinned lead folds the agents it started under it, as in the session list.
// Feature notes: ../../features/pin-session.md

export default async function pinSession({ page, expect, step, seedSession, open, api, run, phone }) {
  const title = `Pin me ${run}`
  const id = await seedSession(title)
  const palette = page.getByRole("dialog", { name: "Command palette" })
  const pinned = page.getByRole("region", { name: "Pinned" })
  const pinnedAt = async () => (await api("GET", `/agent/sessions/${id}`)).pinned_at ?? null

  await step("a pinned lead shows its agent's chip and unfolds the agent", async () => {
    const task = `Pinned agent task ${run}`
    const lead = await seedSession(`Lead ${run} drive:team ${JSON.stringify({ message: task, fork: false })}`)
    await expect.poll(async () => (await api("GET", `/agent/sessions?parent=${lead}`)).data?.length ?? 0).toBe(1)
    await api("PATCH", `/agent/sessions/${lead}`, { pinned: true })
    await open("/")
    const chip = pinned.getByRole("button", { name: /^Show 1 agent of / })
    await expect(chip).toBeVisible()
    await chip.click()
    await expect(pinned.locator("[data-lead-agents]").getByRole("button").first()).toBeVisible()
    await api("PATCH", `/agent/sessions/${lead}`, { pinned: false })
  })

  await step("open the session", async () => {
    await open(`/${id}`)
    await expect(page.getByText(`Stub reply (chat): ${title}`)).toBeVisible()
  })

  if (phone) {
    // Phones have no palette keys; the sidebar row's long-press menu pins there.
    await step("on a phone the palette key opens nothing", async () => {
      await page.keyboard.press("ControlOrMeta+k")
      await expect(palette).toHaveCount(0)
    })
    return
  }

  await step("in the palette the arrows name the row they are on, and Enter presses a focused button", async () => {
    await page.getByRole("textbox", { name: "Message input" }).click()
    await page.keyboard.press("ControlOrMeta+k")
    const field = palette.getByRole("combobox", { name: /^Search commands/ })
    await expect(field).toBeFocused()
    await page.keyboard.type("open")
    await page.keyboard.press("ArrowDown")
    const row = palette.getByRole("option", { selected: true })
    await expect(row).toHaveCount(1)
    expect(await field.getAttribute("aria-activedescendant")).toBe(await row.getAttribute("id"))
    await page.keyboard.press("Tab")
    await expect(palette.getByRole("button", { name: "Clear" })).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(palette).toBeVisible()
    await expect(field).toHaveValue("")
    await expect(field).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(palette).toHaveCount(0)
  })

  await step("⌘K, type pin: Pin session pins it", async () => {
    await page.getByRole("textbox", { name: "Message input" }).click()
    await page.keyboard.press("ControlOrMeta+k")
    await expect(palette.getByRole("combobox", { name: /^Search commands/ })).toBeFocused()
    await page.keyboard.type("pin session")
    await expect(palette.getByRole("option", { name: /^Unpin session/ })).toHaveCount(0)
    await palette.getByRole("option", { name: /^Pin session/ }).click()
    await expect(palette).toHaveCount(0)
    await expect(pinned.getByText(title)).toBeVisible()
    await expect.poll(pinnedAt).not.toBeNull()
    // The query went to the palette, not the chat.
    await expect(page.getByRole("textbox", { name: "Message input" })).toHaveValue("")
  })

  await step("⌘K again now offers Unpin session, which unpins it", async () => {
    await page.keyboard.press("ControlOrMeta+k")
    await expect(palette.getByRole("combobox", { name: /^Search commands/ })).toBeFocused()
    await page.keyboard.type("pin session")
    await expect(palette.getByRole("option", { name: /^Pin session/ })).toHaveCount(0)
    await palette.getByRole("option", { name: /^Unpin session/ }).click()
    await expect(palette).toHaveCount(0)
    await expect(pinned.getByText(title)).toHaveCount(0)
    await expect.poll(pinnedAt).toBeNull()
  })
}
