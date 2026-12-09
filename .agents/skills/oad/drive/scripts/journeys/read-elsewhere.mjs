// A session read on another device (a phone, another computer on the
// account, another browser) loses its Done mark here too: the server
// announces each seen report as `session_seen` on the global stream.
// Feature notes: ../../features/notify-seen.md
export default async function readElsewhere({ page, expect, step, seedSession, open, api, run, phone }) {
  const title = `Read elsewhere ${run}`
  const id = await seedSession(title)
  const list = page.getByRole("complementary").first()
  const row = () => list.getByRole("button", { name: title, exact: true })
  const unreadMark = () => list.getByRole("img", { name: "Unread session" })
  /** The demo group, expanded; it may already be. */
  const showDemo = async () => {
    // A phone's Chats lists demo as a group heading over its latest chats, with nothing to fold.
    if (phone) return list.getByRole("button", { name: "Actions for demo", exact: true }).waitFor()
    const expand = list.getByRole("button", { name: "Expand workspace demo" })
    await expand.or(list.getByRole("button", { name: "Collapse workspace demo" })).first().waitFor()
    if (await expand.isVisible()) await expand.click()
  }

  await step("the session is listed, nothing unread", async () => {
    await open("/")
    await showDemo()
    await expect(row()).toBeVisible()
    await expect(unreadMark()).toHaveCount(0)
  })

  await step("a turn ends while the session is not on screen: Done dot", async () => {
    await seedSession(`Again ${run}`, { session_id: id })
    await expect(unreadMark()).toHaveCount(1)
  })

  await step("another device reads it: the dot goes here too", async () => {
    // What a phone or another computer sends when the session is on its screen.
    await api("POST", `/agent/${id}/seen`)
    await expect(unreadMark()).toHaveCount(0)
  })

  await step("a reload keeps it read", async () => {
    await page.reload({ waitUntil: "load" })
    await showDemo()
    await expect(row()).toBeVisible()
    await expect(unreadMark()).toHaveCount(0)
  })
}
