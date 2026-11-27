// The agent reads a page in one call per step (open and click answer with
// the page), lays it out at phone and desktop sizes, and hands a sign-in to
// the user, who types the password in the page; the password never reaches
// the model or the chat.
// Feature notes: ../../features/browser-agent.md
import { createServer } from "node:http"

export default async function browserAgent({ page, expect, step, newSessionInDemo, send, run, api, history, sessionId, phone, modelRequests }) {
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
  const frame = page.frameLocator(`iframe[title="Browser page of ${url}"]`)
  const card = page.getByRole("radiogroup").filter({ hasText: "Can't do it" })
  const finished = (n) => expect(page.getByText("Stub (chat): the tool finished.")).toHaveCount(n, { timeout: 20_000 })
  /** What the model was last told by a tool. */
  const lastToolResult = () => {
    const messages = modelRequests().at(-1).request.messages
    return String(messages.filter((m) => m.role === "tool").at(-1)?.content ?? "")
  }

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  await step("the agent opens the page at phone size and reads it in the same call", async () => {
    await send(`drive:browser {"action": "open", "url": "${url}", "device": "phone"}`)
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
    await expect(page.getByText("390 × 844")).toBeVisible()
  })

  if (phone) {
    server.close()
    return
  }

  await step("the agent fills the email and sees the page with it", async () => {
    await send(`drive:browser {"action": "fill", "selector": "#email", "value": "ada-${run}@example.com"}`)
    await finished(2)
    expect(lastToolResult()).toContain(`value="ada-${run}@example.com"`)
  })

  await step("the agent hands the password to the user: a card and a banner in the page", async () => {
    await send(`drive:browser {"action": "handoff", "text": "Type your password: I must not type it.", "selector": "#password"}`)
    await expect(card).toBeVisible()
    await expect(page.getByRole("button", { name: "Open Browser tab" })).toBeVisible()
    await expect(frame.getByText("The agent needs you:")).toBeVisible()
    // The turn waits on the user.
    await finished(2)
  })

  await step("the user types the password in the page and presses Done", async () => {
    await frame.getByLabel("Password").fill(secret)
    await card.getByText("Done", { exact: true }).click()
    await page.getByRole("button", { name: "Send", exact: true }).click()
    await finished(3)
    expect(lastToolResult()).toContain("pressed Done")
    await expect(frame.getByText("The agent needs you:")).toBeHidden()
  })

  await step("the agent signs in and sees the page after the click", async () => {
    await send(`drive:browser {"action": "click", "selector": "button[type=submit]"}`)
    await finished(4)
    expect(lastToolResult()).toContain(`heading(1) "Welcome ${run}"`)
  })

  await step("the password reached neither the model nor the chat", async () => {
    expect(JSON.stringify(modelRequests())).not.toContain(secret)
    expect(JSON.stringify(await history(sessionId()))).not.toContain(secret)
  })

  await step("the agent opens the page again at desktop size", async () => {
    await send(`drive:browser {"action": "open", "url": "${url}", "device": "desktop"}`)
    await finished(5)
    expect(lastToolResult()).toContain("Viewport 1440×900")
    await expect(page.getByText("1440 × 900")).toBeVisible()
  })

  await step("the agent closes the page and the user closes the Browser tab", async () => {
    await send(`drive:browser {"action": "close"}`)
    await finished(6)
    expect(lastToolResult()).toContain(`Closed ${url}`)
    await page.getByRole("button", { name: `Close Browser ${host}` }).click()
    await expect(page.locator(`iframe[title="Browser page of ${url}"]`)).toHaveCount(0)
    server.close()
  })
}
