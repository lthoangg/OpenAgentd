/**
 * The geometry of selecting terminal output with a finger: which cell a
 * point is over, the word around a cell, and a range of cells as the
 * ``term.select(column, row, length)`` call that draws it.
 *
 * xterm.js selects only with a mouse (a touch drag scrolls), so on touch a
 * hold selects the word under the finger and handles widen it
 * (``terminal-selection-state.ts``, ``TerminalTouchSelection.tsx``). The
 * selection is xterm's own, so Copy runs the same code as on desktop and a
 * wrapped line copies as one line. Pure: it reads structural slices of the
 * buffer, so it is testable without the renderer.
 */

/** A cell: ``row`` is a buffer line (scrollback included), not a screen row. */
export interface Cell {
  col: number
  row: number
}

/** From ``start`` to ``end``, both cells included, ``start`` first. */
export interface CellRange {
  start: Cell
  end: Cell
}

/** Where the screen's cells are, in client px. */
export interface CellGrid {
  left: number
  top: number
  cellWidth: number
  cellHeight: number
  cols: number
  rows: number
  /** The buffer line on the first screen row. */
  viewportY: number
}

/** The parts of an xterm ``Terminal`` the grid reads (a fake in tests). */
export interface GridTerminal {
  element?: HTMLElement
  cols: number
  rows: number
  options: { fontSize?: number }
  buffer: { active: { viewportY: number } }
}

/** The screen's cell grid, measured from xterm's screen element. */
export function cellGrid(term: GridTerminal): CellGrid {
  const screen = term.element?.querySelector<HTMLElement>('.xterm-screen') ?? term.element
  const rect = screen?.getBoundingClientRect()
  const font = term.options.fontSize ?? 13
  const cols = Math.max(1, term.cols)
  const rows = Math.max(1, term.rows)
  // jsdom and a screen not laid out yet measure 0: the font's usual cell.
  const cellWidth = rect && rect.width > 0 ? rect.width / cols : font * 0.6
  const cellHeight = rect && rect.height > 0 ? rect.height / rows : font * 1.2
  return { left: rect?.left ?? 0, top: rect?.top ?? 0, cellWidth, cellHeight, cols, rows, viewportY: term.buffer.active.viewportY }
}

/** The cell under a client point, held inside the screen. */
export function cellAt(grid: CellGrid, x: number, y: number): Cell {
  const col = Math.min(grid.cols - 1, Math.max(0, Math.floor((x - grid.left) / grid.cellWidth)))
  const screenRow = Math.min(grid.rows - 1, Math.max(0, Math.floor((y - grid.top) / grid.cellHeight)))
  return { col, row: grid.viewportY + screenRow }
}

/** A cell's top-left corner in client px; its row may be off screen. */
export function cellPoint(grid: CellGrid, cell: Cell): { x: number; y: number } {
  return { x: grid.left + cell.col * grid.cellWidth, y: grid.top + (cell.row - grid.viewportY) * grid.cellHeight }
}

/** Whether ``row`` is on screen. */
export function rowOnScreen(grid: CellGrid, row: number): boolean {
  return row >= grid.viewportY && row < grid.viewportY + grid.rows
}

/** xterm's default ``wordSeparator``: what a double click stops at. */
export const WORD_SEPARATORS = ' ()[]{}\',"`'

/** One buffer line, as xterm's ``IBufferLine`` gives it. */
export interface TextLine {
  translateToString: (trimRight?: boolean) => string
  /** Per cell: a wide character's second cell has width 0. */
  getCell?: (x: number) => { getChars: () => string; getWidth: () => number } | undefined
}

/** The line's characters by column: ``''`` for a blank cell, a wide character's second cell repeats it. */
function columns(line: TextLine, cols: number): string[] {
  // No cells (a test's fake line): one character per column.
  if (!line.getCell) return line.translateToString(false).padEnd(cols).slice(0, cols).split('').map((ch) => (ch === ' ' ? '' : ch))
  const chars: string[] = []
  for (let x = 0; x < cols; x++) {
    const cell = line.getCell(x)
    if (cell && cell.getWidth() === 0 && x > 0) chars.push(chars[x - 1]!)
    else chars.push(cell?.getChars() ?? '')
  }
  return chars
}

/**
 * The word around ``col`` (the run of cells with no separator), or ``null``
 * when the cell is blank or a separator: a hold there selects nothing.
 */
export function wordAt(line: TextLine, col: number, cols: number, separators = WORD_SEPARATORS): { start: number; end: number } | null {
  const chars = columns(line, cols)
  const inWord = (x: number) => {
    const ch = chars[x]
    return ch !== undefined && ch !== '' && !separators.includes(ch)
  }
  if (!inWord(col)) return null
  let start = col
  while (start > 0 && inWord(start - 1)) start--
  let end = col
  while (end < cols - 1 && inWord(end + 1)) end++
  return { start, end }
}

/** ``a`` comes before ``b`` in reading order. */
export function cellBefore(a: Cell, b: Cell): boolean {
  return a.row < b.row || (a.row === b.row && a.col < b.col)
}

/**
 * The selection from a fixed ``anchor`` (the held word, or the handle that
 * is not moving) to the cell under the finger: the anchor stays selected
 * whichever side the finger goes.
 */
export function extendRange(anchor: CellRange, to: Cell): CellRange {
  if (cellBefore(to, anchor.start)) return { start: to, end: anchor.end }
  if (cellBefore(anchor.end, to)) return { start: anchor.start, end: to }
  return anchor
}

/** The range as ``term.select(column, row, length)`` arguments. */
export function selectArgs(range: CellRange, cols: number): [number, number, number] {
  const length = (range.end.row - range.start.row) * cols + range.end.col - range.start.col + 1
  return [range.start.col, range.start.row, Math.max(1, length)]
}
