/** The rows of the command palette (``CommandPalette``): a file, and a command or session. */
import type { WorkspaceFileInfo } from '@/api/types'
import { SessionStatusMark } from '@/components/Sidebar/SessionStatusMark'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { MenuShortcut } from '@/components/ui/kbd'
import { MatchMarks } from '@/components/ui/text/match-marks'
import { hoverIntent } from '@/hooks/use-hover-intent'
import type { Command } from '../CommandPalette'

/**
 * A palette row, one line: what it is, then a few muted words about it.
 * Transparent at rest; the active row (keyboard, or a real
 * mouse move via ``hoverIntent``) fills with the theme accent and inverts
 * every word in it, like an OS menu (``.oa-menu-item`` in index.css). It is
 * keyed: a parked pointer does not light a second row (``oa-menu-item-keyed``).
 */
const PALETTE_ROW_CLASS =
  'oa-menu-item oa-menu-item-keyed group relative flex w-full min-w-0 items-center gap-3 rounded-control px-3 text-left text-xs text-(--color-text) focus:outline-none h-8 pointer-coarse:h-9 phone:h-(--phone-row)'

/** The muted words. The lit row's text takes the highlight's own tone, a theme's included, so there they are quieter by opacity. */
const ABOUT_CLASS = 'text-meta text-(--color-text-muted) group-data-highlighted:opacity-75'

interface FileRowProps {
  id: string
  file: WorkspaceFileInfo
  idx: number
  isActive: boolean
  onRun: (file: WorkspaceFileInfo) => void
  onActivate: (idx: number) => void
}

export function FileRow({ id, file, idx, isActive, onRun, onActivate }: FileRowProps) {
  // The folder: the path without the name already shown.
  const folder = file.path.slice(0, -file.name.length).replace(/\/$/, '')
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
      <span className={`max-w-[60%] shrink-0 font-mono ${file.ignored ? 'text-(--color-text-muted)' : 'text-(--color-text)'}`}>
        <MiddleCut text={file.name} />
      </span>
      {folder && <MiddleCut text={folder} className={`flex-1 font-mono ${ABOUT_CLASS}`} />}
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
      {/* Short of room, the words about it give way before its name. */}
      <span className="min-w-0 truncate">
        <MatchMarks text={cmd.label} words={words} />
      </span>
      {cmd.description && <span className={`min-w-0 shrink-[20] truncate ${ABOUT_CLASS}`}>{cmd.description}</span>}
      {cmd.shortcut && <MenuShortcut>{cmd.shortcut}</MenuShortcut>}
    </button>
  )
}
