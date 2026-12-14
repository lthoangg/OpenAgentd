/**
 * A sent paste's card stays open when the transcript remounts its bubble:
 * the row is keyed by the message id, and that id changes from the
 * optimistic `user-<time>` to the server's once the send is accepted, which
 * on a slow link is after the person has tapped the card.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { UserBubble } from '@/components/AgentView/UserBubble'

afterEach(cleanup)

const paste = Array.from({ length: 40 }, (_, i) => `row ${i}`).join('\n')
const content = `why?\n\n<pasted-text lines="40" chars="${paste.length}">\n${paste}\n</pasted-text>`

describe('a paste card in a user bubble', () => {
  it('stays open when the bubble remounts under the server id', async () => {
    const timestamp = new Date('2026-12-14T09:12:00Z')
    const { rerender } = render(<UserBubble key="user-1797270449086" content={content} timestamp={timestamp} />)
    fireEvent.click(await screen.findByRole('button', { name: /Pasted text · 40 lines/ }))
    expect(screen.getByRole('button', { name: /Pasted text · 40 lines/ }).getAttribute('aria-expanded')).toBe('true')

    rerender(<UserBubble key="01a275aa-ac31-77b6-b7fc-1cbc8d8f50fa" content={content} timestamp={timestamp} />)
    const card = await screen.findByRole('button', { name: /Pasted text · 40 lines/ })
    expect(card.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Copy pasted text' })).toBeTruthy()
  })

  it('opens closed in another message with the same paste', async () => {
    render(<UserBubble content={content} timestamp={new Date('2026-12-14T09:13:00Z')} />)
    const card = await screen.findByRole('button', { name: /Pasted text · 40 lines/ })
    expect(card.getAttribute('aria-expanded')).toBe('false')
  })
})
