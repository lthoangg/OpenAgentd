/**
 * NewSessionScreen: the new chat (`/?workspace=<path>`, gallery page 2).
 *
 * Just the composer. Above it, the workspace chip ("Repo: demo", "Folder:
 * notes", or Chat), a picker, and "on <computer>" as a label while the app
 * knows more than one (a window is on one computer; the sidebar foot
 * changes it). Nothing is saved until the first message. No starter
 * prompts: the composer, four lines tall, is the call to action.
 *
 * A second chip, "Agent: openagentd", sits beside it when more than one agent
 * profile can be started (``AgentPicker``); the pick goes with the first
 * message.
 *
 * ``setup``: until a message could run (no model, or its provider is not
 * connected), the model setup card sits above the composer.
 *
 * ``leaving``: the first message was just sent. AgentChatView renders an
 * inert copy over the incoming chat that fades away while the composer
 * glides to the bottom; ``composerPlaceholderHeight`` holds the composer's
 * place so the copy does not reflow as it fades.
 */
import { useEffect, useMemo, type ReactNode } from 'react'
import { m } from 'framer-motion'
import { DURATIONS_S, EASINGS } from '@/lib/motion'
import { useQuery } from '@tanstack/react-query'
import { getCodingWorkspaceTree } from '@/api/client'
import type { CodingWorkspaceTreeChat, CodingWorkspaceTreeRepository } from '@/api/types'
import { queryKeys } from '@/queries/keys'
import { useAgentProfilesQuery } from '@/queries/useAgentProfilesQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { defaultProfile, effectiveProfiles } from '@/queries/useAgentProfilesQuery'
import { useComputerName } from '@/hooks/use-computer-name'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { LoadError } from '@/components/ui/load-error'
import { WorkspacePicker } from './WorkspacePicker'
import { AgentPicker } from './AgentPicker'
import { KeyHintsLine } from './KeyHintsLine'
import { computerMidSentence } from '@/lib/app-backend'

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
  /** A phone: the composer docks at the bottom, the rest sits at the top. */
  phone?: boolean
  /** Fade out as an inert copy (the hand-off into the chat). */
  leaving?: boolean
  /** While leaving: the height the composer had, kept as empty space. */
  composerPlaceholderHeight?: number
  /** Switch the draft to another project. */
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
  // A failed load is not "no projects": say so (DESIGN.md → Rulebook 10). The
  // picker still opens, so Open workspace… stays in reach.
  const treeError = treeFailed && !tree
    ? <LoadError message="Couldn't load folders." onRetry={() => { void refetchTree() }} retrying={treeFetching} />
    : null
  const { name: computer, several: severalComputers } = useComputerName()

  // The agent chip shows only when there is a choice: more than one profile you can start.
  const { data: profileList } = useAgentProfilesQuery(workspace)
  const startable = useMemo(() => effectiveProfiles(profileList?.profiles ?? []).filter((p) => p.user_invocable), [profileList])
  const fallback = defaultProfile(startable)
  const picked = useAgentStore((s) => s.sessionAgentProfile)
  const setDraftAgentProfile = useAgentStore((s) => s.setDraftAgentProfile)
  const current = startable.find((p) => p.name === picked) ?? fallback
  // A pick this workspace does not list (it came from another one) is not sent.
  useEffect(() => {
    if (picked && profileList && !startable.some((p) => p.name === picked)) setDraftAgentProfile(null)
  }, [picked, profileList, startable, setDraftAgentProfile])

  const where = (
    <div className={`flex min-w-0 max-w-full flex-wrap items-center gap-1 ${phone ? '' : 'justify-center'}`}>
      <WorkspacePicker
        workspace={workspace}
        label={workspaceName}
        isChat={isChat}
        chat={chatWorkspace}
        repositories={repositories}
        onSelect={onSelectWorkspace}
        onOpenFolder={onOpenFolder}
      />
      {severalComputers && <span className="min-w-0 truncate text-sm text-(--color-text-muted)">on {computerMidSentence(computer)}</span>}
      {startable.length > 1 && current && (
        <AgentPicker
          profiles={startable}
          current={current.name}
          phone={phone}
          onSelect={(name) => setDraftAgentProfile(name === fallback?.name ? null : name)}
        />
      )}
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
      <m.div {...motionProps}>
        <div className="flex w-full flex-col gap-4 px-4 pt-4 pb-4">
          {where}
          {treeError}
          {setup && <div className="w-full">{setup}</div>}
        </div>
      </m.div>
    )
  }

  return (
    <m.div {...motionProps}>
      {/* Desktop: the composer sits a little above center (the spacer above
          is the shorter one), so it lands near the optical middle. */}
      <div className={`mx-auto flex w-full max-w-3xl flex-col px-4 ${isMobile ? 'pt-6 pb-4' : 'flex-1 pb-28'}`}>
        {!isMobile && <div className="min-h-8 flex-[38]" aria-hidden="true" />}
        <div className="flex flex-col gap-3.5">
          {where}
          {treeError}
          {/* The composer's width (components/composer/Composer.tsx, max-w-160), so the card's edges line up with it. */}
          {setup && <div className={`w-full ${isMobile ? '' : 'mx-auto max-w-160'}`}>{setup}</div>}
          {composer && <div className="w-full">{composer}</div>}
          {composer && !setup && !leaving && !isMobile && <KeyHintsLine />}
          {leaving && composerPlaceholderHeight !== undefined && (
            <div data-composer-placeholder aria-hidden="true" className="w-full" style={{ height: composerPlaceholderHeight }} />
          )}
        </div>
        {!isMobile && <div className="min-h-8 flex-[62]" aria-hidden="true" />}
      </div>
    </m.div>
  )
}
