// Every page a row under its heading (General, Agent, Remote control,
// Extensions), About last; find a setting by search, change it, and see it
// kept. Screens also go to
// STAGE_SHOTS/5.1 in both themes.
// Feature notes: ../../features/settings.md
import { mkdirSync } from "node:fs"

const SHOTS = process.env.STAGE_SHOTS
const PAGES = ["Appearance", "Session view", "Model providers", "Agents", "Tools", "Web search", "Memory", "Sessions", "Workspaces", "Local servers", "Skills", "Connectors", "About"]
const HEADINGS = ["General", "Agent", "Remote control", "Extensions"]

export default async function settings({ page, expect, step, open, phone, api }) {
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
  const pageRow = (name) => dialog.getByRole("button", { name: new RegExp(`^${name.replace(/[&]/g, "\\$&")}(?![\\w])`) }).first()
  const openSettings = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await expect(dialog.getByRole("searchbox", { name: "Search settings" })).toBeVisible()
  }

  await step("open Settings: every page under its heading, About last", async () => {
    // A server setting another journey (plan-review) may have left on.
    await api("PUT", "/settings/goals", { keep_going_default: false })
    await open("/")
    await openSettings()
    for (const name of PAGES) await expect(pageRow(name)).toBeVisible()
    for (const heading of HEADINGS) await expect(dialog.getByText(heading, { exact: true }).first()).toBeVisible()
    for (const old of ["General", "Agent", "Devices", "Extensions", "Blocked files", "Secrets"]) {
      await expect(dialog.getByRole("button", { name: old, exact: true })).toHaveCount(0)
    }
    await shot("index")
  })

  if (!phone) {
    await step("a desktop Settings has no title band: Settings heads the sidebar, Close sits in the page", async () => {
      const nav = dialog.getByRole("navigation", { name: "Settings categories" })
      await expect(nav.getByRole("heading", { name: "Settings" })).toBeVisible()
      await expect(dialog.getByRole("main").getByRole("button", { name: "Close settings" })).toBeVisible()
      // The open page reads at a glance in the sidebar.
      await expect(nav.locator('[aria-current="page"]')).toHaveCount(1)
    })
  }

  await step("Skills: its own page with no filter, and adding is done by asking in a session", async () => {
    await pageRow("Skills").click()
    await expect(dialog.getByRole("heading", { name: "Skills", level: 1 })).toBeVisible()
    await expect(dialog.getByRole("radiogroup", { name: "Show" })).toHaveCount(0)
    await expect(dialog.getByText(/To add one, ask in any session/)).toBeVisible()
    await shot("skills")
  })

  await step("Tools is a row of its own under Agent, with no Back to a hub; no Blocked files row", async () => {
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
    await pageRow("Tools").click()
    await expect(dialog.getByRole("heading", { name: "Tools", level: 1 })).toBeVisible()
    await expect(dialog.getByRole("button", { name: "Back to Agent" })).toHaveCount(0)
    // The path denylist is gone, and with it its page.
    await expect(dialog.getByRole("button", { name: /^Blocked files\b/ })).toHaveCount(0)
  })

  await step("Tools → Code checks lists each checked language with its server and status", async () => {
    const { languages } = await api("GET", "/settings/lsp")
    expect(languages.map((l) => l.id)).toEqual(["python", "typescript", "go", "c"])
    const rows = dialog.getByRole("list", { name: "Languages checked" }).getByRole("listitem")
    await expect(rows).toHaveCount(4)
    for (const [i, lang] of languages.entries()) {
      const row = rows.nth(i)
      await expect(row).toContainText(lang.name)
      await expect(row).toContainText(lang.extensions.join(" "))
      for (const server of lang.servers) await expect(row).toContainText(server.name)
      await expect(row).toContainText(/Running · \d+ folders?|Ready|Not found/)
      // A missing server shows the platform's install command beside a Copy button.
      const install = lang.servers.find((s) => s.source === "missing" && s.install)?.install
      if (install) {
        await expect(row.getByText(install, { exact: true })).toBeVisible()
        await expect(row.getByRole("button", { name: "Copy install command" }).first()).toBeVisible()
      }
    }
    await expect(dialog.getByText("Other languages are not checked.")).toBeVisible()
    await shot("tools")
  })

  await step("with Check code after edits off, the rows stay and read Off", async () => {
    const sw = dialog.getByRole("switch", { name: "Check code after edits" })
    const rows = dialog.getByRole("list", { name: "Languages checked" }).getByRole("listitem")
    try {
      await sw.click()
      await expect(sw).not.toBeChecked()
      for (let i = 0; i < 4; i++) await expect(rows.nth(i)).toContainText("Off")
      expect((await api("GET", "/settings/lsp")).enabled).toBe(false)
      await shot("tools-off")
    } finally {
      await api("PUT", "/settings/lsp", { enabled: true })
    }
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
  })

  await step("Model providers lists the connected providers first, then the ones to add, and no keys given to the agent", async () => {
    await pageRow("Model providers").click()
    await expect(dialog.getByRole("heading", { name: "Model providers", level: 1 })).toBeVisible()
    await expect(dialog.getByRole("heading", { name: /^Connected \d+$/, level: 2 })).toBeVisible({ timeout: 15_000 })
    const add = dialog.getByRole("region", { name: /^Add a provider \d+$/ })
    await expect(add).toBeVisible()
    // One to add says what to do: Connect, not "Not connected".
    await expect(add.getByText("Connect", { exact: true }).first()).toBeVisible()
    await expect(dialog.getByText("Not connected", { exact: true })).toHaveCount(0)
    await expect(dialog.getByRole("radiogroup", { name: "Filter by status" })).toHaveCount(0)
    // The `secret` tool is gone, and with it the list of keys it saved.
    await expect(dialog.getByRole("heading", { name: "Keys the agent uses" })).toHaveCount(0)
    await shot("models")
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
  })

  const { providers } = await api("GET", "/settings/providers")
  const yours = providers.filter((p) => p.is_configured || p.is_saved)
  const hidden = yours[0]
  try {
    await step("a provider hidden from pickers moves to its own group", async () => {
      expect(yours.length).toBeGreaterThan(1)
      await api("PUT", `/settings/providers/${hidden.id}/disconnect`, { disconnected: true })
      await page.reload()
      await openSettings()
      await pageRow("Model providers").click()
      const group = dialog.getByRole("region", { name: /^Hidden from pickers \d+$/ })
      await expect(group.locator(`[data-provider="${hidden.id}"]`)).toBeVisible({ timeout: 15_000 })
      await expect(dialog.getByRole("region", { name: /^Connected \d+$/ }).locator(`[data-provider="${hidden.id}"]`)).toHaveCount(0)
      await shot("models-hidden")
    })
  } finally {
    if (hidden) await api("PUT", `/settings/providers/${hidden.id}/disconnect`, { disconnected: false })
  }

  await step("the filter on top finds a connected provider by one of its models", async () => {
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
    await pageRow("Model providers").click()
    const filter = dialog.getByRole("searchbox", { name: /^Filter \d+ providers$/ })
    await filter.fill("stub")
    const connected = dialog.getByRole("region", { name: /^Connected \d+$/ })
    await expect(connected.getByRole("button", { name: /model(s)? match/ }).first()).toBeVisible()
    await expect(dialog.getByRole("region", { name: /^Add a provider \d+$/ })).toHaveCount(0)
    await filter.fill("")
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
  })

  await step("Add a provider shows a few, then Show more lists the rest", async () => {
    await pageRow("Model providers").click()
    const add = dialog.getByRole("region", { name: /^Add a provider \d+$/ })
    const more = add.getByRole("button", { name: /^Show \d+ more$/ })
    const rows = add.locator("[data-provider]")
    const before = await rows.count()
    await more.click()
    await expect(more).toHaveCount(0)
    expect(await rows.count()).toBeGreaterThan(before)
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
  })

  await step("AWS Bedrock asks for an optional project ID beside its region and profile", async () => {
    await pageRow("Model providers").click()
    await dialog.getByRole("searchbox", { name: /^Filter \d+ providers$/ }).fill("bedrock")
    const add = dialog.getByRole("region", { name: /^Add a provider \d+$/ })
    await add.getByRole("button", { name: /^AWS Bedrock\b/ }).click()
    const project = dialog.getByRole("textbox", { name: "Bedrock Project ID" })
    await expect(project).toHaveAttribute("placeholder", "proj_…")
    await expect(dialog.getByText(/^Optional\. Tags requests with a Bedrock project/)).toBeVisible()
    await project.scrollIntoViewIfNeeded()
    await shot("models-bedrock")
  })

  await step("Sessions → Goals: Keep going after approval says what Approve then does", async () => {
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
    await pageRow("Sessions").click()
    await expect(dialog.getByRole("heading", { name: "Sessions", level: 1 })).toBeVisible()
    const keepGoing = dialog.getByRole("switch", { name: "Keep going after approval" })
    await keepGoing.scrollIntoViewIfNeeded()
    await expect(dialog.getByText("Each plan's Approve keeps going until its Done when is met or the turns run out.")).toBeVisible()
    await expect(keepGoing).not.toBeChecked()
    await keepGoing.click()
    await expect(keepGoing).toBeChecked()
    // Turned back, nothing is left unsaved.
    await keepGoing.click()
    await expect(dialog.getByText("Unsaved changes")).toHaveCount(0)
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
  })

  await step("search lands on the setting it names", async () => {
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("text size")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: "Text size, in Appearance" }).click()
    await expect(dialog.getByRole("heading", { name: "Appearance", level: 1 })).toBeVisible()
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
    if (phone) await pageRow("Appearance").click()
    await expect(dialog.getByRole("radiogroup", { name: "Text size" }).getByRole("radio", { name: "Large" })).toBeChecked()
    await expect(dialog.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" })).toBeChecked()
  })

  await step("Tools → Check code after edits: on by default, found by searching language server", async () => {
    if (phone) await dialog.getByRole("button", { name: "Back to Settings" }).click()
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("language server")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: "Check code after edits, in Tools" }).click()
    await expect(dialog.getByRole("heading", { name: "Tools", level: 1 })).toBeVisible()
    await expect(dialog.getByRole("switch", { name: "Check code after edits" })).toBeChecked()
    expect((await api("GET", "/settings/lsp")).enabled).toBe(true)
  })

  await step("turning code checks off is saved on the server and kept after a reload", async () => {
    await dialog.getByRole("switch", { name: "Check code after edits" }).click()
    await expect(dialog.getByRole("switch", { name: "Check code after edits" })).not.toBeChecked()
    await expect.poll(async () => (await api("GET", "/settings/lsp")).enabled).toBe(false)
    await page.reload({ waitUntil: "load" })
    await openSettings()
    await pageRow("Tools").click()
    await expect(dialog.getByRole("switch", { name: "Check code after edits" })).not.toBeChecked()
  })

  await step("turning code checks on again saves it", async () => {
    await dialog.getByRole("switch", { name: "Check code after edits" }).click()
    await expect(dialog.getByRole("switch", { name: "Check code after edits" })).toBeChecked()
    await expect.poll(async () => (await api("GET", "/settings/lsp")).enabled).toBe(true)
  })
}
