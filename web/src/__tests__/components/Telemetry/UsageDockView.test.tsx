/**
 * The Usage canvas tab: the overview, or a turn with a way back to it; the
 * two crossfade at `fast` when one replaces the other.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

mock.module('@/components/Telemetry/TelemetryView', () => ({
  TelemetryView: () => <p>usage body</p>,
}))
const navigate = mock(() => Promise.resolve())
mock.module('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

import { UsageDockView } from '@/components/Telemetry/UsageDockView'
import { useTelemetryStore } from '@/stores/useTelemetryStore'

afterEach(() => {
  cleanup()
  useTelemetryStore.setState({ traceId: null, spanId: null })
})

describe('UsageDockView', () => {
  it('shows the overview with no way back, and a turn with Back to usage', () => {
    render(<UsageDockView />)
    expect(screen.getByText('usage body').closest('[data-usage-pane]')?.getAttribute('data-usage-pane')).toBe('overview')
    expect(screen.queryByRole('button', { name: 'Back to usage' })).toBeNull()

    act(() => useTelemetryStore.getState().openTrace('trace-1'))
    const pane = screen.getByText('usage body').closest('[data-usage-pane]') as HTMLElement
    expect(pane.dataset.usagePane).toBe('turn')
    expect(pane.className).toContain('oa-fade-in-fast')
    fireEvent.click(screen.getByRole('button', { name: 'Back to usage' }))
    expect(useTelemetryStore.getState().traceId).toBeNull()
  })
})
