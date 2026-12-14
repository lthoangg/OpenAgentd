/**
 * Settings → Agents → one agent: the editor for a profile's file. It opens
 * for a profile of the user's (`agents-edit`, named `project:reviewer` or
 * `global:openagentd`) and for a new one (`agents-new`), which may start as a
 * copy of a plugin's profile. A page of fields with the same save bar as the
 * skill and connector editors; Delete is a danger row at the bottom.
 *
 * The profile applies to sessions started after Save: a session keeps the
 * copy it started with.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import type { AgentProfile, AgentProfileScope } from '@/api/types'
import {
  BLANK_DRAFT,
  draftFromProfile,
  draftPath,
  draftProblems,
  saveBodyOf,
  type AgentDraft,
} from '@/components/settings/agent-profile-draft'
import { EditorDeleteRow } from '@/components/settings/EditorDeleteRow'
import { EditorSubHeader } from '@/components/settings/EditorSubHeader'
import { ModelCombobox, type ModelOption } from '@/components/settings/ModelCombobox'
import { levelLabel, withSaved } from '@/components/settings/model-options'
import { profileKey, useProfileWorkspace } from '@/components/settings/pages/settings.agents'
import { SaveBar } from '@/components/settings/SaveBar'
import { SettingsLoadError, SettingsSkeleton } from '@/components/settings/SettingsPage'
import { TagField } from '@/components/settings/TagField'
import { EDITOR_BODY } from '@/components/settings/tokens'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useIsPhone } from '@/hooks/use-is-phone'
import { failureToast } from '@/lib/failure-toast'
import { isUnconfiguredModel } from '@/lib/model-readiness'
import {
  useAgentProfilesQuery,
  useAgentSettingsQuery,
  useDeleteAgentProfileMutation,
  useMcpServersQuery,
  useRegistryQuery,
  useSaveAgentProfileMutation,
  useSkillFilesQuery,
} from '@/queries'
import { useToastStore } from '@/stores/useToastStore'
import { errorMessage } from '@/utils/errors'
import { workspaceLabel } from '@/utils/workspace'

const SAME_DRAFT = (a: AgentDraft, b: AgentDraft) => JSON.stringify(a) === JSON.stringify(b)

interface AgentEditorPageProps {
  /** `new`: an empty profile, or a copy of the plugin's one named by `selected`. */
  mode: 'new' | 'edit'
  /** Edit: `project:reviewer`. New: the name of a plugin profile to start from, if any. */
  selected: string | null
  onBack: () => void
  /** The profile was saved; `key` is how Settings names it now. */
  onSaved: (key: string) => void
}

export function AgentEditorPage({ mode, selected, onBack, onSaved }: AgentEditorPageProps) {
  const workspace = useProfileWorkspace()
  const profilesQ = useAgentProfilesQuery(workspace)
  const profiles = profilesQ.data?.profiles
  const original = mode === 'edit' ? profiles?.find((p) => profileKey(p) === selected) : undefined
  const template = mode === 'new' && selected ? profiles?.find((p) => p.name === selected && p.source === 'plugin') : undefined

  if (profilesQ.isError) {
    return (
      <EditorFrame name="Agent" onBack={onBack}>
        <SettingsLoadError message="Couldn't load agents." error={profilesQ.error} retrying={profilesQ.isFetching} onRetry={() => { void profilesQ.refetch() }} />
      </EditorFrame>
    )
  }
  if (!profiles) {
    return <EditorFrame name="Agent" onBack={onBack}><SettingsSkeleton label="Loading agent" /></EditorFrame>
  }
  if (mode === 'edit' && !original) {
    return (
      <EditorFrame name="Agent" onBack={onBack}>
        <p className="text-xs text-(--color-text-muted)">This agent is gone. It may have been deleted or moved.</p>
      </EditorFrame>
    )
  }
  return (
    <AgentForm
      // A different profile is a new form, not the old one with other values.
      key={`${mode}:${selected ?? ''}`}
      profiles={profiles}
      workspace={workspace}
      original={original}
      template={template}
      onBack={onBack}
      onSaved={onSaved}
    />
  )
}

/** The editor's header and body column, before the form can be drawn. */
function EditorFrame({ name, onBack, children }: { name: string; onBack: () => void; children: ReactNode }) {
  return (
    <div className="flex h-full flex-col">
      <EditorSubHeader kind="agent" name={name} dirty={false} invalid={false} saving={false} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"><div className={EDITOR_BODY}>{children}</div></div>
    </div>
  )
}

function AgentForm({ profiles, workspace, original, template, onBack, onSaved }: {
  profiles: AgentProfile[]
  workspace: string | null
  original?: AgentProfile
  template?: AgentProfile
  onBack: () => void
  onSaved: (key: string) => void
}) {
  const push = useToastStore((s) => s.push)
  const isPhone = useIsPhone()
  const registry = useRegistryQuery()
  const settings = useAgentSettingsQuery()
  const skillsQ = useSkillFilesQuery()
  const mcpQ = useMcpServersQuery({ workspace })
  const saveMut = useSaveAgentProfileMutation()
  const deleteMut = useDeleteAgentProfileMutation()

  const start = useMemo<AgentDraft>(() => {
    const base = original ?? template
    return base
      ? { ...draftFromProfile(base), scope: original ? (original.source === 'project' ? 'project' : 'global') : (workspace ? 'project' : 'global') }
      : { ...BLANK_DRAFT, scope: workspace ? 'project' : 'global' }
  }, [original, template, workspace])
  // What "unsaved" is measured against: a new agent against nothing, so a copy can be saved as it is.
  const [baseline, setBaseline] = useState<AgentDraft | null>(original || !template ? start : null)
  const [draft, setDraft] = useState<AgentDraft>(start)
  const [saved, setSaved] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)

  const dirty = baseline === null || !SAME_DRAFT(draft, baseline)
  const patch = (partial: Partial<AgentDraft>) => setDraft((d) => ({ ...d, ...partial }))
  const originalScope: AgentProfileScope | null = original ? (original.source === 'project' ? 'project' : 'global') : null
  const problems = draftProblems(draft, profiles, original && originalScope ? { scope: originalScope, name: original.name } : undefined)
  const firstProblem = Object.values(problems)[0] ?? null
  const invalid = firstProblem !== null

  // Once saved, Settings moves to the profile's own page (a new one, or a renamed one);
  // by then the draft has stopped counting as unsaved.
  useEffect(() => {
    if (saved !== null) onSaved(saved)
  }, [saved, onSaved])

  const text = useMemo(() => (registry.data?.models ?? []).filter((m) => !m.output_image && !m.output_video), [registry.data?.models])
  const modelOptions = useMemo(() => withSaved(text, draft.model), [text, draft.model])
  const defaultModel = isUnconfiguredModel(settings.data?.model) ? '' : (settings.data?.model ?? '')
  const levels = (withSaved(text, draft.model || defaultModel).find((m) => m.id === (draft.model || defaultModel))?.thinking_levels) ?? []
  const toolOptions = (registry.data?.tools ?? []).map((t) => ({ name: t.name, description: t.description }))
  const skillOptions = (skillsQ.data?.skills ?? []).filter((s) => s.valid).map((s) => ({ name: s.name, description: s.description }))
  const connectorOptions = (mcpQ.data?.servers ?? []).map((s) => ({ name: s.name }))

  const pickModel = (next: string) => {
    if (next === draft.model || (next !== '' && !modelOptions.some((m: ModelOption) => m.id === next))) return
    const offered = withSaved(text, next || defaultModel).find((m) => m.id === (next || defaultModel))?.thinking_levels ?? []
    patch({ model: next, thinkingLevel: draft.thinkingLevel && offered.includes(draft.thinkingLevel) ? draft.thinkingLevel : null })
  }

  const path = draftPath(draft.scope, original && original.name === draft.name.trim() && originalScope === draft.scope ? original.name : draft.name)
  const title = original ? original.name : 'New agent'
  const guardedBack = () => {
    if (dirty && baseline !== null) setConfirmLeave(true)
    else onBack()
  }

  const save = async () => {
    setSaveError(null)
    if (invalid) { setSaveError(firstProblem); return }
    const body = saveBodyOf(draft, { workspace, original })
    try {
      const result = await saveMut.mutateAsync(body)
      // A move between the project and the global folder leaves the old file behind.
      if (original && originalScope && originalScope !== draft.scope) {
        await deleteMut.mutateAsync({ scope: originalScope, ...(originalScope === 'project' && workspace ? { workspace } : {}), name: original.name }).catch(() => {})
      }
      push({ tone: 'success', title: `Saved "${body.name}"`, description: 'Applies to sessions you start next.' })
      setBaseline(draft)
      setSaved(profileKey({ source: draft.scope, name: result?.name ?? body.name }))
    } catch (err) {
      setSaveError(errorMessage(err))
      push(failureToast(`Couldn't save "${body.name}"`, err))
    }
  }

  const remove = async () => {
    if (!original || !originalScope) return
    try {
      await deleteMut.mutateAsync({ scope: originalScope, ...(originalScope === 'project' && workspace ? { workspace } : {}), name: original.name })
      push({ tone: 'success', title: `Deleted "${original.name}"` })
      onBack()
    } catch (err) {
      push(failureToast(`Couldn't delete "${original.name}"`, err))
    }
  }

  const pending = saveMut.isPending
  return (
    <div className="flex h-full flex-col">
      <EditorSubHeader
        kind="agent"
        name={title}
        path={path}
        dirty={dirty}
        invalid={invalid}
        saving={pending}
        error={saveError}
        onBack={guardedBack}
      />

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div className={EDITOR_BODY}>
          {original && original.warnings.length > 0 && (
            <ul className="mb-5 space-y-1 text-meta text-(--accent-orange-text)">
              {original.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
          <div className="grid gap-x-4 gap-y-5 md:grid-cols-2">
            <Field label="Name" htmlFor="agent-name" error={draft.name.trim() || dirty ? problems.name : null}>
              <Input
                id="agent-name"
                value={draft.name}
                onChange={(e) => patch({ name: e.target.value })}
                disabled={pending}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                aria-invalid={Boolean(problems.name && draft.name.trim()) || undefined}
                className="font-mono"
              />
            </Field>
            {workspace && (
              <Field label="Where" hint="Global works in every workspace.">
                <SegmentedControl
                  label="Where"
                  className="self-start"
                  value={draft.scope}
                  onChange={(v) => patch({ scope: v as AgentProfileScope })}
                  fill={isPhone}
                  disabled={pending}
                  options={[
                    { value: 'project', label: `This workspace (${workspaceLabel(workspace)})` },
                    { value: 'global', label: 'Global' },
                  ]}
                />
              </Field>
            )}
            <Field label="Description" htmlFor="agent-description" hint="When another agent should hand it work." className="md:col-span-2" error={dirty ? problems.description : null}>
              <Input
                id="agent-description"
                value={draft.description}
                onChange={(e) => patch({ description: e.target.value })}
                disabled={pending}
                aria-invalid={Boolean(problems.description && dirty) || undefined}
              />
            </Field>
            <Field label="Model">
              <ModelCombobox
                value={draft.model}
                options={modelOptions}
                onChange={pickModel}
                disabled={pending}
                ariaLabel="Model"
                placeholder="Default model"
              />
            </Field>
            {levels.length > 0 && (
              <Field label="Thinking">
                <SegmentedControl
                  label="Thinking level"
                  className="self-start"
                  value={draft.thinkingLevel ?? '__default__'}
                  onChange={(v) => patch({ thinkingLevel: v === '__default__' ? null : v })}
                  fill={isPhone}
                  disabled={pending}
                  options={[{ value: '__default__', label: 'Default' }, ...levels.map((l) => ({ value: l, label: levelLabel(l) }))]}
                />
              </Field>
            )}
            <div className="md:col-span-2">
              <PanelSection title="Who can start it" flush>
                <PanelRow label="You, from New session" description="Shows in the agent picker.">
                  <Switch aria-label="You, from New session" checked={draft.userInvocable} disabled={pending} onCheckedChange={(v) => patch({ userInvocable: v })} />
                </PanelRow>
                <PanelRow label="Other agents, with team" description="An agent can hand it work with team.">
                  <Switch aria-label="Other agents, with team" checked={draft.modelInvocable} disabled={pending} onCheckedChange={(v) => patch({ modelInvocable: v })} />
                </PanelRow>
              </PanelSection>
            </div>
            <Field label="Tools" hint={draft.allTools ? 'Every tool is on for this agent.' : 'Tools not listed are off for this agent.'} className="md:col-span-2" error={dirty ? problems.tools : null}>
              <SegmentedControl
                label="Tools"
                className="self-start"
                value={draft.allTools ? 'all' : 'choose'}
                onChange={(v) => patch({ allTools: v === 'all' })}
                fill={isPhone}
                disabled={pending}
                options={[{ value: 'all', label: 'All tools' }, { value: 'choose', label: 'Choose…' }]}
              />
              {!draft.allTools && (
                <div className="mt-1">
                  <TagField label="Tools" values={draft.tools} options={toolOptions} addLabel="Add tool" onChange={(tools) => patch({ tools })} />
                </div>
              )}
            </Field>
            <Field label="Skills" hint="Loaded in full at the start of each session.">
              <TagField label="Skills" values={draft.skills} options={skillOptions} addLabel="Add skill" onChange={(skills) => patch({ skills })} />
            </Field>
            <Field label="Connectors" hint={draft.connectors.length === 0 ? 'Every connector is on until you add one here.' : 'Connectors not listed are off for this agent.'}>
              <TagField label="Connectors" values={draft.connectors} options={connectorOptions} addLabel="Add connector" onChange={(connectors) => patch({ connectors })} />
            </Field>
            <Field label="Instructions" htmlFor="agent-instructions" hint="Markdown. Saved as the body of the file." className="md:col-span-2">
              <Textarea
                id="agent-instructions"
                value={draft.instructions}
                onChange={(e) => patch({ instructions: e.target.value })}
                disabled={pending}
                placeholder="Added after the built-in rules"
                rows={12}
                spellCheck={false}
                className="min-h-48 font-mono text-code leading-relaxed"
              />
            </Field>
          </div>
          {original && (
            <EditorDeleteRow
              thing="agent"
              description={`Removes ${path}. This can't be undone.`}
              onDelete={() => setDeleteOpen(true)}
              pending={deleteMut.isPending}
            />
          )}
        </div>
      </div>

      <SaveBar
        saveLabel={original ? 'Save' : 'Create agent'}
        draft={{
          dirty,
          canSave: dirty && !invalid && !pending,
          isSaving: pending,
          save,
          reset: () => { setDraft(start); setSaveError(null) },
        }}
        onSave={() => { void save() }}
        saveBlockedReason={firstProblem}
        discardDescription={original ? 'The agent goes back to what is saved.' : 'The agent goes back to how it started.'}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={<>Delete &ldquo;{original?.name}&rdquo;?</>}
        description={original?.is_default
          ? `${path} is removed. Without it the default agent runs on the built-in rules and your AGENTS.md alone. This can't be undone.`
          : `${path} is removed. This can't be undone.`}
        confirmLabel="Delete agent"
        onConfirm={remove}
      />
      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title="Discard changes?"
        description={`Your edits to ${title} will be lost.`}
        confirmLabel="Discard changes"
        onConfirm={onBack}
      />
    </div>
  )
}
