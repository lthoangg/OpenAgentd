// Wrap a screenshot in a device frame: a macOS window for desktop shots, an
// iPhone (Dynamic Island, status bar, home indicator) for phone shots. The
// frame is drawn in HTML and photographed with a transparent background, so it
// sits on GitHub's light and dark pages alike.
//
// The desktop app has no title bar: macOS overlays the traffic lights on the
// app's own header, in the room the app leaves for them. So a desktop shot must
// be taken in that layout (capture.mjs's `macDesktopShell`), and the lights are
// drawn over it where the shell puts them (desktop/src-tauri/src/window.rs).
//
//   bun frame.mjs desktop in.png out.webp
//   bun frame.mjs phone in.webp out.webp
//
// capture.mjs calls `frameShot` for every scene; the CLI reframes an image
// that already exists. Input is a 2x screenshot (deviceScaleFactor 2).
import { chromium } from "playwright"
import { readFileSync, rmSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { extname } from "node:path"

// iPhone 17 Pro geometry in points: 402x874 screen, 62pt status bar, 34pt home indicator area.
export const PHONE_STATUS_BAR = 62
export const PHONE_HOME_AREA = 34
// macOS 26+ traffic lights in points: three 14pt lights 10pt apart (62pt in
// all), from x = 20 in the window, centred 26pt down (the middle of the first
// panel's 36pt header, which starts 8pt in).
const LIGHT = 14
const LIGHT_GAP = 10
const LIGHTS_LEFT = 20
const LIGHTS_MIDDLE = 26

export function toWebp(src, dest) {
  const r = spawnSync("cwebp", ["-quiet", "-q", "88", "-m", "6", "-alpha_q", "100", src, "-o", dest])
  if (r.status !== 0) throw new Error(`cwebp failed for ${src}`)
}

const SIGNAL = `<svg width="19" height="12" viewBox="0 0 19 12"><rect x="0" y="7.5" width="3.2" height="4.5" rx="1"/><rect x="5" y="5" width="3.2" height="7" rx="1"/><rect x="10" y="2.5" width="3.2" height="9.5" rx="1"/><rect x="15" y="0" width="3.2" height="12" rx="1"/></svg>`
const WIFI = `<svg width="17" height="12" viewBox="0 0 17 12"><path d="M8.5 2.4c2.4 0 4.6.9 6.3 2.5l1.3-1.3A10.6 10.6 0 0 0 8.5.5C5.6.5 2.9 1.6.9 3.6l1.3 1.3a8.8 8.8 0 0 1 6.3-2.5Zm0 3.7c1.4 0 2.7.5 3.7 1.5l1.3-1.3a7 7 0 0 0-10 0l1.3 1.3c1-1 2.3-1.5 3.7-1.5Zm0 3.6c-.5 0-1 .2-1.3.5l1.3 1.3 1.3-1.3c-.3-.3-.8-.5-1.3-.5Z"/></svg>`
const BATTERY = `<svg width="27" height="13" viewBox="0 0 27 13"><rect x=".5" y=".5" width="23" height="12" rx="3.8" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2.5"/><path d="M25 4.5v4c.8-.3 1.4-1.1 1.4-2s-.6-1.7-1.4-2Z" opacity=".45"/></svg>`

const CSS = `
  * { box-sizing: border-box; margin: 0; }
  html, body { background: transparent; }
  body { font-family: -apple-system, "SF Pro Text", "Inter Variable", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  #frame { display: inline-block; padding: var(--pad); }
  img { display: block; width: var(--w); height: var(--h); }

  /* macOS window */
  .window { position: relative; border-radius: 12px; overflow: hidden; background: var(--bar);
    box-shadow: 0 0 0 1px var(--edge), 0 2px 6px rgba(0,0,0,.10), 0 24px 60px -12px rgba(0,0,0,.38); }
  .window.dark { box-shadow: 0 0 0 1px rgba(0,0,0,.85), inset 0 0 0 1px rgba(255,255,255,.10), 0 2px 6px rgba(0,0,0,.3), 0 24px 60px -12px rgba(0,0,0,.6); }
  .lights { position: absolute; left: ${LIGHTS_LEFT}px; top: ${LIGHTS_MIDDLE - LIGHT / 2}px; display: flex; gap: ${LIGHT_GAP}px; }
  .lights i { width: ${LIGHT}px; height: ${LIGHT}px; border-radius: 50%; box-shadow: inset 0 0 0 .5px rgba(0,0,0,.18); }
  .lights i:nth-child(1) { background: #FF5F57; }
  .lights i:nth-child(2) { background: #FEBC2E; }
  .lights i:nth-child(3) { background: #28C840; }
  .window.dark .lights i { box-shadow: inset 0 0 0 .5px rgba(255,255,255,.12); }

  /* iPhone */
  .phone { position: relative; padding: 4px; border-radius: 72px;
    background: linear-gradient(145deg, #8E8E93 0%, #3A3A3C 18%, #1C1C1E 50%, #3A3A3C 82%, #8E8E93 100%);
    box-shadow: 0 2px 6px rgba(0,0,0,.18), 0 30px 70px -14px rgba(0,0,0,.45); }
  .bezel { padding: 11px; border-radius: 68px; background: #050505; }
  .screen { position: relative; overflow: hidden; border-radius: 57px; background: var(--bar); }
  .status { height: ${PHONE_STATUS_BAR}px; display: flex; align-items: center; justify-content: space-between; padding: 0 34px 0 52px; color: var(--ink); }
  .status .time { font-size: 17px; font-weight: 600; letter-spacing: -.01em; padding-top: 4px; }
  .status .icons { display: flex; gap: 6px; align-items: center; padding-top: 4px; }
  .status svg { fill: currentColor; display: block; }
  .island { position: absolute; top: 11px; left: 50%; transform: translateX(-50%); width: 125px; height: 37px; border-radius: 19px; background: #000; }
  .home { height: ${PHONE_HOME_AREA}px; background: var(--foot); position: relative; }
  .home::after { content: ""; position: absolute; left: 50%; bottom: 8px; transform: translateX(-50%); width: 140px; height: 5px; border-radius: 3px; background: var(--ink); }
  .btn { position: absolute; width: 4px; border-radius: 2px; background: linear-gradient(90deg, #2C2C2E, #6E6E73); }
  .btn.l { left: -3px; } .btn.r { right: -3px; background: linear-gradient(90deg, #6E6E73, #2C2C2E); }
`

function html(device, dataUrl, w, h) {
  const img = `<img id="shot" src="${dataUrl}">`
  const body =
    device === "phone"
      ? `<div class="phone">
           <span class="btn l" style="top:150px;height:34px"></span>
           <span class="btn l" style="top:210px;height:64px"></span>
           <span class="btn l" style="top:286px;height:64px"></span>
           <span class="btn r" style="top:240px;height:100px"></span>
           <div class="bezel"><div class="screen">
             <div class="status"><span class="time">9:41</span><span class="icons">${SIGNAL}${WIFI}${BATTERY}</span></div>
             <div class="island"></div>
             ${img}
             <div class="home"></div>
           </div></div>
         </div>`
      : `<div class="window">${img}<div class="lights"><i></i><i></i><i></i></div></div>`
  return `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head>
    <body><div id="frame" style="--w:${w}px;--h:${h}px;--pad:${device === "phone" ? 44 : 40}px">${body}</div></body></html>`
}

/**
 * Frame `input` (a PNG or WebP screenshot at `scale`x) as `device` and write
 * `output` (.png or .webp). The bar colours are sampled from the screenshot's
 * own top and bottom edges so the chrome matches whichever theme it shows.
 */
export async function frameShot(browser, { input, output, device, scale = 2 }) {
  if (device !== "phone" && device !== "desktop") throw new Error(`unknown device: ${device}`)
  const mime = extname(input).toLowerCase() === ".webp" ? "image/webp" : "image/png"
  const dataUrl = `data:${mime};base64,${readFileSync(input).toString("base64")}`
  const page = await browser.newPage({ deviceScaleFactor: scale, viewport: { width: 800, height: 600 } })
  try {
    const size = await page.evaluate(async (src) => {
      const i = new Image()
      i.src = src
      await i.decode()
      return { w: i.naturalWidth, h: i.naturalHeight }
    }, dataUrl)
    await page.setContent(html(device, dataUrl, size.w / scale, size.h / scale))
    await page.evaluate(async () => {
      const img = document.getElementById("shot")
      await img.decode()
      const c = document.createElement("canvas")
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const g = c.getContext("2d")
      g.drawImage(img, 0, 0)
      const at = (x, y) => g.getImageData(x, y, 1, 1).data
      const css = ([r, gr, b]) => `rgb(${r},${gr},${b})`
      const top = at(4, 4)
      const foot = at(4, c.height - 4)
      const dark = 0.2126 * top[0] + 0.7152 * top[1] + 0.0722 * top[2] < 128
      const frame = document.getElementById("frame")
      frame.style.setProperty("--bar", css(top))
      frame.style.setProperty("--foot", css(foot))
      frame.style.setProperty("--ink", dark ? "#fff" : "#000")
      frame.style.setProperty("--edge", dark ? "rgba(0,0,0,.85)" : "rgba(0,0,0,.14)")
      document.querySelector(".window")?.classList.toggle("dark", dark)
    })
    await page.evaluate(() => document.fonts.ready)
    const el = page.locator("#frame")
    if (output.endsWith(".webp")) {
      const png = output.replace(/\.webp$/, ".frame.png")
      await el.screenshot({ path: png, omitBackground: true })
      toWebp(png, output)
      rmSync(png, { force: true })
    } else {
      await el.screenshot({ path: output, omitBackground: true })
    }
  } finally {
    await page.close()
  }
}

if (import.meta.main) {
  const [device, input, output] = process.argv.slice(2)
  if (!device || !input || !output) {
    console.error("usage: bun frame.mjs <desktop|phone> <input.png|webp> <output.png|webp>")
    process.exit(1)
  }
  const browser = await chromium.launch()
  try {
    await frameShot(browser, { input, output, device })
    console.log(`  ✓ ${output}`)
  } finally {
    await browser.close()
  }
}
