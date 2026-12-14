/**
 * useSidebarViewStore — the sidebar's View options, persisted per device.
 *
 * ``groupBy`` picks the shape of the session list: the workspace tree
 * (``project``) or one flat list across workspaces grouped by status, by
 * date, or not at all. Sessions are always in recent-activity order.
 * ``groupFilter`` narrows the Project view to one workspace group's
 * repositories (Chat always stays).
 */
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

export const SIDEBAR_VIEW_STORAGE_KEY = 'oa.sidebarView.v1'

export type SidebarGroupBy = 'project' | 'status' | 'date' | 'none'

export const SIDEBAR_GROUP_BY: readonly { value: SidebarGroupBy; label: string }[] = [
  { value: 'project', label: 'Workspace' },
  { value: 'status', label: 'Status' },
  { value: 'date', label: 'Date' },
  { value: 'none', label: 'None' },
]

interface SidebarViewPrefs {
  groupBy: SidebarGroupBy
  showDetails: boolean
  /** The Pinned section is folded. */
  pinnedCollapsed: boolean
  /** Folded groups of the flat views, by group id. */
  collapsedGroups: readonly string[]
  /** Workspace group id the Project view shows, or null for every workspace. */
  groupFilter: string | null
  /** Lead sessions whose agents are unfolded under them, newest first. */
  unfoldedLeads: readonly string[]
}

interface SidebarViewState extends SidebarViewPrefs {
  setGroupBy: (groupBy: SidebarGroupBy) => void
  setShowDetails: (showDetails: boolean) => void
  setPinnedCollapsed: (collapsed: boolean) => void
  toggleGroupCollapsed: (group: string) => void
  setGroupFilter: (groupId: string | null) => void
  /** Fold or unfold a lead session's agents. */
  toggleLeadUnfolded: (leadId: string) => void
  /** Back to the default view (folding state is kept). */
  reset: () => void
}

export const SIDEBAR_VIEW_DEFAULTS: Pick<SidebarViewPrefs, 'groupBy' | 'showDetails' | 'groupFilter'> = {
  groupBy: 'project',
  showDetails: true,
  groupFilter: null,
}

function isGroupBy(value: unknown): value is SidebarGroupBy {
  return SIDEBAR_GROUP_BY.some((option) => option.value === value)
}

/** How many unfolded leads are remembered: old ones drop off, folded again. */
const UNFOLDED_LEADS_KEPT = 100

export const useSidebarViewStore = create<SidebarViewState>()(
  persist(
    (set) => ({
      ...SIDEBAR_VIEW_DEFAULTS,
      pinnedCollapsed: false,
      collapsedGroups: [],
      unfoldedLeads: [],
      setGroupBy: (groupBy) => set({ groupBy }),
      setShowDetails: (showDetails) => set({ showDetails }),
      setPinnedCollapsed: (pinnedCollapsed) => set({ pinnedCollapsed }),
      toggleGroupCollapsed: (group) =>
        set((state) => ({
          collapsedGroups: state.collapsedGroups.includes(group)
            ? state.collapsedGroups.filter((g) => g !== group)
            : [...state.collapsedGroups, group],
        })),
      setGroupFilter: (groupFilter) => set({ groupFilter }),
      toggleLeadUnfolded: (leadId) =>
        set((state) => ({
          unfoldedLeads: state.unfoldedLeads.includes(leadId)
            ? state.unfoldedLeads.filter((id) => id !== leadId)
            : [leadId, ...state.unfoldedLeads].slice(0, UNFOLDED_LEADS_KEPT),
        })),
      reset: () => set({ ...SIDEBAR_VIEW_DEFAULTS }),
    }),
    {
      name: SIDEBAR_VIEW_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ groupBy, showDetails, pinnedCollapsed, collapsedGroups, groupFilter, unfoldedLeads }) => ({
        groupBy,
        showDetails,
        pinnedCollapsed,
        collapsedGroups,
        groupFilter,
        unfoldedLeads,
      }),
      // Stored without a schema: a value from another build reads as the
      // default rather than as a sidebar that renders nothing.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<Record<keyof SidebarViewPrefs, unknown>>
        return {
          ...current,
          groupBy: isGroupBy(p.groupBy) ? p.groupBy : SIDEBAR_VIEW_DEFAULTS.groupBy,
          showDetails: typeof p.showDetails === 'boolean' ? p.showDetails : SIDEBAR_VIEW_DEFAULTS.showDetails,
          pinnedCollapsed: typeof p.pinnedCollapsed === 'boolean' ? p.pinnedCollapsed : false,
          collapsedGroups: Array.isArray(p.collapsedGroups) ? p.collapsedGroups.filter((g): g is string => typeof g === 'string') : [],
          groupFilter: typeof p.groupFilter === 'string' && p.groupFilter ? p.groupFilter : null,
          unfoldedLeads: Array.isArray(p.unfoldedLeads) ? p.unfoldedLeads.filter((id): id is string => typeof id === 'string').slice(0, UNFOLDED_LEADS_KEPT) : [],
        }
      },
    },
  ),
)
