/**
 * Stop shows its ■ from the first frame: an entrance starting at opacity 0
 * stayed blank for ~0.6s while the send kept a phone busy (audit 4.3).
 * Send coming back springs its icon up the SF Symbols way (``oa-icon-in``);
 * under reduced motion it only fades in at fast (``oa-stage-fade``).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { mockPlatform } from '@/__tests__/helpers/comp-am/platform'
import { cleanup, render, screen } from '@testing-library/react'

let reduced = false
mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => reduced }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))
mockPlatform(() => ({ isTauri: false, os: 'macos', isMacOverlay: false }))

const { InputComposer } = await import('@/components/InputComposer')

afterEach(() => {
  cleanup()
  reduced = false
})

const icon = (name: string) => screen.getByRole('button', { name }).querySelector('svg')!.getAttribute('class') ?? ''

describe('InputComposer — Send ↔ Stop', () => {
  it('shows Stop with no entrance, so its icon is there from the first frame', () => {
    const { rerender } = render(<InputComposer onSubmit={() => {}} onStop={() => {}} />)
    expect(icon('Send message')).not.toContain('oa-icon-in')
    rerender(<InputComposer onSubmit={() => {}} onStop={() => {}} isStreaming />)
    expect(icon('Stop generation')).not.toContain('oa-icon-in')
    expect(icon('Stop generation')).not.toContain('oa-stage-fade')
  })

  it('springs the Send icon up when Stop becomes Send, and not on first render', () => {
    const { rerender } = render(<InputComposer onSubmit={() => {}} onStop={() => {}} />)
    expect(icon('Send message')).not.toContain('oa-icon-in')
    rerender(<InputComposer onSubmit={() => {}} onStop={() => {}} isStreaming />)
    rerender(<InputComposer onSubmit={() => {}} onStop={() => {}} />)
    expect(icon('Send message')).toContain('oa-icon-in')
  })

  it('only fades the new icon in under reduced motion', () => {
    reduced = true
    const { rerender } = render(<InputComposer onSubmit={() => {}} onStop={() => {}} />)
    rerender(<InputComposer onSubmit={() => {}} onStop={() => {}} isStreaming />)
    rerender(<InputComposer onSubmit={() => {}} onStop={() => {}} />)
    expect(icon('Send message')).toContain('oa-stage-fade')
    expect(icon('Send message')).not.toContain('oa-icon-in')
  })
})
