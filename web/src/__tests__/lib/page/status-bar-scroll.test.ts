/**
 * The status bar tap: which scroller it takes to the start. A sheet or an
 * overlay on top wins over the page behind it, a hidden scroller does not
 * count, and a surface with a registered handler (the transcript) scrolls
 * itself through it.
 */
import { afterEach, describe, expect, it } from 'bun:test'

import { findTopScroller, registerScrollTopHandler, scrollTopMostToStart } from '@/lib/page/status-bar-scroll'

/** A scroller with the given metrics; Happy DOM has no layout. */
function makeScroller(options: { overflowY?: string; scrollHeight?: number; clientHeight?: number } = {}): HTMLElement {
  const el = document.createElement('div')
  el.style.overflowY = options.overflowY ?? 'auto'
  const scrollHeight = options.scrollHeight ?? 0
  const clientHeight = options.clientHeight ?? 0
  Object.defineProperties(el, {
    scrollHeight: { configurable: true, get: () => scrollHeight },
    clientHeight: { configurable: true, get: () => clientHeight },
  })
  document.body.appendChild(el)
  return el
}

/** An overlay on the top layer (a sheet's panel, a modal), holding ``child``. */
function overlay(zIndex: number, child: HTMLElement): HTMLElement {
  const wrap = document.createElement('div')
  wrap.style.position = 'fixed'
  wrap.style.zIndex = String(zIndex)
  wrap.appendChild(child)
  document.body.appendChild(wrap)
  return wrap
}

function spyScrollTo(el: HTMLElement): { calls: ScrollToOptions[] } {
  const calls: ScrollToOptions[] = []
  el.scrollTo = ((options?: ScrollToOptions | number) => {
    if (typeof options !== 'number') calls.push(options ?? {})
  }) as typeof el.scrollTo
  return { calls }
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('findTopScroller', () => {
  it('finds the page’s only scroller', () => {
    const list = makeScroller({ scrollHeight: 2000, clientHeight: 600 })
    expect(findTopScroller()).toBe(list)
  })

  it('finds nothing when nothing scrolls', () => {
    makeScroller({ scrollHeight: 600, clientHeight: 600 })
    const plain = document.createElement('div')
    plain.style.overflowY = 'visible'
    document.body.appendChild(plain)
    expect(findTopScroller()).toBeNull()
    expect(scrollTopMostToStart()).toBe(false)
  })

  it('takes the open sheet’s scroller, not the page behind it', () => {
    makeScroller({ scrollHeight: 2000, clientHeight: 600 })
    const sheetBody = makeScroller({ scrollHeight: 900, clientHeight: 400 })
    overlay(50, sheetBody)
    expect(findTopScroller()).toBe(sheetBody)
  })

  it('takes the settings page over the session list behind it', () => {
    makeScroller({ scrollHeight: 3000, clientHeight: 700 })
    const settings = makeScroller({ scrollHeight: 1200, clientHeight: 500 })
    settings.dataset.settingsPage = ''
    overlay(50, settings)
    expect(findTopScroller()).toBe(settings)
  })

  it('takes the sheet opened last when two share the top layer', () => {
    const first = makeScroller({ scrollHeight: 900, clientHeight: 400 })
    const second = makeScroller({ scrollHeight: 900, clientHeight: 400 })
    overlay(50, first)
    overlay(50, second)
    expect(findTopScroller()).toBe(second)
  })

  it('ignores a scroller inside a hidden subtree', () => {
    const hidden = document.createElement('div')
    hidden.style.display = 'none'
    const scroller = makeScroller({ scrollHeight: 2000, clientHeight: 600 })
    hidden.appendChild(scroller)
    document.body.appendChild(hidden)
    expect(findTopScroller()).toBeNull()
  })
})

describe('scrollTopMostToStart', () => {
  it('glides the scroller to its start', () => {
    const list = makeScroller({ scrollHeight: 2000, clientHeight: 600 })
    const { calls } = spyScrollTo(list)
    expect(scrollTopMostToStart()).toBe(true)
    expect(calls).toEqual([{ top: 0, behavior: 'smooth' }])
  })

  it('jumps instead of gliding under reduced motion', () => {
    const list = makeScroller({ scrollHeight: 2000, clientHeight: 600 })
    const { calls } = spyScrollTo(list)
    const matchMedia = window.matchMedia
    window.matchMedia = ((query: string) => {
      const media = matchMedia.call(window, query)
      if (query === '(prefers-reduced-motion: reduce)') Object.defineProperty(media, 'matches', { value: true })
      return media
    }) as typeof window.matchMedia
    try {
      scrollTopMostToStart()
    } finally {
      window.matchMedia = matchMedia
    }
    expect(calls).toEqual([{ top: 0, behavior: 'auto' }])
  })

  it('lets a surface’s registered handler scroll it instead', () => {
    const transcript = makeScroller({ scrollHeight: 2000, clientHeight: 600 })
    const { calls } = spyScrollTo(transcript)
    let handled = 0
    const stop = registerScrollTopHandler(transcript, () => { handled += 1 })
    expect(scrollTopMostToStart()).toBe(true)
    expect(handled).toBe(1)
    expect(calls).toEqual([])
    stop()
    scrollTopMostToStart()
    expect(handled).toBe(1)
    expect(calls).toEqual([{ top: 0, behavior: 'smooth' }])
  })
})
