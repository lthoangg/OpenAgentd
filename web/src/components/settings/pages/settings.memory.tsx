/**
 * Settings → Memory — persistent Markdown memory viewer, editor, and linter.
 *
 * Edits wait for the settings save bar, as on every page with an editor:
 * opening another page, closing Settings or leaving the section with unsaved
 * edits asks first. A phone edits a page full screen, with Save in its bar.
 */
import { useState, useEffect, useReducer, useRef } from 'react'
import { Brain, FileText } from 'lucide-react'

import {
  useMemoryTreeQuery,
  useMemoryFileQuery,
  useSaveMemoryFileMutation,
  useDeleteMemoryFileMutation,
} from '@/queries'
import {
  lintMemory,
  ApiValidationError,
  type MemoryFindingItem,
} from '@/api/client'
import { useToastStore } from '@/stores/useToastStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { Button } from '@/components/ui/button'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Callout } from '@/components/ui/callout'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { SettingsLoadError, SettingsPage } from '@/components/settings/SettingsPage'
import { EmptyState } from '@/components/ui/empty-state'
import { InlineCode } from '@/components/ui/inline-code'
import { LoadError } from '@/components/ui/load-error'
import type { DraftControls } from '@/components/settings/useSettingsDraft'
import { cn } from '@/lib/utils'
import { createPortal } from 'react-dom'
import { PhoneNavBar } from '@/components/phone/PhoneNavBar'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useOnboardInNewChat } from '@/hooks/useDraftInNewChat'
import { failureToast } from '@/lib/failure-toast'
import {
  conflictShown,
  deleteAsked,
  discardTarget,
  memoryDialogMachine,
  newPageForm,
  NO_MEMORY_DIALOG,
  type MemoryDialogEvent,
} from './memory-dialog-state'
import { isLinting, lintFindings as lintFindingsOf, memoryLintStep, NO_MEMORY_LINT } from './memory-lint-state'
import { PINNED_LIMITS, pageRoom, shownChars } from './memory-room'

/** The phone editor's formatting bar: text it wraps the selection in. */
const MARKDOWN_TOOLS = [
  { label: 'Heading', text: '#', before: '# ', after: '' },
  { label: 'Bold', text: 'B', before: '**', after: '**' },
  { label: 'List item', text: '-', before: '- ', after: '' },
  { label: 'Code', text: '`', before: '`', after: '`' },
  { label: 'Link', text: '[ ]', before: '[', after: ']()' },
] as const

export function MemorySettingsPage() {
  const push = useToastStore((s) => s.push)
  const tellAboutYou = useOnboardInNewChat()

  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [draftContent, setDraftContent] = useState<string>('')
  const [newFileName, setNewFileName] = useState('')
  // The one dialog up (memory-dialog-state). A ref, so a second press in the
  // same frame, before the disabled button re-renders, finds the request
  // already running; ``dialog`` mirrors it for drawing.
  const memoryDialog = useRef(NO_MEMORY_DIALOG)
  const [dialog, setDialog] = useState(NO_MEMORY_DIALOG)
  const move = (event: MemoryDialogEvent) => {
    memoryDialog.current = memoryDialogMachine.transition(memoryDialog.current, event)
    setDialog(memoryDialog.current)
  }
  const newPage = newPageForm(dialog)
  const pendingPath = discardTarget(dialog)
  // A phone edits a page full screen, Save in its bar (mockup J10 10.5).
  const isPhone = useIsPhone()
  const [phoneEditing, setPhoneEditing] = useState(false)
  const editorRef = useRef<HTMLTextAreaElement>(null)

  const [memoryLint, sendLint] = useReducer(memoryLintStep, NO_MEMORY_LINT)
  const linting = isLinting(memoryLint)
  const lintFindings: MemoryFindingItem[] | null = lintFindingsOf(memoryLint)

  const {
    data: treeData,
    isLoading: treeLoading,
    isError: treeError,
    isFetching: treeFetching,
    refetch: refetchTree,
  } = useMemoryTreeQuery()

  const {
    data: fileData,
    isLoading: fileLoading,
    isError: fileError,
    error: fileErrorValue,
    isFetching: fileFetching,
    refetch: refetchFile,
  } = useMemoryFileQuery(selectedPath)

  const saveMut = useSaveMemoryFileMutation()
  const deleteMut = useDeleteMemoryFileMutation()

  // A page opened from the transcript (a memory row's Open page) is the
  // one to show; asking first when the open one has unsaved edits.
  const requestedPath = useSettingsStore((s) => (s.section === 'memory' ? s.selectedName : null))
  const handledRequest = useRef<string | null>(null)
  const requestListed = Boolean(requestedPath && treeData?.pages.some((p) => p.path === requestedPath))
  useEffect(() => {
    if (!requestedPath || !requestListed || handledRequest.current === requestedPath) return
    handledRequest.current = requestedPath
    openPage(requestedPath)
    if (isPhone && !isDirty) setPhoneEditing(true)
    // Only a new request opens a page; openPage changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedPath, requestListed])

  // Automatically select the first page if none is selected or requested.
  useEffect(() => {
    if (!selectedPath && !requestListed && treeData?.pages && treeData.pages.length > 0) {
      setSelectedPath(treeData.pages[0].path)
    }
  }, [selectedPath, requestListed, treeData])

  // The draft follows the loaded page until it is edited: a refetch (the
  // agent saved the page, the window regained focus) must never replace
  // what the user typed. A conflict surfaces on Save instead (412).
  const baselineRef = useRef<{ path: string | null; content: string | null }>({ path: null, content: null })
  useEffect(() => {
    if (!fileData || !selectedPath) return
    const base = baselineRef.current
    const edited = base.path === selectedPath && base.content !== null && draftContent !== base.content
    baselineRef.current = { path: selectedPath, content: fileData.content }
    if (!edited) setDraftContent(fileData.content)
    // Only a new snapshot rebases; typing must not re-run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileData, selectedPath])

  // Only a loaded page can be dirty: while a page loads or fails to load the
  // editor holds no content of its own, so Save must never write it back.
  const isDirty = fileData ? draftContent !== fileData.content : false
  // A pinned page's room, counted as the draft is typed.
  const limit = selectedPath ? PINNED_LIMITS[selectedPath] ?? null : null
  const shown = limit !== null && fileData ? shownChars(draftContent) : 0
  // Said in the editor, wide or full screen, while a pinned page is too long.
  const roomWarning = limit !== null && shown > limit && (
    <p role="status" className="border-b border-(--color-border-subtle) px-4 py-2 text-xs text-(--color-error)">
      Each session shows only the first {limit.toLocaleString('en-US')} characters of this page; the rest is cut. Shorten or merge lines.
    </p>
  )

  /** Opens another page, asking first when the open one has unsaved edits. */
  const openPage = (path: string) => {
    if (path === selectedPath) return
    if (isDirty) {
      move({ type: 'ask_discard', path })
      return
    }
    selectPage(path)
  }
  const selectPage = (path: string | null) => {
    baselineRef.current = { path: null, content: null }
    setDraftContent('')
    setSelectedPath(path)
  }

  const handleSave = async () => {
    if (!selectedPath || !fileData) return
    try {
      await saveMut.mutateAsync({
        path: selectedPath,
        content: draftContent,
        ifMatch: fileData.etag,
      })
      push({ tone: 'success', title: `Saved "${selectedPath}"` })
      refetchTree()
      refetchFile()
    } catch (err) {
      if (err instanceof ApiValidationError && err.status === 412 && memoryDialogMachine.can(memoryDialog.current, { type: 'conflict' })) {
        move({ type: 'conflict' })
      } else {
        push(failureToast("Couldn't save the page", err))
      }
    }
  }

  // The page's edits, for the settings save bar (Discard…, Save, ⌘S).
  const draft: DraftControls = {
    dirty: isDirty,
    canSave: Boolean(selectedPath && fileData && isDirty && !saveMut.isPending),
    isSaving: saveMut.isPending,
    save: handleSave,
    reset: () => { if (fileData) setDraftContent(fileData.content) },
  }

  const handleDelete = async () => {
    // A second press while the first request is in flight does nothing: the
    // buttons only read as disabled once the dialog has re-rendered them.
    if (!selectedPath || !fileData || !memoryDialogMachine.can(memoryDialog.current, { type: 'delete' })) return
    move({ type: 'delete' })
    try {
      await deleteMut.mutateAsync({
        path: selectedPath,
        ifMatch: fileData.etag,
      })
      push({ tone: 'success', title: `Deleted "${selectedPath}"` })
      move({ type: 'deleted' })
      selectPage(null)
      refetchTree()
    } catch (err) {
      if (err instanceof ApiValidationError && err.status === 412) {
        move({ type: 'conflict' })
      } else {
        push(failureToast("Couldn't delete the page", err))
        move({ type: 'delete_failed' })
      }
    }
  }

  const handleCreateNew = async () => {
    let filename = newFileName.trim()
    if (!filename || !memoryDialogMachine.can(memoryDialog.current, { type: 'create' })) return
    if (!filename.endsWith('.md')) filename += '.md'
    // Creating writes a starter page: never over one that exists.
    if (treeData?.pages.some((page) => page.path === filename)) {
      move({ type: 'refuse', error: `${filename} already exists. Open it from the list, or choose another path.` })
      return
    }
    move({ type: 'create' })
    try {
      await saveMut.mutateAsync({
        path: filename,
        content: `# ${filename.replace('.md', '')}\n\n`,
      })
      push({ tone: 'success', title: `Created "${filename}"` })
      move({ type: 'created' })
      setNewFileName('')
      selectPage(filename)
      refetchTree()
    } catch (err) {
      push(failureToast("Couldn't create the page", err))
      move({ type: 'create_failed' })
    }
  }

  const handleRunLint = async () => {
    sendLint({ type: 'check' })
    try {
      const report = await lintMemory()
      sendLint({ type: 'checked', findings: report.findings })
    } catch (err) {
      push(failureToast("Couldn't check the pages", err))
      sendLint({ type: 'check_failed' })
    }
  }

  return (
    <SettingsPage
      title="Memory"
      layout="fill"
      description="Markdown notes and standing directives that agents share across workspaces."
      draft={draft}
      actions={
        <Button variant="secondary" size="sm" onClick={handleRunLint} pending={linting}>
          {linting ? 'Checking…' : 'Check pages'}
        </Button>
      }
    >
      {/* Lint findings banner */}
      {lintFindings !== null && (
        <Callout
          tone={lintFindings.length === 0 ? 'success' : 'warning'}
          role="status"
          className="mb-4"
          title={
            <span className="flex items-center justify-between gap-2">
              <span>
                {lintFindings.length === 0
                  ? 'All memory pages and wikilinks are valid.'
                  : `${lintFindings.length} ${lintFindings.length === 1 ? 'problem' : 'problems'} found`}
              </span>
              <Button variant="quiet" size="sm" className="font-normal" onClick={() => sendLint({ type: 'dismiss' })}>
                Dismiss
              </Button>
            </span>
          }
        >
          {lintFindings.length > 0 && (
            <ul className="space-y-1.5">
              {lintFindings.map((f, i) => (
                <li key={i} className="flex flex-wrap items-center gap-1.5 leading-relaxed">
                  <span className="font-mono">[{f.code}]</span>
                  <InlineCode>{f.path}</InlineCode>
                  <span>{f.message}</span>
                </li>
              ))}
            </ul>
          )}
        </Callout>
      )}

      {/* Split pane: File list + Editor */}
      <div data-memory-pane="" className="mb-6 flex min-h-0 flex-1 flex-col overflow-hidden rounded-surface border border-(--color-border-subtle) bg-(--bg-page) lg:flex-row">
        {/* Left pane: File list */}
        {/* Stacked above the editor the list scrolls inside 11rem; an empty list is its own empty state and shows whole. */}
        <div className={cn('flex w-full shrink-0 flex-col border-b border-(--color-border-subtle) bg-(--bg-sidebar) lg:max-h-none lg:w-64 lg:border-r lg:border-b-0', treeData?.pages.length !== 0 && 'max-h-44')}>
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-(--color-border-subtle) pr-2 pl-3 select-none">
            <span className="text-xs text-(--color-text-muted)">
              Pages <span className="tabular-nums">{treeData?.pages.length ?? 0}</span>
            </span>
            <Button variant="quiet" size="sm" onClick={() => move({ type: 'new_page' })}>
              New page
            </Button>
          </div>
          <div className="min-h-0 flex-1 space-y-0.5 overflow-x-hidden overflow-y-auto p-2">
            {treeLoading ? (
              <div className="space-y-1.5 p-1" role="status" aria-label="Loading pages">
                <Skeleton className="h-6 w-3/4" />
                <Skeleton className="h-6 w-2/3" />
                <Skeleton className="h-6 w-1/2" />
              </div>
            ) : treeError ? (
              <LoadError message="Couldn't load memory pages." retrying={treeFetching} onRetry={() => { void refetchTree() }} />
            ) : treeData?.pages.length === 0 ? (
              <EmptyState
                fill={false}
                className="py-6"
                icon={FileText}
                title="No memory pages yet"
                action={(
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button variant="primary" size="sm" onClick={tellAboutYou}>
                      Tell the agent about you
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => move({ type: 'new_page' })}>
                      Create page
                    </Button>
                  </div>
                )}
              />
            ) : (
              treeData?.pages.map((p) => {
                const active = selectedPath === p.path
                return (
                  <button
                    key={p.path}
                    type="button"
                    onClick={() => { openPage(p.path); if (isPhone && !isDirty) setPhoneEditing(true) }}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'group flex h-8 w-full items-center gap-2 rounded-control px-2.5 text-left text-xs transition-colors pointer-coarse:h-9 pointer-coarse:text-sm',
                      active
                        ? 'bg-(--bg-key) text-(--color-text)'
                        : 'text-(--color-text-muted) hover:bg-(--color-fill-hover) hover:text-(--color-text)',
                    )}
                  >
                    <FileText
                      size={12}
                      className={cn(
                        'shrink-0 transition-colors',
                        active ? 'text-(--color-text)' : 'text-(--color-text-muted)',
                      )}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-meta">{p.path}</span>
                    {(() => {
                      const room = pageRoom(p)
                      return room && (
                        <span className={cn('shrink-0 font-mono text-meta tabular-nums', room.over ? 'text-(--color-error)' : 'text-(--color-text-muted)')}>
                          {room.label}
                        </span>
                      )
                    })()}
                  </button>
                )
              })
            )}
          </div>
        </div>

        {/* Right pane: Editor (a phone opens it full screen instead) */}
        <div className={cn('flex min-h-0 flex-1 flex-col bg-(--bg-card)', isPhone && 'hidden')}>
          {selectedPath ? (
            <>
              <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-(--color-border-subtle) pr-2 pl-4 select-none">
                <div className="flex min-w-0 items-center gap-2 truncate">
                  <FileText size={12} className="shrink-0 text-(--color-text-muted)" aria-hidden="true" />
                  <span className="truncate font-mono text-xs text-(--color-text)">
                    {selectedPath}
                  </span>
                  {isDirty && (
                    <span className="hidden items-center gap-1 font-mono text-xs md:text-meta text-(--color-text-muted) sm:inline-flex">
                      <span
                        className="h-1.5 w-1.5 rounded-full bg-(--color-text)"
                        aria-hidden="true"
                      />
                      Unsaved
                    </span>
                  )}
                  {limit !== null && (
                    <span className={cn('hidden font-mono text-meta tabular-nums sm:inline', shown > limit ? 'text-(--color-error)' : 'text-(--color-text-muted)')} data-memory-room="">
                      {shown.toLocaleString('en-US')} / {limit.toLocaleString('en-US')}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <Dropdown
                    aria-label={`More actions for ${selectedPath}`}
                    trigger="More"
                    align="end"
                    disabled={!fileData}
                    className="h-7 min-w-0 gap-1 border-transparent bg-transparent px-2 text-xs font-normal text-(--color-text-muted) shadow-none hover:bg-(--color-fill-hover) hover:text-(--color-text)"
                  >
                    <DropdownItem onSelect={() => move({ type: 'ask_delete' })} className="text-(--color-error)">
                      Delete page…
                    </DropdownItem>
                  </Dropdown>
                </div>
              </div>
              {!isPhone && roomWarning}
              <div className="relative flex min-h-0 flex-1 flex-col">
                {fileLoading ? (
                  <div className="space-y-2 p-4" role="status" aria-label="Loading page">
                    <Skeleton className="h-3 w-1/2" />
                    <Skeleton className="h-3 w-5/6" />
                    <Skeleton className="h-3 w-2/3" />
                  </div>
                ) : fileError || !fileData ? (
                  <div className="p-4">
                    {/* Editing stays off until the page loads, so nothing is overwritten. */}
                    <SettingsLoadError
                      message={`Couldn't load ${selectedPath}.`}
                      error={fileErrorValue}
                      retrying={fileFetching}
                      onRetry={() => { void refetchFile() }}
                    />
                  </div>
                ) : (
                  <textarea
                    value={draftContent}
                    onChange={(e) => setDraftContent(e.target.value)}
                    placeholder="Markdown content…"
                    spellCheck={false}
                    className="h-full w-full min-h-0 flex-1 resize-none border-0 bg-transparent px-4 py-3.5 font-mono text-xs leading-relaxed text-(--color-text) placeholder:text-(--color-text-muted) outline-none focus:outline-none"
                  />
                )}
              </div>
            </>
          ) : (
            <EmptyState
              icon={Brain}
              title="No page selected"
              body="Select a memory page to edit or create a new one."
            />
          )}
        </div>
      </div>

      {isPhone && phoneEditing && selectedPath && createPortal(
        // Portaled out of the shell, so it follows the visual viewport itself
        // (``--app-vh``/``--app-vt``, as the shell does): with the keyboard up
        // the editor and its formatting bar end on top of it, not under it.
        <div data-memory-editor="phone" className="fixed inset-x-0 top-0 z-60 flex h-(--app-vh,100svh) translate-y-(--app-vt,0px) flex-col bg-(--bg-page) pt-safe pb-safe">
          <PhoneNavBar
            back={{ label: 'Memory', onBack: () => setPhoneEditing(false) }}
            title={<span className="font-mono">{selectedPath}</span>}
            trailing={(
              <Button
                type="button"
                variant="quiet"
                size="sm"
                onClick={handleSave}
                disabled={!fileData || !isDirty || saveMut.isPending}
                className="font-semibold text-(--color-accent)!"
              >
                {saveMut.isPending ? 'Saving…' : 'Save'}
              </Button>
            )}
          />
          {roomWarning}
          <div className="relative flex min-h-0 flex-1 flex-col">
            <textarea
              ref={editorRef}
              aria-label={`Edit ${selectedPath}`}
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              disabled={!fileData}
              placeholder={fileLoading ? undefined : 'Markdown content…'}
              spellCheck={false}
              className="min-h-0 flex-1 resize-none border-0 bg-transparent px-4 py-3 font-mono text-code leading-relaxed text-(--color-text) outline-none"
            />
            {/* The page on its way: its lines, where the text will be (Rulebook 10). */}
            {fileLoading && (
              <div role="status" aria-label="Loading page" className="oa-fade-in-late pointer-events-none absolute inset-x-0 top-0 space-y-2 px-4 py-4">
                <Skeleton className="h-3 w-1/2" />
                <Skeleton className="h-3 w-5/6" />
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-3 w-3/4" />
              </div>
            )}
          </div>
          {/* The formatting bar, just above the keyboard. */}
          <div role="toolbar" aria-label="Formatting" className="flex shrink-0 items-center gap-1 border-t border-(--color-border-subtle) px-2 py-1">
            {MARKDOWN_TOOLS.map((tool) => (
              <Button
                key={tool.label}
                type="button"
                variant="quiet"
                size="sm"
                aria-label={tool.label}
                // Keep the keyboard up: the tap must not blur the editor.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const el = editorRef.current
                  if (!el) return
                  const { selectionStart: a, selectionEnd: b } = el
                  const next = draftContent.slice(0, a) + tool.before + draftContent.slice(a, b) + tool.after + draftContent.slice(b)
                  setDraftContent(next)
                  requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + tool.before.length, b + tool.before.length) })
                }}
                className="font-mono"
              >
                {tool.text}
              </Button>
            ))}
          </div>
        </div>,
        document.body,
      )}

      <ConfirmDialog
        open={pendingPath !== null}
        onOpenChange={(open) => { if (!open && discardTarget(memoryDialog.current) !== null) move({ type: 'close' }) }}
        title="Discard changes?"
        description={`Your unsaved edits to ${selectedPath ?? 'this page'} will be lost.`}
        confirmLabel="Discard changes"
        onConfirm={() => {
          const next = pendingPath
          move({ type: 'close' })
          if (next) {
            selectPage(next)
            if (isPhone) setPhoneEditing(true)
          }
        }}
      />

      {/* Conflict Dialog (412 Precondition Failed) */}
      <Dialog open={conflictShown(dialog)} onOpenChange={(open) => { if (!open) move({ type: 'close' }) }}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>This page changed elsewhere</DialogTitle>
            <DialogDescription>
              The agent or another program saved this page after you opened it. Reloading shows
              the latest version and discards your edits.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => move({ type: 'close' })}>
              Keep my draft
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                const reloaded = await refetchFile()
                if (reloaded.data) {
                  setDraftContent(reloaded.data.content)
                }
                if (conflictShown(memoryDialog.current)) move({ type: 'close' })
                push({ tone: 'info', title: 'Reloaded file from disk' })
              }}
            >
              Reload and discard edits
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteAsked(dialog)}
        // It closes itself once Delete page settles: by then the dialog is
        // closed, or it is the conflict, which this must not close.
        onOpenChange={(open) => { if (!open && deleteAsked(memoryDialog.current)) move({ type: 'close' }) }}
        title="Delete this memory page?"
        description={<>Agents lose <InlineCode>{selectedPath}</InlineCode> and its notes. This can&apos;t be undone.</>}
        confirmLabel="Delete page"
        onConfirm={handleDelete}
      />

      {/* New File Dialog */}
      <Dialog open={newPage.open} onOpenChange={(open) => { if (!open) move({ type: 'close' }) }}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>New memory page</DialogTitle>
            <DialogDescription>
              Enter the page path relative to global memory (e.g.{' '}
              <InlineCode>topics/database.md</InlineCode>).
            </DialogDescription>
          </DialogHeader>
          {/* A form, so Enter in the field creates the page as the button does. */}
          <form onSubmit={(event) => { event.preventDefault(); void handleCreateNew() }}>
            <div className="py-2">
              <Input
                value={newFileName}
                onChange={(e) => { setNewFileName(e.target.value); move({ type: 'edit' }) }}
                placeholder="topics/new-page.md"
                aria-label="Page path"
                aria-invalid={newPage.error !== null}
                aria-describedby={newPage.error ? 'memory-new-page-error' : undefined}
                className="font-mono text-xs"
                enterKeyHint="done"
                spellCheck={false}
                autoFocus
              />
              {newPage.error && <p id="memory-new-page-error" role="alert" className="mt-2 text-meta text-(--color-error)">{newPage.error}</p>}
            </div>
            <DialogFooter>
              <Button type="button" onClick={() => move({ type: 'close' })}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={!newFileName.trim() || newPage.creating || saveMut.isPending}>
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SettingsPage>
  )
}
