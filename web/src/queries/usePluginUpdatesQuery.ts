import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import { getPluginUpdates, installPlugin, setPluginAutoUpdate, updatePlugin } from '@/api/client/plugin-updates'
import { queryKeys } from './keys'
import { useServerCapability } from './useHealthQuery'
import { invalidateBundleContent } from './usePluginsQuery'

/** Under ``plugins``, so a reload refreshes it. Kept here, not in `queryKeys`, which loads with the app. */
const UPDATES_KEY = ['plugins', 'updates'] as const
const UPDATE_PLUGIN_KEY = ['plugins', 'update'] as const

/** Update records and the automatic update switch; none on an older server (`api.plugin_updates`). */
export function usePluginUpdatesQuery() {
  // Not in `CAPABILITY`: that map loads with the app, and only Settings needs this.
  const supported = useServerCapability('api.plugin_updates')
  const query = useQuery({ queryKey: UPDATES_KEY, queryFn: getPluginUpdates, enabled: supported, staleTime: 10_000 })
  return { ...query, supported }
}

export function useSetPluginAutoUpdateMutation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: setPluginAutoUpdate,
    onSuccess: (data) => client.setQueryData(UPDATES_KEY, data),
  })
}

/**
 * Installs a waiting update; the plugins, their content and the records
 * refresh after (also after a refusal, so a newer request shows).
 */
export function useUpdatePluginMutation() {
  const client = useQueryClient()
  return useMutation({
    mutationKey: UPDATE_PLUGIN_KEY,
    mutationFn: updatePlugin,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.plugins() })
      invalidateBundleContent(client)
    },
  })
}

/**
 * Whether the server installs and removes plugins when asked
 * (`api.plugin_install`); an older one leaves that to an agent.
 */
export function usePluginInstallSupported(): boolean {
  return useServerCapability('api.plugin_install')
}

/**
 * Installs a marketplace plugin; the plugins (the marketplace's marks
 * among them), their content and the records refresh after, also after a
 * refusal, so a moved entry shows its new version.
 */
export function useInstallPluginMutation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: installPlugin,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.plugins() })
      invalidateBundleContent(client)
    },
  })
}

/** Names of the plugins updating now (several can run at once). */
export function useUpdatingPlugins(): string[] {
  return useMutationState({
    filters: { mutationKey: UPDATE_PLUGIN_KEY, status: 'pending' },
    select: (m) => (m.state.variables as { name: string } | undefined)?.name ?? '',
  })
}
