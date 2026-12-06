// Settings → Extensions lists the connectors you have; adding one is a chat
// message, so the journey adds them through the API (as the agent would).
// Use one in a chat, switch one off and on, sign in to an account connector
// from its editor and cancel, delete a hand-added server, and see the page a
// relayed sign-in returns to.
// Feature notes: ../../features/connectors.md
export default async function connectors({ page, expect, step, open, api, newSessionInDemo, send, run, history, sessionId }) {
  const dialog = page.getByRole("dialog", { name: "Settings" })
  // A row: the button that opens it starts with the connector's name.
  const row = (name) => dialog.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`^${name}\\b`) }) })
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
    await dialog.getByRole("button", { name: /^Extensions\b/ }).click()
    await expect(dialog.getByRole("heading", { name: "Extensions", level: 1 })).toBeVisible()
    await dialog.getByRole("radio", { name: /^Connectors \d+$/ }).click()
  }

  await step("Settings → Extensions lists a connector the agent added, and says to ask in chat for more", async () => {
    await remove("context7")
    await remove("notion")
    await remove(handAdded)
    await api("POST", "/mcp/gallery/context7/enable")
    await openConnectors()
    await expect(dialog.getByText(/To add one, ask in any chat/)).toBeVisible()
    await expect(dialog.getByRole("heading", { name: "Add a connector" })).toHaveCount(0) // no gallery
    await expect(row("Context7").getByText(/^Connector · \d+ tools? · connected$/)).toBeVisible({ timeout: 30_000 })
    const { servers } = await api("GET", "/mcp/servers")
    expect(servers.find((s) => s.name === "context7").state).toBe("ready")
  })

  await step("its switch turns it off and back on", async () => {
    await row("Context7").getByRole("switch", { name: "Turn off Context7" }).click()
    await expect(row("Context7").getByText("Connector · off")).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => (await api("GET", "/mcp/servers")).servers.find((s) => s.name === "context7").enabled).toBe(false)
    await row("Context7").getByRole("switch", { name: "Turn on Context7" }).click()
    await expect(row("Context7").getByText(/connected$/)).toBeVisible({ timeout: 30_000 })
  })

  await step("an agent asks Context7 a library question in a chat", async () => {
    await newSessionInDemo()
    const code = `const r = await tools.mcp({ action: "call", server: "context7", tool: "resolve-library-id", arguments: { libraryName: "react", query: "react hooks" } }); console.log("c7-${run}", /\\/[\\w.-]+\\/react/.test(r)); return r.slice(0, 80);`
    await send(`drive:script ${code}`)
    await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible({ timeout: 30_000 })
    const lead = await history(sessionId())
    const call = lead.messages.find((m) => m.role === "tool")
    const result = await api("GET", `/agent/${sessionId()}/tool-results/${call.tool_call_id}`)
    expect(result.content).toContain(`c7-${run} true`)
  })

  await step("Notion needs sign-in: its row opens its editor, where Sign in opens Notion's page", async () => {
    await api("POST", "/mcp/gallery/notion/enable")
    await openConnectors()
    await expect(row("Notion").getByText("Connector · needs sign-in")).toBeVisible({ timeout: 15_000 })
    await row("Notion").getByRole("button", { name: /^Notion\b/ }).click()
    const popup = page.waitForEvent("popup")
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click()
    const signIn = await popup
    await expect.poll(() => signIn.url(), { timeout: 20_000 }).toMatch(/^https:\/\/([a-z]+\.)?notion\.(com|so)\//)
    await expect(dialog.getByText("Waiting for sign-in in your browser…")).toBeVisible({ timeout: 15_000 })
    // This browser is on the server's machine, so the code comes back to localhost.
    expect((await api("GET", "/mcp/servers/notion/oauth/status")).status).toBe("waiting")
    await signIn.close()
  })

  await step("Cancel ends the sign-in, and Sign in is offered again", async () => {
    await dialog.getByRole("button", { name: "Cancel" }).click()
    await expect(dialog.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled({ timeout: 15_000 })
    expect((await api("GET", "/mcp/servers/notion/oauth/status")).status).toBe("failed")
  })

  await step("in dark mode the page follows the theme", async () => {
    await page.emulateMedia({ colorScheme: "dark" })
    await openConnectors()
    await expect(page.locator("html")).toHaveClass(/\bdark\b/)
    await expect(row("Notion")).toBeVisible()
    await page.emulateMedia({ colorScheme: "light" })
  })

  await step("a server added by hand is listed by its name, and Delete in its editor removes it", async () => {
    await api("POST", "/mcp/servers", { name: handAdded, server: { transport: "stdio", command: "npx", args: ["-y", "drive-tools"], env: {}, enabled: false } })
    await openConnectors()
    await expect(row(handAdded).getByText("Connector · off")).toBeVisible({ timeout: 15_000 })
    await row(handAdded).getByRole("button", { name: new RegExp(`^${handAdded}`) }).click()
    await dialog.getByRole("button", { name: "Delete…" }).click()
    const confirm = page.getByRole("dialog", { name: `Delete “${handAdded}”?` })
    await confirm.getByRole("button", { name: "Delete connector" }).click()
    await expect.poll(async () => (await api("GET", "/mcp/servers")).servers.some((s) => s.name === handAdded), { timeout: 15_000 }).toBe(false)
  })

  await step("the page a relayed sign-in returns to says when a code is stale", async () => {
    await open(`/oauth-done.html?code=stale-${run}&state=nope`)
    await expect(page.getByRole("heading", { name: "Couldn't sign in to the connector" })).toBeVisible()
    await expect(page.getByText("This sign-in has expired or already finished. Start it again.")).toBeVisible()
    expect(new URL(page.url()).search).toBe("") // the code is gone from the address
  })
}
