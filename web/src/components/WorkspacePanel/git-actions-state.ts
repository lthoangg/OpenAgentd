import { defineMachine } from '@/utils/machine'
import type { ChangedFileInfo } from './diff-helpers'

/** A point on screen a menu opens at. */
export type Point = { x: number; y: number }

/** A commit a menu acts on. */
export interface CommitActionTarget {
  sha: string
  shortSha: string
  subject: string
}

/** A write to the branch, confirmed first. */
export type CommitAction = { kind: 'undo' } | { kind: 'revert'; sha: string; shortSha: string }

/**
 * The Git tabs' row actions (``useGitActions``, drawn by
 * ``DockActionMenus``): the one menu or confirmation that is open.
 *
 * - ``idle``: none.
 * - ``fileMenu``: a changed file's actions, at the pointer (``at``) or, on a
 *   phone, as a sheet (``at`` is ``null``).
 * - ``commitMenu``: a commit's actions, the same way.
 * - ``confirmDiscard``: "Discard changes?" for ``file``; the dialog shows
 *   the discard working until it settles.
 * - ``confirmCommit``: "Undo the last commit?" or "Revert commit …?".
 *
 * A menu closes before the row it ran opens a confirmation, so a confirmation
 * opens from ``idle`` as well as from its menu. A commit action that is still
 * running is not here: it is the mutation's (``useGitActions``), and a
 * menu opened meanwhile shows it ("Reverting…").
 */
export type GitActions =
  | { kind: 'idle' }
  | { kind: 'fileMenu'; file: ChangedFileInfo; at: Point | null }
  | { kind: 'commitMenu'; commit: CommitActionTarget; at: Point | null }
  | { kind: 'confirmDiscard'; file: ChangedFileInfo }
  | { kind: 'confirmCommit'; action: CommitAction }

export type GitActionsEvent =
  | { type: 'openFileMenu'; file: ChangedFileInfo; at: Point | null }
  | { type: 'openCommitMenu'; commit: CommitActionTarget; at: Point | null }
  | { type: 'askDiscard'; file: ChangedFileInfo }
  | { type: 'askCommit'; action: CommitAction }
  /** The open menu or confirmation closes (dismissed, cancelled, or done). */
  | { type: 'close' }
  /** A commit action went through: the commit menus close. */
  | { type: 'commitChanged' }

export const NO_GIT_ACTION: GitActions = { kind: 'idle' }

const menus = {
  // Another row's menu replaces the open one (a right click elsewhere, a long press).
  openFileMenu: (_: GitActions, e: { file: ChangedFileInfo; at: Point | null }): GitActions => ({ kind: 'fileMenu', file: e.file, at: e.at }),
  openCommitMenu: (_: GitActions, e: { commit: CommitActionTarget; at: Point | null }): GitActions => ({ kind: 'commitMenu', commit: e.commit, at: e.at }),
}
const askDiscard = (_: GitActions, e: { file: ChangedFileInfo }): GitActions => ({ kind: 'confirmDiscard', file: e.file })
const askCommit = (_: GitActions, e: { action: CommitAction }): GitActions => ({ kind: 'confirmCommit', action: e.action })
const close = (): GitActions => NO_GIT_ACTION
const unchanged = (s: GitActions): GitActions => s

export const gitActionsMachine = defineMachine<GitActions, GitActionsEvent>('git actions', {
  idle: {
    ...menus,
    askDiscard,
    askCommit,
    // A confirmation's dialog closes after its own action closed it.
    close: unchanged,
    commitChanged: unchanged,
  },
  fileMenu: { ...menus, askDiscard, close, commitChanged: unchanged },
  commitMenu: { ...menus, askCommit, close, commitChanged: close },
  // A commit action that was already running may finish behind a confirmation.
  confirmDiscard: { close, commitChanged: unchanged },
  confirmCommit: { close, commitChanged: unchanged },
})

export const gitActionsStep = (s: GitActions, e: GitActionsEvent): GitActions => gitActionsMachine.transition(s, e)
