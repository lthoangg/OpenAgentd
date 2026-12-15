/**
 * A long paste, carried inside a chat message.
 *
 * Pasting 40 or more lines (or 4,000 characters) into the composer makes a
 * chip instead of filling the box. On send each chip is written after the
 * typed text as a tagged block the agent reads directly:
 *
 *   <pasted-text lines="312" chars="21034">
 *   …the pasted text, exactly…
 *   </pasted-text>
 *
 * ``chars`` is the text's length, so the block is read back by length and a
 * paste that itself contains ``</pasted-text>`` or code fences stays whole.
 * The text is held with ``\n`` line ends only: a form post turns them into
 * CRLF, and reading normalises them back before counting. The UI parses the
 * blocks back out: the chat bubble shows a card, and a message restored into
 * the composer turns them back into chips.
 */

export interface PastedText {
  /** The pasted text, ``\n`` line ends only. */
  text: string
}

/** A paste this long becomes a chip. */
export const LONG_PASTE_LINES = 40
export const LONG_PASTE_CHARS = 4000

const TAG = 'pasted-text'
const OPEN_RE = /<pasted-text lines="\d+" chars="(\d+)">\n/g
const CLOSE = `\n</${TAG}>`

export function normalizePaste(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

export function pastedTextLines(paste: PastedText): number {
  return paste.text.split('\n').length
}

export function isLongPaste(text: string): boolean {
  return text.length >= LONG_PASTE_CHARS || normalizePaste(text).split('\n').length >= LONG_PASTE_LINES
}

export function serializePastedText(paste: PastedText): string {
  return `<${TAG} lines="${pastedTextLines(paste)}" chars="${paste.text.length}">\n${paste.text}${CLOSE}`
}

/** The text a message is sent with: the typed text, then each paste. */
export function composeWithPastedText(text: string, blocks: readonly PastedText[]): string {
  return [text.trim(), ...blocks.map(serializePastedText)].filter(Boolean).join('\n\n')
}

/** Pull every paste block out of ``raw``. A block whose length does not match is left as text. */
export function splitPastedText(raw: string): { text: string; blocks: PastedText[] } {
  if (!raw.includes(`<${TAG} `)) return { text: raw, blocks: [] }
  const message = normalizePaste(raw)
  const blocks: PastedText[] = []
  let text = ''
  let from = 0
  OPEN_RE.lastIndex = 0
  for (let open = OPEN_RE.exec(message); open; open = OPEN_RE.exec(message)) {
    const start = open.index + open[0].length
    const end = start + Number(open[1])
    if (message.slice(end, end + CLOSE.length) !== CLOSE) continue
    text += message.slice(from, open.index)
    blocks.push({ text: message.slice(start, end) })
    from = end + CLOSE.length
    OPEN_RE.lastIndex = from
  }
  if (!blocks.length) return { text: raw, blocks }
  text += message.slice(from)
  return { text: text.replace(/\n{3,}/g, '\n\n').trim(), blocks }
}

/** ``Pasted text · 312 lines`` */
export function pastedTextSummary(paste: PastedText): string {
  const n = pastedTextLines(paste)
  return `Pasted text · ${n} ${n === 1 ? 'line' : 'lines'}`
}

/** The paste's first line that has text, for a chip or card. */
export function pastedTextFirstLine(paste: PastedText): string {
  return paste.text.split('\n').find((line) => line.trim())?.trim() ?? ''
}

/** ``message`` for plain-text surfaces: each paste becomes a one-line summary. */
export function pastedTextPlainText(message: string): string {
  const { text, blocks } = splitPastedText(message)
  if (!blocks.length) return message
  return [text, ...blocks.map((b) => `[${pastedTextSummary(b)}]`)].filter(Boolean).join('\n')
}
