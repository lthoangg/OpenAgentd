/**
 * The Stage sidebar (design/redesign.md → Stage layout; plan step 2.1):
 * Needs you, then Pinned only when something is pinned, then the projects;
 * Hide, Search and New chat in its header; the computer and Settings at its
 * foot; no Scheduled section; rows marked only by a spinner or the dot.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { cleanupSidebarHarness, fx, renderSidebarForSessions, renderSidebarWithProps, resetSidebarHarness, type TestSession } from './Sidebar/harness'
import { SessionStatusMark } from '@/components/Sidebar/SessionStatusMark'

const session = (id: string, title: string, extra: Partial<TestSession> = {}): TestSession => ({
  id, title, agent_name: 'lead', created_at: '2026-05-13T00:00:00Z', updated_at: '2026-05-13T00:00:00Z', mode: 'coding', workspace: '/repo/project', ...extra,
})

describe('the Stage sidebar', () => {
  beforeEach(resetSidebarHarness)
  afterEach(cleanupSidebarHarness)

  it('lists Needs you, then Pinned, then the projects', async () => {
    fx.sessionsData = [session('s1', 'Feature')]
    fx.workspaceSessionsData = fx.sessionsData
    fx.activeSessionsData = [session('waiting', 'Which toggle style?', { needs_input: true })]
    fx.pinnedSessionsData = [session('pinned-1', 'Pinned review', { pinned_at: '2026-05-14T00:00:00Z' })]
    const view = await renderSidebarForSessions('s1')

    const needsYou = screen.getByRole('region', { name: 'Needs you' })
    const pinned = screen.getByRole('region', { name: 'Pinned' })
    const projects = screen.getByRole('button', { name: 'Open workspace project' })
    expect(needsYou.compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(pinned.compareDocumentPosition(projects) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(view!.container.querySelector('section[aria-label="Scheduled"]')).toBeNull()
  })

  it('leaves Pinned out while nothing is pinned, and has no Scheduled section', async () => {
    fx.sessionsData = [session('s1', 'Feature')]
    fx.workspaceSessionsData = fx.sessionsData
    const view = await renderSidebarForSessions('s1')
    expect(view!.container.querySelector('section[aria-label="Pinned"]')).toBeNull()
    expect(view!.container.querySelector('[data-sidebar-scheduled-scroller]')).toBeNull()
    expect(screen.queryByText('Scheduled')).toBeNull()
  })

  it('holds Hide, Search and New session in its header, and no New session row', async () => {
    const onCollapse = mock(() => {})
    const onOpenPalette = mock(() => {})
    const onNewSession = mock(() => {})
    fx.sessionsData = [session('s1', 'Feature')]
    fx.workspaceSessionsData = fx.sessionsData
    const view = await renderSidebarWithProps({ currentSessionId: 's1', workspace: '/repo/project', onCollapse, onOpenPalette, onNewSession })
    const header = view.container.querySelector('[data-sidebar-header]') as HTMLElement
    const buttons = within(header).getAllByRole('button').map((button) => button.getAttribute('aria-label'))
    expect(buttons).toEqual(['Hide sidebar', 'Search', 'New session'])
    fireEvent.click(within(header).getByRole('button', { name: 'Hide sidebar' }))
    fireEvent.click(within(header).getByRole('button', { name: 'Search' }))
    fireEvent.click(within(header).getByRole('button', { name: 'New session' }))
    expect(onCollapse).toHaveBeenCalledTimes(1)
    expect(onOpenPalette).toHaveBeenCalledTimes(1)
    expect(onNewSession).toHaveBeenCalledTimes(1)
    // The header's is the only New chat: no New chat row in the list.
    expect(screen.getAllByRole('button', { name: 'New session' })).toHaveLength(1)
  })

  it('ends with the computer and Settings', async () => {
    const view = await renderSidebarWithProps({})
    const foot = view.container.querySelector('[data-sidebar-foot]') as HTMLElement
    expect(within(foot).getByText('This computer')).toBeTruthy()
    expect(within(foot).getByRole('button', { name: 'Settings' })).toBeTruthy()
  })
})

describe('a row\'s mark', () => {
  it('is ! while it waits on you, a spinner while running, and the dot once a turn ended elsewhere', () => {
    const glyphs = (status: Parameters<typeof SessionStatusMark>[0]['status']) => {
      const { container, unmount } = render(<SessionStatusMark status={status} />)
      const html = container.innerHTML
      unmount()
      return html
    }
    // The spinner (lucide's, stood in for here) and never the dot.
    expect(glyphs('running')).toContain('aria-label="Session running"')
    expect(glyphs('running')).not.toContain('rounded-full')
    expect(glyphs('unread')).toContain('rounded-full')
    // A failed turn is a turn that ended while you were elsewhere: the dot.
    expect(glyphs('failed')).toContain('rounded-full')
    // A waiting session keeps its "!" wherever its row shows (Pinned, the Status view, the tree).
    expect(glyphs('needs_input')).toContain('>!<')
    expect(glyphs('needs_input')).toContain('aria-label="Session needs your input"')
  })
})
