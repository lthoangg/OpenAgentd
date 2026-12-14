import { describe, expect, it } from 'bun:test'

import { parsePatchText, patchFileStats } from '@/components/ToolCall/diffUtils'

describe('patchFileStats', () => {
  it('reports each touched file with its own line counts', () => {
    const args = JSON.stringify({
      patch_text: '*** Begin Patch\n*** Add File: new.ts\n+a\n+b\n*** Update File: old.ts\n@@\n-x\n+y\n*** Delete File: gone.ts\n*** End Patch',
    })
    expect(patchFileStats(args)).toEqual([
      { path: 'new.ts', kind: 'add', additions: 2, deletions: 0 },
      { path: 'old.ts', kind: 'update', additions: 1, deletions: 1 },
      { path: 'gone.ts', kind: 'delete', additions: 0, deletions: 0 },
    ])
  })

  it('reports a moved file under its new path', () => {
    const args = JSON.stringify({ patch_text: '*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n@@\n-x\n+y\n*** End Patch' })
    expect(patchFileStats(args)).toEqual([{ path: 'b.ts', kind: 'update', additions: 1, deletions: 1 }])
  })

  it('returns nothing for unparsable arguments', () => {
    expect(patchFileStats('{not json')).toEqual([])
    expect(patchFileStats(undefined)).toEqual([])
  })
})

describe('parsePatchText', () => {
  const body = '*** Add File: new.ts\n+a\n*** Update File: old.ts\n@@\n-x\n+y\n*** Delete File: gone.ts'
  const want = parsePatchText(`*** Begin Patch\n${body}\n*** End Patch`)

  it('reads the full form', () => {
    expect(want.map((d) => [d.path, d.kind, d.lines.length])).toEqual([
      ['new.ts', 'add', 1],
      ['old.ts', 'update', 2],
      ['gone.ts', 'delete', 0],
    ])
  })

  it('reads the same files from every input the patch tool accepts', () => {
    const inputs = [
      body,
      `${body}\n*** End Patch`,
      `*** Begin Patch\n${body}`,
      `Here it is:\n*** Begin Patch\n${body}\n*** End Patch\nDone.`,
      `${body}\n*** End Patch\nDone.`,
      `\`\`\`\n*** Begin Patch\n${body}\n*** End Patch\n\`\`\``,
      `\`\`\`diff\n${body}\n\`\`\``,
      `  *** Begin Patch  \r\n${body.replace(/\n/g, '\r\n')}\r\n  *** End Patch  `,
    ]
    for (const input of inputs) expect(parsePatchText(input)).toEqual(want)
  })

  it('keeps a closing marker written inside a line as content', () => {
    const diffs = parsePatchText('*** Add File: n.txt\n+says *** End Patch here\n+last')
    expect(diffs[0].lines.map((l) => l.value)).toEqual(['says *** End Patch here', 'last'])
  })

  it('returns nothing for text that is not a patch', () => {
    for (const input of ['', 'Here is the patch:\n*** Update File: a.ts\n-a\n+b', '-old\n+new', '```\nplain text\n```', '```']) {
      expect(parsePatchText(input)).toEqual([])
    }
  })
})
