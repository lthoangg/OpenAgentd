/**
 * How big a file the viewer shows. A text file up to 8 MB opens (its lines
 * are windowed); the smaller limits stay where drawing is not windowed
 * (rendered markdown) or the type is only guessed (no known extension).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { FilePreviewContent } from '@/components/FileViewerPanel'
import { isMarkdownFile } from '@/components/viewers/file-kind'
import type { WorkspaceFileInfo } from '@/api/types'

const MB = 1024 * 1024
const originalFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

const file = (name: string, size: number, mime = 'text/plain'): WorkspaceFileInfo => ({ path: name, name, size, mtime: 1, mime })

describe('FilePreviewContent — size limits', () => {
  it('opens a 2 MB source file', async () => {
    globalThis.fetch = mock(async () => new Response('const a = 1\n'.repeat(2 * MB / 12))) as unknown as typeof fetch
    const { container } = render(<FilePreviewContent workspace="/w" file={file('big.ts', 2 * MB)} />)
    // Reading and splitting 2 MB passes the default 1 s wait when the whole suite shares the cores.
    await waitFor(() => expect(container.querySelector('[data-line="1"]')).not.toBeNull(), { timeout: 4000 })
    expect(screen.queryByText('File too large to preview')).toBeNull()
  })

  it('says a source file over 8 MB is too large, without reading it', () => {
    globalThis.fetch = mock(async () => new Response('')) as unknown as typeof fetch
    render(<FilePreviewContent workspace="/w" file={file('huge.log', 8 * MB + 1)} />)
    expect(screen.getByText('File too large to preview')).toBeTruthy()
    expect(screen.getByText(/The limit is 8(\.0)? MB/)).toBeTruthy()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('still treats a 1 MB file of unknown type as binary', () => {
    render(<FilePreviewContent workspace="/w" file={file('data.bin', MB, 'application/octet-stream')} />)
    expect(screen.getByText('No inline preview for this file type')).toBeTruthy()
  })

  it('offers rendered markdown only up to 512 kB, where the source view takes over', () => {
    expect(isMarkdownFile(file('notes.md', 512 * 1024))).toBe(true)
    expect(isMarkdownFile(file('notes.md', 512 * 1024 + 1))).toBe(false)
  })
})
