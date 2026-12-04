import { useState } from 'react'
import { useCodeAgentQuery, useUpdateAgentMutation } from '@/queries'
import { useToastStore } from '@/stores/useToastStore'
import { AgentForm } from '@/components/settings/AgentForm'
import { EditorSubHeader } from '@/components/settings/EditorSubHeader'
import { SaveBar } from '@/components/settings/SaveBar'
import { contentEquals } from '@/components/settings/frontmatter'
import { validateAgentDraft } from '@/components/settings/schema'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { EDITOR_BODY } from '@/components/settings/tokens'
import { SettingsSkeleton } from '@/components/settings/SettingsPage'
import { errorMessage } from '@/utils/errors'
import { useUnsavedSettings } from '@/hooks/useUnsavedSettings'
import { SessionTools } from '@/components/SessionTools'
import { useAgentsQuery } from '@/queries/useAgentsQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { failureToast } from '@/lib/failure-toast'

/** What the one agent is called on screen; its file is `code`. */
export const MAIN_AGENT_LABEL = 'Default agent'

/**
 * The tools the agent has right now in the open workspace: built-ins plus
 * what its MCP servers bring. Read-only; the form above is what changes them.
 */
function LiveAgentTools() {
  const workspace = useAgentStore((s) => s._workspace)
  const { data } = useAgentsQuery(workspace, Boolean(workspace))
  const agent = data?.agents?.find((a) => a.name === 'code') ?? data?.agents?.[0]
  if (!agent) return null
  return (
    <div className="mt-8">
      <SessionTools tools={agent.tools} mcpServers={agent.mcp_servers ?? []} defaultOpen={false} />
    </div>
  )
}

/**
 * The Agents page: the editor of the default agent. There is one agent (a
 * `team` call starts a copy of it), so there is no list to pick from.
 */
export function AgentEditorPage() {
  const push = useToastStore((s) => s.push)
  const label = MAIN_AGENT_LABEL
  const { data, isLoading, isError, error, refetch } = useCodeAgentQuery()
  const updateMut = useUpdateAgentMutation()

  const [draft, setDraft] = useState<string>(() => data?.content ?? '')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [mode, setMode] = useState<'form' | 'raw'>('form')
  // Bumped by Discard…: the form keeps its own working copy, so it is
  // remounted from the saved file rather than told to forget.
  const [formKey, setFormKey] = useState(0)

  // Seed the draft once the query first resolves.
  const [seeded, setSeeded] = useState<boolean>(Boolean(data?.content))
  if (data?.content && !seeded) {
    setSeeded(true)
    setDraft(data.content)
    setSaveError(null)
  }

  const dirty = !!data && !contentEquals(draft, data.content)
  const draftErrors = dirty ? validateAgentDraft(draft) : null
  const invalid = draftErrors !== null
  const firstDraftError = draftErrors ? Object.values(draftErrors)[0] : null
  useUnsavedSettings(dirty || updateMut.isPending)

  const handleSave = async () => {
    setSaveError(null)
    if (invalid) {
      setSaveError(firstDraftError ?? 'Form has validation errors.')
      return
    }
    try {
      const res = await updateMut.mutateAsync({ content: draft })
      push({ tone: 'success', title: `Saved "${label}"`, description: 'Applies to your next message.' })
      setDraft(res.content)
      refetch()
    } catch (err) {
      const msg = errorMessage(err)
      setSaveError(msg)
      push(failureToast(`Couldn't save "${label}"`, err))
    }
  }

  return (
    <div className="flex h-full flex-col">
      <EditorSubHeader
        kind="agent"
        name={label}
        path={data?.path}
        dirty={dirty}
        invalid={invalid}
        saving={updateMut.isPending}
        error={saveError}
        validationHint={firstDraftError}
        mode={mode}
        onModeChange={setMode}
      />

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div className={EDITOR_BODY}>
          {isLoading && <SettingsSkeleton label="Loading agent" />}
          {isError && (
            <Callout
              tone="error"
              role="alert"
              title={`Couldn't load ${label}`}
              action={<Button size="sm" onClick={() => { void refetch() }}>Retry</Button>}
            >
              {errorMessage(error)}
            </Callout>
          )}
          {data && (
            <AgentForm
              key={formKey}
              initial={data.content}
              effectiveTools={data.config?.tools}
              defaultPrompt={data.config?.system_prompt}
              onChange={setDraft}
              disabled={updateMut.isPending}
              mode={mode}
              onModeChange={setMode}
            />
          )}
          {data && mode === 'form' && <LiveAgentTools />}
        </div>
      </div>

      <SaveBar
        draft={{
          dirty,
          canSave: dirty && !invalid && !updateMut.isPending,
          isSaving: updateMut.isPending,
          save: handleSave,
          reset: () => {
            if (!data) return
            setDraft(data.content)
            setSaveError(null)
            setFormKey((k) => k + 1)
          },
        }}
        onSave={() => { void handleSave() }}
        saveBlockedReason={invalid ? (firstDraftError ?? 'Fix the errors above to save.') : null}
        discardDescription={`Your edits to ${label} go back to the last saved version.`}
      />
    </div>
  )
}
