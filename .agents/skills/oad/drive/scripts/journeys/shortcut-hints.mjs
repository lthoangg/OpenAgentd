// Hovering a button that has a keyboard shortcut shows the key in its hint,
// "Name (⌘X)", spelled for the platform; a phone shows no hints at all.
// Feature notes: ../../features/shortcut-hints.md
export default async function shortcutHints({ page, expect, step, phone, run, newSessionInDemo, send }) {
  // Chromium on this machine: ⌘ on macOS, Ctrl elsewhere.
  const mac = await page.evaluate(() => /Mac/i.test(navigator.platform) && navigator.maxTouchPoints < 2)
  const key = (macKey, otherKey) => (mac ? macKey : otherKey)
  const tooltip = page.getByRole("tooltip")

  /** Hover `button` and return the hint that opens, or null when none does. */
  const hintOf = async (button) => {
    await page.mouse.move(0, 0)
    await expect(tooltip).toHaveCount(0)
    await button.hover()
    const shown = await tooltip.first().waitFor({ timeout: 1500 }).then(() => true, () => false)
    return shown ? (await tooltip.first().textContent())?.trim() : null
  }

  await step("a new session in demo", async () => {
    await newSessionInDemo()
  })

  if (phone) {
    await step("a phone shows no hint on a button with a key", async () => {
      await page.getByRole("textbox", { name: "Message input" }).fill(`hint ${run}`)
      await page.getByRole("button", { name: "Send message" }).hover()
      await page.waitForTimeout(800)
      await expect(tooltip).toHaveCount(0)
    })
    return
  }

  await step("the canvas toggle and Send name their keys", async () => {
    // Journeys before this one may have left files uncommitted in demo: the hint then counts them.
    const canvasHint = await hintOf(page.getByRole("button", { name: "Canvas", exact: true }))
    expect(canvasHint?.replace(/ · \d+ changed files?$/, "")).toBe(`Show canvas (${key("⌘D", "Ctrl+D")})`)
    await page.getByRole("textbox", { name: "Message input" }).fill(`hint ${run}`)
    const sendButton = page.getByRole("button", { name: "Send message" })
    await expect(sendButton).toHaveAttribute("aria-keyshortcuts", "Enter")
    expect(await hintOf(sendButton)).toBe(`Send message (${key("↵", "Enter")})`)
  })

  await step("the sidebar's buttons name theirs", async () => {
    const sidebar = page.getByRole("complementary").first()
    expect(await hintOf(sidebar.getByRole("button", { name: "New session", exact: true }))).toBe(`New session (${key("⌘N", "Ctrl+N")})`)
    expect(await hintOf(sidebar.getByRole("button", { name: "Settings", exact: true }))).toBe(`Settings (${key("⌘,", "Ctrl+,")})`)
  })

  await step("a reply still sends with the button", async () => {
    await send(`hint ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): hint ${run}`)).toBeVisible()
  })
}
