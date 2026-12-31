import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Check } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { CodingWorkspaceTreeChat, CodingWorkspaceTreeRepository } from '@/api/types'
import { MENU_ITEM_CLASS, MENU_SEPARATOR_CLASS } from '@/components/ui/menu/menu-styles'
import { sameWorkspacePath } from '@/utils/workspace'
import { hasFinePointer } from '@/lib/pointer'
import { hoverIntent } from '@/hooks/use-hover-intent'
import { cn } from '@/lib/utils'
import { isImeComposing } from '@/lib/keyboard/chord'
import { foldText } from '@/lib/text/fold-text'

/**
 * A keyed list, as in the command palette: only the active row is lit
 * (``data-highlighted``), whether the keys or a moving pointer put it there,
 * so a parked pointer never lights a second row (``oa-menu-item-keyed``).
 */
const ROW_CLASS = cn(MENU_ITEM_CLASS, 'oa-menu-item-keyed text-(--color-text-2)')

interface PickerOption {
  path: string
  label: string
  /** ``folder``: a subfolder of a repository, opened as a workspace. */
  kind: 'chat' | 'repo' | 'worktree' | 'folder'
}

function pickerOptions(chat: CodingWorkspaceTreeChat | null, repositories: readonly CodingWorkspaceTreeRepository[]): PickerOption[] {
  const options: PickerOption[] = []
  if (chat) options.push({ path: chat.path, label: chat.name, kind: 'chat' })
  for (const repo of repositories) {
    if (chat && sameWorkspacePath(repo.path, chat.path)) continue
    options.push({ path: repo.path, label: repo.name, kind: 'repo' })
    // Worktrees, then subfolders; a folder that is gone cannot host a session.
    const checkouts = repo.worktrees.filter((item) => !item.missing)
    for (const item of checkouts.filter((c) => c.kind !== 'folder')) options.push({ path: item.path, label: item.name, kind: 'worktree' })
    for (const item of checkouts.filter((c) => c.kind === 'folder')) options.push({ path: item.path, label: item.name, kind: 'folder' })
  }
  return options
}

/**
 * What a workspace is, in the chip's own word: "Repo" for a Git repository
 * (a worktree is a checkout of one), "Folder" for a folder without Git, and
 * nothing for Chat or a path the tree does not list (yet).
 */
function workspaceKindWord(
  path: string,
  chat: CodingWorkspaceTreeChat | null,
  repositories: readonly CodingWorkspaceTreeRepository[],
): 'Repo' | 'Folder' | null {
  if (chat && sameWorkspacePath(path, chat.path)) return null
  const repository = repositories.find((repo) => sameWorkspacePath(repo.path, path) || repo.worktrees.some((item) => sameWorkspacePath(item.path, path)))
  if (!repository) return null
  // ``git`` is absent from a server before v3.56.0: it may be a repository.
  return repository.git === false ? 'Folder' : 'Repo'
}

/**
 * The new chat's workspace name, a picker (gallery page 2: "<workspace> on
 * <computer>"), and its listbox: Chat, then each repository with its
 * worktrees indented, then Open workspace…. Text only, the current one
 * checked. Type to filter; arrows, Enter and Escape work from the filter
 * field.
 */
export function WorkspacePicker({
  workspace,
  label,
  chat,
  repositories,
  onSelect,
  onOpenFolder,
}: {
  workspace: string
  label: string
  /** Kept for callers; the trigger reads the same either way. */
  isChat: boolean
  chat: CodingWorkspaceTreeChat | null
  repositories: readonly CodingWorkspaceTreeRepository[]
  onSelect: (path: string) => void
  onOpenFolder: () => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const listId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const all = useMemo(() => pickerOptions(chat, repositories), [chat, repositories])
  const needle = foldText(query.trim())
  const kind = workspaceKindWord(workspace, chat, repositories)
  const options = needle
    ? all.filter((option) => foldText(option.label).includes(needle) || foldText(option.path).includes(needle))
    : all
  // The rows the arrows walk: every option, then Open folder….
  const rowCount = options.length + 1
  const openFolderIndex = options.length
  const optionId = (index: number) => `${listId}-${index}`

  const close = () => {
    setOpen(false)
    triggerRef.current?.focus()
  }
  const choose = (index: number) => {
    setOpen(false)
    if (index === openFolderIndex) onOpenFolder()
    else if (options[index]) onSelect(options[index].path)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event.nativeEvent)) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((index) => (index + 1) % rowCount)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => (index - 1 + rowCount) % rowCount)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setActiveIndex(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      setActiveIndex(rowCount - 1)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(Math.min(activeIndex, rowCount - 1))
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setQuery('')
          const current = all.findIndex((option) => sameWorkspacePath(option.path, workspace))
          setActiveIndex(Math.max(0, current))
        }
      }}
    >
      <PopoverTrigger
        ref={triggerRef}
        aria-haspopup="listbox"
        aria-label={`${kind ?? 'Workspace'}: ${label}. Change workspace`}
        className="h-7 max-w-full items-center rounded-control px-2 text-sm font-semibold text-(--color-text) transition-colors hover:bg-(--color-fill-hover) aria-expanded:bg-(--bg-key) pointer-coarse:h-9 phone:h-(--phone-control)"
      >
        {kind && <span className="mr-1 shrink-0 font-normal text-(--color-text-muted)" aria-hidden="true">{kind}:</span>}
        <span className="min-w-0 truncate">{label}</span>
      </PopoverTrigger>
      <PopoverContent sheet="Workspace" align="start" className="w-[min(18rem,calc(100vw-1rem))] gap-0 p-1">
        <div className="flex items-center gap-1.5 border-b border-(--color-border-subtle) px-2 pb-1.5 pt-1">
          <input
            autoFocus={hasFinePointer()}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={onKeyDown}
            placeholder="Filter workspaces…"
            aria-label="Filter workspaces"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={optionId(activeIndex)}
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            className="h-7 min-w-0 flex-1 bg-transparent text-xs text-(--color-text) outline-none placeholder:text-(--color-text-muted) pointer-coarse:h-9 phone:h-(--phone-control)"
          />
        </div>
        <div id={listId} role="listbox" aria-label="Workspaces" className="max-h-72 scroll-y pt-1">
          {options.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-(--color-text-muted)">No workspace matches</p>
          )}
          {options.map((option, index) => {
            const selected = sameWorkspacePath(option.path, workspace)
            return (
              <div
                key={option.path}
                id={optionId(index)}
                role="option"
                aria-selected={selected}
                title={option.kind === 'chat' ? undefined : option.path}
                {...hoverIntent(() => setActiveIndex(index))}
                onClick={() => choose(index)}
                data-picker-kind={option.kind}
                data-highlighted={index === activeIndex ? '' : undefined}
                className={cn(ROW_CLASS, selected && 'text-(--color-text)', (option.kind === 'worktree' || option.kind === 'folder') && 'pl-5')}
              >
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {selected && <Check size={13} aria-hidden="true" className="shrink-0" />}
              </div>
            )
          })}
          <div role="separator" className={MENU_SEPARATOR_CLASS} />
          <div
            id={optionId(openFolderIndex)}
            role="option"
            aria-selected={false}
            {...hoverIntent(() => setActiveIndex(openFolderIndex))}
            onClick={() => choose(openFolderIndex)}
            data-highlighted={activeIndex === openFolderIndex ? '' : undefined}
            className={ROW_CLASS}
          >
            Open workspace…
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
