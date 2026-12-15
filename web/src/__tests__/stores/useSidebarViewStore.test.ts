import { afterEach, describe, expect, it } from 'bun:test'

import { SIDEBAR_VIEW_DEFAULTS, SIDEBAR_VIEW_STORAGE_KEY, useSidebarViewStore } from '@/stores/useSidebarViewStore'

afterEach(() => {
  useSidebarViewStore.setState({ ...SIDEBAR_VIEW_DEFAULTS, pinnedCollapsed: false, collapsedGroups: [] })
  localStorage.removeItem(SIDEBAR_VIEW_STORAGE_KEY)
})

const stored = () => JSON.parse(localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY) ?? '{}').state

describe('useSidebarViewStore', () => {
  it('starts grouped by project, with details shown', () => {
    const state = useSidebarViewStore.getState()
    expect([state.groupBy, state.showDetails]).toEqual(['project', true])
  })

  it('remembers the view options', () => {
    const state = useSidebarViewStore.getState()
    state.setGroupBy('status')
    state.setShowDetails(false)
    state.toggleGroupCollapsed('today')

    expect(stored()).toEqual({ groupBy: 'status', showDetails: false, pinnedCollapsed: false, collapsedGroups: ['today'], groupFilter: null, unfoldedLeads: [] })
    useSidebarViewStore.getState().toggleGroupCollapsed('today')
    expect(useSidebarViewStore.getState().collapsedGroups).toEqual([])
  })

  it('remembers which leads show their agents, and folds them again', () => {
    const state = useSidebarViewStore.getState()
    state.toggleLeadUnfolded('lead-1')
    state.toggleLeadUnfolded('lead-2')
    expect(stored().unfoldedLeads).toEqual(['lead-2', 'lead-1'])
    useSidebarViewStore.getState().toggleLeadUnfolded('lead-1')
    expect(useSidebarViewStore.getState().unfoldedLeads).toEqual(['lead-2'])
    useSidebarViewStore.getState().toggleLeadUnfolded('lead-2')
  })

  it('remembers the workspace group filter, and reset clears it', () => {
    useSidebarViewStore.getState().setGroupFilter('g-1')
    expect(stored().groupFilter).toBe('g-1')
    useSidebarViewStore.getState().reset()
    expect(useSidebarViewStore.getState().groupFilter).toBeNull()
  })

  it('resets the view to the defaults but keeps folded sections', () => {
    const state = useSidebarViewStore.getState()
    state.setGroupBy('status')
    state.setShowDetails(false)
    state.setPinnedCollapsed(true)

    useSidebarViewStore.getState().reset()

    const next = useSidebarViewStore.getState()
    expect([next.groupBy, next.showDetails, next.pinnedCollapsed]).toEqual(['project', true, true])
  })

  it('reads unknown stored values as the defaults and drops the old sort', async () => {
    localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, JSON.stringify({
      state: { groupBy: 'environment', sortBy: 'created', showDetails: 'yes', collapsedGroups: [1, 'older'], groupFilter: 7 },
      version: 0,
    }))

    await useSidebarViewStore.persist.rehydrate()

    const state = useSidebarViewStore.getState()
    expect([state.groupBy, state.showDetails]).toEqual(['project', true])
    expect('sortBy' in state).toBe(false)
    expect(state.collapsedGroups).toEqual(['older'])
    expect(state.groupFilter).toBeNull()
  })

  it('reads the Date and None views an earlier build stored as Workspace', async () => {
    for (const groupBy of ['date', 'none']) {
      localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, JSON.stringify({ state: { groupBy, showDetails: false }, version: 0 }))
      await useSidebarViewStore.persist.rehydrate()
      expect(useSidebarViewStore.getState()).toMatchObject({ groupBy: 'project', showDetails: false })
    }
  })

  it('survives a stored value that is not JSON', async () => {
    localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, '{not json')

    await useSidebarViewStore.persist.rehydrate()

    expect(useSidebarViewStore.getState().groupBy).toBe('project')
  })
})
