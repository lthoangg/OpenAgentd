/**
 * Settings → Models → Default model: one picker for the provider and model
 * (grouped by provider), and the thinking levels that model offers. New
 * sessions start with this; the model picker in a session changes it for that
 * session only. Below it, the same pair for read-only agents (the agent's
 * `team(mode='read_only')`), empty until picked, which means the default
 * model. Each change saves at once (`PUT /agent/settings`).
 */
import { useMemo } from 'react'

import { useAgentSettingsQuery, useRegistryQuery, useUpdateAgentSettingsMutation } from '@/queries'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Skeleton } from '@/components/ui/skeleton'
import { ModelCombobox, type ModelOption } from '@/components/settings/ModelCombobox'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useToastStore } from '@/stores/useToastStore'
import { failureToast } from '@/lib/failure-toast'
import { isUnconfiguredModel } from '@/lib/model-readiness'
import { SettingsLoadError } from '@/components/settings/SettingsPage'
import type { AgentSettings, ModelCatalogEntry } from '@/api/types'

/** `high` → `High`. */
function levelLabel(level: string): string {
  return level.charAt(0).toUpperCase() + level.slice(1)
}

/** `options` with `model` added when its provider no longer lists it, so the picker never shows a blank for a real value. */
function withSaved(options: ModelCatalogEntry[], model: string): ModelCatalogEntry[] {
  if (!model || !model.includes(':') || options.some((m) => m.id === model)) return options
  const [provider, name] = model.split(':', 2)
  return [...options, { id: model, provider, model: name, vision: false, output_image: false, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false }]
}

type Patch = Partial<AgentSettings>

/** The read-only agents' model and thinking level. */
function ReadOnlyModelRows({ settings, text, onSave, pending, isPhone }: {
  settings: AgentSettings
  text: ModelCatalogEntry[]
  onSave: (patch: Patch) => void
  pending: boolean
  isPhone: boolean
}) {
  const model = settings.read_only_model ?? ''
  const level = settings.read_only_thinking_level ?? null
  const options = withSaved(text, model)
  const levels = options.find((m) => m.id === model)?.thinking_levels ?? []
  const pick = (next: string) => {
    if (next === model || (next !== '' && !options.some((m: ModelOption) => m.id === next))) return
    onSave({ read_only_model: next || null })
  }
  return (
    <>
      <PanelRow
        label="Read-only agents"
        description="Agents your agent starts to search code, trace calls or review. Empty: the default model."
        stack={isPhone}
      >
        <div className="w-full sm:w-80">
          <ModelCombobox
            value={model}
            options={options}
            onChange={pick}
            disabled={pending}
            ariaLabel="Read-only agents model"
            placeholder="Same as default model"
          />
        </div>
      </PanelRow>
      {model && levels.length > 0 && (
        <PanelRow label="Their thinking level" description="How much the read-only model reasons before it answers." stack={isPhone}>
          <SegmentedControl
            label="Read-only agents thinking level"
            value={level ?? '__default__'}
            onChange={(v) => onSave({ read_only_thinking_level: v === '__default__' ? null : v })}
            fill={isPhone}
            disabled={pending}
            options={[
              { value: '__default__', label: 'Default' },
              ...levels.map((l) => ({ value: l, label: levelLabel(l) })),
            ]}
          />
        </PanelRow>
      )}
    </>
  )
}

export function DefaultModelCard() {
  const settings = useAgentSettingsQuery()
  const registry = useRegistryQuery()
  const update = useUpdateAgentSettingsMutation()
  const push = useToastStore((s) => s.push)
  const isPhone = useIsPhone()

  const model = isUnconfiguredModel(settings.data?.model) ? '' : (settings.data?.model ?? '')
  const level = settings.data?.thinking_level ?? null

  // Text models only; the saved one stays listed (`withSaved`).
  const text = useMemo(() => (registry.data?.models ?? []).filter((m) => !m.output_image && !m.output_video), [registry.data?.models])
  const options = useMemo(() => withSaved(text, model), [text, model])
  const levels = options.find((m) => m.id === model)?.thinking_levels ?? []

  const save = (patch: Patch) => {
    update.mutate(patch, {
      onError: (err) => push(failureToast("Couldn't save the default model", err)),
    })
  }

  const pickModel = (next: string) => {
    // Typing a partial id commits on blur; only a listed model is saved.
    if (next === model || (next !== '' && !options.some((m: ModelOption) => m.id === next))) return
    save({ model: next || null })
  }

  return (
    <PanelSection
      title="Default model"
      description="New sessions start with this. The model picker in a session changes it for that session only."
      flush
    >
      {settings.isLoading ? (
        <div role="status" aria-label="Loading the default model" className="space-y-2 p-4">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-32" />
        </div>
      ) : settings.isError ? (
        <div className="p-3">
          <SettingsLoadError
            message="Couldn't load the default model."
            error={settings.error}
            onRetry={() => { void settings.refetch() }}
            retrying={settings.isFetching}
          />
        </div>
      ) : (
        <>
          <PanelRow
            label="Model"
            description={model ? 'From your connected providers.' : 'Not set yet. Pick one, or connect a provider below and it is filled in.'}
            stack={isPhone}
          >
            <div className="w-full sm:w-80">
              <ModelCombobox
                value={model}
                options={options}
                onChange={pickModel}
                disabled={update.isPending}
                placeholder="Search models…"
              />
            </div>
          </PanelRow>
          {model && levels.length > 0 && (
            <PanelRow label="Thinking level" description="How much the model reasons before it answers." stack={isPhone}>
              <SegmentedControl
                label="Thinking level"
                value={level ?? '__default__'}
                onChange={(v) => save({ thinking_level: v === '__default__' ? null : v })}
                fill={isPhone}
                disabled={update.isPending}
                options={[
                  { value: '__default__', label: 'Default' },
                  ...levels.map((l) => ({ value: l, label: levelLabel(l) })),
                ]}
              />
            </PanelRow>
          )}
          {settings.data && (
            <ReadOnlyModelRows settings={settings.data} text={text} onSave={save} pending={update.isPending} isPhone={isPhone} />
          )}
        </>
      )}
    </PanelSection>
  )
}
