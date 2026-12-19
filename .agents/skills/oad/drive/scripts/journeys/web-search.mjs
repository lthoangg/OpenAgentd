// Settings → Web search: the ordered sources. Save an Exa key (it joins the
// order above the free search), drag rows to reorder with a real pointer (a
// mouse on desktop, a finger on the phone), turn on Claude search through
// anthropic:stub and drag it to the top; the agent's web_search uses Claude,
// and when Claude fails it moves on to Exa and says so in one line. Save a
// treg key, test it, and search through it: one key routed across treg's own
// search providers.
// The `web` tool's rows: a query shows the search's hits as links, a url the
// fetched page, and a call by the old name web_search still runs and shows.
// Exa and treg are stand-ins served here on EXA_STUB_PORT and TREG_STUB_PORT
// (drive.sh points the backend's EXA_BASE_URL and TREG_BASE_URL at them).
// Feature notes: ../../features/web-search.md
import { createServer } from "node:http"

const GOOD_KEY = "exa-drive-key-0001"
const TREG_GOOD_KEY = "treg-drive-key-0002"

/** Exa's /search: results for GOOD_KEY, 401 for any other, 429 for a query with "quota". */
function fakeExa(port) {
  const seen = []
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      seen.push({ path: req.url, key: req.headers["x-api-key"], body })
      const send = (status, payload) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify(payload))
      }
      if (req.headers["x-api-key"] !== GOOD_KEY) return send(401, { error: "bad key" })
      if (body.includes("quota")) return send(429, { error: "quota" })
      send(200, { results: [
        { title: "Exa drive result one", url: "https://one.example", highlights: ["from the Exa stand-in"] },
        { title: "Exa drive result two", url: "https://two.example", highlights: ["second"] },
      ] })
    })
  })
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, seen })))
}

/** treg's routed web search: a routed answer for TREG_GOOD_KEY, 401 for any other token. */
function fakeTreg(port) {
  const seen = []
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      seen.push({ path: req.url, token: req.headers["x-treg-token"], maxCost: req.headers["x-treg-route-max-cost"], body })
      const send = (status, payload) => {
        res.writeHead(status, { "content-type": "application/json" })
        res.end(JSON.stringify(payload))
      }
      if (req.headers["x-treg-token"] !== TREG_GOOD_KEY) return send(401, { detail: "invalid token" })
      send(200, {
        output: {
          results: [
            { title: "treg drive result one", url: "https://one.example", snippet: "from the treg stand-in" },
            { title: "treg drive result two", url: "https://two.example", snippet: "second" },
          ],
          count: 2,
        },
        raw: {},
        _treg: { served_by: "exa.web.search" },
      })
    })
  })
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, seen })))
}

export default async function webSearch({ page, expect, step, open, phone, run, api, send, newSessionInDemo, modelRequests, sessionId }) {
  let session = null
  const exa = await fakeExa(Number(process.env.EXA_STUB_PORT ?? 8793))
  const treg = await fakeTreg(Number(process.env.TREG_STUB_PORT ?? 8794))
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const orderList = dialog.getByRole("list", { name: "Search order" })
  const offList = dialog.getByRole("list", { name: "Turned off" })
  const exaForm = dialog.getByRole("form", { name: "Exa key" })
  const tregForm = dialog.getByRole("form", { name: "treg key" })
  const row = (id) => dialog.locator(`li[data-source="${id}"]`)
  const shownOrder = () => orderList.locator(":scope > li").evaluateAll((lis) => lis.map((li) => li.getAttribute("data-source")))
  const storedOrder = async () => (await api("GET", "/settings/web-search")).order
  const openWebSearch = async () => {
    // On a phone "/" can come back to the last session; the list has Settings.
    await open(phone ? "/sessions" : "/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("exa")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: "Search order, in Web search" }).click()
    await expect(dialog.getByRole("heading", { name: "Web search", level: 1 })).toBeVisible()
  }
  /** Drag `label`'s handle onto `target` (its top or bottom part): a finger on the phone, the mouse on desktop. */
  const drag = async (label, target, where) => {
    const handle = dialog.getByRole("button", { name: `Drag to reorder ${label}` })
    await handle.scrollIntoViewIfNeeded()
    const a = await handle.boundingBox()
    const b = await target.boundingBox()
    const x = Math.round(a.x + a.width / 2)
    const y0 = Math.round(a.y + a.height / 2)
    const y1 = Math.round(where === "below" ? b.y + b.height * 0.9 : b.y + b.height * 0.1)
    if (phone) {
      const cdp = await page.context().newCDPSession(page)
      const at = (y) => ({ type: "touchMove", touchPoints: [{ x, y, id: 1 }] })
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0, id: 1 }] })
      for (let i = 1; i <= 10; i++) await cdp.send("Input.dispatchTouchEvent", at(Math.round(y0 + ((y1 - y0) * i) / 10)))
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
      await cdp.detach()
    } else {
      await page.mouse.move(x, y0)
      await page.mouse.down()
      await page.mouse.move(x, y1, { steps: 10 })
      await page.mouse.up()
    }
  }
  // Simple detail (a phone's default) folds a finished turn's steps behind
  // one line ("1 search"); the web row is inside.
  const openFolds = async () => {
    for (const fold of await page.getByLabel("Transcript").getByRole("button", { name: /^\d+ \w/ }).all()) {
      if ((await fold.getAttribute("aria-expanded")) === "false") await fold.click()
    }
  }
  const toolResultSeen = (text) => modelRequests().some((r) => JSON.stringify(r.request).includes(text))
  try {
    await step("with no search source set up, the order holds only the free search", async () => {
      // Each width starts from the defaults: the server is shared by both runs.
      await api("PUT", "/settings/web-search/keys/exa", { api_key: "" })
      await api("PUT", "/settings/web-search/keys/treg", { api_key: "" })
      await api("PUT", "/settings/web-search", { order: ["free"], models: { anthropic: "" } })
      // A Claude search left cooling by the other width is cleared by a passing test.
      await api("POST", "/settings/web-search/test", { source: "anthropic", model: "anthropic:stub" })
      await openWebSearch()
      await expect.poll(shownOrder).toEqual(["free"])
      // The drive backend has Anthropic connected: Claude search waits, off.
      await expect(offList.getByRole("switch", { name: "Use Claude search" })).not.toBeChecked()
      await expect(dialog.getByRole("button", { name: /Drag to reorder/ })).toHaveCount(0)
      await expect(dialog.getByRole("switch", { name: "Use Free search" })).toBeDisabled()
    })

    await step("Test with a wrong key says Exa rejected it", async () => {
      await exaForm.getByLabel("Exa API key").fill("exa-wrong-key-9999")
      await exaForm.getByRole("button", { name: "Test" }).click()
      // One plain line; Exa's own reason waits behind Details.
      await expect(dialog.getByText("The test search failed. Check the key, then test again.")).toBeVisible()
      await dialog.getByRole("button", { name: "Details of the error from the test search" }).click()
      await expect(dialog.getByText("Exa rejected the API key (HTTP 401)")).toBeVisible()
    })

    await step("saving the right key puts Exa first, above the free search", async () => {
      await exaForm.getByLabel("Exa API key").fill(GOOD_KEY)
      await exaForm.getByRole("button", { name: "Save" }).click()
      await expect(dialog.getByText(/Saved key …0001/)).toBeVisible()
      await expect.poll(shownOrder).toEqual(["exa", "free"])
      const stored = await api("GET", "/settings/web-search")
      expect(stored.order).toEqual(["exa", "free"])
      expect(stored.keys.exa).toEqual({ saved: true, hint: "…0001", env_pinned: false })
      expect(JSON.stringify(stored)).not.toContain(GOOD_KEY)
    })

    await step(`drag Exa below the free search with ${phone ? "a finger" : "the mouse"}`, async () => {
      await drag("Exa", row("free"), "below")
      await expect.poll(shownOrder).toEqual(["free", "exa"])
      await expect.poll(storedOrder).toEqual(["free", "exa"])
    })

    await step("and drag it back to the top", async () => {
      await drag("Exa", row("free"), "above")
      await expect.poll(storedOrder).toEqual(["exa", "free"])
    })

    if (!phone) {
      await step("mid-drag, the lifted row follows the mouse and the free search slides up", async () => {
        const handle = dialog.getByRole("button", { name: "Drag to reorder Exa" })
        const a = await handle.boundingBox()
        const exaTop = (await row("exa").boundingBox()).y
        const freeTop = (await row("free").boundingBox()).y
        const x = a.x + a.width / 2
        const y0 = a.y + a.height / 2
        await page.mouse.move(x, y0)
        await page.mouse.down()
        await page.mouse.move(x, y0 + (freeTop - exaTop) * 0.7, { steps: 8 })
        await expect(handle).toHaveAttribute("aria-pressed", "true")
        // Exa is drawn under the pointer, not snapped to a slot…
        await expect.poll(async () => Math.round((await row("exa").boundingBox()).y - exaTop)).toBe(Math.round((freeTop - exaTop) * 0.7))
        // …and the free search has eased up into the first slot.
        await expect.poll(async () => Math.round((await row("free").boundingBox()).y)).toBe(Math.round(exaTop))
        // Nothing is saved until the drop.
        expect(await storedOrder()).toEqual(["exa", "free"])
      })

      await step("dropping settles Exa into the second slot and saves it", async () => {
        await page.mouse.up()
        await expect.poll(storedOrder).toEqual(["free", "exa"])
        await expect.poll(shownOrder).toEqual(["free", "exa"])
        await drag("Exa", row("free"), "above")
        await expect.poll(storedOrder).toEqual(["exa", "free"])
      })
    }

    await step("the agent's next web search gets Exa's results", async () => {
      await newSessionInDemo()
      const before = exa.seen.length
      await send(`drive:script return await tools.web({ query: "drive ${run}" })`)
      await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.")).toBeVisible({ timeout: 20_000 })
      const call = exa.seen.slice(before).find((r) => r.body.includes(`drive ${run}`))
      expect(call?.key).toBe(GOOD_KEY)
      expect(toolResultSeen("Exa drive result one")).toBe(true)
      session = sessionId()
    })

    await step("a web call with a query shows the search's hits as links", async () => {
      await newSessionInDemo()
      await send(`drive:web ${JSON.stringify({ query: `row ${run}` })}`)
      const transcript = page.getByLabel("Transcript")
      await expect(transcript.getByText("Stub (chat): the tool finished.")).toBeVisible({ timeout: 20_000 })
      await openFolds()
      await transcript.getByRole("button", { name: "Expand web details" }).last().click()
      await expect(transcript.getByRole("link", { name: "Exa drive result one" })).toBeVisible()
      expect(exa.seen.some((r) => r.body.includes(`row ${run}`))).toBe(true)
    })

    await step("a web call with a url shows the fetched page or its fetch error", async () => {
      await send(`drive:web ${JSON.stringify({ url: `https://example.com/drive-${run}` })}`)
      const transcript = page.getByLabel("Transcript")
      await expect(transcript.getByText("Stub (chat): the tool finished.").nth(1)).toBeVisible({ timeout: 30_000 })
      await openFolds()
      // Offline or online, the row names the page it fetched.
      const fetchRow = transcript.getByRole("button", { name: "Expand web details" }).last()
      await expect(fetchRow).toContainText(`example.com/drive-${run}`)
      await fetchRow.click()
      // The result loads when the row opens: the page's text, or (the page
      // does not exist, or the sandbox is offline) the one fetch error line.
      const region = page.locator(`[id="${await transcript.getByRole("button", { name: "Collapse web details" }).last().getAttribute("aria-controls")}"]`)
      await expect(region.getByText("Loading result…")).toHaveCount(0, { timeout: 15_000 })
      await expect(region).toContainText(/Fetch failed: |Example Domain/)
      await expect(region.getByRole("link", { name: "Exa drive result one" })).toHaveCount(0)
    })

    await step("a call by the old name web_search runs as web and shows its hits", async () => {
      await send(`drive:retired web_search ${JSON.stringify({ query: `old ${run}` })}`)
      const transcript = page.getByLabel("Transcript")
      await expect(transcript.getByText("Stub (chat): the tool finished.").nth(2)).toBeVisible({ timeout: 20_000 })
      await openFolds()
      await transcript.getByRole("button", { name: /^Expand web(_search)? details$/ }).last().click()
      await expect(transcript.getByRole("link", { name: "Exa drive result one" })).toHaveCount(2)
      expect(exa.seen.some((r) => r.body.includes(`old ${run}`))).toBe(true)
    })

    await step("turn on Claude search: it asks for the model that searches, then joins the order", async () => {
      await openWebSearch()
      await offList.getByRole("switch", { name: "Use Claude search" }).click()
      const combo = dialog.getByLabel("Model for Claude search")
      await combo.click()
      await combo.fill("stub")
      await page.getByRole("option", { name: /stub/ }).first().click()
      await expect.poll(storedOrder).toEqual(["exa", "free", "anthropic"])
      expect((await api("GET", "/settings/web-search")).models).toEqual({ anthropic: "stub" })
    })

    await step("drag Claude search to the top", async () => {
      await drag("Claude search", row("exa"), "above")
      await expect.poll(shownOrder).toEqual(["anthropic", "exa", "free"])
      await expect.poll(storedOrder).toEqual(["anthropic", "exa", "free"])
    })

    await step("Test on the Claude row works and the provider got its search tool", async () => {
      await row("anthropic").getByRole("button", { name: "Test" }).click()
      await expect(row("anthropic").getByText(/✓ Works/)).toBeVisible({ timeout: 20_000 })
      const searched = modelRequests().filter((r) => r.protocol === "messages" && JSON.stringify(r.request).includes("web_search_20250305"))
      expect(searched.length).toBeGreaterThan(0)
    })

    await step("the agent searches with Claude first", async () => {
      await open(`/${session}`)
      const before = exa.seen.length
      await send(`drive:script return await tools.web({ query: "claude ${run}" })`)
      await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.").nth(1)).toBeVisible({ timeout: 20_000 })
      expect(modelRequests().some((r) => r.protocol === "messages" && JSON.stringify(r.request).includes(`Query: claude ${run}`))).toBe(true)
      expect(exa.seen.slice(before).length).toBe(0)
    })

    await step("when Claude fails, Exa answers and the agent is told in one line", async () => {
      // The stub fails a request whose prompt holds "drive:status 429"; the
      // script builds it so the chat turn itself does not hold it.
      await send(`drive:script return await tools.web({ query: ["drive", "status 429 ${run}"].join(":") })`)
      await expect(page.getByLabel("Transcript").getByText("Stub (chat): the tool finished.").nth(2)).toBeVisible({ timeout: 30_000 })
      expect(toolResultSeen("Note: Claude search rate or usage limit reached (HTTP 429); used Exa instead.")).toBe(true)
      expect(toolResultSeen("Exa drive result one")).toBe(true)
    })

    await step("Settings shows Claude search skipped for now", async () => {
      await openWebSearch()
      await expect(row("anthropic").getByText(/Skipped for (9|10) min/)).toBeVisible()
      if (phone) await expect(row("anthropic").getByRole("button", { name: "Test" })).toBeVisible()
    })

    await step("a wrong treg key fails its test, and the right one saves above the free search", async () => {
      await tregForm.getByLabel("treg API key").fill("treg-wrong-key-9999")
      await tregForm.getByRole("button", { name: "Test" }).click()
      await expect(dialog.getByText("The test search failed. Check the key, then test again.")).toBeVisible()
      await dialog.getByRole("button", { name: "Details of the error from the test search" }).click()
      await expect(dialog.getByText("treg rejected the API key (HTTP 401)")).toBeVisible()
      await tregForm.getByLabel("treg API key").fill(TREG_GOOD_KEY)
      await tregForm.getByRole("button", { name: "Save" }).click()
      await expect(dialog.getByText(/Saved key …0002/)).toBeVisible()
      await expect.poll(shownOrder).toEqual(["anthropic", "exa", "treg", "free"])
      const stored = await api("GET", "/settings/web-search")
      expect(stored.keys.treg).toEqual({ saved: true, hint: "…0002", env_pinned: false })
      expect(JSON.stringify(stored)).not.toContain(TREG_GOOD_KEY)
    })

    await step("Test on the treg row searches its routed endpoint with the token", async () => {
      await row("treg").getByRole("button", { name: "Test" }).click()
      await expect(row("treg").getByText(/✓ Works: 2 results/)).toBeVisible({ timeout: 20_000 })
      expect(treg.seen.some((r) => r.path === "/call/treg.web.search" && r.token === TREG_GOOD_KEY && r.maxCost === "0.25")).toBe(true)
    })

    await step("the agent's search goes through treg", async () => {
      await openWebSearch()
      await drag("treg", row("anthropic"), "above")
      await expect.poll(storedOrder).toEqual(["treg", "anthropic", "exa", "free"])
      await open(`/${session}`)
      const before = treg.seen.length
      await send(`drive:script return await tools.web({ query: "treg ${run}" })`)
      await expect.poll(() => treg.seen.slice(before).some((r) => r.body.includes(`treg ${run}`)), { timeout: 20_000 }).toBe(true)
      await expect.poll(() => toolResultSeen("treg drive result one"), { timeout: 20_000 }).toBe(true)
    })

    await step("Settings shows the treg key saved, reachable from anywhere in the page", async () => {
      await openWebSearch()
      await expect(tregForm.getByText(/Saved key …0002/)).toBeVisible()
      await expect(tregForm.getByText(/capped at \$0\.25/)).toBeVisible()
      await expect(row("treg")).toContainText("one key routed across search providers")
      await tregForm.getByLabel("treg API key").scrollIntoViewIfNeeded()
    })
  } finally {
    // Leave the shared server as it started: the next journey gets no saved treg key or reordered list.
    await api("PUT", "/settings/web-search/keys/treg", { api_key: "" }).catch(() => {})
    await api("PUT", "/settings/web-search", { order: ["free"], models: { anthropic: "" } }).catch(() => {})
    await new Promise((resolve) => treg.server.close(resolve))
    await new Promise((resolve) => exa.server.close(resolve))
  }
}
