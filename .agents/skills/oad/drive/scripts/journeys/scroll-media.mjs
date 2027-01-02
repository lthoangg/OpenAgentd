// Reading back through a chat of images: images loading and earlier pages
// landing above the reader never move what is on screen.
// Feature notes: ../../features/scroll-media.md
import { mkdirSync, writeFileSync } from "node:fs"
import { png, scrollAndWatch } from "../scroll-watch.mjs"
import { seedChat } from "../seed-chat.mjs"

const TURNS = 120

export default async function scrollMedia({ page, expect, step, run, sandbox, open, phone }) {
  const shots = `${sandbox}/code/demo/shots`
  mkdirSync(shots, { recursive: true })
  for (let i = 0; i < TURNS; i += 2) if (i % 6) writeFileSync(`${shots}/${i}.png`, png(800, 300 + ((i * 70) % 700), 60 + i))
  const id = seedChat(sandbox, { title: `Media chat ${run}`, mark: run, turns: TURNS, shape: "media" })
  const transcript = page.getByLabel("Transcript", { exact: true })
  const speed = phone ? 45 : 60

  await step("a chat of images opens at its last turn", async () => {
    // Slow enough that an image arrives after its turn is drawn.
    await page.route(/\.(png|webm)(\?|$)/, async (route) => {
      await new Promise((r) => setTimeout(r, 150))
      await route.continue().catch(() => {})
    })
    await open(`/${id}`)
    await expect(transcript.getByText(`Final turn ${run}`)).toBeVisible()
    await page.waitForTimeout(1000)
  })

  await step("reading back to the first turn, nothing on screen jumps", async () => {
    // Off the live end by hand, as a reader leaves it.
    await transcript.hover()
    await page.mouse.wheel(0, -200)
    await page.waitForTimeout(300)
    const up = await page.evaluate(scrollAndWatch, { step: -speed, frames: 2500, until: `First turn ${run}` })
    console.log(`scroll-media: ${Math.round(up.travelled)} px up, ${up.jumps.length} jumps`)
    expect(up.jumps).toEqual([])
    expect(up.reached).toBe(true)
  })

  await step("the images near the first turns are loaded", async () => {
    const image = transcript.getByRole("img", { name: /^Screen \d+$/ }).first()
    await expect(image).toBeVisible()
    await expect.poll(() => image.evaluate((el) => el.naturalWidth)).toBe(800)
  })

  await step("reading on again, nothing on screen jumps", async () => {
    const down = await page.evaluate(scrollAndWatch, { step: speed, frames: 400 })
    expect(down.jumps).toEqual([])
  })
}
