/**
 * Long files: a short file draws every line, a long one only a window of
 * them (``LineWindow``), and dragging a selection renders only the lines
 * whose selection changed.
 *
 * The test DOM has no layout, so a long file shows the window ``LineWindow``
 * draws before it knows its scroll container: the first 60 lines.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'

import * as realUtils from '@/lib/utils'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

// Each rendered file line builds its class name once, so the calls that name
// a line are the number of lines that rendered.
let lineRenders = 0
const utils = { ...realUtils }
mock.module('@/lib/utils', () => ({
  ...utils,
  cn: (...args: Parameters<typeof utils.cn>) => {
    if (typeof args[0] === 'string' && args[0].startsWith('relative flex w-full items-start')) lineRenders += 1
    return utils.cn(...args)
  },
}))

import { FilePreviewContent } from '@/components/FileViewerPanel'
import type { WorkspaceFileInfo } from '@/api/types'

const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

async function renderFile(lines: number) {
  const text = Array.from({ length: lines }, (_, i) => `const value${i} = ${i}`).join('\n')
  globalThis.fetch = mock(async () => new Response(text)) as unknown as typeof fetch
  const file: WorkspaceFileInfo = { path: 'src/big.ts', name: 'big.ts', size: text.length, mtime: 1, mime: 'text/plain' }
  const view = render(<FilePreviewContent workspace="/w" file={file} />)
  await waitFor(() => expect(view.container.querySelector('[data-line="1"]')).not.toBeNull())
  return view
}

const gutter = (container: HTMLElement, line: number) => container.querySelector(`[data-line="${line}"] button[aria-label="Select line ${line}"]`)!

describe('FilePreviewContent — long files', () => {
  it('draws every line of a file up to 400 lines', async () => {
    const { container } = await renderFile(400)
    expect(container.querySelector('[data-line-window]')?.getAttribute('data-line-window')).toBe('all')
    expect(container.querySelectorAll('[data-line]').length).toBe(400)
  })

  it('draws only a window of a longer file and keeps room for the rest', async () => {
    const { container } = await renderFile(5000)
    const list = container.querySelector<HTMLElement>('[data-line-window]')!
    expect(list.getAttribute('data-line-window')).toBe('windowed')
    expect(container.querySelectorAll('[data-line]').length).toBe(60)
    // The undrawn lines still take their estimated height, so the scrollbar is right.
    expect(list.style.paddingBottom).toBe(`${(5000 - 60) * 19.5}px`)
  })

  it('widens the line-number gutter for a file past line 9,999', async () => {
    const { container } = await renderFile(12_000)
    const gutter = container.querySelector<HTMLElement>('[data-line="1"] [data-find-skip]')!
    expect(gutter.style.width).toBe('5ch')
  })

  it('renders only the lines a dragged selection changes', async () => {
    const { container } = await renderFile(2000)
    fireEvent.mouseDown(gutter(container, 10))
    lineRenders = 0
    for (let line = 11; line <= 20; line++) act(() => { fireEvent.mouseOver(gutter(container, line)) })
    expect(container.querySelectorAll('[data-line].bg-\\(--bg-key\\)').length).toBe(11)
    // Each step changes the line it reaches and the one that held the
    // add-comment button: a couple of lines, not the 60 drawn (600 over the drag).
    expect(lineRenders).toBeGreaterThan(0)
    expect(lineRenders).toBeLessThanOrEqual(3 * 10)
  })

  it('shows a large file as plain lines first, then highlighted', async () => {
    // Over SYNC_HIGHLIGHT_BYTES: highlighted off the render path (the test
    // runtime has no Worker, so the deferred main-thread fallback runs).
    const lines = 4000
    const text = Array.from({ length: lines }, (_, i) => `const value${i} = ${i}`).join('\n')
    expect(text.length).toBeGreaterThan(64 * 1024)
    globalThis.fetch = mock(async () => new Response(text)) as unknown as typeof fetch
    const file: WorkspaceFileInfo = { path: 'src/huge.ts', name: 'huge.ts', size: text.length, mtime: 1, mime: 'text/plain' }
    const { container } = render(<FilePreviewContent workspace="/w" file={file} />)
    await waitFor(() => expect(container.querySelector('[data-line="1"]')).not.toBeNull())
    await waitFor(() => expect(container.querySelector('[data-line="1"] span[class]')).not.toBeNull())
    expect(container.querySelectorAll('[data-line]').length).toBe(60)
  })
})
