import { useState } from 'react'

import { useDeleteSkillMutation, useSetSkillDisabledMutation, useSkillFileQuery, useUpdateSkillMutation } from '@/queries'
import { useToastStore } from '@/stores/useToastStore'
import { EditorDeleteRow } from '@/components/settings/EditorDeleteRow'
import { EditorSubHeader } from '@/components/settings/EditorSubHeader'
import { SaveBar } from '@/components/settings/SaveBar'
import { contentEquals } from '@/components/settings/frontmatter'
import { validateSkillDraft } from '@/components/settings/schema'
import { PanelSection } from '@/components/ui/panel-section'
import { PanelRow } from '@/components/ui/panel-row'
import { SectionCard } from '@/components/ui/section-card'
import { Switch } from '@/components/ui/switch'
import { Callout } from '@/components/ui/callout'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { InlineCode } from '@/components/ui/inline-code'
import { Textarea } from '@/components/ui/textarea'
import { EDITOR_BODY } from '@/components/settings/tokens'
import { SettingsLoadError, SettingsSkeleton } from '@/components/settings/SettingsPage'
import { errorMessage } from '@/utils/errors'
import { failureToast } from '@/lib/failure-toast'

interface SkillEditorPageProps {
  name: string
  onBack: () => void
}

export function SkillEditorPage({ name, onBack }: SkillEditorPageProps) {
  const push = useToastStore((s) => s.push)
  const { data, isLoading, isError, isFetching, error, refetch } = useSkillFileQuery(name)
  const updateMut = useUpdateSkillMutation()
  const deleteMut = useDeleteSkillMutation()
  const disabledMut = useSetSkillDisabledMutation()
  const [draft, setDraft] = useState<string>(() => data?.content ?? '')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)

  const [seededFor, setSeededFor] = useState<string | null>(data?.content ? name : null)
  if (data?.content && seededFor !== name) {
    setSeededFor(name)
    setDraft(data.content)
    setSaveError(null)
  }

  const readOnly = data ? !data.editable : false
  const dirty = !!data && !contentEquals(draft, data.content)
  const draftErrors = dirty ? validateSkillDraft(draft) : null
  const invalid = draftErrors !== null
  const firstDraftError = draftErrors ? Object.values(draftErrors)[0] : null
  const sourceLabel = data?.built_in ? 'built in' : 'outside your config folder'
  // Back goes through the same unsaved-changes check as closing Settings.
  const guardedBack = () => {
    if (dirty) setConfirmLeave(true)
    else onBack()
  }

  const handleSave = async () => {
    setSaveError(null)
    if (readOnly) { setSaveError(`This skill is ${sourceLabel}, so it is read-only.`); return }
    if (invalid) { setSaveError(firstDraftError ?? 'Form has validation errors.'); return }
    try {
      const res = await updateMut.mutateAsync({ name, content: draft })
      push({ tone: 'success', title: `Saved "${name}"`, description: 'Applies to your next message.' })
      setDraft(res.content)
      refetch()
    } catch (err) {
      const msg = errorMessage(err)
      setSaveError(msg)
      push(failureToast(`Couldn't save "${name}"`, err))
    }
  }

  const handleDelete = async () => {
    try {
      await deleteMut.mutateAsync(name)
      push({ tone: 'success', title: `Deleted "${name}"` })
      onBack()
    } catch (err) {
      push(failureToast(`Couldn't delete "${name}"`, err))
    }
  }

  // The switch names the state, so "on" is the skill being available to this
  // app's agents; the wire keeps the one `disabled` field.
  const setEnabled = async (on: boolean) => {
    try {
      await disabledMut.mutateAsync({ name, disabled: !on })
    } catch (err) {
      push(failureToast(`Couldn't turn ${on ? 'on' : 'off'} "${name}"`, err))
    }
  }

  return (
    <div className="flex h-full flex-col">
      <EditorSubHeader
        kind="skill"
        name={name}
        path={data?.path}
        dirty={dirty}
        invalid={invalid}
        saving={updateMut.isPending}
        error={saveError}
        validationHint={firstDraftError}
        onBack={guardedBack}
      />

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div className={EDITOR_BODY}>
          {isLoading && <SettingsSkeleton label="Loading skill" />}
          {isError && (
            <SettingsLoadError message={`Couldn't load ${name}.`} error={error} retrying={isFetching} onRetry={() => { void refetch() }} />
          )}
          {data && readOnly && (
            <Callout className="mb-4" title={data.built_in ? 'Built-in skills are read-only' : 'This skill is read-only'}>
              {data.built_in
                ? 'It ships with OpenAgentd. To change it, create a skill with the same name in your config folder.'
                : 'It lives outside your config folder, so edit it where it lives.'}
            </Callout>
          )}
          {data?.warning && (
            <Callout className="mb-4" tone="warning">{data.warning}</Callout>
          )}
          {data && data.model_invocable === false && (
            <Callout className="mb-4" tone="warning" title="Its file hides it from the model">
              Its SKILL.md sets <InlineCode>disable-model-invocation: true</InlineCode>, so other tools hide it too.
              Turning it on here does not remove that line.
            </Callout>
          )}
          {data && !data.plugin && (
            <SectionCard className="mb-4 md:mb-6">
              <PanelRow
                label="Enabled"
                description="Off hides it from this app's agents from your next message. Its file stays; /name still runs it."
              >
                <Switch
                  checked={!data.disabled}
                  aria-label={`${data.disabled ? 'Turn on' : 'Turn off'} ${name}`}
                  disabled={disabledMut.isPending}
                  onCheckedChange={(on) => { void setEnabled(on) }}
                />
              </PanelRow>
            </SectionCard>
          )}
          {data && (
            <PanelSection title="Skill file" description="SKILL.md, loaded by an agent when a task needs it.">
              <p className="mb-2.5 text-meta leading-relaxed text-(--color-text-muted)">
                The lines between the <InlineCode>---</InlineCode> marks at the top need <InlineCode>name</InlineCode> and{' '}
                <InlineCode>description</InlineCode>. Name a sub-skill{' '}
                <InlineCode>parent/sub</InlineCode>. The text below is what the agent reads.
              </p>
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={updateMut.isPending}
                readOnly={readOnly}
                rows={28}
                spellCheck={false}
                aria-invalid={invalid || undefined}
                className="min-h-96 font-mono text-code leading-relaxed"
              />
            </PanelSection>
          )}
          {data && data.editable && !data.built_in && (
            <EditorDeleteRow
              thing="skill"
              description="Deletes its SKILL.md. Agents stop seeing it from the next message."
              onDelete={() => setDeleteOpen(true)}
              pending={deleteMut.isPending}
            />
          )}
        </div>
      </div>

      <SaveBar
        draft={{
          dirty,
          canSave: dirty && !invalid && !readOnly && !updateMut.isPending,
          isSaving: updateMut.isPending,
          save: handleSave,
          reset: () => {
            if (!data) return
            setDraft(data.content)
            setSaveError(null)
          },
        }}
        onSave={() => { void handleSave() }}
        saveBlockedReason={
          readOnly ? `Read-only: this skill is ${sourceLabel}.` : invalid ? (firstDraftError ?? 'Fix the errors above to save.') : null
        }
        discardDescription={`Your edits to ${name} go back to the last saved version.`}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={<>Delete &ldquo;{name}&rdquo;?</>}
        description="Its folder is removed from your skills folder. This can't be undone."
        confirmLabel="Delete skill"
        onConfirm={handleDelete}
      />

      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title="Discard changes?"
        description={`Your edits to ${name} will be lost.`}
        confirmLabel="Discard changes"
        onConfirm={onBack}
      />
    </div>
  )
}
