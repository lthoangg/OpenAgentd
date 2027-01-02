import { describe, expect, it } from 'bun:test'

import type { ContentBlock } from '@/api/types'
import { mentionedPages, newPreviewTarget } from '@/components/Preview/preview-mentions'
import { useAgentStore } from '@/stores/useAgentStore'
import type { AgentStream } from '@/stores/useAgentStore/types'

let n = 0
const text = (content: string, type: ContentBlock['type'] = 'text'): ContentBlock => ({ id: `b${n++}`, type, content })
const tool = (toolName: string, args: unknown): ContentBlock => ({ id: `b${n++}`, type: 'tool', content: '', toolName, toolArgs: typeof args === 'string' ? args : JSON.stringify(args) })

describe('mentionedPages', () => {
  it('reads local addresses from what was written and what the agent opened, newest first', () => {
    const blocks = [
      text('Can you look at http://localhost:8080/admin?', 'user'),
      tool('preview', { action: 'open', url: 'http://localhost:4000/' }),
      tool('preview', { action: 'snapshot' }),
      text('It runs on http://localhost:5173/pricing. And http://127.0.0.1:3000.'),
    ]
    expect(mentionedPages(blocks)).toEqual(['http://127.0.0.1:3000', 'http://localhost:5173/pricing', 'http://localhost:4000/', 'http://localhost:8080/admin'])
  })

  it('leaves out public sites and workspace files, which open as tabs of their own', () => {
    const blocks = [
      text('See https://example.com/a.html, docs/guide.html and http://localhost:3000/b/c.html.'),
      tool('preview', { action: 'open', path: 'site/a.html' }),
    ]
    expect(mentionedPages(blocks)).toEqual(['http://localhost:3000/b/c.html'])
  })

  it('names each address once, at its latest mention, up to the limit', () => {
    const at = (n: number) => `http://localhost:${n}/`
    const blocks = [text(`${at(1)} ${at(2)}`), text(at(1)), tool('shell', { command: `curl ${at(9)}` })]
    expect(mentionedPages(blocks)).toEqual([at(1), at(2)])
    expect(mentionedPages(Array.from({ length: 12 }, (_, i) => text(at(i))), 3)).toEqual([at(11), at(10), at(9)])
  })
})

describe('newPreviewTarget', () => {
  const WS = '/ws/new-tab'
  const chat = (content: string) => useAgentStore.setState({
    _workspace: WS,
    leadName: 'code',
    agentStreams: { code: { blocks: [text(content)], currentBlocks: [] } as unknown as AgentStream },
  })

  it("opens the chat's latest address, else the last one opened, else the usual dev server", () => {
    localStorage.removeItem(`oa-preview-recent-urls:${WS}`)
    useAgentStore.setState({ _workspace: null, leadName: null, agentStreams: {} })
    expect(newPreviewTarget(WS)).toEqual({ kind: 'url', url: 'http://localhost:5173' })
    // A file kept among the recent addresses by an older version is not one to open.
    localStorage.setItem(`oa-preview-recent-urls:${WS}`, JSON.stringify(['index.html', 'http://localhost:3000/app']))
    expect(newPreviewTarget(WS)).toEqual({ kind: 'url', url: 'http://localhost:3000/app' })
    try {
      chat('see docs/site.html on http://localhost:8080/')
      expect(newPreviewTarget(WS)).toEqual({ kind: 'url', url: 'http://localhost:8080/' })
    } finally {
      useAgentStore.setState({ _workspace: null, leadName: null, agentStreams: {} })
      localStorage.removeItem(`oa-preview-recent-urls:${WS}`)
    }
  })
})
