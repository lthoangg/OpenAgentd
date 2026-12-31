/**
 * A status bar tap on the transcript (the iOS shell's `status-bar-tap`,
 * ``lib/page/status-bar-scroll``): the view goes to the start of what is loaded
 * and the follow mode lets go of the end, so nothing pulls it back down —
 * not content arriving, not the chip, not a restore from last time.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render } from '@testing-library/react'
import { useAutoFollowScroll } from '@/hooks/transcript-scroll/useAutoFollowScroll'
import { scrollTopMostToStart } from '@/lib/page/status-bar-scroll'
import { _resetScrollMemoryForTests } from '@/hooks/transcript-scroll/saved-scroll-position'

let hook: ReturnType<typeof useAutoFollowScroll> | null = null
const originalResizeObserver = globalThis.ResizeObserver

function Harness() {
  hook = useAutoFollowScroll({ sessionId: 's1', totalLen: 10, isEmpty: false })
  return (
    <div ref={hook.scrollRef}>
      <div ref={hook.contentRef}><p data-block-id="b1">block</p></div>
    </div>
  )
}

/** A 3000 px transcript in a 600 px view, at its end and following. */
function setup() {
  const view = render(<Harness />)
  const el = hook!.scrollRef.current!
  el.style.overflowY = 'auto'
  const box = { scrollHeight: 3000, clientHeight: 600, scrollTop: 2400 }
  Object.defineProperties(el, {
    scrollHeight: { configurable: true, get: () => box.scrollHeight },
    clientHeight: { configurable: true, get: () => box.clientHeight },
    scrollTop: { configurable: true, get: () => box.scrollTop, set: (v: number) => { box.scrollTop = v } },
  })
  const glides: ScrollToOptions[] = []
  el.scrollTo = ((options?: ScrollToOptions | number) => {
    if (typeof options === 'number') { box.scrollTop = options; return }
    glides.push(options ?? {})
    if (options?.top === 0) {
      box.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    }
  }) as typeof el.scrollTo
  act(() => { el.dispatchEvent(new Event('scroll')) })
  return { ...view, el, box, glides }
}

beforeEach(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof globalThis.ResizeObserver
})
afterEach(() => {
  cleanup()
  hook = null
  _resetScrollMemoryForTests()
  globalThis.ResizeObserver = originalResizeObserver
})

describe('useAutoFollowScroll — a status bar tap', () => {
  it('takes the transcript to its start and lets go of the end', () => {
    const { glides } = setup()
    expect(hook!.isFollowing()).toBe(true)

    act(() => { scrollTopMostToStart() })
    expect(glides.at(-1)).toEqual({ top: 0, behavior: 'smooth' })
    expect(hook!.isFollowing()).toBe(false)
    expect(hook!.showScrollBtn).toBe(true)
  })

  it('is not pulled back to the end when content arrives below it', () => {
    const { el, box } = setup()
    act(() => { scrollTopMostToStart() })
    box.scrollHeight = 3500
    act(() => { el.dispatchEvent(new Event('scroll')) })
    expect(hook!.isFollowing()).toBe(false)
    expect(box.scrollTop).toBe(0)
  })

  it('follows again once the reader goes back to the end', () => {
    const { el, box } = setup()
    act(() => { scrollTopMostToStart() })
    expect(hook!.isFollowing()).toBe(false)
    act(() => {
      box.scrollTop = 2900
      el.dispatchEvent(new Event('scroll'))
    })
    expect(hook!.isFollowing()).toBe(true)
    expect(hook!.showScrollBtn).toBe(false)
  })

  it('holds the view for the glide and lets go when it lands', () => {
    const { el, box } = setup()
    // A glide under way: the view has not moved yet.
    el.scrollTo = (() => {}) as typeof el.scrollTo
    expect(hook!.isProgrammaticJump()).toBe(false)
    act(() => { scrollTopMostToStart() })
    // While the glide runs, the window's place-keeping stands down.
    expect(hook!.isProgrammaticJump()).toBe(true)
    // Arrival ends the hold: ``scrollend``, or the scroll that shows the top.
    act(() => { el.dispatchEvent(new Event('scrollend')) })
    expect(hook!.isProgrammaticJump()).toBe(false)
    // A glide cut short still arrives: the start is reached instantly.
    expect(box.scrollTop).toBe(0)

    // The scroll that lands the view ends the hold too.
    // The last jump landed at the start; put the view back down to jump.
    box.scrollTop = 2400
    el.scrollTo = (() => {}) as typeof el.scrollTo
    act(() => { scrollTopMostToStart() })
    expect(hook!.isProgrammaticJump()).toBe(true)
    act(() => {
      box.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    })
    expect(hook!.isProgrammaticJump()).toBe(false)
  })
})
