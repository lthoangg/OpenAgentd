import { useQuery } from '@tanstack/react-query'
import { listThemes, type ThemeEntry } from '@/api/client'
import { CAPABILITY, useServerCapability } from './useHealthQuery'
import { queryKeys } from './keys'

/** The theme files the server offers; none on a server without them (`api.themes`). */
export function useThemesQuery() {
  const supported = useServerCapability(CAPABILITY.themes)
  const query = useQuery({ queryKey: queryKeys.themes(), queryFn: listThemes, enabled: supported, staleTime: 60_000 })
  return { ...query, supported, themes: (query.data?.themes ?? []) as ThemeEntry[] }
}
