/**
 * The way back to the chat from a covering canvas: a maximized canvas over a
 * chat with room for both is restored beside it; one covering a narrow
 * window is hidden, since restoring would leave it covering.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, renderHook } from '@testing-library/react'

let centerWidth = 1200
mock.module('@/hooks/use-element-width', () => ({
  useElementWidthSelect: <T,>(_ref: unknown, select: (width: number) => T) => select(centerWidth),
  useElementWidth: () => centerWidth,
}))

const { useDockCover } = await import('@/components/AgentChatView/useDockCover')
const { dockPlacement } = await import('@/components/AgentChatView/useDockCover')
const { useLayoutStore } = await import('@/stores/useLayoutStore')

afterEach(() => {
  centerWidth = 1200
  act(() => { useLayoutStore.setState({ dockMaximized: false }) })
})

function cover(closeDock: () => void) {
  return renderHook(() => useDockCover({ workspace: '/repo', workspacePanel: 'changed', isMobile: false, returnFocusToComposer: () => {}, closeDock })).result
}

describe('useDockCover', () => {
  it('names one placement for every combination, a narrow window winning over maximize', () => {
    const at = (open: boolean, mobile: boolean, maximized: boolean, narrow: boolean) => dockPlacement({ open, mobile, maximized, narrow })
    expect(at(false, false, true, true)).toBe('closed')
    expect(at(true, true, true, true)).toBe('sheet')
    expect(at(true, false, false, false)).toBe('beside')
    expect(at(true, false, true, false)).toBe('covers-maximized')
    expect(at(true, false, false, true)).toBe('covers-narrow')
    expect(at(true, false, true, true)).toBe('covers-narrow')
  })

  it('restores a maximized canvas beside a session with room for both, and keeps it open', () => {
    act(() => { useLayoutStore.setState({ dockMaximized: true }) })
    const closeDock = mock(() => {})
    const result = cover(closeDock)
    expect(result.current.chatCoveredByDock).toBe(true)
    act(() => result.current.backToChat())
    expect(useLayoutStore.getState().dockMaximized).toBe(false)
    expect(closeDock).not.toHaveBeenCalled()
  })

  it('hides a canvas that covers a narrow window', () => {
    centerWidth = 600
    const closeDock = mock(() => {})
    const result = cover(closeDock)
    expect(result.current.chatCoveredByDock).toBe(true)
    act(() => result.current.backToChat())
    expect(closeDock).toHaveBeenCalledTimes(1)
  })

  it('hides a maximized canvas over a narrow window, and forgets the maximize', () => {
    centerWidth = 600
    act(() => { useLayoutStore.setState({ dockMaximized: true }) })
    const closeDock = mock(() => {})
    const result = cover(closeDock)
    act(() => result.current.backToChat())
    expect(closeDock).toHaveBeenCalledTimes(1)
    expect(useLayoutStore.getState().dockMaximized).toBe(false)
  })
})
