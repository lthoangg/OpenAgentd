// Reading back through a chat of images: images loading and earlier pages
// landing above the reader never move what is on screen.
// Feature notes: ../../features/scroll-media.md
import { mkdirSync, writeFileSync } from "node:fs"
import { crc32, deflateSync } from "node:zlib"
import { seedChat } from "../seed-chat.mjs"

const TURNS = 120

/** A plain PNG of the given size. */
function png(width, height, shade) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head[8] = 8 // bits a sample; the zeros after it: greyscale, not interlaced
  const rows = Buffer.alloc((width + 1) * height, shade)
  for (let y = 0; y < height; y++) rows[y * (width + 1)] = 0
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))])
}

/**
 * In the page: scroll by `step` px a frame until `until` is in the page or
 * the frames run out, and return the frames where something on screen moved
 * by anything else.
 */
async function scrollAndWatch({ step, frames, until }) {
  const view = document.querySelector('[aria-label="Transcript"]')
  let el = view
  while (el && !/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement
  const box = document.createElement("div")
  box.style.cssText = "position:fixed;top:0;left:0;height:1px;width:1px;visibility:hidden"
  document.body.append(box)
  let painted = null
  new ResizeObserver(() => painted?.()).observe(box)
  let n = 0
  /** `read()` last before the next paint, with whatever that frame changed made up for. */
  const atPaint = (read) => new Promise((resolve) => {
    requestAnimationFrame(() => {
      painted = () => { painted = null; resolve(read()) }
      box.style.width = `${1 + (++n % 2)}px`
    })
  })
  const mark = () => {
    const edge = el.getBoundingClientRect()
    return [...el.querySelectorAll("[data-block-id] :is(p, li, pre)")].find((b) => {
      const at = b.getBoundingClientRect()
      return at.height > 0 && at.top > edge.top && at.top < edge.bottom
    })
  }
  const jumps = []
  let travelled = 0
  await atPaint(() => {})
  for (let i = 0; i < frames; i++) {
    if (until && el.textContent.includes(until)) break
    const seen = mark()
    const top = seen?.getBoundingClientRect().top
    const from = el.scrollTop
    el.scrollTop = from + step
    const moved = el.scrollTop - from
    travelled += Math.abs(moved)
    const now = await atPaint(() => (seen?.isConnected ? seen.getBoundingClientRect().top : null))
    if (now !== null && Math.abs(now - top + moved) >= 2) jumps.push({ frame: i, px: Math.round(now - top + moved) })
    // At the end of what is loaded: the scroll rests, and more comes in.
    if (moved === 0) await new Promise((r) => setTimeout(r, 50))
  }
  box.remove()
  return { jumps, travelled, reached: until ? el.textContent.includes(until) : true }
}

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
