/**
 * HeaderCrumb — the chat header's one line (design/redesign.md → Stage
 * layout): ``project · chat title · repo``. The title is the one part in full
 * ink and the first to shorten; the repo is the branch, or the worktree's
 * name inside a worktree, and is left out where the folder is not a git
 * repository (and in Chat). A chat another chat started reads
 * ``project · parent › chat · repo``, and the parent's name opens it: the way
 * back that the "Started by" strip above the composer used to be.
 * Uncommitted changes add ``· 3 changed``, which opens the Changes tab.
 *
 * Read-only text otherwise: sessions are renamed from the sidebar, and a
 * press on the bare line drags the window in the desktop app.
 */
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { getCodingWorkspaceStatus } from '@/api/client'
import type { SessionSentFrom } from '@/api/types'
import { HeaderSessionTitle } from './HeaderSessionTitle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { queryKeys } from '@/queries/keys'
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
  /** Files changed since the last commit (the Changes tab's count); ``null`` outside git. */
  changeCount?: number | null
  /** Opens the Changes tab. */
  onOpenChanges?: () => void
}

function Part({ children, mono = false }: { children: ReactNode; mono?: boolean }) {
  return <span data-header-crumb-part="" className={mono ? 'shrink-0 font-mono text-xs' : 'shrink-0'}>{children}</span>
}

const SEP = <span aria-hidden="true" className="shrink-0 opacity-45">·</span>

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
  const label = `Open ${title}, which started this chat`
  return onOpen ? (
    <button
      type="button"
      data-header-crumb-part=""
      onClick={onOpen}
      aria-label={label}
      title={label}
      className="shrink-0 truncate rounded-xs underline-offset-2 hover:text-(--color-text) hover:underline focus-visible:underline focus-visible:outline-none"
    >
      {title}
    </button>
  ) : <Part>{title}</Part>
}

function ChangesLink({ count, onOpen }: { count: number; onOpen?: () => void }) {
  const text = `${count} changed`
  if (!onOpen) return <Part>{text}</Part>
  const label = `${count} changed ${count === 1 ? 'file' : 'files'}: open Changes`
  return (
    <button
      type="button"
      data-header-crumb-part=""
      data-header-changes=""
      onClick={onOpen}
      aria-label={label}
      title={label}
      className="shrink-0 rounded-xs tabular-nums underline-offset-2 hover:text-(--color-text) hover:underline focus-visible:underline focus-visible:outline-none"
    >
      {text}
    </button>
  )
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
  changeCount = null,
  onOpenChanges,
}: HeaderCrumbProps) {
  const repo = useRepoPart(workspace, checkoutName, isChat)
  // The parent's title, usually cached already (the sidebar, or the chat
  // the user came from).
  const parent = useQuery({ ...sessionDetailQueryOptions(parentSessionId ?? ''), enabled: Boolean(parentSessionId) && !sentFrom }).data
  const parentTitle = sentFrom
    ? sentFrom.title?.trim() || `the agent in ${workspaceLabel(sentFrom.workspace)}`
    : parentSessionId ? parent?.title?.trim() || 'the chat that started it' : null
  const openParent = sentFrom
    ? onOpenSession && (() => onOpenSession(sentFrom.session_id, sentFrom.workspace))
    : onOpenParent
  return (
    <div data-header-crumb="" className="flex min-w-0 items-center gap-2 whitespace-nowrap text-sm text-(--color-text-muted)">
      {projectTooltip ? (
        <Tooltip className="shrink-0">
          <TooltipTrigger render={<span data-header-crumb-part="" data-header-workspace="" className="shrink-0">{projectName}</span>} />
          <TooltipContent>{projectTooltip}</TooltipContent>
        </Tooltip>
      ) : <Part>{projectName}</Part>}
      {parentTitle && (
        <>
          {SEP}
          <ParentLink title={parentTitle} onOpen={openParent} />
          <span aria-hidden="true" className="shrink-0 opacity-45">›</span>
        </>
      )}
      {sessionTitle && (
        <>
          {!parentTitle && SEP}
          <span data-header-crumb-title="" className="flex min-w-0 text-(--color-text)">
            <HeaderSessionTitle key={sessionId ?? 'new'} sessionId={sessionId} title={sessionTitle} />
          </span>
        </>
      )}
      {repo && (
        <>
          {SEP}
          <Part mono>{repo}</Part>
        </>
      )}
      {repo && changeCount ? (
        <>
          {SEP}
          <ChangesLink count={changeCount} onOpen={onOpenChanges} />
        </>
      ) : null}
    </div>
  )
}
