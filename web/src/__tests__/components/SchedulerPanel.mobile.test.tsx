/**
 * Phone layout of the scheduler overlay: one header (the overlay's), Run now /
 * Pause in a bottom bar, and no repeated pane title or close button.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { fakeMatchMedia } from '@/__tests__/helpers/comp-nz/module-stubs'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '@/__tests__/helpers/settings/query'
import '@testing-library/jest-dom'
import { SchedulerPanel } from '@/components/SchedulerPanel'
import { SchedulerDockView } from '@/components/SchedulerPanel/SchedulerDockView'
import { useUIStore } from '@/stores/useUIStore'
import type { ScheduledTaskResponse } from '@/api/types'

function task(id: string, name: string): ScheduledTaskResponse {
  return { id, slug: id, name, workspace: '/repo/app', schedule_type: 'every', at_datetime: null, every_seconds: 3600, cron_expression: null, timezone: 'UTC', prompt: 'Do the thing', session_id: null, enabled: true, status: 'pending', run_count: 0, max_runs: null, last_run_at: null, last_error: null, next_fire_at: null, created_at: '2026-05-25T00:00:00Z', updated_at: '2026-05-25T00:00:00Z' }
}

function renderPanel(ui: React.ReactElement = <SchedulerPanel open onClose={() => {}} />, tasks = [task('t1', 'Nightly build')]) {
  globalThis.fetch = mock(async () => new Response(JSON.stringify({ tasks }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
  return renderWithQuery(ui)
}

const originalMatchMedia = window.matchMedia

beforeEach(() => {
  // A fresh function, so useIsMobile builds a new (matching) query list.
  window.matchMedia = fakeMatchMedia(() => true)
})

afterEach(() => {
  cleanup()
  window.matchMedia = originalMatchMedia
  useUIStore.setState({ scheduledTaskFocus: null })
})

describe('scheduler overlay on phones', () => {
  it('lists the automations under a large title that names the computer', async () => {
    renderPanel()
    expect(await screen.findByRole('heading', { level: 1, name: 'Automations' })).toBeInTheDocument()
    expect(screen.getByText(/^On .+\. They run while it is awake, with or without a window\.$/)).toBeInTheDocument()
  })

  it('shows the task once and moves Run now / Pause to a bottom bar', async () => {
    useUIStore.getState().focusScheduledTask('t1')
    renderPanel()

    const runNow = await screen.findByRole('button', { name: 'Run now' })
    expect(runNow).toHaveTextContent('Run now')
    expect(screen.queryByRole('button', { name: 'Trigger now' })).toBeNull()
    expect(runNow).not.toHaveAttribute('aria-label')
    expect(screen.getByRole('button', { name: 'Pause' })).toHaveTextContent('Pause')
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
    // The overlay header holds the title and Back; the pane repeats neither.
    expect(screen.getAllByText('Nightly build')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Back to automations' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Close detail' })).not.toBeInTheDocument()
  })

  it('has one row of actions, Run now · Pause · Edit, and Delete at the end of the page', async () => {
    useUIStore.getState().focusScheduledTask('t1')
    renderPanel()

    const edit = await screen.findByRole('button', { name: 'Edit' })
    const bar = edit.parentElement!
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Run now', 'Pause', 'Edit'])
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete automation' }))
    expect(await screen.findByRole('dialog', { name: /Delete/ })).toBeInTheDocument()
  })

  it('opens the create form from the header\'s New, the one New beside an empty list', async () => {
    renderPanel(undefined, [])

    expect(await screen.findByText('No automations yet')).toBeInTheDocument()
    // The header has New, so the empty state offers no second one.
    const buttons = screen.getAllByRole('button', { name: 'New' })
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0])

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument())
    expect(screen.queryByText('No automations yet')).toBeNull()
  })

  it('keeps the edit form to one title and one way back, the bar\'s ‹', async () => {
    useUIStore.getState().focusScheduledTask('t1')
    renderPanel()

    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))

    expect(await screen.findByRole('heading', { name: 'Edit automation' })).toBeInTheDocument()
    expect(screen.getAllByText('Nightly build')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Cancel edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Back to the automation' }))
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Edit automation' })).toBeNull()
  })

  it('opens the create form without a second header', async () => {
    renderPanel()

    // New, in words
    fireEvent.click(await screen.findByRole('button', { name: 'New' }))
    expect(screen.queryByRole('button', { name: 'Create new task' })).toBeNull()

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument())
    // Only the overlay header's title; the pane no longer repeats it.
    expect(screen.getAllByRole('heading', { name: 'New automation' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    expect(screen.getByLabelText('Stop after')).toHaveAttribute('inputmode', 'numeric')
    // The overlay already pads the safe area; only the dock sheet adds it.
    expect(screen.getByRole('button', { name: 'Save' }).parentElement).not.toHaveClass('pb-safe')
  })

  it('clears the home indicator in the dock sheet, which reaches the screen edge', async () => {
    useUIStore.getState().focusScheduledTask('t1')
    renderPanel(<SchedulerDockView contextWorkspace={null} />)

    const runNow = await screen.findByRole('button', { name: 'Run now' })
    expect(runNow.parentElement).toHaveClass('pb-safe')
  })
})
