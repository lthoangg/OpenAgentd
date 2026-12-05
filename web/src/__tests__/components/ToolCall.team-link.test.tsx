/**
 * A ``team`` call that started or messaged an agent shows that agent in the
 * call's own row, without opening the details: its state in words and one
 * tap to its session (no row of its own under the call). The backend answers
 * in plain text, so the handle comes from there and where the agent is now
 * (its session, workspace and state) comes from the live roster. An agent
 * started in another workspace opens in that workspace.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { ToolCall } from '@/components/ToolCall'
import { useAgentStore } from '@/stores/useAgentStore'
import { queryKeys } from '@/queries/keys'
import { OPEN_SESSION_EVENT } from '@/utils/workspace-messages'

const SUB = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
const SEND_ARGS = JSON.stringify({ message: 'List the files' })
const STARTED = `agent#1 started in 'app' (/r/app), session ${SUB}. Its answer arrives as a message when it finishes.`
const STARTED_ELSEWHERE = `code#1 started in 'infra' (/r/infra), session ${SUB}. Its answer arrives as a message when it finishes.`
const opened: unknown[] = []
const onOpen = (event: Event) => opened.push((event as CustomEvent).detail)

function member(overrides: Record<string, unknown> = {}) {
  return {
    id: 'link-1',
    sender_session_id: 'lead-1',
    session_id: SUB,
    handle: 'agent#1',
    status: 'answered',
    detail: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    running: false,
    title: null,
    workspace: '/r/app',
    workspace_name: 'app',
    ...overrides,
  }
}

function renderWithRoster(ui: React.ReactNode, members: Array<Record<string, unknown>> | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  useAgentStore.setState({ sessionId: 'lead-1' })
  if (members) client.setQueryData(queryKeys.session.team('lead-1'), { team: members })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

beforeEach(() => {
  opened.length = 0
  window.addEventListener(OPEN_SESSION_EVENT, onOpen)
})
afterEach(() => {
  cleanup()
  window.removeEventListener(OPEN_SESSION_EVENT, onOpen)
  useAgentStore.setState({ sessionId: null })
})

describe("a team call's agent link", () => {
  it('shows the started agent in the closed call and opens its session in one click', () => {
    renderWithRoster(<ToolCall name="team" args={SEND_ARGS} done result={STARTED} />, [member()])

    const row = screen.getByRole('button', { name: /Expand team details/ })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Open agent#1 session, Done' }))
    expect(opened).toEqual([{ sessionId: SUB, workspace: '/r/app' }])
    // The chip sits in the row line; a tap on it opens the session and leaves the row shut.
    const chip = row.querySelector('[data-row-link]') as HTMLElement
    expect(chip.textContent).toContain('Done')
    fireEvent.click(chip)
    expect(opened).toHaveLength(2)
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[data-subagent-row]')).toBeNull()
  })

  it('names the agent a message went to, and reads a running turn as Running', () => {
    renderWithRoster(
      <ToolCall
        name="team"
        args={JSON.stringify({ target: 'agent#1', message: 'Only src/' })}
        done
        result="Message delivered to agent#1; it is working on it."
      />,
      [member({ status: 'working', running: true })],
    )
    expect(screen.getByRole('button', { name: 'Open agent#1 session, Running' })).toBeTruthy()
  })

  it('reads a running turn as Running even after the link failed (the user chats in it)', () => {
    renderWithRoster(
      <ToolCall
        name="team"
        args={JSON.stringify({ target: 'agent#1', message: 'Only src/' })}
        done
        result="Message delivered to agent#1; it is working on it."
      />,
      [member({ status: 'notified', running: true })],
    )
    expect(screen.getByRole('button', { name: 'Open agent#1 session, Running' })).toBeTruthy()
  })

  it('finds an agent by the session its answer names, and shows the handle the roster knows it by', () => {
    renderWithRoster(
      <ToolCall
        name="team"
        args={JSON.stringify({ target: SUB, message: 'Only src/' })}
        done
        result={`Message delivered to agent#7 (session ${SUB}).`}
      />,
      [member({ handle: 'agent#9', status: 'working', running: true })],
    )
    expect(screen.getByRole('button', { name: 'Open agent#9 session, Running' })).toBeTruthy()
  })

  it('opens an agent started in another workspace in that workspace, before the roster knows it', () => {
    renderWithRoster(<ToolCall name="team" args={JSON.stringify({ workspace: 'infra', message: 'Add a queue' })} done result={STARTED_ELSEWHERE} />, null)
    fireEvent.click(screen.getByRole('button', { name: 'Open in infra' }))
    expect(opened).toEqual([{ sessionId: SUB, workspace: '/r/infra' }])
    // Its chip is in the row line too: a tap opens it and the row stays shut.
    const row = screen.getByRole('button', { name: /Expand team details/ })
    fireEvent.click(row.querySelector('[data-row-link]') as HTMLElement)
    expect(opened).toHaveLength(2)
    expect(row.getAttribute('aria-expanded')).toBe('false')
  })

  it("opens a delegate in the workspace the roster says it runs in", () => {
    renderWithRoster(<ToolCall name="team" args={JSON.stringify({ workspace: 'infra', message: 'x' })} done result={STARTED_ELSEWHERE} />, [
      member({ handle: 'agent#2', workspace: '/r/infra', workspace_name: 'infra', running: true, status: 'working' }),
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Open agent#2 session, Running' }))
    expect(opened).toEqual([{ sessionId: SUB, workspace: '/r/infra' }])
  })

  it('shows the worktree a send created', () => {
    const text = `code#1 started in 'auth' (/d/worktrees/app-1/auth), session ${SUB}. Created worktree 'auth' on branch oad/auth. Its answer arrives as a message when it finishes.`
    renderWithRoster(<ToolCall name="team" args={JSON.stringify({ worktree: 'auth', message: 'x' })} done result={text} />, null)
    expect(document.querySelector('[data-created-worktree]')?.textContent).toBe('Created worktree auth on oad/auth')
    expect(screen.getByRole('button', { name: 'Open in auth' })).toBeTruthy()
  })

  it('offers the link under the former tool names as well', () => {
    const text = `Sent to 'infra' (/r/infra) — new session ${SUB} started.`
    for (const name of ['workspace', 'send_to_workspace']) {
      renderWithRoster(<ToolCall name={name} args={JSON.stringify({ workspace: 'infra', message: 'x' })} done result={text} />, null)
      fireEvent.click(screen.getByRole('button', { name: 'Open in infra' }))
      cleanup()
    }
    expect(opened).toEqual([{ sessionId: SUB, workspace: '/r/infra' }, { sessionId: SUB, workspace: '/r/infra' }])
  })

  it("offers nothing to open until something knows the agent's session", () => {
    renderWithRoster(
      <ToolCall name="team" args={JSON.stringify({ target: 'agent#1', message: 'x' })} done result="Message delivered to agent#1; it is working on it." />,
      null,
    )
    expect(screen.queryByRole('button', { name: /Open agent#1/ })).toBeNull()
    expect(document.querySelector('[data-row-link]')).toBeNull()
  })

  it('shows nothing for a failed call, a running call or a list', () => {
    renderWithRoster(
      <>
        <ToolCall name="team" args={SEND_ARGS} done result="Error: no agent named 'x'." />
        <ToolCall name="team" args={SEND_ARGS} />
        <ToolCall name="team" args={JSON.stringify({ action: 'list' })} done result="No agent works for this session yet." />
        <ToolCall name="ask_lead" args={JSON.stringify({ question: 'Which?' })} done result="Use JWT." />
      </>,
      [],
    )
    expect(document.querySelector('[data-row-link]')).toBeNull()
  })
})
