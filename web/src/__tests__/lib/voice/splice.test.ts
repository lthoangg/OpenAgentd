import { describe, expect, it } from 'bun:test'

import { beginDictation, caretAfter, editDraft, writeHeard, type Dictated } from '@/lib/voice/splice'
import type { Heard } from '@/lib/voice/engine'

const list = (text: string) => text.split(' ').filter(Boolean).map((word) => ({ text: word, join: false }))
const heard = (settled: string, open = ''): Heard => ({ settled: list(settled), open: list(open) })

/** Feed snapshots of one segment in turn. */
function dictate(draft: string, at: number | [number, number], ...snapshots: (Heard | [Heard, 'final'])[]) {
  const [start, end] = typeof at === 'number' ? [at, at] : at
  let state = { draft, dictated: beginDictation(1, start, end) }
  for (const snapshot of snapshots) {
    const [words, final] = Array.isArray(snapshot) ? [snapshot[0], true] : [snapshot, false]
    state = writeHeard(state.draft, state.dictated, { segment: 1, heard: words, final })
  }
  return state
}
const shown = (dictated: Dictated, draft: string) => dictated.words.map((word) => draft.slice(word.start, word.end))

describe('writing speech into a draft', () => {
  it('replaces each earlier guess instead of adding to it', () => {
    expect(dictate('', 0, heard('', 'Please read factory.'), heard('', 'Please refactor the author.'), heard('Please refactor the authentication module.')).draft)
      .toBe('Please refactor the authentication module.')
  })

  it('goes in at the caret, spaced from the text around it', () => {
    expect(dictate('Look at and fix it', 7, heard('the login page')).draft).toBe('Look at the login page and fix it')
    expect(dictate('Look at ', 8, heard('this')).draft).toBe('Look at this')
    expect(dictate('Say () now', 5, heard('hello')).draft).toBe('Say (hello) now')
    expect(dictate('One.\n', 5, heard('Two.')).draft).toBe('One.\nTwo.')
  })

  it('replaces a selection, but only once something was said', () => {
    expect(dictate('fix this now', [4, 8], heard('')).draft).toBe('fix this now')
    expect(dictate('fix this now', [4, 8], heard('', 'the button')).draft).toBe('fix the button now')
  })

  it('writes words of a script without spaces together', () => {
    const chinese: Heard = { settled: [{ text: '你', join: false }, { text: '好', join: true }], open: [] }
    expect(dictate('', 0, chinese).draft).toBe('你好')
    expect(dictate('请说', 2, chinese).draft).toBe('请说你好')
  })

  it('goes on after a finished segment', () => {
    const first = dictate('', 0, [heard('Xin chào.'), 'final'])
    const next = writeHeard(first.draft, first.dictated, { segment: 2, heard: heard('', 'Hello'), final: false })
    expect(next.draft).toBe('Xin chào. Hello')
  })

  it('ignores a segment that is over', () => {
    const { draft, dictated } = dictate('', 0, [heard('Done.'), 'final'])
    expect(writeHeard(draft, dictated, { segment: 1, heard: heard('Late words'), final: true })).toEqual({ draft, dictated })
  })

  it('takes back a guess the engine withdrew', () => {
    expect(dictate('A b', 1, heard('', 'noise'), heard('')).draft).toBe('A b')
  })
})

describe('which words move', () => {
  it('keeps a word that only gained punctuation or a capital', () => {
    const before = dictate('', 0, heard('', 'add tests'))
    const after = writeHeard(before.draft, before.dictated, { segment: 1, heard: heard('', 'Add tests, then'), final: false })
    expect(after.dictated.words.map((word) => word.id).slice(0, 2)).toEqual(before.dictated.words.map((word) => word.id))
    expect(after.dictated.words.map((word) => word.change)).toEqual(['new', 'new', 'new'])
    expect(shown(after.dictated, after.draft)).toEqual(['Add', 'tests,', 'then'])
  })

  it('marks only the corrected word, though the words after it moved', () => {
    const before = dictate('', 0, heard('', 'run the type chat before you commit'))
    const after = writeHeard(before.draft, before.dictated, { segment: 1, heard: heard('', 'run the type checker before you commit'), final: false })
    const ids = new Set(before.dictated.words.map((word) => word.id))
    expect(after.dictated.words.filter((word) => !ids.has(word.id)).map((word) => [after.draft.slice(word.start, word.end), word.change])).toEqual([['checker', 'corrected']])
  })

  it('tells Vietnamese words apart by their accents, however they are encoded', () => {
    const before = dictate('', 0, heard('', 'sửa phần đã'))
    const same = writeHeard(before.draft, before.dictated, { segment: 1, heard: heard('', 'sửa phần đã'.normalize('NFD')), final: false })
    expect(same.dictated.words.map((word) => word.id)).toEqual(before.dictated.words.map((word) => word.id))
    const other = writeHeard(before.draft, before.dictated, { segment: 1, heard: heard('', 'sửa phần đa'), final: false })
    expect(other.dictated.words[2]!.id).not.toBe(before.dictated.words[2]!.id)
  })

  it('says which words are settled', () => {
    expect(dictate('', 0, heard('Add tests.', 'then run')).dictated.words.map((word) => word.settled)).toEqual([true, true, false, false])
  })
})

describe('typing while speaking', () => {
  const start = () => dictate('Hi there', 2, heard('', 'to all'))

  it('moves the spoken range when the text before it changes', () => {
    const { draft, dictated } = start()
    expect(draft).toBe('Hi to all there')
    const edited = editDraft(draft, `Oh! ${draft}`, dictated)
    expect(edited.taken).toBe(false)
    expect(writeHeard(`Oh! ${draft}`, edited.dictated, { segment: 1, heard: heard('to everyone'), final: false }).draft).toBe('Oh! Hi to everyone there')
  })

  it('leaves the range alone when the text after it changes', () => {
    const { draft, dictated } = start()
    expect(editDraft(draft, `${draft}!`, dictated)).toEqual({ dictated, taken: false })
  })

  it('gives a spoken word the user edited to the user, and goes on after it', () => {
    const { draft, dictated } = start()
    const typed = draft.replace('all', 'you')
    const edited = editDraft(draft, typed, dictated)
    expect(edited.taken).toBe(true)
    const next = writeHeard(typed, { ...edited.dictated, segment: 2 }, { segment: 2, heard: heard('and them'), final: false })
    expect(next.draft).toBe('Hi to you and them there')
  })

  it('goes on after what the user types at the end of the speech', () => {
    const { draft, dictated } = dictate('', 0, heard('', 'Fix'))
    const edited = editDraft(draft, `${draft} the`, dictated)
    expect(edited.taken).toBe(true)
    expect(writeHeard(`${draft} the`, { ...edited.dictated, segment: 2 }, { segment: 2, heard: heard('button'), final: true }).draft).toBe('Fix the button')
  })

  it('survives the whole draft being cleared', () => {
    const { draft, dictated } = start()
    const edited = editDraft(draft, '', dictated)
    expect(writeHeard('', { ...edited.dictated, segment: 2 }, { segment: 2, heard: heard('Again'), final: true }).draft).toBe('Again')
  })
})

describe('the caret', () => {
  it('follows the speech when it is at its end, and stays put before it', () => {
    const before = dictate('Hi there', 2, heard('', 'to'))
    const after = writeHeard(before.draft, before.dictated, { segment: 1, heard: heard('', 'to all'), final: false })
    expect(caretAfter(before.dictated, after.dictated, before.dictated.end)).toBe(after.dictated.end)
    expect(caretAfter(before.dictated, after.dictated, 1)).toBe(1)
    expect(caretAfter(before.dictated, after.dictated, before.draft.length)).toBe(after.draft.length)
  })
})
