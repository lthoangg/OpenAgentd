/** `globalThis.fetch` plumbing for tests that replace it. */
import { afterEach } from 'bun:test'

/** Put the real `fetch` back after every test of the calling file. Call at top level. */
export function restoreFetchAfterEach(): void {
  const originalFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = originalFetch
  })
}
