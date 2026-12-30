// Keeps what the first screen does not need out of the startup download, and
// prints how large that download is. There is no size limit.
import { readFileSync, readdirSync } from 'node:fs'
import { basename, resolve, dirname } from 'node:path'
import { gzipSync } from 'node:zlib'

export function measureBundle(directory) {
  const assets = resolve(directory, 'assets')
  const parser = new Bun.Transpiler({ loader: 'js' })
  const chunks = new Map(readdirSync(assets).filter((name) => name.endsWith('.js'))
    .map((name) => [resolve(assets, name), readFileSync(resolve(assets, name))]))
  const html = readFileSync(resolve(directory, 'index.html'), 'utf8')
  const pending = [...html.matchAll(/(?:src|href)="\/assets\/([^"?]+\.js)"/g)]
    .map((match) => resolve(assets, match[1]))
  if (!pending.length) throw new Error('No startup JavaScript found in production HTML')
  const eager = new Set()
  while (pending.length) {
    const path = pending.pop()
    if (eager.has(path)) continue
    const source = chunks.get(path)
    if (!source) throw new Error(`Missing production chunk: ${path}`)
    eager.add(path)
    for (const dependency of parser.scanImports(source.toString())) {
      if (dependency.kind === 'import-statement' && dependency.path.startsWith('.')) {
        pending.push(resolve(dirname(path), dependency.path))
      }
    }
  }
  return {
    eagerChunks: [...eager].map((path) => basename(path)),
    eagerBytes: [...eager].reduce((total, path) => total + chunks.get(path).length, 0),
    eagerGzipBytes: [...eager].reduce((total, path) => total + gzipSync(chunks.get(path)).length, 0),
    largestChunkBytes: Math.max(...[...chunks.values()].map((source) => source.length)),
  }
}

// Surfaces kept out of the startup path (`web/src/lib/lazy-surface.tsx`):
// each loads on first use or while the app is idle after it starts. A static
// import from startup code would quietly put it back; this check fails then.
export const LAZY_SURFACES = ['SettingsModal', 'TelemetryOverlay', 'settings.plugins', 'SchedulerPanel', 'SchedulerDockView', 'MCPAppResult', 'RunPicker', 'PlanTabView', 'ResultTabView', 'TerminalFindBar', 'TerminalSubPanel', 'CommitTabView', 'AppBackendDialog', 'SessionMcpServers', 'KeyboardShortcutsSheet', 'ServersScreen', 'DiffTabView', 'RelocateWorkspaceDialog', 'ScriptView', 'WorkspacePanel', 'DashboardView', 'PhoneDashboard', 'MermaidBlock', 'DesignFeedbackViews', 'PlanCommentsViews', 'OpenWorkspaceView', 'ApprovalCard', 'TranscriptFind', 'MissingFolderBanner']

/** Each lazy surface must have a chunk of its own, outside the startup path. */
export function lazySurfaceFailures(directory, names = LAZY_SURFACES) {
  const chunks = readdirSync(resolve(directory, 'assets')).filter((name) => name.endsWith('.js'))
  const eager = new Set(measureBundle(directory).eagerChunks)
  return names.flatMap((name) => {
    const own = chunks.filter((chunk) => chunk.startsWith(`${name}-`))
    if (!own.length) return [`${name} has no chunk of its own; keep it behind lazySurface`]
    return own.some((chunk) => eager.has(chunk)) ? [`${name} loads with the startup path; keep it behind lazySurface`] : []
  })
}

if (import.meta.main) {
  const dist = resolve(import.meta.dir, '../dist')
  const { eagerChunks: _chunks, ...sizes } = measureBundle(dist)
  console.log('Startup JavaScript:', sizes)
  const failures = lazySurfaceFailures(dist)
  if (failures.length) {
    console.error(failures.join('\n'))
    process.exit(1)
  }
}
