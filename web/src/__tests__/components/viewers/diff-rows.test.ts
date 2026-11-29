import { describe, expect, it } from 'bun:test'
import { diffRows } from '@/components/viewers/diff-rows'

const DIFF = [
  'diff --git a/a.ts b/a.ts',
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -10,4 +10,4 @@',
  ' keep',
  '-old one',
  '-old two',
  '+new one',
  '\\ No newline at end of file',
  ' tail',
].join('\n')

describe('diffRows', () => {
  it('gives a unified diff one row per line, after the unchanged-lines separator', () => {
    const { rows, firstChange, widest } = diffRows(DIFF, false)
    expect(rows.map((r) => (r.type === 'line' ? `${r.line.kind} ${r.line.lineNo} ${r.line.text}` : r.type))).toEqual([
      'hunk',
      'ctx 10 keep',
      'del 11 old one',
      'del 12 old two',
      'add 11 new one',
      // Context shows its new-file number.
      'ctx 12 tail',
    ])
    expect(firstChange).toBe(2)
    expect(widest).toBe('old one'.length)
  })

  it('pairs removals with the additions that replaced them in a split diff', () => {
    const { rows, firstChange } = diffRows(DIFF, true)
    expect(rows.map((r) =>
      r.type === 'pair' ? `pair ${r.left?.text ?? '-'} | ${r.right?.text ?? '-'}`
        : r.type === 'context' ? `context ${r.line.oldNo}/${r.line.newNo}`
          : r.type,
    )).toEqual([
      'hunk',
      'context 10/10',
      'pair old one | new one',
      'pair old two | -',
      'context 13/12',
    ])
    expect(firstChange).toBe(2)
  })

  it('counts the digits of the largest line number, for the gutter', () => {
    expect(diffRows(DIFF, false).numberDigits).toBe(2)
    expect(diffRows('@@ -12340,2 +12340,2 @@\n a\n-b\n+c', false).numberDigits).toBe(5)
  })

  it('reports no change for a diff of only notes', () => {
    const { rows, firstChange } = diffRows('diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ', false)
    expect(rows).toEqual([{ type: 'note', text: 'Binary files a/x.png and b/x.png differ' }])
    expect(firstChange).toBe(-1)
  })
})
