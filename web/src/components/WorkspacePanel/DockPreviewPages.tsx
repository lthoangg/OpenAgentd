/**
 * Browser tabs' pages. Each stays mounted while its tab is open, so the page
 * and its unsent comments survive tab switches: one layer over the canvas
 * body, under the tab strip, in a fixed order (a moved iframe reloads). A
 * preview listener can serve several tabs (file previews of one workspace),
 * so it closes with the last one.
 */
// Not compiled, as when this code was part of WorkspacePanel, which the React
// Compiler skipped; compiling it is a change of its own to verify.
'use no memo'
import { useCallback, useRef } from 'react'
import { closePreview, type PreviewTarget } from '@/api/preview'
import type { DesignFeedback } from '@/lib/design-feedback'
import { isPublicTarget } from '@/lib/browser-view'
import { lazySurface } from '@/lib/lazy-surface'
import { cn } from '@/lib/utils'
import { usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'
import type { DockTab } from './dock-tabs'

// Kept out of the startup bundle; prefetched while the app is idle.
const PreviewTabView = lazySurface(() => import('../Preview/PreviewTabView'), 'PreviewTabView')
const BrowserTabView = lazySurface(() => import('../Preview/BrowserTabView'), 'BrowserTabView')

/** The preview listener behind each preview tab, closed when its last tab closes. */
export function usePreviewListeners() {
  const previewIdsRef = useRef(new Map<string, string>())
  const handlePreviewId = useCallback((tabId: string, previewId: string) => {
    previewIdsRef.current.set(tabId, previewId)
  }, [])
  const handleTabClosed = useCallback((tab: DockTab) => {
    if (tab.type !== 'preview') return
    const ids = previewIdsRef.current
    const previewId = ids.get(tab.id)
    ids.delete(tab.id)
    if (previewId && ![...ids.values()].includes(previewId)) {
      // The listener goes unless the agent still uses its page; then a
      // hidden copy keeps that page loaded. A listener that goes may not be
      // reopened by a hidden copy.
      void closePreview(previewId, { keepAgentPage: true })
        .then((closed) => {
          if (closed) usePreviewKeepAliveStore.getState().forgetPreviewId(previewId)
        })
        .catch(() => {})
    }
  }, [])
  return { handlePreviewId, handleTabClosed }
}

export function DockPreviewPages({
  workspace,
  open,
  tabs,
  activeTabId,
  onPreviewId: handlePreviewId,
  onSendComments: onSendPreviewComments,
  onOpenTarget: openPreviewTarget,
  onRequestClose: closeTab,
}: {
  workspace: string
  open: boolean
  /** The strip's tabs. */
  tabs: readonly DockTab[]
  activeTabId: string
  onPreviewId: (tabId: string, previewId: string) => void
  onSendComments?: (feedback: DesignFeedback) => void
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
            {isPublicTarget(tab.target) ? (
              // A site is drawn by the desktop shell, not framed (lib/browser-view).
              <BrowserTabView
                workspace={workspace}
                tabId={tab.id}
                target={tab.target}
                navKey={tab.navKey}
                onSendComments={onSendPreviewComments}
                onOpenTarget={openPreviewTarget}
                active={open && showing}
                onRequestClose={closeTab}
              />
            ) : (
              <PreviewTabView
                workspace={workspace}
                tabId={tab.id}
                target={tab.target}
                navKey={tab.navKey}
                onPreviewId={handlePreviewId}
                onSendComments={onSendPreviewComments}
                onOpenTarget={openPreviewTarget}
                active={open && showing}
                onRequestClose={closeTab}
              />
            )}
          </div>
        )
      })}
    </>
  )
}
