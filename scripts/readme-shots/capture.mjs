// Capture the README screenshots from the sandbox started by `run.sh up` + `run.sh stage`.
//
//   bun capture.mjs                 every scene, light + dark
//   bun capture.mjs hero plan       only these scenes
//   THEMES=light bun capture.mjs    one theme
//
// Writes <OUT_DIR>/<scene>-<theme>.webp (PNG intermediates stay in $SHOTS_DIR/raw),
// each wrapped in a device frame by frame.mjs: a macOS window for desktop scenes,
// an iPhone for the phone scene.
import { chromium } from "playwright"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { routeDashboardDemo } from "./dashboard-demo.mjs"
import { frameShot, toWebp, PHONE_HOME_AREA, PHONE_STATUS_BAR } from "./frame.mjs"

const SHOTS_DIR = process.env.SHOTS_DIR ?? "/tmp/oad-demo"
const WEB_URL = process.env.WEB_URL ?? "http://localhost:5199"
const API = process.env.API ?? "http://127.0.0.1:8787/api"
const OUT_DIR = process.env.OUT_DIR ?? `${SHOTS_DIR}/out`
const THEMES = (process.env.THEMES ?? "light,dark").split(",")
const RAW_DIR = `${SHOTS_DIR}/raw`
// Written by `run.sh stage`; the dashboard scene needs no staged sessions.
const S = existsSync(`${SHOTS_DIR}/sessions.json`) ? JSON.parse(readFileSync(`${SHOTS_DIR}/sessions.json`, "utf8")) : {}

const DESKTOP = { width: 1600, height: 1000 }
// The iPhone frame adds the status bar and home indicator around the page, so the
// framed screen is a real 402x874 iPhone 17 Pro.
const PHONE = { width: 402, height: 874 - PHONE_STATUS_BAR - PHONE_HOME_AREA }
const BANNER_DIR = new URL("../../documents/assets/brand/banner/", import.meta.url).pathname

const mod = process.platform === "darwin" ? "Meta" : "Control"
const settle = (page, ms = 900) => page.waitForTimeout(ms)

/**
 * Lay the page out as the macOS desktop app: the web UI leaves room for the
 * traffic lights only inside the Tauri shell (usePlatform's `isMacOverlay`),
 * and frame.mjs draws the lights into that room. This stands in for the
 * shell's native side: the shell's own server is the page's (Vite proxies it
 * to the sandbox), and every other native call finds nothing (`null`).
 * Nothing native runs, and the page talks to no server but the sandbox.
 */
async function macDesktopShell(ctx) {
  await ctx.addInitScript(() => {
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
      invoke: async (cmd) =>
        cmd === "app_backend_status"
          ? { base_url: location.origin, mode: "bundled", external: false, sidecar_running: true, supports_bundled: true, servers: [] }
          : null,
      transformCallback: () => 0,
      unregisterCallback: () => {},
      convertFileSrc: (path) => path,
    }
  })
}

async function open(page, path) {
  await page.goto(WEB_URL + path, { waitUntil: "load" })
  await page.getByRole("main").waitFor()
  await settle(page, 2500)
}

async function runCommand(page, label) {
  await page.keyboard.press(`${mod}+K`)
  await page.getByRole("dialog").waitFor()
  await page.keyboard.type(label, { delay: 15 })
  await settle(page, 400)
  await page.keyboard.press("Enter")
  await settle(page)
}

/** Simple view folds each finished turn's work under its answer: the cleanest transcript to show. */
async function simpleView(page) {
  await runCommand(page, "Toggle simple view")
}

/** The phone has no command palette: store the Detail setting (useDisplayPrefsStore) before the page loads. */
async function startInSimpleView(page) {
  await page.addInitScript(() =>
    localStorage.setItem("oa.display.v1", JSON.stringify({ state: { transcriptStyle: "reader", detailSeeded: true }, version: 0 })),
  )
}

/** Tour shots sit two to a row in the README: give the chat and the canvas the whole window. */
async function hideSidebar(page) {
  await runCommand(page, "Toggle sidebar")
}

async function scrollTranscriptToEnd(page) {
  // Twice: late-rendering rows (diff stats, code blocks) grow the transcript after the first jump.
  for (let i = 0; i < 2; i++) {
    await page.getByRole("main").evaluate((el) => {
      for (const n of el.querySelectorAll("*")) if (n.scrollHeight > n.clientHeight + 40) n.scrollTop = n.scrollHeight
    })
    await settle(page, 800)
  }
}

/** Drop keyboard focus so no focus ring lands in the shot. */
async function blur(page) {
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.mouse.move(0, 0)
  await settle(page, 300)
}

/** Terminals live on the server, so a fresh page reopens them as canvas tabs: close them between scenes. */
async function closeTerminals() {
  const workspace = `${SHOTS_DIR}/code/linkly`
  const res = await fetch(`${API}/terminal/sessions?workspace=${encodeURIComponent(workspace)}`)
  if (!res.ok) throw new Error(`listing terminals failed: ${res.status} ${await res.text()}`)
  for (const t of (await res.json()).sessions) await fetch(`${API}/terminal/sessions/${t.session_id}`, { method: "DELETE" })
}

// Each scene leaves the page in the state to photograph.
const scenes = {
  async hero(page) {
    await open(page, `/${S.hero}`)
    // The BTW chip floats over the transcript and would cover the agent's last
    // line; the btw scene shows the feature itself.
    await page.addStyleTag({ content: 'button[aria-label^="Show side questions"] { visibility: hidden }' })
    await runCommand(page, "Open Changes")
    await page.getByRole("button", { name: "Expand diff for src/server.ts" }).click()
    await settle(page)
    await scrollTranscriptToEnd(page)
    await blur(page)
  },

  async plan(page) {
    await open(page, `/${S.plan}`)
    await hideSidebar(page)
    await simpleView(page)
    await runCommand(page, "Open plan")
    await settle(page, 1200)
    await scrollTranscriptToEnd(page)
    await blur(page)
  },

  async subagents(page) {
    await open(page, `/${S.audit}`)
    await settle(page)
    // The shot is the handoff: start at the `team start` row, so the agent's
    // reply follows it, rather than at the end of a long summary.
    const handoff = page.locator("[data-tool-label]").filter({ hasText: /^team/ }).first()
    await handoff.waitFor()
    await handoff.evaluate((el) => {
      el.style.scrollMarginTop = "24px"
      el.scrollIntoView({ block: "start" })
    })
    await settle(page, 800)
    await blur(page)
  },

  async palette(page) {
    await open(page, `/${S.hero}`)
    await hideSidebar(page)
    await runCommand(page, "Open Changes")
    await scrollTranscriptToEnd(page)
    await page.keyboard.press(`${mod}+K`)
    await page.getByRole("dialog").waitFor()
    await settle(page, 600)
  },

  async btw(page) {
    await open(page, `/${S.hero}`)
    await hideSidebar(page)
    await simpleView(page)
    await page.getByRole("button", { name: /Show side questions/ }).click()
    await settle(page, 1200)
    await scrollTranscriptToEnd(page)
    await blur(page)
  },

  async terminal(page) {
    await open(page, `/${S.hero}`)
    await hideSidebar(page)
    await runCommand(page, "Open Terminal")
    const term = page.locator(".xterm").first()
    await term.waitFor()
    await settle(page, 1500)
    await term.click()
    // Neutral prompt: zsh's default prints the machine's user and host names.
    await page.keyboard.type("PS1='%F{8}linkly%f %# '; clear", { delay: 5 })
    await page.keyboard.press("Enter")
    await settle(page, 600)
    await page.keyboard.type("bun test", { delay: 40 })
    await page.keyboard.press("Enter")
    await settle(page, 3500)
    await scrollTranscriptToEnd(page)
    await page.mouse.move(0, 0)
  },

  async telemetry(page) {
    await open(page, `/${S.hero}`)
    await runCommand(page, "Open Usage")
    await runCommand(page, "Maximize the canvas")
    await settle(page, 2500)
    await blur(page)
  },

  async providers(page) {
    await open(page, `/${S.hero}`)
    // Opens on Model providers.
    await runCommand(page, "Open Settings")
    await page.getByRole("heading", { name: "Model providers" }).first().waitFor()
    await settle(page, 1200)
    await blur(page)
  },

  async "new-session"(page) {
    await open(page, `/${S.hero}`)
    // From the hero session, so the new session starts in linkly.
    await page.getByRole("button", { name: "New session", exact: true }).first().click()
    await settle(page, 1500)
    await blur(page)
  },

  // Invented sessions (dashboard-demo.mjs), no model calls. Motion stays on so
  // the working sessions' curves are caught mid-flow.
  dashboard: Object.assign(
    async (page) => {
      // Not open(): the Dashboard holds no visible `main` landmark.
      await page.goto(WEB_URL + "/dashboard", { waitUntil: "load" })
      await page.locator("[data-dashboard-counts]").waitFor()
      await settle(page, 3000)
      await blur(page)
    },
    { setup: routeDashboardDemo, motion: true },
  ),

  // For openagentd.dev only: the README has no Automations tile, so the raw PNG is the output.
  automations: Object.assign(
    async (page) => {
      await open(page, `/${S.hero}`)
      await runCommand(page, "Automations")
      await page.getByText("Nightly test run").first().waitFor()
      await settle(page, 1200)
      await blur(page)
    },
    { rawOnly: true },
  ),

  phone: Object.assign(
    async (page) => {
      await startInSimpleView(page)
      await open(page, `/${S.hero}`)
      await scrollTranscriptToEnd(page)
      await blur(page)
    },
    { viewport: PHONE },
  ),

  // Source image for documents/assets/brand/banner/banner.html: transcript + diff, no sidebar.
  "banner-shot": Object.assign(
    async (page) => {
      await open(page, `/${S.hero}`)
      // As in the hero scene: the floating chip would cover the agent's last line.
      await page.addStyleTag({ content: 'button[aria-label^="Show side questions"] { visibility: hidden }' })
      await runCommand(page, "Toggle sidebar")
      await runCommand(page, "Open Changes")
      await page.getByRole("button", { name: "Expand diff for src/server.ts" }).click()
      await settle(page)
      await scrollTranscriptToEnd(page)
      await blur(page)
    },
    // No device frame: banner.html draws its own window and traffic lights
    // around it, so the header still leaves the lights' inset free.
    { viewport: { width: 1280, height: 820 }, outDir: BANNER_DIR, frame: false, macShell: true },
  ),
}

// Every shot is the whole window: the sidebar and the canvas are inset cards, so a
// fixed crop cuts through their edges. Scenes hide what is not their subject instead.
mkdirSync(RAW_DIR, { recursive: true })
mkdirSync(OUT_DIR, { recursive: true })
const wanted = process.argv.slice(2).filter((a) => !a.startsWith("-"))
const names = wanted.length ? wanted : Object.keys(scenes)
const browser = await chromium.launch()
try {
  for (const name of names) {
    const scene = scenes[name]
    if (!scene) throw new Error(`unknown scene: ${name}`)
    for (const theme of THEMES) {
      await closeTerminals()
      const viewport = scene.viewport ?? DESKTOP
      const device = viewport === PHONE ? "phone" : "desktop"
      const framed = !scene.rawOnly && scene.frame !== false
      const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: theme, reducedMotion: scene.motion ? "no-preference" : "reduce" })
      if (device === "desktop" && (framed || scene.macShell)) await macDesktopShell(ctx)
      await scene.setup?.(ctx)
      // Headless screenshots miss xterm's WebGL canvas; without WebGL it falls back to the DOM renderer.
      await ctx.addInitScript(() => {
        const getContext = HTMLCanvasElement.prototype.getContext
        HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
          return type === "webgl2" || type === "webgl" ? null : getContext.call(this, type, ...rest)
        }
      })
      const page = await ctx.newPage()
      await scene(page)
      const raw = `${RAW_DIR}/${name}-${theme}.png`
      await page.screenshot({ path: raw })
      const out = `${scene.outDir ?? OUT_DIR}/${name}-${theme}.webp`
      if (framed) await frameShot(browser, { input: raw, output: out, device })
      else if (!scene.rawOnly) toWebp(raw, out) // rawOnly: the raw PNG is the output
      console.log(`  ✓ ${name}-${theme}`)
      await ctx.close()
    }
  }
} finally {
  await browser.close()
}
