/**
 * The computer this window works on, as the sidebar foot names it: the
 * name the app knows for it, else what the connection is called ("This
 * computer", a server's name). The new chat's "on <computer>" reads it too.
 */
import { apiBaseUrl } from '@/api/base-url'
import { BUILT_IN_NAME_KEY, computerNameKey, connectionDisplayName, formatBackendConnectionLabel, knowsSeveralComputers } from '@/lib/app-backend'
import { useBackendStatusQuery } from '@/queries/useHealthQuery'

export function useComputerName(): { name: string; where: string; builtIn: boolean; several: boolean } {
  const backendStatus = useBackendStatusQuery()
  const status = backendStatus.data ?? null
  const label = formatBackendConnectionLabel(status, apiBaseUrl())
  const key = computerNameKey(status)
  const knownName = key ? status?.computer_names?.[key]?.trim() : undefined
  const where = connectionDisplayName(label, backendStatus.isSuccess && status === null)
  return { name: knownName || where, where, builtIn: label === BUILT_IN_NAME_KEY, several: knowsSeveralComputers(status) }
}
