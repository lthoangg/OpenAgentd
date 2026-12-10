import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { getPermissionSettings, updatePermissionSettings, type PermissionPreset, type PermissionRule } from '@/api/client'
import { queryKeys } from './keys'

export function usePermissionSettingsQuery() {
  return useQuery({ queryKey: queryKeys.settings.permissions(), queryFn: getPermissionSettings })
}

export function useUpdatePermissionSettingsMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: { preset?: PermissionPreset; rules?: PermissionRule[]; reset?: boolean }) => updatePermissionSettings(body),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.settings.permissions(), data),
  })
}
