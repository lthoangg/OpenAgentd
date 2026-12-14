// Read back in a long chat: a summary of earlier messages starting mid-turn,
// the turn ending after it, and Stop each reload the chat, and leave the
// reader where they were.
// Feature notes: ../../features/compaction-scroll.md
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

// Past the newest history page (500 rows at most), so reading back loads an earlier one.
const TURNS = 300
const ROOT = fileURLToPath(new URL("../../../../../../", import.meta.url))

/** Seed a finished chat straight into the sandbox's database (appv3/crates/db/tests/seed_transcript.rs). */
function seedChat(sandbox, run, turns) {
  const out = execFileSync("cargo", ["test", "-q", "--manifest-path", `${ROOT}appv3/Cargo.toml`, "-p", "appv3-db", "--test", "seed_transcript", "--", "--ignored", "--nocapture"], {
    env: { ...process.env, OAD_SEED_DB: `${sandbox}/data/openagentd.db`, OAD_SEED_WS: `${sandbox}/code/demo`, OAD_SEED_TURNS: String(turns), OAD_SEED_TITLE: `Compaction scroll ${run}`, OAD_SEED_MARK: run },
    stdio: ["ignore", "pipe", "inherit"],
  }).toString()
  const id = out.match(/SEEDED id=(\S+)/)?.[1]
  if (!id) throw new Error(`seeding gave no session: ${out}`)
  return id
}

export default async function compactionScroll({ page, expect, step, run, sandbox, open, phone, send, api, history, modelRequests }) {
  const id = seedChat(sandbox, run, TURNS)
  const transcript = page.getByLabel("Transcript", { exact: true })
  const jumpToLatest = page.getByRole("button", { name: /^Jump to latest/ }).first()
  const prompt = `Read back ${run} drive:slow-summary 3\ndrive:shell sleep 40`

  /** The number of the first seeded prompt ("Turn N") on screen. */
  const topTurn = () => page.evaluate(() => {
    const view = document.querySelector('[aria-label="Transcript"]').getBoundingClientRect()
    const inView = [...document.querySelectorAll("[data-prompt-id]")].filter((el) => {
      const box = el.getBoundingClientRect()
      return box.bottom > view.top && box.top < view.bottom
    })
    return Number(inView[0]?.textContent?.match(/Turn (\d+)/)?.[1] ?? NaN)
  })

  /** Scroll up as the reader does (wheel, or swipes on a phone) until `done()` holds. */
  async function scrollUpUntil(done, seconds = 150) {
    const box = await transcript.boundingBox()
    const x = box.x + box.width / 2
    const cdp = phone ? await page.context().newCDPSession(page) : null
    await page.mouse.move(x, box.y + box.height / 2)
    const until = Date.now() + seconds * 1000
    while (!(await done())) {
      if (Date.now() > until) throw new Error(`still not there after ${seconds} s`)
      if (cdp) {
        await cdp.send("Input.synthesizeScrollGesture", { x, y: box.y + box.height * 0.05, yDistance: Math.round(box.height * 0.9), speed: 20000, gestureSourceType: "touch", preventFling: false })
        await page.waitForTimeout(100)
      } else {
        await page.mouse.wheel(0, -box.height)
        await page.waitForTimeout(30)
      }
    }
    await cdp?.detach()
    await page.waitForTimeout(600)
  }

  // Summarize before every model call after the first: the stub reports 10 prompt tokens.
  const before = await api("GET", "/settings/summarization")
  await api("PUT", "/settings/summarization", { ...before, prompt_token_threshold: 5 })
  try {
    let reading = NaN
    await step("a long chat opens at its last turn", async () => {
      await open(`/${id}`)
      await expect(transcript.getByText(`Final turn ${run}`)).toBeVisible()
    })

    const ours = () => modelRequests().filter((r) => r.stream && JSON.stringify(r.request).includes(run))
    const summarized = () => ours().some((r) => r.answer[1].startsWith("Stub summary ("))
    await step("the reader scrolls up while a command runs", async () => {
      await send(prompt)
      await expect(transcript.getByText("sleep 40").first()).toBeVisible()
      await scrollUpUntil(async () => (await topTurn()) < 100)
      reading = await topTurn()
      // In place before the summary starts, as when it starts while reading.
      expect(summarized()).toBe(false)
      await expect(jumpToLatest).toBeVisible()
    })

    await step("a summary starts and the turn ends, and the reader stays where they were", async () => {
      await expect.poll(summarized, { timeout: 90_000 }).toBe(true)
      await expect.poll(async () => (await history(id)).running, { timeout: 30_000 }).toBeFalsy()
      // The end-of-turn reload lands after the turn ends.
      await page.waitForTimeout(1500)
      expect(await topTurn()).toBe(reading)
      await expect(jumpToLatest).toBeVisible()
    })

    /** The next reload of the newest history page (not an earlier page, not the rows since a sync). */
    const nextReload = () => page.waitForResponse((r) => {
      const url = new URL(r.url())
      return url.pathname.endsWith(`/agent/${id}/history`) && url.search === ""
    }, { timeout: 15_000 })
    /** `reload` runs and the same prompt is still first on screen. */
    async function staysThrough(reload) {
      const reloaded = nextReload()
      await reload()
      await reloaded
      await page.waitForTimeout(800)
      expect(await topTurn()).toBe(reading)
      await expect(jumpToLatest).toBeVisible()
    }

    await step("Jump to latest shows the summary and the reply", async () => {
      await jumpToLatest.click()
      await expect(page.getByRole("region", { name: "Earlier messages summarized" })).toBeVisible()
      await expect(transcript.getByText(/^Stub reply \(chat\): /).last()).toBeVisible()
    })

    await step("Stop reloads the chat, and the reader stays", async () => {
      // This turn runs its command, not a summary first.
      await api("PUT", "/settings/summarization", before)
      await send(`Stop me ${run}\ndrive:shell sleep 60`)
      await expect(page.getByRole("button", { name: "Stop generation" })).toBeVisible()
      await scrollUpUntil(async () => (await topTurn()) < 100)
      reading = await topTurn()
      await staysThrough(() => page.getByRole("button", { name: "Stop generation" }).click())
      await expect.poll(async () => (await history(id)).running, { timeout: 20_000 }).toBeFalsy()
    })
  } finally {
    await api("PUT", "/settings/summarization", before)
  }
}
