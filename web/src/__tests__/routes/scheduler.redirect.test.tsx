/**
 * /scheduler is a deep-link shim: it asks the chat view to open the
 * scheduler on the linked task, then replaces the URL with the app.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

const navigate = mock(() => Promise.resolve())
let search: Record<string, unknown> = {}
mock.module('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useSearch: () => search,
}))

import { SchedulerPage } from '@/routes/scheduler'
import { NO_OVERLAY } from '@/stores/overlay-state'
import { NO_OVERLAY_REQUEST } from '@/stores/overlay-request-state'
import { useUIStore } from '@/stores/useUIStore'

afterEach(() => {
  cleanup()
  navigate.mockClear()
  search = {}
  useUIStore.setState({ overlayRequest: NO_OVERLAY_REQUEST, scheduledTaskFocus: null, uiOverlay: NO_OVERLAY })
})

describe('/scheduler', () => {
  it('asks for the scheduler on the linked task, then goes to /', () => {
    search = { task: 'task-3' }
    render(<SchedulerPage />)

    expect(useUIStore.getState().overlayRequest).toEqual({ kind: 'scheduler', taskId: 'task-3' })
    expect(navigate).toHaveBeenCalledWith({ to: '/', replace: true })
  })

  it('asks for the scheduler without a task when none is linked', () => {
    render(<SchedulerPage />)

    expect(useUIStore.getState().overlayRequest).toEqual({ kind: 'scheduler', taskId: null })
  })

  it('only asks: the session view opens it, at once on a phone (useOverlayState)', () => {
    render(<SchedulerPage />)

    expect(useUIStore.getState().uiOverlay).toEqual(NO_OVERLAY)
  })
})
