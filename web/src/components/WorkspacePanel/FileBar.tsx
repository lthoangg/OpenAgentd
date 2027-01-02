/**
 * A file tab's row: the file's path, how it is shown, its comment button, and
 * its actions. A page and a document keep the actions behind ⋯, so the row
 * stays short; other files show them as icons. Where the tab draws no row (a
 * phone's page, a covering canvas on a touch tablet) everything is in the ⋯
 * of the bar above, whose sheet is titled with the path.
 */
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Download, RefreshCw, Search } from 'lucide-react'
import type { WorkspaceFileInfo } from '@/api/types'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { IconButton } from '@/components/ui/icon-button'
import { LongPressButton } from '@/components/ui/long-press-button'
import { CONTEXT_MENU_ITEM_CLASS, ContextMenu } from '@/components/ui/menu/context-menu'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { CanvasToolbar } from '@/components/ui/toolbar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { copyText } from '@/lib/copy-text'
import { revealFile, revealFileLabel } from '@/lib/files/reveal-file'
import { downloadWorkspaceFile } from '@/lib/files/workspace-download'
import { isMenuKey, menuPointFor } from '@/lib/focus/item-keys'
import { formatBytes } from '@/utils/format'
import { absoluteWorkspacePath } from '@/utils/workspace'
import { canCopyFileContents, CopyFileButton, useCopyFile } from '../FileViewerPanel'
import type { FileView } from '../viewers/file-kind'
import { BarMenu } from './BarMenu'
import { usePhoneBarSlot, useStripSlot } from './phone-bar-slot'
import { TabMoreActions } from './TabMoreActions'

/** Last path segment (either separator). */
function fileBaseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

/** Everything before the last segment, without the trailing separator. */
function fileDirName(path: string): string {
  const base = fileBaseName(path)
  return path.slice(0, Math.max(0, path.length - base.length)).replace(/[\\/]+$/, '')
}

/**
 * The file's path in the toolbar. Right-click (Shift+F10 or the Menu key from
 * the keyboard) opens a menu to copy it, absolute or relative; on a phone a
 * long-press opens the same choices as a sheet.
 */
function FilePathLabel({ workspace, path, deleted, mobile }: { workspace: string; path: string; deleted: boolean; mobile: boolean }) {
  // The one path menu while it shows: at the pointer, or (``at`` null) a phone's sheet.
  const [pathMenu, setPathMenu] = useState<{ at: { x: number; y: number } | null } | null>(null)
  const menuAt = pathMenu?.at ?? null
  const closeMenu = () => setPathMenu(null)
  const copyAbsolute = () => { void copyText(absoluteWorkspacePath(workspace, path)) }
  const copyRelative = () => { void copyText(path) }
  const revealLabel = deleted ? null : revealFileLabel()
  const reveal = () => { void revealFile(workspace, path) }
  const sheetItems: ActionSheetItem[] = [
    ...(revealLabel ? [{ id: 'reveal', label: revealLabel, run: reveal }] : []),
    { id: 'copy-path', label: 'Copy path', run: copyAbsolute },
    { id: 'copy-relative-path', label: 'Copy relative path', run: copyRelative },
  ]
  const dir = fileDirName(path)
  return (
    <>
      <Tooltip className="min-w-0 flex-1">
        <TooltipTrigger
          className="min-w-0 flex-1"
          // The file name leads and the folder (muted) gives way first, so a
          // narrow dock shows "Foo.tsx src/comp…" rather than "src/comp…".
          render={
            <LongPressButton
              type="button"
              data-file-preview-path=""
              enabled={mobile}
              onLongPress={() => setPathMenu({ at: null })}
              onContextMenu={(e) => {
                if (mobile) return
                e.preventDefault()
                setPathMenu({ at: { x: e.clientX, y: e.clientY } })
              }}
              onKeyDown={(e) => {
                if (mobile || !isMenuKey(e)) return
                e.preventDefault()
                const at = menuPointFor(e.currentTarget)
                setPathMenu({ at: { x: at.clientX, y: at.clientY } })
              }}
              aria-keyshortcuts={mobile ? undefined : 'Shift+F10'}
              className="flex min-w-0 cursor-default items-baseline gap-2 rounded-control text-left font-mono text-xs outline-none focus-key:bg-(--color-fill-hover)"
              aria-label={`File path ${path}`}
            >
              <MiddleCut text={fileBaseName(path)} className="text-(--color-text)" />
              {dir && <span className="min-w-0 shrink-[4] truncate text-meta text-(--color-text-muted)">{dir}</span>}
            </LongPressButton>
          }
        />
        <TooltipContent side="bottom">{path}</TooltipContent>
      </Tooltip>
      {menuAt && (
        <ContextMenu at={menuAt} label={`Actions for ${path}`} onDismiss={closeMenu}>
          {revealLabel && (
            <button type="button" role="menuitem" className={CONTEXT_MENU_ITEM_CLASS} onClick={() => { closeMenu(); reveal() }}>
              {revealLabel}
            </button>
          )}
          <button type="button" role="menuitem" className={CONTEXT_MENU_ITEM_CLASS} onClick={() => { closeMenu(); copyAbsolute() }}>
            Copy path
          </button>
          <button type="button" role="menuitem" className={CONTEXT_MENU_ITEM_CLASS} onClick={() => { closeMenu(); copyRelative() }}>
            Copy relative path
          </button>
        </ContextMenu>
      )}
      {mobile && <ActionSheet open={pathMenu !== null && pathMenu.at === null} onClose={closeMenu} title={path} items={sheetItems} />}
    </>
  )
}

export interface FileBarProps {
  workspace: string
  file: WorkspaceFileInfo
  /** Phone layout: a long-press on the path opens a sheet instead of the right-click menu. */
  mobile?: boolean
  /** How the file is shown, for one that can be read two ways; ``rendered`` names the other way ("Page", "Rendered"). */
  view?: { value: FileView; rendered: string; onChange: (view: FileView) => void }
  /** Before the path (a page's Back). */
  leading?: ReactNode
  /** Before the choice of view, and after it. */
  status?: ReactNode
  comment?: ReactNode
  /** First in ⋯. */
  menuItems?: ActionSheetItem[]
  onFind?: () => void
  /** Reloads the workspace's files (the file's size and contents follow); omitted, no button. */
  onRefresh?: () => void
}

export function FileBar({ workspace, file, mobile = false, view, leading, status, comment, menuItems = [], onFind, onRefresh }: FileBarProps) {
  const deleted = file.deleted === true
  const copyContents = useCopyFile(workspace, file, copyText)
  const phoneSlot = usePhoneBarSlot()
  const stripSlot = useStripSlot()
  const barSlot = phoneSlot ?? stripSlot
  const views = view ? [{ value: 'rendered' as const, label: view.rendered }, { value: 'source' as const, label: 'Source' }] : []
  const revealLabel = deleted ? null : revealFileLabel()

  const actions: ActionSheetItem[] = [
    // Once the sheet has gone, so the field keeps the focus it takes.
    ...(onFind ? [{ id: 'find', label: 'Find in file', afterClose: true, run: onFind }] : []),
    ...(canCopyFileContents(file) ? [{ id: 'copy', label: 'Copy file contents', detail: copyContents.tooLarge ? 'Too large' : undefined, disabled: copyContents.busy || copyContents.tooLarge, run: copyContents.run }] : []),
    // The row's path offers these itself; a bar without a row has no path.
    ...(barSlot ? [
      { id: 'copy-path', label: 'Copy path', run: () => { void copyText(absoluteWorkspacePath(workspace, file.path)) } },
      { id: 'copy-relative-path', label: 'Copy relative path', run: () => { void copyText(file.path) } },
      ...(revealLabel ? [{ id: 'reveal', label: revealLabel, run: () => { void revealFile(workspace, file.path) } }] : []),
    ] : []),
    { id: 'download', label: 'Download file', disabled: deleted, run: () => { void downloadWorkspaceFile(workspace, file) } },
    ...(onRefresh ? [{ id: 'refresh', label: 'Refresh file', run: onRefresh }] : []),
  ]
  const grouped = (items: ActionSheetItem[]) => items.map((item, i) => (i === 0 ? { ...item, separatorBefore: true } : item))

  if (barSlot) {
    const viewItems = views.map((option, i): ActionSheetItem => ({
      id: option.value, label: option.label, role: 'radio', checked: view?.value === option.value, section: i === 0 ? 'View as' : undefined, run: () => view?.onChange(option.value),
    }))
    const before = [...viewItems, ...menuItems]
    return createPortal(
      <>
        {status}
        {comment}
        <TabMoreActions label="File actions" title={file.path} items={[...before, ...(before.length ? grouped(actions) : actions)]} />
      </>,
      barSlot,
    )
  }

  return (
    <CanvasToolbar
      leading={leading}
      actions={
        <>
          {status}
          {view && (
            <SegmentedControl label="File view" size="sm" value={view.value} onChange={view.onChange} options={views} className="mr-1" />
          )}
          {comment}
          {view ? (
            <BarMenu label="File actions" title={file.path} items={[...menuItems, ...(menuItems.length ? grouped(actions) : actions)]} />
          ) : (
            <>
              <IconButton label={deleted ? 'File deleted from workspace' : 'Download file'} disabled={deleted} onClick={() => void downloadWorkspaceFile(workspace, file)}>
                <Download aria-hidden="true" />
              </IconButton>
              {canCopyFileContents(file) && <CopyFileButton workspace={workspace} file={file} />}
              {onFind && (
                <IconButton label="Find in file" shortcut={{ key: 'F', mod: true }} onClick={onFind}>
                  <Search aria-hidden="true" />
                </IconButton>
              )}
              {onRefresh && (
                <IconButton label="Refresh file" onClick={onRefresh}>
                  <RefreshCw aria-hidden="true" />
                </IconButton>
              )}
            </>
          )}
        </>
      }
    >
      <FilePathLabel workspace={workspace} path={file.path} deleted={deleted} mobile={mobile} />
      {file.size > 0 && (
        <span className="hidden shrink-0 font-mono text-meta text-(--color-text-muted) md:inline">{formatBytes(file.size)}</span>
      )}
    </CanvasToolbar>
  )
}
