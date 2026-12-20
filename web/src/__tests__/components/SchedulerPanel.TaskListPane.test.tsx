/**
 * TaskListPane — the three states every list has: loading is skeleton rows,
 * an error reads "Couldn't load X." with Retry, and empty is an EmptyState
 * whose title carries no full stop and which offers to create when it can.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom'
import { TaskListPane, type TaskListPaneProps } from '@/components/SchedulerPanel/TaskListPane'

afterEach(cleanup)

const TASK = { id: 't', slug: 't', name: 'Nightly build', workspace: '/w', schedule_type: 'every', at_datetime: null, every_seconds: 60, cron_expression: null, timezone: 'UTC', prompt: 'p', session_id: null, enabled: true, status: 'pending', run_count: 0, max_runs: null, last_run_at: null, last_error: null, next_fire_at: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' } as unknown as TaskListPaneProps['tasks'][number]

function renderPane(props: Partial<TaskListPaneProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <TaskListPane
        tasks={[]}
        isLoading={false}
        isError={false}
        selectedTaskId={null}
        onSelect={() => {}}
        onDeleted={() => {}}
        {...props}
      />
    </QueryClientProvider>,
  )
}

describe('TaskListPane', () => {
  it('loads as skeleton rows, not a spinner with a sentence', () => {
    renderPane({ isLoading: true })
    const status = screen.getByRole('status', { name: 'Loading automations' })
    expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThanOrEqual(3)
    expect(status.querySelector('.animate-spin')).toBeNull()
  })

  it("says \"Couldn't load automations\" with Retry", () => {
    const onRetry = mock(() => {})
    renderPane({ isError: true, onRetry })
    expect(screen.getByRole('alert').textContent).toBe("Couldn't load automations. Check that OpenAgentd is running, then try again.")
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('offers "New task" from the empty state, which opens the create form', () => {
    const onCreate = mock(() => {})
    renderPane({ onCreate })
    expect(screen.getByRole('heading', { name: 'No automations yet' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('has no create action when the host cannot create', () => {
    renderPane()
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull()
  })

  it('has no search over an empty list: there is nothing to find', () => {
    renderPane()
    expect(screen.queryByPlaceholderText('Search automations…')).toBeNull()
  })

  it('has none for a search with no matches, which is not an empty list', async () => {
    renderPane({ onCreate: () => {}, tasks: [TASK] })
    fireEvent.change(screen.getByPlaceholderText('Search automations…'), { target: { value: 'nothing like this' } })
    expect(await screen.findByRole('heading', { name: 'No automations match your search' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull()
  })
})

describe('TaskListPane — groups and live state', () => {
  it("groups by workspace with the chat's first, and marks a run that waits or works", () => {
    renderPane({
      contextWorkspace: '/repo/web',
      tasks: [
        { ...TASK, id: 'a', name: 'PR triage', workspace: '/repo/api', runs: { needs_you: true } },
        { ...TASK, id: 'b', name: 'Nightly tests', workspace: '/repo/api', runs: { running: true } },
        { ...TASK, id: 'c', name: 'Deploy watch', workspace: '/repo/web' },
      ],
    })
    const groups = Array.from(document.querySelectorAll('[data-automation-group]')) as HTMLElement[]
    expect(groups.map((g) => g.querySelector('h3')?.textContent)).toEqual(['web 1', 'api 2'])
    expect(screen.getByText('Needs you').closest('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('warning')
    expect(screen.getByText('Running').closest('[data-slot="chip"]')).not.toBeNull()
    // The heading names the workspace; the row's line does not repeat it.
    expect(screen.getByText(/a run waits on you/).textContent).not.toContain('api')
  })
})
