// The Preview tab's empty page and its address suggestions: the local
// addresses this chat mentioned and recent ones. A workspace file typed there
// opens as a file tab. Feature notes: ../../features/preview-address.md
import { writeFileSync } from "node:fs"
import { createServer } from "node:http"

export default async function previewAddress({ page, expect, step, newSessionInDemo, send, openInReviewPanel, run, demo, phone }) {
  const body = {
    "/notes": `<h1>Notes ${run}</h1>`,
    "/long": `<h1>Long ${run}</h1><a href="/notes">To notes</a>${"<p>Line of text to read.</p>".repeat(200)}`,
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

  const more = async (name, role = "menuitem") => {
    await panel.getByRole("button", { name: "More preview actions" }).click()
    await page.getByRole(role, { name }).click()
    // A phone's sheet still covers the page while it slides away.
    await expect(page.locator("[data-bottom-sheet]")).toHaveCount(0)
  }
  await step("the menu lays the page out at another width, and back", async () => {
    await more(/^Tablet/, "menuitemradio")
    await expect(panel.locator("[data-frame-caption]")).toContainText("768 × 1024")
    await more(/^Fit the panel/, "menuitemradio")
    await expect(panel.locator("[data-frame-caption]")).toHaveCount(0)
  })

  await step("a link in the page, then Back in the bar and Forward in the menu", async () => {
    await frame().getByRole("link", { name: "To notes" }).click()
    await expect(frame().getByRole("heading", { name: `Notes ${run}` })).toBeVisible()
    await panel.getByRole("button", { name: "Back", exact: true }).click()
    await expect(frame().getByRole("heading", { name: `Long ${run}` })).toBeVisible()
    if (phone) await more("Forward")
    else {
      // By keyboard alone.
      await panel.getByRole("button", { name: "More preview actions" }).focus()
      await page.keyboard.press("Enter")
      await expect(page.getByRole("menuitem", { name: "Forward" })).toBeVisible()
      await page.keyboard.press("Enter")
    }
    await expect(frame().getByRole("heading", { name: `Notes ${run}` })).toBeVisible()
    await panel.getByRole("button", { name: "Back", exact: true }).click()
    await expect(frame().getByRole("heading", { name: `Long ${run}` })).toBeVisible()
  })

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
    const chip = panel.getByRole("button", { name: "Show 1 error" })
    await expect(chip).toBeVisible()
    // Inside the field, at its end.
    const [inner, field] = [await chip.boundingBox(), await address().boundingBox()]
    expect(inner.y).toBeGreaterThanOrEqual(field.y)
    expect(inner.y + inner.height).toBeLessThanOrEqual(field.y + field.height)
    expect(inner.x).toBeGreaterThan(field.x + field.width / 2)
    // Without a <title>, the tab names the address.
    await expect(page.getByRole("button", { name: `Preview ${host}`, exact: true })).toBeVisible()
  })

  await step("the chip lists the errors; Send to agent puts the error into the message box", async () => {
    await panel.getByRole("button", { name: "Show 1 error" }).click()
    const errors = page.getByRole("region", { name: "Page errors" })
    await expect(errors.getByText(`boom ${run}`)).toBeVisible()
    await errors.getByRole("button", { name: "Send to agent" }).click()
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
      // The bar stays whole while the errors are open: close it to read.
      await page.getByRole("button", { name: "Close errors" }).click()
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
