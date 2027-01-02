// Reading back through turns of very different heights (one line, long prose,
// tables, code, late images): nothing on screen jumps, and on touch the app
// never writes the scroll position, which would stop a fling on iOS.
// Feature notes: ../../features/read-back.md
import { mkdirSync, writeFileSync } from "node:fs"
import { png, scrollAndWatch } from "../scroll-watch.mjs"
import { seedChat } from "../seed-chat.mjs"

export default async function readBack({ page, expect, step, run, sandbox, open, phone }) {
  const shots = `${sandbox}/code/demo/shots`
  mkdirSync(shots, { recursive: true })
  const transcript = page.getByLabel("Transcript", { exact: true })
  await page.route(/\.png(\?|$)/, async (route) => {
    // After its turn is drawn, and before it is on screen: one that grows there pushes the text under it, whatever the app does.
    await new Promise((r) => setTimeout(r, 50))
    await route.continue().catch(() => {})
  })

  // Short and all drawn from one page, a few screens more, and one of many pages.
  for (const turns of [12, 40, 160]) {
    for (let i = 4; i < turns; i += 5) writeFileSync(`${shots}/${i}.png`, png(800, 300 + ((i * 70) % 700), 60 + (i % 150)))
    const mark = `${turns}-${run}`
    const id = seedChat(sandbox, { title: `Mixed chat ${mark}`, mark, turns, shape: "mixed" })
    await step(`reading back through ${turns} mixed turns, nothing on screen jumps`, async () => {
      await open(`/${id}`)
      await expect(transcript.getByText(`Final turn ${mark}`)).toBeVisible()
      await page.waitForTimeout(1000)
      // Off the live end, as a reader leaves it (WebKit has no wheel on a phone).
      if (phone) await page.evaluate(scrollAndWatch, { step: -200, frames: 1 })
      else {
        await transcript.hover()
        await page.mouse.wheel(0, -200)
      }
      await page.waitForTimeout(600)
      // Runs of flings with a pause between them: 60,000 px each on a phone.
      const up = { jumps: [], writes: [], travelled: 0, reached: false }
      for (let run = 0; run < 20 && !up.reached; run++) {
        const part = await page.evaluate(scrollAndWatch, { step: phone ? -120 : -90, frames: phone ? 500 : 300, until: `First turn ${mark}` })
        up.jumps.push(...part.jumps)
        up.writes.push(...part.writes)
        up.travelled += part.travelled
        up.reached = part.reached
        await page.waitForTimeout(300)
      }
      console.log(`read-back ${turns}: ${Math.round(up.travelled)} px up, ${up.jumps.length} jumps, ${up.writes.length} writes`)
      for (const w of up.writes.slice(0, 4)) console.log("  write", JSON.stringify(w))
      for (const j of up.jumps.slice(0, 4)) console.log("  jump", JSON.stringify(j))
      expect.soft(up.jumps).toEqual([])
      if (phone) expect.soft(up.writes).toEqual([])
      expect.soft(up.reached).toBe(true)
    })
  }
}
