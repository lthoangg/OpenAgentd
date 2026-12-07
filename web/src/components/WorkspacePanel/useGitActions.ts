/**
 * Git write actions for the review dock: undo the last commit, revert a
 * commit, and discard a file's working changes. Each reports through a toast
 * and hands refetching back to the dock, which owns the queries.
 *
 * The rows' menus and confirmations are one state (``git-actions-state``);
 * a commit action in flight is its mutation, so a menu opened meanwhile says
 * "Reverting…" and the phone's sheet stays up until it settles.
 */
import { useReducer } from 'react'
import { useMutation } from '@tanstack/react-query'

import { discardCodingWorkspaceFile, revertCodingWorkspaceCommit, undoCodingWorkspaceLastCommit } from '@/api/client'
import { outcomeHapticFeedback } from '@/lib/haptics'
import { useToastStore } from '@/stores/useToastStore'

import { NO_GIT_ACTION, gitActionsStep, type CommitAction } from './git-actions-state'

interface GitActionsOptions {
  workspace: string
  /** A commit action succeeded: refetch history, diff and files (its menus close here). */
  onCommitChanged: () => void
  /** A discard succeeded: refetch the diff and the file listing. */
  onWorkingTreeChanged: () => void
}

const COMMIT_DONE: Record<CommitAction['kind'], (action: CommitAction) => { title: string; description: string }> = {
  undo: () => ({ title: 'Commit undone', description: 'The last commit was undone. Changes have been kept in your working copy.' }),
  revert: (action) => ({ title: 'Commit reverted', description: `Successfully created revert commit for ${action.kind === 'revert' ? action.shortSha : ''}.` }),
}
const COMMIT_FAILED: Record<CommitAction['kind'], string> = { undo: "Couldn't undo commit", revert: "Couldn't revert commit" }

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

export function useGitActions({ workspace, onCommitChanged, onWorkingTreeChanged }: GitActionsOptions) {
  const pushToast = useToastStore((s) => s.push)
  const [gitActions, sendGitAction] = useReducer(gitActionsStep, NO_GIT_ACTION)

  const commitAction = useMutation({
    mutationFn: (action: CommitAction) =>
      action.kind === 'undo' ? undoCodingWorkspaceLastCommit(workspace) : revertCodingWorkspaceCommit(workspace, action.sha),
    onSuccess: (_, action) => {
      outcomeHapticFeedback('success')
      pushToast({ tone: 'success', ...COMMIT_DONE[action.kind](action) })
      sendGitAction({ type: 'commitChanged' })
      onCommitChanged()
    },
    onError: (err, action) => {
      outcomeHapticFeedback('error')
      pushToast({ tone: 'error', title: COMMIT_FAILED[action.kind], description: errorText(err) })
    },
  })

  const handleConfirmDiscard = async () => {
    if (gitActions.kind !== 'confirmDiscard') return
    const { file } = gitActions
    try {
      await discardCodingWorkspaceFile(workspace, file.path, file.status)
      outcomeHapticFeedback('success')
      pushToast({
        tone: 'success',
        title: 'Changes discarded',
        description: `Reverted ${file.path} to its state in HEAD.`,
      })
      sendGitAction({ type: 'close' })
      onWorkingTreeChanged()
    } catch (err) {
      outcomeHapticFeedback('error')
      pushToast({ tone: 'error', title: "Couldn't discard changes", description: errorText(err) })
    }
  }

  return {
    gitActions,
    sendGitAction,
    gitActionPending: commitAction.isPending,
    runCommitAction: (action: CommitAction) => commitAction.mutate(action),
    handleConfirmDiscard,
  }
}
