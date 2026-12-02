/**
 * A background command's output as the dock tab shows it. The server
 * already removes ANSI codes; what is left is a progress line redrawn with
 * ``\r``, which a terminal overwrites and a page would print over and over.
 */

/** Each line as a terminal leaves it: only what follows its last ``\r`` (a CRLF ending is kept as a plain end). */
export function collapseCarriageReturns(text: string): string {
  if (!text.includes('\r')) return text
  return text
    .split('\n')
    .map((line) => {
      const body = line.endsWith('\r') ? line.slice(0, -1) : line
      const at = body.lastIndexOf('\r')
      return at < 0 ? body : body.slice(at + 1)
    })
    .join('\n')
}

/** The most output the tab keeps in memory; older output is dropped from the front. */
export const KEEP_CHARS = 512 * 1024

/**
 * ``shown`` with ``piece`` added, cut to its last ``keep`` characters from a
 * line start. ``dropped`` is true when the cut took something.
 */
export function appendOutput(shown: string, piece: string, keep = KEEP_CHARS): { text: string; dropped: boolean } {
  const all = shown + piece
  if (all.length <= keep) return { text: all, dropped: false }
  const cut = all.length - keep
  const line = all.indexOf('\n', cut)
  return { text: line < 0 ? all.slice(cut) : all.slice(line + 1), dropped: true }
}
