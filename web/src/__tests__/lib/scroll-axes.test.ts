/**
 * Scroll boxes go up and down only. ``overflow-y: auto`` on its own turns
 * ``overflow-x`` to auto too, so one long token (or a fraction of a pixel)
 * adds a sideways scrollbar under a tool result, the palette or a popover.
 * Every scroller therefore uses ``scroll-y`` (small in-content boxes: thin
 * bar, wrapping) or pairs ``overflow-y-auto`` with ``overflow-x-hidden``
 * (full panes). Only the boxes listed below scroll sideways on purpose.
 */
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../', import.meta.url))

/** Content that needs sideways room: code, diagrams, images, tables, the terminal. */
const SIDEWAYS = new Set([
  'components/CodeBlock.tsx',
  'components/FileViewerPanel.tsx',
  'components/composer/PastedTextViews.tsx',
  'components/WorkspacePanel/AttachmentTabView.tsx',
  'components/file-viewer/FrontmatterTable.tsx',
  'components/viewers/DelimitedTable.tsx',
  'utils/MermaidBlock.tsx',
])

const SCROLLER = /(?<![\w-])(?:[\w-]+:)*overflow-(?:y-)?auto(?![\w-])/
const COMMENT = /^\s*(\*|\/\/|\/\*)/

function offenders(): string[] {
  const out: string[] = []
  for (const rel of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(rel)) continue
    if (rel.startsWith('__tests__/') || SIDEWAYS.has(rel)) continue
    readFileSync(SRC + rel, 'utf8').split('\n').forEach((line, i) => {
      if (COMMENT.test(line)) return
      // A selector string (``closest('.overflow-y-auto')``) is not a class list.
      if (/['"`]\.overflow-/.test(line)) return
      if (SCROLLER.test(line) && !line.includes('overflow-x-hidden')) out.push(`${rel}:${i + 1}`)
      if (/(?<![\w-])scroll-y(?![\w-])/.test(line) && /overflow-x-auto/.test(line)) out.push(`${rel}:${i + 1} (scroll-y with overflow-x-auto)`)
    })
  }
  return out
}

describe('scroll axes', () => {
  it('every scroller goes up and down only, unless it is a sideways box on purpose', () => {
    expect(offenders()).toEqual([])
  })

  it('the sideways list names files that still exist', () => {
    for (const rel of SIDEWAYS) expect(() => readFileSync(SRC + rel)).not.toThrow()
  })
})
