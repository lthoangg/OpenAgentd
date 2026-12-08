// The sidebar's pages, Extensions split by kind under its heading; find a
// setting by search, change it, and see it kept. Screens also go to
// STAGE_SHOTS/5.1 in both themes.
// Feature notes: ../../features/settings.md
import { mkdirSync } from "node:fs"

const SHOTS = process.env.STAGE_SHOTS
const PAGES = ["General", "Models & keys", "Agent", "Devices", "Skills", "Connectors", "About"]

export default async function settings({ page, expect, step, open, phone }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const width = phone ? 390 : 1440
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  const shot = async (name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/5.1`, { recursive: true })
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${SHOTS}/5.1/${name}-${width}-${theme}.png` })
    }
    await page.emulateMedia({ colorScheme: null })
  }
  // A page's row: on a phone the list's button, on a desktop the sidebar's.
  const pageRow = (name) => dialog.getByRole("button", { name: new RegExp(`^${name.replace(/[&]/g, "\\$&")}\\b`) }).first()
  const openSettings = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await expect(dialog.getByRole("searchbox", { name: "Search settings" })).toBeVisible()
  }

  await step("open Settings: the pages, Extensions by kind under its heading, About last", async () => {
    await open("/")
    await openSettings()
    for (const name of PAGES) await expect(pageRow(name)).toBeVisible()
    await expect(dialog.getByText("Extensions", { exact: true }).first()).toBeVisible()
    for (const old of ["Extensions", "Tools", "Memory", "Blocked files", "Secrets"]) {
      await expect(dialog.getByRole("button", { name: old, exact: true })).toHaveCount(0)
    }
    await shot("index")
  })

  await step("Skills: its own page with no filter, and adding is done in chat", async () => {
    await pageRow("Skills").click()
    await expect(dialog.getByRole("heading", { name: "Skills", level: 1 })).toBeVisible()
    await expect(dialog.getByRole("radiogroup", { name: "Show" })).toHaveCount(0)
    await expect(dialog.getByText(/To add one, ask in any chat/)).toBeVisible()
    await shot("skills")
  })

  await step("Agent: rows open Tools and come back to Agent; no Blocked files row", async () => {
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
    await pageRow("Agent").click()
    await expect(dialog.getByRole("heading", { name: "Agent", level: 1 })).toBeVisible()
    await expect(dialog.getByRole("button", { name: /^Tools\b/ })).toBeVisible()
    // The path denylist is gone, and with it its page.
    await expect(dialog.getByRole("button", { name: /^Blocked files\b/ })).toHaveCount(0)
    await shot("agent")
    await dialog.getByRole("button", { name: /^Tools\b/ }).click()
    await expect(dialog.getByRole("heading", { name: "Tools", level: 1 })).toBeVisible()
    await dialog.getByRole("button", { name: "Back to Agent" }).filter({ visible: true }).click()
    await expect(dialog.getByRole("heading", { name: "Agent", level: 1 })).toBeVisible()
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
  })

  await step("Models & keys lists the providers and no keys given to the agent", async () => {
    await pageRow("Models & keys").click()
    await expect(dialog.getByRole("heading", { name: "Models & keys", level: 1 })).toBeVisible()
    await expect(dialog.getByRole("heading", { name: "Providers", level: 2 })).toBeVisible({ timeout: 15_000 })
    // The `secret` tool is gone, and with it the list of keys it saved.
    await expect(dialog.getByRole("heading", { name: "Keys the agent uses" })).toHaveCount(0)
    await shot("models")
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
  })

  await step("search lands on the setting it names", async () => {
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("text size")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: "Text size, in General" }).click()
    await expect(dialog.getByRole("heading", { name: "General", level: 1 })).toBeVisible()
    await expect(dialog.getByRole("radiogroup", { name: "Text size" })).toBeVisible()
  })

  await step("change the text size and the theme", async () => {
    const textPx = () => dialog.getByRole("radio", { name: "Large" }).evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    const before = await textPx()
    await dialog.getByRole("radiogroup", { name: "Text size" }).getByRole("radio", { name: "Large" }).click()
    await expect(dialog.getByRole("radiogroup", { name: "Text size" }).getByRole("radio", { name: "Large" })).toBeChecked()
    await dialog.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" }).click()
    await expect(page.locator("html")).toHaveClass(/(^| )dark( |$)/)
    await expect(page.locator("html")).toHaveAttribute("data-text-size", "large")
    expect(await textPx()).toBeGreaterThan(before) // the text a user reads grew
  })

  await step("both are kept after a reload", async () => {
    await page.reload({ waitUntil: "load" })
    await expect(page.locator("html")).toHaveClass(/(^| )dark( |$)/)
    await openSettings()
    if (phone) await dialog.getByRole("button", { name: "General", exact: true }).click()
    await expect(dialog.getByRole("radiogroup", { name: "Text size" }).getByRole("radio", { name: "Large" })).toBeChecked()
    await expect(dialog.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" })).toBeChecked()
  })
}
