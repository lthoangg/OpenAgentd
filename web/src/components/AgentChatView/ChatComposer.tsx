/**
 * The chat's composer as this view wires it: where a submit goes (a side
 * question, a built-in slash command, or a message after user commands
 * expand), Stop, prompt recall, the mode toggle and its placeholder, redo,
 * the run deck and context meter under the box, what sits pinned above it
 * (who drives the session, side questions), and what takes its place (the
 * run's question, plan or stopping error).
 */
import { useCallback, useEffect, type RefObject } from 'react'
import type { AgentCapabilities, ContentBlock } from '@/api/types'
import { useAgentStore } from '@/stores/useAgentStore'
import { steeringReplacesQuestion } from '@/stores/useAgentStore/question-state'
import { stopPhase } from '@/stores/useAgentStore/run-state'
import type { AgentStoreState } from '@/stores/useAgentStore/types'
import { useBtwStore } from '@/stores/useBtwStore'
import { useToastStore } from '@/stores/useToastStore'
import { useTranscriptFollowStore } from '@/stores/useTranscriptFollowStore'
import { BtwPanel } from '../BtwPanel'
import { Composer, type ComposerProps } from '../composer/Composer'
import { ContextMeter } from '../composer/ContextMeter'
import { PlusMenu, type ComposerActions } from '../composer/PlusMenu'
import { PhoneStatusLine, RunBar } from '../composer/RunBar'
import { RunChip } from '../composer/RunChip'
import type { RunSettings } from '../composer/useRunSettings'
import type { InputComposerHandle } from '../InputComposer'
import { useSteerConfirm } from '../InputComposer/steer-confirm'
import { useExpiredAnswerToComposer } from '../AskUser/unsent-answer'
import { useComposerNeed } from '../composer/useComposerNeed'
import { ComposerNeedSlot, useNeedReply } from './ComposerNeedSlot'
import { PlanWaitingStrip } from '../PlanReview/PlanWaitingStrip'
import { HandledByStrip } from './HandledByStrip'
import { useIsMobile } from '@/hooks/use-mobile'
import { draftComposerKey } from '@/lib/new-session'
import { deliverFromComposer, pushStoppedToast, stopTurn, useRestoreHeld } from './heldMessages'
import { modelNeedsSetup } from './useLeadModel'
import type { ModelReadiness } from '@/lib/model-readiness'
import { btwSubmit, newestUserBlockId, parseBuiltInSlashCommand } from './helpers'
import type { DraftHandoff } from './useDraftHandoff'

const EMPTY_BLOCKS: ContentBlock[] = []

/** A submit on its way to the chat, held while the steer question is open. */
interface DeliveredMessage {
  workspace: string
  content: string
  files?: File[]
  mentions?: string[]
  delivery?: Parameters<ComposerProps['onSubmit']>[3]
}

interface ChatComposerProps {
  composerRef: RefObject<InputComposerHandle | null>
  placement: 'inline' | 'docked'
  draftHandoff: DraftHandoff
  workspace: string | null
  sessionId: AgentStoreState['sessionId']
  isDraft: boolean
  isSessionLoading: boolean
  isAgentWorking: boolean
  isPhone: boolean
  serverDown: boolean
  /** The model's readiness: what blocks Send on a draft, and why. */
  modelReady: ModelReadiness
  capabilities: AgentCapabilities | undefined
  slashCommands: NonNullable<ComposerProps['slashCommands']>
  snippetCommands: NonNullable<ComposerProps['snippetCommands']>
  onSlashCommand: (id: string) => unknown
  onSnippetCommand: ComposerProps['onSnippetCommand']
  /** A user command's text expanded, else the text as it is. */
  expandUserCommand: (content: string) => Promise<string>
  /** Opens the form a bare ``/name`` asks for instead of sending; true when it did. */
  openFormFor: (content: string) => boolean
  historyPrompts: string[]
  onDesignFeedbackRemoved: ComposerProps['onDesignFeedbackRemoved']
  onPlanCommentsRemoved: ComposerProps['onPlanCommentsRemoved']
  onPlanCommentsChange: ComposerProps['onPlanCommentsChange']
  onValueChange: ComposerProps['onValueChange']
  fileRefs: ComposerProps['fileRefs']
  onFileRefsNeeded: () => void
  revertedCount: number
  revertedMessages: NonNullable<ComposerProps['revertedMessages']>
  revertKeptFiles: boolean
  runSettings: RunSettings
  tokens: { input: number; output: number; cachedPercent?: number; trigger?: number }
  sessionCostUsd: number
  hasVisibleBlocks: boolean
  hasLiveBlocks: boolean
  sentFrom: AgentStoreState['sessionSentFrom']
  /** The session that handed this one its work, when it is a delegated session. */
  parentSessionId?: string | null
  /** Opens ``parentSessionId`` (in whatever workspace it runs). */
  onOpenLead?: () => void
  onOpenSession: (sessionId: string, workspace: string) => void
  onOpenSideQuestions: (sessionId: string) => void
  /** Desktop with a workspace: side questions live in the dock's BTW tab. */
  sideQuestionsInDock: boolean
  /** That tab is on screen. */
  sideQuestionsTabShown: boolean
  /** Called once the composer is mounted and ``composerRef`` is set. */
  onMount?: () => void
  /** A stopped run's Retry and Switch model, in the composer's place. */
  onRetry?: () => void
  onSwitchModel?: () => void
}

export function ChatComposer({
  composerRef,
  placement,
  draftHandoff,
  workspace,
  sessionId,
  isDraft,
  isSessionLoading,
  isAgentWorking,
  isPhone,
  serverDown,
  modelReady,
  capabilities,
  slashCommands,
  snippetCommands,
  onSlashCommand,
  onSnippetCommand,
  expandUserCommand,
  openFormFor,
  historyPrompts,
  onDesignFeedbackRemoved,
  onPlanCommentsRemoved,
  onPlanCommentsChange,
  onValueChange,
  fileRefs,
  onFileRefsNeeded,
  revertedCount,
  revertedMessages,
  revertKeptFiles,
  runSettings,
  tokens,
  sessionCostUsd,
  hasVisibleBlocks,
  hasLiveBlocks,
  sentFrom,
  parentSessionId,
  onOpenLead,
  onOpenSession,
  onOpenSideQuestions,
  sideQuestionsInDock,
  sideQuestionsTabShown,
  onMount,
  onRetry,
  onSwitchModel,
}: ChatComposerProps) {
  const isMobile = useIsMobile()
  const pushToast = useToastStore((s) => s.push)
  const stopKind = useAgentStore((s) => stopPhase(s.sessionRun))

  // The child composer's ref is set before this runs.
  useEffect(() => { onMount?.() }, [onMount])
  const needsModelSetup = modelNeedsSetup(modelReady)

  // A failed send from a new-session draft: the send remounted this
  // composer, so the message waits in heldMessages and comes back here.
  useRestoreHeld({ composerKey: sessionId || (isDraft && workspace ? draftComposerKey(workspace) : null), composerRef })

  // A question or a stopped run takes the box's place; Reply in chat gives
  // it back (ComposerNeedSlot). A plan to approve leaves the box alone and
  // shows a strip above it (PlanWaitingStrip).
  const { shown: need, reply, showAgain } = useNeedReply(useComposerNeed())
  const replyInChat = useCallback(() => {
    reply()
    setTimeout(() => composerRef.current?.focus(), 0)
  }, [reply, composerRef])
  useExpiredAnswerToComposer(composerRef)

  // A message sent while the agent's question waits replaces the question,
  // so it asks once first; Cancel puts the draft back and the question in
  // the composer's place again.
  const steer = useSteerConfirm<DeliveredMessage>({
    waits: () => steeringReplacesQuestion(useAgentStore.getState()),
    deliver: async ({ workspace: ws, content, files, mentions, delivery }) => {
      const expanded = await expandUserCommand(content)
      await deliverFromComposer(ws, composerRef.current, { content: expanded, files, mentions }, delivery)
    },
    giveBack: ({ content, files, mentions }) => {
      composerRef.current?.setValue(content, { mentions })
      if (files?.length) composerRef.current?.setFiles(files)
      showAgain()
    },
  })

  // ↑/↓ recall in the composer shows the recalled prompt in the transcript;
  // walking back out to an empty draft returns to the live end, as ⌥⌘↓ past
  // the newest prompt does. Reads blocks at call time to stay stable.
  const handleHistoryRecall = useCallback((prompt: string | null) => {
    const transcript = useTranscriptFollowStore.getState()
    if (prompt === null) {
      transcript.jumpToLatest?.()
      return
    }
    const { leadName, agentStreams } = useAgentStore.getState()
    const id = newestUserBlockId((leadName ? agentStreams[leadName]?.blocks : undefined) ?? EMPTY_BLOCKS, prompt)
    if (id) transcript.showPrompt?.(id)
  }, [])

  // ``/btw <question>``: a side question, never sent to the chat; a bare
  // ``/btw`` shows them again. Either shows the dock's BTW tab on desktop
  // with a workspace, else the panel above the composer. Returns false when
  // ``content`` is not one.
  // The composer clears itself right after submit, so a refused draft is
  // put back on the next task.
  const handleBtwSubmit = useCallback((content: string, files?: File[]): boolean => {
    const action = btwSubmit(content, files, sessionId)
    const giveBack = () => setTimeout(() => {
      composerRef.current?.setValue(content)
      if (files?.length) composerRef.current?.setFiles(files)
    }, 0)
    switch (action.kind) {
      case 'not-btw':
        return false
      case 'no-session':
        pushToast({ tone: 'info', title: 'Start a conversation first', description: 'Side questions answer from what the session already holds.' })
        giveBack()
        break
      case 'attachments':
        pushToast({ tone: 'error', title: "Side questions can't include attachments", description: 'Remove the files, or send them as a normal message.' })
        giveBack()
        break
      case 'reopen':
        if (sessionId) onOpenSideQuestions(sessionId)
        break
      case 'ask':
        if (!sessionId) break
        void useBtwStore.getState().ask(sessionId, action.question)
        onOpenSideQuestions(sessionId)
        break
    }
    return true
  }, [composerRef, sessionId, pushToast, onOpenSideQuestions])

  const canAskSideQuestion = Boolean(sessionId) && (hasVisibleBlocks || hasLiveBlocks)
  const renderPlus = useCallback((actions: ComposerActions) => (
    <PlusMenu
      actions={actions}
      workspace={workspace}
      disabled={isSessionLoading}
      canAskSideQuestion={canAskSideQuestion}
      hasSnippets={snippetCommands.length > 0}
    />
  ), [workspace, isSessionLoading, canAskSideQuestion, snippetCommands.length])

  // Desktop: Send says the server is gone instead of looking ready; the
  // draft stays (desktop mockup 12.1). A phone keeps its send-and-restore.
  // A new-session draft with no model connected is blocked on every width:
  // sending would create a session that fails with agent_not_configured and
  // a Retry that cannot work. The server's message wins when both apply.
  // With a model chosen but its provider disconnected, the reason names the
  // provider as the setup card above does.
  const disconnectedProvider = modelReady.status === 'needs-provider' ? modelReady.provider.label : null
  const sendBlockedReason = serverDown && !isPhone
    ? "Can't reach the server. Your message stays here until it is back."
    : isDraft && disconnectedProvider
      ? `Connect ${disconnectedProvider} above to send this.`
      : isDraft && needsModelSetup
        ? 'Connect a model above to send this.'
        : null

  // Desktop with a workspace: the dock's BTW tab shows side questions, and
  // here only the chip reopens it while that tab is not on screen. A phone
  // shows it as the "btw" pill in the status line above the composer.
  const btwPanel = sideQuestionsTabShown ? null : (
    <BtwPanel
      sessionId={sessionId || null}
      workspace={workspace}
      countEnabled={hasVisibleBlocks}
      chipOnly={sideQuestionsInDock}
      onReopen={sideQuestionsInDock && sessionId ? () => onOpenSideQuestions(sessionId) : undefined}
    />
  )
  return (
    <>
    {steer.dialog}
    <Composer
      ref={composerRef}
      placement={placement}
      fresh={isDraft}
      need={need ? <ComposerNeedSlot key={need.id} need={need} onReply={replyInChat} onRetry={onRetry} onSwitchModel={onSwitchModel} /> : null}
      onHandoffCapture={draftHandoff.capture}
      enterFrom={draftHandoff.active ? draftHandoff.snapshot : null}
      onSubmit={async (content, files, mentions, delivery) => {
        if (!workspace) return
        // True when the text was a command or form the parent handled: a
        // blocked send clears its box for those, as a send that goes out does.
        if (handleBtwSubmit(content, files)) return true
        if (!files || files.length === 0) {
          const builtInCmd = parseBuiltInSlashCommand(content)
          if (builtInCmd) {
            onSlashCommand(builtInCmd)
            return true
          }
          if (openFormFor(content)) return true
        }
        // A blocked send never goes out. A "/"-led draft reaches here only
        // so a command in it can run above; a plain message stays in the box.
        if (sendBlockedReason) return
        await steer.submit({ workspace, content, files, mentions, delivery })
      }}
      onStop={() => {
        void stopTurn(composerRef.current)
        if (isPhone && workspace) pushStoppedToast(workspace, () => composerRef.current)
      }}
      onSlashCommand={onSlashCommand}
      onSnippetCommand={onSnippetCommand}
      slashCommands={slashCommands}
      snippetCommands={snippetCommands}
      historyPrompts={historyPrompts}
      onHistoryRecall={handleHistoryRecall}
      onDesignFeedbackRemoved={onDesignFeedbackRemoved}
      onPlanCommentsRemoved={onPlanCommentsRemoved}
      onPlanCommentsChange={onPlanCommentsChange}
      onValueChange={onValueChange}
      fileRefs={fileRefs}
      onFileRefsNeeded={onFileRefsNeeded}
      isStreaming={isAgentWorking}
      stopPhase={stopKind}
      disabled={isSessionLoading}
      sendBlockedReason={sendBlockedReason}
      placeholder={
        // While a turn runs the composer shows its own queue/stop hint.
        isDraft && needsModelSetup
          ? 'Connect a model to start'
          : isDraft ? 'What should we work on?' : 'Ask anything…'
      }
      capabilities={capabilities}
      revertedCount={revertedCount}
      revertedMessages={revertedMessages}
      revertKeptFiles={revertKeptFiles}
      onRedo={() => { void onSlashCommand('redo') }}
      onRedoAll={() => { void onSlashCommand('redo-all') }}
      renderPlus={renderPlus}
      deck={(
        <RunChip settings={runSettings} disabled={isSessionLoading} />
      )}
      deckEnd={sessionId ? (
        <ContextMeter
          input={tokens.input}
          output={tokens.output}
          cachedPercent={tokens.cachedPercent}
          trigger={tokens.trigger}
          sessionCostUsd={sessionCostUsd}
          canSummarize={hasVisibleBlocks && !isAgentWorking}
        />
      ) : null}
      aboveComposer={(
        <>
          <PlanWaitingStrip />
          {/* Another session handed this one its work and is waiting on it.
              The desktop header names it (HeaderCrumb); narrow windows and
              phones keep the strip. */}
          {isMobile && <HandledByStrip sentFrom={sentFrom} parentSessionId={parentSessionId ?? null} onOpenSession={onOpenSession} onOpenParent={onOpenLead} />}
          {isPhone ? (
            // One status line: the run on the left, the "btw" pill on the right.
            <PhoneStatusLine>
              <RunBar />
              {btwPanel}
            </PhoneStatusLine>
          ) : null}
          {!isPhone && btwPanel}
        </>
      )}
    />
    </>
  )
}
