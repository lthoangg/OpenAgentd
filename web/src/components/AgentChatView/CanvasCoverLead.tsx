/**
 * The lead of the canvas's strip while the canvas covers the chat (below
 * 1024px, a center too narrow for both, or maximized): the chat header's
 * lead (the traffic lights' room and, with the sidebar hidden, its buttons),
 * then "‹ <chat title>", which gives the chat back, and the chat's live
 * state (Running, or Needs you while it waits on an answer). The canvas owns
 * the whole panel then, so this is how the chat stays in sight.
 */
import type { HTMLAttributes } from 'react'
import { ChevronLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StatusChip } from '@/components/ui/chip'
import type { OS } from '@/hooks/use-platform'
import { STATUS } from '@/lib/status'
import { cn } from '@/lib/utils'
import { useAgentStore } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { ChatHeaderLead } from './AgentChatHeader'

/** What the covered chat is doing, in the shared words: it waits on you, or it runs. */
export function useCoveredChatState(): 'needsYou' | 'running' | null {
  const waiting = useAgentStore((s) => openQuestion(s) !== null)
  const running = useAgentStore((s) => isRunLive(s.sessionRun))
  return waiting ? 'needsYou' : running ? 'running' : null
}

export function CanvasCoverLead({
  dragHandlers,
  isMacOverlay,
  sidebarShown,
  os,
  onSidebarToggle,
  onSearch,
  onNewChat,
  needsYouCount,
  chatTitle,
  onBackToChat,
}: {
  dragHandlers: HTMLAttributes<HTMLElement>
  isMacOverlay: boolean
  sidebarShown: boolean
  os: OS
  onSidebarToggle: () => void
  onSearch?: () => void
  onNewChat?: () => void
  needsYouCount?: number
  /** The chat's title, or what the chat header says without one. */
  chatTitle: string
  /** Show the chat: restore a maximized canvas, or hide one that covers a narrow window. */
  onBackToChat: () => void
}) {
  const state = useCoveredChatState()
  return (
    <div {...dragHandlers} className={cn('flex min-w-0 items-stretch', isMacOverlay && 'select-none')}>
      <ChatHeaderLead
        sidebarShown={sidebarShown}
        isMacOverlay={isMacOverlay}
        os={os}
        onSidebarToggle={onSidebarToggle}
        onSearch={onSearch}
        onNewChat={onNewChat}
        needsYouCount={needsYouCount}
        altKey={false}
      />
      <div data-cover-chat="" className={cn('flex min-w-0 items-center gap-1.5 pr-2', sidebarShown && !isMacOverlay && 'pl-1')}>
        <Button
          type="button"
          variant="quiet"
          size="sm"
          className="h-7 max-w-48 min-w-0 gap-0.5 pr-2 pl-1 text-(--color-text)"
          aria-label={`Back to the chat: ${chatTitle}`}
          onClick={onBackToChat}
        >
          <ChevronLeft aria-hidden="true" />
          <span className="truncate">{chatTitle}</span>
        </Button>
        {state && <StatusChip status={STATUS[state]} className="shrink-0" />}
      </div>
    </div>
  )
}
