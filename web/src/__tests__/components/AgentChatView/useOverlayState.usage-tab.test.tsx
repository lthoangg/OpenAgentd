/**
 * useOverlayState: Usage opens as a canvas tab (redesign 5.4).
 *
 * Every way in (the palette, a turn's usage, the phone toolbar, a
 * ``/telemetry`` link) asks through ``openTelemetry``. With a workspace it
 * opens the canvas's Usage tab on the asked range; the overlay is only for a
 * window with no workspace, where there is no canvas.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import type React from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SCHEDULER_LINK_SETTLE_MS, useOverlayState } from '@/components/AgentChatView/useOverlayState'
import { openTelemetry, useTelemetryStore } from '@/stores/useTelemetryStore'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen } from '@/stores/overlay-state'
import { USAGE_TAB, dockTabLabel, viewTab } from '@/components/WorkspacePanel/dock-tabs'
import { dockOpenItems } from '@/components/WorkspacePanel/DockLauncher'
import { useFakeTimers } from '../../fake-timers'

function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
}

function renderOverlay(workspace: string | null, isMobile = false) {
  return renderHook(
    ({ ws }: { ws: string | null }) =>
      useOverlayState({
        isMobile,
        workspace: ws,
        toggleScheduler: mock(() => {}),
        toggleRunPicker: () => {},
        togglePalette: () => {},
        toggleQuickOpen: () => {},
      }),
    { wrapper, initialProps: { ws: workspace } },
  )
}

beforeEach(() => {
  useUIStore.setState({ overlayRequest: { kind: 'none' }, uiOverlay: { kind: 'none' } })
  useTelemetryStore.setState({ days: 30, traceId: null, session: null })
})
afterEach(cleanup)

describe('the Usage tab', () => {
  it('is a canvas view named Usage, in the + launcher', () => {
    expect(viewTab('usage')).toBe(USAGE_TAB)
    expect(dockTabLabel(USAGE_TAB)).toBe('Usage')
    expect(dockOpenItems('macos', { onOpenUsage: () => {} }).map((row) => row.label)).toEqual(['Usage'])
  })

  it('opens in the canvas on the asked range when there is a workspace (a /telemetry?days=7 link)', () => {
    const { result } = renderOverlay('/repo/project')

    act(() => openTelemetry({ days: 7 }))

    expect(result.current.workspacePanel).toBe('changed')
    expect(result.current.dockViewRequest).toEqual({ view: 'usage', key: 1 })
    expect(isOverlayOpen(useUIStore.getState(), 'telemetry')).toBe(false)
    expect(useUIStore.getState().overlayRequest.kind === 'usage').toBe(false)
    expect(useTelemetryStore.getState().days).toBe(7)
  })

  it('opens in the canvas sheet on a phone with a workspace', () => {
    const { result } = renderOverlay('/repo/project', true)
    act(() => openTelemetry())
    expect(result.current.dockViewRequest).toEqual({ view: 'usage', key: 1 })
    expect(isOverlayOpen(useUIStore.getState(), 'telemetry')).toBe(false)
  })

  it('waits for a workspace being restored, then opens the tab', () => {
    const timers = useFakeTimers()
    try {
      const { result, rerender } = renderOverlay(null)
      act(() => openTelemetry({ days: 7 }))
      expect(result.current.dockViewRequest).toBeNull()
      expect(isOverlayOpen(useUIStore.getState(), 'telemetry')).toBe(false)

      act(() => timers.tick(SCHEDULER_LINK_SETTLE_MS - 100))
      rerender({ ws: '/repo/project' })
      expect(result.current.dockViewRequest).toEqual({ view: 'usage', key: 1 })

      act(() => timers.tick(SCHEDULER_LINK_SETTLE_MS * 2))
      expect(isOverlayOpen(useUIStore.getState(), 'telemetry')).toBe(false)
    } finally {
      timers.restore()
    }
  })

  it('settles for the overlay when no workspace turns up', () => {
    const timers = useFakeTimers()
    try {
      const { result } = renderOverlay(null)
      act(() => openTelemetry())
      act(() => timers.tick(SCHEDULER_LINK_SETTLE_MS))
      expect(isOverlayOpen(useUIStore.getState(), 'telemetry')).toBe(true)
      expect(result.current.dockViewRequest).toBeNull()
    } finally {
      timers.restore()
    }
  })

  it('opens the sheet over Chats at once on a phone: a phone never restores a workspace to wait for', () => {
    const timers = useFakeTimers()
    try {
      const { result } = renderOverlay(null, true)
      act(() => openTelemetry({ days: 30 }))

      expect(isOverlayOpen(useUIStore.getState(), 'telemetry')).toBe(true)
      expect(useUIStore.getState().overlayRequest.kind).toBe('none')
      expect(result.current.dockViewRequest).toBeNull()
    } finally {
      timers.restore()
    }
  })
})
