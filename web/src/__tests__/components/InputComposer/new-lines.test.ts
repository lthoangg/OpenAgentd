/**
 * New lines in the composer: ⇧↵ continues a Markdown list, and a code block
 * that is still open is known, so Enter can add a line inside it.
 */
import { describe, expect, it } from 'bun:test'
import { continueList, isInsideOpenFence } from '@/components/InputComposer/helpers'

/** ``text`` with ``|`` marking the caret, through ``continueList``, back with ``|`` at the new caret. */
function shiftEnter(marked: string): string | null {
  const caret = marked.indexOf('|')
  const next = continueList(marked.replace('|', ''), caret)
  return next && `${next.value.slice(0, next.caret)}|${next.value.slice(next.caret)}`
}

describe('continueList', () => {
  it('starts the next bullet with the same marker', () => {
    expect(shiftEnter('Steps:\n- bump the version|')).toBe('Steps:\n- bump the version\n- |')
    expect(shiftEnter('* one|')).toBe('* one\n* |')
  })

  it('numbers the next item one higher, keeping the delimiter', () => {
    expect(shiftEnter('1. bump\n2. verify|')).toBe('1. bump\n2. verify\n3. |')
    expect(shiftEnter('9) last|')).toBe('9) last\n10) |')
  })

  it('keeps the indent and gives a task item a fresh box', () => {
    expect(shiftEnter('  - [x] done|')).toBe('  - [x] done\n  - [ ] |')
  })

  it('ends the list on an empty item: the marker goes, the indent stays', () => {
    expect(shiftEnter('- one\n- |')).toBe('- one\n|')
    expect(shiftEnter('  2. |')).toBe('  |')
  })

  it('splits an item at the caret, the rest going to the next item', () => {
    expect(shiftEnter('- one| two')).toBe('- one\n- | two')
  })

  it('leaves plain lines, a caret inside the marker, and code blocks to a plain new line', () => {
    expect(shiftEnter('just text|')).toBeNull()
    expect(shiftEnter('-| one')).toBeNull()
    expect(shiftEnter('```\n- inside code|')).toBeNull()
  })
})

describe('isInsideOpenFence', () => {
  it('is true below an opening fence and false once it closes', () => {
    expect(isInsideOpenFence('Why?\n```ts\nfor (x) {', 16)).toBe(true)
    expect(isInsideOpenFence('```\ncode\n```\nafter', 18)).toBe(false)
  })

  it('counts the fence on the caret line: after an opening one it is in, after a closing one out', () => {
    expect(isInsideOpenFence('```ts', 5)).toBe(true)
    expect(isInsideOpenFence('```\ncode\n```', 13)).toBe(false)
  })

  it('counts tilde fences and up to three spaces of indent', () => {
    expect(isInsideOpenFence('   ~~~\nx', 8)).toBe(true)
  })
})
