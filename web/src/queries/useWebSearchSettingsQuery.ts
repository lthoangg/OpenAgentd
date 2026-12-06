import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import {
  getWebSearchSettings,
  saveWebSearchKey,
  updateWebSearchSettings,
  type WebSearchService,
  type WebSearchSettings,
  type WebSearchSettingsUpdate,
} from '@/api/client'
import { queryKeys } from './keys'

export function useWebSearchSettingsQuery() {
  return useQuery({ queryKey: queryKeys.settings.webSearch(), queryFn: getWebSearchSettings })
}

export function useUpdateWebSearchSettingsMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: WebSearchSettingsUpdate) => updateWebSearchSettings(body),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.settings.webSearch(), data),
  })
}

export function useSaveWebSearchKeyMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ service, apiKey }: { service: WebSearchService; apiKey: string }) => saveWebSearchKey(service, apiKey),
    onSuccess: (key, { service }) =>
      queryClient.setQueryData<WebSearchSettings>(queryKeys.settings.webSearch(), (now) =>
        now ? { ...now, keys: { ...now.keys, [service]: key } } : now,
      ),
  })
}
