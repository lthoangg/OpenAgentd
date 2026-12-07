/**
 * Send ↔ Stop swap their icon the SF Symbols way (``oa-icon-in``, the
 * IconSwap entrance for a control that re-renders as a new element); under
 * reduced motion the new icon only fades in at fast (``oa-stage-fade``).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

let reduced = false
mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => reduced }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
}))

const { InputComposer } = await import('@/components/InputComposer')

afterEach(() => {
  cleanup()
  reduced = false
})

const icon = (name: string) => screen.getByRole('button', { name }).querySelector('svg')!.getAttribute('class') ?? ''

describe('InputComposer — Send ↔ Stop', () => {
  it('springs the new icon up when Send becomes Stop, and not on first render', () => {
    const { rerender } = render(<InputComposer onSubmit={() => {}} onStop={() => {}} />)
    expect(icon('Send message')).not.toContain('oa-icon-in')
    rerender(<InputComposer onSubmit={() => {}} onStop={() => {}} isStreaming />)
    expect(icon('Stop generation')).toContain('oa-icon-in')
  })

  it('only fades the new icon in under reduced motion', () => {
    reduced = true
    const { rerender } = render(<InputComposer onSubmit={() => {}} onStop={() => {}} />)
    rerender(<InputComposer onSubmit={() => {}} onStop={() => {}} isStreaming />)
    expect(icon('Stop generation')).toContain('oa-stage-fade')
    expect(icon('Stop generation')).not.toContain('oa-icon-in')
  })
})
