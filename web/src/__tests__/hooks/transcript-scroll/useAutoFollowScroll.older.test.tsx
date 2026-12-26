/**
 * Earlier turns are asked for whenever the reader scrolls up at the top. A
 * scroll up at the very top moves nothing and fires no scroll event, so the
 * wheel itself asks: a reader who reached the top while a page was landing
 * was left there with nothing more to load (found driving a 2,000-turn chat).
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render } from '@testing-library/react'
import { useAutoFollowScroll } from '@/hooks/transcript-scroll/useAutoFollowScroll'
import { _resetScrollMemoryForTests } from '@/hooks/transcript-scroll/saved-scroll-position'

let hook: ReturnType<typeof useAutoFollowScroll> | null = null
const asked: boolean[] = []

function Harness() {
  hook = useAutoFollowScroll({ totalLen: 1, isEmpty: false, onLoadOlderTop: (moving) => asked.push(moving) })
  return (
    <div ref={hook.scrollRef}>
      <div ref={hook.contentRef}>content</div>
    </div>
  )
}

afterEach(() => {
  cleanup()
  hook = null
  asked.length = 0
  _resetScrollMemoryForTests()
})

function scroller(scrollTop: number): HTMLDivElement {
  const el = hook!.scrollRef.current!
  Object.defineProperties(el, {
    scrollHeight: { configurable: true, get: () => 5000 },
    clientHeight: { configurable: true, get: () => 800 },
    scrollTop: { configurable: true, get: () => scrollTop, set: () => {} },
  })
  return el
}

describe('useAutoFollowScroll: earlier turns at the top', () => {
  it('asks for them when the wheel goes up at the very top', () => {
    render(<Harness />)
    const el = scroller(0)
    act(() => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })) })
    expect(asked).toEqual([false])
  })

  it('does not ask from a wheel up far from the top, or a wheel down', () => {
    render(<Harness />)
    const el = scroller(3000)
    act(() => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })) })
    scroller(0)
    act(() => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true })) })
    expect(asked).toEqual([])
  })
})
