/**
 * Settings → Models → Models: one picker for the provider and model (grouped
 * by provider), and the thinking levels that model offers. New sessions start
 * with this; the model picker in a session changes it for that session only.
 * Each change saves at once (`PUT /agent/settings`). An agent profile that
 * sets no model of its own runs on this one.
 */
import { useMemo } from 'react'

import { useAgentSettingsQuery, useRegistryQuery, useUpdateAgentSettingsMutation } from '@/queries'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Skeleton } from '@/components/ui/skeleton'
import { ModelCombobox, type ModelOption } from '@/components/settings/ModelCombobox'
import { levelLabel, withSaved } from '@/components/settings/model-options'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useToastStore } from '@/stores/useToastStore'
import { failureToast } from '@/lib/failure-toast'
import { isUnconfiguredModel } from '@/lib/model-readiness'
import { SettingsLoadError } from '@/components/settings/SettingsPage'
import { SettingsPageLink } from '@/components/settings/SettingsPageLink'
import type { AgentSettings } from '@/api/types'

type Patch = Partial<AgentSettings>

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
      description={<>New sessions start with the default model; the model picker in a session changes it for that session only. An agent can set its own model in <SettingsPageLink to="agents" />.</>}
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
        </>
      )}
    </PanelSection>
  )
}
