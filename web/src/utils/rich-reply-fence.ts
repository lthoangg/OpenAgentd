/** Match code bodies against the original reply, never the Markdown tail's
 * synthetic closers. MarkdownPre has no source offsets, so an ambiguous
 * second example (including a quote or an unfinished copy) stays code. */
export const RICH_REPLY_LANG = 'oad-ui'

export function richReplyFenceBodies(raw: string): string[] {
  if (!raw.includes('```oad-ui')) return []
  const lines = raw.split(/\r?\n/)
  const bodies: string[] = []
  let fence = ''
  let start = -1
  for (const [i, line] of lines.entries()) {
    if (!fence) {
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? ''
      if (/^```oad-ui[ \t]*$/.test(line)) start = i + 1
      continue
    }
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1]
    if (!close?.startsWith(fence)) continue
    if (start !== -1 && /^```[ \t]*$/.test(line)) bodies.push(lines.slice(start, i).join('\n'))
    start = -1
    fence = ''
  }
  if ((raw.match(/[`~]{3}\s*oad-ui/g)?.length ?? 0) !== bodies.length) return []
  return new Set(bodies).size === bodies.length ? bodies : []
}
