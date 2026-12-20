import { describe, expect, it } from 'bun:test'

import type { ContentBlock } from '@/api/types'
import { mentionedPages, newPreviewTarget } from '@/components/Preview/preview-mentions'
import { useAgentStore } from '@/stores/useAgentStore'
import type { AgentStream } from '@/stores/useAgentStore/types'

let n = 0
const text = (content: string, type: ContentBlock['type'] = 'text'): ContentBlock => ({ id: `b${n++}`, type, content })
const tool = (toolName: string, args: unknown): ContentBlock => ({ id: `b${n++}`, type: 'tool', content: '', toolName, toolArgs: typeof args === 'string' ? args : JSON.stringify(args) })

describe('mentionedPages', () => {
  it('reads HTML paths and local addresses from what was written, newest first', () => {
    const blocks = [
      text('Open [the mockup](.agents/plans/x/mockup.html) or `index.html`.'),
      text('Can you look at docs/guide.htm?', 'user'),
      text('It runs on http://localhost:5173/pricing. And http://127.0.0.1:3000.'),
    ]
    expect(mentionedPages(blocks)).toEqual(['http://127.0.0.1:3000', 'http://localhost:5173/pricing', 'docs/guide.htm', 'index.html', '.agents/plans/x/mockup.html'])
  })

  it('takes the pages the agent opened and the ones it wrote', () => {
    const blocks = [
      tool('preview', { action: 'open', path: 'site/a.html' }),
      tool('preview', { action: 'open', url: 'http://localhost:4000/' }),
      tool('preview', { action: 'snapshot' }),
      tool('patch', { patch_text: '*** Begin Patch\n*** Add File: mock/b.html\n+<p>\n*** Update File: src/c.ts\n*** End Patch' }),
      // History sends a long patch short: its files only.
      tool('patch', { files: [{ path: 'mock/c.html', kind: 'add' }, { path: 'gone.html', kind: 'delete' }, { path: 'old.html', kind: 'update', move_to: 'new.html' }] }),
    ]
    expect(mentionedPages(blocks)).toEqual(['new.html', 'mock/c.html', 'mock/b.html', 'http://localhost:4000/', 'site/a.html'])
  })

  it('leaves out public sites, the paths inside a URL, absolute paths and other files', () => {
    const blocks = [text('See https://example.com/a.html, http://localhost:3000/b/c.html, /Users/me/x.html and notes.md.')]
    expect(mentionedPages(blocks)).toEqual(['http://localhost:3000/b/c.html'])
  })

  it('names each page once, at its latest mention, up to the limit', () => {
    const blocks = [text('a.html b.html'), text('a.html'), tool('shell', { command: 'cat z.html' })]
    expect(mentionedPages(blocks)).toEqual(['a.html', 'b.html'])
    const many = Array.from({ length: 12 }, (_, i) => text(`p${i}.html`))
    expect(mentionedPages(many, 3)).toEqual(['p11.html', 'p10.html', 'p9.html'])
  })
})

describe('newPreviewTarget', () => {
  const WS = '/ws/new-tab'
  const chat = (content: string) => useAgentStore.setState({
    _workspace: WS,
    leadName: 'code',
    agentStreams: { code: { blocks: [text(content)], currentBlocks: [] } as unknown as AgentStream },
  })

  it("opens the chat's latest page, else the last one opened, else the usual dev server", () => {
    localStorage.removeItem(`oa-preview-recent-urls:${WS}`)
    useAgentStore.setState({ _workspace: null, leadName: null, agentStreams: {} })
    expect(newPreviewTarget(WS)).toEqual({ kind: 'url', url: 'http://localhost:5173' })
    localStorage.setItem(`oa-preview-recent-urls:${WS}`, JSON.stringify(['http://localhost:3000/app', 'index.html']))
    expect(newPreviewTarget(WS)).toEqual({ kind: 'url', url: 'http://localhost:3000/app' })
    try {
      chat('see docs/site.html')
      expect(newPreviewTarget(WS)).toEqual({ kind: 'file', path: 'docs/site.html' })
    } finally {
      useAgentStore.setState({ _workspace: null, leadName: null, agentStreams: {} })
      localStorage.removeItem(`oa-preview-recent-urls:${WS}`)
    }
  })
})
