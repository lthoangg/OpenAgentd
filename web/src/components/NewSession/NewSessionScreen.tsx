/**
 * NewSessionScreen — the new-session draft (`/?workspace=<path>`).
 *
 * Nothing is saved until the first message: this screen names the folder
 * the session will run in (a chip that switches it), hosts the composer on
 * desktop (phones dock it at the bottom), and offers the way back to earlier work:
 * this folder's three latest sessions, under Continue. Other folders are one
 * click away in the folder picker, so there is no second folder list. No
 * starter prompts, key hints or branch: the composer is the call to action,
 * and the status bar already shows the branch.
 *
 * ``setup``: until a message could run (no model, or its provider is not
 * connected), the model setup card sits above the composer.
 *
 * ``leaving``: the first message was just sent. AgentChatView renders an
 * inert copy over the incoming chat that fades away while the composer
 * glides to the bottom; ``composerPlaceholderHeight`` holds the composer's
 * place so the copy does not reflow as it fades.
 */
import type { ReactNode } from 'react'
import { motion } from 'framer-motion'
import { DURATIONS_S, EASINGS } from '@/lib/motion'
import { useQuery } from '@tanstack/react-query'
import { getCodingWorkspaceTree } from '@/api/client'
import type { CodingWorkspaceTreeChat, CodingWorkspaceTreeRepository } from '@/api/types'
import { queryKeys } from '@/queries/keys'
import { useWorkspaceSessionsQuery } from '@/queries/useSessionsQuery'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { ChatNote, RecentSessionsList } from '../WorkspaceInfoCard'
import { DockLoadError } from '../WorkspacePanel/DockLoadError'
import { WorkspacePicker } from './WorkspacePicker'

const RECENT_SESSIONS = 3
const NO_REPOSITORIES: CodingWorkspaceTreeRepository[] = []

export function NewSessionScreen({
  workspace,
  workspaceName,
  isChat,
  chatWorkspace,
  composer = null,
  setup = null,
  isMobile,
  phone = false,
  leaving = false,
  composerPlaceholderHeight,
  onSelectWorkspace,
  onOpenFolder,
}: {
  workspace: string
  workspaceName: string
  isChat: boolean
  chatWorkspace: CodingWorkspaceTreeChat | null
  /** The composer, when it sits in this screen (desktop). */
  composer?: ReactNode
  /** The model setup card, while no message could run. */
  setup?: ReactNode
  isMobile: boolean
  /**
   * A phone: just the folder chip, no heading and no Continue
   * (Sessions is one level up).
   */
  phone?: boolean
  /** Fade out as an inert copy (the hand-off into the chat). */
  leaving?: boolean
  /** While leaving: the height the composer had, kept as empty space. */
  composerPlaceholderHeight?: number
  /** Switch the draft to another folder. */
  onSelectWorkspace: (path: string) => void
  onOpenFolder: () => void
}) {
  const reducedMotion = useReducedMotion()
  const { data: tree, isError: treeFailed, isFetching: treeFetching, refetch: refetchTree } = useQuery({
    queryKey: queryKeys.coding.tree(),
    queryFn: getCodingWorkspaceTree,
    staleTime: 30_000,
  })
  const repositories = tree?.repositories ?? NO_REPOSITORIES
  // A failed load is not "no folders": say so (DESIGN.md → Rulebook 10). The
  // chip still opens the picker, so Open workspace… stays in reach.
  const treeError = treeFailed && !tree
    ? <DockLoadError message="Couldn't load folders." onRetry={() => { void refetchTree() }} retrying={treeFetching} className="" />
    : null
  const { data: here } = useWorkspaceSessionsQuery(workspace)

  const recentSessions = (here?.pages.flatMap((page) => page.data) ?? [])
    .filter((session) => !session.parent_session_id)
    .slice(0, RECENT_SESSIONS)
  // A first Chat: once it has sessions the note has been read (and, on
  // desktop, Continue takes its place). Waits for the list, so it never flashes.
  const chatNote = isChat && here !== undefined && recentSessions.length === 0
    ? <ChatNote onOpenFolder={onOpenFolder} />
    : null

  const picker = (
    <WorkspacePicker
      workspace={workspace}
      label={workspaceName}
      isChat={isChat}
      chat={chatWorkspace}
      repositories={repositories}
      onSelect={onSelectWorkspace}
      onOpenFolder={onOpenFolder}
    />
  )

  const motionProps = {
    'data-testid': leaving ? 'new-session-screen-leaving' : 'new-session-screen',
    // Leaving starts from fully shown: ``initial={false}`` would start it
    // at the ``animate`` target and skip the fade.
    // A phone's stack push already slides the screen in: a second fade and
    // lift on top of it reads as a jolt (on-device report).
    initial: leaving ? { opacity: 1, y: 0 } : reducedMotion || phone ? false : { opacity: 0, y: 6 },
    animate: leaving ? { opacity: 0, y: -8 } : { opacity: 1, y: 0 },
    transition: reducedMotion ? { duration: 0 } : leaving ? { duration: DURATIONS_S.fast, ease: EASINGS.inOut } : { duration: DURATIONS_S.fast, ease: EASINGS.out },
    inert: leaving || undefined,
    'aria-hidden': leaving || undefined,
    className: `flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto ${leaving ? 'pointer-events-none absolute inset-0' : ''}`,
  } as const

  if (phone) {
    return (
      <motion.div {...motionProps}>
        <div className="flex w-full flex-col gap-4 px-4 pt-4 pb-4">
          {/* The chip reads "in <folder>" itself. */}
          <div className="flex min-w-0 items-center">{picker}</div>
          {treeError}
          {setup && <div className="w-full">{setup}</div>}
          {chatNote}
        </div>
      </motion.div>
    )
  }

  return (
    <motion.div {...motionProps}>
      {/* Desktop: the hero sits a little above center (the spacer above is
          the shorter one) so the composer lands near the optical middle. */}
      <div className={`mx-auto flex w-full max-w-3xl flex-col px-4 ${isMobile ? 'pt-6 pb-4' : 'flex-1 pb-28'}`}>
        {!isMobile && <div className="min-h-8 flex-[38]" aria-hidden="true" />}
        <div className="flex flex-col items-center gap-3 text-center">
          <h1 className={`font-semibold text-(--color-text) ${isMobile ? 'self-start text-left text-base' : 'text-base md:text-lg'}`}>
            {isChat ? 'Ask anything' : (
              <>What should we do in <span className="font-mono">{workspaceName}</span>?</>
            )}
          </h1>
          <div className={`flex max-w-full flex-wrap items-center gap-2 ${isMobile ? 'self-start' : 'justify-center'}`}>
            {picker}
            {treeError}
          </div>
          {setup && <div className="mx-auto mt-2 w-full max-w-160">{setup}</div>}
          {/* ``text-left``: the hero is centered, and the composer's
              textarea, chips and menus must not inherit it. */}
          {composer && <div className="mt-2 w-full text-left">{composer}</div>}
          {chatNote && <div className="mx-auto mt-1 w-full max-w-160 text-left">{chatNote}</div>}
          {leaving && composerPlaceholderHeight !== undefined && (
            <div data-composer-placeholder aria-hidden="true" className="mt-2 w-full" style={{ height: composerPlaceholderHeight }} />
          )}
        </div>

        <div className={`mx-auto mt-8 flex w-full flex-col gap-6 ${isMobile ? 'mt-6' : 'max-w-160'}`}>
          {recentSessions.length > 0 && (
            <RecentSessionsList
              sessions={recentSessions}
              workspace={workspace}
              label="Continue"
              headingLevel={2}
            />
          )}
        </div>
        {!isMobile && <div className="min-h-8 flex-[62]" aria-hidden="true" />}
      </div>
    </motion.div>
  )
}
