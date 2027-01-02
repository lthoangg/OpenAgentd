// An .html file opens as its page, in a file tab of its own: two stay open,
// each keeps its state, a change reloads the page where it was read, comments
// go to the agent with the file, and the page cannot reach the app.
// Feature notes: ../../features/html-file.md
import { writeFileSync } from "node:fs"

const page_ = (title, color, run) => `<!doctype html><html><head><title>${title}</title><link rel="stylesheet" href="html-${run}.css"></head>
<body style="margin:0"><h1 id="top">${title}</h1><p id="app">?</p><input aria-label="Note">
<a href="html-b-${run}.html">To B</a><div style="height:2400px;background:${color}"></div><p id="end">End of ${title}</p>
<script>
  try { document.getElementById("app").textContent = "reached " + parent.document.title } catch { document.getElementById("app").textContent = "app out of reach" }
</script></body></html>\n`

export default async function htmlFile({ page, expect, step, newSessionInDemo, send, run, demo, phone, modelRequests }) {
  const a = `html-a-${run}.html`
  const b = `html-b-${run}.html`
  const css = `html-${run}.css`
  const canvas = page.getByRole("complementary", { name: "Canvas" })
  const frame = (path) => page.locator(`iframe[title="Preview page of ${path}"]`)
  const inside = (path) => page.frameLocator(`iframe[title="Preview page of ${path}"]`)
  const link = (path) => page.getByLabel("Transcript").getByRole("link", { name: path, exact: true }).last()
  /** A phone shows one page at a time: back to the chat before the next link. */
  const toChat = async () => {
    if (phone) await page.getByRole("button", { name: "Back to Session", exact: true }).click()
  }
  const scrollOf = (path) => inside(path).locator("html").evaluate((el) => el.ownerDocument.defaultView.scrollY)

  await step("the agent's links open each page in a file tab of its own", async () => {
    writeFileSync(`${demo}/${css}`, "h1 { color: rgb(200, 0, 0) }\n")
    writeFileSync(`${demo}/${a}`, page_(`Page A ${run}`, "#eef", run))
    writeFileSync(`${demo}/${b}`, page_(`Page B ${run}`, "#efe", run))
    await newSessionInDemo()
    await send(`See [${a}](${a}) and [${b}](${b})`)
    await link(a).click()
    await expect(inside(a).getByRole("heading", { name: `Page A ${run}` })).toBeVisible()
    await expect(inside(a).getByRole("heading")).toHaveCSS("color", "rgb(200, 0, 0)")
    await inside(a).getByRole("textbox", { name: "Note" }).fill("kept")
    await toChat()
    await link(b).click()
    await expect(inside(b).getByRole("heading", { name: `Page B ${run}` })).toBeVisible()
    await expect(frame(a)).toBeHidden()
    await expect(page.locator(`[data-dock-tab^="preview:"]`)).toHaveCount(0)
  })

  await step("the page cannot reach the app", async () => {
    await expect(inside(b).locator("#app")).toHaveText("app out of reach")
  })

  await step("back on the first, its state is still there", async () => {
    await toChat()
    await link(a).click()
    await expect(frame(a)).toBeVisible()
    await expect(inside(a).getByRole("textbox", { name: "Note" })).toHaveValue("kept")
  })

  await step("a change to the page's style reloads it where it was read", async () => {
    await inside(a).locator("#end").scrollIntoViewIfNeeded()
    await expect.poll(() => scrollOf(a)).toBeGreaterThan(500)
    const before = await scrollOf(a)
    writeFileSync(`${demo}/${css}`, "h1 { color: rgb(0, 0, 200) }\n")
    await expect(inside(a).getByRole("heading")).toHaveCSS("color", "rgb(0, 0, 200)", { timeout: 15_000 })
    await expect.poll(async () => Math.abs((await scrollOf(a)) - before)).toBeLessThan(5)
  })

  await step("a link to another page opens in the same tab, with Back", async () => {
    await inside(a).getByRole("link", { name: "To B" }).click()
    await expect(inside(a).getByRole("heading", { name: `Page B ${run}` })).toBeVisible()
    await canvas.getByRole("button", { name: "Back", exact: true }).click()
    await expect(inside(a).getByRole("heading", { name: `Page A ${run}` })).toBeVisible()
    await expect(canvas.getByRole("button", { name: "Back", exact: true })).toHaveCount(0)
  })

  await step("Source shows the file's text, Page the page again", async () => {
    const choose = async (name) => {
      if (phone) {
        await page.getByRole("button", { name: "File actions" }).click()
        await page.locator("[data-bottom-sheet]").getByRole("button", { name }).or(page.locator("[data-bottom-sheet]").getByRole("radio", { name })).or(page.locator("[data-bottom-sheet]").getByRole("menuitemradio", { name })).first().click()
      } else await canvas.locator("[role=radio]:visible", { hasText: name }).click()
    }
    await choose("Source")
    await expect(canvas.getByText("<!doctype html>", { exact: false }).first()).toBeVisible()
    await expect(frame(a)).toBeHidden()
    await choose("Page")
    await expect(frame(a)).toBeVisible()
  })

  await step("a comment on an element goes to the agent with the file", async () => {
    await canvas.locator("button:visible", { hasText: /^Comment$/ }).click()
    await inside(a).getByRole("heading").click()
    await canvas.getByRole("textbox", { name: /^Comment/ }).fill(`Shorter ${run}`)
    await canvas.getByRole("button", { name: "Add comment" }).click()
    await canvas.getByRole("button", { name: /Send to agent/ }).click()
    // A phone goes back to the chat by itself, where the comments now are.
    if (phone) await expect(canvas).toBeHidden()
    await page.getByRole("button", { name: "Send message" }).click()
    await expect.poll(() => {
      const request = JSON.stringify(modelRequests().at(-1)?.request ?? {})
      return request.includes(`Shorter ${run}`) && request.includes(a)
    }).toBe(true)
  })

  await step("a link to a line opens the source there", async () => {
    await send(`Look at \`${a}:2\``)
    await page.getByRole("button", { name: `${a}:2`, exact: true }).click()
    await expect(canvas.getByRole("button", { name: "Add comment for line 2" })).toBeVisible()
    await expect(frame(a)).toBeHidden()
  })

  await step("after a reload the tabs are back, the page as a page", async () => {
    await page.reload({ waitUntil: "load" })
    await expect(page.getByRole("textbox", { name: "Message input" })).toBeAttached()
    const back = await canvas.waitFor({ timeout: 3000 }).then(() => true, () => false)
    if (!back) await page.getByRole("button", { name: "Canvas", exact: true }).click()
    await expect(inside(a).getByRole("heading", { name: `Page A ${run}` })).toBeVisible()
    await expect(page.locator('[data-dock-tab^="file:"]')).toHaveCount(2)
  })

  await step("in a Chat session, a page the agent made opens the same way", async () => {
    const c = `chat-${run}.html`
    await toChat()
    // Out of the chat: a phone opens again on the chat it was left in.
    if (phone) await page.getByRole("button", { name: "Back to Sessions", exact: true }).click()
    await newSessionInDemo()
    await page.getByRole("button", { name: /^Repo: demo\. Change workspace$/ }).click()
    await page.getByRole("listbox", { name: "Workspaces" }).getByRole("option", { name: "Chat", exact: true }).click()
    const patch = `*** Begin Patch\n*** Add File: ${c}\n+<!doctype html><h1>Chat page ${run}</h1>\n*** End Patch`
    await send(`drive:patch ${JSON.stringify({ patch_text: patch })}`)
    await expect(page.getByText(/^Stub \(chat\): the tool finished\.$/).first()).toBeVisible()
    await send(`Made [${c}](${c})`)
    await link(c).click()
    await expect(inside(c).getByRole("heading", { name: `Chat page ${run}` })).toBeVisible()
  })
}
