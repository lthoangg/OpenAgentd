/**
 * The canvas's web pages: the Preview tab's, and each open .html file's. They
 * stay mounted while their tab is open, so a page and its unsent comments
 * survive tab switches: layers over the canvas body, under the tab strip (a
 * moved iframe reloads). A file's page loads the first time its tab shows.
 * In the Preview tab a new page replaces the one shown.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import { closePreview, type PreviewTarget, previewTargetKey } from '@/api/preview'
import type { DesignFeedback } from '@/lib/design-feedback'
import type { PreviewTabViewProps } from '../Preview/PreviewTabView'
import { lazySurface } from '@/lib/lazy-surface'
import { cn } from '@/lib/utils'
import type { WorkspaceFileInfo } from '@/api/types'
import { isHtmlFile } from '../viewers/file-kind'
import type { DockTab, DockTabOf } from './dock-tabs'
import { PhoneBarSlot, StripSlot, usePhoneBarSlot, useStripSlot } from './phone-bar-slot'
import { useCurrentFile } from './useCurrentFile'

// Kept out of the startup bundle; prefetched while the app is idle.
const PreviewTabView = lazySurface(() => import('../Preview/PreviewTabView'), 'PreviewTabView')

function releaseListener(previewId: string) {
  void closePreview(previewId).catch(() => {})
}

/**
 * The listener behind each tab, let go when the last tab on it closes or
 * shows another page (every file of a workspace is on one).
 */
export function usePreviewListeners() {
  const previewIdsRef = useRef(new Map<string, string>())
  const moveTo = useCallback((tabId: string, previewId: string | null) => {
    const ids = previewIdsRef.current
    const before = ids.get(tabId)
    if (previewId) ids.set(tabId, previewId)
    else ids.delete(tabId)
    if (before && before !== previewId && ![...ids.values()].includes(before)) releaseListener(before)
  }, [])
  const handleTabClosed = useCallback((tab: DockTab) => moveTo(tab.id, null), [moveTo])
  return { handlePreviewId: moveTo, handleTabClosed }
}

export function DockPreviewPages({
  workspace,
  open,
  tabs,
  activeTabId,
  onPreviewId: handlePreviewId,
  onPageTitle,
  onSendComments: onSendPreviewComments,
  onSendText,
  onOpenTarget: openPreviewTarget,
  onRequestClose: closeTab,
  fileOf,
  asSource,
  onShowSource,
  listingAt,
}: {
  workspace: string
  open: boolean
  /** The strip's tabs. */
  tabs: readonly DockTab[]
  activeTabId: string
  onPreviewId: (tabId: string, previewId: string) => void
  /** The page in the Preview tab named itself: the tab shows its title. */
  onPageTitle: (tabId: string, title: string, path: string) => void
  onSendComments?: (feedback: DesignFeedback) => void
  onSendText?: (text: string) => void
  onOpenTarget: (target: PreviewTarget) => void
  onRequestClose: (tabId: string) => void
  /** A file tab's file by the listing, and whether it is in there. */
  fileOf: (file: WorkspaceFileInfo) => { file: WorkspaceFileInfo; listed: boolean }
  /** The .html files read as source now (by path): their pages wait, hidden. */
  asSource: ReadonlySet<string>
  onShowSource: (tab: DockTabOf<'file'>, path: string) => void
  /** When the workspace's files were last listed. */
  listingAt: number
}) {
  const pages = tabs
    .filter((tab): tab is DockTabOf<'preview' | 'file'> => tab.type === 'preview' || (tab.type === 'file' && isHtmlFile(tab.file)))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  // A strip restored with ten pages loads the one on show.
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set())
  const shown = pages.find((tab) => tab.id === activeTabId && open && !(tab.type === 'file' && asSource.has(tab.file.path)))
  if (shown && !seen.has(shown.id)) setSeen(new Set([...seen, shown.id]))
  // Only the page on show puts its actions in the bar above.
  const phoneSlot = usePhoneBarSlot()
  const stripSlot = useStripSlot()
  const common = { workspace, onPreviewId: handlePreviewId, onPageTitle, onSendComments: onSendPreviewComments, onSendText, onOpenTarget: openPreviewTarget, onRequestClose: closeTab }

  return (
    <>
      {pages.filter((tab) => tab.type === 'preview' || seen.has(tab.id)).map((tab) => {
        const active = tab === shown
        return (
          <div
            key={tab.id}
            data-dock-preview={tab.id}
            className={cn('absolute inset-x-0 top-(--spacing-tab-bar) bottom-0 empty:hidden', tab.id === activeTabId && !(tab.type === 'file' && asSource.has(tab.file.path)) ? undefined : 'hidden')}
          >
            {tab.type === 'file' ? (
              <PhoneBarSlot.Provider value={active ? phoneSlot : null}>
                <StripSlot.Provider value={active ? stripSlot : null}>
                  <FilePage {...common} tab={tab} active={active} {...fileOf(tab.file)} listingAt={listingAt} onShowSource={(path) => onShowSource(tab, path)} />
                </StripSlot.Provider>
              </PhoneBarSlot.Provider>
            ) : (
              // Another page is a new view (its own listener and comments), crossfading in at fast, kept under reduced motion (DESIGN.md → Motion).
              <div key={previewTargetKey(tab.target)} data-browser-page="" className="oa-stage-fade h-full">
                <PreviewTabView {...common} tabId={tab.id} target={tab.target} navKey={tab.navKey} active={active} />
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

function FilePage({ tab, file, listed, listingAt, ...view }: Omit<PreviewTabViewProps, 'tabId' | 'target' | 'navKey' | 'file'> & {
  tab: DockTabOf<'file'>
  file: WorkspaceFileInfo
  listed: boolean
  listingAt: number
}) {
  const current = useCurrentFile(view.workspace, file, { listed, listingAt })
  const target = useMemo(() => ({ kind: 'file' as const, path: tab.file.path }), [tab.file.path])
  // Gone from disk: the file tab under this layer says so.
  if (current.deleted) return null
  return <PreviewTabView {...view} tabId={tab.id} target={target} navKey={0} file={current} />
}
