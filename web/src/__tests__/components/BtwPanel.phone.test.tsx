/**
 * On a phone side questions open in a half-height sheet (mockup J5).
 */
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))

const { setApiBaseUrl } = await import('@/api/base-url')
const { BtwPanel } = await import('@/components/BtwPanel')
const { useBtwStore } = await import('@/stores/useBtwStore')

const originalFetch = globalThis.fetch

beforeEach(() => {
  setApiBaseUrl('')
  useBtwStore.setState({ sessions: {} })
  globalThis.fetch = mock(async () => Response.json({ items: [], total: 0 })) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

describe('BtwPanel on a phone', () => {
  it('shows the side questions in a sheet', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><BtwPanel sessionId="s1" workspace="/w/repo" countEnabled /></QueryClientProvider>)
    act(() => useBtwStore.getState().reopen('s1'))
    const sheet = await screen.findByRole('dialog', { name: 'Side questions' })
    expect(sheet.querySelector('[data-btw-sheet]')).not.toBeNull()
    expect(sheet.getAttribute('data-bottom-sheet')).not.toBeNull()
  })

  it('reopens from a small in-flow "btw" pill, never a chip floating over the chat', async () => {
    globalThis.fetch = mock(async () => Response.json({ items: [], total: 3 })) as unknown as typeof fetch
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><BtwPanel sessionId="s1" workspace="/w/repo" countEnabled /></QueryClientProvider>)
    const pill = await screen.findByRole('button', { name: 'Show side questions (3)' })
    expect(pill.textContent).toBe('btw3')
    expect(pill.className).toContain('h-6')
    expect(pill.closest('.absolute')).toBeNull()
  })

  // The status line keeps its height, so the chat behind the sheet does not move.
  it('keeps the pill, pressed, while the sheet is open', async () => {
    globalThis.fetch = mock(async () => Response.json({ items: [], total: 3 })) as unknown as typeof fetch
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><BtwPanel sessionId="s1" workspace="/w/repo" countEnabled /></QueryClientProvider>)
    await screen.findByRole('button', { name: 'Show side questions (3)' })
    act(() => useBtwStore.getState().reopen('s1'))
    await screen.findByRole('dialog', { name: 'Side questions' })
    expect(screen.getByRole('button', { name: 'Hide side questions' }).getAttribute('aria-expanded')).toBe('true')
  })
})
