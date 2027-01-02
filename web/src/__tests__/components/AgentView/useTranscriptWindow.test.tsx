/**
 * The transcript's draw window in a page: rows far from the view leave it
 * for a box of their measured height, come back where they were, and a
 * prompt jump draws a far row before it scrolls there. happy-dom has no
 * layout, so ``fakeLayout`` lays the list out: rows 100 px tall, 10 px
 * apart, a box as tall as its style says.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { TRANSCRIPT_WINDOW_SWITCH, useTranscriptWindow, type TranscriptWindow } from '@/components/AgentView/useTranscriptWindow'

const ROW = 100
const GAP = 10
const VIEW = 400
const keys = Array.from({ length: 200 }, (_, i) => `r${i}`)

let win: TranscriptWindow | null = null
let scroller: HTMLDivElement | null = null
let scrollTop = 0
let following = false
let rowHeight = ROW
let holdPlace: (() => boolean) | undefined
let keepEnd: (() => void) | undefined
const realRect = HTMLElement.prototype.getBoundingClientRect

/** Tops of the list's children, in content px. */
function layout(list: HTMLElement): Map<Element, { top: number; height: number }> {
  const boxes = new Map<Element, { top: number; height: number }>()
  let y = 0
  Array.from(list.children).forEach((child, i) => {
    const el = child as HTMLElement
    const height = el.dataset.windowSpacer ? parseFloat(el.style.height) : rowHeight
    if (i > 0) y += GAP
    boxes.set(el, { top: y, height })
    y += height
  })
  boxes.set(list, { top: 0, height: y })
  return boxes
}

function fakeLayout() {
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const list = scroller?.firstElementChild as HTMLElement | undefined
    const box = list ? layout(list).get(this) : undefined
    const top = this === scroller ? 0 : box ? box.top - scrollTop : 0
    const height = this === scroller ? VIEW : box?.height ?? 0
    return { x: 0, y: top, top, left: 0, right: 600, width: 600, bottom: top + height, height, toJSON: () => ({}) } as DOMRect
  }
}

function Harness() {
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  win = useTranscriptWindow({ scrollRef, containerRef: listRef, keys, layoutKey: 'detailed', isFollowing: () => following, isHeld: () => false, holdPlace, keepEnd })
  const rows = []
  for (let i = win.first; i < win.last; i++) rows.push(<div key={keys[i]} data-window-row={keys[i]}>{keys[i]}</div>)
  return (
    <div ref={(el) => { scrollRef.current = el; scroller = el }}>
      <div ref={listRef}>
        {win.before > 0 && <div data-window-spacer="before" style={{ height: win.before }} />}
        {rows}
        {win.after > 0 && <div data-window-spacer="after" style={{ height: win.after }} />}
      </div>
    </div>
  )
}

function mount() {
  const view = render(<Harness />)
  Object.defineProperties(scroller!, {
    clientHeight: { configurable: true, get: () => VIEW },
    scrollTop: { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v } },
  })
  return view
}

/** Where row ``key`` is on screen, or null when it is out of the page. */
function screenTop(container: HTMLElement, key: string): number | null {
  const el = container.querySelector<HTMLElement>(`[data-window-row="${key}"]`)
  return el ? el.getBoundingClientRect().top : null
}

async function scrollToRow(index: number) {
  await act(async () => {
    scrollTop = index * (ROW + GAP)
    scroller!.dispatchEvent(new Event('scroll'))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
}

beforeEach(() => {
  scrollTop = 0
  following = false
  rowHeight = ROW
  holdPlace = undefined
  keepEnd = undefined
  fakeLayout()
})

afterEach(() => {
  cleanup()
  HTMLElement.prototype.getBoundingClientRect = realRect
  localStorage.removeItem(TRANSCRIPT_WINDOW_SWITCH)
  win = null
  scroller = null
})

describe('useTranscriptWindow', () => {
  // Shorter for a moment, the page had its scroll position cut to its end by
  // the browser, and the reader lost thousands of px.
  it('keeps the list as tall as it was until the place is held', async () => {
    const floors: string[] = []
    holdPlace = () => {
      floors.push((scroller!.firstElementChild as HTMLElement).style.minHeight)
      return true
    }
    mount()
    await scrollToRow(100)
    floors.length = 0
    await scrollToRow(60)
    expect(floors.length).toBeGreaterThan(0)
    for (const floor of floors) expect(parseFloat(floor)).toBeGreaterThan(keys.length * ROW)
    expect((scroller!.firstElementChild as HTMLElement).style.minHeight).toBe('')
  })

  it('drops rows far from the view, for a box as tall as they were', async () => {
    const { container } = mount()
    await scrollToRow(100)
    await waitFor(() => expect(win!.first).toBeGreaterThan(0))
    // 3 screens kept each way: rows 89 to 114 or so, not 0 or 199.
    expect(win!.first).toBeGreaterThan(80)
    expect(win!.last).toBeLessThan(120)
    expect(container.querySelector('[data-window-row="r0"]')).toBeNull()
    // The box stands for the rows before it: each 100 px and a 10 px gap, less one gap.
    expect(win!.before).toBe(win!.first * (ROW + GAP) - GAP)
    // Row 100 is still where the reader scrolled to: at the top of the view.
    expect(screenTop(container, 'r100')).toBe(0)
  })

  it('draws rows again as the reader scrolls back, where they were', async () => {
    const { container } = mount()
    await scrollToRow(100)
    await waitFor(() => expect(win!.first).toBeGreaterThan(80))
    await scrollToRow(40)
    await waitFor(() => expect(container.querySelector('[data-window-row="r40"]')).not.toBeNull())
    expect(screenTop(container, 'r40')).toBe(0)
  })

  it('draws a far row on asking, so a jump can scroll to it', async () => {
    const { container } = mount()
    await scrollToRow(150)
    await waitFor(() => expect(container.querySelector('[data-window-row="r10"]')).toBeNull())
    act(() => win!.drawAround(10))
    expect(container.querySelector('[data-window-row="r10"]')).not.toBeNull()
  })

  it('holds the place of a reader, and keeps the end for a view that follows it', async () => {
    let holds = 0
    let ends = 0
    holdPlace = () => { holds += 1; return true }
    keepEnd = () => { ends += 1 }
    mount()
    await scrollToRow(100)
    await waitFor(() => expect(win!.first).toBeGreaterThan(80))
    expect(holds).toBeGreaterThan(0)
    expect(ends).toBe(0)

    // At the end, following: the rows above are drawn and dropped, and the
    // height guessed for them is corrected. Held, that correction moved the
    // view up from the end, and a chat opened far above its last turn.
    // The end is put back in the same commit, before paint: left to the next
    // resize, a chat opened on a blank view and drew the rows it uncovered.
    holds = 0
    following = true
    await scrollToRow(110)
    await waitFor(() => expect(win!.last).toBe(keys.length))
    expect(holds).toBe(0)
    expect(ends).toBeGreaterThan(0)
  })

  it('draws every row with the switch off', async () => {
    localStorage.setItem(TRANSCRIPT_WINDOW_SWITCH, 'off')
    const { container } = mount()
    await scrollToRow(100)
    expect(container.querySelectorAll('[data-window-row]')).toHaveLength(keys.length)
    expect(win!.before).toBe(0)
  })

  it('renders once when a parent passes the same keys in a new array', () => {
    let renders = 0
    function Counted({ rowKeys }: { rowKeys: readonly string[] }) {
      renders += 1
      const scrollRef = useRef<HTMLDivElement>(null)
      const listRef = useRef<HTMLDivElement>(null)
      useTranscriptWindow({ scrollRef, containerRef: listRef, keys: rowKeys, layoutKey: 'detailed', isFollowing: () => true, isHeld: () => false })
      return <div ref={scrollRef}><div ref={listRef} /></div>
    }
    const view = render(<Counted rowKeys={keys.slice(0, 5)} />)
    const before = renders
    // A streamed delta: the parent maps its blocks to keys again, same keys.
    view.rerender(<Counted rowKeys={keys.slice(0, 5)} />)
    expect(renders - before).toBe(1)
  })
})

describe('useTranscriptWindow: opening a session', () => {
  /**
   * The chat view: the scroller has its height from the first commit, and
   * the view sits at the end (auto-follow) before the window looks.
   */
  function Chat({ rowKeys, near = null }: { rowKeys: readonly string[]; near?: number | null }) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const placedRef = useRef(false)
    useLayoutEffect(() => {
      const list = listRef.current
      if (!list || rowKeys.length === 0) return
      if (near === null) {
        scrollTop = Math.max(0, (layout(list).get(list)?.height ?? 0) - VIEW)
      } else if (!placedRef.current) {
        // Put back once, where it was left: that row at the top.
        placedRef.current = true
        scrollTop += list.querySelector<HTMLElement>(`[data-window-row="r${near}"]`)?.getBoundingClientRect().top ?? 0
      }
    })
    win = useTranscriptWindow({ scrollRef, containerRef: listRef, keys: rowKeys, layoutKey: 'detailed', isFollowing: () => near === null, isHeld: () => false, holdPlace, startNear: () => near })
    const rows = []
    for (let i = win.first; i < win.last; i++) rows.push(<div key={rowKeys[i]} data-window-row={rowKeys[i]}>{rowKeys[i]}</div>)
    return (
      <div ref={(el) => {
        scrollRef.current = el
        scroller = el
        if (el) Object.defineProperties(el, {
          clientHeight: { configurable: true, get: () => VIEW },
          scrollTop: { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v } },
        })
      }}>
        <div ref={listRef}>
          {win.before > 0 && <div data-window-spacer="before" style={{ height: win.before }} />}
          {rows}
          {win.after > 0 && <div data-window-spacer="after" style={{ height: win.after }} />}
        </div>
      </div>
    )
  }

  it('draws only the rows near the end, not every row', () => {
    const { container } = render(<Chat rowKeys={keys} />)
    const drawn = container.querySelectorAll('[data-window-row]').length
    // Four screens of 110 px rows (three kept above the view), not 200.
    expect(drawn).toBeLessThan(30)
    expect(container.querySelector('[data-window-row="r199"]')).not.toBeNull()
    expect(container.querySelector('[data-window-row="r0"]')).toBeNull()
    // The view is filled: the last screen of rows is drawn.
    expect(container.querySelector('[data-window-row="r196"]')).not.toBeNull()
  })

  it('draws only the rows near the end when the history arrives after the view', () => {
    let land: (next: readonly string[]) => void = () => {}
    function Loading() {
      const [rowKeys, setRowKeys] = useState<readonly string[]>([])
      land = setRowKeys
      return <Chat rowKeys={rowKeys} />
    }
    const { container } = render(<Loading />)
    act(() => land(keys))
    expect(container.querySelectorAll('[data-window-row]').length).toBeLessThan(30)
    expect(container.querySelector('[data-window-row="r199"]')).not.toBeNull()
  })

  it('draws the rows around the place the reader left off', () => {
    const { container } = render(<Chat rowKeys={keys} near={60} />)
    expect(container.querySelector('[data-window-row="r60"]')).not.toBeNull()
    expect(container.querySelectorAll('[data-window-row]').length).toBeLessThan(40)
    expect(container.querySelector('[data-window-row="r199"]')).toBeNull()
  })

  it('keeps the height guessed above the reader through a render that changes no rows', async () => {
    const { rerender } = render(<Chat rowKeys={keys} near={100} />)
    const { first, last, before } = win!
    // The drawn rows turn out taller: the rows above, never drawn, are
    // guessed taller too, but only once the drawn rows change.
    rowHeight = ROW + 1
    await act(async () => {
      scroller!.dispatchEvent(new Event('scroll'))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    rerender(<Chat rowKeys={keys} near={100} />)

    expect(win).toMatchObject({ first, last, before })
  })

  it('draws every row where the page has no layout', () => {
    function NoLayout() {
      const scrollRef = useRef<HTMLDivElement>(null)
      const listRef = useRef<HTMLDivElement>(null)
      win = useTranscriptWindow({ scrollRef, containerRef: listRef, keys, layoutKey: 'detailed', isFollowing: () => true, isHeld: () => false, startNear: () => null })
      return <div ref={scrollRef}><div ref={listRef} /></div>
    }
    render(<NoLayout />)
    expect(win).toMatchObject({ first: 0, last: keys.length })
  })
})
