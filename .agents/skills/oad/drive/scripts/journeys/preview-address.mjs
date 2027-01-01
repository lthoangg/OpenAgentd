// The Preview tab's empty page and its address suggestions: pages this chat
// mentioned, recent ones, and the workspace's pages, a big ignored folder
// included. Feature notes: ../../features/preview-address.md
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"

export default async function previewAddress({ page, expect, step, newSessionInDemo, send, openInReviewPanel, run, demo, phone }) {
  // A plan folder like `.agents/plans/`: gitignored and over 500 files, which
  // the workspace file listing leaves out whole.
  const plans = `.agents/plans/big-${run}`
  mkdirSync(`${demo}/${plans}/notes`, { recursive: true })
  appendFileSync(`${demo}/.gitignore`, ".agents/plans/\n")
  for (let i = 0; i < 600; i++) writeFileSync(`${demo}/${plans}/notes/${i}.md`, "x\n")
  const mockup = `${plans}/mockup-${run}.html`
  writeFileSync(`${demo}/${mockup}`, `<!doctype html><html><head><title>Mockup page ${run}</title></head><body><h1>Mockup ${run}</h1></body></html>\n`)
  const mentioned = `docs/notes-${run}.html`
  mkdirSync(`${demo}/docs`, { recursive: true })
  writeFileSync(`${demo}/${mentioned}`, `<!doctype html><html><body><h1>Notes ${run}</h1></body></html>\n`)
  const long = `docs/long-${run}.html`
  writeFileSync(`${demo}/${long}`, `<!doctype html><html><head><title>Long read ${run}</title></head><body><h1>Long ${run}</h1>${"<p>Line of text to read.</p>".repeat(200)}</body></html>\n`)
  const broken = `docs/broken-${run}.html`
  writeFileSync(`${demo}/${broken}`, `<!doctype html><html><body><h1>Broken ${run}</h1><script>setTimeout(() => console.error("boom ${run}"), 300)</script></body></html>\n`)

  let panel
  await step("the user names a page in the chat and opens Preview, which shows that page", async () => {
    await newSessionInDemo()
    await send(`please look at ${mentioned}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): please look at ${mentioned}`)).toBeVisible()
    panel = await openInReviewPanel("Preview", (p) => p.getByRole("textbox", { name: "Preview address" }))
    await expect(page.frameLocator("iframe[title^='Preview page of']").getByRole("heading", { name: `Notes ${run}` })).toBeVisible()
  })

  const address = () => panel.getByRole("textbox", { name: "Preview address" })
  const list = () => page.getByRole("listbox", { name: "Suggested addresses" })

  await step("focusing the address offers the plan mockup, not the page on screen", async () => {
    await address().click()
    await expect(list().getByText("Pages in this workspace")).toBeVisible()
    await expect(list().getByRole("option", { name: mentioned })).toHaveCount(0)
    await expect(list().getByRole("option", { name: mockup })).toBeVisible()
  })

  await step("choosing the mockup opens it in the same tab", async () => {
    await list().getByRole("option", { name: mockup }).click()
    await expect(page.frameLocator("iframe[title^='Preview page of']").getByRole("heading", { name: `Mockup ${run}` })).toBeVisible()
  })

  await step("the tab says the page's title; the address leads with the file name", async () => {
    await expect(page.getByRole("button", { name: `Preview Mockup page ${run}`, exact: true })).toBeVisible()
    await expect(panel.locator("[data-address-at-rest] > span").first()).toHaveText(`mockup-${run}.html`)
    await expect(panel.locator("[data-address-at-rest] > span").nth(1)).toHaveText(`${plans}/`)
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

  await step("typing narrows the list; the chat's page opens in the same tab", async () => {
    await address().click()
    await address().fill(`notes-${run}`)
    await expect(list().getByRole("option")).toHaveCount(1)
    await list().getByRole("option", { name: mentioned }).click()
    await expect(page.frameLocator("iframe[title^='Preview page of']").getByRole("heading", { name: `Notes ${run}` })).toBeVisible()
  })

  await step("the mockup opened before is now under Recent", async () => {
    await address().click()
    await expect(list().getByText("Recent", { exact: true })).toBeVisible()
    // Each row with the group heading above it; the mockup shows once, in Recent.
    const rows = await list().evaluate((ul) => {
      let group = ""
      return Array.from(ul.children).map((li) => {
        group = li.querySelector("p")?.textContent ?? group
        return [group, li.querySelector("[role=option]")?.getAttribute("aria-label")]
      })
    })
    expect(rows.filter(([, name]) => name === mockup)).toEqual([["Recent", mockup]])
    await address().press("Escape")
  })

  const pages = () => panel.getByRole("navigation", { name: "Pages to open" })
  await step("an address where nothing runs offers pages to open instead", async () => {
    await address().click()
    await address().fill("localhost:5999")
    await address().press("Enter")
    await expect(panel.getByRole("heading", { name: "Nothing is running on localhost:5999 yet" })).toBeVisible()
    await expect(pages().getByRole("button", { name: `Open ${mockup}` })).toBeVisible()
  })

  await step("choosing one opens it", async () => {
    await pages().getByRole("button", { name: `Open ${mentioned}` }).click()
    await expect(page.frameLocator("iframe[title^='Preview page of']").getByRole("heading", { name: `Notes ${run}` })).toBeVisible()
  })

  await step("a page that logs an error shows a chip in the address bar", async () => {
    await address().click()
    await address().fill(broken)
    await address().press("Enter")
    await expect(page.frameLocator("iframe[title^='Preview page of']").getByRole("heading", { name: `Broken ${run}` })).toBeVisible()
    await expect(panel.getByRole("button", { name: "Open the console: 1 error" })).toBeVisible()
    // Without a <title>, the tab names the file it shows now.
    await expect(page.getByRole("button", { name: `Preview broken-${run}.html`, exact: true })).toBeVisible()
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
      const frame = page.frameLocator("iframe[title^='Preview page of']")
      await expect(frame.getByRole("heading", { name: `Long ${run}` })).toBeVisible()
      await frame.locator("body").hover()
      await page.mouse.wheel(0, 800)
      await expect(panel.getByRole("button", { name: /^Show the preview tools: long-/ })).toBeVisible()
      await expect(address()).toHaveCount(0)
    })

    await step("a tap on the line brings the tools back", async () => {
      await panel.getByRole("button", { name: /^Show the preview tools: long-/ }).click()
      await expect(address()).toBeVisible()
      await expect(panel.getByRole("button", { name: "Comment on an element" })).toHaveText("Comment")
    })
  }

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
}
