/**
 * A sent long paste shows as a card under the prompt: closed to its size and
 * first line, opened in place to the whole text with Copy.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { PastedTextCard } from '@/components/composer/PastedTextViews'
import { composeMessageBlocks, messagePlainText, splitMessageBlocks } from '@/components/InputComposer/blocks'
import type { PlanCommentsBlock } from '@/components/PlanReview/plan-comments-block'

afterEach(cleanup)

const text = ['first line', '', '', '', 'after three blank lines', ...Array.from({ length: 40 }, (_, i) => `row ${i}`)].join('\n')

describe('PastedTextCard', () => {
  it('shows the size and first line closed, and the whole text with Copy when opened', () => {
    render(<PastedTextCard paste={{ text }} />)
    const toggle = screen.getByRole('button', { name: /Pasted text · 45 lines/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('first line')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(/after three blank lines/).textContent).toBe(text)
    expect(screen.getByRole('button', { name: 'Copy pasted text' })).toBeTruthy()
  })
})

describe('message blocks with a paste', () => {
  it('keeps blank lines inside a paste when design feedback or plan comments sit beside it', () => {
    const planComments: PlanCommentsBlock = { path: 'plan.md', revision: 2, comments: [{ quote: 'Step 1', text: 'shorter' }] }
    const message = composeMessageBlocks('look', [], planComments, [{ text }])
    const split = splitMessageBlocks(message)
    expect(split.pastedTexts).toEqual([{ text }])
    expect(split.text).toBe('look')
  })

  it('summarises a paste in one line on plain-text surfaces (the queue, the undo notice)', () => {
    expect(messagePlainText(composeMessageBlocks('why?', [], null, [{ text }]))).toBe('why?\n[Pasted text · 45 lines]')
  })
})
