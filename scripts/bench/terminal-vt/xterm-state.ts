/**
 * The client side of the benchmark: a headless xterm.js configured like the
 * app's (`web/src/components/Terminal/xterm-instance.ts`: 5000 lines of
 * scrollback, Unicode 11 widths), plus a capture of everything a user would
 * see or feel after reattaching, and a diff against the ground truth.
 */
import { Terminal, type IBuffer, type IBufferCell } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'

export const SCROLLBACK = 5000

export function newTerm(cols: number, rows: number): Terminal {
  const term = new Terminal({ cols, rows, scrollback: SCROLLBACK, allowProposedApi: true })
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  return term
}

export function write(term: Terminal, data: Uint8Array | string): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve))
}

export interface Captured {
  bufferType: 'normal' | 'alternate'
  cursor: [number, number]
  modes: Record<string, unknown>
  title: string
  cwd: string | null
  /** Visible rows: text and a per-cell attribute fingerprint. */
  screen: { text: string; attrs: string }[]
  /** Normal-buffer lines (scrollback + its screen), oldest first. */
  normal: string[]
}

const CM_P16 = 0x1000000
const CM_P256 = 0x2000000

/**
 * `ESC[32m` and `ESC[38;5;2m` draw the same color, except that xterm.js
 * brightens bold palette-16 text; count them as equal when not bold.
 */
function color(mode: number, value: number, bold: boolean): string {
  if (mode === CM_P256 && value < 16 && !bold) return `${CM_P16}:${value}`
  return `${mode}:${value}`
}

function cellAttr(c: IBufferCell): string {
  const bold = !!c.isBold()
  return [
    c.getWidth(), color(c.getFgColorMode(), c.getFgColor(), bold), color(c.getBgColorMode(), c.getBgColor(), false),
    c.isBold(), c.isItalic(), c.isDim(), c.isUnderline(), c.isInverse(), c.isInvisible(), c.isStrikethrough(),
  ].map(Number).join(',')
}

function rows(buf: IBuffer, from: number, to: number): string[] {
  const out: string[] = []
  for (let y = from; y < to; y++) out.push(buf.getLine(y)?.translateToString(true) ?? '')
  return out
}

/** Hook title/OSC 7 tracking before any write. */
export function track(term: Terminal): { title: () => string; cwd: () => string | null } {
  let title = ''
  let cwd: string | null = null
  term.onTitleChange((t) => { title = t })
  term.parser.registerOscHandler(7, (d) => { cwd = d; return true })
  return { title: () => title, cwd: () => cwd }
}

export function capture(term: Terminal, t: ReturnType<typeof track>): Captured {
  const buf = term.buffer.active
  const screen: Captured['screen'] = []
  const cell = buf.getNullCell()
  for (let y = 0; y < term.rows; y++) {
    const line = buf.getLine(buf.viewportY + y)
    const attrs: string[] = []
    for (let x = 0; x < term.cols; x++) attrs.push(line?.getCell(x, cell) ? cellAttr(cell) : '')
    screen.push({ text: line?.translateToString(true) ?? '', attrs: attrs.join(';') })
  }
  const normal = term.buffer.normal
  return {
    bufferType: buf.type,
    cursor: [buf.cursorX, buf.cursorY],
    modes: { ...term.modes },
    title: t.title(),
    cwd: t.cwd(),
    screen,
    normal: rows(normal, 0, normal.length),
  }
}

export interface Fidelity {
  /** Everything visible matches: buffer, every cell's text and style, cursor, modes. */
  exact: boolean
  bufferTypeOk: boolean
  rowsTextOk: number
  cellsAttrDiff: number
  cursorOk: boolean
  modesDiff: string[]
  titleOk: boolean
  cwdOk: boolean
  /** Normal-buffer lines matching the truth, counted up from the bottom until the first mismatch. */
  historyMatched: number
  historyTruth: number
}

export function compare(truth: Captured, got: Captured): Fidelity {
  let rowsTextOk = 0
  let cellsAttrDiff = 0
  for (let y = 0; y < truth.screen.length; y++) {
    const a = truth.screen[y]!
    const b = got.screen[y]
    if (b && a.text === b.text) rowsTextOk++
    const aa = a.attrs.split(';')
    const bb = b?.attrs.split(';') ?? []
    for (let x = 0; x < aa.length; x++) if (aa[x] !== bb[x]) cellsAttrDiff++
  }
  const modesDiff = Object.keys(truth.modes).filter((k) => truth.modes[k] !== got.modes[k])
  // Trailing blank lines differ by how far the screen was filled; compare content.
  const trimEnd = (xs: string[]) => { const ys = [...xs]; while (ys.length && ys.at(-1) === '') ys.pop(); return ys }
  const tn = trimEnd(truth.normal)
  const gn = trimEnd(got.normal)
  let historyMatched = 0
  while (historyMatched < tn.length && historyMatched < gn.length && tn[tn.length - 1 - historyMatched] === gn[gn.length - 1 - historyMatched]) historyMatched++
  const bufferTypeOk = truth.bufferType === got.bufferType
  const cursorOk = truth.cursor[0] === got.cursor[0] && truth.cursor[1] === got.cursor[1]
  return {
    exact: bufferTypeOk && rowsTextOk === truth.screen.length && cellsAttrDiff === 0 && cursorOk && modesDiff.length === 0,
    bufferTypeOk,
    rowsTextOk,
    cellsAttrDiff,
    cursorOk,
    modesDiff,
    titleOk: truth.title === got.title,
    cwdOk: truth.cwd === got.cwd,
    historyMatched,
    historyTruth: tn.length,
  }
}
