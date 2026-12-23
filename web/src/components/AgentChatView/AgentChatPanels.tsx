import { useState } from 'react'
import { lazySurface } from '@/lib/lazy-surface'
import { ViewErrorBoundary } from '@/components/ViewErrorBoundary'
import type { WorkspaceFileInfo } from '@/api/types'
import type { Command } from '../CommandPalette'

/** What a failed overlay reassures: everything beside it still works. */
export const REST_OK = 'The rest of the app still works.'

// Kept out of the startup bundle; prefetched while the app is idle.
const SchedulerPanel = lazySurface(() => import('../SchedulerPanel'), 'SchedulerPanel')
const PaletteHost = lazySurface(() => import('./PaletteHost'), 'PaletteHost')

/** True from the first time ``open`` is set, so a panel mounted then can still animate out. */
function useOpenedOnce(open: boolean): boolean {
  const [opened, setOpened] = useState(open)
  if (open && !opened) setOpened(true)
  return opened
}

interface AgentChatPanelsProps {
  schedulerOpen: boolean
  onCloseScheduler: () => void
  showPalette: boolean
  /** Pages the palette opens on (see ``useUIStore.openPaletteAt``). */
  palettePage: string[]
  /** Remounts the palette when it is sent to another page while open. */
  paletteKey: number
  paletteCommands: Command[]
  /** The open session; the palette's Sessions group leaves it out. */
  sessionId?: string | null
  /** The palette scoped to files (⌘P, "Find file"). */
  quickOpenOpen: boolean
  /** Query the file scope opens with; empty from its shortcut. */
  quickOpenQuery: string
  quickOpenWorkspaceFiles: WorkspaceFileInfo[]
  /** Backend hit its file cap — the palette says so instead of silently hiding. */
  quickOpenFilesTruncated?: boolean
  /** The file listing has not arrived yet. */
  quickOpenFilesLoading?: boolean
  /** Unset without a workspace: the palette then has no files to offer. */
  onQuickOpenFileOpen?: (file: WorkspaceFileInfo, line?: number, endLine?: number) => void
  onClosePalette: () => void
  onCloseQuickOpen: () => void
}

export function AgentChatPanels({
  schedulerOpen,
  onCloseScheduler,
  showPalette,
  palettePage,
  paletteKey,
  paletteCommands,
  sessionId = null,
  quickOpenOpen,
  quickOpenQuery,
  quickOpenWorkspaceFiles,
  quickOpenFilesTruncated,
  quickOpenFilesLoading,
  onQuickOpenFileOpen,
  onClosePalette,
  onCloseQuickOpen,
}: AgentChatPanelsProps) {
  const schedulerOpened = useOpenedOnce(schedulerOpen)
  const [schedulerFailed, setSchedulerFailed] = useState(false)
  // ⌘K and ⌘P open the same overlay; only its scope differs.
  const files = {
    workspaceFiles: quickOpenWorkspaceFiles,
    filesTruncated: quickOpenFilesTruncated,
    filesLoading: quickOpenFilesLoading,
    onFileOpen: onQuickOpenFileOpen,
  }
  return (
    <>
      {/* The panel stays mounted once opened so it can fade out; a surface
          that failed has nothing to fade, and stays unmounted after Close
          until it is opened again — which tries the load once more. */}
      {schedulerOpened && (
        <ViewErrorBoundary
          resetKey={schedulerOpen}
          title="Couldn't show Automations"
          description={REST_OK}
          onClose={onCloseScheduler}
          onCaught={() => setSchedulerFailed(true)}
        >
          {(schedulerOpen || !schedulerFailed) && (
            <SchedulerPanel
              open={schedulerOpen}
              onClose={onCloseScheduler}
            />
          )}
        </ViewErrorBoundary>
      )}
      {/* ⌘K and ⌘P open the same overlay slot, so one boundary covers both:
          a palette that fails to load stays its own — Close (or Escape)
          leaves it and the chat below keeps working. */}
      {(showPalette || quickOpenOpen) && (
        <ViewErrorBoundary
          resetKey={paletteKey}
          title={quickOpenOpen ? "Couldn't show files" : "Couldn't show the palette"}
          description={REST_OK}
          onClose={quickOpenOpen ? onCloseQuickOpen : onClosePalette}
        >
          {showPalette ? (
            <PaletteHost key={paletteKey} sessionId={sessionId} commands={paletteCommands} onClose={onClosePalette} initialPagePath={palettePage} {...files} />
          ) : (
            <PaletteHost scope="files" sessionId={sessionId} commands={paletteCommands} onClose={onCloseQuickOpen} initialQuery={quickOpenQuery} {...files} />
          )}
        </ViewErrorBoundary>
      )}
    </>
  )
}
