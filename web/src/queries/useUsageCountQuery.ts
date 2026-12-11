import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { getUsageCountSettings, updateUsageCountSettings, type UsageCountUpdate } from '@/api/client'
import { queryKeys } from './keys'

export function useUsageCountQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.settings.usageCount(),
    queryFn: getUsageCountSettings,
    enabled,
    staleTime: Infinity,
  })
}

export function useUpdateUsageCountMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: UsageCountUpdate) => updateUsageCountSettings(body),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.settings.usageCount(), data),
  })
}

/** Whether the one-time notice is due: this build counts, nothing turned it off, and it was not shown yet. */
export function usageCountNoticeDue(data: { counting_build: boolean, enabled: boolean, env_off: string | null, notice_seen: boolean } | undefined): boolean {
  return !!data && data.counting_build && data.enabled && !data.env_off && !data.notice_seen
}
