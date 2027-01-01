// Settings → Plugins: a marketplace plugin installs from its dialog with no
// chat, a link opens the same dialog, a version that moved on is refused
// with a message, and Remove plugin removes it after a confirm. The plugin
// comes from a git repository in the sandbox, listed by a marketplace this
// journey serves itself, so nothing is fetched or counted outside:
//   DRIVE_SERVER_ENV="OPENAGENTD_MARKETPLACE_URL=http://127.0.0.1:8793/v1" drive.sh up
// Feature notes: ../../features/plugin-install.md
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"

const ROOT = new URL("../../../../../../", import.meta.url).pathname
// Where drive.sh built it.
const TARGET = process.env.CARGO_TARGET_DIR ?? `${ROOT}appv3/target`
const AGENTD = [`${TARGET}/debug/agentd`, `${TARGET}/release/agentd`].find(existsSync)
const PORT = Number(process.env.PLUGIN_MARKET_PORT ?? 8793)
const ID = "drive-notes"
const NAME = "Drive notes"

export default async function pluginInstall({ page, expect, step, open, sandbox, api, run }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const repo = `${sandbox}/market-repo-${run}`
  const folder = `${sandbox}/config/plugins/${ID}`
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim()
  let list = { version: 1, plugins: [] }
  const market = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/v1/plugins") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify(list))
    } else {
      res.writeHead(204)
      res.end()
    }
  })

  /** Commits the plugin, with `note` in its skill, and lists that commit. */
  const publish = (note) => {
    mkdirSync(`${repo}/plugin/skills/notes`, { recursive: true })
    writeFileSync(`${repo}/plugin/plugin.json`, JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name: ID }))
    writeFileSync(`${repo}/plugin/skills/notes/SKILL.md`, `---\nname: notes\ndescription: Notes for ${run}.\n---\n${note}\n`)
    git("add", "-A")
    git("-c", "user.name=drive", "-c", "user.email=drive@example.com", "commit", "-q", "-m", note)
    const out = execFileSync(AGENTD, ["plugin", "check", `${repo}/plugin`], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: `${sandbox}/home`, NO_COLOR: "1" } })
    const sha256 = out.split("\n").find((l) => l.includes("sha256 (marketplace)")).trim().split(" ").pop()
    const rev = git("rev-parse", "HEAD")
    list = { version: 1, plugins: [{ id: ID, name: NAME, description: `Notes for ${run}.`, author: "Drive", source: `file://${repo}`, path: "plugin", rev, sha256, adds: { skills: 1, permissions: [] } }] }
    return rev
  }

  const openMarketplace = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).first().click()
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("marketplace")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: /^Marketplace/ }).first().click()
  }
  const install = page.getByRole("dialog", { name: `Install ${NAME}?` })

  await new Promise((resolve) => market.listen(PORT, "127.0.0.1", resolve))
  try {
    let rev
    await step("precondition: the server reads this journey's marketplace", async () => {
      expect(AGENTD, "the drive built agentd").toBeTruthy()
      mkdirSync(repo, { recursive: true })
      git("init", "-q")
      rev = publish("first")
      const served = await api("GET", "/plugins/marketplace?refresh=1")
      expect(served.plugins.map((p) => p.id), `start the drive with DRIVE_SERVER_ENV="OPENAGENTD_MARKETPLACE_URL=http://127.0.0.1:${PORT}/v1"`).toEqual([ID])
    })

    await step("a link opens the plugin's install dialog, and installs nothing", async () => {
      await open(`/settings/plugins?install=${ID}`)
      await expect(install).toBeVisible()
      await expect(install.getByText(`Pinned to commit ${rev.slice(0, 7)}, files checked by fingerprint`)).toBeVisible()
      await install.getByRole("button", { name: "Cancel" }).click()
      await expect(install).toBeHidden()
      expect(existsSync(folder)).toBe(false)
    })

    await step("Add shows what the plugin adds and the commit it is pinned to", async () => {
      await open("/")
      await openMarketplace()
      await dialog.getByRole("button", { name: `Add ${NAME}` }).click()
      await expect(install.getByText("Adds 1 skill. Asks for no permissions.")).toBeVisible()
      await expect(install.getByText(`Pinned to commit ${rev.slice(0, 7)}, files checked by fingerprint`)).toBeVisible()
      await expect(install.getByRole("button", { name: "Set up with an agent instead" })).toBeVisible()
    })

    await step("a version that moved on meanwhile is refused, and the dialog shows the new one", async () => {
      rev = publish("second")
      await api("GET", "/plugins/marketplace?refresh=1")
      await install.getByRole("button", { name: "Install plugin" }).click()
      await expect(install.getByRole("alert")).toHaveText(`The marketplace has a newer version of ${NAME}. Check what it adds again.`)
      await expect(install.getByText(`Pinned to commit ${rev.slice(0, 7)}, files checked by fingerprint`)).toBeVisible()
      expect(existsSync(folder)).toBe(false)
    })

    await step("Install plugin installs it: the row says Installed", async () => {
      await install.getByRole("button", { name: "Install plugin" }).click()
      await expect(install).toBeHidden()
      await expect(page.getByText(`Installed ${NAME}`)).toBeVisible()
      await expect(dialog.getByRole("listitem", { name: NAME }).getByText("Installed")).toBeVisible()
      expect(existsSync(`${folder}/skills/notes/SKILL.md`)).toBe(true)
      expect((await api("GET", "/plugins")).bundles.map((b) => b.name)).toContain(ID)
    })

    await step("Remove plugin asks first, then removes it and the marketplace offers Add again", async () => {
      const row = dialog.getByRole("listitem", { name: ID })
      await row.scrollIntoViewIfNeeded()
      await row.getByRole("button").first().click()
      await row.getByRole("button", { name: `Remove ${ID}` }).click()
      const confirm = page.getByRole("dialog", { name: `Remove ${ID}?` })
      await expect(confirm.getByText("Deletes its folder. Its data folder is kept, so installing it again brings its settings back.")).toBeVisible()
      await confirm.getByRole("button", { name: "Remove plugin" }).click()
      await expect(confirm).toBeHidden()
      await expect(page.getByText(`Removed ${ID}`)).toBeVisible()
      await expect(dialog.getByRole("listitem", { name: ID })).toHaveCount(0)
      await expect(dialog.getByRole("button", { name: `Add ${NAME}` })).toBeVisible()
      expect(existsSync(folder)).toBe(false)
    })
  } finally {
    market.close()
    rmSync(folder, { recursive: true, force: true })
    rmSync(`${sandbox}/config/plugin-installs.json`, { force: true })
    rmSync(repo, { recursive: true, force: true })
    await api("POST", "/plugins/reload")
  }
}
