import { useState } from 'react'

import { useCreateSkillMutation } from '@/queries'
import { useToastStore } from '@/stores/useToastStore'
import { EditorSubHeader } from '@/components/settings/EditorSubHeader'
import { SaveBar } from '@/components/settings/SaveBar'
import { validateSkillDraft } from '@/components/settings/schema'
import { PanelSection } from '@/components/ui/panel-section'
import { Textarea } from '@/components/ui/textarea'
import { InlineCode } from '@/components/ui/inline-code'
import { EDITOR_BODY } from '@/components/settings/tokens'
import { errorMessage } from '@/utils/errors'
import { failureToast } from '@/lib/failure-toast'

const TEMPLATE = `---
name: new-skill
description: One-line description shown to agents when they see the skill list.
---

# New skill

Replace this with the instructions an agent should follow when applying
this skill. Keep it focused on a single concern.
`

interface NewSkillPageProps {
  onBack: () => void
  onCreated: (name: string) => void
}

export function NewSkillPage({ onBack, onCreated }: NewSkillPageProps) {
  const [content, setContent] = useState(TEMPLATE)
  const [name, setName] = useState('new-skill')
  const createMut = useCreateSkillMutation()
  const push = useToastStore((s) => s.push)
  const [saveError, setSaveError] = useState<string | null>(null)

  const handleContentChange = (raw: string) => {
    setContent(raw)
    const match = /^\s*---[\s\S]*?name:\s*([A-Za-z0-9._/-]+)/m.exec(raw)
    if (match) setName(match[1])
  }

  const draftErrors = validateSkillDraft(content)
  const invalid = draftErrors !== null
  const firstDraftError = draftErrors ? Object.values(draftErrors)[0] : null
  const dirty = content !== TEMPLATE

  const handleCreate = async () => {
    setSaveError(null)
    if (invalid) { setSaveError(firstDraftError ?? 'Form has validation errors.'); return }
    try {
      await createMut.mutateAsync({ name, content })
      push({ tone: 'success', title: `Created skill "${name}"`, description: 'Applies to your next message.' })
      onCreated(name)
    } catch (err) {
      const msg = errorMessage(err)
      setSaveError(msg)
      push(failureToast("Couldn't create the skill", err))
    }
  }

  return (
    <div className="flex h-full flex-col">
      <EditorSubHeader
        kind="skill"
        name="New skill"
        dirty={dirty}
        invalid={invalid}
        saving={createMut.isPending}
        error={saveError}
        validationHint={firstDraftError}
        onBack={onBack}
      />

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div className={EDITOR_BODY}>
          <PanelSection title="Skill file" description="SKILL.md, loaded by an agent when a task needs it.">
            <p className="mb-2.5 text-meta leading-relaxed text-(--color-text-muted)">
              The lines between the <InlineCode>---</InlineCode> marks at the top need <InlineCode>name</InlineCode> and{' '}
              <InlineCode>description</InlineCode>. Name a sub-skill{' '}
              <InlineCode>parent/sub</InlineCode>. The text below is what the agent reads.
            </p>
            <Textarea
              value={content}
              onChange={(e) => handleContentChange(e.target.value)}
              disabled={createMut.isPending}
              rows={28}
              spellCheck={false}
              aria-invalid={invalid || undefined}
              className="min-h-96 font-mono text-code leading-relaxed"
            />
            <p className="mt-2 text-xs text-(--color-text-muted)">
              Saved as <InlineCode>{name}</InlineCode>, from the <InlineCode>name</InlineCode> line.
            </p>
          </PanelSection>
        </div>
      </div>

      <SaveBar
        saveLabel="Create skill"
        draft={{
          dirty,
          canSave: dirty && !invalid && !createMut.isPending,
          isSaving: createMut.isPending,
          save: handleCreate,
          reset: () => {
            setContent(TEMPLATE)
            setName('new-skill')
            setSaveError(null)
          },
        }}
        onSave={() => { void handleCreate() }}
        saveBlockedReason={invalid ? (firstDraftError ?? 'Fix the errors above to create it.') : null}
        discardDescription="The skill goes back to the starting template."
      />
    </div>
  )
}
