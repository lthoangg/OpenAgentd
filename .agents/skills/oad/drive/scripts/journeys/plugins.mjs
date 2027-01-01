// Plugin API 1: the example plugin (release-notes) adds a settings page, a
// Review panel and (desktop) a palette command, and an edit shows on Reload
// without a restart.
// Feature notes: ../../features/plugins.md
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"

export default async function plugins({ page, expect, step, phone, open, newSessionInDemo, openInReviewPanel, run, sandbox, api }) {
  const folder = `${sandbox}/config/plugins/release-notes`
  const manifest = `${folder}/plugin.json`
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const panel = page.getByRole("complementary", { name: "Canvas" })
  const repo = `acme/${run}`

  await step("Reload in Settings → Plugins finds the new plugin and what it adds", async () => {
    // Fresh from the fixture each run: an earlier run renamed its panel.
    cpSync(`${process.env.ROOT}/appv3/crates/plugins/tests/fixtures/release-notes`, folder, { recursive: true, force: true })
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("plugins")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Plugin folders/ }).first().click()
    // A phone has no Reload (it cannot change a plugin folder): the computer rescans.
    if (phone) {
      await expect(dialog.getByRole("button", { name: "Reload" })).toHaveCount(0)
      await api("POST", "/plugins/reload")
      await page.reload()
      await page.getByRole("button", { name: "Settings", exact: true }).first().click()
      await dialog.getByRole("button", { name: /^Plugins/ }).first().click()
    } else {
      await dialog.getByRole("button", { name: "Reload" }).click()
    }
    const row = dialog.getByRole("listitem", { name: "release-notes" })
    await expect(row.getByText(/^(Failed|Blocked|Stopped)$/)).toHaveCount(0)
  })

  await step("its settings page saves a value, and a secret is never shown back", async () => {
    const row = dialog.getByRole("listitem", { name: "release-notes" })
    await row.getByRole("button").first().click()
    await expect(row.getByText(/1 command, 1 panel, settings$/)).toBeVisible()
    const form = row.getByRole("form", { name: "Settings of release-notes" })
    await form.getByLabel("Repository").fill(repo)
    await form.getByLabel("GitHub token").fill(`secret-${run}`)
    await form.getByRole("button", { name: "Save" }).click()
    await expect(page.getByRole("button", { name: "Saved", exact: true })).toBeVisible()
    await expect(form.getByLabel("GitHub token")).toHaveAttribute("placeholder", "Saved, type to replace")
    const saved = await api("GET", "/plugins/bundles/release-notes/settings")
    expect(saved.values.repo).toBe(repo)
    expect(JSON.stringify(saved)).not.toContain(`secret-${run}`)
    await page.keyboard.press("Escape")
  })

  await step("its panel opens in the canvas and calls the plugin's own tool", async () => {
    await newSessionInDemo()
    await openInReviewPanel("Release notes", (p) => p.locator('iframe[title="Release notes"]'))
    const frame = panel.frameLocator('iframe[title="Release notes"]')
    await expect(frame.getByText(`Release notes for ${repo} (short)`)).toBeVisible()
    await expect(panel.locator('iframe[title="Release notes"]')).toHaveAttribute("sandbox", "allow-scripts allow-forms")
  })

  if (!phone) {
    await step("the palette shows the command's key, a settings entry and the user's command files", async () => {
      await api("PUT", "/settings/keybindings", { bindings: [{ command: "plugin.release-notes.draft", key: "Mod+Alt+Shift+R" }] })
      mkdirSync(`${sandbox}/config/commands`, { recursive: true })
      writeFileSync(`${sandbox}/config/commands/notes-${run}.md`, "---\ndescription: Weekly notes\n---\nWrite the weekly notes.\n")
      await open("/")
      await newSessionInDemo()
      await page.getByRole("textbox", { name: "Message input" }).click()
      await page.keyboard.press("ControlOrMeta+k")
      const palette = page.getByRole("dialog", { name: "Command palette" })
      await palette.getByRole("combobox").fill("release")
      await expect(palette.getByRole("option", { name: /^Draft release notes/ })).toContainText(/R/)
      await expect(palette.getByRole("option", { name: /^Draft release notes/ }).locator("kbd")).toBeVisible()
      await palette.getByRole("combobox").fill("release-notes settings")
      await palette.getByRole("option", { name: /^release-notes settings/ }).click()
      await expect(dialog.getByRole("listitem", { name: "release-notes" })).toBeVisible()
      await page.keyboard.press("Escape")
      await page.getByRole("textbox", { name: "Message input" }).click()
      await page.keyboard.press("ControlOrMeta+k")
      await palette.getByRole("combobox").fill(`notes-${run}`)
      await palette.getByRole("option", { name: new RegExp(`^/notes-${run}`) }).click()
      await expect(page.getByRole("textbox", { name: "Message input" })).toContainText(`/notes-${run}`)
      await api("PUT", "/settings/keybindings", { bindings: [] })
    })

    await step("its palette command toasts, shows the panel and fills the composer", async () => {
      await page.getByRole("textbox", { name: "Message input" }).click()
      await page.keyboard.press("ControlOrMeta+k")
      const palette = page.getByRole("dialog", { name: "Command palette" })
      await palette.getByRole("combobox").fill("draft release")
      await palette.getByRole("option", { name: /^Draft release notes/ }).click()
      await expect(page.getByText(`Drafting notes for ${repo}`)).toBeVisible()
      await expect(page.getByRole("textbox", { name: "Message input" })).toContainText(`Draft the release notes for ${repo}`)
      await expect(panel.locator('iframe[title="Release notes"]')).toBeVisible()
    })
  }

  await step("an edited plugin shows its new panel title after Reload, with no restart", async () => {
    const title = `Notes ${run}`
    const m = JSON.parse(readFileSync(manifest, "utf8"))
    m.extensions["dev.openagentd"].contributes.panels[0].title = title
    writeFileSync(manifest, JSON.stringify(m, null, 2))
    await api("POST", "/plugins/reload")
    const c = await api("GET", "/plugins/contributions")
    expect(c.plugins.find((p) => p.plugin === "release-notes").panels[0].title).toBe(title)
    await openInReviewPanel(title, (p) => p.locator(`iframe[title="${title}"]`))
    await expect(panel.frameLocator(`iframe[title="${title}"]`).getByText(`Release notes for ${repo} (short)`)).toBeVisible()
  })

  const broken = `${sandbox}/config/plugins/broken-${run}`
  const toast = page.getByRole("status").filter({ hasText: "Some plugins are not running" })
  try {
    await step("a plugin folder that fails to load raises a toast at startup", async () => {
      // Leave the app first: an open page hears the reload, shows the toast
      // and marks it seen for this tab, so the next load would stay quiet.
      await page.goto("about:blank")
      mkdirSync(broken, { recursive: true })
      writeFileSync(`${broken}/plugin.json`, "{ not json")
      await api("POST", "/plugins/reload")
      await open("/")
      // The notice mounts after the idle prefetch, which a cold Vite server makes slow.
      await expect(toast.getByText("1 failed to load.")).toBeVisible({ timeout: 30_000 })
    })

    await step("the toast's button opens Plugins at the failed folder", async () => {
      await toast.getByRole("button", { name: "Open Plugins" }).click()
      await expect(dialog.getByRole("listitem", { name: `broken-${run}` })).toBeVisible()
    })
  } finally {
    rmSync(broken, { recursive: true, force: true })
    await api("POST", "/plugins/reload")
  }
}
