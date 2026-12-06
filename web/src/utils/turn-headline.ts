/**
 * The headline of a turn (design/redesign.md → Stage type, Headline): the
 * first sentence of its final answer, as plain words, cut at 90 characters.
 * No model call: it is read off the answer the turn already has.
 */
export const HEADLINE_MAX = 90

/** Markdown marks a headline does not show: headings, emphasis, code ticks, links, list markers. */
function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__|\*|_|`)/g, '')
}

export function turnHeadline(answer: string, max: number = HEADLINE_MAX): string | null {
  const firstParagraph = plain(answer).split(/\n\s*\n/).map((p) => p.trim()).find(Boolean)
  if (!firstParagraph) return null
  const line = firstParagraph.replace(/\s+/g, ' ')
  // The first sentence ends at . ! or ? followed by a space or the end (not "3.5" or "e.g.x").
  const end = line.search(/[.!?](?=\s|$)/)
  const sentence = (end >= 0 ? line.slice(0, end + 1) : line).trim()
  if (sentence.length <= max) return sentence
  // Cut on a word boundary, then mark the cut.
  const cut = sentence.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, '')}…`
}
