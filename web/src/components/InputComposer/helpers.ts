export function findActiveSnippet(text: string, caret: number) {
  const hash = text.lastIndexOf('#', Math.max(0, caret - 1))
  if (hash === -1) return null
  const token = text.slice(hash + 1, caret)
  if (/\s/.test(token)) return null
  return { start: hash, end: caret, query: token.toLowerCase() }
}

/** A line that opens or closes a Markdown code block: three or more backticks or tildes. */
const FENCE_LINE = /^ {0,3}(```|~~~)/

/**
 * The caret sits inside a code block that is still open: an odd number of
 * fence lines up to it. The caret's own line counts, so Enter after typing
 * an opening fence goes into the block, and after a closing one it is out.
 */
export function isInsideOpenFence(text: string, caret: number): boolean {
  return text.slice(0, caret).split('\n').filter((line) => FENCE_LINE.test(line)).length % 2 === 1
}

/** A Markdown list item: indent, marker (``-``, ``*``, ``+``, ``1.`` or ``1)``), an optional task box, then the item. */
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])( \[[ xX]\])? (.*)$/

/**
 * ⇧↵ on a list item: the next item, with the same indent and marker (a number
 * one higher, a fresh task box). On an empty item the marker goes and the
 * list ends. ``null`` when the caret's line is not a list item, or sits in a
 * code block: a plain new line then.
 */
export function continueList(text: string, caret: number): { value: string; caret: number } | null {
  if (isInsideOpenFence(text, caret)) return null
  const lineStart = text.lastIndexOf('\n', caret - 1) + 1
  const nextBreak = text.indexOf('\n', caret)
  const lineEnd = nextBreak === -1 ? text.length : nextBreak
  const item = LIST_ITEM.exec(text.slice(lineStart, lineEnd))
  // The marker must be before the caret: a caret inside the indent or marker is not in the item.
  if (!item || caret - lineStart < item[1].length + item[2].length + (item[3]?.length ?? 0) + 1) return null
  const [, indent, marker, box] = item
  const itemText = item[4]
  if (!itemText.trim()) {
    // An empty item ends the list: its marker goes, its indent stays.
    return { value: text.slice(0, lineStart) + indent + text.slice(lineEnd), caret: lineStart + indent.length }
  }
  const number = /^(\d+)([.)])$/.exec(marker)
  const nextMarker = number ? `${Number(number[1]) + 1}${number[2]}` : marker
  const insert = `\n${indent}${nextMarker}${box ? ' [ ]' : ''} `
  return { value: text.slice(0, caret) + insert + text.slice(caret), caret: caret + insert.length }
}

// NOTE: word-by-word caret navigation (Alt/Ctrl+Arrow) is intentionally NOT
// implemented here — the browser's native textarea behaviour handles it, and
// mention-picker sync is covered by the textarea's `onSelect` handler.
