/**
 * URLs in your own message act like the agent's links: a local page opens in
 * Preview, a public one in a browser tab, and trailing punctuation stays text.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { UserBubble } from '@/components/AgentView/UserBubble'
import { FileRefContext, type FileRefOpener } from '@/components/FileRefLink'

afterEach(cleanup)

function renderBubble(content: string, opener: Partial<FileRefOpener> = {}) {
  const value: FileRefOpener = { canOpen: () => true, open: () => {}, ...opener }
  return render(
    <FileRefContext.Provider value={value}>
      <UserBubble content={content} />
    </FileRefContext.Provider>,
  )
}

describe('links in a user bubble', () => {
  it('opens a localhost URL in Preview, without the sentence period', () => {
    const openPreview = mock(() => {})
    renderBubble('Check http://localhost:3000.', { openPreview })
    const link = screen.getByRole('link', { name: 'http://localhost:3000' })
    expect(fireEvent.click(link)).toBe(false)
    expect(openPreview).toHaveBeenCalledWith({ kind: 'url', url: 'http://localhost:3000' })
  })

  it('opens a public URL in a browser tab', () => {
    renderBubble('Read https://example.com/docs, please')
    const link = screen.getByRole('link', { name: 'https://example.com/docs' })
    expect(link.getAttribute('href')).toBe('https://example.com/docs')
    expect(link.getAttribute('target')).toBe('_blank')
  })
})
