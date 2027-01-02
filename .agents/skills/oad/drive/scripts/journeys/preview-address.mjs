// The Preview tab's empty page and its address suggestions: the local
// addresses this chat mentioned and recent ones. A workspace file typed there
// opens as a file tab. Feature notes: ../../features/preview-address.md
import { writeFileSync } from "node:fs"
import { createServer } from "node:http"

export default async function previewAddress({ page, expect, step, newSessionInDemo, send, openInReviewPanel, run, demo, phone }) {
  const body = {
    "/notes": `<h1>Notes ${run}</h1>`,
    "/long": `<h1>Long ${run}</h1>${"<p>Line of text to read.</p>".repeat(200)}`,
    "/broken": `<h1>Broken ${run}</h1><script>setTimeout(() => console.error("boom ${run}"), 300)</script>`,
  }
  const titles = { "/long": `<title>Long read ${run}</title>` }
  const server = createServer((req, res) => {
    const path = req.url.split("?")[0]
    res.writeHead(body[path] ? 200 : 404, { "content-type": "text/html" })
    res.end(`<!doctype html><html><head>${titles[path] ?? ""}</head><body>${body[path] ?? "No page"}</body></html>`)
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const host = `localhost:${server.address().port}`
  const [notes, long, broken] = ["notes", "long", "broken"].map((name) => `${host}/${name}`)
  const file = `mockup-${run}.html`
  writeFileSync(`${demo}/${file}`, `<!doctype html><html><body><h1>Mockup ${run}</h1></body></html>\n`)
  const frame = () => page.frameLocator("iframe[title^='Preview page of http']")

  let panel
  await step("the user names two addresses in the chat and opens Preview, which shows the last", async () => {
    await newSessionInDemo()
    await send(`please look at http://${long} and http://${notes}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): please look at http://${long}`)).toBeVisible()
    panel = await openInReviewPanel("Preview", (p) => p.getByRole("textbox", { name: "Preview address" }))
    await expect(frame().getByRole("heading", { name: `Notes ${run}` })).toBeVisible()
  })

  const address = () => panel.getByRole("textbox", { name: "Preview address" })
  const list = () => page.getByRole("listbox", { name: "Suggested addresses" })

  await step("focusing the address offers the other one, not the page on screen", async () => {
    await address().click()
    await expect(list().getByText("Mentioned in this session")).toBeVisible()
    await expect(list().getByRole("option", { name: long })).toBeVisible()
    await expect(list().getByRole("option", { name: notes })).toHaveCount(0)
  })

  await step("choosing it opens it in the same tab, which says the page's title", async () => {
    await list().getByRole("option", { name: long }).click()
    await expect(frame().getByRole("heading", { name: `Long ${run}` })).toBeVisible()
    await expect(page.getByRole("button", { name: `Preview Long read ${run}`, exact: true })).toBeVisible()
    await expect(panel.locator("[data-address-at-rest] > span").first()).toHaveText(host)
    await expect(panel.locator("[data-address-at-rest] > span").nth(1)).toHaveText("/long")
  })

  if (!phone) {
    await step("resizing the canvas shows the page's size in the size button, not over the page", async () => {
      const handle = page.getByRole("separator", { name: "Resize canvas" })
      const box = await handle.boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x - 60, box.y + box.height / 2, { steps: 5 })
      await page.mouse.up()
      await expect(panel.getByRole("button", { name: "Device size" }).getByRole("status")).toHaveText(/^\d+ × \d+$/)
    })
  }

  await step("typing narrows the list", async () => {
    await address().click()
    await address().fill("notes")
    await expect(list().getByRole("option")).toHaveCount(1)
    await list().getByRole("option", { name: notes }).click()
    await expect(frame().getByRole("heading", { name: `Notes ${run}` })).toBeVisible()
  })

  const pages = () => panel.getByRole("navigation", { name: "Pages to open" })
  await step("an address where nothing runs offers pages to open instead", async () => {
    await address().click()
    await address().fill("localhost:5999")
    await address().press("Enter")
    await expect(panel.getByRole("heading", { name: "Nothing is running on localhost:5999 yet" })).toBeVisible()
    await expect(pages().getByRole("button", { name: `Open ${long}` })).toBeVisible()
  })

  await step("choosing one opens it", async () => {
    await pages().getByRole("button", { name: `Open ${notes}` }).click()
    await expect(frame().getByRole("heading", { name: `Notes ${run}` })).toBeVisible()
  })

  await step("a page that logs an error shows a chip in the address bar", async () => {
    await address().click()
    await address().fill(broken)
    await address().press("Enter")
    await expect(frame().getByRole("heading", { name: `Broken ${run}` })).toBeVisible()
    await expect(panel.getByRole("button", { name: "Open the console: 1 error" })).toBeVisible()
    // Without a <title>, the tab names the address.
    await expect(page.getByRole("button", { name: `Preview ${host}`, exact: true })).toBeVisible()
  })

  await step("the chip opens the console; Send to agent puts the error into the message box", async () => {
    await panel.getByRole("button", { name: "Open the console: 1 error" }).click()
    const console = page.getByRole("region", { name: "Preview console" })
    await expect(console.getByText(`boom ${run}`)).toBeVisible()
    await console.getByRole("button", { name: "Send to agent" }).click()
    const input = page.getByRole("textbox", { name: "Message input" })
    await expect(input).toBeVisible()
    await expect(input).toContainText(`boom ${run}`)
    await expect(input).toContainText(broken)
    // A phone goes back to the chat, where the text now is.
    if (phone) await expect(panel).toBeHidden()
  })

  if (phone) {
    await step("on a phone, reading a long page down shrinks the bar to one line", async () => {
      await openInReviewPanel("Preview", (p) => p.getByRole("textbox", { name: "Preview address" }))
      // The bar stays whole while the console is open: close it to read.
      await page.getByRole("button", { name: "Close console" }).click()
      await address().click()
      await address().fill(long)
      await address().press("Enter")
      const long_ = frame()
      await expect(long_.getByRole("heading", { name: `Long ${run}` })).toBeVisible()
      await long_.locator("body").hover()
      await page.mouse.wheel(0, 800)
      await expect(panel.getByRole("button", { name: /^Show the preview tools: / })).toBeVisible()
      await expect(address()).toHaveCount(0)
    })

    await step("a tap on the line brings the tools back", async () => {
      await panel.getByRole("button", { name: /^Show the preview tools: / }).click()
      await expect(address()).toBeVisible()
      await expect(panel.getByRole("button", { name: "Comment on an element" })).toHaveText("Comment")
    })
  }

  await step("a workspace file typed in the address opens as a file tab", async () => {
    if (!(await address().isVisible())) await openInReviewPanel("Preview", (p) => p.getByRole("textbox", { name: "Preview address" }))
    await address().click()
    await address().fill(file)
    await address().press("Enter")
    await expect(page.frameLocator(`iframe[title="Preview page of ${file}"]`).getByRole("heading", { name: `Mockup ${run}` })).toBeVisible()
    await expect(page.locator(`[data-dock-tab="file:${file}"]`)).toHaveCount(1)
  })

  await step("an address where nothing runs says so, and offers only pages that are not on that dead server", async () => {
    if (!(await address().isVisible())) await openInReviewPanel("Preview", (p) => p.getByRole("textbox", { name: "Preview address" }))
    const closeConsole = page.getByRole("button", { name: "Close console" })
    if (await closeConsole.count()) await closeConsole.click()
    await address().click()
    await address().fill(`localhost:9/down-${run}`)
    await address().press("Enter")
    await expect(panel.getByRole("heading", { name: "Nothing is running on localhost:9 yet" })).toBeVisible()
    const pages = panel.getByRole("navigation", { name: "Pages to open" })
    await expect(pages).toBeVisible()
    await expect(pages.getByRole("button", { name: /localhost:9/ })).toHaveCount(0)
  })

  await step("out of sight, the waiting page is unloaded, so it stops retrying the dead server", async () => {
    const waiting = page.locator("iframe[title^='Preview page of http://localhost:9']")
    if (phone) await page.getByRole("button", { name: "Back to Session", exact: true }).click()
    else await page.getByRole("button", { name: "Canvas", exact: true }).click()
    await expect(waiting).toHaveCount(0)
  })
  server.close()
}
