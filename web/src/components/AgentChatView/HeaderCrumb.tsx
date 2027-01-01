/**
 * HeaderCrumb: the chat header's one line: the session's name, then where it
 * runs in muted text, the project and the repo. The name leads, in full ink,
 * and is the last to shorten: a long folder or branch gives up its middle
 * first, so the line never runs under the header's actions and still names
 * the session. The repo is the branch, or the worktree's name inside a
 * worktree, and is left out where the folder is not a git repository (and in
 * Chat). A session another one started says ``from <that one>`` after its
 * name, and the name opens it.
 *
 * Read-only text otherwise: sessions are renamed from the sidebar, and a
 * press on the bare line drags the window in the desktop app.
 */
import { useQuery } from '@tanstack/react-query'

import { getCodingWorkspaceStatus } from '@/api/client'
import type { SessionSentFrom } from '@/api/types'
import { HeaderSessionTitle } from './HeaderSessionTitle'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { queryKeys } from '@/queries/keys'
import { cn } from '@/lib/utils'
import { sessionDetailQueryOptions } from '@/queries/session-detail'
import { workspaceLabel } from '@/utils/workspace'

interface HeaderCrumbProps {
  workspace: string
  /** The project's name (a worktree's repository). */
  projectName: string
  /** Its tooltip: the path, which tells apart two projects of one name. */
  projectTooltip?: string
  /** The worktree's name when the chat runs in one. */
  checkoutName?: string | null
  /** Chat: no repo part, and its status is never probed. */
  isChat?: boolean
  sessionId: string | null
  sessionTitle: string | null
  /** The chat that started this one, in this project. */
  parentSessionId?: string | null
  onOpenParent?: () => void
  /** The chat in another project that sent this one its work; wins over the parent. */
  sentFrom?: SessionSentFrom | null
  onOpenSession?: (sessionId: string, workspace: string) => void
}

/**
 * A name this short stays whole; a longer one shortens before the title, down
 * to about this much. The title shrinks by 1, so its share rounds to nothing
 * until these stop; a factor below 1 there would leave an overflow.
 */
const SHORT = 12
const partFit = (text: string) => (text.length <= SHORT ? 'shrink-0' : 'min-w-24 shrink-99999')

/** A part other than the title. A hint gives the whole of a name that may be cut. */
function Part({ text, hint, mono = false }: { text: string; hint?: string; mono?: boolean }) {
  const label = <span data-header-crumb-part="" className={cn('flex min-w-0', mono && 'font-mono text-xs')}><MiddleCut text={text} tail={8} /></span>
  const tip = hint ?? (text.length > SHORT ? text : null)
  if (!tip) return <span className={partFit(text)}>{label}</span>
  return (
    <Tooltip className={partFit(text)}>
      <TooltipTrigger render={label} />
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  )
}

/** The repo part: the worktree, else the branch of a git folder, else nothing. */
function useRepoPart(workspace: string, checkoutName: string | null | undefined, isChat: boolean): string | null {
  const { data } = useQuery({
    queryKey: queryKeys.coding.status(workspace),
    queryFn: ({ signal }) => getCodingWorkspaceStatus(workspace, signal),
    enabled: !isChat,
  })
  if (isChat || !data?.is_git_repo) return null
  return checkoutName || data.branch || null
}

function ParentLink({ title, onOpen }: { title: string; onOpen?: () => void }) {
  const label = `Open ${title}, which started this session`
  return onOpen ? (
    <button
      type="button"
      data-header-crumb-part=""
      onClick={onOpen}
      aria-label={label}
      title={label}
      className={`${partFit(title)} truncate rounded-xs underline-offset-2 hover:text-(--color-text) hover:underline focus-visible:underline`}
    >
      {title}
    </button>
  ) : <Part text={title} />
}

export function HeaderCrumb({
  workspace,
  projectName,
  projectTooltip,
  checkoutName = null,
  isChat = false,
  sessionId,
  sessionTitle,
  parentSessionId = null,
  onOpenParent,
  sentFrom = null,
  onOpenSession,
}: HeaderCrumbProps) {
  const repo = useRepoPart(workspace, checkoutName, isChat)
  // The parent's title, usually cached already (the sidebar, or the chat
  // the user came from).
  const parent = useQuery({ ...sessionDetailQueryOptions(parentSessionId ?? ''), enabled: Boolean(parentSessionId) && !sentFrom }).data
  const parentTitle = sentFrom
    ? sentFrom.title?.trim() || `the agent in ${workspaceLabel(sentFrom.workspace)}`
    : parentSessionId ? parent?.title?.trim() || 'the session that started it' : null
  const openParent = sentFrom
    ? onOpenSession && (() => onOpenSession(sentFrom.session_id, sentFrom.workspace))
    : onOpenParent
  return (
    <div data-header-crumb="" className="flex min-w-0 items-baseline gap-3 overflow-hidden whitespace-nowrap text-sm text-(--color-text-muted)">
      {sessionTitle && (
        <span data-header-crumb-title="" className="flex min-w-0 shrink font-semibold text-(--color-text)">
          <HeaderSessionTitle key={sessionId ?? 'new'} sessionId={sessionId} title={sessionTitle} />
        </span>
      )}
      {parentTitle && (
        <span className="flex min-w-0 shrink-99999 items-baseline gap-1">
          from
          <ParentLink title={parentTitle} onOpen={openParent} />
        </span>
      )}
      <Part text={projectName} hint={projectTooltip} />
      {repo && <Part text={repo} mono />}
    </div>
  )
}
