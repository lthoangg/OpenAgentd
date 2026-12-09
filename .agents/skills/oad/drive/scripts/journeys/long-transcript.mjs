// A chat of hundreds of turns: only the turns near the screen are in the page,
// in the Full and the Simple transcript; reading back to the first turn,
// stepping prompts into turns out of the page, a fold opened far up, and a
// reply streaming at the end all still work.
// Feature notes: ../../features/long-transcript.md
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const TURNS = 300
const ROOT = fileURLToPath(new URL("../../../../../../", import.meta.url))

/** Seed a chat straight into the sandbox's database (appv3/crates/db/tests/seed_transcript.rs). */
function seedChat(sandbox, run) {
  const out = execFileSync("cargo", ["test", "-q", "--manifest-path", `${ROOT}appv3/Cargo.toml`, "-p", "appv3-db", "--test", "seed_transcript", "--", "--ignored", "--nocapture"], {
    env: { ...process.env, OAD_SEED_DB: `${sandbox}/data/openagentd.db`, OAD_SEED_WS: `${sandbox}/code/demo`, OAD_SEED_TURNS: String(TURNS), OAD_SEED_TITLE: `Long chat ${run}`, OAD_SEED_MARK: run },
    stdio: ["ignore", "pipe", "inherit"],
  }).toString()
  const id = out.match(/SEEDED id=(\S+)/)?.[1]
  if (!id) throw new Error(`seeding gave no session: ${out}`)
  return id
}

export default async function longTranscript({ page, expect, step, run, sandbox, open, phone, send }) {
  const id = seedChat(sandbox, run)
  const transcript = page.getByLabel("Transcript", { exact: true })
  const nodes = () => page.evaluate(() => document.getElementsByTagName("*").length)
  const rowsInPage = () => page.locator("[data-window-row]").count()
  const jumpToLatest = page.getByRole("button", { name: /^Jump to latest/ }).first()

  /** On screen, not just in the page (`isVisible` is true for a row far above the view). */
  const onScreen = async (locator) => (await locator.count()) > 0 && locator.first().evaluate((el) => {
    const box = el.getBoundingClientRect()
    return box.bottom > 0 && box.top < innerHeight
  })

  /** Scroll up as the reader does (wheel, or swipes on a phone) until `done` (a locator to have on screen, or a test) holds. */
  async function scrollUpUntil(done, seconds = 150) {
    const reached = typeof done === "function" ? done : () => onScreen(done)
    const box = await transcript.boundingBox()
    const x = box.x + box.width / 2
    const cdp = phone ? await page.context().newCDPSession(page) : null
    await page.mouse.move(x, box.y + box.height / 2)
    const until = Date.now() + seconds * 1000
    while (!(await reached())) {
      if (Date.now() > until) throw new Error(`still not there after ${seconds} s`)
      if (cdp) {
        await cdp.send("Input.synthesizeScrollGesture", { x, y: box.y + box.height * 0.15, yDistance: Math.round(box.height * 0.7), speed: 8000, gestureSourceType: "touch", preventFling: false })
        await page.waitForTimeout(250)
      } else {
        await page.mouse.wheel(0, -box.height)
        await page.waitForTimeout(30)
      }
    }
    await cdp?.detach()
  }

  let opened = 0
  await step(`a chat of ${TURNS} turns opens at its last turn, with only the turns near it in the page`, async () => {
    // The most turns in the page at any moment while it opens, not only after.
    await page.addInitScript(() => {
      window.__peakRows = 0
      new MutationObserver(() => {
        window.__peakRows = Math.max(window.__peakRows, document.querySelectorAll("[data-window-row]").length)
      }).observe(document, { childList: true, subtree: true })
    })
    await open(`/${id}`)
    await expect(page.getByLabel("Transcript").getByText(`Final turn ${run}`)).toBeVisible()
    await page.waitForTimeout(1000)
    opened = await nodes()
    expect(await rowsInPage()).toBeLessThan(TURNS / 4)
    // Opening draws the turns near the end, never every loaded turn first.
    const peak = await page.evaluate(() => window.__peakRows)
    console.log(`long-transcript: ${await rowsInPage()} turns in the page after opening, ${peak} at most while it opened`)
    expect(peak).toBeLessThan(40)
  })

  await step("reading back to its first turn keeps the page as small", async () => {
    await scrollUpUntil(page.getByText(`First turn ${run}: refactor billing`))
    // Once the scroll rests, the rows kept for scrolling back go too.
    await expect.poll(nodes, { timeout: 5000 }).toBeLessThan(opened * 1.5)
    await expect(page.getByLabel("Transcript").getByText(`Final turn ${run}`)).toHaveCount(0)
  })

  await step("Jump to latest comes back to the last turn", async () => {
    await jumpToLatest.click()
    await expect(page.getByLabel("Transcript").getByText(`Final turn ${run}`)).toBeVisible()
  })

  if (!phone) {
    await step("the previous-prompt key steps into turns out of the page", async () => {
      // Thirty prompts up is well past the turns kept in the page below the last one.
      await page.getByRole("textbox", { name: "Message input" }).click()
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press("Alt+Meta+ArrowUp")
        await page.waitForTimeout(80)
      }
      // The prompt at the top of the view is about thirty turns up.
      const top = await page.evaluate(() => {
        const view = document.querySelector('[aria-label="Transcript"]').getBoundingClientRect()
        const inView = [...document.querySelectorAll("[data-prompt-id]")].filter((el) => {
          const box = el.getBoundingClientRect()
          return box.bottom > view.top && box.top < view.bottom
        })
        return Number(inView[0]?.textContent?.match(/Turn (\d+)/)?.[1])
      })
      expect(top).toBeGreaterThanOrEqual(TURNS - 33)
      expect(top).toBeLessThanOrEqual(TURNS - 29)
    })
  }

  await step("a reply streams in at the end after reading back", async () => {
    if (await jumpToLatest.isVisible()) await jumpToLatest.click()
    await send(`After reading back ${run}`)
    await expect(page.getByLabel("Transcript").getByText(`Stub reply (chat): After reading back ${run}`)).toBeVisible({ timeout: 20_000 })
  })

  await step("in Simple view, a fold opened near the end is still open after reading far up and back", async () => {
    await open("/settings/chat")
    await page.getByRole("radiogroup", { name: "Detail" }).getByRole("radio", { name: "Simple" }).click()
    await open(`/${id}`)
    await expect(page.getByLabel("Transcript").getByText(`Final turn ${run}`)).toBeVisible()
    const fold = page.getByRole("button", { name: "1 command", expanded: false }).last()
    await fold.click()
    const openFold = page.getByRole("button", { name: "1 command", expanded: true })
    await expect(openFold).toHaveCount(1)
    await expect(page.getByText(`Run the step_${TURNS - 1} tests`)).toBeVisible()
    // Far enough up that the turn leaves the page.
    await scrollUpUntil(async () => (await page.getByText(`Run the step_${TURNS - 1} tests`).count()) === 0)
    await jumpToLatest.click()
    await expect(page.getByLabel("Transcript").getByText(`Final turn ${run}`)).toBeVisible()
    await expect(openFold).toHaveCount(1)
  })

  await step("in Simple view, reading back to the first turn keeps the page as small", async () => {
    await open(`/${id}`)
    await expect(page.getByLabel("Transcript").getByText(`Final turn ${run}`)).toBeVisible()
    await page.waitForTimeout(1000)
    const simpleOpened = await nodes()
    await scrollUpUntil(page.getByText(`First turn ${run}: refactor billing`))
    await expect.poll(nodes, { timeout: 5000 }).toBeLessThan(simpleOpened * 1.5)
  })
}
