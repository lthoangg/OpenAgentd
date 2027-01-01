/**
 * Settings → Agents: every agent profile as the file it is, like Memory.
 * The list shows each profile (where it comes from, its model, and a count
 * of what in it this app ignores) and the files that do not load, with
 * why; the open file is its text, highlighted (`MarkdownFileEditor`), saved
 * from the save bar. There are no fields: people edit the file.
 *
 * A save carries the etag the text was read with: a file changed meanwhile
 * (by hand or by an agent) asks to reload instead (412). A plugin's file is
 * read-only. A phone edits a file full screen, with Save in its bar.
 */
import { useRef, useState } from 'react'
import { Bot, ChevronRight } from 'lucide-react'

import {
  useAgentFileQuery,
  useAgentProfilesQuery,
  useCreateAgentFileMutation,
  useDeleteAgentFileMutation,
  useSaveAgentFileMutation,
} from '@/queries'
import { ApiValidationError, type AgentFileRef, type AgentPlace, type AgentProfileRow, type SkippedAgentFile } from '@/api/client'
import { useAgentStore } from '@/stores/useAgentStore'
import { useToastStore } from '@/stores/useToastStore'
import { useChatWorkspace } from '@/queries/useChatWorkspace'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Chip } from '@/components/ui/chip'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { EmptyState } from '@/components/ui/empty-state'
import { InlineCode } from '@/components/ui/inline-code'
import { Input } from '@/components/ui/input'
import { LoadError } from '@/components/ui/load-error'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Skeleton } from '@/components/ui/skeleton'
import { PhoneEditorPage } from '@/components/settings/PhoneEditorPage'
import { SHEET_BAR_BUTTON_CLASS } from '@/components/ui/app-overlay'
import { MarkdownFileEditor } from '@/components/settings/MarkdownFileEditor'
import { SettingsLoadError, SettingsPage } from '@/components/settings/SettingsPage'
import { PHONE_LIST_ROW } from '@/components/settings/tokens'
import { PanelSection } from '@/components/ui/panel-section'
import type { DraftControls } from '@/components/settings/useSettingsDraft'
import { useIsPhone } from '@/hooks/use-is-phone'
import { copyText } from '@/lib/copy-text'
import { failureToast } from '@/lib/failure-toast'
import { plural } from '@/lib/plural'
import { cn } from '@/lib/utils'
import { sameWorkspacePath } from '@/utils/workspace'
import {
  conflictShown,
  deleteAsked,
  discardTarget,
  memoryDialogMachine,
  newPageForm,
  NO_MEMORY_DIALOG,
  type MemoryDialogEvent,
} from './memory-dialog-state'

/** One row of the list: a profile, or a file that does not load. */
type Entry =
  | { kind: 'profile'; key: string; ref: AgentFileRef; profile: AgentProfileRow }
  | { kind: 'skipped'; key: string; ref: AgentFileRef; skipped: SkippedAgentFile }

const keyOf = (ref: AgentFileRef) => `${ref.place}:${ref.plugin ?? ''}:${ref.file}`

function refOf(place: AgentPlace, file: string, plugin: string | null, workspace: string | null): AgentFileRef {
  return { place, file, plugin, workspace: place === 'project' ? workspace : null }
}

/** Where a file is, in the list's words. */
function placeLabel(place: AgentPlace, plugin: string | null): string {
  if (place === 'project') return 'This workspace'
  if (place === 'plugin') return plugin ? `Plugin ${plugin}` : 'Plugin'
  return 'Global'
}

/** What the open file says about itself: its notes, or why it does not load. */
function FileNotes({ entry }: { entry: Entry | undefined }) {
  if (!entry) return null
  if (entry.kind === 'skipped') {
    return <Callout tone="error" role="status" className="rounded-none border-x-0 border-t-0" title="This file does not load">{entry.skipped.reason}</Callout>
  }
  const { warnings, user_invocable: userInvocable } = entry.profile
  if (warnings.length === 0 && userInvocable) return null
  return (
    <Callout tone="warning" role="status" className="rounded-none border-x-0 border-t-0">
      <ul className="space-y-0.5">
        {warnings.map((w) => <li key={w} className="font-mono">{w}</li>)}
        {!userInvocable && <li><InlineCode>user-invocable: false</InlineCode>: this agent has no team tool, so it starts no other agent.</li>}
      </ul>
    </Callout>
  )
}

export function AgentsSettingsPage() {
  const push = useToastStore((s) => s.push)
  const workspace = useAgentStore((s) => s._workspace)
  const chat = useChatWorkspace()
  // A folder of its own can hold project agents; Chat cannot.
  const projectWorkspace = workspace && !(chat && sameWorkspacePath(workspace, chat.path)) ? workspace : null

  const list = useAgentProfilesQuery(workspace)
  const entries: Entry[] = [
    ...(list.data?.profiles ?? []).map((p): Entry => {
      const ref = refOf(p.place, p.file, p.plugin, workspace)
      return { kind: 'profile', key: keyOf(ref), ref, profile: p }
    }),
    ...(list.data?.skipped ?? []).map((s): Entry => {
      const ref = refOf(s.place, s.file, s.plugin, workspace)
      return { kind: 'skipped', key: keyOf(ref), ref, skipped: s }
    }),
  ]
  const profiles = entries.filter((e) => e.kind === 'profile')
  const skipped = entries.filter((e) => e.kind === 'skipped')

  // The file chosen in the list; until then (or once it is gone) the first,
  // the default agent.
  const [chosenKey, setChosenKey] = useState<string | null>(null)
  const selected = entries.find((e) => e.key === chosenKey) ?? entries[0]
  const selectedKey = selected?.key ?? null
  const file = useAgentFileQuery(selected?.ref ?? null)
  const saveMut = useSaveAgentFileMutation()
  const createMut = useCreateAgentFileMutation()
  const deleteMut = useDeleteAgentFileMutation()

  // What was typed into the open file; until then the editor shows the file
  // as loaded, so a refetch never replaces typing (a conflict shows on Save).
  const [edit, setEdit] = useState<{ key: string; text: string } | null>(null)
  const fileData = file.data
  if (edit !== null && fileData && edit.key === selectedKey && edit.text === fileData.content) setEdit(null)
  const typed = edit !== null && edit.key === selectedKey ? edit.text : null
  const draftContent = typed ?? fileData?.content ?? ''
  const readOnly = fileData?.read_only ?? true
  const isDirty = fileData ? typed !== null && typed !== fileData.content : false
  const setDraftContent = (text: string) => { if (selectedKey) setEdit({ key: selectedKey, text }) }

  const agentDialog = useRef(NO_MEMORY_DIALOG)
  const [dialog, setDialog] = useState(NO_MEMORY_DIALOG)
  const move = (event: MemoryDialogEvent) => {
    agentDialog.current = memoryDialogMachine.transition(agentDialog.current, event)
    setDialog(agentDialog.current)
  }
  const newAgent = newPageForm(dialog)
  const pendingKey = discardTarget(dialog)
  const [newName, setNewName] = useState('')
  const [newPlace, setNewPlace] = useState<'global' | 'project'>('global')

  const isPhone = useIsPhone()
  const [phoneEditing, setPhoneEditing] = useState(false)

  const select = (key: string | null) => {
    setEdit(null)
    setChosenKey(key)
  }
  const open = (key: string) => {
    if (key !== selectedKey) {
      if (isDirty) {
        move({ type: 'ask_discard', path: key })
        return
      }
      select(key)
    }
    if (isPhone) setPhoneEditing(true)
  }

  const handleSave = async () => {
    if (!selected || !fileData || readOnly) return
    try {
      await saveMut.mutateAsync({ ref: selected.ref, content: draftContent, ifMatch: fileData.etag })
      push({ tone: 'success', title: `Saved ${selected.ref.file}` })
    } catch (err) {
      if (err instanceof ApiValidationError && err.status === 412 && memoryDialogMachine.can(agentDialog.current, { type: 'conflict' })) {
        move({ type: 'conflict' })
      } else {
        push(failureToast(`Couldn't save ${selected.ref.file}`, err))
      }
    }
  }

  const draft: DraftControls = {
    dirty: isDirty,
    canSave: Boolean(selected && fileData && !readOnly && isDirty && !saveMut.isPending),
    isSaving: saveMut.isPending,
    save: handleSave,
    reset: () => setEdit(null),
  }

  // The file Delete agent… asked about, as it was then: the list refetches
  // while the delete runs, and the open file may change under the dialog.
  const [deleteTarget, setDeleteTarget] = useState<{ ref: AgentFileRef; etag: string; path: string } | null>(null)
  const askDelete = () => {
    if (!selected || !fileData) return
    setDeleteTarget({ ref: selected.ref, etag: fileData.etag, path: fileData.path })
    move({ type: 'ask_delete' })
  }

  const handleDelete = async () => {
    const target = deleteTarget
    if (!target || !memoryDialogMachine.can(agentDialog.current, { type: 'delete' })) return
    move({ type: 'delete' })
    try {
      await deleteMut.mutateAsync({ ref: target.ref, ifMatch: target.etag })
      push({ tone: 'success', title: `Deleted ${target.ref.file}` })
      move({ type: 'deleted' })
      select(null)
      setPhoneEditing(false)
    } catch (err) {
      if (err instanceof ApiValidationError && err.status === 412) {
        move({ type: 'conflict' })
      } else {
        push(failureToast(`Couldn't delete ${target.ref.file}`, err))
        move({ type: 'delete_failed' })
      }
    }
  }

  const handleCreate = async () => {
    const name = newName.trim()
    if (!name || !memoryDialogMachine.can(agentDialog.current, { type: 'create' })) return
    const place = projectWorkspace ? newPlace : 'global'
    move({ type: 'create' })
    try {
      const made = await createMut.mutateAsync({ name, place, workspace: projectWorkspace })
      push({ tone: 'success', title: `Created ${made.file}` })
      move({ type: 'created' })
      setNewName('')
      select(keyOf(refOf(place, made.file, null, workspace)))
      if (isPhone) setPhoneEditing(true)
    } catch (err) {
      if (err instanceof ApiValidationError && (err.status === 409 || err.status === 422)) {
        move({ type: 'create_failed' })
        move({ type: 'refuse', error: err.message })
      } else {
        push(failureToast("Couldn't create the agent", err))
        move({ type: 'create_failed' })
      }
    }
  }

  const row = (entry: Entry) => {
    const active = entry.key === selectedKey
    const muted = entry.kind === 'profile' && !entry.profile.in_use
    const content = entry.kind === 'profile' ? (
      <>
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{entry.profile.name}</span>
          {entry.profile.is_default && <Chip>Default</Chip>}
        </span>
        <span className="text-meta text-(--color-text-muted)">{placeLabel(entry.profile.place, entry.profile.plugin)}</span>
        <span className="truncate text-meta text-(--color-text-muted)">
          {entry.profile.model}{entry.profile.thinking_level ? ` · ${entry.profile.thinking_level}` : ''}
        </span>
        <span className="text-meta">
          {!entry.profile.in_use ? (
            <span className="text-(--color-text-muted)">Hidden by a nearer file</span>
          ) : entry.profile.warnings.length > 0 ? (
            <span className="text-(--accent-orange-text)">{plural(entry.profile.warnings.length, 'note')}</span>
          ) : null}
        </span>
      </>
    ) : (
      <>
        <span className="truncate font-mono">{entry.skipped.file}</span>
        <span className="text-meta text-(--color-text-muted)">{placeLabel(entry.skipped.place, entry.skipped.plugin)}</span>
        <span className="col-span-2 truncate text-meta text-(--color-error)">{entry.skipped.reason}</span>
      </>
    )
    const grid = 'grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-0.5'
    // A phone's row opens the file as a page: the › every such row shows.
    if (isPhone) {
      return (
        <button key={entry.key} type="button" onClick={() => open(entry.key)} className={cn(PHONE_LIST_ROW, muted && 'text-(--color-text-muted)')}>
          <span className={cn('min-w-0 flex-1', grid)}>{content}</span>
          <ChevronRight size={12} aria-hidden="true" className="size-3 shrink-0 text-(--color-text-muted)" />
        </button>
      )
    }
    return (
      <button
        key={entry.key}
        type="button"
        onClick={() => open(entry.key)}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'w-full rounded-control px-3 py-2 text-left text-xs transition-colors pointer-coarse:py-2 pointer-coarse:text-sm',
          grid,
          active ? 'bg-(--bg-key) text-(--color-text)' : 'text-(--color-text) hover:bg-(--color-fill-hover)',
          muted && !active && 'text-(--color-text-muted)',
        )}
      >
        {content}
      </button>
    )
  }

  const editorBody = (phone: boolean) => {
    if (file.isLoading) {
      return (
        <div className="space-y-2 p-4" role="status" aria-label="Loading file">
          <Skeleton className="h-3 w-1/2" />
          <Skeleton className="h-3 w-5/6" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      )
    }
    if (file.isError || !fileData) {
      return (
        <div className="p-4">
          <SettingsLoadError message={`Couldn't load ${selected?.ref.file ?? 'the file'}.`} error={file.error} retrying={file.isFetching} onRetry={() => { void file.refetch() }} />
        </div>
      )
    }
    return (
      <MarkdownFileEditor
        aria-label={`Edit ${fileData.file}`}
        value={draftContent}
        onChange={setDraftContent}
        readOnly={readOnly}
        textClassName={phone ? 'text-code' : 'text-xs'}
      />
    )
  }

  const moreMenu = selected && fileData && (
    <Dropdown
      aria-label={`More actions for ${selected.ref.file}`}
      trigger="More"
      align="end"
      // A phone: a plain button in the sheet's bar, opening an action sheet.
      bare={isPhone}
      title={selected.ref.file}
      className={isPhone
        ? cn(SHEET_BAR_BUTTON_CLASS, 'inline-flex items-center px-2 text-xs')
        : 'min-w-0 gap-1 border-transparent bg-transparent px-2 text-xs font-normal text-(--color-text-muted) shadow-none hover:bg-(--color-fill-hover) hover:text-(--color-text)'}
    >
      <DropdownItem onSelect={() => { void copyText(fileData.path).then((ok) => push(ok ? { tone: 'success', title: 'Path copied' } : { tone: 'error', title: "Couldn't copy" })) }}>
        Copy path
      </DropdownItem>
      {!readOnly && (
        <DropdownItem onSelect={askDelete} className="text-(--color-error)">
          Delete agent…
        </DropdownItem>
      )}
    </Dropdown>
  )

  const newAgentButton = (
    <Button variant={isPhone ? 'secondary' : 'quiet'} onClick={() => move({ type: 'new_page' })}>
      New agent
    </Button>
  )
  // One list for both layouts; a phone shows it as the other Settings lists do.
  const agentList = (
    <>
      {list.isLoading ? (
        <div className="space-y-2 p-1" role="status" aria-label="Loading agents">
          <Skeleton className="h-8 w-3/4" />
          <Skeleton className="h-8 w-2/3" />
        </div>
      ) : list.isError ? (
        <LoadError message="Couldn't load the agents." retrying={list.isFetching} onRetry={() => { void list.refetch() }} />
      ) : entries.length === 0 ? (
        <EmptyState fill={false} className="py-6" title="No agent files yet" body="Choose a model in Model providers, or start one with New agent." />
      ) : (
        <>
          {profiles.map(row)}
          {skipped.length > 0 && (
            <>
              <p className={cn('pt-3 pb-1 text-meta text-(--color-text-muted)', isPhone ? 'px-4' : 'px-3')}>Not loaded</p>
              {skipped.map(row)}
            </>
          )}
        </>
      )}
    </>
  )

  return (
    <SettingsPage
      title="Agents"
      // A phone's editor opens over the page, so the list scrolls with the page.
      layout={isPhone ? 'scroll' : 'fill'}
      description="Each agent is a Markdown file: a header with its model, then its instructions. New sessions run openagentd; an agent can hand work to the others."
      draft={draft}
    >
      {isPhone ? (
        <PanelSection title="Agent files" actions={newAgentButton} flush>
          {agentList}
        </PanelSection>
      ) : (
      <div data-agents-pane="" className="mb-6 flex min-h-0 flex-1 flex-col overflow-hidden rounded-surface border border-(--color-border-subtle) bg-(--bg-page) lg:flex-row">
        <div className={cn('flex w-full shrink-0 flex-col border-b border-(--color-border-subtle) bg-(--bg-sidebar) lg:w-72 lg:border-r lg:border-b-0', !isPhone && 'max-h-56 lg:max-h-none')}>
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-(--color-border-subtle) pr-2 pl-3 select-none">
            <span className="text-xs text-(--color-text-muted)">
              Agents <span className="tabular-nums">{profiles.length}</span>
            </span>
            {newAgentButton}
          </div>
          <div className="min-h-0 flex-1 space-y-0.5 overflow-x-hidden overflow-y-auto p-2">
            {agentList}
          </div>
        </div>

        {/* A phone opens the file full screen instead. */}
        {!isPhone && <div className="flex min-h-0 flex-1 flex-col bg-(--bg-card)">
          {selected ? (
            <>
              <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-(--color-border-subtle) pr-2 pl-4 select-none">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 font-mono text-xs text-(--color-text)">{selected.ref.file}</span>
                  <span className="hidden min-w-0 font-mono text-meta text-(--color-text-muted) md:block"><MiddleCut text={fileData?.path ?? ''} /></span>
                  {readOnly && fileData && <Chip>Read-only</Chip>}
                  {isDirty && <span className="text-meta text-(--color-text-muted)">Unsaved</span>}
                </div>
                {moreMenu}
              </div>
              <FileNotes entry={selected} />
              <div className="relative flex min-h-0 flex-1 flex-col">{editorBody(false)}</div>
            </>
          ) : (
            <EmptyState icon={Bot} title="No agent open" body="Open an agent from the list, or start one with New agent." />
          )}
        </div>}
      </div>
      )}

      {isPhone && selected && (
        <PhoneEditorPage
          data-agents-editor="phone"
          open={phoneEditing}
          list="Agents"
          title={selected.ref.file}
          dirty={isDirty}
          onLeave={() => setPhoneEditing(false)}
          onDiscard={() => setEdit(null)}
          actions={(
            <>
              {moreMenu}
              {!readOnly && (
                <Button type="button" variant="quiet" size="trigger" onClick={handleSave} disabled={!draft.canSave} className={cn(SHEET_BAR_BUTTON_CLASS, 'px-1 text-xs font-semibold')}>
                  {saveMut.isPending ? 'Saving…' : 'Save'}
                </Button>
              )}
            </>
          )}
        >
          <FileNotes entry={selected} />
          <div className="relative flex min-h-0 flex-1 flex-col">{editorBody(true)}</div>
        </PhoneEditorPage>
      )}

      <ConfirmDialog
        open={pendingKey !== null}
        onOpenChange={(o) => { if (!o && discardTarget(agentDialog.current) !== null) move({ type: 'close' }) }}
        title="Discard changes?"
        description={`Your unsaved edits to ${selected?.ref.file ?? 'this file'} will be lost.`}
        confirmLabel="Discard changes"
        onConfirm={() => {
          const next = pendingKey
          move({ type: 'close' })
          if (next) {
            select(next)
            if (isPhone) setPhoneEditing(true)
          }
        }}
      />

      <Dialog open={conflictShown(dialog)} onOpenChange={(o) => { if (!o) move({ type: 'close' }) }}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>This file changed elsewhere</DialogTitle>
            <DialogDescription>
              It was saved by hand or by an agent after you opened it. Reloading shows the latest version and discards your edits.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => move({ type: 'close' })}>Keep my draft</Button>
            <Button
              variant="primary"
              onClick={async () => {
                const reloaded = await file.refetch()
                if (reloaded.data) setEdit(null)
                if (conflictShown(agentDialog.current)) move({ type: 'close' })
              }}
            >
              Reload and discard edits
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleteAsked(dialog)}
        onOpenChange={(o) => { if (!o && deleteAsked(agentDialog.current)) move({ type: 'close' }) }}
        title="Delete this agent?"
        description={<>Its file, <InlineCode>{deleteTarget?.path}</InlineCode>, is removed. This can&apos;t be undone.</>}
        confirmLabel="Delete agent"
        onConfirm={handleDelete}
      />

      <Dialog open={newAgent.open} onOpenChange={(o) => { if (!o) move({ type: 'close' }) }}>
        <DialogContent size="md" sheet>
          <DialogHeader>
            <DialogTitle>New agent</DialogTitle>
            <DialogDescription>
              Its file starts from a template with the default agent&apos;s model. Lowercase letters, digits and -.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); void handleCreate() }}>
            <div className="space-y-3 py-2">
              <Input
                value={newName}
                onChange={(e) => { setNewName(e.target.value); move({ type: 'edit' }) }}
                placeholder="reviewer"
                aria-label="Agent name"
                aria-invalid={newAgent.error !== null}
                aria-describedby={newAgent.error ? 'agents-new-error' : undefined}
                className="font-mono text-xs"
                enterKeyHint="done"
                spellCheck={false}
                autoCapitalize="off"
                autoFocus
              />
              {projectWorkspace && (
                <SegmentedControl
                  label="Where"
                  value={newPlace}
                  onChange={setNewPlace}
                  options={[{ value: 'global', label: 'Global' }, { value: 'project', label: 'This workspace' }]}
                />
              )}
              {newAgent.error && <p id="agents-new-error" role="alert" className="text-meta text-(--color-error)">{newAgent.error}</p>}
            </div>
            <DialogFooter>
              <Button type="button" onClick={() => move({ type: 'close' })}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={!newName.trim() || newAgent.creating}>Create</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SettingsPage>
  )
}
