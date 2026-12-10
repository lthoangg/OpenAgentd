/**
 * The Changes view's diff, in blocks a reviewer can scan: each run of
 * changed lines names the plan section it is in, and long unchanged runs
 * fold away.
 *
 * A section is the nearest Markdown heading above a line; a paragraph that
 * opens with a bold label (``**Constraints.**``) is its own section until the
 * next blank line, and a table row adds its first cell (``Steps · row 2``).
 * A removed line is named from the old text, any other from the new.
 */
import { diffLines, type DiffLine } from '@/components/ToolCall/diffUtils'

/** Lines of an unchanged run kept beside a change. */
const CONTEXT = 2
/** An unchanged run between two changes folds only when longer than this. */
const FOLD_OVER = 6

interface Span {
  lines: DiffLine[]
  /** 1-based line numbers of the first line in the old and the new text. */
  oldStart: number
  newStart: number
}

export type PlanDiffBlock =
  | (Span & { kind: 'context' })
  | (Span & { kind: 'fold' })
  | (Span & { kind: 'change'; id: string; sections: string[] })

const FENCE = /^\s*(```|~~~)/
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/
const BOLD_LEAD = /^\s*\*\*(.+?)\*\*/
const TABLE_ROW = /^\s*\|/
const TABLE_RULE = /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-*:?\s*\|?\s*$/

/** A heading or label as a reader sees it: no code ticks, emphasis or trailing "." / ":". */
function plain(text: string): string {
  return text.replace(/[`*_]/g, '').replace(/[.:]\s*$/, '').trim()
}

/** The section of every line of `text`. */
export function sectionOfLines(text: string): string[] {
  let heading = 'Plan'
  let paragraph: string | null = null
  let inFence = false
  let tableHeader = false
  let previousBlank = true
  return text.replace(/\r\n/g, '\n').split('\n').map((line) => {
    const blank = line.trim() === ''
    const startsParagraph = previousBlank
    previousBlank = blank
    if (FENCE.test(line)) {
      inFence = !inFence
      return paragraph ?? heading
    }
    if (inFence) return paragraph ?? heading
    if (blank) {
      paragraph = null
      tableHeader = false
      return heading
    }
    const h = HEADING.exec(line)
    if (h) {
      heading = plain(h[1]) || heading
      paragraph = null
      return heading
    }
    if (startsParagraph) {
      const lead = BOLD_LEAD.exec(line)
      paragraph = lead ? plain(lead[1]) || null : null
    }
    const base = paragraph ?? heading
    if (!TABLE_ROW.test(line)) return base
    if (startsParagraph) {
      tableHeader = true
      return base
    }
    if (TABLE_RULE.test(line)) {
      tableHeader = false
      return base
    }
    if (tableHeader) return base
    const cell = plain(line.replace(/^\s*\|/, '').split('|')[0] ?? '')
    return cell ? `${base} · row ${cell}` : base
  })
}

/** The diff from `oldText` to `newText` as context, fold and change blocks; none when they match. */
export function planDiffBlocks(oldText: string, newText: string, lines: readonly DiffLine[] = diffLines(oldText, newText)): PlanDiffBlock[] {
  if (!lines.some((l) => l.type !== 'equal')) return []
  const oldSections = sectionOfLines(oldText)
  const newSections = sectionOfLines(newText)

  // Runs of equal and of changed lines, numbered as they start.
  const runs: (Span & { changed: boolean; sections: string[] })[] = []
  let oldLine = 1
  let newLine = 1
  for (const line of lines) {
    const changed = line.type !== 'equal'
    let run = runs.at(-1)
    if (!run || run.changed !== changed) {
      run = { lines: [], oldStart: oldLine, newStart: newLine, changed, sections: [] }
      runs.push(run)
    }
    run.lines.push(line)
    if (changed) {
      const section = line.type === 'removed' ? oldSections[oldLine - 1] : newSections[newLine - 1]
      if (section && !run.sections.includes(section)) run.sections.push(section)
    }
    if (line.type !== 'added') oldLine++
    if (line.type !== 'removed') newLine++
  }

  const blocks: PlanDiffBlock[] = []
  const slice = (run: Span, from: number, to: number): Span => ({
    lines: run.lines.slice(from, to),
    oldStart: run.oldStart + from,
    newStart: run.newStart + from,
  })
  runs.forEach((run, index) => {
    if (run.changed) {
      blocks.push({ kind: 'change', id: `plan-change-${index}`, sections: run.sections, lines: run.lines, oldStart: run.oldStart, newStart: run.newStart })
      return
    }
    const n = run.lines.length
    const first = index === 0
    const last = index === runs.length - 1
    // An edge run keeps only the lines next to its change; a middle run keeps both ends.
    const keepHead = first ? 0 : CONTEXT
    const keepTail = last ? 0 : CONTEXT
    const folds = first || last ? n > CONTEXT + 1 : n > FOLD_OVER
    if (!folds) {
      blocks.push({ kind: 'context', ...slice(run, 0, n) })
      return
    }
    if (keepHead) blocks.push({ kind: 'context', ...slice(run, 0, keepHead) })
    blocks.push({ kind: 'fold', ...slice(run, keepHead, n - keepTail) })
    if (keepTail) blocks.push({ kind: 'context', ...slice(run, n - keepTail, n) })
  })
  return blocks
}

/** Each changed section once, in order, with the first change block it is in. */
export function planDiffSections(blocks: readonly PlanDiffBlock[]): { section: string; id: string }[] {
  const seen = new Map<string, string>()
  for (const block of blocks) {
    if (block.kind !== 'change') continue
    for (const section of block.sections) if (!seen.has(section)) seen.set(section, block.id)
  }
  return [...seen].map(([section, id]) => ({ section, id }))
}
