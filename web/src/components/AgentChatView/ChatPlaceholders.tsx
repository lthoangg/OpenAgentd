/**
 * What the chat column says while there is no chat to show: the session is
 * not on the server, it or its workspace is still opening, the server does
 * not answer, or no workspace is attached. AgentChatView picks which.
 */
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { TranscriptSkeleton } from '@/components/AgentView/TranscriptSkeleton'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { useIsMobile } from '@/hooks/use-mobile'
import { useIsPhone } from '@/hooks/use-is-phone'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, dispatchAppShortcut } from '@/lib/app-shortcuts'
import { useShortcutLabel } from '@/lib/keyboard/hooks'
import { useAgentStore } from '@/stores/useAgentStore'
import { useChatColumn } from '@/stores/useDisplayPrefsStore'
import { isHistoryKnown } from '@/stores/useAgentStore/history-load-state'

const GONE_WHY = 'It may have been deleted, or the link is wrong.'

/** The URL names a session the server does not have. */
export function SessionNotFound() {
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const isPhone = useIsPhone()
  const { os } = usePlatform()
  const shortcut = useShortcutLabel()
  return (
    <EmptyState
      // A phone's navigation bar already says "Session not found".
      title={isPhone ? GONE_WHY : 'Session not found'}
      body={isPhone ? undefined : GONE_WHY}
      action={
        // A phone's way back is the Sessions list it came from. Desktop
        // can also look for the session it meant (desktop mockup 12.5).
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="button" onClick={() => navigate({ to: isPhone ? '/sessions' : '/', replace: true })}>
            {isPhone ? 'Back to Sessions' : 'New session'}
          </Button>
          {!isMobile && (
            <Button type="button" variant="secondary" onClick={() => dispatchAppShortcut(APP_SHORTCUTS.switchWorkspace, os)}>
              Find a session <span className="text-(--color-text-muted)">{shortcut('switchWorkspace')}</span>
            </Button>
          )}
        </div>
      }
    />
  )
}

/**
 * A session on its way whose title is not known yet: the header holds the
 * title's place instead of saying "Choose a workspace" or "Untitled session".
 */
export function useTitlePending(sessionId: string | null | undefined, sessionTitle: string | null | undefined, sessionNotFound: boolean, sessionLoading: boolean): boolean {
  // Loading, or failed to load: the title is not known, so "Untitled chat" would be wrong.
  const historyKnown = useAgentStore((s) => isHistoryKnown(s.historyLoad))
  return Boolean(sessionId) && !sessionTitle && !sessionNotFound && (sessionLoading || !historyKnown)
}

/**
 * A session or a workspace on its way, with nothing of it on screen yet: the
 * conversation's outline where the transcript will land (DESIGN.md →
 * Rulebook 10), named ``title`` for screen readers. ``withComposer`` draws the
 * composer's place too, for when the real one cannot mount yet (no workspace).
 */
export function OpeningScreen({ title, withComposer = false }: { title: string; withComposer?: boolean }) {
  const column = useChatColumn()
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className={`mx-auto px-3 py-6 sm:px-4 sm:py-6 ${column}`}>
          <TranscriptSkeleton label={title} />
        </div>
      </div>
      {withComposer && (
        <div aria-hidden="true" data-opening-composer="" className="oa-fade-in-late mx-auto w-full max-w-reading px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-4">
          <Skeleton className="h-12 w-full rounded-surface" />
        </div>
      )}
    </div>
  )
}

/** Opened while the server is down, nothing loaded, so no workspace is known. */
export function ServerUnreachable() {
  const queryClient = useQueryClient()
  return (
    <EmptyState
      title="Can't reach the server"
      body="This session opens once the server answers again."
      action={
        <Button type="button" onClick={() => void queryClient.invalidateQueries()}>
          Retry
        </Button>
      }
    />
  )
}

export function NoWorkspace({ onOpenFolder }: { onOpenFolder: () => void }) {
  return (
    <EmptyState
      title="No workspace attached"
      body="Open a workspace, a folder on this computer, to start a session."
      action={
        <Button type="button" onClick={onOpenFolder}>
          Open workspace…
        </Button>
      }
    />
  )
}
