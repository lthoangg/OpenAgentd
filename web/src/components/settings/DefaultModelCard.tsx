/**
 * Settings → Models → Models: one picker for the provider and model (grouped
 * by provider), and the thinking levels that model offers. New sessions start
 * with this; the model picker in a session changes it for that session only.
 * Below it, the same pair for each layer of agents the agent starts
 * (`team` modes): edit and review (`full`, `review`) and explore
 * (`explore`). An empty layer uses the one above it. Each change saves at
 * once (`PUT /agent/settings`).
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

/** A layer of agents the agent starts, and its two settings fields. */
export interface AgentLayer {
  model: 'agent_model' | 'explore_model'
  level: 'agent_thinking_level' | 'explore_thinking_level'
  /** The row's label in Settings. */
  label: string
  /** What its agents do. */
  description: string
  /** Prefix of its controls' accessible names. */
  name: string
}

export const AGENT_LAYERS: AgentLayer[] = [
  { model: 'agent_model', level: 'agent_thinking_level', label: 'Agents that edit and review', description: 'Agents your agent starts to change files or review work.', name: 'Edit and review agents' },
  { model: 'explore_model', level: 'explore_thinking_level', label: 'Agents that explore', description: 'Agents that search code, trace calls and read docs.', name: 'Explore agents' },
]

/** What an empty picker of `layer` falls back to: the layer above it. */
export function layerPlaceholder(settings: AgentSettings, layer: AgentLayer): string {
  return layer.model === 'explore_model' && settings.agent_model ? 'Same as edit and review' : 'Same as default model'
}

/** One agent layer's model and thinking level. */
function LayerRows({ layer, settings, text, onSave, pending, isPhone }: {
  layer: AgentLayer
  settings: AgentSettings
  text: ModelCatalogEntry[]
  onSave: (patch: Patch) => void
  pending: boolean
  isPhone: boolean
}) {
  const model = settings[layer.model] ?? ''
  const level = settings[layer.level] ?? null
  const options = withSaved(text, model)
  const levels = options.find((m) => m.id === model)?.thinking_levels ?? []
  const pick = (next: string) => {
    if (next === model || (next !== '' && !options.some((m: ModelOption) => m.id === next))) return
    onSave({ [layer.model]: next || null })
  }
  return (
    <>
      <PanelRow label={layer.label} description={layer.description} stack={isPhone}>
        <div className="w-full sm:w-80">
          <ModelCombobox
            value={model}
            options={options}
            onChange={pick}
            disabled={pending}
            ariaLabel={`${layer.name} model`}
            placeholder={layerPlaceholder(settings, layer)}
          />
        </div>
      </PanelRow>
      {model && levels.length > 0 && (
        <PanelRow label="Their thinking level" stack={isPhone}>
          <SegmentedControl
            label={`${layer.name} thinking level`}
            value={level ?? '__default__'}
            onChange={(v) => onSave({ [layer.level]: v === '__default__' ? null : v })}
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
      title="Models"
      description="New sessions start with the default model; the model picker in a session changes it for that session only. Agents your agent starts use the models below it; an empty one uses the model above it."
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
            label="Default model"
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
          {settings.data && AGENT_LAYERS.map((layer) => (
            <LayerRows key={layer.model} layer={layer} settings={settings.data} text={text} onSave={save} pending={update.isPending} isPhone={isPhone} />
          ))}
        </>
      )}
    </PanelSection>
  )
}
