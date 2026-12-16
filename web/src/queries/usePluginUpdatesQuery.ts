import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getPluginUpdates, setPluginAutoUpdate, updatePlugin } from '@/api/client/plugin-updates'
import { queryKeys } from './keys'

/** Under ``plugins``, so a reload refreshes it. Kept here, not in `queryKeys`, which loads with the app. */
const UPDATES_KEY = ['plugins', 'updates'] as const
import { useServerCapability } from './useHealthQuery'
import { invalidateBundleContent } from './usePluginsQuery'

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

/** Installs a waiting update; the plugins, their content and the records refresh after. */
export function useUpdatePluginMutation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: updatePlugin,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.plugins() })
      invalidateBundleContent(client)
    },
  })
}
