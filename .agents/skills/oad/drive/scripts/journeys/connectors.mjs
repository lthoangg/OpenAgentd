// Settings → Connectors lists the connectors you added, then the ready-made
// ones to add. Add a free one from the list and use it in a session, switch
// it off and on, start an account one's sign-in from the list and cancel it,
// sign in again from its editor, delete a hand-added server, and see the
// page a relayed sign-in returns to.
// Feature notes: ../../features/connectors.md
export default async function connectors({ page, expect, step, open, api, phone, newSessionInDemo, send, run, history, sessionId }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const added = dialog.getByRole("region", { name: /^Added\b/ })
  const toAdd = dialog.getByRole("region", { name: /^Add a connector\b/ })
  // An added row: the button that opens it starts with the connector's name.
  const row = (name) => added.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`^${name}\\b`) }) })
  // A ready-made row: its name, then what it does and its one button.
  const readyMade = (name) => toAdd.getByRole("listitem").filter({ hasText: new RegExp(`^${name}`) })
  // It has no logo, so its row starts with a monogram: found by its host.
  const keyedRow = toAdd.getByRole("listitem").filter({ hasText: "keyed.example" })
  const handAdded = `drive-tools-${run}`

  // Both widths share one backend: start from none of them.
  const remove = async (name) => {
    const { servers } = await api("GET", "/mcp/servers")
    if (servers.some((s) => s.name === name)) await api("DELETE", `/mcp/servers/${name}`)
  }

  const openConnectors = async () => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    // The row's name carries a status hint ("1 needs sign-in").
    await dialog.getByRole("button", { name: /^Connectors\b/ }).first().click()
    await expect(dialog.getByRole("heading", { name: "Connectors", level: 1 })).toBeVisible()
  }

  try {
    await step("with none added, the page is the ready-made list: four, then Show more", async () => {
      await remove("huggingface")
      await remove("notion")
      await remove(handAdded)
      await openConnectors()
      await expect(dialog.getByText(/Add a ready-made one below, or ask in any/)).toBeVisible()
      await expect(toAdd.getByRole("heading", { name: /^Add a connector \d+$/ })).toBeVisible({ timeout: 15_000 })
      await expect(toAdd.getByRole("listitem")).toHaveCount(5) // four, and Show N more
      await toAdd.getByRole("button", { name: /^Show all \d+$/ }).click()
      await expect(readyMade("Canva")).toBeVisible()
    })

    await step("the filter finds one by what it does, and says when nothing matches", async () => {
      const filter = toAdd.getByRole("searchbox")
      await filter.fill("embedding")
      await expect(toAdd.getByRole("listitem")).toHaveCount(1)
      await expect(readyMade("Hugging Face").getByText("huggingface.co", { exact: false })).toBeVisible()
      await filter.fill(`nothing-${run}`)
      await expect(toAdd.getByText("No ready-made connector has that name")).toBeVisible()
      await toAdd.getByRole("button", { name: "Clear filter" }).click()
      await expect(readyMade("Sentry")).toBeVisible()
    })

    await step("by keyboard, Tab goes from the filter to each row's button in turn", async () => {
      // The marketplace orders the list: follow the rows on screen, whatever they are.
      const rows = toAdd.getByRole("listitem")
      await toAdd.getByRole("searchbox").focus()
      await page.keyboard.press("Tab")
      await expect(rows.nth(0).getByRole("button")).toBeFocused()
      await page.keyboard.press("Tab")
      await expect(rows.nth(1).getByRole("button")).toBeFocused()
    })

    await step("Add with key opens the row for the key; a refused key says why there", async () => {
      const list = /\/api\/mcp\/gallery(\?refresh=1)?$/
      const enable = /\/api\/mcp\/gallery\/keyed\/enable$/
      const keyed = { type: "connector", id: "keyed", name: "Keyed", description: "Notes and pages.", example: "Find my notes.", category: "work", url: "https://keyed.example/mcp", server: null, update_for: null,
        auth: { header: "Authorization", template: "Bearer {key}", key_url: "https://keyed.example/tokens", key_label: "Access token" } }
      await page.route(list, async (route) => {
        const answer = await route.fetch()
        const body = await answer.json()
        // The page may have moved on from this request (a reload): nothing to answer then.
        await route.fulfill({ response: answer, json: { ...body, entries: [keyed, ...body.entries] } }).catch(() => {})
      })
      await page.route(enable, (route) => route.fulfill({ status: 422, json: { detail: "Keyed refused this key." } }))
      await openConnectors()
      await keyedRow.getByRole("button", { name: "Add with key" }).click()
      const field = keyedRow.getByLabel("Access token")
      await expect(field).toBeFocused()
      await field.fill(`wrong-${run}`)
      await page.keyboard.press("Enter")
      await expect(keyedRow.getByRole("alert")).toHaveText(/Couldn't add Keyed\. .*refused this key/)
      await expect(field).toHaveValue(`wrong-${run}`)
      await expect(keyedRow.getByRole("button", { name: "Add", exact: true })).toBeInViewport()
    })

    await step("Escape closes the key field, not Settings", async () => {
      await page.keyboard.press("Escape")
      await expect(keyedRow.getByLabel("Access token")).toHaveCount(0)
      await expect(keyedRow.getByRole("button", { name: "Add with key" })).toBeFocused()
      await page.unrouteAll({ behavior: "ignoreErrors" })
      await openConnectors()
    })

    await step("Add puts Hugging Face under Added, connected, out of the list, and clears the filter", async () => {
      await toAdd.getByRole("searchbox").fill("Hugging")
      await readyMade("Hugging Face").getByRole("button", { name: "Add", exact: true }).click()
      await expect(row("Hugging Face").getByText(/^\d+ tools?$/)).toBeVisible({ timeout: 30_000 })
      await expect(readyMade("Hugging Face")).toHaveCount(0)
      await expect(toAdd.getByRole("searchbox")).toHaveValue("")
      const { servers } = await api("GET", "/mcp/servers")
      expect(servers.find((s) => s.name === "huggingface").state).toBe("ready")
    })

    // A phone's row holds one control, the way to the connector's page, whose
    // On/Off and Save turn it off and on.
    if (phone) await step("on a phone, its page turns it off and back on; the row has no switch", async () => {
      await expect(row("Hugging Face").getByRole("switch")).toHaveCount(0)
      await row("Hugging Face").getByRole("button", { name: /^Hugging Face\b/ }).click()
      const status = dialog.getByRole("radiogroup", { name: "Connector status" })
      await status.getByRole("radio", { name: "Off" }).click()
      await dialog.getByRole("button", { name: "Save", exact: true }).click()
      await expect.poll(async () => (await api("GET", "/mcp/servers")).servers.find((s) => s.name === "huggingface").enabled).toBe(false)
      await status.getByRole("radio", { name: "On" }).click()
      await dialog.getByRole("button", { name: "Save", exact: true }).click()
      await expect.poll(async () => (await api("GET", "/mcp/servers")).servers.find((s) => s.name === "huggingface").state, { timeout: 30_000 }).toBe("ready")
    })

    if (!phone) await step("its switch turns it off and back on", async () => {
      await row("Hugging Face").getByRole("switch", { name: "Turn off Hugging Face" }).click()
      await expect(row("Hugging Face").getByText("Off", { exact: true })).toBeVisible({ timeout: 15_000 })
      await expect.poll(async () => (await api("GET", "/mcp/servers")).servers.find((s) => s.name === "huggingface").enabled).toBe(false)
      await row("Hugging Face").getByRole("switch", { name: "Turn on Hugging Face" }).click()
      await expect(row("Hugging Face").getByText(/^\d+ tools?$/)).toBeVisible({ timeout: 30_000 })
    })

    await step("an agent asks Hugging Face about a model in a session", async () => {
      await newSessionInDemo()
      const code = `const r = await tools.mcp({ action: "call", server: "huggingface", tool: "hub_repo_details", arguments: { repo_ids: ["google-bert/bert-base-uncased"] } }); console.log("hf-${run}", r.includes("fill-mask")); return r.slice(0, 80);`
      await send(`drive:script ${code}`)
      await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible({ timeout: 30_000 })
      const lead = await history(sessionId())
      const call = lead.messages.find((m) => m.role === "tool")
      const result = await api("GET", `/agent/${sessionId()}/tool-results/${call.tool_call_id}`)
      expect(result.content).toContain(`hf-${run} true`)
    })

    await step("Add and sign in adds Notion and opens Notion's page; Cancel leaves it added, needing sign-in", async () => {
      await openConnectors()
      await toAdd.getByRole("searchbox").fill("Notion")
      const popup = page.waitForEvent("popup")
      await readyMade("Notion").getByRole("button", { name: "Add and sign in" }).click()
      const signIn = await popup
      await expect.poll(() => signIn.url(), { timeout: 20_000 }).toMatch(/^https:\/\/([a-z]+\.)?notion\.(com|so)\//)
      await expect(readyMade("Notion").getByText("Waiting for sign-in in your browser…")).toBeVisible({ timeout: 15_000 })
      expect((await api("GET", "/mcp/servers/notion/oauth/status")).status).toBe("waiting")
      await signIn.close()
      await readyMade("Notion").getByRole("button", { name: "Cancel" }).click()
      await expect(row("Notion").getByText("Needs sign-in", { exact: true })).toBeVisible({ timeout: 15_000 })
    })

    await step("its row opens its editor, where Sign in opens Notion's page again, and Cancel ends it", async () => {
      await row("Notion").getByRole("button", { name: /^Notion\b/ }).click()
      const popup = page.waitForEvent("popup")
      await dialog.getByRole("button", { name: "Sign in", exact: true }).click()
      const signIn = await popup
      await expect.poll(() => signIn.url(), { timeout: 20_000 }).toMatch(/^https:\/\/([a-z]+\.)?notion\.(com|so)\//)
      await expect(dialog.getByText("Waiting for sign-in in your browser…")).toBeVisible({ timeout: 15_000 })
      // This browser is on the server's machine, so the code comes back to localhost.
      expect((await api("GET", "/mcp/servers/notion/oauth/status")).status).toBe("waiting")
      await signIn.close()
      await dialog.getByRole("button", { name: "Cancel" }).click()
      await expect(dialog.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled({ timeout: 15_000 })
      expect((await api("GET", "/mcp/servers/notion/oauth/status")).status).toBe("failed")
    })

    await step("in dark mode the page follows the theme", async () => {
      await page.emulateMedia({ colorScheme: "dark" })
      await openConnectors()
      await expect(page.locator("html")).toHaveClass(/\bdark\b/)
      await expect(row("Notion")).toBeVisible()
      await expect(readyMade("Sentry")).toBeVisible()
      // Light again in the next step, so this step's screenshot is dark.
    })

    await step("a server added by hand is listed by its name, and Delete in its editor removes it", async () => {
      await page.emulateMedia({ colorScheme: "light" })
      await api("POST", "/mcp/servers", { name: handAdded, server: { transport: "stdio", command: "npx", args: ["-y", "drive-tools"], env: {}, enabled: false } })
      await openConnectors()
      await expect(row(handAdded).getByText("Off", { exact: true })).toBeVisible({ timeout: 15_000 })
      await row(handAdded).getByRole("button", { name: new RegExp(`^${handAdded}`) }).click()
      await dialog.getByRole("button", { name: "Delete…" }).click()
      const confirm = page.getByRole("dialog", { name: `Delete "${handAdded}"?` })
      await confirm.getByRole("button", { name: "Delete connector" }).click()
      await expect.poll(async () => (await api("GET", "/mcp/servers")).servers.some((s) => s.name === handAdded), { timeout: 15_000 }).toBe(false)
    })

    await step("the page a relayed sign-in returns to says when a code is stale", async () => {
      await open(`/oauth-done.html?code=stale-${run}&state=nope`)
      await expect(page.getByRole("heading", { name: "Couldn't sign in to the connector" })).toBeVisible()
      await expect(page.getByText("This sign-in has expired or already finished. Start it again.")).toBeVisible()
      expect(new URL(page.url()).search).toBe("") // the code is gone from the address
    })
  } finally {
    // Notion is left needing sign-in: remove what this journey added, so later
    // journeys (skill-command's "+" menu) start with no connector to fix.
    await remove("huggingface").catch(() => {})
    await remove("notion").catch(() => {})
    await remove(handAdded).catch(() => {})
  }
}
