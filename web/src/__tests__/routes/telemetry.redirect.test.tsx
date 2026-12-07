/**
 * /telemetry is a deep-link shim: it asks for Usage (the canvas tab, or the
 * overlay with no workspace) on the requested range and trace, then goes to /.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

const navigate = mock(() => Promise.resolve())
let search: Record<string, unknown> = {}
let phone = false
mock.module('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useSearch: () => search,
}))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => phone }))

import { TelemetryPage } from '@/routes/telemetry'
import { useTelemetryStore } from '@/stores/useTelemetryStore'
import { useUIStore } from '@/stores/useUIStore'

afterEach(() => {
  cleanup()
  navigate.mockClear()
  search = {}
  phone = false
  useUIStore.setState({ telemetryOpen: false, usageOpenPending: false })
  useTelemetryStore.setState({ days: 7, traceId: null, session: null })
  localStorage.removeItem('oa.telemetry.v1')
})

describe('/telemetry', () => {
  it('asks for Usage on the linked range, trace, and session, then goes to /', () => {
    search = { days: 30, traceId: 'trace-1', session: 'sess-1' }
    render(<TelemetryPage />)

    expect(useUIStore.getState().usageOpenPending).toBe(true)
    expect(useTelemetryStore.getState()).toMatchObject({ days: 30, traceId: 'trace-1', session: 'sess-1' })
    expect(navigate).toHaveBeenCalledWith({ to: '/', replace: true })
  })

  it('ignores ranges the overlay does not offer', () => {
    search = { days: 14 }
    render(<TelemetryPage />)

    expect(useTelemetryStore.getState()).toMatchObject({ days: 7, traceId: null })
    expect(useUIStore.getState().usageOpenPending).toBe(true)
  })

  it('on a phone opens Usage over Chats at once: no workspace is coming to wait for', () => {
    phone = true
    search = { days: 30 }
    render(<TelemetryPage />)

    expect(useUIStore.getState()).toMatchObject({ telemetryOpen: true, usageOpenPending: false })
    expect(useTelemetryStore.getState().days).toBe(30)
  })
})
