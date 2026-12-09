/**
 * Colour for what a command printed: the output under a `$ command` line in
 * the chat's shell card and the dock's command tab.
 *
 * Output is not shell code, so the shell grammar is the wrong tool: it turns
 * `if`, `for` and `in` in plain sentences into keywords, and the apostrophe in
 * `don't` opens a string that runs to the end of the line. This marks only
 * what a reader scans output for: error, warning and pass words, numbers and
 * durations, and, when the output is a unified diff, its `+`, `-` and `@@`
 * lines. Everything else stays plain.
 *
 * Kept apart from ``code-highlight`` on purpose: it is not a fence language,
 * and its classes (``out-*`` in ``index.css``) are its own.
 */

export type OutputTokenKind = 'error' | 'warn' | 'ok' | 'number' | 'add' | 'del' | 'meta'

export interface OutputToken {
  kind?: OutputTokenKind
  value: string
}

/** Past this many characters output stays plain: colouring it on every streamed chunk would cost more than it gives. */
export const OUTPUT_HIGHLIGHT_MAX_CHARS = 64 * 1024

/** A unified diff: `git diff`, `diff -u`. Only then do `+`/`-` lines mean added and removed. */
const DIFF_MARKER = /^(?:@@ -\d|diff --git )/m

// One pass, so no two rules claim the same text. Words match whole, case
// aside; `PASS` only in capitals, since "pass" is an ordinary word. A count
// of zero (`0 failed`, `0 warnings`) is good news and stays plain.
// A number stands alone (after the line's start, a space, bracket, `=` or
// `,`, and before no word, dot, slash or dash), so `3.log`, `/a/3/`,
// `v1.4.0` and `sha 3f2a9` stay plain. No lookbehind: it is a syntax error
// on Safari before 16.4, so ``tokenizeLine`` checks the character before.
const WORDS = new RegExp(
  [
    String.raw`(\b0\s+)?\b(errors?|failed|failures?|fail|fatal|panic(?:ked)?)\b`,
    String.raw`(\b0\s+)?\b(warn(?:ings?)?)\b`,
    String.raw`\b(ok|passed|succeeded|success)\b|\b(PASS)\b`,
    String.raw`\b(\d+(?:\.\d+)?(?:ms|s|%)?)(?![\w./-])`,
  ].join('|'),
  'gi',
)

const BEFORE_NUMBER = /[\s([{=,]/

function tokenizeLine(line: string, out: Array<OutputToken>) {
  let cursor = 0
  WORDS.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = WORDS.exec(line)) !== null) {
    const [, zeroErr, err, zeroWarn, warn, ok, pass, num] = match
    let kind: OutputTokenKind | undefined
    let value = match[0]
    if (err !== undefined) { if (!zeroErr) kind = 'error'; value = err }
    else if (warn !== undefined) { if (!zeroWarn) kind = 'warn'; value = warn }
    else if (ok !== undefined) kind = 'ok'
    // The `i` flag lets `pass` through; only the capitals mark a pass.
    else if (pass !== undefined) kind = pass === 'PASS' ? 'ok' : undefined
    else if (num !== undefined) {
      const before = line[match.index - 1]
      if (before === undefined || BEFORE_NUMBER.test(before)) kind = 'number'
    }
    if (!kind) continue
    const start = match.index + match[0].length - value.length
    if (start > cursor) out.push({ value: line.slice(cursor, start) })
    out.push({ kind, value })
    cursor = start + value.length
  }
  if (cursor < line.length) out.push({ value: line.slice(cursor) })
}

function diffLineKind(line: string): OutputTokenKind | undefined {
  if (line.startsWith('@@')) return 'meta'
  if (line.startsWith('+++') || line.startsWith('---')) return 'meta'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return undefined
}

/**
 * Split output into plain and coloured runs. Joining the values gives back
 * the input exactly, newlines included.
 */
export function tokenizeOutput(text: string): Array<OutputToken> {
  if (!text) return []
  if (text.length > OUTPUT_HIGHLIGHT_MAX_CHARS) return [{ value: text }]
  const isDiff = DIFF_MARKER.test(text)
  const tokens: Array<OutputToken> = []
  const lines = text.split('\n')
  lines.forEach((line, index) => {
    const diffKind = isDiff ? diffLineKind(line) : undefined
    if (diffKind) tokens.push({ kind: diffKind, value: line })
    else tokenizeLine(line, tokens)
    if (index < lines.length - 1) tokens.push({ value: '\n' })
  })
  // Neighbouring plain runs merge, so the renderer makes fewer nodes.
  const merged: Array<OutputToken> = []
  for (const token of tokens) {
    const last = merged[merged.length - 1]
    if (last && !last.kind && !token.kind) last.value += token.value
    else merged.push({ ...token })
  }
  return merged
}

/**
 * The tokens covering ``text.slice(start, end)``, cut at both ends. The
 * renderer colours the text between file links this way: the whole output is
 * tokenized once (a diff is recognised from the whole), each piece takes its
 * part.
 */
export function sliceTokens(tokens: ReadonlyArray<OutputToken>, start: number, end: number): Array<OutputToken> {
  const out: Array<OutputToken> = []
  let offset = 0
  for (const token of tokens) {
    const tokenEnd = offset + token.value.length
    if (tokenEnd > start && offset < end) {
      const value = token.value.slice(Math.max(0, start - offset), Math.min(token.value.length, end - offset))
      out.push(token.kind ? { kind: token.kind, value } : { value })
    }
    if (tokenEnd >= end) break
    offset = tokenEnd
  }
  return out
}
