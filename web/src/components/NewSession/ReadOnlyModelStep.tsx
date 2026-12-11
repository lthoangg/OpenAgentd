/**
 * ReadOnlyModelStep — after the model setup card connects a model, the
 * new-session screen offers one optional choice: the model read-only agents
 * run on (the agent's `team(mode='read_only')`). Empty means the default
 * model; Skip leaves it so. The same setting is in Settings → Models & keys.
 */
import { useMemo } from 'react'

import { useAgentSettingsQuery, useRegistryQuery, useUpdateAgentSettingsMutation } from '@/queries'
import { Button } from '@/components/ui/button'
import { ModelCombobox } from '@/components/settings/ModelCombobox'
import { useToastStore } from '@/stores/useToastStore'
import { failureToast } from '@/lib/failure-toast'
import { useReadOnlyStepStore } from './read-only-step'

export function ReadOnlyModelStep() {
  const offered = useReadOnlyStepStore((s) => s.offered)
  const close = useReadOnlyStepStore((s) => s.close)
  const settings = useAgentSettingsQuery()
  const registry = useRegistryQuery()
  const update = useUpdateAgentSettingsMutation()
  const push = useToastStore((s) => s.push)
  const options = useMemo(() => (registry.data?.models ?? []).filter((m) => !m.output_image && !m.output_video), [registry.data?.models])
  if (!offered || !settings.data) return null
  const model = settings.data.read_only_model ?? ''

  const pick = (next: string) => {
    if (next === model || (next !== '' && !options.some((m) => m.id === next))) return
    update.mutate({ read_only_model: next || null }, {
      onError: (err) => push(failureToast("Couldn't save the model for read-only agents", err)),
    })
  }

  return (
    <section
      aria-label="Model for read-only agents"
      className="w-full rounded-surface border border-(--color-border-subtle) bg-(--bg-card) p-3 text-left"
    >
      <h2 className="text-xs font-semibold text-(--color-text)">Model for read-only agents</h2>
      <p className="mt-0.5 text-xs text-(--color-text-muted)">
        Your agent can start helpers that only read and search, like a code search or a review. A smaller model there costs less. Optional.
      </p>
      <div className="mt-3">
        <ModelCombobox
          value={model}
          options={options}
          onChange={pick}
          disabled={update.isPending}
          ariaLabel="Read-only agents model"
          placeholder="Same as default model"
          openOnFocus={false}
        />
      </div>
      <div className="mt-2.5 flex items-center justify-between gap-2 text-meta text-(--color-text-muted)">
        <span>You can change it later in Settings → Models & keys.</span>
        <Button type="button" size="sm" variant={model ? 'primary' : 'secondary'} onClick={close} className="pointer-coarse:min-h-9 phone:min-h-(--phone-control)">
          {model ? 'Done' : 'Skip'}
        </Button>
      </div>
    </section>
  )
}
