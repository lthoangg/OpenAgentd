import { afterEach, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { AssistantTurn } from '@/components/AssistantTurnFooter'
import { MarkdownBlock } from '@/utils/markdown'
import type { ContentBlock } from '@/api/types'

afterEach(cleanup)
const json = JSON.stringify({ v: 1, kind: 'sources', title: 'Research', sources: [{ title: 'Spec', url: 'https://example.org/' }] })
const content = `Answer first.\n\n\`\`\`oad-ui\n${json}\n\`\`\``
const block: ContentBlock = { type: 'text', id: 'reply', content }

it('waits for the whole turn even when its first chunk settled', async () => {
  const view = (blocks: ContentBlock[], open = false) => (
    <AssistantTurn blocks={blocks} startIndex={0} totalBlocks={blocks.length} finalizedCount={blocks.length}
      isWorking={false} isTurnOpen={open} isTrailingTurn
      renderBlock={({ block: b, richReply }) => b.type === 'text' && <MarkdownBlock richReply={richReply} content={b.content} />} />
  )
  const { rerender } = render(view([block]))
  await screen.findByRole('heading', { name: 'Research' })
  for (const next of [view([block], true), view([{ ...block, turnInterrupted: true }]),
    view([block, { id: 'failure', type: 'provider_status', content: 'failed', extra: { status: 'error' } }])]) {
    rerender(next)
    expect(document.querySelector('pre')?.textContent).toContain(json)
  }
})

it('never opts in ordinary Markdown, links-as-text, quotes, open fences or invalid JSON', async () => {
  const { rerender } = render(<MarkdownBlock content={content} richReply />)
  await screen.findByRole('heading', { name: 'Research' })
  for (const next of [<MarkdownBlock key="plain" content={content} />, <MarkdownBlock key="links" richReply content={content} linksAsText />,
    <MarkdownBlock key="quote" richReply content={content.replace(/^/gm, '> ')} />, <MarkdownBlock key="open" richReply content={content.slice(0,-3)} />,
    <MarkdownBlock key="bad" richReply content={content.replace(json,'oops')} />]) {
    rerender(next)
    expect(document.querySelector('pre')).toBeTruthy()
    expect(screen.queryByRole('heading')).toBeNull()
  }
})

it('waits past settled streaming chunks, then activates exactly once', async () => {
  const long = content + '\n\n' + 'Still explaining.\n\n'.repeat(100)
  const { rerender } = render(<MarkdownBlock richReply content={long} isStreaming />)
  expect(document.querySelector('pre')?.textContent).toContain(json)
  rerender(<MarkdownBlock richReply content={long} />)
  expect(await screen.findAllByRole('heading', { name: 'Research' })).toHaveLength(1)
})
