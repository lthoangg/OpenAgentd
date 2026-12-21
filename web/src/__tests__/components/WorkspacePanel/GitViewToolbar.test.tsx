import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { ChangesToolbar, HistoryToolbar } from '@/components/WorkspacePanel/GitViewToolbar'

afterEach(cleanup)

describe('ChangesToolbar', () => {
  it('counts the changed files, and with none leaves the name to the tab above it', () => {
    render(<ChangesToolbar changedCount={1} allExpanded={false} onToggleExpandAll={() => {}} />)
    expect(screen.getByText('1 changed file')).toBeTruthy()
    cleanup()
    render(<ChangesToolbar changedCount={3} allExpanded={false} onToggleExpandAll={() => {}} />)
    expect(screen.getByText('3 changed files')).toBeTruthy()
    cleanup()
    render(<ChangesToolbar changedCount={0} allExpanded={null} onToggleExpandAll={() => {}} />)
    // The tab is already named Changes, and the list below says there are none.
    expect(screen.queryByText('Changes')).toBeNull()
    expect(screen.queryByRole('button', { name: /all diffs/ })).toBeNull()
  })

  it('totals the lines added and removed, and says them to a screen reader', () => {
    const { container } = render(<ChangesToolbar changedCount={3} additions={120} deletions={45} allExpanded={false} onToggleExpandAll={() => {}} />)
    const totals = container.querySelector('[data-change-totals]')
    expect(totals?.querySelector('[aria-hidden="true"]')?.textContent).toBe('+120-45')
    expect(screen.getByText('120 lines added, 45 lines removed')).toBeTruthy()
  })

  it('shows only the side that changed, and no totals with no changes', () => {
    const { container } = render(<ChangesToolbar changedCount={1} additions={1} deletions={0} allExpanded={false} onToggleExpandAll={() => {}} />)
    expect(screen.getByText('1 line added')).toBeTruthy()
    expect(container.textContent).not.toContain('-0')
    cleanup()
    const empty = render(<ChangesToolbar changedCount={0} allExpanded={null} onToggleExpandAll={() => {}} />)
    expect(empty.container.querySelector('[data-change-totals]')).toBeNull()
  })

  it('has no View menu, tabs or graph', () => {
    render(<ChangesToolbar changedCount={3} allExpanded={false} onToggleExpandAll={() => {}} />)
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('button', { name: 'View' })).toBeNull()
    expect(screen.queryByText(/Graph view|All branches/)).toBeNull()
  })

  it('ends with Refresh where the caller gives one', () => {
    const onRefresh = mock(() => {})
    render(<ChangesToolbar changedCount={3} allExpanded={false} onToggleExpandAll={() => {}} onRefresh={onRefresh} />)
    const names = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))
    expect(names).toEqual(['Expand all diffs', 'Refresh Git status'])
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Git status' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('shows no Refresh when the caller gives none', () => {
    render(<ChangesToolbar changedCount={3} allExpanded={false} onToggleExpandAll={() => {}} />)
    expect(screen.queryByRole('button', { name: /^Refresh/ })).toBeNull()
  })
})

describe('HistoryToolbar', () => {
  it('names the branch, with how far it is ahead of and behind its upstream', () => {
    render(<HistoryToolbar branch="main" commitsAhead={2} commitsBehind={1} upstream="origin/main" />)
    expect(screen.getByText('main')).toBeTruthy()
    expect(screen.getByText('2↑')).toBeTruthy()
    expect(screen.getByText('1↓')).toBeTruthy()
  })

  it('says Commits on a detached HEAD, and shows no badge when in step', () => {
    render(<HistoryToolbar branch={null} commitsAhead={0} commitsBehind={null} upstream={null} />)
    expect(screen.getByText('Commits')).toBeTruthy()
    expect(screen.queryByText(/[↑↓]$/)).toBeNull()
  })

  it('has Refresh only where the caller gives one', () => {
    const onRefresh = mock(() => {})
    render(<HistoryToolbar branch="main" commitsAhead={null} commitsBehind={null} upstream={null} onRefresh={onRefresh} />)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh Git status' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)
    cleanup()
    render(<HistoryToolbar branch="main" commitsAhead={null} commitsBehind={null} upstream={null} />)
    expect(screen.queryByRole('button', { name: /^Refresh/ })).toBeNull()
  })
})
