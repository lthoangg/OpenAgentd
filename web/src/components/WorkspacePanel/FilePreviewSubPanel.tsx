import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow, Download, MoreHorizontal, RefreshCw, Search } from 'lucide-react'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CanvasToolbar } from '@/components/ui/toolbar'
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { CONTEXT_MENU_ITEM_CLASS, ContextMenu } from '@/components/ui/menu/context-menu'
import { LongPressButton } from '@/components/ui/long-press-button'
import { PhoneBarButton } from '@/components/phone/PhoneNavBar'
import { FilePreviewContent, CopyFileButton, canCopyFileContents, useCopyFile } from '../FileViewerPanel'
import { isMarkdownFile, isTableFile, type FileView } from '../viewers/file-kind'
import { FileRefContext, type FileRefOpener } from '../FileRefLink'
import { copyText } from '@/lib/copy-text'
import { revealFile, revealFileLabel } from '@/lib/files/reveal-file'
import { downloadWorkspaceFile } from '@/lib/files/workspace-download'
import { isMenuKey, menuPointFor } from '@/lib/focus/item-keys'
import { useFileRevealStore } from '@/stores/useFileRevealStore'
import { useToastStore } from '@/stores/useToastStore'
import { documentRefCandidates, resolveDocumentRef } from '@/utils/file-refs'
import { formatBytes } from '@/utils/format'
import { absoluteWorkspacePath } from '@/utils/workspace'
import type { WorkspaceFileInfo } from '@/api/types'
import { usePhoneBarSlot } from './phone-bar-slot'
import { statCodingWorkspaceFile } from '@/api/client'

interface FilePreviewSubPanelProps {
  workspace: string
  file: WorkspaceFileInfo
  onAddComment?: (path: string, startLine: number, endLine: number) => void
  /** Show a workspace .html file in the Preview tab, where pages render (a file tab shows its source). */
  onOpenPreview?: (path: string) => void
  /** Open a workspace-relative path as a file tab; enables file links in rendered markdown. */
  onOpenFile?: (path: string) => void
  /** Whether the workspace listing has ``path``; links to unlisted files report them missing. */
  isListed?: (path: string) => boolean
  /** The listing was cut short, so an unlisted file may still exist. */
  listingTruncated?: boolean
  /** Reloads the workspace's files (the file's size and contents follow); omitted, no button. */
  onRefresh?: () => void
  /** Phone layout: a long-press on the path opens a sheet instead of the right-click menu. */
  mobile?: boolean
}

const HTML_FILE = /\.html?$/i

/** Last path segment (either separator). */
function fileBaseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

/** Everything before the last segment, without the trailing separator. */
function fileDirName(path: string): string {
  const base = fileBaseName(path)
  return path.slice(0, Math.max(0, path.length - base.length)).replace(/[\\/]+$/, '')
}

const FILE_VIEW_OPTIONS: readonly SegmentedOption<FileView>[] = [
  { value: 'rendered', label: 'Rendered' },
  { value: 'source', label: 'Source' },
]

/** The first of ``paths`` the server finds as a file, for links the listing
 *  leaves out (a big gitignored folder); ``null`` when none exists. */
async function firstExistingFile(workspace: string, paths: readonly string[]): Promise<string | null> {
  for (const path of paths) {
    const found = await statCodingWorkspaceFile(workspace, path).catch(() => null)
    if (found) return found.path
  }
  return null
}

/**
 * How links in a rendered markdown file open workspace files: read from the
 * file's folder, then the root, as file tabs; an .html page opens in the
 * Preview tab, unless the link names a line. A link to an unlisted file
 * still opens when the server finds it.
 */
function documentFileOpener(
  workspace: string,
  fromFile: string,
  onOpenFile: (path: string) => void,
  isListed: (path: string) => boolean,
  truncated: boolean,
  onOpenPreview: ((path: string) => void) | undefined,
): FileRefOpener {
  return {
    workspace,
    canOpen: (ref) => documentRefCandidates(fromFile, ref.path, workspace).length > 0,
    open: (ref) => {
      const match = resolveDocumentRef(fromFile, ref.path, workspace, isListed, truncated)
      if (!match) return
      const show = (path: string) => {
        if (onOpenPreview && HTML_FILE.test(path) && !ref.line) {
          onOpenPreview(path)
          return
        }
        onOpenFile(path)
        if (ref.line) useFileRevealStore.getState().reveal(path, ref.line, ref.endLine)
      }
      if (match.kind === 'file') {
        show(match.path)
        return
      }
      void firstExistingFile(workspace, documentRefCandidates(fromFile, ref.path, workspace)).then((path) => {
        if (path) show(path)
        else useToastStore.getState().push({ tone: 'info', title: 'File not found', description: `No file in this workspace matches ${ref.path}.` })
      })
    },
  }
}

const ALWAYS_LISTED = () => true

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

/**
 * A phone's file actions: ⋯ in the navigation bar, and its sheet, titled with
 * the file's path. The tab names the file, so the page draws no row of its own.
 */
function PhoneFileActions({ workspace, file, view, onView, onOpenPreview, onFind, onRefresh }: {
  workspace: string
  file: WorkspaceFileInfo
  /** How it is shown, where there is a choice. */
  view: FileView | null
  onView: (view: FileView) => void
  onOpenPreview?: () => void
  onFind?: () => void
  onRefresh?: () => void
}) {
  const [open, setOpen] = useState(false)
  const copyContents = useCopyFile(workspace, file, copyText)
  const deleted = file.deleted === true
  const reveal = deleted ? null : revealFileLabel()
  const items: ActionSheetItem[] = [
    ...(view ? FILE_VIEW_OPTIONS.map((option, i): ActionSheetItem => ({
      id: option.value, label: String(option.label), role: 'radio', checked: view === option.value, section: i === 0 ? 'View as' : undefined, run: () => onView(option.value),
    })) : []),
    ...(onOpenPreview ? [{ id: 'preview', label: 'Open in Preview', run: onOpenPreview }] : []),
    // Once the sheet has gone, so the field keeps the focus it takes.
    ...(onFind ? [{ id: 'find', label: 'Find in file', afterClose: true, separatorBefore: view !== null, run: onFind }] : []),
    ...(canCopyFileContents(file) ? [{ id: 'copy', label: 'Copy file contents', detail: copyContents.tooLarge ? 'Too large' : undefined, disabled: copyContents.busy || copyContents.tooLarge, run: copyContents.run }] : []),
    { id: 'copy-path', label: 'Copy path', run: () => { void copyText(absoluteWorkspacePath(workspace, file.path)) } },
    { id: 'copy-relative-path', label: 'Copy relative path', run: () => { void copyText(file.path) } },
    ...(reveal ? [{ id: 'reveal', label: reveal, run: () => { void revealFile(workspace, file.path) } }] : []),
    { id: 'download', label: 'Download file', disabled: deleted, run: () => { void downloadWorkspaceFile(workspace, file) } },
    ...(onRefresh ? [{ id: 'refresh', label: 'Refresh file', run: onRefresh }] : []),
  ]
  return (
    <>
      <PhoneBarButton label="File actions" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <MoreHorizontal aria-hidden="true" />
      </PhoneBarButton>
      <ActionSheet open={open} onClose={() => setOpen(false)} title={file.path} items={items} />
    </>
  )
}

/** A file tab: one 32px toolbar (path, size, actions) over the preview; on a phone's page, ⋯ in its bar instead. */
export function FilePreviewSubPanel({
  workspace,
  file,
  onAddComment,
  onOpenPreview,
  onOpenFile,
  isListed = ALWAYS_LISTED,
  listingTruncated = false,
  onRefresh,
  mobile = false,
}: FilePreviewSubPanelProps) {
  const deleted = file.deleted === true
  const downloadLabel = deleted ? 'File deleted from workspace' : 'Download file'
  const markdown = isMarkdownFile(file)
  const renderable = markdown || isTableFile(file)
  // A page is read here as source; it renders in the Preview tab.
  const page = onOpenPreview && !deleted && HTML_FILE.test(file.path)
  // Markdown and tables open rendered; each file starts over when the tab shows another.
  const [choice, setChoice] = useState<{ path: string; value: FileView }>({ path: file.path, value: 'rendered' })
  let view: FileView = choice.path === file.path ? choice.value : 'rendered'
  // A ``path:line`` reference needs line numbers: show the source.
  const revealing = useFileRevealStore((s) => s.request?.path === file.path)
  if (renderable && revealing && view !== 'source') {
    view = 'source'
    setChoice({ path: file.path, value: 'source' })
  }
  const fileOpener = useMemo(
    () => (onOpenFile ? documentFileOpener(workspace, file.path, onOpenFile, isListed, listingTruncated, onOpenPreview) : null),
    [workspace, file.path, onOpenFile, isListed, listingTruncated, onOpenPreview],
  )
  // Find in file: the toolbar button (a phone has no ⌘F) opens the bar.
  // Counted per file, so the next file in this tab does not open with Find.
  const [findRequest, setFindRequest] = useState({ path: file.path, count: 0 })
  const findCount = findRequest.path === file.path ? findRequest.count : 0
  const findable = canCopyFileContents(file) && !(markdown && view === 'rendered')

  const find = () => setFindRequest({ path: file.path, count: findCount + 1 })
  const show = (value: FileView) => setChoice({ path: file.path, value })
  const barSlot = usePhoneBarSlot()

  return (
    <div className="flex h-full min-h-0 flex-col">
      {barSlot ? createPortal(
        <PhoneFileActions
          workspace={workspace}
          file={file}
          view={renderable ? view : null}
          onView={show}
          onOpenPreview={page ? () => onOpenPreview(file.path) : undefined}
          onFind={findable ? find : undefined}
          onRefresh={onRefresh}
        />,
        barSlot,
      ) : <CanvasToolbar
        actions={
          <>
            {/* A phone's toolbar keeps its room for the file's name: the icon alone there. */}
            {page && (mobile ? (
              <IconButton label="Open in Preview" onClick={() => onOpenPreview(file.path)}>
                <AppWindow aria-hidden="true" />
              </IconButton>
            ) : (
              <Button type="button" variant="secondary" size="xs" className="mr-1 pointer-coarse:h-9" onClick={() => onOpenPreview(file.path)}>
                <AppWindow aria-hidden="true" />
                Open in Preview
              </Button>
            ))}
            {renderable && (
              <SegmentedControl
                label="File view"
                size="sm"
                value={view}
                onChange={show}
                options={FILE_VIEW_OPTIONS}
                className="mr-1"
              />
            )}
            <IconButton label={downloadLabel} disabled={deleted} onClick={() => void downloadWorkspaceFile(workspace, file)}>
              <Download aria-hidden="true" />
            </IconButton>
            {canCopyFileContents(file) && <CopyFileButton workspace={workspace} file={file} />}
            {findable && (
              <IconButton label="Find in file" shortcut={{ key: 'F', mod: true }} onClick={find}>
                <Search aria-hidden="true" />
              </IconButton>
            )}
            {onRefresh && (
              <IconButton label="Refresh file" onClick={onRefresh}>
                <RefreshCw aria-hidden="true" />
              </IconButton>
            )}
          </>
        }
      >
        <FilePathLabel workspace={workspace} path={file.path} deleted={deleted} mobile={mobile} />
        {file.size > 0 && (
          <span className="hidden shrink-0 font-mono text-meta text-(--color-text-muted) md:inline">{formatBytes(file.size)}</span>
        )}
      </CanvasToolbar>}
      <div className="min-h-0 flex-1 overflow-hidden">
        <FileRefContext.Provider value={fileOpener}>
          <FilePreviewContent workspace={workspace} file={file} onAddComment={onAddComment} view={view} findRequest={findCount} />
        </FileRefContext.Provider>
      </div>
    </div>
  )
}
