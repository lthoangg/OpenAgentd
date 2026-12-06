/**
 * The chat column between the header and the docked composer: one of the
 * placeholders (``ChatPlaceholders``) while there is no chat to show, the
 * new-session screen for a draft, or the transcript (``ActiveAgentView``),
 * with the draft screen fading out over it during the hand-off.
 * AgentChatView decides the inputs; this only picks what to draw.
 */
import type { ReactNode } from 'react'
import { motion } from 'framer-motion'
import { DURATIONS_S, EASINGS } from '@/lib/motion'
import { ActiveAgentView } from './ActiveAgentView'
import { WorkspaceInfoCard } from '../WorkspaceInfoCard'
import { NewSessionScreen } from '../NewSession/NewSessionScreen'
import { NoWorkspace, OpeningScreen, ServerUnreachable, SessionNotFound } from './ChatPlaceholders'
import type { useDraftHandoff } from './useDraftHandoff'
import type { CodingWorkspaceTreeChat } from '@/api/types'

type ActiveAgentViewProps = Parameters<typeof ActiveAgentView>[0]

interface ChatBodyProps {
  sessionNotFound: boolean
  workspace: string | null
  effectiveWorkspace: string | null
  sessionIdState: string | null
  isSessionLoading: boolean
  chatOnScreen: boolean
  isChatWorkspace: boolean
  chatWorkspace: CodingWorkspaceTreeChat | null
  workspaceName: string
  agentRegistryLoading: boolean
  serverDown: boolean
  /** No composer element can mount yet, so the opening screen draws its place. */
  openingWithComposer: boolean
  isDraft: boolean
  /** The composer, when the draft screen holds it (desktop). */
  inlineComposer: ReactNode
  setup: ReactNode
  isMobile: boolean
  isPhone: boolean
  onSelectWorkspace: (path: string) => void
  onOpenFolder: () => void
  draftHandoff: ReturnType<typeof useDraftHandoff>
  transcriptCoveredByDock: boolean
  reducedMotion: boolean
  activeView: Omit<ActiveAgentViewProps, 'emptyState'>
}

export function ChatBody({
  sessionNotFound,
  workspace,
  effectiveWorkspace,
  sessionIdState,
  isSessionLoading,
  chatOnScreen,
  isChatWorkspace,
  chatWorkspace,
  workspaceName,
  agentRegistryLoading,
  serverDown,
  openingWithComposer,
  isDraft,
  inlineComposer,
  setup,
  isMobile,
  isPhone,
  onSelectWorkspace,
  onOpenFolder,
  draftHandoff,
  transcriptCoveredByDock,
  reducedMotion,
  activeView,
}: ChatBodyProps) {
  if (sessionNotFound && !workspace) return <SessionNotFound />
  if (isSessionLoading && !chatOnScreen) {
    return <OpeningScreen title={isChatWorkspace ? 'Opening chat…' : 'Opening session…'} withComposer={openingWithComposer} />
  }
  if (workspace && agentRegistryLoading && !chatOnScreen) {
    return <OpeningScreen title={isChatWorkspace ? 'Opening chat…' : 'Opening workspace…'} withComposer={openingWithComposer} />
  }
  if (!effectiveWorkspace && !isSessionLoading && serverDown) return <ServerUnreachable />
  if (!effectiveWorkspace && !isSessionLoading) return <NoWorkspace onOpenFolder={onOpenFolder} />
  if (isDraft && workspace) {
    return (
      <NewSessionScreen
        workspace={workspace}
        workspaceName={workspaceName}
        isChat={isChatWorkspace}
        chatWorkspace={chatWorkspace}
        composer={inlineComposer}
        setup={setup}
        isMobile={isMobile}
        phone={isPhone}
        onSelectWorkspace={onSelectWorkspace}
        onOpenFolder={onOpenFolder}
      />
    )
  }
  return (
    <>
      {/* Hand-off: an inert copy of the draft screen fades out over the
          incoming chat while the composer glides to the bottom. */}
      {draftHandoff.active && workspace && (
        <NewSessionScreen
          leaving
          workspace={workspace}
          workspaceName={workspaceName}
          isChat={isChatWorkspace}
          chatWorkspace={chatWorkspace}
          composerPlaceholderHeight={draftHandoff.snapshot?.rect.height}
          isMobile={isMobile}
          phone={isPhone}
          onSelectWorkspace={onSelectWorkspace}
          onOpenFolder={onOpenFolder}
        />
      )}
      <motion.div
        // Opening a session whose workspace is still being looked up: the
        // chat on screen stays, for looking at only, until it is known.
        // A narrow window's Review panel covers it too.
        inert={isSessionLoading || transcriptCoveredByDock}
        aria-hidden={transcriptCoveredByDock || undefined}
        className="flex flex-1 flex-col min-h-0"
        initial={draftHandoff.active && !reducedMotion ? { opacity: 0, y: 8 } : false}
        animate={{ opacity: isSessionLoading ? 0.7 : 1, y: 0 }}
        transition={{ duration: DURATIONS_S.base, delay: 0.06, ease: EASINGS.out }}
      >
        <ActiveAgentView
          {...activeView}
          emptyState={
            effectiveWorkspace ? (
              <div className="flex flex-col items-center justify-center py-16">
                <WorkspaceInfoCard
                  workspace={effectiveWorkspace}
                  chatWorkspace={isChatWorkspace}
                  currentSessionId={sessionIdState}
                />
              </div>
            ) : undefined
          }
        />
      </motion.div>
    </>
  )
}
