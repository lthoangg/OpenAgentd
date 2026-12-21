// Settings → Keyboard shortcuts: a recorded key replaces the default and
// works at once, a plugin's default shortcut runs its command, typing in the
// composer is never taken, and Reset goes back to the default.
// Feature notes: ../../features/keymap.md
import { mkdirSync, writeFileSync } from "node:fs"

export default async function keymap({ page, expect, step, phone, open, newSessionInDemo, sandbox, api, run }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const dashboardHeading = page.getByRole("heading", { name: "Dashboard", exact: true })
  const dir = `${sandbox}/config/plugins/key-demo`
  mkdirSync(`${dir}/dev.openagentd`, { recursive: true })
  writeFileSync(`${dir}/plugin.json`, JSON.stringify({
    $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    name: "key-demo",
    extensions: { "dev.openagentd": { api: 2, contributes: {
      commands: [{ id: "ping", title: "Ping the demo", run: "ping" }],
      keybindings: [{ command: "ping", key: "Mod+Alt+P" }],
    } } },
  }))
  writeFileSync(`${dir}/dev.openagentd/plugin.ts`, `export default { commands: { ping(ctx) { ctx.toast("Pinged ${run}", "success"); return { ok: true } } } }\n`)
  await api("POST", "/plugins/reload")
  await api("PUT", "/settings/keybindings", { bindings: [] })
  // The keymap outlives this journey: put it back even when a step fails.
  try {
    await drive()
  } finally {
    await api("PUT", "/settings/keybindings", { bindings: [] })
  }

  async function drive() {
  const openPage = async () => {
    if (phone) {
      await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).first().click()
      // A touch phone lists Keyboard shortcuts once a hardware keyboard is used.
      await expect(page.getByRole("button", { name: /^Keyboard shortcuts/ })).toHaveCount(0)
      await page.keyboard.press("Tab")
      await page.getByRole("button", { name: /^Keyboard shortcuts/ }).first().click()
    } else {
      await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      await dialog.getByRole("searchbox", { name: "Search settings" }).fill("keyboard")
      await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Keyboard shortcuts/ }).first().click()
    }
    await expect(page.getByRole("heading", { name: "Keyboard shortcuts" }).first()).toBeAttached()
  }

  await step("Settings → Keyboard shortcuts lists the app's keys and the plugin's command with its default", async () => {
    await openPage()
    await expect(page.getByText("Dashboard and the last session", { exact: true })).toBeVisible()
    await expect(page.getByText("Ping the demo (key-demo)", { exact: true })).toBeVisible()
  })

  if (phone) return

  await step("Escape stops the recorder and leaves Settings open", async () => {
    await page.getByRole("button", { name: "Change the shortcut for Dashboard and the last session" }).click()
    await expect(page.getByRole("button", { name: "Press the new keys for Dashboard and the last session" })).toBeVisible()
    await expect(page.getByRole("status").filter({ hasText: "Press the new keys for Dashboard and the last session, or Escape to cancel." })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("button", { name: "Change the shortcut for Dashboard and the last session" })).toBeVisible()
    await expect(dialog).toBeVisible()
  })

  await step("a copy or paste key is refused, and the recorder says so", async () => {
    await page.getByRole("button", { name: "Change the shortcut for Dashboard and the last session" }).click()
    await page.keyboard.press("ControlOrMeta+v")
    await expect(page.getByRole("status").filter({ hasText: "That key is kept for copy, paste, undo and quit." })).toBeVisible()
    await page.keyboard.press("Escape")
    expect((await api("GET", "/settings/keybindings")).bindings).toEqual([])
  })

  await step("a recorded key replaces the default and is saved on the server", async () => {
    await page.getByRole("button", { name: "Change the shortcut for Dashboard and the last session" }).click()
    await page.keyboard.press("ControlOrMeta+Shift+Y")
    await expect(page.getByRole("button", { name: "Reset Dashboard and the last session" })).toBeVisible()
    const saved = await api("GET", "/settings/keybindings")
    expect(saved.bindings).toEqual([{ command: "app.dashboardToggle", key: "Mod+Shift+Y" }])
  })

  await step("the new key opens the Dashboard and the old one no longer does", async () => {
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    // From a new session (a restored route could be the Dashboard already).
    await newSessionInDemo()
    await expect(dashboardHeading).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+e")
    await expect(dashboardHeading).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+Shift+Y")
    await expect(dashboardHeading).toBeVisible()
  })

  await step("the plugin's default shortcut runs its command", async () => {
    // Plugin keys work once the plugin's commands have loaded from the
    // server, a moment after the page: press again until they have.
    await expect(async () => {
      await page.keyboard.press("ControlOrMeta+Alt+P")
      await expect(page.getByText(`Pinged ${run}`).first()).toBeVisible({ timeout: 1000 })
    }).toPass({ timeout: 10_000 })
  })

  await step("typing in the composer is never taken by a shortcut", async () => {
    await page.keyboard.press("ControlOrMeta+Shift+Y")
    await expect(dashboardHeading).toHaveCount(0)
    const input = page.getByRole("textbox", { name: "Message input" })
    await input.click()
    await page.keyboard.type(`Yes PING ${run}`)
    await expect(input).toContainText(`Yes PING ${run}`)
    await expect(dashboardHeading).toHaveCount(0)
  })

  await step("Reset puts the default back", async () => {
    await openPage()
    await page.getByRole("button", { name: "Reset Dashboard and the last session" }).click()
    await expect(page.getByRole("button", { name: "Reset Dashboard and the last session" })).toHaveCount(0)
    const saved = await api("GET", "/settings/keybindings")
    expect(saved.bindings).toEqual([])
  })

  await step("a plugin command takes a recorded key, and its default stops working", async () => {
    await page.getByRole("button", { name: "Change the shortcut for Ping the demo (key-demo)" }).click()
    await page.keyboard.press("ControlOrMeta+Alt+K")
    await expect(page.getByRole("button", { name: "Reset Ping the demo (key-demo)" })).toBeVisible()
    expect((await api("GET", "/settings/keybindings")).bindings).toEqual([{ command: "plugin.key-demo.ping", key: "Mod+Alt+K" }])
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    const toasts = page.getByText(`Pinged ${run}`)
    await expect(toasts).toHaveCount(0, { timeout: 10_000 })
    await page.keyboard.press("ControlOrMeta+Alt+P")
    await page.waitForTimeout(1000)
    await expect(toasts).toHaveCount(0)
    await page.keyboard.press("ControlOrMeta+Alt+K")
    await expect(toasts.first()).toBeVisible()
  })
  }
}
