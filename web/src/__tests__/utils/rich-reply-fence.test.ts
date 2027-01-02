/**
 * Which ```oad-ui fences in an assistant's raw, unrepaired text qualify as
 * interactive blocks: exactly top-level, exactly three backticks, exactly the
 * language, a real matching close — never quoted, nested, indented, unclosed
 * or duplicated.
 */
import { describe, expect, it } from 'bun:test'
import { RICH_REPLY_LANG, richReplyFenceBodies } from '@/utils/rich-reply-fence'

const BODY = '{"v":1,"kind":"sources","title":"Apps","sources":[{"title":"Handy","url":"https://handy.example"}]}'

describe('richReplyFenceBodies', () => {
  it('returns nothing for ordinary replies', () => {
    expect(richReplyFenceBodies('Plain **text** with `code` and a [link](https://x.example).')).toEqual([])
    expect(richReplyFenceBodies('')).toEqual([])
  })

  it('qualifies a top-level fence once', () => {
    const raw = ['Answer first.', '', '```' + RICH_REPLY_LANG, BODY, '```', '', 'Done.'].join('\n')
    expect(richReplyFenceBodies(raw)).toEqual([BODY])
  })

  it('qualifies back-to-back fences once each', () => {
    const raw = ['```' + RICH_REPLY_LANG, BODY, '```', '```' + RICH_REPLY_LANG, '{"v":1}', '```'].join('\n')
    expect(richReplyFenceBodies(raw)).toEqual([BODY, '{"v":1}'])
  })

  it('rejects an unclosed fence', () => {
    expect(richReplyFenceBodies(['Prose', '```' + RICH_REPLY_LANG, BODY].join('\n'))).toEqual([])
  })

  it('closes only on a bare fence line, not one carrying a language', () => {
    const raw = ['```' + RICH_REPLY_LANG, 'first', '```ts', 'second', '```'].join('\n')
    expect(richReplyFenceBodies(raw)).toEqual(['first\n```ts\nsecond'])
  })

  it('requires a matching three-backtick close', () => {
    const raw = ['```' + RICH_REPLY_LANG, BODY, '````', 'prose'].join('\n')
    expect(richReplyFenceBodies(raw)).toEqual([])
  })

  it('does not activate a quoted or incomplete copy by matching its body', () => {
    const valid = ['```oad-ui', BODY, '```'].join('\n')
    expect(richReplyFenceBodies(valid + '\n\n> ```oad-ui\n> ' + BODY + '\n> ```')).toEqual([])
    expect(richReplyFenceBodies(valid + '\n\n~~~oad-ui\n' + BODY)).toEqual([])
  })

  it('rejects an example nested inside another fence', () => {
    const raw = ['````markdown', '```' + RICH_REPLY_LANG, BODY, '```', '````'].join('\n')
    expect(richReplyFenceBodies(raw)).toEqual([])
  })

  it('rejects an example nested inside a tilde fence', () => {
    const raw = ['~~~', '```' + RICH_REPLY_LANG, BODY, '```', '~~~'].join('\n')
    expect(richReplyFenceBodies(raw)).toEqual([])
  })

  it('rejects a quoted fence', () => {
    expect(richReplyFenceBodies(['> ```' + RICH_REPLY_LANG, '> ' + BODY, '> ```'].join('\n'))).toEqual([])
    expect(richReplyFenceBodies(['> > ```' + RICH_REPLY_LANG, '> > ' + BODY, '> > ```'].join('\n'))).toEqual([])
  })

  it('rejects a fence nested in a list or indented code', () => {
    expect(richReplyFenceBodies(['- Pick one:', '  ```' + RICH_REPLY_LANG, '  ' + BODY, '  ```'].join('\n'))).toEqual([])
    expect(richReplyFenceBodies(['    ```' + RICH_REPLY_LANG, '    ' + BODY, '    ```'].join('\n'))).toEqual([])
  })

  it('rejects fences that are not exactly three backticks or exactly the language', () => {
    expect(richReplyFenceBodies(['````oad-ui', BODY, '````'].join('\n'))).toEqual([])
    expect(richReplyFenceBodies(['``` oad-ui', BODY, '```'].join('\n'))).toEqual([])
    expect(richReplyFenceBodies(['```oad-ui json', BODY, '```'].join('\n'))).toEqual([])
    expect(richReplyFenceBodies(['```Oad-UI', BODY, '```'].join('\n'))).toEqual([])
  })

  it('conservatively rejects duplicate bodies', () => {
    const raw = ['```' + RICH_REPLY_LANG, BODY, '```', '', '```' + RICH_REPLY_LANG, BODY, '```'].join('\n')
    expect(richReplyFenceBodies(raw)).toEqual([])
  })

  it('qualifies a fence after an unrelated closed fence', () => {
    const raw = ['```ts', 'const a = 1', '```', '```' + RICH_REPLY_LANG, BODY, '```'].join('\n')
    expect(richReplyFenceBodies(raw)).toEqual([BODY])
  })

  it('tolerates trailing spaces and CRLF line endings', () => {
    const raw = '```' + RICH_REPLY_LANG + '  \r\n' + BODY + '\r\n```  \r\n'
    expect(richReplyFenceBodies(raw)).toEqual([BODY])
  })

  it('strips carriage returns from CRLF bodies', () => {
    const raw = ['```' + RICH_REPLY_LANG, '{"v":1,', '"kind":"bar"}', '```'].join('\r\n')
    expect(richReplyFenceBodies(raw)).toEqual(['{"v":1,\n"kind":"bar"}'])
  })

  it('rejects a fence swallowed by an earlier unclosed fence', () => {
    const raw = ['```', 'stray opener', '```' + RICH_REPLY_LANG, BODY, '```'].join('\n')
    expect(richReplyFenceBodies(raw)).toEqual([])
  })
})
