/**
 * On the phone, a session link that names its server (an account computer
 * or an address) opens the session there, switching servers first when
 * needed.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, waitFor } from '@testing-library/react'

const realPlatform = await import('@/hooks/use-platform')
let os = 'ios'
mock.module('@/hooks/use-platform', () => ({ ...realPlatform, getPlatform: () => ({ isTauri: true, os, isMacOverlay: false, isFullscreen: false }) }))

const getCurrent = mock(() => Promise.resolve([] as string[]))
mock.module('@tauri-apps/plugin-deep-link', () => ({ getCurrent, onOpenUrl: async () => () => {} }))
mock.module('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }))
const navigate = mock(() => Promise.resolve())
mock.module('@tanstack/react-router', () => ({ useRouter: () => ({ navigate }) }))
const openSessionOnServer = mock(async (..._args: unknown[]) => 'switching' as const)
mock.module('@/lib/open-on-server', () => ({ openSessionOnServer }))

const { useDeepLinkRouter } = await import('@/hooks/useDeepLinkRouter')

function DeepLinkRouter() {
  useDeepLinkRouter()
  return null
}

beforeEach(() => {
  os = 'ios'
  localStorage.clear()
  sessionStorage.clear()
  navigate.mockClear()
  openSessionOnServer.mockClear()
})

afterEach(cleanup)

describe('session links that name their server', () => {
  it('opens the session on the computer the link names', async () => {
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://session/s-linux?device=dev-linux&server=http%3A%2F%2F127.0.0.1%3A5999']))
    render(<DeepLinkRouter />)
    await waitFor(() => expect(openSessionOnServer).toHaveBeenCalledTimes(1))
    expect(openSessionOnServer.mock.calls[0][0]).toEqual({ sessionId: 's-linux', deviceId: 'dev-linux', baseUrl: 'http://127.0.0.1:5999' })
    expect(navigate).not.toHaveBeenCalled()
  })

  it('still opens a link that names no server on the server in use', async () => {
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://session/s1']))
    render(<DeepLinkRouter />)
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: '/s1' }))
    expect(openSessionOnServer).not.toHaveBeenCalled()
  })
})
