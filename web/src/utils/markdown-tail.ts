/**
 * The end of a reply while it is being written, as it will look once the line
 * is done: bold and code are drawn from their first letter instead of showing
 * `**` until they close, and a table grows by whole rows, so its columns do
 * not shift with every word. Only the unfinished end changes; the finished
 * reply is shown as it came.
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/gm
/** A table's second row: `|---|:--:|`. */
const TABLE_RULE = /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?\s*)?$/

/** Whether `text` ends inside a code fence. */
function endsInFence(text: string): boolean {
  let open: string | null = null
  for (const [, marks] of text.matchAll(FENCE)) {
    if (open === null) open = marks
    else if (marks[0] === open[0] && marks.length >= open.length) open = null
  }
  return open !== null
}

/** The offset where the table row being written starts, or a table with no second row yet; -1 when neither. */
function unfinishedTable(text: string, lineAt: number): number {
  let firstAt = lineAt
  const rows: string[] = []
  // Up through the rows above the last line, newest first.
  for (let end = lineAt - 1; end > 0; ) {
    const at = text.lastIndexOf('\n', end - 1) + 1
    const line = text.slice(at, end)
    if (!line.trimStart().startsWith('|')) break
    rows.push(line)
    firstAt = at
    if (rows.length === 2) break
    end = at - 1
  }
  const writing = text.slice(lineAt).trimStart().startsWith('|')
  if (rows.length === 0) return writing ? lineAt : -1
  if (rows.length === 1 && !TABLE_RULE.test(rows[0])) return firstAt
  return writing ? lineAt : -1
}

/** Closes the bold or code span a line leaves open, and hides a marker with nothing after it yet. */
function closeSpans(line: string): string {
  let boldAt = -1
  let code: { at: number; marks: string } | null = null
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '\\' && !code) { i += 1; continue }
    if (line[i] === '`') {
      const marks = /^`+/.exec(line.slice(i))![0]
      if (!code) code = { at: i, marks }
      else if (code.marks === marks) code = null
      i += marks.length - 1
    } else if (!code && line.startsWith('**', i)) {
      // Before a space it opens nothing (`2 ** 3`).
      if (boldAt >= 0) boldAt = -1
      else if (!/\s/.test(line[i + 2] ?? '')) boldAt = i
      i += 1
    }
  }
  let text = line
  if (code) {
    const from = code.at + code.marks.length
    text = text.slice(from).trim() === '' ? text.slice(0, code.at) : text + code.marks
  } else if (text.endsWith('*') && !text.endsWith('**') && !/^\s*\*$/.test(text)) {
    // The first half of a marker.
    text = text.slice(0, -1)
  }
  if (boldAt >= 0) {
    text = text.slice(boldAt + 2).trim() === '' ? text.slice(0, boldAt) : `${text.trimEnd()}**`
  }
  return text
}

export function settleTail(text: string): string {
  const lineAt = text.lastIndexOf('\n') + 1
  const line = text.slice(lineAt)
  const mayBeTable = line.trimStart().startsWith('|') || /\n\s*\|[^\n]*\n$/.test(text.slice(-2000))
  if (!mayBeTable && !/[`*]/.test(line)) return text
  if (/^ {0,3}(?:`{3}|~{3})/.test(line) || endsInFence(text.slice(0, lineAt))) return text
  if (mayBeTable) {
    const at = unfinishedTable(text, lineAt)
    return at < 0 ? text : text.slice(0, at)
  }
  return text.slice(0, lineAt) + closeSpans(line)
}
