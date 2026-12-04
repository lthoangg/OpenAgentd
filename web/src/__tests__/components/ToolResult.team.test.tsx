/**
 * Agent rows in a team tool result: each opens the agent's session (in its
 * own workspace), reads its state in words from the live roster over the
 * call's snapshot, and runs a live elapsed timer while it works.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

// The shared clock, stepped by hand: a test ticks it, nothing waits a second.
const listeners = new Set<(now: number) => void>()
mock.module('@/components/ToolCall/liveClock', () => ({
  subscribeLiveClock: (listener: (now: number) => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}))

const { ToolResult } = await import('@/components/ToolResult')
const { useAgentStore } = await import('@/stores/useAgentStore')
const { queryKeys } = await import('@/queries/keys')
const { OPEN_SESSION_EVENT } = await import('@/utils/workspace-messages')
const { formatClock, teamStatusView, parseStartedAt } = await import('@/components/ToolCall/teamStatus')

const SUB = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b'
const opened: unknown[] = []
const onOpen = (event: Event) => opened.push((event as CustomEvent).detail)

beforeEach(() => {
  opened.length = 0
  listeners.clear()
  window.addEventListener(OPEN_SESSION_EVENT, onOpen)
})
afterEach(() => {
  cleanup()
  window.removeEventListener(OPEN_SESSION_EVENT, onOpen)
  useAgentStore.setState({ sessionId: null })
})

const isoAgo = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()
const tick = (offsetSeconds: number) => act(() => { listeners.forEach((listener) => listener(Date.now() + offsetSeconds * 1000)) })

function member(overrides: Record<string, unknown> = {}) {
  return {
    id: 'link-1',
    sender_session_id: 'lead-1',
    session_id: SUB,
    handle: 'agent#1',
    status: 'working',
    detail: null,
    created_at: isoAgo(30),
    updated_at: isoAgo(0),
    running: true,
    title: null,
    workspace: '/r/infra',
    workspace_name: 'infra',
    ...overrides,
  }
}
function roster(client: QueryClient, lead: string, members: Array<Record<string, unknown>>) {
  client.setQueryData(queryKeys.session.team(lead), { team: members })
}
function withClient(client: QueryClient, ui: ReactNode) {
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

describe('status words and clock', () => {
  /** One row per link state in ``BY_STATE``: its word and tone. */
  const LINK_STATES: [state: string, label: string, tone: string][] = [
    ['working', 'Running', 'info'],
    ['stalled', 'Stalled', 'warning'],
    ['notified', 'Failed', 'error'],
    ['answered', 'Done', 'neutral'],
    ['stopped', 'Stopped', 'neutral'],
    ['handed_off', 'Handed off', 'neutral'],
  ]

  it.each(LINK_STATES)('reads the link state %s as %s', (state, label) => {
    expect(teamStatusView(state)?.label).toBe(label)
    // A turn that runs in the session reads Running whatever the link says
    // (a person may chat in a delegated session directly).
    expect(teamStatusView(state, { running: true })).toMatchObject({ label: 'Running', running: true })
    // An open question needs the user whatever the state says.
    expect(teamStatusView(state, { needsInput: true })?.label).toBe('Needs you')
  })

  it.each(LINK_STATES)('gives %s the tone of its word', (state, _label, tone) => {
    expect(teamStatusView(state)?.tone).toBe(tone)
  })

  it('reads the words from before the merge, keeps an unknown state as it is, and shows nothing for none', () => {
    expect(teamStatusView('completed')?.label).toBe('Done')
    expect(teamStatusView('spawned')?.label).toBe('Running')
    expect(teamStatusView('waiting_lead')?.label).toBe('Needs you')
    expect(teamStatusView('hibernating')).toMatchObject({ label: 'hibernating', tone: 'neutral', running: false })
    expect(teamStatusView('hibernating', { running: true })?.label).toBe('Running')
    expect(teamStatusView(null)).toBeNull()
    expect(teamStatusView(null, { running: true })?.label).toBe('Running')
  })

  it('formats mm:ss, with hours past the hour, and never negative', () => {
    expect(formatClock(0)).toBe('00:00')
    expect(formatClock(7_400)).toBe('00:07')
    expect(formatClock(65_000)).toBe('01:05')
    expect(formatClock(12 * 60_000 + 3_000)).toBe('12:03')
    expect(formatClock(3_600_000 + 2 * 60_000 + 9_000)).toBe('1:02:09')
    expect(formatClock(-5_000)).toBe('00:00')
    expect(parseStartedAt('2026-07-01T00:00:00+00:00')).toBe(Date.parse('2026-07-01T00:00:00Z'))
    expect(parseStartedAt('nope')).toBeNull()
    expect(parseStartedAt(undefined)).toBeNull()
  })
})

describe('agent rows with the live roster', () => {
  it("learn an agent's session, workspace and current state from the roster, over the call's snapshot", () => {
    const qc = newClient()
    useAgentStore.setState({ sessionId: 'lead-1' })
    roster(qc, 'lead-1', [member()])
    // The result said stopped (when the call ran); the roster says it works again.
    withClient(qc, <ToolResult toolName="team" result="agent#1 stopped. It sends no report." />)

    const row = screen.getByRole('button', { name: 'Open agent#1 session, Running' })
    expect(row.querySelector('[data-subagent-elapsed]')?.textContent).toBe('00:30')
    fireEvent.click(row)
    // Its own workspace, which may not be the open session's.
    expect(opened).toEqual([{ sessionId: SUB, workspace: '/r/infra' }])
  })

  it('count up while running and stop counting once it is done', () => {
    const qc = newClient()
    useAgentStore.setState({ sessionId: 'lead-1' })
    roster(qc, 'lead-1', [member()])
    withClient(qc, <ToolResult toolName="team" result="Message delivered to agent#1; it is working on it." />)
    tick(5)
    expect(document.querySelector('[data-subagent-elapsed]')?.textContent).toBe('00:35')
    cleanup()

    const done = newClient()
    roster(done, 'lead-1', [member({ status: 'answered', running: false })])
    withClient(done, <ToolResult toolName="team" result="Message delivered to agent#1; it is working on it." />)
    expect(screen.getByRole('button', { name: 'Open agent#1 session, Done' })).toBeTruthy()
    expect(document.querySelector('[data-subagent-elapsed]')).toBeNull()
  })

  it('find the agent by the session the result names, and show the handle the roster knows it by', () => {
    const qc = newClient()
    useAgentStore.setState({ sessionId: 'lead-1' })
    roster(qc, 'lead-1', [member({ handle: 'agent#2', status: 'stalled', running: false })])
    withClient(qc, <ToolResult toolName="team" result={`Message delivered to agent#1 (session ${SUB}).`} />)
    expect(screen.getByRole('button', { name: 'Open agent#2 session, Stalled' })).toBeTruthy()
  })

  it('fall back to the call\'s own words without a roster', () => {
    const qc = newClient()
    useAgentStore.setState({ sessionId: 'lead-with-no-roster' })
    withClient(qc, <ToolResult toolName="team" result={`agent#1 started in 'infra' (/r/infra), session ${SUB}. Its answer arrives as a message…`} />)
    expect(screen.getByText('Running')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Open agent#1/ }))
    expect(opened).toEqual([{ sessionId: SUB, workspace: '/r/infra' }])
  })

  it('show a row without a link where nothing knows the session', () => {
    render(<ToolResult toolName="team" result="agent#1 stopped. It sends no report." />)
    expect(screen.getByText('Stopped')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Open agent#1/ })).toBeNull()
  })

  it('show a list row per agent, each with its live state and its link', () => {
    const qc = newClient()
    useAgentStore.setState({ sessionId: 'lead-1' })
    roster(qc, 'lead-1', [member({ status: 'answered', running: false })])
    const list = `Your team (handle in workspace: status):\n- agent#1 in 'infra': working; session ${SUB}`
    withClient(qc, <ToolResult toolName="team" result={list} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open agent#1 session, Done' }))
    expect(opened).toEqual([{ sessionId: SUB, workspace: '/r/infra' }])
  })

  it('read a list saved with the old format, which put the profile after the handle', () => {
    const qc = newClient()
    useAgentStore.setState({ sessionId: 'lead-1' })
    roster(qc, 'lead-1', [member({ handle: 'researcher#1', status: 'answered', running: false })])
    const list = `Your team (handle (profile) in workspace: status):\n- researcher#1 (researcher) in 'infra': working; session ${SUB}`
    withClient(qc, <ToolResult toolName="team" result={list} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open researcher#1 session, Done' }))
    expect(opened).toEqual([{ sessionId: SUB, workspace: '/r/infra' }])
  })
})
