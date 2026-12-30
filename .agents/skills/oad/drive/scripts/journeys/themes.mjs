// Settings → Appearance: a theme from a plugin and one from the themes
// folder; the dark theme shows only in dark mode, the user's mode decides,
// a theme's gradient wash comes with it (only Moss, which has none, shows
// none), Harbor's wash drifts because its file says so (still under Reduce
// motion), and a reload keeps it all from the first frame.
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
    effects: { wash: { stops: [[66, 133, 244], [52, 168, 83]], strength: 1, drift: true } },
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
    // Typing narrows the list to the themes that match.
    await page.getByRole("combobox", { name: "Search dark themes" }).fill("harbor")
    await expect(page.getByRole("option", { name: "Moss · You" })).toHaveCount(0)
    await page.getByRole("option", { name: "Harbor night · harbor-themes" }).click()
    await page.getByRole("button", { name: "Light theme" }).click()
    await expect(page.getByRole("option", { name: "Harbor night · harbor-themes" })).toHaveCount(0)
    await page.getByRole("option", { name: "Moss · You" }).click()
  })

  if (!phone) await step("Tab closes the search without taking focus out of Settings", async () => {
    const picker = page.getByRole("button", { name: "Dark theme" })
    const search = page.getByRole("combobox", { name: "Search dark themes" })
    await picker.focus()
    for (const key of ["Tab", "Shift+Tab"]) {
      await page.keyboard.press("Enter")
      await expect(search).toBeFocused()
      await page.keyboard.press(key)
      await expect(picker).toHaveAttribute("aria-expanded", "false")
      await expect(picker).toBeFocused()
    }
  })

  await step("in dark mode the dark theme's colours show; in light mode the light theme's", async () => {
    await mode("Dark").click()
    await expect.poll(bgPage).toBe("#0d1522")
    await mode("Light").click()
    await expect.poll(bgPage).toBe("#f1f4ec")
  })

  const washed = () => page.evaluate(() => "themeWash" in document.documentElement.dataset)
  await step("a theme's gradient wash comes with it, with no switch to turn on", async () => {
    // Light mode is on Moss, which has no wash.
    await expect.poll(washed).toBe(false)
    await mode("Dark").click()
    await expect.poll(washed).toBe(true)
    await expect(page.getByRole("switch", { name: "Gradient wash" })).toHaveCount(0)
  })

  // The stage and Settings' nav are washed surfaces; read their drift in one frame.
  const drift = () => page.evaluate(() => [...document.querySelectorAll("[data-stage], [data-settings-nav], [data-phone-stack-page], [data-sidebar-page]")]
    .map((el) => el.getAnimations().find((a) => a.animationName === "oa-wash-drift"))
    .map((a) => (a ? Math.round(Number(a.currentTime) / 100) : null)))
  await step("Harbor's wash drifts because its file says so, every panel in step; Reduce motion stills it", async () => {
    await expect.poll(() => page.evaluate(() => "themeDrift" in document.documentElement.dataset)).toBe(true)
    // Journeys run with Reduce motion on (journeys.mjs); drift needs it off.
    await page.emulateMedia({ reducedMotion: "no-preference" })
    // A panel opened mid-cycle (Settings) shares the phase of the ones behind it.
    await expect.poll(async () => {
      const phases = (await drift()).filter((p) => p !== null)
      return phases.length > 0 && phases.every((p) => p === phases[0])
    }).toBe(true)
    await page.emulateMedia({ reducedMotion: "reduce" })
    await expect.poll(async () => (await drift()).every((p) => p === null)).toBe(true)
    // Moss (light) has no wash, so nothing drifts.
    await mode("Light").click()
    await expect.poll(() => page.evaluate(() => "themeDrift" in document.documentElement.dataset)).toBe(false)
    await mode("Dark").click()
  })

  await step("the wash lies once behind a new chat: its composer adds no second layer", async () => {
    if (phone) {
      await page.getByRole("button", { name: "Done" }).click()
      await page.getByRole("button", { name: "New session" }).click()
    } else {
      await page.keyboard.press("Escape")
    }
    await expect(page.getByRole("dialog")).toHaveCount(0)
    const layers = () => page.evaluate(() => [...document.querySelectorAll("[data-focus-region='composer']")].map((el) => getComputedStyle(el).backgroundImage !== "none"))
    // A docked composer paints its own page colour, so it carries the wash; the
    // inline one is see-through over the washed chat and must not.
    await expect.poll(async () => (await layers()).length).toBeGreaterThan(0)
    const docked = await page.evaluate(() => [...document.querySelectorAll("[data-focus-region='composer']")].map((el) => el.hasAttribute("data-composer-dock")))
    expect(await layers()).toEqual(docked)
  })

  if (phone) await step("the wash lies once on Sessions too: no see-through box paints it again", async () => {
    await page.getByRole("button", { name: "Back to Sessions" }).click()
    const twice = () => page.evaluate(() => [...document.querySelectorAll("[data-sidebar-page], [data-sidebar-page] *")]
      .filter((el) => { const s = getComputedStyle(el); return s.backgroundImage.includes("gradient") && s.backgroundColor === "rgba(0, 0, 0, 0)" })
      .map((el) => el.outerHTML.slice(0, 120)))
    await expect(page.locator("[data-sidebar-page]")).toBeVisible()
    expect(await twice()).toEqual([])
  })

  // Picked in this page's life, so no reload has started following it yet.
  await step("turning the plugin off puts Paper back for its mode; the other mode keeps its theme", async () => {
    await openAppearance()
    const dialog = page.getByRole("dialog").first()
    // On a phone the search is on Settings' first page.
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("plugins")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Plugin folders/ }).first().click()
    await dialog.getByRole("switch", { name: "Enable harbor-themes" }).click()
    await expect.poll(bgPage).not.toBe("#0d1522")
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("oa.customTheme.v1") ?? "{}").dark ?? null)).toBe(null)
    await dialog.getByRole("switch", { name: "Enable harbor-themes" }).click()
    await expect(dialog.getByRole("switch", { name: "Enable harbor-themes" })).toBeChecked()
    await openAppearance()
    await mode("Light").click()
    await expect.poll(bgPage).toBe("#f1f4ec")
    // Turned back on, it is offered again but not picked again by itself.
    await page.getByRole("button", { name: "Dark theme" }).click()
    await page.getByRole("option", { name: "Harbor night · harbor-themes" }).click()
    await mode("Dark").click()
    await expect.poll(bgPage).toBe("#0d1522")
  })

  await step("a reload keeps the theme from the first frame", async () => {
    await page.reload()
    await expect.poll(bgPage).toBe("#0d1522")
    await expect.poll(washed).toBe(true)
    await expect.poll(() => page.evaluate(() => "themeDrift" in document.documentElement.dataset)).toBe(true)
  })

  await step("Paper puts the app's own colours back", async () => {
    await openAppearance()
    await page.getByRole("button", { name: "Dark theme" }).click()
    await page.getByRole("option", { name: "Paper · built in" }).click()
    // The first list closes before the second opens.
    await expect(page.getByRole("option")).toHaveCount(0)
    await page.getByRole("button", { name: "Light theme" }).click()
    await page.getByRole("option", { name: "Paper · built in" }).click()
    await expect.poll(bgPage).not.toBe("#0d1522")
    await mode("System").click()
  })
}
