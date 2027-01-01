import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { cleanupSidebarHarness, codingSession, fx, navigate, renderSidebarForSessions, renderSidebarWithProps, resetSidebarHarness, seedSessions } from './harness'

describe('Sidebar Needs you section', () => {
  beforeEach(resetSidebarHarness)
  afterEach(cleanupSidebarHarness)

  it('lists sessions that need you from every workspace above the workspaces', async () => {
    const user = userEvent.setup()
    fx.activeSessionsData = [
      {
        id: 'ask-1',
        title: 'Pick a migration plan',
        agent_name: 'lead',
        created_at: '2026-05-13T00:00:00Z',
        updated_at: '2026-05-13T00:00:00Z',
        workspace: '/repo/project',
        running: true,
        needs_input: true,
      },
      {
        id: 'ask-2',
        title: 'Confirm the release notes',
        agent_name: 'lead',
        created_at: '2026-05-12T00:00:00Z',
        updated_at: '2026-05-12T00:00:00Z',
        workspace: '/repo/other',
        running: true,
        needs_input: true,
      },
      // An older server ignores ``active`` and sends a normal page.
      {
        id: 'busy',
        title: 'Still working',
        agent_name: 'lead',
        created_at: '2026-05-11T00:00:00Z',
        updated_at: '2026-05-11T00:00:00Z',
        workspace: '/repo/project',
        running: true,
      },
    ]

    await renderSidebarForSessions(undefined)

    const section = screen.getByRole('region', { name: 'Needs you' })
    expect(section.textContent).toContain('Pick a migration plan')
    expect(section.textContent).toContain('Confirm the release notes')
    expect(section.textContent).toContain('other')
    expect(section.textContent).not.toContain('Still working')

    await user.click(screen.getByRole('button', { name: /input Confirm the release notes/ }))
    expect(navigate).toHaveBeenCalledWith({ to: '/$sessionId', params: { sessionId: 'ask-2' } })
  })

  it('says how long each session has waited, beside its workspace', async () => {
    const asked = new Date(Date.now() - 5 * 60_000).toISOString()
    fx.activeSessionsData = [
      {
        id: 'ask-1',
        title: 'Pick a migration plan',
        agent_name: 'lead',
        created_at: asked,
        updated_at: asked,
        workspace: '/repo/project',
        running: true,
        needs_input: true,
      },
    ]

    await renderSidebarForSessions(undefined)

    const row = screen.getByRole('button', { name: /input Pick a migration plan/ }).closest('[data-session-row]') as HTMLElement
    expect(within(row).getByText('project')).toBeTruthy()
    expect(within(row).getByText('5m')).toBeTruthy()
    // The rows say how many wait: no count, no chip.
    expect(within(screen.getByRole('region', { name: 'Needs you' })).getByRole('heading', { name: 'Needs you' })).toBeTruthy()
  })

  it('lists a waiting session there alone, not again in its workspace or Pinned, with its menu', async () => {
    const asks = codingSession('ask-1', 'Pick a migration plan', { running: true, needs_input: true, pinned_at: '2026-05-13T00:00:00Z' })
    fx.activeSessionsData = [asks]
    fx.pinnedSessionsData = [asks]
    seedSessions(asks, codingSession('other', 'Fix the login loop'))

    await renderSidebarForSessions('ask-1')

    expect(screen.getAllByText('Pick a migration plan')).toHaveLength(1)
    expect(screen.queryByRole('region', { name: 'Pinned' })).toBeNull()
    expect(screen.getByText('Fix the login loop')).toBeTruthy()
    const needsYou = within(screen.getByRole('region', { name: 'Needs you' }))
    expect(needsYou.getByRole('button', { name: /input Pick a migration plan/ }).getAttribute('aria-current')).toBe('page')
    fireEvent.click(needsYou.getByRole('button', { name: 'More actions for Pick a migration plan' }))
    expect(await screen.findByRole('menuitem', { name: 'Rename' })).toBeTruthy()
  })

  it('hides the Needs you section when nothing is waiting', async () => {
    await renderSidebarForSessions(undefined)

    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull()
  })

  it('lists a spawned agent in neither section: it shows under its lead', async () => {
    const row = (id: string, title: string, extra: object) => ({
      id, title, agent_name: 'lead', created_at: '2026-05-13T00:00:00Z', updated_at: '2026-05-13T00:00:00Z', workspace: '/repo/project', ...extra,
    })
    fx.activeSessionsData = [
      row('lead', 'Ship the release', { activity: 'waiting', background_work: true }),
      row('busy', 'Agent at work', { activity: 'working', running: true, parent_session_id: 'lead' }),
      row('asking', 'Agent asks a question', { activity: 'needs_input', needs_input: true, parent_session_id: 'lead' }),
      row('ask', 'Pick a migration plan', { activity: 'needs_input', needs_input: true, running: true }),
    ]

    // The Sessions page shows both sections; the desktop sidebar shows Needs you.
    await renderSidebarWithProps({ page: true, workspace: '/repo/project' })

    const needsYou = screen.getByRole('region', { name: 'Needs you' })
    const running = screen.getByRole('region', { name: 'Running' })
    expect(needsYou.textContent).toContain('Pick a migration plan')
    expect(running.textContent).toContain('Ship the release')
    for (const section of [needsYou, running]) {
      for (const agent of ['Agent at work', 'Agent asks a question']) expect(section.textContent).not.toContain(agent)
    }
  })
})
