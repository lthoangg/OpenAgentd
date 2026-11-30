import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { FilePreviewContent } from '@/components/FileViewerPanel'
import { findInLines } from '@/components/viewers/ViewerFind'
import type { WorkspaceFileInfo } from '@/api/types'

const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

describe('findInLines', () => {
  it('lists every case-insensitive occurrence by row and order within the row', () => {
    expect(findInLines(['a Foo foo', 'none', 'FOO'], 'foo')).toEqual([
      { row: 0, nth: 0 },
      { row: 0, nth: 1 },
      { row: 2, nth: 0 },
    ])
  })

  it('finds nothing for an empty query and stops at the cap', () => {
    expect(findInLines(['x'], '')).toEqual([])
    expect(findInLines(['aaaa'], 'a', 3)).toHaveLength(3)
  })
})

describe('Find in file', () => {
  async function openLongFile() {
    const lines = Array.from({ length: 5000 }, (_, i) => (i === 3999 || i === 4499 ? `const needle${i} = 1` : `const value${i} = ${i}`))
    globalThis.fetch = mock(async () => new Response(lines.join('\n'))) as unknown as typeof fetch
    const file: WorkspaceFileInfo = { path: 'big.ts', name: 'big.ts', size: 100_000, mtime: 1, mime: 'text/plain' }
    const view = render(<FilePreviewContent workspace="/w" file={file} />)
    await waitFor(() => expect(view.container.querySelector('[data-line="1"]')).not.toBeNull())
    return view
  }

  it('opens on ⌘F and counts matches in lines that are not drawn', async () => {
    const { container } = await openLongFile()
    // Lines 4000 and 4500 are far outside the drawn window.
    expect(container.querySelector('[data-line="4000"]')).toBeNull()
    fireEvent.keyDown(container.querySelector('[data-scroll-capture]')!, { key: 'f', metaKey: true })
    const input = screen.getByRole('searchbox', { name: 'Find in file' })
    fireEvent.change(input, { target: { value: 'NEEDLE' } })
    expect(screen.getByRole('status').textContent).toBe('1 of 2')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('status').textContent).toBe('2 of 2')
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(screen.getByRole('status').textContent).toBe('1 of 2')
  })

  it('does not count line numbers as text, and closes on Escape', async () => {
    const { container } = await openLongFile()
    fireEvent.keyDown(container.querySelector('[data-scroll-capture]')!, { key: 'f', ctrlKey: true })
    const input = screen.getByRole('searchbox', { name: 'Find in file' })
    // "4999" is line 5000's number and also in its text: counted once.
    fireEvent.change(input, { target: { value: 'value4999 ' } })
    expect(screen.getByRole('status').textContent).toBe('1 of 1')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('search', { name: 'Find in file' })).toBeNull()
  })
})
