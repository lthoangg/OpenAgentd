// A provider sign-in opens in its Settings page, and is a card beside the work
// elsewhere: fold it, leave Settings, open it again, have it fail and try again, and cancel one from a new session.
// Feature notes: ../../features/provider-sign-in.md
import { createServer } from "node:http"

export default async function providerSignIn({ page, expect, step, open, phone, newSessionInDemo, seedSession, setDefaultModel, run }) {
  const settings = page.getByRole("dialog", { name: "Settings" })
  const card = page.getByRole("region", { name: "Sign in to ChatGPT" })
  const line = page.getByRole("status").filter({ hasText: "Finish signing in to ChatGPT" })

  // The provider's login, one stream per attempt, held open as the real one is.
  const logins = []
  let closed = 0
  const server = createServer((req, res) => {
    if (!req.url.includes("/login")) return res.end("<title>Stand-in sign-in page</title>")
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.on("close", () => { closed += 1 })
    logins.push({ send, end: () => res.end() })
    send("device_code", { user_code: `WDJB-${logins.length}`, verification_uri: `http://127.0.0.1:${server.address().port}/device` })
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  await page.route("**/api/auth/*/login*", (route) => route.continue({ url: `http://127.0.0.1:${server.address().port}/login` }))
  page.on("popup", (popup) => { void popup.close().catch(() => {}) })

  try {
    await step("Connect opens the sign-in in the Settings page", async () => {
      await open("/")
      await page.getByRole("button", { name: "Settings", exact: true }).click()
      await settings.getByRole("button", { name: /^Model providers\b/ }).first().click()
      await settings.getByRole("searchbox", { name: "Search providers" }).fill("chatgpt")
      await settings.getByRole("button", { name: /^ChatGPT\b.*Connect$/ }).click()
      await settings.getByRole("button", { name: "Connect", exact: true }).click()
      await expect(card.getByText("WDJB-1")).toBeVisible()
      await expect(card.getByRole("button", { name: "Copy code" })).toBeVisible()
      await expect(card.getByRole("button", { name: "Cancel sign-in" })).toBeInViewport({ ratio: 1 })
      await expect(page.getByRole("dialog")).toHaveCount(1) // Settings only
      await expect(settings.getByRole("button", { name: phone ? "Done" : "Close settings", exact: true })).toBeVisible()
      const box = await card.boundingBox()
      const { width, height } = page.viewportSize()
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
      expect(box.y + box.height).toBeLessThanOrEqual(height)
    })

    await step("Escape folds it to one line, and Settings is still open", async () => {
      await card.getByRole("button", { name: "Cancel sign-in" }).focus()
      await page.keyboard.press("Escape")
      await expect(card).toHaveCount(0)
      await expect(line).toBeVisible()
      await expect(settings).toBeVisible()
    })

    await step("with Settings closed the line stays, and Open shows the same code", async () => {
      await settings.getByRole("button", { name: phone ? "Done" : "Close settings", exact: true }).click()
      await expect(settings).toHaveCount(0)
      await line.getByRole("button", { name: "Open" }).click()
      await expect(card.getByText("WDJB-1")).toBeVisible()
      expect(logins).toHaveLength(1)
      expect(closed).toBe(0)
    })

    await step("one that fails while folded says so on its line", async () => {
      await card.getByRole("button", { name: "Fold" }).click()
      logins[0].send("failed", { message: "The code expired." })
      await expect(page.getByRole("status").filter({ hasText: "Couldn't sign in to ChatGPT" })).toBeVisible()
    })

    await step("Retry opens the card with a new code", async () => {
      await page.getByRole("button", { name: "Retry" }).click()
      await expect(card.getByText("WDJB-2")).toBeVisible()
    })

    await step("signed in, the card leaves with a toast", async () => {
      logins[1].send("success", {})
      await expect(card).toHaveCount(0)
      await expect(page.getByText("Signed in to ChatGPT")).toBeVisible()
    })

    await step("a new session with no model starts one too, beside the message box", async () => {
      setDefaultModel("local:stub")
      await seedSession(`on the default model ${run}`, { model: "" })
      setDefaultModel(null)
      await newSessionInDemo()
      await page.getByRole("button", { name: "Sign in to ChatGPT" }).click()
      await expect(card.getByText("WDJB-3")).toBeVisible()
      if (!phone) {
        await page.getByRole("textbox", { name: "Message input" }).fill("typed while it waits")
        await expect(card).toBeVisible()
      }
    })

    await step("Cancel sign-in ends the attempt", async () => {
      const before = closed
      await card.getByRole("button", { name: "Cancel sign-in" }).click()
      await expect(card).toHaveCount(0)
      await expect(line).toHaveCount(0)
      await expect.poll(() => closed).toBe(before + 1)
    })
  } finally {
    setDefaultModel("local:stub")
    server.closeAllConnections()
    server.close()
  }
}
