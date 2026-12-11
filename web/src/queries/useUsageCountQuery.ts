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
