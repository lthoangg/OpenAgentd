/**
 * Vim mode in the dock viewers: the real file preview (source and rendered
 * markdown) and the real diff tab scroll three text lines on j/k and jump
 * to the ends on g g and G through the key gate, pressed into the focused
 * viewer. With the mode off the viewer keeps its own keys.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { FilePreviewContent } from '@/components/FileViewerPanel'
import { DiffTabView } from '@/components/WorkspacePanel/DiffTabView'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { queryKeys } from '@/queries/keys'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import type { WorkspaceFileInfo } from '@/api/types'

const originalFetch = globalThis.fetch
let dispose: (() => void) | null = null

beforeEach(() => {
  useDisplayPrefsStore.setState({ vimMode: true, diffLayout: 'unified' })
  dispose = installVimModeBindings()
})

afterEach(() => {
  dispose?.()
  dispose = null
  useDisplayPrefsStore.setState({ vimMode: false })
  cleanup()
  globalThis.fetch = originalFetch
})

function layOut(el: HTMLElement, { line = 20, height = 1000, viewport = 200, top = 100 } = {}) {
  el.style.lineHeight = `${line}px`
  Object.defineProperty(el, 'scrollHeight', { value: height, configurable: true, writable: true })
  Object.defineProperty(el, 'clientHeight', { value: viewport, configurable: true, writable: true })
  el.scrollTop = top
}

function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  return act(() => {
    const event = new KeyboardEvent('keydown', { key, shiftKey: /^[A-Z]$/.test(key), bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  })
}

async function renderFile(file: WorkspaceFileInfo, content: string, markdownView?: 'rendered' | 'source') {
  globalThis.fetch = mock(async () => new Response(content)) as unknown as typeof fetch
  const view = render(
    <div data-focus-region="dock">
      <FilePreviewContent workspace="/w" file={file} markdownView={markdownView} />
    </div>,
  )
  await waitFor(() => expect(view.container.querySelector('[data-scroll-capture]')).not.toBeNull())
  return view.container.querySelector<HTMLElement>('[data-scroll-capture]')!
}

describe('Vim mode in the file preview', () => {
  it('scrolls the source viewer on j and k and jumps with g g and G', async () => {
    const text = Array.from({ length: 80 }, (_, i) => `const value${i} = ${i}`).join('\n')
    const file: WorkspaceFileInfo = { path: 'src/big.ts', name: 'big.ts', size: text.length, mtime: 1, mime: 'text/plain' }
    const scroller = await renderFile(file, text)
    layOut(scroller)
    scroller.focus()

    await press(scroller, 'j')
    expect(scroller.scrollTop).toBe(160)
    await press(scroller, 'k')
    expect(scroller.scrollTop).toBe(100)
    await press(scroller, 'g')
    await press(scroller, 'g')
    expect(scroller.scrollTop).toBe(0)
    await press(scroller, 'G')
    expect(scroller.scrollTop).toBe(800)
    // Both ends clamp.
    await press(scroller, 'j')
    expect(scroller.scrollTop).toBe(800)
    await press(scroller, 'g')
    await press(scroller, 'g')
    await press(scroller, 'k')
    expect(scroller.scrollTop).toBe(0)
  })

  it('scrolls a rendered markdown viewer too', async () => {
    const text = `# Heading\n\n${Array.from({ length: 20 }, (_, i) => `Paragraph ${i}.`).join('\n\n')}`
    const file: WorkspaceFileInfo = { path: 'README.md', name: 'README.md', size: text.length, mtime: 1, mime: 'text/markdown' }
    const scroller = await renderFile(file, text, 'rendered')
    layOut(scroller)
    scroller.focus()

    await press(scroller, 'j')
    expect(scroller.scrollTop).toBe(160)
    await press(scroller, 'k')
    expect(scroller.scrollTop).toBe(100)
  })

  it('leaves the viewer keys to the browser with Vim mode off', async () => {
    dispose?.()
    dispose = null
    useDisplayPrefsStore.setState({ vimMode: false })
    const text = Array.from({ length: 80 }, (_, i) => `const value${i} = ${i}`).join('\n')
    const file: WorkspaceFileInfo = { path: 'src/big.ts', name: 'big.ts', size: text.length, mtime: 1, mime: 'text/plain' }
    const scroller = await renderFile(file, text)
    layOut(scroller)
    scroller.focus()

    const event = await press(scroller, 'ArrowDown')
    expect(event.defaultPrevented).toBe(false)
    expect(scroller.scrollTop).toBe(100)
  })
})

describe('Vim mode in the diff viewer', () => {
  it('scrolls the diff viewer on j and k and jumps with g g and G', async () => {
    const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1,2 +1,2 @@', '-old', '+new'].join('\n')
    globalThis.fetch = mock(async () => new Response(
      JSON.stringify({ workspace: '/w', is_git_repo: true, diff }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as unknown as typeof fetch
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(queryKeys.coding.changes('/w'), { workspace: '/w', is_git_repo: true, files: [] })
    const { container } = render(
      <div data-focus-region="dock">
        <QueryClientProvider client={client}>
          <DiffTabView workspace="/w" path="a.ts" />
        </QueryClientProvider>
      </div>,
    )
    await waitFor(() => expect(container.textContent).toContain('new'))
    const scroller = container.querySelector<HTMLElement>('[data-scroll-view]')!
    layOut(scroller)
    scroller.focus()

    await press(scroller, 'j')
    expect(scroller.scrollTop).toBe(160)
    await press(scroller, 'k')
    expect(scroller.scrollTop).toBe(100)
    await press(scroller, 'g')
    await press(scroller, 'g')
    expect(scroller.scrollTop).toBe(0)
    await press(scroller, 'G')
    expect(scroller.scrollTop).toBe(800)
    await press(scroller, 'j')
    expect(scroller.scrollTop).toBe(800)
  })
})
