/**
 * How the app compares text a person searches for: without case, accents or
 * the way an accent is stored, so `tieng viet` finds "Tiếng Việt", also in
 * the decomposed form macOS gives file names. The server folds the same way
 * (`appv3/crates/db/src/fold.rs`).
 */
const ASCII = /^\p{ASCII}*$/u

export function foldText(text: string): string {
  if (ASCII.test(text)) return text.toLowerCase()
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().replaceAll('đ', 'd').replaceAll('ς', 'σ')
}

/**
 * Where `query` occurs in `text`, as [start, end) offsets into `text` itself,
 * in order and never overlapping. A match takes the accents that follow it.
 */
export function findFolded(text: string, query: string): [number, number][] {
  const needle = foldText(query)
  if (!needle) return []
  let folded = text.toLowerCase()
  // Folding changes lengths: which character of `text` each folded one came from.
  let origin: number[] | null = null
  if (!ASCII.test(text)) {
    folded = ''
    origin = []
    let at = 0
    for (const char of text) {
      const plain = foldText(char)
      for (let i = 0; i < plain.length; i++) origin.push(at)
      folded += plain
      at += char.length
    }
    origin.push(text.length)
  }
  const found: [number, number][] = []
  for (let at = folded.indexOf(needle); at !== -1; at = folded.indexOf(needle, at + needle.length)) {
    const end = at + needle.length
    found.push(origin ? [origin[at], origin[end]] : [at, end])
  }
  return found
}
