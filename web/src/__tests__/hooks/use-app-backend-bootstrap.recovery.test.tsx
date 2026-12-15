/**
 * The recovery screen's flags, driven through the shell's events: a failed
 * start shows it with the shell's message, Retry keeps it until the shell
 * answers, and a server that comes up starts the app.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

const realPlatform = await import('@/hooks/use-platform')
const desktop = { isTauri: true, os: 'macos', isMacOverlay: false, isFullscreen: false }
mock.module('@/hooks/use-platform', () => ({ ...realPlatform, getPlatform: () => desktop, usePlatform: () => desktop }))
mock.module('@/lib/connected-app-preload', () => ({ preloadConnectedApp: () => undefined }))

const BRIDGE = 'http://127.0.0.1:5998'
let bridge = BRIDGE
let backendUp = false
let restartGate: Promise<void> | null = null
let keyGate: Promise<null> | null = null
const commands: string[] = []
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    commands.push(command)
    if (command === 'app_backend_status') {
      return { base_url: bridge, external: false, sidecar_running: backendUp, backend_starting: false, supports_bundled: true, servers: [] }
    }
    if (command === 'app_use_bundled_backend') {
      await restartGate
      return null
    }
    if (command === 'secure_get_access_key') return keyGate ?? null
    return null
  },
}))
type Handler = (event: { payload: unknown }) => void
const handlers = new Map<string, Handler>()
mock.module('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({
    listen: async (name: string, handler: Handler) => {
      handlers.set(name, handler)
      return () => handlers.delete(name)
    },
  }),
}))

const { setApiBaseUrl } = await import('@/api/base-url')
const { useAppBackendBootstrap, setBootstrapTimingForTests } = await import('@/hooks/use-app-backend-bootstrap')
const { resetAppStart } = await import('@/lib/app-start')

beforeEach(() => {
  backendUp = false
  restartGate = null
  keyGate = null
  bridge = BRIDGE
  commands.length = 0
  handlers.clear()
  resetAppStart()
  window.localStorage.clear()
})

afterEach(() => {
  cleanup()
  setBootstrapTimingForTests(null)
  setApiBaseUrl('/api')
})

describe('the app backend bootstrap', () => {
  it('shows a failed start with the shell message, keeps it while retrying, then starts', async () => {
    const { result } = renderHook(() => useAppBackendBootstrap())
    await waitFor(() => expect(handlers.has('backend-error')).toBe(true))
    act(() => handlers.get('backend-error')!({ payload: { message: 'sidecar exited with 1' } }))
    expect(result.current).toMatchObject({ ready: false, unavailable: true, failed: true, failureMessage: 'sidecar exited with 1', retrying: false })

    let release!: () => void
    restartGate = new Promise<void>((resolve) => { release = resolve })
    act(() => result.current.retry())
    expect(result.current).toMatchObject({ unavailable: true, failed: true, retrying: true })

    backendUp = true
    await act(async () => { release() })
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(result.current).toMatchObject({ unavailable: false, failed: false, failureMessage: null, retrying: false })
  })

  it('drops a running app to the recovery screen when the shell reports its server died', async () => {
    backendUp = true
    const { result } = renderHook(() => useAppBackendBootstrap())
    await waitFor(() => expect(result.current.ready).toBe(true))
    await waitFor(() => expect(handlers.has('backend-error')).toBe(true))
    act(() => handlers.get('backend-error')!({ payload: { message: 'died' } }))
    expect(result.current).toMatchObject({ ready: false, unavailable: true, failed: true, failureMessage: 'died' })
  })

  it('a start that never finishes reaches the recovery screen at the deadline', async () => {
    setBootstrapTimingForTests({ pollMs: 10, timeoutMs: 150 })
    backendUp = true
    // A server whose key was never read here (keys read once are kept per address).
    bridge = 'http://127.0.0.1:5997'
    // Reading the stored key hangs, so applying the server never finishes.
    keyGate = new Promise<null>(() => {})
    const { result } = renderHook(() => useAppBackendBootstrap())
    await waitFor(() => expect(result.current.unavailable).toBe(true), { timeout: 2000 })
    expect(result.current).toMatchObject({ ready: false, failed: false })
  })
})
