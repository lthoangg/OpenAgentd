/**
 * Undo, redo and edit-a-prompt: the actions that step the transcript back or
 * forward, and the draft an undone prompt hands back to the composer. The
 * files the server reverted come back as cache invalidations.
 */
import type { StateCreator } from 'zustand'
import { postAgentCommand } from '@/api/client'
import { restoredPromptText } from '@/lib/goal'
import { useToastStore } from '@/stores/useToastStore'
import { applyFailure } from './failure-state'
import { actionError, isDirectUserBlock } from './helpers'
import { applyRevert, cutStreams, revertMachine } from './revert-state'
import { isRunLive } from './run-state'
import type { AgentStore, StoreSet } from './types'

function mergeChangedPaths(
  changed: { added: string[]; modified: string[]; removed: string[] } | undefined,
): string[] | undefined {
  if (!changed) return undefined
  const seen = new Set<string>()
  for (const p of changed.added) seen.add(p)
  for (const p of changed.modified) seen.add(p)
  for (const p of changed.removed) seen.add(p)
  return [...seen]
}

function enqueueWorkspaceInvalidation(
  set: StoreSet,
  workspace: string | null,
  paths: string[] | undefined,
) {
  if (!workspace) return
  if (paths !== undefined) {
    if (paths.length === 0) return
    set((draft) => {
      draft.cacheInvalidations.push({
        kind: 'coding_workspace_paths',
        workspace,
        paths,
      })
    })
    return
  }
  set((draft) => {
    draft.cacheInvalidations.push({ kind: 'coding_workspace', workspace })
  })
}

/** Say which repositories inside the workspace an undo or redo did not touch;
 * once, when several steps in a row leave the same ones. */
function noteKeptRepositories(paths: string[] | undefined) {
  if (!paths?.length) return
  const title = 'Nested Git repositories were not changed'
  const description = `Undo and redo leave these folders as they are: ${paths.join(', ')}`
  const { toasts, push } = useToastStore.getState()
  if (!toasts.some((t) => t.title === title && t.description === description)) push({ tone: 'info', title, description })
}

export type RevertSlice = Pick<
  AgentStore,
  | 'undoAgent'
  | 'revertToMessage'
  | 'redoAgent'
  | 'redoAllAgent'
  | 'pendingDraft'
  | 'consumePendingDraft'
  | 'setPendingDraft'
>

export const createRevertSlice: StateCreator<
  AgentStore,
  [['zustand/immer', never]],
  [],
  RevertSlice
> = (set, get) => ({
  pendingDraft: null,

  undoAgent: async ({ restoreDraft = true, keepFiles = false } = {}) => {
    const { sessionId, _sessionGeneration: generation, _workspace: workspace } = get()
    if (!sessionId) {
      set((draft) => { applyFailure(draft, 'revert', { type: 'fail', error: { title: "Couldn't undo", message: 'No active session to undo' } }) })
      return
    }
    // Reverting mid-stream orphans the in-flight assistant tokens
    // (currentBlocks gets spliced into the hidden tail while SSE keeps
    // pushing deltas). Force the user to /stop first — matches the
    // backend precondition in AgentSession.handle_undo.
    if (isRunLive(get().sessionRun)) {
      set((draft) => {
        applyFailure(draft, 'revert', { type: 'fail', error: { title: "Couldn't undo", message: 'Cannot undo while agents are working: /stop first' } })
      })
      return
    }
    // An undo or redo is already out: a second one would race it.
    if (!revertMachine.can(get().revertState, { type: 'undo_start' })) return

    try {
      set((draft) => {
        applyFailure(draft, 'revert', { type: 'clear' })
        applyRevert(draft, { type: 'undo_start' })
      })
      const response = await postAgentCommand('undo', sessionId, { keepFiles })
      enqueueWorkspaceInvalidation(set, workspace, mergeChangedPaths(response.changed_paths))
      noteKeptRepositories(response.kept_repositories)
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      const boundaryIso = response.message?.created_at
      const boundaryTime = boundaryIso ? new Date(boundaryIso).getTime() : null
      set((draft) => {
        const hidden = cutStreams(draft, boundaryTime, {
          includeCurrent: true,
          boundaryId: response.message?.id ?? null,
          boundaryContent: response.message?.content ?? null,
        })
        applyRevert(draft, { type: 'undone', boundary: boundaryTime, keepsFiles: response.keep_files === true, hidden })
        const restored = restoreDraft && response.message?.role === 'user' && response.message.kind !== 'summary'
          ? restoredPromptText(response.message.content ?? '', response.message.extra)
          : null
        if (restored !== null) {
          draft.pendingDraft = { content: restored, attachments: response.message?.attachments ?? [] }
        }
      })
      return response
    } catch (err) {
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      set((draft) => {
        applyFailure(draft, 'revert', { type: 'fail', error: actionError("Couldn't undo", err) })
        applyRevert(draft, { type: 'fail' })
      })
      return undefined
    }
  },

  revertToMessage: async (blockId, { restoreDraft = true, keepFiles = false } = {}) => {
    const leadBlocks = () => {
      const { leadName, agentStreams } = get()
      return (leadName ? agentStreams[leadName]?.blocks : undefined) ?? []
    }
    const blocks = leadBlocks()
    const index = blocks.findIndex((block) => block.id === blockId)
    const target = blocks[index]
    if (!target || !isDirectUserBlock(target)) return null
    if (isRunLive(get().sessionRun)) {
      set((draft) => { applyFailure(draft, 'revert', { type: 'fail', error: { title: "Couldn't edit the prompt", message: 'Cannot edit while agents are working: /stop first' } }) })
      return null
    }
    // The server only steps back one prompt (or compaction) per undo, so walk
    // there. Every later prompt is an undo target, which bounds the loop even
    // if a response is not the boundary we expect.
    const steps = blocks.slice(index).filter((b) => isDirectUserBlock(b) || b.type === 'compaction').length
    for (let step = 0; step < steps; step += 1) {
      const response = await get().undoAgent({ restoreDraft: false, keepFiles })
      if (!response) return null
      if (!leadBlocks().some((block) => block.id === blockId)) break
    }
    if (leadBlocks().some((block) => block.id === blockId)) return null
    const restored = restoreDraft ? restoredPromptText(target.content, target.extra) : null
    if (restored !== null) {
      set((draft) => {
        // ``@path`` mentions come back from the restored text; restoring their
        // attachments too would send each file twice.
        const attachments = (target.attachments ?? []).filter((att) => att.source !== 'mention')
        draft.pendingDraft = { content: restored, attachments }
      })
    }
    return target
  },

  consumePendingDraft: () => {
    const current = get().pendingDraft
    if (current) {
      set((draft) => { draft.pendingDraft = null })
    }
    return current
  },
  setPendingDraft: (draftValue) => {
    set((draft) => { draft.pendingDraft = draftValue })
  },

  redoAgent: async () => {
    const { sessionId, _sessionGeneration: generation, _workspace: workspace } = get()
    if (!sessionId) {
      set((draft) => { applyFailure(draft, 'revert', { type: 'fail', error: { title: "Couldn't redo", message: 'No active session to redo' } }) })
      return undefined
    }
    if (isRunLive(get().sessionRun)) {
      set((draft) => {
        applyFailure(draft, 'revert', { type: 'fail', error: { title: "Couldn't redo", message: 'Cannot redo while agents are working: /stop first' } })
      })
      return undefined
    }
    if (!revertMachine.can(get().revertState, { type: 'redo_start' })) return undefined

    try {
      set((draft) => {
        applyFailure(draft, 'revert', { type: 'clear' })
        applyRevert(draft, { type: 'redo_start' })
      })
      const response = await postAgentCommand('redo', sessionId)
      enqueueWorkspaceInvalidation(set, workspace, mergeChangedPaths(response.changed_paths))
      noteKeptRepositories(response.kept_repositories)
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      const boundaryIso = response.message?.created_at
      const boundaryTime = boundaryIso ? new Date(boundaryIso).getTime() : null
      set((draft) => {
        const hidden = cutStreams(draft, boundaryTime, {
          boundaryId: response.message?.id ?? null,
          boundaryContent: response.message?.content ?? null,
        })
        applyRevert(draft, { type: 'redone', boundary: boundaryTime, keepsFiles: response.keep_files === true, hidden })
      })
      return response
    } catch (err) {
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      const message = err instanceof Error ? err.message : String(err)
      if (message.includes('No undone message to redo')) {
        set((draft) => {
          // Everything comes back; the cut reads the tail before the machine drops it.
          cutStreams(draft, null)
          applyRevert(draft, { type: 'nothing_to_redo' })
        })
      } else {
        set((draft) => {
          applyFailure(draft, 'revert', { type: 'fail', error: { title: "Couldn't redo", message } })
          applyRevert(draft, { type: 'fail' })
        })
      }
      return undefined
    }
  },

  redoAllAgent: async () => {
    const { sessionId, _sessionGeneration: generation, _workspace: workspace } = get()
    if (!sessionId) {
      set((draft) => { applyFailure(draft, 'revert', { type: 'fail', error: { title: "Couldn't redo", message: 'No active session to redo' } }) })
      return
    }
    if (isRunLive(get().sessionRun)) {
      set((draft) => {
        applyFailure(draft, 'revert', { type: 'fail', error: { title: "Couldn't redo", message: 'Cannot redo while agents are working: /stop first' } })
      })
      return
    }
    if (!revertMachine.can(get().revertState, { type: 'redo_start' })) return

    try {
      set((draft) => {
        applyFailure(draft, 'revert', { type: 'clear' })
        applyRevert(draft, { type: 'redo_start' })
      })
      const response = await postAgentCommand('redo-all', sessionId)
      enqueueWorkspaceInvalidation(set, workspace, mergeChangedPaths(response.changed_paths))
      noteKeptRepositories(response.kept_repositories)
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      set((draft) => {
        const hidden = cutStreams(draft, null)
        applyRevert(draft, { type: 'redone', boundary: null, keepsFiles: false, hidden })
      })
      return response
    } catch (err) {
      if (get().sessionId !== sessionId || get()._sessionGeneration !== generation) return
      const message = err instanceof Error ? err.message : String(err)
      if (message.includes('No undone message to redo')) {
        set((draft) => {
          // Everything comes back; the cut reads the tail before the machine drops it.
          cutStreams(draft, null)
          applyRevert(draft, { type: 'nothing_to_redo' })
        })
      } else {
        set((draft) => {
          applyFailure(draft, 'revert', { type: 'fail', error: { title: "Couldn't redo", message } })
          applyRevert(draft, { type: 'fail' })
        })
      }
      return undefined
    }
  },
})
