/** The rows of the command palette (``CommandPalette``): a file, and a command or session. */
import { ChevronRight } from 'lucide-react'
import type { WorkspaceFileInfo } from '@/api/types'
import { SessionStatusMark } from '@/components/Sidebar/SessionStatusMark'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { Kbd } from '@/components/ui/kbd'
import { MatchMarks } from '@/components/ui/text/match-marks'
import { hoverIntent } from '@/hooks/use-hover-intent'
import type { Command } from '../CommandPalette'

/**
 * A palette row: transparent at rest; the active row (keyboard, or a real
 * mouse move via ``hoverIntent``) fills with the theme accent and inverts
 * every word in it, like an OS menu (``.oa-menu-item`` in index.css). It is
 * keyed: a parked pointer does not light a second row (``oa-menu-item-keyed``).
 */
const PALETTE_ROW_CLASS =
  'oa-menu-item oa-menu-item-keyed group relative flex w-full min-w-0 items-center justify-between gap-3 rounded-control px-3 py-1 text-left text-(--color-text) focus:outline-none pointer-coarse:min-h-9'

interface FileRowProps {
  id: string
  file: WorkspaceFileInfo
  idx: number
  isActive: boolean
  onRun: (file: WorkspaceFileInfo) => void
  onActivate: (idx: number) => void
}

export function FileRow({ id, file, idx, isActive, onRun, onActivate }: FileRowProps) {
  return (
    <button
      id={id}
      data-idx={idx}
      type="button"
      // The field keeps the focus and names the active row, so Tab skips the rows.
      role="option"
      aria-selected={isActive}
      tabIndex={-1}
      onClick={() => onRun(file)}
      {...hoverIntent(() => onActivate(idx))}
      data-highlighted={isActive ? '' : undefined}
      className={PALETTE_ROW_CLASS}
    >
      <div className="min-w-0 flex-1 overflow-hidden">
        <MiddleCut text={file.name} className={`font-mono text-xs ${file.ignored ? 'text-(--color-text-muted)' : 'text-(--color-text)'}`} />
        {file.path !== file.name && (
          <span
            className="block font-mono text-xs md:text-meta text-(--color-text-muted)"
            title={file.path}
          >
            <MiddleCut text={file.path} />
          </span>
        )}
      </div>
    </button>
  )
}

interface CommandRowProps {
  id: string
  cmd: Command
  idx: number
  isActive: boolean
  onRun: (cmd: Command) => void
  onActivate: (idx: number) => void
  /** The query's words, marked in the label. */
  words?: readonly string[]
}

export function CommandRow({ id, cmd, idx, isActive, onRun, onActivate, words = [] }: CommandRowProps) {
  return (
    <button
      id={id}
      data-idx={idx}
      type="button"
      // The field keeps the focus and names the active row, so Tab skips the rows.
      role="option"
      aria-selected={isActive}
      tabIndex={-1}
      onClick={() => onRun(cmd)}
      {...hoverIntent(() => onActivate(idx))}
      data-highlighted={isActive ? '' : undefined}
      className={PALETTE_ROW_CLASS}
    >
      {cmd.status !== undefined && (
        <span data-session-status-mark="" className="flex shrink-0 -mr-1">
          <SessionStatusMark status={cmd.status} />
        </span>
      )}
      <div className="min-w-0 flex-1 overflow-hidden">
        <span className="block truncate text-xs text-(--color-text)">
          <MatchMarks text={cmd.label} words={words} />
        </span>
        {cmd.description && (
          <span className="block truncate text-meta text-(--color-text-muted)">
            {cmd.description}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {cmd.shortcut && (
          <Kbd>{cmd.shortcut}</Kbd>
        )}
        {/* No ↵ on the lit row: the footer says "↵ run" once, and a glyph that
            comes and goes moved each row's key as the highlight passed. */}
        {cmd.page && <ChevronRight size={12} className="size-3 shrink-0 text-(--color-text-muted)" aria-hidden="true" />}
      </div>
    </button>
  )
}
