/**
 * A unified diff's text turned into the rows ``DiffPreview`` draws, one
 * object per row, so the view can draw any slice of them.
 */

type ParsedLine =
  | { kind: 'meta' }
  | { kind: 'note'; text: string }
  | { kind: 'hunk'; skipped: number }
  | ChangeLine

export interface ChangeLine {
  kind: 'add' | 'del' | 'ctx'
  /** The number shown in a unified gutter: old for a removal, new otherwise. */
  lineNo: number
  oldNo: number
  newNo: number
  text: string
}

export type DiffRow =
  /** A header notice ("Binary files … differ"). */
  | { type: 'note'; text: string }
  /** "N lines unchanged" between hunks. */
  | { type: 'hunk'; skipped: number }
  /** Unified: one line. */
  | { type: 'line'; line: ChangeLine }
  /** Split: a removed line beside the added line that took its place (either may be missing). */
  | { type: 'pair'; left?: ChangeLine; right?: ChangeLine }
  /** Split: a context line, shown on both sides. */
  | { type: 'context'; line: ChangeLine }

export interface DiffRows {
  rows: DiffRow[]
  /** Index of the first row holding a change, or -1. */
  firstChange: number
  /** Characters in the longest line, for the width of an unwrapped diff. */
  widest: number
  /** Digits in the largest line number, for the gutter's width. */
  numberDigits: number
}

/**
 * Each line of the diff, numbered. Hunk headers know how many old-file
 * lines were skipped since the previous hunk ended.
 */
function parse(diff: string): ParsedLine[] {
  const result: ParsedLine[] = []
  let oldLine = 0
  let newLine = 0
  let prevHunkOldEnd = 0
  // Inside a per-file header (from `diff --git` until the first `@@`).
  // Header-only lines (`index`, `---`/`+++` file names, `rename from/to`,
  // mode changes, …) must never be treated as metadata once hunk content
  // starts: a removed `---` frontmatter delimiter renders as `----` and an
  // added `++i;` as `+++i;`, and prefix checks would drop those content
  // lines and desync every following line number.
  let inFileHeader = true

  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      inFileHeader = true
      result.push({ kind: 'meta' })
      continue
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      inFileHeader = false
      const nextOldStart = Number(hunk[1])
      const hunkOldCount = hunk[2] !== undefined ? Number(hunk[2]) : 1
      const skipped = prevHunkOldEnd > 0 ? nextOldStart - prevHunkOldEnd : nextOldStart - 1
      oldLine = nextOldStart
      newLine = Number(hunk[3])
      prevHunkOldEnd = oldLine + hunkOldCount
      result.push({ kind: 'hunk', skipped: Math.max(0, skipped) })
      continue
    }
    if (inFileHeader) {
      // Header lines carry no file content. Keep human-readable notices
      // ("Binary files … differ", the backend's synthetic "Binary or large
      // file not shown: …") visible; hide the rest.
      result.push(line.startsWith('Binary') ? { kind: 'note', text: line } : { kind: 'meta' })
      continue
    }
    // "\ No newline at end of file"
    if (line.startsWith('\\')) {
      result.push({ kind: 'meta' })
      continue
    }
    const isAdded = line.startsWith('+')
    const isRemoved = line.startsWith('-')
    const lineNo = isRemoved ? oldLine : newLine
    const oldNo = oldLine
    const newNo = newLine
    if (!isAdded) oldLine += 1
    if (!isRemoved) newLine += 1
    // Strip exactly the one-column diff marker ('+', '-', or the context
    // space) so context lines align with add/del lines.
    result.push({ kind: isAdded ? 'add' : isRemoved ? 'del' : 'ctx', lineNo, oldNo, newNo, text: line.slice(1) || ' ' })
  }
  return result
}

export function diffRows(diff: string, split: boolean): DiffRows {
  const rows: DiffRow[] = []
  let firstChange = -1
  let widest = 0
  let largest = 0
  let dels: ChangeLine[] = []
  let adds: ChangeLine[] = []
  const flushPairs = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i += 1) {
      if (firstChange < 0) firstChange = rows.length
      rows.push({ type: 'pair', left: dels[i], right: adds[i] })
    }
    dels = []
    adds = []
  }
  for (const p of parse(diff)) {
    if (p.kind === 'add' || p.kind === 'del' || p.kind === 'ctx') {
      widest = Math.max(widest, p.text.length)
      largest = Math.max(largest, p.oldNo, p.newNo)
    }
    if (split) {
      if (p.kind === 'del') {
        // A removal after additions starts a new run.
        if (adds.length > 0) flushPairs()
        dels.push(p)
        continue
      }
      if (p.kind === 'add') {
        adds.push(p)
        continue
      }
      // "\ No newline at end of file" sits between a removal and its
      // replacement: it must not split the pair.
      if (p.kind === 'meta') continue
      flushPairs()
    }
    if (p.kind === 'meta') continue
    if (p.kind === 'note') rows.push({ type: 'note', text: p.text })
    // No skipped lines to report (the first hunk starts at the top of the
    // file): an empty separator would read as a stray gap.
    else if (p.kind === 'hunk') {
      if (p.skipped > 0) rows.push({ type: 'hunk', skipped: p.skipped })
    } else if (split) rows.push({ type: 'context', line: p })
    else {
      if (firstChange < 0 && p.kind !== 'ctx') firstChange = rows.length
      rows.push({ type: 'line', line: p })
    }
  }
  if (split) flushPairs()
  return { rows, firstChange, widest, numberDigits: String(largest).length }
}
