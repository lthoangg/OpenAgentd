/** Shared fixtures for the SchedulerPanel tests. */
import { mock } from 'bun:test'
import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ScheduledTaskResponse } from '@/api/types'
import { SchedulerPanel } from '@/components/SchedulerPanel'

/** An enabled hourly task in /repo/app; `overrides` replaces any field. */
export function scheduledTask(overrides: Partial<ScheduledTaskResponse> = {}): ScheduledTaskResponse {
  return {
    id: 'task-id', slug: 'existing-task', name: 'Existing task', workspace: '/repo/app',
    schedule_type: 'every', at_datetime: null, every_seconds: 3600, cron_expression: null,
    timezone: 'UTC', prompt: 'Existing prompt', session_id: null, max_runs: null, enabled: true,
    status: 'pending', run_count: 0, last_run_at: null, last_error: null, next_fire_at: null,
    created_at: '2026-08-13T00:00:00Z', updated_at: '2026-08-13T00:00:00Z',
    ...overrides,
  }
}

/** Renders `ui` under a QueryClient that never retries. */
export function renderWithQuery(ui: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>)
}

export function renderSchedulerPanel() {
  return renderWithQuery(<SchedulerPanel open={true} onClose={() => {}} />)
}

/**
 * Stubs fetch: `GET /api/scheduler/tasks` answers `body` (JSON) with `status`,
 * any other request `{}`. Without a stub Happy DOM sends the request to a real
 * socket, which hangs past the default waitFor window.
 */
export function serveSchedulerTasks(body: unknown = { tasks: [] }, status = 200) {
  globalThis.fetch = mock(async (...args: unknown[]) => {
    const input = args[0] as RequestInfo | URL
    const url = typeof input === 'string' ? input : input.toString()
    if (url.includes('/api/scheduler/tasks')) {
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('{}', { status: 200 })
  }) as unknown as typeof fetch
}
