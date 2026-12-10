import { describe, expect, it } from 'bun:test'

import { cellAt, cellPoint, extendRange, selectArgs, wordAt, type CellGrid, type TextLine } from '@/components/Terminal/terminal-touch-select'

const GRID: CellGrid = { left: 10, top: 20, cellWidth: 8, cellHeight: 16, cols: 40, rows: 10, viewportY: 100 }
const line = (text: string): TextLine => ({ translateToString: () => text })

describe('cellAt / cellPoint', () => {
  it('finds the cell under a point, counting buffer lines from the scrolled-to row', () => {
    expect(cellAt(GRID, 10 + 8 * 3 + 2, 20 + 16 * 2 + 5)).toEqual({ col: 3, row: 102 })
    expect(cellPoint(GRID, { col: 3, row: 102 })).toEqual({ x: 34, y: 52 })
  })

  it('holds a point outside the screen to its edge cells', () => {
    expect(cellAt(GRID, -50, -50)).toEqual({ col: 0, row: 100 })
    expect(cellAt(GRID, 9999, 9999)).toEqual({ col: 39, row: 109 })
  })
})

describe('wordAt', () => {
  it('is the run of cells around the column, stopping at separators', () => {
    expect(wordAt(line('  error: expect(received).toBe(x)'), 10, 40)).toEqual({ start: 9, end: 14 })
    expect(wordAt(line('at src/app.ts:42'), 6, 40)).toEqual({ start: 3, end: 15 })
  })

  it('is null on a blank cell or a separator', () => {
    expect(wordAt(line('a  b'), 1, 40)).toBeNull()
    expect(wordAt(line('f(x)'), 1, 40)).toBeNull()
    expect(wordAt(line('short'), 30, 40)).toBeNull()
  })

  it("counts a wide character's second cell as part of its word", () => {
    const cells = [['中', 2], ['', 0], ['文', 2], ['', 0], ['', 1]] as const
    const wide: TextLine = {
      translateToString: () => '中文',
      getCell: (x) => (cells[x] ? { getChars: () => cells[x]![0], getWidth: () => cells[x]![1] } : undefined),
    }
    expect(wordAt(wide, 1, 5)).toEqual({ start: 0, end: 3 })
  })
})

describe('extendRange / selectArgs', () => {
  const word = { start: { col: 4, row: 5 }, end: { col: 9, row: 5 } }

  it('keeps the held word selected whichever way the finger goes', () => {
    expect(extendRange(word, { col: 2, row: 7 })).toEqual({ start: word.start, end: { col: 2, row: 7 } })
    expect(extendRange(word, { col: 30, row: 3 })).toEqual({ start: { col: 30, row: 3 }, end: word.end })
    expect(extendRange(word, { col: 6, row: 5 })).toBe(word)
  })

  it('turns a range into term.select arguments, across rows (wrapped lines included)', () => {
    expect(selectArgs(word, 40)).toEqual([4, 5, 6])
    expect(selectArgs({ start: { col: 38, row: 5 }, end: { col: 1, row: 6 } }, 40)).toEqual([38, 5, 4])
  })
})
