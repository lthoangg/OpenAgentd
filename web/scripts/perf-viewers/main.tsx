/**
 * The page `scripts/perf/viewers_measure.mjs` drives: the real file viewer
 * (`FilePreviewContent`) and diff view (`DiffPreview`) from the production
 * build and stylesheet, in a box the size of the dock, with generated content.
 *
 * It must build unchanged on an older revision too (`run-viewers.sh` copies
 * this folder into the baseline tree), so it finds the components by export
 * name in whichever of these modules holds them.
 *
 * The file is reported as 1 kB: an older build that refuses files over its
 * preview limit then still draws every line, which is the cost compared.
 *
 * Lazily loaded views are loaded before the clock starts, as the app does
 * while idle right after it starts (``prefetchSurfaces``).
 */
import '@/index.css'
import { createRoot } from 'react-dom/client'
import type { ComponentType } from 'react'

const modules = import.meta.glob(['/src/components/FileViewerPanel.tsx', '/src/components/viewers/*.tsx'])

async function component(name: string): Promise<ComponentType<Record<string, unknown>>> {
  for (const load of Object.values(modules)) {
    const mod = (await load()) as Record<string, unknown>
    if (typeof mod[name] === 'function') return mod[name] as ComponentType<Record<string, unknown>>
  }
  throw new Error(`no module exports ${name}`)
}

const WORDS = ['total', 'invoice', 'round', 'line', 'tax', 'amount', 'items', 'user', 'config', 'cache', 'result', 'value']

/** `count` lines of TypeScript-looking code, the same for every run. */
export function codeLines(count: number, salt = 0): string[] {
  const lines: string[] = []
  for (let i = 0; i < count; i++) {
    const w = WORDS[(i * 7 + salt) % WORDS.length]
    const v = WORDS[(i * 5 + 3 + salt) % WORDS.length]
    switch (i % 8) {
      case 0: lines.push(`export function ${w}${i}(${v}: number, options: { strict?: boolean } = {}): number {`); break
      case 1: lines.push(`  const ${w} = ${v} * ${(i % 97) / 10} // keep four decimals until the ${v} is final`); break
      case 2: lines.push(`  if (options.strict && ${w} > ${i}) throw new Error(\`${w} ${i} is out of range: \${${w}}\`)`); break
      case 3: lines.push(`  return Math.round(${w} * 100) / 100`); break
      case 4: lines.push('}'); break
      case 5: lines.push(''); break
      case 6: lines.push(`const ${w}Map${i} = new Map<string, { ${v}: number; label: string }>([['a', { ${v}: ${i}, label: '${w}' }]])`); break
      default: lines.push(`// ${w} ${v}: a comment long enough to wrap in a narrow dock when wrapping is on, which it is by default on desktop`)
    }
  }
  return lines
}

/** A unified diff of `count` lines: hunks of context, removals and additions. */
export function diffText(count: number): string {
  const old = codeLines(count)
  const out = ['diff --git a/src/big.ts b/src/big.ts', 'index 1111111..2222222 100644', '--- a/src/big.ts', '+++ b/src/big.ts']
  let oldNo = 1
  let newNo = 1
  let produced = 0
  while (produced < count) {
    out.push(`@@ -${oldNo},30 +${newNo},30 @@`)
    for (let k = 0; k < 30 && produced < count; k++, produced++) {
      const text = old[(oldNo + k) % old.length]
      if (k % 6 === 2) out.push(`-${text}`)
      else if (k % 6 === 3) out.push(`+${text.replace('number', 'bigint')}`)
      else out.push(` ${text}`)
    }
    oldNo += 40
    newNo += 40
  }
  return out.join('\n')
}

declare global {
  interface Window {
    __bench: { mount(kind: 'file' | 'diff', lines: number, wrap: boolean): Promise<number> }
  }
}

const root = createRoot(document.getElementById('root')!)

window.__bench = {
  /** Render one view; returns the `performance.now()` it started at. */
  async mount(kind, lines, wrap) {
    const box = { height: '100vh', width: '100%', maxWidth: '760px', display: 'flex', flexDirection: 'column' as const }
    if (kind === 'file') {
      const text = codeLines(lines).join('\n')
      // The viewer reads the file through fetch: answer it here, at once.
      window.fetch = async () => new Response(text, { status: 200 })
      const FilePreviewContent = await component('FilePreviewContent')
      await (await import('@/lib/lazy-surface')).prefetchSurfaces()
      const file = { path: 'src/big.ts', name: 'big.ts', size: 1000, mtime: 1, mime: 'text/typescript' }
      const start = performance.now()
      root.render(<div data-bench-box style={box}><FilePreviewContent workspace="/bench" file={file} /></div>)
      return start
    }
    const diff = diffText(lines)
    const DiffPreview = await component('DiffPreview')
    const start = performance.now()
    root.render(
      <div data-bench-box style={box}>
        <div data-bench-scroll className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          <DiffPreview diff={diff} wrap={wrap} autoScroll={false} />
        </div>
      </div>,
    )
    return start
  },
}
