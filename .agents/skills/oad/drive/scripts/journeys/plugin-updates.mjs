// Settings → Plugins → Marketplace: an installed marketplace plugin says it
// updated itself, one whose update asks for more says what and offers
// Update, and the switch turns automatic updates off and on.
// Feature notes: ../../features/plugin-updates.md
import { mkdirSync, rmSync, writeFileSync } from "node:fs"

export default async function pluginUpdates({ page, expect, step, open, sandbox, api }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const market = await api("GET", "/plugins/marketplace")
  // The real marketplace list: the first two entries stand in as installed.
  const [first, second] = market.plugins
  expect(second, "the marketplace lists two plugins").toBeTruthy()
  const folders = [first, second].map((p) => `${sandbox}/config/plugins/${p.id}`)
  const rev = (c) => c.repeat(40)
  try {
    for (const [i, p] of [first, second].entries()) {
      mkdirSync(`${folders[i]}/skills/stand-in`, { recursive: true })
      writeFileSync(`${folders[i]}/plugin.json`, JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: p.id }))
      writeFileSync(`${folders[i]}/skills/stand-in/SKILL.md`, "---\nname: stand-in\ndescription: A stand-in.\n---\nBody\n")
    }
    const now = Math.floor(Date.now() / 1000)
    writeFileSync(`${sandbox}/config/plugin-installs.json`, JSON.stringify({
      schema_version: 1,
      plugins: {
        [first.id]: { source: first.source, rev: rev("a"), sha256: rev("b") + rev("b").slice(0, 24), marketplace: true, installed_at: now - 86400,
          pending: { rev: rev("c"), asks: ["network access to api.example.com"] } },
        [second.id]: { source: second.source, rev: rev("d"), sha256: rev("e") + rev("e").slice(0, 24), marketplace: true, installed_at: now - 86400,
          updated_at: now - 7200, previous_rev: rev("f"), auto_updated: true },
      },
    }))
    await api("POST", "/plugins/reload")

    await step("the marketplace says one plugin updated itself and one waits for an OK", async () => {
      await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).first().click()
      await dialog.getByRole("searchbox", { name: "Search settings" }).fill("marketplace")
      await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Marketplace/ }).first().click()
      const waiting = dialog.getByRole("listitem", { name: first.name })
      await expect(waiting.getByText("Update needs your OK. It asks for: network access to api.example.com.")).toBeVisible()
      await expect(waiting.getByRole("button", { name: `Update ${first.name}` })).toBeVisible()
      await waiting.scrollIntoViewIfNeeded()
      const updated = dialog.getByRole("listitem", { name: second.name })
      await expect(updated.getByText("Updated automatically to ddddddd · 2h ago")).toBeVisible()
      await expect(updated.getByText("Installed")).toBeVisible()
    })

    await step("the switch turns automatic updates off and back on", async () => {
      const toggle = dialog.getByRole("switch", { name: "Update plugins automatically" })
      await toggle.scrollIntoViewIfNeeded()
      await expect(toggle).toBeChecked()
      await toggle.click()
      await expect(toggle).not.toBeChecked()
      expect((await api("GET", "/plugins/updates")).auto).toBe(false)
      await toggle.click()
      await expect(toggle).toBeChecked()
      expect((await api("GET", "/plugins/updates")).auto).toBe(true)
    })
  } finally {
    for (const f of folders) rmSync(f, { recursive: true, force: true })
    rmSync(`${sandbox}/config/plugin-installs.json`, { force: true })
    await api("POST", "/plugins/reload")
  }
}
