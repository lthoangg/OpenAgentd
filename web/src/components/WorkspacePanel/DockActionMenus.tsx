/**
 * DockActionMenus — the review dock's per-row action surfaces.
 *
 * Desktop: right-click menus anchored at the pointer. Phone: long-press (or
 * ⋯) opens the app's ActionSheet with the same choices. Both are words only. Both route into the panel's
 * handlers; this module only renders. The discard confirmation lives here
 * too because both surfaces open it: a confirm dialog has no ×, Cancel
 * dismisses it, and the destructive action is never the default.
 */
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { ContextMenu, ContextMenuSeparator } from '@/components/ui/menu/context-menu'
import { MenuAction } from '@/components/ui/menu/menu-action'
import { absoluteWorkspacePath } from '@/utils/workspace'
import type { ChangedFileInfo } from './diff-helpers'
import { copyText } from '@/lib/copy-text'
import { revealFile, revealFileLabel } from '@/lib/files/reveal-file'
import type { CommitAction, GitActions, GitActionsEvent } from './git-actions-state'

export interface DockActionMenusProps {
  /** The workspace's absolute path: "Copy path" joins the file's path onto it. */
  workspace: string
  /** The open menu or confirmation (``git-actions-state``). */
  actions: GitActions
  send: (event: GitActionsEvent) => void
  isLatestCommit: boolean
  /** A commit action is running: its rows say so and wait. */
  gitActionPending: boolean
  /** Whether ``path`` has working-tree changes (a diff tab would be empty otherwise). */
  hasWorkingDiff: (path: string) => boolean
  onOpenFile: (path: string) => void
  onOpenDiffTab: (file: ChangedFileInfo) => void
  onOpenCommitTab: (sha: string) => void
  /** Runs a confirmed undo or revert. */
  onCommitAction: (action: CommitAction) => void
  /** Discards the file being confirmed; the confirmation shows it working until this settles. */
  onConfirmDiscard: () => void | Promise<unknown>
}

const MENU_DIVIDER = <ContextMenuSeparator />

function copy(text: string) {
  void copyText(text)
}

export function DockActionMenus({
  workspace,
  actions,
  send,
  isLatestCommit,
  gitActionPending,
  hasWorkingDiff,
  onOpenFile,
  onOpenDiffTab,
  onOpenCommitTab,
  onCommitAction,
  onConfirmDiscard,
}: DockActionMenusProps) {
  const close = () => send({ type: 'close' })
  const askDiscard = (file: ChangedFileInfo) => send({ type: 'askDiscard', file })
  const askCommit = (action: CommitAction) => send({ type: 'askCommit', action })
  const revealLabel = revealFileLabel()
  // The phone's sheets: the same choices as the right-click menus, as the
  // app's ActionSheet (destructive last). A row closes the sheet first.
  const file = actions.kind === 'fileMenu' && actions.at === null ? actions.file : null
  const fileSheetItems: ActionSheetItem[] = file
    ? [
        ...(hasWorkingDiff(file.path) ? [{ id: 'diff', label: 'Open diff in tab', run: () => onOpenDiffTab(file) }] : []),
        ...(file.status !== 'D' ? [{ id: 'open', label: 'Open file', run: () => onOpenFile(file.path) }] : []),
        ...(revealLabel && file.status !== 'D' ? [{ id: 'reveal', label: revealLabel, run: () => { void revealFile(workspace, file.path) } }] : []),
        { id: 'copy-path', label: 'Copy path', run: () => copy(absoluteWorkspacePath(workspace, file.path)) },
        { id: 'copy-relative-path', label: 'Copy relative path', run: () => copy(file.path) },
        { id: 'discard', label: 'Discard changes…', danger: true, separatorBefore: true, run: () => askDiscard(file) },
      ]
    : []
  const commit = actions.kind === 'commitMenu' && actions.at === null ? actions.commit : null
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
          run: () => askCommit({ kind: 'revert', sha: commit.sha, shortSha: commit.shortSha }),
        },
        ...(isLatestCommit
          ? [{
              id: 'undo',
              label: gitActionPending ? 'Undoing…' : 'Undo commit…',
              danger: true,
              disabled: gitActionPending,
              run: () => askCommit({ kind: 'undo' }),
            }]
          : []),
      ]
    : []
  // The pointer menus: the point is the event's, a new object per open, so
  // a second right click while one fades reopens it there (ContextMenu).
  const commitMenu = actions.kind === 'commitMenu' && actions.at !== null ? { commit: actions.commit, at: actions.at } : null
  const fileMenu = actions.kind === 'fileMenu' && actions.at !== null ? { file: actions.file, at: actions.at } : null
  const discarding = actions.kind === 'confirmDiscard' ? actions.file : null
  const commitConfirm = actions.kind === 'confirmCommit' ? actions.action : null
  return (
    <>
      <ActionSheet
        open={file !== null}
        onClose={close}
        title={file?.path ?? ''}
        items={fileSheetItems}
      />

      <ActionSheet
        open={commit !== null}
        onClose={() => { if (!gitActionPending) close() }}
        title={commit?.subject ?? ''}
        description={commit?.shortSha}
        items={commitSheetItems}
      />

      {commitMenu && (() => {
        const c = commitMenu.commit
        return (
          <ContextMenu label={`Actions for commit ${c.shortSha}`} onDismiss={close} at={commitMenu.at}>
            <MenuAction onDismiss={close} onSelect={() => onOpenCommitTab(c.sha)}>Open in tab</MenuAction>
            <MenuAction onDismiss={close} onSelect={() => copy(c.sha)}>Copy commit ID</MenuAction>
            <MenuAction onDismiss={close} onSelect={() => copy(c.subject)}>Copy message</MenuAction>
            {MENU_DIVIDER}
            <MenuAction
              onDismiss={close}
              disabled={gitActionPending}
              onSelect={() => askCommit({ kind: 'revert', sha: c.sha, shortSha: c.shortSha })}
            >
              {gitActionPending ? 'Reverting…' : 'Revert commit…'}
            </MenuAction>
            {isLatestCommit && (
              <MenuAction onDismiss={close} disabled={gitActionPending} danger onSelect={() => askCommit({ kind: 'undo' })}>
                {gitActionPending ? 'Undoing…' : 'Undo commit…'}
              </MenuAction>
            )}
          </ContextMenu>
        )
      })()}

      {fileMenu && (() => {
        const f = fileMenu.file
        return (
          <ContextMenu label={`Actions for ${f.path}`} onDismiss={close} at={fileMenu.at}>
            {hasWorkingDiff(f.path) && <MenuAction onDismiss={close} onSelect={() => onOpenDiffTab(f)}>Open diff in tab</MenuAction>}
            {f.status !== 'D' && <MenuAction onDismiss={close} onSelect={() => onOpenFile(f.path)}>Open file</MenuAction>}
            {revealLabel && f.status !== 'D' && <MenuAction onDismiss={close} onSelect={() => { void revealFile(workspace, f.path) }}>{revealLabel}</MenuAction>}
            <MenuAction onDismiss={close} onSelect={() => copy(absoluteWorkspacePath(workspace, f.path))}>Copy path</MenuAction>
            <MenuAction onDismiss={close} onSelect={() => copy(f.path)}>Copy relative path</MenuAction>
            {MENU_DIVIDER}
            <MenuAction onDismiss={close} danger onSelect={() => askDiscard(f)}>Discard changes…</MenuAction>
          </ContextMenu>
        )
      })()}

      <ConfirmDialog
        open={discarding !== null}
        onOpenChange={(open) => { if (!open) close() }}
        title="Discard changes?"
        description={<>Every change in <span className="font-mono text-(--color-text)">{discarding?.path}</span> goes back to the last commit. This can&apos;t be undone.</>}
        confirmLabel="Discard changes"
        onConfirm={onConfirmDiscard}
      />

      <ConfirmDialog
        open={commitConfirm !== null}
        onOpenChange={(open) => { if (!open) close() }}
        tone={commitConfirm?.kind === 'undo' ? 'danger' : 'default'}
        title={commitConfirm?.kind === 'undo' ? 'Undo the last commit?' : `Revert commit ${commitConfirm?.kind === 'revert' ? commitConfirm.shortSha : ''}?`}
        description={commitConfirm?.kind === 'undo'
          ? 'The commit is removed from the branch. Its changes stay in your working copy.'
          : 'A new commit is added that undoes this commit\'s changes. History is kept.'}
        confirmLabel={commitConfirm?.kind === 'undo' ? 'Undo commit' : 'Revert commit'}
        onConfirm={() => {
          if (commitConfirm) onCommitAction(commitConfirm)
        }}
      />
    </>
  )
}
