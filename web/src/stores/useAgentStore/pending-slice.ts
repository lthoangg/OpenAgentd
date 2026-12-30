import type { StateCreator } from 'zustand'
import { cancelQueuedMessage, postAgentChat } from '@/api/client'
import { applyFailure } from './failure-state'
import { actionError, revokeBlobUrlsFromBlocks } from './helpers'
import { applyQuestionResolution } from './question-state'
import { DEFAULT_LEAD, applyRun, isLeadWorking, isRunLive, markRowRunning, runSince, setAgentStatus } from './run-state'
import { isLinkOpen } from './link-state'
import { applySettings } from './run-settings-state'
import { applyRevert } from './revert-state'
import { NO_QUEUED_CHANGES, applyQueuedMessage, forgetQueuedMessage, queuedMessageMachine, queuedMessageOf } from './queued-message-state'
import { beginSend, dropsBubble, outgoingMachine, type OutgoingMessage } from './outgoing-state'
import { createDefaultAgentStream } from './defaults'
import { clearReconnectTimer } from './stream-slice'
import { isTargetOpen, sendTarget } from './send-target'
import type { PendingMessage, AgentStore, SendMessageOptions, SendTarget } from './types'
import type { MessageAttachment } from '@/api/types'

/** Drops the "Not sent yet" mark from a lead's live blocks (the server answered, or the send failed). */
function clearUnconfirmed(draft: AgentStore, leadName: string): void {
  for (const block of draft.agentStreams[leadName]?.currentBlocks ?? []) {
    if (block.extra?.unconfirmed) delete block.extra.unconfirmed
  }
}

/**
 * The first message of a new chat, by the chat's generation, until the server
 * answers: the session it started, or null when it failed. Messages sent
 * meanwhile wait for it, or each would start a session of its own.
 */
const firstSends = new Map<number, Promise<string | null>>()

/** The account a new-session draft was pinned to; an existing session has it saved. */
function draftCredentialId(state: AgentStore): string | null {
  return state.sessionId ? null : state.sessionCredentialId
}

type SendOptions = SendMessageOptions

function effectiveLeadModel(state: AgentStore, leadName: string | null, requestedModel?: string | null): string | null {
  const model = requestedModel ?? state.sessionModel ?? (leadName ? state.agentStreams[leadName]?.model : null) ?? null
  // An unset model is not one to show: the answer names the real one.
  return model?.trim() ? model : null
}

/** Display metadata for an immediate send — images carry a blob URL so the
 *  bubble shows a thumbnail before the upload round-trips. Revoked by
 *  whichever path drops the block (see ``revokeBlobUrlsFromBlocks``). */
function optimisticAttachmentMetas(files?: File[]): MessageAttachment[] | undefined {
  return files?.map((f) => ({
    original_name: f.name,
    media_type: f.type,
    category: (f.type.startsWith('image/') ? 'image' : 'document') as 'image' | 'document' | 'text',
    url: f.type.startsWith('image/') ? URL.createObjectURL(f) : undefined,
  }))
}

/** Push the user's own bubble into the lead's live blocks, so a send renders
 *  before the POST resolves. Shared by the immediate-send path and the
 *  "client queued it but the backend ran it" reconciliation. */
function appendOptimisticUserBlock(
  draft: AgentStore,
  leadName: string | null,
  args: {
    id: string
    content: string
    submittedAt: number
    attachments?: MessageAttachment[]
    options?: SendOptions
  },
) {
  const effectiveName = leadName || draft.leadName || 'openagentd'
  draft.leadName = effectiveName
  if (!draft.agentStreams[effectiveName]) draft.agentStreams[effectiveName] = createDefaultAgentStream()
  const stream = draft.agentStreams[effectiveName]
  applyRun(draft, { type: 'mark_turn', at: args.submittedAt })
  const effectiveModel = effectiveLeadModel(draft, leadName, args.options?.model)
  const effectiveThinkingLevel = args.options?.thinkingLevel ?? draft.sessionThinkingLevel
  stream.currentBlocks.push({
    id: args.id,
    type: 'user',
    content: args.content,
    timestamp: new Date(args.submittedAt),
    attachments: args.attachments,
    extra: {
      ...(effectiveModel ? { model: effectiveModel } : {}),
      ...(effectiveThinkingLevel ? { thinking_level: effectiveThinkingLevel } : {}),
      ...(args.options?.mentions && args.options.mentions.length > 0
        ? { mentions: args.options.mentions }
        : {}),
    },
  })
}

/** Display metadata for queued files — deliberately without blob URLs, so
 *  nothing has to be revoked when the queued message is spliced into the
 *  stream or cancelled. Real URLs arrive with the next history load. */
function queuedAttachmentMetas(files?: File[]) {
  return files?.map((f) => ({
    original_name: f.name,
    media_type: f.type,
    category: (f.type.startsWith('image/') ? 'image' : 'document') as 'image' | 'document' | 'text',
  }))
}

/**
 * The server accepted or queued a send, so it is running a turn: say so now.
 * The transcript's dots follow the lead's status and the sidebar row follows
 * a `session_running` patch, and otherwise only a live `agent_status` frame
 * sets either. With that frame late (a feed restart, a slow attach) the
 * session looked finished while the composer offered Stop.
 *
 * A message held behind an open question changes nothing: the lead is still
 * waiting, and a `session_running` patch would clear the row's needs-input
 * mark.
 */
function markTurnConfirmed(draft: AgentStore, leadName: string, answer: 'accepted' | 'queued') {
  const stream = draft.agentStreams[leadName]
  if (answer === 'queued' && stream?.status === 'waiting_input') return
  applyRun(draft, { type: 'start' })
  if (stream) setAgentStatus(stream, 'working')
  markRowRunning(draft)
}

/**
 * The server took a send, to run now or to queue: adopt the session it went
 * to, close the question it superseded, and confirm the run settings it was
 * sent with. Every send path calls this, so they cannot drift apart.
 */
function applyAccept(
  draft: AgentStore,
  sessionId: string,
  settings: { model: string | null; thinkingLevel: string | null },
  options: SendOptions | undefined,
) {
  draft.sessionId = sessionId
  applyQuestionResolution(draft, null, null, 'superseded')
  draft.sessionModel = settings.model
  draft.sessionThinkingLevel = settings.thinkingLevel
  applySettings(draft, { type: 'confirm' })
  applyFailure(draft, 'send', { type: 'clear' })
  if (options?.workspace) draft._workspace = options.workspace
}

/** Whether ``queued_turn_start`` already put the queued message ``id`` in a
 *  stream (it can beat the POST response). By id only: matching text hid
 *  every steer whose text the session had already sent once. */
function isSpliced(draft: AgentStore, id: string): boolean {
  return Object.values(draft.agentStreams).some((stream) =>
    stream.currentBlocks.some((b) => b.id === id) || stream.blocks.some((b) => b.id === id),
  )
}

function makePendingMessage(
  id: string,
  sessionId: string,
  content: string,
  submittedAt: number,
  files?: File[],
  options?: SendOptions,
): PendingMessage {
  const attachments = queuedAttachmentMetas(files)
  return {
    id,
    sessionId,
    content,
    submittedAt,
    ...(attachments && attachments.length > 0 ? { attachments, files } : {}),
    ...(options?.holdUntilTurnEnd ? { heldUntilTurnEnd: true } : {}),
    ...(options?.mentions?.length ? { mentions: options.mentions } : {}),
  }
}

/**
 * Settle the optimistic bubble of a send by how it ended (``outgoing-state.ts``):
 * an accepted one takes the server's id; a queued or rejected one leaves the
 * live blocks (and the turn start its bubble set), since it renders from the
 * queue or not at all.
 */
function settleBubble(
  draft: AgentStore,
  leadName: string,
  optimisticId: string,
  outbound: OutgoingMessage,
  turnStartedBefore: number | null,
) {
  const stream = draft.agentStreams[leadName]
  if (!stream) return
  if (dropsBubble(outbound)) {
    revokeBlobUrlsFromBlocks(stream.currentBlocks.filter((b) => b.id === optimisticId))
    stream.currentBlocks = stream.currentBlocks.filter((b) => b.id !== optimisticId)
    applyRun(draft, { type: 'mark_turn', at: turnStartedBefore })
  } else if (outbound.kind === 'accepted') {
    const block = stream.currentBlocks.find((b) => b.id === optimisticId)
    if (block) block.id = outbound.blockId
  }
}

type SliceSet = Parameters<typeof createPendingSlice>[0]

/** Post a message to ``sessionId`` (null starts one). Resolves to the session that took it, or null. */
async function send(set: SliceSet, get: () => AgentStore, target: SendTarget, sessionId: string | null, content: string, files: File[] | undefined, options: SendOptions): Promise<string | null> {
  const post = () => postAgentChat(
    content,
    sessionId,
    false,
    options.workspace,
    files,
    options.model ?? target.model,
    options.thinkingLevel ?? target.thinkingLevel,
    options.mentions,
    false,
    draftCredentialId(get()),
    options.holdUntilTurnEnd ?? false,
  )
  if (!isTargetOpen(get(), target)) {
    return post().then((result) => result.session_id, () => null)
  }
  // Whether the view still shows what it did when the message left. After a
  // switch the answer changes nothing here, except that a session opened
  // again meanwhile may have been read before the message was saved.
  const generation = get()._sessionGeneration
  const stillOpen = () => get()._sessionGeneration === generation
  const answeredAfterSwitch = (session: string) => {
    if (get().sessionId === session) {
      void get().loadSession(session, options.workspace).then(() => {
        if (get().sessionId === session && isRunLive(get().sessionRun)) get().connectStream()
      })
    }
    return session
  }
  const { leadName, agentStreams } = get()
  const effectiveLead = leadName || DEFAULT_LEAD
  // The run settings this send went with, read when the server answers.
  const sentSettings = () => ({
    model: options?.model ?? get().sessionModel,
    thinkingLevel: options?.thinkingLevel ?? get().sessionThinkingLevel,
  })
  const leadWorking = isLeadWorking(get())

  // Whether this message runs now or waits in the queue is the *backend's*
  // call (``has_active_user_turn`` also covers members the lead delegated
  // to, and another client may have started a turn since). ``leadWorking``
  // only picks which optimistic rendering to show first; both branches
  // below reconcile against ``result.status`` when the POST answers.
  if (leadWorking) {
    let accepted: string
    try {
      const result = await post()
      if (!stillOpen()) return answeredAfterSwitch(result.session_id)
      accepted = result.session_id
      if (result.status !== 'queued') {
        // The lead had already gone idle by the time the POST landed, so
        // the backend started this message straight away. Keeping it in
        // ``_pendingMessages`` would leave a "queued" chip for a running
        // message that no ``queued_turn_start`` will ever clear — and the
        // turn's own rows would then render it a second time.
        const submittedAt = Date.now()
        const settings = sentSettings()
        set((draft) => {
          applyAccept(draft, result.session_id, settings, options)
          appendOptimisticUserBlock(draft, effectiveLead, {
            id: result.message_id ?? `user-${submittedAt}`,
            content,
            submittedAt,
            attachments: optimisticAttachmentMetas(files),
            options,
          })
          markTurnConfirmed(draft, draft.leadName ?? effectiveLead, 'accepted')
        })
        get().connectStream()
        return accepted
      }
      if (result.status === 'queued' && !result.message_id) {
        throw new Error('Backend did not return a queued message id')
      }
      const settings = sentSettings()
      set((draft) => {
        applyAccept(draft, result.session_id, settings, options)
        const msgId = result.message_id ?? ''
        const alreadySpliced = isSpliced(draft, msgId)
        if (!alreadySpliced) {
          draft._pendingMessages.push(
            makePendingMessage(
              msgId,
              result.session_id,
              content,
              Date.now(),
              files,
              options,
            ),
          )
        }
      })
      // A steer must not leave a live turn unwatched: a link that dropped
      // while the turn kept running is reopened by the message that joins it.
      if (!isLinkOpen(get().streamLink)) get().connectStream()
    } catch (err) {
      if (!stillOpen()) return null
      set((draft) => {
        applyFailure(draft, 'send', { type: 'fail', error: actionError("Couldn't send the message", err) })
      })
      return null
    }
    return accepted
  }

  get()._abortController?.abort()
  set((draft) => {
    clearReconnectTimer(draft)
  })

  const optimisticAttachments = optimisticAttachmentMetas(files)

  const submittedAt = Date.now()
  const optimisticId = `user-${submittedAt}`
  let outbound = beginSend(optimisticId)
  const turnStartedBefore = runSince(get().sessionRun)
  // What this client showed when the message left, for the warning below.
  const shownBefore = {
    working: isRunLive(get().sessionRun),
    lead: agentStreams[effectiveLead]?.status ?? 'none',
    connected: isLinkOpen(get().streamLink),
  }
  set((draft) => {
    applyRun(draft, { type: 'start' })
    applyFailure(draft, 'send', { type: 'clear' })
    draft.setupRequired = null
    applyRevert(draft, { type: 'clear' })
    appendOptimisticUserBlock(draft, effectiveLead, {
      id: optimisticId,
      content,
      submittedAt,
      attachments: optimisticAttachments,
      options,
    })
  })
  // A send whose POST has had no answer after 5 s says so on its bubble
  // (D3). The app never resends: the mark waits for the server's answer or
  // the failure. Attachments travel in the same request, so a slow upload
  // shows the mark too — the server has confirmed nothing until it answers.
  const unconfirmedTimer = setTimeout(() => {
    set((draft) => {
      const block = draft.agentStreams[effectiveLead]?.currentBlocks.find((b) => b.id === optimisticId)
      if (block) block.extra = { ...(block.extra ?? {}), unconfirmed: true }
    })
  }, 5_000)

  try {
    const result = await post()
    clearTimeout(unconfirmedTimer)
    if (!stillOpen()) return answeredAfterSwitch(result.session_id)
    if (result.status === 'queued' && !options?.holdUntilTurnEnd) {
      // The server was mid-turn and this client did not show it: the trace
      // of a session that looked finished while it ran.
      console.warn(
        `[agent-send] session ${result.session_id}: the server queued a message this client sent as a new turn ` +
        `(working=${shownBefore.working}, lead=${shownBefore.lead}, connected=${shownBefore.connected})`,
      )
    }
    const settings = sentSettings()
    outbound = outgoingMachine.transition(
      outbound,
      result.status === 'queued' && result.message_id ? { type: 'queue' } : { type: 'accept', messageId: result.message_id },
    )
    set((draft) => {
      applyAccept(draft, result.session_id, settings, options)
      clearUnconfirmed(draft, effectiveLead)
      draft._pendingMessages.forEach((msg) => {
        if (msg.sessionId === null || msg.sessionId === undefined) msg.sessionId = result.session_id
      })
      if (result.status === 'queued' && result.message_id) {
        // The agent still owned an active turn server-side (typically a
        // member the lead delegated to, which this client's lead status
        // cannot see), so the message is queued rather than running. Move
        // the optimistic bubble into the queue: left in ``currentBlocks``
        // it renders *inside* the turn that is still streaming, and
        // ``queued_turn_start`` would later splice the very same row in a
        // second time.
        settleBubble(draft, effectiveLead, optimisticId, outbound, turnStartedBefore)
        const msgId = result.message_id
        const alreadySpliced = isSpliced(draft, msgId)
        if (!alreadySpliced) {
          draft._pendingMessages.push(
            makePendingMessage(result.message_id, result.session_id, content, submittedAt, files, options),
          )
        }
        // Read as working from here on, so the next send steers (the branch
        // above) instead of dropping the stream to start a turn again.
        markTurnConfirmed(draft, draft.leadName ?? effectiveLead, 'queued')
        return
      }
      // Adopt the server's id for the optimistic bubble the moment it's
      // known, instead of leaving reconciliation to infer "is this the same
      // message?" from content + a clock-skew time window later (see
      // removePersistedOptimisticUserBlocks) — an id match can't ever be
      // ambiguous.
      settleBubble(draft, effectiveLead, optimisticId, outbound, turnStartedBefore)
      markTurnConfirmed(draft, draft.leadName ?? effectiveLead, 'accepted')
    })
    get().connectStream()
    return result.session_id
  } catch (err) {
    clearTimeout(unconfirmedTimer)
    if (!stillOpen()) return null
    // A failure after the server answered (an accepted send) is not the send's.
    if (outgoingMachine.can(outbound, { type: 'reject' })) outbound = outgoingMachine.transition(outbound, { type: 'reject' })
    set((draft) => {
      applyFailure(draft, 'send', { type: 'fail', error: actionError("Couldn't send the message", err) })
      applyRun(draft, { type: 'end' })
      settleBubble(draft, effectiveLead, optimisticId, outbound, turnStartedBefore)
    })
    return null
  }
}

export type PendingSlice = Pick<
  AgentStore,
  '_pendingMessages' | 'queuedCancels' | 'sendMessage' | 'removePendingMessage'
>

export const createPendingSlice: StateCreator<
  AgentStore,
  [['zustand/immer', never]],
  [],
  PendingSlice
> = (set, get) => ({
  _pendingMessages: [],
  queuedCancels: NO_QUEUED_CHANGES,

  /**
   * Send (or queue) a user message. Resolves ``true`` when the backend
   * accepted it, ``false`` when it did not.
   *
   * The composer clears optimistically on submit for responsiveness, so the
   * caller is the only thing standing between a failed POST and the user's
   * text and attachments being silently destroyed — see the restore in
   * ``AgentChatView``.
   */
  sendMessage: async (content: string, files: File[] | undefined, options: SendOptions): Promise<boolean> => {
    const target = options.target ?? sendTarget(get())
    if (target.sessionId !== null) return (await send(set, get, target, target.sessionId, content, files, options)) !== null
    const first = firstSends.get(target.generation)
    if (first) {
      const sessionId = await first
      return sessionId !== null && (await send(set, get, { ...target, sessionId }, sessionId, content, files, options)) !== null
    }
    const sending = send(set, get, target, isTargetOpen(get(), target) ? get().sessionId : null, content, files, options)
    firstSends.set(target.generation, sending)
    try {
      return (await sending) !== null
    } finally {
      firstSends.delete(target.generation)
    }
  },

  removePendingMessage: async (id: string) => {
    const pending = get()._pendingMessages.find((m) => m.id === id)
    const drop = (draft: AgentStore) => {
      draft._pendingMessages = draft._pendingMessages.filter((m) => m.id !== id)
    }
    // Already spliced into the transcript: the agent has it.
    if (!pending) return 'sent'
    // A cancel for it is already out: this one would cancel it twice.
    if (!queuedMessageMachine.can(queuedMessageOf(get(), id), { type: 'cancel' })) return 'failed'
    if (!pending.sessionId) {
      set((draft) => {
        drop(draft)
      })
      return 'cancelled'
    }
    set((draft) => applyQueuedMessage(draft, id, { type: 'cancel' }))
    // The chip stays until the server answers: the agent may read the message
    // in the meantime, and then it is no longer the user's to edit.
    try {
      const cancelled = await cancelQueuedMessage(pending.sessionId, id)
      // Another session was opened meanwhile: nothing here to settle.
      if (!get().queuedCancels[id]) return cancelled ? 'cancelled' : 'sent'
      let outcome: 'cancelled' | 'sent' = 'sent'
      set((draft) => {
        applyQueuedMessage(draft, id, { type: cancelled ? 'cancelled' : 'read' })
        // The stream may have spliced it in meanwhile, and that wins.
        outcome = draft.queuedCancels[id]?.kind === 'cancelled' ? 'cancelled' : 'sent'
        forgetQueuedMessage(draft, id)
        drop(draft)
      })
      return outcome
    } catch (err) {
      if (!get().queuedCancels[id]) return 'failed'
      // The stream may have spliced it in while the request failed: then it was read, not an error.
      const read = get().queuedCancels[id]?.kind === 'sent'
      set((draft) => {
        applyQueuedMessage(draft, id, { type: 'cancel_failed' })
        if (!read) applyFailure(draft, 'queue', { type: 'fail', error: actionError("Couldn't cancel the queued message", err) })
        forgetQueuedMessage(draft, id)
      })
      return read ? 'sent' : 'failed'
    }
  },
})
