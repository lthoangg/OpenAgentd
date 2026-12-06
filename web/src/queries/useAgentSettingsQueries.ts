/**
 * TanStack Query hooks for the agent's default model and thinking level
 * (`GET/PUT /agent/settings`) and the registry catalogue.
 *
 * On mutation success, invalidates the live /agent/agents cache so the chat
 * header and the new-session screen show the new default.
 */
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  getAgentSettings,
  updateAgentSettings,
  getRegistry,
  type ProvidersListBody,
} from '@/api/client'
import type { AgentSettings, ModelCatalogEntry, RegistryResponse } from '@/api/types'
import { queryKeys } from './keys'

function placeholderRegistryFromProviders(data: ProvidersListBody | undefined): RegistryResponse | undefined {
  if (!data) return undefined

  const models: ModelCatalogEntry[] = []
  for (const provider of data.providers) {
    if (!provider.is_configured || provider.is_disconnected) {
      continue
    }
    // Ignore visible selections for models the provider no longer lists: a
    // stale entry would whitelist nothing and hide every remaining model of
    // the provider while the real registry is loading.
    const cached = new Set(provider.cached_models)
    const visible = new Set(provider.visible_models.filter((m) => cached.has(m)))
    for (const model of provider.cached_models) {
      if (visible.size > 0 && !visible.has(model)) continue
      models.push({
        id: `${provider.id}:${model}`,
        provider: provider.id,
        model,
        vision: false,
        output_image: false,
        output_video: false,
        thinking_levels: [],
        summary_trigger_tokens: 0,
        fast_mode: provider.supports_fast_mode ?? false,
      })
    }
  }

  models.sort((a, b) => a.id.localeCompare(b.id))

  return {
    tools: [],
    skills: [],
    providers: data.providers.map((provider) => provider.id).sort(),
    models,
  }
}

/** The agent's default model and thinking level. */
export function useAgentSettingsQuery() {
  return useQuery({
    queryKey: queryKeys.agentSettings(),
    queryFn: getAgentSettings,
    staleTime: 10_000,
  })
}

export function useRegistryQuery() {
  const client = useQueryClient()
  return useQuery({
    queryKey: queryKeys.agentFiles.registry(),
    queryFn: getRegistry,
    placeholderData: () =>
      placeholderRegistryFromProviders(
        client.getQueryData<ProvidersListBody>(queryKeys.settings.providers()),
      ),
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export function useUpdateAgentSettingsMutation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (patch: Partial<AgentSettings>) => updateAgentSettings(patch),
    onSuccess: (saved) => {
      // Show the saved value at once, so a picker does not flick back.
      client.setQueryData(queryKeys.agentSettings(), saved)
      // ``agents()`` is a prefix of ``agentRegistry(workspace)``, the shared
      // /agent/agents entry (home-page probe + chat header): its lead model.
      client.invalidateQueries({ queryKey: queryKeys.agents(), predicate: (q) => q.queryKey[1] !== 'settings' })
    },
  })
}
