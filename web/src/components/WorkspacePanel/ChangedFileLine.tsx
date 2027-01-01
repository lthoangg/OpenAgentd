/**
 * ChangedFileLine — what a changed-file row shows, in Changes and in an open
 * commit alike: the fold chevron, the file's icon, its name (cut in the
 * middle when too long) with the folder after it in muted text, since those
 * tell files apart, and the +/- counts. The row
 * around it owns the button, the height and the menu; the two lists used
 * to draw this each their own way, at two sizes.
 */
import { ChevronRight } from 'lucide-react'

import { FileTypeIcon } from '../FileTypeIcon'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { cn } from '@/lib/utils'
import { ChangeCounts } from './ChangeCounts'
import type { ChangedFileInfo } from './diff-helpers'

/** Every fold chevron in the canvas turns at one speed. */
export const FOLD_CHEVRON_CLASS = 'transition-transform duration-(--motion-fast) ease-(--ease-out)'

/** The row button's look: one line at the list-row height, quiet until hovered. */
export const CHANGED_FILE_BUTTON_CLASS =
  'flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 pl-1 text-left text-xs outline-none hover:text-(--color-text) focus-key:bg-(--color-fill-hover)'

/** One cap for a diff peeked open under its row; the tab shows it at full height. */
export const DIFF_PEEK_CLASS = 'max-h-[60vh] min-h-0 overflow-x-hidden overflow-y-auto touch-pan-y'

/** `a/b/c.ts` → `c.ts` in `a/b`; an untracked folder (`a/new/`) keeps its slash. */
function splitRepoPath(path: string): { name: string; folder: string } {
  const slash = path.endsWith('/') ? '/' : ''
  const trimmed = slash ? path.slice(0, -1) : path
  const at = trimmed.lastIndexOf('/')
  return at > 0 ? { name: trimmed.slice(at + 1) + slash, folder: trimmed.slice(0, at) } : { name: path, folder: '' }
}

export function ChangedFileLine({ file, expanded }: { file: ChangedFileInfo; expanded: boolean }) {
  const { name, folder } = splitRepoPath(file.path)
  return (
    <>
      <span className="grid size-5 shrink-0 place-items-center text-(--color-text-muted)" aria-hidden="true">
        <ChevronRight size={12} className={cn('size-3', FOLD_CHEVRON_CLASS, expanded && 'rotate-90')} />
      </span>
      <FileTypeIcon name={file.path} size={16} />
      <span className="flex min-w-0 flex-1 items-baseline gap-2 font-mono">
        <MiddleCut text={name} className="shrink-0" />
        {folder && <span className="min-w-0 truncate text-meta text-(--color-text-muted)">{folder}</span>}
      </span>
      <ChangeCounts file={file} />
    </>
  )
}
