// Opening and scrolling big files and diffs in the viewer benchmark page
// (web/scripts/perf-viewers), built from one or two checkouts by
// run-viewers.sh, in Chromium at desktop size and on a phone with a 4x
// slower CPU.
//
//   ROOT=<repo> TARGETS=base=http://localhost:5297,head=http://localhost:5298 \
//   bun scripts/perf/viewers_measure.mjs
//
// RUNS (default 3) per case and target, alternating targets; MATCH picks
// cases whose name holds it; OUT is where the raw samples go as JSON.
//
// Per case:
// - first_lines_ms: from the render call to the frame that drew line 1.
// - settled_ms: to the end of the last long task, once the page has been
//   quiet for 1.5 s (a large file swaps in its highlighted lines late).
// - blocked_ms / max_task_ms: main-thread time over 50 ms per task, and the
//   longest task, from the render call until settled.
// - nodes: elements in the page once settled. heap_mb: JS heap after a GC.
// - scroll_max_task_ms / scroll_frame_max_ms / scroll_frames_over_50:
//   scrolling a screen per frame for 90 frames, then to the end and back.
import { createRequire } from "node:module"
import { writeFileSync } from "node:fs"
import os from "node:os"

const env = (name) => process.env[name] ?? (() => { throw new Error(`viewers_measure: set ${name}`) })()
const { chromium } = createRequire(`${env("ROOT")}/scripts/readme-shots/`)("playwright/test")
const TARGETS = env("TARGETS").split(",").map((entry) => ({ label: entry.slice(0, entry.indexOf("=")), url: entry.slice(entry.indexOf("=") + 1) }))
const RUNS = Number(process.env.RUNS ?? 3)
const MATCH = process.env.MATCH ?? ""
const PAGE = "/scripts/perf-viewers/index.html"

const PROFILES = {
  desktop: { context: { viewport: { width: 1440, height: 900 } }, cpu: 1, wrap: true },
  "phone-4x": { context: { viewport: { width: 402, height: 874 }, hasTouch: true, isMobile: true }, cpu: 4, wrap: false },
}
const CASES = [
  ["file", 10_000],
  ["file", 50_000],
  ["file", 200_000],
  ["diff", 20_000],
]

const round = (x) => Math.round(x * 10) / 10
const sorted = (xs) => [...xs].sort((a, b) => a - b)
const median = (xs) => sorted(xs)[Math.floor(xs.length / 2)]
const spread = (xs) => `${round(median(xs))}/${round(Math.min(...xs))}/${round(Math.max(...xs))}`

function init() {
  const perf = (window.__vperf = { long: [] })
  new PerformanceObserver((list) => { for (const e of list.getEntries()) perf.long.push([e.startTime, e.duration]) }).observe({ type: "longtask", buffered: true })
}

/** Runs in the page: render, time the first lines, wait until quiet, then scroll. */
async function inPage({ kind, lines, wrap }) {
  const perf = window.__vperf
  const afterFrame = () => new Promise((resolve) => requestAnimationFrame(() => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => resolve(performance.now())
    channel.port2.postMessage(0)
  }))
  const firstSelector = kind === "file" ? '[data-line="1"]' : "[data-bench-scroll] pre"
  const first = new Promise((resolve, reject) => {
    setTimeout(() => reject(new Error(`no ${firstSelector} within 120 s`)), 120_000)
    const observer = new MutationObserver(() => {
      if (document.querySelector(firstSelector)) { observer.disconnect(); afterFrame().then(resolve) }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  perf.long = []
  const start = await window.__bench.mount(kind, lines, wrap)
  const firstAt = await first
  // Quiet: no long task for 1.5 s (checked each 100 ms), at most 120 s.
  let lastEnd = firstAt
  for (let waited = 0; waited < 120_000; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    for (const [s, d] of perf.long) lastEnd = Math.max(lastEnd, s + d)
    if (performance.now() - lastEnd > 1500) break
  }
  const opening = perf.long.filter(([s]) => s >= start - 1)
  window.gc?.()
  await afterFrame()
  const out = {
    first_lines_ms: firstAt - start,
    settled_ms: lastEnd - start,
    blocked_ms: opening.reduce((sum, [, d]) => sum + Math.max(0, d - 50), 0),
    max_task_ms: Math.max(0, ...opening.map(([, d]) => d)),
    nodes: document.getElementsByTagName("*").length,
    heap_mb: (performance.memory?.usedJSHeapSize ?? 0) / 1048576,
  }
  // Scroll a screen per frame, then to the end and back to the middle.
  const el = document.querySelector(kind === "file" ? "[data-scroll-capture]" : "[data-bench-scroll]")
  if (!el) throw new Error("no scroll container")
  perf.long = []
  const frames = []
  let last = await afterFrame()
  for (let i = 0; i < 90; i++) {
    el.scrollTop += el.clientHeight
    const now = await afterFrame()
    frames.push(now - last)
    last = now
  }
  for (const top of [el.scrollHeight, el.scrollHeight / 2]) {
    el.scrollTop = top
    const now = await afterFrame()
    frames.push(now - last)
    last = now
  }
  await new Promise((resolve) => setTimeout(resolve, 300))
  out.scroll_max_task_ms = Math.max(0, ...perf.long.map(([, d]) => d))
  out.scroll_frame_max_ms = Math.max(...frames)
  out.scroll_frames_over_50 = frames.filter((f) => f > 50).length
  return out
}

async function one(browser, profile, url, kind, lines) {
  const context = await browser.newContext({ ...profile.context, reducedMotion: "reduce", deviceScaleFactor: 1 })
  await context.addInitScript(init)
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(180_000)
    const errors = []
    page.on("pageerror", (error) => errors.push(error.message))
    const cdp = await context.newCDPSession(page)
    if (profile.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpu })
    await page.goto(url + PAGE)
    await page.waitForFunction(() => window.__bench !== undefined)
    try {
      return await page.evaluate(inPage, { kind, lines, wrap: profile.wrap })
    } catch (error) {
      throw new Error(`${error.message}${errors.length ? `\npage errors:\n  ${errors.join("\n  ")}` : ""}`)
    }
  } finally {
    await context.close()
  }
}

const results = { meta: { at: new Date().toISOString(), runs: RUNS, cores: os.cpus().length, load_before: os.loadavg()[0], targets: TARGETS }, cases: {} }
const browser = await chromium.launch({ args: ["--enable-precise-memory-info", "--js-flags=--expose-gc"] })
results.meta.browser = `${browser.browserType().name()} ${browser.version()}`
try {
  for (const [name, profile] of Object.entries(PROFILES)) {
    for (const [kind, lines] of CASES) {
      const caseName = `${name} ${kind} ${lines / 1000}k`
      if (!caseName.includes(MATCH)) continue
      for (let run = 0; run < RUNS; run++) {
        for (const target of TARGETS) {
          const sample = await one(browser, profile, target.url, kind, lines)
          const byLabel = ((results.cases[caseName] ??= {})[target.label] ??= {})
          for (const [key, value] of Object.entries(sample)) (byLabel[key] ??= []).push(value)
          console.error(`[viewers] ${caseName} ${target.label} run ${run + 1}: first ${round(sample.first_lines_ms)} ms, nodes ${sample.nodes}`)
        }
      }
    }
  }
} finally {
  await browser.close()
  results.meta.load_after = os.loadavg()[0]
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(results, null, 2))
  for (const [name, byLabel] of Object.entries(results.cases)) {
    for (const [label, samples] of Object.entries(byLabel)) {
      console.log(`BENCH [${label}] ${name} ${Object.entries(samples).map(([key, xs]) => `${key}=${spread(xs)}`).join(" ")}`)
    }
    const [a, b] = TARGETS.map((target) => byLabel[target.label])
    if (TARGETS.length === 2 && a && b) {
      const keys = Object.keys(a).filter((key) => median(a[key]) > 0)
      console.log(`DIFF  ${name}: ${keys.map((key) => `${key} ${round(median(a[key]))}→${round(median(b[key]))} (${round(median(a[key]) / Math.max(median(b[key]), 0.1))}x)`).join("; ")}`)
    }
  }
}
