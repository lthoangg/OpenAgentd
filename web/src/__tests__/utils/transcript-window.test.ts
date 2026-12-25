import { describe, expect, it } from 'bun:test'
import { measureStrides, nextRange, reconcileRange, spacerHeight, startRange, type WindowMeasures, type WindowRange, type WindowView } from '@/utils/transcript-window'

const keys = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`)
const margins = { keep: 300, drop: 600 }

/**
 * A list of rows ``height`` px tall with ``gap`` px between them, scrolled so
 * row 0's top is at ``offset`` px from the view's top, drawing ``range``.
 */
function layout(range: WindowRange, { height = 100, gap = 10, offset = 0, viewHeight = 400 } = {}): { view: WindowView; heights: number[] } {
  const tops: number[] = []
  for (let i = range.first; i < range.last; i++) tops.push(offset + i * (height + gap))
  const bottom = tops.length ? tops[tops.length - 1] + height : offset
  return { view: { tops, bottom, height: viewHeight }, heights: tops.map(() => height) }
}

function measured(list: string[], gap = 10, stride = 110): WindowMeasures {
  return { strides: new Map(list.map((key) => [key, stride])), gap }
}

describe('measureStrides', () => {
  it('takes each stride from one top to the next, and the gap from a row and the next', () => {
    const list = keys(5)
    const measures: WindowMeasures = { strides: new Map(), gap: 0 }
    const { view, heights } = layout({ first: 1, last: 4 })
    measureStrides(list, { first: 1, last: 4 }, view, heights, measures)
    expect(measures.gap).toBe(10)
    expect([...measures.strides]).toEqual([['r1', 110], ['r2', 110], ['r3', 110]])
  })
})

describe('spacerHeight', () => {
  it('is the strides it stands for less the gap the list puts before it', () => {
    const list = keys(10)
    expect(spacerHeight(list, 0, 4, measured(list))).toBe(4 * 110 - 10)
    expect(spacerHeight(list, 4, 4, measured(list))).toBe(0)
  })

  it('counts a row never drawn at the measured average', () => {
    const list = keys(4)
    const measures = measured(list.slice(0, 2), 10, 200)
    measures.strides.set('r1', 100)
    expect(spacerHeight(list, 0, 4, measures)).toBe(200 + 100 + 150 + 150 - 10)
  })
})

describe('nextRange', () => {
  it('keeps a window that covers the margins and is inside the drop line', () => {
    const list = keys(100)
    // Rows 45..58 drawn, the view on row 50: 550 px above it, 870 px below.
    const range = { first: 45, last: 58 }
    const { view } = layout(range, { offset: -50 * 110 })
    expect(nextRange(list, range, view, margins, measured(list))).toEqual(range)
  })

  it('draws rows coming within keep of the view as the reader scrolls up', () => {
    const list = keys(100)
    const range = { first: 48, last: 57 }
    const { view } = layout(range, { offset: -50 * 110 })
    const next = nextRange(list, range, view, margins, measured(list))
    // 300 px above the view is rows 47.3 and up: row 47 is drawn.
    expect(next.first).toBe(47)
    expect(next.last).toBe(57)
  })

  it('drops rows only once the drawn ones reach past the drop line', () => {
    const list = keys(100)
    const near = { first: 45, last: 58 }
    expect(nextRange(list, near, layout(near, { offset: -50 * 110 }).view, margins, measured(list))).toEqual(near)
    const far = { first: 30, last: 70 }
    const next = nextRange(list, far, layout(far, { offset: -50 * 110 }).view, margins, measured(list))
    expect(next).toEqual({ first: 47, last: 57 })
  })

  it('finds the rows of a view that moved into an empty box, by measured strides', () => {
    const list = keys(100)
    // Rows 90..100 drawn; the view was dragged to row 10.
    const range = { first: 90, last: 100 }
    const { view } = layout(range, { offset: -10 * 110 })
    expect(nextRange(list, range, view, margins, measured(list))).toEqual({ first: 7, last: 17 })
  })

  it('keeps every row through the end while following it', () => {
    const list = keys(100)
    const range = { first: 90, last: 99 }
    const { view } = layout(range, { offset: -95 * 110 })
    expect(nextRange(list, range, view, margins, measured(list), true).last).toBe(100)
  })
})

describe('reconcileRange', () => {
  it('draws rows added at a drawn end, and keeps a dropped end dropped', () => {
    const prev = keys(10)
    const next = keys(12)
    expect(reconcileRange(prev, next, { first: 4, last: 10 })).toEqual({ first: 4, last: 12 })
    expect(reconcileRange(prev, next, { first: 2, last: 6 })).toEqual({ first: 2, last: 6 })
  })

  it('follows the drawn rows by key when a page lands above them', () => {
    const prev = keys(10)
    const next = [...['p0', 'p1', 'p2'], ...prev]
    expect(reconcileRange(prev, next, { first: 4, last: 10 })).toEqual({ first: 7, last: 13 })
    // Drawn from the top: the rows that landed are drawn too.
    expect(reconcileRange(prev, next, { first: 0, last: 6 })).toEqual({ first: 0, last: 9 })
  })

  it('draws only the nearest of many rows that land above', () => {
    const page = Array.from({ length: 80 }, (_, i) => `p${i}`)
    expect(reconcileRange(keys(10), [...page, ...keys(10)], { first: 0, last: 6 })).toEqual({ first: 64, last: 86 })
  })

  it('draws everything when the drawn rows are gone', () => {
    expect(reconcileRange(keys(10), ['x', 'y'], { first: 4, last: 6 })).toEqual({ first: 0, last: 2 })
  })

  it('starts a fresh list where it is asked to', () => {
    const tail = (n: number) => ({ first: n - 3, last: n })
    // The first rows arriving, and another chat's rows replacing these.
    expect(reconcileRange([], keys(20), { first: 0, last: 0 }, tail)).toEqual({ first: 17, last: 20 })
    expect(reconcileRange(keys(10), ['x', 'y', 'z', 'w'], { first: 4, last: 6 }, tail)).toEqual({ first: 1, last: 4 })
    // Rows kept by key are not a fresh list.
    expect(reconcileRange(keys(10), keys(12), { first: 4, last: 10 }, tail)).toEqual({ first: 4, last: 12 })
  })
})

describe('startRange', () => {
  it('draws rows from the end until the height is filled', () => {
    // Never drawn: 200 px a row by estimate, so 1000 px is five rows.
    expect(startRange(keys(100), { strides: new Map(), gap: 10 }, null, 1000)).toEqual({ first: 95, last: 100 })
  })

  it('draws rows around a row the reader left off at', () => {
    expect(startRange(keys(100), measured(keys(100)), 50, 330)).toEqual({ first: 47, last: 54 })
  })

  it('draws a short list whole', () => {
    expect(startRange(keys(3), { strides: new Map(), gap: 10 }, null, 5000)).toEqual({ first: 0, last: 3 })
    expect(startRange([], { strides: new Map(), gap: 10 }, null, 5000)).toEqual({ first: 0, last: 0 })
  })
})
