/**
 * Enter ends a word while an input method (Vietnamese, Japanese, Chinese…)
 * composes it: a text field that acts on Enter must ask ``isImeComposing``
 * first. ``event.isComposing`` alone is not enough: Safari's Enter arrives
 * after the composition ended, marked only by its key code.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { SRC, sourceFiles } from './helpers/source-scan'

const ACTS_ON_ENTER = /\b(?:e|event)\.key [!=]== 'Enter'/
const TEXT_FIELD = /<(?:input|textarea|Input|Textarea|SearchBar)\b|HTML(?:Input|TextArea)Element/
/** Composer keys: `InputComposer/index.tsx` asks before it calls them. */
const ASKED_BY_CALLER = new Set(['components/InputComposer/newLines.ts', 'components/InputComposer/suggestionEngine.ts'])
/** The guard itself, and the script a framed page runs, which imports nothing. */
const PASSES_IT_ON = new Set(['lib/keyboard/chord.ts', 'lib/keyboard/frames.ts'])

const files = sourceFiles().map((path) => ({ path: relative(SRC, path).replaceAll('\\', '/'), text: readFileSync(path, 'utf8') }))

describe('Enter in a text field', () => {
  it('asks whether an input method is composing', () => {
    const unguarded = files
      .filter(({ path, text }) => ACTS_ON_ENTER.test(text) && TEXT_FIELD.test(text) && !text.includes('isImeComposing(') && !ASKED_BY_CALLER.has(path))
      .map(({ path }) => path)
    expect(unguarded).toEqual([])
  })

  it('never relies on isComposing alone', () => {
    const partial = files.filter(({ path, text }) => /\.isComposing\b/.test(text) && !PASSES_IT_ON.has(path)).map(({ path }) => path)
    expect(partial).toEqual([])
  })
})
