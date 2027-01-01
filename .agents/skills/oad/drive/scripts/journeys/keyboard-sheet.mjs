// The ⌘/ sheet (redesign 6.2, gallery page 7): grouped App, Chat, Canvas,
// Moving around, Terminal; ⌘J sits under Moving around; the composer's yes
// keys under Chat. A phone with a keyboard gets the same, whole sheet.
// Screens also go to STAGE_SHOTS/6.2 in both themes.
// Feature notes: ../../features/keyboard-sheet.md
import { mkdirSync } from "node:fs"

const SHOTS = process.env.STAGE_SHOTS

export default async function keyboardSheet({ page, expect, step, open, phone, newSessionInDemo }) {
  const width = phone ? 390 : 1440
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  const shot = async (name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/6.2`, { recursive: true })
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${SHOTS}/6.2/${name}-${width}-${theme}.png` })
    }
    await page.emulateMedia({ colorScheme: null })
  }

  await step("a new session names the keys under the composer on a desktop, and nothing on a phone", async () => {
    await newSessionInDemo()
    const line = page.getByText("all shortcuts")
    if (phone) await expect(line).toHaveCount(0)
    else await expect(line).toBeVisible()
  })

  await step("⌘/ opens the sheet, grouped by the Stage's areas", async () => {
    await open("/")
    // A desktop "/" can reopen the last chat, which takes focus as it
    // lands: wait for the address to stop moving before the key.
    let url = ""
    await expect.poll(async () => {
      const now = page.url()
      const same = now === url
      url = now
      await page.waitForTimeout(300)
      return same
    }).toBe(true)
    await page.keyboard.press("ControlOrMeta+/")
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" })
    await expect(sheet).toBeVisible()
    const titles = await sheet.locator("section h2").allTextContents()
    expect(titles.slice(0, 5)).toEqual(["App", "Session", "Canvas", "Moving around", "Terminal"])
    await shot("sheet")
  })

  await step("⌘J sits under Moving around, the yes keys under Session", async () => {
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" })
    const section = (title) => sheet.locator("section").filter({ has: page.getByRole("heading", { name: title, exact: true }) })
    await expect(section("Moving around").getByText("Next session that needs you")).toBeVisible()
    await expect(section("App").getByText("Next session that needs you")).toHaveCount(0)
    await expect(section("Session").getByText("Approve or answer")).toBeVisible()
    await expect(section("Canvas").getByText("Comment on an element (toggle)")).toBeVisible()
    if (!phone) {
      await sheet.getByRole("searchbox", { name: "Search shortcuts" }).or(sheet.getByLabel("Search shortcuts")).first().fill("needs you")
      await expect(section("Moving around").getByText("Next session that needs you")).toBeVisible()
      await shot("search")
    } else {
      await section("Moving around").scrollIntoViewIfNeeded()
      await shot("moving-around")
    }
    await page.keyboard.press("Escape")
    await expect(sheet).toHaveCount(0)
  })

  await step("once the sheet has been opened, a new session no longer names the keys", async () => {
    if (phone) return
    await newSessionInDemo()
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible()
    await expect(page.getByText("all shortcuts")).toHaveCount(0)
  })
}
