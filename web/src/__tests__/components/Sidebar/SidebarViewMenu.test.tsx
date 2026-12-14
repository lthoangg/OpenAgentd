import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { SidebarSectionHeader } from '@/components/Sidebar/SidebarSectionHeader'
import { SIDEBAR_VIEW_DEFAULTS, useSidebarViewStore, type SidebarGroupBy } from '@/stores/useSidebarViewStore'

afterEach(cleanup)

beforeEach(() => {
  localStorage.clear()
  useSidebarViewStore.setState({ ...SIDEBAR_VIEW_DEFAULTS })
})

function renderHeader(groupBy: SidebarGroupBy = 'project', workspaceGroups: Array<{ id: string; name: string; brief: string | null }> = []) {
  useSidebarViewStore.setState({ groupBy })
  render(<Header workspaceGroups={workspaceGroups} />)
}

/** The header as the sidebar mounts it: its view comes from the store. */
function Header({ workspaceGroups }: { workspaceGroups: Array<{ id: string; name: string; brief: string | null }> }) {
  const groupBy = useSidebarViewStore((s) => s.groupBy)
  const [searchOpen] = useState(false)
  return (
    <SidebarSectionHeader
      groupBy={groupBy}
      workspaceGroups={workspaceGroups}
      searchOpen={searchOpen}
      onToggleSearch={() => {}}
      onCollapseAll={() => {}}
      onOpenFolder={() => {}}
    />
  )
}

describe('SidebarSectionHeader', () => {
  it('switches between the Workspace and Status views, and keeps Collapse all to Workspace, in View options', async () => {
    const user = userEvent.setup()
    renderHeader('project')
    // The switch replaces the title; the view's name stays the heading.
    expect(screen.getByRole('heading', { name: 'Workspaces' })).toBeTruthy()
    const views = screen.getByRole('radiogroup', { name: 'Group sessions by' })
    expect(within(views).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Workspace', 'Status'])
    expect(within(views).getByRole('radio', { name: 'Workspace' }).getAttribute('aria-checked')).toBe('true')
    await user.click(screen.getByRole('button', { name: 'View options' }))
    const menu = screen.getByRole('menu', { name: 'View options' })
    expect(within(menu).getByRole('menuitem', { name: 'Collapse all workspaces' })).toBeTruthy()
    expect(within(menu).getByRole('menuitem', { name: 'Open workspace…' })).toBeTruthy()
  })

  it('has no New session button: sessions start from a folder, ⌘N or the palette', () => {
    renderHeader('project')
    expect(screen.queryByRole('button', { name: 'New session' })).toBeNull()
  })

  it('names the Status view Sessions, with no Collapse all, and the choice persists', async () => {
    const user = userEvent.setup()
    renderHeader('project')
    await user.click(screen.getByRole('radio', { name: 'Status' }))
    expect(useSidebarViewStore.getState().groupBy).toBe('status')
    expect(JSON.parse(localStorage.getItem('oa.sidebarView.v1') ?? '{}').state).toMatchObject({ groupBy: 'status' })
    expect(screen.getByRole('heading', { name: 'Sessions' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'View options' }))
    expect(screen.queryByRole('menuitem', { name: 'Collapse all workspaces' })).toBeNull()
  })
})

describe('SidebarViewMenu', () => {
  it('narrows the Project view to one workspace group', async () => {
    const user = userEvent.setup()
    renderHeader('project', [{ id: 'g-acme', name: 'acme', brief: null }])
    await user.click(screen.getByRole('button', { name: 'View options' }))
    const filter = within(screen.getByRole('menu', { name: 'View options' })).getByRole('group', { name: 'Workspace group' })
    expect(within(filter).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual(['All workspaces', 'acme'])
    await user.click(within(filter).getByRole('menuitemradio', { name: 'acme' }))
    expect(useSidebarViewStore.getState().groupFilter).toBe('g-acme')
    expect(within(filter).getByRole('menuitemradio', { name: 'acme' }).getAttribute('aria-checked')).toBe('true')
  })

  it('offers no group filter without groups or outside Project view', async () => {
    const user = userEvent.setup()
    renderHeader('status', [{ id: 'g-acme', name: 'acme', brief: null }])
    await user.click(screen.getByRole('button', { name: 'View options' }))
    expect(within(screen.getByRole('menu', { name: 'View options' })).queryByRole('group', { name: 'Workspace group' })).toBeNull()
  })

  it('shows the current options, with no Group by: the header switch is the view', async () => {
    const user = userEvent.setup()
    renderHeader()
    const trigger = screen.getByRole('button', { name: 'View options' })
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    await user.click(trigger)

    const menu = screen.getByRole('menu', { name: 'View options' })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(within(menu).queryByRole('group', { name: 'Group by' })).toBeNull()
    // Sessions are always in activity order: there is nothing to sort by.
    expect(within(menu).queryByRole('group', { name: 'Sort by' })).toBeNull()
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'Show details' }).getAttribute('aria-checked')).toBe('true')
  })

  it('applies each choice at once and keeps the menu open', async () => {
    const user = userEvent.setup()
    renderHeader()
    await user.click(screen.getByRole('button', { name: 'View options' }))

    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Show details' }))

    expect(useSidebarViewStore.getState()).toMatchObject({ showDetails: false })
    expect(screen.getByRole('menuitemcheckbox', { name: 'Show details' }).getAttribute('aria-checked')).toBe('false')
    // The choice persists per device.
    expect(JSON.parse(localStorage.getItem('oa.sidebarView.v1') ?? '{}').state).toMatchObject({ showDetails: false })
  })

  it('resets to the defaults and closes', async () => {
    const user = userEvent.setup()
    renderHeader('status')
    useSidebarViewStore.setState({ showDetails: false })
    await user.click(screen.getByRole('button', { name: 'View options' }))
    await user.click(screen.getByRole('menuitem', { name: 'Reset to defaults' }))

    expect(useSidebarViewStore.getState()).toMatchObject(SIDEBAR_VIEW_DEFAULTS)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('moves with the arrow keys and returns focus to the trigger on Escape', async () => {
    const user = userEvent.setup()
    renderHeader()
    const trigger = screen.getByRole('button', { name: 'View options' })
    await user.click(trigger)

    expect(document.activeElement).toBe(screen.getByRole('menuitemcheckbox', { name: 'Show details' }))
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Collapse all workspaces' }))
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Reset to defaults' }))

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})
