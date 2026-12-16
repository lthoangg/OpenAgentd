import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getKeybindings, putKeybindings, type UserKeybinding, type UserKeymap } from '@/api/client'
import { CAPABILITY, useServerCapability } from './useHealthQuery'
import { queryKeys } from './keys'

const NONE: UserKeymap = { schema_version: 1, bindings: [] }

/** The user's keymap; none on a server without it (`api.keybindings`). */
export function useKeybindingsQuery() {
  const supported = useServerCapability(CAPABILITY.keybindings)
  const query = useQuery({
    queryKey: queryKeys.keybindings(),
    queryFn: ({ signal }) => getKeybindings(signal),
    enabled: supported,
    staleTime: 60_000,
  })
  return { ...query, supported, keymap: query.data ?? NONE }
}

/** Saves the whole keymap; the cache takes the server's answer. */
export function useSaveKeybindings() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (bindings: UserKeybinding[]) => putKeybindings(bindings),
    onSuccess: (saved) => client.setQueryData(queryKeys.keybindings(), saved),
  })
}
