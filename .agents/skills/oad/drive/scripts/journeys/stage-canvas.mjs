// Stage canvas (redesign Phase 4): one Preview tab where a new site replaces
// the one shown; an .html file opens as its page in a file tab; a plan chat
// gets Plan and Result tabs.
// Each step's screen is also saved in both themes for the redesign review.
// Feature notes: ../../features/stage-canvas.md
import { mkdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"

const SHOTS = process.env.STAGE_SHOTS

export default async function stageCanvas({ page, expect, step, newSessionInDemo, send, run, api, sessionId, demo, phone }) {
  const width = phone ? 390 : 1440
  // The redesign is reviewed at 390 wide on a phone.
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  /** Save the page in dark and light under STAGE_SHOTS/<folder>/<name>-<width>-<theme>.png. */
  const shot = async (folder, name) => {
    if (!SHOTS) return
    mkdirSync(`${SHOTS}/${folder}`, { recursive: true })
    for (const theme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${SHOTS}/${folder}/${name}-${width}-${theme}.png` })
    }
    await page.emulateMedia({ colorScheme: null })
  }
  const b = `stage-b-${run}.html`
  writeFileSync(`${demo}/${b}`, `<!doctype html><html><body><h1 id="h">Page B ${run}</h1><button onclick="document.getElementById('h').textContent='Clicked ${run}'">Press ${run}</button></body></html>\n`)
  const canvas = page.getByRole("complementary", { name: "Canvas" })

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  if (!phone) {
    const site = (name) => new Promise((resolve) => {
      const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><html><body><h1>${name} ${run}</h1></body></html>`))
      server.listen(0, "127.0.0.1", () => resolve({ url: `http://localhost:${server.address().port}/`, host: `localhost:${server.address().port}`, close: () => server.close() }))
    })
    const [one, two] = [await site("Site one"), await site("Site two")]

    await step("the user opens the agent's site from its row: the Preview tab shows it", async () => {
      await send(`drive:preview {"action": "open", "url": "${one.url}"}`)
      await page.getByRole("button", { name: "Open in Preview" }).last().click()
      await expect(page.frameLocator(`iframe[title="Preview page of ${one.url}"]`).getByRole("heading", { name: `Site one ${run}` })).toBeVisible()
    })

    await step("the user opens another: it replaces the first in the one Preview tab", async () => {
      await send(`drive:preview {"action": "open", "url": "${two.url}"}`)
      await expect(page.getByRole("button", { name: "Open in Preview" })).toHaveCount(2)
      await page.getByRole("button", { name: "Open in Preview" }).last().click()
      await expect(page.frameLocator(`iframe[title="Preview page of ${two.url}"]`).getByRole("heading", { name: `Site two ${run}` })).toBeVisible()
      await expect(page.getByRole("button", { name: `Preview ${two.host}`, exact: true })).toHaveCount(1)
      await expect(page.getByRole("button", { name: `Preview ${one.host}`, exact: true })).toHaveCount(0)
      await expect(page.locator("iframe[title^='Preview page of']")).toHaveCount(1)
      await shot("4.2", "browser-replaced")
    })
    one.close()
    two.close()
  }

  await step("the user opens the .html file: a file tab shows the page, its scripts on", async () => {
    if (!(await canvas.isVisible())) await page.getByRole("button", { name: "Canvas", exact: true }).click()
    const plus = canvas.getByRole("button", { name: "Open in canvas", exact: true })
    const launcherFind = canvas.getByRole("button", { name: /^Find file/ })
    if (await launcherFind.isVisible()) await launcherFind.click()
    else {
      await plus.click()
      const menu = page.getByRole("menu", { name: "Open in canvas" }).getByRole("menuitem", { name: /^Find file/ })
      const sheet = page.getByRole("dialog", { name: "Open in canvas" }).getByRole("button", { name: /^Find file/ })
      await menu.or(sheet).first().click()
    }
    await page.getByRole("combobox", { name: "Find file" }).fill(b)
    await page.getByRole("dialog", { name: "Command palette" }).getByRole("option", { name: b, exact: true }).click()
    const rendered = page.frameLocator(`iframe[title="Preview page of ${b}"]`)
    await rendered.getByRole("button", { name: `Press ${run}` }).click()
    await expect(rendered.getByRole("heading", { name: `Clicked ${run}` })).toBeVisible()
    await shot("4.3", "html-page")
  })

  if (phone) return

  await step("no Plan or Result tab before there is a plan", async () => {
    await expect(page.getByRole("button", { name: "Plan", exact: true })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Result", exact: true })).toHaveCount(0)
  })

  await step("a plan approved with keep going brings Plan, then Result", async () => {
    const content = `# Coupon codes ${run}\\n\\n## Steps\\n\\n1. Add the field\\n\\n## Done when\\n\\n- a valid code takes its discount off ${run}\\n- existing tests still pass`
    await send(`drive:plan {"action": "write", "content": "${content}", "submit": true}`)
    await expect(page.getByRole("button", { name: "Plan", exact: true })).toBeVisible()
    await page.getByRole("button", { name: /^Approve and keep going/ }).first().click()
    await expect.poll(async () => (await api("GET", `/agent/sessions/${sessionId()}/goal`)).goal?.status).toBeTruthy()
    await canvas.getByRole("button", { name: "Open in canvas", exact: true }).click()
    await page.getByRole("menu", { name: "Open in canvas" }).getByRole("menuitem", { name: "Result" }).click()
    const result = page.locator("[data-goal-tab]")
    await expect(result.getByRole("region", { name: "Done when" })).toContainText(`a valid code takes its discount off ${run}`)
    await expect(result.getByText("Working, turn 1/")).toBeVisible()
    await shot("4.4", "result")
  })
}
