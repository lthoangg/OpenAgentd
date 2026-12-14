import { useState, type Ref } from 'react'
import { ListFilter, Search } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import type { WorkspaceGroup } from '@/api/types'
import { SIDEBAR_GROUP_BY, useSidebarViewStore, type SidebarGroupBy } from '@/stores/useSidebarViewStore'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { SidebarViewMenu } from './SidebarViewMenu'
import { SidebarHeading } from './SidebarHeading'

/**
 * The sessions section header: the Workspace / Status switch (the view of
 * the list under it) with Search and View options.
 * Collapse all and Open workspace… live in View options. New sessions start
 * from New session at the top of the sidebar, a workspace's "+", ⌘N or the
 * command palette. It sticks to the top of the sidebar's one scroller, so its
 * actions stay reachable however long the list is.
 *
 * On the phone's Sessions screen (``page``) the search field above the list
 * is the one way in, so the header keeps the switch and View options, and it
 * sticks on the page's own tone.
 */
export function SidebarSectionHeader({
  groupBy,
  workspaceGroups,
  searchOpen,
  searchButtonRef,
  onToggleSearch,
  onCollapseAll,
  onOpenFolder,
  page = false,
  searchInHeader = false,
  empty = false,
  hold = false,
}: {
  groupBy: SidebarGroupBy
  /** Workspace groups for the View options filter (Workspace view). */
  workspaceGroups?: readonly WorkspaceGroup[]
  searchOpen: boolean
  searchButtonRef?: Ref<HTMLButtonElement>
  onToggleSearch: () => void
  onCollapseAll: () => void
  onOpenFolder: () => void
  page?: boolean
  /**
   * The desktop sidebar's header holds Search: this one shows its button
   * only to close a search already open.
   */
  searchInHeader?: boolean
  /** Nothing is listed yet: on the phone's page there is no header, and no View options, until a session exists. */
  empty?: boolean
  /** The page's first load is not over: the header keeps its place unseen, so the list under it does not move when it shows. */
  hold?: boolean
}) {
  const [viewMenuAt, setViewMenuAt] = useState<{ x: number; y: number } | null>(null)
  const project = groupBy === 'project'
  const setGroupBy = useSidebarViewStore((s) => s.setGroupBy)
  const { os } = usePlatform()

  if (page && empty) return null
  return (
    <div data-list-header="" className={`sticky top-0 z-10 shrink-0 bg-(--bg-page) ${hold ? 'invisible' : ''}`}>
      <SidebarHeading
        label={project ? 'Workspaces' : 'Sessions'}
        lead={(
          <SegmentedControl
            label="Group sessions by"
            size={page ? 'default' : 'sm'}
            value={groupBy}
            onChange={setGroupBy}
            options={SIDEBAR_GROUP_BY.map((option) => ({ value: option.value, label: option.label }))}
          />
        )}
        actions={(
          <>
          {!page && (searchOpen || !searchInHeader) && (
            <IconButton
              label="Search sessions"
              tooltip={`Search sessions (${shortcutLabel(APP_SHORTCUTS.searchSessions, os)})`}
              pressed={searchOpen}
              ref={searchButtonRef}
              onClick={onToggleSearch}
            >
              <Search aria-hidden="true" />
            </IconButton>
          )}
          <IconButton
            label="View options"
            aria-haspopup="menu"
            aria-expanded={viewMenuAt !== null}
            className={viewMenuAt !== null ? 'bg-(--bg-key) text-(--color-text)' : undefined}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              setViewMenuAt({ x: rect.left, y: rect.bottom + 4 })
            }}
          >
            <ListFilter aria-hidden="true" />
          </IconButton>
          </>
        )}
      />
      {viewMenuAt && (
        <SidebarViewMenu
          at={viewMenuAt}
          workspaceGroups={workspaceGroups}
          onCollapseAll={project ? onCollapseAll : undefined}
          onOpenFolder={onOpenFolder}
          onDismiss={() => setViewMenuAt(null)}
        />
      )}
    </div>
  )
}
