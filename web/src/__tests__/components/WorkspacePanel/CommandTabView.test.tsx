/**
 * A command tab: read like a shell — the command on a `$ ` line, then its
 * output as it comes in — with its state and Stop, after which the tab shows
 * how it ended.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { CommandOutputResponse } from '@/api/types'
import { CommandTabView, commandEndView } from '@/components/WorkspacePanel/CommandTabView'

const realFetch = globalThis.fetch
let requests: string[] = []
let stopped = false
let description = 'Dev server'

const running = (text: string, next: number): CommandOutputResponse => ({
  number: 2, command: 'make dev', description, started_at: Math.floor(Date.now() / 1000) - 5, waited: false, running: true, outcome: null,
  output: { text, from: 0, next, size: next, earlier_hidden: false, reset: false },
})

beforeEach(() => {
  requests = []
  stopped = false
  description = 'Dev server'
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    requests.push(`${init?.method ?? 'GET'} ${url.replace(/^.*\/api/, '')}`)
    if (url.endsWith('/stop')) {
      stopped = true
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    if (url.includes('/waiting')) return Promise.resolve(new Response(JSON.stringify({ items: [] })))
    const body: CommandOutputResponse = stopped
      ? { ...running('', 16), running: false, outcome: { end: 'stopped_by_user', exit_code: null, signal: 15, ran_seconds: 9 }, output: { text: 'bye\n', from: 12, next: 16, size: 16, earlier_hidden: false, reset: false } }
      : running('listening :5173\n', 12)
    return Promise.resolve(new Response(JSON.stringify(body)))
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  cleanup()
})

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><CommandTabView sessionId="s1" number={2} title="Dev server" workspace="/w" active /></QueryClientProvider>)
}

const outputText = () => document.querySelector('[data-command-text]')?.textContent
const toolbarText = () => document.querySelector('[data-command-tab] > div')?.textContent

describe('CommandTabView', () => {
  it('shows a running command by its name, with its output and Stop', async () => {
    renderTab()
    await waitFor(() => expect(outputText()).toBe('listening :5173\n'))
    expect(screen.getByText('Dev server')).toBeTruthy()
    expect(screen.getByText('Running')).toBeTruthy()
    expect(document.querySelector('[data-command-tab]')?.textContent).toMatch(/Command 2 · (\d+m )?\d+s/)
    expect(requests[0]).toBe('GET /agent/sessions/s1/commands/2/output')
  })

  it('prints the command above its output, as a shell does, and not in the toolbar', async () => {
    renderTab()
    await waitFor(() => expect(outputText()).toBe('listening :5173\n'))
    expect(document.querySelector('[data-command-line]')?.textContent).toBe('$ make dev')
    expect(document.querySelector('[data-command-output]')?.textContent).toBe('$ make devlistening :5173\n')
    expect(toolbarText()).not.toContain('make dev')
  })

  it('names nothing in the toolbar for a command the agent gave no description', async () => {
    description = ''
    renderTab()
    await waitFor(() => expect(outputText()).toBe('listening :5173\n'))
    expect(screen.queryByText('Dev server')).toBeNull()
    // The toolbar opens on the command's number, with no name before it.
    expect(toolbarText()).toMatch(/^Command 2 · (\d+m )?\d+s/)
    expect(document.querySelector('[data-command-line]')?.textContent).toBe('$ make dev')
  })

  it('stops the command and then shows how it ended, with the rest of its output', async () => {
    renderTab()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop command 2' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Stop command 2' }))
    await waitFor(() => expect(screen.getByText('stopped')).toBeTruthy())
    expect(requests).toContain('POST /agent/sessions/s1/commands/2/stop')
    expect(requests).toContain('GET /agent/sessions/s1/commands/2/output?from=12')
    expect(outputText()).toBe('listening :5173\nbye\n')
    expect(screen.queryByRole('button', { name: 'Stop command 2' })).toBeNull()
    expect(document.querySelector('[data-command-tab]')?.textContent).toContain('ran 9s')
  })
})

describe('commandEndView', () => {
  it('reads an end as a terminal does', () => {
    expect(commandEndView({ end: 'exited', exit_code: 0, signal: null, ran_seconds: 1 })).toEqual({ text: 'exit 0', tone: 'success' })
    expect(commandEndView({ end: 'exited', exit_code: 2, signal: null, ran_seconds: 1 })).toEqual({ text: 'exit 2', tone: 'error' })
    expect(commandEndView({ end: 'timed_out', exit_code: null, signal: 9, ran_seconds: 1 }).text).toBe('timed out')
    expect(commandEndView({ end: 'cut_off', exit_code: null, signal: null, ran_seconds: null }).text).toBe('lost on restart')
    expect(commandEndView({ end: 'stopped_by_agent', exit_code: null, signal: 15, ran_seconds: 1 })).toEqual({ text: 'stopped', tone: 'neutral' })
  })
})
