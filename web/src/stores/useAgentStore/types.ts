import type {
  ContentBlock,
  AgentUsage,
  MessageAttachment,
  AgentCommandResponse,
  SessionSentFrom,
} from '@/api/types'
import type { PromptDraft } from './prompt-draft'
import type { QuestionItem } from '@/api/question-types'
import type { OrphanToolResult } from '@/utils/messages'
import type { QuestionCard } from './question-state'
import type { SessionRun } from './run-state'
import type { StreamLink } from './link-state'
import type { Revert } from './revert-state'
import type { QueuedMessage } from './queued-message-state'
import type { Failures } from './failure-state'
import type { SessionSettings } from './run-settings-state'
import type { StreamReplay } from './replay-state'
import type { StreamResync } from './resync-state'
import type { HistoryPaging } from './history-paging-state'
import type { HistoryLoad } from './history-load-state'

/**
 * The session states the backend sends as ``agent_status``, in the order of
 * ``appv3/crates/agent/data/session_states.json`` (held to it by
 * ``__tests__/api/session-states-contract.test.ts``).
 */
export const SESSION_STATUSES = ['idle', 'working', 'waiting_input', 'error', 'offline'] as const
export type SessionStatus = (typeof SESSION_STATUSES)[number]

/** The code of a failure a running turn caused: stopping it is the way on. */
export const AGENT_WORKING = 'agent_working'

export interface AgentError {
  title?: string
  message: string
  code?: string
  category?: 'provider' | 'network' | 'system'
  agent?: string
}

export interface PendingMessage {
  id: string
  sessionId?: string | null
  content: string
  submittedAt?: number
  /** Display metadata for files queued with this message (no blob URLs). */
  attachments?: MessageAttachment[]
  /** Original File objects, kept so cancelling restores them into the composer. */
  files?: File[]
  /** Workspace whose agent sent it (``extra.sent_from``), when not the user. */
  sentFromWorkspace?: string
  /** The sending session and its workspace path (``extra.sent_from``), so the queue can open it. */
  sentFromSession?: { sessionId: string; workspace: string }
  /** Waits for the running turn to end instead of being read before the next step (the row's ``queued_held`` kind). */
  heldUntilTurnEnd?: boolean
  /** Files @-mentioned in it (``extra.mentions``), so a called-off message comes back with them attached. */
  mentions?: string[]
}

export type CacheInvalidation =
  | { kind: 'coding_workspace'; workspace: string }
  | { kind: 'coding_workspace_paths'; workspace: string; paths: string[] }
  | { kind: 'scheduler' }
  /** The session plan may have changed (``plan`` tool, closed plan review). */
  | { kind: 'plan'; sessionId: string }
  /** The session handed work to another agent (``team`` tool): its roster, waiting list, and the session list changed. */
  | { kind: 'team'; sessionId: string }
  /**
   * A turn started or finished for ``sessionId``. Patches that row's
   * ``running`` flag in place instead of refetching the whole (infinite,
   * sequentially-refetched) session list. See ``patchSessionRunning``.
   */
  /** The row's turn flags: ``needsInput`` keeps or sets the needs-input mark
   *  a plain running patch would clear (a tool approval waiting). */
  | { kind: 'session_running'; sessionId: string; running: boolean; needsInput?: boolean }
  /** Session list membership changed outside a turn (a pin): refetch the lists. */
  | { kind: 'sessions' }
  /**
   * The open chat's turn ended (``applyRun``): read again what a turn may
   * change that no other event names, the workspace's uncommitted files and
   * the provider accounts (a turn may have failed over to another one).
   */
  | { kind: 'turn_ended'; workspace: string | null }

/** Why a question closed without an answer (wire values plus local resolution). */
export type QuestionClosedReason = 'dismissed' | 'superseded' | 'expired' | 'resolved_elsewhere'

/** How a question ended, with enough context to render it without the wire text. */
export interface ResolvedQuestion {
  questions: QuestionItem[]
  /** Index-matched selections, or ``null`` when it closed without an answer. */
  answers: string[][] | null
  /**
   * Why it closed without an answer; ``null`` when answered (or for a reason
   * this client does not know). A null answer list alone cannot tell "I
   * decided not to say" from "I typed something else instead".
   */
  reason: QuestionClosedReason | null
}

interface SetupRequiredNotice {
  agent: string
  message: string
  action: { type?: string; tab?: string }
}

export interface AgentStream {
  blocks: ContentBlock[]
  currentBlocks: ContentBlock[]
  currentText: string
  currentThinking: string
  /**
   * ``waiting_input`` mirrors the backend's ``waiting_input`` member state: the
   * agent is suspended on an ``ask_human`` call. It is *live* (the turn
   * has not ended) but not *working* (no tokens are coming), so spinners should
   * treat it as busy while progress indicators should not.
   */
  status: SessionStatus
  usage: AgentUsage
  model: string | null
  lastError: string | null
  /**
   * Reconcile bookkeeping, not revert state: ``appendLocalBlocks`` tags every
   * locally produced block (a compaction divider, an error) whether or not
   * anything is undone, and ``reconcileTurnTail`` reads it. Undo and redo only
   * clear it, since their cut makes the tags stale.
   *
   * Ids of blocks committed from the live stream that the server has not yet
   * confirmed. ``reconcileTurnTail`` drops exactly these and re-appends the
   * canonical rows from the delta, so the splice needs no index or timestamp
   * arithmetic (both of which break under ``loadOlderMessages`` prepends and
   * client/server clock skew respectively).
   */
  _unsyncedBlockIds?: string[]
  /**
   * Tool result rows waiting for their card. A history fetch cuts at
   * arbitrary rows, so a ``role='tool'`` result can arrive in a batch that
   * does not contain the assistant row carrying the matching ``tool_calls``
   * (pagination boundary, or a turn-tail delta after a mid-turn reconcile
   * already adopted the assistant row). Parked here keyed by ``toolCallId``
   * until the owning card shows up — ``loadOlderMessages`` claims them for
   * prepended pages, ``reconcileTurnTail`` for already-confirmed cards.
   */
  _orphanToolResults?: Record<string, OrphanToolResult>
}

export interface AgentStoreState {
  agentStreams: Record<string, AgentStream>
  leadName: string | null
  agentNames: string[]
  liveAgentNames: string[] | null
  sidebarOpen: boolean
  sessionId: string | null
  parentSessionId: string | null
  sessionTitle: string | null
  /** The session in another workspace whose send started this one (``lead.sent_from``). */
  sessionSentFrom: SessionSentFrom | null
  sessionModel: string | null
  sessionThinkingLevel: string | null
  /**
   * The stored credential (key or account) the session is pinned to;
   * ``null`` is Auto. Saved on the session as it is chosen; a new-session
   * draft holds it locally and sends it with the first message.
   */
  sessionCredentialId: string | null
  /**
   * Whether the model, thinking level and credential above are saved
   * (``run-settings-state.ts``). Read it with ``isSettingsConfirmed``;
   * change it only with ``applySettings``.
   */
  runSettingsState: SessionSettings
  /**
   * Whether a turn is live in this session (``run-state.ts``). Read it with
   * ``isRunLive``; change it only with ``applyRun``.
   */
  sessionRun: SessionRun
  /**
   * The question the lead is suspended on (``question-state.ts``). Read it
   * with ``openQuestion``; change it only with ``applyQuestion``.
   */
  questionCard: QuestionCard
  /**
   * Resolved questions, keyed by ``tool_call_id``.
   *
   * The persisted tool result is only rewritten server-side, so between
   * answering and the post-turn reconcile the transcript still holds the
   * "waiting for the user" placeholder — a whole turn of showing the wrong
   * thing. Keeping the resolution here lets the card render the real answer
   * immediately, from structured data rather than by re-parsing a sentence.
   */
  resolvedQuestions: Record<string, ResolvedQuestion>
  /**
   * The session's live link (``link-state.ts``). Read it with ``isLinkOpen``;
   * change it only with ``applyLink``.
   */
  streamLink: StreamLink
  /**
   * The reload-and-reattach in flight, and the question-card grace timer
   * (``resync-state.ts``). Change it only with ``applyResync``.
   */
  streamResync: StreamResync
  /**
   * What the live feed does after it attaches: the window for a replayed
   * injection and the first text chunk of each kind (``replay-state.ts``).
   * Change it only with ``applyReplay``.
   */
  streamReplay: StreamReplay
  /**
   * What went wrong, one slot per lifecycle (``failure-state.ts``). Read a
   * slot with ``failureOf``; change it only with ``applyFailure``.
   */
  failureSlots: Failures
  setupRequired: SetupRequiredNotice | null
  pendingDraft: PromptDraft | null
  _pendingMessages: PendingMessage[]
  /**
   * Queued messages with a cancel out, by id (``queued-message-state.ts``);
   * no entry means the message is just queued. Read it with ``isCancelling``;
   * change it only with ``applyQueuedMessage``.
   */
  queuedCancels: Record<string, QueuedMessage>
  _sessionGeneration: number
  /**
   * Where the next older history page starts and whether one is on its way
   * (``history-paging-state.ts``). Read it with ``hasOlderHistory``,
   * ``isLoadingOlder`` and ``canRequestOlder``; change it only with
   * ``applyHistoryPaging``.
   */
  historyPaging: HistoryPaging
  /**
   * Whether the open session's transcript is known yet (``history-load-state.ts``):
   * loading, loaded, or unavailable after its first page failed. Read it with
   * ``isHistoryLoading``, ``isHistoryKnown`` and ``historyUnavailable``;
   * change it only with ``applyHistoryLoad``.
   */
  historyLoad: HistoryLoad
  /**
   * Whether messages are undone, and whether an undo or redo is out
   * (``revert-state.ts``). Read it with ``revertBoundaryTime``,
   * ``revertKeepsFiles`` and ``isRevertBusy``; change it only with ``applyRevert``.
   */
  revertState: Revert
  /**
   * ISO ``created_at`` of the newest message the server has confirmed across the
   * lead and every member session. Cursor for ``reconcileTurnTail``; ``null``
   * means "no confirmed baseline", which forces a full reload.
   */
  _syncedThrough: string | null
  _workspace: string | null
  /**
   * The latest prompt, when the run since it is longer than the first history
   * page (the server sends ``latest_prompt``). The transcript pins it above
   * the loaded rows until the older page holding the real one lands.
   */
  pinnedPrompt: ContentBlock | null
  _resolvedSessionReadyId: string | null
  _reconnectTimer: ReturnType<typeof setTimeout> | null
  /**
   * Consecutive times this session's live feed was found silent when it
   * should have been talking (see ``resyncStream``). Reset by any frame.
   */
  _silentStreamAttempts: number
  /** A session whose feed kept going silent on the shared connection; it uses its own. */
  _directStreamSession: string | null
  cacheInvalidations: CacheInvalidation[]
}

/** Fields of a run-settings change; an absent field is left as it is. */
export interface RunSettingsPatch {
  model?: string | null
  thinkingLevel?: string | null
  credentialId?: string | null
}

/**
 * The session a Send or Stop was pressed in (``send-target.ts``). Kept through
 * every wait, so opening another session meanwhile does not redirect it.
 */
export interface SendTarget {
  /** ``null``: a new chat whose first message has not been answered. */
  sessionId: string | null
  workspace: string | null
  generation: number
  model: string | null
  thinkingLevel: string | null
}

export interface SendMessageOptions {
  workspace: string
  model?: string | null
  thinkingLevel?: string | null
  mentions?: string[]
  /**
   * "Queue until done": if the message queues, the server holds it until the
   * running turn ends and then starts a turn with it, so it outlives this client.
   */
  holdUntilTurnEnd?: boolean
  /** Where it goes; the session on screen when left out. */
  target?: SendTarget
}

interface AgentStoreActions {
  /** Resolves ``true`` when the backend accepted the message, ``false`` otherwise. */
  sendMessage: (content: string, files: File[] | undefined, options: SendMessageOptions) => Promise<boolean>
  setSessionModelSettings: (model: string | null, thinkingLevel: string | null) => void
  /**
   * Change how the next message runs: model, thinking level, account. Shows
   * at once and is saved on the session (PATCH); a refusal puts the previous
   * choice back. Resolves ``true`` once saved (or held locally on a draft).
   */
  setSessionRunSettings: (patch: RunSettingsPatch) => Promise<boolean>
  compactAgent: () => Promise<void>
  /**
   * Retry a run an error stopped: it goes on from where it stopped, on the
   * session's model as it is now. Nothing is undone and no prompt is sent.
   */
  retryRun: () => Promise<void>
  /**
   * ``restoreDraft: false`` skips putting the undone prompt back in the composer.
   * ``keepFiles`` undoes the messages only and leaves the workspace files alone.
   */
  undoAgent: (options?: { restoreDraft?: boolean; keepFiles?: boolean }) => Promise<AgentCommandResponse | undefined>
  /**
   * Undo back to just before the direct prompt ``blockId`` — later prompts
   * included — and, unless ``restoreDraft`` is false, put it in the composer.
   * Resolves to the reverted prompt, or ``null`` when nothing was reverted.
   * Redo still brings everything back. ``keepFiles`` as in ``undoAgent``.
   */
  revertToMessage: (blockId: string, options?: { restoreDraft?: boolean; keepFiles?: boolean }) => Promise<ContentBlock | null>
  redoAgent: () => Promise<AgentCommandResponse | undefined>
  redoAllAgent: () => Promise<AgentCommandResponse | undefined>
  consumePendingDraft: () => PromptDraft | null
  setPendingDraft: (draft: PromptDraft | null) => void
  /** ``keepGoal``: Stop & send, which leaves an active goal active. */
  stopAgent: (options?: { keepGoal?: boolean; target?: SendTarget }) => Promise<void>
  /**
   * Attach to the session's live feed. ``holdUntil``: the history load the
   * attach runs beside. Frames that arrive before it settles wait (no store
   * update), then apply in order on top of the committed history, and live
   * blocks it already holds are dropped.
   */
  connectStream: (options?: { holdUntil?: Promise<unknown> }) => AbortController
  /** Close the live connection: abort it and close the link. The only way a view drops it. */
  disconnect: () => void
  /**
   * Whether the attached live feed delivered a frame at or after ``since``
   * (a ``Date.now()`` time): it is proven live since then, so attaching
   * again would only replay the same turn.
   */
  streamLiveSince: (since: number) => boolean
  /**
   * Drop the leading live blocks of each stream that the committed history
   * already holds: a feed attached before the history read can replay a step
   * the read then found saved.
   */
  _alignLiveWithHistory: () => void
  /**
   * A turn just started for this session: if the live feed then stays silent
   * past ``STREAM_SILENCE_MS``, reload and reattach.
   */
  expectStreamActivity: () => void
  /**
   * The server opened question ``questionId`` here (global ``input_needed``):
   * if its card has not arrived after ``QUESTION_GRACE_MS``, reload and reattach.
   */
  expectQuestion: (questionId: string) => void
  /** Reload the session and reattach its live feed, which missed updates. */
  resyncStream: (reason: string) => Promise<void>
  /**
   * Close the question card for ``questionId``, ignoring a stale id.
   *
   * Normally driven by the ``question_answered`` / ``question_dismissed`` SSE
   * events (which every connected client receives). The component that resolved
   * it also calls this directly, so the card closes even when this client's
   * stream is mid-reconnect and would never see its own resolution.
   */
  resolveQuestion: (
    questionId: string,
    answers: string[][] | null,
    reason: QuestionClosedReason | null,
  ) => void
  /**
   * Mark the lead's turn live again after an answered ``ask_human``.
   *
   * The resume carries no new user message, so without this the UI shows a
   * finished-looking turn until the first token of the restarted run.
   */
  markTurnResuming: () => void
  /**
   * `sessionId` names the session the status is for; when omitted the
   * store's current session is used. Pass it while switching sessions: the
   * store still holds the previous session's id, and pairing that id with
   * the new workspace once started the old session in the wrong workspace.
   */
  loadAgentStatus: (workspace?: string | null, expectedGeneration?: number, sessionId?: string | null) => Promise<void>
  /**
   * `holdUntil`: install the page only after it settles (the request goes
   * out at once). A chat that just came on screen passes its first paint: a
   * page already in hand would otherwise be rendered in the frame that draws
   * the composer and hold it back. Loads that join this one wait with it.
   */
  loadSession: (sessionId: string, workspace?: string | null, options?: { holdUntil?: Promise<unknown> }) => Promise<void>
  /**
   * Cheap post-turn reconciliation: adopt canonical rows for just the tail the
   * live stream produced, instead of re-downloading the whole visible page.
   * Falls back to ``loadSession`` whenever a delta cannot be applied safely.
   */
  reconcileTurnTail: (sessionId: string, workspace?: string | null) => Promise<void>
  /**
   * After an attach to a running turn: reload history when the server saved
   * rows (a finished step, a steer) the client shows nowhere. The attach
   * replays only the step in progress, so such rows fell into the gap
   * between the history read and the attach.
   */
  fillAttachGap: (sessionId: string) => Promise<void>
  /**
   * Foreground resume of a running turn: fetch only the rows saved since the
   * last sync and finish the shown tool cards they complete. ``'attach'``:
   * reattaching the stream is enough; ``'reload'``: take the full page (the
   * turn ended, a step or message was never shown, or no delta applies);
   * ``'stale'``: the user left the session meanwhile.
   */
  catchUpLiveTurn: (sessionId: string, workspace: string | null) => Promise<'attach' | 'reload' | 'stale'>
  beginResolvedSession: (sessionId: string | null, options: { workspace: string; model?: string | null; thinkingLevel?: string | null; credentialId?: string | null; skipInitialRestore?: boolean }) => void
  /** ``beforeLand`` runs right before the page's rows go in (not when the request fails or the session moved on). */
  loadOlderMessages: (beforeLand?: () => void) => Promise<void>
  /**
   * Load older pages until one holds a prompt the user wrote (at most
   * ``maxPages``), prepending them in a single update. Resolves whether a
   * prompt arrived.
   */
  loadOlderUntilPrompt: (maxPages?: number) => Promise<boolean>
  /** Load the open session's first page again after it failed. */
  retryHistory: () => Promise<void>
  toggleSidebar: () => void
  dismissSetupRequired: () => void
  isEmptyIdleSession: () => boolean
  consumeResolvedSessionReady: (sessionId: string, workspace?: string | null) => boolean
  /** Reset local chat state. Retained for stale async-generation guards in tests. */
  newSession: () => void
  /** Cancel a queued message: ``sent`` when the agent read it first. */
  removePendingMessage: (id: string) => Promise<'cancelled' | 'sent' | 'failed'>
  _handleSSEEvent: (type: string, data: unknown) => void
  _drainCacheInvalidations: () => CacheInvalidation[]
  _abortController: AbortController | null
  _reconnectTimer: ReturnType<typeof setTimeout> | null
}

export type AgentStore = AgentStoreState & AgentStoreActions

/** The store's immer setter and getter, as the slices and SSE handlers receive them. */
export type StoreSet = (fn: (draft: AgentStore) => void) => void
export type StoreGet = () => AgentStore
