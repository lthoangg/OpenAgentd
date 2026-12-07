/**
 * The Create worktree dialog's fields: one name. The branch follows from it
 * (``openagentd/<name>``, as the server derives it) and is shown as a line;
 * "Change" opens a field for the case where it should differ.
 */
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

/** Names and branches are typed as code; 16px on a touch phone so iOS does not zoom. */
const INPUT_CLASS = 'font-mono max-md:pointer-coarse:text-base'

/** The branch the server gives a worktree named ``name`` when none is sent (``worktrees.rs``: slug, then ``openagentd/``). */
export function defaultWorktreeBranch(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/^-+|-+$/g, '')
  return `openagentd/${slug || 'session'}`
}

export function WorktreeFields({ name, branch, onNameChange, onBranchChange }: {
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
    <div className="space-y-3">
      <Field label="Name" htmlFor={nameId}>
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
      </Field>
      {editingBranch ? (
        <Field label="Branch" htmlFor={branchId}>
          <Input
            id={branchId}
            value={branch}
            onChange={(e) => onBranchChange(e.target.value)}
            placeholder={derived}
            spellCheck={false}
            className={INPUT_CLASS}
            maxLength={255}
          />
        </Field>
      ) : (
        <p className="flex min-w-0 items-center gap-2 text-xs text-(--color-text-muted)">
          <span className="shrink-0">Branch</span>
          <span className="min-w-0 truncate font-mono text-(--color-text-2)">{derived}</span>
          <Button
            type="button"
            variant="link"
            size="xs"
            className="shrink-0 px-0"
            onClick={() => { onBranchChange(derived); setEditingBranch(true) }}
          >
            Change
          </Button>
        </p>
      )}
    </div>
  )
}
