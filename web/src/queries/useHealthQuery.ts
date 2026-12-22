import { useQuery, type QueryClient } from '@tanstack/react-query'
import { health } from '@/api/client'
import { queryKeys } from './keys'
import { getAppBackendStatus } from '@/lib/app-backend'

/**
 * Safety net only: the global event stream rechecks health when it drops or
 * reopens (`use-global-event-stream.ts`), so the dot no longer needs a 30 s poll.
 */
export const HEALTH_FALLBACK_POLL_MS = 5 * 60_000

/**
 * One health check with no retries, for a stream that went silent or a page
 * returning to the foreground: a hung server must fail the check fast (its
 * own 5 s timeout, ``HEALTH_TIMEOUT_MS``) so the strip shows in seconds —
 * the polled query's retries would take four times that. The result lands in
 * the same cache entry the banner reads, so a failure shows the strip and a
 * success clears it.
 *
 * The check asks the server itself rather than the cache: the app's data
 * stays fresh for five minutes, so a plain refetch would read the startup
 * answer — the whole point is to ask now. (``fetchQuery`` with ``staleTime: 0``
 * would force that, but it rewrites the query's options for every observer.)
 */
export async function probeHealth(queryClient: QueryClient): Promise<boolean> {
  try {
    queryClient.setQueryData(queryKeys.health(), await health())
    return true
  } catch (error) {
    // The banner reads this entry: a failed check is what shows the strip.
    // ``health`` only throws Errors.
    queryClient.getQueryCache().build(queryClient, { queryKey: queryKeys.health() }).setState({ status: 'error', error: error as Error })
    return false
  }
}

export function useHealthQuery() {
  return useQuery({
    queryKey: queryKeys.health(),
    queryFn: health,
    retry: 3,
    retryDelay: 1000,
    // React Query pauses queries while the device is offline, and a paused
    // check never fails: the dot stayed green and the banner never came.
    // This is the one query whose job is to fail then.
    networkMode: 'always',
    refetchInterval: HEALTH_FALLBACK_POLL_MS,
    refetchIntervalInBackground: false,
  })
}

export function useBackendStatusQuery() {
  return useQuery({
    queryKey: queryKeys.backendStatus(),
    queryFn: getAppBackendStatus,
    staleTime: 10_000,
  })
}

/** Server capability names that replace polling or unlock features. */
export const CAPABILITY = {
  plugins: 'api.plugins',
  configEvents: 'events.config_changed',
  mcpEvents: 'events.mcp_status_changed',
  /** `/name args` runs the user's command file on the server: send it as typed. */
  commandFiles: 'chat.command_files',
  /** The user's keymap lives on the server (`/settings/keybindings`). */
  keybindings: 'api.keybindings',
  /** Theme files at `/plugins/themes`. */
  themes: 'api.themes',
} as const

/**
 * Whether the connected backend advertises `name` in `/health/ready`. False
 * while loading and on a server that predates the feature, so callers keep
 * their fallback (polling, hidden UI) until the server opts in.
 */
export function useServerCapability(name: string): boolean {
  const { data } = useHealthQuery()
  return data?.capabilities?.includes(name) ?? false
}
