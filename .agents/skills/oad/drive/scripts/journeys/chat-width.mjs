// Full-width chat: Settings → Session view → Session width: Full lets the
// transcript (text, tables, code, diagrams) fill the chat panel, keeps the
// message box, and holds the reader's place; ⌘K switches it back.
// Feature notes: ../../features/chat-width.md
import { seedChat } from "../seed-chat.mjs"

// One turn each, and a header row that is wide on its own, in names that do
// not wrap: the stub model echoes only the first 200 characters.
const TABLE = "|option_considered|monthly_cost_in_usd|longest_request_run|what_you_operate|main_risk_to_know|team_it_is_best_for|\n|-|-|-|-|-|-|\n|A|24|60|C|D|E|"
const TEXT = "All three options can run the service. ".repeat(9)
const CODE = "```bash\ngcloud run deploy sync --image registry.example.com/sync:1.4.0 --region asia-southeast1 --min-instances 1 --max-instances 8 --memory 512Mi\n```"
const DIAGRAM = "```mermaid\nflowchart LR\n A[Client] --> B[Gateway] --> C[Queue] --> D[Worker]\n```"

export default async function chatWidth({ page, expect, step, phone, open, seedSession, run, sandbox }) {
  const id = await seedSession(`Compare ${run}\n\n${TABLE}`)
  for (const body of [CODE, DIAGRAM, TEXT]) await seedSession(`Then ${run}\n\n${body}`, { session_id: id })
  const transcript = page.getByLabel("Transcript", { exact: true })
  const table = transcript.locator(".oa-prose .oa-table-wrap").last()
  const composer = page.getByTestId("docked-composer").locator("> div")
  const width = async (locator) => Math.round((await locator.boundingBox()).width)
  const hidden = () => table.evaluate((el) => el.scrollWidth - el.clientWidth)

  await open(`/${id}`)
  await expect(table).toBeVisible()

  if (phone) {
    await step("a phone has no Session width: the chat already fills the screen", async () => {
      const panel = (await transcript.boundingBox()).width
      expect(await width(table)).toBeGreaterThan(panel - 40)
    })
    return
  }

  let standard
  await step("Standard keeps the reading width, and the wide table scrolls", async () => {
    standard = { table: await width(table), composer: await width(composer) }
    expect(standard.table).toBeLessThanOrEqual(768)
    expect(await hidden()).toBeGreaterThan(50)
  })

  await step("Full, picked in Settings, fills the panel and shows the whole table", async () => {
    await page.keyboard.press("ControlOrMeta+,")
    const settings = page.getByRole("dialog", { name: "Settings" })
    await settings.getByRole("link", { name: "Session view" }).or(settings.getByRole("button", { name: "Session view" })).first().click()
    await settings.getByRole("radiogroup", { name: "Session width" }).getByRole("radio", { name: "Full" }).click()
    await page.keyboard.press("Escape")
    await expect(settings).toHaveCount(0)
    const panel = (await transcript.boundingBox()).width
    expect(await width(table)).toBeGreaterThan(panel - 60)
    expect(await width(transcript.locator(".oa-prose").last())).toBeGreaterThan(panel - 60)
    expect(await hidden()).toBeLessThanOrEqual(1)
    expect(await width(composer)).toBe(standard.composer)
  })

  await step("it is remembered after a reload", async () => {
    await page.reload({ waitUntil: "load" })
    await expect(table).toBeVisible()
    expect(await width(table)).toBeGreaterThan(standard.table + 100)
  })

  const long = seedChat(sandbox, { title: `Long ${run}`, mark: run, turns: 60 })
  /** The first block in view, and where its top is. */
  const reading = () => transcript.evaluate((el) => {
    const top = el.getBoundingClientRect().top
    const block = [...el.querySelectorAll("[data-block-id]")].find((b) => b.getBoundingClientRect().bottom > top + 1)
    return { id: block.dataset.blockId, top: Math.round(block.getBoundingClientRect().top - top) }
  })
  const toggle = async (name) => {
    await page.keyboard.press("ControlOrMeta+k")
    const palette = page.getByRole("dialog", { name: "Command palette" })
    await palette.getByRole("combobox").fill(name)
    await palette.getByRole("option", { name: new RegExp(`^${name}`) }).click()
  }

  await step("switching from ⌘K keeps the turn being read where it is", async () => {
    await open(`/${long}`)
    await expect(transcript.locator("[data-block-id]").first()).toBeAttached()
    await transcript.hover()
    await page.mouse.wheel(0, -2500)
    await page.waitForTimeout(1200)
    const before = await reading()
    await toggle("Standard-width chat")
    await page.waitForTimeout(1200)
    const after = await reading()
    expect(after.id).toBe(before.id)
    expect(Math.abs(after.top - before.top)).toBeLessThan(120)
    expect(await width(transcript.locator(".oa-prose").first())).toBeLessThanOrEqual(768)
  })

  await step("at the end, it stays at the end", async () => {
    await page.getByRole("button", { name: /^Jump to latest/ }).first().click()
    const fromEnd = () => transcript.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop))
    await expect.poll(fromEnd).toBeLessThan(3)
    await toggle("Full-width chat")
    await page.waitForTimeout(800)
    expect(await fromEnd()).toBeLessThan(3)
  })
}
