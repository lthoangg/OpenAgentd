/**
 * The Create worktree dialog's fields, in one label column: From (the
 * folder the copy comes from), Name, and Branch. The branch follows from the
 * name (``openagentd/<name>``, as the server derives it) and is shown as a
 * line; "Change" opens a field for the case where it should differ.
 */
import { useId, useState } from 'react'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** Names and branches are typed as code; 16px on a touch phone so iOS does not zoom. */
const INPUT_CLASS = 'font-mono'
/** The label column: every label the same size, tone and width, so the values line up. */
const LABEL_CLASS = 'text-xs text-(--color-text-muted)'
/** A value shown as text: the path or branch. */
const VALUE_CLASS = 'block min-w-0 font-mono text-xs text-(--color-text)'

/** The branch the server gives a worktree named ``name`` when none is sent (``worktrees.rs``: slug, then ``openagentd/``). */
export function defaultWorktreeBranch(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/^-+|-+$/g, '')
  return `openagentd/${slug || 'session'}`
}

export function WorktreeFields({ source, name, branch, onNameChange, onBranchChange }: {
  /** The folder the worktree is made from; its row is left out when unknown. */
  source?: string | null
  name: string
  /** Empty while the branch is left to follow the name. */
  branch: string
  onNameChange: (name: string) => void
  onBranchChange: (branch: string) => void
}) {
  const [editingBranch, setEditingBranch] = useState(branch !== '')
  const derived = defaultWorktreeBranch(name)

  const nameId = useId()
  const branchId = useId()

  return (
    <div data-worktree-fields="" className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-3 gap-y-3">
      {source && (
        <>
          <span className={LABEL_CLASS}>From</span>
          <Tooltip className="min-w-0">
            <TooltipTrigger
              className="min-w-0"
              render={<span data-worktree-source="" className={VALUE_CLASS}><MiddleCut text={source} /></span>}
            />
            <TooltipContent>{source}</TooltipContent>
          </Tooltip>
        </>
      )}
      <label htmlFor={nameId} className={LABEL_CLASS}>Name</label>
      <Input
        id={nameId}
        value={name}
        onChange={(e) => onNameChange(e.target.value)}
        placeholder="feature-login"
        spellCheck={false}
        className={INPUT_CLASS}
        maxLength={80}
        autoFocus
      />
      {editingBranch ? (
        <>
          <label htmlFor={branchId} className={LABEL_CLASS}>Branch</label>
          <Input
            id={branchId}
            value={branch}
            onChange={(e) => onBranchChange(e.target.value)}
            placeholder={derived}
            spellCheck={false}
            className={INPUT_CLASS}
            maxLength={255}
          />
        </>
      ) : (
        <>
          <span className={LABEL_CLASS}>Branch</span>
          <span className="flex min-w-0 items-center gap-2">
            <span className={VALUE_CLASS}><MiddleCut text={derived} /></span>
            <Button
              type="button"
              variant="link"
              size="inline"
              className="shrink-0 text-xs"
              onClick={() => { onBranchChange(derived); setEditingBranch(true) }}
            >
              Change
            </Button>
          </span>
        </>
      )}
    </div>
  )
}
