/**
 * The transcript's draw window in a page: rows far from the view leave it
 * for a box of their measured height, come back where they were, and a
 * prompt jump draws a far row before it scrolls there. happy-dom has no
 * layout, so ``fakeLayout`` lays the list out: rows 100 px tall, 10 px
 * apart, a box as tall as its style says.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { TRANSCRIPT_WINDOW_SWITCH, useTranscriptWindow, type TranscriptWindow } from '@/components/AgentView/useTranscriptWindow'

const ROW = 100
const GAP = 10
const VIEW = 400
const keys = Array.from({ length: 200 }, (_, i) => `r${i}`)

let win: TranscriptWindow | null = null
let scroller: HTMLDivElement | null = null
let scrollTop = 0
const realRect = HTMLElement.prototype.getBoundingClientRect

/** Tops of the list's children, in content px. */
function layout(list: HTMLElement): Map<Element, { top: number; height: number }> {
  const boxes = new Map<Element, { top: number; height: number }>()
  let y = 0
  Array.from(list.children).forEach((child, i) => {
    const el = child as HTMLElement
    const height = el.dataset.windowSpacer ? parseFloat(el.style.height) : ROW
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
  win = useTranscriptWindow({ scrollRef, containerRef: listRef, keys, layoutKey: 'detailed', isFollowing: () => false, isHeld: () => false })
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
