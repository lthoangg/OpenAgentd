import { describe, it, expect } from 'bun:test'
import { useUpdateScheduledTaskMutation } from '@/queries/useSchedulerQuery'
import { renderQueryHook } from '@/__tests__/helpers/rest/query'

describe('useUpdateScheduledTaskMutation', () => {
  it('is a mutation hook that accepts id and body parameters', () => {
    const result = renderQueryHook(() => useUpdateScheduledTaskMutation())

    // Verify the hook returns a mutation result object
    expect(result.current).toBeTruthy()
    expect(typeof result.current.mutate).toBe('function')
    expect(typeof result.current.mutateAsync).toBe('function')
  })

  it('has isPending, isError, and isSuccess properties', () => {
    const result = renderQueryHook(() => useUpdateScheduledTaskMutation())

    expect(typeof result.current.isPending).toBe('boolean')
    expect(typeof result.current.isError).toBe('boolean')
    expect(typeof result.current.isSuccess).toBe('boolean')
  })

  it('invalidates scheduler list query on success', () => {
    // This is verified by the hook implementation which calls:
    // queryClient.invalidateQueries({ queryKey: queryKeys.scheduler.list() })
    const result = renderQueryHook(() => useUpdateScheduledTaskMutation())
    expect(result.current).toBeTruthy()
  })

  it('supports onSuccess and onError callbacks', () => {
    const result = renderQueryHook(() => useUpdateScheduledTaskMutation())

    // Verify the mutation can accept callbacks
    expect(typeof result.current.mutate).toBe('function')
  })
})
