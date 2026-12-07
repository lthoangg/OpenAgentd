/**
 * DockActionMenus — the review dock's per-row action surfaces.
 *
 * Desktop: right-click menus anchored at the pointer. Phone: long-press (or
 * ⋯) opens the app's ActionSheet with the same choices. Both are words only. Both route into the panel's
 * handlers; this module only renders. The discard confirmation lives here
 * too because both surfaces open it: a confirm dialog has no ×, Cancel
 * dismisses it, and the destructive action is never the default.
 */
import { useState } from 'react'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { ContextMenu, ContextMenuSeparator } from '@/components/ui/context-menu'
import { MenuAction } from '@/components/ui/menu-action'
import { absoluteWorkspacePath } from '@/utils/workspace'
import type { ChangedFileInfo } from './diff-helpers'
import { copyText } from '@/lib/copy-text'

export interface CommitActionTarget {
  sha: string
  shortSha: string
  subject: string
}

type At<T> = T & { x: number; y: number }

export interface DockActionMenusProps {
  /** The workspace's absolute path: "Copy path" joins the file's path onto it. */
  workspace: string
  mobileFileActions: ChangedFileInfo | null
  setMobileFileActions: (value: ChangedFileInfo | null) => void
  desktopFileActions: { file: ChangedFileInfo; x: number; y: number } | null
  setDesktopFileActions: (value: { file: ChangedFileInfo; x: number; y: number } | null) => void
  mobileCommitActions: CommitActionTarget | null
  setMobileCommitActions: (value: CommitActionTarget | null) => void
  desktopCommitActions: At<CommitActionTarget> | null
  setDesktopCommitActions: (value: At<CommitActionTarget> | null) => void
  isLatestCommit: boolean
  gitActionPending: boolean
  /** Whether ``path`` has working-tree changes (a diff tab would be empty otherwise). */
  hasWorkingDiff: (path: string) => boolean
  onOpenFile: (path: string) => void
  onOpenDiffTab: (file: ChangedFileInfo) => void
  onOpenCommitTab: (sha: string) => void
  onUndoCommit: () => void
  onRevertCommit: (sha: string, shortSha: string) => void
  discardTarget: ChangedFileInfo | null
  setDiscardTarget: (value: ChangedFileInfo | null) => void
  /** Discards ``discardTarget``; the confirmation shows it working until this settles. */
  onConfirmDiscard: () => void | Promise<unknown>
}

const MENU_DIVIDER = <ContextMenuSeparator />

function copy(text: string) {
  void copyText(text)
}

export function DockActionMenus({
  workspace,
  mobileFileActions,
  setMobileFileActions,
  desktopFileActions,
  setDesktopFileActions,
  mobileCommitActions,
  setMobileCommitActions,
  desktopCommitActions,
  setDesktopCommitActions,
  isLatestCommit,
  gitActionPending,
  hasWorkingDiff,
  onOpenFile,
  onOpenDiffTab,
  onOpenCommitTab,
  onUndoCommit,
  onRevertCommit,
  discardTarget,
  setDiscardTarget,
  onConfirmDiscard,
}: DockActionMenusProps) {
  const [commitConfirm, setCommitConfirm] = useState<{ kind: 'undo' } | { kind: 'revert'; sha: string; shortSha: string } | null>(null)
  // The phone's sheets: the same choices as the right-click menus, as the
  // app's ActionSheet (destructive last). A row closes the sheet first.
  const file = mobileFileActions
  const fileSheetItems: ActionSheetItem[] = file
    ? [
        ...(hasWorkingDiff(file.path) ? [{ id: 'diff', label: 'Open diff in tab', run: () => onOpenDiffTab(file) }] : []),
        ...(file.status !== 'D' ? [{ id: 'open', label: 'Open file', run: () => onOpenFile(file.path) }] : []),
        { id: 'copy-path', label: 'Copy path', run: () => copy(absoluteWorkspacePath(workspace, file.path)) },
        { id: 'copy-relative-path', label: 'Copy relative path', run: () => copy(file.path) },
        { id: 'discard', label: 'Discard changes…', danger: true, separatorBefore: true, run: () => setDiscardTarget(file) },
      ]
    : []
  const commit = mobileCommitActions
  const commitSheetItems: ActionSheetItem[] = commit
    ? [
        { id: 'open', label: 'Open in tab', disabled: gitActionPending, run: () => onOpenCommitTab(commit.sha) },
        { id: 'copy-id', label: 'Copy commit ID', run: () => copy(commit.sha) },
        { id: 'copy-message', label: 'Copy message', run: () => copy(commit.subject) },
        {
          id: 'revert',
          label: gitActionPending ? 'Reverting…' : 'Revert commit…',
          separatorBefore: true,
          disabled: gitActionPending,
          run: () => setCommitConfirm({ kind: 'revert', sha: commit.sha, shortSha: commit.shortSha }),
        },
        ...(isLatestCommit
          ? [{
              id: 'undo',
              label: gitActionPending ? 'Undoing…' : 'Undo commit…',
              danger: true,
              disabled: gitActionPending,
              run: () => setCommitConfirm({ kind: 'undo' }),
            }]
          : []),
      ]
    : []
  return (
    <>
      <ActionSheet
        open={mobileFileActions !== null}
        onClose={() => setMobileFileActions(null)}
        title={mobileFileActions?.path ?? ''}
        items={fileSheetItems}
      />

      <ActionSheet
        open={mobileCommitActions !== null}
        onClose={() => { if (!gitActionPending) setMobileCommitActions(null) }}
        title={mobileCommitActions?.subject ?? ''}
        description={mobileCommitActions?.shortSha}
        items={commitSheetItems}
      />

      {desktopCommitActions && (() => {
        const c = desktopCommitActions
        const dismiss = () => setDesktopCommitActions(null)
        return (
          <ContextMenu label={`Actions for commit ${c.shortSha}`} onDismiss={dismiss} at={c}>
            <MenuAction onDismiss={dismiss} onSelect={() => onOpenCommitTab(c.sha)}>Open in tab</MenuAction>
            <MenuAction onDismiss={dismiss} onSelect={() => copy(c.sha)}>Copy commit ID</MenuAction>
            <MenuAction onDismiss={dismiss} onSelect={() => copy(c.subject)}>Copy message</MenuAction>
            {MENU_DIVIDER}
            <MenuAction
              onDismiss={dismiss}
              disabled={gitActionPending}
              onSelect={() => setCommitConfirm({ kind: 'revert', sha: c.sha, shortSha: c.shortSha })}
            >
              {gitActionPending ? 'Reverting…' : 'Revert commit…'}
            </MenuAction>
            {isLatestCommit && (
              <MenuAction onDismiss={dismiss} disabled={gitActionPending} danger onSelect={() => setCommitConfirm({ kind: 'undo' })}>
                {gitActionPending ? 'Undoing…' : 'Undo commit…'}
              </MenuAction>
            )}
          </ContextMenu>
        )
      })()}

      {desktopFileActions && (() => {
        const f = desktopFileActions.file
        const dismiss = () => setDesktopFileActions(null)
        return (
          <ContextMenu label={`Actions for ${f.path}`} onDismiss={dismiss} at={desktopFileActions}>
            {hasWorkingDiff(f.path) && <MenuAction onDismiss={dismiss} onSelect={() => onOpenDiffTab(f)}>Open diff in tab</MenuAction>}
            {f.status !== 'D' && <MenuAction onDismiss={dismiss} onSelect={() => onOpenFile(f.path)}>Open file</MenuAction>}
            <MenuAction onDismiss={dismiss} onSelect={() => copy(absoluteWorkspacePath(workspace, f.path))}>Copy path</MenuAction>
            <MenuAction onDismiss={dismiss} onSelect={() => copy(f.path)}>Copy relative path</MenuAction>
            {MENU_DIVIDER}
            <MenuAction onDismiss={dismiss} danger onSelect={() => setDiscardTarget(f)}>Discard changes…</MenuAction>
          </ContextMenu>
        )
      })()}

      <ConfirmDialog
        open={discardTarget !== null}
        onOpenChange={(open) => { if (!open) setDiscardTarget(null) }}
        title="Discard changes?"
        description={<>Every change in <span className="font-mono text-(--color-text)">{discardTarget?.path}</span> goes back to the last commit. This can&apos;t be undone.</>}
        confirmLabel="Discard changes"
        onConfirm={onConfirmDiscard}
      />

      <ConfirmDialog
        open={commitConfirm !== null}
        onOpenChange={(open) => { if (!open) setCommitConfirm(null) }}
        tone={commitConfirm?.kind === 'undo' ? 'danger' : 'default'}
        title={commitConfirm?.kind === 'undo' ? 'Undo the last commit?' : `Revert commit ${commitConfirm?.kind === 'revert' ? commitConfirm.shortSha : ''}?`}
        description={commitConfirm?.kind === 'undo'
          ? 'The commit is removed from the branch. Its changes stay in your working copy.'
          : 'A new commit is added that undoes this commit\'s changes. History is kept.'}
        confirmLabel={commitConfirm?.kind === 'undo' ? 'Undo commit' : 'Revert commit'}
        onConfirm={() => {
          if (commitConfirm?.kind === 'undo') onUndoCommit()
          else if (commitConfirm?.kind === 'revert') onRevertCommit(commitConfirm.sha, commitConfirm.shortSha)
        }}
      />
    </>
  )
}
