// Settings → Web search: switch to Exa, test a wrong and a right key, save
// it, and see the agent's next web_search use it; an exhausted key falls
// back to the free search with a note; model search through anthropic:stub.
// Exa is a stand-in served here on EXA_STUB_PORT (drive.sh points the
// backend's EXA_BASE_URL at it).
// Feature notes: ../../features/web-search.md
import { createServer } from "node:http"

const GOOD_KEY = "exa-drive-key-0001"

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

export default async function webSearch({ page, expect, step, open, phone, run, api, send, newSessionInDemo, modelRequests }) {
  const exa = await fakeExa(Number(process.env.EXA_STUB_PORT ?? 8793))
  const dialog = page.getByRole("dialog", { name: "Settings" })
  const openWebSearch = async () => {
    await open("/")
    await page.getByRole("button", { name: "Settings", exact: true }).click()
    await dialog.getByRole("searchbox", { name: "Search settings" }).fill("exa")
    await dialog.getByRole("list", { name: "Search results" }).getByRole("button", { name: "Search with, in Web search" }).click()
    await expect(dialog.getByRole("heading", { name: "Web search", level: 1 })).toBeVisible()
  }
  const toolResultSeen = (text) => modelRequests().some((r) => JSON.stringify(r.request).includes(text))
  try {
    await step("open Settings → Web search by searching for Exa", async () => {
      // Each width starts from the defaults: the server is shared by both runs.
      await api("PUT", "/settings/web-search/keys/exa", { api_key: "" })
      await api("PUT", "/settings/web-search", { source: "free", model: "", fallback: true })
      await openWebSearch()
      await expect(dialog.getByRole("radio", { name: "Free" })).toBeChecked()
    })

    await step("choose Exa: it says no key is saved yet", async () => {
      await dialog.getByRole("radio", { name: "Exa" }).click()
      await expect(dialog.getByRole("radio", { name: "Exa" })).toBeChecked()
      await expect(dialog.getByText("No key saved yet")).toBeVisible()
      await expect(dialog.getByText("Searches use the free search until you save a key.")).toBeVisible()
    })

    await step("Test with a wrong key says Exa rejected it", async () => {
      await dialog.getByLabel("Exa API key").fill("exa-wrong-key-9999")
      await dialog.getByRole("button", { name: "Test" }).click()
      await expect(dialog.getByText("✕ Exa rejected the API key (HTTP 401)")).toBeVisible()
    })

    await step("Test with the right key works, and Save keeps only its last characters", async () => {
      await dialog.getByLabel("Exa API key").fill(GOOD_KEY)
      await dialog.getByRole("button", { name: "Test" }).click()
      await expect(dialog.getByText(/✓ Works — 2 results in \d+\.\d s/)).toBeVisible()
      await dialog.getByRole("button", { name: "Save" }).click()
      await expect(dialog.getByText(/Saved key …0001/)).toBeVisible()
      await expect(dialog.getByText("No key saved yet")).toHaveCount(0)
      const stored = await api("GET", "/settings/web-search")
      expect(stored.source).toBe("exa")
      expect(stored.keys.exa).toEqual({ saved: true, hint: "…0001", env_pinned: false })
      expect(JSON.stringify(stored)).not.toContain(GOOD_KEY)
    })

    await step("the agent's next web_search gets Exa's results", async () => {
      await newSessionInDemo()
      const before = exa.seen.length
      await send(`drive:script return await tools.web_search({ query: "drive ${run}" })`)
      await expect(page.getByText("Stub (chat): the tool finished.")).toBeVisible({ timeout: 20_000 })
      const call = exa.seen.slice(before).find((r) => r.body.includes(`drive ${run}`))
      expect(call?.key).toBe(GOOD_KEY)
      expect(toolResultSeen("Exa drive result one")).toBe(true)
    })

    await step("an exhausted key falls back to the free search and the agent is told why", async () => {
      await send(`drive:script return await tools.web_search({ query: "quota ${run}" })`)
      await expect(page.getByText("Stub (chat): the tool finished.").nth(1)).toBeVisible({ timeout: 30_000 })
      expect(toolResultSeen("Note: Exa rate limit or quota reached (HTTP 429); used the free search instead.")).toBe(true)
    })

    await step("model search: pick anthropic:stub, Test, and the provider got its search tool", async () => {
      await openWebSearch()
      await dialog.getByRole("radio", { name: "Your model" }).click()
      await expect(dialog.getByText("Choose a model", { exact: true })).toBeVisible()
      const combo = dialog.getByLabel("Model that searches")
      await combo.click()
      await combo.fill("anthropic:stub")
      await page.getByRole("option", { name: /stub/ }).first().click()
      await expect(dialog.getByRole("radio", { name: "Your model" })).toBeChecked()
      await dialog.getByRole("button", { name: "Test" }).click()
      await expect(dialog.getByText(/✓ Works/)).toBeVisible({ timeout: 20_000 })
      const stored = await api("GET", "/settings/web-search")
      expect([stored.source, stored.model]).toEqual(["model", "anthropic:stub"])
      const searched = modelRequests().filter((r) => r.protocol === "messages" && JSON.stringify(r.request).includes("web_search_20250305"))
      expect(searched.length).toBeGreaterThan(0)
      if (phone) await expect(dialog.getByRole("button", { name: "Test" })).toBeVisible()
    })
  } finally {
    await new Promise((resolve) => exa.server.close(resolve))
  }
}
