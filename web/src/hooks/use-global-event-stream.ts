import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { InfiniteData, QueryClient } from '@tanstack/react-query'
import { sharedGlobalEventStream } from '@/api/stream-hub'
import { onApiBaseUrlChange } from '@/api/base-url'
import { pageHasAttention, reportSessionSeen } from '@/api/client/session-seen'
import { backgroundSuspendsSockets } from '@/hooks/use-platform'
import { sendDesktopNotification, type DesktopNotificationPayload } from '@/lib/desktop-notifications'
import { haptic } from '@/lib/haptics'
import { queryKeys } from '@/queries'
import { probeHealth } from '@/queries/useHealthQuery'
import { cachedRunOf, holdsRunOf, type CachedRunPages } from '@/queries/automation-run-cache'
import { bumpSessionActivity, patchSessionActivity, patchSessionGoalStatus, patchSessionRunning, patchSessionTitle } from '@/stores/cache-invalidation-bridge'
import { SESSION_ACTIVITIES } from '@/api/types'
import type { SessionActivity, SessionGoalResponse, SessionNow, SessionPageResponse } from '@/api/types'
import { isSessionGoal } from '@/lib/goal'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { isLinkOpen } from '@/stores/useAgentStore/link-state'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { useLspInstallStore } from '@/stores/useLspInstallStore'
import { usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'
import { pushPluginUiEvent } from '@/stores/usePluginPanelStore'
import { useUnreadStore } from '@/stores/useUnreadStore'
import { markAutoTitle } from '@/lib/auto-title'
import { forgetPrefetchedHistory } from '@/lib/session-prefetch'
import { applyConfigChanged } from './global-config-changed'
import { FEED_CONNECTING, globalFeedMachine, reconnectDelay, resumeReconnects, type GlobalFeedEvent } from './global-feed-state'

const notifiedIds = new Set<string>()
const MAX_NOTIFIED_IDS = 200
/**
 * Notifications this device has already seen (live or replayed, in any
 * window or an earlier run): a replay never shows one again. Live events
 * keep the per-window set above, so another window can still show one.
 */
const SEEN_STORAGE_KEY = 'oa-notifications-seen'

/** Replayed events left in the last `stream_resume`'s replay: what was
 * published while the app was away (phone backgrounded, laptop asleep, link dropped). */
let replayLeft = 0
/** Questions and reviews raised during replay; shown once it ends if still waiting. */
let replayQuestions: DesktopNotificationPayload[] = []
/**
 * How long a reconnected global stream must stay up before it resyncs, so a
 * proxy that accepts the stream and drops it at once cannot refetch every
 * loaded page on every attempt.
 */
export const GLOBAL_RECONNECT_SETTLE_MS = 1_000

export function resetGlobalNotificationDedupe(): void {
  notifiedIds.clear()
  resetGlobalReplay()
}

/** A new connection: whatever the old one was replaying is over. */
function resetGlobalReplay(): void {
  replayLeft = 0
  replayQuestions = []
}

function rememberNotification(id: string): boolean {
  if (notifiedIds.has(id)) return false
  notifiedIds.add(id)
  if (notifiedIds.size > MAX_NOTIFIED_IDS) notifiedIds.delete(notifiedIds.values().next().value!)
  return true
}

function seenOnDevice(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(SEEN_STORAGE_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

/** Remembers `id` as seen on this device; false when it already was. */
function markSeenOnDevice(id: string): boolean {
  const seen = seenOnDevice()
  if (seen.includes(id)) return false
  seen.push(id)
  try {
    window.localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(seen.slice(-MAX_NOTIFIED_IDS)))
  } catch {
    // Storage full or blocked: a replay may show it again.
  }
  return true
}

/**
 * Only an outstanding question or review warrants a banner after replay.
 * Done and Failed only mark the session
 * unread; on an iPhone with the account's push, the push already showed it.
 */
async function flushReplayQuestions(): Promise<void> {
  const questions = replayQuestions
  replayQuestions = []
  for (const q of questions) {
    if (useAgentStore.getState().sessionId === q.sessionId && document.visibilityState === 'visible') continue
    await sendDesktopNotification(
      q,
      { force: true, replayed: true },
    )
  }
}

/**
 * Full resync after a (re)connect, where arbitrary events may have been missed.
 * Turn events must NOT use this — see ``markSessionRunning``.
 */
export function invalidateGlobalEventQueries(queryClient: QueryClient): void {
  queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
  queryClient.invalidateQueries({ queryKey: queryKeys.scheduler.list() })
  // MCP status is pushed instead of polled; resync what a gap missed.
  queryClient.invalidateQueries({ queryKey: queryKeys.mcp.all() })
  // Goal progress arrives as ``session_goal`` events only.
  queryClient.invalidateQueries({ queryKey: queryKeys.goals() })
}

/**
 * Whether the chat the store holds is on screen. The address names what is:
 * the Dashboard and a phone's lists cover the chat, which stays mounted under
 * them, and while another chat opens the store still holds the one just left.
 * A new chat has no name in the address yet.
 */
function chatOnScreen(sessionId: string): boolean {
  const routed = window.location.pathname.slice(1)
  return useAgentStore.getState().sessionId === sessionId && (routed === '' || routed === sessionId)
}

type CachedPages = { pages?: { data: { id: string }[] }[] } | undefined

/** Sets ``now`` on ``sessionId``'s row of the active list, in place (no refetch). */
function patchActiveNow(queryClient: QueryClient, sessionId: string, now: SessionNow): void {
  queryClient.setQueryData<InfiniteData<SessionPageResponse>>(queryKeys.session.sessions.active(), (data) => {
    if (!data?.pages.some((page) => page.data.some((row) => row.id === sessionId))) return data
    return { ...data, pages: data.pages.map((page) => ({ ...page, data: page.data.map((row) => (row.id === sessionId ? { ...row, now } : row)) })) }
  })
}

/** Whether a cached session list holds the row ``sessionId``. */
function holdsRow(data: CachedPages, sessionId: string): boolean {
  return data?.pages?.some((page) => page.data.some((row) => row.id === sessionId)) === true
}

/** The lead whose cached fold (``parent=`` list) holds agent ``sessionId``, if one does. */
function cachedLeadOf(queryClient: QueryClient, sessionId: string): string | null {
  for (const [key, data] of queryClient.getQueriesData<CachedPages>({ queryKey: ['session', 'sessions', 'agents'] })) {
    if (holdsRow(data, sessionId)) return String(key[3])
  }
  return null
}

/**
 * A turn started/finished/suspended somewhere — possibly in another window or a
 * scheduled task. ``running`` and ``needs_input`` are the only turn-dependent
 * fields on a session row, so patch them in place; only fall back to a list
 * refetch when the session is not in any cached page yet (a scheduled task may
 * have just created it). The active list is the exception: a session joining
 * or leaving it cannot be patched in, and it is a single small page.
 * A turn event is also activity: the row's ``updated_at`` and its place in
 * activity-sorted lists follow it (``bumpSessionActivity``).
 */
function markSessionRunning(
  queryClient: QueryClient,
  sessionId: string,
  running: boolean,
  needsInput: boolean = false,
  activity?: SessionActivity,
  leadId?: string | null,
): void {
  // Whatever waits for this session (its lead, or a session in another
  // workspace that asked it for a reply) reads its list again. Only a
  // "Waiting for" line on screen holds such a query, so this is one small
  // request at most.
  queryClient.invalidateQueries({ queryKey: queryKeys.session.waitingAll() })
  const patched = patchSessionRunning(queryClient, sessionId, running, needsInput, activity)
  // Bump even when no list holds the row: it may be cached only as the open
  // chat's detail, which bumping reads to lift the row into the lists.
  const bumped = bumpSessionActivity(queryClient, sessionId)
  // An agent's row lives only in its lead's fold, patched above. The lead's
  // row carries the agents' summary (its chip), which the server computes:
  // read again only the lists that hold the lead, not every list.
  if (leadId) {
    queryClient.invalidateQueries({
      queryKey: queryKeys.session.sessions.all(),
      predicate: (query) => holdsRow(query.state.data as CachedPages, leadId),
    })
    queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.active() })
    // A new agent is in no fold yet and cannot be patched in: its lead's
    // fold reads its agents again.
    const fold = queryKeys.session.sessions.agents(leadId)
    if (!holdsRow(queryClient.getQueryData<CachedPages>(fold), sessionId)) queryClient.invalidateQueries({ queryKey: fold })
    return
  }
  if (!patched && !bumped) {
    queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
    return
  }
  // An automation's runs fold under one row, whose summary (count, running,
  // waiting) the server computes: read again the lists that hold a run of it,
  // and the Automations list, whose rows say a run works or waits.
  const run = cachedRunOf(queryClient, sessionId)
  if (run) {
    queryClient.invalidateQueries({
      queryKey: queryKeys.session.sessions.all(),
      predicate: (query) => holdsRunOf(query.state.data as CachedRunPages, run.workspace, run.name),
    })
    queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.active() })
    queryClient.invalidateQueries({ queryKey: queryKeys.scheduler.list() })
    return
  }
  queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.active() })
}

/** The server's ``activity`` on an event; ``undefined`` from an older server. */
function activityOf(event: Record<string, unknown>): SessionActivity | undefined {
  const sent = event.activity
  return typeof sent === 'string' && (SESSION_ACTIVITIES as readonly string[]).includes(sent) ? (sent as SessionActivity) : undefined
}

export async function handleGlobalEvent(
  queryClient: QueryClient,
  type: string,
  data: unknown,
  connectionGeneration: number,
  currentConnectionGeneration: () => number,
): Promise<boolean> {
  if (connectionGeneration !== currentConnectionGeneration() || !data || typeof data !== 'object') return false
  if (isSessionStreamFrame(type)) return false
  const event = data as Record<string, unknown>
  if (type === 'stream_resume') {
    // Missed events follow it; live events after them.
    replayLeft = typeof event.replay === 'number' && event.replay > 0 ? event.replay : 0
    replayQuestions = []
    return true
  }
  const replayed = replayLeft > 0
  if (replayed) {
    replayLeft -= 1
    // A turn resolves a question, not a plan. Only a plan update can
    // supersede a review notice (a new submission sends its own notice).
    if (type === 'session_turn_started' || type === 'session_turn_completed') {
      replayQuestions = replayQuestions.filter((q) => q.sessionId !== event.session_id || q.planReview)
    } else if (type === 'session_plan' && (event.review as { state?: unknown } | undefined)?.state !== 'in_review') {
      replayQuestions = replayQuestions.filter((q) => q.sessionId !== event.session_id || !q.planReview)
    }
  }
  const lastReplayed = replayed && replayLeft === 0
  try {
    return await handleEvent(queryClient, type, event, connectionGeneration, currentConnectionGeneration, replayed)
  } finally {
    if (lastReplayed && connectionGeneration === currentConnectionGeneration()) void flushReplayQuestions()
  }
}

async function handleEvent(
  queryClient: QueryClient,
  type: string,
  event: Record<string, unknown>,
  connectionGeneration: number,
  currentConnectionGeneration: () => number,
  replayed: boolean,
): Promise<boolean> {
  if (type === 'session_turn_started') {
    const sessionId = typeof event.session_id === 'string' ? event.session_id : null
    // A page prefetched before this turn no longer matches the server.
    if (sessionId) forgetPrefetchedHistory(sessionId)
    if (event.source === 'scheduled_task' || event.task_slug) {
      queryClient.invalidateQueries({ queryKey: queryKeys.scheduler.list() })
    }
    if (!sessionId) {
      queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
      return false
    }
    // An idle compaction says the session keeps its activity (`idle` or `waiting`).
    const parentSessionId = typeof event.parent_session_id === 'string' ? event.parent_session_id : null
    markSessionRunning(queryClient, sessionId, true, false, activityOf(event), parentSessionId)
    // A delegated session's turn starting (a follow-up from its sender, or
    // the user chatting in it) changes what the sender's team roster
    // reports; the row reads it from there while that sender is open.
    if (parentSessionId) {
      queryClient.invalidateQueries({ queryKey: queryKeys.session.team(parentSessionId) })
    }

    const before = useAgentStore.getState()
    if (before.sessionId !== sessionId) return true
    if (isLinkOpen(before.streamLink) && isRunLive(before.sessionRun)) {
      // Connected is what the store believes, not proof: a feed can go quiet
      // with no error. Expect updates now, and recover if none arrive.
      before.expectStreamActivity()
      return true
    }
    const sessionGeneration = before._sessionGeneration
    const targetWorkspace = (typeof event.workspace === 'string' && event.workspace)
      ? event.workspace
      : before._workspace
    await before.loadSession(sessionId, targetWorkspace)
    const after = useAgentStore.getState()
    if (connectionGeneration !== currentConnectionGeneration()) return false
    if (after.sessionId !== sessionId || after._sessionGeneration !== sessionGeneration) return false
    after.connectStream()
    return true
  }

  if (type === 'session_turn_completed') {
    const sessionId = typeof event.session_id === 'string' ? event.session_id : null
    if (sessionId) forgetPrefetchedHistory(sessionId)
    if (!sessionId) {
      queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
      return false
    }
    // No scheduler invalidation here: this fires on *every* interactive turn,
    // and a turn that actually touched the scheduler already enqueues a
    // `scheduler` invalidation from the tool_end reducer.
    // `waiting`: the answer is in, but work the session started (a command
    // it waits for, a delegate) will run it again. It stays running.
    const activity = activityOf(event)
    const parentSessionId = typeof event.parent_session_id === 'string' ? event.parent_session_id : null
    markSessionRunning(queryClient, sessionId, false, false, activity, parentSessionId)
    if (parentSessionId) {
      queryClient.invalidateQueries({ queryKey: queryKeys.session.team(parentSessionId) })
    }
    queryClient.invalidateQueries({ queryKey: queryKeys.session.team(sessionId) })

    const before = useAgentStore.getState()
    // A delegated session's output surfaces through its sender, a stopped turn is the
    // user's own doing, an idle compaction only summarises what was
    // already read, and a quiet turn only agents worked in (another
    // workspace's request) is theirs to read; none has anything new for the user.
    const shown = chatOnScreen(sessionId) && document.visibilityState === 'visible'
    // Done comes with the turn that ends the work, not one that leaves it waiting.
    if (!parentSessionId && event.status !== 'stopped' && event.idle_compaction !== true && event.quiet !== true && activity !== 'waiting' && !shown) {
      useUnreadStore.getState().markUnread(sessionId, { failed: event.status === 'error' })
    }
    if (before.sessionId !== sessionId) return true
    // This notification travels over a *separate* global SSE connection from
    // the session's own agent stream, so it carries no ordering guarantee
    // against that stream's trailing `done` event — it can arrive first. That
    // is safe: while the turn still looks live locally, reconcileTurnTail
    // delegates to loadSession, which now takes the server's run state over the
    // stale client flag and adopts the finished turn without duplicating it.
    //
    // The live stream already delivered this turn; reconcile only the tail it
    // produced rather than re-downloading the whole page (over a megabyte on an
    // active session). Falls back to a full load when a delta cannot be applied.
    await before.reconcileTurnTail(sessionId, before._workspace)
    return true
  }

  if (type === 'session_activity') {
    // A message was queued on a session (busy, or waiting on its user): no
    // turn starts, but the server now sorts it first. Or (with ``activity``)
    // a tool call's approval card opened or closed.
    const sessionId = typeof event.session_id === 'string' ? event.session_id : null
    if (!sessionId) return false
    // A tool call started or ended (``now`` alone): what the session does
    // now changes on the Dashboard, and nothing else does.
    if (event.now && typeof event.now === 'object' && !activityOf(event) && typeof event.last_message_at !== 'string') {
      patchActiveNow(queryClient, sessionId, event.now as SessionNow)
      return true
    }
    // A tool call's approval card opened (``needs_input``) or closed
    // (``working``) while the turn runs: the row's state changes, nothing else.
    const activity = activityOf(event)
    if (activity) {
      const leadId = typeof event.parent_session_id === 'string' ? event.parent_session_id : cachedLeadOf(queryClient, sessionId)
      markSessionRunning(queryClient, sessionId, true, activity === 'needs_input', activity, leadId)
      return true
    }
    const at = typeof event.last_message_at === 'string' ? event.last_message_at : undefined
    // A message of yours a running turn just read moves the Dashboard's clock.
    queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.active() })
    if (!bumpSessionActivity(queryClient, sessionId, at)) {
      queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.all() })
    }
    return true
  }

  if (type === 'session_seen') {
    // Someone looked at the session on a client of this server (a phone,
    // another computer, a browser, the desktop notch): its Done or Failed
    // mark goes here too. Stream order keeps a later turn's mark.
    const sessionId = typeof event.session_id === 'string' ? event.session_id : null
    if (!sessionId) return false
    useUnreadStore.getState().applyRemoteRead(sessionId)
    return true
  }

  if (type === 'title_update') {
    const sessionId = typeof event.session_id === 'string' ? event.session_id : null
    const title = typeof event.title === 'string' ? event.title : null
    if (!sessionId || title === null) return false
    // Before the title reaches any view, so the header and sidebar row can
    // tell it landed from the server and animate it in.
    markAutoTitle(sessionId, title)
    if (useAgentStore.getState().sessionId === sessionId) useAgentStore.setState({ sessionTitle: title })
    patchSessionTitle(queryClient, sessionId, title)
    return true
  }

  if (type === 'command_status') {
    // A background shell command started or ended. No turn starts or ends
    // with it, so this is what moves the line under the transcript and the
    // row's "working" state (a session waits for some commands).
    const sessionId = typeof event.session_id === 'string' ? event.session_id : null
    if (!sessionId) return false
    const activity = activityOf(event)
    queryClient.invalidateQueries({ queryKey: queryKeys.session.waiting(sessionId) })
    // Refetch every list only when no cached row took the patch (an older
    // server sends no activity); otherwise only the active list, whose
    // membership waiting on a command can change.
    const patched = activity !== undefined && patchSessionActivity(queryClient, sessionId, activity)
    queryClient.invalidateQueries({ queryKey: patched ? queryKeys.session.sessions.active() : queryKeys.session.sessions.all() })
    // An idle session keeps the report of a command it did not wait for as
    // a row no turn announces; a running turn streams it.
    const store = useAgentStore.getState()
    if (event.ended === true && store.sessionId === sessionId && !isRunLive(store.sessionRun)) {
      void store.reconcileTurnTail(sessionId, store._workspace)
    }
    return true
  }

  if (type === 'workspace_files_changed') {
    // Something outside the agent (editor, terminal, git) changed a watched
    // workspace. The server reports the resolved path plus every spelling the
    // UI used to ask for it, since those are the query keys.
    const names = [event.workspace, ...(Array.isArray(event.aliases) ? event.aliases : [])]
    const workspaces = new Set(names.filter((w): w is string => typeof w === 'string' && w.length > 0))
    for (const workspace of workspaces) {
      queryClient.invalidateQueries({ queryKey: queryKeys.coding.files(workspace) })
      queryClient.invalidateQueries({ queryKey: queryKeys.coding.changes(workspace) })
      queryClient.invalidateQueries({ queryKey: queryKeys.coding.diff(workspace) })
      queryClient.invalidateQueries({ queryKey: queryKeys.coding.status(workspace) })
      if (event.git === true) {
        queryClient.invalidateQueries({ queryKey: ['coding-workspace-history', workspace] })
      }
    }
    return workspaces.size > 0
  }

  if (type === 'config_changed') return applyConfigChanged(queryClient, event.resources)

  if (type === 'mcp_status_changed') {
    // A server settled (ready / error / stopped); replaces polling while it starts.
    if (typeof event.name !== 'string') return false
    queryClient.invalidateQueries({ queryKey: queryKeys.mcp.all() })
    return true
  }

  if (type === 'preview_agent_pages') {
    // The agent opened a page: `PreviewKeepAlive` re-reads the server's list.
    usePreviewKeepAliveStore.getState().serverPagesChanged()
    return true
  }

  if (type === 'plugin_ui_event') {
    if (typeof event.plugin !== 'string' || typeof event.panel !== 'string' || typeof event.event !== 'string') return false
    pushPluginUiEvent(event.plugin, event.panel, event.event, event.payload ?? null)
    return true
  }

  if (type === 'plugin_status_changed') {
    if (typeof event.plugin !== 'string') return false
    queryClient.invalidateQueries({ queryKey: queryKeys.pluginContributions() })
    return true
  }

  if (type === 'session_goal') {
    // A goal was set, counted a turn, paused, resumed, achieved, or cleared.
    const sessionId = typeof event.session_id === 'string' ? event.session_id : null
    if (!sessionId) return false
    const goal = isSessionGoal(event.goal) ? event.goal : null
    queryClient.setQueryData<SessionGoalResponse>(queryKeys.goal(sessionId), { goal })
    const live = goal && (goal.status === 'active' || goal.status === 'paused') ? goal.status : null
    patchSessionGoalStatus(queryClient, sessionId, live)
    return true
  }

  if (type === 'session_plan') {
    // The plan was submitted for review, approved, sent back, or revised.
    const sessionId = typeof event.session_id === 'string' ? event.session_id : null
    if (!sessionId) return false
    queryClient.invalidateQueries({ queryKey: queryKeys.plan(sessionId) })
    return true
  }

  if (type === 'lsp_install_required') {
    const component = event.component
    const workspace = event.workspace
    const downloadsEnabled = event.downloads_enabled
    const languageServerVersion = event.language_server_version
    const typeScriptVersion = event.typescript_version
    if (
      component !== 'typescript' ||
      typeof workspace !== 'string' ||
      downloadsEnabled !== true ||
      typeof languageServerVersion !== 'string' ||
      typeof typeScriptVersion !== 'string'
    ) return false
    useLspInstallStore.getState().requestInstall({ workspace, languageServerVersion, typeScriptVersion })
    return true
  }

  if (type === 'desktop_notification') {
    const id = typeof event.notification_id === 'string' ? event.notification_id : null
    const kind = event.kind
    if (
      !id ||
      (kind !== 'assistant_done' && kind !== 'input_needed')
    ) return false
    if (!rememberNotification(id)) return true
    if (typeof event.title !== 'string' || typeof event.body !== 'string') return false
    // Replayed: never one this device already saw (live, in any window).
    if (!markSeenOnDevice(id) && replayed) return true
    const sessionId = typeof event.session_id === 'string' ? event.session_id : undefined
    const planReview = kind === 'input_needed' && (event.ask as { plan?: unknown } | undefined)?.plan === true
    const outcome = typeof event.outcome === 'string' ? event.outcome : undefined
    const notice: DesktopNotificationPayload = {
      kind, notificationId: id, sessionId, title: event.title, body: event.body,
      ...(outcome ? { outcome } : {}), ...(planReview ? { planReview } : {}),
    }
    if (kind === 'input_needed' && sessionId) {
      // Questions pause a turn. A submission doesn't: session activity
      // switches to Needs you when the agent finishes replying.
      if (!planReview) markSessionRunning(queryClient, sessionId, true, true, 'needs_input')
      if (!replayed) haptic('tick')
      // The card for the session on screen arrives on its own feed. If that
      // feed missed it, this is the one signal left: fetch it.
      const metadata = event.metadata as Record<string, unknown> | undefined
      const questionId = typeof metadata?.question_id === 'string' ? metadata.question_id : null
      const store = useAgentStore.getState()
      if (questionId && store.sessionId === sessionId) store.expectQuestion(questionId)
    }
    // Raised about the session the person is looking at: it is seen, so the
    // server keeps it off the phone (`cloud/letters.rs`).
    if (sessionId && chatOnScreen(sessionId) && pageHasAttention()) reportSessionSeen(sessionId, { now: true })
    if (replayed) {
      // Decided once the replay ends (see flushReplayQuestions).
      if (kind === 'input_needed' && sessionId) replayQuestions.push(notice)
      return true
    }
    // Mobile has no window focus to check, so it skips by this instead.
    const sessionOnScreen = sessionId !== undefined && useAgentStore.getState().sessionId === sessionId
    await sendDesktopNotification(
      notice,
      { force: kind === 'input_needed' && !sessionOnScreen, sessionOnScreen },
    )
    return true
  }

  return false
}

/** Never reaches here: the stream hub routes these to the session that asked. */
function isSessionStreamFrame(type: string): boolean {
  return type === 'session_event' || type === 'session_stream_end'
}

export async function reconcileCurrentSession(
  connectionGeneration: number,
  currentConnectionGeneration: () => number,
  // When this connection's predecessor dropped (none on the first open).
  droppedAt?: number,
): Promise<void> {
  const before = useAgentStore.getState()
  const sessionId = before.sessionId
  if (!sessionId) return
  const sessionGeneration = before._sessionGeneration
  await before.loadSession(sessionId, before._workspace)
  const after = useAgentStore.getState()
  if (connectionGeneration !== currentConnectionGeneration()) return
  if (after.sessionId !== sessionId || after._sessionGeneration !== sessionGeneration) return
  if (!isRunLive(after.sessionRun)) return
  // A turn suspended on a question produces nothing to
  // replay, so a stream that is still attached stays as it is. Re-attaching
  // it tore the stream down on every resync while the question stayed open.
  if (isLinkOpen(after.streamLink) && waitsOnlyOnUser(after)) return
  // The chat stream recovered from the same drop by itself: it reattached
  // and replayed the turn. Attaching again aborted that fresh stream a moment
  // later, so every recovery opened it twice.
  if (droppedAt !== undefined && after.streamLiveSince(droppedAt)) return
  after.connectStream()
}

/** An open question, and no agent still producing output. */
function waitsOnlyOnUser(state: ReturnType<typeof useAgentStore.getState>): boolean {
  return openQuestion(state) !== null && !Object.values(state.agentStreams).some((s) => s.status === 'working')
}

/** App-lifetime feed for session changes occurring outside this window. */
function useGlobalEventStream(): void {
  const queryClient = useQueryClient()

  useEffect(() => {
    let disposed = false
    let connectionGeneration = 0
    let retryTimer: ReturnType<typeof setTimeout> | null = null
    let attempts = 0
    let controller: AbortController | null = null
    // Where the connection is (``global-feed-state``): what a resume does.
    let globalFeed = FEED_CONNECTING
    const moveFeed = (event: GlobalFeedEvent) => { globalFeed = globalFeedMachine.transition(globalFeed, event) }
    // When the last connection dropped: the catch-up after a reconnect
    // leaves a chat stream that has delivered since then.
    let droppedAt: number | undefined
    // The first connection resyncs at once (it may follow a startup gap);
    // later ones wait for ``settleTimer`` so a flapping link stays quiet.
    let everOpened = false
    let settleTimer: ReturnType<typeof setTimeout> | null = null
    // The first connection reopened the feed from a saved position: its
    // `stream_resume` decides whether the startup gap needs a resync.
    let awaitingResume: number | null = null
    const clearSettleTimer = () => {
      if (settleTimer) {
        clearTimeout(settleTimer)
        settleTimer = null
      }
    }
    const resync = (generation: number) => {
      invalidateGlobalEventQueries(queryClient)
      void reconcileCurrentSession(generation, () => connectionGeneration, droppedAt)
    }
    // The health dot follows this connection: a drop rechecks at once, an open
    // only a failed check (the first open follows the dot's startup fetch).
    const recheckHealth = () => { void queryClient.invalidateQueries({ queryKey: queryKeys.health() }) }
    const recheckFailedHealth = () => {
      if (queryClient.getQueryState(queryKeys.health())?.status === 'error') recheckHealth()
    }
    // The feed is gone: replay from the saved cursor fills the gap, the
    // back-off paces attempts, a later open rechecks a failed health check.
    const dropFeed = () => {
      resetGlobalReplay()
      droppedAt = Date.now()
      clearSettleTimer()
      recheckHealth()
      moveFeed({ type: 'dropped' })
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = setTimeout(connect, reconnectDelay(attempts++))
    }
    // Silence for 35 s. A feed that delivered bytes proved alive (the server
    // pings every 15 s of silence): it is dead whatever health says and takes
    // the drop path (with the hub the term ends first; ``onError`` paces the
    // retry). A headers-only feed may sit behind a ping-dropping relay: only
    // a failed health check condemns it, on a visible page.
    const checkSilence = async (delivered: boolean, generation: number) => {
      if (disposed || generation !== connectionGeneration) return
      if (delivered) {
        if (document.visibilityState === 'visible') void probeHealth(queryClient)
      } else {
        if (document.visibilityState !== 'visible') return
        if (await probeHealth(queryClient)) return
        // The check is async: the connection may have moved on while it ran.
        if (disposed || generation !== connectionGeneration) return
      }
      // A server without the feed is not reopened until a server switch.
      if (globalFeed.kind === 'unsupported' || retryTimer) return
      dropFeed()
    }

    const connect = (): number | null => {
      if (disposed) return null
      const generation = ++connectionGeneration
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
      clearSettleTimer()
      controller?.abort()
      controller = new AbortController()
      moveFeed({ type: 'connect' })
      awaitingResume = null
      sharedGlobalEventStream({
        onOpen: (resume) => {
          if (disposed || generation !== connectionGeneration) return
          moveFeed({ type: 'opened' })
          resetGlobalReplay()
          recheckFailedHealth()
          // The backoff resets on the first real event, or once the link has
          // stayed up — never merely because the response opened.
          if (!everOpened) {
            everOpened = true
            // Events published between this page's first requests and the
            // feed opening reached neither. Reopened from a position the
            // server still has, the feed replays them and nothing needs
            // fetching twice. Any other open refetches everything, as does a
            // server that cannot replay (`stream_resume` says `resync`) or
            // does not say.
            if (resume?.since) {
              awaitingResume = generation
              settleTimer = setTimeout(() => {
                settleTimer = null
                if (disposed || generation !== connectionGeneration || awaitingResume !== generation) return
                awaitingResume = null
                resync(generation)
              }, GLOBAL_RECONNECT_SETTLE_MS)
              return
            }
            // A cold open with no saved cursor still owes a resync: events
            // published between the page's first requests and the feed
            // opening reached neither. But the lists it would refetch were
            // fetched milliseconds ago and the gap window is usually empty,
            // so take the same settle path as a later open: one deferred
            // refresh instead of a full one inside every cold open. An event
            // landing inside the window patches rows like any other until it.
            settleTimer = setTimeout(() => {
              settleTimer = null
              if (disposed || generation !== connectionGeneration || globalFeed.kind !== 'open') return
              resync(generation)
            }, GLOBAL_RECONNECT_SETTLE_MS)
            return
          }
          settleTimer = setTimeout(() => {
            settleTimer = null
            if (disposed || generation !== connectionGeneration || globalFeed.kind !== 'open') return
            attempts = 0
            resync(generation)
          }, GLOBAL_RECONNECT_SETTLE_MS)
        },
        onEvent: (type, data) => {
          if (type === 'stream_resume' && awaitingResume === generation && generation === connectionGeneration) {
            awaitingResume = null
            clearSettleTimer()
            const served = typeof data === 'object' && data !== null && (data as { resync?: unknown }).resync === false
            if (!served) resync(generation)
          }
          void handleGlobalEvent(queryClient, type, data, generation, () => connectionGeneration)
            .then((valid) => { if (valid && generation === connectionGeneration) attempts = 0 })
        },
        onError: (error) => {
          if (disposed || generation !== connectionGeneration) return
          // Old servers do not have this optional endpoint; leave them alone.
          if (/GET \/events\/stream failed: 404/.test(error.message)) {
            moveFeed({ type: 'refused' })
            return
          }
          dropFeed()
        },
        onDone: () => {
          if (disposed || generation !== connectionGeneration) return
          dropFeed()
        },
        onSilence: (delivered: boolean) => { void checkSilence(delivered, generation) },
      }, controller.signal)
      return generation
    }

    connect()
    const unsubscribeApiBaseUrl = onApiBaseUrlChange(connect)
    const resume = () => {
      // A resume is a hint that the network or page came back. If the socket
      // is still open and nothing is waiting to retry, there is nothing to
      // recover; reconnecting would tear down a live stream and refetch every
      // global query on the next onOpen (on desktop, every alt-tab).
      // A server without the feed is not asked again until a server switch.
      if (!resumeReconnects(globalFeed, retryTimer !== null, backgroundSuspendsSockets())) return
      connect()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      // Waking: one health check tells the dot the truth at once, and a
      // failed check reopens a feed that died while the app slept.
      void checkSilence(false, connectionGeneration)
      resume()
    }
    // The OS knows the network is gone before a half-open stream fails.
    const onOffline = () => recheckHealth()
    // Back online, a failed check (the strip) must not wait for the stream
    // or for the five-minute fallback poll.
    const onOnline = () => {
      recheckFailedHealth()
      resume()
    }
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      disposed = true
      connectionGeneration += 1
      controller?.abort()
      if (retryTimer) clearTimeout(retryTimer)
      clearSettleTimer()
      unsubscribeApiBaseUrl()
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [queryClient])
}

export function GlobalEventStream(): null {
  useGlobalEventStream()
  return null
}
