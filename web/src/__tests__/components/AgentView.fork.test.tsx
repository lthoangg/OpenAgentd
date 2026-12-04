/**
 * A forked session starts with a copy of its sender's conversation. The
 * copied rows at the top collapse into one divider that names the sender and
 * the count and opens the sender; a session without copied rows shows none.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { AgentView } from '@/components/AgentView'
import { queryKeys } from '@/queries/keys'
import { useAgentStore } from '@/stores/useAgentStore'
import type { ContentBlock } from '@/api/types'

const SENDER = 'sender-session'
const copied = (n: number) => ({ forked_from: SENDER, forked_rows: n })

const FORKED: ContentBlock[] = [
  { id: 'c1', type: 'user', content: 'copied prompt', extra: copied(1) },
  { id: 'c2', type: 'text', content: 'copied answer', extra: copied(1) },
  { id: 'c3', type: 'user', content: 'copied follow-up', extra: copied(1) },
  { id: 'u1', type: 'user', content: 'own prompt' },
  { id: 'a1', type: 'text', content: 'own answer' },
]

function client(sender: Record<string, unknown> | null = { id: SENDER, title: 'Map the auth code', workspace: '/r/app' }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  if (sender) qc.setQueryData(queryKeys.session.sessions.detail(SENDER), sender)
  return qc
}

function view(blocks: ContentBlock[], qc = client(), onOpenSession?: (id: string, workspace: string) => void) {
  return render(
    <QueryClientProvider client={qc}>
      <AgentView blocks={blocks} currentBlocks={[]} isWorking={false} onOpenSession={onOpenSession} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  useAgentStore.setState({ sessionId: 'session-1' })
})
afterEach(() => {
  cleanup()
  useAgentStore.setState({ sessionId: null, _pendingMessages: [] })
})

describe('AgentView — forked session', () => {
  it('collapses the copied rows into one divider and shows the session’s own messages after it', () => {
    const { container } = view(FORKED)

    const divider = container.querySelector('[data-fork-divider]') as HTMLElement
    expect(divider).not.toBeNull()
    expect(divider.textContent).toContain('Forked from')
    expect(divider.textContent).toContain('Map the auth code')
    expect(divider.textContent).toContain('3 messages')
    expect(container.querySelectorAll('[data-fork-divider]')).toHaveLength(1)
    // The copy itself is not drawn; the session's own rows follow the divider.
    expect(screen.queryByText('copied prompt')).toBeNull()
    expect(screen.queryByText('copied answer')).toBeNull()
    expect(screen.queryByText('copied follow-up')).toBeNull()
    expect(screen.getByText('own prompt')).toBeTruthy()
    expect(screen.getByText('own answer')).toBeTruthy()
    expect(divider.compareDocumentPosition(screen.getByText('own prompt')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('opens the sender’s session, in the workspace it runs in', () => {
    const opened: [string, string][] = []
    view(FORKED, client(), (id, workspace) => opened.push([id, workspace]))

    fireEvent.click(screen.getByRole('button', { name: 'Open the session this was forked from: Map the auth code' }))
    expect(opened).toEqual([[SENDER, '/r/app']])
  })

  it('says "its sender", with no link, when the sender cannot be read', () => {
    const { container } = view(FORKED, client(null), () => {})

    const divider = container.querySelector('[data-fork-divider]') as HTMLElement
    expect(divider.textContent).toContain('Forked from its sender')
    expect(divider.querySelector('button')).toBeNull()
  })

  it('shows the divider for a session that has only its copy so far', () => {
    const { container } = view(FORKED.slice(0, 2))
    expect(container.querySelector('[data-fork-divider]')?.textContent).toContain('2 messages')
  })

  it('draws no divider for a session without copied rows', () => {
    const { container } = view(FORKED.slice(3))
    expect(container.querySelector('[data-fork-divider]')).toBeNull()
    expect(screen.getByText('own prompt')).toBeTruthy()
    expect(screen.queryByText(/Forked from/)).toBeNull()
  })

  it('draws no divider for an empty session', () => {
    const { container } = view([])
    expect(container.querySelector('[data-fork-divider]')).toBeNull()
  })
})
