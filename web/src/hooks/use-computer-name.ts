/**
 * The computer this window works on, named alike everywhere: the name the
 * person gave it in their list, else the name it gave for itself, else its
 * address (``formatBackendConnectionLabel``). The built-in one has no entry
 * to name, so it goes by its own name; ``where`` keeps "This computer".
 */
import { apiBaseUrl } from '@/api/base-url'
import { BUILT_IN_NAME_KEY, connectionDisplayName, formatBackendConnectionLabel, knowsSeveralComputers } from '@/lib/app-backend'
import { useBackendStatusQuery } from '@/queries/useHealthQuery'

export function useComputerName(): { name: string; where: string; builtIn: boolean; several: boolean } {
  const backendStatus = useBackendStatusQuery()
  const status = backendStatus.data ?? null
  const label = formatBackendConnectionLabel(status, apiBaseUrl())
  const knownName = status?.computer_names?.[BUILT_IN_NAME_KEY]?.trim()
  const where = connectionDisplayName(label, backendStatus.isSuccess && status === null)
  const builtIn = label === BUILT_IN_NAME_KEY
  return { name: (builtIn && knownName) || where, where, builtIn, several: knowsSeveralComputers(status) }
}
