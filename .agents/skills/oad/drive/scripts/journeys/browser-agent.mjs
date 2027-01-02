// The agent reads a page in one call per step (open and click answer with
// the page) and lays it out at phone and desktop sizes; a password it types
// shows as hidden in the page it reads back. The human's tab on the same
// address is another page: what they typed there stays.
// Feature notes: ../../features/browser-agent.md
import { createServer } from "node:http"

export default async function browserAgent({ page, expect, step, newSessionInDemo, send, run, api, phone, modelRequests }) {
  const file = `login-${run}.html`
  const secret = `pw-${run}-s3cret`
  const html =
    `<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body>
<h1>Sign in ${run}</h1>
<form id="f"><label for="email">Email</label><input id="email">
<label for="password">Password</label><input id="password" type="password">
<button type="submit">Sign in</button></form>
<script>document.getElementById('f').addEventListener('submit', function (e) {
  e.preventDefault()
  if (!document.getElementById('password').value) return
  document.body.innerHTML = '<h1>Welcome ${run}</h1>'
})</script></body></html>\n`
  // A dev server of the journey's own: the workspace's files share one
  // listener with other journeys (see the feature's Gotchas).
  const server = createServer((req, res) => {
    res.writeHead(req.url === `/${file}` ? 200 : 404, { "content-type": "text/html" })
    res.end(req.url === `/${file}` ? html : "")
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const url = `http://localhost:${server.address().port}/${file}`
  const host = new URL(url).host
  const frame = page.frameLocator(`iframe[title="Preview page of ${url}"]`)
  // The answer paragraphs, one per finished turn.
  const finished = (n) => expect(page.locator("p").filter({ hasText: /^Stub \(chat\): the tool finished\.$/ })).toHaveCount(n, { timeout: 20_000 })
  /** What the model was last told by a tool. */
  const lastToolResult = () => {
    const messages = modelRequests().at(-1).request.messages
    return String(messages.filter((m) => m.role === "tool").at(-1)?.content ?? "")
  }

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("the agent opens the page at phone size and reads it in the same call", async () => {
    await send(`drive:preview {"action": "open", "url": "${url}", "device": "phone"}`)
    await finished(1)
    const told = lastToolResult()
    expect(told).toContain(`Opening ${url} at phone size (390×844)`)
    if (phone) {
      // A phone keeps no copy of the page: the answer comes at once, without it.
      expect(told).not.toContain("Page: /")
      return
    }
    expect(told).toContain(`Page: /${file}`)
    expect(told).toContain("Viewport 390×844")
    expect(told).toContain(`heading(1) "Sign in ${run}"`)
  })

  if (phone) {
    server.close()
    return
  }

  await step("no Preview tab opened; the human opens the page from the call's row and types in it", async () => {
    await expect(page.locator(`iframe[title="Preview page of ${url}"]`)).toHaveCount(0)
    await page.getByRole("button", { name: "Open in Preview" }).click()
    await frame.locator("#email").fill("human@example.com")
  })

  await step("the agent fills the email and sees the page with it", async () => {
    await send(`drive:preview {"action": "fill", "selector": "#email", "value": "ada-${run}@example.com"}`)
    await finished(2)
    expect(lastToolResult()).toContain(`value="ada-${run}@example.com"`)
  })

  await step("the agent types the password: the page it reads back hides it", async () => {
    await send(`drive:preview {"action": "fill", "selector": "#password", "value": "${secret}"}`)
    await finished(3)
    expect(lastToolResult()).toContain("value=(hidden)")
    expect(lastToolResult()).not.toContain(secret)
  })

  await step("the agent signs in and sees the page after the click", async () => {
    await send(`drive:preview {"action": "click", "selector": "button[type=submit]"}`)
    await finished(4)
    expect(lastToolResult()).toContain(`heading(1) "Welcome ${run}"`)
    await expect(frame.locator("#email")).toHaveValue("human@example.com")
  })

  await step("the agent opens the page again at desktop size", async () => {
    await send(`drive:preview {"action": "open", "url": "${url}", "device": "desktop"}`)
    await finished(5)
    expect(lastToolResult()).toContain("Viewport 1440×900")
  })

  await step("the agent closes its page; the human's stays until they close it", async () => {
    await send(`drive:preview {"action": "close"}`)
    await finished(6)
    expect(lastToolResult()).toBe(`Closed ${url}.`)
    await expect(frame.locator("#email")).toHaveValue("human@example.com")
    await page.getByRole("button", { name: `Close Preview ${host}` }).click()
    await expect(page.locator(`iframe[title="Preview page of ${url}"]`)).toHaveCount(0)
    server.close()
  })
}
