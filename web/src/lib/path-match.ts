/**
 * Whether a file search result is one a person would expect. fuzzysort takes
 * any path that holds the letters in order, so a typo (`lgoin`) listed long
 * paths with those letters scattered through them, scored like a real
 * abbreviation (`cmdpal`). Here every word of the query must be in the path
 * as typed, or be a few pieces that each begin a word of it: `cmd` + `pal`
 * for `CommandPalette`, `dock` + `com` for `docker-compose`.
 */
import { foldText } from './fold-text'

/** `web/src/HeaderCrumb.tsx` → web, src, header, crumb, tsx. */
function pathWords(path: string): string[] {
  return (path.normalize('NFC').match(/\p{Lu}+(?!\p{Ll})|\p{Lu}?[\p{Ll}\p{Lo}\p{M}]+|\p{N}+/gu) ?? []).map(foldText)
}

/** A piece costs 1 and a letter jump inside it a half; this many are allowed. */
const allowed = (length: number) => length / 3 + 1

/** The least `query` from `at` on costs as pieces that each begin a word, in order. */
function cost(query: string, at: number, words: string[], from: number, known: Map<number, number>): number {
  if (at === query.length) return 0
  const key = at * (words.length + 1) + from
  const seen = known.get(key)
  if (seen !== undefined) return seen
  let best = Infinity
  for (let w = from; w < words.length; w++) {
    const word = words[w]
    if (word[0] !== query[at]) continue
    // The piece's letters are in the word in order; it may end after any of them.
    let next = at
    let price = 1
    let last = -1
    for (let i = 0; i < word.length && next < query.length; i++) {
      if (word[i] !== query[next]) continue
      if (i > last + 1) price += 0.5
      last = i
      next++
      best = Math.min(best, price + cost(query, next, words, w + 1, known))
    }
  }
  known.set(key, best)
  return best
}

/** Whether one word holds all of `query` in order with at most one jump: `ibar` in `sidebar`. */
function insideWord(query: string, word: string): boolean {
  for (let start = word.indexOf(query[0]); start !== -1; start = word.indexOf(query[0], start + 1)) {
    let next = 0
    let jumps = 0
    let last = start - 1
    for (let i = start; i < word.length && next < query.length; i++) {
      if (word[i] !== query[next]) continue
      if (i > last + 1) jumps++
      last = i
      next++
    }
    if (next === query.length && jumps <= 1) return true
  }
  return false
}

export function matchesPath(path: string, query: string): boolean {
  const plain = foldText(path)
  let words: string[] | null = null
  return foldText(query).split(/\s+/).filter(Boolean).every((word) => {
    if (plain.includes(word)) return true
    words ??= pathWords(path)
    const letters = word.replace(/[^\p{L}\p{N}]/gu, '')
    if (!letters) return false
    return words.some((name) => insideWord(letters, name)) || cost(letters, 0, words, 0, new Map()) <= allowed(letters.length)
  })
}
