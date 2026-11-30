// Long chats in the browser: opening one, scrolling back to its first turn,
// and a reply streaming at its end after that, for one or more web builds
// (see run-transcript.sh, which seeds the sessions and serves the builds).
//
//   ROOT=<repo> TARGETS=before=http://localhost:5207,after=http://localhost:5208 \
//   API=http://127.0.0.1:8797/api CASES='[{"name":"chat 2000","id":"…","style":"detailed","stream":true}]' \
//   bun scripts/perf/transcript_measure.mjs
//
// RUNS (default 1) runs per case and target; MATCH picks the cases whose name
// holds it; BACK_LIMIT_S (default 240) caps the way back; OUT is where the
// raw samples go as JSON.
//
// Each case opens a fresh browser profile with its transcript style set,
// waits for the newest turn (`Final turn <mark>`), then:
// 1. scrolls up from the end the way a reader does — the mouse wheel on a
//    desktop, swipes on a phone — for GESTURES (default 30) gestures, loading
//    earlier turns on the way, timing long tasks and frames (`scroll_*`);
// 2. goes back to the first prompt (`First turn <mark>`). SCROLL=jump (the
//    default) drags to the top of what is loaded and waits for the app to draw
//    more, again and again, as with the scroll bar: quick at any length.
//    SCROLL=read keeps reading with gestures all the way, which is the real
//    thing and takes minutes on a slowed phone (`back_*` long tasks then too);
// 3. with `stream`, goes back to the end and sends a prompt the stub echoes a
//    word every 20 ms, timing the frames while it streams.
// With `openFolds`, every tenth closed fold that comes into view is opened.
import { createRequire } from "node:module"
import { writeFileSync } from "node:fs"
import os from "node:os"

const env = (name) => process.env[name] ?? (() => { throw new Error(`transcript_measure: set ${name}`) })()
const { chromium } = createRequire(`${env("ROOT")}/scripts/readme-shots/`)("playwright/test")
const TARGETS = env("TARGETS").split(",").map((entry) => ({ label: entry.slice(0, entry.indexOf("=")), url: entry.slice(entry.indexOf("=") + 1) }))
const API = env("API")
const CASES = JSON.parse(env("CASES"))
const MARK = process.env.MARK ?? "zebra-quartz-marker"
const RUNS = Number(process.env.RUNS ?? 1)
const MATCH = process.env.MATCH ?? ""
const BACK_LIMIT_S = Number(process.env.BACK_LIMIT_S ?? 240)
const SCROLL = process.env.SCROLL ?? "jump"
const GESTURES = Number(process.env.GESTURES ?? 30)
if (SCROLL !== "jump" && SCROLL !== "read") throw new Error("transcript_measure: SCROLL is jump or read")

const PROFILES = {
  desktop: { context: { viewport: { width: 1440, height: 900 } }, cpu: 1 },
  "phone-4x": { context: { viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true }, cpu: 4 },
}

const round = (x) => Math.round(x * 10) / 10
const sorted = (xs) => [...xs].sort((a, b) => a - b)
const median = (xs) => sorted(xs)[Math.floor(xs.length / 2)]
const spread = (xs) => `${round(median(xs))}/${round(Math.min(...xs))}/${round(Math.max(...xs))}`

/** Runs in the page before the app: long tasks and frame times. */
function init({ style, off }) {
  localStorage.setItem("oa.display.v1", JSON.stringify({ state: { transcriptStyle: style, detailSeeded: true }, version: 0 }))
  // The draw window's switch, for comparing a build with itself.
  if (off) localStorage.setItem("oa.transcript.window", "off")
  const perf = (window.__perf = { long: [], frames: [], raf: 0 })
  new PerformanceObserver((list) => { for (const e of list.getEntries()) perf.long.push(e.duration) }).observe({ type: "longtask", buffered: true })
  perf.countFrames = (on) => {
    cancelAnimationFrame(perf.raf)
    if (!on) return
    perf.frames = []
    let last = performance.now()
    const tick = (now) => { perf.frames.push(now - last); last = now; perf.raf = requestAnimationFrame(tick) }
    perf.raf = requestAnimationFrame(tick)
  }
  perf.seenFolds = 0
  perf.opened = 0
  /** Whether `first` is on screen with the transcript at its top; opens every tenth fold in view when asked. */
  perf.look = (first, openFolds) => {
    const root = document.querySelector('[aria-label="Transcript"]')
    const view = root.getBoundingClientRect()
    if (openFolds) {
      for (const button of root.querySelectorAll('button[aria-expanded="false"][aria-controls]')) {
        const box = button.getBoundingClientRect()
        if (box.bottom < view.top || box.top > view.bottom || button.dataset.perfSeen) continue
        button.dataset.perfSeen = "1"
        if (perf.seenFolds++ % 10 === 0) { button.click(); perf.opened++ }
      }
    }
    if (root.scrollTop > 2) return false
    // Not the run's prompt pinned above a page that does not hold it yet.
    for (const el of root.querySelectorAll("[data-prompt-id]:not([data-pinned-prompt])")) {
      if (!(el.textContent ?? "").includes(first)) continue
      const box = el.getBoundingClientRect()
      return box.bottom > view.top && box.top < view.bottom
    }
    return false
  }
}

/** One reader's gesture up: a burst of wheel steps on a desktop, a swipe with a pause after it on a phone. */
async function gestureUp(page, cdp, profile) {
  const { width, height } = profile.context.viewport
  if (profile.context.hasTouch) {
    // A swipe of most of the screen, let go to fling as a thumb does.
    await cdp.send("Input.synthesizeScrollGesture", { x: width / 2, y: height * 0.15, yDistance: Math.round(height * 0.7), speed: 8000, gestureSourceType: "touch", preventFling: false })
    // A thumb lifts between swipes; at rest the app tops up what is above.
    await page.waitForTimeout(250)
  } else {
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, -Math.round(height / 2))
      await page.waitForTimeout(16)
    }
  }
}

const transcriptTop = (page) => page.evaluate(() => {
  const root = document.querySelector('[aria-label="Transcript"]')
  return { top: root.scrollTop, height: root.scrollHeight }
})

/**
 * To the top of what is loaded, as when the scroll bar is dragged there, then
 * a roll of the wheel up (at the top a scroll moves nothing and fires no scroll
 * event; the wheel is how a reader asks for more there). Waits until the app
 * draws more above (the view moves off the top) or two quiet seconds pass.
 */
async function jumpUp(page) {
  await page.evaluate(() => { document.querySelector('[aria-label="Transcript"]').scrollTop = 0 })
  await page.mouse.wheel(0, -120)
  const before = await transcriptTop(page)
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(100)
    const now = await transcriptTop(page)
    if (now.top > 2 || now.height !== before.height) return
  }
}

/** Up until `first` is on screen at the top, or the limit passes. */
async function scrollBack(page, cdp, profile, first, openFolds) {
  const { width, height } = profile.context.viewport
  await page.mouse.move(width / 2, height / 2)
  const started = Date.now()
  let shown = started
  let steps = 0
  while (Date.now() - started < BACK_LIMIT_S * 1000) {
    if (await page.evaluate(([f, o]) => window.__perf.look(f, o), [first, openFolds])) return { ms: Date.now() - started, reached: true, steps }
    if (process.env.PROGRESS && Date.now() - shown > 10_000) {
      shown = Date.now()
      console.error(`  … ${await page.evaluate(() => {
        const root = document.querySelector('[aria-label="Transcript"]')
        return `top ${Math.round(root.scrollTop)} of ${root.scrollHeight}, first prompt "${root.querySelector("[data-prompt-id]")?.textContent?.slice(0, 24)}", ${document.getElementsByTagName("*").length} nodes`
      })}`)
    }
    if (SCROLL === "jump") await jumpUp(page)
    else await gestureUp(page, cdp, profile)
    steps++
  }
  return { ms: Date.now() - started, reached: false, steps }
}

const startTiming = (page) => page.evaluate(() => { window.__perf.long = []; window.__perf.countFrames(true) })
const stopTiming = (page) => page.evaluate(() => { window.__perf.countFrames(false); return { long: window.__perf.long, frames: window.__perf.frames } })

async function heapMb(cdp) {
  await cdp.send("HeapProfiler.collectGarbage")
  return (await cdp.send("Runtime.getHeapUsage")).usedSize / 1e6
}

const nodes = (page) => page.evaluate(() => document.getElementsByTagName("*").length)
/** Rows the transcript has in the page, at every level. */
const rows = (page) => page.evaluate(() => document.querySelectorAll("[data-window-row]").length)

async function sessionRunning(id) {
  const res = await fetch(`${API}/agent/sessions/${id}`)
  if (!res.ok) throw new Error(`GET the session answered ${res.status}`)
  return (await res.json()).running === true
}

async function measure(browser, profile, target, kase, run) {
  const context = await browser.newContext({ ...profile.context, reducedMotion: "reduce", deviceScaleFactor: 1 })
  await context.addInitScript(init, { style: kase.style, off: Boolean(kase.off) })
  const page = await context.newPage()
  page.setDefaultTimeout(60_000)
  const cdp = await context.newCDPSession(page)
  if (profile.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpu })
  const out = {}
  try {
    await page.goto(`${target.url}/${kase.id}`, { waitUntil: "commit" })
    await page.getByText(`Final turn ${MARK}`).last().waitFor()
    await page.waitForTimeout(2500)
    out.open_nodes = await nodes(page)
    out.open_rows = await rows(page)
    out.open_heap_mb = await heapMb(cdp)

    // A reader's scroll up from the end, the same length at any session size.
    const { width, height } = profile.context.viewport
    await page.mouse.move(width / 2, height / 2)
    await startTiming(page)
    for (let i = 0; i < GESTURES; i++) {
      await gestureUp(page, cdp, profile)
      await page.evaluate((o) => window.__perf.look("", o), Boolean(kase.openFolds))
    }
    const scrolled = await stopTiming(page)
    out.scroll_long_task_max_ms = Math.max(0, ...scrolled.long)
    out.scroll_long_tasks = scrolled.long.length
    out.scroll_frames_over_50 = scrolled.frames.filter((f) => f > 50).length
    out.scroll_nodes = await nodes(page)

    await startTiming(page)
    const back = await scrollBack(page, cdp, profile, `First turn ${MARK}`, Boolean(kase.openFolds))
    const seen = await stopTiming(page)
    out.back_reached = back.reached ? 1 : 0
    out.back_ms = back.ms
    out.back_steps = back.steps
    out.back_folds_opened = await page.evaluate(() => window.__perf.opened)
    if (SCROLL === "read") {
      // Jumps draw a whole page at once by design; only gestures are timed.
      out.back_long_task_max_ms = Math.max(0, ...seen.long)
      out.back_long_tasks = seen.long.length
      out.back_frames_over_50 = seen.frames.filter((f) => f > 50).length
    }
    await page.waitForTimeout(1500)
    out.back_nodes = await nodes(page)
    out.back_rows = await rows(page)
    out.back_heap_mb = await heapMb(cdp)

    if (kase.stream) {
      // Back to the end, the way a reader does.
      await page.getByRole("button", { name: /^Jump to latest/ }).first().click()
      await page.getByText(`Final turn ${MARK}`).last().waitFor()
      await page.waitForTimeout(1500)
      out.end_nodes = await nodes(page)
      const word = `${profile === PROFILES.desktop ? "desk" : "phone"}${run}${target.label}`
      const reply = Array.from({ length: 30 }, (_, i) => `Part ${i}: rounding happens once at the invoice level, and tax lines keep four decimals until the total.`).join("\n\n")
      const box = page.getByRole("textbox", { name: "Message input" })
      await box.fill(`Stream ${word}\n\n${reply}`)
      await startTiming(page)
      await page.getByRole("button", { name: "Send message" }).click()
      let ran = false
      for (let i = 0; i < 2400; i++) {
        if (await sessionRunning(kase.id)) ran = true
        else if (ran) break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      if (!ran) throw new Error("the reply never showed as running")
      const streamed = await stopTiming(page)
      out.stream_frame_max_ms = Math.max(...streamed.frames)
      out.stream_frames_over_50 = streamed.frames.filter((f) => f > 50).length
      out.stream_long_task_max_ms = Math.max(0, ...streamed.long)
      out.stream_nodes = await nodes(page)
    }
    return out
  } finally {
    await context.close()
  }
}

const results = { meta: { at: new Date().toISOString(), runs: RUNS, cores: os.cpus().length, load_before: os.loadavg()[0], targets: TARGETS }, cases: {} }
const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }))
results.meta.browser = `${browser.browserType().name()} ${browser.version()}`
try {
  for (const [profileName, profile] of Object.entries(PROFILES)) {
    for (const kase of CASES) {
      const name = `${profileName} ${kase.name}`
      if (!name.includes(MATCH)) continue
      for (let run = 0; run < RUNS; run++) {
        // Alternating, so a machine that warms up moves every target the same way.
        for (const target of TARGETS) {
          // One case failing (a build that freezes past a timeout) leaves the rest to run.
          const sample = await measure(browser, profile, target, kase, run).catch((error) => {
            console.error(`[transcript] ${name} ${target.label} run ${run + 1} FAILED: ${error.message.split("\n")[0]}`)
            return null
          })
          if (!sample) continue
          console.error(`[transcript] ${name} ${target.label} run ${run + 1}: open ${sample.open_nodes} nodes, back ${sample.back_nodes} nodes in ${round(sample.back_ms)} ms (reached ${sample.back_reached}), longest task scrolling ${round(sample.scroll_long_task_max_ms)} ms`)
          const byLabel = ((results.cases[name] ??= {})[target.label] ??= {})
          for (const [key, value] of Object.entries(sample)) (byLabel[key] ??= []).push(value)
        }
      }
    }
  }
} finally {
  await browser.close()
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(results, null, 2))
  for (const [name, byLabel] of Object.entries(results.cases)) {
    for (const [label, samples] of Object.entries(byLabel)) {
      console.log(`BENCH [${label}] ${name} ${Object.entries(samples).map(([key, xs]) => `${key}=${xs.length > 1 ? spread(xs) : round(xs[0])}`).join(" ")}`)
    }
    const open = (label) => median(byLabel[label]?.back_nodes ?? [0]) / Math.max(1, median(byLabel[label]?.open_nodes ?? [1]))
    console.log(`RATIO ${name}: ${TARGETS.map((t) => `${t.label} back/open nodes ${round(open(t.label))}x`).join("; ")}`)
  }
}
