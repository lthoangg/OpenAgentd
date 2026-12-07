/**
 * esc esc stops a run: the first esc says "esc again to stop" for two
 * seconds, the second stops; an open menu takes the esc first.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useFakeTimers } from '../fake-timers'

mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
}))

const { InputComposer } = await import('@/components/InputComposer')
const { _resetKeyboardForTests } = await import('@/lib/keyboard/dispatcher')
const { pushLayer } = await import('@/lib/keyboard/layers')

afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
})

function renderRunning(onStop: () => void, isStreaming = true) {
  return render(
    <main id="main">
      <InputComposer onSubmit={() => {}} isStreaming={isStreaming} onStop={onStop} />
    </main>,
  )
}

const esc = () => fireEvent.keyDown(screen.getByLabelText('Message input'), { key: 'Escape' })

describe('InputComposer — esc esc stops', () => {
  it('arms on the first esc and stops on the second', () => {
    const onStop = mock(() => {})
    renderRunning(onStop)
    esc()
    expect(onStop).not.toHaveBeenCalled()
    expect(screen.getByText('esc again to stop')).toBeTruthy()
    // It fades in at fast (index.css → .oa-stage-fade).
    expect(screen.getByText('esc again to stop').className).toContain('oa-stage-fade')
    esc()
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('esc again to stop')).toBeNull()
  })

  it('lets the hint go after two seconds, and the next esc only arms again', () => {
    const timers = useFakeTimers()
    try {
      const onStop = mock(() => {})
      renderRunning(onStop)
      esc()
      act(() => timers.tick(1999))
      expect(screen.getByText('esc again to stop')).toBeTruthy()
      act(() => timers.tick(1))
      expect(screen.queryByText('esc again to stop')).toBeNull()
      esc()
      expect(onStop).not.toHaveBeenCalled()
      expect(screen.getByText('esc again to stop')).toBeTruthy()
    } finally {
      timers.restore()
    }
  })

  it('closes an open menu first', () => {
    const onStop = mock(() => {})
    renderRunning(onStop)
    const close = mock(() => {})
    pushLayer({ kind: 'transient', close })
    esc()
    expect(close).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('esc again to stop')).toBeNull()
  })

  it('does nothing while no run goes, and disarms when the run ends', () => {
    const onStop = mock(() => {})
    const { rerender } = renderRunning(onStop)
    esc()
    expect(screen.getByText('esc again to stop')).toBeTruthy()
    rerender(<main id="main"><InputComposer onSubmit={() => {}} isStreaming={false} onStop={onStop} /></main>)
    expect(screen.queryByText('esc again to stop')).toBeNull()
    esc()
    esc()
    expect(onStop).not.toHaveBeenCalled()
  })
})
