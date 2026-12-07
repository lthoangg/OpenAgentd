import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { Collapsible } from '@/components/ui/collapsible'
import { useFakeTimers } from '../../fake-timers'

let timers: ReturnType<typeof useFakeTimers> | null = null
afterEach(() => {
  cleanup()
  timers?.restore()
  timers = null
})

function fold(open: boolean, keepMounted = false, motion?: 'always' | 'input') {
  return (
    <Collapsible open={open} keepMounted={keepMounted} motion={motion} data-testid="fold">
      <button type="button">Inside</button>
    </Collapsible>
  )
}

describe('Collapsible', () => {
  it('renders nothing while closed', () => {
    render(fold(false))
    expect(screen.queryByTestId('fold')).toBeNull()
  })

  it('shows open with no entry motion when it mounts open', () => {
    render(fold(true))
    const el = screen.getByTestId('fold')
    expect(el.className).toContain('grid-rows-[1fr]')
    expect(screen.getByRole('button', { name: 'Inside' })).toBeTruthy()
  })

  it('opens to its full rows when toggled open', () => {
    const view = render(fold(false))
    act(() => view.rerender(fold(true)))
    expect(screen.getByTestId('fold').className).toContain('grid-rows-[1fr]')
    expect(screen.getByTestId('fold').dataset.state).toBe('open')
  })

  it('keeps the content through the closing motion, hidden and out of the tab order, then unmounts it', () => {
    const view = render(fold(true))
    timers = useFakeTimers()
    act(() => view.rerender(fold(false)))

    const el = screen.getByTestId('fold')
    expect(el.dataset.state).toBe('closed')
    expect(el.className).toContain('grid-rows-[0fr]')
    expect(screen.queryByRole('button', { name: 'Inside' })).toBeNull()
    expect((el.firstElementChild as HTMLElement).inert).toBe(true)

    act(() => timers!.tick(300))
    expect(screen.queryByTestId('fold')).toBeNull()
  })

  it('keeps closed content mounted when asked to', () => {
    const view = render(fold(true, true))
    timers = useFakeTimers()
    act(() => view.rerender(fold(false, true)))
    act(() => timers!.tick(300))
    expect(screen.getByTestId('fold').dataset.state).toBe('closed')
    expect(screen.getByText('Inside')).toBeTruthy()
  })

  it('clips and zeroes its min height only while moving, so focus outlines show and WebKit sizes it fresh at rest', () => {
    const view = render(fold(false))
    timers = useFakeTimers()
    act(() => view.rerender(fold(true)))
    const inner = screen.getByTestId('fold').firstElementChild as HTMLElement
    expect(inner.className).toContain('overflow-hidden')
    expect(inner.className).toContain('min-h-0')
    act(() => timers!.tick(300))
    expect(inner.className).not.toContain('overflow-hidden')
    // WebKit keeps a stale row height for a `min-height: 0` grid item when
    // the width changes, leaving a gap under wrapped text.
    expect(inner.className).not.toContain('min-h-0')
  })

  it('mounts open without a zeroed min height', () => {
    render(fold(true))
    const inner = screen.getByTestId('fold').firstElementChild as HTMLElement
    expect(inner.className).not.toContain('min-h-0')
  })

  it('zeroes its min height again while closing', () => {
    const view = render(fold(true))
    timers = useFakeTimers()
    act(() => view.rerender(fold(false)))
    const inner = screen.getByTestId('fold').firstElementChild as HTMLElement
    expect(inner.className).toContain('min-h-0')
  })

  // Step 6.6 (motion review): a fold at rest eased its rows whenever its
  // content's height changed, as when the sidebar slid in and its rows
  // wrapped at their new width: a layout animated per frame. Only a change
  // of ``open`` moves it.
  it('eases its rows only while it opens or closes, never at rest', () => {
    const view = render(fold(true))
    const el = screen.getByTestId('fold')
    expect(el.className).not.toContain('transition-')
    timers = useFakeTimers()
    act(() => view.rerender(fold(false, true)))
    expect(el.className).toContain('transition-[grid-template-rows,opacity]')
    act(() => timers!.tick(300))
    expect(el.className).not.toContain('transition-')
    act(() => view.rerender(fold(true, true)))
    expect(el.className).toContain('transition-[grid-template-rows,opacity]')
    act(() => timers!.tick(300))
    expect(el.className).not.toContain('transition-')
  })

  // Step 7.1: the active workspace's fold eased open on every page load,
  // because the chat's workspace arrives after the tree. A fold that only
  // moves for the person opens at once when data opens it.
  it('with input motion, opens at once when nobody asked', () => {
    // Well past any tap or key press an earlier test made.
    const now = spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000)
    const view = render(fold(false, true, 'input'))
    act(() => view.rerender(fold(true, true, 'input')))
    now.mockRestore()
    const el = screen.getByTestId('fold')
    expect(el.className).toContain('grid-rows-[1fr]')
    expect(el.className).not.toContain('transition-')
  })

  it('with input motion, eases when it follows a key press or a tap', () => {
    const view = render(fold(false, true, 'input'))
    fireEvent.pointerDown(window)
    act(() => view.rerender(fold(true, true, 'input')))
    expect(screen.getByTestId('fold').className).toContain('transition-[grid-template-rows,opacity]')
  })
})
