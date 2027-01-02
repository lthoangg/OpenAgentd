/**
 * What the reader is looking at stays put while the transcript above it
 * changes height (``useReadingHold``). The rows are laid out by hand: the
 * runway, the undrawn-turns box, then 100px blocks, one of them growing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { useReadingHold } from '@/components/AgentView/useReadingHold'

const originalRect = HTMLElement.prototype.getBoundingClientRect
const OriginalObserver = globalThis.ResizeObserver
let grown = 0
let resized: () => void = () => {}
let hold: ReturnType<typeof useReadingHold>
let following = false

const heightOf = (el: HTMLElement) => {
  if (el.dataset.blockId === undefined) return parseFloat(el.style.height) || 0
  return 100 + (el.dataset.blockId === 'b1' ? grown : 0)
}

beforeEach(() => {
  grown = 0
  following = false
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const root = this.closest<HTMLElement>('[data-root]')!
    const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 800, width: 800, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    if (this === root) return box(0, 500)
    let top = -root.scrollTop
    for (const el of root.querySelectorAll<HTMLElement>('[data-history-runway], [data-window-spacer], [data-block-id]')) {
      if (el === this) return box(top, heightOf(el))
      top += heightOf(el)
    }
    return box(0, 0)
  }
  globalThis.ResizeObserver = class {
    constructor(run: () => void) { resized = run }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

afterEach(() => {
  cleanup()
  HTMLElement.prototype.getBoundingClientRect = originalRect
  globalThis.ResizeObserver = OriginalObserver
})

function Transcript({ runway, spacer }: { runway: number; spacer: number }) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  hold = useReadingHold({ scrollRef, contentRef, sessionId: 's', active: true, isFollowing: () => following })
  return (
    <div ref={scrollRef} data-root="">
      <div ref={contentRef}>
        <div ref={hold.runwayRef} data-history-runway="" style={{ height: runway }} />
        <div data-window-rows="">
          {spacer > 0 && <div data-window-spacer="before" style={{ height: spacer }} />}
          {Array.from({ length: 20 }, (_, i) => <div key={i} data-block-id={`b${i}`} />)}
        </div>
      </div>
    </div>
  )
}

function open(room: { runway?: number; spacer?: number } = {}) {
  const { container } = render(<Transcript runway={room.runway ?? 0} spacer={room.spacer ?? 0} />)
  const root = container.querySelector<HTMLElement>('[data-root]')!
  const scroll = (top: number) => act(() => {
    root.scrollTop = top
    root.dispatchEvent(new Event('scroll'))
  })
  const topOf = (id: string) => container.querySelector<HTMLElement>(`[data-block-id="${id}"]`)!.getBoundingClientRect().top
  const heightAt = (selector: string) => container.querySelector<HTMLElement>(selector)!.style.height
  return { root, scroll, topOf, heightAt }
}

describe('useReadingHold', () => {
  it('moves the view with the reader when an image above it loads', () => {
    const { root, scroll, topOf } = open()
    scroll(550)
    const before = topOf('b6')

    grown = 300
    resized()

    expect(topOf('b6')).toBe(before)
    expect(root.scrollTop).toBe(850)
  })

  it('leaves a change below the reader alone', () => {
    const { root, scroll } = open()
    scroll(50)
    grown = 300
    resized()
    expect(root.scrollTop).toBe(50)
  })

  it('takes the growth out of the undrawn-turns box, then the runway, without a scroll write', () => {
    const { root, scroll, topOf, heightAt } = open({ runway: 1000, spacer: 200 })
    scroll(1750)
    const before = topOf('b6')

    grown = 300
    resized()

    expect(root.scrollTop).toBe(1750)
    expect(topOf('b6')).toBe(before)
    expect(heightAt('[data-window-spacer]')).toBe('0px')
    expect(heightAt('[data-history-runway]')).toBe('900px')
  })

  it('gives the runway what a change above took away, without a scroll write', () => {
    grown = 300
    const { root, scroll, topOf, heightAt } = open()
    scroll(1000)
    const before = topOf('b8')
    grown = 0
    resized()
    expect(root.scrollTop).toBe(1000)
    expect(topOf('b8')).toBe(before)
    expect(heightAt('[data-history-runway]')).toBe('300px')
  })

  it('writes only what the room above could not take', () => {
    const { root, scroll, heightAt } = open({ runway: 100 })
    scroll(650)
    grown = 300
    resized()
    expect(heightAt('[data-history-runway]')).toBe('0px')
    expect(root.scrollTop).toBe(850)
  })

  // Measured on screen, the reader's own step was taken back as if the page had moved.
  it('keeps the reader’s own scroll that arrives with a change', () => {
    const { root, scroll } = open()
    scroll(550)
    grown = 300
    scroll(490)
    expect(root.scrollTop).toBe(790)
  })

  it('stands aside while the view follows the live end', () => {
    const { root, scroll } = open()
    scroll(550)
    following = true
    grown = 300
    resized()
    expect(root.scrollTop).toBe(550)
  })

  it('sizes the runway with the view kept where it is', () => {
    const { root, scroll, topOf } = open()
    scroll(550)
    const before = topOf('b5')
    act(() => hold.setRunway(1000))
    expect(root.scrollTop).toBe(1550)
    expect(topOf('b5')).toBe(before)
  })

  it('comes back to the first turn when the scroll rests where only the runway shows', () => {
    const { root, scroll, topOf, heightAt } = open({ runway: 5000 })
    Object.defineProperty(root, 'clientHeight', { value: 500, configurable: true })
    // The first turn is still in view: the reader is left where they are.
    scroll(4700)
    act(() => hold.setRunway(5000))
    expect(root.scrollTop).toBe(4700)

    scroll(1000)
    act(() => hold.setRunway(5000))
    expect(topOf('b0')).toBe(250)
    expect(heightAt('[data-history-runway]')).toBe('5000px')
  })
})
