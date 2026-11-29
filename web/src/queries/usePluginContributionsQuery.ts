import { useQuery } from '@tanstack/react-query'
import { ApiValidationError, listPluginContributions, type PluginContributionsResponse } from '@/api/client'
import { queryKeys } from './keys'

const NONE: PluginContributionsResponse = { api: 1, plugins: [] }

/**
 * What enabled plugin folders add to the app: palette commands, dock panels
 * and settings pages. ``config_changed`` with ``plugins`` (a reload, a toggle,
 * an edit on disk) invalidates it, so a plugin's UI follows without a
 * restart. A server without the endpoint contributes nothing.
 */
export function usePluginContributionsQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.pluginContributions(),
    queryFn: async () => {
      try {
        return await listPluginContributions()
      } catch (error) {
        // An older server has no such endpoint.
        if (error instanceof ApiValidationError && error.status === 404) return NONE
        throw error
      }
    },
    enabled,
    staleTime: 60_000,
  })
}
