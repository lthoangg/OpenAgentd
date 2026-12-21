/**
 * The computers list in a plain browser (no app shell to ask): the page's
 * own server is the only one. No "Local server" row stands in for a
 * computer nobody added, and an empty "Local servers" group takes no room
 * where the host draws Add by address itself (the phone's Computers screen).
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'

const pinged: string[] = []
mock.module('@tauri-apps/api/core', () => ({
  invoke: async () => { throw new Error('not in the app shell') },
}))

import { AppBackendPanel } from '@/components/AppBackendPanel'

const originalFetch = globalThis.fetch
beforeEach(() => {
  pinged.length = 0
  window.__OAD_API_BASE_URL__ = 'http://127.0.0.1:5999'
  globalThis.fetch = ((input: RequestInfo | URL) => { pinged.push(String(input)); return Promise.resolve(new Response('{}', { status: 200 })) }) as typeof fetch
})
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  delete window.__OAD_API_BASE_URL__
})

describe('Computers in a browser', () => {
  it('lists only the server the page came from, and never checks a local server nobody added', async () => {
    render(<AppBackendPanel active untitled addPlacement="host" />)
    expect(await screen.findByText('This server')).toBeInTheDocument()
    expect(screen.queryByText('Local server')).toBeNull()
    expect(pinged.some((url) => url.includes(':4082'))).toBe(false)
  })

  it('leaves out an empty Local servers group when the host draws Add by address', async () => {
    render(<AppBackendPanel active untitled addPlacement="host" />)
    await screen.findByText('This server')
    expect(document.querySelector('[data-computer-group="local"]')).toBeNull()
  })
})
