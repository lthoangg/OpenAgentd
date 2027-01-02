/**
 * A file tab: its bar (``FileBar``) over the file. Markdown and tables open
 * rendered, other text as source. An .html file is a page of its own
 * (``FilePage`` in DockPreviewPages); here it is only ever read as source.
 */
import { useMemo, useRef, useState } from 'react'
import { FilePreviewContent, canCopyFileContents } from '../FileViewerPanel'
import { isHtmlFile, isMarkdownFile, isTableFile, type FileView } from '../viewers/file-kind'
import { FileRefContext, type FileRefOpener } from '../FileRefLink'
import { useFileRevealStore } from '@/stores/useFileRevealStore'
import { useToastStore } from '@/stores/useToastStore'
import { documentRefCandidates, resolveDocumentRef } from '@/utils/file-refs'
import type { WorkspaceFileInfo } from '@/api/types'
import { statCodingWorkspaceFile } from '@/api/client'
import type { DesignFeedback } from '@/lib/design-feedback'
import type { DocumentCommenting } from '../PlanReview/CommentableDocument'
import { CommentTool } from './CommentTool'
import { FileBar } from './FileBar'

interface FilePreviewSubPanelProps {
  workspace: string
  file: WorkspaceFileInfo
  onAddComment?: (path: string, startLine: number, endLine: number) => void
  /** Hands the comments on a Markdown file to the message box. */
  onSendComments?: (feedback: DesignFeedback) => void
  /** A comment was added to a Markdown file. */
  onCommented?: () => void
  /** Show an .html file as a page again; omitted where pages cannot run, which the tab then says. */
  onShowPage?: () => void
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
 * file's folder, then the root, as file tabs. A link to an unlisted file
 * still opens when the server finds it.
 */
function documentFileOpener(
  workspace: string,
  fromFile: string,
  onOpenFile: (path: string) => void,
  isListed: (path: string) => boolean,
  truncated: boolean,
): FileRefOpener {
  return {
    workspace,
    canOpen: (ref) => documentRefCandidates(fromFile, ref.path, workspace).length > 0,
    open: (ref) => {
      const match = resolveDocumentRef(fromFile, ref.path, workspace, isListed, truncated)
      if (!match) return
      const show = (path: string) => {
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

export function FilePreviewSubPanel({
  workspace,
  file,
  onAddComment,
  onSendComments,
  onCommented,
  onShowPage,
  onOpenFile,
  isListed = ALWAYS_LISTED,
  listingTruncated = false,
  onRefresh,
  mobile = false,
}: FilePreviewSubPanelProps) {
  const markdown = isMarkdownFile(file)
  const renderable = markdown || isTableFile(file)
  const html = isHtmlFile(file) && file.deleted !== true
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
    () => (onOpenFile ? documentFileOpener(workspace, file.path, onOpenFile, isListed, listingTruncated) : null),
    [workspace, file.path, onOpenFile, isListed, listingTruncated],
  )
  // Find in file: the toolbar button (a phone has no ⌘F) opens the bar.
  // Counted per file, so the next file in this tab does not open with Find.
  const [findRequest, setFindRequest] = useState({ path: file.path, count: 0 })
  const findCount = findRequest.path === file.path ? findRequest.count : 0
  const findable = canCopyFileContents(file) && !(markdown && view === 'rendered')

  const commentable = markdown && view === 'rendered' && onSendComments !== undefined
  const commenting = useRef<DocumentCommenting>(null)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <FileBar
        workspace={workspace}
        file={file}
        mobile={mobile}
        view={renderable
          ? { value: view, rendered: 'Rendered', onChange: (value) => setChoice({ path: file.path, value }) }
          : html && onShowPage
            ? { value: 'source', rendered: 'Page', onChange: (value) => { if (value === 'rendered') onShowPage() } }
            : undefined}
        // A phone has it at the foot of the file.
        comment={commentable && !mobile && <CommentTool label="Comment on the selected words" active={false} onClick={() => commenting.current?.comment()} />}
        onFind={findable ? () => setFindRequest({ path: file.path, count: findCount + 1 }) : undefined}
        onRefresh={onRefresh}
      />
      {html && !onShowPage && (
        <p role="status" className="shrink-0 border-b border-(--color-border-subtle) bg-(--bg-key) px-3 py-2 text-meta text-(--color-text-muted)">
          The page itself shows in the OpenAgentd app, or in a browser on the computer that runs the server. This is its source.
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <FileRefContext.Provider value={fileOpener}>
          <FilePreviewContent workspace={workspace} file={file} onAddComment={onAddComment} view={view} findRequest={findCount} documentComments={{ onSend: onSendComments, onCommented, commenting }} />
        </FileRefContext.Provider>
      </div>
    </div>
  )
}
