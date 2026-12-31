import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getKeybindings, putKeybindings, type UserKeybinding, type UserKeymap } from '@/api/client'
import { CAPABILITY, useHealthQuery, useServerCapability } from './useHealthQuery'
import { queryKeys } from './keys'

const NONE: UserKeymap = { schema_version: 1, bindings: [] }

/**
 * The user's keymap; none on a server without it (`api.keybindings`).
 * `keymap` is empty until it loads and after a failed load: act on
 * `data` (what the server holds) before writing or applying anything.
 */
export function useKeybindingsQuery() {
  const supported = useServerCapability(CAPABILITY.keybindings)
  // Until the server has answered, "not supported" is only a guess.
  const asking = useHealthQuery().isPending
  const query = useQuery({
    queryKey: queryKeys.keybindings(),
    queryFn: ({ signal }) => getKeybindings(signal),
    enabled: supported,
    staleTime: 60_000,
  })
  return { ...query, supported, asking, keymap: query.data ?? NONE }
}

/**
 * Changes the keymap: `update` runs on the keymap the server holds now
 * (fetched fresh, so another device's change since is kept), and saves run
 * one after another, each from the one before.
 */
export function useSaveKeybindings() {
  const client = useQueryClient()
  return useMutation({
    scope: { id: 'keybindings' },
    mutationFn: async (update: (bindings: UserKeybinding[]) => UserKeybinding[]) => {
      const current = await client.fetchQuery({ queryKey: queryKeys.keybindings(), queryFn: ({ signal }) => getKeybindings(signal), staleTime: 0 })
      return putKeybindings(update(current.bindings))
    },
    onSuccess: (saved) => client.setQueryData(queryKeys.keybindings(), saved),
  })
}
