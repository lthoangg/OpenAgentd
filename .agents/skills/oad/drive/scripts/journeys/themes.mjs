// Settings → Appearance: a theme from a plugin and one from the themes
// folder; the dark theme shows only in dark mode, the user's mode decides,
// the gradient wash is off until turned on, and a reload keeps it all.
// Feature notes: ../../features/themes.md
import { mkdirSync, writeFileSync } from "node:fs"

export default async function themes({ page, expect, step, phone, open, sandbox, api }) {
  const plugin = `${sandbox}/config/plugins/harbor-themes`
  mkdirSync(`${plugin}/dev.openagentd/themes`, { recursive: true })
  writeFileSync(`${plugin}/plugin.json`, JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: "harbor-themes",
    extensions: { "dev.openagentd": { api: 2, contributes: { themes: [{ id: "night", path: "themes/night.json" }] } } },
  }))
  writeFileSync(`${plugin}/dev.openagentd/themes/night.json`, JSON.stringify({
    schema_version: 1,
    name: "Harbor night",
    dark: { "--bg-page": "#0D1522", "--bg-stage": "#0A101A", "--color-text": "#E6EDF7" },
    effects: { wash: { stops: [[66, 133, 244], [52, 168, 83]], strength: 1 } },
  }))
  mkdirSync(`${sandbox}/config/themes`, { recursive: true })
  writeFileSync(`${sandbox}/config/themes/moss.json`, JSON.stringify({ name: "Moss", light: { "--bg-page": "#F1F4EC" }, dark: { "--bg-page": "#10140F" } }))
  await api("POST", "/plugins/reload")

  const bgPage = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg-page").trim().toLowerCase())
  const openAppearance = async () => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).first().click()
    await page.getByRole("button", { name: /^Appearance/ }).first().click()
    await expect(page.getByRole("heading", { name: "Appearance" }).first()).toBeAttached()
  }
  const mode = (name) => page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name, exact: true })

  await step("Appearance lists the plugin's and the folder's themes for the mode they cover", async () => {
    await openAppearance()
    await page.getByRole("button", { name: "Dark theme" }).click()
    await expect(page.getByRole("option", { name: "Harbor night · harbor-themes" })).toBeVisible()
    await expect(page.getByRole("option", { name: "Moss · You" })).toBeVisible()
    await page.getByRole("option", { name: "Harbor night · harbor-themes" }).click()
    await page.getByRole("button", { name: "Light theme" }).click()
    await expect(page.getByRole("option", { name: "Harbor night · harbor-themes" })).toHaveCount(0)
    await page.getByRole("option", { name: "Moss · You" }).click()
  })

  await step("in dark mode the dark theme's colours show; in light mode the light theme's", async () => {
    await mode("Dark").click()
    await expect.poll(bgPage).toBe("#0d1522")
    await mode("Light").click()
    await expect.poll(bgPage).toBe("#f1f4ec")
  })

  await step("the gradient wash is off until turned on", async () => {
    await mode("Dark").click()
    const wash = page.getByRole("switch", { name: "Gradient wash" })
    await expect(wash).not.toBeChecked()
    await expect.poll(() => page.evaluate(() => "themeWash" in document.documentElement.dataset)).toBe(false)
    await wash.click()
    await expect.poll(() => page.evaluate(() => "themeWash" in document.documentElement.dataset)).toBe(true)
  })

  await step("a reload keeps the theme from the first frame", async () => {
    await page.reload()
    await expect.poll(bgPage).toBe("#0d1522")
  })

  await step("Paper puts the app's own colours back", async () => {
    await openAppearance()
    await page.getByRole("button", { name: "Dark theme" }).click()
    await page.getByRole("option", { name: "Paper (built in)" }).click()
    // The first list closes before the second opens.
    await expect(page.getByRole("option")).toHaveCount(0)
    await page.getByRole("button", { name: "Light theme" }).click()
    await page.getByRole("option", { name: "Paper (built in)" }).click()
    await expect.poll(bgPage).not.toBe("#0d1522")
    await mode("System").click()
  })
}
