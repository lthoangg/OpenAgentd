/**
 * Reads delimited text (.csv, .tsv, .psv) into rows of cells: RFC 4180
 * quoting, any line ending, blank lines left out. It never refuses a file: a
 * quote that is never closed is an ordinary character, and text after a
 * closing quote joins its cell, as spreadsheets do.
 */

/** What a .csv may be separated by: Excel writes ``;`` where the comma is the decimal mark. */
const CSV_DELIMITERS = [',', ';', '\t', '|'] as const

/** The delimiter of a file by its extension; a .csv's is the one its first row uses most. */
export function delimiterFor(ext: string, text: string): string {
  if (ext === 'tsv') return '\t'
  if (ext === 'psv') return '|'
  const counts = new Map<string, number>(CSV_DELIMITERS.map((delimiter) => [delimiter, 0]))
  let quoted = false
  let seen = false
  for (const char of text) {
    if (char === '"') quoted = !quoted
    else if (!quoted && (char === '\n' || char === '\r')) {
      if (seen) break
      continue
    } else if (!quoted && counts.has(char)) counts.set(char, counts.get(char)! + 1)
    seen = true
  }
  return CSV_DELIMITERS.reduce<string>((best, delimiter) => (counts.get(delimiter)! > counts.get(best)! ? delimiter : best), ',')
}

/** Index of the quote that closes the one at ``open``, or -1. ``""`` inside is an escaped quote. */
function closingQuote(text: string, open: number): number {
  let at = text.indexOf('"', open + 1)
  while (at >= 0 && text[at + 1] === '"') at = text.indexOf('"', at + 2)
  return at
}

export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let at = text.startsWith('\uFEFF') ? 1 : 0
  while (at < text.length) {
    let cell = ''
    const close = text[at] === '"' ? closingQuote(text, at) : -1
    if (close >= 0) {
      cell = text.slice(at + 1, close).replaceAll('""', '"')
      at = close + 1
    }
    let end = at
    while (end < text.length && text[end] !== delimiter && text[end] !== '\n' && text[end] !== '\r') end++
    row.push(cell + text.slice(at, end))
    at = end + 1
    if (text[end] === delimiter) {
      // A delimiter at the very end still opens one last, empty cell.
      if (at < text.length) continue
      row.push('')
    }
    if (text[end] === '\r' && text[at] === '\n') at++
    if (row.length > 1 || row[0] !== '') rows.push(row)
    row = []
  }
  return rows
}
