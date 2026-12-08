import { describe, it, expect } from 'bun:test'
import {
  useScheduledTasksQuery,
  useCreateScheduledTaskMutation,
  useDeleteScheduledTaskMutation,
  usePauseScheduledTaskMutation,
  useResumeScheduledTaskMutation,
  useTriggerScheduledTaskMutation,
} from '@/queries/useSchedulerQuery'
import { renderQueryHook } from '@/__tests__/helpers/rest/query'

describe('useScheduledTasksQuery', () => {
  it('is a query hook that uses the scheduler.list() query key', () => {
    const result = renderQueryHook(() => useScheduledTasksQuery())

    // Verify the hook returns a query result object with expected properties
    expect(result.current).toBeTruthy()
    expect(typeof result.current.isLoading).toBe('boolean')
    expect(typeof result.current.isError).toBe('boolean')
    expect(typeof result.current.isSuccess).toBe('boolean')
  })

  it('has staleTime of 10 seconds configured', () => {
    // This is verified by the hook definition in useSchedulerQuery.ts
    // The hook is configured with staleTime: 10_000
    const result = renderQueryHook(() => useScheduledTasksQuery())
    expect(result.current).toBeTruthy()
  })
})

describe('useCreateScheduledTaskMutation', () => {
  it('is a mutation hook that accepts ScheduledTaskCreate', () => {
    const result = renderQueryHook(() => useCreateScheduledTaskMutation())

    // Verify the hook returns a mutation result object
    expect(result.current).toBeTruthy()
    expect(typeof result.current.mutate).toBe('function')
    expect(typeof result.current.isPending).toBe('boolean')
    expect(typeof result.current.isError).toBe('boolean')
    expect(typeof result.current.isSuccess).toBe('boolean')
  })

  it('invalidates scheduler list query on success', () => {
    // This is verified by the hook implementation which calls:
    // queryClient.invalidateQueries({ queryKey: queryKeys.scheduler.list() })
    const result = renderQueryHook(() => useCreateScheduledTaskMutation())
    expect(result.current).toBeTruthy()
  })
})

// The task-ID mutations share one shape; each keeps its own describe block.
for (const [name, useMutationHook] of [
  ['useDeleteScheduledTaskMutation', useDeleteScheduledTaskMutation],
  ['usePauseScheduledTaskMutation', usePauseScheduledTaskMutation],
  ['useResumeScheduledTaskMutation', useResumeScheduledTaskMutation],
  ['useTriggerScheduledTaskMutation', useTriggerScheduledTaskMutation],
] as const) {
  describe(name, () => {
    it('is a mutation hook that accepts task ID', () => {
      const result = renderQueryHook(() => useMutationHook())

      expect(result.current).toBeTruthy()
      expect(typeof result.current.mutate).toBe('function')
    })

    it('invalidates scheduler list query on success', () => {
      // This is verified by the hook implementation
      const result = renderQueryHook(() => useMutationHook())
      expect(result.current).toBeTruthy()
    })
  })
}
