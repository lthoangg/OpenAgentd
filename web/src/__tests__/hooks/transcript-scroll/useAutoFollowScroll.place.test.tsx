/**
 * Who the view belongs to: a nudge at the end does not stop the follow, a
 * reader's place is not taken by an older page or a changed prompt, a prompt
 * jump that starts near the end gets away from it, a held pointer is not
 * pulled, and Jump to latest forgets the place a chat was left at.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useAutoFollowScroll } from '@/hooks/transcript-scroll/useAutoFollowScroll'
import { _resetScrollMemoryForTests, savedAnchorId } from '@/hooks/transcript-scroll/saved-scroll-position'
import { useFakeTimers } from '../../fake-timers'

let hook: ReturnType<typeof useAutoFollowScroll> | null = null
const originalResizeObserver = globalThis.ResizeObserver
let timers: ReturnType<typeof useFakeTimers>

interface Props { sessionId?: string; totalLen?: number; promptId?: string; lastContent?: string }

function Harness({ sessionId = 's1', totalLen = 10, promptId, lastContent = 'a' }: Props) {
  hook = useAutoFollowScroll({ sessionId, totalLen, promptId, lastContent, isEmpty: false })
  return (
    <div ref={hook.scrollRef}>
      <div ref={hook.contentRef}><p data-block-id="b1">block</p></div>
    </div>
  )
}

beforeEach(() => {
  timers = useFakeTimers()
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof globalThis.ResizeObserver
})
afterEach(() => {
  cleanup()
  hook = null
  timers.restore()
  _resetScrollMemoryForTests()
  globalThis.ResizeObserver = originalResizeObserver
})

const END = 2400

/** A 3000 px transcript in a 600 px view, at its end and following. */
function setup(props: Props = {}) {
  const view = render(<Harness {...props} />)
  const el = hook!.scrollRef.current!
  const box = { scrollHeight: 3000, clientHeight: 600, scrollTop: END }
  Object.defineProperties(el, {
    scrollHeight: { configurable: true, get: () => box.scrollHeight },
    clientHeight: { configurable: true, get: () => box.clientHeight },
    scrollTop: { configurable: true, get: () => box.scrollTop, set: (v: number) => { box.scrollTop = v } },
  })
  el.scrollTo = (() => {}) as typeof el.scrollTo
  const rect = (top: number, height: number) => ({ x: 0, y: top, top, left: 0, right: 600, width: 600, bottom: top + height, height, toJSON: () => ({}) }) as DOMRect
  el.getBoundingClientRect = () => rect(0, 600)
  el.querySelector<HTMLElement>('[data-block-id]')!.getBoundingClientRect = () => rect(-box.scrollTop, 3000)
  /** The view moves to ``top`` and the browser says so. */
  const scrollTo = (top: number) => act(() => {
    box.scrollTop = top
    el.dispatchEvent(new Event('scroll'))
  })
  scrollTo(END)
  return { ...view, el, box, scrollTo }
}

const frame = () => act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))) })

describe('useAutoFollowScroll — a view that grows', () => {
  it('follows when a sent draft shrinks the composer as more text arrives', () => {
    const { box, scrollTo } = setup()
    // The view grew by 100, so the browser moved it back to the new end; the
    // reply grew in the same frame, so the content did not get shorter.
    box.clientHeight = 700
    box.scrollHeight = 3200
    scrollTo(END - 100)
    expect(hook!.isFollowing()).toBe(true)
    expect(hook!.showScrollBtn).toBe(false)
  })

  it('still lets the reader drag the scrollbar up afterwards', () => {
    const { box, scrollTo } = setup()
    box.clientHeight = 700
    scrollTo(END - 100)
    scrollTo(END - 400)
    expect(hook!.isFollowing()).toBe(false)
  })
})

describe('useAutoFollowScroll — a nudge at the end', () => {
  it('follows again once a small wheel movement up has stopped, with what arrived since', () => {
    const { el, box, scrollTo } = setup()
    fireEvent.wheel(el, { deltaY: -10 })
    scrollTo(END - 10)
    expect(hook!.isFollowing()).toBe(false)

    box.scrollHeight = 3500
    act(() => timers.tick(300))
    expect(hook!.isFollowing()).toBe(true)
    expect(box.scrollTop).toBe(2900)
    expect(hook!.showScrollBtn).toBe(false)
  })

  it('leaves a reader whose one notch had moved the view before the wheel event came', () => {
    const { el, box, scrollTo } = setup()
    box.scrollTop = END - 100
    fireEvent.wheel(el, { deltaY: -100 })
    scrollTo(END - 100)
    act(() => timers.tick(1000))
    expect(hook!.isFollowing()).toBe(false)
    expect(box.scrollTop).toBe(END - 100)
  })

  it('leaves a reader who scrolled up in many small steps where they are', () => {
    const { el, box, scrollTo } = setup()
    for (let i = 1; i <= 12; i++) {
      fireEvent.wheel(el, { deltaY: -5 })
      scrollTo(END - i * 5)
      act(() => timers.tick(16))
    }
    act(() => timers.tick(1000))
    expect(hook!.isFollowing()).toBe(false)
    expect(box.scrollTop).toBe(END - 60)
  })

  it('waits for the finger to lift before a small drag follows again', () => {
    const { el, box, scrollTo } = setup()
    const touch = (y: number) => ({ touches: [{ clientY: y }] })
    fireEvent.touchStart(el, touch(200))
    fireEvent.touchMove(el, touch(212))
    scrollTo(END - 12)
    act(() => timers.tick(1000))
    expect(hook!.isFollowing()).toBe(false)

    fireEvent.touchEnd(el, { touches: [] })
    act(() => timers.tick(300))
    expect(hook!.isFollowing()).toBe(true)
    expect(box.scrollTop).toBe(END)
  })

  it('does not take back a reader who pressed a scroll key', () => {
    const { el, scrollTo } = setup()
    fireEvent.keyDown(document.body, { key: 'ArrowUp' })
    scrollTo(END - 30)
    act(() => timers.tick(1000))
    expect(hook!.isFollowing()).toBe(false)
    expect(el.dataset.follow).toBe('reading')
  })
})

describe('useAutoFollowScroll — the place of a reader', () => {
  it('stays when an older page lands in a chat whose last block is a prompt', () => {
    const { rerender, box, scrollTo } = setup({ promptId: 'p1' })
    scrollTo(900)
    rerender(<Harness promptId="p1" totalLen={40} />)
    expect(hook!.isFollowing()).toBe(false)
    expect(box.scrollTop).toBe(900)
  })

  it('comes back in a chat whose last block is a prompt', async () => {
    const { rerender, box, scrollTo } = setup({ promptId: 'p1' })
    scrollTo(900)
    await frame()
    rerender(<Harness sessionId="s2" totalLen={4} promptId="q1" />)
    expect(hook!.isFollowing()).toBe(true)

    rerender(<Harness promptId="p1" />)
    expect(hook!.isFollowing()).toBe(false)
    expect(box.scrollTop).toBe(900)
  })

  it('is given up when a new prompt is sent', () => {
    const { rerender, scrollTo } = setup({ promptId: 'p1' })
    scrollTo(900)
    rerender(<Harness promptId="p2" totalLen={11} />)
    expect(hook!.isFollowing()).toBe(true)
  })

  it('is forgotten on Jump to latest, before any scroll event', async () => {
    const { scrollTo } = setup()
    scrollTo(900)
    await frame()
    expect(savedAnchorId('s1')).toBe('b1')
    act(() => hook!.jumpToLatest())
    expect(savedAnchorId('s1')).toBeUndefined()
  })
})

describe('useAutoFollowScroll — a view moved by the app or held', () => {
  it('lets a jump that starts at the end glide away from it', () => {
    const { rerender, box, scrollTo } = setup()
    act(() => hook!.stopFollowing())
    scrollTo(END - 8)
    expect(hook!.isFollowing()).toBe(false)
    // Text streams in while the glide is still near the end.
    rerender(<Harness lastContent="ab" />)
    expect(box.scrollTop).toBe(END - 8)
  })

  it('does not pull the view while the pointer is held down on it', () => {
    const { rerender, el, box } = setup()
    fireEvent.pointerDown(el)
    box.scrollHeight = 3300
    rerender(<Harness lastContent="ab" />)
    expect(box.scrollTop).toBe(END)
    fireEvent.pointerUp(window)
    expect(box.scrollTop).toBe(2700)
  })

  it('goes on following behind a context menu, which can swallow the release', () => {
    const { rerender, el, box } = setup()
    fireEvent.pointerDown(el, { button: 2 })
    fireEvent.contextMenu(el)
    box.scrollHeight = 3300
    rerender(<Harness lastContent="ab" />)
    expect(box.scrollTop).toBe(2700)
  })
})

describe('useAutoFollowScroll — a flick back down to a running reply', () => {
  const originalMatchMedia = window.matchMedia
  const realNow = Date.now
  beforeEach(() => {
    Date.now = () => 1_000_000 + timers.now()
    window.matchMedia = ((query: string) => ({ matches: query === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  })
  afterEach(() => {
    window.matchMedia = originalMatchMedia
    Date.now = realNow
  })
  const touch = (y: number) => ({ touches: [{ clientY: y }] })

  /** Scrolled up, then flicked down until the view reached the end and followed. */
  function flickedToEnd() {
    const chat = setup()
    fireEvent.touchStart(chat.el, touch(100))
    fireEvent.touchMove(chat.el, touch(400))
    chat.scrollTo(END - 300)
    fireEvent.touchEnd(chat.el, { touches: [] })
    act(() => { timers.tick(1000) })
    expect(hook!.isFollowing()).toBe(false)
    fireEvent.touchStart(chat.el, touch(400))
    fireEvent.touchMove(chat.el, touch(200))
    fireEvent.touchEnd(chat.el, { touches: [] })
    chat.scrollTo(END - 20)
    expect(hook!.isFollowing()).toBe(true)
    return chat
  }

  it('keeps following when the glide goes on from above the end the view was put on', () => {
    const { box, scrollTo } = flickedToEnd()
    act(() => hook!.keepEnd())
    scrollTo(END)
    // iOS: the glide continues from its own place, as another line arrives.
    box.scrollHeight = 3060
    scrollTo(END - 10)
    expect(hook!.isFollowing()).toBe(true)
    act(() => { timers.tick(1000) })
    expect(box.scrollTop).toBe(END + 60)
  })

  it('leaves the end for a finger that pulls up during the glide', () => {
    const { el, box, scrollTo } = flickedToEnd()
    fireEvent.touchStart(el, touch(200))
    fireEvent.touchMove(el, touch(320))
    scrollTo(END - 120)
    fireEvent.touchEnd(el, { touches: [] })
    act(() => { timers.tick(1000) })
    expect(hook!.isFollowing()).toBe(false)
    expect(box.scrollTop).toBe(END - 120)
  })

  it('leaves the end for a finger iOS does not report, which caught the glide and pulls up', () => {
    const { box, scrollTo } = flickedToEnd()
    act(() => hook!.keepEnd())
    scrollTo(END)
    box.scrollHeight = 3060
    scrollTo(END - 10)
    scrollTo(END - 30)
    expect(hook!.isFollowing()).toBe(false)
  })

  it('keeps following when the view springs back from past the end as a line arrives', () => {
    const { box, scrollTo } = flickedToEnd()
    scrollTo(END + 90)
    box.scrollHeight = 3100
    scrollTo(END + 30)
    expect(hook!.isFollowing()).toBe(true)
  })

  it('leaves the end for a jump to the top that starts during the glide', () => {
    const { scrollTo } = flickedToEnd()
    for (const top of [END - 500, END - 1300, 0]) scrollTo(top)
    expect(hook!.isFollowing()).toBe(false)
  })

  it('leaves the end for a scroll up once the glide is over', () => {
    const { scrollTo } = flickedToEnd()
    act(() => { timers.tick(1000) })
    scrollTo(END - 200)
    expect(hook!.isFollowing()).toBe(false)
  })
})
