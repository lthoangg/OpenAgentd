/**
 * Speech written into the message draft. Pure: a draft and the range being
 * dictated in, both out again.
 *
 * The engine answers with everything it heard in a segment so far, so each
 * answer replaces the range rather than adding to it. The range is one
 * segment's: a new one starts, right after it, when the language changes
 * and when the user edits spoken words (``editDraft``), which are theirs
 * from then on. An answer for a segment that is over changes nothing.
 */
import type { Heard, SpokenWord } from './engine'

export interface LiveWord {
  /** Stays with a word while it stays the same word, so only a changed one is drawn anew. */
  id: number
  /** Where it is in the draft. */
  start: number
  end: number
  /** The engine will not change it any more. */
  settled: boolean
  change: 'new' | 'corrected'
}

export interface Dictated {
  /** The segment the range takes words from. */
  segment: number
  start: number
  end: number
  words: readonly LiveWord[]
  nextId: number
}

export interface SegmentHeard {
  segment: number
  heard: Heard
  final: boolean
}

/** Dictation over ``start``–``end``: the caret, or a selection the first words replace. */
export function beginDictation(segment: number, start: number, end: number): Dictated {
  return { segment, start, end, words: [], nextId: 0 }
}

/** Scripts written without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]$/u

const needsSpaceAfter = (before: string) => before !== '' && !/[\s([{"'\u201C\u2018/@#-]$/.test(before) && !UNSPACED.test(before)
const needsSpaceBefore = (after: string) => /^[\p{L}\p{N}([{"\u201C\u2018@#]/u.test(after)

/** A word as heard, without the capital and punctuation the engine adds as a sentence grows. */
const sound = (text: string) => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || text

export function writeHeard(draft: string, dictated: Dictated, { segment, heard, final }: SegmentHeard): { draft: string; dictated: Dictated } {
  if (segment < dictated.segment) return { draft, dictated }
  // The segment before this one is over: what it wrote stays.
  const range = segment === dictated.segment ? dictated : { ...dictated, segment, start: dictated.end, words: [] }
  const spoken = [...heard.settled, ...heard.open]
  const { start } = range
  // Nothing said yet leaves a selection as it is.
  if (spoken.length === 0 && range.words.length === 0) {
    return { draft, dictated: final ? { ...range, segment: segment + 1, start: range.end } : range }
  }

  const before = draft.slice(0, start)
  const after = draft.slice(range.end)
  let text = spoken.length > 0 && needsSpaceAfter(before) ? ' ' : ''
  const places = spoken.map((word: SpokenWord, index) => {
    if (index > 0 && !word.join) text += ' '
    const from = start + text.length
    text += word.text
    return { start: from, end: start + text.length, settled: index < heard.settled.length }
  })
  if (spoken.length > 0 && needsSpaceBefore(after)) text += ' '

  const next = before + text + after
  const { words, nextId } = matchWords(range, draft, next, places)
  const end = start + text.length
  return {
    draft: next,
    dictated: final ? { segment: segment + 1, start: end, end, words: [], nextId } : { segment, start, end, words, nextId },
  }
}

/** Give each place the id of the word it was before: the same run at both ends, and in between by position. */
function matchWords(range: Dictated, oldDraft: string, newDraft: string, places: readonly Omit<LiveWord, 'id' | 'change'>[]): { words: LiveWord[]; nextId: number } {
  const old = range.words
  const oldSound = old.map((word) => sound(oldDraft.slice(word.start, word.end)))
  const newSound = places.map((place) => sound(newDraft.slice(place.start, place.end)))
  const shorter = Math.min(old.length, places.length)
  let head = 0
  while (head < shorter && oldSound[head] === newSound[head]) head++
  let tail = 0
  while (tail < shorter - head && oldSound[old.length - 1 - tail] === newSound[places.length - 1 - tail]) tail++

  let { nextId } = range
  const words = places.map((place, index): LiveWord => {
    const was = index >= places.length - tail ? old[index - places.length + old.length] : old[index]
    if (was && (index < head || index >= places.length - tail || oldSound[index] === newSound[index])) return { ...place, id: was.id, change: was.change }
    return { ...place, id: nextId++, change: index < old.length - tail ? 'corrected' : 'new' }
  })
  return { words, nextId }
}

/**
 * The user (or the app) changed the draft from ``before`` to ``after``.
 * ``taken``: the change touched the spoken words, so they are the user's
 * now; the caller starts a new segment, and the range waits after them.
 */
export function editDraft(before: string, after: string, dictated: Dictated): { dictated: Dictated; taken: boolean } {
  const shorter = Math.min(before.length, after.length)
  let head = 0
  while (head < shorter && before[head] === after[head]) head++
  let tail = 0
  while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  const changedTo = before.length - tail
  const shift = after.length - before.length

  if (head > dictated.end) return { dictated, taken: false }
  if (changedTo <= dictated.start && head < dictated.start) {
    const words = dictated.words.map((word) => ({ ...word, start: word.start + shift, end: word.end + shift }))
    return { dictated: { ...dictated, start: dictated.start + shift, end: dictated.end + shift, words }, taken: false }
  }
  const at = Math.max(after.length - tail, dictated.end + shift, 0)
  return { dictated: { ...dictated, start: at, end: at, words: [] }, taken: true }
}

/** Where a caret at ``caret`` belongs after the range was written anew. */
export function caretAfter(before: Dictated, after: Dictated, caret: number): number {
  if (caret >= before.end) return caret + after.end - before.end
  return Math.min(caret, after.end)
}
