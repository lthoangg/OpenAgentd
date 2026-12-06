// Stage canvas (redesign Phase 4): one Browser tab where a new page replaces
// the one shown; an .html file opens as a file tab, rendered with its
// scripts on, with Source beside it; a plan chat gets Plan and Result tabs.
// Each step's screen is also saved in both themes for the redesign review.
// Feature notes: ../../features/stage-canvas.md
import { mkdirSync, writeFileSync } from "node:fs"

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
  const a = `stage-a-${run}.html`
  const b = `stage-b-${run}.html`
  writeFileSync(`${demo}/${a}`, `<!doctype html><html><body><h1>Page A ${run}</h1></body></html>\n`)
  writeFileSync(`${demo}/${b}`, `<!doctype html><html><body><h1 id="h">Page B ${run}</h1><button onclick="document.getElementById('h').textContent='Clicked ${run}'">Press ${run}</button></body></html>\n`)
  const canvas = page.getByRole("complementary", { name: "Review panel" })

  await step("start a new session in demo", async () => {
    await newSessionInDemo()
  })

  if (!phone) {
    await step("the agent opens a page: the Browser tab shows it", async () => {
      await send(`drive:browser {"action": "open", "path": "${a}"}`)
      await expect(page.frameLocator(`iframe[title="Browser page of ${a}"]`).getByRole("heading", { name: `Page A ${run}` })).toBeVisible()
    })

    await step("the agent opens another page: it replaces the first in the one Browser tab", async () => {
      await send(`drive:browser {"action": "open", "path": "${b}"}`)
      await expect(page.frameLocator(`iframe[title="Browser page of ${b}"]`).getByRole("heading", { name: `Page B ${run}` })).toBeVisible()
      await expect(page.getByRole("button", { name: `Browser ${b}`, exact: true })).toHaveCount(1)
      await expect(page.getByRole("button", { name: `Browser ${a}`, exact: true })).toHaveCount(0)
      await expect(page.locator("iframe[title^='Browser page of']")).toHaveCount(1)
      await shot("4.2", "browser-replaced")
    })
  }

  await step("the user opens the .html file: a file tab shows it rendered, scripts on", async () => {
    if (!(await canvas.isVisible())) await page.getByRole("button", { name: "Review panel", exact: true }).click()
    const plus = canvas.getByRole("button", { name: "Open in Review panel", exact: true })
    const launcherFind = canvas.getByRole("button", { name: /^Find file…/ })
    if (await launcherFind.isVisible()) await launcherFind.click()
    else {
      await plus.click()
      const menu = page.getByRole("menu", { name: "Open in Review panel" }).getByRole("menuitem", { name: /^Find file…/ })
      const sheet = page.getByRole("dialog", { name: "Open in Review panel" }).getByRole("button", { name: /^Find file…/ })
      await menu.or(sheet).first().click()
    }
    await page.getByRole("textbox", { name: "Find file" }).fill(b)
    await page.getByRole("dialog", { name: "Command palette" }).getByRole("button", { name: b, exact: true }).click()
    await expect(page.getByRole("radio", { name: "Rendered" })).toBeChecked()
    const rendered = page.frameLocator(`iframe[title="Rendered ${b}"]`)
    await rendered.getByRole("button", { name: `Press ${run}` }).click()
    await expect(rendered.getByRole("heading", { name: `Clicked ${run}` })).toBeVisible()
    await shot("4.3", "html-rendered")
  })

  await step("Source shows the file's text", async () => {
    await page.getByRole("radio", { name: "Source" }).click()
    await expect(page.locator(`iframe[title="Rendered ${b}"]`)).toHaveCount(0)
    await expect(page.getByText(`Page B ${run}`).first()).toBeVisible()
    await shot("4.3", "html-source")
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
    await canvas.getByRole("button", { name: "Open in Review panel", exact: true }).click()
    await page.getByRole("menu", { name: "Open in Review panel" }).getByRole("menuitem", { name: "Result" }).click()
    const result = page.locator("[data-goal-tab]")
    await expect(result.getByRole("region", { name: "Done when" })).toContainText(`a valid code takes its discount off ${run}`)
    await expect(result.getByText("Working · turn 1/")).toBeVisible()
    await shot("4.4", "result")
  })
}
