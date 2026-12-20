/**
 * The Preview tab's page. It stays mounted while the tab is open, so the page
 * and its unsent comments survive tab switches: a layer over the canvas body,
 * under the tab strip (a moved iframe reloads). A new page replaces the one
 * shown, and the listener of the page it replaced closes.
 */
// Not compiled, as when this code was part of WorkspacePanel, which the React
// Compiler skipped; compiling it is a change of its own to verify.
'use no memo'
import { useCallback, useRef } from 'react'
import { closePreview, type PreviewTarget, previewTargetKey } from '@/api/preview'
import type { DesignFeedback } from '@/lib/design-feedback'
import { lazySurface } from '@/lib/lazy-surface'
import { cn } from '@/lib/utils'
import { usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'
import type { DockTab } from './dock-tabs'

// Kept out of the startup bundle; prefetched while the app is idle.
const PreviewTabView = lazySurface(() => import('../Preview/PreviewTabView'), 'PreviewTabView')

/**
 * Let a listener go, unless the agent still uses its page; then a hidden
 * copy keeps that page loaded. A listener that goes may not be reopened by
 * a hidden copy.
 */
function releaseListener(previewId: string) {
  void closePreview(previewId, { keepAgentPage: true })
    .then((closed) => {
      if (closed) usePreviewKeepAliveStore.getState().forgetPreviewId(previewId)
    })
    .catch(() => {})
}

/** The preview listener behind the Preview tab, let go when its page is replaced or the tab closes. */
export function usePreviewListeners() {
  const previewIdsRef = useRef(new Map<string, string>())
  const handlePreviewId = useCallback((tabId: string, previewId: string) => {
    const ids = previewIdsRef.current
    const before = ids.get(tabId)
    ids.set(tabId, previewId)
    if (before && before !== previewId) releaseListener(before)
  }, [])
  const handleTabClosed = useCallback((tab: DockTab) => {
    if (tab.type !== 'preview') return
    const ids = previewIdsRef.current
    const previewId = ids.get(tab.id)
    ids.delete(tab.id)
    if (previewId) releaseListener(previewId)
  }, [])
  return { handlePreviewId, handleTabClosed }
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
}: {
  workspace: string
  open: boolean
  /** The strip's tabs. */
  tabs: readonly DockTab[]
  activeTabId: string
  onPreviewId: (tabId: string, previewId: string) => void
  /** The page named itself: the tab shows its title. */
  onPageTitle: (tabId: string, title: string, path: string) => void
  onSendComments?: (feedback: DesignFeedback) => void
  onSendText?: (text: string) => void
  onOpenTarget: (target: PreviewTarget) => void
  onRequestClose: (tabId: string) => void
}) {
  const previewTabs = tabs
    .filter((tab): tab is Extract<DockTab, { type: 'preview' }> => tab.type === 'preview')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  return (
    <>
      {previewTabs.map((tab) => {
        const showing = activeTabId === tab.id
        return (
          <div
            key={tab.id}
            data-dock-preview={tab.id}
            className={cn('absolute inset-x-0 top-(--spacing-tab-bar) bottom-0', !showing && 'hidden')}
          >
            {/* Another page is a new view (its own listener and comments), crossfading in at fast, kept under reduced motion (DESIGN.md → Motion). */}
            <div key={previewTargetKey(tab.target)} data-browser-page="" className="oa-stage-fade h-full">
              <PreviewTabView
                workspace={workspace}
                tabId={tab.id}
                target={tab.target}
                navKey={tab.navKey}
                onPreviewId={handlePreviewId}
                onPageTitle={onPageTitle}
                onSendComments={onSendPreviewComments}
                onSendText={onSendText}
                onOpenTarget={openPreviewTarget}
                active={open && showing}
                onRequestClose={closeTab}
              />
            </div>
          </div>
        )
      })}
    </>
  )
}
