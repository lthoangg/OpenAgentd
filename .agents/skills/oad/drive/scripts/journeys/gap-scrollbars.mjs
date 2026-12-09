// On the desktop stage the transcript's scrubber and the sidebar's scrollbar
// sit midway in the gap beside their panel, and their thumbs drag the list.
// Feature notes: ../../features/gap-scrollbars.md
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../../../../../../", import.meta.url))

/** Seed a chat straight into the sandbox's database (appv3/crates/db/tests/seed_transcript.rs). */
function seedChat(sandbox, title, mark, turns) {
  const out = execFileSync("cargo", ["test", "-q", "--manifest-path", `${ROOT}appv3/Cargo.toml`, "-p", "appv3-db", "--test", "seed_transcript", "--", "--ignored", "--nocapture"], {
    env: { ...process.env, OAD_SEED_DB: `${sandbox}/data/openagentd.db`, OAD_SEED_WS: `${sandbox}/code/demo`, OAD_SEED_TURNS: String(turns), OAD_SEED_TITLE: title, OAD_SEED_MARK: mark },
    stdio: ["ignore", "pipe", "inherit"],
  }).toString()
  const id = out.match(/SEEDED id=(\S+)/)?.[1]
  if (!id) throw new Error(`seeding gave no session: ${out}`)
  return id
}

export default async function gapScrollbars({ page, expect, step, run, sandbox, open, phone, seedSession }) {
  if (phone) return // a phone has no stage: native scrolling, nothing in a gap
  // Enough chats in demo for the session list to scroll (made through the API: the sidebar lists those).
  await Promise.all(Array.from({ length: 40 }, (_, i) => seedSession(`Filler ${i} ${run}`)))
  const id = seedChat(sandbox, `Long chat ${run}`, run, 40)

  // The rails are pointer-only and hidden from assistive tech: no role or name reaches them.
  const box = (selector) => page.locator(selector).first().boundingBox()
  const centre = (b) => b.x + b.width / 2

  await step("the transcript's thumb sits midway in the gap right of the chat", async () => {
    await open(`/${id}`)
    await expect(page.getByLabel("Transcript").getByText(`Final turn ${run}`)).toBeVisible()
    const transcript = await page.getByLabel("Transcript", { exact: true }).boundingBox()
    await page.mouse.move(transcript.x + transcript.width / 2, transcript.y + transcript.height / 2)
    const thumb = page.locator("[data-scrubber-thumb]")
    await expect(thumb).toHaveCSS("opacity", "1")
    const chat = await box("main[data-stage-panel]")
    const x = centre(await thumb.boundingBox())
    expect(Math.abs(x - (chat.x + chat.width + 4))).toBeLessThan(1)
  })

  await step("dragging that thumb up reads back up the chat", async () => {
    const thumb = await box("[data-scrubber-thumb]")
    await page.mouse.move(centre(thumb), thumb.y + thumb.height / 2)
    await page.mouse.down()
    await page.mouse.move(centre(thumb), thumb.y - 300, { steps: 8 })
    await page.mouse.up()
    await expect(page.getByLabel("Transcript").getByText(`Final turn ${run}`)).not.toBeInViewport()
  })

  await step("the sidebar's thumb sits midway in the gap right of the sidebar", async () => {
    const list = page.getByRole("complementary").first()
    const expand = list.getByRole("button", { name: "Expand workspace demo" })
    if (await expand.isVisible()) await expand.click()
    await expect(list.getByRole("button", { name: `Filler 0 ${run}`, exact: true }).or(list.getByRole("button", { name: /^Show \d+ more$/ })).first()).toBeVisible()
    const more = list.getByRole("button", { name: /^Show \d+ more$/ })
    while (await more.count()) {
      await more.first().click()
      await page.waitForTimeout(200)
    }
    const rows = await box("[data-sidebar-scroller]")
    await page.mouse.move(rows.x + rows.width / 2, rows.y + rows.height / 2)
    const thumb = page.locator("[data-gap-scrollbar-thumb]")
    await expect(thumb).toHaveCSS("opacity", "1")
    const sidebar = await box("[data-sidebar-panel]")
    expect(Math.abs(centre(await thumb.boundingBox()) - (sidebar.x + sidebar.width + 4))).toBeLessThan(1)
  })

  await step("dragging that thumb up scrolls the session list back (Show more left it at the end)", async () => {
    const before = await page.locator("[data-sidebar-scroller]").evaluate((el) => el.scrollTop)
    const thumb = await box("[data-gap-scrollbar-thumb]")
    await page.mouse.move(centre(thumb), thumb.y + thumb.height / 2)
    await page.mouse.down()
    await page.mouse.move(centre(thumb), thumb.y - 200, { steps: 8 })
    await page.mouse.up()
    expect(await page.locator("[data-sidebar-scroller]").evaluate((el) => el.scrollTop)).toBeLessThan(before - 100)
  })

  await step("with the canvas open the transcript's thumb sits midway between the chat and the canvas", async () => {
    await page.getByRole("button", { name: "Canvas", exact: true }).click()
    const canvas = page.getByRole("complementary", { name: "Canvas" })
    await expect(canvas).toBeVisible()
    await page.waitForTimeout(500)
    const transcript = await page.getByLabel("Transcript", { exact: true }).boundingBox()
    await page.mouse.move(transcript.x + transcript.width / 2, transcript.y + transcript.height / 2)
    const thumb = page.locator("[data-scrubber-thumb]")
    await expect(thumb).toHaveCSS("opacity", "1")
    const chat = await box("main[data-stage-panel]")
    const dock = await box("[data-review-dock]")
    const x = centre(await thumb.boundingBox())
    expect(Math.abs(x - (chat.x + chat.width + dock.x) / 2)).toBeLessThan(1)
  })

  await step("the sidebar's edge still resizes it, above and below the thumb", async () => {
    const sidebar = await box("[data-sidebar-panel]")
    const handle = page.getByRole("separator").first()
    await expect(handle).toBeVisible()
    const before = sidebar.width
    const x = sidebar.x + sidebar.width + 5
    const y = sidebar.y + sidebar.height - 60
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 40, y, { steps: 5 })
    await page.mouse.up()
    expect((await box("[data-sidebar-panel]")).width).toBeGreaterThan(before + 30)
  })
}
