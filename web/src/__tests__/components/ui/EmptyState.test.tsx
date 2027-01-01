import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { EmptyState } from '@/components/ui/empty-state'

afterEach(cleanup)

describe('EmptyState', () => {
  it('fills its pane and centres, with a heading and no picture', () => {
    const { container } = render(<EmptyState title="No plan yet" body="Ask the agent for one." />)

    expect(screen.getByRole('heading', { level: 2, name: 'No plan yet' })).toBeTruthy()
    expect(screen.getByText('Ask the agent for one.')).toBeTruthy()
    expect(container.firstElementChild?.className).toContain('justify-center')
    expect(container.querySelector('svg')).toBeNull()
  })

  it('inline starts where the rows would, is not a heading and leaves the inset to the caller', () => {
    const { container } = render(<EmptyState inline title="No folders here" className="px-2 py-3" />)

    const root = container.firstElementChild as HTMLElement
    expect(root.getAttribute('data-empty-state')).toBe('inline')
    expect(root.className).toContain('items-start')
    expect(root.className).toContain('px-2 py-3')
    expect(root.className).not.toContain('p-8')
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('puts the body and then the action beneath the title', () => {
    for (const inline of [false, true]) {
      const { unmount } = render(<EmptyState inline={inline} title="No workspaces yet" body="Open a folder." action={<button type="button">Open workspace…</button>} />)
      const title = screen.getByText('No workspaces yet')
      const body = screen.getByText('Open a folder.')
      const action = screen.getByRole('button', { name: 'Open workspace…' })
      expect(title.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(body.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      unmount()
    }
  })
})
