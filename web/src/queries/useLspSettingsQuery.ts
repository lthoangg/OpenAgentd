import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { getLspSettings, updateLspSettings } from '@/api/client'
import { queryKeys } from './keys'

/**
 * Language servers on the connected server: the Code checks switch and their
 * status. Read again each time the page opens (which servers run changes on
 * its own), and never polled while it is open.
 */
export function useLspSettingsQuery() {
  return useQuery({ queryKey: queryKeys.settings.lsp(), queryFn: getLspSettings, staleTime: Infinity, refetchOnMount: 'always' })
}

export function useUpdateLspSettingsMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: { enabled: boolean }) => updateLspSettings(body),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.settings.lsp(), data),
  })
}
