import path from "path"
import { readFileSync } from "fs"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import svgr from "vite-plugin-svgr"
import { createLogger, defineConfig } from "vite"
import { visualizer } from "rollup-plugin-visualizer"
import { woff2OnlyFonts } from "./scripts/woff2-only-fonts"

// oxc's React Compiler cannot lower dynamic `import()` expressions yet
// (upstream Todo: BuildHIR::lowerExpression). It safely bails out of each
// component/hook containing one — the lazy Tauri-import pattern alone makes
// that ~44 warnings per build with no action to take on our side. Drop just
// those diagnostics; everything else (including real compiler errors) still
// surfaces. Remove this filter once oxc lowers import expressions, which
// will also let those components compile.
const logger = createLogger()
const warn = logger.warn.bind(logger)
const warnOnce = logger.warnOnce.bind(logger)
const isIgnoredCompilerNotice = (msg: unknown) => {
  const text =
    typeof msg === "string"
      ? msg
      : msg && typeof msg === "object" && "message" in msg && typeof msg.message === "string"
        ? msg.message
        : ""
  return (
    text.includes("react-compiler(Todo)") ||
    text.includes("react-compiler(IncompatibleLibrary)")
  )
}
logger.warn = (msg, options) => {
  if (isIgnoredCompilerNotice(msg)) return
  warn(msg, options)
}
logger.warnOnce = (msg, options) => {
  if (isIgnoredCompilerNotice(msg)) return
  warnOnce(msg, options)
}

// https://vite.dev/config/
export default defineConfig({
  customLogger: logger,
  define: {
    // Shown as the client version in Settings → About (lib/app-version.ts).
    __APP_VERSION__: JSON.stringify(
      JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version,
    ),
  },
  plugins: [
    // Drop never-fetched woff/ttf fallbacks (KaTeX) from the bundle.
    woff2OnlyFonts(),
    react({
      // React Compiler via the native oxc-transform-react backend:
      // auto-memoizes components/hooks (~400 compiled, landing in the
      // index and markdown chunks — the streaming render hot path) for
      // +3.6% total JS. Note: `bun test` transpiles with Bun, so unit
      // tests exercise the uncompiled sources; the compiled output is
      // covered by tsc + this build. Components using dynamic `import()`
      // are skipped for now — see the logger filter above.
      compiler: true,
    }),
    tailwindcss(),
    svgr(),
    // Bundle analysis — opt-in only (`bun run build:analyze`), never part of
    // the default build. Emits an interactive treemap to web/dist/stats.html.
    ...(process.env.ANALYZE === "1"
      ? [visualizer({ filename: "dist/stats.html", gzipSize: true, brotliSize: true, template: "treemap" })]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    proxy: {
      "/api": {
        target: process.env.VITE_API_PROXY_TARGET ?? "http://localhost:8000",
        changeOrigin: true,
        // Forward WebSocket upgrades too (terminal PTY at /api/terminal/ws).
        ws: true,
        // A keyless API trusts only its own origin, not other loopback
        // ports (crates/api/src/middleware.rs, `Cors`). This dev server's
        // own pages speak for the API, so present the API's origin for
        // them; any other page's Origin passes through and is refused.
        configure: (proxy) => {
          const apiOrigin = new URL(process.env.VITE_API_PROXY_TARGET ?? "http://localhost:8000").origin
          const ownPage = (req: { headers: Record<string, string | string[] | undefined> }) => {
            const { origin, host } = req.headers
            return typeof origin === "string" && typeof host === "string" && (origin === `http://${host}` || origin === `https://${host}`)
          }
          proxy.on("proxyReq", (proxyReq, req) => {
            if (ownPage(req)) proxyReq.setHeader("origin", apiOrigin)
          })
          proxy.on("proxyReqWs", (proxyReq, req) => {
            if (ownPage(req)) proxyReq.setHeader("origin", apiOrigin)
          })
        },
      },
    },
  },
  build: {
    rolldownOptions: {
      // Multi-page build: the macOS tray popup (web/tray.html) and notch
      // island (web/island.html) are tiny, self-contained entries that must
      // NOT pull in the full SPA shell.
      input: {
        index: path.resolve(import.meta.dirname, "index.html"),
        tray: path.resolve(import.meta.dirname, "tray.html"),
        island: path.resolve(import.meta.dirname, "island.html"),
        // Where a connector's sign-in comes back to in a browser on another device.
        "oauth-done": path.resolve(import.meta.dirname, "oauth-done.html"),
        // The desktop app's hidden window for an agent's page (no app window open).
        "agent-page": path.resolve(import.meta.dirname, "agent-page.html"),
      },
      output: {
        // Rolldown-native chunk groups (the deprecated function-form
        // `manualChunks` shim captured shared helpers — e.g. react's
        // jsx-runtime — into the "markdown" group, which made every eager
        // chunk statically depend on the 720 kB markdown chunk and forced it
        // into the startup modulepreload set). Groups are matched by
        // priority; unmatched shared helpers stay with their importers.
        codeSplitting: {
          groups: [
            // React core — loaded first, cached longest.
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 100 },
            // Routing + query (always needed, changes with app versions).
            {
              name: "tanstack",
              test: /node_modules[\\/]@tanstack[\\/](react-router|router-|react-query|query-)/,
              priority: 90,
            },
            // Syntax highlighting — separate from "markdown" because the app
            // shell statically imports the highlighter (ToolCall shell
            // commands, FileViewerPanel) as well as the markdown
            // renderer.
            { name: "syntax", test: /node_modules[\\/]@tanstack[\\/]highlight[\\/]/, priority: 85 },
            // Do not force the markdown dependency graph into a named group:
            // Rolldown can otherwise emit a vendor chunk that imports its own
            // dynamic entry (such as KaTeX), which crashes production WebViews
            // during module init.
            // Icons (lucide ships many SVGs).
            { name: "icons", test: /node_modules[\\/]lucide-react[\\/]/, priority: 70 },
            // State (zustand, immer). zod stays out of every group: startup
            // code uses zod/mini, and a group would pull the classic API
            // (used only by lazy Settings pages) into startup with it.
            {
              name: "state-utils",
              test: /node_modules[\\/](zustand|immer)[\\/]/,
              priority: 70,
            },
            // Tauri APIs — keep in one chunk so the static import from
            // use-tauri-drag does not land in the main index bundle.
            { name: "tauri", test: /node_modules[\\/]@tauri-apps[\\/]/, priority: 70 },
            // The model picker is shared by two lazy surfaces (Settings and
            // the first-run read-only step); without a group it lands in
            // the index chunk.
            { name: "model-picker", test: /src[\\/]components[\\/]settings[\\/]ModelCombobox/, priority: 60 },
          ],
        },
      },
    },
    // The index chunk holds the shell, the transcript and Markdown. The
    // review dock, Settings, Telemetry, the scheduler and MCP app results are
    // lazy surfaces (src/lib/lazy-surface.tsx), prefetched while the app is
    // idle after it starts so they still open at once; KaTeX, PDF.js, xterm
    // and framer-motion's animation features (src/lib/motion-features.ts)
    // load on first use. Tauri and icons are separate eager chunks.
    // Measured: ~977 kB minified. The limit sits above it so any
    // regression is visible in Vite output; check:budget enforces the eager
    // graph, its compressed size and the lazy surfaces as a failing check.
    chunkSizeWarningLimit: 1200,
  },
})
