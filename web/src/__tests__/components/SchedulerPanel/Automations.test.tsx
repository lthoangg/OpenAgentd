/**
 * The Automations tab (gallery page 8): "Automations" in every name, a New
 * button in words, the computer it runs on, the ask-in-chat hint at the end
 * of the list, recoverable empty and error states, and a crossfade between
 * the list, an automation and the form.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SchedulerDockView } from '@/components/SchedulerPanel/SchedulerDockView'
import { SCHEDULE_TAB, dockTabLabel } from '@/components/WorkspacePanel/dock-tabs'
import { dockOpenItems } from '@/components/WorkspacePanel/DockLauncher'
import '@testing-library/jest-dom'

const originalFetch = globalThis.fetch

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

const task = {
  id: 't1', slug: 'nightly-tests', name: 'Nightly tests', workspace: '/repo/storefront', schedule_type: 'cron',
  at_datetime: null, every_seconds: null, cron_expression: '0 2 * * *', timezone: 'UTC', prompt: 'Run the tests',
  session_id: null, enabled: true, status: 'pending', run_count: 3, max_runs: null, last_run_at: null,
  last_error: null, next_fire_at: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}

function serve(tasks: unknown[] | 'error') {
  globalThis.fetch = mock(async (...args: unknown[]) => {
    const url = String(args[0])
    if (url.includes('/scheduler')) {
      return tasks === 'error'
        ? new Response('nope', { status: 500 })
        : new Response(JSON.stringify({ tasks }), { status: 200 })
    }
    return new Response('{}', { status: 404 })
  }) as unknown as typeof fetch
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <SchedulerDockView contextWorkspace={null} />
    </QueryClientProvider>,
  )
}

const hint = /^Or say it in any session: .every weekday at 9, check the build and tell me if it broke\.. The agent sets it up and it shows here\.$/

describe('Automations', () => {
  it('is the canvas tab and launcher name', () => {
    expect(SCHEDULE_TAB.title).toBe('Automations')
    expect(dockTabLabel(SCHEDULE_TAB)).toBe('Automations')
    expect(dockOpenItems(() => '', { onOpenSchedule: () => {} }).map((row) => row.label)).toEqual(['Automations'])
  })

  it('has New in words, the computer it runs on, and the hint after the list', async () => {
    serve([task])
    expect(await screen.findByText('Nightly tests')).toBeInTheDocument()
    const add = screen.getByRole('button', { name: 'New' })
    expect(add.querySelector('svg')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull()
    // Where they run is the title line beside New; when they run is the line under it.
    expect(screen.getByText(/^On this /)).toBeInTheDocument()
    expect(screen.getByText('They run while it is awake, with or without a window.')).toBeInTheDocument()
    expect(screen.getByText(hint)).toBeInTheDocument()
  })

  it('says what to do when there are none yet', async () => {
    serve([])
    expect(await screen.findByRole('heading', { name: 'No automations yet' })).toBeInTheDocument()
    expect(screen.getByText(hint)).toBeInTheDocument()
  })

  it('says what failed and how to recover when the list does not load', async () => {
    serve('error')
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load automations. Check that OpenAgentd is running, then try again.")
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('crossfades between the list, an automation and the form', async () => {
    serve([task])
    const list = (await screen.findByText('Nightly tests')).closest('[data-pane]') as HTMLElement
    expect(list.dataset.pane).toBe('list')
    expect(list.className).toContain('oa-fade-in-fast')

    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    const form = screen.getByRole('heading', { name: 'New automation' }).closest('[data-pane]') as HTMLElement
    expect(form.dataset.pane).toBe('create')
    expect(form.className).toContain('oa-fade-in-fast')
  })

  it('names its detail actions in words, with no icons', async () => {
    serve([task])
    fireEvent.click(await screen.findByText('Nightly tests'))
    for (const name of ['Run now', 'Edit']) {
      expect(screen.getByRole('button', { name }).querySelector('svg')).toBeNull()
    }
    expect(screen.getByRole('heading', { name: 'Does' })).toBeInTheDocument()
    expect(screen.getByText('A new session each time')).toBeInTheDocument()
  })
})
