import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { getQuestionSettings, updateQuestionSettings, type NoReplyAction } from '@/api/client'
import { queryKeys } from './keys'

export function useQuestionSettingsQuery() {
  return useQuery({
    queryKey: queryKeys.settings.questions(),
    queryFn: getQuestionSettings,
  })
}

export function useUpdateQuestionSettingsMutation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: { on_no_reply: NoReplyAction }) => updateQuestionSettings(body),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.settings.questions(), data)
    },
  })
}
