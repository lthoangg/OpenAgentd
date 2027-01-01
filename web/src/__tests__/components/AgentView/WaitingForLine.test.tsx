/**
 * The line at a transcript's live end while work is still coming back to it:
 * how many sessions it waits for, and a list (a popover on desktop) that
 * opens each one.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { WaitingItem } from '@/api/types'
import { WaitingForLine } from '@/components/AgentView/WaitingForLine'
import { OpenCommandContext } from '@/components/AgentView/open-command-context'
import { queryKeys } from '@/queries'
import { OPEN_SESSION_EVENT, type OpenSessionRequest } from '@/utils/workspace-messages'

afterEach(cleanup)

const WORKER: WaitingItem = { kind: 'session', session_id: 'sub-1', title: 'Port the settings tests', label: 'worker#1', workspace: '/repo', state: 'working' }
const EXPLORER: WaitingItem = { kind: 'session', session_id: 'sub-2', title: 'Map the retry paths', label: 'explorer#1', workspace: '/repo', state: 'working' }
const CLOUD: WaitingItem = { kind: 'session', session_id: 'other-1', title: 'Add the offer route', label: 'code#1', workspace: '/r/agentd-cloud', state: 'needs_input' }
const IDLE: WaitingItem = { kind: 'session', session_id: 'sub-3', title: 'Finished the audit', label: 'explorer#2', workspace: '/repo', state: 'idle' }
const startedAgo = (seconds: number) => Math.floor(Date.now() / 1000) - seconds
const BUILD: WaitingItem = { kind: 'command', session_id: 'lead-1', number: 3, title: 'Run the backend check', label: 'make verify-backend', workspace: '', state: 'working', waited: true, started_at: startedAgo(134) }
const SERVER: WaitingItem = { kind: 'command', session_id: 'lead-1', number: 2, title: null, label: 'make dev', workspace: '', state: 'working', waited: false, started_at: startedAgo(720) }

function renderLine(items: WaitingItem[] | undefined, sessionId = 'lead-1', openCommand: ((number: number, title: string) => void) | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  if (items) client.setQueryData(queryKeys.session.waiting(sessionId), { items })
  const view = render(<QueryClientProvider client={client}><OpenCommandContext.Provider value={openCommand}><WaitingForLine sessionId={sessionId} /></OpenCommandContext.Provider></QueryClientProvider>)
  return { client, view }
}

const line = () => screen.queryByRole('button', { name: /^Waiting for/ })
const list = () => screen.queryByRole('dialog', { name: 'Waiting for' })

describe('WaitingForLine', () => {
  it('counts every session it handed work to, in any workspace, and says how many need you', () => {
    renderLine([WORKER, EXPLORER, CLOUD])
    expect(line()?.textContent).toBe('Waiting for 3 sessions, 1 needs you')
  })

  it('names the one session it waits for, and says when it needs you', () => {
    renderLine([WORKER])
    expect(line()?.textContent).toBe('Waiting for Port the settings tests')
    cleanup()
    renderLine([CLOUD])
    expect(line()?.textContent).toBe('Waiting for Add the offer route, needs you')
  })

  it('names the one command it waits for, with its running time, and not the server beside it', () => {
    renderLine([BUILD, SERVER])
    expect(line()?.textContent).toMatch(/^Waiting for Run the backend check, 2m 1\ds$/)
  })

  it('shows nothing when the session waits for nothing', () => {
    renderLine([])
    expect(line()).toBeNull()
  })

  it('lists each session with its handle and state', () => {
    renderLine([WORKER, CLOUD])
    fireEvent.click(line()!)
    const rows = within(list()!).getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Port the settings testsworker#1Running',
      'Add the offer routecode#1Needs you',
    ])
    // Running wears the live mark, not a spinner chip; Needs you keeps its chip.
    expect(rows[0].querySelector('[data-live-mark]')).not.toBeNull()
    expect(rows[0].querySelector('[data-slot="chip"]')).toBeNull()
    expect(rows[1].querySelector('[data-live-mark]')).toBeNull()
    expect(rows[1].querySelector('[data-slot="chip"]')).not.toBeNull()
  })

  it('names a team agent by its task, since its title is only its handle', () => {
    const agents: WaitingItem[] = [1, 2, 3].map((n) => ({ kind: 'session', session_id: `agent-${n}`, title: `agent#${n}`, label: `agent#${n}`, task: `Review lane ${n}: check the diff and report findings`, workspace: '/repo', state: 'working' }))
    renderLine([...agents, { ...WORKER, session_id: 'agent-4', title: 'agent#4', label: 'agent#4', task: null }])
    fireEvent.click(line()!)
    const rows = within(list()!).getAllByRole('button')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Review lane 1: check the diff and report findingsagent#1Running',
      'Review lane 2: check the diff and report findingsagent#2Running',
      'Review lane 3: check the diff and report findingsagent#3Running',
      // No task known and no title of its own: it says so, once.
      'Untitled sessionagent#4Running',
    ])
  })

  it('keeps a delegate\'s own title over its task', () => {
    renderLine([{ ...WORKER, task: 'Port the tests in web/src/settings' }])
    fireEvent.click(line()!)
    expect(within(list()!).getAllByRole('button')[0].textContent).toBe('Port the settings testsworker#1Running')
  })

  it('leaves idle sessions out of the count and the list', () => {
    renderLine([WORKER, IDLE, CLOUD])
    expect(line()?.textContent).toBe('Waiting for 2 sessions, 1 needs you')
    fireEvent.click(line()!)
    expect(list()?.textContent).not.toContain('Finished the audit')
  })

  it('shows nothing when every awaited session is idle', () => {
    renderLine([IDLE])
    expect(line()).toBeNull()
  })

  it('drops a session from the open list once it goes idle', async () => {
    const { client } = renderLine([WORKER, EXPLORER])
    fireEvent.click(line()!)
    act(() => client.setQueryData(queryKeys.session.waiting('lead-1'), { items: [WORKER, { ...EXPLORER, state: 'idle' }] }))
    await waitFor(() => expect(line()?.textContent).toBe('Waiting for Port the settings tests'))
    expect(within(list()!).getAllByRole('button').map((row) => row.textContent)).toEqual(['Port the settings testsworker#1Running'])
  })

  it('opens the list in a popover outside the transcript, and closes it on Escape', async () => {
    renderLine([WORKER, CLOUD])
    expect(line()?.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(line()!)
    expect(line()?.getAttribute('aria-expanded')).toBe('true')
    // The list floats in a portal: nothing is added to the transcript.
    expect(list() !== null).toBe(true)
    expect(document.querySelector('[data-waiting-for]')?.contains(list())).toBe(false)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(line()?.getAttribute('aria-expanded')).toBe('false'))
  })

  it('opens each session in the workspace it runs in', () => {
    const opened: OpenSessionRequest[] = []
    const listen = (event: Event) => opened.push((event as CustomEvent<OpenSessionRequest>).detail)
    window.addEventListener(OPEN_SESSION_EVENT, listen)
    try {
      renderLine([WORKER, CLOUD])
      fireEvent.click(line()!)
      fireEvent.click(screen.getByRole('button', { name: /Port the settings tests/ }))
      // Opening one closes the list.
      expect(line()?.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(line()!)
      fireEvent.click(screen.getByRole('button', { name: /Add the offer route/ }))
    } finally {
      window.removeEventListener(OPEN_SESSION_EVENT, listen)
    }
    expect(opened).toEqual([
      { sessionId: 'sub-1', workspace: '/repo' },
      { sessionId: 'other-1', workspace: '/r/agentd-cloud' },
    ])
  })

  it('names a session that has no title yet', () => {
    renderLine([{ ...CLOUD, title: null, state: 'working' }])
    expect(line()?.textContent).toBe('Waiting for Untitled session')
    fireEvent.click(line()!)
    expect(within(list()!).getByRole('button', { name: /Untitled session/ }).textContent).toBe('Untitled sessioncode#1Running')
  })

  it('counts a background command the session waits for beside its sessions', () => {
    renderLine([WORKER, BUILD, SERVER])
    expect(line()?.textContent).toBe('Waiting for 1 session and 1 command')
    // Something is coming back: the live mark, as a running step has.
    expect(line()?.querySelector('[data-live-mark]')).not.toBeNull()
  })

  it('does not say it waits for a server: it only says it runs', () => {
    renderLine([SERVER])
    expect(line()).toBeNull()
    const running = screen.getByRole('button', { name: /^1 command running/ })
    // No live mark: nothing is coming back.
    expect(running.querySelector('[data-live-mark]')).toBeNull()
    fireEvent.click(running)
    expect(screen.getByRole('dialog', { name: 'Running commands' }).textContent).toMatch(/^make devCommand 2, 12m \ds, keeps runningStop$/)
  })

  it('lists a command by what the agent called it, with how long it has run', () => {
    renderLine([BUILD, SERVER])
    fireEvent.click(line()!)
    const rows = Array.from(list()!.querySelectorAll('li')).map((row) => row.textContent)
    expect(rows[0]).toMatch(/^Run the backend checkCommand 3, 2m 1\dsRunningStop$/)
    expect(rows[1]).toMatch(/^make devCommand 2, 12m \ds, keeps runningStop$/)
    const [awaited, server] = Array.from(list()!.querySelectorAll('li'))
    expect(awaited.querySelector('[data-live-mark]')).not.toBeNull()
    expect(server.querySelector('[data-live-mark]')).toBeNull()
  })

  it('stops a command from its row and reads the list again', async () => {
    const requests: string[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(`${init?.method ?? 'GET'} ${String(input)}`)
      const body = String(input).endsWith('/waiting') ? JSON.stringify({ items: [SERVER] }) : null
      return Promise.resolve(new Response(body, { status: body ? 200 : 204 }))
    }) as typeof fetch
    try {
      renderLine([BUILD, SERVER])
      fireEvent.click(line()!)
      fireEvent.click(screen.getByRole('button', { name: 'Stop command 3' }))
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop command 3' })).toBeNull())
      expect(requests).toEqual(['POST /api/agent/sessions/lead-1/commands/3/stop', 'GET /api/agent/sessions/lead-1/waiting'])
      // Only the server is left, so the line no longer says it waits.
      expect(screen.getByRole('button', { name: /^1 command running/ })).toBeTruthy()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('opens a command\'s output from its row and closes the list', async () => {
    const opened: [number, string][] = []
    renderLine([BUILD, SERVER], 'lead-1', (number, title) => opened.push([number, title]))
    fireEvent.click(line()!)
    fireEvent.click(screen.getByRole('button', { name: 'Show output of command 3: Run the backend check' }))
    fireEvent.click(screen.getByRole('button', { name: /^Waiting for/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Show output of command 2: make dev' }))
    expect(opened).toEqual([[3, 'Run the backend check'], [2, 'make dev']])
    await waitFor(() => expect(list()).toBeNull())
  })

  it('offers nothing to open where no dock can show the output', () => {
    renderLine([BUILD])
    fireEvent.click(line()!)
    expect(screen.queryByRole('button', { name: /^Show output of command/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Stop command 3' })).toBeTruthy()
  })
})
