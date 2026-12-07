/**
 * NewSessionScreen: the new chat (`/?workspace=<path>`, gallery page 2).
 *
 * Just the composer. Above it, "<project> on <computer>": the project is a
 * picker, the computer a label (a window is on one computer; the sidebar
 * foot changes it). Nothing is saved until the first message. Before the
 * user's very first chat, three starters sit under the composer; each only
 * fills it.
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
import { useAnyChatExistsQuery } from '@/queries/useSessionsQuery'
import { useComputerName } from '@/hooks/use-computer-name'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { DockLoadError } from '../WorkspacePanel/DockLoadError'
import { WorkspacePicker } from './WorkspacePicker'

const NO_REPOSITORIES: CodingWorkspaceTreeRepository[] = []

/** A starter fills the composer; nothing runs until the user sends. */
export interface Starter {
  label: string
  /** What goes in the composer. */
  text: string
  /** A quiet word after the label. */
  hint?: string
  /** The mode it fills in with: "read only" is Plan, which changes no files. */
  mode?: 'plan'
}

export const STARTERS: readonly Starter[] = [
  { label: 'Explain how this project is laid out', text: 'Explain how this project is laid out', hint: 'read only', mode: 'plan' },
  { label: 'Find and fix a failing test', text: 'Find and fix a failing test' },
  { label: 'Set up instructions for the agent', text: '/init', hint: '/init' },
]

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
  onStarter,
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
  /** A phone: the composer docks at the bottom, the rest sits at the top. */
  phone?: boolean
  /** Fade out as an inert copy (the hand-off into the chat). */
  leaving?: boolean
  /** While leaving: the height the composer had, kept as empty space. */
  composerPlaceholderHeight?: number
  /** Switch the draft to another project. */
  onSelectWorkspace: (path: string) => void
  onOpenFolder: () => void
  /** Fill the composer with a starter. */
  onStarter?: (starter: Starter) => void
}) {
  const reducedMotion = useReducedMotion()
  const { data: tree, isError: treeFailed, isFetching: treeFetching, refetch: refetchTree } = useQuery({
    queryKey: queryKeys.coding.tree(),
    queryFn: getCodingWorkspaceTree,
    staleTime: 30_000,
  })
  const repositories = tree?.repositories ?? NO_REPOSITORIES
  // A failed load is not "no projects": say so (DESIGN.md → Rulebook 10). The
  // picker still opens, so Open workspace… stays in reach.
  const treeError = treeFailed && !tree
    ? <DockLoadError message="Couldn't load folders." onRetry={() => { void refetchTree() }} retrying={treeFetching} className="" />
    : null
  const { name: computer } = useComputerName()
  // Starters only before the very first chat; waits for the answer, so
  // they never flash for someone who has chats.
  const { data: anyChat } = useAnyChatExistsQuery()
  const starters = anyChat === false && onStarter && !leaving ? (
    <ul aria-label="Starters" className="mx-auto flex w-full max-w-160 flex-col gap-0.5">
      {STARTERS.map((starter) => (
        <li key={starter.label}>
          <button
            type="button"
            onClick={() => onStarter(starter)}
            className="flex w-full items-baseline gap-2.5 rounded-[10px] px-3 py-2 text-left text-sm text-(--color-text-2) transition-colors hover:bg-(--bg-key) hover:text-(--color-text) pointer-coarse:min-h-9 phone:min-h-(--phone-control)"
          >
            <span className="min-w-0 truncate">{starter.label}</span>
            {starter.hint && <span className="ml-auto shrink-0 text-xs text-(--color-text-muted)">{starter.hint}</span>}
          </button>
        </li>
      ))}
    </ul>
  ) : null

  // "This computer" and "This server" are names that read lower case mid-sentence.
  const midSentence = (name: string) => (/^This (?:computer|server)$/.test(name) ? `t${name.slice(1)}` : name)
  const where = (
    <div className={`flex min-w-0 max-w-full items-center gap-1 ${phone ? '' : 'justify-center'}`}>
      <WorkspacePicker
        workspace={workspace}
        label={workspaceName}
        isChat={isChat}
        chat={chatWorkspace}
        repositories={repositories}
        onSelect={onSelectWorkspace}
        onOpenFolder={onOpenFolder}
      />
      <span className="min-w-0 truncate text-sm text-(--color-text-muted)">on {midSentence(computer)}</span>
    </div>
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
          {where}
          {treeError}
          {setup && <div className="w-full">{setup}</div>}
          {starters}
        </div>
      </motion.div>
    )
  }

  return (
    <motion.div {...motionProps}>
      {/* Desktop: the composer sits a little above center (the spacer above
          is the shorter one), so it lands near the optical middle. */}
      <div className={`mx-auto flex w-full max-w-3xl flex-col px-4 ${isMobile ? 'pt-6 pb-4' : 'flex-1 pb-28'}`}>
        {!isMobile && <div className="min-h-8 flex-[38]" aria-hidden="true" />}
        <div className="flex flex-col gap-3.5">
          {where}
          {treeError}
          {setup && <div className="w-full">{setup}</div>}
          {composer && <div className="w-full">{composer}</div>}
          {leaving && composerPlaceholderHeight !== undefined && (
            <div data-composer-placeholder aria-hidden="true" className="w-full" style={{ height: composerPlaceholderHeight }} />
          )}
          {starters}
        </div>
        {!isMobile && <div className="min-h-8 flex-[62]" aria-hidden="true" />}
      </div>
    </motion.div>
  )
}
