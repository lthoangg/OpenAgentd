// What a reader sees move while a transcript scrolls, for the journeys that
// read back through one (`scroll-media`, `read-back`).
import { crc32, deflateSync } from "node:zlib"

/** A plain PNG of the given size. */
export function png(width, height, shade) {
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
 * by anything else, and the app's own writes to the scroll position: on iOS
 * one of those stops a fling.
 */
export async function scrollAndWatch({ step, frames, until }) {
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
  // The app's writes, told apart from this loop's by going through the element.
  const native = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")
  const writes = []
  let frame = -1
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get() { return native.get.call(this) },
    set(to) {
      const from = native.get.call(this)
      native.set.call(this, to)
      const by = native.get.call(this) - from
      if (Math.abs(by) >= 1) writes.push({ frame, px: Math.round(by), by: new Error().stack.split("\n").slice(1, 5).map((l) => l.trim().replace(/\?[^:)]*|https?:\/\/[^/]+\/src\//g, "")).join(" < ") })
    },
  })
  const jumps = []
  let travelled = 0
  await atPaint(() => {})
  for (let i = 0; i < frames; i++) {
    frame = i
    if (until && el.textContent.includes(until)) break
    const seen = mark()
    const top = seen?.getBoundingClientRect().top
    const from = el.scrollTop
    native.set.call(el, from + step)
    const moved = el.scrollTop - from
    travelled += Math.abs(moved)
    const now = await atPaint(() => (seen?.isConnected ? seen.getBoundingClientRect().top : null))
    if (now !== null && Math.abs(now - top + moved) >= 2) jumps.push({ frame: i, px: Math.round(now - top + moved), at: seen.closest('[data-window-row]')?.textContent.slice(0, 40) })
    // At the end of what is loaded: the scroll rests, and more comes in.
    if (moved === 0) await new Promise((r) => setTimeout(r, 50))
  }
  box.remove()
  delete el.scrollTop
  return { jumps, writes, travelled, reached: until ? el.textContent.includes(until) : true }
}
