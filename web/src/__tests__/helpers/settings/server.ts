/**
 * One mock server per Settings test file: it listens before each test,
 * relative `/api` fetches are sent to it on `http://localhost`, and its
 * handlers and the toasts are reset around every test.
 */
import { afterEach, beforeEach } from 'bun:test'
import { setupServer } from '@/__tests__/msw'
import { useToastStore } from '@/stores/useToastStore'

export type SettingsServer = ReturnType<typeof setupServer>

export function useSettingsServer(): SettingsServer {
  const server = setupServer()
  let originalFetch: typeof fetch | undefined

  beforeEach(() => {
    useToastStore.setState({ toasts: [] })
    server.listen()
    originalFetch = globalThis.fetch
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (typeof input === 'string' && input.startsWith('/')) {
        return originalFetch?.(`http://localhost${input}`, init) ?? Promise.reject(new Error('fetch unavailable'))
      }
      return originalFetch?.(input, init) ?? Promise.reject(new Error('fetch unavailable'))
    }) as typeof fetch
  })

  afterEach(() => {
    server.resetHandlers()
    useToastStore.setState({ toasts: [] })
    if (originalFetch) globalThis.fetch = originalFetch
    originalFetch = undefined
    server.close()
  })

  return server
}
