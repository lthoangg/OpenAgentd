/**
 * Settings → Models → Default model: one picker for the provider and model
 * (grouped by provider), and the thinking levels that model offers. New
 * sessions start with this; the model picker in a chat changes it for that
 * session only. Each change saves at once (`PUT /agent/settings`).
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
import { errorMessage } from '@/utils/errors'
import { ErrorDetails } from '@/components/ui/error-details'

/** `high` → `High`. */
function levelLabel(level: string): string {
  return level.charAt(0).toUpperCase() + level.slice(1)
}

export function DefaultModelCard() {
  const settings = useAgentSettingsQuery()
  const registry = useRegistryQuery()
  const update = useUpdateAgentSettingsMutation()
  const push = useToastStore((s) => s.push)
  const isPhone = useIsPhone()

  const model = isUnconfiguredModel(settings.data?.model) ? '' : (settings.data?.model ?? '')
  const level = settings.data?.thinking_level ?? null

  // Text models only; the saved one stays listed even when its provider no
  // longer lists it, so the picker never shows a blank for a real value.
  const options = useMemo(() => {
    const text = (registry.data?.models ?? []).filter((m) => !m.output_image && !m.output_video)
    if (model && model.includes(':') && !text.some((m) => m.id === model)) {
      const [provider, name] = model.split(':', 2)
      return [...text, { id: model, provider, model: name, vision: false, output_image: false, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false }]
    }
    return text
  }, [registry.data?.models, model])
  const levels = options.find((m) => m.id === model)?.thinking_levels ?? []

  const save = (patch: { model?: string | null; thinking_level?: string | null }) => {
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
      description="New chats start with this. The model picker in a chat changes it for that chat only."
      flush
    >
      {settings.isLoading ? (
        <div role="status" aria-label="Loading the default model" className="space-y-2 p-4">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-32" />
        </div>
      ) : settings.isError ? (
        <PanelRow
          label="Model"
          description={(
            <>
              <p className="text-(--color-error)">Couldn't load the default model. Check that the server is running, then reopen Settings.</p>
              <ErrorDetails of="the default model" error={errorMessage(settings.error)} />
            </>
          )}
        />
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
        </>
      )}
    </PanelSection>
  )
}
