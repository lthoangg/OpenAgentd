/**
 * The file tab's Copy: it reads the file when pressed, is busy until the text
 * arrives (a second press does nothing), then says "Copied", or says in a
 * toast that it could not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CopyFileButton } from '@/components/FileViewerPanel'
import { useToastStore } from '@/stores/useToastStore'
import type { WorkspaceFileInfo } from '@/api/types'

const FILE = { name: 'a.txt', path: 'a.txt', size: 10, mime: 'text/plain' } as unknown as WorkspaceFileInfo
const realFetch = globalThis.fetch
let release: (response: Response) => void = () => {}
let fetches = 0
let written: string[] = []

beforeEach(() => {
  fetches = 0
  written = []
  globalThis.fetch = (() => {
    fetches += 1
    return new Promise<Response>((resolve) => { release = resolve })
  }) as typeof fetch
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async (text: string) => { written.push(text) } },
    configurable: true,
  })
  useToastStore.setState({ toasts: [] } as never)
})
afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})

function renderButton() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  render(<QueryClientProvider client={client}><CopyFileButton workspace="/w" file={FILE} /></QueryClientProvider>)
  return screen.getByRole('button', { name: 'Copy file contents' }) as HTMLButtonElement
}

describe('CopyFileButton', () => {
  it('is busy while it reads the file, then copies it and says so', async () => {
    const button = renderButton()
    fireEvent.click(button)
    await waitFor(() => expect(button.disabled).toBe(true))
    fireEvent.click(button)
    await waitFor(() => expect(fetches).toBe(1))
    await act(async () => release(new Response('hello')))
    await waitFor(() => expect(written).toEqual(['hello']))
    await waitFor(() => expect(button.disabled).toBe(false))
    expect(screen.getByText('Copied')).toBeTruthy()
  })

  it('says in a toast when it cannot read the file', async () => {
    const button = renderButton()
    fireEvent.click(button)
    await waitFor(() => expect(fetches).toBe(1))
    await act(async () => release(new Response('', { status: 500 })))
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain("Couldn't copy the file"))
    expect(button.disabled).toBe(false)
    expect(written).toEqual([])
  })
})
