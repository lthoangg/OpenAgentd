/** The Stop button reads where the Stop stands: pending (second click does nothing) and failed (it shows). */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
}))

const { InputComposer } = await import('@/components/InputComposer')

afterEach(cleanup)

describe('InputComposer — Stop phase', () => {
  it('stops on a click while no interrupt is pending', () => {
    const onStop = mock(() => {})
    render(<InputComposer onSubmit={() => {}} isStreaming onStop={onStop} stopPhase="none" />)
    fireEvent.click(screen.getByLabelText('Stop generation'))
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('shows Stopping… and ignores a second click while the interrupt is in flight', () => {
    const onStop = mock(() => {})
    render(<InputComposer onSubmit={() => {}} isStreaming onStop={onStop} stopPhase="interrupting" />)
    const button = screen.getByLabelText('Stopping…')
    expect(button.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(button)
    fireEvent.click(button)
    expect(onStop).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Stop generation')).toBeNull()
  })

  it('says the Stop failed and lets the user try again', () => {
    const onStop = mock(() => {})
    render(<InputComposer onSubmit={() => {}} isStreaming onStop={onStop} stopPhase="failed" />)
    fireEvent.click(screen.getByLabelText("Couldn't stop. Try again"))
    expect(onStop).toHaveBeenCalledTimes(1)
  })
})
